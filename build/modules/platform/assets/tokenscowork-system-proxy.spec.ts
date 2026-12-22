/**
 * TokensCowork platform.system-proxy: DSH's own outbound proxy client honours the Desktop system-proxy bridge.
 *
 * The bridge (apps/desktop/src/system-proxy-bridge.ts) is handed to the Host as HTTP_PROXY / HTTPS_PROXY. This spec
 * installs the upstream global proxy from exactly that environment and checks that a plain-HTTP model-style request
 * (absolute form) and an HTTPS request (CONNECT) both reach the proxy the "operating system" chose for their URL,
 * while a URL the system sends DIRECT never touches it. Copied into staging by build/modules/platform.
 */
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { installProxyFromEnvironment } from '../src/index.ts'
import { startSystemProxyBridge, type SystemProxyBridge } from '../../../../apps/desktop/src/system-proxy-bridge.ts'

let systemProxy: Server
let systemProxyPort = 0
let bridge: SystemProxyBridge
const seenBySystemProxy: string[] = []
const asked: string[] = []

const listen = (server: Server): Promise<number> => new Promise((resolve) => {
  server.listen(0, '127.0.0.1', () => { resolve((server.address() as AddressInfo).port) })
})

beforeAll(async () => {
  systemProxy = createServer((request, response) => {
    seenBySystemProxy.push(`${request.method ?? ''} ${request.url ?? ''}`)
    response.writeHead(200, { 'content-type': 'application/json' }).end('{"via":"system-proxy"}')
  })
  systemProxy.on('connect', (request, socket) => {
    seenBySystemProxy.push(`CONNECT ${request.url ?? ''}`)
    socket.end('HTTP/1.1 403 Forbidden\r\n\r\n')
  })
  systemProxyPort = await listen(systemProxy)
  // A PAC-like policy: the model API goes through the system proxy, the bypassed host goes direct.
  bridge = await startSystemProxyBridge({
    resolveProxy: (url) => {
      asked.push(url)
      return Promise.resolve(url.includes('bypass.tcw.invalid') ? 'DIRECT' : `PROXY 127.0.0.1:${String(systemProxyPort)}`)
    },
    connectTimeoutMs: 3000,
  })
})

afterAll(async () => {
  await bridge.close()
  await new Promise<void>((resolve) => { systemProxy.close(() => { resolve() }) })
})

describe('TokensCowork system proxy bridge with the DSH proxy client', () => {
  it('routes model and market requests through the system proxy chosen per URL', async () => {
    const environment = new Map([['HTTP_PROXY', bridge.url], ['HTTPS_PROXY', bridge.url]])
    const dispose = await installProxyFromEnvironment({
      get: name => environment.has(name) ? { value: environment.get(name) as string } : undefined,
    }, () => undefined)
    try {
      const plain = await fetch('http://api.tcw.invalid/v1/models')
      expect(await plain.json()).toEqual({ via: 'system-proxy' })
      await fetch('https://api.tcw.invalid/v1/chat/completions', { method: 'POST', body: '{}' }).catch(() => undefined)
      await fetch('https://bypass.tcw.invalid/').catch(() => undefined)
    } finally {
      await dispose()
    }
    expect(seenBySystemProxy).toEqual([
      'GET http://api.tcw.invalid/v1/models',
      'CONNECT api.tcw.invalid:443',
    ])
    expect(asked).toEqual([
      'http://api.tcw.invalid/v1/models',
      'https://api.tcw.invalid/',
      'https://bypass.tcw.invalid/',
    ])
  })
})
