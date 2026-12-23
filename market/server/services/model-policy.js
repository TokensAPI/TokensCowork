import { auditStatements } from './audit.js'
import { callerOrganization } from './access.js'
import { invalid } from './plugins.js'
import { validOrganizationId } from './organizations.js'
import { createTokensApiModels, MODELS_KEY } from '../integrations/tokensapi-models.js'
import { fingerprint } from '../security/key-fingerprint.js'
import { sealKey, openKey } from '../security/key-vault.js'

/**
 * Which TokensAPI models TokensCowork shows (T0142; the contract the model plugin shares is
 * agent-hub docs/model-policy-contract.md), and what it sends at each reasoning level (思考规则, the
 * reasoning rules further down, same patterns and scopes). A rule is an exact model name or a prefix ending in `*`;
 * a global rule (no organization) applies to everyone, an organization's rule takes the place of the
 * global rule with the same pattern for that organization's Keys. The desktop asks
 * GET /v1/model-policy and receives the merged list; the console edits the rules on
 * /api/v1/model-policy and sees each TokensAPI model with the rule that decides it.
 */
export const PATTERN = /^(?:[a-z0-9._-]{1,128}|[a-z0-9._-]{0,127}\*)$/u
const NOTE_LIMIT = 200
const MODELS_TTL = 60_000

/** The name rules are compared with: the id without its `provider/` prefix, lower-cased. */
export const modelName = id => String(id ?? '').toLowerCase().split('/').pop()
const prefixOf = pattern => pattern.endsWith('*') ? pattern.slice(0, -1) : null
export const matches = (pattern, name) => {
  const prefix = prefixOf(pattern)
  return prefix === null ? name === pattern : name.startsWith(prefix)
}
/**
 * The rule that decides a model among `rules` (each with a `pattern`): the exact name first, then
 * the longest prefix; null when none matches (the model is shown).
 */
export function decidingRule(rules, id) {
  const name = modelName(id)
  let best = null, rank = -1
  for (const rule of rules) {
    if (!matches(rule.pattern, name)) continue
    const prefix = prefixOf(rule.pattern)
    const score = prefix === null ? Infinity : prefix.length
    if (score > rank) { best = rule; rank = score }
  }
  return best
}
/**
 * Models the model plugin hides whatever the market says, because a conversation cannot use them.
 * This MIRRORS the plugin's `EXCLUDED_MODEL_RULES` / `excludedModelKind` (tokens_DshModelManager_code,
 * dsh/index.js) and must change together with it. Left out on purpose: the plugin's `gpt` rule and
 * its `codex` first-segment prefix, which the market's own rules (gpt-*, codex*) govern; the `codex`
 * segment rule stays, as the plugin applies it regardless. The plugin applies these before the
 * market's rules, so no market rule can show such a model.
 * - `segment`: a word anywhere in the name's segments; a word with '-' matches consecutive segments.
 * - `segmentEnd`: a segment, trailing digits dropped, ends with the word.
 * - `firstPrefix`: the first segment starts with the word.
 */
const ALWAYS_HIDDEN = Object.freeze([
  { kind: 'codex', segment: ['codex'] },
  { kind: 'embedding', segment: ['embed', 'embedding', 'rerank', 'reranker'] },
  { kind: 'speech', segment: ['asr', 'tts', 'whisper', 'audio', 'speech'] },
  { kind: 'media', segment: ['dall-e', 'image-gen', 'flux', 'sora', 'seedream', 'seedance', 'wanx', 'kling', 't2i', 't2v'] },
  { kind: 'moderation', segment: ['moderation'] },
  { kind: 'ocr', segmentEnd: ['ocr'] },
  { kind: 'decision', firstPrefix: ['startlux'] },
])
/** Which always-hidden kind a model id falls under ('embedding', 'speech', …), or '' for a chat model. */
export function pluginHiddenKind(id) {
  const segments = modelName(id).split(/[-_.]/u).filter(Boolean)
  if (!segments.length) return ''
  const hasRun = word => {
    const run = word.split('-')
    for (let i = 0; i + run.length <= segments.length; i++) if (run.every((part, j) => segments[i + j] === part)) return true
    return false
  }
  for (const rule of ALWAYS_HIDDEN) {
    if (rule.firstPrefix?.some(word => segments[0].startsWith(word))) return rule.kind
    if (rule.segment?.some(hasRun)) return rule.kind
    if (rule.segmentEnd?.some(word => segments.some(segment => segment.replace(/\d+$/u, '').endsWith(word)))) return rule.kind
  }
  return ''
}

/** The global rules with an organization's rules in place of those with the same pattern. */
export function mergeRules(global, overrides = []) {
  const merged = new Map(global.map(rule => [rule.pattern, rule]))
  for (const rule of overrides) merged.set(rule.pattern, rule)
  return [...merged.values()].sort((a, b) => a.pattern.localeCompare(b.pattern))
}

const view = row => ({
  id: row.id, organizationId: row.organization_id ?? null, pattern: row.pattern, visible: row.visible === 1,
  note: row.note, updatedAt: row.updated_at, updatedBy: row.updated_by,
})
async function scopeRules(env, organizationId) {
  const { results } = await (organizationId
    ? env.MARKET_DB.prepare('SELECT * FROM model_policy_rules WHERE organization_id=? ORDER BY pattern').bind(organizationId)
    : env.MARKET_DB.prepare('SELECT * FROM model_policy_rules WHERE organization_id IS NULL ORDER BY pattern')).all()
  return results.map(view)
}
// When the rules that apply to this scope last changed: the global rules, and the organization's.
async function changedAt(env, organizationId) {
  const row = await env.MARKET_DB.prepare('SELECT MAX(updated_at) AS at FROM model_policy_scopes WHERE organization_id IN (0, ?)')
    .bind(organizationId ?? 0).first()
  return row?.at ?? 0
}
const touch = (env, organizationId, at) => env.MARKET_DB.prepare(
  'INSERT INTO model_policy_scopes(organization_id,updated_at) VALUES(?,?) ON CONFLICT(organization_id) DO UPDATE SET updated_at=excluded.updated_at',
).bind(organizationId ?? 0, at)

/**
 * GET /v1/model-policy: the rules for the caller's Key, merged. The organization is resolved only
 * when some organization has rules of its own, so most answers cost no TokensAPI call.
 */
export async function publicModelPolicy(request, env) {
  const overridden = await env.MARKET_DB.prepare(`SELECT 1 AS hit FROM model_policy_rules WHERE organization_id IS NOT NULL
    UNION ALL SELECT 1 AS hit FROM model_reasoning_rules WHERE organization_id IS NOT NULL
    UNION ALL SELECT 1 AS hit FROM model_preferences WHERE organization_id IS NOT NULL LIMIT 1`).first()
  const organizationId = overridden ? await callerOrganization(request, env) : null
  const [global, overrides, reasoning, reasoningOverrides, at] = await Promise.all([
    scopeRules(env, null), organizationId ? scopeRules(env, organizationId) : [],
    scopeReasoningRules(env, null), organizationId ? scopeReasoningRules(env, organizationId) : [], changedAt(env, organizationId),
  ])
  return {
    schemaVersion: 1,
    preferences: (await modelPreferences(env, organizationId)).preferences,
    updatedAt: new Date(at).toISOString(),
    rules: mergeRules(global, overrides).map(rule => ({ pattern: rule.pattern, visible: rule.visible })),
    reasoningRules: mergeRules(reasoning, reasoningOverrides).map(rule => ({ pattern: rule.pattern, efforts: rule.efforts })),
  }
}

/* ── Reasoning rules ─────────────────────────────────────────────────── */
// What the app sends at each of its four reasoning levels (思考规则, contract sections of 2026-12-22,
// narrowed to the DeepSeek document's OpenAI format): per level `disabled` (thinking: {type:
// "disabled"}), `low` / `high` / `max` (reasoning_effort), or null for "send nothing". `disabled`
// is the switch that turns thinking off, so only Off may send it; reasoning_effort only means
// something while thinking is on, and the model plugin drops a rule with disabled anywhere else.
// The pattern, the scopes and the matching are the display rules'; a model no rule matches gets
// the plugin's default (Off disabled, the others their own reasoning_effort).
export const REASONING_LEVELS = Object.freeze(['off', 'low', 'high', 'max'])
export const REASONING_EFFORTS = Object.freeze(['disabled', 'low', 'high', 'max'])
/** What one level may send: Off any effort, Low / High / Max only a reasoning_effort. */
export const effortsForLevel = level => level === 'off' ? REASONING_EFFORTS : REASONING_EFFORTS.filter(effort => effort !== 'disabled')
const reasoningView = row => ({
  id: row.id, organizationId: row.organization_id ?? null, pattern: row.pattern,
  efforts: { off: row.effort_off, low: row.effort_low, high: row.effort_high, max: row.effort_max },
  note: row.note, updatedAt: row.updated_at, updatedBy: row.updated_by,
})
async function scopeReasoningRules(env, organizationId) {
  const { results } = await (organizationId
    ? env.MARKET_DB.prepare('SELECT * FROM model_reasoning_rules WHERE organization_id=? ORDER BY pattern').bind(organizationId)
    : env.MARKET_DB.prepare('SELECT * FROM model_reasoning_rules WHERE organization_id IS NULL ORDER BY pattern')).all()
  return results.map(reasoningView)
}
/** The four levels as stored: exactly off, low, high and max, each an allowed effort or null. */
export function normalizeEfforts(value) {
  const keys = value && typeof value === 'object' && !Array.isArray(value) ? Object.keys(value) : null
  if (!keys || keys.length !== REASONING_LEVELS.length || !REASONING_LEVELS.every(level => keys.includes(level))
    || !REASONING_LEVELS.every(level => value[level] === null || effortsForLevel(level).includes(value[level]))) {
    throw invalid(`efforts 须恰好有 off、low、high、max 四档：off 为 ${effortsForLevel('off').join('、')} 之一，low、high、max 为 ${effortsForLevel('low').join('、')} 之一，每档也可为 null（不发）`)
  }
  return Object.fromEntries(REASONING_LEVELS.map(level => [level, value[level]]))
}

/* ── The TokensAPI model list, for the console ───────────────────────── */
// The Key it is read with: MARKET_MODELS_API_KEY from .env when set, else the one saved in the console
// (migration 018), sealed with MARKET_KEY_ENCRYPTION_SECRET. Its value never leaves this file; the
// console sees where it comes from and a hint (sk-…abcd).
const KEY_SEAL = 'model-policy'
const NO_KEY_MESSAGE = '未设置读取模型列表的 TokensAPI Key，只显示规则；请在本页「读取模型列表的 TokensAPI Key」里设置。'
export const keyHint = key => `sk-…${key.slice(-4)}`
async function modelsKey(env) {
  const configured = typeof env.MARKET_MODELS_API_KEY === 'string' ? env.MARKET_MODELS_API_KEY.trim() : ''
  if (configured) return { source: 'env', key: configured, hint: keyHint(configured), updatedAt: null, updatedBy: null }
  const row = await env.MARKET_DB.prepare('SELECT * FROM model_policy_key WHERE id=1').first()
  if (!row) return { source: null, key: null, hint: null, updatedAt: null, updatedBy: null }
  let key = null
  try { key = await openKey(row.encrypted_value, KEY_SEAL, row.fingerprint, env) } catch {}
  return { source: 'console', key, hint: row.hint, updatedAt: row.updated_at, updatedBy: row.updated_by }
}
const keyView = (env, current) => ({
  source: current.source, hint: current.hint, updatedAt: current.updatedAt, updatedBy: current.updatedBy,
  encryptionReady: Boolean(env.MARKET_KEY_ENCRYPTION_SECRET),
})
const modelSource = env => env.MARKET_MODELS ?? createTokensApiModels(env)

const modelCache = new WeakMap()
const MODEL_ERRORS = {
  TIMEOUT: 'TokensAPI 模型列表请求超时', TRANSPORT: 'TokensAPI 模型列表请求失败', INVALID_JSON: 'TokensAPI 模型列表格式无效',
  INVALID_RESPONSE: 'TokensAPI 模型列表格式无效', TOO_LARGE: 'TokensAPI 模型列表过大', KEY_FORMAT: 'Key 格式无效',
}
const failureText = error => {
  const code = String(error?.code ?? '')
  if (code === 'HTTP_401' || code === 'HTTP_403') return `TokensAPI 拒绝了这个 Key（${code.slice(5)}）`
  return /^HTTP_\d{3}$/u.test(code) ? `TokensAPI 模型列表返回 ${code.slice(5)}` : MODEL_ERRORS[code] ?? 'TokensAPI 模型列表暂不可用'
}
// { ids } or { ids: null, message } -- the page then shows the rules alone. A list is kept a minute
// per process and per Key (by fingerprint), so a new Key is read at once; a failure is not kept.
async function tokensApiModels(env, current) {
  const source = modelSource(env)
  if (typeof source?.listModels !== 'function') return { ids: null, message: '未配置 TokensAPI 地址（MARKET_ORGANIZATIONS_BASE_URL），只显示规则。' }
  if (!current.source) return { ids: null, message: NO_KEY_MESSAGE }
  if (!current.key) return { ids: null, message: '控制台保存的 Key 无法解密（加密密钥已更换或未配置），只显示规则；请重新设置。' }
  const id = await fingerprint(current.key, env.MARKET_HMAC_SECRET)
  const cached = modelCache.get(env)
  if (cached && cached.source === source && cached.id === id && cached.expires > Date.now()) return { ids: cached.ids, message: null }
  try {
    const ids = await source.listModels(current.key)
    modelCache.set(env, { source, id, ids, expires: Date.now() + MODELS_TTL })
    return { ids, message: null }
  } catch (error) {
    return { ids: null, message: `${failureText(error)}，只显示规则。` }
  }
}

/**
 * PUT /api/v1/model-policy/key {key}: saves the Key the console reads the model list with, once
 * TokensAPI has answered /v1/models with it. Refused while .env sets MARKET_MODELS_API_KEY.
 */
export async function setModelsKey(env, data, actor) {
  const key = typeof data?.key === 'string' ? data.key.trim() : ''
  if (!MODELS_KEY.test(key)) throw invalid('API Key 格式无效，应以 sk- 开头，不含空格')
  if ((await modelsKey(env)).source === 'env') throw invalid('服务器已配置 MARKET_MODELS_API_KEY，以服务器配置为准，这里不能修改', 409)
  if (!env.MARKET_KEY_ENCRYPTION_SECRET) throw invalid('未配置 Key 加密密钥（MARKET_KEY_ENCRYPTION_SECRET），无法保存', 503)
  const source = modelSource(env)
  if (typeof source?.listModels !== 'function') throw invalid('未配置 TokensAPI 地址（MARKET_ORGANIZATIONS_BASE_URL），无法校验 Key', 503)
  let ids
  try { ids = await source.listModels(key) } catch (error) {
    const code = String(error?.code ?? '')
    if (code === 'HTTP_401' || code === 'HTTP_403') throw invalid(`TokensAPI 拒绝了这个 Key（${code.slice(5)}），未保存；请检查 Key 是否正确、是否已停用`)
    throw invalid(`暂时无法用这个 Key 读取 TokensAPI 模型列表（${failureText(error)}），未保存，请稍后再试`, 502)
  }
  const fp = await fingerprint(key, env.MARKET_HMAC_SECRET)
  const at = Date.now()
  await env.MARKET_DB.batch([
    env.MARKET_DB.prepare(`INSERT INTO model_policy_key(id,encrypted_value,fingerprint,hint,updated_at,updated_by) VALUES(1,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET encrypted_value=excluded.encrypted_value,fingerprint=excluded.fingerprint,hint=excluded.hint,
      updated_at=excluded.updated_at,updated_by=excluded.updated_by`)
      .bind(await sealKey(key, KEY_SEAL, fp, env), fp, keyHint(key), at, updatedBy(actor)),
    ...auditStatements(env, 'model-key.updated', 'models', {}, actor),
  ])
  modelCache.set(env, { source, id: fp, ids, expires: Date.now() + MODELS_TTL })
  return { ok: true, key: keyView(env, await modelsKey(env)) }
}

/** DELETE /api/v1/model-policy/key: forgets the console's Key (.env's, if any, is untouched). */
export async function clearModelsKey(env, actor) {
  if (!await env.MARKET_DB.prepare('SELECT 1 AS hit FROM model_policy_key WHERE id=1').first()) throw invalid('控制台没有保存 Key', 404)
  await env.MARKET_DB.batch([
    env.MARKET_DB.prepare('DELETE FROM model_policy_key WHERE id=1'),
    ...auditStatements(env, 'model-key.cleared', 'models', {}, actor),
  ])
  return { ok: true, key: keyView(env, await modelsKey(env)) }
}

/* ── The console ─────────────────────────────────────────────────────── */
async function organizationRow(env, organizationId) {
  const row = await env.MARKET_DB.prepare('SELECT id,name,enabled FROM market_organizations WHERE id=?').bind(organizationId).first()
  if (!row) throw invalid('组织不存在', 404)
  return row
}
function organizationParam(url) {
  const value = url.searchParams.get('organization')
  if (value === null || value === '') return null
  const id = /^[1-9][0-9]{0,15}$/u.test(value) ? Number(value) : 0
  if (!validOrganizationId(id)) throw invalid('组织无效')
  return id
}

/**
 * GET /api/v1/model-policy[?organization=ID]: the global rules, the organization's own rules, and
 * every TokensAPI model with what the merged rules make of it and which rule decided.
 */
export async function modelPolicyView(env, url) {
  const organizationId = organizationParam(url)
  const organization = organizationId ? await organizationRow(env, organizationId) : null
  const current = await modelsKey(env)
  const [rules, overrides, reasoningRules, reasoningOverrides, at, models] = await Promise.all([
    scopeRules(env, null), organizationId ? scopeRules(env, organizationId) : [],
    scopeReasoningRules(env, null), organizationId ? scopeReasoningRules(env, organizationId) : [],
    changedAt(env, organizationId), tokensApiModels(env, current),
  ])
  const merged = mergeRules(rules, overrides)
  return {
    organizationId, organizationName: organization?.name ?? null,
    ...await modelPreferences(env, organizationId),
    updatedAt: at, rules, overrides, reasoningRules, reasoningOverrides, key: keyView(env, current),
    models: {
      available: models.ids !== null, message: models.message,
      items: (models.ids ?? []).map(id => {
        // What the app shows: a model the plugin always hides is hidden, and no rule decides it.
        const hidden = pluginHiddenKind(id)
        if (hidden) return { id, name: modelName(id), visible: false, rule: null, switchable: false, pluginHidden: hidden }
        const rule = decidingRule(merged, id)
        return {
          id, name: modelName(id), visible: rule ? rule.visible : true,
          rule: rule ? { id: rule.id, pattern: rule.pattern, organizationId: rule.organizationId } : null,
          // A one-click switch writes an exact rule, which needs a name a pattern can hold.
          switchable: PATTERN.test(modelName(id)) && !modelName(id).endsWith('*'),
          pluginHidden: null,
        }
      }).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)),
    },
  }
}

const auditTarget = rule => `${rule.organizationId ? `org:${rule.organizationId}` : 'global'}:${rule.pattern}`
const updatedBy = actor => `${actor?.kind === 'tenant' ? 'tenant' : 'root'}:${String(actor?.id ?? '').slice(0, 120)}`
function noteOf(data) {
  if (data.note === undefined || data.note === null) return ''
  if (typeof data.note !== 'string' || data.note.trim().length > NOTE_LIMIT) throw invalid(`备注最多 ${NOTE_LIMIT} 个字符`)
  return data.note.trim()
}
/** The pattern as stored: trimmed and lower-cased, then held to the contract's form. */
export function normalizePattern(value) {
  const pattern = typeof value === 'string' ? value.trim().toLowerCase() : ''
  if (!PATTERN.test(pattern)) throw invalid('规则只能用小写字母、数字和 . _ -，末尾可带一个 *（前缀），长度 1-128')
  return pattern
}

/** POST /api/v1/model-policy/rules {pattern, visible, organizationId?, note?}. */
export async function createModelRule(env, data, actor) {
  const pattern = normalizePattern(data?.pattern)
  if (typeof data.visible !== 'boolean') throw invalid('visible 必须是布尔值')
  const organizationId = data.organizationId ?? null
  if (organizationId !== null && !validOrganizationId(organizationId)) throw invalid('组织无效')
  if (organizationId) await organizationRow(env, organizationId)
  const note = noteOf(data)
  const existing = await env.MARKET_DB.prepare('SELECT id FROM model_policy_rules WHERE ifnull(organization_id,0)=? AND pattern=?')
    .bind(organizationId ?? 0, pattern).first()
  if (existing) throw invalid(organizationId ? '该组织已有相同的规则' : '已有相同的全局规则', 409)
  const at = Date.now()
  const rule = { organizationId, pattern, visible: data.visible }
  await env.MARKET_DB.batch([
    env.MARKET_DB.prepare('INSERT INTO model_policy_rules(organization_id,pattern,visible,note,updated_at,updated_by) VALUES(?,?,?,?,?,?)')
      .bind(organizationId, pattern, data.visible ? 1 : 0, note, at, updatedBy(actor)),
    touch(env, organizationId, at),
    ...auditStatements(env, 'model-rule.created', auditTarget(rule), { visible: data.visible }, actor),
  ])
  const row = await env.MARKET_DB.prepare('SELECT * FROM model_policy_rules WHERE ifnull(organization_id,0)=? AND pattern=?').bind(organizationId ?? 0, pattern).first()
  return { ok: true, rule: view(row) }
}

function ruleId(segment) {
  const id = /^[1-9][0-9]{0,15}$/u.test(segment ?? '') ? Number(segment) : 0
  if (!Number.isSafeInteger(id) || id <= 0) throw invalid('规则无效')
  return id
}
async function ruleRow(env, segment) {
  const row = await env.MARKET_DB.prepare('SELECT * FROM model_policy_rules WHERE id=?').bind(ruleId(segment)).first()
  if (!row) throw invalid('规则不存在', 404)
  return view(row)
}

/** PATCH /api/v1/model-policy/rules/{ruleId} {visible?, note?}; the pattern and scope stay. */
export async function changeModelRule(env, segment, data, actor) {
  const rule = await ruleRow(env, segment)
  const hasVisible = data?.visible !== undefined, hasNote = data?.note !== undefined
  if (!hasVisible && !hasNote) throw invalid('请提供 visible 或 note')
  if (hasVisible && typeof data.visible !== 'boolean') throw invalid('visible 必须是布尔值')
  const visible = hasVisible ? data.visible : rule.visible
  const note = hasNote ? noteOf(data) : rule.note
  const at = Date.now()
  await env.MARKET_DB.batch([
    env.MARKET_DB.prepare('UPDATE model_policy_rules SET visible=?,note=?,updated_at=?,updated_by=? WHERE id=?')
      .bind(visible ? 1 : 0, note, at, updatedBy(actor), rule.id),
    touch(env, rule.organizationId, at),
    ...auditStatements(env, 'model-rule.updated', auditTarget(rule), { visible }, actor),
  ])
  return { ok: true, rule: await ruleRow(env, String(rule.id)) }
}

/** DELETE /api/v1/model-policy/rules/{ruleId}. */
export async function deleteModelRule(env, segment, actor) {
  const rule = await ruleRow(env, segment)
  const at = Date.now()
  await env.MARKET_DB.batch([
    env.MARKET_DB.prepare('DELETE FROM model_policy_rules WHERE id=?').bind(rule.id),
    touch(env, rule.organizationId, at),
    ...auditStatements(env, 'model-rule.deleted', auditTarget(rule), { visible: rule.visible }, actor),
  ])
  return { ok: true }
}

/** POST /api/v1/model-policy/reasoning-rules {pattern, efforts, organizationId?, note?}. */
export async function createReasoningRule(env, data, actor) {
  const pattern = normalizePattern(data?.pattern)
  const efforts = normalizeEfforts(data.efforts)
  const organizationId = data.organizationId ?? null
  if (organizationId !== null && !validOrganizationId(organizationId)) throw invalid('组织无效')
  if (organizationId) await organizationRow(env, organizationId)
  const note = noteOf(data)
  const existing = await env.MARKET_DB.prepare('SELECT id FROM model_reasoning_rules WHERE ifnull(organization_id,0)=? AND pattern=?')
    .bind(organizationId ?? 0, pattern).first()
  if (existing) throw invalid(organizationId ? '该组织已有相同的思考规则' : '已有相同的全局思考规则', 409)
  const at = Date.now()
  await env.MARKET_DB.batch([
    env.MARKET_DB.prepare(`INSERT INTO model_reasoning_rules(organization_id,pattern,effort_off,effort_low,effort_high,effort_max,note,updated_at,updated_by)
      VALUES(?,?,?,?,?,?,?,?,?)`).bind(organizationId, pattern, efforts.off, efforts.low, efforts.high, efforts.max, note, at, updatedBy(actor)),
    touch(env, organizationId, at),
    ...auditStatements(env, 'reasoning-rule.created', auditTarget({ organizationId, pattern }), { efforts }, actor),
  ])
  const row = await env.MARKET_DB.prepare('SELECT * FROM model_reasoning_rules WHERE ifnull(organization_id,0)=? AND pattern=?').bind(organizationId ?? 0, pattern).first()
  return { ok: true, rule: reasoningView(row) }
}

async function reasoningRow(env, segment) {
  const row = await env.MARKET_DB.prepare('SELECT * FROM model_reasoning_rules WHERE id=?').bind(ruleId(segment)).first()
  if (!row) throw invalid('思考规则不存在', 404)
  return reasoningView(row)
}

/** PATCH /api/v1/model-policy/reasoning-rules/{ruleId} {efforts?, note?}; the pattern and scope stay. */
export async function changeReasoningRule(env, segment, data, actor) {
  const rule = await reasoningRow(env, segment)
  const hasEfforts = data?.efforts !== undefined, hasNote = data?.note !== undefined
  if (!hasEfforts && !hasNote) throw invalid('请提供 efforts 或 note')
  const efforts = hasEfforts ? normalizeEfforts(data.efforts) : rule.efforts
  const note = hasNote ? noteOf(data) : rule.note
  const at = Date.now()
  await env.MARKET_DB.batch([
    env.MARKET_DB.prepare('UPDATE model_reasoning_rules SET effort_off=?,effort_low=?,effort_high=?,effort_max=?,note=?,updated_at=?,updated_by=? WHERE id=?')
      .bind(efforts.off, efforts.low, efforts.high, efforts.max, note, at, updatedBy(actor), rule.id),
    touch(env, rule.organizationId, at),
    ...auditStatements(env, 'reasoning-rule.updated', auditTarget(rule), { efforts }, actor),
  ])
  return { ok: true, rule: await reasoningRow(env, String(rule.id)) }
}

/** DELETE /api/v1/model-policy/reasoning-rules/{ruleId}. */
export async function deleteReasoningRule(env, segment, actor) {
  const rule = await reasoningRow(env, segment)
  const at = Date.now()
  await env.MARKET_DB.batch([
    env.MARKET_DB.prepare('DELETE FROM model_reasoning_rules WHERE id=?').bind(rule.id),
    touch(env, rule.organizationId, at),
    ...auditStatements(env, 'reasoning-rule.deleted', auditTarget(rule), { efforts: rule.efforts }, actor),
  ])
  return { ok: true }
}

// An organization can replace the whole selection or reset it to inherit.
// Use complete endpoint IDs here. Prefixes are for visibility and wire mappings only.
async function modelPreferences(env, organizationId) {
  const row = await env.MARKET_DB.prepare(
    'SELECT preferences, organization_id FROM model_preferences WHERE organization_id IS NULL OR organization_id=? ORDER BY organization_id DESC LIMIT 1',
  ).bind(organizationId ?? 0).first()
  return {
    preferences: row ? JSON.parse(row.preferences) : { defaultModel: null, models: [] },
    inheritsPreferences: organizationId !== null && row?.organization_id !== organizationId,
  }
}

export async function saveModelPreferences(env, data, actor) {
  const org = data?.organizationId
  if (org !== null && (!Number.isSafeInteger(org) || !validOrganizationId(org))) throw invalid('组织无效')
  if (org !== null) await organizationRow(env, org)
  const value = data.preferences
  const at = Date.now()
  const statements = [env.MARKET_DB.prepare('DELETE FROM model_preferences WHERE ifnull(organization_id,0)=?').bind(org ?? 0)]
  if (value !== null) {
    if (!Array.isArray(value?.models) || value.models.length > 1000) throw invalid('最多设置 1000 个模型')
    const validId = id => typeof id === 'string' && /^[a-zA-Z0-9_.:/-]{1,256}$/u.test(id) && !!modelName(id) && !pluginHiddenKind(id)
    const seen = new Set()
    const models = value.models.map(row => {
      if (!validId(row?.id) || seen.has(row.id)) throw invalid('模型名称无效或重复')
      seen.add(row.id)
      if (!Number.isInteger(row.priority) || row.priority < 0 || row.priority > 9999) throw invalid('排序权重应为 0 至 9999 的整数')
      if (![null, 'off', 'low', 'high', 'max'].includes(row.defaultEffort)) throw invalid('默认思考强度无效')
      return { id: row.id, priority: row.priority, defaultEffort: row.defaultEffort }
    })
    const { defaultModel } = value
    if (defaultModel !== null) {
      const rules = mergeRules(await scopeRules(env, null), org ? await scopeRules(env, org) : [])
      if (!validId(defaultModel) || decidingRule(rules, defaultModel)?.visible === false) throw invalid('默认模型必须是可见的对话模型')
    }
    statements.push(env.MARKET_DB.prepare(
      'INSERT INTO model_preferences(organization_id,preferences,updated_at,updated_by) VALUES(?,?,?,?)',
    ).bind(org, JSON.stringify({ defaultModel, models }), at, updatedBy(actor)))
  }
  await env.MARKET_DB.batch([
    ...statements, touch(env, org, at),
    ...auditStatements(env, 'model-preferences.updated', org ? 'org:' + org : 'global',
      { reset: value === null, defaultModel: value?.defaultModel ?? null, count: value?.models.length ?? 0 }, actor),
  ])
  return { ok: true }
}
