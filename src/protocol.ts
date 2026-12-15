/**
 * 面板与后台 Worker 之间的强类型 RPC 契约
 */
import type { UiLocale } from './i18n.ts'
import type { SystemProxyDetection } from './proxy.ts'
import type {
  ImapTestResult,
  MailboxConfig,
  MailboxDiscoveryResult,
  PluginSnapshot,
  TriggerRule
} from './types.ts'

export type CheckNowResult = {
  checkedAt: string
  matchedCount: number
  dispatchedCount: number
  skippedCount: number
  error: string | null
  snapshot: PluginSnapshot
}

export type RuleDryRunResult = {
  matched: boolean
  reason: string
  dedupKey: string
  workspaceName: string
  promptPreview: string
}

export type MailboxConnectAndSaveResult = {
  ok: boolean
  test: ImapTestResult
  snapshot: PluginSnapshot
  friendlyError: string | null
}

declare module 'orca' {
  interface PluginRequests {
    /** 获取脱敏后的插件完整运行快照 */
    'state.get': { output: PluginSnapshot }
    /** 根据邮箱地址自动探测 IMAP 服务器（支持常见邮箱直配及企业邮箱 SRV/MX 识别） */
    'mailbox.discover': {
      input: { email: string }
      output: MailboxDiscoveryResult
    }
    /** 探测当前系统或环境变量中的可用代理服务器 */
    'proxy.detect': {
      output: SystemProxyDetection
    }
    /** 保存邮箱配置及可选密码（密码仅写入系统钥匙串 orca.secrets） */
    'mailbox.save': {
      input: {
        mailbox: MailboxConfig
        password?: string
        clearPassword?: boolean
      }
      output: PluginSnapshot
    }
    /** 使用未持久化或已保存凭证执行一次性 IMAP 只读连接测试 */
    'mailbox.test': {
      input: {
        mailbox: MailboxConfig
        password?: string
        locale?: UiLocale
      }
      output: ImapTestResult
    }
    /** 一步到位验证 IMAP 连接并在成功后加密保存凭证且启动监听 */
    'mailbox.connectAndSave': {
      input: {
        mailbox: MailboxConfig
        password?: string
        enableOnSuccess?: boolean
        locale?: UiLocale
      }
      output: MailboxConnectAndSaveResult
    }
    /** 暂停或恢复指定邮箱或全部邮箱的后台监听 */
    'mailbox.toggle': {
      input: { id?: string; enabled: boolean }
      output: PluginSnapshot
    }
    /** 删除指定邮箱及其持久化游标和钥匙串密钥 */
    'mailbox.delete': {
      input: { id: string }
      output: PluginSnapshot
    }
    /** 立即执行一次增量邮件巡检（可指定单个邮箱 ID 或巡检全部启用邮箱） */
    'mailbox.checkNow': {
      input: { id?: string }
      output: CheckNowResult
    }
    /** 新建或更新一条邮件路由规则 */
    'rule.save': {
      input: { rule: TriggerRule }
      output: PluginSnapshot
    }
    /** 删除指定规则 */
    'rule.delete': {
      input: { id: string }
      output: PluginSnapshot
    }
    /** 启用或停用指定规则 */
    'rule.toggle': {
      input: { id: string; enabled: boolean }
      output: PluginSnapshot
    }
    /** 使用样例邮件对规则执行本地 dry-run 匹配与 Prompt 预览 */
    'rule.test': {
      input: {
        rule: TriggerRule
        subject: string
        sender: string
        body: string
        locale?: UiLocale
      }
      output: RuleDryRunResult
    }
    /** 打开已派发任务对应的 Orca 工作区 */
    'task.openWorkspace': {
      input: { workspaceId: string }
      output: { opened: boolean }
    }
    /** 清空历史任务记录（不影响 IMAP 游标） */
    'task.clearHistory': {
      output: PluginSnapshot
    }
  }

  interface PluginPanelEvents {
    /** Worker 状态变化时推送至已打开面板 */
    'state.changed': PluginSnapshot
  }
}
