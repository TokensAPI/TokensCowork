import { registryConfig } from '../private-registry/config.mjs'

const PLUGIN = /^[a-z0-9][a-z0-9-]{0,79}$/u
const ORGANIZATION = /^[1-9][0-9]*$/u
const FINGERPRINT = /^[a-f0-9]{64}$/u
const SESSION_LOG = /^[A-Za-z0-9._-]{1,128}:[0-9]{1,6}$/u
const MODEL_RULE = /^(?:global|org:[1-9][0-9]*):(?:[a-z0-9._-]{1,128}|[a-z0-9._-]{0,127}\*)$/u
const EFFORTS = ['disabled', 'low', 'high', 'max']
const safeEfforts = value => Object.fromEntries(['off', 'low', 'high', 'max'].map(level => [level, EFFORTS.includes(value?.[level]) ? value[level] : null]))
const APP_VERSION =/^(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})$/u
// Every action the market records, the target it names, and the only details it may keep.
// Explicit allowlists prevent a later call site from accidentally auditing a credential.
const ACTIONS = {
  'catalog.created': [PLUGIN, d => ({ state: d.state, ...(d.visibility === 'restricted' ? { visibility: 'restricted' } : {}) })],
  'catalog.edit': [PLUGIN, d => ({ state: d.state })],
  'catalog.publish': [PLUGIN, d => ({ state: d.state })],
  'catalog.archive': [PLUGIN, d => ({ state: d.state })],
  'catalog.trash': [PLUGIN, d => ({ state: d.state })],
  'catalog.restore': [PLUGIN, d => ({ state: d.state })],
  'catalog.purge': [PLUGIN, d => ({ state: d.state })],
  // A plugin's documentation page, addressed by plugin and page id together.
  'plugin.doc.saved': [/^[a-z0-9][a-z0-9-]{0,79}:[1-9][0-9]*$/u, d => ({ created: d.created === true })],
  'plugin.doc.deleted': [/^[a-z0-9][a-z0-9-]{0,79}:[1-9][0-9]*$/u, () => ({})],
  // A documentation image, addressed by plugin and image id together.
  'plugin.doc.image.uploaded': [/^[a-z0-9][a-z0-9-]{0,79}:[a-f0-9]{32}$/u, d => ({ bytes: Number.isSafeInteger(d.bytes) ? d.bytes : null,
    contentType: ['image/png', 'image/jpeg', 'image/webp'].includes(d.contentType) ? d.contentType : null })],
  'plugin.doc.image.deleted': [/^[a-z0-9][a-z0-9-]{0,79}:[a-f0-9]{32}$/u, () => ({})],
  // One version's notes, addressed by plugin and version together; only whether each language has text.
  'plugin.notes.saved': [/^[a-z0-9][a-z0-9-]{0,79}:[0-9]+\.[0-9]+\.[0-9]+[0-9A-Za-z.+-]{0,58}$/u, d => ({ zh: d.zh === true, en: d.en === true })],
  'plugin.icon.updated': [PLUGIN, d => ({ bytes: Number.isSafeInteger(d.bytes) ? d.bytes : null })],
  'plugin.icon.deleted': [PLUGIN, () => ({})],
  'plugin.access.updated': [PLUGIN, d => ({ visibility: d.visibility === 'restricted' ? 'restricted' : 'public',
    organizationCount: d.organizationCount, keyCount: d.keyCount, userCount: d.userCount })],
  // One organization's, Key's or user's whole grant list replaced from the subject's side.
  'grants.updated': [/^(?:org:[1-9][0-9]*|key:[a-f0-9]{64}|user:[1-9][0-9]*)$/u,
    d => ({ pluginCount: d.pluginCount, added: d.added, removed: d.removed })],
  'organization.updated': [ORGANIZATION, d => ({ enabled: d.enabled === true })],
  'organizations.synced': [/^(production|development|unconfigured)$/u, d => ({ count: d.count })],
  // Organization switches are addressed by organization and plugin together; keep the pair greppable.
  'tenant.plugin.updated': [/^[1-9][0-9]*:[a-z0-9][a-z0-9-]{0,79}$/u, d => ({
    ...(typeof d.enabled === 'boolean' ? { enabled: d.enabled } : {}),
    ...(Number.isSafeInteger(d.memberCount) ? { memberCount: d.memberCount } : {}),
  })],
  'key.added': [FINGERPRINT, () => ({})],
  'key.updated': [FINGERPRINT, () => ({})],
  'key.deleted': [FINGERPRINT, d => ({ grantCount: d.grantCount })],
  'user.updated': [ORGANIZATION, () => ({})],
  'user.deleted': [ORGANIZATION, d => ({ grantCount: d.grantCount })],
  // Session logs are not redacted, so reading one is recorded as well as changing them.
  'session-log.viewed': [SESSION_LOG, () => ({})],
  'session-log.downloaded': [SESSION_LOG, d => ({ format: d.format === 'jsonl' ? 'jsonl' : 'json' })],
  'session-log.deleted': [/^(?:range|[A-Za-z0-9._-]{1,128}:[0-9]{1,6})$/u, d => ({ count: d.count,
    ...(Number.isSafeInteger(d.from) ? { from: d.from } : {}), ...(Number.isSafeInteger(d.to) ? { to: d.to } : {}) })],
  // The console's note and tags. The note's text stays out of the activity log; only whether there is one.
  'session-log.annotated': [SESSION_LOG, d => ({
    tags: Array.isArray(d.tags) ? d.tags.filter(tag => typeof tag === 'string').slice(0, 10).map(tag => tag.slice(0, 32)) : [],
    note: d.note === true,
  })],
  'session-log.settings': [/^retention$/u, d => ({ retentionDays: Number.isSafeInteger(d.retentionDays) ? d.retentionDays : null })],
  'session-log.purged': [/^retention$/u, d => ({ count: d.count, retentionDays: d.retentionDays })],
  // An app version's staged rollout, addressed by the version.
  'app-release.created': [APP_VERSION, () => ({})],
  'app-release.updated': [APP_VERSION, d => ({
    status: ['draft', 'rolling', 'paused', 'full'].includes(d.status) ? d.status : null,
    percent: Number.isSafeInteger(d.percent) ? d.percent : null,
    earlyCount: Number.isSafeInteger(d.earlyCount) ? d.earlyCount : 0,
    holdCount: Number.isSafeInteger(d.holdCount) ? d.holdCount : 0,
    // The user lists (T0112), once a version has or had any; organizations stay earlyCount / holdCount.
    ...(Number.isSafeInteger(d.earlyUserCount) || Number.isSafeInteger(d.holdUserCount) ? {
      earlyUserCount: Number.isSafeInteger(d.earlyUserCount) ? d.earlyUserCount : 0,
      holdUserCount: Number.isSafeInteger(d.holdUserCount) ? d.holdUserCount : 0,
    } : {}),
  })],
  'app-release.deleted': [APP_VERSION, () => ({})],
  // A plugin's staged-rollout switch (T0118), with the baseline it recorded, and one plugin version's
  // rollout, addressed by plugin and version together; the details are those of an app version.
  'plugin-release.enabled': [PLUGIN, d => ({ baseline: typeof d.baseline === 'string' && /^[0-9]{1,6}\.[0-9]{1,6}\.[0-9]{1,6}[0-9A-Za-z.+-]{0,40}$/u.test(d.baseline) ? d.baseline : null })],
  'plugin-release.disabled': [PLUGIN, () => ({})],
  'plugin-release.updated': [/^[a-z0-9][a-z0-9-]{0,79}:(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})$/u, d => ACTIONS['app-release.updated'][1](d)],
  // A model display rule (T0142), addressed by its scope and pattern: global:claude-* or org:7:gpt-5.
  // The note's text stays out; only whether the rule shows or hides.
  'model-rule.created': [MODEL_RULE, d => ({ visible: d.visible === true })],
  'model-preferences.updated': [/^(?:global|org:[1-9][0-9]*)$/u, d => ({ reset: d.reset === true, count: Number.isInteger(d.count) ? d.count : 0 })],
  'model-rule.updated': [MODEL_RULE, d => ({ visible: d.visible === true })],
  'model-rule.deleted': [MODEL_RULE, d => ({ visible: d.visible === true })],
  // A reasoning rule (思考规则), addressed as a display rule is; the details are the four levels as
  // saved (or, for a deletion, as they were), each an allowed effort or null. The note stays out.
  'reasoning-rule.created': [MODEL_RULE, d => ({ efforts: safeEfforts(d.efforts) })],
  'reasoning-rule.updated': [MODEL_RULE, d => ({ efforts: safeEfforts(d.efforts) })],
  'reasoning-rule.deleted': [MODEL_RULE, d => ({ efforts: safeEfforts(d.efforts) })],
  // The Key 模型管理 reads the model list with, saved or cleared in the console; never its value or hint.
  'model-key.updated': [/^models$/u, () => ({})],
  'model-key.cleared': [/^models$/u, () => ({})],
}
// The platform administrator is the default for call sites with no principal to hand.
export const ROOT_ACTOR = Object.freeze({ kind: 'root', id: 'token', organizationId: null })
function safeActor(actor) {
  const kind = ['root', 'tenant'].includes(actor?.kind) ? actor.kind : 'root'
  const id = typeof actor?.id === 'string' && /^[A-Za-z0-9_.:-]{0,128}$/u.test(actor.id) ? actor.id : ''
  const organizationId = Number.isSafeInteger(actor?.organizationId) && actor.organizationId > 0 ? actor.organizationId : null
  return { kind, id, organizationId }
}
export function organizationEnvironment(env) {
  const origin = env.MARKET_ORGANIZATIONS_BASE_URL
  if (origin === 'https://tokensapi.ai') return { origin, name: 'production' }
  if (origin === 'https://dev.tokensapi.ai') return { origin, name: 'development' }
  return { origin: null, name: 'unconfigured' }
}
export function auditStatements(env, action, target, details, actor = ROOT_ACTOR) {
  const rule = ACTIONS[action]
  if (!rule) throw new Error('Unsupported audit action')
  const safeTarget = action === 'organizations.synced' ? organizationEnvironment(env).name : String(target)
  if (!rule[0].test(safeTarget)) throw new Error('Invalid audit target')
  const who = safeActor(actor)
  return [
    env.MARKET_DB.prepare('INSERT INTO market_audit_events(actor_kind,actor_id,organization_id,action,target,details,created_at) VALUES(?,?,?,?,?,?,?)')
      .bind(who.kind, who.id, who.organizationId, action, safeTarget, JSON.stringify(rule[1](details)), Date.now()),
    // Keep a bounded operational history. This is not a compliance audit ledger.
    env.MARKET_DB.prepare('DELETE FROM market_audit_events WHERE id NOT IN (SELECT id FROM market_audit_events ORDER BY id DESC LIMIT 5000)'),
  ]
}

export async function auditLog(env, limit = 100) {
  const { results } = await env.MARKET_DB.prepare(
    'SELECT id,actor_kind,actor_id,organization_id,action,target,details,created_at FROM market_audit_events ORDER BY id DESC LIMIT ?',
  ).bind(limit).all()
  return {
    items: results.map(row => ({
      id: row.id, action: row.action, target: row.target,
      actor: { kind: row.actor_kind, id: row.actor_id, organizationId: row.organization_id },
      details: JSON.parse(row.details), createdAt: row.created_at,
    })),
  }
}

// What this instance is connected to, for the console header. Booleans only, never a secret.
export function environment(env, organizationReady) {
  return {
    ...organizationEnvironment(env),
    ...(env.MARKET_PREVIEW_MODE ? { preview: true } : {}),
    organizationReady,
    keyDisplayReady: Boolean(env.MARKET_KEY_ENCRYPTION_SECRET),
    privateRegistryReady: registryConfig(env).ready === true,
  }
}
