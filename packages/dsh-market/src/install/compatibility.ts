import type { MarketCompatibilityIssue } from '../api-types.js'

/**
 * TokensCowork: whether one registry version manifest may run on this Host, decided by the Host's own rule.
 *
 * The official plugin manager refuses an install with `incompatible-version` after reading the package manifest and
 * calling `evaluatePluginCompatibility` from `@deepseek-ai/dsh-app-boot` with the profile's exact-version exemptions
 * (plugin-manager `operations.ts` preflight). The Market asks the very same function about the very same manifest, so
 * "listed as installable" and "accepted by the installation" cannot disagree; no semver rule is restated here.
 * `engines.dsh` decides alone when present, else every `@deepseek-ai/dsh*` peer must match; `peerDependenciesMeta`
 * optional does not exempt a peer, because the Host ignores it too.
 *
 * @returns the unmet requirements, or undefined when the version is compatible or exempted for this exact runtime.
 * @throws when the answer cannot be computed (Host module missing, malformed manifest or exemption file); callers
 *   treat that as unknown and leave the decision to the installation.
 */
export type MarketCompatibilityCheck = (manifest: object, profileDir: string) => Promise<MarketCompatibilityIssue | undefined>

/** The subset of `@deepseek-ai/dsh-app-boot` the check reads. */
export interface HostCompatibilityModule {
  evaluatePluginCompatibility(
    manifest: object,
    exemptions?: Readonly<Record<string, readonly string[]>>,
    runtimeVersion?: string,
  ): { version: string; runtimeVersion: string; requirements: Record<string, string>; exempted: boolean } | undefined
  readProfileVersionExemptions(profileDir: string): Record<string, string[]>
}

/**
 * Build the check over the Host's compatibility module.
 * @param load - resolves `@deepseek-ai/dsh-app-boot`; an optional peer, so it is imported only when first needed.
 * @param runtimeVersion - tests pin a runtime; the Host's own version is used otherwise.
 */
export function createHostCompatibilityCheck(
  load: () => Promise<HostCompatibilityModule> = async () => await import('@deepseek-ai/dsh-app-boot'),
  runtimeVersion?: string,
): MarketCompatibilityCheck {
  let module: Promise<HostCompatibilityModule> | undefined
  return async (manifest, profileDir) => {
    module ??= load()
    const host = await module
    const exemptions = host.readProfileVersionExemptions(profileDir)
    const issue = runtimeVersion === undefined
      ? host.evaluatePluginCompatibility(manifest, exemptions)
      : host.evaluatePluginCompatibility(manifest, exemptions, runtimeVersion)
    if (issue === undefined || issue.exempted) return undefined
    return { version: issue.version, runtimeVersion: issue.runtimeVersion, requirements: { ...issue.requirements } }
  }
}

/** One English sentence for logs and API errors; the Renderer formats its own localized reason from the fields. */
export function describeCompatibilityIssue(packageName: string, issue: MarketCompatibilityIssue): string {
  const required = [...new Set(Object.values(issue.requirements))].join(' / ')
  return `${packageName}@${issue.version} requires DSH ${required}, but this application runs DSH ${issue.runtimeVersion}.`
}
