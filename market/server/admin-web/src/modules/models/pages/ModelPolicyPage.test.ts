import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { h } from 'vue'
import ModelPolicyPage from '@/modules/models/pages/ModelPolicyPage.vue'
import { listedRules, switchPlan, editorText, type ModelPolicy, type ModelRule, type PolicyModel } from '@/modules/models/modelPolicy'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import ToastMessage from '@/components/ToastMessage.vue'
import { notify, toast } from '@/core/feedback'
import { answer, dialogOf, fakeMarket, isOpen, settle, type Reply } from '@/core/test-support'

const rule = (fields: Partial<ModelRule>): ModelRule => ({ id: 1, organizationId: null, pattern: 'claude-*', visible: false, note: '', updatedAt: 1, updatedBy: 'migration', ...fields })
const model = (fields: Partial<PolicyModel>): PolicyModel => ({ id: 'deepseek-v4', name: 'deepseek-v4', visible: true, rule: null, switchable: true, ...fields })
const GLOBAL = [rule({ id: 1, pattern: 'claude-*' }), rule({ id: 2, pattern: 'codex*' }), rule({ id: 3, pattern: 'gpt-*' })]
function policy(fields: Partial<ModelPolicy> = {}): ModelPolicy {
  return {
    organizationId: null, organizationName: null, updatedAt: 1, rules: GLOBAL, overrides: [],
    models: { available: true, message: null, items: [
      model({ id: 'claude-sonnet-5-5', name: 'claude-sonnet-5-5', visible: false, rule: { id: 1, pattern: 'claude-*', organizationId: null } }),
      model({ id: 'deepseek-v4' }),
      model({ id: 'Model:Odd', name: 'model:odd', switchable: false }),
    ] },
    ...fields,
  }
}

/** A fake /api/v1 answering GET /model-policy with `current()`; `override` answers first. */
function market(current: () => ModelPolicy, override: (path: string, init: RequestInit) => Reply | undefined = () => undefined) {
  return fakeMarket((path, init) => override(path, init) ?? (path.startsWith('/api/v1/model-policy') && (init.method ?? 'GET') === 'GET'
    ? { body: current() } : { body: { ok: true } }))
}

let wrapper: VueWrapper | undefined
function mountPage() {
  wrapper = mount({ render: () => [h(ModelPolicyPage), h(ConfirmDialog), h(ToastMessage)] }, { attachTo: document.body })
  return wrapper
}
const tables = (page: VueWrapper) => page.findAll('section .el-table')
const rows = (page: VueWrapper, table: number, cells = 3) =>
  tables(page)[table]!.findAll('tbody tr').map((row) => row.findAll('td').slice(0, cells).map((cell) => cell.text()))
const button = (page: VueWrapper, label: string) => page.find(`[aria-label="${label}"]`)

beforeEach(() => notify())
afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  vi.unstubAllGlobals()
})

describe('what a click writes', () => {
  it('an exact rule in the scope on screen: changed when there is one, added otherwise', () => {
    const hidden = model({ id: 'anthropic/Claude-Opus-5', name: 'claude-opus-5', visible: false, rule: { id: 1, pattern: 'claude-*', organizationId: null } })
    expect(switchPlan(policy(), hidden)).toEqual({ method: 'POST', path: '/api/v1/model-policy/rules', body: { pattern: 'claude-opus-5', visible: true, organizationId: null } })
    const exact = policy({ rules: [...GLOBAL, rule({ id: 9, pattern: 'claude-opus-5', visible: false })] })
    expect(switchPlan(exact, hidden)).toEqual({ method: 'PATCH', path: '/api/v1/model-policy/rules/9', body: { visible: true } })
    // Under an organization the global exact rule is not touched: the organization gets its own.
    const seven = { ...exact, organizationId: 7, organizationName: 'Seven' }
    expect(switchPlan(seven, hidden)).toEqual({ method: 'POST', path: '/api/v1/model-policy/rules', body: { pattern: 'claude-opus-5', visible: true, organizationId: 7 } })
  })

  it('lists an organization\'s rules first and marks the global rules it replaced', () => {
    const seven = policy({ organizationId: 7, organizationName: 'Seven', overrides: [rule({ id: 8, organizationId: 7, pattern: 'claude-*', visible: true })] })
    expect(listedRules(seven).map((r) => `${r.pattern}:${r.scope}${r.replaced ? ':replaced' : ''}`))
      .toEqual(['claude-*:organization', 'claude-*:global:replaced', 'codex*:global', 'gpt-*:global'])
    expect([editorText('migration'), editorText('root:token'), editorText('root:tokensapi:5001'), editorText('tenant:5001')])
      .toEqual(['初始规则', '平台管理员 · 口令', '平台管理员 · 用户 5001', '组织管理员 · 用户 5001'])
  })
})

describe('the 模型管理 page', () => {
  it('shows the rules, then every model with its state and the rule that decided it, and the note on when changes apply', async () => {
    market(() => policy())
    const page = mountPage()
    await settle()
    expect(page.find('.policy-note').text()).toContain('规则改完，用户刷新模型列表后生效（约 1 分钟内）；只对支持此功能的模型插件版本生效。')
    expect(rows(page, 0)).toEqual([['claude-*前缀', '隐藏', '—'], ['codex*前缀', '隐藏', '—'], ['gpt-*前缀', '隐藏', '—']])
    expect(rows(page, 1, 4)).toEqual([
      ['claude-sonnet-5-5', '隐藏', 'claude-*（全局）', '显示'],
      ['deepseek-v4', '显示', '没有规则命中，默认显示', '隐藏'],
      ['Model:Odd', '显示', '没有规则命中，默认显示', '不能单独切换'],
    ])
    expect(page.find('.card-footer').text()).toBe('共 3 个模型，1 个隐藏。切换写入一条精确规则（全局）。')
  })

  it('without the TokensAPI model list, shows the rules and why', async () => {
    market(() => policy({ models: { available: false, message: '未配置 TokensAPI 模型列表（MARKET_MODELS_API_KEY），只显示规则。', items: [] } }))
    const page = mountPage()
    await settle()
    expect(tables(page)).toHaveLength(1)
    expect(page.find('.models-unavailable').text()).toBe('未配置 TokensAPI 模型列表（MARKET_MODELS_API_KEY），只显示规则。')
  })

  it('one click on a model writes an exact rule and reads the page again', async () => {
    let current = policy()
    const { calls } = market(() => current, (path, init) => {
      if (init.method === 'POST') {
        current = policy({ rules: [...GLOBAL, rule({ id: 4, pattern: 'claude-sonnet-5-5', visible: true })] })
        return { body: { ok: true } }
      }
    })
    const page = mountPage()
    await settle()
    await button(page, 'claude-sonnet-5-5 显示').trigger('click')
    await settle()
    expect(calls.filter((call) => call.method !== 'GET')).toEqual([
      { method: 'POST', path: '/api/v1/model-policy/rules', body: { pattern: 'claude-sonnet-5-5', visible: true, organizationId: null } },
    ])
    expect(calls.filter((call) => call.method === 'GET')).toHaveLength(2)
    expect(toast).toMatchObject({ kind: 'success', message: 'claude-sonnet-5-5 已设为显示（全局）。' })
  })

  it('adds a prefix rule, refusing a malformed pattern under the field', async () => {
    const { calls } = market(() => policy())
    const page = mountPage()
    await settle()
    await page.find('.page-header .page-primary').trigger('click')
    await settle()
    const dialog = dialogOf(page, 'model-rule')
    expect(isOpen(dialog)).toBe(true)
    await dialog.find('#rule-pattern').setValue('qwen-*-max')
    await dialog.find('form').trigger('submit')
    await settle()
    expect(dialog.text()).toContain('只能用小写字母、数字和 . _ -，末尾可带一个 *（前缀），长度 1-128')
    expect(calls.some((call) => call.method === 'POST')).toBe(false)
    await dialog.find('#rule-pattern').setValue(' Qwen-* ')
    await dialog.find('#rule-note').setValue('暂不开放')
    await dialog.find('form').trigger('submit')
    await settle()
    expect(calls.filter((call) => call.method === 'POST')).toEqual([
      { method: 'POST', path: '/api/v1/model-policy/rules', body: { pattern: 'qwen-*', visible: false, organizationId: null, note: '暂不开放' } },
    ])
    expect(isOpen(dialog)).toBe(false)
  })

  it('flips and deletes a rule of the scope on screen, deleting only once confirmed', async () => {
    const { calls } = market(() => policy())
    const page = mountPage()
    await settle()
    await button(page, 'gpt-* 改为显示').trigger('click')
    await settle()
    expect(calls.filter((call) => call.method === 'PATCH')).toEqual([{ method: 'PATCH', path: '/api/v1/model-policy/rules/3', body: { visible: true } }])
    await page.find('[aria-label="gpt-* 删除"]').trigger('click')
    await settle()
    expect(isOpen(dialogOf(page, 'confirm'))).toBe(true)
    await answer(page, true)
    expect(calls.filter((call) => call.method === 'DELETE')).toEqual([{ method: 'DELETE', path: '/api/v1/model-policy/rules/3', body: undefined }])
  })

  it('under an organization, edits its own rules and shows the global ones read-only', async () => {
    const seven = policy({ organizationId: 7, organizationName: 'Seven', overrides: [rule({ id: 8, organizationId: 7, pattern: 'claude-*', visible: true })] })
    market(() => seven)
    const page = mountPage()
    await settle()
    expect(rows(page, 0, 3)).toEqual([['claude-*前缀', '显示', '本组织'], ['claude-*前缀', '隐藏', '全局（已被本组织替换）'], ['codex*前缀', '隐藏', '全局'], ['gpt-*前缀', '隐藏', '全局']])
    expect(button(page, 'claude-* 改为隐藏').exists()).toBe(true)
    expect(button(page, 'gpt-* 改为显示').exists()).toBe(false)
    expect(page.find('.card-title').text()).toBe('规则 · Seven #7')
  })
})
