import { request } from '@/core/api'
import type { ReleaseStatus, ReleaseUser } from '@/shared/rollout'

export { STATUS, scopePlan, scopeText, releaseUserLabel, type ReleaseScope, type ReleaseStatus, type ReleaseUser } from '@/shared/rollout'

/**
 * The app versions in staged rollout, as /api/v1/app-releases answers them, and how the console
 * words them. DOM-free, so it is tested directly.
 */
/**
 * `official`: 0.8.0 and later, on the official DeepSeek Harness base, updated through the feed
 * (/dsh-desk/feeds/...); `legacy`: 0.7.x and earlier, updated through /v1/app/update. Both follow the
 * same rollout operations.
 */
export type AppBase = 'official' | 'legacy'
/** The targets an official release can carry an update feed for. */
export const FEED_TARGETS = [
  { id: 'win-x64', name: 'Windows x64' },
  { id: 'mac-arm64', name: 'macOS arm64' },
  { id: 'mac-x64', name: 'macOS x64' },
] as const
/** The feed line of the detail page: which targets the release reaches, which lack a feed. */
export function feedText(feeds: readonly string[]) {
  const missing = FEED_TARGETS.filter((target) => !feeds.includes(target.id))
  if (!missing.length) return '三个平台的更新清单齐全'
  if (missing.length === FEED_TARGETS.length) return 'GitHub Release 里还没有更新清单，0.8.x 的应用收不到这个版本'
  return `缺 ${missing.map((target) => target.name).join('、')} 的更新清单，这些平台的应用收不到这个版本`
}
export const BASE_BADGE = { text: '新底座', title: '0.8.0 起的官方 DeepSeek Harness 底座，应用从更新源按同一套规则拿到这个版本' }
/**
 * The channel line of an official release's detail page. The feed offers a GitHub pre-release only
 * to apps whose update channel (通用设置) is develop (or the unlocked nightly); stable takes
 * released versions only. The rollout rules apply on every channel.
 */
export function channelText(prerelease: boolean) {
  return prerelease
    ? '预发布：只有更新通道选了 develop 的应用收得到（仍按上面的发布范围）；转为正式版后 stable 通道才收得到'
    : '正式版：stable 与 develop 通道都收得到（按上面的发布范围）'
}

export interface AppRelease {
  version: string
  base: AppBase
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
  /** Installations on rehearsal / test builds (not x.y.z), counted together. */
  testBuilds?: number
}
export interface AvailableRelease {
  version: string
  base: AppBase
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
  /** Targets whose update feed the release carries (official base only). */
  feeds: string[]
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
