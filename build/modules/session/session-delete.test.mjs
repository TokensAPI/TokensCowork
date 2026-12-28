// session：删除会话的外层用例——删除步骤（替身宿主）、路由守卫、浏览器入口加载、两个转换函数。
// 真实 JSONL 存储上的用例在 staging（assets/tokenscowork-session-delete.spec.ts，随 check 运行）。
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { Readable } from 'node:stream'
import { resolve } from 'node:path'
import { test } from 'node:test'
import vm from 'node:vm'
import { createSessionDeleteHandler, isSameOriginRequest } from './assets/lib/index.js'
import { deleteSession, validSessionId } from './assets/lib/session-delete.js'
import { bundleWithSessionDelete, patchWithSessionDelete, retainAgentHandles } from './overlays.mjs'

const pinned = resolve(import.meta.dirname, '../../../deepseek-harness/packages/core/agent/src/index.ts')

const host = { deleteSession: async id => [id] }

test('session ids that read as paths are refused', () => {
  for (const bad of ['', '.', '..', 'a/b', 'a\\b', 'x\0', 'x'.repeat(257), 7]) assert.equal(validSessionId(bad), false)
  assert.equal(validSessionId('session-0b4a7c'), true)
})

test('delegate once to the official registry and preserve its deletion set', async () => {
  const calls = []
  const registry = { deleteSession: async id => { calls.push(id); return [id, 'child'] } }
  assert.deepEqual(await deleteSession(registry, 'p'), { deleted: ['p', 'child'] })
  await assert.rejects(deleteSession(registry, '../p'), { code: 'invalid-id' })
  assert.deepEqual(calls, ['p'])
})

test('failed deletion never archives the selection or removes storage directly', () => {
  const client = readFileSync(resolve(import.meta.dirname, 'assets/lib/client.js'), 'utf8')
  assert.doesNotMatch(client, /workspace\.archiveSession\(/u)
  assert.match(client, /await postDelete\(sessionId\)\s+workspace\.tokensClearDeleted/u)
  assert.doesNotMatch(readFileSync(resolve(import.meta.dirname, 'assets/lib/session-delete.js'), 'utf8'), /node:fs/u)
})

function request({ method = 'POST', headers = {}, body = '{"sessionId":"p"}' } = {}) {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(body)])
  req.method = method
  req.headers = { host: '127.0.0.1:4000', origin: 'http://127.0.0.1:4000', 'content-type': 'application/json', ...headers }
  return req
}

function response() {
  const res = { status: 0, body: '', headers: {} }
  res.writeHead = (status, headers) => { res.status = status; res.headers = headers ?? {}; return res }
  res.end = (text = '') => { res.body = String(text); return res }
  return res
}

const owner = { principal: { kind: 'owner' } }
const quiet = { warn: () => {}, error: () => {} }

test('the route answers only the owner, same-origin, JSON, one session id', async () => {
  let bound = 0
  const handler = createSessionDeleteHandler(() => { bound++; return host }, quiet)
  const cases = [
    [request({ method: 'GET' }), owner, 405],
    [request(), undefined, 403],
    [request(), { principal: { kind: 'remote' } }, 403],
    [request({ headers: { origin: 'http://evil.test' } }), owner, 403],
    [request({ headers: { origin: undefined, 'sec-fetch-site': 'cross-site' } }), owner, 403],
    [request({ headers: { origin: undefined, 'sec-fetch-site': 'same-origin' } }), owner, 403],
    [request({ headers: { origin: undefined } }), undefined, 403],
    [request({ headers: { 'sec-fetch-site': 'cross-site' } }), owner, 403],
    [request({ headers: { 'content-type': 'text/plain' } }), owner, 415],
    [request({ body: '{"sessionId":"p","extra":1}' }), owner, 400],
    [request({ body: '{"sessionId":"../x"}' }), owner, 400],
    [request({ body: 'x'.repeat(5000) }), owner, 400],
  ]
  for (const [req, peer, status] of cases) {
    const res = response()
    await handler(req, res, peer)
    assert.equal(res.status, status, JSON.stringify(req.headers))
  }
  assert.equal(bound, 0)
  const res = response()
  await handler(request(), res, owner)
  assert.equal(res.status, 200)
  assert.deepEqual(JSON.parse(res.body), { deleted: ['p'] })
  assert.equal(res.headers['cache-control'], 'no-store')
})

test('refusals map to 409 with their code; host faults to 500 without details', async () => {
  const refused = createSessionDeleteHandler(() => ({
    deleteSession: async () => { throw Object.assign(new Error(), { name: 'WorkspaceSessionReleaseTimeoutError' }) },
  }), quiet)
  const res = response()
  await refused(request(), res, owner)
  assert.equal(res.status, 409)
  assert.equal(JSON.parse(res.body).code, 'busy')
  const failing = createSessionDeleteHandler(() => { throw new Error('secret path C:\\x') }, quiet)
  const fault = response()
  await failing(request(), fault, owner)
  assert.equal(fault.status, 500)
  assert.doesNotMatch(fault.body, /secret/u)
})

test('the Desktop window reaches the route through its dsh-app:// proxy, which strips Origin (2026-12-12 「删除失败：forbidden」)', async () => {
  const handler = createSessionDeleteHandler(() => host, quiet)
  const forwarded = request({ headers: { origin: undefined } })
  delete forwarded.headers.origin
  const res = response()
  await handler(forwarded, res, owner)
  assert.equal(res.status, 200)
  assert.deepEqual(JSON.parse(res.body), { deleted: ['p'] })
})

test('same-origin needs an Origin naming this Host', () => {
  assert.equal(isSameOriginRequest({ headers: { host: 'localhost:1', origin: 'http://localhost:1' } }), true)
  assert.equal(isSameOriginRequest({ headers: { host: 'localhost:1', origin: 'http://localhost:2' } }), false)
  assert.equal(isSameOriginRequest({ headers: { host: 'localhost:1' } }), false)
})

/* --------------------------- 浏览器入口 --------------------------- */

test('the browser half loads in the lazy-CJS protocol and speaks both languages', () => {
  let loaded
  const sandbox = { window: { __ModuleLoader__: { load: (entry) => { loaded = entry } } }, document: { documentElement: { lang: 'zh-CN' } }, navigator: { language: 'en' } }
  vm.runInNewContext(readFileSync(resolve(import.meta.dirname, 'assets/lib/client.js'), 'utf8'), sandbox)
  assert.equal(loaded.id, '@tokenscowork/desktop-product')
  const plugin = loaded.factory(() => { throw new Error('nothing required at load') })
  assert.equal(typeof plugin.apply, 'function')
  assert.equal(plugin.__sessionDelete.t('menu'), '删除')
  assert.match(plugin.__sessionDelete.t('desc', { title: 'T' }), /“T”.*无法恢复/u)
  sandbox.document.documentElement.lang = 'en-US'
  assert.equal(plugin.__sessionDelete.t('confirm'), 'Delete permanently')
})

/* ------------------------------ 转换 ------------------------------ */

test('the dsh-agent transform retains handles from create, resume and createFromData', { skip: !existsSync(pinned) && 'deepseek-harness 子模块未检出' }, () => {
  const source = readFileSync(pinned, 'utf8').replaceAll('\r\n', '\n')
  const patched = retainAgentHandles(source)
  assert.equal(patched.match(/this\.start\(this\.requireFactory\(\),/gu)?.length, 3)
  assert.equal(patched.match(/target\.start, receiver, \[ownerCtx, request\]\)\.then\(handle => this\.tokensTrack\(handle\)\)/gu)?.length, 1)
  assert.match(patched, /async tokensReleaseAgent\(id: SessionId\): Promise<'released' \| 'absent' \| 'unowned'>/u)
  assert.throws(() => retainAgentHandles(patched), /锚点/u)
})

test('the product bundle gains its Host and browser entries and one patch row', () => {
  const manifest = bundleWithSessionDelete({ name: '@tokenscowork/desktop-product', files: ['cordis.patch.yml'], dsh: { bundle: { patch: './cordis.patch.yml', listedByDefault: false } } })
  assert.deepEqual(manifest.files, ['cordis.patch.yml', 'lib'])
  assert.equal(manifest.exports['.'], './lib/index.js')
  assert.equal(manifest.exports['./client'], './lib/client.js')
  assert.deepEqual(manifest.dsh.bundle, { patch: './cordis.patch.yml', listedByDefault: false })
  const patch = patchWithSessionDelete('- id: remote-config\n  disabled: true\n')
  assert.match(patch, /- insert:\n {4}- id: tokenscowork-session-delete\n {6}name: '@tokenscowork\/desktop-product'/u)
  assert.throws(() => patchWithSessionDelete(patch), /tokenscowork-session-delete/u)
})
