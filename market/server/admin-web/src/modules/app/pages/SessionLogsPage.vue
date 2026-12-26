<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ApiError, request } from '@/core/api'
import { notify, runAction } from '@/core/feedback'
import { confirmAction } from '@/core/confirm'
import { formatTime, shell, useRefresh } from '@/core/shell'
import { NAV } from '../module'
import PageHeader from '@/components/PageHeader.vue'
import ListCard from '@/components/ListCard.vue'
import RowActions from '@/components/RowActions.vue'
import FormDialog from '@/components/FormDialog.vue'
import FormField from '@/components/FormField.vue'
import { ElButton, ElCheckbox, ElDatePicker, ElInput, ElOption, ElSelect, ElTableColumn } from '@/core/ui'
import SessionLogDetail from '@/modules/app/components/sessionLogs/SessionLogDetail.vue'
import RemoteSelect from '@/components/RemoteSelect.vue'
import { searchOrganizations, searchSessionModels, searchSessionTags, type PickerItem } from '@/shared/picker'
import {
  TIME_PRESETS, classifySearch, sizeText, tokenText, relativeTime, platformName, sessionRoute, parseSessionRoute,
} from '@/lib/session-log-format.js'
import { maskKey } from '@/lib/key-mask.js'
import {
  accountOf, copyText, downloadSessionLog, downloadSessionLogZip, lookupNames, organizationText, sessionPath, sessionExportPath, titleOf,
  type SessionList, type SessionSummary, type SessionLogExport,
} from '@/modules/app/sessionLogs'

/**
 * The session-log page (#session-logs): the
 * index of sessions the desktop plugin uploaded, paged on the server. One search box (account,
 * session id or Key, told apart by classifySearch), the organization, model and time pickers,
 * 「更多筛选」 for the rest, and the applied filters as removable tags; the totals of what the
 * filters match; ticked-row and date-range deletion, each confirmed first; a note and tags per
 * session; the retention setting. Platform administrators only.
 *
 * Nothing here locks the page (T0101): reads leave filters and navigation available; only the latest answer is shown,
 * so a late one never replaces a newer one; while the list reloads only the table dims. A change
 * locks just the button or dialog it came from. An opened session has its own address
 * (#session-logs/<session>/<format version>); the back button, 「← 会话日志」 and Esc return to the
 * list as it was left -- filters, page and scroll.
 */
const view = NAV.sessionLogs
const route = useRoute()
const router = useRouter()
const time = (value?: number | null) => (value ? formatTime(value) : '—')
const nameOf = (item: SessionSummary) => `${item.id}:${item.formatVersion}`

// ── Filters ────────────────────────────────────────────────────────────────
const form = reactive({ search: '', organization: '', model: '', time: '', from: '', to: '', version: '', tag: '' })
const moreOpen = ref(false)
let filters: Record<string, string> = {}
const appliedForm = ref(JSON.stringify(form))
const filtering = () => Object.values(filters).some(Boolean)
// The organization chosen in its filter, named for the filter's tag (the list itself is searched by the market).
const organization = shallowRef<PickerItem | null>(null)

// The search box fills exactly one of account / session / key; a preset time reaches back from now,
// a custom one is the two dates under 「更多筛选」 (end date inclusive).
function readFilters() {
  const day = (value: string, next = false) => {
    if (!value) return ''
    const date = new Date(value + 'T00:00:00')
    if (next) date.setDate(date.getDate() + 1)
    return String(date.getTime())
  }
  const search = classifySearch(form.search)
  const preset = (TIME_PRESETS as Record<string, number>)[form.time]
  return {
    account: search?.field === 'account' ? search.value : '', session: search?.field === 'session' ? search.value : '',
    key: search?.field === 'key' ? search.value : '', organization: form.organization,
    model: form.model.trim(), clientVersion: form.version.trim(), tag: form.tag.trim(),
    from: preset ? String(Date.now() - preset) : form.time === 'custom' ? day(form.from) : '',
    to: form.time === 'custom' ? day(form.to, true) : '',
  }
}
function apply() {
  filters = readFilters()
  appliedForm.value = JSON.stringify(form)
  page.value = 1
  void read(loadList)
}
function onTime() {
  if (form.time === 'custom') {
    moreOpen.value = true
    return
  }
  form.from = ''
  form.to = ''
  apply()
}
// Picking a date is a custom range, applied once either end is set.
function onDate() {
  form.time = 'custom'
  apply()
}
function onSearch() {
  if (!form.search) apply()
}
function reset() {
  Object.assign(form, { search: '', organization: '', model: '', time: '', from: '', to: '', version: '', tag: '' })
  filters = {}
  appliedForm.value = JSON.stringify(form)
  page.value = 1
  void read(loadList)
}
const TIME_NAMES: Record<string, string> = { '24h': '近 24 小时', '7d': '近 7 天', '30d': '近 30 天' }
interface Chip {
  label: string
  clear: () => void
}
const chips = shallowRef<Chip[]>([])
// The applied filters as tags; ✕ clears that one control and reloads.
function renderChips() {
  const applied = JSON.parse(appliedForm.value) as typeof form
  const searchLabel: Record<string, string> = { account: '账号', session: '会话', key: 'Key' }
  const day = (value: string | number) => new Date(Number(value)).toLocaleDateString('zh-CN')
  const list: Chip[] = []
  const search = classifySearch(applied.search)
  if (search && filters[search.field]) list.push({ label: `${searchLabel[search.field]}：${search.field === 'key' ? maskKey(search.value) : search.value}`, clear: () => (form.search = '') })
  if (filters.organization) {
    list.push({ label: `组织：${organization.value?.label ?? `#${filters.organization}`}`, clear: () => (form.organization = '') })
  }
  if (filters.model) list.push({ label: `模型：${filters.model}`, clear: () => (form.model = '') })
  if (filters.from || filters.to) {
    const text = applied.time === 'custom'
      ? `${filters.from ? day(filters.from) : '最早'} 至 ${filters.to ? day(Number(filters.to) - 1) : '现在'}`
      : TIME_NAMES[applied.time] ?? ''
    list.push({ label: `时间：${text}`, clear: () => Object.assign(form, { time: '', from: '', to: '' }) })
  }
  if (filters.clientVersion) list.push({ label: `版本：${filters.clientVersion}`, clear: () => (form.version = '') })
  if (filters.tag) list.push({ label: `标签：${filters.tag}`, clear: () => (form.tag = '') })
  chips.value = list
}
function dropChip(chip: Chip) {
  chip.clear()
  apply()
}

// ── List ───────────────────────────────────────────────────────────────────
const page = ref(1)
const pageSize = ref(50)
const total = ref(0)
const storedBytes = ref(0)
const keyDisplayReady = ref(true)
const items = shallowRef<SessionSummary[]>([])
const listLoaded = ref(false)
const listLoading = ref(false)
let listTurn = 0
const selected = reactive(new Map<string, SessionSummary>())
const exportSelection = shallowRef<{ filters: Record<string, string>; count: number; labels: string[] } | null>(null)
const unappliedFilters = computed(() => JSON.stringify(form) !== appliedForm.value)
const exportJob = shallowRef<SessionLogExport | null>(null)
const exportJobs = shallowRef<SessionLogExport[]>([])
let exportTimer: ReturnType<typeof setTimeout> | undefined
let exportTurn = 0
let disposed = false
const exportReason = computed(() => {
  if (listLoading.value || !exportSelection.value) return '请先成功加载筛选结果'
  if (!exportSelection.value.count) return '没有符合筛选条件的会话'
  if (exportSelection.value.count > 100000) return '一次最多生成 100000 个会话，请分次筛选导出'
  return ''
})

/** A read reports its error without locking filters or navigation. */
const read = (fn: () => Promise<unknown>, success?: string) => runAction(fn, { success })

async function loadList() {
  const turn = ++listTurn
  const requestedFilters = Object.fromEntries(Object.entries(filters).filter(([, value]) => value))
  const query = new URLSearchParams({ ...requestedFilters, page: String(page.value), pageSize: String(pageSize.value) })
  listLoading.value = true
  exportSelection.value = null
  let result: SessionList
  try {
    result = await request<SessionList>('/api/v1/session-logs?' + query)
  } finally {
    if (turn === listTurn) listLoading.value = false
  }
  // A newer filter or page was asked for meanwhile; its answer is the one to show.
  if (turn !== listTurn) return
  listLoaded.value = true
  total.value = result.total
  storedBytes.value = result.storedBytes
  // The server answers a page past the end with the last page; follow it.
  page.value = result.page
  pageSize.value = result.pageSize
  items.value = result.items
  keyDisplayReady.value = result.keyDisplayReady
  selected.clear()
  lookupNames(result.items.map((item) => item.accountId))
  shell.lastRefresh = Date.now()
  renderChips()
  exportSelection.value = { filters: requestedFilters, count: result.total, labels: chips.value.map(chip => chip.label) }
}
const summary = computed(() => `${filtering() ? '符合筛选的' : '共'} ${total.value} 个会话 · ${sizeText(storedBytes.value)}`)
const emptyTitle = computed(() => (filtering() ? '没有符合条件的会话' : '暂无会话日志'))
function goTo(target: number) {
  page.value = target
  void read(loadList)
}
function setPageSize(size: number) {
  pageSize.value = size
  page.value = 1
  void read(loadList)
}

// ── Rows ───────────────────────────────────────────────────────────────────
const clientMeta = (item: SessionSummary) =>
  ([item.client.version, platformName(item.client.platform)].filter(Boolean).join(' · ') || '—') + (item.parentSession ? ' · 子代理会话' : '')
const allChecked = computed(() => items.value.length > 0 && selected.size === items.value.length)
const someChecked = computed(() => selected.size > 0 && selected.size < items.value.length)
function check(item: SessionSummary, on: boolean) {
  if (on) selected.set(nameOf(item), item)
  else selected.delete(nameOf(item))
}
function checkAll(on: boolean) {
  for (const item of items.value) check(item, on)
}
function rowClick(item: SessionSummary, _column: unknown, event: Event) {
  const target = event.target as HTMLElement
  if (target.closest('input, button, a, label, .el-checkbox, .el-dropdown-menu, .row-actions') || getSelection()?.toString()) return
  showSession(item)
}
const rowBusy = reactive(new Set<string>())
async function withLock(key: string, fn: () => Promise<unknown>) {
  if (rowBusy.has(key)) return
  rowBusy.add(key)
  try {
    await fn()
  } finally {
    rowBusy.delete(key)
  }
}
const rowMenu = (item: SessionSummary) => [
  { label: '查看', run: () => showSession(item) },
  { label: '下载 JSON', run: () => void withLock(nameOf(item), () => runAction(() => downloadSessionLog(item.id, item.formatVersion, 'json'), { success: 'JSON 已下载，已写入操作记录。' })) },
  { label: '编辑备注与标签', run: () => editNote(item) },
  'divider' as const,
  { label: '删除', danger: true, run: () => void removeOne(item) },
]
const copyKey = (key: string) => read(() => copyText(key, '浏览器不允许复制，请打开会话详情复制。'), 'Key 已复制。')

// ── Filtered ZIP download ──────────────────────────────────────────────────
const exportScope = (scope: Record<string, string>) => {
  const names: Record<string, string> = { account: '账号', session: '会话', key: 'Key', organization: '组织', model: '模型', clientVersion: '版本', tag: '标签', from: '创建时间起（含）', to: '创建时间止（不含）', anonymous: '匿名' }
  return Object.entries(scope).map(([name, value]) => `${names[name] ?? name}：${['from', 'to'].includes(name) ? formatTime(Number(value)) : value}`).join(' · ') || '未筛选：全部会话日志'
}
async function recoverExports() {
  const turn = exportTurn
  const result = await request<{ items: SessionLogExport[] }>('/api/v1/session-logs/export')
  if (disposed || turn !== exportTurn) return
  exportJobs.value = result.items
  if (!exportJob.value || !result.items.some(job => job.id === exportJob.value!.id)) exportJob.value = result.items[0] ?? null
  clearTimeout(exportTimer)
  if (exportJob.value?.state === 'preparing') exportTimer = setTimeout(() => { void checkExport() }, 1500)
}
function selectExport(job: SessionLogExport) {
  exportTurn++
  clearTimeout(exportTimer)
  exportJob.value = job
  void checkExport()
}
async function checkExport() {
  if (!exportJob.value || disposed) return
  const id = exportJob.value.id, turn = exportTurn
  await withLock('export-status', () => runAction(async () => {
    const current = await request<SessionLogExport>(sessionExportPath(id))
    if (disposed || turn !== exportTurn || exportJob.value?.id !== id) return
    exportJob.value = current
    exportJobs.value = exportJobs.value.map(job => job.id === current.id ? current : job)
    if (current.state === 'preparing') exportTimer = setTimeout(() => { void checkExport() }, 1500)
    if (current.state === 'failed') notify(current.error || '导出生成失败，请刷新后重试。', 'error')
  }, { onError: (_message, error) => {
    if (error instanceof ApiError && error.status === 410) {
      exportJob.value = null
      void recoverExports().catch(() => {})
    }
  } }))
}
async function clearExport() {
  if (!exportJob.value) return
  const id = exportJob.value.id
  exportTurn++
  clearTimeout(exportTimer)
  await withLock('export-clear', () => runAction(async () => {
    await request(sessionExportPath(id), undefined, 'DELETE')
    exportJob.value = null
    await recoverExports()
  }))
}
async function exportZip() {
  if (exportReason.value || (exportJob.value && exportJob.value.state !== 'failed')) return notify(exportReason.value || '请先清除上次的导出任务。', 'error')
  const selection = exportSelection.value!
  await withLock('export', async () => {
    if (!(await confirmAction({
      title: selection.labels.length ? '下载筛选结果 ZIP？' : '下载全部会话日志 ZIP？', ok: '生成 ZIP', danger: false,
      text: `下载当前已生效筛选匹配的全部 ${selection.count} 个会话（包含所有页，不限于本页或勾选项），每个会话一个 JSON 文件。`,
      items: selection.labels.length ? selection.labels : ['未筛选：全部会话日志'],
      note: '使用列表已生效的条件，未应用的修改不包含在内。原文未脱敏，可能含文件内容、命令输出与密钥；每个会话均写操作记录。后台生成完整文件后提供下载；大范围会生成多个独立 ZIP，需下载全部卷。按压缩后 ZIP 大小分卷，每卷最多 500 MB，单个超大文件除外。',
    }))) return
    if (selection !== exportSelection.value || exportReason.value) return notify('筛选或列表已变化，请重新核对后下载。', 'error')
    await runAction(async () => {
      exportJob.value = await downloadSessionLogZip(selection.filters, selection.count)
      exportTurn++
      exportJobs.value = [exportJob.value, ...exportJobs.value.filter(job => job.id !== exportJob.value!.id && job.state !== 'failed' && (job.expiresAt === null || job.expiresAt > Date.now()))]
      await checkExport()
    }, {
      onError: (_message, error) => {
        // A changed count must be shown and confirmed again, never retried automatically.
        if (error instanceof ApiError && error.status === 409) void loadList().catch(() => {})
      },
    })
  })
}

// ── Deletion ───────────────────────────────────────────────────────────────
// Every deletion asks first: what goes, how many, and that it cannot be undone.
const confirmDelete = (text: string, sessions: SessionSummary[] = []) =>
  confirmAction({ title: '删除会话日志？', text, ok: '确认删除', items: sessions.map((item) => `${titleOf(item)} · ${item.id}`), note: '删除后原文与索引一起移除，不可恢复。' })
async function removeOne(item: SessionSummary) {
  if (!(await confirmDelete(`删除这个会话的全部日志（${item.eventCount} 条事件）？`, [item]))) return
  await withLock(nameOf(item), () =>
    runAction(async () => {
      await request(sessionPath(item.id, item.formatVersion), undefined, 'DELETE')
      await loadList()
    }, { success: '会话日志已删除。' }))
}
async function removeSelected() {
  const sessions = [...selected.values()]
  if (!sessions.length) return
  if (!(await confirmDelete(`删除勾选的 ${sessions.length} 个会话的全部日志？`, sessions))) return
  await withLock('bulk', () =>
    runAction(async () => {
      const result = await request<{ count: number; missing?: number }>('/api/v1/session-logs', { sessions: sessions.map(({ id, formatVersion }) => ({ id, formatVersion })) }, 'DELETE')
      await loadList()
      notify(`已删除 ${result.count} 个会话${result.missing ? `（${result.missing} 个已不存在）` : ''}。`)
    }))
}
// A date range deletes every account's sessions in it, so it needs both dates of a custom range and
// is refused while any other filter is applied: what the list shows and what would be deleted must
// be the same set.
async function removeRange() {
  const { from, to, ...others } = filters
  if (!from || !to || form.time !== 'custom') return notify('请先在「时间」选「自定义」，在「更多筛选」填好起止日期并应用筛选。', 'error')
  if (Object.values(others).some(Boolean)) return notify('按日期删除会删掉该时段内所有账号的会话：请先清空其他筛选条件，或勾选后用「删除所选」。', 'error')
  const span = `${new Date(Number(from)).toLocaleDateString('zh-CN')} 至 ${new Date(Number(to) - 1).toLocaleDateString('zh-CN')}`
  if (!(await confirmDelete(`删除创建于 ${span} 的全部 ${total.value} 个会话日志？`, total.value <= items.value.length ? items.value : []))) return
  await withLock('range', () =>
    runAction(async () => {
      const result = await request<{ count: number }>('/api/v1/session-logs', { from: Number(from), to: Number(to) }, 'DELETE')
      await loadList()
      notify(`已按日期删除 ${result.count} 个会话。`)
    }))
}

// ── Note and tags ──────────────────────────────────────────────────────────
const note = reactive({ open: false, item: null as SessionSummary | null, text: '', tags: '', pending: false, error: '', baseline: '' })
const splitTags = (text: string) => [...new Set(text.split(/[,，\n]/u).map((tag) => tag.trim()).filter(Boolean))]
const noteDraft = () => JSON.stringify([note.text.trim(), splitTags(note.tags)])
const noteDirty = computed(() => note.open && noteDraft() !== note.baseline)
// The market's rule for tags (services/session-logs.js): at most 10, each 1-32 characters.
const tagsError = (text: string) => {
  const tags = splitTags(text)
  if (tags.length > 10) return '标签最多 10 个'
  return tags.some((tag) => [...tag].length > 32) ? '每个标签不超过 32 个字' : ''
}
function editNote(item: SessionSummary) {
  Object.assign(note, { open: true, item, text: item.note ?? '', tags: item.tags.join(', '), pending: false, error: '' })
  note.baseline = noteDraft()
}
async function saveNote() {
  const item = note.item
  if (!item) return
  const tags = splitTags(note.tags)
  note.pending = true
  note.error = ''
  const ok = await runAction(async () => {
    await request(sessionPath(item.id, item.formatVersion), { note: note.text.trim(), tags }, 'PATCH')
    note.open = false
    await loadList()
  }, { success: '备注已保存。', onError: (message) => (note.error = message) })
  note.pending = false
  if (ok) note.item = null
}

// ── Retention setting ──────────────────────────────────────────────────────
const retentionDays = ref<number | null>(null)
const retentionKnown = ref(false)
const settings = reactive({ open: false, value: '' as string | number, pending: false, error: '', baseline: '' })
const settingsDirty = computed(() => settings.open && String(settings.value ?? '').trim() !== settings.baseline)
const retentionError = (value: string) => (/^[0-9]+$/u.test(value) && Number(value) >= 1 && Number(value) <= 36500 ? '' : '保留天数须为 1-36500 的整数，留空为永久')
const settingsLabel = computed(() => (retentionKnown.value ? `设置 · 保留天数：${retentionDays.value ? `${retentionDays.value} 天` : '永久'}` : '设置'))
function openSettings() {
  Object.assign(settings, { open: true, value: retentionDays.value === null ? '' : String(retentionDays.value), pending: false, error: '' })
  settings.baseline = String(settings.value)
}
async function saveSettings() {
  const value = String(settings.value ?? '').trim()
  // A shorter retention deletes what is past it within the hour: asked first.
  if (value && (retentionDays.value === null || Number(value) < retentionDays.value) && !(await confirmAction({
    title: `保留期改为 ${value} 天？`, ok: '确认修改',
    text: `保存后一小时内会删除最近上传早于 ${value} 天的会话日志，删除后不可恢复。`,
  }))) return
  settings.pending = true
  settings.error = ''
  await runAction(async () => {
    const saved = await request<{ retentionDays?: number | null }>('/api/v1/session-logs/settings', { retentionDays: value ? Number(value) : null })
    retentionDays.value = saved.retentionDays ?? null
    retentionKnown.value = true
    settings.open = false
  }, { success: value ? `保留期已设为 ${value} 天。` : '已改为永久保留。', onError: (message) => (settings.error = message) })
  settings.pending = false
}

// ── Detail ─────────────────────────────────────────────────────────────────
const detail = ref<InstanceType<typeof SessionLogDetail>>()
const detailShown = ref(false)
const list = ref<{ host?: HTMLDivElement }>()
const table = { get value() { return list.value?.host } }
/** The table's own sideways-scrolling box (inside Element Plus's table). */
const scroller = () => table.value?.querySelector<HTMLElement>('.el-table__body-wrapper .el-scrollbar__wrap') ?? null
let detailTurn = 0
// Where the list was scrolled when a session was opened from it.
let returnTo: { y: number; x: number } | null = null

const showSession = (item: SessionSummary) => void read(() => openSession(item.id, item.formatVersion, { push: true }))
/**
 * Opens a session: loaded first (only the latest asked for counts), then shown, and when opened
 * from the page its own history entry is added, so the back button returns. The entry counts the
 * sessions opened in a row (a parent, then a child), so 「← 会话日志」 goes back past all of them.
 */
async function openSession(id: string, formatVersion: number, { push }: { push: boolean }) {
  const turn = ++detailTurn
  const fromList = !detailShown.value
  const scroll = { y: window.scrollY, x: scroller()?.scrollLeft ?? 0 }
  if (!(await detail.value!.open(id, formatVersion, () => turn === detailTurn))) return
  if (fromList) returnTo = scroll
  shell.lastRefresh = Date.now()
  const path = '/' + sessionRoute(id, formatVersion)
  detailShown.value = true
  if (push && route.path !== path) {
    const depth = ((history.state as { sessionLogDepth?: number } | null)?.sessionLogDepth ?? 0) + 1
    await router.push({ path, state: { sessionLogDepth: depth } })
  }
  await nextTick()
  window.scrollTo(0, 0)
}
// The list exactly as it was left; it is not asked for again.
async function back() {
  detailTurn++
  detail.value?.close()
  detailShown.value = false
  if (returnTo) {
    const target = returnTo
    await nextTick()
    window.scrollTo(0, target.y)
    const box = scroller()
    if (box) box.scrollLeft = target.x
  }
}
// 「← 会话日志」 and Esc: through history when the sessions were opened here, so the back button stays
// in step; a session opened from a link has no list behind it, so the list is loaded.
function leaveDetail() {
  const depth = (history.state as { sessionLogDepth?: number } | null)?.sessionLogDepth ?? 0
  if (depth > 0) return router.go(-depth)
  void router.replace('/session-logs')
}
/** A dialog or a menu is open: Esc is theirs. */
function overlayOpen() {
  const shown = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)].some((el) => el.style.display !== 'none' && el.getAttribute('aria-hidden') !== 'true')
  return shown('.el-overlay') || shown('.el-dropdown__popper')
}
function onKey(event: KeyboardEvent) {
  if (event.key !== 'Escape' || event.defaultPrevented || !detailShown.value) return
  const target = event.target as HTMLElement | null
  if (overlayOpen() || target?.closest?.('input, textarea, select, [contenteditable="true"]')) return
  leaveDetail()
}

// The address decides: a session's address opens it (a link works on its own); a malformed one
// falls back to the list; coming back from a session shows the list as it was left.
async function follow() {
  const target = parseSessionRoute('#' + route.path.slice(1))
  if (target) {
    if (!detail.value?.shows(target.id, target.formatVersion))
      await read(async () => {
        try {
          await openSession(target.id, target.formatVersion, { push: false })
        } catch (error) {
          await router.replace('/session-logs')
          throw error
        }
      })
    return
  }
  if (route.path !== '/session-logs') return router.replace('/session-logs')
  if (detailShown.value) await back()
  if (!listLoaded.value) await read(refresh)
}
watch(() => route.path, () => route.meta.view === 'session-logs' && follow())

// The retention setting and the list, as the page is opened.
async function refresh() {
  const saved = await request<{ retentionDays?: number | null }>('/api/v1/session-logs/settings')
  retentionDays.value = saved.retentionDays ?? null
  retentionKnown.value = true
  await loadList()
}
useRefresh(refresh)
onMounted(() => {
  document.addEventListener('keydown', onKey)
  void follow()
  void read(recoverExports)
})
onBeforeUnmount(() => {
  document.removeEventListener('keydown', onKey)
  disposed = true
  clearTimeout(exportTimer)
})

const accountTitle = (id?: string | null) => (accountOf(id) ? '客户端上报的账号 ID，未核验；名称按此 ID 查得' : undefined)
</script>

<template>
  <PageHeader :title="view.title" :description="view.description">
    <template #badge>
      <span
        class="badge bg-orange-lt cursor-help"
        tabindex="0"
        title="日志不脱敏，含用户的文件内容与密钥：只有平台管理员能看，每次打开会话详情、每次下载都会写一条操作记录。上报账号和组织是客户端自己报的，未核验。"
      >未脱敏 · 仅平台管理员</span>
    </template>
    <template #actions>
      <ElButton class="log-settings" @click="openSettings">{{ settingsLabel }}</ElButton>
    </template>
  </PageHeader>
  <div class="page-body">
    <div class="container-fluid">
      <section aria-label="会话日志">
        <div v-show="!detailShown">
          <ListCard
            ref="list"
            class="log-list"
            :rows="items"
            :row-key="nameOf"
            :loading="listLoading"
            :ready="listLoaded"
            :empty-title="emptyTitle"
            row-link
            :row-class="(row: SessionSummary) => (selected.has(nameOf(row)) ? 'is-selected' : '')"
            :server="{ page, pageSize, total }"
            :page-sizes="[10, 20, 50, 100]"
            unit="个会话"
            pager-label="会话列表分页"
            @row-click="rowClick"
            @go="goTo"
            @size="setPageSize"
          >
            <template #toolbar>
            <form class="card-body py-3 log-filters" novalidate @submit.prevent="apply">
              <div class="d-flex flex-wrap align-items-center gap-2">
                <ElInput
                  v-model="form.search"
                  class="flex-grow-1 log-search"
                  type="search"
                  clearable
                  maxlength="300"
                  placeholder="搜索账号 ID、会话 ID（session-…）、Key（sk-… 或开头）"
                  aria-label="按账号 ID、会话 ID 或 Key 搜索"
                  @clear="onSearch"
                >
                  <template #prefix><svg class="icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 10a7 7 0 1 0 14 0a7 7 0 1 0 -14 0" /><path d="M21 21l-6 -6" /></svg></template>
                </ElInput>
                <RemoteSelect v-model="form.organization" class="log-filter-select" label="按上报账号当前所属组织筛选" placeholder="全部组织" title="按上报账号当前所属组织筛选（未核验）"
                  :search="searchOrganizations" :selected="organization" empty="暂无组织" @change="(item) => { organization = item; apply() }" />
                <RemoteSelect v-model="form.model" class="log-filter-select" label="按模型筛选" placeholder="全部模型" title="按模型筛选：可从列表选，也可输入完整模型名"
                  :search="searchSessionModels" :selected="form.model ? { id: form.model, label: form.model } : null" allow-create empty="还没有会话用过模型" @change="apply" />
                <ElSelect v-model="form.time" class="log-filter-select" aria-label="按会话创建时间筛选" placeholder="全部时间" @change="onTime">
                  <ElOption value="" label="全部时间" />
                  <ElOption value="24h" label="近 24 小时" />
                  <ElOption value="7d" label="近 7 天" />
                  <ElOption value="30d" label="近 30 天" />
                  <ElOption value="custom" label="自定义" />
                </ElSelect>
                <ElButton :type="moreOpen ? 'primary' : 'default'" :plain="moreOpen" :aria-expanded="moreOpen ? 'true' : 'false'" aria-controls="session-log-more-filters" @click="moreOpen = !moreOpen">更多筛选</ElButton>
                <ElButton text @click="reset">重置</ElButton>
                <button type="submit" class="visually-hidden" tabindex="-1">筛选</button>
              </div>
              <div v-show="moreOpen" id="session-log-more-filters" class="row g-2 mt-1">
                <div class="col-12 col-sm-6 col-xl-3"><ElInput v-model="form.version" type="search" placeholder="客户端版本，如 0.7.19" aria-label="按客户端版本筛选" /></div>
                <div class="col-12 col-sm-6 col-xl-3">
                  <RemoteSelect v-model="form.tag" label="按标签筛选" placeholder="标签" :search="searchSessionTags" :selected="form.tag ? { id: form.tag, label: form.tag } : null" allow-create
                    empty="还没有给会话加过标签" @change="apply" />
                </div>
                <div class="col-12 col-sm-6 col-xl-3">
                  <ElDatePicker v-model="form.from" class="log-date" type="date" value-format="YYYY-MM-DD" placeholder="创建于（起，含）" aria-label="会话创建时间起（含）" @change="onDate" />
                </div>
                <div class="col-12 col-sm-6 col-xl-3">
                  <ElDatePicker v-model="form.to" class="log-date" type="date" value-format="YYYY-MM-DD" placeholder="至（止，含）" aria-label="会话创建时间止（含）" @change="onDate" />
                </div>
              </div>
              <div v-if="chips.length" class="tags-list align-items-center mt-2">
                <span class="text-secondary small">已筛选：</span>
                <span v-for="chip in chips" :key="chip.label" class="tag">
                  <span>{{ chip.label }}</span><button type="button" class="btn-close" :aria-label="`去掉筛选 ${chip.label}`" @click="dropChip(chip)"></button>
                </span>
              </div>
            </form>
            <div class="card-body border-top border-bottom py-2 d-flex flex-wrap align-items-center gap-2">
              <div class="me-auto" aria-live="polite">
                <span class="fw-medium log-summary">{{ listLoaded ? summary : '' }}</span>
                <span class="text-secondary small ms-2">大小为压缩后实际写入的大小</span>
                <span v-if="listLoaded && !keyDisplayReady" class="text-warning small ms-2">未配置 Key 加密（服务端缺 MARKET_KEY_ENCRYPTION_SECRET），只能看到 Key 指纹</span>
              </div>
              <span class="d-flex flex-wrap align-items-center gap-2">
                <span v-if="exportReason" class="text-secondary small">{{ exportReason }}</span>
                <ElButton type="primary" class="log-export" :loading="rowBusy.has('export')" :disabled="!!exportReason || (!!exportJob && exportJob.state !== 'failed')" :title="exportReason || '下载当前列表条件的所有页，每个会话一个 JSON'" @click="exportZip">{{ chips.length ? '下载筛选结果 ZIP' : '下载全部日志 ZIP' }}</ElButton>
                <template v-if="selected.size">
                  <span class="text-secondary">已选 {{ selected.size }} 个</span>
                  <ElButton type="danger" plain size="small" :loading="rowBusy.has('bulk')" @click="removeSelected">删除所选</ElButton>
                </template>
                <RowActions name="会话日志" compact :busy="rowBusy.has('range')" :more="[{ label: '按日期删除…', danger: true, run: () => void removeRange() }]" />
              </span>
            </div>
            <div v-if="unappliedFilters" class="card-body py-2 text-warning">筛选有未应用的修改；列表和下载仍使用已生效的条件，按回车可应用修改。</div>
            <div class="card-body py-2">
              <ElButton class="log-export-recover" @click="() => read(recoverExports)">找回我的导出任务</ElButton>
              <ElButton v-for="job in exportJobs.filter(item => item.id !== exportJob?.id)" :key="job.id" @click="selectExport(job)">查看任务：{{ exportScope(job.scope) }}</ElButton>
            </div>
            <div v-if="exportJob" class="card-body border-bottom py-3" aria-label="ZIP 导出任务" aria-live="polite">
              <p class="fw-medium">本任务原始范围：{{ exportScope(exportJob.scope) }}（{{ exportJob.total }} 个会话；不随当前筛选变化）</p>
              <p v-if="exportJob.state === 'preparing'">正在生成完整 ZIP：{{ exportJob.completed }} / {{ exportJob.total }} 个会话。生成完成后保留 1 小时，生成时间不计入下载有效期。可继续查看列表；网络错误后可刷新任务状态，无需重新生成。</p>
              <p v-else-if="exportJob.state === 'failed'" role="alert">{{ exportJob.error }}</p>
              <template v-else>
                <p>已生成 {{ exportJob.total }} 个会话，共 {{ exportJob.parts.length }} 卷。每卷是独立 ZIP，请下载全部卷；浏览器完成下载后才算成功，中断可重试同一链接。有效至 {{ time(exportJob.expiresAt) }}。</p>
                <p class="text-secondary">按压缩后 ZIP 大小分卷，每卷最多 500 MB，单个超大文件除外。</p>
                <div v-for="part in exportJob.parts" :key="part.number" class="mb-2">
                  <a class="btn btn-primary" :href="sessionExportPath(exportJob.id) + '/' + part.number" :download="part.filename">{{ exportJob.parts.length === 1 ? '下载 ZIP' : `下载第 ${part.number} 卷` }}（{{ part.count }} 个会话 · {{ sizeText(part.bytes) }}）</a>
                  <small class="d-block text-secondary text-break">SHA-256：{{ part.sha256 }}</small>
                  <small v-if="part.oversized" class="d-block text-warning">单个会话连同 ZIP 开销超过 500 MB，已单独成卷；请完整下载该卷。</small>
                </div>
              </template>
              <ElButton :loading="rowBusy.has('export-status')" @click="checkExport">刷新导出状态</ElButton>
              <ElButton :loading="rowBusy.has('export-clear')" @click="clearExport">{{ exportJob.state === 'preparing' ? '取消生成' : '清除临时导出' }}</ElButton>
            </div>
            </template>
                <ElTableColumn width="48">
                  <template #header>
                    <ElCheckbox
                      :model-value="allChecked"
                      :indeterminate="someChecked"
                      :disabled="!items.length"
                      aria-label="全选本页"
                      title="勾选后可批量删除；翻页或改筛选会清空勾选"
                      @change="(on: string | number | boolean) => checkAll(!!on)"
                    />
                  </template>
                  <template #default="{ row }">
                    <ElCheckbox :model-value="selected.has(nameOf(row as SessionSummary))" :aria-label="`选择 ${titleOf(row as SessionSummary)}`" @change="(on: string | number | boolean) => check(row as SessionSummary, !!on)" />
                  </template>
                </ElTableColumn>
                <ElTableColumn label="会话" min-width="200" class-name="log-session">
                  <template #default="{ row }">
                    <button type="button" class="btn btn-link p-0 text-reset fw-medium text-start text-break log-open" @click="showSession(row as SessionSummary)">{{ titleOf(row as SessionSummary) }}</button>
                    <div class="text-secondary small">{{ clientMeta(row as SessionSummary) }}</div>
                  </template>
                </ElTableColumn>
                <ElTableColumn min-width="120">
                  <template #header><span title="客户端上报的账号，未核验；名称按此 ID 查得">账号</span></template>
                  <template #default="{ row }">
                    <div :title="accountTitle(row.accountId)">
                      <span v-if="!row.accountId" class="text-secondary">—</span>
                      <template v-else>
                        <div class="text-break">{{ accountOf(row.accountId)?.name ?? row.accountId }}</div>
                        <div class="text-secondary small">{{ accountOf(row.accountId) ? `ID ${row.accountId}` : '' }}</div>
                      </template>
                    </div>
                  </template>
                </ElTableColumn>
                <ElTableColumn min-width="120">
                  <template #header><span title="按上报账号查到的当前归属，不一定是上传时的，未核验">组织</span></template>
                  <template #default="{ row }">
                    <span
                      :class="['text-break', !accountOf(row.accountId)?.organization && 'text-secondary']"
                      :title="organizationText(accountOf(row.accountId)) ? '按上报账号查到的当前归属，不一定是上传时的，未核验' : undefined"
                    >{{ organizationText(accountOf(row.accountId)) ?? '—' }}</span>
                  </template>
                </ElTableColumn>
                <ElTableColumn label="Key" min-width="130">
                  <template #default="{ row }">
                    <span class="text-nowrap" :title="row.keyLabel && row.key ? maskKey(row.key) : undefined">
                      <span v-if="!row.keyFingerprint" class="text-secondary">匿名</span>
                      <template v-else>
                        <span v-if="row.keyLabel" class="badge bg-secondary-lt">{{ row.keyLabel }}</span>
                        <code v-else-if="row.key">{{ maskKey(row.key) }}</code>
                        <code v-else class="text-secondary">指纹 {{ row.keyFingerprint.slice(0, 8) }}</code>
                        <button v-if="row.key" type="button" class="btn btn-link btn-sm p-0 ms-2" @click="copyKey(row.key)">复制</button>
                      </template>
                    </span>
                  </template>
                </ElTableColumn>
                <ElTableColumn label="模型" min-width="150">
                  <template #default="{ row }">
                    <span class="text-nowrap" :title="row.models.length > 1 ? row.models.join('、') : undefined">
                      <span v-if="!row.models.length" class="text-secondary">—</span>
                      <template v-else>
                        <span>{{ row.models[0] }}</span><span v-if="row.models.length > 1" class="badge bg-secondary-lt ms-1">+{{ row.models.length - 1 }}</span>
                      </template>
                    </span>
                  </template>
                </ElTableColumn>
                <ElTableColumn label="Token" align="right" min-width="100">
                  <template #default="{ row }"><span class="text-nowrap">{{ tokenText(row.tokens.total) }}</span></template>
                </ElTableColumn>
                <ElTableColumn label="事件 · 大小" align="right" min-width="110">
                  <template #default="{ row }">
                    <div class="text-nowrap">{{ row.eventCount }} 条 · {{ sizeText(row.storedBytes) }}</div>
                    <div v-if="row.missingEvents" class="text-warning small">缺 {{ row.missingEvents }} 条</div>
                  </template>
                </ElTableColumn>
                <ElTableColumn label="标签" min-width="120" class-name="log-annotation">
                  <template #default="{ row }">
                    <div v-if="row.tags.length" class="badges-list"><span v-for="tag in row.tags" :key="tag" class="badge bg-secondary-lt">{{ tag }}</span></div>
                    <div v-if="row.note" class="text-secondary small text-truncate" :title="row.note">{{ row.note }}</div>
                    <span v-if="!row.tags.length && !row.note" class="text-secondary">—</span>
                  </template>
                </ElTableColumn>
                <ElTableColumn label="最近上传" min-width="120">
                  <template #default="{ row }">
                    <span class="text-nowrap" :title="`创建 ${time(row.createdAt ?? row.firstReceivedAt)} · 最近上传 ${time(row.lastReceivedAt)}`">{{ relativeTime(row.lastReceivedAt) }}</span>
                  </template>
                </ElTableColumn>
                <ElTableColumn label="操作" align="right" width="72">
                  <template #default="{ row }"><RowActions :name="titleOf(row as SessionSummary)" compact :busy="rowBusy.has(nameOf(row as SessionSummary))" :more="rowMenu(row as SessionSummary)" /></template>
                </ElTableColumn>
          </ListCard>
        </div>
        <SessionLogDetail v-show="detailShown" ref="detail" :open-session="(id, formatVersion) => openSession(id, formatVersion, { push: true })" @back="leaveDetail" />
      </section>
    </div>
  </div>

  <FormDialog :open="note.open" id="session-log-note" title="备注与标签" :subtitle="note.item ? `${titleOf(note.item)} · ${note.item.id}` : ''" close-label="关闭备注编辑" :pending="note.pending" :error="note.error"
    :dirty="noteDirty" @submit="saveNote" @close="note.open = false">
    <FormField label="备注" for="session-log-note-text" :value="note.text" :max="2000">
      <ElInput id="session-log-note-text" v-model="note.text" type="textarea" :rows="4" maxlength="2000" show-word-limit placeholder="只给后台看，不会改动日志内容" />
    </FormField>
    <FormField label="标签" for="session-log-note-tags" :value="note.tags" :check="tagsError" hint="用逗号分隔；最多 10 个标签，每个不超过 32 字。">
      <ElInput id="session-log-note-tags" v-model="note.tags" maxlength="400" placeholder="例如：卡顿, 待跟进" />
    </FormField>
  </FormDialog>

  <FormDialog :open="settings.open" id="session-log-settings" title="会话日志设置" size="sm" close-label="关闭会话日志设置" :pending="settings.pending" :error="settings.error"
    :dirty="settingsDirty" @submit="saveSettings" @close="settings.open = false">
    <FormField label="保留天数" for="session-log-retention" :value="settings.value" :check="retentionError" hint="留空为永久保留；设置后每小时清理一次最近上传早于该天数的会话，删除后不可恢复。">
      <ElInput id="session-log-retention" v-model="settings.value" inputmode="numeric" maxlength="5" placeholder="永久" />
    </FormField>
  </FormDialog>
</template>
