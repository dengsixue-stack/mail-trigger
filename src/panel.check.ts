/**
 * `orca plugin check` 多场景声明式 UI 静态渲染校验配置
 *
 * 所有校验场景保持 `enabled: false` 或未配置态，保证离线检查时不会发起外网 IMAP 连接。
 */
import { defineCheck } from 'orca/testing'

const SAMPLE_PROJECTS = [
  {
    id: 'proj-web',
    name: 'acme-web',
    kind: 'git' as const,
    hostId: 'local',
    path: '/workspace/acme-web'
  },
  {
    id: 'proj-api',
    name: 'acme-api',
    kind: 'git' as const,
    hostId: 'local',
    path: '/workspace/acme-api'
  }
]

const SAMPLE_RULE = {
  id: 'rule-sentry',
  name: 'Prod Crash Alerts',
  enabled: true,
  projectId: 'proj-web',
  projectName: 'acme-web',
  hostId: 'local',
  baseBranch: 'main',
  agent: 'claude',
  executionMode: 'plan-first' as const,
  openWorkspace: false,
  allowedSenders: ['alerts@acme.dev', '@sentry.io'],
  subjectKeywords: ['[Prod]', 'Crash'],
  bodyKeywords: [],
  dedupRegex: 'ISSUE-(\\d+)',
  promptTemplate: ''
}

export default defineCheck({
  unconfigured: {
    results: {
      'project.list': { projects: SAMPLE_PROJECTS, truncated: false },
      'workspace.list': { workspaces: [], truncated: false }
    }
  },
  pausedWithTasks: {
    secrets: {
      'imap.password': 'check-only-placeholder'
    },
    storage: {
      'mailbox.config': {
        enabled: false,
        preset: 'gmail',
        host: 'imap.gmail.com',
        port: 993,
        tlsMode: 'tls',
        username: 'ops@acme.dev',
        folder: 'INBOX',
        pollIntervalSec: 60,
        maxConcurrent: 3,
        sendImapId: false,
        allowSelfSignedCert: false
      },
      'rules.list': [SAMPLE_RULE],
      'tasks.list': [
        {
          id: 'task-101',
          dedupKey: 'rule:rule-sentry:rx:402',
          uid: 101,
          messageId: '<msg-101@sentry.io>',
          ruleId: 'rule-sentry',
          ruleName: 'Prod Crash Alerts',
          projectId: 'proj-web',
          projectName: 'acme-web',
          workspaceId: 'ws-402',
          workspaceName: 'mail-prod-crash-issue-402-a1b2',
          subject: '[Prod] Crash in Checkout ISSUE-402',
          sender: 'alerts@acme.dev',
          receivedAt: '2026-12-15T10:00:00.000Z',
          createdAt: '2026-12-15T10:01:00.000Z',
          status: 'working',
          agent: 'claude',
          attachmentCount: 1,
          attachmentDir: null,
          error: null
        }
      ]
    },
    results: {
      'project.list': { projects: SAMPLE_PROJECTS, truncated: false },
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-402',
            kind: 'worktree',
            name: 'mail-prod-crash-issue-402-a1b2',
            project: 'acme-web',
            projectId: 'proj-web',
            path: '/workspace/acme-web/.worktrees/ws-402',
            branch: 'mail-prod-crash-issue-402-a1b2',
            hostId: 'local',
            status: {
              state: 'working',
              unread: true,
              terminalCount: 1,
              lastActivityAt: Date.now()
            }
          }
        ],
        truncated: false
      }
    }
  },
  rulesView: {
    persisted: {
      plugin: {
        'mail-trigger.tab': 'rules'
      }
    },
    storage: {
      'mailbox.config': {
        enabled: false,
        preset: '163',
        host: 'imap.163.com',
        port: 993,
        tlsMode: 'tls',
        username: 'bot@163.com',
        folder: 'INBOX',
        pollIntervalSec: 60,
        maxConcurrent: 3,
        sendImapId: true,
        allowSelfSignedCert: false
      },
      'rules.list': [SAMPLE_RULE]
    },
    results: {
      'project.list': { projects: SAMPLE_PROJECTS, truncated: false },
      'workspace.list': { workspaces: [], truncated: false }
    }
  },
  mailboxSettings: {
    persisted: {
      plugin: {
        'mail-trigger.tab': 'mailbox'
      }
    },
    secrets: {
      'imap.password': 'check-only-placeholder'
    },
    storage: {
      'mailbox.config': {
        enabled: false,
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
    },
    results: {
      'project.list': { projects: SAMPLE_PROJECTS, truncated: false },
      'workspace.list': { workspaces: [], truncated: false }
    }
  },
  englishView: {
    persisted: {
      plugin: {
        'mail-trigger.tab': 'tasks',
        'mail-trigger.locale': 'en'
      }
    },
    secrets: {
      'imap.password': 'check-only-placeholder'
    },
    storage: {
      'mailbox.config': {
        enabled: false,
        preset: 'gmail',
        host: 'imap.gmail.com',
        port: 993,
        tlsMode: 'tls',
        username: 'ops@acme.dev',
        folder: 'INBOX',
        pollIntervalSec: 60,
        maxConcurrent: 3,
        sendImapId: false,
        allowSelfSignedCert: false
      },
      'rules.list': [SAMPLE_RULE],
      'tasks.list': [
        {
          id: 'task-202',
          dedupKey: 'rule:rule-sentry:rx:510',
          uid: 202,
          messageId: '<msg-202@sentry.io>',
          ruleId: 'rule-sentry',
          ruleName: 'Prod Crash Alerts',
          projectId: 'proj-web',
          projectName: 'acme-web',
          workspaceId: 'ws-510',
          workspaceName: 'mail-prod-crash-510',
          subject: '[Prod] API Gateway 502 ISSUE-510',
          sender: 'alerts@acme.dev',
          receivedAt: '2026-12-15T11:00:00.000Z',
          createdAt: '2026-12-15T11:01:00.000Z',
          status: 'done',
          agent: 'codex',
          attachmentCount: 0,
          attachmentDir: null,
          error: null
        }
      ]
    },
    results: {
      'project.list': { projects: SAMPLE_PROJECTS, truncated: false },
      'workspace.list': { workspaces: [], truncated: false }
    }
  },
  japaneseView: {
    persisted: {
      plugin: {
        'mail-trigger.tab': 'tasks',
        'mail-trigger.locale': 'ja'
      }
    },
    secrets: {
      'imap.password': 'check-only-placeholder'
    },
    storage: {
      'mailbox.config': {
        enabled: false,
        preset: 'gmail',
        host: 'imap.gmail.com',
        port: 993,
        tlsMode: 'tls',
        username: 'ops@acme.dev',
        folder: 'INBOX',
        pollIntervalSec: 60,
        maxConcurrent: 3,
        sendImapId: false,
        allowSelfSignedCert: false
      },
      'rules.list': [SAMPLE_RULE],
      'tasks.list': []
    },
    results: {
      'project.list': { projects: SAMPLE_PROJECTS, truncated: false },
      'workspace.list': { workspaces: [], truncated: false }
    }
  },
  koreanView: {
    persisted: {
      plugin: {
        'mail-trigger.tab': 'rules',
        'mail-trigger.locale': 'ko'
      }
    },
    secrets: {
      'imap.password': 'check-only-placeholder'
    },
    storage: {
      'mailbox.config': {
        enabled: false,
        preset: 'custom',
        host: 'imap.example.com',
        port: 993,
        tlsMode: 'tls',
        username: 'ops@acme.dev',
        folder: 'INBOX',
        pollIntervalSec: 60,
        maxConcurrent: 3,
        sendImapId: true,
        allowSelfSignedCert: false
      },
      'rules.list': [SAMPLE_RULE]
    },
    results: {
      'project.list': { projects: SAMPLE_PROJECTS, truncated: false },
      'workspace.list': { workspaces: [], truncated: false }
    }
  },
  multiMailboxView: {
    persisted: {
      plugin: {
        'mail-trigger.tab': 'mailbox',
        'mail-trigger.locale': 'zh-CN'
      }
    },
    secrets: {
      'imap.password.mb-work': 'check-only-placeholder',
      'imap.password.mb-gh': 'check-only-placeholder'
    },
    storage: {
      'mailboxes.list': [
        {
          id: 'mb-work',
          label: '公司企业邮',
          enabled: false,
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
        },
        {
          id: 'mb-gh',
          label: 'GitHub 个人邮箱',
          enabled: false,
          preset: '163',
          host: 'imap.163.com',
          port: 993,
          tlsMode: 'tls',
          username: 'dev@163.com',
          folder: 'INBOX',
          pollIntervalSec: 60,
          maxConcurrent: 2,
          sendImapId: true,
          allowSelfSignedCert: false,
          proxyUrl: 'socks5://127.0.0.1:7897'
        }
      ],
      'rules.list': [
        { ...SAMPLE_RULE, mailboxId: 'mb-work' },
        {
          ...SAMPLE_RULE,
          id: 'rule-gh',
          name: 'GitHub OSS Triage',
          mailboxId: 'mb-gh',
          allowedSenders: ['notifications@github.com'],
          subjectKeywords: ['[dengsixue-stack/mail-trigger]']
        }
      ]
    },
    results: {
      'project.list': { projects: SAMPLE_PROJECTS, truncated: false },
      'workspace.list': { workspaces: [], truncated: false }
    }
  }
})
