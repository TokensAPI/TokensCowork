import type { ConsoleModule, NavItem, Role } from '@/core/nav'
import { ICONS } from '@/components/icons'

/** 组织与用户: the organizations, users and Keys plugins are granted to. */
export const NAV = {
  organizations: {
    id: 'organizations', title: '组织', description: '同步 TokensAPI 组织，查看每个组织能用的插件。', icon: ICONS.building, counted: true,
    roles: ['platform', 'organization'] as Role[],
    as: { organization: { title: '我的组织', description: '平台提供给本组织的插件；受限插件可以对本组织关闭，或指定只给哪些成员。' } },
  },
  users: { id: 'users', title: '用户', description: '给 TokensAPI 用户单独授权插件，对该用户名下所有 Key 生效。', icon: ICONS.users, counted: true },
  keys: { id: 'keys', title: 'Key', description: '登记单独授权用的 Key，给它单独授权插件。', icon: ICONS.key, counted: true },
} satisfies Record<string, NavItem>

export const accountsModule: ConsoleModule = {
  group: { id: 'accounts', title: '组织与用户', items: [NAV.organizations, NAV.users, NAV.keys] },
  routes: [
    { path: '/organizations', name: 'organizations', component: () => import('./pages/OrganizationsPage.vue'), meta: { view: 'organizations' } },
    { path: '/users', name: 'users', component: () => import('./pages/UsersPage.vue'), meta: { view: 'users' } },
    { path: '/keys', name: 'keys', component: () => import('./pages/KeysPage.vue'), meta: { view: 'keys' } },
  ],
}
