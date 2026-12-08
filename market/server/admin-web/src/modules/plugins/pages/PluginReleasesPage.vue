<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { request } from '@/core/api'
import { notify, runAction } from '@/core/feedback'
import { confirmAction, confirmDiscard } from '@/core/confirm'
import { shell, useRefresh, formatTime } from '@/core/shell'
import { useRequest } from '@/core/useRequest'
import { ElButton, ElTableColumn } from '@/core/ui'
import { loadOrganizations, loadUsers, type Organization } from '@/shared/directory'
import { scopeText, STATUS, type ReleaseStatus } from '@/shared/rollout'
import {
  changePluginRelease, loadPluginNote, loadPluginReleases, noteIn, PLUGIN_STATUS_MEANING, setPluginRollout, switchText,
  type PluginRelease, type PluginReleaseList, type PluginVersionNote,
} from '@/modules/plugins/pluginReleases'
import type { MarketPlugin } from '@/shared/plugins'
import ReleaseStateCard, { type ReleaseAction } from '@/components/releases/ReleaseStateCard.vue'
import ReleaseScopeCard from '@/components/releases/ReleaseScopeCard.vue'
import ReleaseProgressCard from '@/components/releases/ReleaseProgressCard.vue'
import ListCard from '@/components/ListCard.vue'
import MarkdownView from '@/components/MarkdownView.vue'

/**
 * One plugin's 版本发布 (#plugins/<id>/releases): its staged-rollout switch and, when it is on, its
 * versions above the baseline with who receives each; a version opens on its own address
 * (#plugins/<id>/releases/<version>) with the same cards as an app version -- status and actions,
 * 谁能收到 (先发 / 其余按比例 / 暂缓), 进度 -- and the plugin's own release notes in both languages.
 * Turning the switch on or off, and anything that starts offering a version, is confirmed first.
 * The back button and Esc return from a version to the list; on its own, the list's back button and
 * Esc go on to the plugins, but as a tab of the plugin's detail Esc on the list stays (like any other tab).
 */
interface Page {
  plugin: MarketPlugin
  list: PluginReleaseList
  organizations: Organization[]
  searchReady: boolean
}
/** In the plugin's detail (its 版本发布 tab): the detail draws the header above the list. */
const props = withDefaults(defineProps<{ embedded?: boolean }>(), { embedded: false })
const route = useRoute()
const router = useRouter()
const pluginId = computed(() => String(route.params.plugin ?? ''))
const shownVersion = computed(() => (typeof route.params.release === 'string' ? route.params.release : ''))
const page = useRequest<Page>(async () => {
  const id = encodeURIComponent(pluginId.value)
  const [plugin, list, orgs, users] = await Promise.all([
    request<MarketPlugin>(`/api/v1/plugins/${id}`), loadPluginReleases(pluginId.value), loadOrganizations(),
    loadUsers().catch(() => ({ searchReady: false })),
  ])
  return { plugin, list, organizations: orgs.items, searchReady: users.searchReady }
})
const list = computed(() => page.data.value?.list ?? null)
const releases = computed(() => list.value?.items ?? [])
const organizations = computed(() => page.data.value?.organizations ?? [])
const offers = computed(() => list.value?.offers ?? { days: 7, total: 0, versions: [] })
const name = computed(() => page.data.value?.plugin.displayName || pluginId.value)
const day = (iso: string | null | undefined) => (iso ? iso.slice(0, 10) : '')
const offeredOf = (version: string | null) => offers.value.versions.find((item) => item.version === version)?.count ?? 0
// The list's wording takes an app release; a plugin version has the same lists and status.
const scopeOf = (release: PluginRelease) => scopeText(release)
// The table's rows: the versions above the baseline, then the baseline itself (everyone's).
type Row = { kind: 'release'; release: PluginRelease } | { kind: 'baseline'; version: string }
const rows = computed<Row[]>(() => [...releases.value.map((release) => ({ kind: 'release' as const, release })), { kind: 'baseline' as const, version: list.value?.baseline ?? '' }])
const rowKey = (row: Row) => (row.kind === 'release' ? row.release.version : `baseline:${row.version}`)

async function load() {
  const ok = await page.run()
  if (ok) shell.lastRefresh = Date.now()
  return ok
}
async function reload(message: string) {
  if (await load()) notify(message)
  else notify(`${message} 但页面刷新失败：${page.error.value?.message ?? ''} 请刷新核对，无需重复保存。`, 'error')
}
// In the plugin's detail, its 刷新 reads this tab (load is exposed).
const refresh = async () => {
  if (!(await load())) throw page.error.value ?? new Error('刷新失败')
}
if (!props.embedded) useRefresh(refresh)
watch(pluginId, (id, old) => {
  if (id && id !== old) void load()
})

// ── 各版本已提供 ───────────────────────────────────────────────
const SHOWN_VERSIONS = 8
const bars = computed(() => {
  const { versions, total } = offers.value
  const shown = versions.slice(0, SHOWN_VERSIONS)
  const rest = versions.slice(SHOWN_VERSIONS).reduce((sum, item) => sum + item.count, 0)
  const rows = rest ? [...shown, { version: '更早版本', count: rest }] : shown
  return rows.map((row) => ({ ...row, share: total ? Math.round((row.count / total) * 1000) / 10 : 0 }))
})

// ── 开关 ───────────────────────────────────────────────────────
const busy = ref(false)
async function toggle() {
  const current = list.value
  if (!current || busy.value) return
  const turningOn = !current.enabled
  const live = releases.value.filter((release) => release.status !== 'full' || release.hold.length + release.holdUsers.length > 0)
  const confirmed = await confirmAction(turningOn
    ? {
        title: `为「${name.value}」打开灰度发布？`, ok: '打开灰度发布', danger: false, text: '打开后马上生效：',
        items: [
          `私有 Registry 现在的最新版${current.latest ? ` ${current.latest}` : ''}及更早的版本都算全量，谁的版本都不变`,
          '之后发布的新版本先是草稿，插件市场里谁都看不到，要在这里设置范围、开始发布',
          '插件市场的「可更新」、更新和安装都按这里的范围；没带 Key 的只拿全量版本',
        ],
      }
    : {
        title: `关闭「${name.value}」的灰度发布？`, ok: '关闭灰度发布', text: '关闭后马上生效：',
        items: [
          '插件市场马上按私有 Registry 的最新版回答所有人，新版本一发布所有人都能更新',
          ...(live.length ? [`草稿、发布中、已暂停或有暂缓名单的 ${live.length} 个版本会立刻对所有人可见`] : []),
          '各版本的设置会保留；再打开时以那时的最新版为基线',
        ],
      })
  if (!confirmed) return
  busy.value = true
  try {
    if (await runAction(() => setPluginRollout(pluginId.value, turningOn))) await reload(turningOn ? '已打开灰度发布。' : '已关闭灰度发布。')
  } finally {
    busy.value = false
  }
}

// ── 打开与返回 ─────────────────────────────────────────────────
const current = computed(() => releases.value.find((release) => release.version === shownVersion.value) ?? null)
const listPath = computed(() => `/plugins/${encodeURIComponent(pluginId.value)}/releases`)
let listScroll = 0
async function open(version: string) {
  if (!shownVersion.value) listScroll = window.scrollY
  await router.push({ path: `${listPath.value}/${version}`, state: { pluginReleaseOpened: true } })
}
const scope = ref<InstanceType<typeof ReleaseScopeCard>>()
const dirty = computed(() => scope.value?.dirty ?? false)
async function back() {
  if (shownVersion.value) {
    if (dirty.value && !(await confirmDiscard())) return
    scope.value?.discard()
    if ((history.state as { pluginReleaseOpened?: boolean } | null)?.pluginReleaseOpened) router.back()
    else await router.replace(listPath.value)
    return
  }
  await router.push('/plugins')
}
// A dialog open on top takes Esc for itself.
const dialogShown = () => [...document.querySelectorAll<HTMLElement>('.el-overlay')].some((overlay) => overlay.style.display !== 'none')
function onKey(event: KeyboardEvent) {
  if (event.key !== 'Escape' || event.defaultPrevented || dialogShown()) return
  if (props.embedded && !shownVersion.value) return
  void back()
}
const beforeUnload = (event: BeforeUnloadEvent) => {
  if (dirty.value) event.preventDefault()
}

// ── 版本信息：插件的中英文更新说明 ─────────────────────────────
const info = reactive({ version: '', loading: false, data: null as PluginVersionNote | null, error: '' })
async function loadInfo(version: string) {
  Object.assign(info, { version, loading: true, data: null, error: '' })
  try {
    const data = await loadPluginNote(pluginId.value, version)
    if (info.version === version) info.data = data
  } catch (error) {
    if (info.version === version) info.error = error instanceof Error ? error.message : String(error)
  } finally {
    if (info.version === version) info.loading = false
  }
}
watch([shownVersion, current], ([version, release], [oldVersion]) => {
  if (!version || !release) return
  if (info.version !== version) void loadInfo(version)
  if (version !== oldVersion) window.scrollTo(0, 0)
}, { immediate: true })
watch(shownVersion, (version, old) => {
  if (!version && old) requestAnimationFrame(() => window.scrollTo(0, listScroll))
})

// ── 详情：保存与状态操作 ───────────────────────────────────────
const estimate = (percent: number) => {
  const { days, total } = offers.value
  return total ? `按最近 ${days} 天的 ${total} 个账号估算，约 ${Math.round((total * percent) / 100)} 个账号（未扣除名单里的）。` : '最近还没有带 Key 的账号读过这个插件，暂时无法估算人数。'
}
async function save() {
  const release = current.value
  const card = scope.value
  if (!release || !card || busy.value || !card.dirty) return
  if (!card.percentValid) return notify('比例须为 0-100 的整数', 'error')
  if (release.status === 'rolling' || release.status === 'full') {
    const confirmed = await confirmAction({
      title: `保存 ${release.version} 的范围？`, ok: '保存并生效', danger: false,
      text: `这个版本${STATUS[release.status].name}，保存后立即生效：`, items: card.planItems(),
    })
    if (!confirmed) return
  }
  busy.value = true
  const { draft } = card
  const data = { ...(release.status === 'full' ? {} : { percent: draft.percent }), note: draft.note.trim(), early: draft.early, hold: draft.hold,
    earlyUsers: draft.earlyUsers.map((user) => user.id), holdUsers: draft.holdUsers.map((user) => user.id) }
  try {
    if (await runAction(() => changePluginRelease(pluginId.value, release.version, data))) {
      card.reset()
      await reload(`${release.version} 的范围已保存${release.status === 'draft' ? '，开始发布后生效' : ''}。`)
    }
  } finally {
    busy.value = false
  }
}
const ACTION: Record<ReleaseAction, { title: (version: string) => string; ok: string; text: string; done: string; danger?: boolean }> = {
  start: { title: (v) => `开始发布 ${v}？`, ok: '开始发布', text: '确认后马上生效：插件市场里只有下面范围内的人会看到这个版本可更新、能安装它；其余的人仍拿到之前的版本。可以随时暂停。', done: '已开始发布' },
  resume: { title: (v) => `继续发布 ${v}？`, ok: '继续发布', text: '确认后马上按下面的范围继续提供。', done: '已继续发布' },
  full: { title: (v) => `${v} 改为全量？`, ok: '改为全量', text: '除暂缓名单外，所有人（包括没带 Key 的）都会在插件市场看到这个版本。', done: '已改为全量' },
  pause: { title: (v) => `暂停 ${v}？`, ok: '暂停', text: '暂停后插件市场不再把它当作最新版本提供给任何人；已经装上的人不受影响。可以再继续。', done: '已暂停', danger: true },
}
async function act(actionName: ReleaseAction, status: ReleaseStatus) {
  const release = current.value
  if (!release || busy.value) return
  if (dirty.value) return notify('范围有未保存的修改，请先保存或撤销。', 'error')
  const action = ACTION[actionName]
  const confirmed = await confirmAction({
    title: action.title(release.version), ok: action.ok, danger: !!action.danger, text: action.text,
    items: status === 'paused' ? [] : scope.value!.planItems(status === 'full'),
  })
  if (!confirmed) return
  busy.value = true
  try {
    if (await runAction(() => changePluginRelease(pluginId.value, release.version, { status }))) await reload(`${release.version} ${action.done}。`)
  } finally {
    busy.value = false
  }
}

onMounted(() => {
  void load()
  document.addEventListener('keydown', onKey)
  window.addEventListener('beforeunload', beforeUnload)
})
onBeforeUnmount(() => {
  document.removeEventListener('keydown', onKey)
  window.removeEventListener('beforeunload', beforeUnload)
})
defineExpose({ load: refresh, dirty: () => dirty.value })
</script>

<template>
  <!-- 列表 -->
  <template v-if="!shownVersion">
    <div v-if="!embedded" class="page-header">
      <div class="container-fluid">
        <ElButton type="primary" link class="mb-2 back-link" title="返回插件（Esc）" @click="back">← 插件</ElButton>
        <div class="page-pretitle">版本发布</div>
        <h2 class="page-title text-break">{{ name }}</h2>
        <div class="text-secondary mt-1">
          <span v-if="list?.package" class="font-monospace text-break">{{ list.package }}</span>
          <template v-if="list?.latest"> · 私有 Registry 最新版 <span class="font-monospace">{{ list.latest }}</span></template>
        </div>
      </div>
    </div>
    <div class="page-body">
      <div class="container-fluid">
        <div v-if="!page.data.value" class="card"><div class="empty" role="status"><p class="empty-title text-secondary">{{ page.error.value ? `加载失败：${page.error.value.message}` : '正在加载…' }}</p>
          <div v-if="page.error.value" class="empty-action"><ElButton @click="load">重试</ElButton></div></div></div>
        <template v-else-if="list">
          <section class="card mb-3" aria-labelledby="rollout-switch-title">
            <div class="card-body">
              <div class="d-flex flex-wrap align-items-start gap-3">
                <div class="flex-fill release-state">
                  <div class="d-flex flex-wrap align-items-center gap-2 mb-1">
                    <h3 id="rollout-switch-title" class="card-title mb-0">灰度发布</h3>
                    <span :class="['badge', list.enabled ? 'bg-blue-lt' : 'bg-secondary-lt']">{{ list.enabled ? '已打开' : '已关闭' }}</span>
                  </div>
                  <p class="text-secondary mb-0">{{ switchText(list) }}</p>
                  <p v-if="list.enabled && list.enabledAt" class="text-secondary small mb-0 mt-1">打开于 {{ formatTime(list.enabledAt) }}</p>
                </div>
                <div class="release-actions">
                  <ElButton v-if="!list.enabled" type="primary" :disabled="busy || !list.eligible" @click="toggle">打开灰度发布</ElButton>
                  <ElButton v-else type="danger" plain :disabled="busy" @click="toggle">关闭灰度发布</ElButton>
                </div>
              </div>
            </div>
          </section>

          <template v-if="list.enabled">
            <section class="card mb-3" aria-labelledby="offers-title">
              <div class="card-header">
                <div>
                  <h3 id="offers-title" class="card-title">各版本已提供</h3>
                  <div class="card-subtitle">最近 {{ offers.days }} 天读过这个插件的 {{ offers.total }} 个账号，按市场告诉它的最新版本</div>
                </div>
              </div>
              <div class="card-body">
                <p v-if="!bars.length" class="text-secondary mb-0">最近还没有带 Key 的账号读过这个插件。</p>
                <div v-for="bar in bars" :key="bar.version" class="install-row">
                  <span class="install-version font-monospace">{{ bar.version }}</span>
                  <div class="progress progress-sm flex-fill" role="presentation"><div class="progress-bar" :style="{ width: `${bar.share}%` }"></div></div>
                  <span class="install-count">{{ bar.count }} 个账号 · {{ bar.share }}%</span>
                </div>
              </div>
            </section>

            <section aria-label="版本">
              <ListCard :rows="rows" :row-key="rowKey" row-link :row-class="(row) => (row.kind === 'release' ? 'release-row' : 'baseline-row')" :loading="page.loading.value" :ready="true"
                empty-title="" @open="(row) => row.kind === 'release' && open(row.release.version)">
                <ElTableColumn label="版本" min-width="180">
                  <template #default="{ row }">
                    <template v-if="row.kind === 'release'">
                      <div class="d-flex flex-wrap align-items-center gap-2">
                        <span class="fw-bold font-monospace">{{ row.release.version }}</span>
                        <span v-if="day(row.release.publishedAt)" class="text-secondary small">{{ day(row.release.publishedAt) }}</span>
                      </div>
                      <div v-if="row.release.note" class="small text-break">备注：{{ row.release.note }}</div>
                    </template>
                    <template v-else><span class="fw-bold font-monospace">{{ row.version }}</span> <span class="text-secondary small">及更早</span></template>
                  </template>
                </ElTableColumn>
                <ElTableColumn label="谁能收到" min-width="260">
                  <template #default="{ row }">
                    <template v-if="row.kind === 'release'">
                      <span :class="['badge', `bg-${STATUS[row.release.status as ReleaseStatus].color}-lt`, 'me-2']">{{ STATUS[row.release.status as ReleaseStatus].name }}</span>
                      <span class="text-break">{{ scopeOf(row.release) }}</span>
                    </template>
                    <template v-else><span class="badge bg-green-lt me-2">全量</span><span class="text-secondary">打开灰度发布时已发布，所有人可得</span></template>
                  </template>
                </ElTableColumn>
                <ElTableColumn label="已提供" min-width="90">
                  <template #default="{ row }"><span class="text-nowrap">{{ row.kind === 'release' ? row.release.offered : offeredOf(row.version) }}</span></template>
                </ElTableColumn>
                <ElTableColumn label="操作" align="right" min-width="120">
                  <template #default="{ row }">
                    <ElButton v-if="row.kind === 'release'" size="small" :aria-label="`${row.release.version} 查看与设置`" @click.stop="open(row.release.version)">查看与设置</ElButton>
                  </template>
                </ElTableColumn>
                <template #footer>
                  <div class="card-footer text-secondary">
                    <template v-if="!list.versionsAvailable">暂时读不到私有 Registry 的版本列表，只列出设置过的版本。</template>
                    <template v-else-if="!releases.length">{{ list.baseline }} 之后还没有发布新版本；新版本发布后会出现在这里，先是草稿。</template>
                    <template v-else>点一行查看更新说明并设置谁能收到。</template>
                    「已提供」= 最近 {{ offers.days }} 天内，市场最近一次告诉它「最新版本是这个」的账号数（没带 Key 的不计）。应用不上报装了哪个插件版本，所以不显示「已升级」。
                  </div>
                </template>
              </ListCard>
            </section>
          </template>
        </template>
      </div>
    </div>
  </template>

  <!-- 详情 -->
  <template v-else>
    <div class="page-header">
      <div class="container-fluid">
        <ElButton type="primary" link class="mb-2 back-link" title="返回列表（Esc）" @click="back">← {{ name }} · 版本发布</ElButton>
        <div class="d-flex flex-wrap align-items-center gap-2">
          <h2 class="page-title font-monospace mb-0">{{ shownVersion }}</h2>
          <span v-if="current" :class="['badge', `bg-${STATUS[current.status].color}-lt`]">{{ STATUS[current.status].name }}</span>
        </div>
        <p v-if="current?.publishedAt" class="text-secondary mt-2 mb-0">发布于 {{ formatTime(Date.parse(current.publishedAt)) }}</p>
      </div>
    </div>
    <div class="page-body">
      <div class="container-fluid">
        <div v-if="!page.data.value" class="card"><div class="empty" role="status"><p class="empty-title text-secondary">{{ page.error.value ? `加载失败：${page.error.value.message}` : '正在加载…' }}</p></div></div>
        <div v-else-if="!current" class="card">
          <div class="empty">
            <p class="empty-title">没有 {{ shownVersion }} 这个版本可以设置</p>
            <p class="empty-subtitle text-secondary">{{ list?.enabled ? `只能设置 ${list?.baseline} 之后发布的版本。` : '这个插件没有打开灰度发布。' }}</p>
            <div class="empty-action"><ElButton @click="back">返回版本发布</ElButton></div>
          </div>
        </div>
        <template v-else>
          <ReleaseStateCard :status="current.status" :busy="busy" :meaning="PLUGIN_STATUS_MEANING[current.status]" @act="act" />
          <ReleaseScopeCard ref="scope" :release="current" :organizations="organizations" :search-ready="!!page.data.value?.searchReady" :busy="busy"
            rest-lead="不在两份名单里、带 Key 的账号，约有这个比例能收到这个版本；没带 Key 的只在全量后收到。" :estimate="estimate"
            adder-hint="没带 Key 的调用者无法点名，也不进比例，只拿全量版本。" @save="save" />
          <ReleaseProgressCard :counts="[{ label: '已提供', value: current.offered, unit: '个账号' }]"
            :note="`「已提供」= 最近 ${offers.days} 天内，市场最近一次告诉它「最新版本是 ${current.version}」的账号数（没带 Key 的不计）。应用不上报装了哪个插件版本，所以不显示「已升级」。`" />

          <section class="card" aria-labelledby="release-info-title">
            <div class="card-header"><h3 id="release-info-title" class="card-title">更新说明</h3></div>
            <div v-if="info.loading" class="card-body text-secondary" role="status">正在读取更新说明…</div>
            <div v-else-if="!info.data" class="card-body">
              <p class="mb-1">读不到这个版本的更新说明。</p>
              <p class="text-secondary small mb-2 text-break">{{ info.error }}　不影响上面的设置。</p>
              <ElButton size="small" @click="loadInfo(shownVersion)">重试</ElButton>
            </div>
            <div v-else class="card-body">
              <div class="row g-3">
                <div v-for="[language, label] in ([['zh', '中文'], ['en', 'English']] as const)" :key="language" class="col-md-6">
                  <h4 class="scope-title">{{ label }}</h4>
                  <MarkdownView v-if="noteIn(info.data, language)" class="text-break" :text="noteIn(info.data, language) ?? ''" />
                  <p v-else class="text-secondary mb-0">没有{{ label === '中文' ? '中文' : '英文' }}说明。</p>
                </div>
              </div>
              <p class="text-secondary small mb-0 mt-3">后台写的说明优先，没有时取安装包里的 CHANGELOG；在「插件 → 更多操作 → 更新说明」修改。</p>
            </div>
          </section>
        </template>
      </div>
    </div>
  </template>
</template>
