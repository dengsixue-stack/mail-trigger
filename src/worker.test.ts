import fs from 'node:fs/promises'
import net from 'node:net'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import type { TriggerRule } from './types.ts'
import * as workerModule from './worker.ts'

type MailItem = {
  uid: number
  raw: Buffer
}

function startWorkerMockImapServer(initialMails: MailItem[]) {
  const mails = [...initialMails]
  const sockets = new Set<net.Socket>()
  let activeIdleSocket: { socket: net.Socket; notifyExists: () => void } | null = null

  const server = net.createServer((socket) => {
    sockets.add(socket)
    socket.on('error', () => {})
    socket.on('close', () => sockets.delete(socket))

    let rx = Buffer.alloc(0)
    let inIdle = false
    let idleTag = ''

    socket.write('* OK [CAPABILITY IMAP4rev1 IDLE ID] Mock Ready\r\n')

    const handleLine = (line: string) => {
      if (inIdle && line.toUpperCase() === 'DONE') {
        inIdle = false
        activeIdleSocket = null
        socket.write(`${idleTag} OK IDLE done\r\n`)
        return
      }
      const space = line.indexOf(' ')
      if (space <= 0) return
      const tag = line.slice(0, space)
      const rest = line.slice(space + 1)
      const upper = rest.toUpperCase()

      if (upper.startsWith('LOGIN ') || upper === 'CAPABILITY' || upper.startsWith('ID ')) {
        if (upper === 'CAPABILITY') socket.write('* CAPABILITY IMAP4rev1 IDLE ID\r\n')
        socket.write(`${tag} OK done\r\n`)
        return
      }
      if (upper.startsWith('EXAMINE ')) {
        const highest = mails.reduce((m, item) => Math.max(m, item.uid), 0)
        socket.write(`* ${mails.length} EXISTS\r\n`)
        socket.write('* OK [UIDVALIDITY 888]\r\n')
        socket.write(`* OK [UIDNEXT ${highest + 1}]\r\n`)
        socket.write(`${tag} OK [READ-ONLY] EXAMINE completed\r\n`)
        return
      }
      if (upper.startsWith('UID SEARCH UID ')) {
        const match = upper.match(/UID SEARCH UID (\d+):\*$/)
        const start = match ? parseInt(match[1], 10) : 1
        const hits = mails.filter((m) => m.uid >= start).map((m) => m.uid)
        socket.write(`* SEARCH${hits.length > 0 ? ' ' + hits.join(' ') : ''}\r\n`)
        socket.write(`${tag} OK SEARCH done\r\n`)
        return
      }
      if (upper.startsWith('UID FETCH ')) {
        const m = rest.match(/^UID FETCH ([0-9,]+) \((.+)\)$/i)
        if (!m) {
          socket.write(`${tag} BAD bad fetch\r\n`)
          return
        }
        const uids = m[1].split(',').map((s) => parseInt(s, 10))
        const headerOnly = /HEADER\.FIELDS/i.test(m[2])
        uids.forEach((uid, i) => {
          const item = mails.find((x) => x.uid === uid)
          if (!item) return
          let payload = item.raw
          if (headerOnly) {
            const sep = item.raw.indexOf('\r\n\r\n')
            payload = sep >= 0 ? item.raw.subarray(0, sep + 2) : item.raw
          }
          const section = headerOnly
            ? 'BODY[HEADER.FIELDS (MESSAGE-ID SUBJECT FROM DATE CONTENT-TYPE)]'
            : 'BODY[]'
          socket.write(`* ${i + 1} FETCH (UID ${uid} ${section} {${payload.length}}\r\n`)
          socket.write(payload)
          socket.write(')\r\n')
        })
        socket.write(`${tag} OK FETCH done\r\n`)
        return
      }
      if (upper === 'IDLE') {
        inIdle = true
        idleTag = tag
        activeIdleSocket = {
          socket,
          notifyExists: () => {
            if (inIdle && !socket.destroyed) {
              socket.write(`* ${mails.length} EXISTS\r\n`)
            }
          }
        }
        socket.write('+ idling\r\n')
        return
      }
      if (upper === 'LOGOUT') {
        socket.write(`${tag} OK bye\r\n`)
        socket.end()
        return
      }
      socket.write(`${tag} BAD unknown\r\n`)
    }

    socket.on('data', (chunk) => {
      rx = Buffer.concat([rx, chunk])
      while (true) {
        const idx = rx.indexOf('\r\n')
        if (idx < 0) break
        const line = rx.subarray(0, idx).toString('utf8')
        rx = rx.subarray(idx + 2)
        handleLine(line)
      }
    })
  })

  return new Promise<{
    port: number
    pushMail: (mail: MailItem) => void
    close: () => Promise<void>
  }>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as net.AddressInfo
      resolve({
        port: addr.port,
        pushMail: (mail) => {
          mails.push(mail)
          activeIdleSocket?.notifyExists()
        },
        close: () =>
          new Promise<void>((done) => {
            for (const s of sockets) s.destroy()
            server.close(() => done())
          })
      })
    })
  })
}

function makeRawEmail(opts: {
  messageId: string
  from: string
  subject: string
  body: string
  attachmentName?: string
  attachmentBody?: string
}): Buffer {
  if (!opts.attachmentName) {
    return Buffer.from(
      [
        `Message-ID: ${opts.messageId}`,
        `From: ${opts.from}`,
        `Subject: ${opts.subject}`,
        'Date: Mon, 15 Dec 2026 12:00:00 +0800',
        'Content-Type: text/plain; charset=utf-8',
        '',
        opts.body
      ].join('\r\n'),
      'utf8'
    )
  }

  const boundary = 'bnd_worker_test'
  return Buffer.from(
    [
      `Message-ID: ${opts.messageId}`,
      `From: ${opts.from}`,
      `Subject: ${opts.subject}`,
      'Date: Mon, 15 Dec 2026 12:00:00 +0800',
      `Content-Type: multipart/mixed; boundary="${boundary}"`,
      '',
      `--${boundary}`,
      'Content-Type: text/plain; charset=utf-8',
      '',
      opts.body,
      `--${boundary}`,
      'Content-Type: text/plain; charset=utf-8',
      `Content-Disposition: attachment; filename="${opts.attachmentName}"`,
      '',
      opts.attachmentBody ?? 'attachment content',
      `--${boundary}--`
    ].join('\r\n'),
    'utf8'
  )
}

test('worker configures secrets securely, validates rules, seeds cursor, dispatches with attachments, deduplicates, and throttles', async () => {
  // 预置一封历史邮件 UID=10，首次激活后必须被跳过，不应唤醒 Agent
  const historical = makeRawEmail({
    messageId: '<hist-10@acme.com>',
    from: 'alerts@acme.com',
    subject: '[Prod] Old alert ISSUE-10',
    body: 'Historical'
  })
  const server = await startWorkerMockImapServer([{ uid: 10, raw: historical }])

  let createdWorkspaceCount = 0
  let currentWorkspaces: Array<{
    id: string
    kind: 'worktree'
    name: string
    projectId: string
    path: string
    branch: string
    hostId: string
    status: { state: 'working' | 'done'; unread: boolean; terminalCount: number; lastActivityAt: number }
  }> = []

  const host = mockHost({
    results: {
      'project.list': {
        projects: [
          {
            id: 'proj-app',
            name: 'acme-app',
            kind: 'git',
            hostId: 'local',
            path: '/repos/acme-app'
          }
        ],
        truncated: false
      },
      'workspace.list': () => ({
        workspaces: currentWorkspaces,
        truncated: false
      }),
      'workspace.create': (params: { name?: string }) => {
        createdWorkspaceCount += 1
        const wsId = `ws-${createdWorkspaceCount}`
        currentWorkspaces.push({
          id: wsId,
          kind: 'worktree',
          name: params.name ?? wsId,
          projectId: 'proj-app',
          path: `/repos/acme-app/.worktrees/${wsId}`,
          branch: params.name ?? wsId,
          hostId: 'local',
          status: {
            state: 'working',
            unread: true,
            terminalCount: 1,
            lastActivityAt: Date.now()
          }
        })
        return { workspaceId: wsId, terminalId: `term-${createdWorkspaceCount}` }
      }
    }
  })

  const tw = await mountWorker(workerModule, { host })
  const attachmentDirsToCleanup: string[] = []

  try {
    // 1. 拒绝没有发件人白名单的规则
    const invalidRule: TriggerRule = {
      id: 'r-bad',
      name: 'Unsafe',
      enabled: true,
      projectId: 'proj-app',
      projectName: 'acme-app',
      hostId: 'local',
      baseBranch: 'main',
      agent: 'claude',
      executionMode: 'plan-first',
      openWorkspace: false,
      allowedSenders: [],
      subjectKeywords: [],
      bodyKeywords: [],
      dedupRegex: '',
      promptTemplate: ''
    }
    await assert.rejects(() => tw.request('rule.save', { rule: invalidRule }), /allowed sender/i)

    // 2. 保存合规规则
    const validRule: TriggerRule = {
      ...invalidRule,
      id: 'r-prod',
      name: 'Prod Alerts',
      allowedSenders: ['alerts@acme.com'],
      subjectKeywords: ['[Prod]'],
      dedupRegex: 'ISSUE-(\\d+)'
    }
    const snapAfterRule = await tw.request('rule.save', { rule: validRule })
    assert.equal(snapAfterRule.rules.length, 1)

    // 3. 保存邮箱设置（enabled=false 下先手动验证并测试密钥不落普通 storage）
    const snapAfterMailbox = await tw.request('mailbox.save', {
      mailbox: {
        id: 'mb-primary',
        label: 'Acme Ops',
        enabled: false,
        preset: 'custom',
        host: '127.0.0.1',
        port: server.port,
        tlsMode: 'plain',
        username: 'ops@acme.com',
        folder: 'INBOX',
        pollIntervalSec: 60,
        maxConcurrent: 1,
        sendImapId: true,
        allowSelfSignedCert: false
      },
      password: 'top-secret-password'
    })
    assert.equal(snapAfterMailbox.mailboxes.length, 1)
    assert.equal(snapAfterMailbox.mailboxes[0].hasPassword, true)
    assert.equal(host.data().secrets['imap.password.mb-primary'], 'top-secret-password')
    assert.equal(
      JSON.stringify(host.data().storage).includes('top-secret-password'),
      false,
      'password must never be stored in orca.storage'
    )

    // 4. 首次检查仅对齐游标（lastUid=10），不派发历史邮件
    const firstCheck = await tw.request('mailbox.checkNow', {})
    assert.equal(firstCheck.error, null)
    assert.equal(firstCheck.dispatchedCount, 0)
    assert.equal(firstCheck.snapshot.mailboxes[0].cursor.lastUid, 10)

    // 5. 新邮件 UID=11 到达，带附件并命中规则 -> 创建工作区 & 保存附件 & 提示通知
    server.pushMail({
      uid: 11,
      raw: makeRawEmail({
        messageId: '<alert-11@acme.com>',
        from: 'Alerts <alerts@acme.com>',
        subject: '[Prod] NullPointer ISSUE-402',
        body: 'Checkout threw NPE at order.ts:88',
        attachmentName: 'trace.log',
        attachmentBody: 'Stack frame #0 order.ts:88'
      })
    })
    const secondCheck = await tw.request('mailbox.checkNow', {})
    assert.equal(secondCheck.matchedCount, 1)
    assert.equal(secondCheck.dispatchedCount, 1)
    assert.equal(secondCheck.snapshot.tasks.length, 1)
    const createdTask = secondCheck.snapshot.tasks[0]
    assert.equal(createdTask.attachmentCount, 1)
    assert.ok(createdTask.attachmentDir)
    attachmentDirsToCleanup.push(createdTask.attachmentDir)

    const savedFiles = await fs.readdir(createdTask.attachmentDir)
    assert.deepEqual(savedFiles, ['trace.log'])
    const savedContent = await fs.readFile(`${createdTask.attachmentDir}/trace.log`, 'utf8')
    assert.equal(savedContent, 'Stack frame #0 order.ts:88')

    // 检查发送给 workspace.create 的 prompt 含有防注入标签
    const createCalls = host.callsOf('workspace.create') as Array<{ prompt?: string; agent?: string }>
    assert.equal(createCalls.length, 1)
    assert.match(createCalls[0].prompt ?? '', /<untrusted_email_data>/)
    assert.equal(createCalls[0].agent, 'claude')

    // 6. UID=12 为同一 ISSUE-402 跟进邮件，应被去重跳过
    server.pushMail({
      uid: 12,
      raw: makeRawEmail({
        messageId: '<alert-12@acme.com>',
        from: 'alerts@acme.com',
        subject: 'Re: [Prod] NullPointer ISSUE-402',
        body: 'Follow-up details'
      })
    })
    const thirdCheck = await tw.request('mailbox.checkNow', {})
    assert.equal(thirdCheck.skippedCount, 1)
    assert.equal(thirdCheck.dispatchedCount, 0)
    assert.equal(createdWorkspaceCount, 1)

    // 7. maxConcurrent=1 且 ws-1 正在 working，新问题 UID=13 应暂缓派发并保持游标在 12
    server.pushMail({
      uid: 13,
      raw: makeRawEmail({
        messageId: '<alert-13@acme.com>',
        from: 'alerts@acme.com',
        subject: '[Prod] Redis timeout ISSUE-500',
        body: 'Pool exhausted'
      })
    })
    const throttledCheck = await tw.request('mailbox.checkNow', {})
    assert.equal(throttledCheck.dispatchedCount, 0)
    assert.equal(throttledCheck.snapshot.mailboxes[0].cursor.lastUid, 12)

    // 释放 ws-1 为 done 后，再次巡检即成功派发 UID=13
    currentWorkspaces[0].status.state = 'done'
    const resumedCheck = await tw.request('mailbox.checkNow', {})
    assert.equal(resumedCheck.dispatchedCount, 1)
    assert.equal(resumedCheck.snapshot.mailboxes[0].cursor.lastUid, 13)
    assert.equal(createdWorkspaceCount, 2)

    // 8. 测试无 Agent 规则（仅建工作区，不传入 prompt，防止触发宿主 prompt requires agent）
    currentWorkspaces[1].status.state = 'done'
    const noAgentRule: TriggerRule = {
      ...validRule,
      id: 'r-noagent',
      name: 'No Agent Workspace',
      agent: '',
      subjectKeywords: ['[WS-ONLY]'],
      dedupRegex: ''
    }
    await tw.request('rule.save', { rule: noAgentRule })
    server.pushMail({
      uid: 14,
      raw: makeRawEmail({
        messageId: '<alert-14@acme.com>',
        from: 'alerts@acme.com',
        subject: '[WS-ONLY] Prepare worktree',
        body: 'Create branch only'
      })
    })
    const noAgentCheck = await tw.request('mailbox.checkNow', {})
    assert.equal(noAgentCheck.dispatchedCount, 1)
    const allCreateCalls = host.callsOf('workspace.create') as Array<Record<string, unknown>>
    const lastCreate = allCreateCalls[allCreateCalls.length - 1]
    assert.equal('agent' in lastCreate, false)
    assert.equal('prompt' in lastCreate, false)

    // 9. 测试 mailbox.discover（消费级直配）与 mailbox.connectAndSave（失败保留原状，成功启用）
    const qqDiscover = await tw.request('mailbox.discover', { email: 'test@qq.com' })
    assert.equal(qqDiscover.found, true)
    assert.equal(qqDiscover.host, 'imap.qq.com')

    const failedConnect = await tw.request('mailbox.connectAndSave', {
      mailbox: {
        id: 'mb-primary',
        label: 'Acme Ops',
        enabled: false,
        preset: 'custom',
        host: '127.0.0.1',
        port: server.port,
        tlsMode: 'plain',
        username: 'ops@acme.com',
        folder: 'INBOX',
        pollIntervalSec: 60,
        maxConcurrent: 1,
        sendImapId: true,
        allowSelfSignedCert: false
      },
      password: '',
      enableOnSuccess: true
    })
    assert.equal(failedConnect.ok, true)
    assert.equal(failedConnect.snapshot.mailboxes[0].config.enabled, true)

    const missingPwdFail = await tw.request('mailbox.connectAndSave', {
      mailbox: {
        id: 'mb-missing',
        label: '',
        enabled: false,
        preset: 'custom',
        host: '',
        port: 993,
        tlsMode: 'tls',
        username: 'nobody',
        folder: 'INBOX',
        pollIntervalSec: 60,
        maxConcurrent: 1,
        sendImapId: true,
        allowSelfSignedCert: false
      }
    })
    assert.equal(missingPwdFail.ok, false)
    assert.ok(missingPwdFail.friendlyError)

    // 9. 测试命令注册执行
    const toggleMsg = await tw.command('mailTrigger.toggleListen')
    assert.equal(toggleMsg, 'Mail Trigger paused')

    assert.deepEqual(tw.refusals, [])
  } finally {
    await tw.deactivate()
    await server.close()
    for (const dir of attachmentDirsToCleanup) {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined)
    }
  }
})

test('worker migrates legacy single mailbox and isolates cursors, secrets, and rule routing across multiple mailboxes', async () => {
  const workServer = await startWorkerMockImapServer([
    {
      uid: 50,
      raw: makeRawEmail({
        messageId: '<work-50@company.com>',
        from: 'zentao@company.com',
        subject: '[Work] Old ticket',
        body: 'Legacy'
      })
    }
  ])
  const githubServer = await startWorkerMockImapServer([
    {
      uid: 100,
      raw: makeRawEmail({
        messageId: '<gh-100@github.com>',
        from: 'notifications@github.com',
        subject: '[user/repo] Old issue',
        body: 'Legacy'
      })
    }
  ])

  const host = mockHost({
    secrets: {
      'imap.password': 'work-legacy-pwd'
    },
    storage: {
      'mailbox.config': {
        enabled: false,
        preset: 'custom',
        host: '127.0.0.1',
        port: workServer.port,
        tlsMode: 'plain',
        username: 'work@company.com',
        folder: 'INBOX',
        pollIntervalSec: 60,
        maxConcurrent: 2,
        sendImapId: true,
        allowSelfSignedCert: false
      },
      'cursor.state': {
        folder: 'INBOX',
        uidValidity: 888,
        lastUid: 50,
        processedKeys: []
      }
    },
    results: {
      'project.list': {
        projects: [
          {
            id: 'proj-work',
            name: 'company-app',
            kind: 'git',
            hostId: 'local',
            path: '/repos/company-app'
          },
          {
            id: 'proj-oss',
            name: 'mail-trigger',
            kind: 'git',
            hostId: 'local',
            path: '/repos/mail-trigger'
          }
        ],
        truncated: false
      },
      'workspace.list': { workspaces: [], truncated: false },
      'workspace.create': (params: { name?: string }) => ({
        workspaceId: `ws-${params.name ?? 'new'}`,
        terminalId: 'term-1'
      })
    }
  })

  const tw = await mountWorker(workerModule, { host })
  try {
    // 1. 验证旧版单邮箱配置与密钥已自动迁移至多邮箱结构
    const initialSnap = await tw.request('state.get')
    assert.equal(initialSnap.mailboxes.length, 1)
    assert.equal(initialSnap.mailboxes[0].config.id, 'mb-default')
    assert.equal(initialSnap.mailboxes[0].hasPassword, true)
    assert.equal(initialSnap.mailboxes[0].cursor.lastUid, 50)
    assert.equal(host.data().secrets['imap.password.mb-default'], 'work-legacy-pwd')

    // 2. 添加第二个邮箱（个人邮箱收 GitHub）
    const afterSecond = await tw.request('mailbox.save', {
      mailbox: {
        id: 'mb-github',
        label: 'GitHub Personal',
        enabled: false,
        preset: 'custom',
        host: '127.0.0.1',
        port: githubServer.port,
        tlsMode: 'plain',
        username: 'me@163.com',
        folder: 'INBOX',
        pollIntervalSec: 60,
        maxConcurrent: 2,
        sendImapId: true,
        allowSelfSignedCert: false
      },
      password: 'github-mailbox-pwd'
    })
    assert.equal(afterSecond.mailboxes.length, 2)
    assert.equal(host.data().secrets['imap.password.mb-github'], 'github-mailbox-pwd')

    // 首次巡检 mb-github 对齐 UID 100
    const initGh = await tw.request('mailbox.checkNow', { id: 'mb-github' })
    assert.equal(initGh.snapshot.mailboxes[1].cursor.lastUid, 100)

    // 3. 保存两条规则：rule-gh 仅监听 mb-github，rule-work 仅监听 mb-default
    await tw.request('rule.save', {
      rule: {
        id: 'rule-gh',
        name: 'GitHub Repo',
        enabled: true,
        mailboxId: 'mb-github',
        projectId: 'proj-oss',
        projectName: 'mail-trigger',
        hostId: 'local',
        baseBranch: 'main',
        agent: 'claude',
        executionMode: 'plan-first',
        openWorkspace: false,
        allowedSenders: ['notifications@github.com'],
        subjectKeywords: ['[user/repo]'],
        bodyKeywords: [],
        dedupRegex: '',
        promptTemplate: ''
      }
    })
    await tw.request('rule.save', {
      rule: {
        id: 'rule-work',
        name: 'Company Zentao',
        enabled: true,
        mailboxId: 'mb-default',
        projectId: 'proj-work',
        projectName: 'company-app',
        hostId: 'local',
        baseBranch: 'main',
        agent: 'codex',
        executionMode: 'plan-first',
        openWorkspace: false,
        allowedSenders: ['zentao@company.com'],
        subjectKeywords: [],
        bodyKeywords: [],
        dedupRegex: '',
        promptTemplate: ''
      }
    })

    // 4. 在公司邮箱投递一封发件人为 notifications@github.com 的邮件：不应命中绑定 mb-github 的规则
    workServer.pushMail({
      uid: 51,
      raw: makeRawEmail({
        messageId: '<wrong-box@github.com>',
        from: 'notifications@github.com',
        subject: '[user/repo] Should not match work box',
        body: 'Cross-mailbox isolation check'
      })
    })
    const checkWorkOnly = await tw.request('mailbox.checkNow', { id: 'mb-default' })
    assert.equal(checkWorkOnly.dispatchedCount, 0)
    assert.equal(checkWorkOnly.snapshot.mailboxes[0].cursor.lastUid, 51)

    // 5. 在个人邮箱投递真正的 GitHub 通知：应准确命中并标注来源邮箱 GitHub Personal
    githubServer.pushMail({
      uid: 101,
      raw: makeRawEmail({
        messageId: '<real-gh@github.com>',
        from: 'notifications@github.com',
        subject: '[user/repo] Issue #12 Multi-mailbox',
        body: 'Please support multi-mailbox'
      })
    })
    const checkAll = await tw.request('mailbox.checkNow', {})
    assert.equal(checkAll.dispatchedCount, 1)
    assert.equal(checkAll.snapshot.tasks[0].mailboxId, 'mb-github')
    assert.equal(checkAll.snapshot.tasks[0].mailboxLabel, 'GitHub Personal')
    assert.equal(checkAll.snapshot.tasks[0].projectName, 'mail-trigger')

    // 6. 删除 mb-github：仅移除该邮箱与对应钥匙串密码，不影响 mb-default
    const afterDelete = await tw.request('mailbox.delete', { id: 'mb-github' })
    assert.equal(afterDelete.mailboxes.length, 1)
    assert.equal(afterDelete.mailboxes[0].config.id, 'mb-default')
    assert.equal(host.data().secrets['imap.password.mb-github'], undefined)
    assert.equal(host.data().secrets['imap.password.mb-default'], 'work-legacy-pwd')
  } finally {
    await tw.deactivate()
    await workServer.close()
    await githubServer.close()
  }
})

test('worker silently reconnects when an active IDLE connection is closed by peer without surfacing false error', async () => {
  let idleAttempt = 0
  let reconnectReached = false
  let releaseSecondIdle: (() => void) | null = null

  const stubClient = (): workerModule.ImapSessionLike => ({
    supportsIdle: true,
    async connect() {},
    async login() {},
    async examine(folder) {
      return { folder, exists: 0, uidValidity: 1, uidNext: 1 }
    },
    async searchUidsAfter() {
      return []
    },
    async fetchHeaders() {
      return []
    },
    async fetchFullMessage() {
      return null
    },
    async idle(signal) {
      idleAttempt += 1
      if (idleAttempt === 1) {
        throw new Error('IMAP connection closed by peer')
      }
      reconnectReached = true
      await new Promise<void>((resolve) => {
        releaseSecondIdle = resolve
        signal.addEventListener('abort', () => resolve(), { once: true })
      })
      return 'aborted'
    },
    async close() {},
    destroy() {
      releaseSecondIdle?.()
    }
  })

  const observedErrors: Array<string | null> = []
  const observedPhases: string[] = []
  const fakeStorage = new Map<string, unknown>([
    [
      'mailboxes.list',
      [
        {
          id: 'mb-idle',
          label: 'Alibaba',
          enabled: true,
          preset: 'qiyealiyun',
          host: 'imap.qiye.aliyun.com',
          port: 993,
          tlsMode: 'tls',
          username: 'ops@company.com',
          folder: 'INBOX',
          pollIntervalSec: 60,
          maxConcurrent: 3,
          sendImapId: true,
          allowSelfSignedCert: false
        }
      ]
    ]
  ])

  const fakeOrca = {
    storage: {
      async get(key: string) {
        return fakeStorage.get(key) ?? null
      },
      async set(key: string, val: unknown) {
        fakeStorage.set(key, val)
      }
    },
    secrets: {
      async get(key: string) {
        return key === 'imap.password.mb-idle' ? 'pwd' : null
      },
      async set() {},
      async delete() {}
    },
    host: {
      async call(method: string) {
        if (method === 'project.list') return { projects: [], truncated: false }
        if (method === 'workspace.list') return { workspaces: [], truncated: false }
        if (method === 'secrets.protection') return { status: 'os-keyring' }
        return {}
      }
    },
    panels: {
      handle() {},
      post(_event: string, payload: { phase?: string; lastError?: string | null }) {
        observedErrors.push(payload.lastError ?? null)
        if (payload.phase) observedPhases.push(payload.phase)
      }
    },
    commands: {
      register() {}
    }
  } as unknown as Parameters<typeof workerModule.createMailTriggerController>[0]

  const ctrl = workerModule.createMailTriggerController(fakeOrca, {
    createImapClient: stubClient,
    sleep: async () => {}
  })
  try {
    await ctrl.start()
    for (let i = 0; i < 30 && !reconnectReached; i++) {
      await new Promise((r) => setTimeout(r, 10))
    }
    assert.equal(reconnectReached, true)
    assert.equal(
      observedErrors.every((e) => e === null),
      true,
      `Expected no lastError flash on single IDLE drop, got: ${JSON.stringify(observedErrors)}`
    )
    const firstListeningIdx = observedPhases.indexOf('listening')
    assert.ok(firstListeningIdx >= 0)
    assert.deepEqual(
      observedPhases.slice(firstListeningIdx),
      ['listening'],
      `Expected no polling/connecting flash during silent IDLE reconnect, got: ${JSON.stringify(observedPhases)}`
    )
    const snap = await ctrl.getSnapshot()
    assert.equal(snap.phase, 'listening')
    assert.equal(snap.lastError, null)
  } finally {
    await ctrl.stop()
  }
})

test('worker keeps phase listening during IDLE keepalive timeout refresh without flickering to polling', async () => {
  let idleCalls = 0
  let secondIdleEntered = false
  let releaseSecondIdle: (() => void) | null = null

  const stubClient = (): workerModule.ImapSessionLike => ({
    supportsIdle: true,
    async connect() {},
    async login() {},
    async examine(folder) {
      return { folder, exists: 0, uidValidity: 1, uidNext: 1 }
    },
    async searchUidsAfter() {
      return []
    },
    async fetchHeaders() {
      return []
    },
    async fetchFullMessage() {
      return null
    },
    async idle(signal) {
      idleCalls += 1
      if (idleCalls === 1) {
        return 'timeout'
      }
      secondIdleEntered = true
      await new Promise<void>((resolve) => {
        releaseSecondIdle = resolve
        signal.addEventListener('abort', () => resolve(), { once: true })
      })
      return 'aborted'
    },
    async close() {},
    destroy() {
      releaseSecondIdle?.()
    }
  })

  const observedPhases: string[] = []
  const fakeStorage = new Map<string, unknown>([
    [
      'mailboxes.list',
      [
        {
          id: 'mb-keepalive',
          label: 'Keepalive',
          enabled: true,
          preset: 'gmail',
          host: 'imap.gmail.com',
          port: 993,
          tlsMode: 'tls',
          username: 'user@gmail.com',
          folder: 'INBOX',
          pollIntervalSec: 60,
          maxConcurrent: 3,
          sendImapId: false,
          allowSelfSignedCert: false
        }
      ]
    ]
  ])

  const fakeOrca = {
    storage: {
      async get(key: string) {
        return fakeStorage.get(key) ?? null
      },
      async set(key: string, val: unknown) {
        fakeStorage.set(key, val)
      }
    },
    secrets: {
      async get(key: string) {
        return key === 'imap.password.mb-keepalive' ? 'pwd' : null
      },
      async set() {},
      async delete() {}
    },
    host: {
      async call(method: string) {
        if (method === 'project.list') return { projects: [], truncated: false }
        if (method === 'workspace.list') return { workspaces: [], truncated: false }
        if (method === 'secrets.protection') return { status: 'os-keyring' }
        return {}
      }
    },
    panels: {
      handle() {},
      post(_event: string, payload: { phase?: string }) {
        if (payload.phase) observedPhases.push(payload.phase)
      }
    },
    commands: {
      register() {}
    }
  } as unknown as Parameters<typeof workerModule.createMailTriggerController>[0]

  const ctrl = workerModule.createMailTriggerController(fakeOrca, {
    createImapClient: stubClient,
    sleep: async () => {}
  })
  try {
    await ctrl.start()
    for (let i = 0; i < 30 && !secondIdleEntered; i++) {
      await new Promise((r) => setTimeout(r, 10))
    }
    assert.equal(secondIdleEntered, true)
    const firstListeningIdx = observedPhases.indexOf('listening')
    assert.ok(firstListeningIdx >= 0)
    assert.equal(
      observedPhases.slice(firstListeningIdx).every((p) => p === 'listening'),
      true,
      `Expected phase to remain listening after IDLE timeout refresh, got: ${JSON.stringify(observedPhases)}`
    )
  } finally {
    await ctrl.stop()
  }
})
