/**
 * TokensCowork: Electron Main's half of the Host's `desktopRuntime.openExternal`
 * (`apps/desktop-host/src/tokenscowork-desktop-runtime.ts`). The TokensAPI sign-in plugin opens the login page in the
 * default browser through it. Main checks the address again -- HTTPS, or HTTP on a loopback host -- before handing it
 * to the shell, so a Host message can never launch a file or a custom scheme.
 */
import type { DesktopHostChannel } from './host-process.ts'

/** Host → Main message type, kept equal to the Host's constant. */
export const TOKENSCOWORK_OPEN_EXTERNAL = 'tokenscowork-open-external'

/**
 * @param url - the address in the message.
 * @returns the address when it is HTTPS or loopback HTTP, otherwise undefined.
 */
export function allowedExternalUrl(url: unknown): string | undefined {
  try {
    const target = new URL(String(url ?? ''))
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(target.hostname.toLowerCase())
    return target.protocol === 'https:' || (target.protocol === 'http:' && loopback) ? target.href : undefined
  } catch {
    return undefined
  }
}

/**
 * The Host channel that claims open-external requests; every other message is left to the shell.
 * @param open - the shell's opener (`shell.openExternal`).
 * @returns a channel for `DesktopHostProcess`'s `channels`.
 */
export function createTokensCoworkOpenExternalChannel(open: (url: string) => Promise<void>): DesktopHostChannel {
  return {
    attach: () => (message: unknown) => {
      if (typeof message !== 'object' || message === null || !('type' in message)
        || message.type !== TOKENSCOWORK_OPEN_EXTERNAL) return false
      const url = allowedExternalUrl('url' in message ? message.url : undefined)
      if (url === undefined) console.error('TokensCowork open-external: refused an address that is not HTTPS or loopback HTTP')
      else void open(url).catch((error: unknown) => { console.error('TokensCowork open-external failed', error) })
      return true
    },
  }
}
