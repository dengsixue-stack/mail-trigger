/**
 * Mail Trigger 插件核心领域类型、邮箱服务商预设配置与常见域名直配匹配
 */

/** 支持的邮箱服务商预设标识 */
export type ProviderPresetId =
  | 'gmail'
  | 'outlook'
  | 'icloud'
  | 'qq'
  | '163'
  | '126'
  | 'exmail'
  | 'feishu'
  | 'qiye163'
  | 'qiyealiyun'
  | 'aliyun'
  | 'fastmail'
  | 'zoho'
  | 'yahoo'
  | 'custom'

/** IMAP 传输安全模式 */
export type TlsMode = 'tls' | 'starttls' | 'plain'

/** 规则触发后的 Agent 执行模式 */
export type RuleExecutionMode = 'plan-first' | 'auto-fix'

/** 邮箱服务器自动识别来源 */
export type MailboxDiscoverySource = 'domain' | 'srv' | 'mx' | 'unknown'

/** 邮箱服务商预设定义 */
export type ProviderPreset = {
  id: ProviderPresetId
  labelZh: string
  labelEn: string
  host: string
  port: number
  tlsMode: TlsMode
  sendImapId: boolean
  hintZh: string
  hintEn: string
  authHelpUrl: string | null
}

/** 常见邮箱 IMAP 预设表 */
export const PROVIDER_PRESETS: Record<ProviderPresetId, ProviderPreset> = {
  gmail: {
    id: 'gmail',
    labelZh: 'Gmail / Google Workspace',
    labelEn: 'Gmail / Google Workspace',
    host: 'imap.gmail.com',
    port: 993,
    tlsMode: 'tls',
    sendImapId: false,
    hintZh: '需开启两步验证并使用 Google 应用专用密码（App Password）',
    hintEn: 'Requires 2FA enabled with a Google App Password',
    authHelpUrl: 'https://myaccount.google.com/apppasswords'
  },
  outlook: {
    id: 'outlook',
    labelZh: 'Outlook / Microsoft 365',
    labelEn: 'Outlook / Microsoft 365',
    host: 'outlook.office365.com',
    port: 993,
    tlsMode: 'tls',
    sendImapId: false,
    hintZh: '需账户允许 IMAP 访问并开启应用专用密码（如组织禁用了基本认证请确认租户策略）',
    hintEn: 'Enable IMAP access and use an App Password if MFA is enabled',
    authHelpUrl: 'https://account.live.com/proofs/manage/additional'
  },
  icloud: {
    id: 'icloud',
    labelZh: 'iCloud 邮箱',
    labelEn: 'iCloud Mail',
    host: 'imap.mail.me.com',
    port: 993,
    tlsMode: 'tls',
    sendImapId: false,
    hintZh: '请在 Apple ID 安全设置中生成「App 专用密码」作为 IMAP 密码',
    hintEn: 'Generate an App-Specific Password in Apple ID security settings',
    authHelpUrl: 'https://account.apple.com/account/manage'
  },
  qq: {
    id: 'qq',
    labelZh: 'QQ 邮箱',
    labelEn: 'QQ Mail',
    host: 'imap.qq.com',
    port: 993,
    tlsMode: 'tls',
    sendImapId: true,
    hintZh: '在 QQ 邮箱「设置 → 账户」开启 IMAP/SMTP 服务并使用 16 位授权码',
    hintEn: 'Enable IMAP/SMTP in QQ Mail settings and use the authorization code',
    authHelpUrl: 'https://mail.qq.com'
  },
  '163': {
    id: '163',
    labelZh: '网易 163 邮箱',
    labelEn: 'NetEase 163 Mail',
    host: 'imap.163.com',
    port: 993,
    tlsMode: 'tls',
    sendImapId: true,
    hintZh: '开启 IMAP 服务并使用客户端授权码；插件登录时将自动发送 RFC 2971 ID',
    hintEn: 'Enable IMAP with authorization code; plugin sends RFC 2971 ID automatically',
    authHelpUrl: 'https://mail.163.com'
  },
  '126': {
    id: '126',
    labelZh: '网易 126 邮箱',
    labelEn: 'NetEase 126 Mail',
    host: 'imap.126.com',
    port: 993,
    tlsMode: 'tls',
    sendImapId: true,
    hintZh: '开启 IMAP 服务并使用客户端授权码；插件登录时将自动发送 RFC 2971 ID',
    hintEn: 'Enable IMAP with authorization code; plugin sends RFC 2971 ID automatically',
    authHelpUrl: 'https://mail.126.com'
  },
  exmail: {
    id: 'exmail',
    labelZh: '腾讯企业邮',
    labelEn: 'Tencent Exmail',
    host: 'imap.exmail.qq.com',
    port: 993,
    tlsMode: 'tls',
    sendImapId: true,
    hintZh: '在腾讯企业邮箱「微信绑定/安全设置」开启客户端安全登录并生成专用密码',
    hintEn: 'Generate a client-specific password in Tencent Exmail security settings',
    authHelpUrl: 'https://exmail.qq.com'
  },
  feishu: {
    id: 'feishu',
    labelZh: '飞书企业邮箱',
    labelEn: 'Lark / Feishu Mail',
    host: 'imap.feishu.cn',
    port: 993,
    tlsMode: 'tls',
    sendImapId: true,
    hintZh: '在飞书邮箱「设置 → 第三方邮箱客户端登录」启用并生成专用密码',
    hintEn: 'Enable third-party client access in Feishu Mail and use an app password',
    authHelpUrl: 'https://mail.feishu.cn'
  },
  qiye163: {
    id: 'qiye163',
    labelZh: '网易企业邮',
    labelEn: 'NetEase Qiye Mail',
    host: 'imap.qiye.163.com',
    port: 993,
    tlsMode: 'tls',
    sendImapId: true,
    hintZh: '在网易企业邮客户端设置启用 IMAP 并使用客户端授权密码',
    hintEn: 'Use NetEase Enterprise Mail client authorization password',
    authHelpUrl: 'https://qiye.163.com'
  },
  qiyealiyun: {
    id: 'qiyealiyun',
    labelZh: '阿里企业邮箱',
    labelEn: 'Alibaba Enterprise Mail',
    host: 'imap.qiye.aliyun.com',
    port: 993,
    tlsMode: 'tls',
    sendImapId: true,
    hintZh: '在阿里企业邮箱「账户与安全 → 三方客户端安全密码」启用 IMAP 并生成专用密码',
    hintEn: 'Enable IMAP and generate a third-party client password in Alibaba Mail',
    authHelpUrl: 'https://qiye.aliyun.com'
  },
  aliyun: {
    id: 'aliyun',
    labelZh: '阿里云邮箱',
    labelEn: 'Alibaba Mail',
    host: 'imap.aliyun.com',
    port: 993,
    tlsMode: 'tls',
    sendImapId: true,
    hintZh: '开启 IMAP 服务并使用客户端授权密码登录',
    hintEn: 'Enable IMAP access and sign in with client password',
    authHelpUrl: 'https://mail.aliyun.com'
  },
  fastmail: {
    id: 'fastmail',
    labelZh: 'Fastmail',
    labelEn: 'Fastmail',
    host: 'imap.fastmail.com',
    port: 993,
    tlsMode: 'tls',
    sendImapId: false,
    hintZh: '在 Fastmail「Settings → Privacy & Security → Integrations」生成 App Password',
    hintEn: 'Create an App Password under Fastmail Privacy & Security settings',
    authHelpUrl: 'https://app.fastmail.com/settings/security/devicekeys'
  },
  zoho: {
    id: 'zoho',
    labelZh: 'Zoho Mail',
    labelEn: 'Zoho Mail',
    host: 'imap.zoho.com',
    port: 993,
    tlsMode: 'tls',
    sendImapId: false,
    hintZh: '在 Zoho 邮箱设置开启 IMAP Access；开启两步验证后需生成 App Password',
    hintEn: 'Enable IMAP Access in Zoho Mail settings and use an App Password if 2FA is active',
    authHelpUrl: 'https://accounts.zoho.com/home#security/app_passwords'
  },
  yahoo: {
    id: 'yahoo',
    labelZh: 'Yahoo Mail',
    labelEn: 'Yahoo Mail',
    host: 'imap.mail.yahoo.com',
    port: 993,
    tlsMode: 'tls',
    sendImapId: false,
    hintZh: '请在 Yahoo 账户安全设置生成 App Password 后填写',
    hintEn: 'Generate an App Password in Yahoo Account Security settings',
    authHelpUrl: 'https://login.yahoo.com/myaccount/security/'
  },
  custom: {
    id: 'custom',
    labelZh: '自定义 IMAP',
    labelEn: 'Custom IMAP',
    host: '',
    port: 993,
    tlsMode: 'tls',
    sendImapId: true,
    hintZh: '支持标准 RFC 3501 IMAP 服务器（993 SSL/TLS 或 143 STARTTLS）',
    hintEn: 'Supports standard RFC 3501 IMAP servers (993 SSL/TLS or 143 STARTTLS)',
    authHelpUrl: null
  }
}

/** 邮箱地址自动识别结果 */
export type MailboxDiscoveryResult = {
  found: boolean
  source: MailboxDiscoverySource
  domain: string
  preset: ProviderPresetId
  providerNameZh: string
  providerNameEn: string
  host: string
  port: number
  tlsMode: TlsMode
  sendImapId: boolean
  mxExchange: string | null
  hintZh: string
  hintEn: string
  authHelpUrl: string | null
}

/** 根据邮箱后缀做同步快速匹配（无网络、无 Node 依赖，面板输入实时可用） */
export function matchConsumerDomain(email: string): MailboxDiscoveryResult | null {
  const cleaned = email.trim().toLowerCase()
  const at = cleaned.lastIndexOf('@')
  if (at <= 0 || at === cleaned.length - 1) return null
  const domain = cleaned.slice(at + 1)

  const fromPreset = (
    presetId: ProviderPresetId,
    overrides?: Partial<Pick<MailboxDiscoveryResult, 'host' | 'providerNameZh' | 'providerNameEn'>>
  ): MailboxDiscoveryResult => {
    const p = PROVIDER_PRESETS[presetId]
    return {
      found: true,
      source: 'domain',
      domain,
      preset: presetId,
      providerNameZh: overrides?.providerNameZh ?? p.labelZh,
      providerNameEn: overrides?.providerNameEn ?? p.labelEn,
      host: overrides?.host ?? p.host,
      port: p.port,
      tlsMode: p.tlsMode,
      sendImapId: p.sendImapId,
      mxExchange: null,
      hintZh: p.hintZh,
      hintEn: p.hintEn,
      authHelpUrl: p.authHelpUrl
    }
  }

  if (domain === 'gmail.com' || domain === 'googlemail.com') return fromPreset('gmail')
  if (
    domain === 'outlook.com' ||
    domain === 'hotmail.com' ||
    domain === 'live.com' ||
    domain === 'msn.com' ||
    domain === 'live.cn' ||
    domain === 'outlook.cn' ||
    domain === 'hotmail.co.uk'
  ) {
    return fromPreset('outlook')
  }
  if (domain === 'icloud.com' || domain === 'me.com' || domain === 'mac.com') {
    return fromPreset('icloud')
  }
  if (domain === 'qq.com' || domain === 'foxmail.com' || domain === 'vip.qq.com') {
    return fromPreset('qq')
  }
  if (domain === '163.com' || domain === 'vip.163.com') return fromPreset('163')
  if (domain === '126.com' || domain === 'vip.126.com') return fromPreset('126')
  if (domain === 'yeah.net') {
    return fromPreset('163', {
      host: 'imap.yeah.net',
      providerNameZh: '网易 yeah.net 邮箱',
      providerNameEn: 'NetEase yeah.net Mail'
    })
  }
  if (domain === 'aliyun.com') return fromPreset('aliyun')
  if (domain === 'fastmail.com' || domain === 'fastmail.fm') return fromPreset('fastmail')
  if (domain === 'zoho.com' || domain === 'zohomail.com') return fromPreset('zoho')
  if (
    domain === 'yahoo.com' ||
    domain === 'yahoo.co.jp' ||
    domain === 'yahoo.co.uk' ||
    domain === 'ymail.com'
  ) {
    return fromPreset('yahoo')
  }

  return null
}

/** 可选 Agent 定义 */
export type AgentOption = {
  value: string
  labelZh: string
  labelEn: string
}

export const SUPPORTED_AGENTS: readonly AgentOption[] = [
  { value: 'claude', labelZh: 'Claude Code', labelEn: 'Claude Code' },
  { value: 'codex', labelZh: 'Codex', labelEn: 'Codex' },
  { value: 'gemini', labelZh: 'Gemini CLI', labelEn: 'Gemini CLI' },
  { value: 'opencode', labelZh: 'OpenCode', labelEn: 'OpenCode' },
  { value: 'cursor', labelZh: 'Cursor Agent', labelEn: 'Cursor Agent' },
  { value: 'copilot', labelZh: 'GitHub Copilot CLI', labelEn: 'GitHub Copilot CLI' },
  { value: 'antigravity', labelZh: 'Antigravity', labelEn: 'Antigravity' },
  { value: '', labelZh: '仅创建工作区（不启动 Agent）', labelEn: 'Workspace only (no agent)' }
]

/** 邮箱连接与运行配置（不含密码明文） */
export type MailboxConfig = {
  id: string
  label: string
  enabled: boolean
  preset: ProviderPresetId
  host: string
  port: number
  tlsMode: TlsMode
  username: string
  folder: string
  pollIntervalSec: number
  maxConcurrent: number
  sendImapId: boolean
  allowSelfSignedCert: boolean
  /** 可选代理地址（如 socks5://127.0.0.1:7897 或 http://127.0.0.1:7897） */
  proxyUrl?: string
}

/** 单条邮件路由规则 */
export type TriggerRule = {
  id: string
  name: string
  enabled: boolean
  /** 绑定邮箱 ID；留空表示匹配全部已启用邮箱 */
  mailboxId?: string
  projectId: string
  projectName: string
  hostId: string | null
  baseBranch: string
  agent: string
  executionMode: RuleExecutionMode
  openWorkspace: boolean
  allowedSenders: string[]
  subjectKeywords: string[]
  bodyKeywords: string[]
  dedupRegex: string
  promptTemplate: string
}

/** 持久化在 orca.storage 的 IMAP 游标状态 */
export type ImapCursorState = {
  folder: string
  uidValidity: number
  lastUid: number
  processedKeys: string[]
}

/** 已派发任务的生命周期状态 */
export type TaskStatus =
  | 'dispatched'
  | 'working'
  | 'done'
  | 'duplicate_skipped'
  | 'failed'

/** 单条派发记录 */
export type DispatchedTask = {
  id: string
  dedupKey: string
  uid: number
  messageId: string
  mailboxId?: string
  mailboxLabel?: string
  ruleId: string
  ruleName: string
  projectId: string
  projectName: string
  workspaceId: string | null
  workspaceName: string | null
  subject: string
  sender: string
  receivedAt: string
  createdAt: string
  status: TaskStatus
  agent: string | null
  attachmentCount: number
  attachmentDir: string | null
  error: string | null
}

/** 监听守护状态机阶段 */
export type MailPhase =
  | 'unconfigured'
  | 'paused'
  | 'connecting'
  | 'listening'
  | 'polling'
  | 'backing_off'
  | 'error'

/** Orca 项目摘要 */
export type ProjectSummary = {
  id: string
  name: string
  kind: 'git' | 'folder'
  hostId: string | null
  path: string
}

/** 单个邮箱的脱敏运行快照 */
export type MailboxSnapshot = {
  config: MailboxConfig
  phase: MailPhase
  hasPassword: boolean
  cursor: {
    folder: string
    uidValidity: number
    lastUid: number
  }
  lastCheckAt: string | null
  lastSuccessAt: string | null
  lastError: string | null
  idleSupported: boolean | null
}

/** 面板接收的完整状态快照（严格脱敏，不包含密码） */
export type PluginSnapshot = {
  phase: MailPhase
  secretProtection: 'os-keyring' | 'unavailable'
  mailboxes: MailboxSnapshot[]
  totalMaxConcurrent: number
  rules: TriggerRule[]
  tasks: DispatchedTask[]
  projects: ProjectSummary[]
  activeWorktreeCount: number
  lastCheckAt: string | null
  lastSuccessAt: string | null
  lastError: string | null
  idleSupported: boolean | null
}

/** 解析后的邮件信封（仅头信息） */
export type ParsedEmailHeader = {
  uid: number
  messageId: string
  subject: string
  fromName: string
  fromAddress: string
  date: string
  rawHeaders: Record<string, string>
}

/** 解析后的邮件附件 */
export type EmailAttachment = {
  filename: string
  contentType: string
  size: number
  content: Uint8Array
}

/** 解析后的完整邮件 */
export type ParsedEmail = ParsedEmailHeader & {
  textBody: string
  htmlBody: string
  attachments: EmailAttachment[]
}

/** IMAP 连接测试结果 */
export type ImapTestResult = {
  ok: boolean
  folder: string
  uidValidity: number
  uidNext: number
  exists: number
  idleSupported: boolean
  latencyMs: number
  error: string | null
}
