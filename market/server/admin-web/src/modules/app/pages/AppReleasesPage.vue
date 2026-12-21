<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ApiError, request } from '@/core/api'
import { notify, runAction } from '@/core/feedback'
import { confirmAction, confirmDiscard } from '@/core/confirm'
import { shell, useRefresh, formatTime } from '@/core/shell'
import { useRequest } from '@/core/useRequest'
import { ElButton, ElInput, ElOption, ElSelect, ElTableColumn } from '@/core/ui'
import { loadOrganizations, loadUsers, type Organization } from '@/shared/directory'
import {
  loadAppReleases, loadAvailableReleases, loadReleaseBriefs, loadReleaseInfo, scopeText, sizeText, STABLE_VERSION, STATUS, BASE_BADGE, feedText, channelText,
  type AppRelease, type AvailableRelease, type Installations, type ReleaseBrief, type ReleaseInfo, type ReleaseStatus,
} from '@/modules/app/appReleases'
import { ICONS } from '@/components/icons'
import { NAV } from '../module'
import AppIcon from '@/components/AppIcon.vue'
import PageHeader from '@/components/PageHeader.vue'
import ListCard from '@/components/ListCard.vue'
import FormDialog from '@/components/FormDialog.vue'
import FormField from '@/components/FormField.vue'
import ReleaseStateCard, { type ReleaseAction } from '@/components/releases/ReleaseStateCard.vue'
import ReleaseScopeCard from '@/components/releases/ReleaseScopeCard.vue'
import ReleaseProgressCard from '@/components/releases/ReleaseProgressCard.vue'

/**
 * The 版本发布 page: the desktop app versions in staged rollout. The list (#app-releases) says, per
 * version, which release it is and who receives it; a version opens on its own address
 * (#app-releases/<version>) with what GitHub says about it, its scope in three sections -- 先发
 * (always offered), 其余按比例 (the percentage of everyone else) and 暂缓 (never offered) -- its
 * progress, and its status with the actions. Anything that starts offering a version is confirmed
 * first. The back button, 「← 版本发布」 and Esc return to the list.
 */
interface Page {
  releases: AppRelease[]
  installations: Installations
  organizations: Organization[]
  searchReady: boolean
  briefs: ReleaseBrief[] | null
}
const view = NAV.appReleases
const route = useRoute()
const router = useRouter()
const page = useRequest<Page>(async () => {
  const [list, orgs, users, briefs] = await Promise.all([
    loadAppReleases(), loadOrganizations(), loadUsers().catch(() => ({ searchReady: false })),
    // What GitHub says is a help, not a need: without it the versions still list and can be set up.
    loadReleaseBriefs().then((answer) => answer.items).catch(() => null),
  ])
  return { releases: list.items, installations: list.installations, organizations: orgs.items, searchReady: users.searchReady, briefs }
})
const releases = computed(() => page.data.value?.releases ?? [])
const installations = computed(() => page.data.value?.installations ?? { days: 7, total: 0, versions: [] })
const organizations = computed(() => page.data.value?.organizations ?? [])
const briefOf = (version: string) => page.data.value?.briefs?.find((item) => item.version === version) ?? null
const day = (iso: string | null | undefined) => (iso ? iso.slice(0, 10) : '')

async function load() {
  const ok = await page.run()
  if (ok) shell.lastRefresh = Date.now()
  return ok
}
async function reload(message: string) {
  if (await load()) notify(message)
  else notify(`${message} 但页面刷新失败：${page.error.value?.message ?? ''} 请刷新核对，无需重复保存。`, 'error')
}
useRefresh(async () => {
  if (!(await load())) throw page.error.value ?? new Error('刷新失败')
})

// ── 各版本安装数 ───────────────────────────────────────────────
const SHOWN_VERSIONS = 8
const bars = computed(() => {
  const { versions, total } = installations.value
  const shown = versions.slice(0, SHOWN_VERSIONS)
  const rest = versions.slice(SHOWN_VERSIONS).reduce((sum, item) => sum + item.count, 0)
  const rows = rest ? [...shown, { version: '更早版本', count: rest }] : shown
  const tests = installations.value.testBuilds ?? 0
  if (tests) rows.push({ version: '测试构建', count: tests })
  return rows.map((row) => ({ ...row, share: total ? Math.round((row.count / total) * 1000) / 10 : 0 }))
})

// ── 新建 ───────────────────────────────────────────────────────
const MANUAL = '__manual__'
const create = reactive({ open: false, pending: false, error: '', choice: '', typed: '', note: '', available: [] as AvailableRelease[], listError: '', listLoading: false })
const offeredChoices = computed(() => create.available.filter((item) => !releases.value.some((release) => release.version === item.version)))
const typing = computed(() => !!create.listError || create.choice === MANUAL || (!create.listLoading && !offeredChoices.value.length))
const createVersion = computed(() => (typing.value ? create.typed.trim() : create.choice))
const createDirty = computed(() => create.open && (create.typed.trim() !== '' || create.note.trim() !== ''))
const versionError = (value: string) => (STABLE_VERSION.test(value.replace(/^v/u, '')) ? '' : '版本号须为稳定版格式 x.y.z')
const choiceLabel = (item: AvailableRelease) =>
  `${item.version} · ${item.prerelease ? '预发布' : '正式版'}${item.base === 'official' ? ` · ${BASE_BADGE.text}` : ''}${item.publishedAt ? ` · ${day(item.publishedAt)}` : ''}`
async function openCreate() {
  Object.assign(create, { open: true, pending: false, error: '', choice: '', typed: '', note: '', available: [], listError: '', listLoading: true })
  try {
    create.available = (await loadAvailableReleases()).items
    create.choice = offeredChoices.value[0]?.version ?? MANUAL
  } catch (error) {
    create.listError = error instanceof Error ? error.message : String(error)
  } finally {
    create.listLoading = false
  }
}
async function saveCreate() {
  const version = createVersion.value.replace(/^v/u, '')
  if (!STABLE_VERSION.test(version)) {
    create.error = '版本号须为稳定版格式 x.y.z'
    return
  }
  create.pending = true
  create.error = ''
  const ok = await runAction(() => request('/api/v1/app-releases', { version, note: create.note.trim() }, 'POST'), {
    onError: (message, cause) => { if (!(cause instanceof ApiError && cause.status === 401)) create.error = message },
  })
  create.pending = false
  if (!ok) return
  create.open = false
  await reload(`已新建草稿 ${version}。现在还没有人能收到，设置好范围后再开始发布。`)
  await open(version)
}

// ── 详情：打开与返回 ───────────────────────────────────────────
const shownVersion = computed(() => (typeof route.params.release === 'string' ? route.params.release : ''))
const current = computed(() => releases.value.find((release) => release.version === shownVersion.value) ?? null)
let listScroll = 0
async function open(version: string) {
  if (!shownVersion.value) listScroll = window.scrollY
  await router.push({ path: `/app-releases/${version}`, state: { appReleaseOpened: true } })
}
async function back() {
  if (dirty.value && !(await confirmDiscard())) return
  scope.value?.discard()
  if ((history.state as { appReleaseOpened?: boolean } | null)?.appReleaseOpened) router.back()
  else await router.replace('/app-releases')
}
// A dialog open on top takes Esc for itself.
const dialogShown = () => [...document.querySelectorAll<HTMLElement>('.el-overlay')].some((overlay) => overlay.style.display !== 'none')
function onKey(event: KeyboardEvent) {
  if (event.key !== 'Escape' || event.defaultPrevented || !shownVersion.value || dialogShown()) return
  void back()
}
const beforeUnload = (event: BeforeUnloadEvent) => {
  if (dirty.value) event.preventDefault()
}

// ── 详情：版本信息 ─────────────────────────────────────────────
const info = reactive({ version: '', loading: false, data: null as ReleaseInfo | null, error: '' })
const SHOWN_POINTS = 6
const allPoints = ref(false)
const pointCount = computed(() => info.data?.highlights.reduce((sum, section) => sum + section.items.length, 0) ?? 0)
const shownHighlights = computed(() => {
  let left = allPoints.value ? Infinity : SHOWN_POINTS
  return (info.data?.highlights ?? []).map((section) => {
    const items = section.items.slice(0, Math.max(0, left))
    left -= items.length
    return { title: section.title, items }
  }).filter((section) => section.items.length)
})
async function loadInfo(version: string) {
  Object.assign(info, { version, loading: true, data: null, error: '' })
  allPoints.value = false
  try {
    const data = await loadReleaseInfo(version)
    if (info.version === version) info.data = data
  } catch (error) {
    if (info.version === version) info.error = error instanceof Error ? error.message : String(error)
  } finally {
    if (info.version === version) info.loading = false
  }
}

// ── 详情：推送范围（ReleaseScopeCard 里先改草稿，保存才生效） ─────
const scope = ref<InstanceType<typeof ReleaseScopeCard>>()
const dirty = computed(() => scope.value?.dirty ?? false)
const estimate = (percent: number) => {
  const { days } = installations.value
  // 测试构建（演练等）不会按比例收到正式版本，估算只算正式版本上的安装。
  const total = installations.value.total - (installations.value.testBuilds ?? 0)
  return total ? `按最近 ${days} 天的 ${total} 台安装估算，约 ${Math.round((total * percent) / 100)} 台（未扣除名单里的）。` : '还没有安装数据，暂时无法估算台数。'
}

// The opened version's information is read once per version; the scope card keeps its own draft.
watch([shownVersion, current], ([version, release], [oldVersion]) => {
  if (!version || !release) return
  if (info.version !== version) void loadInfo(version)
  if (version !== oldVersion) window.scrollTo(0, 0)
}, { immediate: true })
watch(shownVersion, (version, old) => {
  if (!version && old) requestAnimationFrame(() => window.scrollTo(0, listScroll))
})

// ── 详情：保存与状态操作 ───────────────────────────────────────
const busy = ref(false)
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
    if (await runAction(() => request(`/api/v1/app-releases/${release.version}`, data, 'PATCH'))) {
      card.reset()
      await reload(`${release.version} 的范围已保存${release.status === 'draft' ? '，开始发布后生效' : ''}。`)
    }
  } finally {
    busy.value = false
  }
}
const ACTION: Record<ReleaseAction, { title: (version: string) => string; ok: string; text: string; done: string; danger?: boolean }> = {
  start: { title: (v) => `开始发布 ${v}？`, ok: '开始发布', text: '确认后马上生效，应用里只有下面范围内的人能收到（自动提示和自己点「检查更新」都一样）。可以随时暂停。', done: '已开始发布' },
  resume: { title: (v) => `继续发布 ${v}？`, ok: '继续发布', text: '确认后马上按下面的范围继续提供。', done: '已继续发布' },
  full: { title: (v) => `${v} 改为全量？`, ok: '改为全量', text: '除暂缓名单外，所有人都会看到这个版本。0.7.19 及更早的应用只认 GitHub 上的正式版，还需要把它转为正式版。', done: '已改为全量' },
  pause: { title: (v) => `暂停 ${v}？`, ok: '暂停', text: '暂停后应用里不再提供给任何人；已经装上的人不受影响。可以再继续。', done: '已暂停', danger: true },
}
async function act(name: ReleaseAction, status: ReleaseStatus) {
  const release = current.value
  if (!release || busy.value) return
  if (dirty.value) return notify('范围有未保存的修改，请先保存或撤销。', 'error')
  const action = ACTION[name]
  const full = status === 'full'
  const confirmed = await confirmAction({
    title: action.title(release.version), ok: action.ok, danger: !!action.danger, text: action.text,
    items: status === 'paused' ? [] : scope.value!.planItems(full),
  })
  if (!confirmed) return
  busy.value = true
  try {
    if (await runAction(() => request(`/api/v1/app-releases/${release.version}`, { status }, 'PATCH'))) await reload(`${release.version} ${action.done}。`)
  } finally {
    busy.value = false
  }
}
async function remove() {
  const release = current.value
  if (!release || busy.value) return
  const confirmed = await confirmAction({ title: `删除草稿 ${release.version}？`, ok: '删除', text: '草稿还没给任何人，删除后可以重新新建。' })
  if (!confirmed) return
  busy.value = true
  try {
    if (await runAction(() => request(`/api/v1/app-releases/${release.version}`, undefined, 'DELETE'))) {
      scope.value?.reset()
      await router.replace('/app-releases')
      await reload(`草稿 ${release.version} 已删除。`)
    }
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
</script>

<template>
  <!-- 列表 -->
  <template v-if="!shownVersion">
    <PageHeader :title="view.title" :description="view.description">
      <template #actions>
        <ElButton type="primary" class="page-primary" @click="openCreate"><AppIcon :paths="ICONS.plus" />新建版本</ElButton>
      </template>
    </PageHeader>
    <div class="page-body">
      <div class="container-fluid">
        <section v-if="page.data.value" class="card mb-3" aria-labelledby="installs-title">
          <div class="card-header">
            <div>
              <h3 id="installs-title" class="card-title">各版本安装数</h3>
              <div class="card-subtitle">最近 {{ installations.days }} 天检查过更新的 {{ installations.total }} 台安装，按当前版本</div>
            </div>
          </div>
          <div class="card-body">
            <p v-if="!bars.length" class="text-secondary mb-0">还没有客户端检查过更新。</p>
            <div v-for="bar in bars" :key="bar.version" class="install-row">
              <span class="install-version font-monospace">{{ bar.version }}</span>
              <div class="progress progress-sm flex-fill" role="presentation"><div class="progress-bar" :style="{ width: `${bar.share}%` }"></div></div>
              <span class="install-count">{{ bar.count }} 台 · {{ bar.share }}%</span>
            </div>
          </div>
        </section>

        <section aria-label="版本">
          <ListCard
            :rows="releases"
            row-key="version"
            row-link
            :row-class="() => 'release-row'"
            :loading="page.loading.value"
            :ready="!!page.data.value"
            :error="page.error.value?.message"
            empty-title="还没有要发布的版本"
            empty-subtitle="新版本构建成预发布后，点「新建版本」把它加进来，再决定先给谁。"
            @retry="load"
            @open="(release) => open(release.version)"
          >
            <ElTableColumn label="版本" min-width="260">
              <template #default="{ row: release }">
                <div class="d-flex flex-wrap align-items-center gap-2">
                  <span class="fw-bold font-monospace">{{ release.version }}</span>
                  <span v-if="release.base === 'official'" class="badge bg-blue-lt" :title="BASE_BADGE.title">{{ BASE_BADGE.text }}</span>
                  <span v-if="briefOf(release.version)" :class="['badge', briefOf(release.version)!.prerelease ? 'bg-yellow-lt' : 'bg-green-lt']">{{ briefOf(release.version)!.prerelease ? '预发布' : '正式版' }}</span>
                  <span v-if="day(briefOf(release.version)?.publishedAt)" class="text-secondary small">{{ day(briefOf(release.version)?.publishedAt) }}</span>
                </div>
                <div v-if="briefOf(release.version)?.summary" class="text-secondary small release-summary">{{ briefOf(release.version)!.summary }}</div>
                <div v-if="release.note" class="small text-break">备注：{{ release.note }}</div>
              </template>
            </ElTableColumn>
            <ElTableColumn label="谁能收到" min-width="260">
              <template #default="{ row: release }">
                <span :class="['badge', `bg-${STATUS[release.status as ReleaseStatus].color}-lt`, 'me-2']">{{ STATUS[release.status as ReleaseStatus].name }}</span>
                <span class="text-break">{{ scopeText(release as AppRelease) }}</span>
              </template>
            </ElTableColumn>
            <ElTableColumn label="已提供 / 已升级" min-width="130">
              <template #default="{ row: release }"><span class="text-nowrap">{{ release.offered }} / {{ release.upgraded }}</span></template>
            </ElTableColumn>
            <ElTableColumn label="操作" align="right" min-width="120">
              <template #default="{ row: release }">
                <ElButton size="small" :aria-label="`${release.version} 查看与设置`" @click.stop="open(release.version)">查看与设置</ElButton>
              </template>
            </ElTableColumn>
            <template #footer>
              <div v-if="page.data.value" class="card-footer text-secondary">
                共 {{ releases.length }} 个版本，点一行查看版本信息并设置谁能收到。「已提供」= 正在运行该版本，或最近一次检查得到了它的安装；「已升级」= 正在运行它的安装；都只算最近 {{ installations.days }} 天检查过更新的。
              </div>
            </template>
          </ListCard>
        </section>
      </div>
    </div>
  </template>

  <!-- 详情 -->
  <template v-else>
    <div class="page-header">
      <div class="container-fluid">
        <ElButton type="primary" link class="mb-2 back-link" title="返回列表（Esc）" @click="back">← 版本发布</ElButton>
        <div class="d-flex flex-wrap align-items-center gap-2">
          <h2 class="page-title font-monospace mb-0">{{ shownVersion }}</h2>
          <template v-if="current">
            <span v-if="current.base === 'official'" class="badge bg-blue-lt" :title="BASE_BADGE.title">{{ BASE_BADGE.text }}</span>
            <span v-if="info.data":class="['badge', info.data.prerelease ? 'bg-yellow-lt' : 'bg-green-lt']">{{ info.data.prerelease ? '预发布' : '正式版' }}</span>
            <span :class="['badge', `bg-${STATUS[current.status].color}-lt`]">{{ STATUS[current.status].name }}</span>
          </template>
        </div>
        <p v-if="info.data?.summary" class="text-secondary mt-2 mb-0 release-summary">{{ info.data.summary }}</p>
      </div>
    </div>
    <div class="page-body">
      <div class="container-fluid">
        <div v-if="!page.data.value" class="card"><div class="empty" role="status"><p class="empty-title text-secondary">{{ page.error.value ? `加载失败：${page.error.value.message}` : '正在加载…' }}</p></div></div>
        <div v-else-if="!current" class="card">
          <div class="empty">
            <p class="empty-title">没有 {{ shownVersion }} 这个发布</p>
            <p class="empty-subtitle text-secondary">它可能已被删除。</p>
            <div class="empty-action"><ElButton @click="back">返回版本发布</ElButton></div>
          </div>
        </div>
        <template v-else>
          <!-- 1 状态与操作 -->
          <ReleaseStateCard :status="current.status" :busy="busy" :meaning="STATUS[current.status].meaning" deletable @act="act" @remove="remove" />

          <!-- 2 推送范围 -->
          <ReleaseScopeCard ref="scope" :release="current" :organizations="organizations" :search-ready="!!page.data.value?.searchReady" :busy="busy"
            rest-lead="不在两份名单里的安装，约有这个比例能收到这个版本。" :estimate="estimate" adder-hint="没有登录的安装无法点名，只能按比例。" @save="save" />

          <!-- 3 进度 -->
          <ReleaseProgressCard :counts="[{ label: '已提供', value: current.offered, unit: '台' }, { label: '已升级', value: current.upgraded, unit: '台' }]"
            :note="`「已提供」= 正在运行这个版本，或最近一次检查更新时得到了它的安装；「已升级」= 正在运行它的安装。都只算最近 ${installations.days} 天检查过更新的。`" />

          <!-- 4 版本信息 -->
          <section class="card" aria-labelledby="release-info-title">
            <div class="card-header">
              <h3 id="release-info-title" class="card-title">版本信息</h3>
              <div v-if="info.data?.url" class="card-actions"><ElButton tag="a" size="small" :href="info.data.url" target="_blank" rel="noopener noreferrer">在 GitHub 查看</ElButton></div>
            </div>
            <div v-if="info.loading" class="card-body text-secondary" role="status">正在读取版本信息…</div>
            <div v-else-if="!info.data" class="card-body">
              <p class="mb-1">读不到这个版本的信息。</p>
              <p class="text-secondary small mb-2 text-break">{{ info.error }}　不影响上面的设置。</p>
              <ElButton size="small" @click="loadInfo(shownVersion)">重试</ElButton>
            </div>
            <div v-else class="card-body">
              <p class="text-secondary small mb-2">{{ info.data.prerelease ? '预发布' : '正式版' }}<template v-if="info.data.publishedAt"> · 发布于 {{ formatTime(Date.parse(info.data.publishedAt)) }}</template></p>
              <p v-if="current.base === 'official'" class="small mb-2" data-test="release-feeds">更新源：{{ feedText(info.data.feeds) }}</p>
              <p v-if="current.base === 'official'" class="small mb-2" data-test="release-channel">更新通道：{{ channelText(info.data.prerelease) }}</p>
              <p v-if="info.data.summary" class="mb-3">{{ info.data.summary }}</p>
              <template v-if="shownHighlights.length">
                <h4 class="scope-title">本次更新</h4>
                <div v-for="section in shownHighlights" :key="section.title" class="mb-2">
                  <div v-if="section.title" class="fw-medium">{{ section.title }}</div>
                  <ul class="mb-0 ps-3"><li v-for="item in section.items" :key="item" class="text-break">{{ item }}</li></ul>
                </div>
                <ElButton v-if="pointCount > SHOWN_POINTS" type="primary" link class="mb-3" @click="allPoints = !allPoints">{{ allPoints ? '收起' : `展开全部 ${pointCount} 条` }}</ElButton>
              </template>
              <div class="row g-3 mt-0">
                <div v-if="info.data.components.length" class="col-md-6">
                  <h4 class="scope-title">内置组件与插件</h4>
                  <table class="table table-sm mb-0">
                    <tbody><tr v-for="item in info.data.components" :key="item.name"><td class="text-break">{{ item.name }}</td><td class="font-monospace text-nowrap">{{ item.version }}</td></tr></tbody>
                  </table>
                </div>
                <div v-if="info.data.installers.length" class="col-md-6">
                  <h4 class="scope-title">安装包</h4>
                  <table class="table table-sm mb-0">
                    <tbody>
                      <tr v-for="item in info.data.installers" :key="item.name">
                        <td class="text-break"><a v-if="item.url" :href="item.url" target="_blank" rel="noopener noreferrer">{{ item.name }}</a><template v-else>{{ item.name }}</template></td>
                        <td class="text-nowrap text-secondary">{{ sizeText(item.size) }}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          </section>
        </template>
      </div>
    </div>
  </template>

  <FormDialog :open="create.open" id="release-create" title="新建版本" close-label="关闭新建版本" :pending="create.pending" :error="create.error" :dirty="createDirty"
    @submit="saveCreate" @close="create.open = false">
    <FormField label="版本号" :for="typing ? 'release-version' : 'release-choice'" :value="createVersion" required :check="versionError">
      <ElSelect v-if="!create.listError && !create.listLoading && offeredChoices.length" id="release-choice" v-model="create.choice" class="release-choice w-100 mb-2"
        :teleported="false" :popper-options="{ strategy: 'fixed' }">
        <ElOption v-for="item in offeredChoices" :key="item.version" :value="item.version" :label="choiceLabel(item)" />
        <ElOption :value="MANUAL" label="手动填写…" />
      </ElSelect>
      <ElInput v-if="typing" id="release-version" v-model="create.typed" class="font-monospace" maxlength="20" placeholder="例如 0.8.0" autocomplete="off" spellcheck="false" />
      <template #hint>
        {{ create.listLoading ? '正在读取 GitHub 发布列表…' : create.listError ? `${create.listError}。` : offeredChoices.length ? '从 GitHub 发布列表选择，或手动填写稳定版 x.y.z。' : 'GitHub 发布列表里的版本都已添加，请手动填写稳定版 x.y.z。' }}
      </template>
    </FormField>
    <FormField label="备注" for="release-create-note" :value="create.note" :max="200">
      <ElInput id="release-create-note" v-model="create.note" maxlength="200" placeholder="例如 先给内部组织试用" />
    </FormField>
    <div class="form-hint">新建后是草稿，谁都收不到；接着设置先发、比例和暂缓，再开始发布。</div>
  </FormDialog>
</template>
