/**
 * 基于 Node 内置 `node:dns/promises` 的零依赖 IMAP 服务器自动探测模块
 *
 * 探测顺序：
 * 1. 常见消费级邮箱后缀直配（`matchConsumerDomain`）
 * 2. RFC 6186 SRV 记录（`_imaps._tcp.<domain>` 优先，其次 `_imap._tcp.<domain>`）
 * 3. MX 记录厂商指纹识别（阿里企业邮、腾讯企业邮、飞书、网易企业邮、Google Workspace、Microsoft 365 等）
 *
 * 注意：仅在 Worker（Node.js）环境导入本文件，面板端请使用 `src/types.ts` 中的纯同步 `matchConsumerDomain`。
 */
import dns from 'node:dns/promises'
import {
  matchConsumerDomain,
  PROVIDER_PRESETS,
  type MailboxDiscoveryResult,
  type ProviderPresetId
} from './types.ts'

const DNS_TIMEOUT_MS = 3_000

export type DnsResolverLike = {
  resolveSrv(hostname: string): Promise<Array<{ name: string; port: number; priority: number; weight: number }>>
  resolveMx(hostname: string): Promise<Array<{ exchange: string; priority: number }>>
}

const defaultResolver: DnsResolverLike = {
  resolveSrv: (hostname) => dns.resolveSrv(hostname),
  resolveMx: (hostname) => dns.resolveMx(hostname)
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T | null> {
  return new Promise<T | null>((resolve) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      resolve(null)
    }, timeoutMs)

    promise.then(
      (val) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(val)
      },
      () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(null)
      }
    )
  })
}

function findPresetByImapHost(imapHost: string): ProviderPresetId | null {
  const host = imapHost.trim().toLowerCase().replace(/\.$/, '')
  for (const preset of Object.values(PROVIDER_PRESETS)) {
    if (preset.host && preset.host.toLowerCase() === host) {
      return preset.id
    }
  }
  return null
}

function matchMxExchange(exchange: string): ProviderPresetId | null {
  const mx = exchange.trim().toLowerCase().replace(/\.$/, '')
  if (!mx) return null

  if (mx.endsWith('.qiye.aliyun.com') || mx === 'qiye.aliyun.com' || mx.endsWith('.mxhichina.com')) {
    return 'qiyealiyun'
  }
  if (
    mx.endsWith('.exmail.qq.com') ||
    /^mxbiz\d*\.qq\.com$/.test(mx) ||
    mx.endsWith('.qq.com')
  ) {
    return 'exmail'
  }
  if (mx.endsWith('.feishu.cn') || mx.endsWith('.larksuite.com')) {
    return 'feishu'
  }
  if (
    mx.endsWith('.mxmail.netease.com') ||
    mx.endsWith('ym.163.com') ||
    mx.endsWith('.qiye.163.com') ||
    mx.endsWith('.netease.com')
  ) {
    return 'qiye163'
  }
  if (mx.endsWith('.google.com') || mx.endsWith('.googlemail.com')) {
    return 'gmail'
  }
  if (mx.endsWith('.protection.outlook.com') || mx.endsWith('.outlook.com')) {
    return 'outlook'
  }
  if (mx.endsWith('.zoho.com') || mx.endsWith('.zohomail.com') || mx.endsWith('.zoho.eu')) {
    return 'zoho'
  }
  if (mx.endsWith('.messagingengine.com') || mx.endsWith('.fastmail.com')) {
    return 'fastmail'
  }
  return null
}

function makeUnknownResult(domain: string, mxExchange: string | null = null): MailboxDiscoveryResult {
  return {
    found: false,
    source: 'unknown',
    domain,
    preset: 'custom',
    providerNameZh: '自定义 IMAP',
    providerNameEn: 'Custom IMAP',
    host: '',
    port: 993,
    tlsMode: 'tls',
    sendImapId: true,
    mxExchange,
    hintZh: '未自动匹配到常见邮箱或企业邮服务商，请在下方「高级连接参数」手动填写 IMAP 服务器地址。',
    hintEn: 'Could not auto-detect IMAP server for this domain. Fill host/port under Advanced Settings below.',
    authHelpUrl: null
  }
}

/** 根据邮箱地址自动探测最合适的 IMAP 连接配置 */
export async function discoverMailboxByEmail(
  email: string,
  resolver: DnsResolverLike = defaultResolver
): Promise<MailboxDiscoveryResult> {
  const cleaned = email.trim().toLowerCase()
  const at = cleaned.lastIndexOf('@')
  if (at <= 0 || at === cleaned.length - 1) {
    return makeUnknownResult('')
  }
  const domain = cleaned.slice(at + 1)

  // 1. 优先命中内置常见邮箱域名直配
  const direct = matchConsumerDomain(cleaned)
  if (direct) return direct

  // 2. 查询 RFC 6186 SRV 记录（优先 _imaps._tcp，其次 _imap._tcp）
  const imapsSrv = await withTimeout(resolver.resolveSrv(`_imaps._tcp.${domain}`), DNS_TIMEOUT_MS)
  if (imapsSrv && imapsSrv.length > 0) {
    const valid = imapsSrv
      .filter((r) => r.name && r.name !== '.' && r.port > 0)
      .sort((a, b) => a.priority - b.priority || b.weight - a.weight)
    if (valid.length > 0) {
      const target = valid[0]
      const host = target.name.replace(/\.$/, '')
      const knownId = findPresetByImapHost(host)
      const preset = knownId ? PROVIDER_PRESETS[knownId] : null
      return {
        found: true,
        source: 'srv',
        domain,
        preset: knownId ?? 'custom',
        providerNameZh: preset ? preset.labelZh : `RFC 6186 自动发现 (${host})`,
        providerNameEn: preset ? preset.labelEn : `RFC 6186 SRV (${host})`,
        host,
        port: target.port,
        tlsMode: 'tls',
        sendImapId: preset ? preset.sendImapId : true,
        mxExchange: null,
        hintZh: preset
          ? preset.hintZh
          : `已通过域名 SRV 记录识别为 ${host}:${target.port} (SSL/TLS)`,
        hintEn: preset
          ? preset.hintEn
          : `Discovered ${host}:${target.port} (SSL/TLS) via DNS SRV record`,
        authHelpUrl: preset?.authHelpUrl ?? null
      }
    }
  }

  const imapSrv = await withTimeout(resolver.resolveSrv(`_imap._tcp.${domain}`), DNS_TIMEOUT_MS)
  if (imapSrv && imapSrv.length > 0) {
    const valid = imapSrv
      .filter((r) => r.name && r.name !== '.' && r.port > 0)
      .sort((a, b) => a.priority - b.priority || b.weight - a.weight)
    if (valid.length > 0) {
      const target = valid[0]
      const host = target.name.replace(/\.$/, '')
      const knownId = findPresetByImapHost(host)
      const preset = knownId ? PROVIDER_PRESETS[knownId] : null
      const tlsMode = target.port === 993 ? 'tls' : 'starttls'
      return {
        found: true,
        source: 'srv',
        domain,
        preset: knownId ?? 'custom',
        providerNameZh: preset ? preset.labelZh : `RFC 6186 自动发现 (${host})`,
        providerNameEn: preset ? preset.labelEn : `RFC 6186 SRV (${host})`,
        host,
        port: target.port,
        tlsMode,
        sendImapId: preset ? preset.sendImapId : true,
        mxExchange: null,
        hintZh: preset
          ? preset.hintZh
          : `已通过域名 SRV 记录识别为 ${host}:${target.port} (${tlsMode.toUpperCase()})`,
        hintEn: preset
          ? preset.hintEn
          : `Discovered ${host}:${target.port} (${tlsMode.toUpperCase()}) via DNS SRV record`,
        authHelpUrl: preset?.authHelpUrl ?? null
      }
    }
  }

  // 3. 查询域名 MX 记录，识别企业邮箱托管商
  const mxRecords = await withTimeout(resolver.resolveMx(domain), DNS_TIMEOUT_MS)
  if (mxRecords && mxRecords.length > 0) {
    const sorted = [...mxRecords].sort((a, b) => a.priority - b.priority)
    for (const rec of sorted) {
      const matchedPresetId = matchMxExchange(rec.exchange)
      if (matchedPresetId) {
        const preset = PROVIDER_PRESETS[matchedPresetId]
        return {
          found: true,
          source: 'mx',
          domain,
          preset: matchedPresetId,
          providerNameZh: preset.labelZh,
          providerNameEn: preset.labelEn,
          host: preset.host,
          port: preset.port,
          tlsMode: preset.tlsMode,
          sendImapId: preset.sendImapId,
          mxExchange: rec.exchange.replace(/\.$/, ''),
          hintZh: preset.hintZh,
          hintEn: preset.hintEn,
          authHelpUrl: preset.authHelpUrl
        }
      }
    }
    return makeUnknownResult(domain, sorted[0]?.exchange?.replace(/\.$/, '') ?? null)
  }

  return makeUnknownResult(domain, null)
}
