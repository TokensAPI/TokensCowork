import type { ConsoleModule, NavItem } from '@/core/nav'
import { ICONS } from '@/components/icons'

/** 插件: the plugins, their staged rollouts, who may use them, their release notes and their docs. */
export const NAV = {
  plugins: { id: 'plugins', title: '插件列表', description: '管理插件资料、上架状态和访问范围。点插件名进入它的详情。', icon: ICONS.puzzle, counted: true },
  docs: { id: 'docs', title: '使用文档', description: '上传插件的 Markdown 使用文档和插件图标；用户在文档中心只看到自己有权限的插件。', icon: ICONS.file },
} satisfies Record<string, NavItem>

export const pluginsModule: ConsoleModule = {
  group: { id: 'plugins', title: '插件', items: [NAV.plugins, NAV.docs] },
  routes: [
    { path: '/plugins', name: 'plugins', component: () => import('./pages/PluginsPage.vue'), meta: { view: 'plugins' } },
    { path: '/docs', name: 'docs', component: () => import('./pages/DocsPage.vue'), meta: { view: 'docs' } },
    // One plugin's 版本发布, and one of its versions.
    { path: '/plugins/:plugin/releases/:release?', name: 'plugin-releases', component: () => import('./pages/PluginReleasesPage.vue'), meta: { view: 'plugins' } },
  ],
}
