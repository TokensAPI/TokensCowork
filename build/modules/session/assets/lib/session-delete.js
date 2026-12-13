// TokensCowork product bundle: permanent Session deletion, Host-side steps.
//
// Pure orchestration over injected Host capabilities, so the same code runs in
// the Desktop Host, in the outer tests (fake Host) and in the staging spec
// (real JSONL persistence). Order is the safety argument:
//   archive with stopActivity (durable; blocks every later wake) ->
//   wait until nothing runs -> dispose the live Agent through its retained
//   handle (stops the loop, closes the write handle, releases the lease) ->
//   prove no writer owns the log -> remove the Session directory (every
//   format generation, the lock, the subagent children) -> only then forget
//   the id in the Workspace registry.
// Any refusal before the removal leaves the Session archived, never half
// deleted; a repeated call after a crash finishes the registry cleanup.
//
// Plain JavaScript (no build step), like the rest of the product bundle.

import { readdir, rm } from 'node:fs/promises'
import { dirname, relative, resolve, sep } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

/** Longest id the route accepts; DSH ids are `session-<uuid>`. */
const MAX_ID_LENGTH = 256

/** Refusals the route answers with 409; anything else is a Host fault. */
export const REFUSALS = Object.freeze(['invalid-id', 'child', 'busy', 'owned', 'storage', 'remove-failed'])

/** A deletion the Host refused or could not finish; the Session stays archived unless the code says otherwise. */
export class SessionDeleteError extends Error {
  /**
   * @param {string} code - one of {@link REFUSALS}.
   * @param {string} message - operator-facing reason.
   * @param {{ cause?: unknown }} [options]
   */
  constructor(code, message, options) {
    super(message, options)
    this.name = 'SessionDeleteError'
    this.code = code
  }
}

/**
 * The ids the route accepts: what a JSONL backend could have written, nothing that reads as a path.
 * @param {unknown} value
 * @returns {value is string}
 */
export function validSessionId(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_ID_LENGTH
    && !/[\\/\0]/u.test(value) && value !== '.' && value !== '..'
}

/** Sessions that live under a parent and are deleted with it: subagent children and side conversations. */
function isChild(header) {
  return (header.origin === 'subagent' || header.origin === 'side') && header.parentSession !== undefined
}

/**
 * Child Sessions of `id` (subagents and side conversations, transitively), deepest first.
 * Ordinary forks are independent Sessions and are never included.
 * @param {string} id
 * @param {readonly { id: string, parentSession?: string, origin?: string }[]} headers
 * @returns {string[]}
 */
export function childSessions(id, headers) {
  const children = new Map()
  for (const header of headers) {
    if (!isChild(header)) continue
    const list = children.get(header.parentSession) ?? []
    list.push(header.id)
    children.set(header.parentSession, list)
  }
  const ordered = []
  const seen = new Set([id])
  const visit = (parent) => {
    for (const child of children.get(parent) ?? []) {
      if (seen.has(child)) continue
      seen.add(child)
      visit(child)
      ordered.push(child)
    }
  }
  visit(id)
  return ordered
}

/**
 * The directory the JSONL backend owns for one Session: the parent of its selected generation file,
 * checked to sit exactly two levels below the session root (`<root>/<project>/<session>`).
 * @param {string} root - the backend's configured root.
 * @param {string} logPath - `snapshot.location.path`.
 * @returns {string}
 */
export function sessionDirectory(root, logPath) {
  const base = resolve(root)
  const directory = resolve(dirname(logPath))
  const parts = relative(base, directory).split(sep)
  if (parts.length !== 2 || parts.some(part => part === '' || part === '..')) {
    throw new SessionDeleteError('storage', `session directory "${directory}" is not inside the session root`)
  }
  return directory
}

/** A JSONL Session directory holds `session*.jsonl*` generations; anything else is not ours to remove. */
function looksLikeSessionDirectory(names) {
  return names.some(name => /^session(?:\.v\d+)?\.jsonl(?:\.zstd)?$/u.test(name))
}

/**
 * Permanently delete one top-level Session and its child Sessions.
 * @param {SessionDeleteHost} host - bound Host capabilities (see {@link bindSessionDeleteHost}).
 * @param {string} id - the Session to delete.
 * @param {{ stopTimeoutMs?: number, pollMs?: number }} [options]
 * @returns {Promise<{ deleted: string[] }>} removed ids, parent first; empty when storage already held none.
 */
export async function deleteSession(host, id, options = {}) {
  if (!validSessionId(id)) throw new SessionDeleteError('invalid-id', 'invalid session id')
  const stopTimeoutMs = options.stopTimeoutMs ?? 15_000
  const pollMs = options.pollMs ?? 100

  const own = host.liveHeader(id) ?? (await host.stat(id))?.header
  if (own === undefined) {
    // Nothing stored: a repeated call after the removal, or an id that never existed.
    await host.forget(id)
    return { deleted: [] }
  }
  if (isChild(own)) {
    throw new SessionDeleteError('child', 'a subagent or side session is deleted together with its parent session')
  }
  const stored = await host.list()
  const targets = [...childSessions(id, stored.map(snapshot => snapshot.header)), id]

  await host.archive(id)

  const deadline = host.now() + stopTimeoutMs
  for (;;) {
    const activity = await host.activity(id)
    if (activity.length === 0 && !targets.some(target => host.running(target))) break
    if (host.now() >= deadline) {
      throw new SessionDeleteError('busy', 'the session still has work in progress; it was archived and not deleted')
    }
    await host.sleep(pollMs)
  }

  for (const target of targets) {
    let released
    try {
      released = await host.release(target)
    } catch (error) {
      // Upstream teardown leaves the registries before it reports a failed final drain;
      // only a still-attached Session is a reason to stop.
      if (host.attached(target)) {
        throw new SessionDeleteError('owned', `session "${target}" could not be released: ${String(error)}; it was archived and not deleted`, { cause: error })
      }
      host.warn(`session delete: releasing "${target}" reported a teardown failure after detaching: ${String(error)}`)
      released = 'released'
    }
    if (released === 'unowned' || host.attached(target)) {
      throw new SessionDeleteError('owned', `session "${target}" is still open in this process and could not be released; it was archived and not deleted`)
    }
  }

  const directories = []
  for (const target of targets) {
    const snapshot = await host.stat(target)
    // Pending (never materialized) Sessions own nothing on disk.
    if (snapshot?.location?.path === undefined) continue
    if (snapshot.formatStatus === 'migration-required') {
      // A write open would first publish the migrated successor; a historical generation has no
      // current-format writer to prove absent, and this process just released its own.
      host.warn(`session delete: "${target}" is stored in a historical format; removing it without a write claim`)
    } else {
      try {
        await host.claimWriter(target)
      } catch (error) {
        if (error instanceof Error && error.name === 'SessionAlreadyOwnedError') {
          throw new SessionDeleteError('owned', `another process still writes session "${target}"; it was archived and not deleted`, { cause: error })
        }
        throw new SessionDeleteError('storage', `session "${target}" could not be checked for other writers: ${String(error)}; it was archived and not deleted`, { cause: error })
      }
    }
    const directory = sessionDirectory(host.root, snapshot.location.path)
    const names = await host.entries(directory)
    if (names === undefined) continue
    if (!looksLikeSessionDirectory(names)) {
      throw new SessionDeleteError('storage', `"${directory}" does not look like a session directory; nothing was removed`)
    }
    directories.push([target, directory])
  }

  const deleted = []
  for (const [target, directory] of directories) {
    try {
      await host.removeDirectory(directory)
    } catch (error) {
      throw new SessionDeleteError('remove-failed', `could not remove "${directory}": ${String(error)}`, { cause: error })
    }
    if (await host.stat(target) !== undefined) {
      throw new SessionDeleteError('remove-failed', `storage still lists session "${target}" after its directory was removed`)
    }
    deleted.push(target)
  }

  for (const target of targets) await host.forget(target)
  // DSH 0.2.3 keeps a projection checkpoint of each Session (title, stats, last messages) in its own storage domain.
  // It is a cache, so a failure only warns; the Session itself is already gone.
  for (const target of targets) {
    try {
      await host.forgetCachedProjection?.(target)
    } catch (error) {
      host.warn(`session delete: could not drop the cached projection of "${target}": ${String(error)}`)
    }
  }
  return { deleted: deleted.reverse() }
}

/**
 * @typedef {object} SessionDeleteHost
 * @property {string} root - the JSONL backend's session root.
 * @property {() => Promise<readonly { header: object, location?: { path: string }, formatStatus?: string }[]>} list
 * @property {(id: string) => Promise<{ header: object, location?: { path: string }, formatStatus?: string } | undefined>} stat
 * @property {(id: string) => object | undefined} liveHeader
 * @property {(id: string) => Promise<void>} archive - archive durably with stopActivity.
 * @property {(id: string) => Promise<readonly unknown[]>} activity
 * @property {(id: string) => boolean} running
 * @property {(id: string) => boolean} attached
 * @property {(id: string) => Promise<'released' | 'absent' | 'unowned'>} release
 * @property {(id: string) => Promise<void>} claimWriter
 * @property {(path: string) => Promise<readonly string[] | undefined>} entries
 * @property {(path: string) => Promise<void>} removeDirectory
 * @property {(id: string) => Promise<void>} forget
 * @property {(ms: number) => Promise<void>} sleep
 * @property {() => number} now
 * @property {(message: string) => void} warn
 */

/**
 * Bind the deletion's Host capabilities to the live services.
 * @param {any} ctx - scope holding workspaceRegistry, sessionPersistence, sessions and agents.
 * @returns {SessionDeleteHost}
 */
export function bindSessionDeleteHost(ctx) {
  const persistence = ctx.sessionPersistence
  const root = persistence?.config?.root
  if (typeof root !== 'string' || root === '') {
    throw new SessionDeleteError('storage', 'session storage is not the JSONL backend; deletion is unavailable')
  }
  const registry = ctx.workspaceRegistry
  return {
    root: resolve(root),
    list: () => persistence.list(),
    stat: id => persistence.stat(id),
    liveHeader: id => ctx.sessions.get(id)?.header,
    archive: id => registry.archiveSession(id, { stopActivity: true }),
    activity: id => ctx.waterfall('workspace/session-activity', { sessionId: id }, () => Promise.resolve([])),
    running: id => ctx.agents.get(id)?.status === 'running',
    attached: id => ctx.sessions.get(id) !== undefined || ctx.agents.get(id) !== undefined,
    release: async (id) => {
      if (typeof ctx.agents.tokensReleaseAgent === 'function') return ctx.agents.tokensReleaseAgent(id)
      return ctx.agents.get(id) === undefined ? 'absent' : 'unowned'
    },
    claimWriter: async (id) => {
      const handle = await persistence.open(id, 'write')
      await handle.close()
    },
    entries: async (path) => {
      try {
        return await readdir(path)
      } catch (error) {
        if (error?.code === 'ENOENT') return undefined
        throw error
      }
    },
    // Windows: a search indexer or antivirus scan may hold a file briefly.
    removeDirectory: path => rm(path, { recursive: true, force: false, maxRetries: 5, retryDelay: 200 }),
    forget: async (id) => {
      for (const workspace of registry.list()) await workspace.detachSession(id)
      await registry.unpinSession(id)
      // Last: the id leaves the archive set only after its storage is gone.
      await registry.unarchiveSession(id)
    },
    // The projection cache (session-projection-cache) exposes no removal; its storage-domain table does. A Host without
    // the cache, or a changed private shape, leaves the record to the cache's own identity check and only warns.
    forgetCachedProjection: async (id) => {
      let cache
      try {
        cache = typeof ctx.get === 'function' ? ctx.get('sessionProjectionCache') : undefined
      } catch {
        cache = undefined
      }
      if (cache === undefined) return
      const table = cache.table
      if (typeof table?.delete !== 'function') {
        throw new Error('sessionProjectionCache has no deletable table')
      }
      await table.delete(id)
    },
    sleep: ms => delay(ms),
    now: () => Date.now(),
    warn: (message) => {
      if (typeof ctx.logger?.warn === 'function') ctx.logger.warn(message)
      else console.warn(message)
    },
  }
}
