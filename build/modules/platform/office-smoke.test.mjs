// T0135: the packaging-time Office self-check uses the product's 150 s office-kit timeout and retries once on a LibreOffice timeout.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { OFFICE_SMOKE_TIMEOUT_MS, officeSmokeTimeout } from './overlays.mjs'

const root = resolve(import.meta.dirname, '..', '..', '..')
const smoke = resolve(root, 'deepseek-harness/apps/desktop/scripts/smoke-runtime.ts')
const bundle = readFileSync(resolve(root, 'build/modules/product/desktop-product.cordis.patch.yml'), 'utf8')

test('the self-check timeout is the one the product gives its users', () => {
  assert.match(bundle, new RegExp(`- id: office-kit\\n  config:\\n    timeoutMs: ${OFFICE_SMOKE_TIMEOUT_MS}\\n`, 'u'))
})

test('the smoke profile patch adds office-kit next to the web server row, and only the Office requests retry', { skip: !existsSync(smoke) && 'deepseek-harness not checked out' }, () => {
  const patched = officeSmokeTimeout(readFileSync(smoke, 'utf8'))
  assert.ok(patched.includes("'- id: webserver\\n  config:\\n    host: 127.0.0.1\\n    port: 0\\n'\n      + '- id: office-kit\\n  config:\\n    timeoutMs: 150000\\n')"))
  assert.equal((patched.match(/officeRequest\(`\/desktop-smoke-office/gu) ?? []).length, 2)
  assert.match(patched, /if \(!\/timed out\/iu\.test\(reason\)\) return new Response\(reason, \{ status: first\.status \}\)/u)
  // Skills, plugin routes and Host readiness keep their upstream checks.
  assert.ok(patched.includes("fetch(new URL('/desktop-smoke-skills', ready.url)"))
})

test('the retry helper retries once on a timeout and never on another failure', async () => {
  const patched = officeSmokeTimeout(existsSync(smoke) ? readFileSync(smoke, 'utf8') : '')
  const body = /const officeRequest = (async \(path: string, timeoutMs: number\): Promise<Response> => \{[\s\S]*?\n {4}\})\n/u.exec(patched)?.[1]
  assert.ok(body)
  const make = (answers, calls) => new Function('fetch', 'ready', 'cookie', 'Response', 'console',
    `return ${body.replace(': Promise<Response>', '').replace('(path: string, timeoutMs: number)', '(path, timeoutMs)')}`)(
    async () => { calls.push(1); return answers.shift() }, { url: 'http://127.0.0.1:1/' }, '', Response, { log() {} })
  const answer = (status, text) => new Response(text, { status })
  let calls = []
  assert.equal((await make([answer(500, 'OfficeKitError: LibreOffice conversion timed out.'), answer(200, 'ok')], calls)('/x', 1000)).status, 200)
  assert.equal(calls.length, 2)
  calls = []
  const failed = await make([answer(500, 'invalid input'), answer(200, 'ok')], calls)('/x', 1000)
  assert.equal(failed.status, 500)
  assert.equal(await failed.text(), 'invalid input')
  assert.equal(calls.length, 1)
})
