/**
 * TokensCowork: the 0.7.x update reminder rules on the official updater. A background check that finds a "big"
 * update -- the first or second number changes, such as 0.8.x → 0.9.0 -- opens the update confirmation once for that
 * version; "Later" never brings it back, also after a restart. Any other version only updates the status indicator.
 * A manual check confirms as before. The confirmation offers "View full notes", which opens that version's release
 * page in the default browser.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

/** GitHub repository of the product's releases, written by build/modules/updates. */
const RELEASES = 'https://github.com/__TOKENSCOWORK_REPOSITORY__/releases'
const MAX_PROMPTED_VERSIONS = 20

function numbers(version: string): readonly number[] | undefined {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/u.exec(version.trim())
  return match === null ? undefined : [Number(match[1]), Number(match[2]), Number(match[3])]
}

/**
 * @param current - the running version.
 * @param next - the version on offer.
 * @returns whether the first or second number differs (0.7.x → 0.8.0); false for unreadable versions.
 */
export function isMajorUpdate(current: string, next: string): boolean {
  const a = numbers(current)
  const b = numbers(next)
  return a !== undefined && b !== undefined && (a[0] !== b[0] || a[1] !== b[1])
}

/**
 * @param version - the version on offer.
 * @returns its release page (notes in full, both languages).
 */
export function releasePageUrl(version: string): string {
  return numbers(version) === undefined ? RELEASES : `${RELEASES}/tag/v${version.replace(/^v/u, '')}`
}

/**
 * @param locale - the UI language id (`zh-CN`, `en`, …).
 * @returns the label of the button that opens the release page.
 */
export function viewNotesLabel(locale: string): string {
  return locale.toLowerCase().startsWith('zh') ? '查看完整说明' : 'View full notes'
}

/** The versions already offered by a background check, kept in the user-data directory. */
export class TokensCoworkUpdatePrompts {
  private prompted: string[]

  /** @param path - the JSON file (`<userData>/tokenscowork-update-prompts.json`). */
  constructor(private readonly path: string) {
    this.prompted = []
    try {
      const value = JSON.parse(readFileSync(path, 'utf8')) as { promptedVersions?: unknown }
      if (Array.isArray(value.promptedVersions)) this.prompted = value.promptedVersions.filter(item => typeof item === 'string')
    } catch { /* first run or unreadable: nothing prompted yet */ }
  }

  /**
   * @param current - the running version.
   * @param version - the version a background check found.
   * @returns whether to open the confirmation for it now (big update, not offered before).
   */
  shouldPrompt(current: string, version: string): boolean {
    return isMajorUpdate(current, version) && !this.prompted.includes(version)
  }

  /** Remember an offered version; a write failure only means it may be offered once more. */
  remember(version: string): void {
    if (this.prompted.includes(version)) return
    this.prompted = [...this.prompted, version].slice(-MAX_PROMPTED_VERSIONS)
    try {
      mkdirSync(dirname(this.path), { recursive: true })
      const temporary = `${this.path}.tmp`
      writeFileSync(temporary, `${JSON.stringify({ version: 1, promptedVersions: this.prompted })}\n`)
      renameSync(temporary, this.path)
    } catch (error) {
      console.error('TokensCowork update prompts: could not record the offered version', error)
    }
  }
}
