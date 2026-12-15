/**
 * 纯 Node.js 内置模块实现的 RFC 3501 IMAP4rev1 + IDLE + RFC 2971 ID 客户端
 *
 * 支持隐式 TLS（993）、STARTTLS（143）及明文测试模式（仅推荐本地测试），
 * 严格遵循字节级 `{N}\r\n` Literal 帧解析，且全程使用只读 EXAMINE 与 BODY.PEEK[]。
 */
import net from 'node:net'
import tls from 'node:tls'
import { bytesToBinaryString, parseEmail, parseEmailHeader } from './mime.ts'
import { connectViaProxy, sanitizeProxyString } from './proxy.ts'
import type { ParsedEmail, ParsedEmailHeader, TlsMode } from './types.ts'

export type ImapConnectOptions = {
  host: string
  port: number
  tlsMode: TlsMode
  allowSelfSignedCert?: boolean
  proxyUrl?: string
  connectTimeoutMs?: number
  commandTimeoutMs?: number
}

export type ImapExamineResult = {
  folder: string
  exists: number
  uidValidity: number
  uidNext: number
}

export type ImapIdleResult = 'new_mail' | 'timeout' | 'aborted'

type ParsedFrame = {
  /** 将字面量占位保留的合并命令行 */
  line: string
  /** 构成该完整响应的各行文本 */
  lines: string[]
  /** 与 `{N}` 顺序一一对应的原始字节载荷 */
  literals: Uint8Array[]
}

/** 将目录名编码为 IMAP 修改版 UTF-7（RFC 3501 §5.1.3），保留 ASCII 并转义非 ASCII 与 `&` */
export function encodeModifiedUtf7(mailbox: string): string {
  let out = ''
  let nonAscii = ''

  const flushNonAscii = () => {
    if (!nonAscii) return
    const utf16be = Buffer.alloc(nonAscii.length * 2)
    for (let i = 0; i < nonAscii.length; i++) {
      utf16be.writeUInt16BE(nonAscii.charCodeAt(i), i * 2)
    }
    const b64 = utf16be.toString('base64').replace(/=+$/, '').replace(/\//g, ',')
    out += `&${b64}-`
    nonAscii = ''
  }

  for (let i = 0; i < mailbox.length; i++) {
    const code = mailbox.charCodeAt(i)
    if (code >= 0x20 && code <= 0x7e) {
      flushNonAscii()
      out += mailbox[i] === '&' ? '&-' : mailbox[i]
    } else {
      nonAscii += mailbox[i]
    }
  }
  flushNonAscii()
  return out
}

/** 生成安全 IMAP 字符串参数（ASCII 可引用字符用双引号，其余走同步 literal） */
function formatImapArg(value: string): { text: string; trailingLiteral?: Buffer } {
  const isPrintableAscii = /^[\x20-\x7e]*$/.test(value)
  if (isPrintableAscii) {
    const escaped = value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
    return { text: `"${escaped}"` }
  }
  const buf = Buffer.from(value, 'utf8')
  return { text: `{${buf.length}}`, trailingLiteral: buf }
}

/** 对长命令错误消息做凭证脱敏，防止密码片段出现在异常字符串里 */
function sanitizeImapError(message: string): string {
  return message.replace(/(LOGIN\s+)(\S+\s+)(.+)/i, '$1$2***')
}

export class ImapClient {
  private socket: net.Socket | tls.TLSSocket | null = null
  private rxBuffer: Buffer = Buffer.alloc(0)
  private frameQueue: ParsedFrame[] = []
  private frameWaiters: Array<{
    resolve: (frame: ParsedFrame) => void
    reject: (err: Error) => void
  }> = []
  private pendingLiteralBytes = 0
  private currentLineParts: string[] = []
  private currentLiterals: Uint8Array[] = []
  private closedError: Error | null = null
  private tagSeq = 0
  private capabilities = new Set<string>()
  private readonly connectTimeoutMs: number
  private readonly commandTimeoutMs: number

  constructor(private readonly options: ImapConnectOptions) {
    this.connectTimeoutMs = options.connectTimeoutMs ?? 15_000
    this.commandTimeoutMs = options.commandTimeoutMs ?? 25_000
  }

  /** 是否在能力集中声明了 IDLE */
  get supportsIdle(): boolean {
    return this.capabilities.has('IDLE')
  }

  /** 建立底层 Socket 连接（直连或经由 SOCKS5/HTTP 代理）并完成 TLS/STARTTLS 握手 */
  async connect(): Promise<void> {
    if (this.socket) throw new Error('IMAP socket is already open')

    const { host, port, tlsMode, allowSelfSignedCert, proxyUrl } = this.options
    const rejectUnauthorized = !allowSelfSignedCert
    const trimmedProxy = (proxyUrl ?? '').trim()

    if (tlsMode === 'tls') {
      if (trimmedProxy) {
        const tunnelSocket = await connectViaProxy({
          proxyUrl: trimmedProxy,
          targetHost: host,
          targetPort: port,
          timeoutMs: this.connectTimeoutMs,
          allowSelfSignedCert
        })
        this.socket = await this.upgradeSocketToTls(tunnelSocket, host, rejectUnauthorized)
      } else {
        this.socket = await new Promise<tls.TLSSocket>((resolve, reject) => {
          let settled = false
          const timer = setTimeout(() => {
            if (settled) return
            settled = true
            sock.destroy()
            reject(new Error(`IMAP TLS connection timed out after ${this.connectTimeoutMs}ms`))
          }, this.connectTimeoutMs)

          const sock = tls.connect(
            { host, port, servername: host, rejectUnauthorized },
            () => {
              if (settled) return
              settled = true
              clearTimeout(timer)
              resolve(sock)
            }
          )
          sock.once('error', (err) => {
            if (settled) return
            settled = true
            clearTimeout(timer)
            reject(err)
          })
        })
      }
      this.attachSocketListeners(this.socket)
      const greeting = await this.readNextFrame(this.connectTimeoutMs)
      this.inspectGreetingAndCaps(greeting)
      return
    }

    const tcpSocket: net.Socket | tls.TLSSocket = trimmedProxy
      ? await connectViaProxy({
          proxyUrl: trimmedProxy,
          targetHost: host,
          targetPort: port,
          timeoutMs: this.connectTimeoutMs,
          allowSelfSignedCert
        })
      : await new Promise<net.Socket>((resolve, reject) => {
          let settled = false
          const timer = setTimeout(() => {
            if (settled) return
            settled = true
            sock.destroy()
            reject(new Error(`IMAP TCP connection timed out after ${this.connectTimeoutMs}ms`))
          }, this.connectTimeoutMs)

          const sock = net.connect({ host, port }, () => {
            if (settled) return
            settled = true
            clearTimeout(timer)
            resolve(sock)
          })
          sock.once('error', (err) => {
            if (settled) return
            settled = true
            clearTimeout(timer)
            reject(err)
          })
        })

    this.socket = tcpSocket
    this.attachSocketListeners(tcpSocket)
    tcpSocket.resume()
    const greeting = await this.readNextFrame(this.connectTimeoutMs)
    this.inspectGreetingAndCaps(greeting)

    if (tlsMode === 'starttls') {
      await this.runCommand('STARTTLS')
      this.detachSocketListeners(tcpSocket)
      const upgraded = await this.upgradeSocketToTls(tcpSocket, host, rejectUnauthorized)
      this.socket = upgraded
      this.attachSocketListeners(upgraded)
      this.capabilities.clear()
      await this.refreshCapabilities()
    }
  }

  private async upgradeSocketToTls(
    baseSocket: net.Socket | tls.TLSSocket,
    host: string,
    rejectUnauthorized: boolean
  ): Promise<tls.TLSSocket> {
    return await new Promise<tls.TLSSocket>((resolve, reject) => {
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        tlsSock.destroy()
        reject(new Error('IMAP STARTTLS handshake timed out'))
      }, this.connectTimeoutMs)

      const tlsSock = tls.connect(
        {
          socket: baseSocket,
          servername: host,
          rejectUnauthorized
        },
        () => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          resolve(tlsSock)
        }
      )
      tlsSock.once('error', (err) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        reject(new Error(sanitizeProxyString(err.message)))
      })
    })
  }

  /** 执行 LOGIN，按需发送 RFC 2971 ID，并刷新服务端 CAPABILITY */
  async login(username: string, password: string, sendImapId: boolean): Promise<void> {
    const userArg = formatImapArg(username)
    const passArg = formatImapArg(password)
    const tag = this.nextTag()

    try {
      await this.sendArgsAndCollect(tag, 'LOGIN', [userArg, passArg])
    } catch (err) {
      throw new Error(sanitizeImapError(err instanceof Error ? err.message : String(err)))
    }

    // 登录后刷新一次能力集，防止服务端在预登录阶段隐藏 IDLE
    await this.refreshCapabilities().catch(() => {
      // 忽略 CAPABILITY 刷新失败，沿用已有能力
    })

    if (sendImapId) {
      // 网易 163/126/QQ 等要求登录后提交客户端 ID 才允许 EXAMINE/SELECT；不支持的服务器返回 NO/BAD 时忽略即可
      try {
        await this.runCommand(
          'ID ("name" "orca-mail-trigger" "version" "0.3.3" "vendor" "Orca")'
        )
      } catch {
        // 某些服务器不支持 RFC 2971 ID，不影响后续读取
      }
    }
  }

  /** 以只读 EXAMINE 模式打开邮箱目录，绝不改动未读标记 */
  async examine(folder: string): Promise<ImapExamineResult> {
    const encoded = encodeModifiedUtf7(folder || 'INBOX')
    const folderArg = formatImapArg(encoded)
    const frames = await this.sendArgsAndCollect(this.nextTag(), 'EXAMINE', [folderArg])

    let exists = 0
    let uidValidity = 0
    let uidNext = 0

    for (const frame of frames) {
      for (const rawLine of frame.lines) {
        const existsMatch = rawLine.match(/^\*\s+(\d+)\s+EXISTS\b/i)
        if (existsMatch) {
          exists = parseInt(existsMatch[1], 10)
        }
        const validityMatch = rawLine.match(/\[UIDVALIDITY\s+(\d+)\]/i)
        if (validityMatch) {
          uidValidity = parseInt(validityMatch[1], 10)
        }
        const uidNextMatch = rawLine.match(/\[UIDNEXT\s+(\d+)\]/i)
        if (uidNextMatch) {
          uidNext = parseInt(uidNextMatch[1], 10)
        }
      }
    }

    return {
      folder: folder || 'INBOX',
      exists,
      uidValidity,
      uidNext
    }
  }

  /** 查找严格大于 `afterUid` 的所有消息 UID（客户端二次过滤避免 RFC 3501 `N:*` 区间回绕） */
  async searchUidsAfter(afterUid: number): Promise<number[]> {
    const startUid = Math.max(1, Math.floor(afterUid) + 1)
    const frames = await this.runCommand(`UID SEARCH UID ${startUid}:*`)
    const uidSet = new Set<number>()

    for (const frame of frames) {
      const match = frame.line.match(/^\*\s+SEARCH(?:\s+(.*))?$/i)
      if (!match || !match[1]) continue
      for (const token of match[1].trim().split(/\s+/)) {
        const uid = parseInt(token, 10)
        if (Number.isFinite(uid) && uid > afterUid) {
          uidSet.add(uid)
        }
      }
    }

    return Array.from(uidSet).sort((a, b) => a - b)
  }

  /** 批量抓取邮件信封头（BODY.PEEK 不会标记已读） */
  async fetchHeaders(uids: number[]): Promise<ParsedEmailHeader[]> {
    if (uids.length === 0) return []
    const results: ParsedEmailHeader[] = []
    const chunkSize = 40

    for (let i = 0; i < uids.length; i += chunkSize) {
      const batch = uids.slice(i, i + chunkSize)
      const uidList = batch.join(',')
      const frames = await this.runCommand(
        `UID FETCH ${uidList} (UID BODY.PEEK[HEADER.FIELDS (MESSAGE-ID SUBJECT FROM DATE CONTENT-TYPE)])`
      )

      for (const frame of frames) {
        if (!/^\*\s+\d+\s+FETCH\b/i.test(frame.line)) continue
        const uidMatch = frame.line.match(/\bUID\s+(\d+)\b/i)
        const uid = uidMatch ? parseInt(uidMatch[1], 10) : 0
        if (!uid || frame.literals.length === 0) continue
        const headerBytes = frame.literals[0]
        results.push(parseEmailHeader(headerBytes, uid))
      }
    }

    return results.sort((a, b) => a.uid - b.uid)
  }

  /** 拉取单封完整 RFC 5322 原始邮件并解析（BODY.PEEK[] 不标记已读） */
  async fetchFullMessage(uid: number): Promise<ParsedEmail | null> {
    const frames = await this.runCommand(`UID FETCH ${uid} (UID BODY.PEEK[])`)
    for (const frame of frames) {
      if (!/^\*\s+\d+\s+FETCH\b/i.test(frame.line)) continue
      const uidMatch = frame.line.match(/\bUID\s+(\d+)\b/i)
      const parsedUid = uidMatch ? parseInt(uidMatch[1], 10) : uid
      if (frame.literals.length === 0) continue
      // 选择包含完整 RFC 822 邮件的最大字面量
      const primaryLiteral = frame.literals.reduce((best, item) =>
        item.length >= best.length ? item : best
      )
      return parseEmail(primaryLiteral, parsedUid)
    }
    return null
  }

  /** 进入 RFC 2177 IDLE 等待推送，收到新邮件、超时换流或中断信号后发送 DONE 退出 */
  async idle(signal: AbortSignal, timeoutMs = 15 * 60 * 1000): Promise<ImapIdleResult> {
    if (signal.aborted) return 'aborted'
    const tag = this.nextTag()
    await this.writeRaw(`${tag} IDLE\r\n`)

    // 等待服务器回应 `+ idling`
    const first = await this.readNextFrame(this.commandTimeoutMs)
    if (!first.line.startsWith('+')) {
      const upper = first.line.toUpperCase()
      if (upper.startsWith(`${tag} BAD`) || upper.startsWith(`${tag} NO`)) {
        throw new Error(`IDLE rejected: ${first.line}`)
      }
      throw new Error(`Unexpected IDLE response: ${first.line}`)
    }

    const pumpAbort = new AbortController()
    let reason: ImapIdleResult = 'timeout'
    let abortListener: (() => void) | null = null
    let timer: ReturnType<typeof setTimeout> | null = null

    try {
      reason = await new Promise<ImapIdleResult>((resolve, reject) => {
        let finished = false
        const finish = (outcome: ImapIdleResult) => {
          if (finished) return
          finished = true
          pumpAbort.abort()
          resolve(outcome)
        }
        const fail = (err: Error) => {
          if (finished) return
          finished = true
          pumpAbort.abort()
          reject(err)
        }

        timer = setTimeout(() => finish('timeout'), timeoutMs)
        abortListener = () => finish('aborted')
        signal.addEventListener('abort', abortListener, { once: true })

        const pump = async () => {
          try {
            while (!finished) {
              const frame = await this.readNextFrame(timeoutMs + 30_000, pumpAbort.signal)
              if (finished) return
              if (/^\*\s+\d+\s+(EXISTS|RECENT)\b/i.test(frame.line)) {
                finish('new_mail')
                return
              }
              if (/^\*\s+BYE\b/i.test(frame.line)) {
                fail(new Error(`Server closed connection during IDLE: ${frame.line}`))
                return
              }
            }
          } catch (err) {
            if (pumpAbort.signal.aborted || finished) return
            fail(err instanceof Error ? err : new Error(String(err)))
          }
        }
        void pump()
      })
    } finally {
      pumpAbort.abort()
      if (timer) clearTimeout(timer)
      if (abortListener) signal.removeEventListener('abort', abortListener)
    }

    // 结束 IDLE，通知服务端发送带 tag 的 OK
    await this.writeRaw('DONE\r\n')
    const deadline = Date.now() + 8_000
    while (Date.now() < deadline) {
      const remaining = Math.max(500, deadline - Date.now())
      const frame = await this.readNextFrame(remaining)
      if (frame.line.startsWith(`${tag} `)) {
        const status = frame.line.slice(tag.length + 1).trim().toUpperCase()
        if (status.startsWith('OK')) return reason
        throw new Error(`IDLE termination failed: ${frame.line}`)
      }
      if (/^\*\s+\d+\s+(EXISTS|RECENT)\b/i.test(frame.line) && reason === 'timeout') {
        reason = 'new_mail'
      }
    }
    throw new Error('Timed out waiting for IDLE DONE confirmation')
  }

  /** 安全退出并销毁套接字 */
  async close(): Promise<void> {
    const sock = this.socket
    if (!sock) return
    try {
      if (!sock.destroyed && sock.writable) {
        const tag = this.nextTag()
        await Promise.race([
          this.writeRaw(`${tag} LOGOUT\r\n`),
          new Promise<void>((r) => setTimeout(r, 800))
        ])
      }
    } catch {
      // 销毁阶段忽略写错误
    } finally {
      this.destroy()
    }
  }

  /** 立即销毁底层 socket 并唤醒所有等待方 */
  destroy(): void {
    const sock = this.socket
    this.socket = null
    if (sock) {
      this.detachSocketListeners(sock)
      // 保留静默 error 监听，避免半关闭期间触发未捕获的 ECONNRESET
      sock.on('error', () => {})
      if (!sock.destroyed) sock.destroy()
    }
    this.failAllWaiters(new Error('IMAP connection closed'))
  }

  private async refreshCapabilities(): Promise<void> {
    const frames = await this.runCommand('CAPABILITY')
    for (const frame of frames) {
      this.parseCapabilitiesFromLine(frame.line)
    }
  }

  private nextTag(): string {
    this.tagSeq += 1
    return `A${String(this.tagSeq).padStart(4, '0')}`
  }

  private async runCommand(commandBody: string): Promise<ParsedFrame[]> {
    const tag = this.nextTag()
    await this.writeRaw(`${tag} ${commandBody}\r\n`)
    return this.collectTaggedFrames(tag)
  }

  private async sendArgsAndCollect(
    tag: string,
    commandName: string,
    args: Array<{ text: string; trailingLiteral?: Buffer }>
  ): Promise<ParsedFrame[]> {
    const hasLiteral = args.some((a) => Boolean(a.trailingLiteral))
    if (!hasLiteral) {
      const full = `${tag} ${commandName} ${args.map((a) => a.text).join(' ')}\r\n`
      await this.writeRaw(full)
      return this.collectTaggedFrames(tag)
    }

    // 分段发送同步 literal，每次发送 `{N}\r\n` 后等待 `+` 续传响应
    await this.writeRaw(`${tag} ${commandName}`)
    for (let i = 0; i < args.length; i++) {
      const arg = args[i]
      if (!arg.trailingLiteral) {
        await this.writeRaw(` ${arg.text}`)
        continue
      }
      await this.writeRaw(` ${arg.text}\r\n`)
      const cont = await this.readNextFrame(this.commandTimeoutMs)
      if (!cont.line.startsWith('+')) {
        throw new Error(`IMAP server rejected literal continuation: ${cont.line}`)
      }
      await this.writeRaw(arg.trailingLiteral)
    }
    await this.writeRaw('\r\n')
    return this.collectTaggedFrames(tag)
  }

  private async collectTaggedFrames(tag: string): Promise<ParsedFrame[]> {
    const collected: ParsedFrame[] = []
    while (true) {
      const frame = await this.readNextFrame(this.commandTimeoutMs)
      this.parseCapabilitiesFromLine(frame.line)
      collected.push(frame)

      if (frame.line.startsWith(`${tag} `)) {
        const rest = frame.line.slice(tag.length + 1).trim()
        const upper = rest.toUpperCase()
        if (upper.startsWith('OK')) return collected
        throw new Error(`IMAP command failed (${tag}): ${rest}`)
      }
      if (/^\*\s+BYE\b/i.test(frame.line)) {
        throw new Error(`IMAP server sent BYE: ${frame.line}`)
      }
    }
  }

  private inspectGreetingAndCaps(frame: ParsedFrame): void {
    this.parseCapabilitiesFromLine(frame.line)
    if (!/^\*\s+(OK|PREAUTH)\b/i.test(frame.line)) {
      throw new Error(`Unexpected IMAP greeting: ${frame.line}`)
    }
  }

  private parseCapabilitiesFromLine(line: string): void {
    const bracketCap = line.match(/\[CAPABILITY\s+([^\]]+)\]/i)
    const starCap = line.match(/^\*\s+CAPABILITY\s+(.+)$/i)
    const capText = bracketCap?.[1] ?? starCap?.[1]
    if (!capText) return
    for (const token of capText.trim().split(/\s+/)) {
      if (token) this.capabilities.add(token.toUpperCase())
    }
  }

  private async writeRaw(data: string | Buffer): Promise<void> {
    const sock = this.socket
    if (!sock || sock.destroyed || !sock.writable) {
      throw this.closedError ?? new Error('IMAP socket is not writable')
    }
    await new Promise<void>((resolve, reject) => {
      sock.write(data, (err) => {
        if (err) reject(err)
        else resolve()
      })
    })
  }

  private readNextFrame(timeoutMs: number, abortSignal?: AbortSignal): Promise<ParsedFrame> {
    if (this.frameQueue.length > 0) {
      const next = this.frameQueue.shift()!
      return Promise.resolve(next)
    }
    if (this.closedError) {
      return Promise.reject(this.closedError)
    }
    if (abortSignal?.aborted) {
      return Promise.reject(new Error('IMAP wait aborted'))
    }
    return new Promise<ParsedFrame>((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer)
        abortSignal?.removeEventListener('abort', onAbort)
      }
      const onAbort = () => {
        const idx = this.frameWaiters.indexOf(waiter)
        if (idx >= 0) this.frameWaiters.splice(idx, 1)
        cleanup()
        reject(new Error('IMAP wait aborted'))
      }
      const timer = setTimeout(() => {
        const idx = this.frameWaiters.indexOf(waiter)
        if (idx >= 0) this.frameWaiters.splice(idx, 1)
        cleanup()
        reject(new Error(`IMAP response timed out after ${timeoutMs}ms`))
      }, timeoutMs)

      const waiter = {
        resolve: (frame: ParsedFrame) => {
          cleanup()
          resolve(frame)
        },
        reject: (err: Error) => {
          cleanup()
          reject(err)
        }
      }
      abortSignal?.addEventListener('abort', onAbort, { once: true })
      this.frameWaiters.push(waiter)
    })
  }

  private readonly onSocketData = (chunk: Buffer) => {
    this.rxBuffer = this.rxBuffer.length === 0 ? chunk : Buffer.concat([this.rxBuffer, chunk])
    this.drainFrames()
  }

  private readonly onSocketError = (err: Error) => {
    this.failAllWaiters(err)
  }

  private readonly onSocketClose = () => {
    this.failAllWaiters(new Error('IMAP connection closed by peer'))
  }

  private attachSocketListeners(sock: net.Socket | tls.TLSSocket): void {
    if (typeof sock.setKeepAlive === 'function') {
      sock.setKeepAlive(true, 60_000)
    }
    sock.on('data', this.onSocketData)
    sock.on('error', this.onSocketError)
    sock.on('close', this.onSocketClose)
  }

  private detachSocketListeners(sock: net.Socket | tls.TLSSocket): void {
    sock.off('data', this.onSocketData)
    sock.off('error', this.onSocketError)
    sock.off('close', this.onSocketClose)
  }

  private failAllWaiters(err: Error): void {
    if (!this.closedError) this.closedError = err
    const waiters = this.frameWaiters.splice(0, this.frameWaiters.length)
    for (const waiter of waiters) {
      waiter.reject(err)
    }
  }

  /** 按字节精确解析 CRLF 文本行及跟随其后的 `{N}` Literal 载荷 */
  private drainFrames(): void {
    while (true) {
      if (this.pendingLiteralBytes > 0) {
        if (this.rxBuffer.length < this.pendingLiteralBytes) return
        const literalCopy = Uint8Array.from(this.rxBuffer.subarray(0, this.pendingLiteralBytes))
        this.rxBuffer = this.rxBuffer.subarray(this.pendingLiteralBytes)
        this.currentLiterals.push(literalCopy)
        this.pendingLiteralBytes = 0
        continue
      }

      const lfIdx = this.rxBuffer.indexOf(0x0a /* '\n' */)
      if (lfIdx < 0) return

      const lineEnd = lfIdx > 0 && this.rxBuffer[lfIdx - 1] === 0x0d ? lfIdx - 1 : lfIdx
      const lineStr = bytesToBinaryString(this.rxBuffer.subarray(0, lineEnd))
      this.rxBuffer = this.rxBuffer.subarray(lfIdx + 1)
      this.currentLineParts.push(lineStr)

      const litMatch = lineStr.match(/\{(\d+)\}$/)
      if (litMatch) {
        this.pendingLiteralBytes = parseInt(litMatch[1], 10)
        continue
      }

      const frame: ParsedFrame = {
        line: this.currentLineParts.join(''),
        lines: this.currentLineParts.slice(),
        literals: this.currentLiterals.slice()
      }
      this.currentLineParts = []
      this.currentLiterals = []

      const waiter = this.frameWaiters.shift()
      if (waiter) {
        waiter.resolve(frame)
      } else {
        this.frameQueue.push(frame)
      }
    }
  }
}
