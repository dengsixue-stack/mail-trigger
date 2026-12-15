/**
 * 零依赖 RFC 5322 / RFC 2047 / RFC 2231 / MIME 邮件解析器
 *
 * 设计要点：
 * - 以原始字节（Uint8Array）切分头部与多段体边界，避免在识别出 part charset 前破坏 GBK/GB18030/Big5 内容。
 * - 使用 RFC 2047 相邻同编码块字节拼接，兼容中文邮箱客户端对多字节字符按长度硬截断的场景。
 */
import type { EmailAttachment, ParsedEmail, ParsedEmailHeader } from './types.ts'

const MAX_MIME_DEPTH = 16
const MAX_ATTACHMENT_COUNT = 16

const BASE64_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

/** 将 Uint8Array 按 1:1 字节码位转为二进制字符串（不经过 UTF-8/Win-1252 重映射） */
export function bytesToBinaryString(bytes: Uint8Array): string {
  const chunks: string[] = []
  const chunkSize = 0x8000
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length))
    chunks.push(String.fromCharCode(...slice))
  }
  return chunks.join('')
}

/** 将二进制字符串还原为原始字节序列（取每个码元低 8 位） */
export function binaryStringToBytes(text: string): Uint8Array {
  const out = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i++) {
    out[i] = text.charCodeAt(i) & 0xff
  }
  return out
}

/** 规范化邮件字符集名称 */
export function normalizeCharset(rawCharset: string | undefined): string {
  const cleaned = (rawCharset ?? '').trim().toLowerCase().replace(/^["']|["']$/g, '')
  if (!cleaned) return 'utf-8'
  switch (cleaned) {
    case 'utf8':
    case 'utf-8':
    case 'us-ascii':
    case 'ascii':
    case 'ansi_x3.4-1968':
      return 'utf-8'
    case 'gb2312':
    case 'gb_2312-80':
    case 'csgb2312':
    case 'gbk':
    case 'x-gbk':
    case 'cp936':
    case 'ms936':
    case 'gb18030':
      return 'gb18030'
    case 'big5':
    case 'big-5':
    case 'csbig5':
      return 'big5'
    case 'latin1':
    case 'iso-8859-1':
    case 'iso8859-1':
      return 'iso-8859-1'
    default:
      return cleaned
  }
}

/** 按指定字符集将字节解码为字符串，不认识的编码自动降级 */
export function decodeBytesWithCharset(bytes: Uint8Array, charset?: string): string {
  const candidates = [normalizeCharset(charset), 'utf-8', 'gb18030', 'iso-8859-1']
  for (const label of candidates) {
    try {
      return new TextDecoder(label, { fatal: false }).decode(bytes)
    } catch {
      // 当前运行时不支持该编码标签，尝试下一个兜底编码
    }
  }
  return bytesToBinaryString(bytes)
}

/** 纯 JS Base64 解码为字节序列 */
export function decodeBase64ToBytes(input: string): Uint8Array {
  const clean = input.replace(/[^A-Za-z0-9+/=]/g, '')
  if (!clean) return new Uint8Array(0)

  const table = new Int16Array(128).fill(-1)
  for (let i = 0; i < BASE64_ALPHABET.length; i++) {
    table[BASE64_ALPHABET.charCodeAt(i)] = i
  }

  const out: number[] = []
  let buffer = 0
  let bits = 0

  for (let i = 0; i < clean.length; i++) {
    const ch = clean.charCodeAt(i)
    if (ch === 61 /* '=' */) break
    const val = ch < 128 ? table[ch] : -1
    if (val < 0) continue
    buffer = (buffer << 6) | val
    bits += 6
    if (bits >= 8) {
      bits -= 8
      out.push((buffer >> bits) & 0xff)
    }
  }
  return new Uint8Array(out)
}

/** 纯 JS Quoted-Printable 解码为字节序列 */
export function decodeQuotedPrintableToBytes(input: string): Uint8Array {
  // 去掉软换行 `=\r\n` 或 `=\n`
  const unfolded = input.replace(/=\r?\n/g, '')
  const out: number[] = []
  for (let i = 0; i < unfolded.length; i++) {
    const code = unfolded.charCodeAt(i)
    if (code === 61 /* '=' */ && i + 2 < unfolded.length) {
      const hex = unfolded.slice(i + 1, i + 3)
      if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
        out.push(parseInt(hex, 16))
        i += 2
        continue
      }
    }
    out.push(code & 0xff)
  }
  return new Uint8Array(out)
}

/** 将多个字节分片合并为单一 Uint8Array */
function concatUint8Arrays(chunks: Uint8Array[]): Uint8Array {
  let total = 0
  for (const chunk of chunks) total += chunk.length
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.length
  }
  return out
}

/**
 * 解码 RFC 2047 编码词（例如 `=?GBK?B?...?=` / `=?UTF-8?Q?...?=`）
 *
 * 相邻编码词之间的空白会被移除，同一字符集的连续分片会先拼合字节再解码，
 * 避免长中文标题被切分在多字节边界时出现乱码。
 */
export function decodeMimeWords(value: string): string {
  if (!value || !value.includes('=?')) return value

  const tokenRe = /=\?([^?]+)\?([BQbq])\?([^?]*)\?=/g
  const parts: string[] = []
  let lastIndex = 0
  let pendingCharset: string | null = null
  let pendingBytes: Uint8Array[] = []
  let sawEncodedWord = false

  const flushPending = () => {
    if (pendingCharset && pendingBytes.length > 0) {
      parts.push(decodeBytesWithCharset(concatUint8Arrays(pendingBytes), pendingCharset))
    }
    pendingCharset = null
    pendingBytes = []
  }

  let match: RegExpExecArray | null
  while ((match = tokenRe.exec(value)) !== null) {
    const between = value.slice(lastIndex, match.index)
    // RFC 2047 §6.2: 两个 encoded-word 之间若仅包含空白符则应折叠忽略
    if (between) {
      if (sawEncodedWord && /^[ \t\r\n]+$/.test(between)) {
        // 忽略连续 encoded-word 之间的纯空白
      } else {
        flushPending()
        parts.push(between)
      }
    }

    const charset = normalizeCharset(match[1])
    const encoding = match[2].toUpperCase()
    const payload = match[3]
    const decodedBytes =
      encoding === 'B'
        ? decodeBase64ToBytes(payload)
        : decodeQuotedPrintableToBytes(payload.replace(/_/g, ' '))

    if (pendingCharset && pendingCharset === charset) {
      pendingBytes.push(decodedBytes)
    } else {
      flushPending()
      pendingCharset = charset
      pendingBytes = [decodedBytes]
    }

    sawEncodedWord = true
    lastIndex = tokenRe.lastIndex
  }

  flushPending()
  if (lastIndex < value.length) {
    parts.push(value.slice(lastIndex))
  }
  return parts.join('')
}

/** 折叠并解析头部块为小写键映射 */
export function parseHeaderBlock(rawHeaderText: string): Record<string, string> {
  const normalized = rawHeaderText.replace(/\r\n/g, '\n')
  const unfoldedLines: string[] = []

  for (const line of normalized.split('\n')) {
    if (!line) continue
    if (/^[ \t]/.test(line) && unfoldedLines.length > 0) {
      unfoldedLines[unfoldedLines.length - 1] += ' ' + line.trim()
    } else {
      unfoldedLines.push(line)
    }
  }

  const headers: Record<string, string> = {}
  for (const line of unfoldedLines) {
    const colon = line.indexOf(':')
    if (colon <= 0) continue
    const key = line.slice(0, colon).trim().toLowerCase()
    const val = line.slice(colon + 1).trim()
    if (!key) continue
    headers[key] = headers[key] ? `${headers[key]}, ${val}` : val
  }
  return headers
}

/** 解析 `Content-Type` / `Content-Disposition` 及其分号参数（含 RFC 2231 百分号解码） */
export function parseHeaderParams(headerValue: string | undefined): {
  value: string
  params: Record<string, string>
} {
  if (!headerValue) return { value: '', params: {} }

  const segments: string[] = []
  let current = ''
  let inQuotes = false
  let escaped = false

  for (let i = 0; i < headerValue.length; i++) {
    const ch = headerValue[i]
    if (escaped) {
      current += ch
      escaped = false
      continue
    }
    if (ch === '\\' && inQuotes) {
      escaped = true
      continue
    }
    if (ch === '"') {
      inQuotes = !inQuotes
      current += ch
      continue
    }
    if (ch === ';' && !inQuotes) {
      segments.push(current.trim())
      current = ''
      continue
    }
    current += ch
  }
  if (current.trim()) segments.push(current.trim())

  const mainValue = (segments[0] ?? '').toLowerCase()
  const plainParams: Record<string, string> = {}
  const extSingles: Record<string, string> = {}
  const extContinuations = new Map<
    string,
    Array<{ index: number; encoded: boolean; raw: string }>
  >()

  for (let i = 1; i < segments.length; i++) {
    const seg = segments[i]
    const eq = seg.indexOf('=')
    if (eq <= 0) continue
    const rawKey = seg.slice(0, eq).trim().toLowerCase()
    let rawVal = seg.slice(eq + 1).trim()
    if (rawVal.startsWith('"') && rawVal.endsWith('"') && rawVal.length >= 2) {
      rawVal = rawVal.slice(1, -1)
    }

    // 处理 RFC 2231 分段续接参数（如 filename*0*=utf-8''...; filename*1*=...）
    const contMatch = rawKey.match(/^([^*]+)\*(\d+)(\*?)$/)
    if (contMatch) {
      const baseKey = contMatch[1]
      const index = parseInt(contMatch[2], 10)
      const encoded = contMatch[3] === '*'
      const list = extContinuations.get(baseKey) ?? []
      list.push({ index, encoded, raw: rawVal })
      extContinuations.set(baseKey, list)
      continue
    }

    // 处理单段 RFC 2231 扩展参数（例如 filename*=utf-8''%E6%B5%8B%E8%AF%95.txt），覆盖同名普通参数
    if (rawKey.endsWith('*')) {
      const baseKey = rawKey.slice(0, -1)
      const firstQuote = rawVal.indexOf("'")
      const secondQuote = firstQuote >= 0 ? rawVal.indexOf("'", firstQuote + 1) : -1
      const charset = firstQuote >= 0 ? rawVal.slice(0, firstQuote) : 'utf-8'
      const encoded = secondQuote >= 0 ? rawVal.slice(secondQuote + 1) : rawVal
      extSingles[baseKey] = decodePercentBytes(encoded, charset)
      continue
    }

    plainParams[rawKey] = decodeMimeWords(rawVal)
  }

  const params: Record<string, string> = { ...plainParams }

  for (const [baseKey, items] of extContinuations.entries()) {
    items.sort((a, b) => a.index - b.index)
    let charset = 'utf-8'
    const byteChunks: Uint8Array[] = []
    for (let i = 0; i < items.length; i++) {
      const item = items[i]
      if (item.encoded) {
        let payload = item.raw
        if (i === 0) {
          const firstQuote = payload.indexOf("'")
          const secondQuote = firstQuote >= 0 ? payload.indexOf("'", firstQuote + 1) : -1
          if (firstQuote >= 0) charset = payload.slice(0, firstQuote) || 'utf-8'
          if (secondQuote >= 0) payload = payload.slice(secondQuote + 1)
        }
        byteChunks.push(percentToBytes(payload))
      } else {
        byteChunks.push(binaryStringToBytes(decodeMimeWords(item.raw)))
      }
    }
    params[baseKey] = decodeBytesWithCharset(concatUint8Arrays(byteChunks), charset)
  }

  Object.assign(params, extSingles)
  return { value: mainValue, params }
}

function percentToBytes(text: string): Uint8Array {
  const bytes: number[] = []
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '%' && i + 2 < text.length && /^[0-9A-Fa-f]{2}$/.test(text.slice(i + 1, i + 3))) {
      bytes.push(parseInt(text.slice(i + 1, i + 3), 16))
      i += 2
    } else {
      bytes.push(text.charCodeAt(i) & 0xff)
    }
  }
  return new Uint8Array(bytes)
}

function decodePercentBytes(text: string, charset?: string): string {
  return decodeBytesWithCharset(percentToBytes(text), charset)
}

/** 解析单个 `From` 地址头为 `{ name, address }` */
export function parseAddressHeader(rawFrom: string | undefined): {
  name: string
  address: string
} {
  if (!rawFrom) return { name: '', address: '' }
  const decoded = decodeMimeWords(rawFrom).trim()
  const angleMatch = decoded.match(/^(.*?)<([^<>@\s]+@[^<>@\s]+)>(.*)$/)
  if (angleMatch) {
    const rawName = (angleMatch[1] || angleMatch[3] || '')
      .trim()
      .replace(/^["']|["']$/g, '')
      .trim()
    return {
      name: rawName,
      address: angleMatch[2].trim().toLowerCase()
    }
  }
  const bareMatch = decoded.match(/([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/)
  if (bareMatch) {
    return {
      name: '',
      address: bareMatch[1].trim().toLowerCase()
    }
  }
  return { name: decoded, address: '' }
}

/** 安全净化附件文件名，移除路径分隔符与目录穿越 */
export function sanitizeFilename(rawName: string | undefined, fallback = 'attachment.bin'): string {
  const decoded = decodeMimeWords(rawName ?? '').trim()
  const base = decoded.split(/[\\/]/).pop() ?? ''
  const cleaned = base
    .replace(/[\x00-\x1f\x7f<>:"|?*]/g, '_')
    .replace(/^\.+$/, '')
    .trim()
  if (!cleaned) return fallback
  return cleaned.slice(0, 120)
}

/** 将 HTML 邮件正文转换为可读纯文本 */
export function htmlToPlainText(html: string): string {
  if (!html) return ''
  let text = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<head[\s\S]*?<\/head>/gi, ' ')
    .replace(/<(br|hr)\b[^>]*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6]|blockquote|section|article)>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '- ')
    .replace(/<[^>]+>/g, '')

  text = text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      const code = parseInt(hex, 16)
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : ''
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = parseInt(dec, 10)
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : ''
    })

  return text
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** 从原始字节文本中拆出头与正文 */
function splitHeaderAndBody(binaryText: string): { headerText: string; bodyText: string } {
  const crlf = binaryText.indexOf('\r\n\r\n')
  const lf = binaryText.indexOf('\n\n')
  if (crlf >= 0 && (lf < 0 || crlf < lf)) {
    return {
      headerText: binaryText.slice(0, crlf),
      bodyText: binaryText.slice(crlf + 4)
    }
  }
  if (lf >= 0) {
    return {
      headerText: binaryText.slice(0, lf),
      bodyText: binaryText.slice(lf + 2)
    }
  }
  return { headerText: binaryText, bodyText: '' }
}

/** 仅解析邮件信封头部，适合先筛选再决定是否拉取完整正文 */
export function parseEmailHeader(rawHeader: Uint8Array | string, uid: number): ParsedEmailHeader {
  const rawBinary = typeof rawHeader === 'string' ? rawHeader : bytesToBinaryString(rawHeader)
  const { headerText } = splitHeaderAndBody(rawBinary.includes('\r\n\r\n') || rawBinary.includes('\n\n') ? rawBinary : rawBinary + '\r\n\r\n')
  const rawHeaders = parseHeaderBlock(headerText)

  // 对常见展示头应用 RFC 2047 解码；若头行含有未声明的 8 位非 ASCII 字节，以 UTF-8/GB18030 解码兜底
  const ensureDecodedHeader = (raw: string | undefined): string => {
    if (!raw) return ''
    const hasHighBytes = /[\x80-\xff]/.test(raw) && typeof rawHeader !== 'string'
    const base = hasHighBytes ? decodeBytesWithCharset(binaryStringToBytes(raw), 'utf-8') : raw
    return decodeMimeWords(base).trim()
  }

  const subject = ensureDecodedHeader(rawHeaders['subject'])
  const fromRaw = ensureDecodedHeader(rawHeaders['from'])
  const from = parseAddressHeader(fromRaw)
  const messageId = (rawHeaders['message-id'] ?? '').trim()
  const date = (rawHeaders['date'] ?? '').trim()

  return {
    uid,
    messageId,
    subject,
    fromName: from.name,
    fromAddress: from.address,
    date,
    rawHeaders
  }
}

/** 解码传输编码，返回原始内容字节 */
function decodeTransferEncoding(bodyBinary: string, encodingRaw: string | undefined): Uint8Array {
  const encoding = (encodingRaw ?? '').trim().toLowerCase()
  if (encoding === 'base64') {
    return decodeBase64ToBytes(bodyBinary)
  }
  if (encoding === 'quoted-printable') {
    return decodeQuotedPrintableToBytes(bodyBinary)
  }
  return binaryStringToBytes(bodyBinary)
}

/** 按 MIME boundary 拆分多段子体 */
function splitMultipartParts(bodyBinary: string, boundary: string): string[] {
  const normalized = bodyBinary.replace(/\r\n/g, '\n')
  const delimiter = `--${boundary}`
  const lines = normalized.split('\n')
  const parts: string[] = []
  let current: string[] | null = null

  for (const line of lines) {
    const trimmedRight = line.replace(/\r$/, '')
    if (trimmedRight === `${delimiter}--`) {
      if (current !== null) parts.push(current.join('\n'))
      break
    }
    if (trimmedRight === delimiter) {
      if (current !== null) parts.push(current.join('\n'))
      current = []
      continue
    }
    if (current !== null) {
      current.push(line)
    }
  }
  return parts
}

/** 解析完整 RFC 5322 / MIME 邮件，提取文本正文、HTML 正文与附件 */
export function parseEmail(raw: Uint8Array | string, uid: number): ParsedEmail {
  const rawBinary = typeof raw === 'string' ? raw : bytesToBinaryString(raw)
  const headerInfo = parseEmailHeader(raw, uid)

  const textParts: string[] = []
  const htmlParts: string[] = []
  const attachments: EmailAttachment[] = []

  const walk = (partBinary: string, depth: number): void => {
    if (depth > MAX_MIME_DEPTH) return
    const { headerText, bodyText } = splitHeaderAndBody(partBinary)
    const headers = parseHeaderBlock(headerText)
    const ct = parseHeaderParams(headers['content-type'] ?? 'text/plain; charset=utf-8')
    const cd = parseHeaderParams(headers['content-disposition'])
    const mimeType = ct.value || 'text/plain'

    if (mimeType.startsWith('multipart/') && ct.params['boundary']) {
      const subParts = splitMultipartParts(bodyText, ct.params['boundary'])
      for (const sub of subParts) {
        walk(sub, depth + 1)
      }
      return
    }

    const bytes = decodeTransferEncoding(bodyText, headers['content-transfer-encoding'])
    const isAttachmentDisposition =
      cd.value === 'attachment' || Boolean(cd.params['filename']) || Boolean(ct.params['name'])

    if (
      isAttachmentDisposition &&
      mimeType !== 'text/plain' &&
      mimeType !== 'text/html'
    ) {
      if (attachments.length < MAX_ATTACHMENT_COUNT) {
        attachments.push({
          filename: sanitizeFilename(
            cd.params['filename'] ?? ct.params['name'],
            `attachment-${attachments.length + 1}.bin`
          ),
          contentType: mimeType,
          size: bytes.length,
          content: bytes
        })
      }
      return
    }

    if (cd.value === 'attachment') {
      if (attachments.length < MAX_ATTACHMENT_COUNT) {
        attachments.push({
          filename: sanitizeFilename(
            cd.params['filename'] ?? ct.params['name'],
            `attachment-${attachments.length + 1}.txt`
          ),
          contentType: mimeType,
          size: bytes.length,
          content: bytes
        })
      }
      return
    }

    const decodedText = decodeBytesWithCharset(bytes, ct.params['charset'])
    if (mimeType === 'text/html') {
      htmlParts.push(decodedText)
    } else if (mimeType.startsWith('text/')) {
      textParts.push(decodedText)
    } else if (attachments.length < MAX_ATTACHMENT_COUNT) {
      attachments.push({
        filename: sanitizeFilename(
          cd.params['filename'] ?? ct.params['name'],
          `attachment-${attachments.length + 1}.bin`
        ),
        contentType: mimeType,
        size: bytes.length,
        content: bytes
      })
    }
  }

  walk(rawBinary, 0)

  const rawTextBody = textParts.join('\n\n').replace(/\r\n/g, '\n').trim()
  const htmlBody = htmlParts.join('\n\n').trim()
  const textBody = rawTextBody || (htmlBody ? htmlToPlainText(htmlBody) : '')

  return {
    ...headerInfo,
    textBody,
    htmlBody,
    attachments
  }
}
