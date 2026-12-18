// updates：更新源请求的 Key / 语言、更新说明文本，以及几处上游转换在固定源码上只命中一次。
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import {
  keyFromCredentials, mayCarryKey, readTokensApiKey, releaseNotesText, setTokensCoworkFeedLocale, tokensCoworkFeedHeaders,
} from './assets/tokenscowork-feed.ts'
import { coordinatorNotes, mainNotes, packagedUpdaterLogger, providerIdentity, stateNotes, unsignedWindowsFeed } from './overlays.mjs'

const harness = resolve(import.meta.dirname, '../../../deepseek-harness')
const pinned = path => resolve(harness, path)
const checkedOut = existsSync(pinned('apps/desktop/src/main.ts'))

test('reads refs.TOKENSAPI_API_KEY in plain, single- and double-quoted form, and nothing else', () => {
  assert.equal(keyFromCredentials('version: 1\nrefs:\n  TOKENSAPI_API_KEY: sk-plain-123456\n'), 'sk-plain-123456')
  assert.equal(keyFromCredentials("version: 1\nrefs:\n  OTHER: x\n  TOKENSAPI_API_KEY: 'sk-single-123456'\n"), 'sk-single-123456')
  assert.equal(keyFromCredentials('refs:\n  TOKENSAPI_API_KEY: "sk-double-123456"\r\nrecords: {}\n'), 'sk-double-123456')
  // records 里同名字段、缩进不对、值为空或含空白都不算。
  assert.equal(keyFromCredentials('records:\n  TOKENSAPI_API_KEY: sk-wrong-section\n'), undefined)
  assert.equal(keyFromCredentials('refs:\n    TOKENSAPI_API_KEY: sk-nested-123456\n'), undefined)
  assert.equal(keyFromCredentials('refs:\n  TOKENSAPI_API_KEY: ""\n'), undefined)
  assert.equal(keyFromCredentials('refs:\n  TOKENSAPI_API_KEY: "sk with space"\n'), undefined)
  assert.equal(keyFromCredentials(''), undefined)
})

test('the Key comes from DSH_HOME credentials first, then TOKENSAPI_API_KEY, else nothing', () => {
  const home = mkdtempSync(join(tmpdir(), 'tcw-feed-'))
  try {
    assert.equal(readTokensApiKey({ DSH_HOME: home }), undefined)
    assert.equal(readTokensApiKey({ DSH_HOME: home, TOKENSAPI_API_KEY: 'sk-env-123456' }), 'sk-env-123456')
    writeFileSync(join(home, '.credentials.yaml'), 'version: 1\nrefs:\n  TOKENSAPI_API_KEY: sk-file-123456\n')
    assert.equal(readTokensApiKey({ DSH_HOME: home, TOKENSAPI_API_KEY: 'sk-env-123456' }), 'sk-file-123456')
    assert.equal(readTokensApiKey({}), undefined)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('feed headers: locale when known; the Key only over https or to this machine', () => {
  const key = () => 'sk-test-123456'
  setTokensCoworkFeedLocale(() => 'zh-CN')
  try {
    assert.deepEqual(tokensCoworkFeedHeaders(new URL('https://market.tokensapi.ai/dsh-desk/feeds/win-x64/stable.yml'), key),
      { 'x-client-locale': 'zh-CN', authorization: 'Bearer sk-test-123456' })
    assert.deepEqual(tokensCoworkFeedHeaders(new URL('http://127.0.0.1:9/dsh-desk/feeds/win-x64/stable.yml'), key),
      { 'x-client-locale': 'zh-CN', authorization: 'Bearer sk-test-123456' })
    assert.deepEqual(tokensCoworkFeedHeaders(new URL('http://download.example.com/stable.yml'), key), { 'x-client-locale': 'zh-CN' })
    setTokensCoworkFeedLocale(() => 'not a locale\r\nx: y')
    assert.deepEqual(tokensCoworkFeedHeaders(new URL('https://a.example/stable.yml'), () => undefined), {})
  } finally {
    setTokensCoworkFeedLocale(() => undefined)
  }
  assert.equal(mayCarryKey(new URL('http://localhost:1/x')), true)
  assert.equal(mayCarryKey(new URL('file:///x')), false)
})

test('release notes become dialog text: Markdown and HTML markers dropped, bullets kept, length capped', () => {
  assert.equal(releaseNotesText('本次更新摘要。\n\n### ✨ 新功能\n\n- **增量更新**：只下载变化的部分。\n- 见 [说明](https://x.example)\n'),
    '本次更新摘要。\n\n✨ 新功能\n\n• 增量更新：只下载变化的部分。\n• 见 说明')
  assert.equal(releaseNotesText('<h3>Fixes</h3><ul><li>One &amp; two</li></ul>'), 'Fixes\n- One & two'.replace('- ', '• '))
  assert.equal(releaseNotesText([{ version: '0.8.1', note: '- a' }, { version: '0.8.0', note: null }]), '• a')
  assert.equal(releaseNotesText(''), undefined)
  assert.equal(releaseNotesText(undefined), undefined)
  assert.equal(releaseNotesText('x'.repeat(5000)).length, 4000)
})

test('provider: feed headers on the YAML request and single-range downloads', { skip: !checkedOut && 'deepseek-harness 子模块未检出' }, () => {
  const out = providerIdentity(readFileSync(pinned('apps/desktop/src/updates/electron-updater/provider.ts'), 'utf8'))
  assert.match(out, /\.\.\.feedHeaders, \.\.\.tokensCoworkFeedHeaders\(url\) \}/u)
  assert.match(out, /isUseMultipleRangeRequest: false/u)
  assert.doesNotMatch(out, /requestHeaders/u)
})

test('release notes reach the state and the update dialog', { skip: !checkedOut && 'deepseek-harness 子模块未检出' }, () => {
  assert.match(stateNotes(readFileSync(pinned('apps/desktop/src/ipc.ts'), 'utf8')), /readonly releaseNotes\?: string/u)
  assert.match(coordinatorNotes(readFileSync(pinned('apps/desktop/src/update-coordinator.ts'), 'utf8')), /releaseNotesText\(result\.updateInfo\.releaseNotes\)/u)
  const main = mainNotes(readFileSync(pinned('apps/desktop/src/main.ts'), 'utf8'))
  assert.match(main, /setTokensCoworkFeedLocale\(\(\) => currentDesktopLocale\(\)\.id\)/u)
  assert.match(main, /if \(manual \|\| releaseNotes !== undefined\)/u)
})

test('unsigned Windows builds keep the update feed; unsigned macOS builds still have none', { skip: !checkedOut && 'deepseek-harness 子模块未检出' }, () => {
  const out = unsignedWindowsFeed(readFileSync(pinned('apps/desktop/scripts/electron-builder-config.mjs'), 'utf8'))
  assert.match(out, /const update = unsigned && !packagesWindows \? undefined/u)
})

test('packaged updater detaches the default console before transport setup', { skip: !checkedOut }, () => {
  const original = readFileSync(pinned('apps/desktop/src/update-coordinator.ts'), 'utf8')
  const out = packagedUpdaterLogger(original)
  const guard = 'if (app.isPackaged && updater.logger === console) updater.logger = null'
  assert.equal(out.split(guard).length, 2)
  assert.ok(out.indexOf('if (updater === autoUpdater) {') < out.indexOf(guard))
  assert.ok(out.indexOf(guard) < out.indexOf('installDesktopUpdateProvider(updater,'))
  assert.ok(out.includes('await this.updater.checkForUpdates()'))
  assert.ok(out.includes("this.updater.on('error', this.onError)"))
})
