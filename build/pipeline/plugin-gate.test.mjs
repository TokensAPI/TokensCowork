// 插件真实宿主回归门禁：计划与参数（不启动宿主）。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { buildPlan, ciSummary, parseOptions, pinnedSource, pluginEnvironment, summarize } from './plugin-gate.mjs'
import { containsResultPath } from './meeting-contract-fixture.mjs'
import { readProduct, root } from './paths.mjs'

const config = JSON.parse(readFileSync(resolve(root, 'build/pipeline/plugin-gate.json'), 'utf8'))
const product = readProduct()

test('contracts cover every built-in plugin and the listed market plugins; cases only the built-ins', () => {
  const builtins = product.plugins.filter(plugin => plugin.officialBase === 'builtin').map(plugin => plugin.id)
  const contracts = buildPlan({ product, config, mode: 'contracts' })
  assert.deepEqual(contracts.filter(item => item.kind === 'builtin').map(item => item.id), builtins)
  assert.deepEqual(contracts.filter(item => item.kind === 'market').map(item => item.id), config.market.map(entry => entry.id))
  assert.ok(buildPlan({ product, config, mode: 'cases' }).every(item => item.kind === 'builtin'))
  assert.deepEqual(buildPlan({ product, config, mode: 'contracts', kind: 'market' }).map(item => item.kind), config.market.map(() => 'market'))
})

test('exemptions name only built-in plugins', () => {
  const builtins = new Set(product.plugins.filter(plugin => plugin.officialBase === 'builtin').map(plugin => plugin.id))
  assert.deepEqual(config.exempt.cases, {})
  for (const mode of ['contracts', 'cases']) for (const id of Object.keys(config.exempt[mode])) assert.ok(builtins.has(id), `${mode}: ${id}`)
})

test('options and case counts', () => {
  assert.deepEqual([...parseOptions(['contracts', '--only', 'a, b', '--kind', 'market']).only], ['a', 'b'])
  assert.equal(parseOptions(['cases', '--plan']).plan, true)
  assert.throws(() => parseOptions(['nope']))
  assert.deepEqual(summarize('PASS x\nFAIL y\nNOT EXECUTED z\n\x1b[32mPASS\x1b[0m'), { pass: 2, fail: 1, notExecuted: 1 })
})

test('the CI command line uses the same immutable sources for contracts and cases', () => {
  const builtin = product.plugins.filter(plugin => plugin.officialBase === 'builtin')
  const expected = [...builtin, ...config.market].map(({ id, commit }) => ({ id, commit }))
  for (const mode of ['contracts', 'cases']) {
    const { plan } = JSON.parse(execFileSync(process.execPath, ['build/pipeline/plugin-gate.mjs', mode, '--pinned', '--plan'], { cwd: root }))
    assert.deepEqual(plan.map(({ id, commit }) => ({ id, commit })), expected)
    for (const item of plan) assert.match(item.commit, /^[a-f0-9]{40}$/u)
  }
  assert.deepEqual(config.market.filter(item => item.verified).map(item => item.id).sort(),
    ['tokens-connect', 'tokens-dark-image-edit', 'tokens-media-gen'])
  assert.ok(config.market.every(item => !item.manifestOnly))
  assert.ok(config.market.some(item => item.id === 'tokens-plugin-check'))
  assert.ok(Object.keys(config.incompatible).every(id => !expected.some(item => item.id === id)))
})

test('invalid sources, duplicate IDs and partial matches are errors', () => {
  const entry = config.market[0]
  for (const invalid of [{ id: '../bad' }, { repository: 'other/repo' }, { repository: 'TokensAPI/../bad' }, { commit: 'main' }]) {
    assert.throws(() => pinnedSource({ ...entry, ...invalid }), /invalid plugin pin/u)
  }
  const options = { product, config, pinned: true, mode: 'cases' }
  assert.throws(() => buildPlan({ ...options, config: { market: [entry, entry] } }), /Duplicate/u)
  assert.throws(() => buildPlan({ ...options, only: new Set([entry.id, 'unknown']) }), /Unknown/u)
})

test('meeting probe detects result paths outside the reference field on Linux and Windows', () => {
  for (const realResultDir of ['/home/test/results', 'C:\\test\\results']) {
    const fixture = { realResultDir, outputDir: 'temp' }
    const steps = [{ id: 'fixture.containment', value: fixture }]
    assert.equal(containsResultPath(steps, fixture), false)
    assert.equal(containsResultPath([...steps, { value: { realResultDir } }], fixture), true)
    fixture.outputDir = realResultDir + '/file'
    assert.equal(containsResultPath(steps, fixture), true)
  }
})

test('plugin processes do not inherit checkout secrets or Actions command files', () => {
  const keep = { Path: 'node', GITHUB_ACTIONS: 'true', CI: 'true' }
  assert.deepEqual(pluginEnvironment({
    ...keep, GH_TOKEN: 'x', Github_Token: 'x', RELEASE_TOKEN: 'x', NODE_AUTH_TOKEN: 'x',
    GITHUB_ENV: 'x', GITHUB_OUTPUT: 'x', GITHUB_PATH: 'x', GITHUB_STEP_SUMMARY: 'x',
    GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'x', GIT_CONFIG_VALUE_0: 'x', MODEL_API_KEY: 'x',
  }), keep)
})

test('CI reports individual failures and explicitly identifies unsupported plugins', () => {
  const summary = ciSummary('contracts', [{ ...config.market[0], status: 'failed', caseId: 'HOST-10' }], config.incompatible)
  assert.ok(summary.includes(config.market[0].commit.slice(0, 12)))
  assert.match(summary, /\| failed · HOST-10 \|/u)
  assert.match(summary, /tokens-progressive-tools/u)
})

test('the release job requires the complete regression workflow before packaging', () => {
  const read = file => readFileSync(resolve(root, file), 'utf8').replaceAll('\r\n', '\n')
  const workflow = read('.github/workflows/desktop-regression.yml')
  const release = read('.github/workflows/release-desktop.yml')
  assert.match(workflow, /submodules: recursive/u)
  assert.ok(workflow.includes('TCW_REQUIRE_BUILT_HOST=1 node --test build/modules/market/verified-plugins.test.mjs'))
  for (const check of ['remote-access.host', 'endpoint-classification', 'compatibility-preflight', 'profile-compatibility', 'plugin-compatibility']) {
    assert.ok(workflow.includes('/' + check + '.spec.ts'), 'CI missing ' + check)
  }
  assert.match(workflow, /persist-credentials: false/u)
  assert.match(workflow, /run: node build\/build.mjs check/u)
  assert.match(workflow, /GH_TOKEN: [^\n]+\n +run: node build\/pipeline\/plugin-gate.mjs fetch/u)
  assert.match(workflow, /apt-get install [^\n]*ffmpeg fonts-noto-cjk/u)
  assert.doesNotMatch(workflow, /continue-on-error|contents: write|gh release/u)
  for (const mode of ['contracts', 'cases']) for (const kind of ['builtin', 'market']) {
    assert.ok(workflow.includes('run: node build/pipeline/plugin-gate.mjs ' + mode + ' --pinned --kind ' + kind))
  }
  assert.match(release, /uses: \.\/.github\/workflows\/desktop-regression.yml/u)
  assert.match(release, /\n  package:\n +name: [^\n]+\n +needs: \[metadata, regression\]/u)
  const { scripts } = JSON.parse(read('packages/dsh-market/package.json'))
  for (const file of ['tsconfig.json', 'tsconfig.client.json', 'tsconfig.tests.json']) {
    assert.ok(scripts.typecheck.includes('tsc -p ' + file + ' --noEmit'))
  }
})
