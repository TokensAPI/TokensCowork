import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync, readdirSync } from 'node:fs'
import worker from '../_worker.js'
import { decidingRule, mergeRules, normalizePattern, PATTERN, pluginHiddenKind } from '../services/model-policy.js'
import { createTokensApiModels, parseModels } from '../integrations/tokensapi-models.js'
import { fingerprint } from '../security/key-fingerprint.js'

// Which TokensAPI models TokensCowork shows (T0142): the public answer the model plugin reads, and
// the console's rules. Fixtures only; TokensAPI is a stand-in and its model list is injected.
const ORIGIN = 'https://market.example'
function fixture(t) {
  const db = new DatabaseSync(':memory:')
  db.exec('PRAGMA foreign_keys=ON')
  const migrations = new URL('../database/migrations/', import.meta.url)
  for (const file of readdirSync(migrations).filter(name => name.endsWith('.sql')).sort()) db.exec(readFileSync(new URL(file, migrations), 'utf8'))
  t.after(() => db.close())
  db.prepare("INSERT INTO market_organizations(id,name,enabled) VALUES(7,'Seven',1),(8,'Eight',1),(9,'Nine',0)").run()
  let lookups = 0
  const wrap = (sql, values = []) => ({ bind: (...v) => wrap(sql, v), first: async () => db.prepare(sql).get(...values), all: async () => ({ results: db.prepare(sql).all(...values) }), run: async () => db.prepare(sql).run(...values) })
  const env = {
    MARKET_ADMIN_TOKEN: 'admin-secret', MARKET_HMAC_SECRET: 'separate-secret', MARKET_KEY_ENCRYPTION_SECRET: 'vault-secret',
    MARKET_DB: { prepare: wrap, batch: async statements => { db.exec('BEGIN'); try { const r = []; for (const s of statements) r.push(await s.run()); db.exec('COMMIT'); return r } catch (e) { db.exec('ROLLBACK'); throw e } } },
    MARKET_ORGANIZATIONS: {
      resolveIdentity: async key => {
        lookups++
        if (key === 'sk-down') throw new Error('provider down')
        const id = { 'sk-seven': 7, 'sk-eight': 8, 'sk-nine': 9, 'sk-stranger': 99 }[key]
        return { organization: id ? { id, name: 'Org ' + id } : null, user: null }
      },
      resolveAccount: async c => c.userId === 501 ? { id: 501, displayName: 'Owner' } : null,
      resolveMyOrg: async c => c.userId === 501 ? { id: 7, name: 'Seven', role: 100 } : null,
    },
    MARKET_MODELS: { listModels: async () => ['claude-sonnet-5-5', 'anthropic/Claude-Opus-5', 'gpt-5', 'codexmini', 'deepseek-v4', 'qwen3-max', 'Model:Odd', 'text-embedding-v4'] },
  }
  const call = (path, { key, data, method = data === undefined ? 'GET' : 'POST', cookie } = {}) => worker.fetch(new Request(ORIGIN + path, { method,
    headers: { Origin: ORIGIN, ...(key ? { Authorization: `Bearer ${key}` } : {}), ...(cookie ? { Cookie: cookie } : {}) },
    ...(data === undefined ? {} : { body: JSON.stringify(data) }) }), env, {})
  const admin = (path, data, method) => call('/api/v1' + path, { key: 'admin-secret', data, method })
  const policy = async key => (await (await call('/v1/model-policy', { key })).json())
  const rules = async key => (await policy(key)).rules.map(rule => `${rule.pattern}=${rule.visible ? 'show' : 'hide'}`)
  return { db, env, call, admin, policy, rules, lookups: () => lookups }
}

test('patterns: lower-case names and one trailing *, 1-128 characters', () => {
  for (const ok of ['gpt-*', 'codex*', 'claude-sonnet-5-5', 'qwen3.5-max', 'a', '*', 'deep_seek-v4', 'x'.repeat(128), 'x'.repeat(127) + '*'])
    assert.ok(PATTERN.test(ok), ok)
  for (const bad of ['', 'GPT-*', 'gpt-*-mini', '**', 'gpt*-x', 'openai/gpt-5', 'gpt 5', 'gpt:5', 'x'.repeat(129), 'x'.repeat(128) + '*', 'gpt-*\n'])
    assert.ok(!PATTERN.test(bad), JSON.stringify(bad))
  // The console's input is trimmed and lower-cased before it is held to that form.
  assert.equal(normalizePattern('  GPT-*  '), 'gpt-*')
  assert.throws(() => normalizePattern('gpt-*-mini'), /末尾可带一个 \*/u)
  assert.throws(() => normalizePattern(42), /长度 1-128/u)
})

test('the most specific rule decides: the exact name, then the longest prefix; an organization replaces the same pattern', () => {
  const rule = (pattern, visible, scope = 'global') => ({ pattern, visible, scope })
  const global = [rule('claude-*', false), rule('claude-sonnet-*', true), rule('claude-sonnet-5-5', false), rule('*', true)]
  assert.equal(decidingRule(global, 'claude-opus-5').pattern, 'claude-*')
  assert.equal(decidingRule(global, 'claude-sonnet-4').pattern, 'claude-sonnet-*')
  assert.equal(decidingRule(global, 'anthropic/Claude-Sonnet-5-5').pattern, 'claude-sonnet-5-5')
  assert.equal(decidingRule(global, 'deepseek-v4').pattern, '*')
  assert.equal(decidingRule([rule('gpt-*', false)], 'deepseek-v4'), null)
  // The organization's rule takes the global rule's place; the global rules it does not name still apply.
  const merged = mergeRules(global, [rule('claude-*', true, 'org'), rule('gpt-*', false, 'org')])
  assert.deepEqual(merged.map(r => `${r.pattern}:${r.scope}`), ['*:global', 'claude-*:org', 'claude-sonnet-*:global', 'claude-sonnet-5-5:global', 'gpt-*:org'])
  assert.equal(decidingRule(merged, 'claude-opus-5').visible, true)
  assert.equal(decidingRule(merged, 'claude-sonnet-5-5').visible, false)
})

test('the plugin\'s always-hidden models, as its excludedModelKind decides them (minus gpt and the codex prefix)', () => {
  const cases = {
    'text-embedding-v4': 'embedding', 'BAAI/bge-reranker-v2': 'embedding', 'jina-embed-v3': 'embedding',
    'whisper-1': 'speech', 'gpt-4o-mini-tts': 'speech', 'qwen-audio-turbo': 'speech', 'sensevoice-asr': 'speech',
    'dall-e-3': 'media', 'gpt-image-gen-1': 'media', 'flux.1-dev': 'media', 'sora-2': 'media', 'doubao-seedream-4-0': 'media', 'wanx2.1-t2i-turbo': 'media',
    'omni-moderation-latest': 'moderation', 'deepseek-ocr': 'ocr', 'got-ocr2.0': 'ocr', 'PaddleOCR-VL': 'ocr', 'olmocr-7b': 'ocr',
    'startlux-decision-1': 'decision', 'gpt-5-codex': 'codex', 'codex-mini-latest': 'codex',
    // Chat models, and what the market's own rules govern: gpt-*, a codex prefix without a codex segment.
    'deepseek-v4': '', 'claude-opus-5': '', 'gpt-5': '', 'codexmini': '', 'qwen3-max': '', 'dall': '', 'image-2': '', 'audiobook-writer': '',
  }
  for (const [id, kind] of Object.entries(cases)) assert.equal(pluginHiddenKind(id), kind, id)
})

test('GET /v1/model-policy: the seeded global rules, private for a minute per Key', async t => {
  const { call, policy, rules, lookups } = fixture(t)
  const response = await call('/v1/model-policy')
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'private, max-age=60')
  assert.equal(response.headers.get('vary'), 'Authorization')
  const body = await policy()
  assert.deepEqual(Object.keys(body), ['schemaVersion', 'preferences', 'updatedAt', 'rules', 'reasoningRules'])
  assert.equal(body.schemaVersion, 1)
  assert.match(body.updatedAt, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u)
  assert.deepEqual(await rules(), ['claude-*=hide', 'codex*=hide', 'gpt-*=hide'])
  // The seeded reasoning rule (2026-12-22): GLM 5.3's Off sends low, the other levels as named.
  assert.deepEqual(body.reasoningRules, [{ pattern: 'glm-5.3*', efforts: { off: 'low', low: 'low', high: 'high', max: 'max' } }])
  // With no organization rules at all, nobody's Key is looked up.
  assert.deepEqual(await rules('sk-seven'), ['claude-*=hide', 'codex*=hide', 'gpt-*=hide'])
  assert.equal(lookups(), 0)
  assert.equal((await call('/v1/model-policy', { method: 'OPTIONS' })).status, 204)
  assert.equal((await call('/v1/model-policy', { data: {} })).status, 405)
})

test('an organization\'s Key gets its overrides; no Key, an unknown, disabled or unreachable organization gets the global rules', async t => {
  const { admin, rules, policy } = fixture(t)
  for (const [organizationId, pattern, visible] of [[7, 'claude-*', true], [7, 'deepseek-r1', false], [8, 'gpt-*', true], [9, 'codex*', true]])
    assert.equal((await admin('/model-policy/rules', { organizationId, pattern, visible })).status, 200)
  assert.deepEqual(await rules('sk-seven'), ['claude-*=show', 'codex*=hide', 'deepseek-r1=hide', 'gpt-*=hide'])
  assert.deepEqual(await rules('sk-eight'), ['claude-*=hide', 'codex*=hide', 'gpt-*=show'])
  const global = ['claude-*=hide', 'codex*=hide', 'gpt-*=hide']
  for (const key of [undefined, 'sk-personal', 'sk-stranger', 'sk-nine', 'sk-down']) assert.deepEqual(await rules(key), global, String(key))
  // A deletion moves updatedAt too.
  const before = (await policy('sk-seven')).updatedAt
  await new Promise(done => setTimeout(done, 5))
  const id = (await (await admin('/model-policy?organization=7')).json()).overrides.find(rule => rule.pattern === 'deepseek-r1').id
  assert.equal((await admin('/model-policy/rules/' + id, undefined, 'DELETE')).status, 200)
  assert.ok((await policy('sk-seven')).updatedAt > before)
  assert.deepEqual(await rules('sk-seven'), ['claude-*=show', 'codex*=hide', 'gpt-*=hide'])
})

test('the console sees every TokensAPI model with its state and the rule that decided it', async t => {
  const { env, admin } = fixture(t)
  env.MARKET_MODELS_API_KEY = 'sk-env-models'
  await admin('/model-policy/rules', { pattern: 'claude-sonnet-5-5', visible: true, note: '开放试用' })
  await admin('/model-policy/rules', { organizationId: 7, pattern: 'gpt-5', visible: true })
  const global = await (await admin('/model-policy')).json()
  assert.deepEqual([global.organizationId, global.models.available, global.models.message, global.overrides], [null, true, null, []])
  assert.deepEqual(global.rules.map(rule => [rule.pattern, rule.visible, rule.note, rule.updatedBy]),
    [['claude-*', false, '默认隐藏', 'migration'], ['claude-sonnet-5-5', true, '开放试用', 'root:token'], ['codex*', false, '默认隐藏', 'migration'], ['gpt-*', false, '默认隐藏', 'migration']])
  const state = view => view.models.items.map(item => `${item.id}:${item.visible ? 'show' : 'hide'}:${item.rule ? item.rule.pattern + (item.rule.organizationId ? '@' + item.rule.organizationId : '') : '-'}${item.switchable ? '' : ':fixed'}`)
  assert.deepEqual(state(global), ['anthropic/Claude-Opus-5:hide:claude-*', 'claude-sonnet-5-5:show:claude-sonnet-5-5', 'codexmini:hide:codex*',
    'deepseek-v4:show:-', 'gpt-5:hide:gpt-*', 'Model:Odd:show:-:fixed', 'qwen3-max:show:-', 'text-embedding-v4:hide:-:fixed'])
  assert.deepEqual(global.models.items.map(item => item.pluginHidden), [null, null, null, null, null, null, null, 'embedding'])
  // The plugin hides it before any market rule, so a rule naming it changes nothing on screen.
  await admin('/model-policy/rules', { pattern: 'text-embedding-v4', visible: true })
  const embedding = (await (await admin('/model-policy')).json()).models.items.at(-1)
  assert.deepEqual([embedding.visible, embedding.rule, embedding.switchable, embedding.pluginHidden], [false, null, false, 'embedding'])
  const seven = await (await admin('/model-policy?organization=7')).json()
  assert.deepEqual([seven.organizationId, seven.organizationName, seven.overrides.map(rule => rule.pattern)], [7, 'Seven', ['gpt-5']])
  assert.equal(state(seven)[4], 'gpt-5:show:gpt-5@7')
  for (const [path, status] of [['/model-policy?organization=404', 404], ['/model-policy?organization=x', 400]])
    assert.equal((await admin(path)).status, status, path)
  // Without a model list (none configured, or TokensAPI failing) the page has the rules alone.
  env.MARKET_MODELS = undefined
  const bare = await (await admin('/model-policy')).json()
  assert.deepEqual([bare.models.available, bare.models.items, bare.rules.length], [false, [], 5])
  assert.match(bare.models.message, /MARKET_ORGANIZATIONS_BASE_URL/u)
  env.MARKET_MODELS = { listModels: async () => { throw Object.assign(new Error('x'), { code: 'HTTP_502' }) } }
  assert.equal((await (await admin('/model-policy')).json()).models.message, 'TokensAPI 模型列表返回 502，只显示规则。')
})

test('rules are written, refused and recorded like every other console change', async t => {
  const { db, admin, rules } = fixture(t)
  const created = await (await admin('/model-policy/rules', { pattern: ' Claude-Sonnet-5-5 ', visible: true, note: ' 试用 ' })).json()
  assert.deepEqual([created.ok, created.rule.pattern, created.rule.visible, created.rule.note, created.rule.organizationId], [true, 'claude-sonnet-5-5', true, '试用', null])
  for (const [data, status] of [
    [{ pattern: 'claude-sonnet-5-5', visible: false }, 409],
    [{ pattern: 'gpt-*-mini', visible: false }, 400],
    [{ pattern: 'gpt-5' }, 400],
    [{ pattern: 'gpt-5', visible: 'no' }, 400],
    [{ pattern: 'gpt-5', visible: false, organizationId: 404 }, 404],
    [{ pattern: 'gpt-5', visible: false, organizationId: -1 }, 400],
    [{ pattern: 'gpt-5', visible: false, note: 'x'.repeat(201) }, 400],
  ]) assert.equal((await admin('/model-policy/rules', data)).status, status, JSON.stringify(data))
  // The same pattern may stand once globally and once per organization.
  assert.equal((await admin('/model-policy/rules', { pattern: 'claude-sonnet-5-5', visible: false, organizationId: 7 })).status, 200)
  const id = created.rule.id
  const changed = await (await admin('/model-policy/rules/' + id, { visible: false }, 'PATCH')).json()
  assert.deepEqual([changed.rule.visible, changed.rule.note, changed.rule.pattern], [false, '试用', 'claude-sonnet-5-5'])
  for (const [path, data, status] of [[id, {}, 400], [id, { visible: 1 }, 400], [99999, { visible: true }, 404], ['abc', { visible: true }, 400]])
    assert.equal((await admin('/model-policy/rules/' + path, data, 'PATCH')).status, status, `${path} ${JSON.stringify(data)}`)
  assert.equal((await admin('/model-policy/rules/' + id, undefined, 'DELETE')).status, 200)
  assert.equal((await admin('/model-policy/rules/' + id, undefined, 'DELETE')).status, 404)
  assert.deepEqual(await rules(), ['claude-*=hide', 'codex*=hide', 'gpt-*=hide'])
  assert.equal((await admin('/model-policy/rules', undefined, 'GET')).status, 405)
  const audit = db.prepare("SELECT action,target,details,actor_kind FROM market_audit_events WHERE action LIKE 'model-rule.%' ORDER BY id").all()
    .map(row => [row.action, row.target, JSON.parse(row.details), row.actor_kind])
  assert.deepEqual(audit, [
    ['model-rule.created', 'global:claude-sonnet-5-5', { visible: true }, 'root'],
    ['model-rule.created', 'org:7:claude-sonnet-5-5', { visible: false }, 'root'],
    ['model-rule.updated', 'global:claude-sonnet-5-5', { visible: false }, 'root'],
    ['model-rule.deleted', 'global:claude-sonnet-5-5', { visible: false }, 'root'],
  ])
  // The note's text is kept on the rule, never in the activity log.
  assert.ok(!JSON.stringify(db.prepare('SELECT * FROM market_audit_events').all()).includes('试用'))
})

test('reasoning rules: four levels, Off disabled, low, high, max or null, the others low, high, max or null; same patterns, scopes, merge and activity log as the display rules', async t => {
  const { db, admin, policy, lookups } = fixture(t)
  const efforts = (off, low = 'low', high = 'high', max = 'max') => ({ off, low, high, max })
  const reasoning = async key => (await policy(key)).reasoningRules.map(rule => `${rule.pattern}=${Object.values(rule.efforts).map(value => value ?? '-').join('/')}`)
  const created = await (await admin('/model-policy/reasoning-rules', { pattern: ' Qwen3-* ', efforts: efforts('disabled', 'high', 'max', 'low'), note: ' 千问 ' })).json()
  assert.deepEqual([created.ok, created.rule.pattern, created.rule.efforts, created.rule.note, created.rule.organizationId, created.rule.updatedBy],
    [true, 'qwen3-*', efforts('disabled', 'high', 'max', 'low'), '千问', null, 'root:token'])
  for (const [data, status] of [
    [{ pattern: 'qwen3-*', efforts: efforts('disabled') }, 409],
    [{ pattern: 'qwen3-*-max', efforts: efforts('disabled') }, 400],
    [{ pattern: 'kimi-*' }, 400],
    [{ pattern: 'kimi-*', efforts: { off: 'disabled', low: 'low', high: 'high' } }, 400],
    [{ pattern: 'kimi-*', efforts: { ...efforts('disabled'), extra: 'low' } }, 400],
    [{ pattern: 'kimi-*', efforts: efforts('off') }, 400],
    // Only the DeepSeek document's OpenAI values: none, minimal, medium and xhigh are refused at every level.
    ...['none', 'minimal', 'medium', 'xhigh'].flatMap(value => [[{ pattern: 'kimi-*', efforts: efforts(value) }, 400], [{ pattern: 'kimi-*', efforts: efforts('disabled', 'low', 'high', value) }, 400]]),
    // disabled turns thinking off, so only Off may send it.
    [{ pattern: 'kimi-*', efforts: efforts('disabled', 'disabled') }, 400],
    [{ pattern: 'kimi-*', efforts: efforts('disabled', 'low', 'disabled') }, 400],
    [{ pattern: 'kimi-*', efforts: efforts('disabled', 'low', 'high', 'disabled') }, 400],
    [{ pattern: 'kimi-*', efforts: efforts(undefined) }, 400],
    [{ pattern: 'kimi-*', efforts: ['disabled', 'low', 'high', 'max'] }, 400],
    [{ pattern: 'kimi-*', efforts: efforts('disabled'), organizationId: 404 }, 404],
    [{ pattern: 'kimi-*', efforts: efforts('disabled'), note: 'x'.repeat(201) }, 400],
  ]) assert.equal((await admin('/model-policy/reasoning-rules', data)).status, status, JSON.stringify(data))
  // disabled on Low / High / Max gets the same answer as any other value a level does not take.
  const refusal = async value => (await admin('/model-policy/reasoning-rules', { pattern: 'kimi-*', efforts: efforts('disabled', value) })).json()
  assert.deepEqual(await refusal('disabled'), await refusal('xhigh'))
  // null sends nothing at that level; the same pattern may stand once globally and once per organization.
  const own = await (await admin('/model-policy/reasoning-rules', { organizationId: 7, pattern: 'glm-5.3*', efforts: efforts(null, 'low', 'high', null) })).json()
  assert.deepEqual(await reasoning(), ['glm-5.3*=low/low/high/max', 'qwen3-*=disabled/high/max/low'])
  assert.deepEqual(await reasoning('sk-seven'), ['glm-5.3*=-/low/high/-', 'qwen3-*=disabled/high/max/low'])
  assert.deepEqual(await reasoning('sk-eight'), ['glm-5.3*=low/low/high/max', 'qwen3-*=disabled/high/max/low'])
  // An organization with reasoning rules only is enough to look the Key up.
  assert.ok(lookups() > 0)
  // The console lists both scopes.
  const seven = await (await admin('/model-policy?organization=7')).json()
  assert.deepEqual([seven.reasoningRules.map(rule => rule.pattern), seven.reasoningOverrides.map(rule => rule.pattern)], [['glm-5.3*', 'qwen3-*'], ['glm-5.3*']])
  assert.deepEqual((await (await admin('/model-policy')).json()).reasoningOverrides, [])
  // A change gives all four levels (or the note alone); the pattern and scope stay; updatedAt moves.
  const before = (await policy()).updatedAt
  await new Promise(done => setTimeout(done, 5))
  const id = created.rule.id
  const changed = await (await admin('/model-policy/reasoning-rules/' + id, { efforts: efforts('disabled', 'low', 'high', null) }, 'PATCH')).json()
  assert.deepEqual([changed.rule.efforts, changed.rule.note, changed.rule.pattern], [efforts('disabled', 'low', 'high', null), '千问', 'qwen3-*'])
  assert.ok((await policy()).updatedAt > before)
  assert.equal((await (await admin('/model-policy/reasoning-rules/' + id, { note: '' }, 'PATCH')).json()).rule.note, '')
  for (const [path, data, status] of [[id, {}, 400], [id, { efforts: { off: 'disabled' } }, 400], [id, { efforts: efforts('disabled', 'low', 'high', 'disabled') }, 400], [99999, { note: 'x' }, 404], ['abc', { note: 'x' }, 400]])
    assert.equal((await admin('/model-policy/reasoning-rules/' + path, data, 'PATCH')).status, status, `${path} ${JSON.stringify(data)}`)
  assert.equal((await admin('/model-policy/reasoning-rules/' + id, undefined, 'DELETE')).status, 200)
  assert.equal((await admin('/model-policy/reasoning-rules/' + id, undefined, 'DELETE')).status, 404)
  assert.equal((await admin('/model-policy/reasoning-rules/' + own.rule.id, undefined, 'DELETE')).status, 200)
  assert.deepEqual(await reasoning('sk-seven'), ['glm-5.3*=low/low/high/max'])
  assert.equal((await admin('/model-policy/reasoning-rules', undefined, 'GET')).status, 405)
  // The display rules are untouched by any of it.
  assert.deepEqual((await policy()).rules.map(rule => rule.pattern), ['claude-*', 'codex*', 'gpt-*'])
  const audit = db.prepare("SELECT action,target,details FROM market_audit_events WHERE action LIKE 'reasoning-rule.%' ORDER BY id").all()
    .map(row => [row.action, row.target, JSON.parse(row.details)])
  assert.deepEqual(audit, [
    ['reasoning-rule.created', 'global:qwen3-*', { efforts: efforts('disabled', 'high', 'max', 'low') }],
    ['reasoning-rule.created', 'org:7:glm-5.3*', { efforts: efforts(null, 'low', 'high', null) }],
    ['reasoning-rule.updated', 'global:qwen3-*', { efforts: efforts('disabled', 'low', 'high', null) }],
    ['reasoning-rule.updated', 'global:qwen3-*', { efforts: efforts('disabled', 'low', 'high', null) }],
    ['reasoning-rule.deleted', 'global:qwen3-*', { efforts: efforts('disabled', 'low', 'high', null) }],
    ['reasoning-rule.deleted', 'org:7:glm-5.3*', { efforts: efforts(null, 'low', 'high', null) }],
  ])
  assert.ok(!JSON.stringify(db.prepare('SELECT * FROM market_audit_events').all()).includes('千问'))
  // The database itself refuses a value outside the four.
  for (const value of ['off', 'none', 'xhigh']) assert.throws(() => db.prepare(`UPDATE model_reasoning_rules SET effort_off='${value}'`).run(), /CHECK/u, value)
  for (const level of ['low', 'high', 'max']) assert.throws(() => db.prepare(`UPDATE model_reasoning_rules SET effort_${level}='disabled'`).run(), /CHECK/u, level)
})

test('migration 020 narrows the stored values: the rules, their ids and the scope index stay; a value outside the four becomes null', () => {
  const db = new DatabaseSync(':memory:')
  db.exec('PRAGMA foreign_keys=ON')
  const migrations = new URL('../database/migrations/', import.meta.url)
  const files = readdirSync(migrations).filter(name => name.endsWith('.sql')).sort()
  const run = file => db.exec(readFileSync(new URL(file, migrations), 'utf8'))
  for (const file of files.filter(name => name < '020')) run(file)
  db.prepare("INSERT INTO market_organizations(id,name,enabled) VALUES(7,'Seven',1)").run()
  db.prepare("INSERT INTO model_reasoning_rules(organization_id,pattern,effort_off,effort_low,effort_high,effort_max,note,updated_at,updated_by) VALUES(7,'qwen3-*','none','minimal','high',NULL,'旧值',5,'root:token')").run()
  run(files.find(name => name.startsWith('020')))
  assert.deepEqual(db.prepare('SELECT id,organization_id,pattern,effort_off,effort_low,effort_high,effort_max,note,updated_by FROM model_reasoning_rules ORDER BY id').all().map(row => ({ ...row })), [
    { id: 1, organization_id: null, pattern: 'glm-5.3*', effort_off: 'low', effort_low: 'low', effort_high: 'high', effort_max: 'max', note: 'Off 发 low', updated_by: 'migration' },
    { id: 2, organization_id: 7, pattern: 'qwen3-*', effort_off: null, effort_low: null, effort_high: 'high', effort_max: null, note: '旧值', updated_by: 'root:token' },
  ])
  assert.throws(() => db.prepare("INSERT INTO model_reasoning_rules(organization_id,pattern,updated_at) VALUES(7,'qwen3-*',1)").run(), /UNIQUE/u)
  db.prepare("DELETE FROM market_organizations WHERE id=7").run()
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM model_reasoning_rules').get().n, 1)
  db.close()
})

test('only the platform administrator manages rules; an organization administrator and strangers are refused', async t => {
  const { db, call } = fixture(t)
  const login = await call('/api/v1/session', { data: { tokensapi: true, accessToken: 'owner', userId: 501 }, method: 'PUT' })
  assert.equal(login.status, 200)
  const cookie = login.headers.get('set-cookie').split(';')[0]
  const before = db.prepare('SELECT COUNT(*) AS n FROM model_policy_rules').get().n
  for (const [path, method, data] of [['/model-policy', 'GET'], ['/model-policy?organization=7', 'GET'],
    ['/model-policy/rules', 'POST', { organizationId: 7, pattern: 'gpt-*', visible: true }], ['/model-policy/rules/1', 'PATCH', { visible: true }], ['/model-policy/rules/1', 'DELETE'],
    ['/model-policy/key', 'PUT', { key: 'sk-good' }], ['/model-policy/key', 'DELETE']]) {
    assert.equal((await call('/api/v1' + path, { cookie, method, data })).status, 403, `${method} ${path}`)
    assert.equal((await call('/api/v1' + path, { method, data })).status, 401, `${method} ${path}`)
    assert.equal((await call('/api/v1' + path, { key: 'sk-seven', method, data })).status, 401, `${method} ${path}`)
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM model_policy_rules').get().n, before)
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM market_audit_events WHERE action LIKE 'model-%'").get().n, 0)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM model_policy_key').get().n, 0)
})

// Its own fixture: refused Keys count towards the console's sign-in limit, which one test would reach.
test('only the platform administrator manages reasoning rules', async t => {
  const { db, call } = fixture(t)
  const cookie = (await call('/api/v1/session', { data: { tokensapi: true, accessToken: 'owner', userId: 501 }, method: 'PUT' })).headers.get('set-cookie').split(';')[0]
  for (const [path, method, data] of [['/model-policy/reasoning-rules', 'POST', { organizationId: 7, pattern: 'qwen3-*', efforts: { off: null, low: 'low', high: 'high', max: 'max' } }],
    ['/model-policy/reasoning-rules/1', 'PATCH', { note: 'x' }], ['/model-policy/reasoning-rules/1', 'DELETE']]) {
    assert.equal((await call('/api/v1' + path, { cookie, method, data })).status, 403, `${method} ${path}`)
    assert.equal((await call('/api/v1' + path, { method, data })).status, 401, `${method} ${path}`)
    assert.equal((await call('/api/v1' + path, { key: 'sk-seven', method, data })).status, 401, `${method} ${path}`)
  }
  assert.deepEqual(db.prepare('SELECT pattern,effort_off,note FROM model_reasoning_rules').all().map(row => ({ ...row })), [{ pattern: 'glm-5.3*', effort_off: 'low', note: 'Off 发 low' }])
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM market_audit_events WHERE action LIKE 'reasoning-%'").get().n, 0)
})

test('the model-list Key: saved sealed from the console once TokensAPI accepts it, never shown again; .env comes first', async t => {
  const { db, env, admin } = fixture(t)
  const asked = []
  env.MARKET_MODELS = { listModels: async key => {
    asked.push(key)
    if (key === 'sk-bad') throw Object.assign(new Error('x'), { code: 'HTTP_401' })
    if (key === 'sk-down') throw Object.assign(new Error('x'), { code: 'TIMEOUT' })
    return key === 'sk-other' ? ['other-model'] : ['claude-opus-5', 'deepseek-v4']
  } }
  const view = async () => (await (await admin('/model-policy')).json())
  const put = key => admin('/model-policy/key', { key }, 'PUT')
  let page = await view()
  assert.deepEqual(page.key, { source: null, hint: null, updatedAt: null, updatedBy: null, encryptionReady: true })
  assert.deepEqual([page.models.available, page.models.message], [false, '未设置读取模型列表的 TokensAPI Key，只显示规则；请在本页「读取模型列表的 TokensAPI Key」里设置。'])
  assert.deepEqual(asked, [])
  // Refused before anything is stored: the wrong form, a Key TokensAPI rejects, TokensAPI unreachable.
  for (const [key, status, message] of [['abc', 400, /应以 sk- 开头/u], ['sk-has space', 400, /应以 sk- 开头/u], ['sk-bad', 400, /TokensAPI 拒绝了这个 Key（401），未保存/u],
    ['sk-down', 502, /暂时无法用这个 Key 读取 TokensAPI 模型列表（TokensAPI 模型列表请求超时），未保存/u]]) {
    const response = await put(key)
    assert.equal(response.status, status, key)
    assert.match((await response.json()).error, message, key)
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM model_policy_key').get().n, 0)
  // Saved: sealed, its fingerprint and hint kept; the answer names the hint, never the Key.
  const saved = await put('  sk-good-models-abcd  ')
  assert.equal(saved.status, 200)
  const savedText = await saved.text()
  assert.ok(!savedText.includes('sk-good-models'))
  assert.deepEqual(JSON.parse(savedText).key.source, 'console')
  const row = db.prepare('SELECT * FROM model_policy_key').get()
  assert.deepEqual([row.hint, row.fingerprint, row.updated_by], ['sk-…abcd', await fingerprint('sk-good-models-abcd', 'separate-secret'), 'root:token'])
  assert.ok(!row.encrypted_value.includes('sk-good'))
  const raw = await (await admin('/model-policy')).text()
  assert.ok(!raw.includes('sk-good-models'))
  page = JSON.parse(raw)
  assert.deepEqual([page.key.source, page.key.hint, page.key.updatedBy, page.models.available], ['console', 'sk-…abcd', 'root:token', true])
  assert.deepEqual(page.models.items.map(item => item.id), ['claude-opus-5', 'deepseek-v4'])
  // A new Key is read at once, not after the minute the list is kept.
  assert.equal((await put('sk-other')).status, 200)
  assert.deepEqual((await view()).models.items.map(item => item.id), ['other-model'])
  assert.equal(asked.at(-1), 'sk-other')
  // .env's MARKET_MODELS_API_KEY comes first, read-only here.
  env.MARKET_MODELS_API_KEY = 'sk-from-env-wxyz'
  page = await view()
  assert.deepEqual([page.key.source, page.key.hint, page.models.items.map(item => item.id)], ['env', 'sk-…wxyz', ['claude-opus-5', 'deepseek-v4']])
  assert.equal(asked.at(-1), 'sk-from-env-wxyz')
  assert.equal((await put('sk-good')).status, 409)
  delete env.MARKET_MODELS_API_KEY
  // A Key that no longer opens (the encryption secret changed) is said so; saving needs the secret.
  env.MARKET_KEY_ENCRYPTION_SECRET = 'rotated'
  assert.match((await view()).models.message, /无法解密/u)
  delete env.MARKET_KEY_ENCRYPTION_SECRET
  assert.equal((await put('sk-good')).status, 503)
  assert.equal((await view()).key.encryptionReady, false)
  env.MARKET_KEY_ENCRYPTION_SECRET = 'vault-secret'
  // Cleared, once.
  const cleared = await (await admin('/model-policy/key', undefined, 'DELETE')).json()
  assert.deepEqual([cleared.ok, cleared.key.source], [true, null])
  assert.equal((await admin('/model-policy/key', undefined, 'DELETE')).status, 404)
  const audit = db.prepare("SELECT action,target,details FROM market_audit_events WHERE action LIKE 'model-key.%' ORDER BY id").all().map(r => [r.action, r.target, r.details])
  assert.deepEqual(audit, [['model-key.updated', 'models', '{}'], ['model-key.updated', 'models', '{}'], ['model-key.cleared', 'models', '{}']])
  assert.ok(!JSON.stringify(db.prepare('SELECT * FROM market_audit_events').all()).match(/sk-(good|other|bad)|abcd/u))
})

test('the TokensAPI model list: the Key it is handed, only to a TokensAPI site, ids in the OpenAI shape', async () => {
  assert.equal(createTokensApiModels({ MARKET_ORGANIZATIONS_BASE_URL: 'https://evil.example' }), null)
  const seen = []
  const source = createTokensApiModels({ MARKET_ORGANIZATIONS_BASE_URL: 'https://dev.tokensapi.ai' },
    async (url, init) => { seen.push([url, init.headers.Authorization, init.redirect]); return Response.json({ object: 'list', data: [{ id: 'gpt-5' }, { id: 'deepseek-v4' }, { id: 'gpt-5' }] }) })
  assert.deepEqual(await source.listModels('sk-models'), ['gpt-5', 'deepseek-v4'])
  assert.deepEqual(seen, [['https://dev.tokensapi.ai/v1/models', 'Bearer sk-models', 'manual']])
  await assert.rejects(source.listModels('not-a-key'), error => error.code === 'KEY_FORMAT')
  const failing = createTokensApiModels({ MARKET_ORGANIZATIONS_BASE_URL: 'https://tokensapi.ai' }, async () => new Response('no', { status: 401 }))
  await assert.rejects(failing.listModels('sk-models'), error => error.code === 'HTTP_401')
  for (const bad of [null, {}, { data: {} }, { data: [{ id: '' }] }, { data: [{ name: 'x' }] }])
    assert.throws(() => parseModels(bad), error => error.code === 'INVALID_RESPONSE', JSON.stringify(bad))
})

test('model preferences use exact ids, scoped inheritance, reset and audited writes', async t => {
  const { admin, policy, db, call } = fixture(t)
  const path = '/model-policy/preferences'
  const global = { defaultModel: 'auto', models: [{ id: 'auto', priority: 10, defaultEffort: 'high' }] }
  const local = { defaultModel: 'qwen3-max', models: [{ id: 'qwen3-max', priority: 2, defaultEffort: 'off' }] }
  const save = (organizationId, preferences) => admin(path, { organizationId, preferences }, 'PUT')
  assert.equal((await call('/api/v1' + path, { method: 'PUT', data: { organizationId: null, preferences: global } })).status, 401)
  assert.equal((await save(null, global)).status, 200)
  assert.deepEqual((await policy('sk-seven')).preferences, global)
  assert.equal((await save(7, local)).status, 200)
  assert.deepEqual((await policy('sk-seven')).preferences, local)
  assert.deepEqual((await policy('sk-eight')).preferences, global)
  assert.equal((await (await admin('/model-policy?organization=7')).json()).inheritsPreferences, false)
  assert.equal((await save(7, null)).status, 200)
  assert.deepEqual((await policy('sk-seven')).preferences, global)
  assert.equal((await save(99, local)).status, 404)
  assert.equal((await save(null, { ...global, defaultModel: 'claude-hidden' })).status, 400)
  for (const patch of [{ priority: -1 }, { priority: 0.5 }, { defaultEffort: 'xhigh' }, { id: 'a*' }, { id: 'text-embedding-v4' }]) {
    assert.equal((await save(null, { ...global, models: [{ ...global.models[0], ...patch }] })).status, 400)
  }
  assert.equal((await save(null, { ...global, models: global.models.concat(global.models) })).status, 400)
  assert.deepEqual((await policy()).preferences, global)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM model_preferences').get().n, 1)
  assert.equal((await save(null, null)).status, 200)
  assert.deepEqual((await policy()).preferences, { defaultModel: null, models: [] })
})
