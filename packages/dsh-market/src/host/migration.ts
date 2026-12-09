/**
 * Plugins the person had installed in TokensCowork 0.7.x and that the upgrade did not carry over.
 *
 * The 0.8 desktop copies the 0.7.x home on its first start but rebuilds the profile for the new Harness, so
 * market-installed plugins are gone. The copy records the old profile's dependencies in
 * `<home>/tokenscowork-migration.json` (`legacyProfile.dependencies`). The market lists those not present in the
 * current profile; Discover offers to reinstall the ones its catalog still carries, at the version the market answers
 * for this person now (its rollout answer), never the old pinned version. The person's choice — reinstalled or
 * dismissed — is kept in `<home>/migration/0.7/market-reinstall.json` so the prompt does not return.
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { MarketLegacyPackage, MarketMigrationOutcome, MarketMigrationResponse } from '../api-types.js'

export type { MarketLegacyPackage, MarketMigrationOutcome, MarketMigrationResponse }

/** Written by the desktop's 0.7.x home migration. */
export const MIGRATION_RECORD = 'tokenscowork-migration.json'
/** Written here once the person has answered the reinstall prompt. */
export const REINSTALL_RECORD = join('migration', '0.7', 'market-reinstall.json')

const PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/u
const MAX_PACKAGES = 100

function isMissingFile(cause: unknown): boolean {
  return typeof cause === 'object' && cause !== null && (cause as { code?: unknown }).code === 'ENOENT'
}

async function readJsonFile(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as unknown
  } catch (cause) {
    if (isMissingFile(cause) || cause instanceof SyntaxError) return undefined
    throw cause
  }
}

/**
 * The 0.7.x profile dependencies a migration record lists, without DeepSeek's own packages.
 * @param record - the parsed `tokenscowork-migration.json`, or anything else.
 * @returns valid package names with their old specs, at most 100.
 */
export function legacyProfilePackages(record: unknown): readonly MarketLegacyPackage[] {
  const profile = typeof record === 'object' && record !== null ? (record as { legacyProfile?: unknown }).legacyProfile : undefined
  const dependencies = typeof profile === 'object' && profile !== null ? (profile as { dependencies?: unknown }).dependencies : undefined
  if (typeof dependencies !== 'object' || dependencies === null || Array.isArray(dependencies)) return []
  return Object.entries(dependencies as Record<string, unknown>)
    .filter(([name]) => PACKAGE_NAME.test(name) && !name.startsWith('@deepseek-ai/'))
    .slice(0, MAX_PACKAGES)
    .map(([packageName, spec]) => typeof spec === 'string' && spec.length <= 200
      ? { packageName, previousSpec: spec }
      : { packageName })
}

/**
 * Read the reinstall state of one Harness home.
 * @param home - the Harness home (`profileContext.home`).
 * @param present - package names the current profile already has in any form (installed or shipped).
 */
export async function readMarketMigration(home: string, present: ReadonlySet<string>): Promise<MarketMigrationResponse> {
  const outcome = await readJsonFile(join(home, REINSTALL_RECORD))
  const handled = typeof outcome === 'object' && outcome !== null
    && ['reinstalled', 'dismissed'].includes(String((outcome as { outcome?: unknown }).outcome))
  const packages = legacyProfilePackages(await readJsonFile(join(home, MIGRATION_RECORD)))
    .filter(entry => !present.has(entry.packageName))
  return { packages, handled }
}

/**
 * Remember the person's answer; written atomically so a crash leaves either no answer or the whole one.
 * @param home - the Harness home.
 * @param outcome - reinstalled or dismissed.
 * @param now - clock for the record.
 */
export async function writeMarketMigrationOutcome(home: string, outcome: MarketMigrationOutcome, now = new Date()): Promise<void> {
  const path = join(home, REINSTALL_RECORD)
  await mkdir(dirname(path), { recursive: true })
  const temporary = `${path}.${process.pid}.tmp`
  await writeFile(temporary, `${JSON.stringify({ schemaVersion: 1, outcome, at: now.toISOString() }, undefined, 2)}\n`, { mode: 0o600 })
  await rename(temporary, path)
}
