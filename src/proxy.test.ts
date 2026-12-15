import net from 'node:net'
import { assert, test } from 'orca/testing'
import { ImapClient } from './imap.ts'
import { connectViaProxy, parseProxyUrl, parseScutilProxyOutput, sanitizeProxyString } from './proxy.ts'
import { validateMailbox } from './rules.ts'

function startLocalEchoTarget() {
  const sockets = new Set<net.Socket>()
  const server = net.createServer((socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    socket.on('error', () => {})
    socket.write('* OK [CAPABILITY IMAP4rev1 IDLE] Mock Imap Behind Proxy\r\n')
    let rx = ''
    socket.on('data', (chunk) => {
      rx += chunk.toString('utf8')
      while (rx.includes('\r\n')) {
        const idx = rx.indexOf('\r\n')
        const line = rx.slice(0, idx)
        rx = rx.slice(idx + 2)
        const tag = line.split(' ')[0]
        const upper = line.slice(tag.length + 1).toUpperCase()
        if (upper.startsWith('LOGIN ')) {
          socket.write(`${tag} OK Logged in\r\n`)
        } else if (upper === 'CAPABILITY') {
          socket.write('* CAPABILITY IMAP4rev1 IDLE\r\n')
          socket.write(`${tag} OK CAPABILITY done\r\n`)
        } else if (upper.startsWith('EXAMINE ')) {
          socket.write('* 3 EXISTS\r\n* OK [UIDVALIDITY 77]\r\n* OK [UIDNEXT 12]\r\n')
          socket.write(`${tag} OK [READ-ONLY] EXAMINE done\r\n`)
        } else if (upper === 'LOGOUT') {
          socket.write(`${tag} OK bye\r\n`)
          socket.end()
        } else {
          socket.write(`${tag} OK done\r\n`)
        }
      }
    })
  })
  return new Promise<{ port: number; close: () => Promise<void> }>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as net.AddressInfo
      resolve({
        port: addr.port,
        close: () =>
          new Promise<void>((done) => {
            for (const s of sockets) s.destroy()
            server.close(() => done())
          })
      })
    })
  })
}

function startMockSocks5Proxy(opts: {
  targetHost: string
  targetPort: number
  expectedUser?: string
  expectedPass?: string
}) {
  const observedTargets: string[] = []
  const sockets = new Set<net.Socket>()

  const server = net.createServer((client) => {
    sockets.add(client)
    client.on('close', () => sockets.delete(client))
    client.on('error', () => {})

    let state: 'greeting' | 'auth' | 'connect' | 'tunnel' = 'greeting'
    let buf = Buffer.alloc(0)
    let upstream: net.Socket | null = null

    const processBuf = () => {
      if (state === 'tunnel') {
        if (buf.length > 0 && upstream && !upstream.destroyed) {
          upstream.write(buf)
          buf = Buffer.alloc(0)
        }
        return
      }
      if (state === 'greeting') {
        if (buf.length < 2) return
        const nmethods = buf[1]
        if (buf.length < 2 + nmethods) return
        const methods = buf.subarray(2, 2 + nmethods)
        buf = buf.subarray(2 + nmethods)
        if (opts.expectedUser) {
          if (!methods.includes(0x02)) {
            client.write(Buffer.from([0x05, 0xff]))
            client.end()
            return
          }
          state = 'auth'
          client.write(Buffer.from([0x05, 0x02]))
        } else {
          state = 'connect'
          client.write(Buffer.from([0x05, 0x00]))
        }
      }
      if (state === 'auth') {
        if (buf.length < 2) return
        const ulen = buf[1]
        if (buf.length < 2 + ulen + 1) return
        const user = buf.subarray(2, 2 + ulen).toString('utf8')
        const plen = buf[2 + ulen]
        if (buf.length < 3 + ulen + plen) return
        const pass = buf.subarray(3 + ulen, 3 + ulen + plen).toString('utf8')
        buf = buf.subarray(3 + ulen + plen)
        if (user !== opts.expectedUser || pass !== opts.expectedPass) {
          client.write(Buffer.from([0x01, 0x01]))
          client.end()
          return
        }
        state = 'connect'
        client.write(Buffer.from([0x01, 0x00]))
      }
      if (state === 'connect') {
        if (buf.length < 4) return
        const atyp = buf[3]
        let addrLen = 0
        let host = ''
        let offset = 4
        if (atyp === 0x01) {
          if (buf.length < 10) return
          host = `${buf[4]}.${buf[5]}.${buf[6]}.${buf[7]}`
          offset = 8
        } else if (atyp === 0x03) {
          addrLen = buf[4]
          if (buf.length < 5 + addrLen + 2) return
          host = buf.subarray(5, 5 + addrLen).toString('utf8')
          offset = 5 + addrLen
        } else {
          client.write(Buffer.from([0x05, 0x08, 0x00, 0x01, 0, 0, 0, 0, 0, 0]))
          client.end()
          return
        }
        const port = buf.readUInt16BE(offset)
        buf = buf.subarray(offset + 2)
        observedTargets.push(`${host}:${port}`)
        state = 'tunnel'

        upstream = net.connect({ host: opts.targetHost, port: opts.targetPort }, () => {
          sockets.add(upstream!)
          client.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0, 0]))
          if (buf.length > 0) {
            upstream!.write(buf)
            buf = Buffer.alloc(0)
          }
          upstream!.pipe(client)
        })
        upstream.on('error', () => client.destroy())
        upstream.on('close', () => {
          if (upstream) sockets.delete(upstream)
          client.destroy()
        })
        client.on('close', () => upstream?.destroy())
      }
    }

    client.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk])
      processBuf()
    })
  })

  return new Promise<{ port: number; observedTargets: string[]; close: () => Promise<void> }>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as net.AddressInfo
      resolve({
        port: addr.port,
        observedTargets,
        close: () =>
          new Promise<void>((done) => {
            for (const s of sockets) s.destroy()
            server.close(() => done())
          })
      })
    })
  })
}

function startMockHttpConnectProxy(opts: {
  targetHost: string
  targetPort: number
  expectedAuthHeader?: string
}) {
  const observedAuthorities: string[] = []
  const sockets = new Set<net.Socket>()

  const server = net.createServer((client) => {
    sockets.add(client)
    client.on('close', () => sockets.delete(client))
    client.on('error', () => {})

    let buf = Buffer.alloc(0)
    let upstream: net.Socket | null = null

    client.on('data', (chunk) => {
      if (upstream) {
        upstream.write(chunk)
        return
      }
      buf = Buffer.concat([buf, chunk])
      const idx = buf.indexOf('\r\n\r\n')
      if (idx < 0) return

      const headerBlock = buf.subarray(0, idx).toString('utf8')
      const remainder = buf.subarray(idx + 4)
      const lines = headerBlock.split('\r\n')
      const match = lines[0]?.match(/^CONNECT\s+(\S+)\s+HTTP\/1\./i)
      if (!match) {
        client.write('HTTP/1.1 400 Bad Request\r\n\r\n')
        client.end()
        return
      }

      if (opts.expectedAuthHeader) {
        const authLine = lines.find((l) => l.toLowerCase().startsWith('proxy-authorization:'))
        const token = authLine?.split(':')[1]?.trim()
        if (token !== opts.expectedAuthHeader) {
          client.write('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n')
          client.end()
          return
        }
      }

      observedAuthorities.push(match[1])
      upstream = net.connect({ host: opts.targetHost, port: opts.targetPort }, () => {
        sockets.add(upstream!)
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
        if (remainder.length > 0) upstream!.write(remainder)
        upstream!.pipe(client)
      })
      upstream.on('error', () => client.destroy())
      upstream.on('close', () => {
        if (upstream) sockets.delete(upstream)
        client.destroy()
      })
      client.on('close', () => upstream?.destroy())
    })
  })

  return new Promise<{ port: number; observedAuthorities: string[]; close: () => Promise<void> }>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as net.AddressInfo
      resolve({
        port: addr.port,
        observedAuthorities,
        close: () =>
          new Promise<void>((done) => {
            for (const s of sockets) s.destroy()
            server.close(() => done())
          })
      })
    })
  })
}

test('parses, sanitizes, and validates proxy URLs and macOS scutil output', () => {
  assert.equal(parseProxyUrl('   '), null)
  assert.deepEqual(parseProxyUrl('socks5://127.0.0.1:7897')?.protocol, 'socks5')
  assert.equal(parseProxyUrl('127.0.0.1:7897')?.normalizedUrl, 'http://127.0.0.1:7897')

  const withAuth = parseProxyUrl('socks5h://alice:s3cr3t@proxy.local:1080')
  assert.equal(withAuth?.username, 'alice')
  assert.equal(withAuth?.password, 's3cr3t')
  assert.equal(
    sanitizeProxyString('failed via socks5h://alice:s3cr3t@proxy.local:1080'),
    'failed via socks5h://***@proxy.local:1080'
  )

  assert.throws(() => parseProxyUrl('ftp://127.0.0.1:21'), /Unsupported proxy protocol/)

  const mbCheck = validateMailbox({
    id: 'mb-1',
    label: 'Gmail',
    enabled: true,
    preset: 'gmail',
    host: 'imap.gmail.com',
    port: 993,
    tlsMode: 'tls',
    username: 'u@gmail.com',
    folder: 'INBOX',
    pollIntervalSec: 60,
    maxConcurrent: 3,
    sendImapId: false,
    allowSelfSignedCert: false,
    proxyUrl: 'not://valid:port'
  })
  assert.equal(mbCheck.ok, false)

  const scutilText = `
    <dictionary> {
      HTTPEnable : 1
      HTTPPort : 7897
      HTTPProxy : 127.0.0.1
      SOCKSEnable : 1
      SOCKSPort : 7897
      SOCKSProxy : 127.0.0.1
    }
  `
  assert.equal(parseScutilProxyOutput(scutilText), 'socks5://127.0.0.1:7897')
  assert.equal(parseScutilProxyOutput('HTTPEnable : 0'), null)
})

test('connects ImapClient end-to-end through SOCKS5 proxy with remote hostname and auth', async () => {
  const target = await startLocalEchoTarget()
  const socks = await startMockSocks5Proxy({
    targetHost: '127.0.0.1',
    targetPort: target.port,
    expectedUser: 'bot',
    expectedPass: 'pass123'
  })

  try {
    const client = new ImapClient({
      host: 'imap.gmail.com',
      port: 993,
      tlsMode: 'plain',
      proxyUrl: `socks5://bot:pass123@127.0.0.1:${socks.port}`
    })
    await client.connect()
    await client.login('dengsixue@gmail.com', 'app-pwd', false)
    const ex = await client.examine('INBOX')
    await client.close()

    assert.deepEqual(socks.observedTargets, ['imap.gmail.com:993'])
    assert.equal(ex.exists, 3)
    assert.equal(ex.uidValidity, 77)
    assert.equal(ex.uidNext, 12)
  } finally {
    await socks.close()
    await target.close()
  }
})

test('connects ImapClient end-to-end through HTTP CONNECT proxy and rejects failed auth', async () => {
  const target = await startLocalEchoTarget()
  const expectedAuth = `Basic ${Buffer.from('u1:p1', 'utf8').toString('base64')}`
  const httpProxy = await startMockHttpConnectProxy({
    targetHost: '127.0.0.1',
    targetPort: target.port,
    expectedAuthHeader: expectedAuth
  })

  try {
    await assert.rejects(
      () =>
        connectViaProxy({
          proxyUrl: `http://wrong:creds@127.0.0.1:${httpProxy.port}`,
          targetHost: 'imap.gmail.com',
          targetPort: 993
        }),
      /407/
    )

    const client = new ImapClient({
      host: 'imap.gmail.com',
      port: 993,
      tlsMode: 'plain',
      proxyUrl: `http://u1:p1@127.0.0.1:${httpProxy.port}`
    })
    await client.connect()
    await client.login('dengsixue@gmail.com', 'app-pwd', false)
    const ex = await client.examine('INBOX')
    await client.close()

    assert.deepEqual(httpProxy.observedAuthorities, ['imap.gmail.com:993'])
    assert.equal(ex.exists, 3)
  } finally {
    await httpProxy.close()
    await target.close()
  }
})
