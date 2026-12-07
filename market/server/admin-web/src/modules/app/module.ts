import type { ConsoleModule, NavItem } from '@/core/nav'
import { ICONS } from '@/components/icons'

/** 应用: the desktop app's staged rollouts and the session logs it uploads. */
export const NAV = {
  appReleases: { id: 'app-releases', title: '版本发布', description: '桌面应用新版本的灰度发布：先给指定组织，再按比例放量，随时暂停；看各版本装了多少台。', icon: ICONS.rocket },
  sessionLogs: { id: 'session-logs', title: '会话日志', description: '客户端上传的会话日志。点一行查看对话，可下载原始 JSON、加备注和标签。', icon: ICONS.messages },
} satisfies Record<string, NavItem>

export const appModule: ConsoleModule = {
  group: { id: 'app', title: '应用', items: [NAV.appReleases, NAV.sessionLogs] },
  routes: [
    // The list and one version are the same page, so the list keeps its state.
    { path: '/app-releases/:release?', name: 'app-releases', component: () => import('./pages/AppReleasesPage.vue'), meta: { view: 'app-releases' } },
    // One session's detail is #session-logs/<session>/<format version>.
    { path: '/session-logs/:id?/:version?', name: 'session-logs', component: () => import('./pages/SessionLogsPage.vue'), meta: { view: 'session-logs' } },
  ],
}
