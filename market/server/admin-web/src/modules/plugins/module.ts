import type { ConsoleModule, NavItem } from '@/core/nav'
import { ICONS } from '@/components/icons'

/** 插件: the plugins, their staged rollouts, who may use them, their release notes and their docs. */
export const NAV = {
  plugins: { id: 'plugins', title: '插件列表', description: '管理插件资料、上架状态和访问范围。点插件名进入它的详情。', icon: ICONS.puzzle, counted: true },
  pluginReleases: { id: 'plugin-releases', title: '版本发布', description: '所有插件的灰度发布一张表：每个设置过的版本、状态、比例和已提供；点一行到该插件的版本发布里设置。', icon: ICONS.rocket },
  pluginGrants: { id: 'plugin-grants', title: '授权', description: '哪些组织、用户和 Key 能用哪些受限插件：按插件看，或按组织、用户、Key 看，并在这里修改。', icon: ICONS.shield },
  pluginNotes: { id: 'plugin-notes', title: '更新说明', description: '各插件每个版本的中英文更新说明：自动取自安装包，后台填写的优先。', icon: ICONS.notes },
  docs: { id: 'docs', title: '使用文档', description: '上传插件的 Markdown 使用文档和插件图标；用户在文档中心只看到自己有权限的插件。', icon: ICONS.file },
} satisfies Record<string, NavItem>

export const pluginsModule: ConsoleModule = {
  group: { id: 'plugins', title: '插件', items: [NAV.plugins, NAV.pluginReleases, NAV.pluginGrants, NAV.pluginNotes, NAV.docs] },
  routes: [
    { path: '/plugins', name: 'plugins', component: () => import('./pages/PluginsPage.vue'), meta: { view: 'plugins' } },
    { path: '/plugin-releases', name: 'plugin-releases', component: () => import('./pages/PluginReleasesOverviewPage.vue'), meta: { view: 'plugin-releases' } },
    { path: '/plugin-grants', name: 'plugin-grants', component: () => import('./pages/PluginGrantsPage.vue'), meta: { view: 'plugin-grants' } },
    { path: '/plugin-notes', name: 'plugin-notes', component: () => import('./pages/PluginNotesPage.vue'), meta: { view: 'plugin-notes' } },
    { path: '/docs', name: 'docs', component: () => import('./pages/DocsPage.vue'), meta: { view: 'docs' } },
    // One plugin from every angle: #plugins/<id> (概览), …/grants, …/releases[/<version>], …/notes,
    // …/docs. #plugins/<id>/releases/<version> is the address a plugin's 版本发布 always had.
    { path: '/plugins/:plugin/:tab?/:release?', name: 'plugin', component: () => import('./pages/PluginDetailPage.vue'), meta: { view: 'plugins' } },
  ],
}
