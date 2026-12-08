import { afterEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import SessionLogDetail from './SessionLogDetail.vue'
import { ElPagination } from '@/core/ui'
import { notify, toast } from '@/core/feedback'
import { deferred, fakeMarket, settle } from '@/core/test-support'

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
    expect(page.find('.log-pager .pager-info').text()).toBe('第 1-200 条 · 共 1200 条')
  })

  it('reads a page when it is shown, keeps it, and never reads the first page again', async () => {
    const { calls } = market()
    const page = await openDetail()
    await pagerNumber(page, 3).trigger('click')
    await settle()
    expect(summary(page)).toContain('第 401-600 条')
    await page.find('.pager-first').trigger('click')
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
    await page.find('.pager-last').trigger('click')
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

// 400 events stored with seq 0-449: seq 100-149 never arrived (the server counts them as missing).
// Every tenth event is an internal step, so the part before a page's first turn has a fold.
const GAP_SESSION = { ...SESSION, id: 'session-gap', eventCount: 400, missingEvents: 50 }
const GAP_EVENTS = Array.from({ length: 450 }, (_, seq) => seq)
  .filter((seq) => seq < 100 || seq >= 150)
  .map((seq) => (seq % 10 === 5 ? { seq, time: seq, type: 'step/start', data: {} } : { seq, time: seq, type: 'user/message', data: { text: `第 ${seq} 条` } }))
function gapMarket() {
  return fakeMarket((path) => {
    const url = new URL(path, 'https://market.test')
    const after = Number(url.searchParams.get('after'))
    const limit = Number(url.searchParams.get('limit'))
    const events = GAP_EVENTS.filter((event) => event.seq > after).slice(0, limit)
    return { body: { session: GAP_SESSION, keys: [], events, next: events.length === limit ? events.at(-1)!.seq : null } }
  })
}
async function openGap() {
  wrapper = mount(SessionLogDetail, { props: { openSession: async () => {} }, attachTo: document.body })
  await (wrapper.vm as unknown as { open: (id: string, version: number) => Promise<boolean> }).open('session-gap', 4)
  await settle()
  return wrapper
}

describe('a session with gaps in its seq', () => {
  it('the pager spans every seq, so the last page reaches the last event, and still counts the events', async () => {
    gapMarket()
    const page = await openGap()
    expect(summary(page)).toContain('共 400 条')
    expect(summary(page)).toContain('缺 50 条')
    await page.find('.pager-last').trigger('click')
    await settle()
    expect(summary(page)).toContain('第 401-450 条')
    expect(page.find('.log-pager .pager-info').text()).toBe('第 401-450 条 · 共 400 条（缺 50 条）')
    expect(page.text()).toContain('第 449 条')
  })

  it('on a later page the part before the first turn is 「接上页」, with its own fold', async () => {
    gapMarket()
    const page = await openGap()
    expect(page.find('.log-turn-head h3').text()).toBe('会话开始')
    await page.findAll('.card-actions button').find((button) => button.text() === '全部展开')!.trigger('click')
    await settle()
    expect((page.find('details.log-process').element as HTMLDetailsElement).open).toBe(true)
    await pagerNumber(page, 2).trigger('click')
    await settle()
    expect(page.find('.log-turn-head h3').text()).toBe('接上页')
    expect((page.find('details.log-process').element as HTMLDetailsElement).open).toBe(false)
  })
})

describe('原始 JSON while it is still being read', () => {
  it('复制 pressed first and the tab opened meanwhile share one read, and the tab shows it', async () => {
    const answer = deferred<{ body: unknown }>()
    const { calls } = fakeMarket((path) => {
      if (path.includes('/raw?format=json')) return answer.promise
      const events = EVENTS.slice(0, 200)
      return { body: { session: SESSION, keys: [], header: { version: 1 }, events, next: 199 } }
    })
    const writeText = vi.fn(async () => {})
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
    const page = await openDetail()
    await page.findAll('#session-log-raw button').find((button) => button.text() === '复制')!.trigger('click')
    await page.findAll('[role="tab"]').find((tab) => tab.text() === '原始 JSON')!.trigger('click')
    await settle()
    expect(page.find('#session-log-raw').text()).toContain('正在读取整个会话')
    answer.resolve({ body: RAW })
    await settle()
    expect(page.find('.log-raw').text()).toContain('"session-big"')
    expect(writeText).toHaveBeenCalledWith(JSON.stringify(RAW))
    expect(calls.filter((call) => call.path.includes('/raw?'))).toHaveLength(1)
  })

  it('opening another session while the first one\'s 原始 JSON is read still renders the new one', async () => {
    const first = deferred<{ body: unknown }>()
    const OTHER = { ...SESSION, id: 'session-other' }
    const OTHER_RAW = { ...RAW, session: { id: 'session-other' } }
    const { calls } = fakeMarket((path) => {
      if (path.includes('/session-big/4/raw?')) return first.promise
      if (path.includes('/session-other/4/raw?')) return { body: OTHER_RAW }
      const session = path.includes('/session-other/') ? OTHER : SESSION
      return { body: { session, keys: [], header: { version: 1 }, events: EVENTS.slice(0, 200), next: 199 } }
    })
    const writeText = vi.fn(async () => {})
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
    const page = await openDetail()
    const rawTab = () => page.findAll('[role="tab"]').find((tab) => tab.text() === '原始 JSON')!
    await page.findAll('#session-log-raw button').find((button) => button.text() === '复制')!.trigger('click')
    await rawTab().trigger('click')
    await settle()
    await (page.vm as unknown as { open: (id: string, version: number) => Promise<boolean> }).open('session-other', 4)
    await settle()
    await rawTab().trigger('click')
    await settle()
    first.resolve({ body: RAW })
    await settle()
    expect(calls.filter((call) => call.path.includes('/session-other/4/raw?'))).toHaveLength(1)
    expect(page.find('.log-raw').text()).toContain('"session-other"')
    // The first session's 复制 finished after the switch: nothing from it reaches the clipboard.
    expect(writeText).not.toHaveBeenCalled()
  })
})
