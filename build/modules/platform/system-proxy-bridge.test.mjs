// platform.system-proxy：系统代理桥用本地桩验证（目标服务器、HTTP 上游代理、SOCKS5 上游代理），不访问外网。
// 两个上游代理桩不论被请求哪个地址都连到本地目标服务器，只记录被请求的地址（.invalid 名字不会被解析）。
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, request } from 'node:http'
import { createServer as createTcpServer, connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, before, test } from 'node:test'
import { explicitProxySetting, parseProxyList, startSystemProxyBridge, systemProxyEnvironment } from './assets/system-proxy-bridge.ts'
import { bridgeSystemProxy } from './overlays.mjs'

const listen = server => new Promise(done => server.listen(0, '127.0.0.1', () => done(server.address().port)))
const close = server => new Promise(done => { server.close(() => done()); server.closeAllConnections?.() })

let target
let targetPort
let httpProxy
let httpProxyPort
let socks
let socksPort
const seen = []

before(async () => {
  // 目标：回显方法与路径。
  target = createServer((req, res) => res.end(`target ${req.method} ${req.url}`))
  targetPort = await listen(target)
  // HTTP 上游代理：CONNECT 隧道 + 绝对 URL 转发，记录经过的请求。
  httpProxy = createServer((req, res) => {
    seen.push(`http-proxy ${req.method} ${req.url}`)
    const url = new URL(req.url)
    const out = request({ host: '127.0.0.1', port: targetPort, path: `${url.pathname}${url.search}`, method: req.method, headers: req.headers },
      response => { res.writeHead(response.statusCode, response.headers); response.pipe(res) })
    req.pipe(out)
  })
  httpProxy.on('connect', (req, client, head) => {
    seen.push(`http-proxy CONNECT ${req.url}`)
    const upstream = connect(targetPort, '127.0.0.1', () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      upstream.write(head)
      upstream.pipe(client)
      client.pipe(upstream)
    })
  })
  httpProxyPort = await listen(httpProxy)
  // SOCKS5 上游代理（无认证，域名 / IPv4）。
  socks = createTcpServer((client) => {
    client.once('data', () => {
      client.write(Buffer.from([5, 0]))
      client.once('data', (request) => {
        let host
        let offset
        if (request[3] === 1) { host = [...request.subarray(4, 8)].join('.'); offset = 8 } else { host = request.subarray(5, 5 + request[4]).toString(); offset = 5 + request[4] }
        const port = request.readUInt16BE(offset)
        seen.push(`socks5 ${host}:${port}`)
        const upstream = connect(targetPort, '127.0.0.1', () => {
          client.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 0]))
          upstream.pipe(client)
          client.pipe(upstream)
        })
      })
    })
  })
  socksPort = await listen(socks)
})

after(async () => {
  for (const server of [target, httpProxy, socks]) await close(server)
})

/** 经桥 CONNECT 到 host:port，再在隧道里发一个 HTTP 请求；返回状态行或响应体。 */
function viaConnect(bridgeUrl, authority) {
  const bridge = new URL(bridgeUrl)
  return new Promise((done, fail) => {
    const req = request({ host: bridge.hostname, port: bridge.port, method: 'CONNECT', path: authority })
    req.on('connect', (res, socket) => {
      if (res.statusCode !== 200) { socket.destroy(); done(`status ${res.statusCode}`); return }
      const inner = request({ createConnection: () => socket, path: '/through-tunnel', headers: { host: authority } }, (response) => {
        let body = ''
        response.on('data', chunk => { body += chunk })
        response.on('end', () => { socket.destroy(); done(body) })
      })
      inner.on('error', fail)
      inner.end()
    })
    req.on('error', fail)
    req.end()
  })
}

function viaAbsolute(bridgeUrl, path) {
  const bridge = new URL(bridgeUrl)
  return new Promise((done, fail) => {
    const req = request({ host: bridge.hostname, port: bridge.port, path, agent: false }, (res) => {
      let body = ''
      res.on('data', chunk => { body += chunk })
      res.on('end', () => done({ status: res.statusCode, body }))
    })
    req.on('error', fail)
    req.end()
  })
}

async function withBridge(answer, run) {
  const asked = []
  const bridge = await startSystemProxyBridge({
    resolveProxy: async (url) => { asked.push(url); return typeof answer === 'function' ? answer(url) : answer },
    connectTimeoutMs: 3000,
  })
  try {
    return await run(bridge, asked)
  } finally {
    await bridge.close()
  }
}

test('parses PAC-style answers and drops unsupported entries', () => {
  assert.deepEqual(parseProxyList('PROXY 10.0.0.1:8080; DIRECT'), [{ kind: 'http', host: '10.0.0.1', port: 8080 }, { kind: 'direct' }])
  assert.deepEqual(parseProxyList('HTTPS proxy.corp:443;SOCKS5 [::1]:1080'), [
    { kind: 'https', host: 'proxy.corp', port: 443 }, { kind: 'socks5', host: '::1', port: 1080 }])
  assert.deepEqual(parseProxyList('SOCKS 1.2.3.4:1080; QUIC x:1; PROXY bad'), [])
  assert.deepEqual(parseProxyList('DIRECT'), [{ kind: 'direct' }])
})

test('explicit proxy variables and the Harness .env keep the bridge off', () => {
  assert.equal(explicitProxySetting({ https_proxy: 'http://p:1' }, undefined), 'https_proxy')
  assert.equal(explicitProxySetting({ HTTP_PROXY: '  ' }, undefined), undefined)
  const home = mkdtempSync(join(tmpdir(), 'tcw-proxy-home-'))
  try {
    assert.equal(explicitProxySetting({}, home), undefined)
    writeFileSync(join(home, '.env'), '# comment\nDEEPSEEK_API_KEY=x\nexport ALL_PROXY="http://127.0.0.1:7890"\n')
    assert.match(explicitProxySetting({}, home), /ALL_PROXY$/u)
    writeFileSync(join(home, '.env'), 'HTTPS_PROXY=\n')
    assert.equal(explicitProxySetting({}, home), undefined)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('the Host environment gets the bridge unless the person chose a proxy or turned it off', async () => {
  let started = 0
  const start = async () => { started++; return { url: 'http://127.0.0.1:1', close: async () => {} } }
  assert.deepEqual(await systemProxyEnvironment({ PATH: 'x' }, { home: undefined, start }),
    { PATH: 'x', HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1' })
  assert.deepEqual(await systemProxyEnvironment({ HTTPS_PROXY: 'http://mine:8080' }, { home: undefined, start }), { HTTPS_PROXY: 'http://mine:8080' })
  assert.deepEqual(await systemProxyEnvironment({ TOKENSCOWORK_SYSTEM_PROXY: 'off' }, { home: undefined, start }), { TOKENSCOWORK_SYSTEM_PROXY: 'off' })
  assert.equal(started, 1)
  const failing = await systemProxyEnvironment({ PATH: 'x' }, { home: undefined, start: async () => { throw new Error('no') } })
  assert.deepEqual(failing, { PATH: 'x' })
})

test('loopback targets never consult the system proxy', async () => {
  await withBridge('PROXY 10.255.255.1:1', async (bridge, asked) => {
    assert.equal(await viaConnect(bridge.url, `127.0.0.1:${targetPort}`), 'target GET /through-tunnel')
    assert.deepEqual(asked, [])
  })
})

test('DIRECT from the system connects directly, asking Chromium with the https URL of the target', async () => {
  seen.length = 0
  await withBridge('DIRECT', async (bridge, asked) => {
    // 结果取决于本机 DNS（代理软件的 fake-ip 会把任何名字解析成假地址），只核对没有经过任何代理。
    await viaConnect(bridge.url, 'tcw-direct.invalid:443').catch(() => undefined)
    assert.deepEqual(asked, ['https://tcw-direct.invalid/'])
    assert.deepEqual(seen, [])
  })
})

test('CONNECT follows the system HTTP proxy and leaves name resolution to it', async () => {
  seen.length = 0
  await withBridge(`PROXY 127.0.0.1:${httpProxyPort}`, async (bridge, asked) => {
    assert.equal(await viaConnect(bridge.url, 'api.tcw.invalid:8443'), 'target GET /through-tunnel')
    assert.deepEqual(seen, ['http-proxy CONNECT api.tcw.invalid:8443'])
    assert.deepEqual(asked, ['https://api.tcw.invalid:8443/'])
  })
})

test('a dead first proxy falls back to the next route the system listed', async () => {
  const dead = createTcpServer()
  const deadPort = await listen(dead)
  await close(dead)
  seen.length = 0
  await withBridge(`PROXY 127.0.0.1:${deadPort}; SOCKS5 127.0.0.1:${socksPort}`, async (bridge) => {
    assert.equal(await viaConnect(bridge.url, 'api.tcw.invalid:443'), 'target GET /through-tunnel')
    assert.deepEqual(seen, ['socks5 api.tcw.invalid:443'])
  })
})

test('SOCKS5 tunnels carry IPv4 targets too', async () => {
  seen.length = 0
  await withBridge(`SOCKS5 127.0.0.1:${socksPort}`, async (bridge) => {
    assert.equal(await viaConnect(bridge.url, '10.20.30.40:443'), 'target GET /through-tunnel')
    assert.deepEqual(seen, ['socks5 10.20.30.40:443'])
  })
})

test('nothing usable from the system answers 502 instead of silently going direct', async () => {
  await withBridge('SOCKS 10.255.255.1:1080', async (bridge) => {
    assert.equal(await viaConnect(bridge.url, 'api.tcw.invalid:443'), 'status 502')
  })
})

test('plain http:// requests are forwarded directly or through the HTTP proxy in absolute form', async () => {
  await withBridge('DIRECT', async (bridge) => {
    assert.deepEqual(await viaAbsolute(bridge.url, `http://127.0.0.1:${targetPort}/plain?x=1`), { status: 200, body: 'target GET /plain?x=1' })
  })
  seen.length = 0
  await withBridge(`PROXY 127.0.0.1:${httpProxyPort}`, async (bridge) => {
    assert.deepEqual(await viaAbsolute(bridge.url, 'http://site.tcw.invalid/via-proxy'), { status: 200, body: 'target GET /via-proxy' })
    assert.deepEqual(seen, ['http-proxy GET http://site.tcw.invalid/via-proxy'])
  })
  seen.length = 0
  await withBridge(`SOCKS5 127.0.0.1:${socksPort}`, async (bridge) => {
    assert.deepEqual(await viaAbsolute(bridge.url, 'http://site.tcw.invalid:8080/via-socks'), { status: 200, body: 'target GET /via-socks' })
    assert.deepEqual(seen, ['socks5 site.tcw.invalid:8080'])
  })
})

test('origin-form requests are refused: the bridge is not an origin server', async () => {
  await withBridge('DIRECT', async (bridge) => {
    assert.equal((await viaAbsolute(bridge.url, '/')).status, 400)
  })
})

test('the main.ts transform hands the bridge to the Host environment', { skip: !exists() && 'deepseek-harness 子模块未检出' }, () => {
  const main = readFileSync(resolve(import.meta.dirname, '../../../deepseek-harness/apps/desktop/src/main.ts'), 'utf8').replaceAll('\r\n', '\n')
  const patched = bridgeSystemProxy(main)
  assert.match(patched, /import \{ startSystemProxyBridge, systemProxyEnvironment, type SystemProxyBridge \} from '\.\/system-proxy-bridge\.ts'/u)
  assert.match(patched, /session\.defaultSession\.resolveProxy\(url\)/u)
  assert.doesNotMatch(patched, /hostEnvironment = await loginShell \}/u)
  assert.throws(() => bridgeSystemProxy(patched), /锚点/u)
})

function exists() {
  try { readFileSync(resolve(import.meta.dirname, '../../../deepseek-harness/apps/desktop/src/main.ts')); return true } catch { return false }
}
