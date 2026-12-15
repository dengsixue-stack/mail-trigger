/**
 * Mail Trigger 后台 Worker 主程序
 *
 * 负责安全持久化管理（密码仅存系统钥匙串 orca.secrets）、IMAP IDLE/轮询连接维护、
 * 两阶段邮件筛选、任务去重、附件落盘与通过 workspace.create 唤醒 Orca Agent。
 */
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { JsonValue, OrcaWorkerApi } from 'orca/worker'
import { discoverMailboxByEmail } from './discover.ts'
import { ImapClient } from './imap.ts'
import type { ImapExamineResult, ImapIdleResult } from './imap.ts'
import './protocol.ts'
import type {
  CheckNowResult,
  MailboxConnectAndSaveResult,
  RuleDryRunResult
} from './protocol.ts'
import {
  buildAgentPrompt,
  buildWorkspaceName,
  deriveDedupKey,
  findMatchingRule,
  headerPotentiallyMatchesRule,
  matchEmailToRule,
  validateMailbox,
  validateRule
} from './rules.ts'
import type {
  DispatchedTask,
  ImapCursorState,
  ImapTestResult,
  MailboxConfig,
  MailPhase,
  ParsedEmail,
  ParsedEmailHeader,
  PluginSnapshot,
  ProjectSummary,
  ProviderPresetId,
  TriggerRule
} from './types.ts'
import { PROVIDER_PRESETS } from './types.ts'

const STORAGE_KEYS = {
  mailbox: 'mailbox.config',
  rules: 'rules.list',
  cursor: 'cursor.state',
  tasks: 'tasks.list'
} as const

const SECRET_KEYS = {
  password: 'imap.password'
} as const

const STATUS_BAR_ID = 'mail-status'
const MAX_TASKS_HISTORY = 100
const MAX_PROCESSED_KEYS = 500
const MAX_UIDS_PER_BATCH = 40
const BACKOFF_SCHEDULE_MS = [5_000, 15_000, 45_000, 120_000, 300_000]

/** IMAP 客户端最小抽象，便于测试替身与真实 socket 实现互换 */
export type ImapSessionLike = {
  readonly supportsIdle: boolean
  connect(): Promise<void>
  login(username: string, password: string, sendImapId: boolean): Promise<void>
  examine(folder: string): Promise<ImapExamineResult>
  searchUidsAfter(afterUid: number): Promise<number[]>
  fetchHeaders(uids: number[]): Promise<ParsedEmailHeader[]>
  fetchFullMessage(uid: number): Promise<ParsedEmail | null>
  idle(signal: AbortSignal, timeoutMs?: number): Promise<ImapIdleResult>
  close(): Promise<void>
  destroy(): void
}

export type MailTriggerDeps = {
  createImapClient?: (config: MailboxConfig) => ImapSessionLike
  tempRootDir?: string
  backoffMs?: readonly number[]
  idleRefreshMs?: number
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>
}

export function createDefaultMailbox(): MailboxConfig {
  return {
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
    allowSelfSignedCert: false
  }
}

function defaultCursor(folder = 'INBOX'): ImapCursorState {
  return {
    folder,
    uidValidity: 0,
    lastUid: 0,
    processedKeys: []
  }
}

/** 根据预设规范化端口/TLS/ID 开关 */
function normalizeMailboxConfig(raw: MailboxConfig): MailboxConfig {
  const preset = raw.preset in PROVIDER_PRESETS ? raw.preset : 'custom'
  return {
    enabled: Boolean(raw.enabled),
    preset,
    host: String(raw.host ?? '').trim(),
    port: Number(raw.port) || 993,
    tlsMode: raw.tlsMode === 'starttls' || raw.tlsMode === 'plain' ? raw.tlsMode : 'tls',
    username: String(raw.username ?? '').trim(),
    folder: String(raw.folder ?? '').trim() || 'INBOX',
    pollIntervalSec: Math.min(3600, Math.max(10, Math.round(Number(raw.pollIntervalSec) || 60))),
    maxConcurrent: Math.min(20, Math.max(1, Math.round(Number(raw.maxConcurrent) || 3))),
    sendImapId: Boolean(raw.sendImapId),
    allowSelfSignedCert: Boolean(raw.allowSelfSignedCert)
  }
}

function normalizeRule(raw: TriggerRule): TriggerRule {
  return {
    id: String(raw.id || '').trim() || `rule-${Date.now()}`,
    name: String(raw.name ?? '').trim(),
    enabled: Boolean(raw.enabled),
    projectId: String(raw.projectId ?? '').trim(),
    projectName: String(raw.projectName ?? '').trim(),
    hostId: raw.hostId ?? null,
    baseBranch: String(raw.baseBranch ?? '').trim(),
    agent: String(raw.agent ?? '').trim(),
    executionMode: raw.executionMode === 'auto-fix' ? 'auto-fix' : 'plan-first',
    openWorkspace: Boolean(raw.openWorkspace),
    allowedSenders: Array.isArray(raw.allowedSenders)
      ? raw.allowedSenders.map((s) => String(s).trim().toLowerCase()).filter(Boolean)
      : [],
    subjectKeywords: Array.isArray(raw.subjectKeywords)
      ? raw.subjectKeywords.map((s) => String(s).trim()).filter(Boolean)
      : [],
    bodyKeywords: Array.isArray(raw.bodyKeywords)
      ? raw.bodyKeywords.map((s) => String(s).trim()).filter(Boolean)
      : [],
    dedupRegex: String(raw.dedupRegex ?? '').trim(),
    promptTemplate: String(raw.promptTemplate ?? '')
  }
}

function createHostError(code: string, message: string): Error & { code: string } {
  const err = new Error(message) as Error & { code: string }
  err.code = code
  return err
}

function defaultSleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  return new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      resolve()
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

export type MailTriggerController = {
  start(): Promise<void>
  stop(): Promise<void>
  getSnapshot(): Promise<PluginSnapshot>
  checkNow(): Promise<CheckNowResult>
}

/**
 * 构建可独立测试与运行的 Mail Trigger 控制器
 */
export function createMailTriggerController(
  orca: OrcaWorkerApi,
  deps: MailTriggerDeps = {}
): MailTriggerController {
  const tempRootDir = deps.tempRootDir ?? os.tmpdir()
  const backoffMs = deps.backoffMs ?? BACKOFF_SCHEDULE_MS
  const idleRefreshMs = deps.idleRefreshMs ?? 15 * 60 * 1000
  const sleepFn = deps.sleep ?? defaultSleep
  const createImapClient =
    deps.createImapClient ??
    ((cfg: MailboxConfig) =>
      new ImapClient({
        host: cfg.host,
        port: cfg.port,
        tlsMode: cfg.tlsMode,
        allowSelfSignedCert: cfg.allowSelfSignedCert
      }))

  let mailbox: MailboxConfig = createDefaultMailbox()
  let rules: TriggerRule[] = []
  let cursor: ImapCursorState = defaultCursor()
  let tasks: DispatchedTask[] = []
  let hasPassword = false
  let secretProtection: 'os-keyring' | 'unavailable' = 'os-keyring'
  let phase: MailPhase = 'unconfigured'
  let lastCheckAt: string | null = null
  let lastSuccessAt: string | null = null
  let lastError: string | null = null
  let idleSupported: boolean | null = null
  let cachedProjects: ProjectSummary[] = []
  let activeWorktreeCount = 0

  let loopController: AbortController | null = null
  let loopTask: Promise<void> | null = null
  let activeIdleClient: ImapSessionLike | null = null
  let cycleLock: Promise<unknown> = Promise.resolve()
  let stopped = false

  /** 串行化共享连接或游标写操作 */
  function withCycleLock<T>(fn: () => Promise<T>): Promise<T> {
    const next = cycleLock.then(fn, fn)
    cycleLock = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }

  async function loadPersistedState(): Promise<void> {
    const [rawMailbox, rawRules, rawCursor, rawTasks, secretVal] = await Promise.all([
      orca.storage.get(STORAGE_KEYS.mailbox),
      orca.storage.get(STORAGE_KEYS.rules),
      orca.storage.get(STORAGE_KEYS.cursor),
      orca.storage.get(STORAGE_KEYS.tasks),
      orca.secrets.get(SECRET_KEYS.password).catch(() => null)
    ])

    if (rawMailbox && typeof rawMailbox === 'object' && !Array.isArray(rawMailbox)) {
      mailbox = normalizeMailboxConfig(rawMailbox as MailboxConfig)
    }
    if (Array.isArray(rawRules)) {
      rules = (rawRules as TriggerRule[]).map(normalizeRule)
    }
    if (rawCursor && typeof rawCursor === 'object' && !Array.isArray(rawCursor)) {
      const c = rawCursor as Partial<ImapCursorState>
      cursor = {
        folder: String(c.folder || mailbox.folder || 'INBOX'),
        uidValidity: Number(c.uidValidity) || 0,
        lastUid: Number(c.lastUid) || 0,
        processedKeys: Array.isArray(c.processedKeys)
          ? c.processedKeys.map((k) => String(k)).slice(-MAX_PROCESSED_KEYS)
          : []
      }
    }
    if (Array.isArray(rawTasks)) {
      tasks = (rawTasks as DispatchedTask[]).slice(0, MAX_TASKS_HISTORY)
    }
    hasPassword = Boolean(secretVal && secretVal.length > 0)

    try {
      const prot = await orca.host.call('secrets.protection', undefined)
      secretProtection = prot.status === 'unavailable' ? 'unavailable' : 'os-keyring'
    } catch {
      secretProtection = 'os-keyring'
    }
  }

  async function persistCursor(): Promise<void> {
    cursor.processedKeys = cursor.processedKeys.slice(-MAX_PROCESSED_KEYS)
    await orca.storage.set(STORAGE_KEYS.cursor, cursor as JsonValue)
  }

  async function persistTasks(): Promise<void> {
    tasks = tasks.slice(0, MAX_TASKS_HISTORY)
    await orca.storage.set(STORAGE_KEYS.tasks, tasks as JsonValue)
  }

  async function refreshHostContext(): Promise<void> {
    try {
      const projRes = await orca.host.call('project.list', undefined)
      cachedProjects = projRes.projects
        .filter((p) => !p.hidden)
        .map((p) => ({
          id: p.id,
          name: p.name,
          kind: p.kind,
          hostId: p.hostId,
          path: p.path
        }))
    } catch {
      // 保留上次缓存的项目列表
    }

    try {
      const wsRes = await orca.host.call('workspace.list', { includeStatus: true })
      const byId = new Map(wsRes.workspaces.map((w) => [w.id, w]))
      let workingCount = 0
      let taskStatusChanged = false

      for (const ws of wsRes.workspaces) {
        if (ws.status?.state === 'working' || ws.status?.state === 'permission') {
          workingCount += 1
        }
      }
      activeWorktreeCount = workingCount

      for (const task of tasks) {
        if (!task.workspaceId || task.status === 'failed' || task.status === 'duplicate_skipped') {
          continue
        }
        const live = byId.get(task.workspaceId)
        if (!live || !live.status) continue
        const mappedStatus =
          live.status.state === 'working' || live.status.state === 'permission'
            ? 'working'
            : live.status.state === 'done'
              ? 'done'
              : task.status
        if (mappedStatus !== task.status) {
          task.status = mappedStatus
          taskStatusChanged = true
        }
      }
      if (taskStatusChanged) {
        await persistTasks()
      }
    } catch {
      // 忽略工作区列表瞬时读取失败
    }
  }

  function isConfigured(): boolean {
    return validateMailbox(mailbox).ok && hasPassword
  }

  function computeIdlePhase(): MailPhase {
    if (!isConfigured()) return 'unconfigured'
    if (!mailbox.enabled) return 'paused'
    return phase
  }

  function buildSnapshot(): PluginSnapshot {
    return {
      phase: computeIdlePhase(),
      hasPassword,
      secretProtection,
      mailbox: { ...mailbox },
      rules: rules.map((r) => ({ ...r })),
      cursor: {
        folder: cursor.folder,
        uidValidity: cursor.uidValidity,
        lastUid: cursor.lastUid
      },
      tasks: tasks.map((t) => ({ ...t })),
      projects: cachedProjects.map((p) => ({ ...p })),
      activeWorktreeCount,
      lastCheckAt,
      lastSuccessAt,
      lastError,
      idleSupported
    }
  }

  async function updateStatusBar(): Promise<void> {
    const currentPhase = computeIdlePhase()
    const enabledRulesCount = rules.filter((r) => r.enabled).length
    let text = 'Mail: Ready'
    let icon: 'zap' | 'pause' | 'warning' | 'bell' = 'zap'
    let tone: 'neutral' | 'accent' | 'warning' | 'danger' = 'neutral'

    switch (currentPhase) {
      case 'listening':
        text = `Mail: Listening (${enabledRulesCount})`
        icon = 'zap'
        tone = 'accent'
        break
      case 'polling':
      case 'connecting':
        text = 'Mail: Syncing'
        icon = 'bell'
        tone = 'neutral'
        break
      case 'backing_off':
      case 'error':
        text = 'Mail: Error'
        icon = 'warning'
        tone = 'danger'
        break
      case 'paused':
        text = 'Mail: Paused'
        icon = 'pause'
        tone = 'neutral'
        break
      default:
        text = 'Mail: Setup'
        icon = 'zap'
        tone = 'neutral'
        break
    }

    const tooltipParts = [
      `Mail Trigger (${currentPhase})`,
      mailbox.host ? `Server: ${mailbox.host}:${mailbox.port}/${mailbox.folder}` : 'Server not configured',
      `Rules: ${enabledRulesCount}/${rules.length}`,
      `Tasks: ${tasks.length}`
    ]
    if (lastError) tooltipParts.push(`Last error: ${lastError}`)

    try {
      await orca.host.call('statusBar.update', {
        id: STATUS_BAR_ID,
        text,
        icon,
        tone,
        tooltip: tooltipParts.join(' | '),
        visible: true
      })
    } catch {
      // 测试环境中若未启用状态栏可忽略
    }
  }

  function broadcastState(): void {
    const snap = buildSnapshot()
    try {
      orca.panels.post('state.changed', snap)
    } catch {
      // 无打开面板时忽略
    }
    void updateStatusBar()
  }

  /** 将附件写入系统临时目录下专属隔离目录，并返回绝对路径列表 */
  async function saveAttachmentsToTemp(taskId: string, email: ParsedEmail): Promise<{
    dir: string | null
    paths: string[]
  }> {
    if (email.attachments.length === 0) return { dir: null, paths: [] }
    const taskDir = path.join(tempRootDir, 'orca-mail-trigger', taskId)
    await fs.mkdir(taskDir, { recursive: true })
    const paths: string[] = []
    const usedNames = new Set<string>()

    for (const att of email.attachments) {
      let fileName = att.filename
      let counter = 2
      while (usedNames.has(fileName.toLowerCase())) {
        const ext = path.extname(att.filename)
        const base = ext ? att.filename.slice(0, -ext.length) : att.filename
        fileName = `${base}-${counter}${ext}`
        counter += 1
      }
      usedNames.add(fileName.toLowerCase())
      const fullPath = path.join(taskDir, fileName)
      await fs.writeFile(fullPath, att.content)
      paths.push(fullPath)
    }

    return { dir: taskDir, paths }
  }

  /** 对单个已连接并登录的 IMAP 会话执行一次增量扫描与任务派发 */
  async function syncWithSession(client: ImapSessionLike): Promise<{
    matchedCount: number
    dispatchedCount: number
    skippedCount: number
  }> {
    lastCheckAt = new Date().toISOString()
    idleSupported = client.supportsIdle

    const examineRes = await client.examine(mailbox.folder)
    if (cursor.folder !== examineRes.folder) {
      cursor = defaultCursor(examineRes.folder)
    }

    // 首次接入邮箱或服务端 UIDVALIDITY 重置时，将游标对齐到当前最新位置，避免导入历史存量邮件
    if (cursor.uidValidity === 0) {
      cursor.uidValidity = examineRes.uidValidity || 1
      cursor.lastUid = Math.max(0, examineRes.uidNext - 1)
      await persistCursor()
      lastSuccessAt = new Date().toISOString()
      lastError = null
      return { matchedCount: 0, dispatchedCount: 0, skippedCount: 0 }
    }

    if (examineRes.uidValidity > 0 && examineRes.uidValidity !== cursor.uidValidity) {
      cursor.uidValidity = examineRes.uidValidity
      cursor.lastUid = Math.max(0, examineRes.uidNext - 1)
      await persistCursor()
      lastSuccessAt = new Date().toISOString()
      lastError = null
      return { matchedCount: 0, dispatchedCount: 0, skippedCount: 0 }
    }

    const enabledRules = rules.filter((r) => r.enabled)
    const allNewUids = await client.searchUidsAfter(cursor.lastUid)
    if (allNewUids.length === 0) {
      lastSuccessAt = new Date().toISOString()
      lastError = null
      return { matchedCount: 0, dispatchedCount: 0, skippedCount: 0 }
    }

    const batchUids = allNewUids.slice(0, MAX_UIDS_PER_BATCH)
    if (enabledRules.length === 0) {
      // 没有启用规则时仍前移游标，避免停用规则期间积压邮件在重新启用后突然补发
      cursor.lastUid = batchUids[batchUids.length - 1]
      await persistCursor()
      lastSuccessAt = new Date().toISOString()
      lastError = null
      return { matchedCount: 0, dispatchedCount: 0, skippedCount: 0 }
    }

    const headers = await client.fetchHeaders(batchUids)
    const headerByUid = new Map(headers.map((h) => [h.uid, h]))
    await refreshHostContext()

    let existingWorkspaces: Array<{ id: string; name: string; status?: { state: string } }> = []
    try {
      const wsRes = await orca.host.call('workspace.list', { includeStatus: true })
      existingWorkspaces = wsRes.workspaces
    } catch {
      existingWorkspaces = []
    }
    const existingWorkspaceNames = new Set(existingWorkspaces.map((w) => w.name.toLowerCase()))
    const knownWorkspaceStates = new Map(
      existingWorkspaces.map((w) => [w.id, w.status?.state ?? 'active'])
    )

    let matchedCount = 0
    let dispatchedCount = 0
    let skippedCount = 0
    let cursorBlockedByThrottle = false

    const countRunningMailTasks = () => {
      let running = 0
      for (const task of tasks) {
        if (task.status === 'working') {
          running += 1
        } else if (task.status === 'dispatched' && task.workspaceId) {
          const st = knownWorkspaceStates.get(task.workspaceId)
          if (st === 'working' || st === 'permission') running += 1
        }
      }
      return running
    }

    for (const uid of batchUids) {
      const header = headerByUid.get(uid)
      if (!header) {
        if (!cursorBlockedByThrottle) cursor.lastUid = Math.max(cursor.lastUid, uid)
        continue
      }

      const potentialRules = enabledRules.filter((r) => headerPotentiallyMatchesRule(header, r))
      if (potentialRules.length === 0) {
        if (!cursorBlockedByThrottle) cursor.lastUid = Math.max(cursor.lastUid, uid)
        continue
      }

      const fullEmail = await client.fetchFullMessage(uid)
      if (!fullEmail) {
        if (!cursorBlockedByThrottle) cursor.lastUid = Math.max(cursor.lastUid, uid)
        continue
      }

      const matchedRule = findMatchingRule(fullEmail, potentialRules)
      if (!matchedRule) {
        if (!cursorBlockedByThrottle) cursor.lastUid = Math.max(cursor.lastUid, uid)
        continue
      }

      matchedCount += 1
      const dedupKey = deriveDedupKey(fullEmail, matchedRule)
      const workspaceName = buildWorkspaceName(matchedRule, fullEmail, dedupKey)

      const alreadyProcessed =
        cursor.processedKeys.includes(dedupKey) ||
        existingWorkspaceNames.has(workspaceName.toLowerCase())

      if (alreadyProcessed) {
        skippedCount += 1
        tasks.unshift({
          id: `task-${Date.now()}-${uid}`,
          dedupKey,
          uid,
          messageId: fullEmail.messageId,
          ruleId: matchedRule.id,
          ruleName: matchedRule.name,
          projectId: matchedRule.projectId,
          projectName: matchedRule.projectName,
          workspaceId: null,
          workspaceName,
          subject: fullEmail.subject || '(无主题)',
          sender: fullEmail.fromAddress || 'unknown',
          receivedAt: fullEmail.date || new Date().toISOString(),
          createdAt: new Date().toISOString(),
          status: 'duplicate_skipped',
          agent: matchedRule.agent || null,
          attachmentCount: fullEmail.attachments.length,
          attachmentDir: null,
          error: null
        })
        if (!cursorBlockedByThrottle) cursor.lastUid = Math.max(cursor.lastUid, uid)
        continue
      }

      if (countRunningMailTasks() >= mailbox.maxConcurrent) {
        // 达到并发上限：停在当前 UID 之前，等待下个周期释放工作区后再处理
        cursorBlockedByThrottle = true
        break
      }

      const taskId = `mail-${uid}-${Date.now().toString(36)}`
      let attachmentDir: string | null = null
      let attachmentPaths: string[] = []
      try {
        const saved = await saveAttachmentsToTemp(taskId, fullEmail)
        attachmentDir = saved.dir
        attachmentPaths = saved.paths
      } catch {
        attachmentPaths = []
      }

      const projectMeta = cachedProjects.find((p) => p.id === matchedRule.projectId)
      const targetHostId = matchedRule.hostId ?? projectMeta?.hostId ?? undefined
      const prompt = buildAgentPrompt(matchedRule, fullEmail, attachmentPaths)

      try {
        const agentName = matchedRule.agent.trim()
        const createParams: {
          projectId: string
          hostId?: string
          name: string
          baseBranch?: string
          agent?: string
          prompt?: string
          open: boolean
        } = {
          projectId: matchedRule.projectId,
          name: workspaceName,
          open: matchedRule.openWorkspace
        }
        if (targetHostId) createParams.hostId = targetHostId
        if (matchedRule.baseBranch.trim()) createParams.baseBranch = matchedRule.baseBranch.trim()
        // Orca 宿主规定 workspace.create 传入 prompt 时必须显式指定 agent
        if (agentName) {
          createParams.agent = agentName
          createParams.prompt = prompt
        }

        const created = await orca.host.call('workspace.create', createParams)

        dispatchedCount += 1
        existingWorkspaceNames.add(workspaceName.toLowerCase())
        knownWorkspaceStates.set(created.workspaceId, 'working')
        cursor.processedKeys.push(dedupKey)
        if (!cursorBlockedByThrottle) cursor.lastUid = Math.max(cursor.lastUid, uid)

        tasks.unshift({
          id: taskId,
          dedupKey,
          uid,
          messageId: fullEmail.messageId,
          ruleId: matchedRule.id,
          ruleName: matchedRule.name,
          projectId: matchedRule.projectId,
          projectName: projectMeta?.name ?? matchedRule.projectName,
          workspaceId: created.workspaceId,
          workspaceName,
          subject: fullEmail.subject || '(无主题)',
          sender: fullEmail.fromAddress || 'unknown',
          receivedAt: fullEmail.date || new Date().toISOString(),
          createdAt: new Date().toISOString(),
          status: 'dispatched',
          agent: matchedRule.agent || null,
          attachmentCount: attachmentPaths.length,
          attachmentDir,
          error: null
        })

        await orca.host
          .call('notifications.show', {
            title: `Mail Trigger → ${matchedRule.name}`,
            body: `${fullEmail.subject || '(无主题)'} (${fullEmail.fromAddress})`
          })
          .catch(() => undefined)
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        tasks.unshift({
          id: taskId,
          dedupKey,
          uid,
          messageId: fullEmail.messageId,
          ruleId: matchedRule.id,
          ruleName: matchedRule.name,
          projectId: matchedRule.projectId,
          projectName: matchedRule.projectName,
          workspaceId: null,
          workspaceName,
          subject: fullEmail.subject || '(无主题)',
          sender: fullEmail.fromAddress || 'unknown',
          receivedAt: fullEmail.date || new Date().toISOString(),
          createdAt: new Date().toISOString(),
          status: 'failed',
          agent: matchedRule.agent || null,
          attachmentCount: attachmentPaths.length,
          attachmentDir,
          error: message
        })
        // 失败邮件不重复死循环重试同一失败消息，前移游标并在任务列表中展示错误原因
        if (!cursorBlockedByThrottle) cursor.lastUid = Math.max(cursor.lastUid, uid)
      }
    }

    await Promise.all([persistCursor(), persistTasks()])
    lastSuccessAt = new Date().toISOString()
    lastError = null
    return { matchedCount, dispatchedCount, skippedCount }
  }

  /** 以短连接执行一次性检查（供手动 Check Now 或单元测试使用） */
  async function checkOnceStandalone(): Promise<CheckNowResult> {
    return withCycleLock(async () => {
      await refreshHostContext()
      if (!isConfigured()) {
        phase = 'unconfigured'
        broadcastState()
        throw createHostError('invalid_params', 'Mailbox host, username, or password is incomplete')
      }

      const password = (await orca.secrets.get(SECRET_KEYS.password)) ?? ''
      if (!password) {
        hasPassword = false
        phase = 'unconfigured'
        broadcastState()
        throw createHostError('invalid_params', 'IMAP password is missing from OS keyring')
      }

      const previousPhase = phase
      phase = 'polling'
      broadcastState()

      const client = createImapClient(mailbox)
      try {
        await client.connect()
        await client.login(mailbox.username, password, mailbox.sendImapId)
        const outcome = await syncWithSession(client)
        phase = mailbox.enabled ? (client.supportsIdle ? 'listening' : 'polling') : 'paused'
        broadcastState()
        return {
          checkedAt: lastCheckAt ?? new Date().toISOString(),
          matchedCount: outcome.matchedCount,
          dispatchedCount: outcome.dispatchedCount,
          skippedCount: outcome.skippedCount,
          error: null,
          snapshot: buildSnapshot()
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        lastError = message
        phase = mailbox.enabled ? 'error' : previousPhase
        broadcastState()
        return {
          checkedAt: lastCheckAt ?? new Date().toISOString(),
          matchedCount: 0,
          dispatchedCount: 0,
          skippedCount: 0,
          error: message,
          snapshot: buildSnapshot()
        }
      } finally {
        await client.close().catch(() => client.destroy())
      }
    })
  }

  /** 长连接 IDLE + 定时兜底主循环，带指数退避 */
  async function runMonitorLoop(signal: AbortSignal): Promise<void> {
    let errorAttempt = 0

    while (!signal.aborted && !stopped && mailbox.enabled && isConfigured()) {
      const password = (await orca.secrets.get(SECRET_KEYS.password)) ?? ''
      if (!password) {
        hasPassword = false
        phase = 'unconfigured'
        broadcastState()
        return
      }

      const client = createImapClient(mailbox)
      activeIdleClient = client

      try {
        phase = 'connecting'
        broadcastState()

        await client.connect()
        await client.login(mailbox.username, password, mailbox.sendImapId)
        idleSupported = client.supportsIdle

        await withCycleLock(async () => {
          phase = 'polling'
          broadcastState()
          await syncWithSession(client)
        })
        errorAttempt = 0

        if (client.supportsIdle) {
          while (!signal.aborted && !stopped && mailbox.enabled) {
            phase = 'listening'
            broadcastState()
            const idleOutcome = await client.idle(signal, idleRefreshMs)
            if (signal.aborted || stopped || !mailbox.enabled || idleOutcome === 'aborted') {
              break
            }
            await withCycleLock(async () => {
              phase = 'polling'
              broadcastState()
              await syncWithSession(client)
            })
            if (idleOutcome === 'timeout') {
              // 每次 15 分钟 IDLE 刷新后顺带更新一次既有工作区状态
              await refreshHostContext()
              broadcastState()
            }
          }
        } else {
          // 服务器不支持 IDLE 时降级为同一连接或重连定时轮询
          phase = 'polling'
          broadcastState()
          await client.close().catch(() => client.destroy())
          activeIdleClient = null
          await sleepFn(mailbox.pollIntervalSec * 1000, signal)
          continue
        }
      } catch (err) {
        if (signal.aborted || stopped || !mailbox.enabled) break
        const message = err instanceof Error ? err.message : String(err)
        lastError = message
        const delayMs = backoffMs[Math.min(errorAttempt, backoffMs.length - 1)] ?? 30_000
        errorAttempt += 1
        phase = 'backing_off'
        broadcastState()
        await client.close().catch(() => client.destroy())
        activeIdleClient = null
        await sleepFn(delayMs, signal)
      } finally {
        if (activeIdleClient === client) {
          activeIdleClient = null
        }
        await client.close().catch(() => client.destroy())
      }
    }

    if (!stopped) {
      phase = computeIdlePhase()
      broadcastState()
    }
  }

  async function stopBackgroundLoop(): Promise<void> {
    const prevController = loopController
    const prevTask = loopTask
    loopController = null
    loopTask = null

    if (prevController) prevController.abort()
    if (activeIdleClient) {
      activeIdleClient.destroy()
      activeIdleClient = null
    }
    if (prevTask) {
      await prevTask.catch(() => undefined)
    }
  }

  async function restartBackgroundLoop(): Promise<void> {
    await stopBackgroundLoop()
    if (stopped) return

    if (!isConfigured()) {
      phase = 'unconfigured'
      broadcastState()
      return
    }
    if (!mailbox.enabled) {
      phase = 'paused'
      broadcastState()
      return
    }

    const controller = new AbortController()
    loopController = controller
    loopTask = runMonitorLoop(controller.signal)
  }

  async function runImapReadonlyTest(candidate: MailboxConfig, pwd: string): Promise<ImapTestResult> {
    const started = Date.now()
    const client = createImapClient(candidate)
    try {
      await client.connect()
      await client.login(candidate.username, pwd, candidate.sendImapId)
      const ex = await client.examine(candidate.folder)
      return {
        ok: true,
        folder: ex.folder,
        uidValidity: ex.uidValidity,
        uidNext: ex.uidNext,
        exists: ex.exists,
        idleSupported: client.supportsIdle,
        latencyMs: Date.now() - started,
        error: null
      }
    } catch (err) {
      return {
        ok: false,
        folder: candidate.folder,
        uidValidity: 0,
        uidNext: 0,
        exists: 0,
        idleSupported: false,
        latencyMs: Date.now() - started,
        error: err instanceof Error ? err.message : String(err)
      }
    } finally {
      await client.close().catch(() => client.destroy())
    }
  }

  function formatFriendlyImapError(
    rawError: string,
    presetId: ProviderPresetId,
    locale: 'zh' | 'en' = 'zh'
  ): string {
    const lower = rawError.toLowerCase()
    const preset = PROVIDER_PRESETS[presetId]
    if (locale === 'en') {
      const hintEn = preset?.hintEn
      if (lower.includes('unsafe login')) {
        return 'Server rejected unsafe client login (Unsafe Login). Keep "Send RFC 2971 IMAP ID" enabled.'
      }
      if (
        lower.includes('authenticationfailed') ||
        lower.includes('invalid credentials') ||
        lower.includes('auth') ||
        lower.includes('login failed') ||
        lower.includes('application-specific password') ||
        lower.includes('password')
      ) {
        return hintEn
          ? `Authentication failed (use an App Password instead of your web password): ${hintEn} (${rawError})`
          : `Authentication failed. Check username and App Password (${rawError}).`
      }
      if (lower.includes('enotfound') || lower.includes('eai_again')) {
        return `Could not resolve IMAP hostname (${rawError}).`
      }
      if (lower.includes('timed out') || lower.includes('etimedout') || lower.includes('econnrefused')) {
        return `Connection timed out or refused. Verify host, port (993 TLS / 143 STARTTLS), and firewall (${rawError}).`
      }
      if (lower.includes('cert') || lower.includes('tls') || lower.includes('ssl')) {
        return `TLS handshake failed. For self-signed mail servers, enable self-signed certs in Advanced Settings (${rawError}).`
      }
      return rawError || 'IMAP connection failed.'
    }

    const presetHint = preset?.hintZh
    if (lower.includes('unsafe login')) {
      return '服务器拒绝不安全客户端标识（Unsafe Login），请确认已启用 IMAP 并保留「发送 RFC 2971 IMAP ID」开启。'
    }
    if (
      lower.includes('authenticationfailed') ||
      lower.includes('invalid credentials') ||
      lower.includes('auth') ||
      lower.includes('login failed') ||
      lower.includes('application-specific password') ||
      lower.includes('password')
    ) {
      return presetHint
        ? `登录认证失败（请使用客户端授权码/应用专用密码而非网页密码）：${presetHint}（原始错误：${rawError}）`
        : `账号或授权码认证失败，请确认使用 IMAP 授权码/应用专用密码（原始错误：${rawError}）。`
    }
    if (lower.includes('enotfound') || lower.includes('eai_again')) {
      return `无法解析 IMAP 服务器地址，请检查域名拼写与网络连通性（${rawError}）。`
    }
    if (lower.includes('timed out') || lower.includes('etimedout') || lower.includes('econnrefused')) {
      return `连接 IMAP 服务器超时或被拒绝，请检查服务器地址、端口（993 SSL / 143 STARTTLS）及防火墙设置（${rawError}）。`
    }
    if (lower.includes('cert') || lower.includes('tls') || lower.includes('ssl')) {
      return `TLS 安全握手失败，若是内网自建邮局可在高级设置勾选「允许自签名证书」（${rawError}）。`
    }
    return rawError || 'IMAP 连接失败，请检查服务器设置与网络状态。'
  }

  async function persistMailboxWithCursorReset(
    nextMailbox: MailboxConfig,
    password?: string,
    clearPassword?: boolean
  ): Promise<void> {
    if (clearPassword) {
      await orca.secrets.delete(SECRET_KEYS.password)
      hasPassword = false
    } else if (typeof password === 'string' && password.length > 0) {
      await orca.secrets.set(SECRET_KEYS.password, password)
      hasPassword = true
    }

    const identityChanged =
      nextMailbox.host !== mailbox.host ||
      nextMailbox.username !== mailbox.username ||
      nextMailbox.folder !== mailbox.folder
    if (identityChanged) {
      cursor = {
        folder: nextMailbox.folder,
        uidValidity: 0,
        lastUid: 0,
        processedKeys: cursor.processedKeys
      }
      await persistCursor()
    }

    mailbox = nextMailbox
    lastError = null
    await orca.storage.set(STORAGE_KEYS.mailbox, mailbox as JsonValue)
  }

  function registerHandlers(): void {
    orca.panels.handle('state.get', async () => {
      await refreshHostContext()
      return buildSnapshot()
    })

    orca.panels.handle('mailbox.discover', async (input) => {
      return await discoverMailboxByEmail(input.email)
    })

    orca.panels.handle('mailbox.save', async (input) => {
      const nextMailbox = normalizeMailboxConfig(input.mailbox)
      const validation = validateMailbox(nextMailbox)
      if (!validation.ok) {
        throw createHostError('invalid_params', validation.errors.join('; '))
      }

      await persistMailboxWithCursorReset(nextMailbox, input.password, input.clearPassword)
      await restartBackgroundLoop()
      return buildSnapshot()
    })

    orca.panels.handle('mailbox.test', async (input) => {
      const locale = input.locale === 'en' ? 'en' : 'zh'
      const candidate = normalizeMailboxConfig(input.mailbox)
      const validation = validateMailbox(candidate)
      if (!validation.ok) {
        return {
          ok: false,
          folder: candidate.folder,
          uidValidity: 0,
          uidNext: 0,
          exists: 0,
          idleSupported: false,
          latencyMs: 0,
          error: validation.errors.join('; ')
        } satisfies ImapTestResult
      }

      const pwd =
        typeof input.password === 'string' && input.password.length > 0
          ? input.password
          : ((await orca.secrets.get(SECRET_KEYS.password)) ?? '')

      if (!pwd) {
        return {
          ok: false,
          folder: candidate.folder,
          uidValidity: 0,
          uidNext: 0,
          exists: 0,
          idleSupported: false,
          latencyMs: 0,
          error:
            locale === 'en'
              ? 'Enter an App Password or save credentials before testing'
              : '请输入邮箱密码 / 授权码，或先保存后再测试'
        } satisfies ImapTestResult
      }

      return await runImapReadonlyTest(candidate, pwd)
    })

    orca.panels.handle('mailbox.connectAndSave', async (input) => {
      const locale = input.locale === 'en' ? 'en' : 'zh'
      let candidate = normalizeMailboxConfig(input.mailbox)
      if (!candidate.host && candidate.username.includes('@')) {
        const discovered = await discoverMailboxByEmail(candidate.username)
        if (discovered.found && discovered.host) {
          candidate = normalizeMailboxConfig({
            ...candidate,
            preset: discovered.preset,
            host: discovered.host,
            port: discovered.port,
            tlsMode: discovered.tlsMode,
            sendImapId: discovered.sendImapId
          })
        }
      }

      const validation = validateMailbox(candidate)
      if (!validation.ok) {
        const errMsg = validation.errors.join('; ')
        const failTest: ImapTestResult = {
          ok: false,
          folder: candidate.folder,
          uidValidity: 0,
          uidNext: 0,
          exists: 0,
          idleSupported: false,
          latencyMs: 0,
          error: errMsg
        }
        return {
          ok: false,
          test: failTest,
          snapshot: buildSnapshot(),
          friendlyError: errMsg
        } satisfies MailboxConnectAndSaveResult
      }

      const pwd =
        typeof input.password === 'string' && input.password.length > 0
          ? input.password
          : ((await orca.secrets.get(SECRET_KEYS.password)) ?? '')

      if (!pwd) {
        const failTest: ImapTestResult = {
          ok: false,
          folder: candidate.folder,
          uidValidity: 0,
          uidNext: 0,
          exists: 0,
          idleSupported: false,
          latencyMs: 0,
          error: 'Missing IMAP password'
        }
        return {
          ok: false,
          test: failTest,
          snapshot: buildSnapshot(),
          friendlyError:
            locale === 'en'
              ? 'Please enter your App Password / auth code before connecting.'
              : '请输入邮箱应用专用密码 / 授权码后再连接。'
        } satisfies MailboxConnectAndSaveResult
      }

      const test = await runImapReadonlyTest(candidate, pwd)
      if (!test.ok) {
        return {
          ok: false,
          test,
          snapshot: buildSnapshot(),
          friendlyError: formatFriendlyImapError(test.error ?? '', candidate.preset, locale)
        } satisfies MailboxConnectAndSaveResult
      }

      const finalMailbox = normalizeMailboxConfig({
        ...candidate,
        enabled: input.enableOnSuccess ?? true
      })
      await persistMailboxWithCursorReset(finalMailbox, input.password, false)
      await restartBackgroundLoop()
      return {
        ok: true,
        test,
        snapshot: buildSnapshot(),
        friendlyError: null
      } satisfies MailboxConnectAndSaveResult
    })

    orca.panels.handle('mailbox.toggle', async (input) => {
      mailbox = { ...mailbox, enabled: Boolean(input.enabled) }
      await orca.storage.set(STORAGE_KEYS.mailbox, mailbox as JsonValue)
      await restartBackgroundLoop()
      return buildSnapshot()
    })

    orca.panels.handle('mailbox.checkNow', async () => {
      // 若正在 IDLE 长连接，临时唤醒一次单连接巡检并随后恢复监听，避免双连接冲突
      const wasRunning = Boolean(loopTask && mailbox.enabled && isConfigured())
      if (wasRunning) await stopBackgroundLoop()
      try {
        return await checkOnceStandalone()
      } finally {
        if (wasRunning && !stopped) {
          await restartBackgroundLoop()
        }
      }
    })

    orca.panels.handle('rule.save', async (input) => {
      const normalized = normalizeRule(input.rule)
      const validation = validateRule(normalized)
      if (!validation.ok) {
        throw createHostError('invalid_params', validation.errors.join('; '))
      }
      const proj = cachedProjects.find((p) => p.id === normalized.projectId)
      if (proj) {
        normalized.projectName = proj.name
        normalized.hostId = proj.hostId
      }

      const idx = rules.findIndex((r) => r.id === normalized.id)
      if (idx >= 0) rules[idx] = normalized
      else rules.push(normalized)

      await orca.storage.set(STORAGE_KEYS.rules, rules as JsonValue)
      broadcastState()
      return buildSnapshot()
    })

    orca.panels.handle('rule.delete', async (input) => {
      rules = rules.filter((r) => r.id !== input.id)
      await orca.storage.set(STORAGE_KEYS.rules, rules as JsonValue)
      broadcastState()
      return buildSnapshot()
    })

    orca.panels.handle('rule.toggle', async (input) => {
      const target = rules.find((r) => r.id === input.id)
      if (!target) {
        throw createHostError('invalid_params', `Rule "${input.id}" not found`)
      }
      target.enabled = Boolean(input.enabled)
      await orca.storage.set(STORAGE_KEYS.rules, rules as JsonValue)
      broadcastState()
      return buildSnapshot()
    })

    orca.panels.handle('rule.test', async (input) => {
      const normalized = normalizeRule(input.rule)
      const syntheticEmail: ParsedEmail = {
        uid: 999,
        messageId: '<dry-run@mail-trigger.local>',
        subject: input.subject || '',
        fromName: '',
        fromAddress: (input.sender || '').trim().toLowerCase(),
        date: new Date().toISOString(),
        rawHeaders: {},
        textBody: input.body || '',
        htmlBody: '',
        attachments: []
      }
      const locale = input.locale === 'en' ? 'en' : 'zh'
      const match = matchEmailToRule(syntheticEmail, normalized, locale)
      const dedupKey = deriveDedupKey(syntheticEmail, normalized)
      const workspaceName = buildWorkspaceName(normalized, syntheticEmail, dedupKey)
      const promptPreview = buildAgentPrompt(normalized, syntheticEmail, [])
      const result: RuleDryRunResult = {
        matched: match.matched,
        reason: match.reason,
        dedupKey,
        workspaceName,
        promptPreview
      }
      return result
    })

    orca.panels.handle('task.openWorkspace', async (input) => {
      return await orca.host.call('workspace.open', { workspaceId: input.workspaceId })
    })

    orca.panels.handle('task.clearHistory', async () => {
      tasks = []
      await persistTasks()
      broadcastState()
      return buildSnapshot()
    })

    orca.commands.register('mailTrigger.toggleListen', async () => {
      mailbox = { ...mailbox, enabled: !mailbox.enabled }
      await orca.storage.set(STORAGE_KEYS.mailbox, mailbox as JsonValue)
      await restartBackgroundLoop()
      return mailbox.enabled ? 'Mail Trigger enabled' : 'Mail Trigger paused'
    })

    orca.commands.register('mailTrigger.checkNow', async () => {
      const wasRunning = Boolean(loopTask && mailbox.enabled && isConfigured())
      if (wasRunning) await stopBackgroundLoop()
      try {
        const res = await checkOnceStandalone()
        if (res.error) return `Mail check failed: ${res.error}`
        return `Checked mail: ${res.matchedCount} matched, ${res.dispatchedCount} dispatched, ${res.skippedCount} skipped`
      } finally {
        if (wasRunning && !stopped) await restartBackgroundLoop()
      }
    })

    orca.commands.register('mailTrigger.togglePanel', async () => {
      await orca.host.call('commands.run', { action: 'sidebar.right.toggle' }).catch(() => undefined)
      return 'Mail Trigger panel toggled'
    })
  }

  return {
    async start() {
      stopped = false
      await loadPersistedState()
      await refreshHostContext()
      registerHandlers()
      await restartBackgroundLoop()
    },
    async stop() {
      stopped = true
      await stopBackgroundLoop()
      await orca.host
        .call('statusBar.update', { id: STATUS_BAR_ID, visible: false })
        .catch(() => undefined)
    },
    async getSnapshot() {
      await refreshHostContext()
      return buildSnapshot()
    },
    async checkNow() {
      return checkOnceStandalone()
    }
  }
}

let activeController: MailTriggerController | null = null

/** 插件激活入口 */
export default async function activate(orca: OrcaWorkerApi): Promise<void> {
  const controller = createMailTriggerController(orca)
  activeController = controller
  await controller.start()
}

/** 插件卸载或重载时的清理入口 */
export async function deactivate(): Promise<void> {
  if (activeController) {
    await activeController.stop()
    activeController = null
  }
}
