/**
 * Self-hosted entry: serves the unchanged Cloudflare worker over node:http
 * behind an ops-owned reverse proxy (TLS terminates at Nginx). The public
 * origin is fixed by configuration, never derived from request headers, so
 * generated absolute URLs (tarball proxy links, CSRF origin checks) cannot be
 * steered by a spoofed Host header.
 */
import { createServer } from 'node:http'
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { startSessionLogExportCleanup } from '../services/session-log-exports.js'
import worker from '../_worker.js'
import { createAssets, createD1Database, createTarballCache } from './adapters.mjs'
import { createSessionLogBindings } from './session-log-storage.mjs'
import { SESSION_LOG_BODY_LIMIT, purgeExpiredSessionLogs } from '../services/session-logs.js'
import { purgeStaleInstallations } from '../services/app-releases.js'
import { purgeStalePluginOffers } from '../services/plugin-releases.js'

const serverRoot = resolve(import.meta.dirname, '..')
const dataDir = process.env.MARKET_HOST_DATA_DIR || '/data'
const port = Number(process.env.MARKET_HOST_PORT || 8080)
const publicOrigin = new URL(process.env.MARKET_HOST_PUBLIC_ORIGIN ?? (() => {
  throw new Error('MARKET_HOST_PUBLIC_ORIGIN is required, e.g. https://market.tokensapi.ai')
})())
if (publicOrigin.protocol !== 'https:' || publicOrigin.username || publicOrigin.password
  || publicOrigin.pathname !== '/' || publicOrigin.search || publicOrigin.hash) {
  throw new Error('MARKET_HOST_PUBLIC_ORIGIN must be a bare credential-free HTTPS origin')
}

// Registry archives are immutable per version, so they are cached on the data
// volume. 0 turns the cache off; the archive route then streams from the
// Registry on every authorized download, as it did before.
const cacheBudget = Number(process.env.MARKET_TARBALL_CACHE_MAX_BYTES ?? 2 * 1024 ** 3)
if (!Number.isSafeInteger(cacheBudget) || cacheBudget < 0) {
  throw new Error('MARKET_TARBALL_CACHE_MAX_BYTES must be a non-negative integer')
}

mkdirSync(dataDir, { recursive: true })
const env = {
  // Every MARKET_* variable passes through verbatim; the bindings are replaced.
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => name.startsWith('MARKET_'))),
  MARKET_DB: createD1Database(resolve(dataDir, 'market.sqlite'), resolve(serverRoot, 'database/migrations')),
  ASSETS: createAssets(serverRoot),
  ...(cacheBudget === 0
    ? {}
    : { MARKET_TARBALL_CACHE: createTarballCache(resolve(dataDir, 'tarball-cache'), { maxBytes: cacheBudget }) }),
  // Session logs keep their own directory on the data volume (index.sqlite + objects/), apart
  // from market.sqlite. MARKET_SESSION_LOG_STORAGE picks the object store.
  ...createSessionLogBindings(process.env, dataDir, resolve(serverRoot, 'database/session-log-migrations')),
}
// 启动即清理崩溃遗留的逾期导出，此后每分钟清理，无需等待下一次下载。
startSessionLogExportCleanup()

// The retention job. Nothing is removed while no retention is set (keep forever, the default).
const purgeSessionLogs = () => purgeExpiredSessionLogs(env).catch(error => console.error('session-log retention failed:', error?.code ?? error?.name))
setInterval(purgeSessionLogs, 60 * 60 * 1000).unref()
void purgeSessionLogs()
// App installations not seen for 90 days are forgotten, on the same hourly beat.
const purgeInstallations = () => purgeStaleInstallations(env).catch(error => console.error('app installation cleanup failed:', error?.code ?? error?.name))
// So are the plugin versions offered to accounts not answered for 90 days (services/plugin-releases.js).
const purgeOffers = () => purgeStalePluginOffers(env).catch(error => console.error('plugin offer cleanup failed:', error?.code ?? error?.name))
setInterval(purgeOffers, 60 * 60 * 1000).unref()
void purgeOffers()
setInterval(purgeInstallations, 60 * 60 * 1000).unref()
void purgeInstallations()

const server = createServer(async (incoming, outgoing) => {
  try {
    // Reject foreign Host headers (DNS rebinding); loopback probes stay usable.
    const host = incoming.headers.host ?? ''
    if (host !== publicOrigin.host && !/^(?:127\.0\.0\.1|localhost)(?::\d+)?$/u.test(host)) {
      outgoing.writeHead(403, { 'content-type': 'text/plain' })
      outgoing.end('Unexpected Host header')
      return
    }
    const chunks = []
    let size = 0
    // Session-log batches carry up to 8 MiB of JSON; every other request stays at 1 MiB.
    const limit = incoming.url === '/v1/session-logs' ? SESSION_LOG_BODY_LIMIT : 1024 * 1024
    for await (const chunk of incoming) {
      size += chunk.length
      if (size > limit) { outgoing.writeHead(413); outgoing.end('Request too large'); return }
      chunks.push(chunk)
    }
    const headers = new Headers()
    for (const [name, value] of Object.entries(incoming.headers)) {
      if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(', ') : value)
    }
    // The worker keys its login rate limit on cf-connecting-ip; only this
    // process may assert it. The edge proxy forwards the original client as
    // X-Edge-Client-IP, Nginx sets X-Real-IP for direct traffic.
    headers.delete('cf-connecting-ip')
    const client = incoming.headers['x-edge-client-ip'] || incoming.headers['x-real-ip'] || incoming.socket.remoteAddress || ''
    if (client) headers.set('cf-connecting-ip', Array.isArray(client) ? client[0] : client)
    const request = new Request(new URL(incoming.url, publicOrigin), {
      method: incoming.method,
      headers,
      ...(['GET', 'HEAD'].includes(incoming.method) ? {} : { body: Buffer.concat(chunks) }),
    })
    const response = await worker.fetch(request, env)
    const outHeaders = {}
    for (const [name, value] of response.headers) {
      if (name !== 'set-cookie') outHeaders[name] = value
    }
    const cookies = response.headers.getSetCookie()
    if (cookies.length) outHeaders['set-cookie'] = cookies
    outgoing.writeHead(response.status, outHeaders)
    // Forward with backpressure. Writing every chunk regardless of drain
    // buffers the whole response in this process, which would hold a large
    // plugin archive in memory for as long as the slowest client takes to
    // read it -- and that is exactly the case the archive route streams for.
    if (!response.body) { outgoing.end(); return }
    try {
      await pipeline(Readable.fromWeb(response.body), outgoing)
    } catch (error) {
      // The status line is already on the wire, so a failure here cannot be
      // reported: drop the connection instead, so the client sees a truncated
      // transfer rather than a silently short archive. Destroying the source
      // is what lets the archive cache discard its partial file.
      outgoing.destroy()
      // A client that walks away mid-download is routine on a slow link, not
      // a server fault; an upstream body that dies is worth the log.
      if (error?.code !== 'ERR_STREAM_PREMATURE_CLOSE') console.error(error)
    }
  } catch (error) {
    console.error(error)
    if (!outgoing.headersSent) outgoing.writeHead(500, { 'content-type': 'text/plain' })
    outgoing.end('Internal error')
  }
})

server.listen(port, '0.0.0.0', () => {
  console.log(`tokenscowork-market-host listening on ${server.address().port} for ${publicOrigin.origin}`)
})
