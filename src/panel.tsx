/**
 * Mail Trigger 原生 Orca Components 面板（多邮箱架构，无构建步骤）
 *
 * 严格遵循 Orca 组件面板规范：仅使用 atom/read/set 状态管理，
 * 不使用 React Hooks 或 DOM API，支持多邮箱独立维护、规则按邮箱路由与 8 种界面语言切换。
 */
import {
  atom,
  Badge,
  Box,
  Button,
  Callout,
  CodeView,
  Collapsible,
  EmptyState,
  env,
  Field,
  Heading,
  IconButton,
  Image,
  Input,
  KeyValue,
  Link,
  plugin,
  Progress,
  RadioGroup,
  read,
  RelativeTime,
  Row,
  Select,
  Separator,
  set,
  Skeleton,
  Stack,
  Switch,
  Tab,
  Tabs,
  Text,
  Textarea,
  Toolbar,
  type PanelContext,
  type Tone
} from 'orca'
import {
  getAgentLabel,
  getDiscoveryDisplay,
  getProviderHint,
  getProviderLabel,
  LOCALE_NATIVE_OPTIONS,
  LOCALE_SHORT_OPTIONS,
  normalizeLocalePref,
  resolveLocale,
  tr,
  type LocalePref,
  type UiLocale
} from './i18n.ts'
import './protocol.ts'
import type { RuleDryRunResult } from './protocol.ts'
import {
  matchConsumerDomain,
  PROVIDER_PRESETS,
  SUPPORTED_AGENTS,
  type DispatchedTask,
  type ImapTestResult,
  type MailboxConfig,
  type MailboxDiscoveryResult,
  type MailboxSnapshot,
  type MailPhase,
  type PluginSnapshot,
  type ProviderPresetId,
  type RuleExecutionMode,
  type TlsMode,
  type TriggerRule
} from './types.ts'

const DEFAULT_AGENT_SENTINEL = '__default__'
const ANY_MAILBOX_SENTINEL = '__any__'

type TabId = 'tasks' | 'rules' | 'mailbox'
type FeedbackState = { tone: Tone; text: string } | null
type TaskStatusFilter = 'all' | 'active' | 'done' | 'skipped' | 'failed'

/** 持久化语言偏好与当前选中页签 */
const localePrefAtom = atom<LocalePref>('mail-trigger.locale', 'auto', { persist: 'plugin' })
const activeTab = atom<TabId>('mail-trigger.tab', 'tasks', { persist: 'plugin' })
const snapshotAtom = atom<PluginSnapshot | null>(null)
const loadingAtom = atom(true)
const busyAtom = atom<string | null>(null)
const feedbackAtom = atom<FeedbackState>(null)

// 任务页筛选状态
const taskSearchAtom = atom('')
const taskRuleFilterAtom = atom('__all__')
const taskStatusFilterAtom = atom<TaskStatusFilter>('all')

// 邮箱列表与表单草稿状态
const editingMailboxIdAtom = atom<string | null>(null)
const mailboxDirtyAtom = atom(false)
const mbIdAtom = atom('')
const mbLabelAtom = atom('')
const mbEnabledAtom = atom(false)
const mbHasSavedPasswordAtom = atom(false)
const mbPresetAtom = atom<ProviderPresetId>('custom')
const mbHostAtom = atom('')
const mbPortAtom = atom('993')
const mbTlsModeAtom = atom<TlsMode>('tls')
const mbUsernameAtom = atom('')
const mbPasswordAtom = atom('')
const mbFolderAtom = atom('INBOX')
const mbPollSecAtom = atom('60')
const mbMaxConcurrentAtom = atom('3')
const mbSendImapIdAtom = atom(true)
const mbAllowSelfSignedAtom = atom(false)
const mbProxyUrlAtom = atom('')
const testResultAtom = atom<ImapTestResult | null>(null)
const discoveryAtom = atom<MailboxDiscoveryResult | null>(null)
const advancedOpenAtom = atom(false)
const friendlyErrorAtom = atom<string | null>(null)

// 规则编辑状态
const editingRuleIdAtom = atom<string | null>(null)
const rIdAtom = atom('')
const rNameAtom = atom('')
const rEnabledAtom = atom(true)
const rMailboxIdAtom = atom('')
const rProjectIdAtom = atom('')
const rBaseBranchAtom = atom('')
const rAgentAtom = atom('claude')
const rExecutionModeAtom = atom<RuleExecutionMode>('plan-first')
const rOpenWorkspaceAtom = atom(false)
const rAllowedSendersAtom = atom('')
const rSubjectKeywordsAtom = atom('')
const rBodyKeywordsAtom = atom('')
const rDedupRegexAtom = atom('')
const rPromptTemplateAtom = atom('')

// 规则 Dry-Run 测试状态
const drySenderAtom = atom('')
const drySubjectAtom = atom('')
const dryBodyAtom = atom('')
const dryResultAtom = atom<RuleDryRunResult | null>(null)

let setupGeneration = 0

function currentLocale(): UiLocale {
  return resolveLocale(read(localePrefAtom), env.locale)
}

function formatError(err: unknown): string {
  if (err instanceof Error && err.message) return err.message
  return String(err)
}

function parseTokenList(raw: string): string[] {
  return raw
    .split(/[\n,，]+/)
    .map((item) => item.trim())
    .filter(Boolean)
}

function getMailboxDisplay(cfg: Pick<MailboxConfig, 'id' | 'label' | 'username' | 'host'>): string {
  return cfg.label.trim() || cfg.username.trim() || cfg.host.trim() || cfg.id
}

function createEmptyMailboxConfig(): MailboxConfig {
  return {
    id: `mb-${Date.now().toString(36)}`,
    label: '',
    enabled: true,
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

function seedMailboxDraft(mb: MailboxConfig, hasPassword: boolean): void {
  set(mbIdAtom, mb.id)
  set(mbLabelAtom, mb.label)
  set(mbEnabledAtom, mb.enabled)
  set(mbHasSavedPasswordAtom, hasPassword)
  set(mbPresetAtom, mb.preset)
  set(mbHostAtom, mb.host)
  set(mbPortAtom, String(mb.port))
  set(mbTlsModeAtom, mb.tlsMode)
  set(mbUsernameAtom, mb.username)
  set(mbFolderAtom, mb.folder)
  set(mbPollSecAtom, String(mb.pollIntervalSec))
  set(mbMaxConcurrentAtom, String(mb.maxConcurrent))
  set(mbSendImapIdAtom, mb.sendImapId)
  set(mbAllowSelfSignedAtom, mb.allowSelfSignedCert)
  set(mbProxyUrlAtom, mb.proxyUrl ?? '')
}

function openNewMailboxEditor(): void {
  const empty = createEmptyMailboxConfig()
  set(editingMailboxIdAtom, '__new__')
  set(mailboxDirtyAtom, false)
  seedMailboxDraft(empty, false)
  set(mbPasswordAtom, '')
  set(discoveryAtom, null)
  set(testResultAtom, null)
  set(friendlyErrorAtom, null)
  set(advancedOpenAtom, false)
  set(feedbackAtom, null)
}

function openExistingMailboxEditor(mb: MailboxSnapshot): void {
  set(editingMailboxIdAtom, mb.config.id)
  set(mailboxDirtyAtom, false)
  seedMailboxDraft(mb.config, mb.hasPassword)
  set(mbPasswordAtom, '')
  set(discoveryAtom, null)
  set(testResultAtom, null)
  set(friendlyErrorAtom, null)
  set(advancedOpenAtom, false)
  set(feedbackAtom, null)
}

function applySnapshot(snap: PluginSnapshot, forceSeedMailbox = false): void {
  set(snapshotAtom, snap)
  const editingId = read(editingMailboxIdAtom)

  if (snap.mailboxes.length === 0) {
    if (forceSeedMailbox || (!read(mailboxDirtyAtom) && editingId !== '__new__')) {
      seedMailboxDraft(createEmptyMailboxConfig(), false)
      set(mailboxDirtyAtom, false)
    }
    return
  }

  if (editingId && editingId !== '__new__') {
    const matched = snap.mailboxes.find((m) => m.config.id === editingId)
    if (!matched) {
      set(editingMailboxIdAtom, null)
      set(mailboxDirtyAtom, false)
    } else if (forceSeedMailbox || !read(mailboxDirtyAtom)) {
      seedMailboxDraft(matched.config, matched.hasPassword)
      if (forceSeedMailbox) set(mailboxDirtyAtom, false)
    }
  }
}

function collectMailboxFromDraft(): MailboxConfig {
  return {
    id: read(mbIdAtom).trim() || `mb-${Date.now().toString(36)}`,
    label: read(mbLabelAtom).trim(),
    enabled: read(mbEnabledAtom),
    preset: read(mbPresetAtom),
    host: read(mbHostAtom).trim(),
    port: parseInt(read(mbPortAtom), 10) || 993,
    tlsMode: read(mbTlsModeAtom),
    username: read(mbUsernameAtom).trim(),
    folder: read(mbFolderAtom).trim() || 'INBOX',
    pollIntervalSec: parseInt(read(mbPollSecAtom), 10) || 60,
    maxConcurrent: parseInt(read(mbMaxConcurrentAtom), 10) || 3,
    sendImapId: read(mbSendImapIdAtom),
    allowSelfSignedCert: read(mbAllowSelfSignedAtom),
    proxyUrl: read(mbProxyUrlAtom).trim()
  }
}

function applyPreset(presetId: ProviderPresetId): void {
  const preset = PROVIDER_PRESETS[presetId] ?? PROVIDER_PRESETS.custom
  set(mailboxDirtyAtom, true)
  set(mbPresetAtom, preset.id)
  if (preset.host) set(mbHostAtom, preset.host)
  set(mbPortAtom, String(preset.port))
  set(mbTlsModeAtom, preset.tlsMode)
  set(mbSendImapIdAtom, preset.sendImapId)
  set(discoveryAtom, null)
  set(friendlyErrorAtom, null)
  set(testResultAtom, null)
}

function openNewRuleEditor(snap: PluginSnapshot | null): void {
  const defaultProject = snap?.projects[0]
  set(editingRuleIdAtom, '__new__')
  set(rIdAtom, `rule-${Date.now().toString(36)}`)
  set(rNameAtom, '')
  set(rEnabledAtom, true)
  set(rMailboxIdAtom, '')
  set(rProjectIdAtom, defaultProject?.id ?? '')
  set(rBaseBranchAtom, '')
  set(rAgentAtom, 'claude')
  set(rExecutionModeAtom, 'plan-first')
  set(rOpenWorkspaceAtom, false)
  set(rAllowedSendersAtom, '')
  set(rSubjectKeywordsAtom, '')
  set(rBodyKeywordsAtom, '')
  set(rDedupRegexAtom, '')
  set(rPromptTemplateAtom, '')
  set(dryResultAtom, null)
  set(feedbackAtom, null)
}

function openExistingRuleEditor(rule: TriggerRule): void {
  set(editingRuleIdAtom, rule.id)
  set(rIdAtom, rule.id)
  set(rNameAtom, rule.name)
  set(rEnabledAtom, rule.enabled)
  set(rMailboxIdAtom, rule.mailboxId ?? '')
  set(rProjectIdAtom, rule.projectId)
  set(rBaseBranchAtom, rule.baseBranch)
  set(rAgentAtom, rule.agent ? rule.agent : DEFAULT_AGENT_SENTINEL)
  set(rExecutionModeAtom, rule.executionMode)
  set(rOpenWorkspaceAtom, rule.openWorkspace)
  set(rAllowedSendersAtom, rule.allowedSenders.join(', '))
  set(rSubjectKeywordsAtom, rule.subjectKeywords.join(', '))
  set(rBodyKeywordsAtom, rule.bodyKeywords.join(', '))
  set(rDedupRegexAtom, rule.dedupRegex)
  set(rPromptTemplateAtom, rule.promptTemplate)
  set(drySenderAtom, rule.allowedSenders[0] ?? '')
  set(dryResultAtom, null)
  set(feedbackAtom, null)
}

function collectRuleFromDraft(snap: PluginSnapshot | null): TriggerRule {
  const projectId = read(rProjectIdAtom).trim()
  const matchedProj = snap?.projects.find((p) => p.id === projectId)
  const agentVal = read(rAgentAtom)
  return {
    id: read(rIdAtom).trim() || `rule-${Date.now().toString(36)}`,
    name: read(rNameAtom).trim(),
    enabled: read(rEnabledAtom),
    mailboxId: read(rMailboxIdAtom).trim(),
    projectId,
    projectName: matchedProj?.name ?? projectId,
    hostId: matchedProj?.hostId ?? null,
    baseBranch: read(rBaseBranchAtom).trim(),
    agent: agentVal === DEFAULT_AGENT_SENTINEL ? '' : agentVal,
    executionMode: read(rExecutionModeAtom),
    openWorkspace: read(rOpenWorkspaceAtom),
    allowedSenders: parseTokenList(read(rAllowedSendersAtom)).map((s) => s.toLowerCase()),
    subjectKeywords: parseTokenList(read(rSubjectKeywordsAtom)),
    bodyKeywords: parseTokenList(read(rBodyKeywordsAtom)),
    dedupRegex: read(rDedupRegexAtom).trim(),
    promptTemplate: read(rPromptTemplateAtom)
  }
}

async function refreshSnapshot(): Promise<void> {
  set(busyAtom, 'refresh')
  try {
    const snap = await plugin.request('state.get')
    applySnapshot(snap)
  } catch (err) {
    set(feedbackAtom, { tone: 'danger', text: formatError(err) })
  } finally {
    set(busyAtom, null)
  }
}

async function toggleAllMailboxes(): Promise<void> {
  const snap = read(snapshotAtom)
  if (!snap) return
  const loc = currentLocale()
  const anyEnabled = snap.mailboxes.some((m) => m.config.enabled)
  set(busyAtom, 'toggle')
  set(feedbackAtom, null)
  try {
    const next = await plugin.request('mailbox.toggle', { enabled: !anyEnabled })
    applySnapshot(next, true)
    const nowAnyEnabled = next.mailboxes.some((m) => m.config.enabled)
    set(feedbackAtom, {
      tone: 'accent',
      text: nowAnyEnabled ? tr(loc, 'msgListeningStarted') : tr(loc, 'msgListeningPaused')
    })
  } catch (err) {
    set(feedbackAtom, { tone: 'danger', text: formatError(err) })
  } finally {
    set(busyAtom, null)
  }
}

async function toggleSingleMailbox(id: string, enabled: boolean): Promise<void> {
  set(busyAtom, `toggle:${id}`)
  set(feedbackAtom, null)
  try {
    const next = await plugin.request('mailbox.toggle', { id, enabled })
    applySnapshot(next, true)
  } catch (err) {
    set(feedbackAtom, { tone: 'danger', text: formatError(err) })
  } finally {
    set(busyAtom, null)
  }
}

async function deleteMailboxById(id: string): Promise<void> {
  const loc = currentLocale()
  set(busyAtom, `delete:${id}`)
  set(feedbackAtom, null)
  try {
    const next = await plugin.request('mailbox.delete', { id })
    if (read(editingMailboxIdAtom) === id) {
      set(editingMailboxIdAtom, null)
      set(mailboxDirtyAtom, false)
    }
    applySnapshot(next, true)
    set(feedbackAtom, { tone: 'accent', text: tr(loc, 'msgMailboxDeleted') })
  } catch (err) {
    set(feedbackAtom, { tone: 'danger', text: formatError(err) })
  } finally {
    set(busyAtom, null)
  }
}

async function runCheckNow(mailboxId?: string): Promise<void> {
  const loc = currentLocale()
  set(busyAtom, mailboxId ? `check:${mailboxId}` : 'check')
  set(feedbackAtom, null)
  try {
    const res = await plugin.request('mailbox.checkNow', mailboxId ? { id: mailboxId } : {})
    applySnapshot(res.snapshot)
    if (res.error) {
      set(feedbackAtom, { tone: 'danger', text: res.error })
    } else {
      set(feedbackAtom, {
        tone: res.dispatchedCount > 0 ? 'success' : 'accent',
        text: tr(loc, 'msgCheckComplete', {
          matched: res.matchedCount,
          dispatched: res.dispatchedCount,
          skipped: res.skippedCount
        })
      })
    }
  } catch (err) {
    set(feedbackAtom, { tone: 'danger', text: formatError(err) })
  } finally {
    set(busyAtom, null)
  }
}

function applyDiscoveryToDraft(res: MailboxDiscoveryResult): void {
  set(discoveryAtom, res)
  set(friendlyErrorAtom, null)
  if (res.found && res.host) {
    set(mbPresetAtom, res.preset)
    set(mbHostAtom, res.host)
    set(mbPortAtom, String(res.port))
    set(mbTlsModeAtom, res.tlsMode)
    set(mbSendImapIdAtom, res.sendImapId)
    set(testResultAtom, null)
    set(advancedOpenAtom, false)
  } else {
    set(mbPresetAtom, 'custom')
    set(advancedOpenAtom, true)
  }
}

function handleUsernameInputChange(val: string): void {
  set(mailboxDirtyAtom, true)
  set(mbUsernameAtom, val)
  set(friendlyErrorAtom, null)
  const quickMatch = matchConsumerDomain(val)
  if (quickMatch) {
    applyDiscoveryToDraft(quickMatch)
    return
  }
  const currentDisc = read(discoveryAtom)
  const at = val.trim().lastIndexOf('@')
  const nextDomain = at > 0 ? val.trim().slice(at + 1).toLowerCase() : ''
  if (currentDisc && currentDisc.domain !== nextDomain) {
    set(discoveryAtom, null)
  }
}

async function discoverMailboxSettings(emailArg?: string): Promise<MailboxDiscoveryResult | null> {
  const loc = currentLocale()
  const email = (emailArg ?? read(mbUsernameAtom)).trim()
  if (!email.includes('@')) {
    set(feedbackAtom, {
      tone: 'warning',
      text: tr(loc, 'msgEnterCompleteEmail')
    })
    return null
  }
  set(busyAtom, 'discover')
  set(feedbackAtom, null)
  set(friendlyErrorAtom, null)
  try {
    const res = await plugin.request('mailbox.discover', { email })
    set(mailboxDirtyAtom, true)
    applyDiscoveryToDraft(res)
    return res
  } catch (err) {
    set(feedbackAtom, { tone: 'danger', text: formatError(err) })
    return null
  } finally {
    set(busyAtom, null)
  }
}

async function detectAndFillProxy(): Promise<void> {
  const loc = currentLocale()
  set(busyAtom, 'detectProxy')
  set(feedbackAtom, null)
  try {
    const res = await plugin.request('proxy.detect')
    if (res.proxyUrl) {
      set(mailboxDirtyAtom, true)
      set(mbProxyUrlAtom, res.proxyUrl)
      set(friendlyErrorAtom, null)
      set(feedbackAtom, {
        tone: 'success',
        text: tr(loc, 'msgProxyDetected', { url: res.proxyUrl })
      })
    } else {
      set(feedbackAtom, {
        tone: 'warning',
        text: tr(loc, 'msgNoSystemProxy')
      })
    }
  } catch (err) {
    set(feedbackAtom, { tone: 'danger', text: formatError(err) })
  } finally {
    set(busyAtom, null)
  }
}

async function testMailboxConnection(): Promise<void> {
  const loc = currentLocale()
  set(busyAtom, 'testMailbox')
  set(feedbackAtom, null)
  set(friendlyErrorAtom, null)
  set(testResultAtom, null)
  try {
    let draft = collectMailboxFromDraft()
    if (!draft.host && draft.username.includes('@')) {
      const discovered = await plugin.request('mailbox.discover', { email: draft.username })
      applyDiscoveryToDraft(discovered)
      draft = collectMailboxFromDraft()
    }
    const pwd = read(mbPasswordAtom)
    const res = await plugin.request(
      'mailbox.test',
      pwd ? { mailbox: draft, password: pwd, locale: loc } : { mailbox: draft, locale: loc }
    )
    set(testResultAtom, res)
  } catch (err) {
    set(feedbackAtom, { tone: 'danger', text: formatError(err) })
  } finally {
    set(busyAtom, null)
  }
}

async function connectAndSaveMailbox(): Promise<void> {
  const loc = currentLocale()
  set(busyAtom, 'connectAndSave')
  set(feedbackAtom, null)
  set(friendlyErrorAtom, null)
  set(testResultAtom, null)
  try {
    const draft = collectMailboxFromDraft()
    const pwd = read(mbPasswordAtom)
    const res = await plugin.request(
      'mailbox.connectAndSave',
      pwd
        ? { mailbox: draft, password: pwd, enableOnSuccess: true, locale: loc }
        : { mailbox: draft, enableOnSuccess: true, locale: loc }
    )
    set(testResultAtom, res.test)
    if (!res.ok) {
      set(friendlyErrorAtom, res.friendlyError ?? res.test.error)
      return
    }
    set(mbPasswordAtom, '')
    set(mailboxDirtyAtom, false)
    set(mbHasSavedPasswordAtom, true)
    set(editingMailboxIdAtom, draft.id)
    applySnapshot(res.snapshot, true)
    set(feedbackAtom, {
      tone: 'success',
      text: tr(loc, 'msgConnectAndSaved')
    })
  } catch (err) {
    set(feedbackAtom, { tone: 'danger', text: formatError(err) })
  } finally {
    set(busyAtom, null)
  }
}

async function saveMailboxConfig(): Promise<void> {
  const loc = currentLocale()
  set(busyAtom, 'saveMailbox')
  set(feedbackAtom, null)
  set(friendlyErrorAtom, null)
  try {
    const draft = collectMailboxFromDraft()
    const pwd = read(mbPasswordAtom)
    const next = await plugin.request(
      'mailbox.save',
      pwd ? { mailbox: draft, password: pwd } : { mailbox: draft }
    )
    set(mbPasswordAtom, '')
    set(mailboxDirtyAtom, false)
    set(editingMailboxIdAtom, draft.id)
    applySnapshot(next, true)
    set(feedbackAtom, {
      tone: 'success',
      text: tr(loc, 'msgMailboxSaved')
    })
  } catch (err) {
    set(feedbackAtom, { tone: 'danger', text: formatError(err) })
  } finally {
    set(busyAtom, null)
  }
}

async function clearSavedPassword(): Promise<void> {
  const loc = currentLocale()
  set(busyAtom, 'saveMailbox')
  set(feedbackAtom, null)
  try {
    const draft = collectMailboxFromDraft()
    const next = await plugin.request('mailbox.save', {
      mailbox: { ...draft, enabled: false },
      clearPassword: true
    })
    set(mbPasswordAtom, '')
    set(mailboxDirtyAtom, false)
    set(mbHasSavedPasswordAtom, false)
    applySnapshot(next, true)
    set(feedbackAtom, {
      tone: 'warning',
      text: tr(loc, 'msgPasswordCleared')
    })
  } catch (err) {
    set(feedbackAtom, { tone: 'danger', text: formatError(err) })
  } finally {
    set(busyAtom, null)
  }
}

async function saveRuleDraft(): Promise<void> {
  const loc = currentLocale()
  const snap = read(snapshotAtom)
  set(busyAtom, 'saveRule')
  set(feedbackAtom, null)
  try {
    const rule = collectRuleFromDraft(snap)
    const next = await plugin.request('rule.save', { rule })
    applySnapshot(next)
    set(editingRuleIdAtom, null)
    set(feedbackAtom, {
      tone: 'success',
      text: tr(loc, 'msgRuleSaved', { name: rule.name })
    })
  } catch (err) {
    set(feedbackAtom, { tone: 'danger', text: formatError(err) })
  } finally {
    set(busyAtom, null)
  }
}

async function toggleRuleEnabled(id: string, enabled: boolean): Promise<void> {
  set(busyAtom, 'saveRule')
  try {
    const next = await plugin.request('rule.toggle', { id, enabled })
    applySnapshot(next)
  } catch (err) {
    set(feedbackAtom, { tone: 'danger', text: formatError(err) })
  } finally {
    set(busyAtom, null)
  }
}

async function deleteRuleById(id: string): Promise<void> {
  const loc = currentLocale()
  set(busyAtom, 'saveRule')
  set(feedbackAtom, null)
  try {
    const next = await plugin.request('rule.delete', { id })
    applySnapshot(next)
    set(feedbackAtom, {
      tone: 'accent',
      text: tr(loc, 'msgRuleDeleted')
    })
  } catch (err) {
    set(feedbackAtom, { tone: 'danger', text: formatError(err) })
  } finally {
    set(busyAtom, null)
  }
}

async function executeRuleDryRun(): Promise<void> {
  const loc = currentLocale()
  const snap = read(snapshotAtom)
  set(busyAtom, 'testRule')
  set(feedbackAtom, null)
  try {
    const rule = collectRuleFromDraft(snap)
    const result = await plugin.request('rule.test', {
      rule,
      sender: read(drySenderAtom),
      subject: read(drySubjectAtom),
      body: read(dryBodyAtom),
      locale: loc
    })
    set(dryResultAtom, result)
  } catch (err) {
    set(feedbackAtom, { tone: 'danger', text: formatError(err) })
  } finally {
    set(busyAtom, null)
  }
}

async function openTaskWorkspace(workspaceId: string): Promise<void> {
  try {
    await plugin.request('task.openWorkspace', { workspaceId })
  } catch (err) {
    set(feedbackAtom, { tone: 'danger', text: formatError(err) })
  }
}

async function clearTaskHistory(): Promise<void> {
  set(busyAtom, 'clearTasks')
  try {
    const next = await plugin.request('task.clearHistory')
    applySnapshot(next)
  } catch (err) {
    set(feedbackAtom, { tone: 'danger', text: formatError(err) })
  } finally {
    set(busyAtom, null)
  }
}

function getPhaseMeta(phase: MailPhase, loc: UiLocale): { label: string; tone: Tone } {
  switch (phase) {
    case 'listening':
      return { label: tr(loc, 'phaseListening'), tone: 'success' }
    case 'polling':
    case 'connecting':
      return { label: tr(loc, 'phaseSyncing'), tone: 'accent' }
    case 'backing_off':
      return { label: tr(loc, 'phaseBackingOff'), tone: 'warning' }
    case 'error':
      return { label: tr(loc, 'phaseError'), tone: 'danger' }
    case 'paused':
      return { label: tr(loc, 'phasePaused'), tone: 'neutral' }
    default:
      return { label: tr(loc, 'phaseSetupNeeded'), tone: 'warning' }
  }
}

function getTaskStatusMeta(status: DispatchedTask['status'], loc: UiLocale): { label: string; tone: Tone } {
  switch (status) {
    case 'working':
      return { label: tr(loc, 'statusWorking'), tone: 'accent' }
    case 'done':
      return { label: tr(loc, 'statusDone'), tone: 'success' }
    case 'duplicate_skipped':
      return { label: tr(loc, 'statusSkippedDup'), tone: 'neutral' }
    case 'failed':
      return { label: tr(loc, 'statusFailed'), tone: 'danger' }
    default:
      return { label: tr(loc, 'statusDispatched'), tone: 'accent' }
  }
}

/** 面板生命周期初始化 */
export function setup(ctx: PanelContext): void {
  const gen = ++setupGeneration
  set(loadingAtom, true)
  set(feedbackAtom, null)
  set(editingMailboxIdAtom, null)
  set(editingRuleIdAtom, null)
  set(testResultAtom, null)
  set(dryResultAtom, null)
  set(discoveryAtom, null)
  set(friendlyErrorAtom, null)
  set(advancedOpenAtom, false)
  set(mailboxDirtyAtom, false)

  ctx.subscriptions.push(
    plugin.on('state.changed', (next) => {
      applySnapshot(next)
    })
  )

  void plugin
    .request('state.get')
    .then((snap) => {
      if (ctx.signal.aborted || gen !== setupGeneration) return
      applySnapshot(snap, true)
    })
    .catch((err) => {
      if (ctx.signal.aborted || gen !== setupGeneration) return
      set(feedbackAtom, { tone: 'danger', text: formatError(err) })
    })
    .finally(() => {
      if (ctx.signal.aborted || gen !== setupGeneration) return
      set(loadingAtom, false)
    })
}

function renderTasksTab(snap: PluginSnapshot, busy: string | null, loc: UiLocale) {
  const search = read(taskSearchAtom).trim().toLowerCase()
  const ruleFilter = read(taskRuleFilterAtom)
  const statusFilter = read(taskStatusFilterAtom)

  const matchesSearchAndRule = (task: DispatchedTask) => {
    if (ruleFilter !== '__all__' && task.ruleId !== ruleFilter) return false
    if (!search) return true
    return (
      task.subject.toLowerCase().includes(search) ||
      task.sender.toLowerCase().includes(search) ||
      task.ruleName.toLowerCase().includes(search) ||
      task.projectName.toLowerCase().includes(search) ||
      (task.mailboxLabel ?? '').toLowerCase().includes(search)
    )
  }

  const baseTasks = snap.tasks.filter(matchesSearchAndRule)
  const activeCount = baseTasks.filter(
    (item) => item.status === 'working' || item.status === 'dispatched'
  ).length
  const doneCount = baseTasks.filter((item) => item.status === 'done').length
  const skippedCount = baseTasks.filter((item) => item.status === 'duplicate_skipped').length
  const failedCount = baseTasks.filter((item) => item.status === 'failed').length

  const filteredTasks = baseTasks.filter((task) => {
    switch (statusFilter) {
      case 'active':
        return task.status === 'working' || task.status === 'dispatched'
      case 'done':
        return task.status === 'done'
      case 'skipped':
        return task.status === 'duplicate_skipped'
      case 'failed':
        return task.status === 'failed'
      default:
        return true
    }
  })

  const filterOptions = [
    { value: '__all__', label: tr(loc, 'allRulesOption') },
    ...snap.rules.map((r) => ({ value: r.id, label: r.name }))
  ]

  const statusChips: readonly { id: TaskStatusFilter; label: string }[] = [
    { id: 'all', label: tr(loc, 'filterAll', { count: baseTasks.length }) },
    { id: 'active', label: tr(loc, 'filterActive', { count: activeCount }) },
    { id: 'done', label: tr(loc, 'filterDone', { count: doneCount }) },
    { id: 'skipped', label: tr(loc, 'filterSkipped', { count: skippedCount }) },
    { id: 'failed', label: tr(loc, 'filterFailed', { count: failedCount }) }
  ]

  const isUnconfigured = snap.phase === 'unconfigured'
  const hasNoRules = snap.rules.length === 0

  return (
    <Stack gap="sm">
      <Row gap="xs" align="center">
        <Box grow>
          <Input
            label={tr(loc, 'searchTasksLabel')}
            labelHidden
            type="search"
            placeholder={tr(loc, 'searchTasksPlaceholder')}
            value={read(taskSearchAtom)}
            onChange={(val) => set(taskSearchAtom, val)}
          />
        </Box>
        {snap.rules.length > 0 ? (
          <Select
            label={tr(loc, 'filterByRuleLabel')}
            labelHidden
            value={ruleFilter}
            options={filterOptions}
            onChange={(val) => set(taskRuleFilterAtom, val)}
          />
        ) : null}
      </Row>

      <Row justify="between" align="center" wrap gap="xs">
        <Row gap="xs" wrap align="center">
          {statusChips.map((chip) => (
            <Button
              key={chip.id}
              size="xs"
              variant={statusFilter === chip.id ? 'solid' : 'ghost'}
              onPress={() => set(taskStatusFilterAtom, chip.id)}
            >
              {chip.label}
            </Button>
          ))}
        </Row>
        {snap.tasks.length > 0 ? (
          <Button
            variant="ghost"
            size="xs"
            tone="danger"
            disabled={busy !== null}
            onPress={() => clearTaskHistory()}
          >
            {tr(loc, 'clearHistory')}
          </Button>
        ) : null}
      </Row>

      {filteredTasks.length === 0 ? (
        <EmptyState
          icon={isUnconfigured ? 'settings' : hasNoRules ? 'filter' : 'bell'}
          title={
            isUnconfigured
              ? tr(loc, 'emptyUnconfiguredTitle')
              : hasNoRules
                ? tr(loc, 'emptyNoRulesTitle')
                : tr(loc, 'emptyNoTasksTitle')
          }
          description={
            isUnconfigured
              ? tr(loc, 'emptyUnconfiguredDesc')
              : hasNoRules
                ? tr(loc, 'emptyNoRulesDesc')
                : tr(loc, 'emptyNoTasksDesc')
          }
        >
          {isUnconfigured ? (
            <Button
              size="sm"
              variant="solid"
              tone="accent"
              onPress={() => {
                set(activeTab, 'mailbox')
                openNewMailboxEditor()
              }}
            >
              {tr(loc, 'ctaSetupMailbox')}
            </Button>
          ) : hasNoRules ? (
            <Button
              size="sm"
              variant="solid"
              tone="accent"
              onPress={() => {
                set(activeTab, 'rules')
                openNewRuleEditor(snap)
              }}
            >
              {tr(loc, 'ctaCreateFirstRule')}
            </Button>
          ) : statusFilter !== 'all' || search ? (
            <Button
              size="sm"
              variant="outline"
              onPress={() => {
                set(taskStatusFilterAtom, 'all')
                set(taskSearchAtom, '')
                set(taskRuleFilterAtom, '__all__')
              }}
            >
              {tr(loc, 'ctaResetFilters')}
            </Button>
          ) : undefined}
        </EmptyState>
      ) : (
        <Stack gap="xs">
          {filteredTasks.map((task) => {
            const st = getTaskStatusMeta(task.status, loc)
            const createdMs = Date.parse(task.createdAt)
            const cardBorder: true | Tone =
              task.status === 'failed'
                ? 'danger'
                : task.status === 'done'
                  ? 'success'
                  : task.status === 'working' || task.status === 'dispatched'
                    ? 'accent'
                    : true
            const cardBg = task.status === 'duplicate_skipped' ? 'muted' : 'card'

            return (
              <Box
                key={task.id}
                border={cardBorder}
                radius="md"
                padding="sm"
                background={cardBg}
                gap="xs"
              >
                <Row justify="between" align="start" gap="xs">
                  <Box grow>
                    <Text weight="semibold" size="sm" truncate>
                      {task.subject}
                    </Text>
                  </Box>
                  <Badge tone={st.tone}>{st.label}</Badge>
                </Row>

                {task.status === 'working' ? (
                  <Progress label={tr(loc, 'agentRunningLabel')} labelHidden />
                ) : null}

                <Text size="xs" muted truncate>
                  {`${task.mailboxLabel ? `[${task.mailboxLabel}] ` : ''}${task.sender} → ${
                    task.projectName || task.projectId
                  }`}
                </Text>

                <Row justify="between" align="center" wrap gap="xs">
                  <Row gap="xs" align="center" wrap>
                    <Badge tone="accent">{task.ruleName}</Badge>
                    {task.agent ? <Badge tone="neutral">{task.agent}</Badge> : null}
                    {task.attachmentCount > 0 ? (
                      <Badge tone="neutral">
                        {tr(loc, 'attachmentCount', { count: task.attachmentCount })}
                      </Badge>
                    ) : null}
                    {Number.isFinite(createdMs) ? (
                      <Text size="xs" muted>
                        <RelativeTime at={createdMs} format="short" muted />
                      </Text>
                    ) : null}
                  </Row>
                  {task.workspaceId ? (
                    <Button
                      size="xs"
                      variant="solid"
                      tone="accent"
                      icon="open-external"
                      onPress={() => openTaskWorkspace(task.workspaceId!)}
                    >
                      {tr(loc, 'openWorkspace')}
                    </Button>
                  ) : null}
                </Row>

                {task.error ? (
                  <Callout tone="danger" icon="warning">
                    <Text size="xs">{task.error}</Text>
                  </Callout>
                ) : null}

                <Collapsible title={tr(loc, 'techDetailsTitle')}>
                  <KeyValue
                    items={[
                      { label: tr(loc, 'mailboxFieldLabel'), value: task.mailboxLabel || task.mailboxId || '-', code: true },
                      { label: 'UID', value: task.uid, code: true },
                      { label: tr(loc, 'dedupKeyLabel'), value: task.dedupKey, code: true },
                      { label: tr(loc, 'workspaceLabel'), value: task.workspaceName ?? '-', code: true },
                      { label: tr(loc, 'attachmentsDirLabel'), value: task.attachmentDir ?? '-', code: true }
                    ]}
                  />
                </Collapsible>
              </Box>
            )
          })}
        </Stack>
      )}
    </Stack>
  )
}

function renderRuleEditor(snap: PluginSnapshot, busy: string | null, loc: UiLocale) {
  const isNew = read(editingRuleIdAtom) === '__new__'
  const selectedProjId = read(rProjectIdAtom)
  const selectedMailboxId = read(rMailboxIdAtom).trim()

  const mailboxOptions = [
    { value: ANY_MAILBOX_SENTINEL, label: tr(loc, 'allMailboxesOption') },
    ...snap.mailboxes.map((mb) => ({
      value: mb.config.id,
      label:
        mb.config.label && mb.config.username && mb.config.label !== mb.config.username
          ? `${mb.config.label} (${mb.config.username})`
          : getMailboxDisplay(mb.config)
    }))
  ]
  if (selectedMailboxId && !snap.mailboxes.some((m) => m.config.id === selectedMailboxId)) {
    mailboxOptions.push({
      value: selectedMailboxId,
      label: `${selectedMailboxId} (${tr(loc, 'mailboxDeletedSuffix')})`
    })
  }

  const projectOptions = snap.projects.map((p) => ({
    value: p.id,
    label: p.name
  }))
  if (selectedProjId && !projectOptions.some((o) => o.value === selectedProjId)) {
    projectOptions.unshift({
      value: selectedProjId,
      label: `${selectedProjId} (${tr(loc, 'unavailableSuffix')})`
    })
  }
  if (projectOptions.length === 0) {
    projectOptions.push({
      value: '',
      label: tr(loc, 'noProjectsOption')
    })
  }

  const agentOptions = SUPPORTED_AGENTS.map((a) => ({
    value: a.value || DEFAULT_AGENT_SENTINEL,
    label: getAgentLabel(a.value, loc)
  }))

  const modeOptions = [
    {
      value: 'plan-first',
      label: tr(loc, 'modePlanFirstLabel'),
      description: tr(loc, 'modePlanFirstDesc')
    },
    {
      value: 'auto-fix',
      label: tr(loc, 'modeAutoFixLabel'),
      description: tr(loc, 'modeAutoFixDesc')
    }
  ]

  const dryRes = read(dryResultAtom)

  return (
    <Stack gap="sm">
      <Row justify="between" align="center">
        <Heading level={2}>
          {isNew ? tr(loc, 'newRuleTitle') : tr(loc, 'editRuleTitle')}
        </Heading>
        <Button
          variant="ghost"
          size="xs"
          onPress={() => set(editingRuleIdAtom, null)}
        >
          {tr(loc, 'backToList')}
        </Button>
      </Row>

      {snap.projects.length === 0 ? (
        <Callout tone="warning" title={tr(loc, 'noProjectsTitle')}>
          {tr(loc, 'noProjectsDesc')}
        </Callout>
      ) : null}

      <Field label={tr(loc, 'ruleNameLabel')} required>
        <Input
          label={tr(loc, 'ruleNameLabel')}
          labelHidden
          placeholder={tr(loc, 'ruleNamePlaceholder')}
          value={read(rNameAtom)}
          onChange={(v) => set(rNameAtom, v)}
        />
      </Field>

      <Row gap="xs">
        <Box grow>
          <Field label={tr(loc, 'targetProjectLabel')} required>
            <Select
              label={tr(loc, 'targetProjectLabel')}
              labelHidden
              value={selectedProjId}
              disabled={snap.projects.length === 0}
              options={projectOptions}
              onChange={(v) => set(rProjectIdAtom, v)}
            />
          </Field>
        </Box>
        <Box grow>
          <Field label={tr(loc, 'sourceMailboxLabel')}>
            <Select
              label={tr(loc, 'sourceMailboxLabel')}
              labelHidden
              value={selectedMailboxId || ANY_MAILBOX_SENTINEL}
              options={mailboxOptions}
              onChange={(v) => set(rMailboxIdAtom, v === ANY_MAILBOX_SENTINEL ? '' : v)}
            />
          </Field>
        </Box>
      </Row>

      <Row gap="xs">
        <Box grow>
          <Field label={tr(loc, 'baseBranchOptional')}>
            <Input
              label={tr(loc, 'baseBranchLabel')}
              labelHidden
              placeholder={tr(loc, 'baseBranchPlaceholder')}
              value={read(rBaseBranchAtom)}
              onChange={(v) => set(rBaseBranchAtom, v)}
            />
          </Field>
        </Box>
        <Box grow>
          <Field label={tr(loc, 'codingAgentLabel')}>
            <Select
              label={tr(loc, 'codingAgentLabel')}
              labelHidden
              value={read(rAgentAtom)}
              options={agentOptions}
              onChange={(v) => set(rAgentAtom, v)}
            />
          </Field>
        </Box>
      </Row>

      <Field
        label={tr(loc, 'allowedSendersLabel')}
        description={tr(loc, 'allowedSendersDesc')}
        required
      >
        <Textarea
          label={tr(loc, 'allowedSendersShort')}
          labelHidden
          rows={2}
          placeholder="alerts@example.com, @your-company.com"
          value={read(rAllowedSendersAtom)}
          onChange={(v) => set(rAllowedSendersAtom, v)}
        />
      </Field>

      <Field label={tr(loc, 'subjectKeywordsLabel')}>
        <Input
          label={tr(loc, 'subjectKeywordsShort')}
          labelHidden
          placeholder={tr(loc, 'subjectKeywordsPlaceholder')}
          value={read(rSubjectKeywordsAtom)}
          onChange={(v) => set(rSubjectKeywordsAtom, v)}
        />
      </Field>

      <Field label={tr(loc, 'bodyKeywordsLabel')}>
        <Input
          label={tr(loc, 'bodyKeywordsShort')}
          labelHidden
          placeholder={tr(loc, 'bodyKeywordsPlaceholder')}
          value={read(rBodyKeywordsAtom)}
          onChange={(v) => set(rBodyKeywordsAtom, v)}
        />
      </Field>

      <Field label={tr(loc, 'executionModeLabel')}>
        <RadioGroup
          label={tr(loc, 'executionModeLabel')}
          labelHidden
          value={read(rExecutionModeAtom)}
          options={modeOptions}
          onChange={(v) => set(rExecutionModeAtom, v as RuleExecutionMode)}
        />
      </Field>

      <Collapsible title={tr(loc, 'advancedRuleSection')}>
        <Stack gap="sm">
          <Field
            label={tr(loc, 'dedupRegexLabel')}
            description={tr(loc, 'dedupRegexDesc')}
          >
            <Input
              label={tr(loc, 'dedupRegexShort')}
              labelHidden
              placeholder="ISSUE-(\d+)|#(\d+)"
              value={read(rDedupRegexAtom)}
              onChange={(v) => set(rDedupRegexAtom, v)}
            />
          </Field>

          <Field
            label={tr(loc, 'promptTemplateLabel')}
            description={tr(loc, 'promptTemplateDesc')}
          >
            <Textarea
              label={tr(loc, 'promptTemplateShort')}
              labelHidden
              rows={4}
              placeholder={tr(loc, 'promptTemplatePlaceholder')}
              value={read(rPromptTemplateAtom)}
              onChange={(v) => set(rPromptTemplateAtom, v)}
            />
          </Field>

          <Switch
            label={tr(loc, 'openWorkspaceSwitch')}
            checked={read(rOpenWorkspaceAtom)}
            onChange={(c) => set(rOpenWorkspaceAtom, c)}
          />
          <Switch
            label={tr(loc, 'ruleEnabledSwitch')}
            checked={read(rEnabledAtom)}
            onChange={(c) => set(rEnabledAtom, c)}
          />
        </Stack>
      </Collapsible>

      <Collapsible title={tr(loc, 'dryRunSection')}>
        <Stack gap="xs">
          <Input
            label={tr(loc, 'sampleFromLabel')}
            placeholder="alerts@example.com"
            value={read(drySenderAtom)}
            onChange={(v) => set(drySenderAtom, v)}
          />
          <Input
            label={tr(loc, 'sampleSubjectLabel')}
            placeholder="[Prod] Crash in Checkout ISSUE-402"
            value={read(drySubjectAtom)}
            onChange={(v) => set(drySubjectAtom, v)}
          />
          <Textarea
            label={tr(loc, 'sampleBodyLabel')}
            rows={2}
            placeholder={tr(loc, 'sampleBodyPlaceholder')}
            value={read(dryBodyAtom)}
            onChange={(v) => set(dryBodyAtom, v)}
          />
          <Button
            size="sm"
            variant="outline"
            icon="play"
            disabled={busy !== null}
            onPress={() => executeRuleDryRun()}
          >
            {tr(loc, 'testRuleBtn')}
          </Button>
          {dryRes ? (
            <Stack gap="xs">
              <Callout
                tone={dryRes.matched ? 'success' : 'warning'}
                title={
                  dryRes.matched
                    ? tr(loc, 'dryRunMatchedTitle')
                    : tr(loc, 'dryRunNotMatchedTitle')
                }
              >
                {dryRes.reason}
              </Callout>
              <KeyValue
                items={[
                  { label: tr(loc, 'dedupKeyLabel'), value: dryRes.dedupKey, code: true },
                  { label: tr(loc, 'workspaceLabel'), value: dryRes.workspaceName, code: true }
                ]}
              />
              <CodeView
                label={tr(loc, 'dryRunPromptPreviewLabel')}
                code={dryRes.promptPreview}
                wrap
                maxHeight="sm"
              />
            </Stack>
          ) : null}
        </Stack>
      </Collapsible>

      <Row gap="xs">
        <Button
          variant="solid"
          tone="accent"
          icon="check"
          disabled={busy !== null}
          onPress={() => saveRuleDraft()}
        >
          {tr(loc, 'saveRuleBtn')}
        </Button>
        <Button
          variant="outline"
          disabled={busy !== null}
          onPress={() => set(editingRuleIdAtom, null)}
        >
          {tr(loc, 'cancelBtn')}
        </Button>
      </Row>
    </Stack>
  )
}

function renderRulesTab(snap: PluginSnapshot, busy: string | null, loc: UiLocale) {
  if (read(editingRuleIdAtom) !== null) {
    return renderRuleEditor(snap, busy, loc)
  }

  return (
    <Stack gap="sm">
      <Row justify="between" align="center" gap="xs">
        <Box grow>
          <Text size="xs" muted>
            {tr(loc, 'rulesHelpText')}
          </Text>
        </Box>
        <Button
          variant="solid"
          tone="accent"
          size="sm"
          icon="add"
          disabled={busy !== null}
          onPress={() => openNewRuleEditor(snap)}
        >
          {tr(loc, 'newRuleBtn')}
        </Button>
      </Row>

      {snap.rules.length === 0 ? (
        <EmptyState
          icon="filter"
          title={tr(loc, 'emptyRulesTitle')}
          description={tr(loc, 'emptyRulesDesc')}
        >
          <Button size="sm" variant="solid" tone="accent" icon="add" onPress={() => openNewRuleEditor(snap)}>
            {tr(loc, 'addFirstRuleBtn')}
          </Button>
        </EmptyState>
      ) : (
        <Stack gap="xs">
          {snap.rules.map((rule) => {
            const boundMailbox = rule.mailboxId
              ? snap.mailboxes.find((m) => m.config.id === rule.mailboxId)
              : undefined
            const mailboxBadgeText = !rule.mailboxId
              ? tr(loc, 'anyMailboxBadge')
              : boundMailbox
                ? getMailboxDisplay(boundMailbox.config)
                : `${rule.mailboxId} (${tr(loc, 'mailboxDeletedSuffix')})`

            return (
              <Box
                key={rule.id}
                border={rule.enabled ? 'accent' : true}
                radius="md"
                padding="sm"
                background={rule.enabled ? 'card' : 'muted'}
                gap="xs"
              >
                <Row justify="between" align="center" gap="xs">
                  <Row gap="xs" align="center" wrap>
                    <Text weight="semibold" size="sm" truncate>
                      {rule.name}
                    </Text>
                    <Badge tone={rule.enabled ? 'success' : 'neutral'}>
                      {rule.enabled ? tr(loc, 'ruleActiveBadge') : tr(loc, 'ruleOffBadge')}
                    </Badge>
                  </Row>
                  <Switch
                    label={tr(loc, 'enableRuleAria', { name: rule.name })}
                    checked={rule.enabled}
                    disabled={busy !== null}
                    onChange={(c) => void toggleRuleEnabled(rule.id, c)}
                  />
                </Row>

                <Box
                  background={rule.enabled ? 'muted' : 'card'}
                  radius="sm"
                  padding="xs"
                  gap="xs"
                >
                  <Text size="xs" muted>
                    {`${tr(loc, 'whenFrom')} ${rule.allowedSenders.join(', ') || '-'}${
                      rule.subjectKeywords.length > 0
                        ? ` · ${tr(loc, 'subjectContains')} [${rule.subjectKeywords.join(' + ')}]`
                        : ''
                    }${
                      rule.bodyKeywords.length > 0
                        ? ` · ${tr(loc, 'bodyContains')} [${rule.bodyKeywords.join(' + ')}]`
                        : ''
                    }`}
                  </Text>
                  <Row gap="xs" wrap align="center">
                    <Badge tone={!rule.mailboxId || boundMailbox ? 'neutral' : 'warning'}>
                      {mailboxBadgeText}
                    </Badge>
                    <Text size="xs" muted>
                      {tr(loc, 'routeTo')}
                    </Text>
                    <Badge tone="accent">{rule.projectName || rule.projectId}</Badge>
                    {rule.baseBranch ? <Badge tone="neutral">{rule.baseBranch}</Badge> : null}
                    <Badge tone="neutral">
                      {rule.agent || tr(loc, 'workspaceOnlyTag')}
                    </Badge>
                    <Badge tone={rule.executionMode === 'plan-first' ? 'neutral' : 'warning'}>
                      {rule.executionMode === 'plan-first'
                        ? tr(loc, 'planFirstBadge')
                        : tr(loc, 'autoFixBadge')}
                    </Badge>
                    {rule.dedupRegex ? (
                      <Badge tone="neutral">{`${tr(loc, 'dedupBadgePrefix')}: ${rule.dedupRegex}`}</Badge>
                    ) : null}
                  </Row>
                </Box>

                <Row justify="end" gap="xs">
                  <Button
                    size="xs"
                    variant="outline"
                    icon="edit"
                    disabled={busy !== null}
                    onPress={() => openExistingRuleEditor(rule)}
                  >
                    {tr(loc, 'editTestBtn')}
                  </Button>
                  <Button
                    size="xs"
                    variant="ghost"
                    tone="danger"
                    icon="delete"
                    disabled={busy !== null}
                    onPress={() => deleteRuleById(rule.id)}
                  >
                    {tr(loc, 'deleteBtn')}
                  </Button>
                </Row>
              </Box>
            )
          })}
        </Stack>
      )}
    </Stack>
  )
}

function getDiscoverySourceBadge(source: MailboxDiscoveryResult['source'], loc: UiLocale): string {
  switch (source) {
    case 'domain':
      return tr(loc, 'sourceDomain')
    case 'srv':
      return 'DNS SRV'
    case 'mx':
      return 'DNS MX'
    default:
      return tr(loc, 'sourceManual')
  }
}

function renderLanguageCard(loc: UiLocale) {
  const fullLangOptions = [
    {
      value: 'auto',
      label: tr(loc, 'langFollowOrca', { host: env.locale || 'auto' })
    },
    ...LOCALE_NATIVE_OPTIONS
  ]

  return (
    <Box border radius="md" padding="sm" background="card" gap="xs">
      <Row justify="between" align="center" gap="xs">
        <Text weight="semibold" size="sm">
          {tr(loc, 'langPrefsTitle')}
        </Text>
        <Badge tone="neutral">{loc}</Badge>
      </Row>
      <Field label={tr(loc, 'langSelectField')}>
        <Select
          label={tr(loc, 'langSelectField')}
          labelHidden
          value={normalizeLocalePref(read(localePrefAtom))}
          options={fullLangOptions}
          onChange={(val) => set(localePrefAtom, val as LocalePref)}
        />
      </Field>
    </Box>
  )
}

function renderMailboxEditor(snap: PluginSnapshot, busy: string | null, loc: UiLocale) {
  const editingId = read(editingMailboxIdAtom)
  const isNew = editingId === '__new__' || snap.mailboxes.length === 0
  const hasSavedPassword = read(mbHasSavedPasswordAtom)
  const existingSnapshot = !isNew
    ? snap.mailboxes.find((m) => m.config.id === editingId) ?? null
    : null

  const presetId = read(mbPresetAtom)
  const presetInfo = PROVIDER_PRESETS[presetId] ?? PROVIDER_PRESETS.custom
  const discovery = read(discoveryAtom)
  const testResult = read(testResultAtom)
  const friendlyError = read(friendlyErrorAtom)
  const currentHost = read(mbHostAtom).trim()
  const currentPort = read(mbPortAtom).trim() || '993'

  const presetOptions = Object.values(PROVIDER_PRESETS).map((p) => ({
    value: p.id,
    label: getProviderLabel(p.id, loc)
  }))

  const tlsOptions: readonly { value: TlsMode; label: string }[] = [
    { value: 'tls', label: 'SSL / TLS (993)' },
    { value: 'starttls', label: 'STARTTLS (143)' },
    { value: 'plain', label: tr(loc, 'tlsPlainOption') }
  ]

  const discoveryDisplay = discovery ? getDiscoveryDisplay(discovery, loc) : null
  const activeHint = discoveryDisplay
    ? discoveryDisplay.hint
    : getProviderHint(presetInfo.id, loc)
  const activeHelpUrl = discovery ? discovery.authHelpUrl : presetInfo.authHelpUrl
  const activeTitle = discoveryDisplay
    ? discoveryDisplay.title
    : currentHost
      ? getProviderLabel(presetInfo.id, loc)
      : tr(loc, 'discoverAutoTitle')

  return (
    <Stack gap="sm">
      {snap.mailboxes.length > 0 ? (
        <Row justify="between" align="center">
          <Heading level={2}>
            {isNew ? tr(loc, 'newMailboxTitle') : tr(loc, 'editMailboxTitle')}
          </Heading>
          <Button
            variant="ghost"
            size="xs"
            onPress={() => {
              set(editingMailboxIdAtom, null)
              set(mailboxDirtyAtom, false)
            }}
          >
            {tr(loc, 'backToList')}
          </Button>
        </Row>
      ) : null}

      {existingSnapshot && existingSnapshot.hasPassword && existingSnapshot.config.host ? (
        <Box
          border={
            existingSnapshot.phase === 'error'
              ? 'danger'
              : existingSnapshot.config.enabled
                ? 'success'
                : true
          }
          background={
            existingSnapshot.phase === 'error'
              ? 'danger'
              : existingSnapshot.config.enabled
                ? 'success'
                : 'card'
          }
          radius="md"
          padding="sm"
          gap="xs"
        >
          <Row justify="between" align="center" gap="xs">
            <Text weight="semibold" size="sm" truncate>
              {getMailboxDisplay(existingSnapshot.config)}
            </Text>
            <Badge tone={existingSnapshot.config.enabled ? 'success' : 'neutral'}>
              {existingSnapshot.config.enabled
                ? tr(loc, 'connectedStatusActive')
                : tr(loc, 'connectedStatusPaused')}
            </Badge>
          </Row>
          <Row gap="xs" wrap align="center">
            <Badge tone="neutral">
              {`${existingSnapshot.config.host}:${existingSnapshot.config.port}/${existingSnapshot.config.folder}`}
            </Badge>
            <Badge tone="success">{tr(loc, 'osKeyringBadge')}</Badge>
            <Badge tone="neutral">{`UID ${existingSnapshot.cursor.lastUid}`}</Badge>
          </Row>
        </Box>
      ) : snap.mailboxes.length === 0 ? (
        <Callout tone="accent" icon="zap" title={tr(loc, 'quickSetupTitle')}>
          {tr(loc, 'quickSetupDesc')}
        </Callout>
      ) : null}

      {snap.secretProtection === 'unavailable' ? (
        <Callout tone="warning" title={tr(loc, 'keyringUnavailableTitle')}>
          {tr(loc, 'keyringUnavailableDesc')}
        </Callout>
      ) : null}

      <Field label={tr(loc, 'mailboxAliasLabel')}>
        <Input
          label={tr(loc, 'mailboxAliasLabel')}
          labelHidden
          placeholder={tr(loc, 'mailboxAliasPlaceholder')}
          value={read(mbLabelAtom)}
          onChange={(val) => {
            set(mailboxDirtyAtom, true)
            set(mbLabelAtom, val)
          }}
        />
      </Field>

      <Field
        label={tr(loc, 'emailAddressLabel')}
        description={tr(loc, 'emailAddressDesc')}
        required
      >
        <Row gap="xs" align="center">
          <Box grow>
            <Input
              label={tr(loc, 'emailAddressLabel')}
              labelHidden
              placeholder="name@company.com"
              value={read(mbUsernameAtom)}
              onChange={handleUsernameInputChange}
              onSubmit={(val) => void discoverMailboxSettings(val)}
            />
          </Box>
          <Button
            size="sm"
            variant="outline"
            icon="search"
            disabled={busy !== null}
            onPress={() => discoverMailboxSettings()}
          >
            {busy === 'discover' ? tr(loc, 'detectingBtn') : tr(loc, 'detectBtn')}
          </Button>
        </Row>
      </Field>

      <Callout
        tone={discovery && !discovery.found ? 'warning' : 'accent'}
        title={activeTitle}
        icon="info"
      >
        <Stack gap="xs">
          {discovery ? (
            <Row gap="xs" wrap align="center">
              <Badge tone={discovery.found ? 'success' : 'warning'}>
                {getDiscoverySourceBadge(discovery.source, loc)}
              </Badge>
              {discovery.host ? (
                <Badge tone="neutral">{`${discovery.host}:${discovery.port}`}</Badge>
              ) : null}
              {discovery.mxExchange ? (
                <Badge tone="neutral">{`MX: ${discovery.mxExchange}`}</Badge>
              ) : null}
            </Row>
          ) : currentHost ? (
            <Row gap="xs" wrap align="center">
              <Badge tone="neutral">{`${currentHost}:${currentPort}`}</Badge>
              <Badge tone="neutral">{read(mbFolderAtom) || 'INBOX'}</Badge>
            </Row>
          ) : null}

          <Text size="xs">{activeHint}</Text>

          {activeHelpUrl ? (
            <Link href={activeHelpUrl}>
              {tr(loc, 'openAuthHelpLink')}
            </Link>
          ) : null}
        </Stack>
      </Callout>

      <Field
        label={tr(loc, 'appPasswordLabel')}
        description={
          hasSavedPassword ? tr(loc, 'appPasswordDescSaved') : tr(loc, 'appPasswordDescNew')
        }
      >
        <Row gap="xs" align="center">
          <Box grow>
            <Input
              label={tr(loc, 'appPasswordLabel')}
              labelHidden
              type="password"
              placeholder={
                hasSavedPassword
                  ? tr(loc, 'appPasswordPlaceholderSaved')
                  : tr(loc, 'appPasswordPlaceholderNew')
              }
              value={read(mbPasswordAtom)}
              onChange={(val) => {
                set(friendlyErrorAtom, null)
                set(mbPasswordAtom, val)
              }}
              onSubmit={() => void connectAndSaveMailbox()}
            />
          </Box>
          {hasSavedPassword ? <Badge tone="success">{tr(loc, 'savedBadge')}</Badge> : null}
        </Row>
      </Field>

      <Row gap="xs" wrap>
        <Button
          variant="solid"
          tone="accent"
          icon="check"
          disabled={busy !== null}
          onPress={() => connectAndSaveMailbox()}
        >
          {busy === 'connectAndSave'
            ? tr(loc, 'connectingBtn')
            : tr(loc, 'connectAndEnableBtn')}
        </Button>
        <Button
          variant="outline"
          icon="refresh"
          disabled={busy !== null}
          onPress={() => testMailboxConnection()}
        >
          {busy === 'testMailbox' ? tr(loc, 'testingBtn') : tr(loc, 'testOnlyBtn')}
        </Button>
        <Button
          variant="ghost"
          disabled={busy !== null}
          onPress={() => saveMailboxConfig()}
        >
          {busy === 'saveMailbox' ? tr(loc, 'savingBtn') : tr(loc, 'saveOnlyBtn')}
        </Button>
        {hasSavedPassword ? (
          <Button
            variant="ghost"
            tone="danger"
            disabled={busy !== null}
            onPress={() => clearSavedPassword()}
          >
            {tr(loc, 'clearPasswordBtn')}
          </Button>
        ) : null}
      </Row>

      {testResult ? (
        testResult.ok ? (
          <Callout tone="success" title={tr(loc, 'imapVerifiedTitle')}>
            <Stack gap="xs">
              <Text size="xs">
                {tr(loc, 'imapVerifiedSummary', {
                  latency: testResult.latencyMs,
                  exists: testResult.exists,
                  idleText: testResult.idleSupported
                    ? tr(loc, 'imapIdleReady')
                    : tr(loc, 'imapPollingFallback')
                })}
              </Text>
              <KeyValue
                items={[
                  { label: 'Folder', value: testResult.folder, code: true },
                  { label: 'UIDVALIDITY', value: testResult.uidValidity, code: true },
                  { label: 'UIDNEXT', value: testResult.uidNext, code: true }
                ]}
              />
            </Stack>
          </Callout>
        ) : (
          <Callout tone="danger" title={tr(loc, 'imapFailedTitle')}>
            {friendlyError || testResult.error || tr(loc, 'imapFailedFallback')}
          </Callout>
        )
      ) : null}

      <Collapsible
        title={tr(loc, 'advancedConnTitle')}
        open={read(advancedOpenAtom)}
        onChange={(open) => set(advancedOpenAtom, open)}
      >
        <Stack gap="sm">
          <Field label={tr(loc, 'presetLabel')}>
            <Select
              label={tr(loc, 'presetLabel')}
              labelHidden
              value={presetId}
              options={presetOptions}
              onChange={(val) => applyPreset(val as ProviderPresetId)}
            />
          </Field>

          <Row gap="xs">
            <Box grow>
              <Field label={tr(loc, 'imapHostLabel')} required>
                <Input
                  label={tr(loc, 'imapHostLabel')}
                  labelHidden
                  placeholder="imap.gmail.com"
                  value={read(mbHostAtom)}
                  onChange={(val) => {
                    set(mailboxDirtyAtom, true)
                    set(mbHostAtom, val)
                  }}
                />
              </Field>
            </Box>
            <Box width={96}>
              <Field label={tr(loc, 'portLabel')} required>
                <Input
                  label={tr(loc, 'portLabel')}
                  labelHidden
                  placeholder="993"
                  value={read(mbPortAtom)}
                  onChange={(val) => {
                    set(mailboxDirtyAtom, true)
                    set(mbPortAtom, val)
                  }}
                />
              </Field>
            </Box>
          </Row>

          <Row gap="xs">
            <Box grow>
              <Field label={tr(loc, 'encryptionLabel')}>
                <Select
                  label={tr(loc, 'encryptionLabel')}
                  labelHidden
                  value={read(mbTlsModeAtom)}
                  options={tlsOptions}
                  onChange={(val) => {
                    set(mailboxDirtyAtom, true)
                    set(mbTlsModeAtom, val as TlsMode)
                  }}
                />
              </Field>
            </Box>
            <Box width={120}>
              <Field label={tr(loc, 'folderLabel')} required>
                <Input
                  label={tr(loc, 'folderLabel')}
                  labelHidden
                  placeholder="INBOX"
                  value={read(mbFolderAtom)}
                  onChange={(val) => {
                    set(mailboxDirtyAtom, true)
                    set(mbFolderAtom, val)
                  }}
                />
              </Field>
            </Box>
          </Row>

          <Row gap="xs">
            <Box grow>
              <Field label={tr(loc, 'pollIntervalLabel')}>
                <Input
                  label={tr(loc, 'pollIntervalShort')}
                  labelHidden
                  value={read(mbPollSecAtom)}
                  onChange={(val) => {
                    set(mailboxDirtyAtom, true)
                    set(mbPollSecAtom, val)
                  }}
                />
              </Field>
            </Box>
            <Box grow>
              <Field label={tr(loc, 'maxConcurrentLabel')}>
                <Input
                  label={tr(loc, 'maxConcurrentShort')}
                  labelHidden
                  value={read(mbMaxConcurrentAtom)}
                  onChange={(val) => {
                    set(mailboxDirtyAtom, true)
                    set(mbMaxConcurrentAtom, val)
                  }}
                />
              </Field>
            </Box>
          </Row>

          <Field label={tr(loc, 'proxyUrlLabel')}>
            <Row gap="xs" align="center">
              <Box grow>
                <Input
                  label={tr(loc, 'proxyUrlShort')}
                  labelHidden
                  placeholder={tr(loc, 'proxyUrlPlaceholder')}
                  value={read(mbProxyUrlAtom)}
                  onChange={(val) => {
                    set(mailboxDirtyAtom, true)
                    set(mbProxyUrlAtom, val)
                  }}
                />
              </Box>
              <Button
                size="sm"
                variant="outline"
                icon="search"
                disabled={busy !== null}
                onPress={() => detectAndFillProxy()}
              >
                {tr(loc, 'detectProxyBtn')}
              </Button>
            </Row>
          </Field>

          <Switch
            label={tr(loc, 'sendImapIdSwitch')}
            checked={read(mbSendImapIdAtom)}
            onChange={(c) => {
              set(mailboxDirtyAtom, true)
              set(mbSendImapIdAtom, c)
            }}
          />
          <Switch
            label={tr(loc, 'allowSelfSignedSwitch')}
            checked={read(mbAllowSelfSignedAtom)}
            onChange={(c) => {
              set(mailboxDirtyAtom, true)
              set(mbAllowSelfSignedAtom, c)
            }}
          />
          <Switch
            label={tr(loc, 'enableBgSwitch')}
            checked={read(mbEnabledAtom)}
            onChange={(c) => {
              set(mailboxDirtyAtom, true)
              set(mbEnabledAtom, c)
            }}
          />
        </Stack>
      </Collapsible>

      {renderLanguageCard(loc)}
    </Stack>
  )
}

function renderMailboxTab(snap: PluginSnapshot, busy: string | null, loc: UiLocale) {
  if (snap.mailboxes.length === 0 || read(editingMailboxIdAtom) !== null) {
    return renderMailboxEditor(snap, busy, loc)
  }

  return (
    <Stack gap="sm">
      <Row justify="between" align="center" gap="xs">
        <Box grow>
          <Text size="xs" muted>
            {tr(loc, 'mailboxesHelpText')}
          </Text>
        </Box>
        <Button
          variant="solid"
          tone="accent"
          size="sm"
          icon="add"
          disabled={busy !== null}
          onPress={() => openNewMailboxEditor()}
        >
          {tr(loc, 'addMailboxBtn')}
        </Button>
      </Row>

      {snap.secretProtection === 'unavailable' ? (
        <Callout tone="warning" title={tr(loc, 'keyringUnavailableTitle')}>
          {tr(loc, 'keyringUnavailableDesc')}
        </Callout>
      ) : null}

      <Stack gap="xs">
        {snap.mailboxes.map((mb) => {
          const pm = getPhaseMeta(mb.phase, loc)
          const displayName = getMailboxDisplay(mb.config)
          const boundRuleCount = snap.rules.filter(
            (r) => !r.mailboxId || r.mailboxId === mb.config.id
          ).length
          const boxBorder: true | Tone =
            mb.phase === 'error' || mb.phase === 'backing_off'
              ? 'danger'
              : mb.config.enabled && mb.hasPassword
                ? 'accent'
                : true

          return (
            <Box
              key={mb.config.id}
              border={boxBorder}
              radius="md"
              padding="sm"
              background={mb.config.enabled ? 'card' : 'muted'}
              gap="xs"
            >
              <Row justify="between" align="center" gap="xs">
                <Row gap="xs" align="center" wrap>
                  <Text weight="semibold" size="sm" truncate>
                    {displayName}
                  </Text>
                  <Badge tone={pm.tone}>{pm.label}</Badge>
                </Row>
                <Switch
                  label={tr(loc, 'enableMailboxAria', { name: displayName })}
                  checked={mb.config.enabled}
                  disabled={busy !== null || !mb.hasPassword}
                  onChange={(c) => void toggleSingleMailbox(mb.config.id, c)}
                />
              </Row>

              {mb.config.label && mb.config.username && mb.config.label !== mb.config.username ? (
                <Text size="xs" muted truncate>
                  {mb.config.username}
                </Text>
              ) : null}

              <Row gap="xs" wrap align="center">
                <Badge tone="neutral">{`${mb.config.host}:${mb.config.port}/${mb.config.folder}`}</Badge>
                {mb.config.proxyUrl ? (
                  <Badge tone="neutral">
                    {mb.config.proxyUrl.replace(/((?:https?|socks5h?|socks):\/\/)([^/@\s]+)@/gi, '$1***@')}
                  </Badge>
                ) : null}
                {mb.hasPassword ? (
                  <Badge tone="success">{tr(loc, 'osKeyringBadge')}</Badge>
                ) : (
                  <Badge tone="warning">{tr(loc, 'missingPasswordBadge')}</Badge>
                )}
                <Badge tone="neutral">{`UID ${mb.cursor.lastUid}`}</Badge>
                {mb.idleSupported !== null ? (
                  <Badge tone={mb.idleSupported ? 'success' : 'neutral'}>
                    {mb.idleSupported ? 'IDLE' : 'Poll'}
                  </Badge>
                ) : null}
                <Badge tone="neutral">
                  {tr(loc, 'mailboxRulesCount', { count: boundRuleCount })}
                </Badge>
              </Row>

              {mb.lastError ? (
                <Callout tone="danger" icon="warning">
                  <Text size="xs">{mb.lastError}</Text>
                </Callout>
              ) : null}

              <Row justify="end" gap="xs">
                <Button
                  size="xs"
                  variant="outline"
                  icon="refresh"
                  disabled={busy !== null || !mb.hasPassword}
                  onPress={() => runCheckNow(mb.config.id)}
                >
                  {tr(loc, 'checkOneBtn')}
                </Button>
                <Button
                  size="xs"
                  variant="outline"
                  icon="edit"
                  disabled={busy !== null}
                  onPress={() => openExistingMailboxEditor(mb)}
                >
                  {tr(loc, 'editBtn')}
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  tone="danger"
                  icon="delete"
                  disabled={busy !== null}
                  onPress={() => deleteMailboxById(mb.config.id)}
                >
                  {tr(loc, 'deleteBtn')}
                </Button>
              </Row>
            </Box>
          )
        })}
      </Stack>

      {renderLanguageCard(loc)}
    </Stack>
  )
}

export default function Panel() {
  const loc = currentLocale()
  const prefValue = normalizeLocalePref(read(localePrefAtom))
  const snap = read(snapshotAtom)
  const isLoading = read(loadingAtom)
  const busy = read(busyAtom)
  const feedback = read(feedbackAtom)
  const currentTab = read(activeTab)

  if (isLoading && !snap) {
    return (
      <Stack gap="md">
        <Heading level={1}>Mail Trigger</Heading>
        <Skeleton shape="block" lines={3} label={tr(loc, 'loadingLabel')} />
        <Skeleton shape="text" lines={4} label={tr(loc, 'loadingTasksLabel')} />
      </Stack>
    )
  }

  if (!snap) {
    return (
      <Stack gap="md">
        <Heading level={1}>Mail Trigger</Heading>
        <Callout tone="danger" title={tr(loc, 'workerUnavailableTitle')}>
          {feedback?.text ?? tr(loc, 'workerUnavailableDesc')}
        </Callout>
        <Button icon="refresh" onPress={() => refreshSnapshot()}>
          {tr(loc, 'retryConnect')}
        </Button>
      </Stack>
    )
  }

  const phaseMeta = getPhaseMeta(snap.phase, loc)
  const enabledRulesCount = snap.rules.filter((r) => r.enabled).length
  const dedupedCount = snap.tasks.filter((item) => item.status === 'duplicate_skipped').length
  const activeMailboxesCount = snap.mailboxes.filter((m) => m.config.enabled && m.hasPassword).length
  const anyMailboxEnabled = snap.mailboxes.some((m) => m.config.enabled)
  const lastCheckMs = snap.lastCheckAt ? Date.parse(snap.lastCheckAt) : Number.NaN

  const heroSubtitle =
    snap.mailboxes.length === 0
      ? tr(loc, 'heroSubtitleEmpty')
      : snap.mailboxes.length === 1
        ? `${snap.mailboxes[0].config.username || snap.mailboxes[0].config.label || '-'} @ ${
            snap.mailboxes[0].config.host || '-'
          }`
        : tr(loc, 'heroSubtitleMulti', {
            active: activeMailboxesCount,
            total: snap.mailboxes.length
          })

  const heroBorder: true | Tone =
    snap.phase === 'error' || snap.phase === 'backing_off'
      ? 'danger'
      : snap.phase === 'listening'
        ? 'accent'
        : true

  const mailboxTabLabel =
    snap.mailboxes.length > 0
      ? tr(loc, 'tabMailboxCount', { count: snap.mailboxes.length })
      : tr(loc, 'tabMailbox')

  return (
    <Stack gap="sm">
      <Box border={heroBorder} radius="lg" padding="sm" background="card" gap="sm">
        <Row justify="between" align="center" wrap gap="xs">
          <Row gap="xs" align="center">
            <Image src="assets/icon.png" alt="" size="xs" rounded />
            <Stack gap="none">
              <Heading level={1}>Mail Trigger</Heading>
              <Text size="xs" muted truncate>
                {heroSubtitle}
              </Text>
            </Stack>
          </Row>
          <Row gap="xs" align="center">
            <Badge tone={phaseMeta.tone}>{phaseMeta.label}</Badge>
            <Select
              label={tr(loc, 'langSelectLabel')}
              labelHidden
              value={prefValue}
              options={LOCALE_SHORT_OPTIONS}
              onChange={(val) => set(localePrefAtom, val as LocalePref)}
            />
          </Row>
        </Row>

        <Row gap="xs" wrap>
          <Box grow minWidth={110} border radius="md" padding="sm" background="muted" gap="none">
            <Text size="xs" muted>
              {tr(loc, 'kpiTasksLabel')}
            </Text>
            <Heading level={2}>{String(snap.tasks.length)}</Heading>
            <Text size="xs" muted>
              {tr(loc, 'kpiTasksSub')}
            </Text>
          </Box>

          <Box
            grow
            minWidth={110}
            border={snap.activeWorktreeCount > 0 ? 'accent' : true}
            radius="md"
            padding="sm"
            background="muted"
            gap="none"
          >
            <Row justify="between" align="center" gap="xs">
              <Text size="xs" muted>
                {tr(loc, 'kpiRunningLabel')}
              </Text>
              {snap.activeWorktreeCount > 0 ? (
                <Badge tone="accent">{tr(loc, 'kpiRunningLive')}</Badge>
              ) : null}
            </Row>
            <Heading level={2}>{String(snap.activeWorktreeCount)}</Heading>
            <Text size="xs" muted>
              {tr(loc, 'kpiRunningLimit', { max: snap.totalMaxConcurrent })}
            </Text>
          </Box>

          <Box grow minWidth={110} border radius="md" padding="sm" background="muted" gap="none">
            <Text size="xs" muted>
              {tr(loc, 'kpiRulesLabel')}
            </Text>
            <Heading level={2}>{`${enabledRulesCount}/${snap.rules.length}`}</Heading>
            <Text size="xs" muted>
              {tr(loc, 'kpiRulesProjects', { count: snap.projects.length })}
            </Text>
          </Box>

          <Box grow minWidth={110} border radius="md" padding="sm" background="muted" gap="none">
            <Text size="xs" muted>
              {tr(loc, 'kpiDedupedLabel')}
            </Text>
            <Heading level={2}>{String(dedupedCount)}</Heading>
            <Text size="xs" muted>
              {snap.mailboxes.length <= 1
                ? `UID ${snap.mailboxes[0]?.cursor.lastUid ?? 0}`
                : tr(loc, 'kpiActiveMailboxes', {
                    active: activeMailboxesCount,
                    total: snap.mailboxes.length
                  })}
            </Text>
          </Box>
        </Row>

        {snap.phase === 'polling' || snap.phase === 'connecting' ? (
          <Progress label={tr(loc, 'syncingMailbox')} labelHidden />
        ) : null}

        <Row justify="between" align="center" wrap gap="xs">
          <Toolbar label={tr(loc, 'controlsToolbarLabel')} gap="xs">
            <Button
              size="sm"
              variant={anyMailboxEnabled ? 'outline' : 'solid'}
              icon={anyMailboxEnabled ? 'pause' : 'play'}
              disabled={busy !== null || snap.phase === 'unconfigured'}
              onPress={() => toggleAllMailboxes()}
            >
              {anyMailboxEnabled ? tr(loc, 'btnPause') : tr(loc, 'btnStart')}
            </Button>
            <Button
              size="sm"
              variant="outline"
              icon="refresh"
              disabled={busy !== null || snap.phase === 'unconfigured'}
              onPress={() => runCheckNow()}
            >
              {busy === 'check' ? tr(loc, 'btnChecking') : tr(loc, 'btnCheck')}
            </Button>
            <IconButton
              icon="activity"
              label={tr(loc, 'btnRefreshTooltip')}
              size="sm"
              variant="ghost"
              disabled={busy !== null}
              onPress={() => refreshSnapshot()}
            />
          </Toolbar>

          <Row gap="xs" align="center">
            {snap.idleSupported !== null ? (
              <Badge tone={snap.idleSupported ? 'success' : 'neutral'}>
                {snap.idleSupported ? 'IDLE' : 'Poll'}
              </Badge>
            ) : null}
            {Number.isFinite(lastCheckMs) ? (
              <Text size="xs" muted>
                <RelativeTime at={lastCheckMs} format="short" muted />
              </Text>
            ) : null}
          </Row>
        </Row>
      </Box>

      {snap.lastError ? (
        <Callout tone="danger" title={tr(loc, 'syncErrorTitle')}>
          {snap.lastError}
        </Callout>
      ) : null}

      {feedback ? (
        <Callout tone={feedback.tone}>
          <Row justify="between" align="center" gap="xs">
            <Box grow>
              <Text size="xs">{feedback.text}</Text>
            </Box>
            <IconButton
              icon="close"
              label={tr(loc, 'dismissLabel')}
              size="xs"
              variant="ghost"
              onPress={() => set(feedbackAtom, null)}
            />
          </Row>
        </Callout>
      ) : null}

      <Separator />

      <Tabs
        label={tr(loc, 'sectionsLabel')}
        value={currentTab}
        onChange={(val) => {
          set(activeTab, val as TabId)
          set(feedbackAtom, null)
        }}
      >
        <Tab value="tasks" label={tr(loc, 'tabTasks', { count: snap.tasks.length })} icon="zap">
          {renderTasksTab(snap, busy, loc)}
        </Tab>
        <Tab value="rules" label={tr(loc, 'tabRules', { count: snap.rules.length })} icon="filter">
          {renderRulesTab(snap, busy, loc)}
        </Tab>
        <Tab value="mailbox" label={mailboxTabLabel} icon="settings">
          {renderMailboxTab(snap, busy, loc)}
        </Tab>
      </Tabs>
    </Stack>
  )
}
