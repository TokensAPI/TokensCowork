import type { RouteRecordRaw } from 'vue-router'

/**
 * How a module of the console registers itself: one group of the sidebar, its entries, and its
 * routes. The router, the sidebar and the access check read the modules (src/modules/index.ts);
 * nothing else lists pages.
 *
 * An entry's `id` is the name of its route and the `view` its routes carry in their meta: a route
 * may be opened by whoever may see that entry. `roles` is who sees it (the platform administrator
 * only, unless said otherwise); `as` renames it for a role (an organization administrator's
 * 「我的组织」). An entry with `href` is a link out of the console (the API reference).
 */
export type Role = 'platform' | 'organization'

export interface NavItem {
  id: string
  title: string
  description: string
  /** Tabler icon paths (24 x 24, stroke). */
  icon: string[]
  roles?: Role[]
  as?: Partial<Record<Role, { title: string; description: string }>>
  /** The sidebar shows the directory's size beside it (shell.counts[id]). */
  counted?: boolean
  href?: string
}

export interface NavGroup {
  id: string
  title: string
  items: NavItem[]
}

export interface ConsoleModule {
  group: NavGroup
  routes: RouteRecordRaw[]
}

/** Route meta every console route carries: the entry it belongs to, and whether only the platform may open it. */
declare module 'vue-router' {
  interface RouteMeta {
    view?: string
    platformOnly?: boolean
  }
}

export const visibleTo = (item: NavItem, role: Role) => (item.roles ?? ['platform']).includes(role)
/** The entry as a role sees it: its own title and description, or the ones it has for that role. */
export const shownAs = (item: NavItem, role: Role) => ({ ...item, ...item.as?.[role] })
