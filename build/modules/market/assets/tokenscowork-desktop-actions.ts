/**
 * TokensCowork: the `desktopActions` Host service. Product plugins ask the Electron shell for application-level
 * actions through it; the plugin market uses `requestRestart` for its "Restart now" button after a change that only
 * takes effect at the next start. The request travels on the Host's existing IPC channel to Electron Main
 * (`apps/desktop/src/tokenscowork-restart.ts`), which asks before interrupting running tasks and then relaunches.
 * `dsh web` and the CLI never provide the service, so the button only appears in the desktop application.
 */
import type { Context } from '@deepseek-ai/cordis'

/** Host → Main message type; Main's restart channel claims it. */
export const TOKENSCOWORK_RESTART_REQUEST = 'tokenscowork-restart-request'

/** Application actions the desktop shell offers to Host plugins. */
export interface TokensCoworkDesktopActions {
  /** Ask the shell to restart the application. Resolves once the request reached Main, not when the restart happens. */
  requestRestart(): Promise<void>
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Present only in the TokensCowork desktop Host. */
    desktopActions: TokensCoworkDesktopActions
  }
}

/**
 * Provide `desktopActions` on the Host root context.
 * @param ctx - the Host root context.
 * @param send - delivers one message to Electron Main on the Host's IPC channel.
 */
export function provideTokensCoworkDesktopActions(ctx: Context, send: (message: object) => Promise<void>): void {
  ctx.provide('desktopActions', {
    requestRestart: () => send({ type: TOKENSCOWORK_RESTART_REQUEST }),
  } satisfies TokensCoworkDesktopActions)
}
