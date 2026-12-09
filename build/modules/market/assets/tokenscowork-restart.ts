/**
 * TokensCowork: Electron Main's half of the `desktopActions.requestRestart` service the desktop Host provides
 * (`apps/desktop-host/src/tokenscowork-desktop-actions.ts`). The plugin market asks for a restart after a change that
 * only takes effect at the next start; Main runs its ordinary quit confirmation (it asks only when the Host reports
 * running or scheduled tasks), then relaunches. Requests while a decision is open join it; a cancelled one does nothing.
 */
import type { DesktopHostChannel } from './host-process.ts'

/** Host → Main message type, kept equal to the Host's constant. */
export const TOKENSCOWORK_RESTART_REQUEST = 'tokenscowork-restart-request'

/** Main-process collaborators of one restart decision. */
export interface TokensCoworkRestartOptions {
  /** Whether the application is already quitting; a restart request then does nothing. */
  readonly quitting: () => boolean
  /** The ordinary quit confirmation: true when nothing runs or the person approved. */
  readonly confirm: () => Promise<boolean>
  /** Relaunch after the process exits, then quit without asking again. */
  readonly relaunch: () => void
}

/**
 * Decide one restart request.
 * @param options - quit state, confirmation, and relaunch.
 * @returns whether the application relaunches.
 */
export async function restartOnRequest(options: TokensCoworkRestartOptions): Promise<boolean> {
  if (options.quitting()) return false
  if (!await options.confirm() || options.quitting()) return false
  options.relaunch()
  return true
}

/**
 * The Host channel that claims restart requests; every other message is left to the shell.
 * @param options - the restart collaborators.
 * @returns a channel for `DesktopHostProcess`'s `channels`.
 */
export function createTokensCoworkRestartChannel(options: TokensCoworkRestartOptions): DesktopHostChannel {
  let pending: Promise<boolean> | undefined
  return {
    attach: () => (message: unknown) => {
      if (typeof message !== 'object' || message === null || !('type' in message)
        || message.type !== TOKENSCOWORK_RESTART_REQUEST) return false
      pending ??= restartOnRequest(options)
        .catch((error: unknown) => { console.error('TokensCowork restart request failed', error); return false })
        .finally(() => { pending = undefined })
      return true
    },
  }
}
