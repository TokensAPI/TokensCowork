<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { request } from '@/core/api'
import { notify } from '@/core/feedback'
import { shell, useRefresh } from '@/core/shell'
import { useRequest } from '@/core/useRequest'
import { ElButton, ElInput, ElTableColumn, ElTabPane, ElTabs } from '@/core/ui'
import { keyLabel, loadKeys, loadOrganizations, loadUsers, organizationLabel, userLabel } from '@/shared/directory'
import { STATES, type MarketPlugin } from '@/shared/plugins'
import { ICONS } from '@/components/icons'
import { NAV } from '../module'
import AppIcon from '@/components/AppIcon.vue'
import PageHeader from '@/components/PageHeader.vue'
import ListCard from '@/components/ListCard.vue'
import GrantsDialog from '@/components/GrantsDialog.vue'
import AccessDialog from '../components/AccessDialog.vue'
import FoldedNames from '@/components/FoldedNames.vue'

/**
 * 插件 → 授权 (#plugin-grants): who may use which restricted plugin, read four ways from the same
 * grants -- per plugin (its organizations, users and Keys; changed in the plugin's 访问范围 dialog),
 * and per organization, user or Key (the plugins it holds; changed in its 授权插件 dialog). Both
 * dialogs are the ones the plugin list and the directories open, so a change made here is the same
 * change made there. Public plugins reach everyone and are only counted; an organization
 * administrator's own switch-offs are on the organization's page.
 */
const view = NAV.pluginGrants
const data = useRequest(async () => {
  const [catalog, orgs, users, keys] = await Promise.all([
    request<{ items: MarketPlugin[] }>('/api/v1/plugins'), loadOrganizations(), loadUsers(), loadKeys(),
  ])
  return { plugins: catalog.items.filter((plugin) => plugin.category !== 'builtin' && plugin.state !== 'deleted'), organizations: orgs.items, users: users.items, keys: keys.items }
})
const plugins = computed(() => data.data.value?.plugins ?? [])
const restricted = computed(() => plugins.value.filter((plugin) => plugin.visibility === 'restricted'))
const publicCount = computed(() => plugins.value.length - restricted.value.length)
const organizations = computed(() => data.data.value?.organizations ?? [])
const users = computed(() => data.data.value?.users ?? [])
const keys = computed(() => data.data.value?.keys ?? [])

const tab = ref<'plugins' | 'organizations' | 'users' | 'keys'>('plugins')
const query = ref('')
const matches = (text: string) => text.toLowerCase().includes(query.value.trim().toLowerCase())
const holding = (test: (plugin: MarketPlugin) => boolean) => restricted.value.filter(test).map((plugin) => plugin.displayName || plugin.id)

const pluginRows = computed(() => restricted.value.filter((plugin) => matches(`${plugin.displayName} ${plugin.package} ${plugin.id}`)))
const organizationRows = computed(() =>
  organizations.value.filter((org) => matches(`${org.name} ${org.id}`)).map((org) => ({ ...org, holds: holding((plugin) => !!plugin.access?.organizations.includes(org.id)) })),
)
const userRows = computed(() =>
  users.value.filter((user) => matches(`${user.name} ${user.id}`)).map((user) => ({ ...user, holds: holding((plugin) => !!plugin.access?.users.includes(user.id)) })),
)
const keyRows = computed(() =>
  keys.value.filter((key) => matches(`${key.label} ${key.apiKey ?? ''}`)).map((key) => ({ ...key, holds: holding((plugin) => !!plugin.access?.keys.includes(key.fingerprint)) })),
)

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
})

const access = ref<InstanceType<typeof AccessDialog>>()
const grants = ref<InstanceType<typeof GrantsDialog>>()
const busy = ref('')
async function openGrants(key: string, path: string, title: string) {
  if (busy.value) return
  busy.value = key
  try {
    await grants.value!.show(path, title)
  } finally {
    busy.value = ''
  }
}
const pluginIndex = computed(() => plugins.value)
const stateOf = (plugin: MarketPlugin) => STATES[plugin.state] ?? STATES.draft!

function beforeUnload(event: BeforeUnloadEvent) {
  if (access.value?.dirty()) event.preventDefault()
}
onMounted(() => {
  void load()
  window.addEventListener('beforeunload', beforeUnload)
})
onBeforeUnmount(() => window.removeEventListener('beforeunload', beforeUnload))
</script>

<template>
  <PageHeader :title="view.title" :description="view.description" />
  <div class="page-body">
    <div class="container-fluid">
      <div class="card mb-3">
        <div class="card-body py-2 d-flex flex-wrap align-items-center gap-2">
          <ElTabs v-model="tab" class="grants-tabs flex-fill">
            <ElTabPane name="plugins" :label="`按插件 (${restricted.length})`" />
            <ElTabPane name="organizations" :label="`按组织 (${organizations.length})`" />
            <ElTabPane name="users" :label="`按用户 (${users.length})`" />
            <ElTabPane name="keys" :label="`按 Key (${keys.length})`" />
          </ElTabs>
          <ElInput v-model="query" class="grants-search" type="search" clearable placeholder="搜索名称或 ID" aria-label="搜索授权">
            <template #prefix><AppIcon :paths="ICONS.search" /></template>
          </ElInput>
        </div>
      </div>

      <section v-show="tab === 'plugins'" aria-label="按插件">
        <ListCard :reset-key="query" :rows="pluginRows" row-key="id" :loading="data.loading.value" :ready="!!data.data.value" :error="data.error.value?.message"
          empty-title="没有受限插件" empty-subtitle="公开插件所有人可见，不需要授权。" @retry="load">
          <ElTableColumn label="插件" min-width="180">
            <template #default="{ row }">
              <RouterLink class="fw-medium text-break plugin-link" :to="`/plugins/${encodeURIComponent(row.id)}`">{{ row.displayName }}</RouterLink>
              <div><span :class="['badge', `bg-${stateOf(row as MarketPlugin)[1]}-lt`]">{{ stateOf(row as MarketPlugin)[0] }}</span></div>
            </template>
          </ElTableColumn>
          <ElTableColumn label="组织" min-width="200">
            <template #default="{ row }"><FoldedNames :names="(row.access?.organizations ?? []).map((id: number) => organizationLabel(organizations, id))" /></template>
          </ElTableColumn>
          <ElTableColumn label="用户" min-width="180">
            <template #default="{ row }"><FoldedNames :names="(row.access?.users ?? []).map((id: number) => userLabel(users, id))" /></template>
          </ElTableColumn>
          <ElTableColumn label="Key" min-width="160">
            <template #default="{ row }"><FoldedNames :names="(row.access?.keys ?? []).map((fingerprint: string) => keyLabel(keys, fingerprint))" /></template>
          </ElTableColumn>
          <ElTableColumn label="操作" align="right" min-width="120">
            <template #default="{ row }">
              <ElButton :aria-label="`${row.displayName} 访问范围`" @click="access!.open(row as MarketPlugin)">访问范围</ElButton>
            </template>
          </ElTableColumn>
          <template #footer>
            <div v-if="data.data.value" class="card-footer text-secondary">
              {{ restricted.length }} 个受限插件，只对「访问范围」里选中的组织（且组织没有自行关闭）、用户或 Key 可见；另有 {{ publicCount }} 个公开插件所有人可见，不列出。
            </div>
          </template>
        </ListCard>
      </section>

      <section v-show="tab === 'organizations'" aria-label="按组织">
        <ListCard :reset-key="query" :rows="organizationRows" row-key="id" :loading="data.loading.value" :ready="!!data.data.value" :error="data.error.value?.message" empty-title="暂无组织" @retry="load">
          <ElTableColumn label="组织" min-width="200">
            <template #default="{ row }">
              <RouterLink class="fw-medium text-break" :to="`/organizations/${row.id}`">{{ row.name }}</RouterLink>
              <span class="text-secondary small"> #{{ row.id }}</span>
              <span v-if="!row.enabled" class="badge bg-secondary-lt ms-1">已停用</span>
            </template>
          </ElTableColumn>
          <ElTableColumn label="组织授权的受限插件" min-width="300">
            <template #default="{ row }"><FoldedNames :names="row.holds" /></template>
          </ElTableColumn>
          <ElTableColumn label="操作" align="right" min-width="120">
            <template #default="{ row }">
              <ElButton :aria-label="`${row.name} 授权插件`" :loading="busy === `org:${row.id}`" @click="openGrants(`org:${row.id}`, `/api/v1/organizations/${row.id}`, organizationLabel(organizations, row.id))">授权插件</ElButton>
            </template>
          </ElTableColumn>
        </ListCard>
      </section>

      <section v-show="tab === 'users'" aria-label="按用户">
        <ListCard :reset-key="query" :rows="userRows" row-key="id" :loading="data.loading.value" :ready="!!data.data.value" :error="data.error.value?.message"
          empty-title="暂无用户" empty-subtitle="在「用户」页添加后可单独授权。" @retry="load">
          <ElTableColumn label="用户" min-width="200">
            <template #default="{ row }">
              <RouterLink class="fw-medium text-break" :to="`/users/${row.id}`">{{ row.name }}</RouterLink>
              <span class="text-secondary small"> #{{ row.id }}</span>
            </template>
          </ElTableColumn>
          <ElTableColumn label="单独授权的受限插件" min-width="300">
            <template #default="{ row }"><FoldedNames :names="row.holds" /></template>
          </ElTableColumn>
          <ElTableColumn label="操作" align="right" min-width="120">
            <template #default="{ row }">
              <ElButton :aria-label="`${userLabel(users, row.id)} 授权插件`" :loading="busy === `user:${row.id}`" @click="openGrants(`user:${row.id}`, `/api/v1/users/${row.id}`, userLabel(users, row.id))">授权插件</ElButton>
            </template>
          </ElTableColumn>
          <template #footer>
            <div v-if="data.data.value" class="card-footer text-secondary">这里只列单独授权给用户的插件；经所属组织得到的，在用户详情里一起列出。</div>
          </template>
        </ListCard>
      </section>

      <section v-show="tab === 'keys'" aria-label="按 Key">
        <ListCard :reset-key="query" :rows="keyRows" row-key="fingerprint" :loading="data.loading.value" :ready="!!data.data.value" :error="data.error.value?.message" empty-title="暂无登记的 Key" @retry="load">
          <ElTableColumn label="Key" min-width="200">
            <template #default="{ row }"><span :class="row.label ? 'fw-medium' : 'text-secondary'">{{ keyLabel(keys, row.fingerprint) }}</span></template>
          </ElTableColumn>
          <ElTableColumn label="单独授权的受限插件" min-width="300">
            <template #default="{ row }"><FoldedNames :names="row.holds" /></template>
          </ElTableColumn>
          <ElTableColumn label="操作" align="right" min-width="120">
            <template #default="{ row }">
              <ElButton :aria-label="`${keyLabel(keys, row.fingerprint)} 授权插件`" :loading="busy === `key:${row.fingerprint}`" @click="openGrants(`key:${row.fingerprint}`, `/api/v1/keys/${row.fingerprint}`, keyLabel(keys, row.fingerprint))">授权插件</ElButton>
            </template>
          </ElTableColumn>
        </ListCard>
      </section>
    </div>
  </div>

  <AccessDialog ref="access" :organizations="organizations" :keys="keys" :users="users" @saved="reload" />
  <GrantsDialog ref="grants" :plugins="pluginIndex" @saved="reload" />
</template>
