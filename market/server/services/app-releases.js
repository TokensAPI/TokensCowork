import { reply } from '../http/response.js'
import { validOrganizationId } from './organizations.js'
import { invalid } from './plugins.js'
import { auditStatements } from './audit.js'
import { APP_RELEASES_URL, releaseList, releaseEntry, releaseVersion, briefInfo, fullInfo, baseOf } from './app-release-notes.js'
import { RELEASE, CLIENT_VERSION, parseVersion as parse, compareVersions, newestFirst, rolloutBucket, rolloutCaller as caller, pickVersion,
  displayNames, userView, noteOK, changeRollout } from './rollouts.js'

export { APP_RELEASES_URL, compareVersions, rolloutBucket }

/**
 * Staged rollout of desktop app versions (agent-hub/docs/app-rollout-plan.md, sections 4 and 6).
 * The update plugin asks GET /v1/app/update which version it is offered and finds that version's
 * installer on GitHub Releases itself; this service only answers "which version", and records each
 * installation's current version so the console can count installs.
 */
const DAY = 24 * 60 * 60 * 1000
/** Installs counted on the console: those that checked for updates within this many days. */
export const ACTIVE_DAYS = 7
/** An installation not seen for this many days is forgotten. */
export const INSTALLATION_RETENTION_DAYS = 90

const INSTALLATION = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu
const PLATFORM = /^[a-z0-9_]{1,16}$/u

// version -> 'early' | 'hold' for one subject.
async function placements(env, table, column, id) {
  const lists = new Map()
  if (!id) return lists
  const { results } = await env.MARKET_DB.prepare(`SELECT version,kind FROM ${table} WHERE ${column}=?`).bind(id).all()
  for (const row of results) lists.set(row.version, row.kind)
  return lists
}

/**
 * The version offered to one caller: the highest rolling or full version above `current` that the
 * rules give it. Per version, in order (a user's setting before their organization's):
 *   1. the caller's account on its user hold list: not offered;
 *   2. the account on its user early list: offered;
 *   3. the caller's organization on its hold list: not offered;
 *   4. the organization on its early list: offered;
 *   5. anyone else: offered when the installation's bucket is below the percentage.
 * A manual check ("检查更新") follows exactly the same rules as the background check, so what the
 * console shows is everything the app can be given; `manual` is still accepted and recorded by
 * callers but changes nothing. Only a download from the download page is outside this control.
 * A call without a Key has neither account nor organization and goes straight to 5. Drafts and
 * paused versions reach nobody.
 */
export async function offeredVersion(env, { current, installationId, organizationId, accountId = null, manual }) {
  return pickAppVersion(env, { current, organizationId, accountId }, version => rolloutBucket(installationId, version))
}

/**
 * 0.5 / TokensHarness installations step through 0.7.x first: 0.8 (the official DeepSeek Harness base) migrates
 * only the 0.7 data layout, so a caller below 0.7.0 is offered nothing from 0.8.0 on. An unknown current
 * version ('0.0.0': the console's 「按人看」, a feed request without a version header) is not capped.
 */
export const STEPPING_STONE = { below: '0.7.0', before: '0.8.0' }
export function steppingStoneAllows(current, version) {
  const old = compareVersions(current, '0.0.0') > 0 && compareVersions(current, STEPPING_STONE.below) < 0
  return !old || compareVersions(version, STEPPING_STONE.before) < 0
}

// The rule behind offeredVersion, with the bucket given: an installation's, or for the console's
// 「按人看」 () => 0 (the most a subject could get) and null (what it gets whatever its bucket).
// `eligible` narrows the versions further (the official-base feed: only versions it can serve).
export async function pickAppVersion(env, { current, organizationId, accountId = null }, bucket, eligible = () => true) {
  const { results } = await env.MARKET_DB.prepare("SELECT version,status,percent FROM app_release_rollouts WHERE status IN ('rolling','full')").all()
  const candidates = results.filter(row => RELEASE.test(row.version) && compareVersions(row.version, current) > 0
    && steppingStoneAllows(current, row.version) && eligible(row.version)).sort(newestFirst)
  if (!candidates.length) return null
  const [users, orgs] = await Promise.all([
    placements(env, 'app_release_rollout_users', 'user_id', validOrganizationId(accountId) ? accountId : null),
    placements(env, 'app_release_rollout_orgs', 'organization_id', organizationId),
  ])
  return pickVersion(candidates, { users, orgs, bucket })
}

/**
 * For the console's 「按人看」: the app versions whose lists name this account or this organization
 * (`via` says which), and the version the rules give it now -- `certain` whatever the installation's
 * bucket (early lists and full versions), `possible` at most (a percentage counted as reaching it).
 * An installation's bucket is per device, so for a person the answer is a range.
 */
export async function appRolloutsFor(env, { accountId = null, organizationId = null }) {
  const [{ results: rows }, { results: orgs }, { results: users }] = await Promise.all([
    env.MARKET_DB.prepare('SELECT version,status,percent FROM app_release_rollouts').all(),
    validOrganizationId(organizationId)
      ? env.MARKET_DB.prepare('SELECT version,kind FROM app_release_rollout_orgs WHERE organization_id=?').bind(organizationId).all() : { results: [] },
    validOrganizationId(accountId)
      ? env.MARKET_DB.prepare('SELECT version,kind FROM app_release_rollout_users WHERE user_id=?').bind(accountId).all() : { results: [] },
  ])
  const byVersion = new Map(rows.map(row => [row.version, row]))
  const listed = (list, via) => list.filter(row => byVersion.has(row.version))
    .map(row => ({ version: row.version, status: byVersion.get(row.version).status, percent: byVersion.get(row.version).percent, kind: row.kind, via }))
  const subject = { current: '0.0.0', organizationId, accountId }
  const [certain, possible] = await Promise.all([pickAppVersion(env, subject, null), pickAppVersion(env, subject, () => 0)])
  return { lists: [...listed(users, 'user'), ...listed(orgs, 'organization')].sort(newestFirst), version: { certain, possible } }
}

function query(url, name, pattern, required) {
  const value = url.searchParams.get(name)
  if (value === null || value === '') {
    if (required) throw invalid(`缺少 ${name}`)
    return ''
  }
  if (value.length > 64 || !pattern.test(value)) throw invalid(`${name} 无效`)
  return value
}

/** GET /v1/app/update?version=&platform=&arch=&manual=1, header X-Installation-Id; anonymous, never cached. */
export async function appUpdateRoute(request, env, url) {
  if (request.method !== 'GET') return reply({ error: 'method not allowed' }, 405)
  if (!env.MARKET_DB) return reply({ error: '市场数据库未配置' }, 503)
  try {
    const installation = request.headers.get('x-installation-id') ?? ''
    if (!INSTALLATION.test(installation)) throw invalid('缺少或无效的 X-Installation-Id（应为 UUID）')
    const installationId = installation.toLowerCase()
    const current = query(url, 'version', CLIENT_VERSION, true).replace(/^v/u, '')
    const platform = query(url, 'platform', PLATFORM, false), arch = query(url, 'arch', PLATFORM, false)
    const manual = url.searchParams.get('manual') === '1'
    const who = await caller(request, env)
    const version = await offeredVersion(env, { current, installationId, organizationId: who.organizationId, accountId: who.accountId, manual })
    await recordInstallation(env, { installationId, current, platform, arch, accountId: who.accountId, offered: version })
    return reply({ version })
  } catch (error) {
    if (error?.status === 400) return reply({ error: error.message }, 400)
    return reply({ error: '更新服务暂时不可用' }, 503)
  }
}

// The installation as this check described it. A failed write never changes the answer.
export async function recordInstallation(env, { installationId, current, platform, arch, accountId, offered }, now = Date.now()) {
  try {
    await env.MARKET_DB.prepare(`INSERT INTO app_installations(installation_id,version,platform,arch,account_id,offered_version,first_seen_at,last_seen_at)
      VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(installation_id) DO UPDATE SET version=excluded.version,platform=excluded.platform,arch=excluded.arch,
      account_id=COALESCE(excluded.account_id,app_installations.account_id),offered_version=excluded.offered_version,last_seen_at=excluded.last_seen_at`)
      .bind(installationId, current, platform, arch, accountId, offered, now, now).run()
  } catch (error) {
    console.error('recording an app installation failed:', error?.code ?? error?.name)
  }
}

/** The hourly job: forgets installations not seen for 90 days. Resolves how many were removed. */
export async function purgeStaleInstallations(env, now = Date.now()) {
  if (!env.MARKET_DB) return 0
  const result = await env.MARKET_DB.prepare('DELETE FROM app_installations WHERE last_seen_at<?').bind(now - INSTALLATION_RETENTION_DAYS * DAY).run()
  return result?.changes ?? result?.meta?.changes ?? 0
}

// ── The console's /api/v1/app-releases (platform administrator only) ─────────────────────────

/**
 * Every rollout, newest version first, with its lists and counts, and the installs per version.
 * `early` / `hold` are organization ids; `earlyUsers` / `holdUsers` are users ({ id, name,
 * organization? }). Counts are over installations that checked within ACTIVE_DAYS: `upgraded` =
 * those now running the version; `offered` = those plus those whose latest check was answered with
 * it and that have not installed it yet.
 */
export async function listAppReleases(env, now = Date.now()) {
  const since = now - ACTIVE_DAYS * DAY
  const [{ results: rows }, { results: orgs }, { results: users }, { results: installed }, { results: pending }] = await Promise.all([
    env.MARKET_DB.prepare('SELECT version,status,percent,note,created_at,updated_at FROM app_release_rollouts').all(),
    env.MARKET_DB.prepare('SELECT version,organization_id,kind FROM app_release_rollout_orgs ORDER BY organization_id').all(),
    env.MARKET_DB.prepare('SELECT version,user_id,kind FROM app_release_rollout_users ORDER BY user_id').all(),
    env.MARKET_DB.prepare('SELECT version,COUNT(*) AS n FROM app_installations WHERE last_seen_at>=? GROUP BY version').bind(since).all(),
    env.MARKET_DB.prepare(`SELECT offered_version AS version,COUNT(*) AS n FROM app_installations
      WHERE last_seen_at>=? AND offered_version IS NOT NULL AND offered_version<>version GROUP BY offered_version`).bind(since).all(),
  ])
  const installs = new Map(installed.map(row => [row.version, row.n]))
  const waiting = new Map(pending.map(row => [row.version, row.n]))
  const named = await displayNames(env, [...new Set(users.map(row => row.user_id))])
  const list = (version, kind) => orgs.filter(row => row.version === version && row.kind === kind).map(row => row.organization_id)
  const people = (version, kind) => users.filter(row => row.version === version && row.kind === kind).map(row => userView(row.user_id, named))
  // Released versions (x.y.z) one row each; rehearsal and other test builds (x.y.z-…) as one count.
  const versions = installed.filter(row => RELEASE.test(row.version)).map(row => ({ version: row.version, count: row.n })).sort(newestFirst)
  const testBuilds = installed.filter(row => !RELEASE.test(row.version)).reduce((sum, row) => sum + row.n, 0)
  return {
    items: rows.map(row => ({
      version: row.version, base: baseOf(row.version), status: row.status, percent: row.percent, note: row.note,
      early: list(row.version, 'early'), hold: list(row.version, 'hold'),
      earlyUsers: people(row.version, 'early'), holdUsers: people(row.version, 'hold'),
      offered: (installs.get(row.version) ?? 0) + (waiting.get(row.version) ?? 0), upgraded: installs.get(row.version) ?? 0,
      createdAt: row.created_at, updatedAt: row.updated_at,
    })).sort(newestFirst),
    installations: { days: ACTIVE_DAYS, total: installed.reduce((sum, row) => sum + row.n, 0), versions, testBuilds },
  }
}

/** One rollout, as the list gives it, with the installs per version for the estimate. */
export async function getAppRelease(env, version) {
  const { items, installations } = await listAppReleases(env)
  const item = RELEASE.test(version ?? '') ? items.find(row => row.version === version) : null
  if (!item) throw invalid('版本不存在', 404)
  return { ...item, installations }
}

async function rollout(env, version) {
  const row = RELEASE.test(version ?? '') ? await env.MARKET_DB.prepare('SELECT version,status,percent,note FROM app_release_rollouts WHERE version=?').bind(version).first() : null
  if (!row) throw invalid('版本不存在', 404)
  return row
}

/** A new rollout, as a draft nobody is offered yet. */
export async function createAppRelease(env, data, actor) {
  const version = typeof data?.version === 'string' ? data.version.trim().replace(/^v/u, '') : ''
  if (!RELEASE.test(version)) throw invalid('版本号须为稳定版格式 x.y.z')
  if (!noteOK(data?.note)) throw invalid('备注最多 200 字')
  if (await env.MARKET_DB.prepare('SELECT 1 FROM app_release_rollouts WHERE version=?').bind(version).first()) throw invalid('该版本已存在', 409)
  const now = Date.now()
  await env.MARKET_DB.batch([
    env.MARKET_DB.prepare("INSERT INTO app_release_rollouts(version,status,percent,note,created_at,updated_at) VALUES(?,'draft',0,?,?,?)")
      .bind(version, (data.note ?? '').trim(), now, now),
    ...auditStatements(env, 'app-release.created', version, {}, actor),
  ])
  return { ok: true, version }
}

/**
 * Any of status, percent, note, the two organization lists (early, hold) and the two user lists
 * (earlyUsers, holdUsers), each list replaced as a whole. Full means 100 %; a version that has been
 * offered cannot go back to draft. One organization, or one user, is on at most one list.
 */
export async function changeAppRelease(env, version, data, actor) {
  const row = await rollout(env, version)
  return changeRollout(env, { rollouts: 'app_release_rollouts', orgs: 'app_release_rollout_orgs', users: 'app_release_rollout_users',
    audit: 'app-release.updated', auditTarget: row.version }, row, data, actor)
}

/** Only a draft can be removed; a version that has been offered is paused instead. */
export async function deleteAppRelease(env, version, actor) {
  const row = await rollout(env, version)
  if (row.status !== 'draft') throw invalid('只有草稿可以删除；已开始发布的版本请暂停', 409)
  await env.MARKET_DB.batch([
    env.MARKET_DB.prepare('DELETE FROM app_release_rollouts WHERE version=?').bind(row.version),
    ...auditStatements(env, 'app-release.deleted', row.version, {}, actor),
  ])
  return { ok: true }
}

// Each published stable-format version once (the first entry of a tag wins), newest first.
function publishedVersions(list) {
  const seen = new Set()
  return list.filter(entry => {
    const version = releaseVersion(entry)
    if (!version || seen.has(version)) return false
    seen.add(version)
    return true
  }).sort((a, b) => compareVersions(releaseVersion(b), releaseVersion(a)))
}

/** The versions on GitHub Releases, to pick from when creating a rollout; always read afresh; 503 when unreadable (the console then takes a typed version). */
export async function availableAppReleases(env) {
  let list
  try { list = await releaseList(env, { fresh: true }) } catch { throw invalid('GitHub 发布列表暂时读不到，请直接填写版本号', 503) }
  return { items: publishedVersions(list).slice(0, 50).map(entry => ({ version: releaseVersion(entry), base: baseOf(releaseVersion(entry)), prerelease: entry.prerelease === true,
    publishedAt: typeof entry.published_at === 'string' ? entry.published_at : null })) }
}

/** Each published version's line for the list of rollouts: pre-release or not, the date, the summary. 503 when the list is unreadable. */
export async function appReleaseInfos(env) {
  return { items: publishedVersions(await releaseList(env)).slice(0, 100).map(briefInfo) }
}

/** What the detail page shows about one version; 404 when GitHub has no such release, 503 when the list is unreadable. */
export async function appReleaseInfo(env, version) {
  if (!RELEASE.test(version ?? '')) throw invalid('版本号须为稳定版格式 x.y.z')
  const entry = releaseEntry(await releaseList(env), version)
  if (!entry) throw invalid(`GitHub 发布列表里没有 v${version}`, 404)
  return fullInfo(entry)
}
