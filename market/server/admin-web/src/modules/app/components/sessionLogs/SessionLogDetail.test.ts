import { afterEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import SessionLogDetail from './SessionLogDetail.vue'
import { ElPagination } from '@/core/ui'
import { notify, toast } from '@/core/feedback'
import { fakeMarket, settle } from '@/core/test-support'

// A big session (1,200 events) opens on its first page only; other pages are read when shown and
// kept, and the whole session for 「原始 JSON」 and 「复制」 comes from the server's download.
const COUNT = 1200
const SESSION = {
  id: 'session-big', formatVersion: 4, title: '大会话', parentSession: null, accountId: null, keyFingerprint: null, key: null, client: { product: 'TokensCowork', version: '0.7.20', platform: 'win32' },
  cwd: null, createdAt: 1, lastReceivedAt: 2, models: [], tokens: { input: 0, output: 0, total: 0 }, eventCount: COUNT, missingEvents: 0, sizeBytes: 1, note: '', tags: [],
}
const EVENTS = Array.from({ length: COUNT }, (_, seq) => ({ seq, time: seq, type: 'user/message', data: { text: `第 ${seq} 条` } }))
const RAW = { version: 1, sessionFormatVersion: 4, session: { id: 'session-big' }, events: EVENTS.slice(0, 3) }

function market() {
  return fakeMarket((path) => {
    if (path.includes('/raw?format=json')) return { body: RAW }
    const url = new URL(path, 'https://market.test')
    const after = Number(url.searchParams.get('after'))
    const limit = Number(url.searchParams.get('limit'))
    const events = EVENTS.filter((event) => event.seq > after).slice(0, limit)
    return { body: { session: SESSION, keys: [], ...(after === -1 ? { header: { version: 1 } } : {}), events, next: events.length === limit ? events.at(-1)!.seq : null } }
  })
}
const reads = (calls: { path: string }[]) => calls.filter((call) => call.path.startsWith('/api/v1/session-logs/session-big/4?')).map((call) => new URL(call.path, 'https://market.test').search)

let wrapper: VueWrapper | undefined
async function openDetail() {
  wrapper = mount(SessionLogDetail, { props: { openSession: async () => {} }, attachTo: document.body })
  await (wrapper.vm as unknown as { open: (id: string, version: number) => Promise<boolean> }).open('session-big', 4)
  await settle()
  return wrapper
}
const summary = (page: VueWrapper) => page.find('.card-actions .text-secondary').text()
const pagerNumber = (page: VueWrapper, n: number) => page.findAll('.log-pager .el-pager li.number').find((item) => item.text() === String(n))!

afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  notify()
  vi.unstubAllGlobals()
})

describe('a session\'s detail, a page at a time', () => {
  it('opens with one read of the first page (the audited one) and shows the total', async () => {
    const { calls } = market()
    const page = await openDetail()
    expect(reads(calls)).toEqual(['?after=-1&limit=200'])
    expect(summary(page)).toContain('第 1-200 条 · 共 1,200 条')
    expect(page.find('.log-pager .el-pagination__total').text()).toContain('1200')
  })

  it('reads a page when it is shown, keeps it, and never reads the first page again', async () => {
    const { calls } = market()
    const page = await openDetail()
    await pagerNumber(page, 3).trigger('click')
    await settle()
    expect(summary(page)).toContain('第 401-600 条')
    await page.find('.log-page-first').trigger('click')
    await settle()
    await pagerNumber(page, 3).trigger('click')
    await settle()
    expect(summary(page)).toContain('第 401-600 条')
    // The first page and page 3 were each read once; the only after=-1 read is the opening one.
    expect(reads(calls)).toEqual(['?after=-1&limit=200', '?after=399&limit=200'])
  })

  it('a larger page reads only what it lacks; the last page is one click away', async () => {
    const { calls } = market()
    const page = await openDetail()
    page.findComponent(ElPagination).vm.$emit('size-change', 500)
    await settle()
    expect(summary(page)).toContain('第 1-500 条')
    await page.find('.log-page-last').trigger('click')
    await settle()
    expect(summary(page)).toContain('第 1,001-1,200 条')
    expect(reads(calls)).toEqual(['?after=-1&limit=200', '?after=199&limit=300', '?after=999&limit=500'])
  })

  it('原始 JSON and 复制 use the server\'s download of the whole session, read once', async () => {
    const { calls } = market()
    const writeText = vi.fn(async () => {})
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
    const page = await openDetail()
    await page.findAll('[role="tab"]').find((tab) => tab.text() === '原始 JSON')!.trigger('click')
    await settle()
    expect(page.find('.log-raw').text()).toContain('"session-big"')
    await page.findAll('#session-log-raw button').find((button) => button.text() === '复制')!.trigger('click')
    await settle()
    expect(writeText).toHaveBeenCalledWith(JSON.stringify(RAW))
    expect(toast.message).toBe('整个会话的 JSON 已复制。')
    expect(calls.filter((call) => call.path.includes('/raw?')).map((call) => call.path)).toEqual(['/api/v1/session-logs/session-big/4/raw?format=json'])
    // No page beyond the first was read for it.
    expect(reads(calls)).toEqual(['?after=-1&limit=200'])
  })
})
