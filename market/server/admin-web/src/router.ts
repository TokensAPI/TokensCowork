import { createRouter, type RouteLocationRaw, type RouterHistory } from 'vue-router'
import { legacyHashHistory } from '@/core/history'
import { isPlatform, onSessionChange, state } from '@/core/session'
import { allowedViews, MODULES } from '@/modules'

/**
 * The routes every module registers (src/modules/<module>/module.ts), at the addresses the console
 * has always had (#plugins, #keys, #app-releases/0.8.0, …), so old links and bookmarks keep
 * working. A route may be opened by whoever may see the sidebar entry named in its meta.view;
 * meta.platformOnly keeps a route from an organization administrator even under an entry it sees.
 */
const routes = MODULES.flatMap((module) => module.routes)
const pages = new Set(routes.map((route) => String(route.path.split('/')[1])))

/** Where an account lands: its first page (the plugins for the platform, its organization otherwise). */
export function homeFor(allowed: string[]): RouteLocationRaw {
  return { name: allowed[0] ?? 'plugins' }
}

export function createConsoleRouter(history: RouterHistory = legacyHashHistory()) {
  const router = createRouter({
    history,
    routes: [
      // Before anyone is signed in the address stays '/'; once signed in it is the account's home.
      { path: '/', component: { render: () => null }, meta: { view: '' } },
      ...routes,
      // An address under a page that has none of its own goes to the page; anything else home.
      { path: '/:view/:rest(.*)', redirect: (to) => (pages.has(String(to.params.view)) ? `/${String(to.params.view)}` : '/') },
      { path: '/:unknown(.*)', redirect: '/' },
    ],
  })
  // A page this account may not open goes to its home page. Before sign-in nothing is drawn, so
  // the check waits for the session (onSessionChange re-runs it).
  router.beforeEach((to) => {
    if (!state.session) return true
    if (to.path === '/') return homeFor(allowedViews.value)
    if (to.meta.platformOnly && !isPlatform.value) return homeFor(allowedViews.value)
    return allowedViews.value.includes(String(to.meta.view || '')) ? true : homeFor(allowedViews.value)
  })
  // After the first navigation (the address the page opened at), so that is the one re-checked.
  onSessionChange(async (signedIn) => {
    if (!signedIn) return
    await router.isReady()
    await router.replace({ path: router.currentRoute.value.fullPath, force: true })
  })
  return router
}
