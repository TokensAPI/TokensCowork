/**
 * TokensCowork: the operating system's proxy for the Desktop Host.
 *
 * DSH routes every outbound request of the Host (model calls, web fetch and search, the plugin market, HTTP MCP
 * servers) through the standard HTTP_PROXY / HTTPS_PROXY variables and never reads the operating system's proxy
 * settings. Desktop users expect the system proxy (Windows Internet Options, macOS network settings, PAC scripts,
 * Clash and similar "system proxy" switches) to apply, as it did in TokensCowork 0.7.x and as it does for the
 * Electron windows themselves.
 *
 * When the person has configured no proxy variable (in the launch environment or the Harness-home `.env`), Desktop
 * starts a loopback forward proxy in the main process and hands it to the Host as HTTP_PROXY / HTTPS_PROXY. For every
 * connection the bridge asks Chromium (`session.resolveProxy`) which route the operating system picks for that URL,
 * so per-URL PAC decisions, bypass lists, and later changes to the system setting all apply without a restart.
 * Routes are tried in the order the system lists them (`PROXY a; DIRECT` falls back to a direct connection only
 * because the system said so); HTTP, HTTPS, and SOCKS5 proxies are supported. Explicit variables always win, and
 * TOKENSCOWORK_SYSTEM_PROXY=off turns the bridge off.
 *
 * The bridge listens on 127.0.0.1 only and accepts only proxy-form requests (CONNECT or an absolute http:// URL),
 * so a web page cannot use it as an origin server. It never adds credentials.
 *
 * Only erasable TypeScript: the outer tests load this file directly with Node's type stripping.
 */

import { readFileSync } from 'node:fs'
import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { connect as netConnect, isIP, type Socket } from 'node:net'
import { join } from 'node:path'
import { connect as tlsConnect } from 'node:tls'

/** Chromium's answer for one URL, e.g. `PROXY 10.0.0.1:8080; DIRECT`. */
export type ResolveProxy = (url: string) => Promise<string>

/** One route of a proxy list, in the order the system gave it. */
export type ProxyRoute =
  | { readonly kind: 'direct' }
  | { readonly kind: 'http' | 'https' | 'socks5'; readonly host: string; readonly port: number }

/** Proxy names DSH reads, in either letter case. */
const PROXY_NAMES = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY']

const CONNECT_TIMEOUT_MS = 30_000
const MAX_RESPONSE_HEAD_BYTES = 64 * 1024

/**
 * Parse a PAC-style proxy list. Unsupported entries (SOCKS4, QUIC, malformed) are dropped; an empty result means
 * nothing usable was offered.
 * @param answer - `session.resolveProxy` result.
 * @returns supported routes in order.
 */
export function parseProxyList(answer: string): ProxyRoute[] {
  const routes: ProxyRoute[] = []
  for (const entry of answer.split(';')) {
    const parts = entry.trim().split(/\s+/u)
    const scheme = parts[0]?.toUpperCase()
    if (scheme === 'DIRECT' && parts.length === 1) {
      routes.push({ kind: 'direct' })
      continue
    }
    const kind = scheme === 'PROXY' ? 'http' : scheme === 'HTTPS' ? 'https' : scheme === 'SOCKS5' ? 'socks5' : undefined
    if (kind === undefined || parts.length !== 2) continue
    const match = /^(\[[^\]]+\]|[^:[\]]+):(\d{1,5})$/u.exec(parts[1] ?? '')
    if (match === null) continue
    const port = Number(match[2])
    if (port < 1 || port > 65_535) continue
    routes.push({ kind, host: (match[1] ?? '').replace(/^\[|\]$/gu, ''), port })
  }
  return routes
}

/**
 * Whether the person configured a proxy DSH will honour: an exported variable, or one in the Harness-home `.env`.
 * @param environment - the Host's launch environment.
 * @param home - Harness home whose `.env` DSH reads, when known.
 * @returns the name that was set, or undefined.
 */
export function explicitProxySetting(environment: NodeJS.ProcessEnv, home: string | undefined): string | undefined {
  for (const [name, value] of Object.entries(environment)) {
    if (PROXY_NAMES.includes(name.toUpperCase()) && typeof value === 'string' && value.trim() !== '') return name
  }
  if (home === undefined) return undefined
  let text: string
  try {
    text = readFileSync(join(home, '.env'), 'utf8')
  } catch {
    return undefined
  }
  for (const line of text.split(/\r?\n/u)) {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/u.exec(line)
    if (match === null || !PROXY_NAMES.includes((match[1] ?? '').toUpperCase())) continue
    if ((match[2] ?? '').trim().replace(/^(["'])(.*)\1$/u, '$2') !== '') return `${home}/.env ${match[1] ?? ''}`
  }
  return undefined
}

function isLoopback(host: string): boolean {
  const name = host.toLowerCase()
  return name === 'localhost' || name.endsWith('.localhost') || name === '::1' || name === '0.0.0.0'
    || (isIP(name) === 4 && name.startsWith('127.'))
}

function once<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => { reject(new Error(`${label} timed out`)) }, timeoutMs)
      timer.unref()
    }),
  ]).finally(() => { clearTimeout(timer) })
}

function connected(socket: Socket, event: 'connect' | 'secureConnect' = 'connect'): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const fail = (error: Error): void => { socket.destroy(); reject(error) }
    socket.once('error', fail)
    socket.once(event, () => { socket.off('error', fail); resolve(socket) })
  })
}

/** Read bytes until `\r\n\r\n`; returns the head and anything that followed it. */
function readHead(socket: Socket): Promise<{ head: string; rest: Buffer }> {
  return new Promise((resolve, reject) => {
    let buffer = Buffer.alloc(0)
    const cleanup = (): void => { socket.off('data', onData); socket.off('error', onError); socket.off('end', onEnd) }
    const onError = (error: Error): void => { cleanup(); reject(error) }
    const onEnd = (): void => { cleanup(); reject(new Error('proxy closed the connection')) }
    const onData = (chunk: Buffer): void => {
      buffer = Buffer.concat([buffer, chunk])
      const end = buffer.indexOf('\r\n\r\n')
      if (end >= 0) {
        cleanup()
        socket.pause()
        resolve({ head: buffer.subarray(0, end).toString('latin1'), rest: buffer.subarray(end + 4) })
      } else if (buffer.length > MAX_RESPONSE_HEAD_BYTES) {
        cleanup()
        reject(new Error('proxy response head too large'))
      }
    }
    socket.on('data', onData)
    socket.once('error', onError)
    socket.once('end', onEnd)
    socket.resume()
  })
}

function readBytes(socket: Socket, count: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let buffer = Buffer.alloc(0)
    const cleanup = (): void => { socket.off('data', onData); socket.off('error', onError); socket.off('end', onEnd) }
    const onError = (error: Error): void => { cleanup(); reject(error) }
    const onEnd = (): void => { cleanup(); reject(new Error('SOCKS proxy closed the connection')) }
    const onData = (chunk: Buffer): void => {
      buffer = Buffer.concat([buffer, chunk])
      if (buffer.length < count) return
      cleanup()
      socket.pause()
      if (buffer.length > count) socket.unshift(buffer.subarray(count))
      resolve(buffer.subarray(0, count))
    }
    socket.on('data', onData)
    socket.once('error', onError)
    socket.once('end', onEnd)
    // The previous read paused the socket (and may have unshifted the bytes after its message).
    socket.resume()
  })
}

async function socks5(socket: Socket, host: string, port: number): Promise<void> {
  socket.write(Buffer.from([5, 1, 0]))
  const greeting = await readBytes(socket, 2)
  if (greeting[0] !== 5 || greeting[1] !== 0) throw new Error('SOCKS5 proxy requires authentication')
  const kind = isIP(host)
  const address = kind === 4
    ? Buffer.from([1, ...host.split('.').map(Number)])
    : Buffer.concat([Buffer.from([3, Buffer.byteLength(host)]), Buffer.from(host)])
  if (kind === 6) throw new Error('SOCKS5 IPv6 literal targets are not supported')
  socket.write(Buffer.concat([Buffer.from([5, 1, 0]), address, Buffer.from([port >> 8, port & 0xFF])]))
  const reply = await readBytes(socket, 5)
  if (reply[0] !== 5 || reply[1] !== 0) throw new Error(`SOCKS5 proxy refused the connection (${String(reply[1])})`)
  const remaining = reply[3] === 1 ? 5 : reply[3] === 4 ? 17 : (reply[4] ?? 0) + 2
  await readBytes(socket, remaining)
}

/**
 * Open a byte stream to `host:port` through one route.
 * @returns the connected socket and any bytes already received from the far end.
 */
async function tunnel(route: ProxyRoute, host: string, port: number): Promise<{ socket: Socket; rest: Buffer }> {
  if (route.kind === 'direct') {
    return { socket: await connected(netConnect({ host, port })), rest: Buffer.alloc(0) }
  }
  if (route.kind === 'socks5') {
    const socket = await connected(netConnect({ host: route.host, port: route.port }))
    try {
      await socks5(socket, host, port)
    } catch (error) {
      socket.destroy()
      throw error
    }
    return { socket, rest: Buffer.alloc(0) }
  }
  const socket = route.kind === 'https'
    ? await connected(tlsConnect({ host: route.host, port: route.port, servername: isIP(route.host) === 0 ? route.host : undefined }), 'secureConnect')
    : await connected(netConnect({ host: route.host, port: route.port }))
  const authority = isIP(host) === 6 ? `[${host}]:${String(port)}` : `${host}:${String(port)}`
  socket.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`)
  try {
    const { head, rest } = await readHead(socket)
    const status = /^HTTP\/1\.[01] (\d{3})/u.exec(head)?.[1]
    if (status === undefined || !status.startsWith('2')) throw new Error(`proxy answered ${status ?? 'malformed'} to CONNECT`)
    return { socket, rest }
  } catch (error) {
    socket.destroy()
    throw error
  }
}

/** Options for {@link startSystemProxyBridge}. */
export interface SystemProxyBridgeOptions {
  readonly resolveProxy: ResolveProxy
  /** One warning per distinct failure kind; never receives URLs with credentials. */
  readonly warn?: (message: string) => void
  readonly connectTimeoutMs?: number
}

/** A running bridge. */
export interface SystemProxyBridge {
  /** `http://127.0.0.1:<port>` */
  readonly url: string
  close(): Promise<void>
}

/**
 * Start the loopback bridge.
 * @param options - Chromium's per-URL proxy resolver and a warning sink.
 * @returns the bridge address and its disposer.
 */
export async function startSystemProxyBridge(options: SystemProxyBridgeOptions): Promise<SystemProxyBridge> {
  const timeout = options.connectTimeoutMs ?? CONNECT_TIMEOUT_MS
  const warned = new Set<string>()
  const warn = (key: string, message: string): void => {
    if (warned.has(key)) return
    warned.add(key)
    options.warn?.(message)
  }
  const routesFor = async (url: string, host: string): Promise<ProxyRoute[]> => {
    if (isLoopback(host)) return [{ kind: 'direct' }]
    let answer: string
    try {
      answer = await options.resolveProxy(url)
    } catch (error) {
      warn('resolve', `system proxy lookup failed, connecting directly: ${String(error)}`)
      return [{ kind: 'direct' }]
    }
    const routes = parseProxyList(answer)
    if (routes.length === 0) warn(`unsupported:${answer}`, `system proxy "${answer}" offers no supported route (HTTP, HTTPS, SOCKS5 or DIRECT)`)
    return routes
  }
  const open = async (routes: readonly ProxyRoute[], host: string, port: number): Promise<{ socket: Socket; rest: Buffer }> => {
    let last: unknown = new Error('no supported system proxy route')
    for (const route of routes) {
      try {
        return await once(tunnel(route, host, port), timeout, `connection via ${route.kind}`)
      } catch (error) {
        last = error
      }
    }
    throw last
  }

  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    void forward(req, res).catch((error: unknown) => {
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain' })
      res.end(`system proxy bridge: ${error instanceof Error ? error.message : String(error)}`)
    })
  })
  const forward = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const target = URL.parse(req.url ?? '')
    if (target === null || target.protocol !== 'http:' || target.username !== '' || target.password !== '') {
      res.writeHead(400, { 'content-type': 'text/plain' }).end('system proxy bridge: only absolute http:// proxy requests are accepted')
      return
    }
    const host = target.hostname.replace(/^\[|\]$/gu, '')
    const port = Number(target.port || 80)
    const routes = await routesFor(target.href, host)
    const headers = { ...req.headers }
    delete headers['proxy-connection']
    delete headers['proxy-authorization']
    const first = routes[0]
    // A plain-HTTP request through an HTTP proxy keeps the absolute form; every other route gets a tunnel first.
    const proxy = first?.kind === 'http' ? first : undefined
    const upstream = proxy === undefined ? await open(routes, host, port) : undefined
    // No `agent` on the tunnel branch: Node uses `createConnection` only when no agent is set.
    const outgoing = httpRequest({
      method: req.method,
      headers,
      timeout,
      ...proxy === undefined
        ? {
            path: `${target.pathname}${target.search}`,
            createConnection: () => {
              const socket = upstream?.socket as Socket
              if (upstream !== undefined && upstream.rest.length > 0) socket.unshift(upstream.rest)
              socket.resume()
              return socket
            },
          }
        : { host: proxy.host, port: proxy.port, path: target.href, agent: false },
    })
    outgoing.on('response', (response) => {
      res.writeHead(response.statusCode ?? 502, response.rawHeaders)
      response.pipe(res)
    })
    await new Promise<void>((resolve, reject) => {
      outgoing.once('error', reject)
      outgoing.once('timeout', () => { outgoing.destroy(new Error('upstream timed out')) })
      res.once('close', () => { resolve() })
      req.pipe(outgoing)
    })
  }
  server.on('connect', (req: IncomingMessage, client: Socket, head: Buffer) => {
    client.on('error', () => { client.destroy() })
    const match = /^(\[[^\]]+\]|[^:[\]]+):(\d{1,5})$/u.exec(req.url ?? '')
    if (match === null) {
      client.end('HTTP/1.1 400 Bad Request\r\n\r\n')
      return
    }
    const host = (match[1] ?? '').replace(/^\[|\]$/gu, '')
    const port = Number(match[2])
    const url = `${port === 80 ? 'http' : 'https'}://${match[1] ?? ''}${port === 80 || port === 443 ? '' : `:${String(port)}`}/`
    void routesFor(url, host).then(routes => open(routes, host, port)).then(({ socket, rest }) => {
      if (client.destroyed) {
        socket.destroy()
        return
      }
      socket.on('error', () => { client.destroy() })
      client.on('close', () => { socket.destroy() })
      socket.on('close', () => { client.destroy() })
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (rest.length > 0) client.write(rest)
      if (head.length > 0) socket.write(head)
      socket.pipe(client)
      client.pipe(socket)
      socket.resume()
    }, (error: unknown) => {
      warn(`connect:${error instanceof Error ? error.message : String(error)}`,
        `system proxy bridge could not reach ${host}:${String(port)}: ${error instanceof Error ? error.message : String(error)}`)
      if (!client.destroyed) client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n')
    })
  })
  server.on('clientError', (_error, socket) => { socket.destroy() })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve() })
  })
  server.unref()
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('system proxy bridge has no TCP address')
  return {
    url: `http://127.0.0.1:${String(address.port)}`,
    close: () => new Promise<void>((resolve) => {
      server.close(() => { resolve() })
      server.closeAllConnections()
    }),
  }
}

/** Options for {@link systemProxyEnvironment}. */
export interface SystemProxyEnvironmentOptions {
  readonly home: string | undefined
  readonly start: () => Promise<SystemProxyBridge>
  readonly log?: (message: string) => void
}

/**
 * The Host environment with the bridge as its proxy, unless the person chose their own.
 * @param environment - environment the Host would otherwise inherit.
 * @param options - Harness home, the bridge starter (called at most once by the caller's memo), and a log sink.
 * @returns the environment to launch the Host with.
 */
export async function systemProxyEnvironment(
  environment: NodeJS.ProcessEnv,
  options: SystemProxyEnvironmentOptions,
): Promise<NodeJS.ProcessEnv> {
  if (environment.TOKENSCOWORK_SYSTEM_PROXY?.trim().toLowerCase() === 'off') return environment
  const explicit = explicitProxySetting(environment, options.home)
  if (explicit !== undefined) {
    options.log?.(`system proxy bridge off: ${explicit} is set`)
    return environment
  }
  try {
    const bridge = await options.start()
    return { ...environment, HTTP_PROXY: bridge.url, HTTPS_PROXY: bridge.url }
  } catch (error) {
    options.log?.(`system proxy bridge unavailable, the Host connects directly: ${String(error)}`)
    return environment
  }
}
