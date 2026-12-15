import net from 'node:net'
import { assert, test } from 'orca/testing'
import { encodeModifiedUtf7, ImapClient } from './imap.ts'

type MockMailRecord = {
  uid: number
  raw: Buffer
}

function startMockImapServer(options: {
  mails: MockMailRecord[]
  rejectId?: boolean
  triggerIdleAfterMs?: number
}) {
  const receivedCommands: string[] = []
  let activeSocket: net.Socket | null = null

  const server = net.createServer((socket) => {
    activeSocket = socket
    socket.on('error', () => {})
    let rx = Buffer.alloc(0)
    let inIdle = false
    let idleTag = ''
    let idleTimer: ReturnType<typeof setTimeout> | null = null

    socket.write('* OK [CAPABILITY IMAP4rev1 IDLE ID] Mock IMAP Ready\r\n')

    const handleLine = (line: string) => {
      receivedCommands.push(line)

      if (inIdle && line.toUpperCase() === 'DONE') {
        inIdle = false
        if (idleTimer) {
          clearTimeout(idleTimer)
          idleTimer = null
        }
        socket.write(`${idleTag} OK IDLE terminated\r\n`)
        return
      }

      const space = line.indexOf(' ')
      if (space <= 0) return
      const tag = line.slice(0, space)
      const rest = line.slice(space + 1)
      const upper = rest.toUpperCase()

      if (upper.startsWith('LOGIN ')) {
        socket.write(`${tag} OK [CAPABILITY IMAP4rev1 IDLE ID] Logged in\r\n`)
        return
      }
      if (upper === 'CAPABILITY') {
        socket.write('* CAPABILITY IMAP4rev1 IDLE ID\r\n')
        socket.write(`${tag} OK CAPABILITY completed\r\n`)
        return
      }
      if (upper.startsWith('ID ')) {
        if (options.rejectId) {
          socket.write(`${tag} BAD ID unsupported\r\n`)
        } else {
          socket.write('* ID ("name" "mock-imap")\r\n')
          socket.write(`${tag} OK ID completed\r\n`)
        }
        return
      }
      if (upper.startsWith('EXAMINE ')) {
        const highest = options.mails.reduce((m, item) => Math.max(m, item.uid), 0)
        socket.write(`* ${options.mails.length} EXISTS\r\n`)
        socket.write('* OK [UIDVALIDITY 777] UIDs valid\r\n')
        socket.write(`* OK [UIDNEXT ${highest + 1}] Predicted next UID\r\n`)
        socket.write(`${tag} OK [READ-ONLY] EXAMINE completed\r\n`)
        return
      }
      if (upper.startsWith('UID SEARCH UID ')) {
        // 模拟标准 Dovecot 在 start > highest 时可能回吐 highest UID 的行为，验证客户端二次过滤
        const rangeMatch = upper.match(/UID SEARCH UID (\d+):\*$/)
        const start = rangeMatch ? parseInt(rangeMatch[1], 10) : 1
        const matched = options.mails.filter((m) => m.uid >= start).map((m) => m.uid)
        const quirked =
          matched.length === 0 && options.mails.length > 0
            ? [options.mails[options.mails.length - 1].uid]
            : matched
        socket.write(`* SEARCH${quirked.length > 0 ? ' ' + quirked.join(' ') : ''}\r\n`)
        socket.write(`${tag} OK UID SEARCH completed\r\n`)
        return
      }
      if (upper.startsWith('UID FETCH ')) {
        const fetchMatch = rest.match(/^UID FETCH ([0-9,]+) \((.+)\)$/i)
        if (!fetchMatch) {
          socket.write(`${tag} BAD Malformed FETCH\r\n`)
          return
        }
        const wantedUids = fetchMatch[1].split(',').map((n) => parseInt(n, 10))
        const isHeaderOnly = /HEADER\.FIELDS/i.test(fetchMatch[2])

        wantedUids.forEach((uid, idx) => {
          const rec = options.mails.find((m) => m.uid === uid)
          if (!rec) return
          let payload = rec.raw
          if (isHeaderOnly) {
            const sep = rec.raw.indexOf('\r\n\r\n')
            payload = sep >= 0 ? rec.raw.subarray(0, sep + 2) : rec.raw
          }
          const section = isHeaderOnly
            ? 'BODY[HEADER.FIELDS (MESSAGE-ID SUBJECT FROM DATE CONTENT-TYPE)]'
            : 'BODY[]'
          socket.write(`* ${idx + 1} FETCH (UID ${uid} ${section} {${payload.length}}\r\n`)
          socket.write(payload)
          socket.write(')\r\n')
        })
        socket.write(`${tag} OK UID FETCH completed\r\n`)
        return
      }
      if (upper === 'IDLE') {
        inIdle = true
        idleTag = tag
        socket.write('+ idling\r\n')
        if (options.triggerIdleAfterMs !== undefined) {
          idleTimer = setTimeout(() => {
            if (inIdle && !socket.destroyed) {
              socket.write(`* ${options.mails.length + 1} EXISTS\r\n`)
            }
          }, options.triggerIdleAfterMs)
        }
        return
      }
      if (upper === 'LOGOUT') {
        socket.write('* BYE Logging out\r\n')
        socket.write(`${tag} OK LOGOUT completed\r\n`)
        socket.end()
        return
      }
      socket.write(`${tag} BAD Unknown command\r\n`)
    }

    socket.on('data', (chunk) => {
      rx = Buffer.concat([rx, chunk])
      while (true) {
        const idx = rx.indexOf('\r\n')
        if (idx < 0) break
        const line = rx.subarray(0, idx).toString('utf8')
        rx = rx.subarray(idx + 2)
        handleLine(line)
      }
    })
  })

  return new Promise<{
    port: number
    receivedCommands: string[]
    close: () => Promise<void>
  }>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as net.AddressInfo
      resolve({
        port: addr.port,
        receivedCommands,
        close: () =>
          new Promise<void>((done) => {
            if (activeSocket && !activeSocket.destroyed) activeSocket.destroy()
            server.close(() => done())
          })
      })
    })
  })
}

test('encodes modified UTF-7 IMAP mailbox names accurately', () => {
  assert.equal(encodeModifiedUtf7('INBOX'), 'INBOX')
  assert.equal(encodeModifiedUtf7('A&B'), 'A&-B')
  assert.equal(encodeModifiedUtf7('告警通知'), '&VEqLZpAad+U-')
})

test('ImapClient handles LOGIN with RFC 2971 ID, EXAMINE, UID filtering, literal FETCH, and IDLE wakeup', async () => {
  const mail100 = Buffer.from(
    [
      'Message-ID: <100@example.com>',
      'From: alerts@example.com',
      'Subject: Old Mail',
      '',
      'Old body'
    ].join('\r\n'),
    'utf8'
  )
  const mail101 = Buffer.from(
    [
      'Message-ID: <101@example.com>',
      'From: "Ops" <ops@example.com>',
      `Subject: =?UTF-8?B?${Buffer.from('线上报错', 'utf8').toString('base64')}?= ISSUE-77`,
      'Date: Mon, 15 Dec 2026 11:00:00 +0800',
      'Content-Type: text/plain; charset=utf-8',
      '',
      '线上错误堆栈如下'
    ].join('\r\n'),
    'utf8'
  )

  const server = await startMockImapServer({
    mails: [
      { uid: 100, raw: mail100 },
      { uid: 101, raw: mail101 }
    ],
    triggerIdleAfterMs: 30
  })

  const client = new ImapClient({
    host: '127.0.0.1',
    port: server.port,
    tlsMode: 'plain'
  })

  try {
    await client.connect()
    await client.login('bot@163.com', 'p@ss"w\\ord', true)
    assert.equal(client.supportsIdle, true)
    assert.ok(server.receivedCommands.some((c) => c.includes('ID ("name" "orca-mail-trigger"')))

    const ex = await client.examine('INBOX')
    assert.equal(ex.exists, 2)
    assert.equal(ex.uidValidity, 777)
    assert.equal(ex.uidNext, 102)

    // 当 afterUid=101 时，即使模拟服务器回吐了 101（模仿 Dovecot 范围回绕），客户端也必须过滤掉
    const noneAfter101 = await client.searchUidsAfter(101)
    assert.deepEqual(noneAfter101, [])

    const uidsAfter100 = await client.searchUidsAfter(100)
    assert.deepEqual(uidsAfter100, [101])

    const headers = await client.fetchHeaders([101])
    assert.equal(headers.length, 1)
    assert.equal(headers[0].subject, '线上报错 ISSUE-77')
    assert.equal(headers[0].fromAddress, 'ops@example.com')

    const full = await client.fetchFullMessage(101)
    assert.ok(full)
    assert.equal(full.textBody, '线上错误堆栈如下')

    const ac = new AbortController()
    const idleResult = await client.idle(ac.signal, 2000)
    assert.equal(idleResult, 'new_mail')

    await client.close()
  } finally {
    client.destroy()
    await server.close()
  }
})

test('ImapClient tolerates servers returning BAD on RFC 2971 ID and supports aborting IDLE', async () => {
  const server = await startMockImapServer({
    mails: [],
    rejectId: true
  })

  const client = new ImapClient({
    host: '127.0.0.1',
    port: server.port,
    tlsMode: 'plain'
  })

  try {
    await client.connect()
    await client.login('user@gmail.com', 'app-pass', true)
    const ex = await client.examine('INBOX')
    assert.equal(ex.exists, 0)

    const ac = new AbortController()
    setTimeout(() => ac.abort(), 30)
    const res = await client.idle(ac.signal, 5000)
    assert.equal(res, 'aborted')

    await client.close()
  } finally {
    client.destroy()
    await server.close()
  }
})
