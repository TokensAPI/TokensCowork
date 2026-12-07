import { request } from '@/core/api'
import type { ReleaseStatus, ReleaseUser } from '@/shared/rollout'

export { STATUS, scopePlan, scopeText, releaseUserLabel, type ReleaseScope, type ReleaseStatus, type ReleaseUser } from '@/shared/rollout'

/**
 * The app versions in staged rollout, as /api/v1/app-releases answers them, and how the console
 * words them. DOM-free, so it is tested directly.
 */
export interface AppRelease {
  version: string
  status: ReleaseStatus
  percent: number
  note: string
  /** Organizations offered it first, whatever the percentage. */
  early: number[]
  /** Organizations never offered it, not even on a manual check. */
  hold: number[]
  /** Users offered it first; a user's setting comes before their organization's. */
  earlyUsers: ReleaseUser[]
  /** Users never offered it, not even on a manual check. */
  holdUsers: ReleaseUser[]
  /** Installs (checked within the last 7 days) running it, or whose latest check was answered with it. */
  offered: number
  /** Installs (checked within the last 7 days) running it. */
  upgraded: number
  createdAt: number
  updatedAt: number
}
export interface Installations {
  days: number
  total: number
  versions: { version: string; count: number }[]
}
export interface AvailableRelease {
  version: string
  prerelease: boolean
  publishedAt: string | null
}
/** What GitHub says about a version, in one line. */
export interface ReleaseBrief extends AvailableRelease {
  summary: string
}
/** Everything the detail page shows about a version. */
export interface ReleaseInfo extends ReleaseBrief {
  name: string
  url: string | null
  highlights: { title: string; items: string[] }[]
  components: { name: string; version: string }[]
  installers: { name: string; size: number | null; url: string | null }[]
}

export const loadAppReleases = () => request<{ items: AppRelease[]; installations: Installations }>('/api/v1/app-releases')
export const loadAvailableReleases = () => request<{ items: AvailableRelease[] }>('/api/v1/app-releases/available')
export const loadReleaseBriefs = () => request<{ items: ReleaseBrief[] }>('/api/v1/app-releases/info')
export const loadReleaseInfo = (version: string) => request<ReleaseInfo>(`/api/v1/app-releases/${version}/info`)

/** A file size in MB (or KB below one MB). */
export function sizeText(bytes: number | null) {
  if (bytes === null || !Number.isFinite(bytes)) return ''
  return bytes >= 1024 * 1024 ? `${Math.round(bytes / 1024 / 1024)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`
}

export const STABLE_VERSION = /^v?(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})$/u
