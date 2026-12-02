import { reply } from '../http/response.js'
import { allowed, knownCaller } from '../services/access.js'
import { packageOK, versionOK } from '../services/plugins.js'
import { createRegistryClient } from './client.mjs'
import { canServeRegistryPackage } from '../services/catalog-source-service.js'
import { pluginRolloutLatest } from '../services/plugin-releases.js'

const pluginId = /^[a-z0-9][a-z0-9-]{0,79}$/u

function pathParts(url) {
  const raw = url.pathname.slice('/registry/'.length).split('/').filter(Boolean)
  try { return raw.map(value => decodeURIComponent(value)) } catch { return undefined }
}

async function registryPackage(env, id, name) {
  if (!pluginId.test(id) || !packageOK(name)) return undefined
  const row = await env.MARKET_DB.prepare("SELECT * FROM market_plugins WHERE id=? AND state='published'").bind(id).first()
  if (!row) return undefined
  let metadata
  try { metadata = JSON.parse(row.metadata) } catch { return undefined }
  if (!canServeRegistryPackage(metadata) || metadata.package !== name) return undefined
  return { id, name, metadata }
}

async function privatePackage(request, env, id, name) {
  const item = await registryPackage(env, id, name)
  // Visibility is decided in the admin backend, nowhere else, and through the same
  // function the catalog uses so installing can never diverge from listing. The Registry is
  // storage — the proxy always fetches with the service account, so which scope
  // hosts the package never affects who can install the plugin.
  if (!item || !await allowed(request, env, id)) return undefined
  return item
}

function tarballUrl(requestUrl, id, name, version) {
  return new URL(`/registry/${encodeURIComponent(id)}/${encodeURIComponent(name)}/${encodeURIComponent(version)}/tarball`, requestUrl).toString()
}

async function metadataResponse(request, env, id, name) {
  const item = await registryPackage(env, id, name)
  if (!item) return reply({ error: '插件不存在或没有下载权限' }, 403)
  // Without a grant a recognised Key still gets version numbers and publish times, which the
  // client's lockfile check needs; the archive itself stays behind allowed() in tarballResponse.
  const full = await allowed(request, env, id)
  if (!full && !await knownCaller(request, env)) return reply({ error: '插件不存在或没有下载权限' }, 403)
  const client = createRegistryClient(env)
  if (!client.status().ready) return reply({ error: '私有 Registry 未配置' }, 503)
  const result = await client.metadata(name)
  if (!result.ok) return reply({ error: result.reason === 'not-found' ? '私有 Registry 未找到此包' : '私有 Registry 暂时不可用' }, result.reason === 'not-found' ? 404 : 503)
  const versions = {}
  for (const [key, value] of Object.entries(result.data.versions)) {
    if (!versionOK(key) || !value || typeof value !== 'object' || value.name !== name || value.version !== key) continue
    const dist = value.dist
    if (!dist || typeof dist !== 'object' || typeof dist.tarball !== 'string') continue
    const tarball = tarballUrl(request.url, id, name, key)
    versions[key] = full
      ? { ...value, dist: { ...dist, tarball } }
      : { name, version: key, dist: { tarball, integrity: dist.integrity, shasum: dist.shasum } }
  }
  if (!Object.keys(versions).length) return reply({ error: '私有 Registry 返回的包元数据无效' }, 502)
  // A plugin in staged rollout names the newest version this caller may have as latest, the same
  // answer the catalog gives; every version and publish time stays (services/plugin-releases.js).
  let tags = result.data['dist-tags']
  const latest = await pluginRolloutLatest(request, env, id, tags?.latest, version => Object.hasOwn(versions, version))
  if (latest !== undefined && latest !== tags.latest) tags = { ...tags, latest }
  if (!full) return reply({ name, 'dist-tags': tags, time: result.data.time, versions })
  return reply({ ...result.data, ...(tags === result.data['dist-tags'] ? {} : { 'dist-tags': tags }), name, versions })
}

/** 缓存键：包名已过 packageOK、版本已过 versionOK，编码后不含路径分隔符。 */
function tarballKey(name, version) {
  return `${encodeURIComponent(name)}-${version}`
}

function archiveResponse(body, name, version, contentType, contentLength) {
  return new Response(body, {
    headers: {
      'content-type': contentType,
      // 已知长度就透传：客户端才能显示进度，并在包被截断时报错而不是接受半个包。
      ...(contentLength === undefined ? {} : { 'content-length': String(contentLength) }),
      // 归档只按授权逐次发放，中间层不得留副本；服务端缓存在授权判断之后。
      'cache-control': 'private, no-store',
      vary: 'Authorization',
      'content-disposition': `attachment; filename="${encodeURIComponent(name.replace(/^@/u, '').replaceAll('/', '-'))}-${version}.tgz"`,
    },
  })
}

async function tarballResponse(request, env, id, name, version) {
  if (!versionOK(version)) return reply({ error: '版本无效' }, 400)
  // 授权永远在前：缓存是存储，不是许可。
  const item = await privatePackage(request, env, id, name)
  if (!item) return reply({ error: '插件不存在或没有下载权限' }, 403)
  const cache = env.MARKET_TARBALL_CACHE
  const key = tarballKey(name, version)
  // 同一版本在 Registry 上不可变，已校验过的归档不再回源。
  const cached = await cache?.read(key)
  if (cached) return archiveResponse(cached.body, name, version, 'application/octet-stream', cached.size)
  const client = createRegistryClient(env)
  if (!client.status().ready) return reply({ error: '私有 Registry 未配置' }, 503)
  const result = await client.resolve(name, version)
  if (!result.ok) return reply({ error: result.reason === 'version-not-found' ? '私有 Registry 未找到此版本' : '私有 Registry 暂时不可用' }, result.reason === 'version-not-found' ? 404 : 503)
  const archive = await client.tarball(result.tarball)
  if (!archive.ok) return reply({ error: '私有 Registry 安装包暂时不可用' }, 503)
  // 边拉边回：首字节不再等整包传完，缓存只收下摘要核对通过的完整归档。
  const body = cache === undefined ? archive.body : cache.capture(key, archive.body, result.integrity)
  return archiveResponse(body, name, version, archive.contentType, archive.contentLength)
}

// A download whose authorization cannot be decided -- TokensAPI or the database unavailable -- is
// refused as an outage, the same answer the catalog gives, never as a grant.
export async function registryRoute(request, env) {
  try { return await route(request, env) }
  catch { return reply({ error: '授权服务暂时不可用' }, 503) }
}

async function route(request, env) {
  const url = new URL(request.url)
  if (request.method !== 'GET') return reply({ error: 'method not allowed' }, 405)
  if (!env.MARKET_DB || !env.MARKET_HMAC_SECRET) return reply({ error: '授权服务未配置' }, 503)
  const parts = pathParts(url)
  if (!parts || parts.length < 2) return reply({ error: 'Registry 路径无效' }, 400)
  let id = parts.shift()
  if (id === 'by-package') {
    // Shared scoped Registry metadata endpoint. Tarball URLs retain the real
    // plugin ID so every archive request repeats the same ACL check.
    const name = parts.join('/')
    if (!packageOK(name)) return reply({ error: 'Invalid package name' }, 400)
    const { results } = await env.MARKET_DB.prepare("SELECT id FROM market_plugins WHERE state='published' AND json_extract(metadata,'$.package')=? LIMIT 2").bind(name).all()
    if (results.length !== 1) return reply({ error: '插件不存在或没有下载权限' }, 403)
    id = results[0].id
    return metadataResponse(request, env, id, name)
  }
  const last = parts.at(-1)
  if (last === 'tarball' && parts.length >= 3) {
    parts.pop()
    const version = parts.pop()
    return tarballResponse(request, env, id, parts.join('/'), version)
  }
  return metadataResponse(request, env, id, parts.join('/'))
}
