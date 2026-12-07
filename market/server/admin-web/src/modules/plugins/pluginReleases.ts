import { request } from '@/core/api'
import type { ReleaseStatus, ReleaseUser } from '@/shared/rollout'

/**
 * A plugin's versions in staged rollout, as /api/v1/plugins/{id}/releases answers them, and how the
 * console words them. The rules, statuses and lists are the app's (appReleases.ts); the differences
 * are the switch, the baseline, and that people are counted by account. DOM-free, so it is tested
 * directly.
 */
export interface PluginRelease {
  version: string
  status: ReleaseStatus
  percent: number
  note: string
  early: number[]
  hold: number[]
  earlyUsers: ReleaseUser[]
  holdUsers: ReleaseUser[]
  /** Accounts (answered within the last 7 days) last told this is the plugin's newest version. */
  offered: number
  publishedAt: string | null
  /** Null for a version never set up: a draft. */
  createdAt: number | null
  updatedAt: number | null
}
export interface PluginReleaseOffers {
  days: number
  total: number
  versions: { version: string; count: number }[]
}
export interface PluginReleaseList {
  pluginId: string
  package: string
  /** Whether the switch can be turned on: only plugins installed from the private Registry. */
  eligible: boolean
  enabled: boolean
  /** The Registry's latest stable version when the switch was turned on; it and older count as full. */
  baseline: string | null
  enabledAt: number | null
  /** The Registry's latest stable version now. */
  latest: string | null
  versionsAvailable: boolean
  items: PluginRelease[]
  offers: PluginReleaseOffers
}
/** One version's notes, as GET /api/v1/plugins/{id}/notes/{version} answers them. */
export interface PluginVersionNote {
  version: string
  publishedAt: string | null
  auto: { zh: string | null; en: string | null }
  admin: { zh: string | null; en: string | null }
}

const base = (pluginId: string) => `/api/v1/plugins/${encodeURIComponent(pluginId)}`
export const loadPluginReleases = (pluginId: string) => request<PluginReleaseList>(`${base(pluginId)}/releases`)
export const setPluginRollout = (pluginId: string, enabled: boolean) => request<{ ok: true; enabled: boolean; baseline: string | null }>(`${base(pluginId)}/releases`, { enabled }, 'PUT')
export const changePluginRelease = (pluginId: string, version: string, data: Record<string, unknown>) => request(`${base(pluginId)}/releases/${encodeURIComponent(version)}`, data, 'PATCH')
export const loadPluginNote = (pluginId: string, version: string) => request<PluginVersionNote>(`${base(pluginId)}/notes/${encodeURIComponent(version)}`)

/** What a version's notes say in one language: the console's text, else the package's. */
export const noteIn = (note: PluginVersionNote, language: 'zh' | 'en') => note.admin[language] ?? note.auto[language]

/** What each status means for a plugin version, in one sentence (the app's wording names the app's update check). */
export const PLUGIN_STATUS_MEANING: Record<ReleaseStatus, string> = {
  draft: '还没有开始发布：插件市场里谁都看不到这个版本，仍拿到之前的版本。可以先把下面的范围设置好。',
  rolling: '正在按下面的范围发布：先发名单里的一定能收到，其余的人按比例收到，暂缓名单里的收不到。插件市场的「可更新」、更新和安装都按这个范围；没带 Key 的只拿全量版本。',
  paused: '已暂停：插件市场里不再把它当作最新版本提供给任何人。已经装上的人不受影响。',
  full: '已给所有人：除暂缓名单外，所有人（包括没带 Key 的）都会看到这个版本。',
}

/** The switch, in one line for the plugin's rollout page. */
export function switchText(list: Pick<PluginReleaseList, 'eligible' | 'enabled' | 'baseline'>) {
  if (list.enabled) return `已打开：${list.baseline} 及更早的版本算全量，之后发布的版本先是草稿，在这里放量。`
  if (!list.eligible) return '这个插件不是从私有 Registry 安装的，不能灰度发布。'
  return '已关闭：新版本一发布，所有人都能在插件市场看到并更新。'
}

/** GET /api/v1/plugin-releases: every plugin with its switch on, and its versions that have settings. */
export interface ListCounts {
  organizations: number
  users: number
}
export interface PluginReleaseSummaryVersion {
  version: string
  status: ReleaseStatus
  percent: number
  note: string
  early: ListCounts
  hold: ListCounts
  offered: number
  updatedAt: number
}
export interface PluginReleaseSummaryItem {
  pluginId: string
  displayName: string
  package: string
  baseline: string
  enabledAt: number
  offered: number
  versions: PluginReleaseSummaryVersion[]
}
export const loadPluginReleaseSummary = () => request<{ days: number; items: PluginReleaseSummaryItem[] }>('/api/v1/plugin-releases')

const counted = (counts: ListCounts) => [counts.organizations ? `${counts.organizations} 个组织` : '', counts.users ? `${counts.users} 个用户` : ''].filter(Boolean).join('、')
/** A summarized version's reach in words, as the version lists word it (scopeText), from the list sizes. */
export function summaryScope(version: Pick<PluginReleaseSummaryVersion, 'status' | 'percent' | 'early' | 'hold'>) {
  if (version.status === 'draft') return '还没有人能收到'
  if (version.status === 'paused') return '已暂停，不再提供给任何人'
  const early = counted(version.early)
  const hold = counted(version.hold)
  if (version.status === 'full') return hold ? `所有人 · 暂缓：${hold}` : '所有人'
  return [early ? `先发：${early}` : '', `其余 ${version.percent}%`, hold ? `暂缓：${hold}` : ''].filter(Boolean).join(' · ')
}
