import { computed } from 'vue'
import { shownAs, visibleTo, type ConsoleModule, type NavItem, type Role } from '@/core/nav'
import { state } from '@/core/session'
import { pluginsModule } from './plugins/module'
import { appModule } from './app/module'
import { accountsModule } from './accounts/module'
import { modelsModule } from './models/module'
import { systemModule } from './system/module'

/** The console's modules, in the sidebar's order. */
export const MODULES: ConsoleModule[] = [pluginsModule, appModule, accountsModule, modelsModule, systemModule]

const role = computed<Role | null>(() => state.session?.role ?? null)

/** The sidebar as the signed-in account sees it: each group with the entries it may open (a group left empty is dropped). */
export const navigation = computed(() => {
  const who = role.value
  if (!who) return []
  return MODULES.map(({ group }) => ({ ...group, items: group.items.filter((item) => visibleTo(item, who)).map((item) => shownAs(item, who)) }))
    .filter((group) => group.items.length)
})

/** The pages (entries inside the console) this account may open, in the sidebar's order. */
export const allowedViews = computed(() => navigation.value.flatMap((group) => group.items.filter((item) => !item.href).map((item) => item.id)))

export const navItem = (id: string): NavItem | undefined => MODULES.flatMap((module) => module.group.items).find((item) => item.id === id)
