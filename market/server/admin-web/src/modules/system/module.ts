import type { ConsoleModule, NavItem } from '@/core/nav'
import { ICONS } from '@/components/icons'

/** 系统: the activity log and the API reference (which an organization administrator reads too). */
export const NAV = {
  activity: { id: 'activity', title: '操作记录', description: '最近的插件、访问范围、组织和发布变更。', icon: ICONS.history },
  apiDocs: { id: 'api-docs', title: 'API 文档', description: '市场管理 API 的接口说明。', icon: ICONS.api, href: '/admin/api-docs.html', roles: ['platform', 'organization'] },
} satisfies Record<string, NavItem>

export const systemModule: ConsoleModule = {
  group: { id: 'system', title: '系统', items: [NAV.activity, NAV.apiDocs] },
  routes: [
    { path: '/activity', name: 'activity', component: () => import('./pages/ActivityPage.vue'), meta: { view: 'activity' } },
  ],
}
