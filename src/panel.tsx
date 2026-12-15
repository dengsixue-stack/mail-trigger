/**
 * Mail Trigger 原生 Orca Components 面板（无构建步骤）
 *
 * 严格遵循 Orca 组件面板规范：仅使用 atom/derived/read/set/update 状态管理，
 * 不使用 React Hooks 或 DOM API，支持中英文自动切换。
 */
import {
  atom,
  Badge,
  Box,
  Button,
  Callout,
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
  CodeView,
  type PanelContext,
  type Tone
} from 'orca'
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
  type MailPhase,
  type PluginSnapshot,
  type ProviderPresetId,
  type RuleExecutionMode,
  type TlsMode,
  type TriggerRule
} from './types.ts'

const DEFAULT_AGENT_SENTINEL = '__default__'

type TabId = 'tasks' | 'rules' | 'mailbox'
type FeedbackState = { tone: Tone; text: string } | null

/** 持久化语言偏好与当前选中页签 */
export type LocalePref = 'auto' | 'zh' | 'en'
const localePrefAtom = atom<LocalePref>('mail-trigger.locale', 'auto', { persist: 'plugin' })
const activeTab = atom<TabId>('mail-trigger.tab', 'tasks', { persist: 'plugin' })
const snapshotAtom = atom<PluginSnapshot | null>(null)
const loadingAtom = atom(true)
const busyAtom = atom<string | null>(null)
const feedbackAtom = atom<FeedbackState>(null)

// 任务页筛选状态
type TaskStatusFilter = 'all' | 'active' | 'done' | 'skipped' | 'failed'
const taskSearchAtom = atom('')
const taskRuleFilterAtom = atom('__all__')
const taskStatusFilterAtom = atom<TaskStatusFilter>('all')

/** 当前实际生效的界面语言 */
function currentLocaleCode(): 'zh' | 'en' {
  const pref = read(localePrefAtom)
  if (pref === 'zh') return 'zh'
  if (pref === 'en') return 'en'
  return (env.locale || '').toLowerCase().startsWith('zh') ? 'zh' : 'en'
}

/** 是否使用简体中文界面 */
function isZh(): boolean {
  return currentLocaleCode() === 'zh'
}

function t(zh: string, en: string): string {
  return isZh() ? zh : en
}

function toggleQuickLanguage(): void {
  set(localePrefAtom, isZh() ? 'en' : 'zh')
}

// 邮箱表单草稿状态
const mailboxDirtyAtom = atom(false)
const mbEnabledAtom = atom(false)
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
const testResultAtom = atom<ImapTestResult | null>(null)
const discoveryAtom = atom<MailboxDiscoveryResult | null>(null)
const advancedOpenAtom = atom(false)
const friendlyErrorAtom = atom<string | null>(null)

// 规则编辑状态
const editingRuleIdAtom = atom<string | null>(null)
const rIdAtom = atom('')
const rNameAtom = atom('')
const rEnabledAtom = atom(true)
const rProjectIdAtom = atom('')
const rBaseBranchAtom = atom('')
const rAgentAtom = atom(DEFAULT_AGENT_SENTINEL)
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

function seedMailboxDraft(mb: MailboxConfig): void {
  set(mbEnabledAtom, mb.enabled)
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
}

function applySnapshot(snap: PluginSnapshot, forceSeedMailbox = false): void {
  set(snapshotAtom, snap)
  if (forceSeedMailbox || !read(mailboxDirtyAtom)) {
    seedMailboxDraft(snap.mailbox)
    if (forceSeedMailbox) set(mailboxDirtyAtom, false)
  }
}

function collectMailboxFromDraft(): MailboxConfig {
  return {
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
    allowSelfSignedCert: read(mbAllowSelfSignedAtom)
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

async function toggleListening(): Promise<void> {
  const snap = read(snapshotAtom)
  if (!snap) return
  set(busyAtom, 'toggle')
  set(feedbackAtom, null)
  try {
    const next = await plugin.request('mailbox.toggle', { enabled: !snap.mailbox.enabled })
    applySnapshot(next, true)
    set(feedbackAtom, {
      tone: 'accent',
      text: next.mailbox.enabled
        ? t('已开启后台邮件监听。', 'Background mail listening started.')
        : t('已暂停后台邮件监听。', 'Background mail listening paused.')
    })
  } catch (err) {
    set(feedbackAtom, { tone: 'danger', text: formatError(err) })
  } finally {
    set(busyAtom, null)
  }
}

async function runCheckNow(): Promise<void> {
  set(busyAtom, 'check')
  set(feedbackAtom, null)
  try {
    const res = await plugin.request('mailbox.checkNow')
    applySnapshot(res.snapshot)
    if (res.error) {
      set(feedbackAtom, { tone: 'danger', text: res.error })
    } else {
      set(feedbackAtom, {
        tone: res.dispatchedCount > 0 ? 'success' : 'accent',
        text: t(
          `巡检完成：命中 ${res.matchedCount} 封，新建任务 ${res.dispatchedCount} 个，去重跳过 ${res.skippedCount} 封。`,
          `Check complete: ${res.matchedCount} matched, ${res.dispatchedCount} dispatched, ${res.skippedCount} skipped.`
        )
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
  const email = (emailArg ?? read(mbUsernameAtom)).trim()
  if (!email.includes('@')) {
    set(feedbackAtom, {
      tone: 'warning',
      text: t('请先输入包含 @ 的完整邮箱地址。', 'Please enter a complete email address first.')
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

async function testMailboxConnection(): Promise<void> {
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
    const locale = currentLocaleCode()
    const res = await plugin.request(
      'mailbox.test',
      pwd ? { mailbox: draft, password: pwd, locale } : { mailbox: draft, locale }
    )
    set(testResultAtom, res)
  } catch (err) {
    set(feedbackAtom, { tone: 'danger', text: formatError(err) })
  } finally {
    set(busyAtom, null)
  }
}

async function connectAndSaveMailbox(): Promise<void> {
  set(busyAtom, 'connectAndSave')
  set(feedbackAtom, null)
  set(friendlyErrorAtom, null)
  set(testResultAtom, null)
  try {
    const draft = collectMailboxFromDraft()
    const pwd = read(mbPasswordAtom)
    const locale = currentLocaleCode()
    const res = await plugin.request(
      'mailbox.connectAndSave',
      pwd
        ? { mailbox: draft, password: pwd, enableOnSuccess: true, locale }
        : { mailbox: draft, enableOnSuccess: true, locale }
    )
    set(testResultAtom, res.test)
    if (!res.ok) {
      set(friendlyErrorAtom, res.friendlyError ?? res.test.error)
      return
    }
    set(mbPasswordAtom, '')
    set(mailboxDirtyAtom, false)
    applySnapshot(res.snapshot, true)
    set(feedbackAtom, {
      tone: 'success',
      text: t('邮箱连接验证通过，已安全保存凭证并开启监听。', 'Mailbox verified, saved securely, and listening enabled.')
    })
  } catch (err) {
    set(feedbackAtom, { tone: 'danger', text: formatError(err) })
  } finally {
    set(busyAtom, null)
  }
}

async function saveMailboxConfig(): Promise<void> {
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
    applySnapshot(next, true)
    set(feedbackAtom, {
      tone: 'success',
      text: t('邮箱配置已安全保存。', 'Mailbox settings saved securely.')
    })
  } catch (err) {
    set(feedbackAtom, { tone: 'danger', text: formatError(err) })
  } finally {
    set(busyAtom, null)
  }
}

async function clearSavedPassword(): Promise<void> {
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
    applySnapshot(next, true)
    set(feedbackAtom, {
      tone: 'warning',
      text: t('已清除钥匙串中的邮箱密码，并暂停监听。', 'Cleared password from OS keyring and paused listening.')
    })
  } catch (err) {
    set(feedbackAtom, { tone: 'danger', text: formatError(err) })
  } finally {
    set(busyAtom, null)
  }
}

async function saveRuleDraft(): Promise<void> {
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
      text: t(`规则「${rule.name}」已保存。`, `Rule "${rule.name}" saved.`)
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
  set(busyAtom, 'saveRule')
  set(feedbackAtom, null)
  try {
    const next = await plugin.request('rule.delete', { id })
    applySnapshot(next)
    set(feedbackAtom, {
      tone: 'accent',
      text: t('已删除触发规则。', 'Trigger rule removed.')
    })
  } catch (err) {
    set(feedbackAtom, { tone: 'danger', text: formatError(err) })
  } finally {
    set(busyAtom, null)
  }
}

async function executeRuleDryRun(): Promise<void> {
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
      locale: currentLocaleCode()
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

function getPhaseMeta(phase: MailPhase): { label: string; tone: Tone } {
  switch (phase) {
    case 'listening':
      return { label: t('实时监听中 (IDLE)', 'Listening (IDLE)'), tone: 'success' }
    case 'polling':
    case 'connecting':
      return { label: t('同步巡检中', 'Syncing'), tone: 'accent' }
    case 'backing_off':
      return { label: t('重连退避中', 'Backing Off'), tone: 'warning' }
    case 'error':
      return { label: t('连接异常', 'Error'), tone: 'danger' }
    case 'paused':
      return { label: t('已暂停', 'Paused'), tone: 'neutral' }
    default:
      return { label: t('待配置邮箱', 'Setup Needed'), tone: 'warning' }
  }
}

function getTaskStatusMeta(status: DispatchedTask['status']): { label: string; tone: Tone } {
  switch (status) {
    case 'working':
      return { label: t('Agent 运行中', 'Working'), tone: 'accent' }
    case 'done':
      return { label: t('已完成', 'Done'), tone: 'success' }
    case 'duplicate_skipped':
      return { label: t('重复已跳过', 'Skipped (Dup)'), tone: 'neutral' }
    case 'failed':
      return { label: t('派发失败', 'Failed'), tone: 'danger' }
    default:
      return { label: t('已派发', 'Dispatched'), tone: 'accent' }
  }
}

/** 面板生命周期初始化 */
export function setup(ctx: PanelContext): void {
  const gen = ++setupGeneration
  set(loadingAtom, true)
  set(feedbackAtom, null)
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

function renderTasksTab(snap: PluginSnapshot, busy: string | null) {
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
      task.projectName.toLowerCase().includes(search)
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
    { value: '__all__', label: t('全部规则', 'All rules') },
    ...snap.rules.map((r) => ({ value: r.id, label: r.name }))
  ]

  const statusChips: readonly { id: TaskStatusFilter; label: string; count: number }[] = [
    { id: 'all', label: t('全部', 'All'), count: baseTasks.length },
    { id: 'active', label: t('进行中', 'Active'), count: activeCount },
    { id: 'done', label: t('已完成', 'Done'), count: doneCount },
    { id: 'skipped', label: t('已跳过', 'Skipped'), count: skippedCount },
    { id: 'failed', label: t('失败', 'Failed'), count: failedCount }
  ]

  const isUnconfigured = snap.phase === 'unconfigured'
  const hasNoRules = snap.rules.length === 0

  return (
    <Stack gap="sm">
      <Row gap="xs" align="center">
        <Box grow>
          <Input
            label={t('搜索任务', 'Search tasks')}
            labelHidden
            type="search"
            placeholder={t('按主题、发件人或项目搜索...', 'Filter by subject, sender, project...')}
            value={read(taskSearchAtom)}
            onChange={(val) => set(taskSearchAtom, val)}
          />
        </Box>
        {snap.rules.length > 0 ? (
          <Select
            label={t('按规则筛选', 'Filter by rule')}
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
              {`${chip.label} (${chip.count})`}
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
            {t('清空历史', 'Clear History')}
          </Button>
        ) : null}
      </Row>

      {filteredTasks.length === 0 ? (
        <EmptyState
          icon={isUnconfigured ? 'settings' : hasNoRules ? 'filter' : 'bell'}
          title={
            isUnconfigured
              ? t('尚未配置 IMAP 邮箱', 'IMAP mailbox not configured')
              : hasNoRules
                ? t('还没有触发规则', 'No trigger rules yet')
                : t('暂无匹配任务', 'No matching tasks')
          }
          description={
            isUnconfigured
              ? t(
                  '请先前往「邮箱设置」填写邮箱地址与授权码，一键识别并连通监听。',
                  'Enter your email and App Password in Mailbox Settings to auto-detect and start listening.'
                )
              : hasNoRules
                ? t(
                    '前往「规则」绑定发件人白名单与目标 Orca 项目，命中邮件后将自动拉起工作区。',
                    'Add a routing rule with sender allowlist and target Orca project.'
                  )
                : t(
                    '开启监听后，符合规则的新邮件会自动派发到这里并生成独立工作区。',
                    'Matching incoming emails will automatically create Orca workspaces here.'
                  )
          }
        >
          {isUnconfigured ? (
            <Button size="sm" variant="solid" tone="accent" onPress={() => set(activeTab, 'mailbox')}>
              {t('去配置邮箱', 'Setup Mailbox')}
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
              {t('创建首条规则', 'Create First Rule')}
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
              {t('重置筛选条件', 'Reset Filters')}
            </Button>
          ) : undefined}
        </EmptyState>
      ) : (
        <Stack gap="xs">
          {filteredTasks.map((task) => {
            const st = getTaskStatusMeta(task.status)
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
                  <Progress label={t('Agent 正在工作区执行', 'Agent running in workspace')} labelHidden />
                ) : null}

                <Text size="xs" muted truncate>
                  {`${task.sender} → ${task.projectName || task.projectId}`}
                </Text>

                <Row justify="between" align="center" wrap gap="xs">
                  <Row gap="xs" align="center" wrap>
                    <Badge tone="accent">{task.ruleName}</Badge>
                    {task.agent ? <Badge tone="neutral">{task.agent}</Badge> : null}
                    {task.attachmentCount > 0 ? (
                      <Badge tone="neutral">
                        {t(`${task.attachmentCount} 附件`, `${task.attachmentCount} files`)}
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
                      {t('打开工作区', 'Open')}
                    </Button>
                  ) : null}
                </Row>

                {task.error ? (
                  <Callout tone="danger" icon="warning">
                    <Text size="xs">{task.error}</Text>
                  </Callout>
                ) : null}

                <Collapsible title={t('技术追踪详情', 'Technical Details')}>
                  <KeyValue
                    items={[
                      { label: 'UID', value: task.uid, code: true },
                      { label: t('去重键', 'Dedup Key'), value: task.dedupKey, code: true },
                      { label: t('工作区', 'Workspace'), value: task.workspaceName ?? '-', code: true },
                      { label: t('附件目录', 'Attachments'), value: task.attachmentDir ?? '-', code: true }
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

function renderRuleEditor(snap: PluginSnapshot, busy: string | null) {
  const isNew = read(editingRuleIdAtom) === '__new__'
  const selectedProjId = read(rProjectIdAtom)

  const projectOptions = snap.projects.map((p) => ({
    value: p.id,
    label: p.name
  }))
  if (selectedProjId && !projectOptions.some((o) => o.value === selectedProjId)) {
    projectOptions.unshift({
      value: selectedProjId,
      label: `${selectedProjId} (${t('当前不可用', 'Unavailable')})`
    })
  }
  if (projectOptions.length === 0) {
    projectOptions.push({
      value: '',
      label: t('暂无可用 Orca 项目', 'No Orca projects available')
    })
  }

  const agentOptions = SUPPORTED_AGENTS.map((a) => ({
    value: a.value || DEFAULT_AGENT_SENTINEL,
    label: isZh() ? a.labelZh : a.labelEn
  }))

  const modeOptions = [
    {
      value: 'plan-first',
      label: t('先拟定方案，再等待确认（推荐）', 'Plan first, wait for confirmation (Recommended)'),
      description: t(
        '适合外部来源或生产项目，避免邮件直接改代码。',
        'Safer default: analyzes issue and proposes a plan before editing files.'
      )
    },
    {
      value: 'auto-fix',
      label: t('在隔离工作树中直接分析并修复', 'Investigate & fix directly in worktree'),
      description: t(
        '自动定位并修复问题且执行测试（仍处于独立 Git 工作树）。',
        'Implements fix and runs tests directly inside an isolated worktree.'
      )
    }
  ]

  const dryRes = read(dryResultAtom)

  return (
    <Stack gap="sm">
      <Row justify="between" align="center">
        <Heading level={2}>
          {isNew ? t('新建触发规则', 'New Trigger Rule') : t('编辑触发规则', 'Edit Trigger Rule')}
        </Heading>
        <Button
          variant="ghost"
          size="xs"
          onPress={() => set(editingRuleIdAtom, null)}
        >
          {t('返回列表', 'Back')}
        </Button>
      </Row>

      {snap.projects.length === 0 ? (
        <Callout tone="warning" title={t('未检测到 Orca 项目', 'No Orca Projects Found')}>
          {t(
            '请先在 Orca 侧栏添加一个 Git 仓库或文件夹项目，再绑定触发规则。',
            'Add at least one Git repo or folder project in Orca before creating a rule.'
          )}
        </Callout>
      ) : null}

      <Field label={t('规则名称', 'Rule Name')} required>
        <Input
          label={t('规则名称', 'Rule Name')}
          labelHidden
          placeholder={t('例如：生产报错告警、客户反馈跟进', 'e.g. Prod Alerts / Bug Triage')}
          value={read(rNameAtom)}
          onChange={(v) => set(rNameAtom, v)}
        />
      </Field>

      <Field label={t('目标 Orca 项目', 'Target Orca Project')} required>
        <Select
          label={t('目标 Orca 项目', 'Target Orca Project')}
          labelHidden
          value={selectedProjId}
          disabled={snap.projects.length === 0}
          options={projectOptions}
          onChange={(v) => set(rProjectIdAtom, v)}
        />
      </Field>

      <Row gap="xs">
        <Box grow>
          <Field label={t('基准分支（可选）', 'Base Branch (Optional)')}>
            <Input
              label={t('基准分支', 'Base Branch')}
              labelHidden
              placeholder={t('留空用仓库默认分支', 'Default branch')}
              value={read(rBaseBranchAtom)}
              onChange={(v) => set(rBaseBranchAtom, v)}
            />
          </Field>
        </Box>
        <Box grow>
          <Field label={t('执行 Agent', 'Coding Agent')}>
            <Select
              label={t('执行 Agent', 'Coding Agent')}
              labelHidden
              value={read(rAgentAtom)}
              options={agentOptions}
              onChange={(v) => set(rAgentAtom, v)}
            />
          </Field>
        </Box>
      </Row>

      <Field
        label={t('发件人白名单（安全必填）', 'Allowed Senders (Required)')}
        description={t(
          '填完整邮箱或 @域名（逗号/换行分隔），例如 alerts@company.com, @partner.org',
          'Exact email or @domain separated by commas/newlines, e.g. alerts@company.com, @partner.org'
        )}
        required
      >
        <Textarea
          label={t('发件人白名单', 'Allowed Senders')}
          labelHidden
          rows={2}
          placeholder="alerts@example.com, @your-company.com"
          value={read(rAllowedSendersAtom)}
          onChange={(v) => set(rAllowedSendersAtom, v)}
        />
      </Field>

      <Field
        label={t('主题必须包含的关键词（可选，逗号分隔）', 'Subject Keywords (All Required, Optional)')}
      >
        <Input
          label={t('主题关键词', 'Subject Keywords')}
          labelHidden
          placeholder={t('例如：崩溃, 线上告警（留空表示不限制主题）', 'e.g. crash, prod (empty = any subject)')}
          value={read(rSubjectKeywordsAtom)}
          onChange={(v) => set(rSubjectKeywordsAtom, v)}
        />
      </Field>

      <Field
        label={t('正文必须包含的关键词（可选，逗号分隔）', 'Body Keywords (All Required, Optional)')}
      >
        <Input
          label={t('正文关键词', 'Body Keywords')}
          labelHidden
          placeholder={t('留空则只按发件人与主题匹配，省流量', 'Optional body filter')}
          value={read(rBodyKeywordsAtom)}
          onChange={(v) => set(rBodyKeywordsAtom, v)}
        />
      </Field>

      <Field label={t('Agent 执行策略', 'Execution Mode')}>
        <RadioGroup
          label={t('Agent 执行策略', 'Execution Mode')}
          labelHidden
          value={read(rExecutionModeAtom)}
          options={modeOptions}
          onChange={(v) => set(rExecutionModeAtom, v as RuleExecutionMode)}
        />
      </Field>

      <Collapsible title={t('高级匹配、去重与提示词模板', 'Advanced Dedup & Prompt Options')}>
        <Stack gap="sm">
          <Field
            label={t('自定义去重正则（可选）', 'Dedup Key Regex (Optional)')}
            description={t(
              '命中则按捕获组去重（例如 ISSUE-(\\d+)），留空默认按 Message-ID 去重。',
              'If matched, capture group 1 becomes the dedup key; defaults to Message-ID.'
            )}
          >
            <Input
              label={t('去重正则', 'Dedup Regex')}
              labelHidden
              placeholder="ISSUE-(\d+)|#(\d+)"
              value={read(rDedupRegexAtom)}
              onChange={(v) => set(rDedupRegexAtom, v)}
            />
          </Field>

          <Field
            label={t('自定义任务模板（可选）', 'Custom Prompt Template (Optional)')}
            description={t(
              '可用占位符：{{ruleName}} {{projectName}} {{subject}} {{sender}} {{date}} {{body}} {{attachments}}',
              'Placeholders: {{ruleName}} {{projectName}} {{subject}} {{sender}} {{date}} {{body}} {{attachments}}'
            )}
          >
            <Textarea
              label={t('自定义任务模板', 'Prompt Template')}
              labelHidden
              rows={4}
              placeholder={t(
                '留空使用安全隔离默认提示词',
                'Leave blank to use default isolated prompt'
              )}
              value={read(rPromptTemplateAtom)}
              onChange={(v) => set(rPromptTemplateAtom, v)}
            />
          </Field>

          <Switch
            label={t('创建工作区后立即在 Orca 中聚焦打开', 'Focus workspace automatically when created')}
            checked={read(rOpenWorkspaceAtom)}
            onChange={(c) => set(rOpenWorkspaceAtom, c)}
          />
          <Switch
            label={t('启用此规则', 'Rule enabled')}
            checked={read(rEnabledAtom)}
            onChange={(c) => set(rEnabledAtom, c)}
          />
        </Stack>
      </Collapsible>

      <Collapsible title={t('规则 Dry-Run 本地试算与 Prompt 预览', 'Dry-Run Match & Prompt Preview')}>
        <Stack gap="xs">
          <Input
            label={t('模拟发件人邮箱', 'Sample From Address')}
            placeholder="alerts@example.com"
            value={read(drySenderAtom)}
            onChange={(v) => set(drySenderAtom, v)}
          />
          <Input
            label={t('模拟邮件主题', 'Sample Subject')}
            placeholder="[Prod] Crash in Checkout ISSUE-402"
            value={read(drySubjectAtom)}
            onChange={(v) => set(drySubjectAtom, v)}
          />
          <Textarea
            label={t('模拟邮件正文', 'Sample Body')}
            rows={2}
            placeholder={t('输入一段测试正文...', 'Sample body text...')}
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
            {t('试算匹配与 Prompt', 'Test Rule & Preview Prompt')}
          </Button>
          {dryRes ? (
            <Stack gap="xs">
              <Callout
                tone={dryRes.matched ? 'success' : 'warning'}
                title={dryRes.matched ? t('命中规则', 'Matched') : t('未命中规则', 'Not Matched')}
              >
                {dryRes.reason}
              </Callout>
              <KeyValue
                items={[
                  { label: t('去重键', 'Dedup Key'), value: dryRes.dedupKey, code: true },
                  { label: t('工作区名', 'Workspace'), value: dryRes.workspaceName, code: true }
                ]}
              />
              <CodeView
                label={t('生成提示词预览', 'Generated Prompt Preview')}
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
          {t('保存规则', 'Save Rule')}
        </Button>
        <Button
          variant="outline"
          disabled={busy !== null}
          onPress={() => set(editingRuleIdAtom, null)}
        >
          {t('取消', 'Cancel')}
        </Button>
      </Row>
    </Stack>
  )
}

function renderRulesTab(snap: PluginSnapshot, busy: string | null) {
  if (read(editingRuleIdAtom) !== null) {
    return renderRuleEditor(snap, busy)
  }

  return (
    <Stack gap="sm">
      <Row justify="between" align="center">
        <Text size="xs" muted>
          {t(
            '按顺序匹配第一条命中的已启用规则；每条规则均需配置发件人白名单。',
            'First matching enabled rule wins. Sender allowlist is mandatory per rule.'
          )}
        </Text>
        <Button
          variant="solid"
          tone="accent"
          size="sm"
          icon="add"
          disabled={busy !== null}
          onPress={() => openNewRuleEditor(snap)}
        >
          {t('新建规则', 'New Rule')}
        </Button>
      </Row>

      {snap.rules.length === 0 ? (
        <EmptyState
          icon="filter"
          title={t('还没有邮件路由规则', 'No routing rules configured')}
          description={t(
            '可同时为多个 Orca 仓库创建多条规则，按发件人与关键词自动分发任务。',
            'Create one or more rules to route matching emails to different Orca projects.'
          )}
        >
          <Button size="sm" icon="add" onPress={() => openNewRuleEditor(snap)}>
            {t('添加首条规则', 'Add First Rule')}
          </Button>
        </EmptyState>
      ) : (
        <Stack gap="xs">
          {snap.rules.map((rule) => (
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
                    {rule.enabled ? t('已启用', 'Active') : t('已停用', 'Off')}
                  </Badge>
                </Row>
                <Switch
                  label={t(`启用规则 ${rule.name}`, `Enable ${rule.name}`)}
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
                  {`${t('触发条件：发件人', 'When from')} ${rule.allowedSenders.join(', ') || '-'}${
                    rule.subjectKeywords.length > 0
                      ? ` · ${t('主题含', 'Subject')} [${rule.subjectKeywords.join(' + ')}]`
                      : ''
                  }${
                    rule.bodyKeywords.length > 0
                      ? ` · ${t('正文含', 'Body')} [${rule.bodyKeywords.join(' + ')}]`
                      : ''
                  }`}
                </Text>
                <Row gap="xs" wrap align="center">
                  <Text size="xs" muted>
                    {t('路由至 →', 'Route to →')}
                  </Text>
                  <Badge tone="accent">{rule.projectName || rule.projectId}</Badge>
                  {rule.baseBranch ? <Badge tone="neutral">{rule.baseBranch}</Badge> : null}
                  <Badge tone="neutral">
                    {rule.agent || t('仅建工作区', 'Workspace only')}
                  </Badge>
                  <Badge tone={rule.executionMode === 'plan-first' ? 'neutral' : 'warning'}>
                    {rule.executionMode === 'plan-first'
                      ? t('先出方案', 'Plan First')
                      : t('自动修复', 'Auto Fix')}
                  </Badge>
                  {rule.dedupRegex ? (
                    <Badge tone="neutral">{`${t('正则去重', 'Dedup')}: ${rule.dedupRegex}`}</Badge>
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
                  {t('编辑 / 试算', 'Edit / Test')}
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  tone="danger"
                  icon="delete"
                  disabled={busy !== null}
                  onPress={() => deleteRuleById(rule.id)}
                >
                  {t('删除', 'Delete')}
                </Button>
              </Row>
            </Box>
          ))}
        </Stack>
      )}
    </Stack>
  )
}

function getDiscoverySourceBadge(source: MailboxDiscoveryResult['source']): string {
  switch (source) {
    case 'domain':
      return t('常用域名直配', 'Direct Domain')
    case 'srv':
      return 'DNS SRV'
    case 'mx':
      return 'DNS MX'
    default:
      return t('需手动填写', 'Manual Setup')
  }
}

function renderMailboxTab(snap: PluginSnapshot, busy: string | null) {
  const presetId = read(mbPresetAtom)
  const presetInfo = PROVIDER_PRESETS[presetId] ?? PROVIDER_PRESETS.custom
  const discovery = read(discoveryAtom)
  const testResult = read(testResultAtom)
  const friendlyError = read(friendlyErrorAtom)
  const currentHost = read(mbHostAtom).trim()
  const currentPort = read(mbPortAtom).trim() || '993'

  const presetOptions = Object.values(PROVIDER_PRESETS).map((p) => ({
    value: p.id,
    label: isZh() ? p.labelZh : p.labelEn
  }))

  const tlsOptions: readonly { value: TlsMode; label: string }[] = [
    { value: 'tls', label: 'SSL / TLS (993)' },
    { value: 'starttls', label: 'STARTTLS (143)' },
    { value: 'plain', label: t('明文 TCP（仅限本机代理测试）', 'Plain TCP (Local proxy/test only)') }
  ]

  const activeHint = discovery
    ? isZh()
      ? discovery.hintZh
      : discovery.hintEn
    : isZh()
      ? presetInfo.hintZh
      : presetInfo.hintEn
  const activeHelpUrl = discovery ? discovery.authHelpUrl : presetInfo.authHelpUrl
  const activeTitle = discovery
    ? isZh()
      ? discovery.providerNameZh
      : discovery.providerNameEn
    : currentHost
      ? isZh()
        ? presetInfo.labelZh
        : presetInfo.labelEn
      : t('输入邮箱地址即可自动识别配置', 'Enter your email to auto-detect IMAP settings')

  return (
    <Stack gap="sm">
      {snap.hasPassword && snap.mailbox.host ? (
        <Box
          border={snap.phase === 'error' ? 'danger' : snap.mailbox.enabled ? 'success' : true}
          background={snap.phase === 'error' ? 'danger' : snap.mailbox.enabled ? 'success' : 'card'}
          radius="md"
          padding="sm"
          gap="xs"
        >
          <Row justify="between" align="center" gap="xs">
            <Text weight="semibold" size="sm" truncate>
              {snap.mailbox.username || snap.mailbox.host}
            </Text>
            <Badge tone={snap.mailbox.enabled ? 'success' : 'neutral'}>
              {snap.mailbox.enabled ? t('已连接监听中', 'Connected') : t('已连接（暂停）', 'Saved (Paused)')}
            </Badge>
          </Row>
          <Row gap="xs" wrap align="center">
            <Badge tone="neutral">{`${snap.mailbox.host}:${snap.mailbox.port}/${snap.mailbox.folder}`}</Badge>
            <Badge tone="success">{t('系统钥匙串加密', 'OS Keyring')}</Badge>
            <Badge tone="neutral">{`UID ${snap.cursor.lastUid}`}</Badge>
          </Row>
        </Box>
      ) : (
        <Callout tone="accent" icon="zap" title={t('3 步快速接入任意邮箱', '3-Step Quick Setup')}>
          {t(
            '① 输入个人或公司邮箱自动识别服务器 → ② 粘贴应用专用密码 / 授权码 → ③ 点「验证并保存启用」。',
            '① Enter your email to auto-detect IMAP → ② Paste App Password → ③ Click Connect & Enable.'
          )}
        </Callout>
      )}

      {snap.secretProtection === 'unavailable' ? (
        <Callout tone="warning" title={t('系统钥匙串不可用', 'OS Keyring Unavailable')}>
          {t(
            '当前宿主未能启用系统钥匙串加密，请确认系统钥匙串解锁后再保存邮箱密码。',
            'OS keyring protection is unavailable on this host.'
          )}
        </Callout>
      ) : null}

      <Field
        label={t('邮箱地址', 'Email Address')}
        description={t(
          '输入个人邮箱即时识别；输入公司/企业邮箱后点「自动识别」通过 DNS 探测服务商。',
          'Supports consumer providers automatically and corporate domains via DNS MX/SRV lookup.'
        )}
        required
      >
        <Row gap="xs" align="center">
          <Box grow>
            <Input
              label={t('邮箱地址', 'Email Address')}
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
            {busy === 'discover' ? t('探测中...', 'Detecting...') : t('自动识别', 'Detect')}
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
                {getDiscoverySourceBadge(discovery.source)}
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
              {t('前往邮箱网页设置获取授权码 / 应用密码 ↗', 'Open provider settings for App Password ↗')}
            </Link>
          ) : null}
        </Stack>
      </Callout>

      <Field
        label={t('应用专用密码 / 授权码', 'App Password / Auth Code')}
        description={
          snap.hasPassword
            ? t(
                '密码已加密保存在系统钥匙串；留空可直接沿用已有密码重新验证。',
                'Saved in OS keyring. Leave blank to reuse existing password.'
              )
            : t(
                '密码仅存入 Orca 系统钥匙串（secrets:own），绝不落盘到明文配置。',
                'Stored strictly in OS keyring (secrets:own), never written to plaintext config.'
              )
        }
      >
        <Row gap="xs" align="center">
          <Box grow>
            <Input
              label={t('应用专用密码 / 授权码', 'App Password / Auth Code')}
              labelHidden
              type="password"
              placeholder={
                snap.hasPassword
                  ? t('已保存在钥匙串（输入新密码可覆盖）', 'Saved in keyring (enter new to replace)')
                  : t('粘贴邮箱授权码或应用专用密码', 'Paste App Password or IMAP auth code')
              }
              value={read(mbPasswordAtom)}
              onChange={(val) => {
                set(friendlyErrorAtom, null)
                set(mbPasswordAtom, val)
              }}
              onSubmit={() => void connectAndSaveMailbox()}
            />
          </Box>
          {snap.hasPassword ? <Badge tone="success">{t('已保存', 'Saved')}</Badge> : null}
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
            ? t('验证并连接中...', 'Connecting...')
            : t('验证并保存启用', 'Connect & Enable')}
        </Button>
        <Button
          variant="outline"
          icon="refresh"
          disabled={busy !== null}
          onPress={() => testMailboxConnection()}
        >
          {busy === 'testMailbox' ? t('测试中...', 'Testing...') : t('仅测试连接', 'Test Only')}
        </Button>
        <Button
          variant="ghost"
          disabled={busy !== null}
          onPress={() => saveMailboxConfig()}
        >
          {busy === 'saveMailbox' ? t('保存中...', 'Saving...') : t('仅保存', 'Save Only')}
        </Button>
        {snap.hasPassword ? (
          <Button
            variant="ghost"
            tone="danger"
            disabled={busy !== null}
            onPress={() => clearSavedPassword()}
          >
            {t('清除密码', 'Clear Password')}
          </Button>
        ) : null}
      </Row>

      {testResult ? (
        testResult.ok ? (
          <Callout tone="success" title={t('IMAP 连接测试成功', 'IMAP Connection Verified')}>
            <Stack gap="xs">
              <Text size="xs">
                {t(
                  `延迟 ${testResult.latencyMs}ms · 邮件数 ${testResult.exists} · ${testResult.idleSupported ? '支持 IDLE 实时推送' : '不支持 IDLE，将使用定时轮询'}`,
                  `Latency ${testResult.latencyMs}ms · Messages ${testResult.exists} · ${testResult.idleSupported ? 'IDLE Push Ready' : 'Polling Fallback'}`
                )}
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
          <Callout tone="danger" title={t('IMAP 连接失败', 'IMAP Connection Failed')}>
            {friendlyError ||
              testResult.error ||
              t('连接失败，请检查服务器地址、端口与授权码。', 'Connection failed.')}
          </Callout>
        )
      ) : null}

      <Collapsible
        title={t('高级连接参数（自定义服务器、端口与并发）', 'Advanced Settings (Server, Port & Concurrency)')}
        open={read(advancedOpenAtom)}
        onChange={(open) => set(advancedOpenAtom, open)}
      >
        <Stack gap="sm">
          <Field label={t('邮箱服务商预设', 'Email Provider Preset')}>
            <Select
              label={t('邮箱服务商预设', 'Email Provider Preset')}
              labelHidden
              value={presetId}
              options={presetOptions}
              onChange={(val) => applyPreset(val as ProviderPresetId)}
            />
          </Field>

          <Row gap="xs">
            <Box grow>
              <Field label={t('IMAP 服务器地址', 'IMAP Host')} required>
                <Input
                  label={t('IMAP 服务器地址', 'IMAP Host')}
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
              <Field label={t('端口', 'Port')} required>
                <Input
                  label={t('端口', 'Port')}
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
              <Field label={t('加密传输方式', 'Encryption')}>
                <Select
                  label={t('加密传输方式', 'Encryption')}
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
              <Field label={t('监听目录', 'Folder')} required>
                <Input
                  label={t('监听目录', 'Folder')}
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
              <Field label={t('轮询间隔（秒，不支持 IDLE 时生效）', 'Poll Interval (sec)')}>
                <Input
                  label={t('轮询间隔', 'Poll Interval')}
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
              <Field label={t('最大同时运行工作区数', 'Max Concurrent Tasks')}>
                <Input
                  label={t('最大并发数', 'Max Concurrent')}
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

          <Switch
            label={t('登录后自动发送 RFC 2971 IMAP ID（163/QQ/企业邮必需）', 'Send RFC 2971 IMAP ID after login')}
            checked={read(mbSendImapIdAtom)}
            onChange={(c) => {
              set(mailboxDirtyAtom, true)
              set(mbSendImapIdAtom, c)
            }}
          />
          <Switch
            label={t('允许自签名 TLS 证书（仅内网自建邮局时勾选）', 'Allow self-signed TLS certificates')}
            checked={read(mbAllowSelfSignedAtom)}
            onChange={(c) => {
              set(mailboxDirtyAtom, true)
              set(mbAllowSelfSignedAtom, c)
            }}
          />
          <Switch
            label={t('启用后台监听', 'Enable background monitoring')}
            checked={read(mbEnabledAtom)}
            onChange={(c) => {
              set(mailboxDirtyAtom, true)
              set(mbEnabledAtom, c)
            }}
          />
        </Stack>
      </Collapsible>

      <Box border radius="md" padding="sm" background="card" gap="xs">
        <Row justify="between" align="center" gap="xs">
          <Text weight="semibold" size="sm">
            {t('界面语言与偏好', 'Language & Preferences')}
          </Text>
          <Badge tone="neutral">{isZh() ? '简体中文' : 'English'}</Badge>
        </Row>
        <Field label={t('界面显示语言', 'Interface Language')}>
          <Select
            label={t('界面显示语言', 'Interface Language')}
            labelHidden
            value={read(localePrefAtom)}
            options={[
              {
                value: 'auto',
                label: t(
                  `跟随 Orca（当前：${env.locale || 'auto'}）`,
                  `Follow Orca (${env.locale || 'auto'})`
                )
              },
              { value: 'zh', label: '简体中文' },
              { value: 'en', label: 'English' }
            ]}
            onChange={(val) => set(localePrefAtom, val as LocalePref)}
          />
        </Field>
      </Box>
    </Stack>
  )
}

export default function Panel() {
  const snap = read(snapshotAtom)
  const isLoading = read(loadingAtom)
  const busy = read(busyAtom)
  const feedback = read(feedbackAtom)
  const currentTab = read(activeTab)

  if (isLoading && !snap) {
    return (
      <Stack gap="md">
        <Heading level={1}>Mail Trigger</Heading>
        <Skeleton shape="block" lines={3} label={t('加载中', 'Loading')} />
        <Skeleton shape="text" lines={4} label={t('加载列表', 'Loading tasks')} />
      </Stack>
    )
  }

  if (!snap) {
    return (
      <Stack gap="md">
        <Heading level={1}>Mail Trigger</Heading>
        <Callout tone="danger" title={t('无法连接后台 Worker', 'Worker Unavailable')}>
          {feedback?.text ?? t('请尝试点击刷新重载状态。', 'Try refreshing to reconnect.')}
        </Callout>
        <Button icon="refresh" onPress={() => refreshSnapshot()}>
          {t('重试连接', 'Retry')}
        </Button>
      </Stack>
    )
  }

  const phaseMeta = getPhaseMeta(snap.phase)
  const enabledRulesCount = snap.rules.filter((r) => r.enabled).length
  const dedupedCount = snap.tasks.filter((item) => item.status === 'duplicate_skipped').length
  const lastCheckMs = snap.lastCheckAt ? Date.parse(snap.lastCheckAt) : Number.NaN
  const heroBorder: true | Tone =
    snap.phase === 'error' || snap.phase === 'backing_off'
      ? 'danger'
      : snap.phase === 'listening'
        ? 'accent'
        : true

  return (
    <Stack gap="sm">
      <Box border={heroBorder} radius="lg" padding="sm" background="card" gap="sm">
        <Row justify="between" align="center" gap="xs">
          <Row gap="xs" align="center">
            <Image src="assets/icon.png" alt="" size="xs" rounded />
            <Stack gap="none">
              <Heading level={1}>Mail Trigger</Heading>
              <Text size="xs" muted truncate>
                {snap.mailbox.host
                  ? `${snap.mailbox.username || '-'} @ ${snap.mailbox.host}`
                  : t('任意 IMAP 邮箱自动创建 Orca 任务', 'Route IMAP emails into Orca tasks')}
              </Text>
            </Stack>
          </Row>
          <Row gap="xs" align="center">
            <Badge tone={phaseMeta.tone}>{phaseMeta.label}</Badge>
            <Button
              size="xs"
              variant="ghost"
              icon="globe"
              tooltip={t('切换语言 (中文 / English)', 'Switch language (EN / 中文)')}
              onPress={() => toggleQuickLanguage()}
            >
              {isZh() ? 'EN' : '中文'}
            </Button>
          </Row>
        </Row>

        <Row gap="xs" wrap>
          <Box grow minWidth={110} border radius="md" padding="sm" background="muted" gap="none">
            <Text size="xs" muted>
              {t('累计触发', 'Tasks')}
            </Text>
            <Heading level={2}>{String(snap.tasks.length)}</Heading>
            <Text size="xs" muted>
              {t('已记录任务', 'Total logged')}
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
                {t('运行中并发', 'Running')}
              </Text>
              {snap.activeWorktreeCount > 0 ? <Badge tone="accent">{t('活跃', 'Live')}</Badge> : null}
            </Row>
            <Heading level={2}>{String(snap.activeWorktreeCount)}</Heading>
            <Text size="xs" muted>
              {t(`上限 ${snap.mailbox.maxConcurrent}`, `Limit ${snap.mailbox.maxConcurrent}`)}
            </Text>
          </Box>

          <Box grow minWidth={110} border radius="md" padding="sm" background="muted" gap="none">
            <Text size="xs" muted>
              {t('启用规则', 'Rules')}
            </Text>
            <Heading level={2}>{`${enabledRulesCount}/${snap.rules.length}`}</Heading>
            <Text size="xs" muted>
              {t(`${snap.projects.length} 个项目`, `${snap.projects.length} projects`)}
            </Text>
          </Box>

          <Box grow minWidth={110} border radius="md" padding="sm" background="muted" gap="none">
            <Text size="xs" muted>
              {t('拦截重复', 'Deduped')}
            </Text>
            <Heading level={2}>{String(dedupedCount)}</Heading>
            <Text size="xs" muted>{`UID ${snap.cursor.lastUid}`}</Text>
          </Box>
        </Row>

        {snap.phase === 'polling' || snap.phase === 'connecting' ? (
          <Progress label={t('正在巡检邮箱', 'Syncing mailbox')} labelHidden />
        ) : null}

        <Row justify="between" align="center" wrap gap="xs">
          <Toolbar label={t('监听控制栏', 'Mail Trigger controls')} gap="xs">
            <Button
              size="sm"
              variant={snap.mailbox.enabled ? 'outline' : 'solid'}
              icon={snap.mailbox.enabled ? 'pause' : 'play'}
              disabled={busy !== null || snap.phase === 'unconfigured'}
              onPress={() => toggleListening()}
            >
              {snap.mailbox.enabled ? t('暂停', 'Pause') : t('启动', 'Start')}
            </Button>
            <Button
              size="sm"
              variant="outline"
              icon="refresh"
              disabled={busy !== null || snap.phase === 'unconfigured'}
              onPress={() => runCheckNow()}
            >
              {busy === 'check' ? t('巡检中...', 'Checking...') : t('立即检查', 'Check')}
            </Button>
            <IconButton
              icon="activity"
              label={t('刷新面板状态', 'Refresh status')}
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
        <Callout tone="danger" title={t('最近同步错误', 'Sync Error')}>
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
              label={t('关闭提示', 'Dismiss')}
              size="xs"
              variant="ghost"
              onPress={() => set(feedbackAtom, null)}
            />
          </Row>
        </Callout>
      ) : null}

      <Separator />

      <Tabs
        label={t('Mail Trigger 功能区', 'Mail Trigger sections')}
        value={currentTab}
        onChange={(val) => {
          set(activeTab, val as TabId)
          set(feedbackAtom, null)
        }}
      >
        <Tab value="tasks" label={t(`任务 (${snap.tasks.length})`, `Tasks (${snap.tasks.length})`)} icon="zap">
          {renderTasksTab(snap, busy)}
        </Tab>
        <Tab value="rules" label={t(`规则 (${snap.rules.length})`, `Rules (${snap.rules.length})`)} icon="filter">
          {renderRulesTab(snap, busy)}
        </Tab>
        <Tab value="mailbox" label={t('邮箱设置', 'Mailbox')} icon="settings">
          {renderMailboxTab(snap, busy)}
        </Tab>
      </Tabs>
    </Stack>
  )
}
