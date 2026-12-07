import { invalid } from './plugins.js'
import { getOrganization, tokensApiUser, validOrganizationId } from './organizations.js'
import { appRolloutsFor } from './app-releases.js'
import { pluginRolloutsFor } from './plugin-releases.js'

/**
 * The console's 「按人看」 (read-only): which staged-rollout lists one organization or one user is on
 * -- the desktop app's and every plugin's -- and the version each rollout gives it now. Nothing is
 * decided here: the lists are the market's tables and the versions come from the rules the app's
 * update check and the plugin catalog answer with (services/rollouts.js, through app-releases.js
 * and plugin-releases.js).
 */

/** GET /api/v1/organizations/{id}/rollouts: the organization, as any member named on no user list. */
export async function organizationRollouts(env, id) {
  const organization = await getOrganization(env, id)
  const subject = { accountId: null, organizationId: id }
  const [app, plugins] = await Promise.all([appRolloutsFor(env, subject), pluginRolloutsFor(env, subject)])
  return { subject: { kind: 'organization', id, name: organization.name, organization: null }, notice: null, app, plugins }
}

/**
 * GET /api/v1/users/{id}/rollouts: the user and, when TokensAPI says which, their organization's
 * lists too (a user's setting comes before their organization's, as in the rules). A user unknown to
 * both the directory and TokensAPI is 404; when TokensAPI cannot be asked, only the user's own lists
 * count and `notice` says so.
 */
export async function userRollouts(env, id) {
  if (!validOrganizationId(id)) throw invalid('用户号无效')
  const row = await env.MARKET_DB.prepare('SELECT id,name FROM market_users WHERE id=?').bind(id).first()
  let account = null, notice = null
  try { account = await tokensApiUser(env, id) } catch (error) {
    if (!row) throw error
    notice = `${error.message}，查不到所属组织，只按该用户自己的名单计算。`
  }
  if (!row && !account) throw invalid(`TokensAPI 中没有用户 #${id}`, 404)
  if (row && !account && !notice) notice = 'TokensAPI 中查不到该用户，只按该用户自己的名单计算。'
  const organizationId = account?.organizationId ?? null
  const org = organizationId ? await env.MARKET_DB.prepare('SELECT name FROM market_organizations WHERE id=?').bind(organizationId).first() : null
  const subject = { accountId: id, organizationId }
  const [app, plugins] = await Promise.all([appRolloutsFor(env, subject), pluginRolloutsFor(env, subject)])
  return {
    subject: { kind: 'user', id, name: row?.name ?? account.name, organization: organizationId ? { id: organizationId, name: org?.name ?? null } : null },
    notice, app, plugins,
  }
}
