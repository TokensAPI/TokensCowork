<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, reactive, ref, shallowRef, watch } from 'vue'
import FoldText from '@/modules/app/components/sessionLogs/FoldText.vue'
import LogTurn from '@/modules/app/components/sessionLogs/LogTurn.vue'
import KeyLines from '@/modules/app/components/sessionLogs/KeyLines.vue'
import { ElButton, ElDialog } from '@/core/ui'
import DataPager from '@/components/DataPager.vue'
import { groupConversation, type TurnGroup } from '@/modules/app/components/sessionLogs/replay'
import { request } from '@/core/api'
import { runAction } from '@/core/feedback'
import { formatTime } from '@/core/shell'
import { platformName } from '@/lib/session-log-format.js'
import {
  accountOf, copyText, downloadSessionLog, lookupNames, organizationText, readSessionLogRaw, sessionPath,
  type SessionEvent, type SessionKey, type SessionList, type SessionPage, type SessionSummary,
} from '@/modules/app/sessionLogs'

/**
 * One session's detail: an overview, then two tabs --
 * 「对话」 (each turn: what the user typed, a fold with everything in between, the final answer), one
 * page of events at a time (200 / 500 / 1000 per page, with first / last / jump-to), and 「原始 JSON」
 * (the whole session in the upload format as the server's download gives it, shown a piece at a time,
 * with downloads and copy). A page is read when it is shown and kept: opening a session reads its
 * first page only (after=-1, the one read the server records as 「查看会话日志」), and coming back to
 * a page never asks again. A page is a run of event numbers (seq), which the client uploads from 0
 * without gaps; a gap only makes a page shorter. Every byte is user content and is only ever placed as text; final answers go through the
 * docs center's Markdown renderer, which builds elements and text nodes only.
 *
 * The page opens a session with open() (only the latest call counts) and the parent / child buttons
 * go through `openSession`, so each opened session has its own address and 「返回」 comes back.
 */
const props = defineProps<{ openSession: (id: string, formatVersion: number) => Promise<void> }>()
const emit = defineEmits<{ back: [] }>()

/** Events per page, as offered; the first is the default. */
const PAGE_SIZES = [200, 500, 1000]
const RAW_CHUNK = 256 * 1024
const DIALOG_LIMIT = 2 * 1024 * 1024
const time = (value?: number | null) => (value ? formatTime(value) : '—')
const number = (value?: number) => Number(value || 0).toLocaleString('zh-CN')
const size = (length: number) => (length >= 1024 * 1024 ? `${(length / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(length / 1024))} KB`)

const current = shallowRef<(SessionSummary & { keys: SessionKey[] }) | null>(null)
const header = shallowRef<unknown>(null)
// Every event read so far, by seq, and the runs of seq known to be read through (a run ends where the
// server said there is no more, or where the read stopped).
let known = new Map<number, SessionEvent>()
let covered: [number, number][] = []
const page = ref(1)
const pageSize = ref(PAGE_SIZES[0]!)
const pageEvents = shallowRef<SessionEvent[]>([])
const pageLoading = ref(false)
const pageError = ref('')
// The overview (settings, system prompts, sub-agent) is read from the first page, where a session states them.
const firstEvents = shallowRef<SessionEvent[]>([])
const events = pageEvents
const progress = ref('')
const showInternal = ref(false)
const tab = ref<'conversation' | 'raw'>('conversation')
// Which turns' process folds are open ('opening@<first seq>' for before a page's first turn); kept across re-renders
// and cleared when another session opens.
const openTurns = reactive(new Set<string>())
const pending = reactive({ parent: false, child: false, json: false, jsonl: false })

const grouped = computed(() => groupConversation(events.value))
const overview = computed(() => groupConversation(firstEvents.value).overview)
const groups = computed<TurnGroup[]>(() => [grouped.value.opening, ...grouped.value.turns])
// What comes before the first turn start is the session's opening on page 1 and the tail of the
// previous page's turn on any later page, so its fold is kept per page.
const turnKey = (group: TurnGroup) => (group.turn !== null ? String(group.turn) : `opening@${(page.value - 1) * pageSize.value}`)
// Pages are runs of seq, so the pager spans every seq up to the last one (the stored events plus the
// gaps the server counted), or the last events would sit past its last page; it still says how many
// events there are.
const seqTotal = computed(() => (current.value ? current.value.eventCount + (current.value.missingEvents ?? 0) : 0))
const shownGroups = computed(() =>
  groups.value.filter((group) => group.turn !== null || group.items.some((item) => item.kind === 'user' || showInternal.value || item.kind !== 'internal')),
)
const loaded = computed(() => {
  if (progress.value) return progress.value
  if (!current.value) return ''
  const hidden = groups.value.reduce((sum, group) => sum + group.items.filter((item) => item.kind === 'internal').length, 0)
  const first = events.value[0]?.seq
  const last = events.value.at(-1)?.seq
  const range = first === undefined ? '本页没有事件' : `第 ${number(first + 1)}-${number((last ?? first) + 1)} 条`
  return `${range} · 共 ${number(current.value.eventCount)} 条 · 本页 ${grouped.value.turns.length} 轮${showInternal.value ? '' : ` · 已隐藏 ${number(hidden)} 条内部事件`}${
    current.value.missingEvents ? ` · 缺 ${current.value.missingEvents} 条` : ''}`
})
function setAllFolds(open: boolean) {
  openTurns.clear()
  if (open) for (const group of groups.value) if (group.items.some((item) => item.kind !== 'user')) openTurns.add(turnKey(group))
}
function toggleTurn(group: TurnGroup, open: boolean) {
  if (open) openTurns.add(turnKey(group))
  else openTurns.delete(turnKey(group))
}

// ── Overview ───────────────────────────────────────────────────────────────
const SETTINGS: Record<string, string> = { 'permission/preset': '权限预设', 'sandbox/mode': '沙箱', 'approval/policy': '审批策略' }
const account = computed(() => {
  const id = current.value?.accountId
  if (!id) return { account: '—', organization: '—' }
  const user = accountOf(id)
  if (!user) return { account: `${id}（客户端上报，未核验）`, organization: '—' }
  const org = organizationText(user)
  return { account: `${id} · ${user.name}（客户端上报，未核验；名称按此 ID 查得）`, organization: org ? `${org}（按上报账号查到的当前归属，未核验）` : '—' }
})
const clientText = (client: SessionSummary['client']) => [client.product, client.version, platformName(client.platform)].filter(Boolean).join(' ') || '—'
const chips = computed(() => {
  const list = Object.entries(SETTINGS).filter(([type]) => overview.value.settings[type]).map(([type, label]) => `${label} ${overview.value.settings[type]}`)
  const d = overview.value.descriptor
  if (d) list.push(`子代理 ${[d.label, d.mode, [d.agentProvider, d.agentModel].filter(Boolean).join(' / ')].filter(Boolean).join(' · ')}`)
  return list
})
const tokens = computed(() => {
  const t = current.value?.tokens
  return t?.total ? `${number(t.total)}（输入 ${number(t.input)} · 输出 ${number(t.output)}）` : '—'
})

// ── Raw JSON ───────────────────────────────────────────────────────────────
// The server's own download of the whole session (GET …/raw, recorded as a download), read when the
// tab is first shown and kept for this session; shown a piece at a time, so tens of megabytes never
// land in the page at once. Copying copies that same text.
const rawBox = ref<HTMLPreElement>()
const sentinel = ref<HTMLDivElement>()
let raw: string | null = null
const rawShown = ref(0)
const rawLength = ref(0)
const rawState = reactive({ loading: false, error: '' })
let observer: IntersectionObserver | null = null
let rawSerial = 0
// The read in flight, shared: 「复制」 pressed while the tab is still reading (or the other way round)
// waits for the same answer instead of reading -- and recording a download -- a second time.
let rawRead: Promise<string> | null = null
function rawText(): Promise<string> {
  if (raw !== null) return Promise.resolve(raw)
  if (rawRead) return rawRead
  const session = current.value!
  const serial = ++rawSerial
  rawState.loading = true
  rawState.error = ''
  const read: Promise<string> = readSessionLogRaw(session.id, session.formatVersion)
    .then((text) => {
      if (serial === rawSerial && current.value === session) {
        raw = text
        rawLength.value = text.length
      }
      return text
    }, (error: unknown) => {
      if (serial === rawSerial) rawState.error = error instanceof Error ? error.message : String(error)
      throw error
    })
    .finally(() => {
      if (serial === rawSerial) rawState.loading = false
      if (rawRead === read) rawRead = null
    })
  rawRead = read
  return read
}
const rawSize = computed(() => {
  if (rawState.loading) return '正在读取整个会话…'
  if (!rawShown.value) return ''
  const done = rawShown.value >= rawLength.value
  return `${number(current.value?.eventCount)} 条事件 · ${size(rawLength.value)}${done ? '' : ` · 已显示 ${size(rawShown.value)}，向下滚动继续`}`
})
function showMoreRaw() {
  const text = raw
  if (text === null || rawShown.value >= text.length || !rawBox.value) return
  let end = Math.min(text.length, rawShown.value + RAW_CHUNK)
  // End a piece at a line break; a single huge line (a long string value) is cut where it is.
  if (end < text.length) {
    const cut = text.indexOf('\n', end)
    if (cut !== -1 && cut - end < RAW_CHUNK) end = cut + 1
  }
  rawBox.value.append(document.createTextNode(text.slice(rawShown.value, end)))
  rawShown.value = end
}
// The session whose raw view is being rendered; opening another session clears it, so that
// session's 原始 JSON starts its own read instead of waiting on the previous one.
let renderingFor: typeof current.value = null
async function renderRaw() {
  const session = current.value
  if (!session || rawShown.value || renderingFor === session) return
  renderingFor = session
  try {
    await rawText()
    if (current.value === session && tab.value === 'raw' && !rawShown.value) await nextTick()
  } catch {
    return
  } finally {
    if (renderingFor === session) renderingFor = null
  }
  // Another session opened while this one was reading: render that one instead.
  if (current.value !== session) {
    if (tab.value === 'raw') void renderRaw()
    return
  }
  if (tab.value !== 'raw' || rawShown.value) return
  rawBox.value?.replaceChildren()
  showMoreRaw()
  observer?.disconnect()
  if ('IntersectionObserver' in window && sentinel.value) {
    observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting) && tab.value === 'raw') showMoreRaw()
    }, { rootMargin: '600px' })
    observer.observe(sentinel.value)
  }
}
watch(tab, (name) => name === 'raw' && renderRaw())

async function download(format: 'json' | 'jsonl') {
  if (!current.value || pending[format]) return
  pending[format] = true
  await runAction(() => downloadSessionLog(current.value!.id, current.value!.formatVersion, format), { success: `${format.toUpperCase()} 已下载，已写入操作记录。` })
  pending[format] = false
}
const copyAll = () => runAction(async () => {
  const session = current.value
  const text = await rawText()
  // Never copy one session's JSON while another one is on screen.
  if (current.value !== session) throw new Error('已切换到另一个会话，请重新点「复制」。')
  await copyText(text, '浏览器不允许复制，请改用下载。')
}, { success: '整个会话的 JSON 已复制。' })

// ── One event's JSON ───────────────────────────────────────────────────────
const json = reactive({ open: false, text: '', full: '' })
function showJson(value: unknown) {
  const full = JSON.stringify(value, null, 2) ?? ''
  json.full = full
  json.text = full.length > DIALOG_LIMIT ? full.slice(0, DIALOG_LIMIT) + `\n…（共 ${size(full.length)}，只显示前 ${size(DIALOG_LIMIT)}；完整内容请用「复制」或下载）` : full
  json.open = true
}
const copyJson = () => runAction(() => copyText(json.full, '浏览器不允许复制，请改用下载。'), { success: '已复制。' })

// ── Loading: one page at a time ────────────────────────────────────────────
const isCovered = (seq: number) => covered.some(([from, to]) => seq >= from && seq < to)
/**
 * Reads the events of seq [from, to) not read yet: from the first one missing, as far as `to`.
 * Only the opening read starts at the session's beginning (after=-1); every later one starts past a
 * seq, so it is never recorded as another view.
 */
async function readRange(id: string, formatVersion: number, from: number, to: number) {
  let start = from
  while (start < to && isCovered(start)) start++
  if (start >= to) return null
  const limit = Math.min(1000, to - start)
  const result = await request<SessionPage>(`${sessionPath(id, formatVersion)}?${new URLSearchParams({ after: String(start - 1), limit: String(limit) })}`)
  return { start, limit, result }
}
function remember(start: number, limit: number, result: SessionPage) {
  for (const event of result.events) known.set(event.seq, event)
  // Read through start + limit, or to the end; a gap in seq may have carried the read further.
  const reached = result.next === null ? Number.POSITIVE_INFINITY : Math.max(start + limit, result.next + 1)
  covered.push([start, reached])
}
const pageEventsOf = (from: number, to: number) => [...known.values()].filter((event) => event.seq >= from && event.seq < to).sort((a, b) => a.seq - b.seq)

let pageSerial = 0
/** Shows one page, reading what it lacks; a later page asked for meanwhile wins. */
async function showPage(target: number, sizeOfPage = pageSize.value) {
  const session = current.value
  if (!session) return
  const serial = ++pageSerial
  const from = (target - 1) * sizeOfPage
  const to = from + sizeOfPage
  pageLoading.value = true
  pageError.value = ''
  try {
    for (;;) {
      const read = await readRange(session.id, session.formatVersion, from, to)
      if (serial !== pageSerial || current.value !== session) return
      if (!read) break
      remember(read.start, read.limit, read.result)
    }
    page.value = target
    pageSize.value = sizeOfPage
    pageEvents.value = pageEventsOf(from, to)
    if (typeof window.scrollTo === 'function') window.scrollTo(0, 0)
  } catch (error) {
    if (serial === pageSerial) pageError.value = error instanceof Error ? error.message : String(error)
  } finally {
    if (serial === pageSerial) pageLoading.value = false
  }
}
const goPage = (target: number) => void showPage(target)
// A new page size keeps the first event on screen in view.
const setPageSize = (next: number) => void showPage(Math.floor(((page.value - 1) * pageSize.value) / next) + 1, next)

/** Opens a session at its first page; resolves false when a later call won meanwhile (its answer is dropped). */
async function open(id: string, formatVersion: number, isCurrent: () => boolean = () => true) {
  const limit = pageSize.value
  progress.value = '读取中…'
  let result: SessionPage
  try {
    result = await request<SessionPage>(`${sessionPath(id, formatVersion)}?${new URLSearchParams({ after: '-1', limit: String(limit) })}`)
  } finally {
    if (isCurrent()) progress.value = ''
  }
  if (!isCurrent()) return false
  observer?.disconnect()
  pageSerial++
  rawSerial++
  rawRead = null
  known = new Map()
  covered = []
  remember(0, limit, result)
  current.value = { ...result.session, keys: result.keys }
  header.value = result.header ?? null
  page.value = 1
  pageEvents.value = pageEventsOf(0, limit)
  firstEvents.value = pageEvents.value
  pageError.value = ''
  pageLoading.value = false
  openTurns.clear()
  raw = null
  rawShown.value = 0
  rawLength.value = 0
  rawState.loading = false
  rawState.error = ''
  rawBox.value?.replaceChildren()
  tab.value = 'conversation'
  if (current.value.accountId) lookupNames([current.value.accountId])
  return true
}
/** A parent or child session opens like any other: through its own address. */
async function openBySession(sessionId: string, missing: string, which: 'parent' | 'child') {
  if (pending[which]) return
  pending[which] = true
  await runAction(async () => {
    const found = await request<SessionList>('/api/v1/session-logs?' + new URLSearchParams({ session: sessionId }))
    const first = found.items[0]
    if (!first) throw new Error(missing)
    await props.openSession(first.id, first.formatVersion)
  })
  pending[which] = false
}
function close() {
  observer?.disconnect()
  current.value = null
  header.value = null
  known = new Map()
  covered = []
  pageEvents.value = []
  firstEvents.value = []
  raw = null
  rawRead = null
  rawShown.value = 0
  json.open = false
}
onBeforeUnmount(() => observer?.disconnect())

defineExpose({
  open,
  close,
  isOpen: () => current.value !== null,
  shows: (id: string, formatVersion: number) => current.value?.id === id && current.value?.formatVersion === formatVersion,
})
</script>

<template>
  <div>
    <div class="mb-2">
      <button type="button" class="btn btn-ghost-primary btn-sm px-2" title="返回列表（Esc），筛选和位置保持不变" @click="emit('back')">← 会话日志</button>
    </div>
    <div v-if="current" class="card">
      <div class="card-header flex-wrap gap-2">
        <div class="min-w-0">
          <h3 class="card-title">{{ current.title || '未命名会话' }}</h3>
          <p class="card-subtitle font-monospace text-break">{{ [current.id, `格式 v${current.formatVersion}`, current.parentSession ? '子代理会话' : ''].filter(Boolean).join(' · ') }}</p>
        </div>
        <div class="card-actions btn-list">
          <button
            v-if="current.parentSession"
            type="button"
            :class="['btn', pending.parent && 'btn-loading']"
            :disabled="pending.parent"
            @click="openBySession(current.parentSession, '父会话的日志不在这里（可能未上传或已删除）。', 'parent')"
          >
            打开父会话
          </button>
        </div>
      </div>
      <div class="card-body border-bottom log-overview">
        <dl class="log-facts">
          <div><dt class="text-secondary">上报账号</dt><dd><span>{{ account.account }}</span></dd></div>
          <div><dt class="text-secondary">组织</dt><dd><span>{{ account.organization }}</span></dd></div>
          <div>
            <dt class="text-secondary">{{ current.keys.length > 1 ? `Key（${current.keys.length} 把）` : 'Key' }}</dt>
            <dd>
              <div>
                <span v-if="!current.keys.length" class="text-secondary">未带 Key（匿名）</span>
                <div v-for="item in current.keys" :key="item.fingerprint" class="session-log-key">
                  <KeyLines :item="item" />
                  <div v-if="current.keys.length > 1" class="text-secondary">首次 {{ time(item.firstUsedAt) }} · 最近 {{ time(item.lastUsedAt) }}</div>
                </div>
              </div>
            </dd>
          </div>
          <div><dt class="text-secondary">客户端</dt><dd>{{ clientText(current.client) }}</dd></div>
          <div v-if="current.cwd"><dt class="text-secondary">目录</dt><dd class="log-code">{{ current.cwd }}</dd></div>
          <div><dt class="text-secondary">创建</dt><dd>{{ time(current.createdAt) }}</dd></div>
          <div><dt class="text-secondary">最近上传</dt><dd>{{ time(current.lastReceivedAt) }}</dd></div>
          <div><dt class="text-secondary">模型</dt><dd>{{ current.models.join('、') || '—' }}</dd></div>
          <div><dt class="text-secondary">累计 token</dt><dd>{{ tokens }}</dd></div>
        </dl>
        <div v-if="chips.length" class="badges-list">
          <span v-for="chip in chips" :key="chip" class="badge bg-secondary-lt">{{ chip }}</span>
        </div>
        <FoldText
          v-for="(text, index) in overview.systemPrompts"
          :key="index"
          :text="text"
          :lines="0"
          code
          :label="overview.systemPrompts.length > 1 ? `系统提示词 ${index + 1}/${overview.systemPrompts.length}` : '系统提示词'"
        />
      </div>
      <div class="card-header flex-wrap gap-2">
        <ul class="nav nav-tabs card-header-tabs" role="tablist" aria-label="会话视图">
          <li class="nav-item">
            <button :class="['nav-link', tab === 'conversation' && 'active']" type="button" role="tab" aria-controls="session-log-conversation" :aria-selected="tab === 'conversation'" @click="tab = 'conversation'">对话</button>
          </li>
          <li class="nav-item">
            <button :class="['nav-link', tab === 'raw' && 'active']" type="button" role="tab" aria-controls="session-log-raw" :aria-selected="tab === 'raw'" @click="tab = 'raw'">原始 JSON</button>
          </li>
        </ul>
        <div class="card-actions d-flex flex-wrap align-items-center gap-2">
          <span class="text-secondary small">{{ loaded }}</span>
          <span v-if="tab === 'conversation'" class="btn-list">
            <button type="button" class="btn btn-sm" @click="setAllFolds(true)">全部展开</button>
            <button type="button" class="btn btn-sm" @click="setAllFolds(false)">全部收起</button>
          </span>
          <label v-if="tab === 'conversation'" class="form-check form-switch m-0">
            <input v-model="showInternal" class="form-check-input" type="checkbox" /><span class="form-check-label">显示内部事件</span>
          </label>
        </div>
      </div>
      <div class="card-body">
        <div v-show="tab === 'conversation'" id="session-log-conversation" role="tabpanel" :aria-busy="pageLoading || undefined">
          <div v-if="pageError" class="alert alert-danger d-flex flex-wrap align-items-center gap-2" role="alert">
            <span class="text-break me-auto">这一页读取失败：{{ pageError }}</span>
            <ElButton size="small" @click="showPage(page)">重试</ElButton>
          </div>
          <div :class="['log-turns', pageLoading && 'is-loading']">
            <LogTurn
              v-for="group in groups"
              :key="turnKey(group)"
              :group="group"
              :show-internal="showInternal"
              :open="openTurns.has(turnKey(group))"
              :continued="page > 1"
              :delegated="!!current.parentSession"
              :child-busy="pending.child"
              @toggle="toggleTurn(group, $event)"
              @json="showJson"
              @child="openBySession($event, '子会话的日志不在这里（可能未上传或已删除）。', 'child')"
            />
          </div>
          <div v-if="!shownGroups.length" class="empty"><p class="empty-title">{{ seqTotal > pageSize ? '这一页没有可显示的事件' : '这个会话没有可显示的事件' }}</p></div>
          <DataPager
            class="log-pager mt-3"
            bare
            jumper
            edges
            :page="page"
            :page-size="pageSize"
            :total="seqTotal"
            :count="current.eventCount"
            :sizes="PAGE_SIZES"
            :disabled="pageLoading"
            unit="条"
            label="会话事件分页"
            @go="goPage"
            @size="setPageSize"
          />
        </div>

        <div v-show="tab === 'raw'" id="session-log-raw" role="tabpanel">
          <div class="d-flex flex-wrap align-items-center gap-2">
            <span class="text-secondary">{{ rawSize }}</span>
            <div class="btn-list ms-auto">
              <button type="button" :class="['btn', pending.json && 'btn-loading']" :disabled="pending.json" @click="download('json')">下载 JSON</button>
              <button type="button" :class="['btn', pending.jsonl && 'btn-loading']" :disabled="pending.jsonl" @click="download('jsonl')">下载 JSONL</button>
              <button type="button" class="btn" @click="copyAll">复制</button>
            </div>
          </div>
          <div v-if="rawState.error" class="alert alert-danger d-flex flex-wrap align-items-center gap-2 mt-2" role="alert">
            <span class="text-break me-auto">读取整个会话失败：{{ rawState.error }}</span>
            <ElButton size="small" @click="renderRaw">重试</ElButton>
          </div>
          <p class="text-secondary small mt-2 mb-0">原始 JSON 读取的是与「下载 JSON」相同的整份会话（服务器的下载接口），打开时记一次下载到操作记录。</p>
          <pre ref="rawBox" class="log-raw"></pre>
          <div ref="sentinel" class="log-raw-sentinel" aria-hidden="true"></div>
          <button v-if="rawShown && rawShown < rawLength" type="button" class="btn" @click="showMoreRaw">显示更多</button>
        </div>
      </div>
    </div>
    <div v-else-if="progress" class="card"><div class="card-body text-secondary">{{ progress }}</div></div>

    <ElDialog
      :model-value="json.open"
      width="72rem"
      data-dialog="session-log-json"
      :show-close="false"
      class="form-dialog is-scrollable"
      :before-close="() => (json.open = false)"
    >
      <template #header="{ titleId }">
        <div class="d-flex align-items-start gap-2">
          <h2 :id="titleId" class="modal-title flex-fill">原始 JSON</h2>
          <button class="btn-close" type="button" aria-label="关闭原始 JSON" @click="json.open = false"></button>
        </div>
      </template>
      <pre class="log-raw m-0">{{ json.text }}</pre>
      <template #footer>
        <div class="d-flex justify-content-end"><ElButton @click="copyJson">复制</ElButton></div>
      </template>
    </ElDialog>
  </div>
</template>
