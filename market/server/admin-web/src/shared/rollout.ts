/**
 * The staged-rollout vocabulary the app's versions and the plugins' versions share (the market's
 * services/rollouts.js rules): the statuses, a listed user, the part of a version the 谁能收到 card
 * edits, and how a scope is worded. DOM-free, so it is tested directly.
 */
export type ReleaseStatus = 'draft' | 'rolling' | 'paused' | 'full'
/** A user named on a list; `organization` is null for "belongs to none", absent when unknown. */
export interface ReleaseUser {
  id: number
  name: string | null
  organization?: { id: number; name: string | null } | null
}
/** What the 谁能收到 card edits, for an app version or a plugin version; `updatedAt` is null for a version never set up. */
export interface ReleaseScope {
  version: string
  status: ReleaseStatus
  percent: number
  note: string
  /** Organizations offered it first, whatever the percentage. */
  early: number[]
  /** Organizations never offered it. */
  hold: number[]
  /** Users offered it first; a user's setting comes before their organization's. */
  earlyUsers: ReleaseUser[]
  /** Users never offered it. */
  holdUsers: ReleaseUser[]
  updatedAt: number | null
}
type Lists = Pick<ReleaseScope, 'status' | 'percent' | 'early' | 'hold' | 'earlyUsers' | 'holdUsers'>

/** Each status: its name, its badge colour, and what it means in one sentence. */
export const STATUS: Record<ReleaseStatus, { name: string; color: string; hint: string; meaning: string }> = {
  draft: { name: '草稿', color: 'secondary', hint: '谁都看不到', meaning: '还没有开始发布，应用里任何人都收不到这个版本。可以先把下面的范围设置好。' },
  rolling: { name: '发布中', color: 'blue', hint: '先发名单 + 按比例放量', meaning: '正在按下面的范围发布：先发名单里的一定能收到，其余的人按比例收到，暂缓名单里的收不到。应用里自动提示和自己点「检查更新」都按这个范围；只有从下载页面自己下载不受控制。' },
  paused: { name: '已暂停', color: 'orange', hint: '谁都不再提供', meaning: '已暂停：应用里不再提供给任何人。已经装上的人不受影响。' },
  full: { name: '全量', color: 'green', hint: '除暂缓名单外所有人', meaning: '已给所有人：除暂缓名单外，所有人都会看到这个版本。' },
}

const counted = (orgs: number, users: number) => [orgs ? `${orgs} 个组织` : '', users ? `${users} 个用户` : ''].filter(Boolean).join('、')

/** The lists and percentage of a rollout as one phrase: 「先发：2 个组织、3 个用户 · 其余 20% · 暂缓：1 个组织」. */
export function scopePlan(release: Lists) {
  const early = counted(release.early.length, release.earlyUsers.length)
  const hold = counted(release.hold.length, release.holdUsers.length)
  const rest = release.status === 'full' ? '其余所有人' : `其余 ${release.percent}%`
  return [early ? `先发：${early}` : '', rest, hold ? `暂缓：${hold}` : ''].filter(Boolean).join(' · ')
}

/** Who a rollout reaches right now, in plain words, for a list of versions. */
export function scopeText(release: Lists) {
  if (release.status === 'draft') return '还没有人能收到'
  if (release.status === 'paused') return '已暂停，不再提供给任何人'
  if (release.status === 'full') {
    const hold = counted(release.hold.length, release.holdUsers.length)
    return hold ? `所有人 · 暂缓：${hold}` : '所有人'
  }
  return scopePlan(release)
}

/** A listed user by name and number. */
export function releaseUserLabel(user: ReleaseUser) {
  return `${user.name ?? '用户'} (#${user.id})`
}

/**
 * GET /api/v1/{organizations|users}/{id}/rollouts: which rollout lists a subject is on and what each
 * rollout gives it now -- `certain` whatever its bucket, `possible` at most (services/rollouts.js).
 */
export interface RolloutListEntry {
  version: string
  status: ReleaseStatus
  percent: number
  kind: 'early' | 'hold'
  via: 'user' | 'organization'
}
export interface RolloutVersionRange {
  certain: string | null
  possible: string | null
}
export interface SubjectRollouts {
  subject: { kind: 'organization' | 'user'; id: number; name: string; organization: { id: number; name: string | null } | null }
  notice: string | null
  app: { lists: RolloutListEntry[]; version: RolloutVersionRange }
  plugins: { pluginId: string; displayName: string; baseline: string; latest: string | null; lists: RolloutListEntry[]; version: RolloutVersionRange }[]
}

/** A version range in words: 「0.8.0」 when certain and possible agree, 「0.7.19；按比例最多 0.8.0」 otherwise. */
export function rangeText(range: RolloutVersionRange, none: string) {
  if (!range.certain && !range.possible) return none
  if (range.certain === range.possible) return range.certain!
  return `${range.certain ?? none}；按比例最多 ${range.possible}`
}
/** Where one list entry places the subject: 「先发（经所属组织）」, 「暂缓（点名本人）」. */
export const listText = (entry: RolloutListEntry) => `${entry.kind === 'early' ? '先发' : '暂缓'}${entry.via === 'organization' ? '（经所属组织）' : '（点名本人）'}`
