/**
 * TokensCowork: the `desktopRuntime` Host service, narrowed to `openExternal`. The built-in TokensAPI sign-in plugin
 * (@tokensapi/dsh-login) hands the TokensAPI login page to the person's default browser through it -- password, Google,
 * wallet extensions and passkeys all work there -- and the signed-in result returns on the plugin's own loopback
 * callback. The request travels on the Host's existing IPC channel to Electron Main
 * (`apps/desktop/src/tokenscowork-open-external.ts`), which checks the address again and opens it. `dsh web` and the
 * CLI never provide the service, so the plugin offers browser sign-in only in the desktop application, as in 0.7.x.
 */
import type { Context } from '@deepseek-ai/cordis'

/** Host → Main message type; Main's open-external channel claims it. */
export const TOKENSCOWORK_OPEN_EXTERNAL = 'tokenscowork-open-external'

/** The desktop capabilities product plugins reach through `desktopRuntime` (0.7.x name, one method). */
export interface TokensCoworkDesktopRuntime {
  /**
   * Open an address in the default browser: HTTPS, or HTTP on a loopback host.
   * Resolves once the request reached Main; rejects an address of any other kind.
   */
  openExternal(url: string): Promise<void>
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Present only in the TokensCowork desktop Host. */
    desktopRuntime: TokensCoworkDesktopRuntime
  }
}

/**
 * The one rule both ends apply: HTTPS, or HTTP on localhost / 127.0.0.1 / [::1] (the plugin's own site rule, so a
 * locally run console still opens). Anything else -- file:, custom schemes, plain HTTP elsewhere -- is refused, so
 * this never becomes a general "launch anything" door.
 * @param url - the address a plugin asks to open.
 * @returns the normalized address.
 * @throws when the address is not one of those.
 */
export function tokensCoworkExternalUrl(url: unknown): string {
  const target = new URL(String(url ?? ''))
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(target.hostname.toLowerCase())
  if (target.protocol !== 'https:' && !(target.protocol === 'http:' && loopback)) {
    throw new Error('openExternal: HTTPS (or loopback HTTP) required')
  }
  return target.href
}

/**
 * Provide `desktopRuntime` on the Host root context.
 * @param ctx - the Host root context.
 * @param send - delivers one message to Electron Main on the Host's IPC channel.
 */
export function provideTokensCoworkDesktopRuntime(ctx: Context, send: (message: object) => Promise<void>): void {
  ctx.provide('desktopRuntime', {
    openExternal: async (url: string) => {
      await send({ type: TOKENSCOWORK_OPEN_EXTERNAL, url: tokensCoworkExternalUrl(url) })
    },
  } satisfies TokensCoworkDesktopRuntime)
}
