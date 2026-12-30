import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { harnessDir, readProduct } from '../../pipeline/paths.mjs'
import { installPolicy } from '../market/install-policy.mjs'
import runtime from '../runtime/overlays.mjs'
import { localFeatures } from './local-features.mjs'

const product = readProduct()
const read = file => readFileSync(resolve(harnessDir(), file), 'utf8').replaceAll('\r\n', '\n')
const patch = readFileSync(new URL('./desktop-product.cordis.patch.yml', import.meta.url), 'utf8')
const transform = overlay => overlay.apply(Object.fromEntries(Object.entries(overlay.files)
  .map(([name, path]) => [name, read(path)])), { product })
const feature = id => transform(localFeatures.find(o => o.id === id))

test('automatic auxiliary tasks follow the selected model without probing either official route', () => {
  assert.match(patch, /^- id: auxiliary-model\r?\n  config:\r?\n    candidates: \[\]$/mu)
  for (const route of ['llm-deepseek', 'llm-deepseek-account', 'session-log-deepseek', 'product-analytics']) {
    assert.ok(patch.replaceAll('\r\n', '\n').includes('- id: ' + route + '\n  disabled: true'))
  }
  const upstream = read('packages/llm/auxiliary-model/src/index.ts')
  assert.match(upstream, /for \(const \{ provider, model \} of this\.config\.candidates\)[\s\S]+const route = typeof fallback/u)
})

test('all five presets use the native summary budget', () => {
  assert.ok(!runtime.some(o => o.id === 'runtime.preset-compaction-limit'))
  assert.doesNotMatch(patch, /- id: compaction-basic/u)
  const manifest = JSON.parse(read('packages/bundle/web-app/package.json'))
  const names = manifest.dsh.bundle.patch.filter(p => p.includes('presets/'))
  assert.equal(names.length, 5)
  for (const name of names) {
    const text = read('packages/bundle/web-app/' + name)
    assert.match(text, /name: '@deepseek-ai\/dsh-compaction-basic'/u, name)
    assert.doesNotMatch(text, /name: '@deepseek-ai\/dsh-compaction-basic'\s+config:\s+maxTokens:/u, name)
  }
})

test('Desktop guards public calls before approval or removal and exposes no install override via Remote', () => {
  const { manager, tools, creator } = transform(installPolicy)
  assert.match(manager, /profile\.name === 'desktop' .*startedBundles\.includes\("@tokenscowork\/desktop-product"\)/u)
  for (const name of ['installBundle', 'updateBundle']) {
    const method = manager.slice(manager.indexOf(name + '(', manager.indexOf('  @Remote\n  ' + (name === 'updateBundle' ? 'async ' : '') + name)))
    assert.match(method, /^[^{]+\{\s+if \(this\.productMarketOnly\) return/u)
  }
  assert.doesNotMatch(manager, /@Remote\s+(?:async )?installProductBundle/u)
  assert.match(manager, /productMarketOnly \? \[\] : OFFICIAL_ON_DEMAND_CATALOG/u)
  assert.ok(tools.indexOf('ctx.pluginManager.productMarketOnly') >= 0)
  assert.ok(tools.indexOf('ctx.pluginManager.productMarketOnly') < tools.indexOf('await approveEscalation'))
  assert.match(creator, /await validateGeneratedBundle\(directory, bundleName\)[\s\S]+manager\.installProductBundle/u)
})

test('packaging verifies direct denial before installing its own fixture and probing the installed route', async () => {
  const { smoke } = transform(installPolicy)
  assert.match(smoke, /if \(!installation\.ok \|\| !installed\.ok \|\| await installed\.text\(\) !== 'installed plugin ready'\)/u)
  const source = smoke.match(/const fixture = \$\{JSON\.stringify\(installedPlugin\)\}[\s\S]*?installProductBundle\(fixture\)\)\)/u)?.[0]
  assert.ok(source)
  const fixture = 'C:\\test space\\desktop-installed-smoke-plugin'
  const run = new Function('ctx', 'response', 'return (async () => {' +
    source.replace('${JSON.stringify(installedPlugin)}', JSON.stringify(fixture)) + '})()')
  const calls = []
  const attempt = result => run({ pluginManager: {
    installBundle(path) { assert.equal(path, fixture); return result },
    installProductBundle(path) { calls.push(path); return { changed: true } },
  } }, { end(body) { assert.equal(JSON.parse(body).changed, true) } })
  const denied = { changed: false, application: 'failed', error: { diagnostic: '请从 TokensCowork 插件市场安装。' } }
  await assert.rejects(attempt({ changed: true }), /market-only rejection/u)
  await assert.rejects(attempt({ ...denied, error: { diagnostic: 'other failure' } }), /market-only rejection/u)
  assert.deepEqual(calls, [])
  await attempt(denied)
  assert.deepEqual(calls, [fixture])
})

test('local recognition only, no registration of a cloud fallback', () => {
  const { patch, zh, help } = feature('product.local-voice')
  assert.match(patch, /defaultProvider: sensevoice-local\s+autoOrder: \[sensevoice-local\]/u)
  assert.match(patch, /- id: speech-to-text-sensevoice/u)
  assert.doesNotMatch(patch, /deepseek-asr|speech-to-text-deepseek/u)
  assert.match(zh, /本地语音输入/u)
  assert.doesNotMatch(help, /'selection.autoHelp': .*DeepSeek/u)
})

test('custom MCP keeps add and import actions without an official download surface', () => {
  const { source, detail, zh, locales } = feature('product.custom-mcp')
  assert.equal(locales.match(/^  title: 'MCP',/gmu)?.length, 8)
  assert.match(source, /entries: customEntries,/u)
  assert.doesNotMatch(source, /officialEntries/u)
  assert.match(source, /onSelect: actions\.add[\s\S]*onSelect: actions\.import/u)
  assert.match(detail, /renderSlot\('connectors\.custom'[\s\S]*if \(entryId\.startsWith\(OFFICIAL_ENTRY_PREFIX\)\) return null/u)
  assert.match(zh, /自定义 MCP/u)
})

test('ZIP import is owner-only even on a Host with a DeepSeek account', () => {
  const { host, locales } = feature('product.chat-zip')
  assert.match(host, /path: UPLOAD_PATH/u)
  assert.match(host, /principalOf\(this\.ctx\.invocation\)/u)
  assert.match(host, /account: false/u)
  assert.doesNotMatch(host, /ACCOUNT_PATH|createAccountRoute/u)
  assert.doesNotMatch(locales, /DeepSeek Harness/u)
  assert.doesNotMatch(patch, /- id: deepseek-chat-import/u)
})

test('only user-approved interface creation is advertised by the card settings', () => {
  const { locales } = feature('product.interface-creation')
  assert.match(locales, /AI 创建个性化界面/u)
  assert.doesNotMatch(locales, /内置插件|recommends the built-in plugin/u)
  assert.doesNotMatch(patch, /- id: (client-ui-)?(action-cards|creation-recommendations)/u)
  assert.match(patch, /- id: plugin-recommendations\s+disabled: true/u)
  assert.match(patch, /- id: client-ui-plugin-recommendations\s+disabled: true/u)
})
