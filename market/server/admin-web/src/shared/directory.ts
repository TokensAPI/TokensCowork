import { request } from '@/core/api'
import { maskKey } from '@/lib/key-mask.js'

/**
 * The market's directories as the console reads them, and how each subject is named on screen --
 * worded as the console always has (an organization 「名称 (#7)」, a user 「名称 (#102)」, a Key by its
 * note, else its masked value). A page reads the directories it needs itself; nothing here is cached.
 */
export interface Organization {
  id: number
  name: string
  enabled: boolean
  /** How many plugins the platform grants it. */
  granted?: number
  /** How many granted plugins its administrator switched off. */
  hidden?: number
}
/** One registered Key: its fingerprint (the internal id), its value when stored, its note and its own grants. */
export interface MarketKey {
  fingerprint: string
  apiKey: string | null
  label: string
  createdAt?: number
  stored?: boolean
  plugins: string[]
}
export interface MarketUser {
  id: number
  name: string
  plugins: string[]
}

export const loadOrganizations = () => request<{ items: Organization[]; syncReady: boolean }>('/api/v1/organizations')
export const loadUsers = () => request<{ items: MarketUser[]; searchReady: boolean }>('/api/v1/users')
export const loadKeys = () => request<{ items: MarketKey[]; displayReady: boolean }>('/api/v1/keys')

export function organizationLabel(list: Organization[], id: number) {
  const org = list.find((item) => item.id === id)
  return org ? `${org.name} (#${id})` : `组织 #${id}`
}
export function userLabel(list: MarketUser[], id: number | string) {
  const user = list.find((item) => item.id === Number(id))
  return user ? `${user.name} (#${id})` : `用户 #${id}`
}
/** A Key by its note, else its masked value; the internal id and the full value are never shown. */
export function keyLabel(list: MarketKey[], fingerprint: string) {
  const key = list.find((item) => item.fingerprint === fingerprint)
  if (!key) return 'Key（已删除）'
  return key.label || maskKey(key.apiKey) || '未命名 Key'
}
