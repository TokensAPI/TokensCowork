import { reply } from '../http/response.js'
import { body, bearer, bytes } from '../http/request.js'
import { resolvePrincipal, isPlatform, login, logout } from '../services/auth.js'
import { adminLoginWait, recordAdminLoginFailure, clearAdminLoginFailures } from '../security/admin-login-limit.js'
import { pluginRows, pluginRow, pluginView, pluginGrants, pluginPage, pluginIndex, noGrants, createPlugin, changePlugin, setPluginAccess, subjectGrants, setSubjectGrants, productComponents, publisher, invalid } from '../services/plugins.js'
import { listOrganizations, getOrganization, saveOrganization, syncOrganizations, organizationProviderReady, organizationSessionReady, searchUsers, searchOrganizationMembers, lookupOrganizations } from '../services/organizations.js'
import { organizationPlugins, setOrganizationPlugin } from '../services/access.js'
import { listKeys, getKey, addKey, updateKey, deleteKey, lookupKeys } from '../services/keys.js'
import { listUsers, getUser, saveUser, deleteUser, userAccess, userNames, lookupDirectoryUsers } from '../services/users.js'
import { auditLog, environment } from '../services/audit.js'
import { listSessionLogs, exportSessionLogs, sessionLogExport, sessionLogDetail, sessionLogRaw, deleteSessionLog, deleteSessionLogs, annotateSessionLog, sessionLogSettings, saveSessionLogSettings, sessionLogValues } from '../services/session-logs.js'
import { sessionLogExportOwner } from '../services/session-log-exports.js'
import { npmPackage } from '../integrations/npm-registry.js'
import { isPrivateNpmReference, privateNpmPackage } from '../private-registry/package.mjs'
import { resolveNpmVersions } from '../services/npm-version-service.js'
import { selectCatalogSources } from '../services/catalog-source-service.js'
import { DOC_BODY_LIMIT, listPluginDocs, createPluginDoc, updatePluginDoc, deletePluginDoc } from '../services/docs.js'
import { ICON_BODY_LIMIT, setPluginIcon, deletePluginIcon, iconVersions, iconPath } from '../services/icons.js'
import { MAX_DOC_IMAGE_BYTES, listDocImages, uploadDocImage, deleteDocImage } from '../services/doc-images.js'
import { NOTES_BODY_LIMIT, listPluginNotes, getPluginNote, savePluginNote } from '../services/plugin-notes.js'
import { listPluginReleases, getPluginRelease, setPluginRollout, changePluginRelease, summarizePluginReleases } from '../services/plugin-releases.js'
import { organizationRollouts, userRollouts } from '../services/subject-rollouts.js'
import { modelPolicyView, createModelRule, changeModelRule, deleteModelRule, setModelsKey, clearModelsKey,
  createReasoningRule, changeReasoningRule, deleteReasoningRule, saveModelPreferences } from '../services/model-policy.js'
import { listAppReleases,getAppRelease, createAppRelease, changeAppRelease, deleteAppRelease, availableAppReleases, appReleaseInfos, appReleaseInfo } from '../services/app-releases.js'

// The market's one management API, /api/v1. The console and TokensAPI's backend call the same
// routes: a Bearer admin token is the platform administrator; a console session cookie is the
// platform or an organization administrator. Cookie writes must come from this origin, which with
// SameSite=Strict leaves no cross-site request surface.
const LOGIN_SCOPE = 'market-admin-login'
const API_SCOPE = 'market-service-api'
const LIFECYCLE = ['publish', 'archive', 'trash', 'restore', 'purge']
const SYNC_CODES = /^(HTTP_[0-9]{3}|TIMEOUT|INVALID_JSON|TRANSPORT_TYPE_ERROR|FETCH_BINDING|CACHE_OPTION|REDIRECT|HEADER|INVALID_RESPONSE)$/u

const limited = wait => reply({ error: '尝试次数过多，请稍后再试', retryAfter: wait }, 429, { 'retry-after': String(wait) })
const sameOrigin = (request, url) => request.headers.get('origin') === url.origin
async function payload(request, limit) {
  if (!request.body) return {}
  try { return await body(request, limit) } catch { throw invalid(limit ? '请求格式无效或内容过长' : '请求格式无效或超过 16 KB') }
}
const onlyPlatform = principal => { if (!isPlatform(principal)) throw invalid('只有平台管理员可以执行此操作', 403) }
// An organization administrator reaches its own organization and nothing else.
function organizationId(principal, segment) {
  const id = /^[1-9][0-9]{0,15}$/u.test(segment ?? '') ? Number(segment) : 0
  if (!Number.isSafeInteger(id) || id <= 0) throw invalid('组织无效')
  if (!isPlatform(principal) && principal.organizationId !== id) throw invalid('无权管理该组织', 403)
  return id
}
const userId = segment => /^[1-9][0-9]{0,15}$/u.test(segment ?? '') && Number.isSafeInteger(Number(segment)) ? Number(segment) : 0
// What one organization, Key or user holds, read or replaced as a whole.
async function grants(request, env, method, kind, subject, actor) {
  methods(method, ['GET', 'PUT'])
  return method === 'GET' ? subjectGrants(env, kind, subject) : setSubjectGrants(env, kind, subject, await payload(request), actor)
}
function searchKeyword(url) {
  const keyword = url.searchParams.get('keyword') ?? ''
  if (!keyword.trim() || keyword.length > 100) throw invalid('请输入 1-100 个字符的搜索词')
  return keyword.trim()
}
function userLookup(url, env) {
  const keyword = searchKeyword(url)
  const page = Number(url.searchParams.get('page') || '1')
  if (!Number.isSafeInteger(page) || page < 1 || page > 1000) throw invalid('页码无效')
  return searchUsers(env, keyword, page)
}
// One page of a directory for a picker: an optional keyword (at most 100 characters) and a bounded page.
function lookupQuery(url) {
  const keyword = (url.searchParams.get('keyword') ?? '').trim()
  if (keyword.length > 100) throw invalid('搜索词最多 100 个字符')
  const page = Number(url.searchParams.get('page') || '1')
  const pageSize = Number(url.searchParams.get('pageSize') || '20')
  if (!Number.isSafeInteger(page) || page < 1 || page > 10000) throw invalid('页码无效')
  if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 50) throw invalid('每页条数须为 1-50')
  return { keyword, page, pageSize }
}
const methods = (method, allowed) => { if (!allowed.includes(method)) throw invalid('method not allowed', 405) }

async function session(request, env, url, principal) {
  if (!principal) return { authenticated: false, tokensapiLogin: organizationSessionReady(env) }
  const org = principal.organizationId
    ? await env.MARKET_DB.prepare('SELECT name FROM market_organizations WHERE id=?').bind(principal.organizationId).first()
    : null
  return {
    authenticated: true, role: principal.role, organizationId: principal.organizationId,
    organizationName: org?.name ?? null, userId: principal.role === 'organization' ? principal.actor.id : null,
    ...(isPlatform(principal) ? { environment: environment(env, organizationProviderReady(env)) } : {}),
  }
}

// A plugin row as the console lists it: its effective source, live npm latest, grants and icon.
// The icon address is the one the catalog and the docs center use, from the same table.
async function listed(env, rows, grants) {
  const items = rows.map(pluginView)
  const [resolved, icons] = await Promise.all([resolveNpmVersions(selectCatalogSources(items, env, true), env), iconVersions(env)])
  return resolved.map((item, i) => ({ ...item, registry: items[i].registry, effectiveRegistry: item.registry ?? 'npm',
    access: grants.get(item.id) ?? noGrants(), icon: icons.has(item.id) ? iconPath(item.id, icons.get(item.id)) : null }))
}
// GET /plugins: everything (TokensAPI and scripts, unchanged); with any of page, pageSize, stage, kind,
// visibility or q, one filtered page for the console; with view=index, names only.
const PAGE_PARAMS = ['page', 'pageSize', 'stage', 'kind', 'visibility', 'q']
async function plugins(request, env, url) {
  if (url.searchParams.get('view') === 'index') return pluginIndex(env)
  if (url.searchParams.has('view')) throw invalid('view 只能是 index')
  if (PAGE_PARAMS.some(name => url.searchParams.has(name))) {
    const { builtins, rows, total, page, pageSize, counts } = await pluginPage(request, env, url)
    const market = await listed(env, rows, await pluginGrants(env, rows.map(row => row.id)))
    return { publisher, items: [...builtins, ...market], total, page, pageSize, counts }
  }
  const [rows, grants, components] = await Promise.all([pluginRows(env), pluginGrants(env), productComponents(request, env)])
  return { publisher, components, items: await listed(env, rows, grants) }
}
async function plugin(env, id) {
  const row = await pluginRow(env, id)
  if (!row) throw invalid('插件不存在', 404)
  const icons = await iconVersions(env)
  return { ...pluginView(row), access: (await pluginGrants(env, id)).get(id) ?? noGrants(),
    icon: icons.has(id) ? iconPath(id, icons.get(id)) : null }
}

async function npmLookup(url, env) {
  const name = url.searchParams.get('name')
  let registry = url.searchParams.get('registry') || 'npm'
  if (!['npm', 'tokenscowork'].includes(registry)) throw invalid('npm Registry 来源无效')
  if (registry === 'npm' && isPrivateNpmReference(name, env)) registry = 'tokenscowork'
  const version = url.searchParams.get('version') || 'latest'
  return registry === 'tokenscowork' ? privateNpmPackage(name, version, env) : npmPackage(name, version)
}

async function sync(env, principal) {
  try { return { count: await syncOrganizations(env, principal.actor) } }
  catch (error) {
    if (typeof error?.providerCode === 'string' && SYNC_CODES.test(error.providerCode))
      throw invalid('组织服务请求失败（' + error.providerCode + '），请核对上游连接与配置', 503)
    if (/organization listing unavailable/u.test(error?.message ?? '')) throw invalid('未配置 TokensAPI 组织服务', 503)
    throw error
  }
}

async function dispatch(request, env, url, principal) {
  const segments = url.pathname.slice('/api/v1/'.length).split('/').filter(Boolean)
  // No route is deeper than four segments but one image of a plugin's docs
  // (plugins/{id}/docs/images/{imageId}); a longer path must not match a shorter route.
  const docImage = segments.length === 5 && segments[0] === 'plugins' && segments[2] === 'docs' && segments[3] === 'images'
  if (segments.length > 4 && !docImage) throw invalid('not found', 404)
  const [head, second, third, fourth, fifth] = segments
  const method = request.method
  const actor = principal.actor

  if (head === 'plugins') {
    onlyPlatform(principal)
    if (!second) {
      methods(method, ['GET', 'POST'])
      if (method === 'GET') return plugins(request, env, url)
      const data = await payload(request)
      return createPlugin(request, env, data, actor)
    }
    if (!third) {
      methods(method, ['GET', 'PATCH'])
      return method === 'GET' ? plugin(env, second) : changePlugin(request, env, 'edit', second, await payload(request), actor)
    }
    if (third === 'access' && !fourth) {
      methods(method, ['PUT'])
      return setPluginAccess(env, second, await payload(request), actor)
    }
    if (LIFECYCLE.includes(third) && !fourth) {
      methods(method, ['POST'])
      return changePlugin(request, env, third, second, await payload(request), actor)
    }
    // The plugin's icon; the catalog and the docs center point at /v1/icons/{id}.
    if (third === 'icon' && !fourth) {
      methods(method, ['PUT', 'DELETE'])
      return method === 'PUT' ? setPluginIcon(env, second, await payload(request, ICON_BODY_LIMIT), actor) : deletePluginIcon(env, second, actor)
    }
    // Images for those pages, sent as the raw file; readers get them through /v1/docs as well.
    if (third === 'docs' && fourth === 'images') {
      if (!fifth) {
        methods(method, ['GET', 'POST'])
        if (method === 'GET') return listDocImages(env, second)
        let file
        try { file = await bytes(request, MAX_DOC_IMAGE_BYTES) } catch (error) {
          throw invalid(error.message === 'body too large' ? `图片不能超过 ${MAX_DOC_IMAGE_BYTES / 1024} KB` : '请上传图片文件')
        }
        return uploadDocImage(env, second, url.searchParams.get('name'), file, actor)
      }
      methods(method, ['DELETE'])
      return deleteDocImage(env, second, fifth, actor)
    }
    // What changed in each version, in Chinese and English; the app reads it at /v1/plugins/{id}/notes.
    if (third === 'notes') {
      if (!fourth) {
        methods(method, ['GET'])
        return listPluginNotes(env, second)
      }
      methods(method, ['GET', 'PUT'])
      return method === 'GET' ? getPluginNote(env, second, fourth) : savePluginNote(env, second, fourth, await payload(request, NOTES_BODY_LIMIT), actor)
    }
    // Staged rollout of the plugin's versions: the switch and the versions; the catalog and the
    // private Registry answer each caller with the version it may have.
    if (third === 'releases') {
      if (!fourth) {
        methods(method, ['GET', 'PUT'])
        return method === 'GET' ? listPluginReleases(env, second) : setPluginRollout(env, second, await payload(request), actor)
      }
      methods(method, ['GET', 'PATCH'])
      return method === 'GET' ? getPluginRelease(env, second, fourth) : changePluginRelease(env, second, fourth, await payload(request), actor)
    }
    // The plugin's Markdown documentation pages; readers get them through /v1/docs.
    if (third === 'docs' && !fourth) {
      methods(method, ['GET', 'POST'])
      return method === 'GET' ? listPluginDocs(env, second) : createPluginDoc(env, second, await payload(request, DOC_BODY_LIMIT), actor)
    }
    if (third === 'docs' && fourth) {
      methods(method, ['PUT', 'DELETE'])
      return method === 'PUT'
        ? updatePluginDoc(env, second, fourth, await payload(request, DOC_BODY_LIMIT), actor)
        : deletePluginDoc(env, second, fourth, actor)
    }
  }

  if (head === 'organizations') {
    if (!second) {
      onlyPlatform(principal)
      methods(method, ['GET'])
      return listOrganizations(env)
    }
    // The pickers' search: one page of the directory, by name or organization number.
    if (second === 'lookup' && !third) {
      onlyPlatform(principal)
      methods(method, ['GET'])
      return lookupOrganizations(env, lookupQuery(url))
    }
    if (second === 'sync' && !third) {
      onlyPlatform(principal)
      methods(method, ['POST'])
      return sync(env, principal)
    }
    const id = organizationId(principal, second)
    if (!third) {
      methods(method, ['GET', 'PUT'])
      if (method === 'GET') return getOrganization(env, id)
      onlyPlatform(principal)
      return saveOrganization(env, id, await payload(request), actor)
    }
    if (third === 'grants' && !fourth) {
      if (method !== 'GET') onlyPlatform(principal)
      return grants(request, env, method, 'org', id, actor)
    }
    if (third === 'plugins' && !fourth) {
      methods(method, ['GET'])
      await getOrganization(env, id)
      return organizationPlugins(request, env, id)
    }
    if (third === 'plugins' && fourth) {
      methods(method, ['PUT'])
      return setOrganizationPlugin(request, env, id, fourth, await payload(request), actor)
    }
    // Which rollout lists it is on and what each rollout gives it now (read-only; 「按人看」).
    if (third === 'rollouts' && !fourth) {
      onlyPlatform(principal)
      methods(method, ['GET'])
      return organizationRollouts(env, id)
    }
    // Finding this organization's own members to narrow a plugin to.
    if (third === 'members' && !fourth) {
      methods(method, ['GET'])
      await getOrganization(env, id)
      return searchOrganizationMembers(env, id, searchKeyword(url))
    }
  }

  if (head === 'keys') {
    onlyPlatform(principal)
    if (!second) {
      methods(method, ['GET', 'POST'])
      return method === 'GET' ? listKeys(env) : addKey(env, await payload(request), actor)
    }
    if (second === 'lookup' && !third) {
      methods(method, ['GET'])
      return lookupKeys(env, lookupQuery(url))
    }
    if (!third) {
      methods(method, ['GET', 'PATCH', 'DELETE'])
      if (method === 'GET') return getKey(env, second)
      if (method === 'PATCH') return updateKey(env, second, await payload(request), actor)
      return deleteKey(env, second, actor)
    }
    if (third === 'grants' && !fourth) return grants(request, env, method, 'key', second, actor)
  }

  if (head === 'users') {
    onlyPlatform(principal)
    if (!second) {
      methods(method, ['GET'])
      return listUsers(env)
    }
    if (second === 'lookup' && !third) {
      methods(method, ['GET'])
      return lookupDirectoryUsers(env, lookupQuery(url))
    }
    if (second === 'search' && !third) {
      methods(method, ['GET'])
      return userLookup(url, env)
    }
    if (second === 'names' && !third) {
      methods(method, ['GET'])
      return userNames(env, (url.searchParams.get('ids') ?? '').split(',').filter(Boolean).map(userId))
    }
    const id = userId(second)
    if (!id) throw invalid('用户号无效')
    if (!third) {
      methods(method, ['GET', 'PUT', 'DELETE'])
      if (method === 'GET') return getUser(env, id)
      if (method === 'PUT') return saveUser(env, id, await payload(request), actor)
      return deleteUser(env, id, actor)
    }
    if (third === 'grants' && !fourth) return grants(request, env, method, 'user', id, actor)
    if (third === 'plugins' && !fourth) {
      methods(method, ['GET'])
      return userAccess(request, env, id)
    }
    // Which rollout lists the user (and their organization) is on, and what each gives them now.
    if (third === 'rollouts' && !fourth) {
      methods(method, ['GET'])
      return userRollouts(env, id)
    }
  }

  // Raw, unredacted session logs: the platform administrator only, and every read is audited.
  if (head === 'session-logs') {
    onlyPlatform(principal)
    if (!second) {
      methods(method, ['GET', 'DELETE'])
      return method === 'GET' ? listSessionLogs(env, url) : deleteSessionLogs(env, await payload(request), actor)
    }
    if (second === 'export' && !third) {
      methods(method, ['GET', 'POST'])
      const owner = sessionLogExportOwner(request, env, principal)
      return method === 'POST' ? exportSessionLogs(env, await payload(request), actor, owner) : sessionLogExport(env, undefined, undefined, request, actor, owner)
    }
    if (second === 'export' && third) {
      methods(method, fourth ? ['GET'] : ['GET', 'DELETE'])
      return sessionLogExport(env, third, fourth, request, actor, sessionLogExportOwner(request, env, principal))
    }
    // The filters' search: the models and the tags the indexed sessions carry (read-only).
    if (second === 'models' && !third) {
      methods(method, ['GET'])
      return sessionLogValues(env, 'models', lookupQuery(url))
    }
    if (second === 'tags' && !third) {
      methods(method, ['GET'])
      return sessionLogValues(env, 'tags', lookupQuery(url))
    }
    if (second === 'settings' && !third) {
      methods(method, ['GET', 'PUT'])
      return method === 'GET' ? sessionLogSettings(env) : saveSessionLogSettings(env, await payload(request), actor)
    }
    if (third && !fourth) {
      methods(method, ['GET', 'PATCH', 'DELETE'])
      if (method === 'GET') return sessionLogDetail(env, [second, third], url, actor)
      // Note and tags only; the uploaded log itself is never edited.
      if (method === 'PATCH') return annotateSessionLog(env, [second, third], await payload(request), actor)
      return deleteSessionLog(env, [second, third], actor)
    }
    // The whole session as a file (a Response of its own, not the JSON envelope); audited.
    if (third && fourth === 'raw') {
      methods(method, ['GET'])
      return sessionLogRaw(env, [second, third], url, actor)
    }
  }

  // Every plugin's staged rollout in one table (read-only; each plugin's own routes change it).
  if (head === 'plugin-releases' && !second) {
    onlyPlatform(principal)
    methods(method, ['GET'])
    return summarizePluginReleases(env)
  }

  // Staged rollout of desktop app versions; the app itself asks /v1/app/update.
  if (head === 'app-releases') {
    onlyPlatform(principal)
    if (!second) {
      methods(method, ['GET', 'POST'])
      return method === 'GET' ? listAppReleases(env) : createAppRelease(env, await payload(request), actor)
    }
    if (second === 'available' && !third) {
      methods(method, ['GET'])
      return availableAppReleases(env)
    }
    // What GitHub says about the versions (read-only, cached a few minutes): one line each, or one in full.
    if (second === 'info' && !third) {
      methods(method, ['GET'])
      return appReleaseInfos(env)
    }
    if (!third) {
      methods(method, ['GET', 'PATCH', 'DELETE'])
      if (method === 'GET') return getAppRelease(env, second)
      return method === 'PATCH' ? changeAppRelease(env, second, await payload(request), actor) : deleteAppRelease(env, second, actor)
    }
    if (third === 'info' && !fourth) {
      methods(method, ['GET'])
      return appReleaseInfo(env, second)
    }
  }

  // Which TokensAPI models TokensCowork shows; the desktop reads the merged answer at /v1/model-policy.
  if (head === 'model-policy') {
    onlyPlatform(principal)
    if (!second) {
      methods(method, ['GET'])
      return modelPolicyView(env, url)
    }
    if (second === 'preferences' && !third) {
      methods(method, ['PUT'])
      return saveModelPreferences(env, await payload(request), actor)
    }
    // The Key the model list is read with (the console's; .env's MARKET_MODELS_API_KEY comes first).
    if (second === 'key' && !third) {
      methods(method, ['PUT', 'DELETE'])
      return method === 'PUT' ? setModelsKey(env, await payload(request), actor) : clearModelsKey(env, actor)
    }
    if (second === 'rules' && !third) {
      methods(method, ['POST'])
      return createModelRule(env, await payload(request), actor)
    }
    if (second === 'rules' && third && !fourth) {
      methods(method, ['PATCH', 'DELETE'])
      return method === 'PATCH' ? changeModelRule(env, third, await payload(request), actor) : deleteModelRule(env, third, actor)
    }
    // 思考规则: what the app sends at each reasoning level, same patterns and scopes as the rules above.
    if (second === 'reasoning-rules' && !third) {
      methods(method, ['POST'])
      return createReasoningRule(env, await payload(request), actor)
    }
    if (second === 'reasoning-rules' && third && !fourth) {
      methods(method, ['PATCH', 'DELETE'])
      return method === 'PATCH' ? changeReasoningRule(env, third, await payload(request), actor) : deleteReasoningRule(env, third, actor)
    }
  }

  if (head === 'audit' && !second) {
    onlyPlatform(principal)
    methods(method, ['GET'])
    return auditLog(env)
  }
  if (head === 'npm-package' && !second) {
    onlyPlatform(principal)
    methods(method, ['GET'])
    return npmLookup(url, env)
  }
  throw invalid('not found', 404)
}

export async function apiRoute(request, env) {
  const url = new URL(request.url)
  if (!url.pathname.startsWith('/api/v1/')) return null
  if (!env.MARKET_DB || !env.MARKET_HMAC_SECRET) return reply({ error: '市场服务未配置' }, 503)
  try {
    const writing = !['GET', 'HEAD'].includes(request.method)
    if (url.pathname === '/api/v1/session') {
      if (request.method === 'GET') return reply(await session(request, env, url, await resolvePrincipal(request, env)))
      methods(request.method, ['PUT', 'DELETE'])
      if (!sameOrigin(request, url)) return reply({ error: '跨站请求被拒绝' }, 403)
      if (request.method === 'DELETE') return reply({ ok: true }, 200, { 'set-cookie': await logout(request, env) })
      const wait = await adminLoginWait(request, env, LOGIN_SCOPE)
      if (wait) return limited(wait)
      try {
        const cookie = await login(request, env, await payload(request))
        await clearAdminLoginFailures(request, env, LOGIN_SCOPE)
        return reply({ ok: true }, 200, { 'set-cookie': cookie })
      } catch (error) {
        // Every refusal spends the budget, whichever credential was offered: the endpoint is
        // unauthenticated, and a free refusal would make it a way to guess the admin token or
        // to point cheap traffic at TokensAPI.
        if (error.status !== 401) throw error
        const blocked = await recordAdminLoginFailure(request, env, LOGIN_SCOPE)
        return blocked ? limited(blocked) : reply({ error: error.message }, 401)
      }
    }
    const token = bearer(request)
    if (token) {
      const wait = await adminLoginWait(request, env, API_SCOPE)
      if (wait) return limited(wait)
    }
    const principal = await resolvePrincipal(request, env)
    if (!principal) {
      const blocked = token ? await recordAdminLoginFailure(request, env, API_SCOPE) : 0
      return blocked ? limited(blocked) : reply({ error: '请先登录，或提供有效的后台口令' }, 401)
    }
    if (principal.via === 'bearer') await clearAdminLoginFailures(request, env, API_SCOPE)
    else if (writing && !sameOrigin(request, url)) return reply({ error: '跨站请求被拒绝' }, 403)
    const result = await dispatch(request, env, url, principal)
    // A download builds its own Response; everything else is wrapped in the JSON envelope.
    return result instanceof Response ? result : reply(result)
  } catch (error) {
    if ([400, 403, 404, 405, 409, 410, 413, 429, 502, 503].includes(error?.status)) return reply({ error: error.message }, error.status)
    if (/revision conflict|UNIQUE constraint failed: market_plugins/u.test(error?.message ?? '')) return reply({ error: '此插件已被其他操作修改或 ID 已存在，请刷新后重试' }, 409)
    return reply({ error: '市场服务暂时不可用' }, 503)
  }
}
