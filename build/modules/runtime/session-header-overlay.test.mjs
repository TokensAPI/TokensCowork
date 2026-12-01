import assert from 'node:assert/strict'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { createServer } from 'node:http'
import { registerHooks } from 'node:module'
import { resolve } from 'node:path'
import { after, before, test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { AnchorError } from '../../pipeline/anchors.mjs'
import { addSessionIdHeader } from './session-header-overlay.mjs'

// @deepseek-ai/dsh-llm-pi-ai 0.2.1-rc.2 lib/index.js, the two places this overlay edits. The
// package is an npm dependency with no source in this repository, so the pinned text is kept
// here; the tests further down run the installed adapter against a local HTTP stub whenever a
// staging install exists.
const upstream = `/** Merge deployment headers while removing case-insensitive attribution collisions. */
function requestHeaders(headers) {
	const attribution = attributionHeaders();
	const reserved = new Set(Object.keys(attribution).map((name) => name.toLowerCase()));
	return {
		...Object.fromEntries(Object.entries(headers ?? {}).filter(([name]) => !reserved.has(name.toLowerCase()))),
		...attribution
	};
}
function call(profile, options) {
	return snapshot.models.streamSimple(model, context, {
		...options.sessionId === void 0 ? {} : { sessionId: String(options.sessionId) },
		signal: watchdog.signal,
		headers: requestHeaders(profile.headers)
	});
}
`

/** The headers the patched call site hands pi-ai, for a route's headers and a session id. */
function headersOf(source, profileHeaders, sessionId) {
  return new Function('attributionHeaders', 'snapshot', 'model', 'context', 'watchdog',
    `${source}\nreturn call`)(
    () => ({ 'user-agent': 'dsh-test' }),
    { models: { streamSimple: (_model, _context, options) => options.headers } }, {}, {}, {},
  )({ headers: profileHeaders }, sessionId === undefined ? {} : { sessionId })
}

test('a request with a session id carries X-Session-Id; one without carries none', () => {
  const patched = addSessionIdHeader(upstream)
  assert.deepEqual(headersOf(patched, { 'x-route': 'r' }, 'session-0f1e'), { 'x-route': 'r', 'user-agent': 'dsh-test', 'X-Session-Id': 'session-0f1e' })
  assert.deepEqual(headersOf(patched, { 'x-route': 'r' }, undefined), { 'x-route': 'r', 'user-agent': 'dsh-test' })
  assert.deepEqual(headersOf(patched, undefined, undefined), { 'user-agent': 'dsh-test' })
  assert.deepEqual(headersOf(upstream, undefined, 'session-0f1e'), { 'user-agent': 'dsh-test' })
  assert.equal(headersOf(patched, undefined, '  agent-session-1\n')['X-Session-Id'], 'agent-session-1')
})

test('a route-configured session header wins in any letter case', () => {
  const patched = addSessionIdHeader(upstream)
  for (const name of ['X-Session-Id', 'x-session-id', 'X-SESSION-ID']) {
    assert.deepEqual(headersOf(patched, { [name]: 'configured' }, 'session-0f1e'), { [name]: 'configured', 'user-agent': 'dsh-test' })
  }
})

test('a value that is not a valid single-line header is left out, never altered', () => {
  const patched = addSessionIdHeader(upstream)
  for (const bad of ['', '   ', 'session\r\nX-Evil: 1', 'session id', '会话-1', 'tab\there', 'x'.repeat(257), null]) {
    assert.deepEqual(headersOf(patched, {}, bad), { 'user-agent': 'dsh-test' }, JSON.stringify(bad))
  }
  assert.equal(headersOf(patched, {}, 'x'.repeat(256))['X-Session-Id'], 'x'.repeat(256))
})

test('the overlay is repeatable, keeps CRLF input working and fails closed on drift', () => {
  const patched = addSessionIdHeader(upstream)
  assert.equal(addSessionIdHeader(patched), patched)
  assert.equal(addSessionIdHeader(upstream.replaceAll('\n', '\r\n')), patched)
  assert.throws(() => addSessionIdHeader(upstream.replace('headers: requestHeaders(profile.headers)', 'headers: profile.headers')), AnchorError)
  assert.throws(() => addSessionIdHeader(upstream.replace('function requestHeaders(headers) {', 'function mergeHeaders(headers) {')), AnchorError)
  assert.throws(() => addSessionIdHeader(upstream + upstream.slice(upstream.indexOf('function call'))), AnchorError)
  assert.throws(() => addSessionIdHeader(patched.replace(', options.sessionId)', ')')), /Incomplete product session-id header adaptation/)
})

/* ------------- installed adapter + real pi-ai 1.3.0 against a local HTTP stub ------------- */
const pkg = resolve(import.meta.dirname, '../../../.build/desktop/dsh-plugin-desktop/node_modules/@deepseek-ai/dsh-llm-pi-ai')
const installed = existsSync(resolve(pkg, 'package.json'))
  && JSON.parse(readFileSync(resolve(pkg, 'package.json'), 'utf8')).version === '0.2.1-rc.2'
const skip = !installed && 'no dsh-llm-pi-ai 0.2.1-rc.2 staging install'
// Real path: ESM resolves the adapter's own imports from the real location of a linked staging.
const entryUrl = installed ? `${pathToFileURL(realpathSync(pkg)).href}/lib/index.js` : ''
const tagOf = url => url.match(/\?t0117=(\w+)$/)?.[1]
if (installed) {
  registerHooks({
    load(url, context, next) {
      const result = next(url, context)
      const tag = tagOf(url)
      if (tag === undefined || !url.startsWith(`${entryUrl}?`)) return result
      // A staging that already ran the overlay is turned back into the upstream call for "pristine".
      let source = addSessionIdHeader(String(result.source))
      if (tag === 'pristine') {
        source = source.replace('headers: tokensSessionHeaders(requestHeaders(profile.headers), options.sessionId)', 'headers: requestHeaders(profile.headers)')
      }
      return { ...result, source: `${source}\nexport { resolveProfiles as t0117ResolveProfiles };\n` }
    },
  })
}

const sse = events => events.map(([event, data]) => `${event === undefined ? '' : `event: ${event}\n`}data: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`).join('')
const chunk = (delta, finish) => ({ id: 'c1', object: 'chat.completion.chunk', created: 1, model: 'stub', choices: [{ index: 0, delta, ...finish === undefined ? {} : { finish_reason: finish } }] })
const message = { type: 'message', id: 'msg_1', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'ok', annotations: [] }] }
const replies = {
  '/v1/chat/completions': () => sse([[undefined, chunk({ role: 'assistant', content: 'ok' })], [undefined, chunk({}, 'stop')], [undefined, '[DONE]']]),
  '/v1/messages': () => sse([
    ['message_start', { type: 'message_start', message: { id: 'm1', type: 'message', role: 'assistant', model: 'stub', content: [], usage: { input_tokens: 1, output_tokens: 1 } } }],
    ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
    ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok' } }],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 2 } }],
    ['message_stop', { type: 'message_stop' }],
  ]),
  '/v1/responses': () => sse([
    ['response.created', { type: 'response.created', response: { id: 'r1', status: 'in_progress', output: [] } }],
    ['response.output_item.added', { type: 'response.output_item.added', output_index: 0, item: { ...message, status: 'in_progress', content: [] } }],
    ['response.content_part.added', { type: 'response.content_part.added', output_index: 0, item_id: 'msg_1', content_index: 0, part: { type: 'output_text', text: '', annotations: [] } }],
    ['response.output_text.delta', { type: 'response.output_text.delta', output_index: 0, item_id: 'msg_1', content_index: 0, delta: 'ok' }],
    ['response.output_item.done', { type: 'response.output_item.done', output_index: 0, item: message }],
    ['response.completed', { type: 'response.completed', response: { id: 'r1', status: 'completed', output: [message],
      usage: { input_tokens: 1, output_tokens: 2, total_tokens: 3, input_tokens_details: { cached_tokens: 0 } } } }],
  ]),
}

let server
let origin
const seen = []
before(async () => {
  if (!installed) return
  server = createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      seen.push({ path: req.url, headers: req.headers, raw: req.rawHeaders })
      const reply = replies[req.url]
      if (reply === undefined) {
        res.writeHead(404).end()
        return
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' }).end(reply())
    })
  })
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  origin = `http://127.0.0.1:${server.address().port}`
})
after(() => server?.close())

const protocols = [
  ['openai-completions', '/v1'],
  ['openai-responses', '/v1'],
  ['anthropic-messages', ''],
]

/** Stream one request through the installed adapter; returns the request the stub received and the last chunk. */
async function send(tag, api, { sessionId, headers } = {}) {
  const { PiAiAdapter, t0117ResolveProfiles } = await import(`${entryUrl}?t0117=${tag}`)
  const route = { api, baseURL: `${origin}${protocols.find(([name]) => name === api)[1]}`, models: [{ id: 'stub' }], ...headers === undefined ? {} : { headers } }
  const profiles = t0117ResolveProfiles({ stub: route })
  const adapter = new PiAiAdapter({ profiles: () => profiles, resolveApiKey: async () => 'local-stub', auth: {} })
  const before = seen.length
  const chunks = []
  let error
  try {
    for await (const item of adapter.stream({
      provider: 'stub', model: 'stub', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
      ...sessionId === undefined ? {} : { sessionId },
    })) chunks.push(item)
  } catch (caught) {
    error = caught
  }
  assert.ok(seen.length - before <= 1, 'at most one request reached the stub')
  return { request: seen.length > before ? seen.at(-1) : undefined, last: chunks.at(-1), error }
}
const sessionHeaders = request => request.raw.filter((_, i) => i % 2 === 0 && request.raw[i].toLowerCase() === 'x-session-id').length

for (const [api] of protocols) {
  test(`${api}: the real request carries X-Session-Id only when the call has a session id`, { skip }, async () => {
    const pristine = await send('pristine', api, { sessionId: 'session-6c1d2f4e' })
    assert.equal(pristine.request.headers['x-session-id'], undefined, 'upstream sends no session header')
    assert.equal(pristine.last.type, 'finish')

    const withSession = await send('patched', api, { sessionId: 'session-6c1d2f4e' })
    assert.equal(withSession.request.headers['x-session-id'], 'session-6c1d2f4e')
    assert.equal(sessionHeaders(withSession.request), 1)
    assert.equal(withSession.request.headers['x-session-affinity'], undefined)
    assert.equal(withSession.last.type, 'finish')
    assert.deepEqual(withSession.last, pristine.last)

    const without = await send('patched', api)
    assert.equal(without.request.headers['x-session-id'], undefined)
    assert.equal(without.last.type, 'finish')
  })

  test(`${api}: a route-configured X-Session-Id is kept and invalid ids are dropped without failing the request`, { skip }, async () => {
    const configured = await send('patched', api, { sessionId: 'session-6c1d2f4e', headers: { 'x-session-id': 'route-pinned', 'x-route': 'kept' } })
    assert.equal(configured.request.headers['x-session-id'], 'route-pinned')
    assert.equal(sessionHeaders(configured.request), 1)
    assert.equal(configured.request.headers['x-route'], 'kept')
    assert.equal(configured.last.type, 'finish')

    for (const bad of ['session\r\nX-Evil: 1', '会话-1', 'x'.repeat(257)]) {
      const label = JSON.stringify(bad.slice(0, 20))
      const pristine = await send('pristine', api, { sessionId: bad })
      const dropped = await send('patched', api, { sessionId: bad })
      // The overlay never changes the outcome: same request reached (or not), same last chunk.
      assert.equal(dropped.request === undefined, pristine.request === undefined, label)
      assert.deepEqual(dropped.last, pristine.last, label)
      if (api === 'openai-responses' && bad !== 'x'.repeat(257)) {
        // pi-ai's own Responses client puts the session id in session_id / x-client-request-id,
        // which Fetch rejects for these values with or without this overlay.
        assert.equal(pristine.request, undefined, label)
        continue
      }
      assert.equal(dropped.request.headers['x-session-id'], undefined, label)
      assert.equal(dropped.request.headers['x-evil'], undefined)
      assert.equal(dropped.last.type, 'finish')
    }
  })
}

test('openai-responses: pi-ai itself already sends the session id as session_id and x-client-request-id', { skip }, async () => {
  const { request } = await send('pristine', 'openai-responses', { sessionId: 'session-6c1d2f4e' })
  assert.equal(request.headers.session_id, 'session-6c1d2f4e')
  assert.equal(request.headers['x-client-request-id'], 'session-6c1d2f4e')
  for (const api of ['openai-completions', 'anthropic-messages']) {
    const other = await send('pristine', api, { sessionId: 'session-6c1d2f4e' })
    assert.deepEqual(Object.keys(other.request.headers).filter(name => /session|client-request/.test(name)), [], api)
  }
})

test('the installed adapter still has both places this overlay edits', { skip: !existsSync(pkg) && 'no staging install' }, () => {
  const patched = addSessionIdHeader(readFileSync(resolve(pkg, 'lib/index.js'), 'utf8'))
  assert.equal(patched.split('tokensSessionHeaders(').length - 1, 2)
})
