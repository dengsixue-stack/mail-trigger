import { assert, test } from 'orca/testing'
import {
  decodeMimeWords,
  parseAddressHeader,
  parseEmail,
  parseEmailHeader,
  sanitizeFilename
} from './mime.ts'

test('decodes RFC 2047 UTF-8 and GBK/GB18030 Chinese encoded headers', () => {
  // UTF-8 Base64: "生产崩溃告警"
  const utf8Subj = `=?UTF-8?B?${Buffer.from('生产崩溃告警', 'utf8').toString('base64')}?= [ISSUE-402]`
  assert.equal(decodeMimeWords(utf8Subj), '生产崩溃告警 [ISSUE-402]')

  // GBK Base64 encoded-words separated by folded whitespace: "中文邮件"
  const gbkBytes = Buffer.from([0xd6, 0xd0, 0xce, 0xc4, 0xd3, 0xca, 0xbc, 0xfe])
  const part1 = gbkBytes.subarray(0, 3).toString('base64')
  const part2 = gbkBytes.subarray(3).toString('base64')
  const foldedGbk = `=?GBK?B?${part1}?=\r\n =?GB2312?B?${part2}?=`
  assert.equal(decodeMimeWords(foldedGbk), '中文邮件')

  // Quoted-Printable UTF-8 with underscore space
  const qpSubj = '=?UTF-8?Q?Bug_Report:_=E6=B5=8B=E8=AF=95?='
  assert.equal(decodeMimeWords(qpSubj), 'Bug Report: 测试')
})

test('parses From address with RFC 2047 display name and bare address', () => {
  const from1 = parseAddressHeader(
    `=?UTF-8?B?${Buffer.from('运维告警', 'utf8').toString('base64')}?= <Ops-Alert@Company.COM>`
  )
  assert.equal(from1.address, 'ops-alert@company.com')
  assert.equal(from1.name, '运维告警')

  const from2 = parseAddressHeader('plain-bot@example.org')
  assert.equal(from2.address, 'plain-bot@example.org')
  assert.equal(from2.name, '')
})

test('parses raw GBK header & quoted-printable UTF-8 MIME multipart email with attachments', () => {
  const boundary = '----=_Part_MailTrigger_999'
  const attachmentText = 'Trace line 1\nError at checkout.ts:42\n'
  const raw = [
    'Message-ID: <abc-123@alerts.example.com>',
    'From: "Alert Bot" <alerts@example.com>',
    `Subject: =?UTF-8?B?${Buffer.from('支付失败', 'utf8').toString('base64')}?= ISSUE-402`,
    'Date: Mon, 15 Dec 2026 10:00:00 +0800',
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: multipart/alternative; boundary="alt_part_1"',
    '',
    '--alt_part_1',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: quoted-printable',
    '',
    '=E6=B5=8B=E8=AF=95=E5=86=85=E5=AE=B9=EF=BC=9A=E6=94=AF=E4=BB=98=E8=B6=85=\r\n=E6=97=B6',
    '--alt_part_1',
    'Content-Type: text/html; charset=utf-8',
    '',
    '<p>HTML fallback ignored when plain text exists</p>',
    '--alt_part_1--',
    `--${boundary}`,
    'Content-Type: text/plain; charset=utf-8',
    "Content-Disposition: attachment; filename*=utf-8''%E6%97%A5%E5%BF%97.txt",
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(attachmentText, 'utf8').toString('base64'),
    `--${boundary}--`
  ].join('\r\n')

  const header = parseEmailHeader(raw, 42)
  assert.equal(header.uid, 42)
  assert.equal(header.messageId, '<abc-123@alerts.example.com>')
  assert.equal(header.fromAddress, 'alerts@example.com')
  assert.equal(header.subject, '支付失败 ISSUE-402')

  const parsed = parseEmail(Buffer.from(raw, 'utf8'), 42)
  assert.equal(parsed.textBody, '测试内容：支付超时')
  assert.equal(parsed.attachments.length, 1)
  assert.equal(parsed.attachments[0].filename, '日志.txt')
  assert.equal(Buffer.from(parsed.attachments[0].content).toString('utf8'), attachmentText)
})

test('falls back to HTML-to-text cleanly and strips unsafe attachment paths', () => {
  const htmlOnly = [
    'From: support@vendor.io',
    'Subject: Service Notice',
    'Content-Type: text/html; charset=utf-8',
    '',
    '<html><head><style>.x{color:red}</style></head><body><script>alert(1)</script><div>Hello &amp; Welcome</div><p>Line &lt;2&gt;</p></body></html>'
  ].join('\r\n')

  const email = parseEmail(htmlOnly, 88)
  assert.equal(email.textBody, 'Hello & Welcome\nLine <2>')
  assert.equal(sanitizeFilename('../../../../etc/passwd'), 'passwd')
  assert.equal(sanitizeFilename('..\\..\\secret\\key?.pem'), 'key_.pem')
})

test('does not duplicate filename when both filename and RFC 2231 filename* exist, and joins continuations', () => {
  const boundary = 'bnd_rfc2231'
  const raw = [
    'From: ops@example.com',
    'Subject: Attachments',
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=utf-8',
    '',
    'see files',
    `--${boundary}`,
    'Content-Type: text/plain; charset=utf-8',
    `Content-Disposition: attachment; filename="=?UTF-8?B?${Buffer.from('测试日志-e2e.txt', 'utf8').toString('base64')}?="; filename*=utf-8''%E6%B5%8B%E8%AF%95%E6%97%A5%E5%BF%97-e2e.txt`,
    '',
    'ok',
    `--${boundary}`,
    'Content-Type: text/plain; charset=utf-8',
    "Content-Disposition: attachment; filename*0*=utf-8''%E6%B5; filename*1*=%8B%E8%AF%95.txt",
    '',
    'ok2',
    `--${boundary}--`
  ].join('\r\n')

  const parsed = parseEmail(raw, 91)
  assert.equal(parsed.attachments.length, 2)
  assert.equal(parsed.attachments[0].filename, '测试日志-e2e.txt')
  assert.equal(parsed.attachments[1].filename, '测试.txt')
})
