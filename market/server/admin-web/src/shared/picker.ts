import { errorText, request } from '@/core/api'
import { maskKey } from '@/lib/key-mask.js'

/**
 * What the console's one picker (components/EntityPicker.vue) chooses from: organizations, Keys,
 * users, members or plugins, each an item with a chip text, read a page at a time from the market
 * (or, for a list the page already holds, from that list). DOM-free, so it is tested directly.
 */
export interface PickerItem {
  id: string | number
  /** The line in the search results: 「北辰研发 #101」, a Key's note. */
  label: string
  /** A second, dimmer line: a username, a masked Key, a package. */
  detail?: string
  /** A small badge beside it: 已停用, 未上架. */
  badge?: string
  /** The text of its chip once chosen; `label` when absent. */
  chip?: string
  /** The plain name, for a page that keeps it beside the id (a rollout list's users). */
  name?: string | null
}
/**
 * One page of results. `total` lets the picker page on; without it, `next` says another page can be
 * read and `more` that the search was cut short (a sharper keyword is needed). `warning` is shown
 * under results that are only partly there (one of two sources failed).
 */
export interface PickerPage {
  items: PickerItem[]
  total?: number
  more?: boolean
  next?: boolean
  warning?: string
}
export type PickerSearch = (keyword: string, page: number) => Promise<PickerPage>
/** One kind of thing to choose (a tab when there are several). */
export interface PickerTab {
  key: string
  title: string
  placeholder: string
  /** Absent: nothing to search, only `byId`. */
  search?: PickerSearch
  /** The search answers nothing without a keyword (TokensAPI's user search). */
  needsKeyword?: boolean
  /** A typed positive number can be added as is (a TokensAPI user number). */
  byId?: (id: number) => PickerItem
  /** Why an item cannot be added here (already on the other list); empty when it can. */
  blocked?: (item: PickerItem) => string
  /** Shown when there is nothing at all to choose from. */
  empty?: string
  /** A line under the results. */
  hint?: string
}
export type PickerSelection = Record<string, PickerItem[]>

export const PICKER_PAGE_SIZE = 20

export const organizationItem = (org: { id: number; name: string; enabled?: boolean }): PickerItem => ({
  id: org.id, label: `${org.name} #${org.id}`, badge: org.enabled === false ? '已停用' : '', name: org.name,
})
export const userItem = (user: { id: number; name: string | null; username?: string }): PickerItem => ({
  id: user.id, label: `${user.name ?? '用户'} #${user.id}`, detail: user.username && user.username !== user.name ? user.username : '', name: user.name,
})
/** A Key by its note and its masked value (`masked`, or `apiKey` masked here); never in full. */
export function keyItem(key: { fingerprint: string; label: string; masked?: string | null; apiKey?: string | null }): PickerItem {
  const masked = key.masked ?? maskKey(key.apiKey)
  const label = key.label || '未命名 Key'
  return { id: key.fingerprint, label, detail: masked || '原文未保存', chip: masked ? `${label} · ${masked}` : label }
}

const page = (path: string, keyword: string, at: number) =>
  `${path}?keyword=${encodeURIComponent(keyword)}&page=${at}&pageSize=${PICKER_PAGE_SIZE}`
/** The market's registered organizations (GET /organizations/lookup). */
export const searchOrganizations: PickerSearch = async (keyword, at) => {
  const result = await request<{ items: { id: number; name: string; enabled: boolean }[]; total: number }>(page('/api/v1/organizations/lookup', keyword, at))
  return { items: result.items.map(organizationItem), total: result.total }
}
/** The market's registered Keys, masked by the market (GET /keys/lookup). */
export const searchKeys: PickerSearch = async (keyword, at) => {
  const result = await request<{ items: { fingerprint: string; label: string; masked: string | null }[]; total: number }>(page('/api/v1/keys/lookup', keyword, at))
  return { items: result.items.map(keyItem), total: result.total }
}
/** The market's user directory -- the users a plugin can be granted to (GET /users/lookup). */
export const searchDirectoryUsers: PickerSearch = async (keyword, at) => {
  const result = await request<{ items: { id: number; name: string }[]; total: number }>(page('/api/v1/users/lookup', keyword, at))
  return { items: result.items.map(userItem), total: result.total }
}
/** Anyone TokensAPI knows, 20 a page (GET /users/search; a keyword is required). */
export const searchTokensApiUsers: PickerSearch = async (keyword, at) => {
  const result = await request<{ items: { id: number; name: string; username: string }[]; total: number }>(
    `/api/v1/users/search?keyword=${encodeURIComponent(keyword)}&page=${at}`)
  return { items: result.items.map(userItem), total: result.total }
}
/**
 * Users for a list that names anyone TokensAPI knows (a rollout's 先发 / 暂缓): without a keyword the
 * market's own users, a page at a time, so there is something to choose from at once; with one, the
 * market's matches first and then TokensAPI's (`tokensApi`: its search is configured), each user once.
 *
 * The market's matches fill pages 1..k (k = its page count, at least 1); page k also carries
 * TokensAPI's first page and later pages TokensAPI's next ones, so the order holds across 加载更多
 * without either side keeping state. A TokensAPI failure under market matches leaves them listed
 * with a warning; with nothing else to show it is the error.
 */
export function searchKnownUsers(tokensApi: boolean): PickerSearch {
  return async (keyword, at) => {
    const known = await request<{ items: { id: number; name: string }[]; total: number }>(page('/api/v1/users/lookup', keyword, at))
    const items = known.items.map(userItem)
    if (!keyword || !tokensApi) return { items, total: known.total }
    const last = Math.max(1, Math.ceil(known.total / PICKER_PAGE_SIZE))
    if (at < last) return { items, next: true }
    try {
      const found = await searchTokensApiUsers(keyword, at - last + 1)
      // Market users from earlier pages are dropped by the picker as repeats; this page's are dropped here.
      const fresh = found.items.filter((item) => !items.some((seen) => seen.id === item.id))
      return { items: [...items, ...fresh], next: (at - last + 1) * PICKER_PAGE_SIZE < (found.total ?? 0) }
    } catch (error) {
      if (!items.length) throw error
      return { items, next: false, warning: `TokensAPI 搜索暂不可用（${errorText(error)}），只列出已登记的用户。` }
    }
  }
}
/** A list the page already holds, searched and paged here like the market's own lists. */
export function localSearch(items: () => PickerItem[], text: (item: PickerItem) => string = (item) => `${item.label} ${item.detail ?? ''} ${item.id}`): PickerSearch {
  return async (keyword, at) => {
    const term = keyword.trim().toLowerCase()
    const matched = items().filter((item) => text(item).toLowerCase().includes(term))
    return { items: matched.slice((at - 1) * PICKER_PAGE_SIZE, at * PICKER_PAGE_SIZE), total: matched.length }
  }
}

/** What the indexed session logs carry, for the list's filters (GET /session-logs/models | /tags). */
const sessionValues = (column: 'models' | 'tags'): PickerSearch => async (keyword, at) => {
  const result = await request<{ items: { value: string; sessions: number }[]; total: number }>(page(`/api/v1/session-logs/${column}`, keyword, at))
  return { items: result.items.map((item) => ({ id: item.value, label: item.value, detail: `${item.sessions} 个会话` })), total: result.total }
}
export const searchSessionModels = sessionValues('models')
export const searchSessionTags = sessionValues('tags')

/** A plugin by its name, with its package as the second line. */
export const pluginItem = (plugin: { id: string; displayName: string; package?: string; state?: string }): PickerItem => ({
  id: plugin.id, label: plugin.displayName || plugin.id, detail: plugin.package ?? '', badge: plugin.state && plugin.state !== 'published' && plugin.state !== 'builtin' ? '未上架' : '',
})

/** Names run together for a sentence (a confirmation): the first `limit`, then 「等 N 个」. */
export function foldNames(names: string[], limit = 12, none = '无') {
  if (!names.length) return none
  return names.length > limit ? `${names.slice(0, limit).join('、')} 等 ${names.length} 个` : names.join('、')
}
