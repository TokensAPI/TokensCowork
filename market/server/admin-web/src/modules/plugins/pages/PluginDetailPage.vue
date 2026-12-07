<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { request } from '@/core/api'
import { notify } from '@/core/feedback'
import { formatTime, shell, useRefresh } from '@/core/shell'
import { useRequest } from '@/core/useRequest'
import { ElButton, ElTabPane, ElTabs } from '@/core/ui'
import { keyLabel, loadKeys, loadOrganizations, loadUsers, organizationLabel, userLabel } from '@/shared/directory'
import { STATES, type MarketPlugin } from '@/shared/plugins'
import RowActions, { type RowAction } from '@/components/RowActions.vue'
import PluginAvatar from '../components/PluginAvatar.vue'
import CatalogDialog from '../components/CatalogDialog.vue'
import AccessDialog from '../components/AccessDialog.vue'
import FoldedList from '@/components/FoldedList.vue'
import IconDialog from '../components/IconDialog.vue'
import LifecycleDialog, { type Operation } from '../components/LifecycleDialog.vue'
import PluginNotesList from '../components/PluginNotesList.vue'
import PluginReleasesPage from './PluginReleasesPage.vue'
import DocsPage from './DocsPage.vue'

/**
 * One plugin, from every angle at one address (#plugins/<id>[/<tab>]): 概览 (its metadata, state,
 * version and scope), 授权 (who may use it), 版本发布 (its staged rollout -- the same page as before,
 * at the same address #plugins/<id>/releases[/<version>]), 更新说明 (each version's notes) and 文档
 * (its documentation). Every change goes through the dialog the plugin list uses for it, so the
 * list, the overviews and this page always say the same after a refresh. An opened version of the
 * rollout is a page of its own (with its own way back), so the header and tabs step aside for it.
 */
const TABS = [['overview', '概览'], ['grants', '授权'], ['releases', '版本发布'], ['notes', '更新说明'], ['docs', '文档']] as const
type Tab = (typeof TABS)[number][0]
const route = useRoute()
const router = useRouter()
const pluginId = computed(() => String(route.params.plugin ?? ''))
const tab = computed<Tab>(() => (TABS.some(([id]) => id === route.params.tab) ? (route.params.tab as Tab) : 'overview'))
const versionOpen = computed(() => tab.value === 'releases' && typeof route.params.release === 'string' && !!route.params.release)
const base = computed(() => `/plugins/${encodeURIComponent(pluginId.value)}`)
const pick = (next: string | number) => void router.push(next === 'overview' ? base.value : `${base.value}/${next}`)

const data = useRequest(async () => {
  const [plugin, orgs, users, keys] = await Promise.all([
    request<MarketPlugin>(`/api/v1/plugins/${encodeURIComponent(pluginId.value)}`), loadOrganizations(), loadUsers(), loadKeys(),
  ])
  return { plugin, organizations: orgs.items, users: users.items, keys: keys.items }
})
const plugin = computed(() => data.data.value?.plugin ?? null)
const organizations = computed(() => data.data.value?.organizations ?? [])
const users = computed(() => data.data.value?.users ?? [])
const keys = computed(() => data.data.value?.keys ?? [])

// The open tab's own content reads itself; 刷新 reads it again with the plugin.
const releases = ref<InstanceType<typeof PluginReleasesPage>>()
const notesList = ref<InstanceType<typeof PluginNotesList>>()
const docsPage = ref<InstanceType<typeof DocsPage>>()
async function load() {
  const ok = await data.run()
  if (ok) shell.lastRefresh = Date.now()
  return ok
}
async function reload(message: string) {
  if (await load()) notify(message)
  else notify(`${message} 但页面刷新失败：${data.error.value?.message ?? ''} 请刷新核对，无需重复保存。`, 'error')
}
useRefresh(async () => {
  if (!(await load())) throw data.error.value ?? new Error('刷新失败')
  if (tab.value === 'releases') await releases.value?.load()
  if (tab.value === 'notes') await notesList.value?.load()
  if (tab.value === 'docs') await docsPage.value?.load()
})
watch(pluginId, (id, old) => {
  if (id && id !== old) void load()
})

// ── What is shown ──────────────────────────────────────────────────────────
const stateOf = (p: MarketPlugin) => STATES[p.state] ?? STATES.draft!
const restricted = computed(() => plugin.value?.visibility === 'restricted')
const versionText = (p: MarketPlugin) => `v${p.version}`
const versionNote = (p: MarketPlugin) => (p.npm ? (p.registry === 'tokenscowork' ? '自建 Registry · 自动跟随 latest' : 'npm · 自动跟随 latest') : `固定版本${p.installSource?.commit ? ` · ${p.installSource.commit.slice(0, 7)}` : ''}`)
const grantedOrganizations = computed(() => (plugin.value?.access?.organizations ?? []).map((id) => ({ id, label: organizationLabel(organizations.value, id), enabled: organizations.value.find((org) => org.id === id)?.enabled ?? false })))
const grantedUsers = computed(() => (plugin.value?.access?.users ?? []).map((id) => ({ id, label: userLabel(users.value, id) })))
const grantedKeys = computed(() => (plugin.value?.access?.keys ?? []).map((fingerprint) => keyLabel(keys.value, fingerprint)))

// ── Changes: the plugin list's dialogs ─────────────────────────────────────
const catalog = ref<InstanceType<typeof CatalogDialog>>()
const access = ref<InstanceType<typeof AccessDialog>>()
const icons = ref<InstanceType<typeof IconDialog>>()
const lifecycle = ref<InstanceType<typeof LifecycleDialog>>()
const transition = (p: MarketPlugin, operation: Operation) => () => lifecycle.value!.open(p, operation, p.visibility !== 'restricted')
function primaryFor(p: MarketPlugin): RowAction {
  return p.state === 'deleted' ? { label: '恢复草稿', run: transition(p, 'restore') } : { label: '编辑资料', run: () => catalog.value!.open(p), className: 'primary' }
}
function moreFor(p: MarketPlugin): (RowAction | 'divider')[] {
  if (p.state === 'deleted') return [{ label: '彻底删除', run: transition(p, 'purge'), danger: true }]
  const lifecycleItems = p.state === 'published'
    ? [{ label: '下架', run: transition(p, 'archive') }]
    : [{ label: '上架', run: transition(p, 'publish') }, { label: '移入回收站', run: transition(p, 'trash'), danger: true }]
  return [{ label: '访问范围', run: () => access.value!.open(p) }, { label: '图标', run: () => icons.value!.open(p) }, 'divider', ...lifecycleItems]
}
// A purged plugin is gone; its address has nothing left to show.
async function lifecycleSaved(message: string) {
  if (message.startsWith('彻底删除')) {
    notify(message)
    await router.push('/plugins')
    return
  }
  await reload(message)
}

function beforeUnload(event: BeforeUnloadEvent) {
  if (access.value?.dirty() || catalog.value?.dirty() || notesList.value?.dirty() || releases.value?.dirty()) event.preventDefault()
}
onMounted(() => {
  void load()
  window.addEventListener('beforeunload', beforeUnload)
})
onBeforeUnmount(() => window.removeEventListener('beforeunload', beforeUnload))
</script>

<template>
  <template v-if="!versionOpen">
    <div class="page-header d-print-none">
      <div class="container-fluid">
        <RouterLink class="d-inline-block mb-2 small" to="/plugins">← 插件列表</RouterLink>
        <div class="d-flex flex-wrap align-items-center gap-3">
          <PluginAvatar v-if="plugin" :name="plugin.displayName || plugin.id" :icon="plugin.icon" />
          <div class="min-w-0 flex-fill">
            <div class="page-pretitle">插件</div>
            <div class="d-flex flex-wrap align-items-center gap-2">
              <h2 class="page-title text-break">{{ plugin?.displayName || pluginId }}</h2>
              <span v-if="plugin" :class="['badge', `bg-${stateOf(plugin)[1]}-lt`]">{{ stateOf(plugin)[0] }}</span>
              <span v-if="plugin" :class="['badge', restricted ? 'bg-yellow-lt' : 'bg-green-lt']">{{ restricted ? '受限' : '公开' }}</span>
            </div>
            <div v-if="plugin" class="text-secondary mt-1 font-monospace text-break">{{ plugin.package }}</div>
          </div>
          <RowActions v-if="plugin" :name="plugin.displayName" :primary="primaryFor(plugin)" :more="moreFor(plugin)" />
        </div>
        <ElTabs :model-value="tab" class="plugin-detail-tabs mt-3" @tab-change="pick">
          <ElTabPane v-for="[id, label] in TABS" :key="id" :name="id" :label="label" />
        </ElTabs>
      </div>
    </div>
  </template>

  <div v-if="!plugin && tab !== 'releases'" class="page-body">
    <div class="container-fluid">
      <div class="card">
        <div class="empty" :role="data.error.value ? 'alert' : 'status'">
          <p class="empty-title" :class="!data.error.value && 'text-secondary'">{{ data.error.value ? '加载失败' : '正在加载…' }}</p>
          <p v-if="data.error.value" class="empty-subtitle text-secondary text-break">{{ data.error.value.message }}</p>
          <div v-if="data.error.value" class="empty-action"><ElButton @click="load">重试</ElButton></div>
        </div>
      </div>
    </div>
  </div>

  <!-- 概览 -->
  <div v-else-if="tab === 'overview' && plugin" class="page-body">
    <div class="container-fluid">
      <div class="row g-3">
        <div class="col-lg-8">
          <section class="card h-100" aria-labelledby="plugin-basics-title">
            <div class="card-header"><h3 id="plugin-basics-title" class="card-title">基本信息</h3></div>
            <div class="card-body">
              <dl class="row mb-0 plugin-facts">
                <dt class="col-sm-3">插件 ID</dt><dd class="col-sm-9 font-monospace text-break">{{ plugin.id }}</dd>
                <dt class="col-sm-3">简介</dt><dd class="col-sm-9 text-break">{{ plugin.summary || '—' }}</dd>
                <dt class="col-sm-3">版本</dt><dd class="col-sm-9">{{ versionText(plugin) }} <span class="text-secondary small">· {{ versionNote(plugin) }}</span></dd>
                <dt class="col-sm-3">代码仓库</dt>
                <dd class="col-sm-9 text-break"><a v-if="plugin.repository" :href="plugin.repository" target="_blank" rel="noopener noreferrer">{{ plugin.repository }}</a><template v-else>—</template></dd>
                <dt class="col-sm-3">状态</dt><dd class="col-sm-9">{{ stateOf(plugin)[0] }}</dd>
                <dt class="col-sm-3">修订号</dt><dd class="col-sm-9">{{ plugin.revision }}</dd>
              </dl>
            </div>
          </section>
        </div>
        <div class="col-lg-4">
          <section class="card h-100" aria-labelledby="plugin-scope-title">
            <div class="card-header"><h3 id="plugin-scope-title" class="card-title">谁能用</h3></div>
            <div class="card-body">
              <p v-if="!restricted" class="mb-2">公开：{{ plugin.state === 'published' ? '所有人可见' : '上架后所有人可见' }}。</p>
              <p v-else class="mb-2">受限：{{ grantedOrganizations.length }} 个组织 · {{ grantedUsers.length }} 个用户 · {{ grantedKeys.length }} 个 Key。</p>
              <ElButton size="small" @click="pick('grants')">查看授权</ElButton>
              <hr class="my-3" />
              <div class="d-flex flex-column gap-2">
                <a href="#" class="small" @click.prevent="pick('releases')">版本发布 →</a>
                <a href="#" class="small" @click.prevent="pick('notes')">更新说明 →</a>
                <a href="#" class="small" @click.prevent="pick('docs')">使用文档 →</a>
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>
  </div>

  <!-- 授权 -->
  <div v-else-if="tab === 'grants' && plugin" class="page-body">
    <div class="container-fluid">
      <section class="card" aria-labelledby="plugin-grants-title">
        <div class="card-header">
          <div>
            <h3 id="plugin-grants-title" class="card-title">授权</h3>
            <div class="card-subtitle">{{ restricted ? '受限插件只对下面的组织（且组织没有自行关闭）、用户或 Key 可见，任一命中即可。' : '公开插件所有人可见；下面的授权保留，改为受限后起作用。' }}</div>
          </div>
          <div class="card-actions"><ElButton type="primary" :aria-label="`${plugin.displayName} 访问范围`" @click="access!.open(plugin)">修改访问范围</ElButton></div>
        </div>
        <div class="card-body">
          <div class="row g-3">
            <div class="col-md-4">
              <h4 class="scope-title">组织（{{ grantedOrganizations.length }}）</h4>
              <FoldedList v-if="grantedOrganizations.length" :items="grantedOrganizations" class="list-unstyled mb-0 grant-names">
                <template #default="{ item: org }"><RouterLink :to="`/organizations/${org.id}`">{{ org.label }}</RouterLink><span v-if="!org.enabled" class="badge bg-secondary-lt ms-1">已停用</span></template>
              </FoldedList>
              <p v-else class="text-secondary mb-0">无</p>
            </div>
            <div class="col-md-4">
              <h4 class="scope-title">用户（{{ grantedUsers.length }}）</h4>
              <FoldedList v-if="grantedUsers.length" :items="grantedUsers" class="list-unstyled mb-0 grant-names">
                <template #default="{ item: user }"><RouterLink :to="`/users/${user.id}`">{{ user.label }}</RouterLink></template>
              </FoldedList>
              <p v-else class="text-secondary mb-0">无</p>
            </div>
            <div class="col-md-4">
              <h4 class="scope-title">Key（{{ grantedKeys.length }}）</h4>
              <FoldedList v-if="grantedKeys.length" :items="grantedKeys" class="list-unstyled mb-0 grant-names"><template #default="{ item }">{{ item }}</template></FoldedList>
              <p v-else class="text-secondary mb-0">无</p>
            </div>
          </div>
        </div>
        <div class="card-footer text-secondary small">访问范围控制本市场的展示与自建 Registry 下载；组织管理员可在「我的组织」对本组织关闭或只给指定成员。最后更新：{{ shell.lastRefresh ? formatTime(shell.lastRefresh) : '—' }}</div>
      </section>
    </div>
  </div>

  <!-- 版本发布：插件原有的版本发布页，嵌在这里 -->
  <PluginReleasesPage v-else-if="tab === 'releases'" ref="releases" embedded />

  <!-- 更新说明 -->
  <div v-else-if="tab === 'notes' && plugin" class="page-body">
    <div class="container-fluid">
      <PluginNotesList ref="notesList" :plugin="plugin" />
    </div>
  </div>

  <!-- 文档 -->
  <DocsPage v-else-if="tab === 'docs' && plugin" ref="docsPage" :plugin="plugin.id" />

  <CatalogDialog ref="catalog" @saved="reload" />
  <AccessDialog ref="access" :organizations="organizations" :keys="keys" :users="users" @saved="reload" />
  <IconDialog ref="icons" @saved="reload" />
  <LifecycleDialog ref="lifecycle" @saved="lifecycleSaved" />
</template>
