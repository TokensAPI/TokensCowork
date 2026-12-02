import { invalid, pluginRow, pluginView, catalogLatestVersion } from './plugins.js'
import { validOrganizationId } from './organizations.js'
import { auditStatements } from './audit.js'
import { packageSource, packageVersions } from './plugin-notes.js'
import { RELEASE, parseVersion, compareVersions, newestFirst, rolloutBucket, rolloutCaller, pickVersion, displayNames, userView, changeRollout } from './rollouts.js'

/**
 * Staged rollout of plugin versions (T0118; agent-hub/docs/plugin-rollout-plan.md), by the rules
 * the desktop app's rollout uses (services/rollouts.js). The app reads a plugin's newest version in
 * two places -- the catalog's latestVersion (/v1/plugins) and the private Registry packument's
 * dist-tags.latest (/registry/<id>/<pkg>, /registry/by-package/<pkg>) -- and installs exactly that
 * version, so the market answers both with the version this caller may have, from one function.
 *
 * Per plugin a switch, off by default: off, every published version reaches everyone at once and
 * nothing here runs past one small read. Turning it on records the Registry's latest version then as
 * the plugin's baseline: it and every version below it count as full. Every version published
 * afterwards is a draft until the platform administrator starts offering it. A caller who may not
 * have a newer version is answered with the newest one it may have, down to the baseline.
 *
 * Only the recommendation is controlled: the packument keeps every version and its publish time
 * (pnpm's lockfile and its publish-time checks need them), and downloads are checked for the plugin
 * permission only, as before. The shared 30 s version cache (npm-version-service.js) holds the
 * Registry's own latest per package; the per-caller answer is worked out after it and never kept.
 */
const DAY = 24 * 60 * 60 * 1000
/** Accounts counted on the console: those answered within this many days. */
export const OFFER_DAYS = 7
/** An account not answered for this many days is forgotten. */
export const OFFER_RETENTION_DAYS = 90
const TABLES = { rollouts: 'plugin_release_rollouts', orgs: 'plugin_release_rollout_orgs', users: 'plugin_release_rollout_users' }
const NONE = new Map()

/** A stable version as a Registry names it (x.y.z, build metadata allowed). */
const stableRelease = value => typeof value === 'string' && parseVersion(value)?.pre === null

// plugin -> version -> 'early' | 'hold' for one subject, over the given plugins.
async function placements(env, table, column, id, pluginIds) {
  const lists = new Map()
  const { results } = await env.MARKET_DB.prepare(`SELECT plugin_id,version,kind FROM ${table} WHERE ${column}=? AND plugin_id IN (${pluginIds.map(() => '?').join(',')})`)
    .bind(id, ...pluginIds).all()
  for (const row of results) {
    if (!lists.has(row.plugin_id)) lists.set(row.plugin_id, new Map())
    lists.get(row.plugin_id).set(row.version, row.kind)
  }
  return lists
}

/**
 * The newest version this caller may have of each plugin whose switch is on, keyed by plugin id.
 * `entries` are { id, latest, has? }: `latest` is the Registry's own latest (the upper bound),
 * `has(version)` whether the Registry lists that version (the packument knows; the catalog does
 * not). Candidates are the rolling and full versions above the baseline and up to `latest`; the
 * rule picks one of them (services/rollouts.js), and a caller given none gets the baseline. The
 * percentage buckets by account and version; a caller without a resolvable account -- no Key,
 * TokensAPI down or slow -- is bucketed nowhere, named on no list, and gets full versions only.
 * Plugins whose switch is off are not in the answer.
 */
async function answers(request, env, entries) {
  const answered = new Map()
  if (!entries.length) return answered
  const { results: settings } = await env.MARKET_DB.prepare('SELECT plugin_id,baseline FROM plugin_rollout_settings').all()
  const baselines = new Map(settings.map(row => [row.plugin_id, row.baseline]))
  const governed = entries.filter(entry => baselines.has(entry.id) && stableRelease(entry.latest) && stableRelease(baselines.get(entry.id)))
  if (!governed.length) return answered
  const who = await rolloutCaller(request, env)
  const accountId = validOrganizationId(who.accountId) ? who.accountId : null
  const ids = governed.map(entry => entry.id)
  const [{ results: rows }, users, orgs] = await Promise.all([
    env.MARKET_DB.prepare(`SELECT plugin_id,version,status,percent FROM plugin_release_rollouts WHERE status IN ('rolling','full') AND plugin_id IN (${ids.map(() => '?').join(',')})`)
      .bind(...ids).all(),
    accountId ? placements(env, TABLES.users, 'user_id', accountId, ids) : NONE,
    accountId && validOrganizationId(who.organizationId) ? placements(env, TABLES.orgs, 'organization_id', who.organizationId, ids) : NONE,
  ])
  for (const entry of governed) {
    const baseline = baselines.get(entry.id)
    const has = entry.has ?? (() => true)
    const candidates = rows.filter(row => row.plugin_id === entry.id && RELEASE.test(row.version) && compareVersions(row.version, baseline) > 0
      && compareVersions(row.version, entry.latest) <= 0 && has(row.version)).sort(newestFirst)
    const picked = await pickVersion(candidates, {
      users: users.get(entry.id) ?? NONE, orgs: orgs.get(entry.id) ?? NONE, bucket: accountId ? version => rolloutBucket(accountId, version) : null,
    })
    // The Registry may have moved its latest below the baseline; nothing newer is held back then.
    answered.set(entry.id, picked ?? (compareVersions(baseline, entry.latest) < 0 ? baseline : entry.latest))
  }
  if (accountId) await recordOffers(env, accountId, answered)
  return answered
}

// The version each plugin answered this account with. A failed write never changes the answer.
async function recordOffers(env, accountId, answered, now = Date.now()) {
  try {
    await env.MARKET_DB.batch([...answered].map(([pluginId, version]) => env.MARKET_DB.prepare(`INSERT INTO plugin_release_offers(plugin_id,account_id,version,first_seen_at,last_seen_at)
      VALUES(?,?,?,?,?) ON CONFLICT(plugin_id,account_id) DO UPDATE SET version=excluded.version,last_seen_at=excluded.last_seen_at`)
      .bind(pluginId, accountId, version, now, now)))
  } catch (error) {
    console.error('recording plugin offers failed:', error?.code ?? error?.name)
  }
}

/**
 * The catalog (/v1/plugins, /roster.json): every listed plugin whose switch is on carries the
 * version this caller may have as `version` (the catalog's latestVersion). With no switch on among
 * them, the very same array comes back.
 */
export async function applyPluginRollouts(request, env, items) {
  const answered = await answers(request, env, items.filter(item => item.npm && item.version).map(item => ({ id: item.id, latest: item.version })))
  if (!answered.size) return items
  return items.map(item => answered.has(item.id) && answered.get(item.id) !== item.version ? { ...item, version: answered.get(item.id) } : item)
}

/**
 * The packument's dist-tags.latest for this caller, or undefined when the plugin's switch is off
 * (the packument then goes out as the Registry wrote it). `has(version)`: the version is listed.
 */
export async function pluginRolloutLatest(request, env, pluginId, latest, has) {
  return (await answers(request, env, [{ id: pluginId, latest, has }])).get(pluginId)
}

/** The hourly job: forgets accounts not answered for 90 days. Resolves how many were removed. */
export async function purgeStalePluginOffers(env, now = Date.now()) {
  if (!env.MARKET_DB) return 0
  const result = await env.MARKET_DB.prepare('DELETE FROM plugin_release_offers WHERE last_seen_at<?').bind(now - OFFER_RETENTION_DAYS * DAY).run()
  return result?.changes ?? result?.meta?.changes ?? 0
}

// ── The console's /api/v1/plugins/{id}/releases (platform administrator only) ───────────────

async function context(env, pluginId) {
  const plugin = await pluginRow(env, pluginId)
  if (!plugin) throw invalid('插件不存在', 404)
  const source = packageSource(env, plugin)
  const setting = await env.MARKET_DB.prepare('SELECT baseline,enabled_at FROM plugin_rollout_settings WHERE plugin_id=?').bind(pluginId).first()
  // Only a plugin installed from the private Registry: there the market answers the packument as well.
  return { plugin, source, eligible: source?.registry === 'tokenscowork', setting: setting ?? null }
}
async function registryLatest(env, ctx) {
  if (!ctx.eligible) return null
  try {
    const latest = await catalogLatestVersion(env, pluginView(ctx.plugin))
    return stableRelease(latest) ? latest : null
  } catch { return null }
}

/**
 * The plugin's switch and, when it is on, every version above the baseline, newest first: the
 * versions the Registry lists (a version without settings is a draft) and any version that has
 * settings. `offered` per version = accounts whose latest answer within OFFER_DAYS was that
 * version; `offers` lists them per version (the baseline and older included). The app does not
 * report installed plugin versions, so there is no upgraded count.
 */
export async function listPluginReleases(env, pluginId, now = Date.now()) {
  const ctx = await context(env, pluginId)
  const head = { pluginId: ctx.plugin.id, package: ctx.plugin.metadata.package ?? '', eligible: ctx.eligible, enabled: Boolean(ctx.setting),
    baseline: ctx.setting?.baseline ?? null, enabledAt: ctx.setting?.enabled_at ?? null, latest: await registryLatest(env, ctx) }
  const { results: offerRows } = await env.MARKET_DB.prepare(`SELECT version,COUNT(*) AS n FROM plugin_release_offers WHERE plugin_id=? AND last_seen_at>=?
    GROUP BY version`).bind(pluginId, now - OFFER_DAYS * DAY).all()
  const offers = { days: OFFER_DAYS, total: offerRows.reduce((sum, row) => sum + row.n, 0),
    versions: offerRows.filter(row => parseVersion(row.version)).map(row => ({ version: row.version, count: row.n })).sort(newestFirst) }
  if (!ctx.setting) return { ...head, versionsAvailable: true, items: [], offers }
  const baseline = ctx.setting.baseline
  let entries = [], versionsAvailable = true
  try { entries = await packageVersions(env, ctx.source, { fresh: true }) } catch { versionsAvailable = false }
  const [{ results: rows }, { results: orgs }, { results: users }] = await Promise.all([
    env.MARKET_DB.prepare('SELECT version,status,percent,note,created_at,updated_at FROM plugin_release_rollouts WHERE plugin_id=?').bind(pluginId).all(),
    env.MARKET_DB.prepare('SELECT version,organization_id,kind FROM plugin_release_rollout_orgs WHERE plugin_id=? ORDER BY organization_id').bind(pluginId).all(),
    env.MARKET_DB.prepare('SELECT version,user_id,kind FROM plugin_release_rollout_users WHERE plugin_id=? ORDER BY user_id').bind(pluginId).all(),
  ])
  const above = version => RELEASE.test(version) && compareVersions(version, baseline) > 0
  const published = new Map(entries.filter(entry => above(entry.version)).map(entry => [entry.version, entry]))
  const settings = new Map(rows.filter(row => above(row.version)).map(row => [row.version, row]))
  const named = await displayNames(env, [...new Set(users.map(row => row.user_id))])
  const list = (version, kind) => orgs.filter(row => row.version === version && row.kind === kind).map(row => row.organization_id)
  const people = (version, kind) => users.filter(row => row.version === version && row.kind === kind).map(row => userView(row.user_id, named))
  const offered = new Map(offers.versions.map(row => [row.version, row.count]))
  const items = [...new Set([...published.keys(), ...settings.keys()])].map(version => {
    const row = settings.get(version)
    return {
      version, status: row?.status ?? 'draft', percent: row?.percent ?? 0, note: row?.note ?? '',
      early: list(version, 'early'), hold: list(version, 'hold'), earlyUsers: people(version, 'early'), holdUsers: people(version, 'hold'),
      offered: offered.get(version) ?? 0, publishedAt: published.get(version)?.publishedAt ?? null,
      createdAt: row?.created_at ?? null, updatedAt: row?.updated_at ?? null,
    }
  }).sort(newestFirst)
  return { ...head, versionsAvailable, items, offers }
}

function versionSegment(segment) {
  let version
  try { version = decodeURIComponent(segment ?? '') } catch { version = '' }
  if (!RELEASE.test(version)) throw invalid('版本不存在', 404)
  return version
}

/** One version, as the list gives it, with the switch and the accounts per version for the estimate. */
export async function getPluginRelease(env, pluginId, segment) {
  const version = versionSegment(segment)
  const { items, ...rest } = await listPluginReleases(env, pluginId)
  const item = items.find(row => row.version === version)
  if (!rest.enabled) throw invalid('这个插件没有打开灰度发布', 409)
  if (!item) throw invalid('版本不存在', 404)
  return { ...item, pluginId: rest.pluginId, baseline: rest.baseline, offers: rest.offers }
}

/**
 * PUT /api/v1/plugins/{id}/releases { enabled }: the switch. On, the Registry's latest version is
 * read afresh and becomes the baseline (refused while it cannot be read); off, the plugin's newest
 * published version reaches everyone again. The version settings are kept either way. Setting the
 * switch to what it already is changes nothing.
 */
export async function setPluginRollout(env, pluginId, data, actor) {
  if (typeof data?.enabled !== 'boolean') throw invalid('enabled 必须是布尔值')
  const ctx = await context(env, pluginId)
  if (data.enabled === Boolean(ctx.setting)) return { ok: true, enabled: data.enabled, baseline: ctx.setting?.baseline ?? null }
  if (!data.enabled) {
    await env.MARKET_DB.batch([
      env.MARKET_DB.prepare('DELETE FROM plugin_rollout_settings WHERE plugin_id=?').bind(pluginId),
      ...auditStatements(env, 'plugin-release.disabled', pluginId, {}, actor),
    ])
    return { ok: true, enabled: false, baseline: null }
  }
  if (!ctx.eligible) throw invalid('只有从私有 Registry 安装的插件可以灰度发布', 409)
  const baseline = await registryLatest(env, ctx)
  if (!baseline) throw invalid('暂时读不到这个插件在私有 Registry 上的最新正式版，请稍后再试', 503)
  await env.MARKET_DB.batch([
    env.MARKET_DB.prepare('INSERT INTO plugin_rollout_settings(plugin_id,baseline,enabled_at) VALUES(?,?,?)').bind(pluginId, baseline, Date.now()),
    ...auditStatements(env, 'plugin-release.enabled', pluginId, { baseline }, actor),
  ])
  return { ok: true, enabled: true, baseline }
}

/**
 * PATCH /api/v1/plugins/{id}/releases/{version}: the same changes as an app version (status,
 * percent, note, the four lists). Only with the switch on, only above the baseline, and only for a
 * version the Registry lists; the version's row is created, as a draft, by its first change.
 */
export async function changePluginRelease(env, pluginId, segment, data, actor) {
  const version = versionSegment(segment)
  const ctx = await context(env, pluginId)
  if (!ctx.setting) throw invalid('这个插件没有打开灰度发布', 409)
  if (compareVersions(version, ctx.setting.baseline) <= 0) throw invalid(`${ctx.setting.baseline} 及更早的版本在打开灰度发布时已算全量，不用设置`, 409)
  let row = await env.MARKET_DB.prepare('SELECT version,status,percent,note FROM plugin_release_rollouts WHERE plugin_id=? AND version=?').bind(pluginId, version).first()
  const before = []
  if (!row) {
    let entries
    try { entries = await packageVersions(env, ctx.source, { fresh: true }) } catch { throw invalid('暂时读不到这个插件的版本列表，请稍后重试', 503) }
    if (!entries.some(entry => entry.version === version)) throw invalid('版本不存在', 404)
    row = { version, status: 'draft', percent: 0, note: '' }
    const now = Date.now()
    before.push(env.MARKET_DB.prepare("INSERT INTO plugin_release_rollouts(plugin_id,version,status,percent,note,created_at,updated_at) VALUES(?,?,'draft',0,'',?,?)")
      .bind(pluginId, version, now, now))
  }
  return changeRollout(env, { ...TABLES, scope: { plugin_id: pluginId }, audit: 'plugin-release.updated', auditTarget: `${pluginId}:${version}` }, row, data, actor, before)
}
