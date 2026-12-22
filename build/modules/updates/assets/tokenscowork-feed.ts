/**
 * TokensCowork additions to the official update feed requests (electron-updater generic provider).
 *
 * The product's feed (market /dsh-desk/feeds/<target>/<channel>.yml, T0127) answers each caller
 * with the version the app rollout gives it. Two request headers let it do that per account and in
 * the user's language; both go on the feed YAML request only, never on installer or blockmap
 * downloads (those reach GitHub / a CDN):
 *   - Authorization: Bearer <TokensAPI Key>  -- account / organization rollout lists. Read from the
 *     Harness credentials the login plugin writes ($DSH_HOME/.credentials.yaml refs.TOKENSAPI_API_KEY),
 *     else the TOKENSAPI_API_KEY environment variable; absent means no header (device-bucket rollout
 *     only). Sent only to an https feed or a loopback one (local end-to-end tests).
 *   - x-client-locale: the shell's current UI language, which picks the release-notes language.
 *
 * The feed's releaseNotes are shown as plain text in the update dialog (releaseNotesText).
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/** Credentials document the Harness keeps in its home (same name as @deepseek-ai/dsh-credentials-local). */
export const CREDENTIALS_FILENAME = '.credentials.yaml'
/** Credential reference the TokensAPI login plugin stores the account's API Key under. */
export const TOKENSAPI_KEY_REF = 'TOKENSAPI_API_KEY'

const MAX_NOTES = 4000

let readLocale: (() => string | undefined) | undefined

/** Main process: how to read the shell's current UI language for each feed request. */
export function setTokensCoworkFeedLocale(read: () => string | undefined): void {
  readLocale = read
}

/** One YAML scalar as the credentials writer emits it: plain, 'single' or "double" quoted. */
function scalar(raw: string): string | undefined {
  const value = raw.trim()
  if (value === '' || value === '~' || value === 'null') return undefined
  if (value.startsWith("'")) {
    const end = value.lastIndexOf("'")
    return end > 0 ? value.slice(1, end).replaceAll("''", "'") : undefined
  }
  if (value.startsWith('"')) {
    try { return JSON.parse(value.slice(0, value.lastIndexOf('"') + 1)) as string } catch { return undefined }
  }
  return value.replace(/\s+#.*$/u, '')
}

/**
 * The TokensAPI Key in a credentials document: `refs.<TOKENSAPI_KEY_REF>`. Only the top-level `refs:`
 * block is read (two-space keys under it); anything unexpected yields undefined, never a guess.
 */
export function keyFromCredentials(text: string): string | undefined {
  let inRefs = false
  for (const line of text.split(/\r?\n/u)) {
    if (line.trim() === '' || line.trimStart().startsWith('#')) continue
    if (!/^\s/u.test(line)) { inRefs = /^refs:\s*$/u.test(line); continue }
    if (!inRefs) continue
    const match = /^ {2}([A-Za-z_][A-Za-z0-9_]*):(.*)$/u.exec(line)
    if (match?.[1] === TOKENSAPI_KEY_REF) {
      const value = scalar(match[2] ?? '')
      return value !== undefined && /^[\x21-\x7e]{8,512}$/u.test(value) ? value : undefined
    }
  }
  return undefined
}

/** The Key for this installation, read fresh on every check (sign-in / sign-out take effect at once). */
export function readTokensApiKey(environment: NodeJS.ProcessEnv = process.env): string | undefined {
  const home = environment.DSH_HOME?.trim()
  if (home) {
    try {
      const key = keyFromCredentials(readFileSync(join(home, CREDENTIALS_FILENAME), 'utf8'))
      if (key !== undefined) return key
    } catch { /* No credentials yet: fall through. */ }
  }
  const fromEnvironment = environment.TOKENSAPI_API_KEY?.trim()
  return fromEnvironment !== undefined && /^[\x21-\x7e]{8,512}$/u.test(fromEnvironment) ? fromEnvironment : undefined
}

/** The Key may only travel over TLS, or to this machine (local end-to-end tests). */
export function mayCarryKey(url: URL): boolean {
  if (url.protocol === 'https:') return true
  return url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
}

/**
 * Headers TokensCowork adds to one feed YAML request.
 * @param url - The feed request URL.
 * @param key - Reader of the TokensAPI Key; omitted reads the Harness credentials.
 */
export function tokensCoworkFeedHeaders(url: URL, key: () => string | undefined = readTokensApiKey): Record<string, string> {
  const headers: Record<string, string> = {}
  let locale: string | undefined
  try { locale = readLocale?.() } catch { locale = undefined }
  if (locale !== undefined && /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/u.test(locale)) headers['x-client-locale'] = locale
  if (mayCarryKey(url)) {
    const value = key()
    if (value !== undefined) headers.authorization = `Bearer ${value}`
  }
  return headers
}

/**
 * The feed's releaseNotes as dialog text. The market sends short Markdown (`### section`, `- item`);
 * electron-updater may also hand over HTML or a per-version list. Tags and Markdown markers go,
 * bullets become "•", and the text is capped so the dialog stays readable.
 */
export function releaseNotesText(notes: unknown): string | undefined {
  const raw = typeof notes === 'string' ? notes
    : Array.isArray(notes) ? notes.map(item => (item !== null && typeof item === 'object' && typeof (item as { note?: unknown }).note === 'string'
      ? (item as { note: string }).note : '')).filter(Boolean).join('\n\n')
    : ''
  const text = raw
    .replace(/<br\s*\/?>/giu, '\n').replace(/<\/(?:p|li|h[1-6]|div)>/giu, '\n').replace(/<li[^>]*>/giu, '- ')
    .replace(/<[^>]+>/gu, '')
    .replace(/&nbsp;/gu, ' ').replace(/&lt;/gu, '<').replace(/&gt;/gu, '>').replace(/&quot;/gu, '"').replace(/&#39;/gu, "'").replace(/&amp;/gu, '&')
    .split(/\r?\n/u)
    .map(line => line.trimEnd()
      .replace(/^#{1,6}\s+/u, '')
      .replace(/^(\s*)[-*+]\s+/u, '$1• ')
      .replace(/\*\*(.+?)\*\*/gu, '$1')
      .replace(/`([^`]+)`/gu, '$1')
      .replace(/\[([^\]]+)\]\([^)]+\)/gu, '$1'))
    .join('\n')
    .replace(/\n{3,}/gu, '\n\n')
    .trim()
  if (text === '') return undefined
  return text.length > MAX_NOTES ? `${text.slice(0, MAX_NOTES - 1)}…` : text
}
