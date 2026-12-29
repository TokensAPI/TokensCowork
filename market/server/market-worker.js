import { apiRoute } from './routes/api.js'
import { filterRoster } from './services/access.js'
import { catalogRoster } from './services/plugins.js'
import { liveCatalog, invalidateVersionHints } from './services/npm-version-service.js'
import { reply } from './http/response.js'
import { registryRoute } from './private-registry/routes.js'
import { selectCatalogSources } from './services/catalog-source-service.js'
import { localizeCatalog } from './services/catalog-locale-service.js'
import { sessionLogBackfill, sessionLogUpload } from './services/session-logs.js'
import { createDocsCode, readerDocImage, readerPluginDocs, readerPlugins, redeemDocsCode } from './services/docs.js'
import { body } from './http/request.js'
import { iconPath, iconVersions, servePluginIcon } from './services/icons.js'
import { appUpdateRoute } from './services/app-releases.js'
import { appFeedRoute, feedPath } from './services/app-feed.js'
import { readerPluginNotes } from './services/plugin-notes.js'
import { applyPluginRollouts } from './services/plugin-releases.js'
import { publicModelPolicy } from './services/model-policy.js'

// The documentation center reads with the reader's own Key (or the administrator's console session)
// and must never be cached or shared.
const readerHeaders = { 'cache-control': 'no-store', vary: 'Authorization, Cookie' }

/**
 * GET /v1/docs: the plugins this reader may see; GET /v1/docs/{pluginId}: that plugin's pages;
 * GET /v1/docs/{pluginId}/images/{imageId}: one image of those pages, under the same check;
 * POST /v1/docs/codes and /v1/docs/codes/redeem: the one-time sign-in code TokensCowork opens with.
 */
async function docsRoute(request, env, url) {
  if (!env.MARKET_DB || !env.MARKET_HMAC_SECRET) return reply({ error: '市场数据库未配置' }, 503, readerHeaders)
  const codeRoute = ['/v1/docs/codes', '/v1/docs/codes/redeem'].includes(url.pathname)
  if (request.method !== (codeRoute ? 'POST' : 'GET')) return reply({ error: 'method not allowed' }, 405, readerHeaders)
  const segments = url.pathname.split('/').filter(Boolean).slice(2)
  const imageRoute = segments.length === 3 && segments[1] === 'images'
  if (!codeRoute && segments.length > 1 && !imageRoute) return reply({ error: 'not found' }, 404, readerHeaders)
  try {
    if (imageRoute) return await readerDocImage(request, env, decodeURIComponent(segments[0]), segments[2])
    if (url.pathname === '/v1/docs/codes') return reply(await createDocsCode(request, env), 200, readerHeaders)
    if (codeRoute) {
      let data
      try { data = await body(request) } catch { return reply({ error: '请求格式无效' }, 400, readerHeaders) }
      return reply(redeemDocsCode(data), 200, readerHeaders)
    }
    const result = segments.length === 0
      ? await readerPlugins(request, env, url.searchParams.get('locale') || 'zh-CN')
      : await readerPluginDocs(request, env, decodeURIComponent(segments[0]))
    return reply(result, 200, readerHeaders)
  } catch (error) {
    if ([400, 401, 404, 503].includes(error?.status)) return reply({ error: error.message }, error.status, readerHeaders)
    return reply({ error: '文档中心暂时不可用' }, 503, readerHeaders)
  }
}

// The console (admin-web/, built into admin/console/ by the Docker image): the theme script that runs
// before it paints, and the build's own files, which are named by their content hash. Its page is
// /admin/ (below). Only names the build gives are served; anything else under /admin/console/ is a 404.
export const CONSOLE_FILES = /^\/admin\/console\/(?:theme\.js|assets\/[A-Za-z0-9_-]{1,64}-[A-Za-z0-9_-]{8}\.(?:js|css|svg))$/u

const publicHeaders = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, OPTIONS',
  'access-control-allow-headers': 'Authorization, Content-Type, X-Dsh-Catalog-Registries',
  vary: 'Authorization, X-Dsh-Catalog-Registries',
}

/**
 * GET /v1/plugins/{id}/notes?from=&to=: what changed in the versions after `from` up to `to`, for the
 * app's plugin details and its update confirmation. Read with the same credential and the same access
 * decision as /v1/plugins; a plugin the caller may not see is a 404, like one that does not exist.
 */
async function pluginNotesRoute(request, env, url, segment) {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: publicHeaders })
  if (request.method !== 'GET') return reply({ error: 'method not allowed' }, 405, publicHeaders)
  if (!env.MARKET_DB || !env.MARKET_HMAC_SECRET) return reply({ error: '市场数据库未配置' }, 503, publicHeaders)
  try {
    let id
    try { id = decodeURIComponent(segment) } catch { return reply({ error: 'not found' }, 404, publicHeaders) }
    return reply(await readerPluginNotes(request, env, id, url), 200, publicHeaders)
  } catch (error) {
    if ([400, 404].includes(error?.status)) return reply({ error: error.message }, error.status, publicHeaders)
    return reply({ error: '更新说明暂时不可用' }, 503, publicHeaders)
  }
}

// GET /v1/model-policy: which TokensAPI models TokensCowork shows, for the caller's Key (its
// organization's rules in place of the global ones). The model plugin asks it when it refreshes the
// model list; each Key's answer may be kept a minute by the client, never by a shared cache.
const modelPolicyHeaders = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, OPTIONS',
  'access-control-allow-headers': 'Authorization',
  vary: 'Authorization',
}
async function modelPolicyRoute(request, env) {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: modelPolicyHeaders })
  if (request.method !== 'GET') return reply({ error: 'method not allowed' }, 405, modelPolicyHeaders)
  if (!env.MARKET_DB) return reply({ error: '市场数据库未配置' }, 503, modelPolicyHeaders)
  try {
    return reply(await publicModelPolicy(request, env), 200, { ...modelPolicyHeaders, 'cache-control': 'private, max-age=60' })
  } catch {
    return reply({ error: '模型显示规则暂时不可用' }, 503, modelPolicyHeaders)
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    const api = await apiRoute(request, env)
    if (api) {
      if (api.ok && !['GET', 'HEAD', 'OPTIONS'].includes(request.method)) invalidateVersionHints(env)
      return api
    }
    if (url.pathname === '/v1/session-logs') return sessionLogUpload(request, env)
    if (url.pathname === '/v1/session-logs/backfill') return sessionLogBackfill(request, env)
    // Which desktop app version this installation is offered (services/app-releases.js).
    if (url.pathname === '/v1/app/update') return appUpdateRoute(request, env, url)
    // The update feed of the app on the official base (0.8.0+), by the same rules (services/app-feed.js).
    if (feedPath(url.pathname)) return appFeedRoute(request, env, url)
    if (url.pathname === '/v1/docs' || url.pathname.startsWith('/v1/docs/')) return docsRoute(request, env, url)
    if (url.pathname === '/v1/model-policy') return modelPolicyRoute(request, env)
    if (url.pathname.startsWith('/v1/icons/')) {
      if (!['GET', 'HEAD'].includes(request.method)) return reply({ error: 'method not allowed' }, 405)
      if (!env.MARKET_DB) return reply({ error: '市场数据库未配置' }, 503)
      const segments = url.pathname.split('/').filter(Boolean)
      return segments.length === 3 ? servePluginIcon(env, decodeURIComponent(segments[2])) : reply({ error: 'not found' }, 404)
    }
    // The console's page, from its build (admin/console/index.html), at the address it has always had.
    if (url.pathname === '/admin/' || url.pathname === '/admin/index.html') {
      if (!['GET', 'HEAD'].includes(request.method)) return reply({ error: 'method not allowed' }, 405)
      return env.ASSETS.fetch(new Request(new URL('/admin/console/index.html', url), { method: request.method, headers: request.headers }))
    }
    // The preview address of the rebuilt console while it was being moved; its pages are /admin/ now
    // (the browser keeps the #page across the redirect).
    if (url.pathname === '/admin/next' || url.pathname.startsWith('/admin/next/')) return Response.redirect(new URL('/admin/', url), 308)
    // The documentation center's page. It is served from the console's folder so it carries the
    // console's security headers, but its address is /docs.
    if (url.pathname === '/docs' || url.pathname === '/docs/') {
      if (!['GET', 'HEAD'].includes(request.method)) return reply({ error: 'method not allowed' }, 405)
      return env.ASSETS.fetch(new Request(new URL('/admin/docs.html', url), { method: request.method, headers: request.headers }))
    }
    if (url.pathname.startsWith('/registry/')) return registryRoute(request, env)
    const notes = /^\/v1\/plugins\/([^/]+)\/notes$/u.exec(url.pathname)
    if (notes) return pluginNotesRoute(request, env, url, notes[1])
    if (
      ['/v1/plugins', '/v1/plugins/', '/roster.json'].includes(url.pathname)
    ) {
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: publicHeaders })
      if (request.method !== 'GET')
        return reply({ error: 'method not allowed' }, 405, publicHeaders)
      if (!env.MARKET_DB || !env.MARKET_HMAC_SECRET)
        return reply({ error: '市场数据库未配置' }, 503, publicHeaders)
      try {
        const locale = url.searchParams.get('locale') || 'zh-CN'
        const roster = await filterRoster(
          request,
          env,
          await catalogRoster(env),
        )
        // Desktop builds before 0.4.11 validate listings against a schema whose
        // package registry is exactly "npm", and a single self-hosted entry fails
        // the whole page — the market would go blank on those installs. Entries
        // from the self-hosted Registry are therefore only listed to clients that
        // declare support for them; every other client keeps receiving exactly
        // the payload shape it always received.
        const declared = (request.headers.get('x-dsh-catalog-registries') ?? '').toLowerCase().split(/[\s,]+/u)
        roster.items = selectCatalogSources(roster.items, env, declared.includes('tokenscowork'))
        roster.items = await liveCatalog(roster.items, env)
        // A plugin in staged rollout lists the newest version this caller may have (services/plugin-releases.js);
        // after the shared version cache, never inside it.
        roster.items = await applyPluginRollouts(request, env, roster.items)
        roster.items = await localizeCatalog(roster.items, env, locale)
        if (url.pathname === '/roster.json')
          return reply({
            publisher: roster.publisher,
            items: roster.items.map(publicMetadata),
          }, 200, publicHeaders)
        // An icon is offered as media.icon on the catalog's own origin, the only origin the
        // desktop market accepts icons from.
        const icons = await iconVersions(env)
        const items = await Promise.all(
          roster.items.map(async (item) => {
            return {
              ...(icons.has(item.id)
                ? { media: { icon: { url: url.origin + iconPath(item.id, icons.get(item.id)), alt: item.displayName } } }
                : {}),
              id: item.id,
              name: item.package,
              displayName: item.displayName,
              summary: item.summary,
              homepage: item.repository || 'https://www.npmjs.com/package/' + item.package,
              latestVersion: item.version,
              ...(item.repository ? { repository: { url: item.repository } } : {}),
              publisher: roster.publisher,
              ...(item.npm
                ? { package: { registry: item.registry === 'tokenscowork' ? 'tokenscowork' : 'npm', name: item.package } }
                : {}),
              ...(item.installSource
                ? { installSource: item.installSource }
                : {}),
            }
          }),
        )
        return reply({ schemaVersion: '1.0.0', items, page: {} }, 200, publicHeaders)
      } catch {
        return reply({ error: '授权目录暂时不可用' }, 503, publicHeaders)
      }
    }
    // No static plugin snapshot: outages must never resurrect unpublished entries.
    const assets = new Set([
      '/source.json',
      '/admin/access.html',
      '/admin/api-docs.html',
      '/admin/assets/brand.css',
      '/admin/assets/logo-mark.svg',
      '/admin/assets/fonts/Quicksand-Variable.ttf',
      '/admin/assets/fonts/OFL.txt',
      '/admin/assets/api-docs.js',
      '/admin/assets/api-docs.css',
      '/admin/assets/openapi.json',
      '/admin/assets/vendor/swagger-ui.css',
      '/admin/assets/vendor/swagger-ui-bundle.js',
      // The console is drawn with Tabler (@tabler/core, MIT; see vendor/tabler/LICENSE), served from here.
      '/admin/assets/vendor/tabler/tabler.min.css',
      // The plugin documentation center (page at /docs): its script, styles, Markdown renderer and theme.
      '/admin/assets/market-docs.js',
      '/admin/assets/market-docs.css',
      '/admin/assets/market-markdown.js',
      '/admin/assets/market-theme.js',
    ])
    if (!assets.has(url.pathname) && !CONSOLE_FILES.test(url.pathname)) return reply({ error: 'not found' }, 404)
    if (url.pathname === '/source.json' && request.method === 'OPTIONS')
      return new Response(null, { status: 204, headers: publicHeaders })
    const response = await env.ASSETS.fetch(request)
    if (url.pathname !== '/source.json') return response
    const headers = new Headers(response.headers)
    for (const [key, value] of Object.entries(publicHeaders)) headers.set(key, value)
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
  },
}
function publicMetadata(item) {
  return {
    id: item.id,
    category: 'optional',
    package: item.package,
    displayName: item.displayName,
    summary: item.summary,
    repository: item.repository,
    version: item.version,
    npm: item.npm,
    ...(item.registry ? { registry: item.registry } : {}),
    ...(item.installSource ? { installSource: item.installSource } : {}),
  }
}
