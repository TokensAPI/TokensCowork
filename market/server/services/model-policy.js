import { auditStatements } from './audit.js'
import { callerOrganization } from './access.js'
import { invalid } from './plugins.js'
import { validOrganizationId } from './organizations.js'
import { createTokensApiModels } from '../integrations/tokensapi-models.js'

/**
 * Which TokensAPI models TokensCowork shows (T0142; the contract the model plugin shares is
 * agent-hub docs/model-policy-contract.md). A rule is an exact model name or a prefix ending in `*`;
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
  const overridden = await env.MARKET_DB.prepare('SELECT 1 AS hit FROM model_policy_rules WHERE organization_id IS NOT NULL LIMIT 1').first()
  const organizationId = overridden ? await callerOrganization(request, env) : null
  const [global, overrides, at] = await Promise.all([
    scopeRules(env, null), organizationId ? scopeRules(env, organizationId) : [], changedAt(env, organizationId),
  ])
  return {
    schemaVersion: 1,
    updatedAt: new Date(at).toISOString(),
    rules: mergeRules(global, overrides).map(rule => ({ pattern: rule.pattern, visible: rule.visible })),
  }
}

/* ── The TokensAPI model list, for the console ───────────────────────── */
const modelCache = new WeakMap()
const MODEL_ERRORS = {
  TIMEOUT: 'TokensAPI 模型列表请求超时', TRANSPORT: 'TokensAPI 模型列表请求失败', INVALID_JSON: 'TokensAPI 模型列表格式无效',
  INVALID_RESPONSE: 'TokensAPI 模型列表格式无效', TOO_LARGE: 'TokensAPI 模型列表过大',
}
// { ids } or { ids: null, message } -- the page then shows the rules alone. A list is kept a
// minute per process; a failure is not kept.
async function tokensApiModels(env) {
  const source = env.MARKET_MODELS ?? createTokensApiModels(env)
  if (typeof source?.listModels !== 'function') return { ids: null, message: '未配置 TokensAPI 模型列表（MARKET_MODELS_API_KEY），只显示规则。' }
  const cached = modelCache.get(env)
  if (cached && cached.source === source && cached.expires > Date.now()) return { ids: cached.ids, message: null }
  try {
    const ids = await source.listModels()
    modelCache.set(env, { source, ids, expires: Date.now() + MODELS_TTL })
    return { ids, message: null }
  } catch (error) {
    const code = String(error?.code ?? '')
    const reason = /^HTTP_\d{3}$/u.test(code) ? `TokensAPI 模型列表返回 ${code.slice(5)}` : MODEL_ERRORS[code] ?? 'TokensAPI 模型列表暂不可用'
    return { ids: null, message: `${reason}，只显示规则。` }
  }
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
  const [rules, overrides, at, models] = await Promise.all([
    scopeRules(env, null), organizationId ? scopeRules(env, organizationId) : [], changedAt(env, organizationId), tokensApiModels(env),
  ])
  const merged = mergeRules(rules, overrides)
  return {
    organizationId, organizationName: organization?.name ?? null,
    updatedAt: at, rules, overrides,
    models: {
      available: models.ids !== null, message: models.message,
      items: (models.ids ?? []).map(id => {
        const rule = decidingRule(merged, id)
        return {
          id, name: modelName(id), visible: rule ? rule.visible : true,
          rule: rule ? { id: rule.id, pattern: rule.pattern, organizationId: rule.organizationId } : null,
          // A one-click switch writes an exact rule, which needs a name a pattern can hold.
          switchable: PATTERN.test(modelName(id)) && !modelName(id).endsWith('*'),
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
