import type { ConsoleModule, NavItem } from '@/core/nav'
import { ICONS } from '@/components/icons'

/** 模型: which TokensAPI models TokensCowork shows (the model plugin reads GET /v1/model-policy). */
export const NAV = {
  modelPolicy: {
    id: 'model-policy', title: '模型管理', description: '决定 TokensCowork 里显示哪些 TokensAPI 模型：全局规则，以及按组织的覆盖规则。', icon: ICONS.cpu,
  },
} satisfies Record<string, NavItem>

export const modelsModule: ConsoleModule = {
  group: { id: 'models', title: '模型', items: [NAV.modelPolicy] },
  routes: [
    { path: '/model-policy', name: 'model-policy', component: () => import('./pages/ModelPolicyPage.vue'), meta: { view: 'model-policy' } },
  ],
}
