import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { h } from 'vue'
import ModelPolicyPage from '@/modules/models/pages/ModelPolicyPage.vue'
import { filterModels, keyStatus, listedRules, switchPlan, editorText, listedReasoningRules, withEffort, type ModelPolicy, type ModelsKey, type ModelRule, type PolicyModel, type ReasoningRule } from '@/modules/models/modelPolicy'
import { ElOption, ElSelect } from '@/core/ui'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import ToastMessage from '@/components/ToastMessage.vue'
import { notify, toast } from '@/core/feedback'
import { answer, dialogOf, fakeMarket, isOpen, settle, type Reply } from '@/core/test-support'

const rule = (fields: Partial<ModelRule>): ModelRule => ({ id: 1, organizationId: null, pattern: 'claude-*', visible: false, note: '', updatedAt: 1, updatedBy: 'migration', ...fields })
const model = (fields: Partial<PolicyModel>): PolicyModel => ({ id: 'deepseek-v4', name: 'deepseek-v4', visible: true, rule: null, switchable: true, pluginHidden: null, ...fields })
const GLOBAL = [rule({ id: 1, pattern: 'claude-*' }), rule({ id: 2, pattern: 'codex*' }), rule({ id: 3, pattern: 'gpt-*' })]
const thinking = (fields: Partial<ReasoningRule>): ReasoningRule => ({ id: 1, organizationId: null, pattern: 'glm-5.3*', efforts: { off: 'low', low: 'low', high: 'high', max: 'max' }, note: 'Off 发 low', updatedAt: 1, updatedBy: 'migration', ...fields })
const GLM = thinking({})
const KEY: ModelsKey = { source: 'console', hint: 'sk-…abcd', updatedAt: 1, updatedBy: 'root:token', encryptionReady: true }
function policy(fields: Partial<ModelPolicy> = {}): ModelPolicy {
  return {
    organizationId: null, organizationName: null, updatedAt: 1, rules: GLOBAL, overrides: [], reasoningRules: [GLM], reasoningOverrides: [], key: KEY,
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
    expect(rows(page, 2, 4)).toEqual([
      ['claude-sonnet-5-5', '隐藏', 'claude-*（全局）', '显示'],
      ['deepseek-v4', '显示', '没有规则命中，默认显示', '隐藏'],
      ['Model:Odd', '显示', '没有规则命中，默认显示', '不能单独切换'],
    ])
    expect(page.find('.card-footer').text()).toBe('共 3 个模型，1 个隐藏。切换写入一条精确规则（全局）。')
  })

  it('without the TokensAPI model list, shows the rules and why', async () => {
    const message = '未设置读取模型列表的 TokensAPI Key，只显示规则；请在本页「读取模型列表的 TokensAPI Key」里设置。'
    market(() => policy({ key: { ...KEY, source: null, hint: null, updatedAt: null, updatedBy: null }, models: { available: false, message, items: [] } }))
    const page = mountPage()
    await settle()
    expect(tables(page)).toHaveLength(2)
    expect(page.find('.models-unavailable').text()).toBe(message)
    expect(page.find('.models-key-status').text()).toBe('未设置')
    expect(page.find('.models-key-clear').exists()).toBe(false)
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
    expect(page.find('section[aria-label="规则"] .card-title').text()).toBe('规则 · Seven #7')
  })

  it('shows where the model-list Key comes from: unset, the console\'s (with its hint and when), or the server\'s, read-only', () => {
    expect([keyStatus({ ...KEY, source: null, hint: null }), keyStatus(KEY), keyStatus({ ...KEY, source: 'env', hint: 'sk-…wxyz' })])
      .toEqual(['未设置', '控制台设置 sk-…abcd', '来自服务器配置 sk-…wxyz'])
  })

  it('saves a Key (sent once, the field emptied), shows a refusal under the field, and clears only once confirmed', async () => {
    const { calls } = market(() => policy(), (path, init) => {
      if (path === '/api/v1/model-policy/key' && init.method === 'PUT') {
        const sent = JSON.parse(String(init.body)).key
        return sent === 'sk-rejected' ? { status: 400, body: { error: 'TokensAPI 拒绝了这个 Key（401），未保存；请检查 Key 是否正确、是否已停用' } } : { body: { ok: true, key: KEY } }
      }
    })
    const page = mountPage()
    await settle()
    expect(page.find('.models-key-status').text()).toBe('控制台设置 sk-…abcd')
    const input = page.find('#models-key')
    expect(input.attributes('type')).toBe('password')
    // The form is checked here before anything is sent.
    await input.setValue('abc')
    await page.find('.models-key form').trigger('submit')
    await settle()
    expect(page.find('.models-key output[role="alert"]').text()).toBe('API Key 应以 sk- 开头，不含空格')
    await input.setValue('sk-rejected')
    await page.find('.models-key form').trigger('submit')
    await settle()
    expect(page.find('.models-key output[role="alert"]').text()).toBe('TokensAPI 拒绝了这个 Key（401），未保存；请检查 Key 是否正确、是否已停用')
    await input.setValue('  sk-new-key  ')
    await page.find('.models-key form').trigger('submit')
    await settle()
    expect(calls.filter((call) => call.method === 'PUT').map((call) => call.body)).toEqual([{ key: 'sk-rejected' }, { key: 'sk-new-key' }])
    expect((page.find('#models-key').element as HTMLInputElement).value).toBe('')
    expect(toast).toMatchObject({ kind: 'success', message: 'Key 已保存，模型列表已按新 Key 读取。' })
    await page.find('.models-key-clear').trigger('click')
    await settle()
    await answer(page, false)
    expect(calls.some((call) => call.method === 'DELETE')).toBe(false)
    await page.find('.models-key-clear').trigger('click')
    await settle()
    await answer(page, true)
    expect(calls.filter((call) => call.method === 'DELETE')).toEqual([{ method: 'DELETE', path: '/api/v1/model-policy/key', body: undefined }])
  })

  it('a Key from the server\'s .env is shown read-only, and without an encryption secret nothing can be saved', async () => {
    let current = policy({ key: { source: 'env', hint: 'sk-…wxyz', updatedAt: null, updatedBy: null, encryptionReady: true } })
    market(() => current)
    let page = mountPage()
    await settle()
    expect(page.find('.models-key-status').text()).toBe('来自服务器配置 sk-…wxyz')
    expect(page.find('.models-key form').exists()).toBe(false)
    expect(page.find('.models-key').text()).toContain('以服务器配置为准，这里只读')
    wrapper!.unmount()
    current = policy({ key: { source: null, hint: null, updatedAt: null, updatedBy: null, encryptionReady: false } })
    page = mountPage()
    await settle()
    expect(page.find('.models-key-save').attributes('disabled')).toBeDefined()
    expect(page.find('.models-key').text()).toContain('MARKET_KEY_ENCRYPTION_SECRET')
  })

  it('shows a model the plugin always hides as hidden, says why, offers no switch, counts it, and filters by state', async () => {
    const items = [
      model({ id: 'claude-opus-5', name: 'claude-opus-5', visible: false, rule: { id: 1, pattern: 'claude-*', organizationId: null } }),
      model({ id: 'deepseek-v4' }),
      model({ id: 'text-embedding-v4', name: 'text-embedding-v4', visible: false, switchable: false, pluginHidden: 'embedding' }),
    ]
    market(() => policy({ models: { available: true, message: null, items } }))
    const page = mountPage()
    await settle()
    expect(rows(page, 2, 4)[2]).toEqual(['text-embedding-v4', '隐藏', '不能对话的模型（向量 / 语音 / 生图…），插件始终隐藏', '插件始终隐藏'])
    expect(button(page, 'text-embedding-v4 显示').exists()).toBe(false)
    expect(page.find('section[aria-label="TokensAPI 模型"] .card-footer').text()).toBe('共 3 个模型，2 个隐藏（其中 1 个不能对话，插件始终隐藏）。切换写入一条精确规则（全局）。')
    expect(filterModels(items, '', 'plugin').map((m) => m.id)).toEqual(['text-embedding-v4'])
    expect(filterModels(items, '', 'hidden').map((m) => m.id)).toEqual(['claude-opus-5', 'text-embedding-v4'])
    expect(filterModels(items, '', 'shown').map((m) => m.id)).toEqual(['deepseek-v4'])
    expect(filterModels(items, 'EMBED', '').map((m) => m.id)).toEqual(['text-embedding-v4'])
    expect(filterModels(items, 'deep', 'hidden')).toEqual([])
  })
})

describe('思考规则', () => {
  const selects = (page: VueWrapper) => page.findAllComponents(ElSelect)
  const select = (page: VueWrapper, label: string) => selects(page).find((item) => item.attributes('aria-label') === label || item.find(`[aria-label="${label}"]`).exists())!
  const reasoningRows = (page: VueWrapper) => tables(page)[1]!.findAll('tbody tr').map((row) => row.findAll('td').slice(0, 1).map((cell) => cell.text())[0])

  it('lists the rules under the display rules, Off a select of 关闭思考, low, high, max and 不发, the others without 关闭思考', async () => {
    market(() => policy({ reasoningRules: [GLM, thinking({ id: 2, pattern: 'qwen3-max', efforts: { off: 'disabled', low: 'high', high: 'max', max: null }, note: '' })] }))
    const page = mountPage()
    await settle()
    expect(page.findAll('section').map((section) => section.attributes('aria-label')).filter(Boolean)).toEqual(['模型偏好', '规则', '思考规则', 'TokensAPI 模型'])
    expect(page.find('section[aria-label="思考规则"] .card-title').text()).toBe('思考规则 · 全局')
    expect(page.find('.reasoning-hint').text()).toContain('没有命中的模型：Off 发 thinking disabled，Low / High / Max 发 reasoning_effort low / high / max（按 DeepSeek 文档）。')
    expect(reasoningRows(page)).toEqual(['glm-5.3*前缀', 'qwen3-max精确'])
    expect(['Off', 'Low', 'High', 'Max'].map((level) => select(page, `glm-5.3* ${level}`).props('modelValue'))).toEqual(['low', 'low', 'high', 'max'])
    expect(['Off', 'Low', 'High', 'Max'].map((level) => select(page, `qwen3-max ${level}`).props('modelValue'))).toEqual(['disabled', 'high', 'max', 'omit'])
    expect(select(page, 'glm-5.3* Off').findAllComponents(ElOption).map((option) => option.props('label')))
      .toEqual(['关闭思考', 'low', 'high', 'max', '不发'])
    for (const level of ['Low', 'High', 'Max']) {
      expect(select(page, `glm-5.3* ${level}`).findAllComponents(ElOption).map((option) => option.props('label')), level)
        .toEqual(['low', 'high', 'max', '不发'])
    }
  })

  it('a choice in a row saves all four levels at once; 不发 is sent as null', async () => {
    const { calls } = market(() => policy())
    const page = mountPage()
    await settle()
    select(page, 'glm-5.3* Max').vm.$emit('update:modelValue', 'omit')
    await settle()
    select(page, 'glm-5.3* Off').vm.$emit('update:modelValue', 'low')
    await settle()
    expect(calls.filter((call) => call.method === 'PATCH')).toEqual([
      { method: 'PATCH', path: '/api/v1/model-policy/reasoning-rules/1', body: { efforts: { off: 'low', low: 'low', high: 'high', max: null } } },
    ])
    expect(toast).toMatchObject({ kind: 'success', message: '思考规则 glm-5.3* 的 Max 已改为不发。' })
  })

  it('adds a rule from the plain defaults, refusing a malformed pattern, and deletes only once confirmed', async () => {
    const { calls } = market(() => policy())
    const page = mountPage()
    await settle()
    await page.find('.reasoning-add').trigger('click')
    await settle()
    const dialog = dialogOf(page, 'model-reasoning-rule')
    expect(isOpen(dialog)).toBe(true)
    expect(['Off', 'Low', 'High', 'Max'].map((level) => select(page, `新增思考规则 ${level}`).props('modelValue'))).toEqual(['disabled', 'low', 'high', 'max'])
    expect(['Off', 'Low', 'High', 'Max'].map((level) => select(page, `新增思考规则 ${level}`).findAllComponents(ElOption).map((option) => option.props('label')).join('/')))
      .toEqual(['关闭思考/low/high/max/不发', 'low/high/max/不发', 'low/high/max/不发', 'low/high/max/不发'])
    await dialog.find('#reasoning-pattern').setValue('kimi-*-k2')
    await dialog.find('form').trigger('submit')
    await settle()
    expect(dialog.text()).toContain('只能用小写字母、数字和 . _ -，末尾可带一个 *（前缀），长度 1-128')
    expect(calls.some((call) => call.method === 'POST')).toBe(false)
    await dialog.find('#reasoning-pattern').setValue(' Kimi-K2* ')
    select(page, '新增思考规则 Off').vm.$emit('update:modelValue', 'omit')
    await dialog.find('#reasoning-note').setValue('关不掉')
    await settle()
    await dialog.find('form').trigger('submit')
    await settle()
    expect(calls.filter((call) => call.method === 'POST')).toEqual([{ method: 'POST', path: '/api/v1/model-policy/reasoning-rules',
      body: { pattern: 'kimi-k2*', efforts: { off: null, low: 'low', high: 'high', max: 'max' }, organizationId: null, note: '关不掉' } }])
    expect(isOpen(dialog)).toBe(false)
    await page.find('[aria-label="glm-5.3* 删除"]').trigger('click')
    await settle()
    expect(dialogOf(page, 'confirm').text()).toContain('都不命中则按默认：Off 发 thinking disabled，Low / High / Max 发 reasoning_effort low / high / max（按 DeepSeek 文档）')
    await answer(page, false)
    expect(calls.some((call) => call.method === 'DELETE')).toBe(false)
    await page.find('[aria-label="glm-5.3* 删除"]').trigger('click')
    await settle()
    await answer(page, true)
    expect(calls.filter((call) => call.method === 'DELETE')).toEqual([{ method: 'DELETE', path: '/api/v1/model-policy/reasoning-rules/1', body: undefined }])
  })

  it('under an organization, edits its own rules and shows the global ones read-only, marking those it replaced', async () => {
    const seven = policy({ organizationId: 7, organizationName: 'Seven', reasoningOverrides: [thinking({ id: 8, organizationId: 7, efforts: { off: null, low: 'low', high: 'high', max: null } })] })
    expect(listedReasoningRules(seven).map((r) => `${r.pattern}:${r.scope}${r.replaced ? ':replaced' : ''}`)).toEqual(['glm-5.3*:organization', 'glm-5.3*:global:replaced'])
    expect(withEffort(GLM.efforts, 'high', 'omit')).toEqual({ off: 'low', low: 'low', high: null, max: 'max' })
    market(() => seven)
    const page = mountPage()
    await settle()
    const cells = tables(page)[1]!.findAll('tbody tr').map((row) => row.findAll('td').slice(0, 6).map((cell) => cell.text()))
    expect(cells[1]).toEqual(['glm-5.3*前缀', 'low', 'low', 'high', 'max', '全局（已被本组织替换）'])
    expect(cells[0]![5]).toBe('本组织')
    expect(select(page, 'glm-5.3* Off').props('modelValue')).toBe('omit')
    expect(selects(page).filter((item) => /^glm-5\.3\* /u.test(item.attributes('aria-label') ?? '') || item.find('[aria-label^="glm-5.3* "]').exists())).toHaveLength(4)
  })
})

it('saves the default, ordering and initial effort together and excludes hidden models', async () => {
  const { calls } = market(() => policy())
  const page = mountPage()
  await settle()
  expect(page.find('#preferred-model').text()).not.toContain('claude-sonnet')
  await page.find('#preferred-model').setValue('deepseek-v4')
  await page.find('[aria-label="deepseek-v4 排序权重"]').setValue(80)
  await page.find('[aria-label="deepseek-v4 默认思考强度"]').setValue('high')
  await page.find('.save-preferences').trigger('click')
  await settle()
  expect(calls.find(call => call.method === 'PUT')).toEqual({
    method: 'PUT', path: '/api/v1/model-policy/preferences', body: { organizationId: null,
      preferences: { defaultModel: 'deepseek-v4', models: [{ id: 'deepseek-v4', priority: 80, defaultEffort: 'high' }] } },
  })
})
