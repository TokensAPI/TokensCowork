import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { h } from 'vue'
import { RouterView, type Router } from 'vue-router'
import { createConsoleRouter } from '@/router'
import { legacyHashHistory } from '@/core/history'
import { state } from '@/core/session'
import { formatTime } from '@/core/shell'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import { notify, toast } from '@/core/feedback'
import { answer, deferred, dialogOf, fakeMarket, isOpen, settle, type Reply } from '@/core/test-support'
import RemoteSelect from '@/components/RemoteSelect.vue'
import { ElDatePicker, ElPagination, ElSelect } from '@/core/ui'
import type { SessionLogExport } from '@/modules/app/sessionLogs'

const SESSION = {
  id: 'session-abc', formatVersion: 4, title: '整理 README', client: { version: '0.7.8', platform: 'win32' }, parentSession: null,
  accountId: '5001', keyFingerprint: 'f'.repeat(64), keyLabel: null, key: 'sk-test-direct-0001', models: ['demo-model', 'demo-large'],
  tokens: { total: 56643, input: 56000, output: 643 }, eventCount: 3, storedBytes: 2048, tags: ['待跟进'], note: '看一下', createdAt: 1, lastReceivedAt: Date.now(),
}
const EVENTS = [
  { seq: 0, type: 'turn/start', time: 1000, data: { turn: 1 } },
  { seq: 1, type: 'user/message', time: 1001, data: { content: [{ type: 'text', text: '帮我看看项目' }], source: { kind: 'user' } } },
  { seq: 2, type: 'assistant/message', time: 1002, data: { step: 1, message: { content: [{ type: 'text', text: '这是 **回答**' }], source: { model: 'demo-model' } } } },
  { seq: 3, type: 'turn/end', time: 1003, data: { reason: { kind: 'completed' } } },
]

let router: Router | undefined
let wrapper: VueWrapper | undefined
function market(sessions = [SESSION], options: { total?: number; recovered?: SessionLogExport[]; export?: () => Reply | Promise<Reply>; status?: () => Reply | Promise<Reply> } = {}) {
  const job = { id: 'fixture-export', scope: {}, state: 'ready', total: options.total ?? sessions.length, completed: options.total ?? sessions.length,
    expiresAt: Date.now() + 3600000, parts: [{ number: 1, filename: 'session-logs-001.zip', count: options.total ?? sessions.length, bytes: 1024, sha256: 'a'.repeat(64) }] }
  return fakeMarket((path, init) => {
    if (path.startsWith('/api/v1/session-logs?')) return { body: { items: sessions, total: options.total ?? sessions.length, page: Number(new URL(path, 'http://fixture').searchParams.get('page')), pageSize: 50, storedBytes: 2048, keyDisplayReady: true } }
    if (path === '/api/v1/session-logs/export' && (init.method ?? 'GET') === 'GET') return { body: { items: options.recovered ?? [] } }
    if (path === '/api/v1/session-logs/export') return options.export?.() ?? { status: 202, body: job }
    if (path.startsWith('/api/v1/session-logs/export/')) {
      const id = path.split('/').at(-1)
      if (init.method === 'DELETE') {
        const index = options.recovered?.findIndex(item => item.id === id) ?? -1
        if (index >= 0) options.recovered!.splice(index, 1)
        return { body: { ok: true } }
      }
      return options.status?.() ?? { body: options.recovered?.find(item => item.id === id) ?? job }
    }
    if (path === '/api/v1/session-logs/settings') return { body: { retentionDays: 30 } }
    if (path.startsWith('/api/v1/organizations/lookup?')) return { body: { items: [{ id: 101, name: '测试组织', enabled: true }], total: 1, page: 1, pageSize: 20 } }
    if (path.startsWith('/api/v1/session-logs/models?')) return { body: { items: [{ value: 'demo-large', sessions: 3 }], total: 1, page: 1, pageSize: 20 } }
    if (path === '/api/v1/organizations') return { body: { items: [{ id: 101, name: '测试组织', enabled: true }], syncReady: true } }
    if (path.startsWith('/api/v1/users/names')) return { body: { items: [{ id: 5001, name: '测试用户甲', organization: { id: 101, name: '测试组织' } }] } }
    if (path.startsWith('/api/v1/session-logs/session-abc/4?')) return { body: { session: SESSION, keys: [{ key: SESSION.key, fingerprint: SESSION.keyFingerprint }], events: EVENTS, next: null } }
    if (init.method === 'DELETE') {
      sessions.splice(0)
      return { body: { ok: true } }
    }
    return { body: { ok: true } }
  })
}
async function start(hash: string) {
  history.replaceState(null, '', `/admin/${hash}`)
  router = createConsoleRouter(legacyHashHistory())
  wrapper = mount({ render: () => [h(RouterView), h(ConfirmDialog)] }, { global: { plugins: [router] }, attachTo: document.body })
  await router.isReady()
  await settle()
  return wrapper
}

beforeEach(() => {
  notify()
  state.session = { authenticated: true, role: 'platform', organizationId: null, organizationName: null, userId: null }
})
afterEach(() => {
  wrapper?.unmount()
  router?.options.history.destroy()
  wrapper = undefined
  router = undefined
  state.session = null
  vi.unstubAllGlobals()
})

describe('the session-log page', () => {
  it('lists sessions with the names, organizations, Key, models and totals, and the retention in its button', async () => {
    market()
    const page = await start('#session-logs')
    const cells = page.findAll('.el-table__body tbody tr td').map((cell) => cell.text())
    expect(cells.slice(1, 10)).toEqual([
      '整理 README0.7.8 · Windows', '测试用户甲ID 5001', '测试组织', 'sk-test…t-0001复制', 'demo-model+1', '5.7 万', '3 条 · 2 KB', '待跟进看一下', '刚刚',
    ])
    expect(page.find('.page-header .log-settings').text()).toBe('设置 · 保留天数：30 天')
    expect(page.find('[aria-live="polite"] .log-summary').text()).toBe('共 1 个会话 · 2 KB')
  })

  it('an applied filter becomes a removable tag (a Key masked), and the list is asked for with it', async () => {
    const { calls } = market()
    const page = await start('#session-logs')
    await page.find('input[aria-label="按账号 ID、会话 ID 或 Key 搜索"]').setValue('sk-abcdefghijklmnopqrstuvwxyz')
    await page.find('form.log-filters').trigger('submit')
    await settle()
    expect(calls.at(-1)?.path).toBe('/api/v1/session-logs?key=sk-abcdefghijklmnopqrstuvwxyz&page=1&pageSize=50')
    expect(page.find('.tags-list .tag').text()).toBe('Key：sk-abcd…uvwxyz')
    await page.find('.tags-list .btn-close').trigger('click')
    await settle()
    expect(calls.at(-1)?.path).toBe('/api/v1/session-logs?page=1&pageSize=50')
    expect(page.find('.tags-list').exists()).toBe(false)
  })

  it('the organization and model filters search the market a page at a time, and name what was chosen', async () => {
    const { calls } = market()
    const page = await start('#session-logs')
    // Nothing is read for the pickers until one is opened.
    expect(calls.some((call) => call.path.includes('/lookup') || call.path.includes('/session-logs/models'))).toBe(false)
    const [orgPicker, modelPicker] = page.findAllComponents(RemoteSelect).map((picker) => picker.findComponent(ElSelect))
    orgPicker!.vm.$emit('visible-change', true)
    await settle()
    expect(calls.at(-1)?.path).toBe('/api/v1/organizations/lookup?keyword=&page=1&pageSize=20')
    orgPicker!.vm.$emit('update:modelValue', 101)
    await settle()
    expect(calls.at(-1)?.path).toBe('/api/v1/session-logs?organization=101&page=1&pageSize=50')
    expect(page.find('.tags-list .tag').text()).toBe('组织：测试组织 #101')
    modelPicker!.vm.$emit('visible-change', true)
    await settle()
    expect(calls.at(-1)?.path).toBe('/api/v1/session-logs/models?keyword=&page=1&pageSize=20')
    expect(modelPicker!.findAll('.remote-option').map((option) => option.text())).toEqual(['demo-large3 个会话'])
  })

  it('asks before a shorter retention deletes old sessions', async () => {
    const { calls } = market()
    const page = await start('#session-logs')
    await page.find('.log-settings').trigger('click')
    await settle()
    const dialog = dialogOf(page, 'session-log-settings')
    await dialog.find('#session-log-retention').setValue('abc')
    await dialog.find('form').trigger('submit')
    expect(dialog.find('.field-error').text()).toBe('保留天数须为 1-36500 的整数，留空为永久')
    await dialog.find('#session-log-retention').setValue('7')
    await dialog.find('form').trigger('submit')
    await settle()
    expect(dialogOf(page, 'confirm').find('.confirm-title').text()).toBe('保留期改为 7 天？')
    await answer(page, false)
    expect(calls.some((call) => call.method === 'PUT')).toBe(false)
    await dialog.find('form').trigger('submit')
    await settle()
    await answer(page, true)
    expect(calls.filter((call) => call.method === 'PUT')).toEqual([{ method: 'PUT', path: '/api/v1/session-logs/settings', body: { retentionDays: 7 } }])
  })

  it('opens a session at its own address and comes back to the list as it was', async () => {
    const { calls } = market()
    const page = await start('#session-logs')
    const listReads = () => calls.filter((call) => call.path.startsWith('/api/v1/session-logs?')).length
    await page.find('.el-table__body tbody tr .log-open').trigger('click')
    await settle()
    expect(location.hash).toBe('#session-logs/session-abc/4')
    expect(page.find('.card-title').text()).toBe('整理 README')
    expect(page.find('.log-turn h3').text()).toBe('第 1 轮')
    expect(page.find('.log-md strong').text()).toBe('回答')
    const before = listReads()
    await page.find('button[title^="返回列表"]').trigger('click')
    await new Promise((done) => setTimeout(done, 30))
    await settle()
    expect(location.hash).toBe('#session-logs')
    expect(page.find('.el-table__body tbody tr').isVisible()).toBe(true)
    expect(listReads()).toBe(before)
  })

  it('a session address opens on its own, and leaving it loads the list', async () => {
    market()
    const page = await start('#session-logs/session-abc/4')
    expect(page.find('.card-title').text()).toBe('整理 README')
    await page.find('button[title^="返回列表"]').trigger('click')
    await settle()
    expect(location.hash).toBe('#session-logs')
    expect(page.findAll('.el-table__body tbody tr')).toHaveLength(1)
  })

  it('deletes a session only after the confirmation naming it', async () => {
    const { calls } = market()
    const page = await start('#session-logs')
    await page.find('[aria-label="整理 README 删除"]').trigger('click')
    await settle()
    const confirm = dialogOf(page, 'confirm')
    expect(isOpen(confirm)).toBe(true)
    expect(confirm.find('.confirm-text').text()).toBe('删除这个会话的全部日志（3 条事件）？')
    expect(confirm.find('.log-confirm-list').text()).toBe('整理 README · session-abc')
    await answer(page, true)
    expect(calls.filter((call) => call.method === 'DELETE').map((call) => call.path)).toEqual(['/api/v1/session-logs/session-abc/4'])
    expect(toast.message).toBe('会话日志已删除。')
    expect(page.find('.empty-title').text()).toBe('暂无会话日志')
  })
})

async function chooseDates(page: VueWrapper, from = '2026-10-20', to = '2026-10-21') {
  const pickers = page.findAllComponents(ElDatePicker)
  pickers[0]!.vm.$emit('update:modelValue', from)
  pickers[0]!.vm.$emit('change', from)
  await settle()
  pickers[1]!.vm.$emit('update:modelValue', to)
  pickers[1]!.vm.$emit('change', to)
  await settle()
}
function downloads() {
  const created = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:fixture-zip')
  const clicked: string[] = []
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { clicked.push(this.download) })
  return { created, clicked }
}

describe('filtered session ZIP download', () => {
  it('recovers and clears both owned tasks after a page reload, displaying their original scope independently of current filters', async () => {
    const recovered: SessionLogExport[] = [1, 2].map(number => ({
      id: 'owned-' + number, scope: { account: String(5000 + number) }, state: 'ready', total: 1, completed: 1, expiresAt: Date.now() + 3600000,
      parts: [{ number: 1, filename: 'session-logs-001.zip', bytes: 100, count: 1, sha256: 'a'.repeat(64) }],
    }))
    const { calls } = market([SESSION], { recovered })
    const page = await start('#session-logs')
    expect(page.find('[aria-label="ZIP 导出任务"]').text()).toContain('本任务原始范围：账号：5001')
    await page.find('input[aria-label="按账号 ID、会话 ID 或 Key 搜索"]').setValue('5999')
    await page.find('form.log-filters').trigger('submit')
    await settle()
    expect(page.find('[aria-label="ZIP 导出任务"]').text()).toContain('账号：5001')
    expect(page.find('[aria-label="ZIP 导出任务"]').text()).not.toContain('5999')
    for (let i = 0; i < 2; i++) {
      await page.findAll('button').find(button => button.text() === '清除临时导出')!.trigger('click')
      await settle()
    }
    expect(calls.filter(call => call.method === 'DELETE').map(call => call.path)).toEqual(['/api/v1/session-logs/export/owned-1', '/api/v1/session-logs/export/owned-2'])
    expect(page.find('[aria-label="ZIP 导出任务"]').exists()).toBe(false)
    expect(page.find('.log-export').attributes('disabled')).toBeUndefined()
  })

  it('releases a job that expires during polling and allows a new generation', async () => {
    const job: SessionLogExport = { id: 'fixture-export', scope: {}, state: 'preparing', total: 1, completed: 0, expiresAt: null, parts: [] }
    const { calls } = market([SESSION], { export: () => ({ status: 202, body: job }), status: () => ({ status: 410, body: { error: '导出已过期，请重新生成' } }) })
    const page = await start('#session-logs')
    await page.find('.log-export').trigger('click')
    await answer(page, true)
    await settle()
    expect(page.find('[aria-label="ZIP 导出任务"]').exists()).toBe(false)
    expect(page.find('.log-export').attributes('disabled')).toBeUndefined()
    expect(calls.filter(call => call.path === '/api/v1/session-logs/export' && call.method === 'GET').length).toBeGreaterThan(1)
  })

  it('allows all 1001 sessions without dates after an explicit all-logs confirmation', async () => {
    const { calls } = market([SESSION], { total: 1001 })
    const page = await start('#session-logs')
    expect(page.find('.log-export').text()).toBe('下载全部日志 ZIP')
    expect(page.find('.log-export').attributes('disabled')).toBeUndefined()
    await page.find('.log-export').trigger('click')
    await settle()
    expect(dialogOf(page, 'confirm').text()).toContain('下载全部会话日志 ZIP？')
    expect(dialogOf(page, 'confirm').text()).toContain('未筛选：全部会话日志')
    expect(dialogOf(page, 'confirm').text()).toContain('全部 1001 个会话')
    expect(dialogOf(page, 'confirm').text()).toContain('按压缩后 ZIP 大小分卷，每卷最多 500 MB，单个超大文件除外')
    await answer(page, true)
    expect(calls.find(call => call.path.endsWith('/export') && call.method === 'POST')!.body).toEqual({ filters: {}, expectedCount: 1001, prepare: true })
    expect(page.find('a[download="session-logs-001.zip"]').exists()).toBe(true)
    expect(page.find('a[download="session-logs-001.zip"]').text()).toContain('下载 ZIP')
    expect(page.find('[aria-label="ZIP 导出任务"]').text()).toContain('按压缩后 ZIP 大小分卷，每卷最多 500 MB，单个超大文件除外')
  })

  it('allows an end-only date range with the same next-midnight upper bound as the list', async () => {
    const { calls } = market()
    const page = await start('#session-logs')
    await chooseDates(page, '', '2026-10-21')
    expect(page.find('.log-export').attributes('disabled')).toBeUndefined()
    await page.find('.log-export').trigger('click')
    await answer(page, true)
    expect(calls.find(call => call.path.endsWith('/export') && call.method === 'POST')!.body).toEqual({ filters: { to: String(new Date('2026-10-22T00:00:00').getTime()) }, expectedCount: 1, prepare: true })
  })

  it('requires confirmation again when changed filters are actually applied', async () => {
    const { calls } = market()
    const page = await start('#session-logs')
    await page.find('.log-export').trigger('click')
    await settle()
    await page.find('input[aria-label="按账号 ID、会话 ID 或 Key 搜索"]').setValue('5002')
    await page.find('form.log-filters').trigger('submit')
    await settle()
    await answer(page, true)
    expect(calls.some(call => call.path.endsWith('/export') && call.method === 'POST')).toBe(false)
    expect(toast.message).toContain('请重新核对')
  })

  it('keeps a job after a status network failure and retries status without repeating generation, exposing every complete volume', async () => {
    const preparing = { id: 'fixture-export', scope: {}, state: 'preparing', total: 2, completed: 1, expiresAt: null, parts: [] }
    // 恢复连接时已有部分保留时间过去，页面应使用服务端返回的截止时间。
    const ready = { ...preparing, state: 'ready', completed: 2, expiresAt: Date.now() + 47 * 60_000,
      parts: [1, 2].map(number => ({ number, filename: `session-logs-00${number}.zip`, count: 1, bytes: 1024, sha256: 'a'.repeat(64) })) }
    let fail = true
    const { calls } = market([SESSION], { total: 2, export: () => ({ status: 202, body: preparing }), status: () => {
      if (fail) throw new TypeError('synthetic offline')
      return { body: ready }
    } })
    const saved = downloads()
    const page = await start('#session-logs')
    await page.find('.log-export').trigger('click')
    await answer(page, true)
    expect(page.find('[aria-label="ZIP 导出任务"]').text()).toContain('1 / 2')
    expect(page.find('[aria-label="ZIP 导出任务"]').text()).toContain('生成完成后保留 1 小时')
    expect(page.find('[aria-label="ZIP 导出任务"]').text()).not.toContain('有效至')
    expect(page.find('[aria-label="ZIP 导出任务"]').findAll('a')).toHaveLength(0)
    expect(toast.message).toContain('网络连接失败')
    fail = false
    await page.findAll('button').find(button => button.text() === '刷新导出状态')!.trigger('click')
    await settle()
    expect(page.find('[aria-label="ZIP 导出任务"]').findAll('a')).toHaveLength(2)
    expect(page.find('[aria-label="ZIP 导出任务"]').text()).toContain(`有效至 ${formatTime(ready.expiresAt)}`)
    expect(page.find('[aria-label="ZIP 导出任务"]').text()).toContain('每卷最多 500 MB')
    expect(page.text()).toContain('请下载全部卷')
    expect(calls.filter(call => call.path.endsWith('/export') && call.method === 'POST')).toHaveLength(1)
    expect(saved.created).not.toHaveBeenCalled()
    await page.findAll('button').find(button => button.text() === '清除临时导出')!.trigger('click')
    await settle()
    expect(calls.find(call => call.method === 'DELETE')!.path).toBe('/api/v1/session-logs/export/fixture-export')
    expect(page.find('[aria-label="ZIP 导出任务"]').exists()).toBe(false)
  })

  it('keeps the applied preset timestamp when downloading later', async () => {
    const { calls } = market()
    downloads()
    const page = await start('#session-logs')
    const timePicker = page.findAllComponents(ElSelect).find(select => select.props('placeholder') === '全部时间')!
    timePicker.vm.$emit('update:modelValue', '7d')
    timePicker.vm.$emit('change', '7d')
    await settle()
    const applied = new URL(calls.filter(call => call.path.startsWith('/api/v1/session-logs?')).at(-1)!.path, 'http://fixture').searchParams.get('from')
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60000)
    await page.find('.log-export').trigger('click')
    await answer(page, true)
    expect(calls.find(call => call.path.endsWith('/export') && call.method === 'POST')!.body).toEqual({ filters: { from: applied }, expectedCount: 1, prepare: true })
  })

  it('disables exporting during a list reload and keeps it disabled when that reload fails', async () => {
    const { fetch, calls } = market()
    const page = await start('#session-logs')
    await chooseDates(page)
    const pending = deferred<Response>()
    const original = fetch.getMockImplementation()!
    fetch.mockImplementation((input, init) => String(input).startsWith('/api/v1/session-logs?') ? pending.promise : original(input, init))
    await page.find('form.log-filters').trigger('submit')
    await settle()
    expect(page.find('.log-export').attributes('disabled')).toBeDefined()
    pending.resolve(Response.json({ error: 'synthetic list unavailable' }, { status: 503 }))
    await settle()
    expect(page.find('.log-export').attributes('disabled')).toBeDefined()
    expect(calls.some(call => call.path.endsWith('/export') && call.method === 'POST')).toBe(false)
  })

  it('reports lost administrator permission without creating a download', async () => {
    market([SESSION], { export: () => ({ status: 403, body: { error: '只有平台管理员可以执行此操作' } }) })
    const saved = downloads()
    const page = await start('#session-logs')
    await chooseDates(page)
    await page.find('.log-export').trigger('click')
    await answer(page, true)
    expect(toast.message).toBe('只有平台管理员可以执行此操作')
    expect(saved.created).not.toHaveBeenCalled()
  })

  it.each(['2026-03-08', '2026-11-01'])('uses the next local calendar midnight for the inclusive date %s, including DST changes', async date => {
    const { calls } = market()
    const saved = downloads()
    const page = await start('#session-logs')
    await chooseDates(page, date, date)
    const beginning = new Date(date + 'T00:00:00')
    const end = new Date(beginning)
    end.setDate(end.getDate() + 1)
    const lastQuery = new URL(calls.filter(call => call.path.startsWith('/api/v1/session-logs?')).at(-1)!.path, 'http://fixture').searchParams
    expect(lastQuery.get('from')).toBe(String(beginning.getTime()))
    expect(lastQuery.get('to')).toBe(String(end.getTime()))
    expect(page.find('.tags-list').text()).toContain(`${beginning.toLocaleDateString('zh-CN')} 至 ${beginning.toLocaleDateString('zh-CN')}`)
    await page.find('.log-export').trigger('click')
    await answer(page, true)
    expect(calls.find(call => call.path.endsWith('/export') && call.method === 'POST')!.body).toMatchObject({ filters: { from: String(beginning.getTime()), to: String(end.getTime()) } })
    expect(saved.clicked).toHaveLength(0)
    expect(page.find('a[download="session-logs-001.zip"]').exists()).toBe(true)
    await page.find('[aria-label="会话日志 更多操作"]').trigger('click')
    await settle()
    await page.find('[aria-label="会话日志 按日期删除…"]').trigger('click')
    await settle()
    expect(dialogOf(page, 'confirm').text()).toContain(`删除创建于 ${beginning.toLocaleDateString('zh-CN')} 至 ${beginning.toLocaleDateString('zh-CN')}`)
    await answer(page, false)
    expect(calls.some(call => call.method === 'DELETE')).toBe(false)
  })

  it('confirms the whole cross-page scope and sends the exact applied filters without pagination or a Blob', async () => {
    const { calls } = market([SESSION], { total: 63 })
    const saved = downloads()
    const page = await start('#session-logs')
    expect(page.find('.log-export').attributes('disabled')).toBeUndefined()
    await chooseDates(page)
    await page.find('input[aria-label="按账号 ID、会话 ID 或 Key 搜索"]').setValue('5001')
    expect(page.find('.log-export').attributes('disabled')).toBeUndefined()
    expect(page.text()).toContain('未应用的修改')
    await page.find('input[aria-label="按客户端版本筛选"]').setValue('0.7.8')
    const pickers = page.findAllComponents(RemoteSelect)
    pickers[0]!.vm.$emit('update:modelValue', '101')
    pickers[1]!.vm.$emit('update:modelValue', 'demo-large')
    pickers[2]!.vm.$emit('update:modelValue', '待跟进')
    await page.find('form.log-filters').trigger('submit')
    await settle()
    page.findComponent(ElPagination).vm.$emit('current-change', 2)
    await settle()
    await page.find('.log-export').trigger('click')
    await settle()
    const confirmation = dialogOf(page, 'confirm')
    expect(confirmation.text()).toContain('全部 63 个会话（包含所有页，不限于本页或勾选项）')
    expect(confirmation.text()).toContain('原文未脱敏')
    expect(confirmation.text()).toContain('多个独立 ZIP')
    expect(calls.some(call => call.path.endsWith('/export') && call.method === 'POST')).toBe(false)
    await answer(page, false)
    expect(calls.some(call => call.path.endsWith('/export') && call.method === 'POST')).toBe(false)
    await page.find('.log-export').trigger('click')
    await answer(page, true)
    const applied = new URL(calls.filter(call => call.path.startsWith('/api/v1/session-logs?')).at(-1)!.path, 'https://fixture').searchParams
    const expected = Object.fromEntries([...applied].filter(([key]) => !['page', 'pageSize'].includes(key)))
    expect(calls.filter(call => call.path.endsWith('/export') && call.method === 'POST')).toEqual([{ method: 'POST', path: '/api/v1/session-logs/export', body: { filters: expected, expectedCount: 63, prepare: true } }])
    expect(expected).toMatchObject({ account: '5001', organization: '101', model: 'demo-large', clientVersion: '0.7.8', tag: '待跟进',
      from: String(new Date('2026-10-20T00:00:00').getTime()), to: String(new Date('2026-10-22T00:00:00').getTime()) })
    expect(saved.created).not.toHaveBeenCalled()
    expect(saved.clicked).toEqual([])
    expect(page.find('a[download="session-logs-001.zip"]').attributes('href')).toBe('/api/v1/session-logs/export/fixture-export/1')
  })

  it.each([0, 100001])('refuses empty or excessive results (%i)', async count => {
    const { calls } = market(count ? [SESSION] : [], { total: count })
    const page = await start('#session-logs')
    await chooseDates(page)
    expect(page.find('.log-export').attributes('disabled')).toBeDefined()
    expect(page.text()).toContain(count ? '一次最多生成 100000' : '没有符合筛选条件的会话')
    expect(calls.some(call => call.path.endsWith('/export') && call.method === 'POST')).toBe(false)
  })

  it('exports the applied filters when only a draft changes while confirmation is open', async () => {
    const { calls } = market()
    const page = await start('#session-logs')
    await chooseDates(page)
    await page.find('.log-export').trigger('click')
    await settle()
    await page.find('input[aria-label="按账号 ID、会话 ID 或 Key 搜索"]').setValue('5002')
    await answer(page, true)
    expect(calls.find(call => call.path.endsWith('/export') && call.method === 'POST')!.body).toMatchObject({ filters: {
      from: String(new Date('2026-10-20T00:00:00').getTime()), to: String(new Date('2026-10-22T00:00:00').getTime()),
    } })
    expect((calls.find(call => call.path.endsWith('/export') && call.method === 'POST')!.body as { filters: object }).filters).not.toHaveProperty('account')
  })

  it('locks only its download button, reports a changed count and refreshes without retrying the export', async () => {
    const pending = deferred<Reply>()
    const { calls } = market([SESSION], { export: () => pending.promise })
    const saved = downloads()
    const page = await start('#session-logs')
    await chooseDates(page)
    await page.find('.log-export').trigger('click')
    await answer(page, true)
    expect(page.find('.log-export').attributes('disabled')).toBeDefined()
    expect(page.find('input[aria-label="按账号 ID、会话 ID 或 Key 搜索"]').attributes('disabled')).toBeUndefined()
    pending.resolve({ status: 409, body: { error: '匹配的会话数量已变化，请刷新列表后重试' } })
    await settle()
    expect(toast.message).toContain('数量已变化')
    expect(calls.filter(call => call.path.endsWith('/export') && call.method === 'POST')).toHaveLength(1)
    expect(calls.at(-1)!.path).toContain('/session-logs?')
    expect(saved.created).not.toHaveBeenCalled()
    expect(page.find('.log-export').attributes('disabled')).toBeUndefined()
  })

  it('shows a stream failure and never offers a partial download', async () => {
    const { fetch } = market()
    const saved = downloads()
    const original = fetch.getMockImplementation()!
    fetch.mockImplementation(async (input, init) => {
      if (String(input).endsWith('/export')) return new Response(new ReadableStream({ start(controller) {
        controller.enqueue(new Uint8Array([80, 75]))
        controller.error(new Error('连接中断，请重试'))
      } }), { headers: { 'content-type': 'application/zip' } })
      return original(input, init)
    })
    const page = await start('#session-logs')
    await chooseDates(page)
    await page.find('.log-export').trigger('click')
    await answer(page, true)
    expect(toast.kind).toBe('error')
    expect(saved.created).not.toHaveBeenCalled()
    expect(page.find('.log-export').attributes('disabled')).toBeUndefined()
  })
})
