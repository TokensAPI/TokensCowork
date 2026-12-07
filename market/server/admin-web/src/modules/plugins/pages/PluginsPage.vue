<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { useRouter } from 'vue-router'
import { request } from '@/core/api'
import { notify, runAction } from '@/core/feedback'
import { shell, useRefresh } from '@/core/shell'
import { loadKeys, loadOrganizations, loadUsers, organizationLabel, userLabel, type MarketUser, type Organization } from '@/shared/directory'
import { STATES, type MarketPlugin, type PluginCounts } from '@/shared/plugins'
import { ICONS } from '@/components/icons'
import { NAV } from '../module'
import type { MarketKey } from '@/shared/directory'
import { ElButton, ElButtonGroup, ElInput, ElOption, ElSelect, ElTable, ElTableColumn, ElTabPane, ElTabs } from '@/core/ui'
import AppIcon from '@/components/AppIcon.vue'
import PageHeader from '@/components/PageHeader.vue'
import DataPager from '@/components/DataPager.vue'
import RowActions, { type RowAction } from '@/components/RowActions.vue'
import IconDialog from '@/modules/plugins/components/IconDialog.vue'
import PluginAvatar from '@/modules/plugins/components/PluginAvatar.vue'
import AccessDialog from '@/modules/plugins/components/AccessDialog.vue'
import CatalogDialog from '@/modules/plugins/components/CatalogDialog.vue'
import LifecycleDialog, { type Operation } from '@/modules/plugins/components/LifecycleDialog.vue'
import NotesDialog from '@/modules/plugins/components/NotesDialog.vue'

/**
 * The plugin page (#plugins): status tabs with their counts, the
 * filter bar (search, type, scope, reset), one server page shown as a table (default) or as cards,
 * and the pager. 「全部」 holds the product's built-in components (read-only) as well as the market's
 * own plugins, so 全部 = 内置 + 已上架 + 草稿 + 已下架. Editing the metadata, the access scope, the
 * icon, the release notes of each version and the state each has its dialog; a plugin installed from npm also
 * opens its 版本发布 (staged rollout, PluginReleasesPage). Only the latest list asked for is shown.
 */
const VIEW_KEY = 'tokenscowork-market-plugin-view'
const view = NAV.plugins
const STAGES = [['all', '全部'], ['published', '已上架'], ['draft', '草稿'], ['archived', '已下架'], ['deleted', '回收站']] as const

// The table/cards choice is a per-browser convenience: storage may be blocked, and then it is not kept.
function savedView() {
  try {
    return localStorage.getItem(VIEW_KEY) === 'cards' ? 'cards' : 'table'
  } catch {
    return 'table'
  }
}
const layout = ref<'table' | 'cards'>(savedView())
function setLayout(next: 'table' | 'cards') {
  layout.value = next
  try {
    localStorage.setItem(VIEW_KEY, next)
  } catch {}
}

// ── Filters and the page ───────────────────────────────────────────────────
const stage = ref<string>('all')
const search = ref('')
const kind = ref('all')
const visibility = ref('all')
const page = ref(1)
const pageSize = ref(20)
const total = ref(0)
const counts = ref<PluginCounts | null>(null)
const items = shallowRef<MarketPlugin[]>([])
const organizations = ref<Organization[]>([])
const keys = ref<MarketKey[]>([])
const users = ref<MarketUser[]>([])
const loading = ref(false)
const loaded = ref(false)
let turn = 0

const filters = () => {
  const q = search.value.trim()
  return { stage: stage.value, ...(kind.value !== 'all' ? { kind: kind.value } : {}), ...(visibility.value !== 'all' ? { visibility: visibility.value } : {}), ...(q ? { q } : {}) }
}
/** One page from the server. A slower answer to an older query never overwrites a newer one. */
async function loadList() {
  const mine = ++turn
  loading.value = true
  try {
    const result = await request<{ items: MarketPlugin[]; total: number; counts: PluginCounts; page: number; pageSize: number }>(
      '/api/v1/plugins?' + new URLSearchParams({ ...filters(), page: String(page.value), pageSize: String(pageSize.value) }),
    )
    if (mine !== turn) return
    items.value = result.items
    total.value = result.total
    counts.value = result.counts
    // The server answers a page past the end with the last page; follow it.
    page.value = result.page
    pageSize.value = result.pageSize
    loaded.value = true
    shell.counts.plugins = result.counts.all
    shell.lastRefresh = Date.now()
  } finally {
    if (mine === turn) loading.value = false
  }
}
/** The directories the scope column and the access dialog name, then the page. */
async function load() {
  const [orgs, keyList, userList] = await Promise.all([loadOrganizations(), loadKeys(), loadUsers()])
  organizations.value = orgs.items
  keys.value = keyList.items
  users.value = userList.items
  await loadList()
}
async function reload(message: string) {
  try {
    await load()
    notify(message)
  } catch (error) {
    notify(`${message} 但页面刷新失败：${error instanceof Error ? error.message : String(error)} 请刷新核对，无需重复保存。`, 'error')
  }
}
const read = (fn: () => Promise<unknown>) => runAction(fn)
// Every filter change starts again from page 1; paging keeps the filters.
function refilter() {
  page.value = 1
  void read(loadList)
}
const onTab = (name: string | number) => setStage(String(name))
function setStage(next: string) {
  if (next === stage.value) return
  stage.value = next
  refilter()
}
// Typing searches on the server after a short pause.
let searchTimer: ReturnType<typeof setTimeout> | undefined
function onSearch() {
  clearTimeout(searchTimer)
  searchTimer = setTimeout(() => {
    page.value = 1
    void read(loadList)
  }, 300)
}
function reset() {
  clearTimeout(searchTimer)
  stage.value = 'all'
  search.value = ''
  kind.value = 'all'
  visibility.value = 'all'
  refilter()
}
const go = (target: number) => {
  page.value = target
  void read(loadList)
}
const setPageSize = (size: number) => {
  pageSize.value = size
  refilter()
}
const kindNames = computed(() => ({ all: '全部类型', market: counts.value ? `市场插件 (${counts.value.market})` : '市场插件', builtin: counts.value ? `内置组件 (${counts.value.builtin})` : '内置组件' }))

// ── Cells ──────────────────────────────────────────────────────────────────
// A table cell's row is Element Plus's untyped row; each helper takes it and reads it as the plugin it is.
const builtin = (row: object, p = row as MarketPlugin) => p.category === 'builtin'
const restricted = (row: object, p = row as MarketPlugin) => !builtin(p) && p.visibility === 'restricted'
const stateOf = (row: object, p = row as MarketPlugin) => STATES[p.state] ?? STATES.draft!
const versionText = (row: object, p = row as MarketPlugin) => 'v' + (p.npm && p.state === 'published' ? p.npmLatestVersion || 'npm 暂无可用稳定版' : p.version)
const versionNote = (row: object, p = row as MarketPlugin) => (builtin(p) ? `产品 ${p.productVersion} 内置` : p.npm ? '自动跟随 npm latest' : '固定版本')
const scopeTitle = (row: object, p = row as MarketPlugin) =>
  restricted(p) ? [...(p.access?.organizations ?? []).map((id) => organizationLabel(organizations.value, id)), ...(p.access?.users ?? []).map((id) => userLabel(users.value, id))].join('、') : undefined
const disabledOrgs = (row: object, p = row as MarketPlugin) => (p.access?.organizations ?? []).filter((id) => !organizations.value.find((org) => org.id === id)?.enabled).length

// ── Actions ────────────────────────────────────────────────────────────────
const catalog = ref<InstanceType<typeof CatalogDialog>>()
const access = ref<InstanceType<typeof AccessDialog>>()
const icons = ref<InstanceType<typeof IconDialog>>()
const lifecycle = ref<InstanceType<typeof LifecycleDialog>>()
const notes = ref<InstanceType<typeof NotesDialog>>()
const router = useRouter()
/** The plugin's own page (按插件看). */
const detailPath = (row: object, p = row as MarketPlugin) => `/plugins/${encodeURIComponent(p.id)}`
const releasesOf = (p: MarketPlugin) => () => void router.push(`/plugins/${encodeURIComponent(p.id)}/releases`)
const transition = (p: MarketPlugin, operation: Operation) => () => lifecycle.value!.open(p, operation, !restricted(p))
function primaryFor(row: object, p = row as MarketPlugin): RowAction {
  return p.state === 'deleted' ? { label: '恢复草稿', run: transition(p, 'restore') } : { label: '编辑资料', run: () => catalog.value!.open(p) }
}
function moreFor(row: object, p = row as MarketPlugin): (RowAction | 'divider')[] {
  if (p.state === 'deleted') return [{ label: '彻底删除', run: transition(p, 'purge'), danger: true }]
  const lifecycleItems = p.state === 'published'
    ? [{ label: '下架', run: transition(p, 'archive') }]
    : [{ label: '上架', run: transition(p, 'publish') }, { label: '移入回收站', run: transition(p, 'trash'), danger: true }]
  return [{ label: '访问范围', run: () => access.value!.open(p) }, { label: '图标', run: () => icons.value!.open(p) }, { label: '更新说明', run: () => void notes.value!.open(p) },
    ...(p.npm ? [{ label: '版本发布', run: releasesOf(p) }] : []), 'divider', ...lifecycleItems]
}

// Leaving the page with unsaved edits in a dialog asks first.
function beforeUnload(event: BeforeUnloadEvent) {
  if (access.value?.dirty() || catalog.value?.dirty() || notes.value?.dirty()) {
    event.preventDefault()
    event.returnValue = ''
  }
}
useRefresh(load)
onMounted(() => {
  window.addEventListener('beforeunload', beforeUnload)
  void read(load)
})
onBeforeUnmount(() => {
  clearTimeout(searchTimer)
  window.removeEventListener('beforeunload', beforeUnload)
})
</script>

<template>
  <PageHeader :title="view.title" :description="view.description">
    <template #actions>
      <ElButton type="primary" class="page-primary" @click="catalog!.open()"><AppIcon :paths="ICONS.plus" />新建插件</ElButton>
    </template>
  </PageHeader>
  <div class="page-body">
    <div class="container-fluid">
      <section aria-label="插件">
        <div class="card">
          <div class="card-header flex-wrap gap-2 plugin-tabs-header">
            <ElTabs :model-value="stage" class="plugin-stage-tabs flex-fill" aria-label="插件状态" @tab-change="onTab">
              <ElTabPane v-for="[id, name] in STAGES" :key="id" :name="id">
                <template #label>{{ name }}<span class="badge ms-2">{{ counts ? counts[id] : '—' }}</span></template>
              </ElTabPane>
            </ElTabs>
            <ElButtonGroup class="card-actions" role="group" aria-label="列表视图">
              <ElButton size="small" :type="layout === 'table' ? 'primary' : 'default'" :plain="layout === 'table'" :aria-pressed="layout === 'table'" @click="setLayout('table')"><AppIcon :paths="ICONS.table" />表格</ElButton>
              <ElButton size="small" :type="layout === 'cards' ? 'primary' : 'default'" :plain="layout === 'cards'" :aria-pressed="layout === 'cards'" @click="setLayout('cards')"><AppIcon :paths="ICONS.cards" />卡片</ElButton>
            </ElButtonGroup>
          </div>
          <div class="card-body border-bottom py-3">
            <div class="row g-2 align-items-center">
              <div class="col-12 col-md">
                <ElInput v-model="search" type="search" clearable placeholder="搜索名称、包名、ID 或简介" aria-label="搜索插件" @input="onSearch" @clear="onSearch">
                  <template #prefix><AppIcon :paths="ICONS.search" /></template>
                </ElInput>
              </div>
              <div class="col-6 col-md-auto">
                <ElSelect id="plugin-kind" v-model="kind" class="filter-select" aria-label="插件类型" @change="refilter">
                  <ElOption value="all" :label="kindNames.all" />
                  <ElOption value="market" :label="kindNames.market" />
                  <ElOption value="builtin" :label="kindNames.builtin" />
                </ElSelect>
              </div>
              <div class="col-6 col-md-auto">
                <ElSelect id="plugin-visibility" v-model="visibility" class="filter-select" aria-label="访问范围" @change="refilter">
                  <ElOption value="all" label="全部访问范围" />
                  <ElOption value="public" label="公开" />
                  <ElOption value="restricted" label="受限" />
                </ElSelect>
              </div>
              <div class="col-12 col-md-auto">
                <ElButton class="w-100 filter-reset" @click="reset">重置</ElButton>
              </div>
            </div>
          </div>
          <div v-if="loading && loaded" class="progress progress-sm rounded-0 list-loading" aria-hidden="true"><div class="progress-bar progress-bar-indeterminate"></div></div>
          <div v-if="layout === 'table' && items.length" class="table-host" :aria-busy="loading || undefined">
            <ElTable :data="items" row-key="id" table-layout="auto">
              <ElTableColumn label="插件" min-width="240">
                <template #default="{ row: p }">
                  <div class="d-flex align-items-center gap-2 min-w-0">
                    <PluginAvatar :name="p.displayName" :icon="p.icon" />
                    <div class="min-w-0">
                      <RouterLink v-if="!builtin(p)" class="fw-medium text-break plugin-link" :to="detailPath(p)">{{ p.displayName }}</RouterLink>
                      <div v-else class="fw-medium text-break">{{ p.displayName }}</div>
                      <div class="text-secondary small text-break">{{ p.package }}</div>
                    </div>
                  </div>
                </template>
              </ElTableColumn>
              <ElTableColumn label="版本" min-width="150">
                <template #default="{ row: p }">
                  <div>{{ versionText(p) }}</div>
                  <div class="text-secondary small">{{ versionNote(p) }}</div>
                </template>
              </ElTableColumn>
              <ElTableColumn label="状态" min-width="90">
                <template #default="{ row: p }"><span :class="['badge', `bg-${stateOf(p)[1]}-lt`]">{{ stateOf(p)[0] }}</span></template>
              </ElTableColumn>
              <ElTableColumn label="访问范围" min-width="200">
                <template #default="{ row: p }">
                  <div :title="scopeTitle(p)">
                    <template v-if="builtin(p)"><span class="badge bg-azure-lt">所有人</span><div class="text-secondary small">随应用安装，不可卸载</div></template>
                    <template v-else-if="!restricted(p)"><span class="badge bg-green-lt">公开</span><div class="text-secondary small">{{ p.state === 'published' ? '所有人可见' : '上架后所有人可见' }}</div></template>
                    <template v-else>
                      <span class="badge bg-yellow-lt">受限</span>
                      <div class="text-secondary small">{{ p.access?.organizations.length ?? 0 }} 个组织 · {{ p.access?.keys.length ?? 0 }} 个 Key · {{ p.access?.users.length ?? 0 }} 个用户</div>
                      <div v-if="disabledOrgs(p)" class="text-warning small">{{ disabledOrgs(p) }} 个组织已停用</div>
                    </template>
                  </div>
                </template>
              </ElTableColumn>
              <ElTableColumn label="操作" align="right" min-width="190">
                <template #default="{ row: p }">
                  <span v-if="builtin(p)" class="text-secondary small text-nowrap">由产品清单管理</span>
                  <RowActions v-else :name="p.displayName" :primary="primaryFor(p)" :more="moreFor(p)" />
                </template>
              </ElTableColumn>
            </ElTable>
          </div>
          <div v-if="layout === 'cards' && items.length" class="card-body plugin-cards">
            <div v-for="p in items" :key="p.id" class="card card-sm">
              <div class="card-body">
                <div class="d-flex align-items-start gap-2 mb-2">
                  <PluginAvatar :name="p.displayName" :icon="p.icon" />
                  <div class="min-w-0 flex-fill">
                    <RouterLink v-if="!builtin(p)" class="fw-medium text-break plugin-link" :to="detailPath(p)">{{ p.displayName }}</RouterLink>
                    <div v-else class="fw-medium text-break">{{ p.displayName }}</div>
                    <div class="text-secondary small text-break">{{ p.package }}</div>
                  </div>
                  <span :class="['badge', `bg-${stateOf(p)[1]}-lt`]">{{ stateOf(p)[0] }}</span>
                </div>
                <p class="text-secondary small plugin-summary" :title="p.summary || undefined">{{ p.summary || '—' }}</p>
                <div :title="scopeTitle(p)">
                  <template v-if="builtin(p)"><span class="badge bg-azure-lt">所有人</span><div class="text-secondary small">随应用安装，不可卸载</div></template>
                  <template v-else-if="!restricted(p)"><span class="badge bg-green-lt">公开</span><div class="text-secondary small">{{ p.state === 'published' ? '所有人可见' : '上架后所有人可见' }}</div></template>
                  <template v-else>
                    <span class="badge bg-yellow-lt">受限</span>
                    <div class="text-secondary small">{{ p.access?.organizations.length ?? 0 }} 个组织 · {{ p.access?.keys.length ?? 0 }} 个 Key · {{ p.access?.users.length ?? 0 }} 个用户</div>
                    <div v-if="disabledOrgs(p)" class="text-warning small">{{ disabledOrgs(p) }} 个组织已停用</div>
                  </template>
                </div>
              </div>
              <div class="card-footer d-flex align-items-center flex-wrap gap-2">
                <div class="me-auto small">
                  <div>{{ versionText(p) }}</div>
                  <div class="text-secondary small">{{ versionNote(p) }}</div>
                </div>
                <span v-if="builtin(p)" class="text-secondary small text-nowrap">由产品清单管理</span>
                <RowActions v-else :name="p.displayName" :primary="primaryFor(p)" :more="moreFor(p)" />
              </div>
            </div>
          </div>
          <div v-if="loaded && !items.length" class="empty">
            <p class="empty-title">没有匹配的插件</p>
            <p class="empty-subtitle text-secondary">换个关键词，或重置筛选条件。</p>
          </div>
          <div v-else-if="!loaded && loading" class="empty" role="status"><p class="empty-title text-secondary">正在加载…</p></div>
          <DataPager :page="page" :page-size="pageSize" :total="total" label="插件列表分页" size-label="每页插件数" @go="go" @size="setPageSize" />
        </div>
      </section>
    </div>
  </div>

  <CatalogDialog ref="catalog" @saved="reload" />
  <AccessDialog ref="access" :organizations="organizations" :keys="keys" :users="users" @saved="reload" />
  <IconDialog ref="icons" @saved="reload" />
  <LifecycleDialog ref="lifecycle" @saved="reload" />
  <NotesDialog ref="notes" />
</template>
