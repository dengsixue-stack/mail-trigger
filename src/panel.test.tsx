import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel.tsx'
import type {
  ImapTestResult,
  MailboxConfig,
  MailboxSnapshot,
  PluginSnapshot,
  TriggerRule
} from './types.ts'

function makeMailboxSnapshot(overrides: Partial<MailboxConfig> = {}, extra: Partial<MailboxSnapshot> = {}): MailboxSnapshot {
  const config: MailboxConfig = {
    id: 'mb-1',
    label: '',
    enabled: false,
    preset: 'custom',
    host: '',
    port: 993,
    tlsMode: 'tls',
    username: '',
    folder: 'INBOX',
    pollIntervalSec: 60,
    maxConcurrent: 3,
    sendImapId: true,
    allowSelfSignedCert: false,
    ...overrides
  }
  return {
    config,
    phase: config.enabled ? 'listening' : 'paused',
    hasPassword: false,
    cursor: { folder: config.folder, uidValidity: 0, lastUid: 0 },
    lastCheckAt: null,
    lastSuccessAt: null,
    lastError: null,
    idleSupported: null,
    ...extra
  }
}

function makeSnapshot(overrides: Partial<PluginSnapshot> = {}): PluginSnapshot {
  return {
    phase: 'unconfigured',
    secretProtection: 'os-keyring',
    mailboxes: [],
    totalMaxConcurrent: 3,
    rules: [],
    tasks: [],
    projects: [
      { id: 'proj-1', name: 'acme-web', kind: 'git', hostId: 'local', path: '/repos/acme-web' }
    ],
    activeWorktreeCount: 0,
    lastCheckAt: null,
    lastSuccessAt: null,
    lastError: null,
    idleSupported: null,
    ...overrides
  }
}

test('unconfigured panel shows setup CTA and switches cleanly to Mailbox tab', async () => {
  const snap = makeSnapshot()
  const host = mockHost({
    requests: {
      'state.get': () => snap
    }
  })

  const view = await mount(panel, { host, locale: 'zh-CN' })
  try {
    assert.deepEqual(view.errors, [])
    assert.deepEqual(view.warnings, [])
    assert.deepEqual(view.refusals, [])
    assert.ok(view.find({ text: /尚未配置 IMAP 邮箱/ }))
    assert.ok(view.find({ text: /让 AI 助手帮你配置/ }))

    await view.press({ text: '去配置邮箱' })
    assert.ok(view.find({ label: '邮箱地址' }))
    assert.ok(view.find({ text: /让 AI 助手帮你配置/ }))
  } finally {
    await view.unmount()
  }
})

test('tasks tab renders active task card and opens workspace on press', async () => {
  const openedIds: string[] = []
  const snap = makeSnapshot({
    phase: 'listening',
    mailboxes: [
      makeMailboxSnapshot(
        {
          id: 'mb-1',
          label: 'Ops Gmail',
          enabled: true,
          preset: 'gmail',
          host: 'imap.gmail.com',
          username: 'ops@acme.dev',
          sendImapId: false
        },
        { phase: 'listening', hasPassword: true, idleSupported: true }
      )
    ],
    rules: [
      {
        id: 'r-1',
        name: 'Prod Alerts',
        enabled: true,
        projectId: 'proj-1',
        projectName: 'acme-web',
        hostId: 'local',
        baseBranch: 'main',
        agent: 'claude',
        executionMode: 'plan-first',
        openWorkspace: false,
        allowedSenders: ['alerts@acme.dev'],
        subjectKeywords: ['[Prod]'],
        bodyKeywords: [],
        dedupRegex: '',
        promptTemplate: ''
      }
    ],
    tasks: [
      {
        id: 't-1',
        dedupKey: 'k-1',
        uid: 88,
        messageId: '<88@acme.dev>',
        ruleId: 'r-1',
        ruleName: 'Prod Alerts',
        projectId: 'proj-1',
        projectName: 'acme-web',
        workspaceId: 'ws-88',
        workspaceName: 'mail-prod-88',
        subject: '[Prod] Checkout 500 ISSUE-88',
        sender: 'alerts@acme.dev',
        receivedAt: '2026-12-15T10:00:00.000Z',
        createdAt: '2026-12-15T10:01:00.000Z',
        status: 'working',
        agent: 'claude',
        attachmentCount: 2,
        attachmentDir: null,
        error: null
      }
    ]
  })

  const host = mockHost({
    requests: {
      'state.get': () => snap,
      'task.openWorkspace': ({ workspaceId }: { workspaceId: string }) => {
        openedIds.push(workspaceId)
        return { opened: true }
      }
    }
  })

  const view = await mount(panel, {
    host,
    locale: 'zh-CN',
    persisted: { plugin: { 'mail-trigger.tab': 'tasks' } }
  })
  try {
    assert.deepEqual(view.errors, [])
    assert.deepEqual(view.warnings, [])
    assert.ok(view.find({ text: /Checkout 500 ISSUE-88/ }))
    await view.press({ text: '打开工作区' })
    assert.deepEqual(openedIds, ['ws-88'])
  } finally {
    await view.unmount()
  }
})

test('mailbox tab auto-detects provider, runs DNS discovery, and connects/saves in one step', async () => {
  let snap = makeSnapshot()
  const connectPayloads: Array<{ mailbox: MailboxConfig; password?: string; enableOnSuccess?: boolean }> = []
  const savedPayloads: Array<{ mailbox: MailboxConfig; password?: string }> = []
  const testResults: ImapTestResult = {
    ok: true,
    folder: 'INBOX',
    uidValidity: 901,
    uidNext: 42,
    exists: 41,
    idleSupported: true,
    latencyMs: 38,
    error: null
  }

  const host = mockHost({
    requests: {
      'state.get': () => snap,
      'mailbox.discover': ({ email }: { email: string }) => ({
        found: true,
        source: 'mx' as const,
        domain: email.split('@')[1] ?? 'youloft.com',
        preset: 'qiyealiyun' as const,
        providerNameZh: '阿里企业邮箱',
        providerNameEn: 'Alibaba Enterprise Mail',
        host: 'imap.qiye.aliyun.com',
        port: 993,
        tlsMode: 'tls' as const,
        sendImapId: true,
        mxExchange: 'mx1.qiye.aliyun.com',
        hintZh: '使用阿里企业邮三方客户端安全密码',
        hintEn: 'Use Alibaba Enterprise Mail client password',
        authHelpUrl: 'https://qiye.aliyun.com'
      }),
      'mailbox.test': () => testResults,
      'mailbox.connectAndSave': (input: { mailbox: MailboxConfig; password?: string; enableOnSuccess?: boolean }) => {
        connectPayloads.push(input)
        snap = makeSnapshot({
          phase: 'listening',
          idleSupported: true,
          mailboxes: [
            makeMailboxSnapshot(
              { ...input.mailbox, enabled: input.enableOnSuccess ?? true },
              { phase: 'listening', hasPassword: true, idleSupported: true }
            )
          ]
        })
        return {
          ok: true,
          test: testResults,
          snapshot: snap,
          friendlyError: null
        }
      },
      'mailbox.save': (input: { mailbox: MailboxConfig; password?: string }) => {
        savedPayloads.push(input)
        snap = makeSnapshot({
          phase: input.mailbox.enabled ? 'listening' : 'paused',
          mailboxes: [
            makeMailboxSnapshot(input.mailbox, {
              phase: input.mailbox.enabled ? 'listening' : 'paused',
              hasPassword: true
            })
          ]
        })
        return snap
      }
    }
  })

  const view = await mount(panel, {
    host,
    locale: 'zh-CN',
    persisted: { plugin: { 'mail-trigger.tab': 'mailbox' } }
  })
  try {
    assert.deepEqual(view.errors, [])
    assert.deepEqual(view.warnings, [])

    // 1. 输入公司邮箱并点击自动识别（DNS MX）
    await view.type({ label: '邮箱地址' }, 'ops@youloft.com', { replace: true })
    await view.press({ text: '自动识别' })
    assert.ok(view.find({ text: /阿里企业邮箱/ }))
    assert.ok(view.find({ text: /imap\.qiye\.aliyun\.com:993/ }))

    // 2. 展开高级参数核对自动填入结果
    await view.toggle({ label: /高级连接参数/ })
    assert.equal(view.valueOf({ label: 'IMAP 服务器地址' }), 'imap.qiye.aliyun.com')

    // 3. 输入个人 163 邮箱，不走网络也能即时同步识别
    await view.type({ label: '邮箱地址' }, 'dev@163.com', { replace: true })
    assert.ok(view.find({ text: /网易 163 邮箱/ }))

    // 4. 输入密码后一步到位验证并保存启用
    await view.type({ label: '应用专用密码 / 授权码' }, 'my-163-auth-code', { replace: true })
    await view.press({ text: '验证并保存启用' })
    assert.equal(connectPayloads.length, 1)
    assert.equal(connectPayloads[0].mailbox.host, 'imap.163.com')
    assert.equal(connectPayloads[0].mailbox.sendImapId, true)
    assert.equal(connectPayloads[0].password, 'my-163-auth-code')
    assert.equal(connectPayloads[0].enableOnSuccess, true)
    assert.ok(view.find({ text: /IMAP 连接测试成功/ }))

    // 5. 单独测试（收纳在高级区）与仅保存仍正常工作
    await view.toggle({ label: /高级连接参数/ })
    await view.press({ text: '仅测试连接' })
    await view.settled()
    assert.ok(view.find({ text: /IMAP 连接测试成功/ }))
    await view.press({ text: '仅保存' })
    await view.settled()
    assert.equal(savedPayloads.length, 1)
  } finally {
    await view.unmount()
  }
})

test('rules tab creates and saves a new routing rule with dry-run support', async () => {
  let snap = makeSnapshot()
  const savedRules: TriggerRule[] = []

  const host = mockHost({
    requests: {
      'state.get': () => snap,
      'rule.save': ({ rule }: { rule: TriggerRule }) => {
        savedRules.push(rule)
        snap = makeSnapshot({ rules: [...snap.rules, rule] })
        return snap
      }
    }
  })

  const view = await mount(panel, {
    host,
    locale: 'zh-CN',
    persisted: { plugin: { 'mail-trigger.tab': 'rules' } }
  })
  try {
    await view.press({ text: '新建规则' })
    await view.type({ label: '规则名称' }, 'Crash Triage', { replace: true })
    await view.type({ label: '发件人白名单' }, '@sentry.io', { replace: true })
    await view.type({ label: '主题关键词' }, '[Prod]', { replace: true })
    await view.press({ text: '保存规则' })

    assert.equal(savedRules.length, 1)
    assert.equal(savedRules[0].name, 'Crash Triage')
    assert.equal(savedRules[0].agent, 'claude')
    assert.deepEqual(savedRules[0].allowedSenders, ['@sentry.io'])
    assert.equal(savedRules[0].executionMode, 'plan-first')
    assert.deepEqual(view.errors, [])
    assert.deepEqual(view.warnings, [])
    assert.deepEqual(view.refusals, [])
  } finally {
    await view.unmount()
  }
})

test('language selector switches panel copy cleanly across multiple languages', async () => {
  const snap = makeSnapshot({
    phase: 'listening',
    idleSupported: true,
    mailboxes: [
      makeMailboxSnapshot(
        {
          id: 'mb-1',
          enabled: true,
          preset: 'gmail',
          host: 'imap.gmail.com',
          username: 'ops@acme.dev',
          sendImapId: false
        },
        { phase: 'listening', hasPassword: true, idleSupported: true }
      )
    ],
    tasks: [
      {
        id: 't-1',
        dedupKey: 'k-1',
        uid: 88,
        messageId: '<88@acme.dev>',
        ruleId: 'r-1',
        ruleName: 'Prod Alerts',
        projectId: 'proj-1',
        projectName: 'acme-web',
        workspaceId: 'ws-88',
        workspaceName: 'mail-prod-88',
        subject: '[Prod] Checkout 500 ISSUE-88',
        sender: 'alerts@acme.dev',
        receivedAt: '2026-12-15T10:00:00.000Z',
        createdAt: '2026-12-15T10:01:00.000Z',
        status: 'done',
        agent: 'codex',
        attachmentCount: 0,
        attachmentDir: null,
        error: null
      },
      {
        id: 't-2',
        dedupKey: 'k-1',
        uid: 89,
        messageId: '<89@acme.dev>',
        ruleId: 'r-1',
        ruleName: 'Prod Alerts',
        projectId: 'proj-1',
        projectName: 'acme-web',
        workspaceId: null,
        workspaceName: 'mail-prod-88',
        subject: 'Re: [Prod] Checkout 500 ISSUE-88',
        sender: 'alerts@acme.dev',
        receivedAt: '2026-12-15T10:05:00.000Z',
        createdAt: '2026-12-15T10:06:00.000Z',
        status: 'duplicate_skipped',
        agent: 'codex',
        attachmentCount: 0,
        attachmentDir: null,
        error: null
      }
    ]
  })

  const host = mockHost({ requests: { 'state.get': () => snap } })
  const view = await mount(panel, {
    host,
    locale: 'zh-CN',
    persisted: { plugin: { 'mail-trigger.tab': 'tasks', 'mail-trigger.locale': 'auto' } }
  })
  try {
    assert.ok(view.find({ text: /任务 \(2\)/ }))
    await view.press({ text: /已跳过 \(1\)/ })
    assert.ok(view.find({ text: /Re: \[Prod\] Checkout 500 ISSUE-88/ }))

    await view.select({ label: '界面语言' }, 'en')
    assert.equal(view.persisted.plugin['mail-trigger.locale'], 'en')
    assert.ok(view.find({ text: /Listening \(IDLE\)/ }))
    assert.ok(view.find({ text: /Tasks \(2\)/ }))

    await view.select({ label: 'UI Language' }, 'ja')
    assert.equal(view.persisted.plugin['mail-trigger.locale'], 'ja')
    assert.ok(view.find({ text: /監視中 \(IDLE\)/ }))
    assert.ok(view.find({ text: /タスク \(2\)/ }))

    await view.select({ label: '表示言語' }, 'ko')
    assert.equal(view.persisted.plugin['mail-trigger.locale'], 'ko')
    assert.ok(view.find({ text: /실시간 대기 중 \(IDLE\)/ }))
    assert.ok(view.find({ text: /작업 \(2\)/ }))

    await view.select({ label: 'UI 언어' }, 'zh-TW')
    assert.equal(view.persisted.plugin['mail-trigger.locale'], 'zh-TW')
    assert.ok(view.find({ text: /即時監聽中 \(IDLE\)/ }))
    assert.ok(view.find({ text: /任務 \(2\)/ }))

    await view.select({ label: '介面語言' }, 'de')
    assert.equal(view.persisted.plugin['mail-trigger.locale'], 'de')
    assert.ok(view.find({ text: /Aktiv \(IDLE\)/ }))
    assert.ok(view.find({ text: /Regeln \(0\)/ }))

    await view.select({ label: 'Sprache' }, 'zh-CN')
    assert.equal(view.persisted.plugin['mail-trigger.locale'], 'zh-CN')
    assert.ok(view.find({ text: /实时监听中 \(IDLE\)/ }))
    assert.deepEqual(view.errors, [])
    assert.deepEqual(view.warnings, [])
  } finally {
    await view.unmount()
  }
})

test('multi-mailbox list toggles, deletes, opens add-mailbox form, and binds rule to specific mailbox', async () => {
  const toggleCalls: Array<{ id?: string; enabled: boolean }> = []
  const savedRules: TriggerRule[] = []
  let snap = makeSnapshot({
    phase: 'listening',
    idleSupported: true,
    totalMaxConcurrent: 5,
    mailboxes: [
      makeMailboxSnapshot(
        {
          id: 'mb-work',
          label: '公司企业邮',
          enabled: true,
          preset: 'qiyealiyun',
          host: 'imap.qiye.aliyun.com',
          username: 'dev@company.com',
          maxConcurrent: 3
        },
        { phase: 'listening', hasPassword: true, idleSupported: true, cursor: { folder: 'INBOX', uidValidity: 2, lastUid: 120 } }
      ),
      makeMailboxSnapshot(
        {
          id: 'mb-gh',
          label: 'GitHub 个人邮',
          enabled: true,
          preset: '163',
          host: 'imap.163.com',
          username: 'oss@163.com',
          maxConcurrent: 2
        },
        { phase: 'listening', hasPassword: true, idleSupported: true, cursor: { folder: 'INBOX', uidValidity: 9, lastUid: 45 } }
      )
    ]
  })

  const host = mockHost({
    requests: {
      'state.get': () => snap,
      'mailbox.toggle': (input: { id?: string; enabled: boolean }) => {
        toggleCalls.push(input)
        snap = makeSnapshot({
          ...snap,
          mailboxes: snap.mailboxes.map((m) =>
            !input.id || m.config.id === input.id
              ? { ...m, config: { ...m.config, enabled: input.enabled }, phase: input.enabled ? 'listening' : 'paused' }
              : m
          )
        })
        return snap
      },
      'rule.save': ({ rule }: { rule: TriggerRule }) => {
        savedRules.push(rule)
        snap = makeSnapshot({ ...snap, rules: [...snap.rules, rule] })
        return snap
      }
    }
  })

  const view = await mount(panel, {
    host,
    locale: 'zh-CN',
    persisted: { plugin: { 'mail-trigger.tab': 'mailbox' } }
  })
  try {
    assert.ok(view.find({ text: /公司企业邮/ }))
    assert.ok(view.find({ text: /GitHub 个人邮/ }))
    assert.ok(view.find({ text: /2\/2 个邮箱运行中/ }))

    await view.press({ label: '启用邮箱 GitHub 个人邮' })
    assert.deepEqual(toggleCalls, [{ id: 'mb-gh', enabled: false }])

    await view.press({ text: '添加邮箱' })
    assert.ok(view.find({ label: '邮箱备注名称（可选）' }))
    await view.press({ text: '返回列表' })
    assert.ok(view.find({ text: /公司企业邮/ }))

    // 切到规则页新建规则并绑定到 mb-gh
    await view.select({ label: 'Mail Trigger 功能区' }, 'rules')
    await view.press({ text: '新建规则' })
    await view.type({ label: '规则名称' }, 'GitHub OSS', { replace: true })
    await view.select({ label: '监听邮箱来源' }, 'mb-gh')
    await view.type({ label: '发件人白名单' }, 'notifications@github.com', { replace: true })
    await view.press({ text: '保存规则' })

    assert.equal(savedRules.length, 1)
    assert.equal(savedRules[0].mailboxId, 'mb-gh')
    assert.ok(view.find({ text: /GitHub 个人邮/ }))
    assert.deepEqual(view.errors, [])
    assert.deepEqual(view.warnings, [])
  } finally {
    await view.unmount()
  }
})

test('mailbox editor detects system proxy and saves proxyUrl', async () => {
  let snap = makeSnapshot()
  const connectPayloads: Array<{ mailbox: MailboxConfig }> = []

  const host = mockHost({
    requests: {
      'state.get': () => snap,
      'proxy.detect': () => ({ proxyUrl: 'socks5://127.0.0.1:7897', source: 'macos' as const }),
      'mailbox.connectAndSave': (input: { mailbox: MailboxConfig }) => {
        connectPayloads.push(input)
        snap = makeSnapshot({
          phase: 'listening',
          mailboxes: [makeMailboxSnapshot(input.mailbox, { phase: 'listening', hasPassword: true })]
        })
        return {
          ok: true,
          test: {
            ok: true,
            folder: 'INBOX',
            uidValidity: 1,
            uidNext: 2,
            exists: 1,
            idleSupported: true,
            latencyMs: 12,
            error: null
          },
          snapshot: snap,
          friendlyError: null
        }
      }
    }
  })

  const view = await mount(panel, {
    host,
    locale: 'zh-CN',
    persisted: { plugin: { 'mail-trigger.tab': 'mailbox' } }
  })
  try {
    await view.type({ label: '邮箱地址' }, 'dengsixue@gmail.com', { replace: true })
    await view.type({ label: '应用专用密码 / 授权码' }, 'app-pass', { replace: true })
    await view.toggle({ label: /高级连接参数/ })
    await view.press({ text: '识别系统代理' })
    assert.equal(view.valueOf({ label: '代理地址' }), 'socks5://127.0.0.1:7897')

    await view.press({ text: '验证并保存启用' })
    assert.equal(connectPayloads.length, 1)
    assert.equal(connectPayloads[0].mailbox.proxyUrl, 'socks5://127.0.0.1:7897')
    assert.deepEqual(view.errors, [])
  } finally {
    await view.unmount()
  }
})

test('panel persists snapshot across remounts and handles delayed state.get cleanly', async () => {
  const cachedSnap = makeSnapshot({
    phase: 'listening',
    idleSupported: true,
    mailboxes: [
      makeMailboxSnapshot(
        {
          id: 'mb-cached',
          label: 'Cached Mail',
          enabled: true,
          preset: 'qiyealiyun',
          host: 'imap.qiye.aliyun.com',
          username: 'cached@company.com'
        },
        { phase: 'listening', hasPassword: true, idleSupported: true }
      )
    ]
  })
  const freshSnap = makeSnapshot({
    ...cachedSnap,
    lastCheckAt: '2026-12-15T10:30:00.000Z'
  })

  const firstHost = mockHost({
    requests: {
      'state.get': () => cachedSnap
    }
  })
  const firstView = await mount(panel, {
    host: firstHost,
    locale: 'zh-CN',
    persisted: { plugin: { 'mail-trigger.tab': 'tasks' } }
  })
  let savedPersistedPlugin: Record<string, unknown>
  try {
    savedPersistedPlugin = firstView.persisted.plugin
    assert.ok(savedPersistedPlugin['mail-trigger.snapshot'])
    assert.deepEqual(firstView.errors, [])
  } finally {
    await firstView.unmount()
  }

  // 模拟切换侧栏页签后重新挂载：先从 plugin persisted 恢复缓存快照，再异步完成 state.get 刷新
  const secondHost = mockHost({
    requests: {
      'state.get': () =>
        new Promise<PluginSnapshot>((resolve) => {
          setTimeout(() => resolve(freshSnap), 15)
        })
    }
  })
  const secondView = await mount(panel, {
    host: secondHost,
    locale: 'zh-CN',
    persisted: { plugin: savedPersistedPlugin }
  })
  try {
    assert.equal(secondView.find({ label: /正在同步邮箱状态/ }), null)
    assert.ok(secondView.find({ text: /实时监听中 \(IDLE\)/ }))
    assert.deepEqual(secondView.errors, [])
    assert.deepEqual(secondView.warnings, [])
  } finally {
    await secondView.unmount()
  }
})
