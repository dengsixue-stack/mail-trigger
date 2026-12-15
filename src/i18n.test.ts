/**
 * 多语言工具与规则本地化诊断单元测试
 */
import { assert, test } from 'orca/testing'
import {
  LOCALE_NATIVE_OPTIONS,
  LOCALE_SHORT_OPTIONS,
  MESSAGES,
  SUPPORTED_UI_LOCALES,
  normalizeLocalePref,
  resolveLocale,
  tr,
  type UiLocale
} from './i18n.ts'
import { matchEmailToRule } from './rules.ts'
import type { TriggerRule } from './types.ts'

/** 提取模板字符串中的 `{var}` 占位符名称集合 */
function extractPlaceholders(template: string): string[] {
  const names = new Set<string>()
  const re = /(?<!\{)\{([a-zA-Z0-9_]+)\}(?!\})/g
  let match: RegExpExecArray | null
  while ((match = re.exec(template)) !== null) {
    names.add(match[1])
  }
  return [...names].sort()
}

const sampleRule: TriggerRule = {
  id: 'rule-i18n',
  name: 'i18n Alerts',
  enabled: true,
  projectId: 'proj-1',
  projectName: 'sample-app',
  hostId: 'local',
  baseBranch: 'main',
  agent: 'codex',
  executionMode: 'plan-first',
  openWorkspace: false,
  allowedSenders: ['alerts@acme.dev'],
  subjectKeywords: ['[Prod]'],
  bodyKeywords: ['checkout'],
  dedupRegex: 'ISSUE-(\\d+)',
  promptTemplate: ''
}

test('resolves explicit, BCP-47 host, and legacy Chinese locales across all 8 languages', () => {
  assert.equal(SUPPORTED_UI_LOCALES.length, 8)
  assert.equal(LOCALE_SHORT_OPTIONS.length, 9) // auto + 8 languages
  assert.equal(LOCALE_NATIVE_OPTIONS.length, 8)

  const explicitCases: Array<[UiLocale, string]> = [
    ['zh-CN', 'en-US'],
    ['zh-TW', 'en-US'],
    ['en', 'zh-CN'],
    ['ja', 'zh-CN'],
    ['ko', 'en-US'],
    ['de', 'en-US'],
    ['fr', 'en-US'],
    ['es', 'en-US']
  ]
  for (const [pref, hostLocale] of explicitCases) {
    assert.equal(resolveLocale(pref, hostLocale), pref)
  }

  // 兼容旧版偏好值 'zh'
  assert.equal(normalizeLocalePref('zh'), 'zh-CN')
  assert.equal(resolveLocale('zh', 'en-US'), 'zh-CN')

  // 'auto' 自动跟随宿主的 BCP-47 语言标签
  assert.equal(resolveLocale('auto', 'zh-CN'), 'zh-CN')
  assert.equal(resolveLocale('auto', 'zh-Hans-CN'), 'zh-CN')
  assert.equal(resolveLocale('auto', 'zh-TW'), 'zh-TW')
  assert.equal(resolveLocale('auto', 'zh-HK'), 'zh-TW')
  assert.equal(resolveLocale('auto', 'zh-Hant-TW'), 'zh-TW')
  assert.equal(resolveLocale('auto', 'ja-JP'), 'ja')
  assert.equal(resolveLocale('auto', 'ko-KR'), 'ko')
  assert.equal(resolveLocale('auto', 'de-DE'), 'de')
  assert.equal(resolveLocale('auto', 'fr-CA'), 'fr')
  assert.equal(resolveLocale('auto', 'es-419'), 'es')
  assert.equal(resolveLocale('auto', 'en-US'), 'en')
  assert.equal(resolveLocale('auto', 'pt-BR'), 'en')
})

test('keeps all 8 translation catalogs complete with matching placeholders', () => {
  const baseCatalog = MESSAGES.en
  const baseKeys = Object.keys(baseCatalog).sort()
  assert.ok(baseKeys.length > 50)

  for (const locale of SUPPORTED_UI_LOCALES) {
    const catalog = MESSAGES[locale] as Record<string, string>
    assert.deepEqual(Object.keys(catalog).sort(), baseKeys, `Key mismatch for ${locale}`)

    for (const key of baseKeys) {
      const value = catalog[key]
      assert.equal(typeof value, 'string', `${locale}.${key} must be string`)
      assert.ok(value.trim().length > 0, `${locale}.${key} must not be empty`)
      assert.deepEqual(
        extractPlaceholders(value),
        extractPlaceholders(baseCatalog[key as keyof typeof baseCatalog]),
        `Placeholder mismatch at ${locale}.${key}`
      )
    }

    const interpolated = tr(locale, 'reasonMatchedRule', {
      name: 'Prod Alerts'
    })
    assert.ok(interpolated.includes('Prod Alerts'))
    assert.equal(extractPlaceholders(interpolated).length, 0)
  }
})

test('localizes rule dry-run reasons across ja, ko, de, fr, es, and zh-TW', () => {
  const matchingEmail = {
    uid: 101,
    messageId: '<101@acme.dev>',
    subject: '[Prod] Checkout timeout ISSUE-12',
    fromName: 'Alerts',
    fromAddress: 'alerts@acme.dev',
    date: 'Mon, 15 Dec 2026 12:00:00 +0800',
    rawHeaders: {},
    textBody: 'Failure in checkout pipeline',
    htmlBody: '',
    attachments: []
  }
  const wrongSenderEmail = {
    ...matchingEmail,
    fromAddress: 'stranger@other.dev'
  }

  const targetLocales: UiLocale[] = ['zh-TW', 'ja', 'ko', 'de', 'fr', 'es']
  for (const loc of targetLocales) {
    const matched = matchEmailToRule(matchingEmail, sampleRule, loc)
    assert.equal(matched.matched, true)
    assert.equal(matched.reason, tr(loc, 'reasonMatchedRule', { name: sampleRule.name }))
    assert.ok(matched.reason.includes(sampleRule.name))

    const rejected = matchEmailToRule(wrongSenderEmail, sampleRule, loc)
    assert.equal(rejected.matched, false)
    assert.equal(
      rejected.reason,
      tr(loc, 'reasonSenderNotAllowed', { sender: 'stranger@other.dev' })
    )
    assert.ok(rejected.reason.includes('stranger@other.dev'))

    const disabled = matchEmailToRule(matchingEmail, { ...sampleRule, enabled: false }, loc)
    assert.equal(disabled.matched, false)
    assert.equal(disabled.reason, tr(loc, 'reasonRuleDisabled'))
  }
})
