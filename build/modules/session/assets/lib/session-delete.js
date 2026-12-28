// DSH owns deletion order, locks, persistence and notifications. The product only
// releases the live handles it retained and translates refusals for the local UI.
const MAX_ID_LENGTH = 256

export class SessionDeleteError extends Error {
  /**
   * @param {string} code - stable UI refusal code.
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

const refusals = new Map([
  ['WorkspaceSessionDeleteOriginError', ['child', 'Delete this session with its parent.']],
  ['WorkspaceSessionDeleteUnsupportedError', ['storage', 'Session deletion is unavailable.']],
  ['WorkspaceSessionReleaseTimeoutError', ['busy', 'The session is still stopping. Please retry.']],
  ['SessionAlreadyOwnedError', ['owned', 'The session is still open. Close it and retry.']],
  ['WorkspaceSessionDeleteFailedError', ['remove-failed', 'Some session data could not be deleted. Please retry.']],
])

export function bindSessionDeleteHost(ctx) {
  return {
    async deleteSession(id) {
      // Archive uses the same event. Listen only for this deletion's root,
      // and finish releasing descendants before the registry claims writes.
      const unsubscribe = ctx.on('workspace/session-stop', async ({ sessionIds }) => {
        if (sessionIds[0] !== id) return
        for (const target of [...sessionIds].reverse()) {
          await ctx.agents.tokensReleaseAgent(target)
        }
      })
      try {
        return await ctx.workspaceRegistry.deleteSession(id)
      } finally {
        unsubscribe()
      }
    },
  }
}

export async function deleteSession(host, id) {
  if (!validSessionId(id)) throw new SessionDeleteError('invalid-id', 'Invalid session id.')
  try {
    return { deleted: await host.deleteSession(id) }
  } catch (error) {
    // A retry after a successful deletion is safe and removes nothing else.
    if (error?.name === 'WorkspaceUnknownSessionError') return { deleted: [] }
    const refusal = refusals.get(error?.name)
    if (!refusal) throw error
    throw new SessionDeleteError(refusal[0], refusal[1], { cause: error })
  }
}
