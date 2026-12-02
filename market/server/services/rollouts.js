import { bearer } from '../http/request.js'
import { resolveIdentity, organizationProviderReady, validOrganizationId, userSearchReady, tokensApiUser } from './organizations.js'
import { invalid } from './plugins.js'
import { auditStatements } from './audit.js'
import { userNames } from './users.js'

/**
 * The staged-rollout rules shared by desktop app versions (services/app-releases.js) and plugin
 * versions (services/plugin-releases.js): the version order, the fixed buckets, who the caller is,
 * the order the lists are read in, the names on the lists, and the console's writes to one version.
 * Each side keeps its own tables and decides which versions are candidates; the rule that picks one
 * of them for a caller is this one.
 */
export const STATUSES = ['draft', 'rolling', 'paused', 'full']
const MAX_ORGANIZATIONS = 500
const MAX_USERS = 500
/** How long a rollout waits for TokensAPI to name the Key's account and organization before going on without them. */
const IDENTITY_WAIT_MS = 3000

// A rollout is for a stable version only; a client may run a pre-release (0.8.0-rc.1 < 0.8.0).
export const RELEASE = /^(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})$/u
export const CLIENT_VERSION = /^v?(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})(?:-([0-9A-Za-z.-]{1,40}))?(?:\+[0-9A-Za-z.-]{1,40})?$/u

export function parseVersion(version) {
  const match = CLIENT_VERSION.exec(version)
  return match && { core: [Number(match[1]), Number(match[2]), Number(match[3])], pre: match[4] ?? null }
}
/** Negative, zero or positive as a is lower, equal or higher. A pre-release is below its release; pre-releases of one release compare equal. */
export function compareVersions(a, b) {
  const x = parseVersion(a), y = parseVersion(b)
  for (let i = 0; i < 3; i++) if (x.core[i] !== y.core[i]) return x.core[i] - y.core[i]
  return (x.pre === null ? 1 : 0) - (y.pre === null ? 1 : 0)
}
export const newestFirst = (a, b) => compareVersions(b.version, a.version)

/**
 * A fixed 0-99 bucket for one subject and one version: the version is in the hash, so each version
 * reaches a different first group. The app's subject is the installation, a plugin's the account.
 */
export async function rolloutBucket(subject, version) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${subject}:${version}`))
  return new DataView(digest).getUint32(0) % 100
}

// Who the Key belongs to, by the same Key -> account -> organization lookup the plugin permissions
// use (cached a minute per Key). No Key, no provider, an upstream failure or a slow answer all mean
// "nobody": a rollout never fails or stalls on TokensAPI.
export const NOBODY = Object.freeze({ organizationId: null, accountId: null })
export async function rolloutCaller(request, env) {
  const key = bearer(request)
  if (!key || !organizationProviderReady(env)) return NOBODY
  let timer
  try {
    const identity = await Promise.race([resolveIdentity(key, env), new Promise(done => { timer = setTimeout(() => done(null), IDENTITY_WAIT_MS) })])
    return { organizationId: identity?.organization?.id ?? null, accountId: identity?.user?.id ?? null }
  } catch { return NOBODY } finally { clearTimeout(timer) }
}

/**
 * The version one caller is offered among `candidates` (rolling or full rows, newest first), or
 * null. Per version, in order (a user's setting before their organization's):
 *   1. the caller's account on the version's user hold list: not offered;
 *   2. the account on its user early list: offered;
 *   3. the caller's organization on its hold list: not offered;
 *   4. the organization on its early list: offered;
 *   5. anyone else: offered when the version is full, or when the caller's bucket is below the
 *      percentage. `bucket` (version -> 0-99) is null for a caller that cannot be bucketed, who
 *      then gets full versions only.
 * `users` and `orgs` map version -> 'early' | 'hold' for this caller.
 */
export async function pickVersion(candidates, { users, orgs, bucket }) {
  for (const row of candidates) {
    const kind = users.get(row.version) ?? orgs.get(row.version)
    if (kind === 'hold') continue
    if (kind === 'early') return row.version
    const percent = row.status === 'full' ? 100 : row.percent
    if (percent >= 100) return row.version
    if (percent > 0 && bucket && await bucket(row.version) < percent) return row.version
  }
  return null
}

// Display names (and the organization TokensAPI places each in) for the users on the lists, by the
// console's usual lookup (directory first, then TokensAPI, cached). A name is a convenience: a
// lookup that fails leaves the user unnamed and never fails the list.
export async function displayNames(env, ids) {
  const named = new Map()
  for (let i = 0; i < ids.length; i += 100) {
    try {
      for (const item of (await userNames(env, ids.slice(i, i + 100))).items) named.set(item.id, item)
    } catch (error) {
      console.warn('naming rollout users failed:', error?.message)
    }
  }
  return named
}
export function userView(id, named) {
  const user = named.get(id)
  return { id, name: user?.name ?? null, ...(user && 'organization' in user ? { organization: user.organization } : {}) }
}

export const noteOK = value => value === undefined || (typeof value === 'string' && value.length <= 200)

function idList(value, name, limit, noun) {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.length > limit || !value.every(validOrganizationId) || new Set(value).size !== value.length)
    throw invalid(`${name} 必须是不重复的${noun}号列表，最多 ${limit} 个`)
  return value
}

// A user put on a list must be someone: in the market's user directory, or known to TokensAPI.
// When neither can say, the save is refused with the reason rather than storing a number nobody
// can check.
async function checkUser(env, id) {
  if (await env.MARKET_DB.prepare('SELECT 1 FROM market_users WHERE id=?').bind(id).first()) return
  if (!userSearchReady(env)) throw invalid(`用户 #${id} 不在「用户」名录里，且未配置 TokensAPI 用户搜索，无法核对`)
  let user
  try { user = await tokensApiUser(env, id) } catch { throw invalid(`暂时无法向 TokensAPI 核对用户 #${id}，请稍后再试`, 503) }
  if (!user) throw invalid(`TokensAPI 中没有用户 #${id}`)
}

/**
 * One version's change from the console: any of status, percent, note, the two organization lists
 * (early, hold) and the two user lists (earlyUsers, holdUsers), each list replaced as a whole. Full
 * means 100 %; a version that has been offered cannot go back to draft. One organization, or one
 * user, is on at most one list.
 *
 * `target` names where the version lives: its tables (`rollouts`, `orgs`, `users`), the columns
 * besides `version` that address it (`scope`, e.g. { plugin_id }), and the activity-log action and
 * target. `row` is the version as it is now; `before` are statements run first in the same batch.
 */
export async function changeRollout(env, target, row, data, actor, before = []) {
  const fields = ['status', 'percent', 'note', 'early', 'hold', 'earlyUsers', 'holdUsers'].filter(name => data?.[name] !== undefined)
  if (!fields.length) throw invalid('请提供 status、percent、note、early、hold、earlyUsers 或 holdUsers')
  if (data.status !== undefined && !STATUSES.includes(data.status)) throw invalid('status 只能是 draft、rolling、paused 或 full')
  if (data.status === 'draft' && row.status !== 'draft') throw invalid('已开始发布的版本不能改回草稿，可以暂停', 409)
  if (data.percent !== undefined && !(Number.isInteger(data.percent) && data.percent >= 0 && data.percent <= 100)) throw invalid('比例须为 0-100 的整数')
  if (!noteOK(data.note)) throw invalid('备注最多 200 字')
  const early = idList(data.early, 'early', MAX_ORGANIZATIONS, '组织'), hold = idList(data.hold, 'hold', MAX_ORGANIZATIONS, '组织')
  const earlyUsers = idList(data.earlyUsers, 'earlyUsers', MAX_USERS, '用户'), holdUsers = idList(data.holdUsers, 'holdUsers', MAX_USERS, '用户')
  const status = data.status ?? row.status
  if (status === 'full' && data.percent !== undefined && data.percent !== 100) throw invalid('全量的比例固定为 100')
  const percent = status === 'full' ? 100 : data.percent ?? row.percent
  const columns = [...Object.keys(target.scope ?? {}), 'version']
  const keys = [...Object.values(target.scope ?? {}), row.version]
  const where = columns.map(column => `${column}=?`).join(' AND ')
  const [{ results: current }, { results: currentUsers }] = await Promise.all([
    env.MARKET_DB.prepare(`SELECT organization_id,kind FROM ${target.orgs} WHERE ${where}`).bind(...keys).all(),
    env.MARKET_DB.prepare(`SELECT user_id,kind FROM ${target.users} WHERE ${where}`).bind(...keys).all(),
  ])
  const finalEarly = early ?? current.filter(o => o.kind === 'early').map(o => o.organization_id)
  const finalHold = hold ?? current.filter(o => o.kind === 'hold').map(o => o.organization_id)
  if (finalEarly.some(id => finalHold.includes(id))) throw invalid('同一个组织不能同时在先发和暂缓名单里')
  const finalEarlyUsers = earlyUsers ?? currentUsers.filter(u => u.kind === 'early').map(u => u.user_id)
  const finalHoldUsers = holdUsers ?? currentUsers.filter(u => u.kind === 'hold').map(u => u.user_id)
  if (finalEarlyUsers.some(id => finalHoldUsers.includes(id))) throw invalid('同一个用户不能同时在先发和暂缓名单里')
  for (const id of [...(early ?? []), ...(hold ?? [])]) {
    if (!await env.MARKET_DB.prepare('SELECT 1 FROM market_organizations WHERE id=?').bind(id).first()) throw invalid(`组织 #${id} 未登记`)
  }
  // Only users new to this version's lists are checked, so a later save never fails on TokensAPI.
  const listed = new Set(currentUsers.map(u => u.user_id))
  for (const id of [...(earlyUsers ?? []), ...(holdUsers ?? [])]) if (!listed.has(id)) await checkUser(env, id)
  // A subject's two lists are rewritten together when either changes, so one moved from one list
  // to the other never meets itself on the table's key.
  const marks = columns.map(() => '?').join(',')
  const rewrite = (table, column, earlyIds, holdIds) => [
    env.MARKET_DB.prepare(`DELETE FROM ${table} WHERE ${where}`).bind(...keys),
    ...earlyIds.map(id => env.MARKET_DB.prepare(`INSERT INTO ${table}(${columns.join(',')},${column},kind) VALUES(${marks},?,'early')`).bind(...keys, id)),
    ...holdIds.map(id => env.MARKET_DB.prepare(`INSERT INTO ${table}(${columns.join(',')},${column},kind) VALUES(${marks},?,'hold')`).bind(...keys, id)),
  ]
  const orgLists = early || hold ? rewrite(target.orgs, 'organization_id', finalEarly, finalHold) : []
  const userLists = earlyUsers || holdUsers ? rewrite(target.users, 'user_id', finalEarlyUsers, finalHoldUsers) : []
  // The activity log tells the lists apart: organizations as earlyCount / holdCount (as before),
  // users as earlyUserCount / holdUserCount once a version has or had any.
  const users = earlyUsers || holdUsers || finalEarlyUsers.length || finalHoldUsers.length
    ? { earlyUserCount: finalEarlyUsers.length, holdUserCount: finalHoldUsers.length } : {}
  await env.MARKET_DB.batch([
    ...before,
    env.MARKET_DB.prepare(`UPDATE ${target.rollouts} SET status=?,percent=?,note=?,updated_at=? WHERE ${where}`)
      .bind(status, percent, data.note === undefined ? row.note : data.note.trim(), Date.now(), ...keys),
    ...orgLists,
    ...userLists,
    ...auditStatements(env, target.audit, target.auditTarget, { status, percent, earlyCount: finalEarly.length, holdCount: finalHold.length, ...users }, actor),
  ])
  return { ok: true }
}
