import { assert, test } from 'orca/testing'
import { discoverMailboxByEmail, type DnsResolverLike } from './discover.ts'
import { matchConsumerDomain } from './types.ts'

function mockDns(opts: {
  imapsSrv?: Array<{ name: string; port: number; priority: number; weight: number }>
  imapSrv?: Array<{ name: string; port: number; priority: number; weight: number }>
  mx?: Array<{ exchange: string; priority: number }>
}): DnsResolverLike {
  return {
    async resolveSrv(hostname) {
      if (hostname.startsWith('_imaps._tcp.')) {
        if (opts.imapsSrv) return opts.imapsSrv
        throw new Error('ENODATA')
      }
      if (hostname.startsWith('_imap._tcp.')) {
        if (opts.imapSrv) return opts.imapSrv
        throw new Error('ENODATA')
      }
      throw new Error('ENODATA')
    },
    async resolveMx() {
      if (opts.mx) return opts.mx
      throw new Error('ENODATA')
    }
  }
}

test('matches consumer email domains synchronously without DNS calls', async () => {
  const qq = matchConsumerDomain('Developer@FOXMAIL.COM')
  assert.ok(qq)
  assert.equal(qq.preset, 'qq')
  assert.equal(qq.host, 'imap.qq.com')
  assert.equal(qq.sendImapId, true)

  const yeah = matchConsumerDomain('ops@yeah.net')
  assert.ok(yeah)
  assert.equal(yeah.host, 'imap.yeah.net')

  const corp = await discoverMailboxByEmail(
    'user@gmail.com',
    mockDns({ mx: [{ exchange: 'should-not-matter.example', priority: 1 }] })
  )
  assert.equal(corp.source, 'domain')
  assert.equal(corp.host, 'imap.gmail.com')
})

test('discovers corporate mailbox via RFC 6186 SRV records before MX', async () => {
  const res = await discoverMailboxByEmail(
    'ops@custom-srv.io',
    mockDns({
      imapsSrv: [{ name: 'mail.custom-srv.io.', port: 1993, priority: 10, weight: 5 }]
    })
  )
  assert.equal(res.found, true)
  assert.equal(res.source, 'srv')
  assert.equal(res.host, 'mail.custom-srv.io')
  assert.equal(res.port, 1993)
  assert.equal(res.tlsMode, 'tls')
})

test('discovers enterprise providers from MX records (Alibaba, Tencent, Feishu, NetEase, Google, Microsoft)', async () => {
  const aliyun = await discoverMailboxByEmail(
    'dengsixue@youloft.com',
    mockDns({
      mx: [
        { exchange: 'mx3.qiye.aliyun.com', priority: 15 },
        { exchange: 'mx1.qiye.aliyun.com', priority: 5 }
      ]
    })
  )
  assert.equal(aliyun.found, true)
  assert.equal(aliyun.source, 'mx')
  assert.equal(aliyun.preset, 'qiyealiyun')
  assert.equal(aliyun.host, 'imap.qiye.aliyun.com')
  assert.equal(aliyun.mxExchange, 'mx1.qiye.aliyun.com')

  const feishu = await discoverMailboxByEmail(
    'team@startup.cn',
    mockDns({ mx: [{ exchange: 'mx1.feishu.cn', priority: 10 }] })
  )
  assert.equal(feishu.preset, 'feishu')
  assert.equal(feishu.host, 'imap.feishu.cn')

  const exmail = await discoverMailboxByEmail(
    'dev@corp.cn',
    mockDns({ mx: [{ exchange: 'mxbiz1.qq.com', priority: 5 }] })
  )
  assert.equal(exmail.preset, 'exmail')
  assert.equal(exmail.host, 'imap.exmail.qq.com')

  const gws = await discoverMailboxByEmail(
    'eng@acme.dev',
    mockDns({ mx: [{ exchange: 'aspmx.l.google.com', priority: 1 }] })
  )
  assert.equal(gws.preset, 'gmail')
  assert.equal(gws.host, 'imap.gmail.com')

  const m365 = await discoverMailboxByEmail(
    'eng@contoso.com',
    mockDns({ mx: [{ exchange: 'contoso-com.mail.protection.outlook.com', priority: 0 }] })
  )
  assert.equal(m365.preset, 'outlook')
  assert.equal(m365.host, 'outlook.office365.com')
})

test('returns unknown fallback cleanly when domain cannot be resolved', async () => {
  const unknown = await discoverMailboxByEmail(
    'admin@private-intranet.local',
    mockDns({ mx: [{ exchange: 'mail.private-intranet.local', priority: 10 }] })
  )
  assert.equal(unknown.found, false)
  assert.equal(unknown.source, 'unknown')
  assert.equal(unknown.preset, 'custom')
  assert.equal(unknown.mxExchange, 'mail.private-intranet.local')
})
