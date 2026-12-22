// TokensCowork product bundle, Host half: the private route that permanently deletes one Session.
//
// POST /tokens/session/delete { "sessionId": "..." }. The route keeps the web server's default
// `required` admission (an authenticated Peer), then accepts only the Host's owner principal,
// same-origin requests and a JSON body naming exactly one Session — remote-access peers, other
// origins and plain browsers are refused. Deletions run one at a time. The steps live in
// ./session-delete.js; the Session menu row and its confirmation live in ./client.js.

import { bindSessionDeleteHost, deleteSession, SessionDeleteError, validSessionId } from './session-delete.js'

export const name = 'tokenscowork-session-delete'

/** Must match DELETE_PATH in ./client.js. */
export const SESSION_DELETE_PATH = '/tokens/session/delete'

const MAX_BODY_BYTES = 4096

/**
 * Same-origin check over the request's own Host header: a browser always sends Origin on a POST,
 * and only this Host's page may name this Host as its origin.
 * @param {import('node:http').IncomingMessage} req
 * @returns {boolean}
 */
export function isSameOriginRequest(req) {
  const host = req.headers?.host
  const origin = req.headers?.origin
  if (typeof host !== 'string' || host === '' || typeof origin !== 'string') return false
  if (req.headers?.['sec-fetch-site'] === 'cross-site') return false
  try {
    return new URL(origin).host === host
  } catch {
    return false
  }
}

/**
 * Whether a request may reach the owner-only delete route. A browser always sends Origin on a POST, so a request
 * carrying one must name this Host (no cross-site page can delete sessions). The Desktop window does not reach the
 * Host directly: its dsh-app:// proxy (apps/desktop web-document forwardWebRequest) admits only the application
 * origin and strips Origin and Sec-Fetch-Site before forwarding, the same way every upstream owner-only route is
 * reached. Such a request, with no Origin and no cross-site marker, relies on the owner credential alone.
 */
export function isTrustedCaller(req) {
  const origin = req.headers?.origin
  if (typeof origin === 'string') return isSameOriginRequest(req)
  return req.headers?.['sec-fetch-site'] === undefined
}

function send(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
  res.end(JSON.stringify(body))
}

async function readJson(req) {
  const chunks = []
  let total = 0
  for await (const chunk of req) {
    total += chunk.length
    if (total > MAX_BODY_BYTES) return undefined
    chunks.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    return undefined
  }
}

/**
 * The route handler, separated from registration for the outer tests.
 * @param {() => import('./session-delete.js').SessionDeleteHost} bind - binds the live Host services per request.
 * @param {{ warn(message: string): void, error(message: string): void }} log
 */
export function createSessionDeleteHandler(bind, log) {
  /** One deletion at a time: every step assumes no other deletion interleaves. */
  let queue = Promise.resolve()
  return async (req, res, peer) => {
    if (req.method !== 'POST') {
      res.writeHead(405, { allow: 'POST', 'cache-control': 'no-store' }).end()
      return
    }
    if (peer?.principal?.kind !== 'owner' || !isTrustedCaller(req)) {
      send(res, 403, { error: 'forbidden' })
      return
    }
    if (!/^application\/json\b/iu.test(String(req.headers?.['content-type'] ?? ''))) {
      send(res, 415, { error: 'expected application/json' })
      return
    }
    const body = await readJson(req)
    const sessionId = body !== null && typeof body === 'object' && !Array.isArray(body)
      && Object.keys(body).length === 1 ? body.sessionId : undefined
    if (!validSessionId(sessionId)) {
      send(res, 400, { error: 'invalid session deletion request' })
      return
    }
    const run = queue.then(() => deleteSession(bind(), sessionId))
    queue = run.then(() => undefined, () => undefined)
    try {
      send(res, 200, await run)
    } catch (error) {
      if (error instanceof SessionDeleteError) {
        log.warn(`session delete refused for "${sessionId}" (${error.code}): ${error.message}`)
        send(res, 409, { error: error.message, code: error.code })
        return
      }
      log.error(`session delete failed for "${sessionId}": ${String(error)}`)
      send(res, 500, { error: 'session could not be deleted' })
    }
  }
}

/** @param {any} ctx */
export function apply(ctx) {
  if (typeof ctx.inject !== 'function') return
  // webServer exists only in Web compositions (Desktop and `dsh web`); the Session services with it.
  ctx.inject(['webServer', 'workspaceRegistry', 'sessionPersistence', 'sessions', 'agents'], (scope) => {
    const log = {
      warn: (message) => { if (typeof scope.logger?.warn === 'function') scope.logger.warn(message); else console.warn(message) },
      error: (message) => { if (typeof scope.logger?.error === 'function') scope.logger.error(message); else console.error(message) },
    }
    scope.effect(() => scope.webServer.register({
      name: 'tokenscowork-session-delete',
      kind: 'exact',
      path: SESSION_DELETE_PATH,
      handler: createSessionDeleteHandler(() => bindSessionDeleteHost(scope), log),
    }), 'tokenscowork: session delete route')
  })
}
