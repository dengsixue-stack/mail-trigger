/**
 * Mail Trigger 后台 Worker 主程序（多邮箱并发架构）
 *
 * 负责安全持久化管理（密码仅存系统钥匙串 orca.secrets，按邮箱 ID 隔离）、
 * 多邮箱独立 IMAP IDLE/轮询连接维护、两阶段邮件筛选、任务去重、
 * 附件落盘与通过 workspace.create 唤醒 Orca Agent。
 */
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { JsonValue, OrcaWorkerApi } from 'orca/worker'
import { discoverMailboxByEmail } from './discover.ts'
import { getProviderHint, resolveLocale, tr, type UiLocale } from './i18n.ts'
import { ImapClient } from './imap.ts'
import type { ImapExamineResult, ImapIdleResult } from './imap.ts'
import { detectSystemProxy, sanitizeProxyString } from './proxy.ts'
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
  MailboxSnapshot,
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
  mailboxes: 'mailboxes.list',
  legacyMailbox: 'mailbox.config',
  rules: 'rules.list',
  cursors: 'cursors.map',
  legacyCursor: 'cursor.state',
  tasks: 'tasks.list'
} as const

const LEGACY_SECRET_PASSWORD_KEY = 'imap.password'
const DEFAULT_MIGRATED_MAILBOX_ID = 'mb-default'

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

/** 单个邮箱的运行时状态与独立监听协程句柄 */
type MailboxRuntime = {
  config: MailboxConfig
  hasPassword: boolean
  phase: MailPhase
  cursor: ImapCursorState
  lastCheckAt: string | null
  lastSuccessAt: string | null
  lastError: string | null
  idleSupported: boolean | null
  loopController: AbortController | null
  loopTask: Promise<void> | null
  activeIdleClient: ImapSessionLike | null
  cycleLock: Promise<unknown>
}

function secretKeyForMailbox(id: string): string {
  return `imap.password.${id}`
}

function generateMailboxId(): string {
  return `mb-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
}

export function createDefaultMailbox(id?: string): MailboxConfig {
  return {
    id: id?.trim() || generateMailboxId(),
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
    proxyUrl: ''
  }
}

/** 根据预设规范化邮箱配置及唯一 ID */
function normalizeMailboxConfig(raw: Partial<MailboxConfig>): MailboxConfig {
  const preset = raw.preset && raw.preset in PROVIDER_PRESETS ? raw.preset : 'custom'
  return {
    id: String(raw.id ?? '').trim() || generateMailboxId(),
    label: String(raw.label ?? '').trim(),
    enabled: Boolean(raw.enabled),
    preset,
    host: String(raw.host ?? '').trim(),
    port: Number(raw.port) || 993,
    tlsMode: raw.tlsMode === 'starttls' || raw.tlsMode === 'plain' ? raw.tlsMode : 'tls',
    username: String(raw.username ?? '').trim(),
    folder: String(raw.folder ?? '').trim() || 'INBOX',
    pollIntervalSec: Math.min(3600, Math.max(10, Math.round(Number(raw.pollIntervalSec) || 60))),
    maxConcurrent: Math.min(20, Math.max(1, Math.round(Number(raw.maxConcurrent) || 3))),
    sendImapId: raw.sendImapId === undefined ? true : Boolean(raw.sendImapId),
    allowSelfSignedCert: Boolean(raw.allowSelfSignedCert),
    proxyUrl: String(raw.proxyUrl ?? '').trim()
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

function normalizeCursor(raw: unknown, fallbackFolder: string): ImapCursorState {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return defaultCursor(fallbackFolder)
  }
  const c = raw as Partial<ImapCursorState>
  return {
    folder: String(c.folder || fallbackFolder || 'INBOX'),
    uidValidity: Number(c.uidValidity) || 0,
    lastUid: Number(c.lastUid) || 0,
    processedKeys: Array.isArray(c.processedKeys)
      ? c.processedKeys.map((k) => String(k)).slice(-MAX_PROCESSED_KEYS)
      : []
  }
}

function normalizeRule(raw: TriggerRule): TriggerRule {
  return {
    id: String(raw.id || '').trim() || `rule-${Date.now()}`,
    name: String(raw.name ?? '').trim(),
    enabled: Boolean(raw.enabled),
    mailboxId: String(raw.mailboxId ?? '').trim(),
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

function getMailboxDisplayName(cfg: MailboxConfig): string {
  return cfg.label.trim() || cfg.username.trim() || cfg.host.trim() || cfg.id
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
  checkNow(mailboxId?: string): Promise<CheckNowResult>
}

/**
 * 构建可独立测试与运行的多邮箱 Mail Trigger 控制器
 */
export function createMailTriggerController(
  orca: OrcaWorkerApi,
  deps: MailTriggerDeps = {}
): MailTriggerController {
  const tempRootDir = deps.tempRootDir ?? os.tmpdir()
  const backoffMs = deps.backoffMs ?? BACKOFF_SCHEDULE_MS
  const idleRefreshMs = deps.idleRefreshMs ?? 4 * 60 * 1000
  const sleepFn = deps.sleep ?? defaultSleep
  const createImapClient =
    deps.createImapClient ??
    ((cfg: MailboxConfig) =>
      new ImapClient({
        host: cfg.host,
        port: cfg.port,
        tlsMode: cfg.tlsMode,
        allowSelfSignedCert: cfg.allowSelfSignedCert,
        proxyUrl: cfg.proxyUrl
      }))

  let mailboxes: MailboxRuntime[] = []
  let rules: TriggerRule[] = []
  let tasks: DispatchedTask[] = []
  let secretProtection: 'os-keyring' | 'unavailable' = 'os-keyring'
  let cachedProjects: ProjectSummary[] = []
  let activeWorktreeCount = 0
  let dispatchLock: Promise<unknown> = Promise.resolve()
  let stopped = false

  function createRuntime(cfg: MailboxConfig, cursor?: ImapCursorState, hasPwd = false): MailboxRuntime {
    return {
      config: cfg,
      hasPassword: hasPwd,
      phase: 'unconfigured',
      cursor: cursor ?? defaultCursor(cfg.folder),
      lastCheckAt: null,
      lastSuccessAt: null,
      lastError: null,
      idleSupported: null,
      loopController: null,
      loopTask: null,
      activeIdleClient: null,
      cycleLock: Promise.resolve()
    }
  }

  /** 串行化单个邮箱的 IMAP 会话及游标操作 */
  function withMailboxLock<T>(rt: MailboxRuntime, fn: () => Promise<T>): Promise<T> {
    const next = rt.cycleLock.then(fn, fn)
    rt.cycleLock = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }

  /** 串行化跨邮箱的任务创建与历史记录落盘，避免并发写覆盖与工作区名碰撞 */
  function withDispatchLock<T>(fn: () => Promise<T>): Promise<T> {
    const next = dispatchLock.then(fn, fn)
    dispatchLock = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }

  function isMailboxConfigured(rt: MailboxRuntime): boolean {
    return validateMailbox(rt.config).ok && rt.hasPassword
  }

  function computeMailboxPhase(rt: MailboxRuntime): MailPhase {
    if (!isMailboxConfigured(rt)) return 'unconfigured'
    if (!rt.config.enabled) return 'paused'
    return rt.phase
  }

  function computeGlobalPhase(): MailPhase {
    const configured = mailboxes.filter(isMailboxConfigured)
    if (configured.length === 0) return 'unconfigured'
    const enabled = configured.filter((m) => m.config.enabled)
    if (enabled.length === 0) return 'paused'

    const phases = enabled.map(computeMailboxPhase)
    if (phases.some((p) => p === 'polling' || p === 'connecting')) return 'polling'
    if (phases.some((p) => p === 'listening')) return 'listening'
    if (phases.some((p) => p === 'backing_off')) return 'backing_off'
    if (phases.some((p) => p === 'error')) return 'error'
    return 'paused'
  }

  async function readSecretPassword(mailboxId: string): Promise<string> {
    const scoped = (await orca.secrets.get(secretKeyForMailbox(mailboxId)).catch(() => null)) ?? ''
    if (scoped) return scoped
    if (mailboxId === DEFAULT_MIGRATED_MAILBOX_ID || mailboxes.length <= 1) {
      return (await orca.secrets.get(LEGACY_SECRET_PASSWORD_KEY).catch(() => null)) ?? ''
    }
    return ''
  }

  async function loadPersistedState(): Promise<void> {
    const [rawMailboxes, rawLegacyMailbox, rawRules, rawCursors, rawLegacyCursor, rawTasks] =
      await Promise.all([
        orca.storage.get(STORAGE_KEYS.mailboxes),
        orca.storage.get(STORAGE_KEYS.legacyMailbox),
        orca.storage.get(STORAGE_KEYS.rules),
        orca.storage.get(STORAGE_KEYS.cursors),
        orca.storage.get(STORAGE_KEYS.legacyCursor),
        orca.storage.get(STORAGE_KEYS.tasks)
      ])

    let loadedConfigs: MailboxConfig[] = []
    let migratedFromLegacy = false

    if (Array.isArray(rawMailboxes)) {
      loadedConfigs = rawMailboxes
        .filter((item): item is Partial<MailboxConfig> => Boolean(item && typeof item === 'object'))
        .map((item) => normalizeMailboxConfig(item))
    } else if (
      rawLegacyMailbox &&
      typeof rawLegacyMailbox === 'object' &&
      !Array.isArray(rawLegacyMailbox)
    ) {
      const legacy = rawLegacyMailbox as Partial<MailboxConfig>
      loadedConfigs = [
        normalizeMailboxConfig({
          ...legacy,
          id: legacy.id?.trim() || DEFAULT_MIGRATED_MAILBOX_ID
        })
      ]
      migratedFromLegacy = true
    }

    // 去重邮箱 ID，防止异常数据造成键碰撞
    const seenIds = new Set<string>()
    loadedConfigs = loadedConfigs.filter((cfg) => {
      if (seenIds.has(cfg.id)) return false
      seenIds.add(cfg.id)
      return true
    })

    const cursorsMap: Record<string, unknown> =
      rawCursors && typeof rawCursors === 'object' && !Array.isArray(rawCursors)
        ? (rawCursors as Record<string, unknown>)
        : {}

    if (Array.isArray(rawRules)) {
      rules = (rawRules as TriggerRule[]).map(normalizeRule)
    }
    if (Array.isArray(rawTasks)) {
      tasks = (rawTasks as DispatchedTask[]).slice(0, MAX_TASKS_HISTORY)
    }

    mailboxes = []
    for (const cfg of loadedConfigs) {
      const rawCur =
        cursorsMap[cfg.id] ?? (migratedFromLegacy ? rawLegacyCursor : undefined)
      const cursor = normalizeCursor(rawCur, cfg.folder)

      let pwd = (await orca.secrets.get(secretKeyForMailbox(cfg.id)).catch(() => null)) ?? ''
      if (!pwd && (migratedFromLegacy || cfg.id === DEFAULT_MIGRATED_MAILBOX_ID || loadedConfigs.length === 1)) {
        const legacyPwd =
          (await orca.secrets.get(LEGACY_SECRET_PASSWORD_KEY).catch(() => null)) ?? ''
        if (legacyPwd) {
          pwd = legacyPwd
          await orca.secrets.set(secretKeyForMailbox(cfg.id), legacyPwd).catch(() => undefined)
        }
      }

      mailboxes.push(createRuntime(cfg, cursor, pwd.length > 0))
    }

    if (migratedFromLegacy && mailboxes.length > 0) {
      await persistMailboxes().catch(() => undefined)
      await persistCursors().catch(() => undefined)
    }

    try {
      const prot = await orca.host.call('secrets.protection', undefined)
      secretProtection = prot.status === 'unavailable' ? 'unavailable' : 'os-keyring'
    } catch {
      secretProtection = 'os-keyring'
    }
  }

  async function persistMailboxes(): Promise<void> {
    await orca.storage.set(
      STORAGE_KEYS.mailboxes,
      mailboxes.map((m) => m.config) as unknown as JsonValue
    )
  }

  async function persistCursors(): Promise<void> {
    const payload: Record<string, ImapCursorState> = {}
    for (const rt of mailboxes) {
      rt.cursor.processedKeys = rt.cursor.processedKeys.slice(-MAX_PROCESSED_KEYS)
      payload[rt.config.id] = rt.cursor
    }
    await orca.storage.set(STORAGE_KEYS.cursors, payload as unknown as JsonValue)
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

  function pickLatestTimestamp(values: Array<string | null>): string | null {
    let best: string | null = null
    let bestMs = -1
    for (const val of values) {
      if (!val) continue
      const ms = Date.parse(val)
      if (Number.isFinite(ms) && ms >= bestMs) {
        bestMs = ms
        best = val
      }
    }
    return best
  }

  function buildMailboxSnapshot(rt: MailboxRuntime): MailboxSnapshot {
    return {
      config: { ...rt.config },
      phase: computeMailboxPhase(rt),
      hasPassword: rt.hasPassword,
      cursor: {
        folder: rt.cursor.folder,
        uidValidity: rt.cursor.uidValidity,
        lastUid: rt.cursor.lastUid
      },
      lastCheckAt: rt.lastCheckAt,
      lastSuccessAt: rt.lastSuccessAt,
      lastError: rt.lastError,
      idleSupported: rt.idleSupported
    }
  }

  function buildSnapshot(): PluginSnapshot {
    const configured = mailboxes.filter(isMailboxConfigured)
    const enabledConfigured = configured.filter((m) => m.config.enabled)
    const totalMaxConcurrent =
      enabledConfigured.length > 0
        ? enabledConfigured.reduce((sum, m) => sum + m.config.maxConcurrent, 0)
        : configured.length > 0
          ? configured.reduce((sum, m) => sum + m.config.maxConcurrent, 0)
          : 3

    const errorLines = (enabledConfigured.length > 0 ? enabledConfigured : mailboxes)
      .filter((m) => Boolean(m.lastError))
      .map((m) =>
        mailboxes.length > 1
          ? `[${getMailboxDisplayName(m.config)}] ${m.lastError}`
          : String(m.lastError)
      )

    const idleVals = enabledConfigured
      .map((m) => m.idleSupported)
      .filter((v): v is boolean => v !== null)
    const aggregatedIdle =
      idleVals.length === 0 ? null : idleVals.some(Boolean)

    return {
      phase: computeGlobalPhase(),
      secretProtection,
      mailboxes: mailboxes.map(buildMailboxSnapshot),
      totalMaxConcurrent,
      rules: rules.map((r) => ({ ...r })),
      tasks: tasks.map((t) => ({ ...t })),
      projects: cachedProjects.map((p) => ({ ...p })),
      activeWorktreeCount,
      lastCheckAt: pickLatestTimestamp(mailboxes.map((m) => m.lastCheckAt)),
      lastSuccessAt: pickLatestTimestamp(mailboxes.map((m) => m.lastSuccessAt)),
      lastError: errorLines.length > 0 ? errorLines.join(' | ') : null,
      idleSupported: aggregatedIdle
    }
  }

  async function updateStatusBar(): Promise<void> {
    const snap = buildSnapshot()
    const enabledRulesCount = rules.filter((r) => r.enabled).length
    const activeBoxes = snap.mailboxes.filter((m) => m.phase === 'listening' || m.phase === 'polling').length
    let text = 'Mail: Ready'
    let icon: 'zap' | 'pause' | 'warning' | 'bell' = 'zap'
    let tone: 'neutral' | 'accent' | 'warning' | 'danger' = 'neutral'

    switch (snap.phase) {
      case 'listening':
        text =
          snap.mailboxes.length > 1
            ? `Mail: ${activeBoxes}/${snap.mailboxes.length}`
            : `Mail: Listening (${enabledRulesCount})`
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
      `Mail Trigger (${snap.phase})`,
      `Mailboxes: ${activeBoxes}/${snap.mailboxes.length}`,
      `Rules: ${enabledRulesCount}/${rules.length}`,
      `Tasks: ${tasks.length}`
    ]
    if (snap.lastError) tooltipParts.push(`Last error: ${snap.lastError}`)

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

  /** 对单个邮箱的已登录 IMAP 会话执行一次增量扫描与任务派发 */
  async function syncMailboxWithSession(
    rt: MailboxRuntime,
    client: ImapSessionLike
  ): Promise<{
    matchedCount: number
    dispatchedCount: number
    skippedCount: number
  }> {
    rt.lastCheckAt = new Date().toISOString()
    rt.idleSupported = client.supportsIdle

    const examineRes = await client.examine(rt.config.folder)
    if (rt.cursor.folder !== examineRes.folder) {
      rt.cursor = defaultCursor(examineRes.folder)
    }

    // 首次接入邮箱或服务端 UIDVALIDITY 重置时，将游标对齐到当前最新位置，避免导入历史存量邮件
    if (rt.cursor.uidValidity === 0 || (examineRes.uidValidity > 0 && examineRes.uidValidity !== rt.cursor.uidValidity)) {
      rt.cursor.uidValidity = examineRes.uidValidity || 1
      rt.cursor.lastUid = Math.max(0, examineRes.uidNext - 1)
      await persistCursors()
      rt.lastSuccessAt = new Date().toISOString()
      rt.lastError = null
      return { matchedCount: 0, dispatchedCount: 0, skippedCount: 0 }
    }

    // 仅筛选绑定此邮箱或设置为“全部邮箱”的启用规则
    const applicableRules = rules.filter(
      (r) => r.enabled && (!r.mailboxId || r.mailboxId === rt.config.id)
    )
    const allNewUids = await client.searchUidsAfter(rt.cursor.lastUid)
    if (allNewUids.length === 0) {
      rt.lastSuccessAt = new Date().toISOString()
      rt.lastError = null
      return { matchedCount: 0, dispatchedCount: 0, skippedCount: 0 }
    }

    const batchUids = allNewUids.slice(0, MAX_UIDS_PER_BATCH)
    if (applicableRules.length === 0) {
      // 没有适用规则时仍前移游标，避免停用期间积压邮件在启用规则后突然补发
      rt.cursor.lastUid = batchUids[batchUids.length - 1]
      await persistCursors()
      rt.lastSuccessAt = new Date().toISOString()
      rt.lastError = null
      return { matchedCount: 0, dispatchedCount: 0, skippedCount: 0 }
    }

    const headers = await client.fetchHeaders(batchUids)
    const headerByUid = new Map(headers.map((h) => [h.uid, h]))
    await refreshHostContext()

    let matchedCount = 0
    let dispatchedCount = 0
    let skippedCount = 0
    let cursorBlockedByThrottle = false
    const mailboxLabel = getMailboxDisplayName(rt.config)

    for (const uid of batchUids) {
      const header = headerByUid.get(uid)
      if (!header) {
        if (!cursorBlockedByThrottle) rt.cursor.lastUid = Math.max(rt.cursor.lastUid, uid)
        continue
      }

      const potentialRules = applicableRules.filter((r) => headerPotentiallyMatchesRule(header, r))
      if (potentialRules.length === 0) {
        if (!cursorBlockedByThrottle) rt.cursor.lastUid = Math.max(rt.cursor.lastUid, uid)
        continue
      }

      const fullEmail = await client.fetchFullMessage(uid)
      if (!fullEmail) {
        if (!cursorBlockedByThrottle) rt.cursor.lastUid = Math.max(rt.cursor.lastUid, uid)
        continue
      }

      const matchedRule = findMatchingRule(fullEmail, potentialRules)
      if (!matchedRule) {
        if (!cursorBlockedByThrottle) rt.cursor.lastUid = Math.max(rt.cursor.lastUid, uid)
        continue
      }

      matchedCount += 1
      const dedupKey = deriveDedupKey(fullEmail, matchedRule)
      const workspaceName = buildWorkspaceName(matchedRule, fullEmail, dedupKey)

      const stepOutcome = await withDispatchLock(async () => {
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

        const alreadyProcessed =
          rt.cursor.processedKeys.includes(dedupKey) ||
          existingWorkspaceNames.has(workspaceName.toLowerCase())

        if (alreadyProcessed) {
          tasks.unshift({
            id: `task-${Date.now()}-${uid}`,
            dedupKey,
            uid,
            messageId: fullEmail.messageId,
            mailboxId: rt.config.id,
            mailboxLabel,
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
          return 'skipped' as const
        }

        // 按邮箱计算当前仍在运行的任务数，避免多邮箱之间互相阻塞配额
        let runningForMailbox = 0
        for (const task of tasks) {
          if (task.mailboxId && task.mailboxId !== rt.config.id) continue
          if (task.status === 'working') {
            runningForMailbox += 1
          } else if (task.status === 'dispatched' && task.workspaceId) {
            const st = knownWorkspaceStates.get(task.workspaceId)
            if (st === 'working' || st === 'permission') runningForMailbox += 1
          }
        }
        if (runningForMailbox >= rt.config.maxConcurrent) {
          return 'throttled' as const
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
          if (agentName) {
            createParams.agent = agentName
            createParams.prompt = prompt
          }

          const created = await orca.host.call('workspace.create', createParams)
          rt.cursor.processedKeys.push(dedupKey)

          tasks.unshift({
            id: taskId,
            dedupKey,
            uid,
            messageId: fullEmail.messageId,
            mailboxId: rt.config.id,
            mailboxLabel,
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
              title: `Mail Trigger (${mailboxLabel}) → ${matchedRule.name}`,
              body: `${fullEmail.subject || '(无主题)'} (${fullEmail.fromAddress})`
            })
            .catch(() => undefined)
          return 'dispatched' as const
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          tasks.unshift({
            id: taskId,
            dedupKey,
            uid,
            messageId: fullEmail.messageId,
            mailboxId: rt.config.id,
            mailboxLabel,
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
          return 'failed' as const
        }
      })

      if (stepOutcome === 'throttled') {
        cursorBlockedByThrottle = true
        break
      }
      if (stepOutcome === 'skipped') skippedCount += 1
      if (stepOutcome === 'dispatched') dispatchedCount += 1
      if (!cursorBlockedByThrottle) rt.cursor.lastUid = Math.max(rt.cursor.lastUid, uid)
    }

    await Promise.all([persistCursors(), persistTasks()])
    rt.lastSuccessAt = new Date().toISOString()
    rt.lastError = null
    return { matchedCount, dispatchedCount, skippedCount }
  }

  /** 对指定单个邮箱执行一次性短连接巡检 */
  async function checkSingleMailboxOnce(rt: MailboxRuntime): Promise<{
    matchedCount: number
    dispatchedCount: number
    skippedCount: number
    error: string | null
  }> {
    return withMailboxLock(rt, async () => {
      await refreshHostContext()
      if (!isMailboxConfigured(rt)) {
        rt.phase = 'unconfigured'
        broadcastState()
        return {
          matchedCount: 0,
          dispatchedCount: 0,
          skippedCount: 0,
          error: 'Mailbox host, username, or password is incomplete'
        }
      }

      const password = await readSecretPassword(rt.config.id)
      if (!password) {
        rt.hasPassword = false
        rt.phase = 'unconfigured'
        broadcastState()
        return {
          matchedCount: 0,
          dispatchedCount: 0,
          skippedCount: 0,
          error: 'IMAP password is missing from OS keyring'
        }
      }

      const previousPhase = rt.phase
      rt.phase = 'polling'
      broadcastState()

      const client = createImapClient(rt.config)
      try {
        await client.connect()
        await client.login(rt.config.username, password, rt.config.sendImapId)
        const outcome = await syncMailboxWithSession(rt, client)
        rt.phase = rt.config.enabled ? (client.supportsIdle ? 'listening' : 'polling') : 'paused'
        broadcastState()
        return { ...outcome, error: null }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        rt.lastError = message
        rt.phase = rt.config.enabled ? 'error' : previousPhase
        broadcastState()
        return { matchedCount: 0, dispatchedCount: 0, skippedCount: 0, error: message }
      } finally {
        await client.close().catch(() => client.destroy())
      }
    })
  }

  /** 对单个邮箱或全部启用邮箱执行巡检 */
  async function checkOnceStandalone(targetMailboxId?: string): Promise<CheckNowResult> {
    await refreshHostContext()

    let targets: MailboxRuntime[]
    if (targetMailboxId) {
      const target = mailboxes.find((m) => m.config.id === targetMailboxId)
      if (!target) {
        throw createHostError('invalid_params', `Mailbox "${targetMailboxId}" not found`)
      }
      targets = [target]
    } else {
      const configured = mailboxes.filter(isMailboxConfigured)
      if (configured.length === 0) {
        throw createHostError('invalid_params', 'No configured IMAP mailboxes')
      }
      const enabled = configured.filter((m) => m.config.enabled)
      targets = enabled.length > 0 ? enabled : configured
    }

    let matchedCount = 0
    let dispatchedCount = 0
    let skippedCount = 0
    const errors: string[] = []

    for (const rt of targets) {
      const wasRunning = Boolean(rt.loopTask && rt.config.enabled && isMailboxConfigured(rt))
      if (wasRunning) await stopMailboxLoop(rt)
      try {
        const res = await checkSingleMailboxOnce(rt)
        matchedCount += res.matchedCount
        dispatchedCount += res.dispatchedCount
        skippedCount += res.skippedCount
        if (res.error) {
          errors.push(
            targets.length > 1 ? `[${getMailboxDisplayName(rt.config)}] ${res.error}` : res.error
          )
        }
      } finally {
        if (wasRunning && !stopped && mailboxes.includes(rt)) {
          await restartMailboxLoop(rt)
        }
      }
    }

    const snap = buildSnapshot()
    return {
      checkedAt: snap.lastCheckAt ?? new Date().toISOString(),
      matchedCount,
      dispatchedCount,
      skippedCount,
      error: errors.length > 0 ? errors.join(' | ') : null,
      snapshot: snap
    }
  }

  /** 单个邮箱的长连接 IDLE + 定时兜底主循环，带指数退避 */
  async function runMailboxMonitorLoop(rt: MailboxRuntime, signal: AbortSignal): Promise<void> {
    let errorAttempt = 0
    let silentReconnect = false

    while (!signal.aborted && !stopped && rt.config.enabled && isMailboxConfigured(rt)) {
      const password = await readSecretPassword(rt.config.id)
      if (!password) {
        rt.hasPassword = false
        rt.phase = 'unconfigured'
        broadcastState()
        return
      }

      const client = createImapClient(rt.config)
      rt.activeIdleClient = client
      let enteredIdleSuccessfully = false

      try {
        if (!silentReconnect) {
          rt.phase = 'connecting'
          broadcastState()
        }

        await client.connect()
        await client.login(rt.config.username, password, rt.config.sendImapId)
        rt.idleSupported = client.supportsIdle

        await withMailboxLock(rt, async () => {
          if (!silentReconnect) {
            rt.phase = 'polling'
            broadcastState()
          }
          await syncMailboxWithSession(rt, client)
        })
        errorAttempt = 0
        silentReconnect = false

        if (client.supportsIdle) {
          enteredIdleSuccessfully = true
          while (!signal.aborted && !stopped && rt.config.enabled) {
            if (rt.phase !== 'listening') {
              rt.phase = 'listening'
              broadcastState()
            }
            const idleOutcome = await client.idle(signal, idleRefreshMs)
            if (signal.aborted || stopped || !rt.config.enabled || idleOutcome === 'aborted') {
              break
            }
            // IDLE 保活换流与唤醒检查保持 listening 态静默执行，避免状态徽章、状态栏与进度条频繁闪跳
            await withMailboxLock(rt, async () => {
              await syncMailboxWithSession(rt, client)
            })
            if (idleOutcome === 'timeout') {
              await refreshHostContext()
            }
            broadcastState()
          }
        } else {
          rt.phase = 'polling'
          broadcastState()
          await client.close().catch(() => client.destroy())
          rt.activeIdleClient = null
          await sleepFn(rt.config.pollIntervalSec * 1000, signal)
          continue
        }
      } catch (err) {
        if (signal.aborted || stopped || !rt.config.enabled) break
        const message = sanitizeProxyString(err instanceof Error ? err.message : String(err))
        const lowerMsg = message.toLowerCase()
        const isIdleDisconnect =
          enteredIdleSuccessfully &&
          (lowerMsg.includes('closed by peer') ||
            lowerMsg.includes('econnreset') ||
            lowerMsg.includes('epipe') ||
            lowerMsg.includes('bye'))
        if (isIdleDisconnect && errorAttempt === 0) {
          // 服务端或 NAT 空闲超时断开长连接：保持 listening 静默快速重连，避免界面闪烁
          errorAttempt = 1
          silentReconnect = true
          rt.lastError = null
          await client.close().catch(() => client.destroy())
          rt.activeIdleClient = null
          await sleepFn(1_000, signal)
          continue
        }
        silentReconnect = false
        rt.lastError = message
        const delayMs = backoffMs[Math.min(errorAttempt, backoffMs.length - 1)] ?? 30_000
        errorAttempt += 1
        rt.phase = 'backing_off'
        broadcastState()
        await client.close().catch(() => client.destroy())
        rt.activeIdleClient = null
        await sleepFn(delayMs, signal)
      } finally {
        if (rt.activeIdleClient === client) {
          rt.activeIdleClient = null
        }
        await client.close().catch(() => client.destroy())
      }
    }

    if (!stopped && mailboxes.includes(rt)) {
      rt.phase = computeMailboxPhase(rt)
      broadcastState()
    }
  }

  async function stopMailboxLoop(rt: MailboxRuntime): Promise<void> {
    const prevController = rt.loopController
    const prevTask = rt.loopTask
    rt.loopController = null
    rt.loopTask = null

    if (prevController) prevController.abort()
    if (rt.activeIdleClient) {
      rt.activeIdleClient.destroy()
      rt.activeIdleClient = null
    }
    if (prevTask) {
      await prevTask.catch(() => undefined)
    }
  }

  async function restartMailboxLoop(rt: MailboxRuntime): Promise<void> {
    await stopMailboxLoop(rt)
    if (stopped || !mailboxes.includes(rt)) return

    if (!isMailboxConfigured(rt)) {
      rt.phase = 'unconfigured'
      broadcastState()
      return
    }
    if (!rt.config.enabled) {
      rt.phase = 'paused'
      broadcastState()
      return
    }

    const controller = new AbortController()
    rt.loopController = controller
    rt.loopTask = runMailboxMonitorLoop(rt, controller.signal)
  }

  async function stopAllLoops(): Promise<void> {
    await Promise.all(mailboxes.map((rt) => stopMailboxLoop(rt)))
  }

  async function restartAllLoops(): Promise<void> {
    await Promise.all(mailboxes.map((rt) => restartMailboxLoop(rt)))
    broadcastState()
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
      const rawMsg = err instanceof Error ? err.message : String(err)
      return {
        ok: false,
        folder: candidate.folder,
        uidValidity: 0,
        uidNext: 0,
        exists: 0,
        idleSupported: false,
        latencyMs: Date.now() - started,
        error: sanitizeProxyString(rawMsg)
      }
    } finally {
      await client.close().catch(() => client.destroy())
    }
  }

  function formatFriendlyImapError(
    rawError: string,
    presetId: ProviderPresetId,
    locale: UiLocale = 'zh-CN'
  ): string {
    const cleanRaw = sanitizeProxyString(rawError)
    const lower = cleanRaw.toLowerCase()
    if (lower.includes('unsafe login')) {
      return tr(locale, 'errUnsafeLogin')
    }
    if (
      lower.includes('authenticationfailed') ||
      lower.includes('invalid credentials') ||
      lower.includes('auth') ||
      lower.includes('login failed') ||
      lower.includes('application-specific password') ||
      lower.includes('password')
    ) {
      const hint = getProviderHint(presetId, locale)
      return hint
        ? tr(locale, 'errAuthWithHint', { hint, raw: cleanRaw })
        : tr(locale, 'errAuthGeneric', { raw: cleanRaw })
    }
    if (lower.includes('enotfound') || lower.includes('eai_again')) {
      return tr(locale, 'errHostNotFound', { raw: cleanRaw })
    }
    if (lower.includes('timed out') || lower.includes('etimedout') || lower.includes('econnrefused')) {
      return tr(locale, 'errConnTimeout', { raw: cleanRaw })
    }
    if (lower.includes('cert') || lower.includes('tls') || lower.includes('ssl')) {
      return tr(locale, 'errTlsFailed', { raw: cleanRaw })
    }
    return cleanRaw || tr(locale, 'errGenericConnect')
  }

  /** 新增或更新指定邮箱配置、凭据及游标重置 */
  async function upsertMailboxWithCursorReset(
    nextConfig: MailboxConfig,
    password?: string,
    clearPassword?: boolean
  ): Promise<MailboxRuntime> {
    let rt = mailboxes.find((m) => m.config.id === nextConfig.id)
    const isNew = !rt
    if (!rt) {
      rt = createRuntime(nextConfig)
      mailboxes.push(rt)
    }

    if (clearPassword) {
      await orca.secrets.delete(secretKeyForMailbox(nextConfig.id)).catch(() => undefined)
      if (nextConfig.id === DEFAULT_MIGRATED_MAILBOX_ID || mailboxes.length === 1) {
        await orca.secrets.delete(LEGACY_SECRET_PASSWORD_KEY).catch(() => undefined)
      }
      rt.hasPassword = false
    } else if (typeof password === 'string' && password.length > 0) {
      await orca.secrets.set(secretKeyForMailbox(nextConfig.id), password)
      rt.hasPassword = true
    } else if (isNew) {
      const existingPwd = await readSecretPassword(nextConfig.id)
      rt.hasPassword = existingPwd.length > 0
    }

    const identityChanged =
      !isNew &&
      (nextConfig.host !== rt.config.host ||
        nextConfig.username !== rt.config.username ||
        nextConfig.folder !== rt.config.folder)
    if (identityChanged || isNew) {
      rt.cursor = {
        folder: nextConfig.folder,
        uidValidity: 0,
        lastUid: 0,
        processedKeys: rt.cursor.processedKeys
      }
    }

    rt.config = nextConfig
    rt.lastError = null
    await Promise.all([persistMailboxes(), persistCursors()])
    return rt
  }

  function registerHandlers(): void {
    orca.panels.handle('state.get', async () => {
      await refreshHostContext()
      return buildSnapshot()
    })

    orca.panels.handle('mailbox.discover', async (input) => {
      return await discoverMailboxByEmail(input.email)
    })

    orca.panels.handle('proxy.detect', async () => {
      return await detectSystemProxy()
    })

    orca.panels.handle('mailbox.save', async (input) => {
      const nextMailbox = normalizeMailboxConfig(input.mailbox)
      const validation = validateMailbox(nextMailbox)
      if (!validation.ok) {
        throw createHostError('invalid_params', validation.errors.join('; '))
      }

      const rt = await upsertMailboxWithCursorReset(nextMailbox, input.password, input.clearPassword)
      await restartMailboxLoop(rt)
      return buildSnapshot()
    })

    orca.panels.handle('mailbox.test', async (input) => {
      const locale = resolveLocale(input.locale, 'zh-CN')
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
          : await readSecretPassword(candidate.id)

      if (!pwd) {
        return {
          ok: false,
          folder: candidate.folder,
          uidValidity: 0,
          uidNext: 0,
          exists: 0,
          idleSupported: false,
          latencyMs: 0,
          error: tr(locale, 'errPasswordMissingTest')
        } satisfies ImapTestResult
      }

      return await runImapReadonlyTest(candidate, pwd)
    })

    orca.panels.handle('mailbox.connectAndSave', async (input) => {
      const locale = resolveLocale(input.locale, 'zh-CN')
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
          : await readSecretPassword(candidate.id)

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
          friendlyError: tr(locale, 'errPasswordMissingConnect')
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
      const rt = await upsertMailboxWithCursorReset(finalMailbox, input.password, false)
      await restartMailboxLoop(rt)
      return {
        ok: true,
        test,
        snapshot: buildSnapshot(),
        friendlyError: null
      } satisfies MailboxConnectAndSaveResult
    })

    orca.panels.handle('mailbox.toggle', async (input) => {
      const enabled = Boolean(input.enabled)
      if (input.id) {
        const target = mailboxes.find((m) => m.config.id === input.id)
        if (!target) {
          throw createHostError('invalid_params', `Mailbox "${input.id}" not found`)
        }
        target.config = { ...target.config, enabled }
        await persistMailboxes()
        await restartMailboxLoop(target)
      } else {
        for (const rt of mailboxes) {
          rt.config = { ...rt.config, enabled }
        }
        await persistMailboxes()
        await restartAllLoops()
      }
      return buildSnapshot()
    })

    orca.panels.handle('mailbox.delete', async (input) => {
      const idx = mailboxes.findIndex((m) => m.config.id === input.id)
      if (idx < 0) {
        throw createHostError('invalid_params', `Mailbox "${input.id}" not found`)
      }
      const [removed] = mailboxes.splice(idx, 1)
      await stopMailboxLoop(removed)
      await orca.secrets.delete(secretKeyForMailbox(removed.config.id)).catch(() => undefined)
      if (removed.config.id === DEFAULT_MIGRATED_MAILBOX_ID || mailboxes.length === 0) {
        await orca.secrets.delete(LEGACY_SECRET_PASSWORD_KEY).catch(() => undefined)
      }
      await Promise.all([persistMailboxes(), persistCursors()])
      broadcastState()
      return buildSnapshot()
    })

    orca.panels.handle('mailbox.checkNow', async (input) => {
      return await checkOnceStandalone(input?.id)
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
      const locale = resolveLocale(input.locale, 'zh-CN')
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
      const anyEnabled = mailboxes.some((m) => m.config.enabled)
      const nextEnabled = !anyEnabled
      for (const rt of mailboxes) {
        rt.config = { ...rt.config, enabled: nextEnabled }
      }
      await persistMailboxes()
      await restartAllLoops()
      return nextEnabled ? 'Mail Trigger enabled' : 'Mail Trigger paused'
    })

    orca.commands.register('mailTrigger.checkNow', async () => {
      try {
        const res = await checkOnceStandalone()
        if (res.error) return `Mail check failed: ${res.error}`
        return `Checked mail: ${res.matchedCount} matched, ${res.dispatchedCount} dispatched, ${res.skippedCount} skipped`
      } catch (err) {
        return `Mail check failed: ${err instanceof Error ? err.message : String(err)}`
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
      await restartAllLoops()
    },
    async stop() {
      stopped = true
      await stopAllLoops()
      await orca.host
        .call('statusBar.update', { id: STATUS_BAR_ID, visible: false })
        .catch(() => undefined)
    },
    async getSnapshot() {
      await refreshHostContext()
      return buildSnapshot()
    },
    async checkNow(mailboxId?: string) {
      return checkOnceStandalone(mailboxId)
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
