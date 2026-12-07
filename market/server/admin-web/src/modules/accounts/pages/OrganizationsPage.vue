<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ApiError, request } from '@/core/api'
import { notify, runAction } from '@/core/feedback'
import { shell, useRefresh } from '@/core/shell'
import { isPlatform, state } from '@/core/session'
import { ElButton, ElCheckbox, ElInput, ElTableColumn } from '@/core/ui'
import { loadOrganizations, organizationLabel, type Organization } from '@/shared/directory'
import { loadPluginIndex, type PluginIndexEntry } from '@/shared/plugins'
import { ICONS } from '@/components/icons'
import { NAV } from '../module'
import AppIcon from '@/components/AppIcon.vue'
import PageHeader from '@/components/PageHeader.vue'
import ListCard from '@/components/ListCard.vue'
import RowActions from '@/components/RowActions.vue'
import FormDialog from '@/components/FormDialog.vue'
import FormField from '@/components/FormField.vue'
import { positiveId } from '@/core/form'
import { confirmAction } from '@/core/confirm'
import GrantsDialog from '@/components/GrantsDialog.vue'
import OrganizationPlugins from '../components/OrganizationPlugins.vue'

/**
 * The Organizations page (#organizations). The platform administrator keeps the directory (sync,
 * register, enable) and opens one organization's detail (#organizations/<id>: what its members are
 * offered, its rollout lists, its recent changes). An
 * organization administrator lands straight on its own organization (「我的组织」) and can only
 * narrow its granted plugins: switch one off, or name the members who see it (none named = every
 * member) -- OrganizationPlugins, the same view the platform opens.
 */
const view = NAV.organizations
const heading = computed(() => (isPlatform.value ? view : { ...view, ...view.as.organization }))

// ── Directory (platform administrator) ─────────────────────────────────────
const items = ref<Organization[]>([])
const syncReady = ref(false)
const plugins = ref<PluginIndexEntry[]>([])
const loaded = ref(false)
const loading = ref(false)
const loadError = ref('')
const query = ref('')
const visible = computed(() => {
  const term = query.value.trim().toLowerCase()
  return items.value.filter((org) => `${org.name} ${org.id}`.toLowerCase().includes(term))
})
const label = (id: number) => organizationLabel(items.value, id)
const note = computed(() =>
  syncReady.value
    ? `共 ${items.value.length} 个组织。同步会从 TokensAPI 补齐新组织、更新名称，不会删除或停用已有组织。`
    : `共 ${items.value.length} 个组织。未配置 TokensAPI 组织名录，只能手动登记。`,
)

// ── The own organization (organization administrator): OrganizationPlugins reads it ──
const shown = computed(() => (isPlatform.value ? null : (state.session?.organizationId ?? null)))
const detail = ref<InstanceType<typeof OrganizationPlugins>>()

/** The directory for the platform, the own organization otherwise. Only the latest load is taken. */
let turn = 0
async function load() {
  const mine = ++turn
  loading.value = true
  loadError.value = ''
  try {
    if (isPlatform.value) {
      const [list, index] = await Promise.all([loadOrganizations(), loadPluginIndex()])
      if (mine !== turn) return false
      items.value = list.items
      syncReady.value = list.syncReady
      plugins.value = index
      shell.counts.organizations = list.items.length
    }
    if (detail.value && !(await detail.value.load())) throw new Error(detail.value.error)
    if (mine !== turn) return false
    loaded.value = true
    shell.lastRefresh = Date.now()
    return true
  } catch (error) {
    if (mine === turn) loadError.value = error instanceof Error ? error.message : String(error)
    return false
  } finally {
    if (mine === turn) loading.value = false
  }
}
async function reload(message: string) {
  if (await load()) notify(message)
  else notify(`${message} 但页面刷新失败：${loadError.value} 请刷新核对，无需重复保存。`, 'error')
}
useRefresh(async () => {
  if (!(await load())) throw new Error(loadError.value || '刷新失败')
})
// The own organization reads itself (OrganizationPlugins); the platform's directory is read here.
onMounted(() => {
  if (isPlatform.value) void load()
  else shell.lastRefresh = Date.now()
})

// ── Row actions ────────────────────────────────────────────────────────────
const busy = ref<string | null>(null)
async function withLock(key: string, fn: () => Promise<unknown>) {
  if (busy.value !== null) return
  busy.value = key
  try {
    await fn()
  } finally {
    busy.value = null
  }
}
const grants = ref<InstanceType<typeof GrantsDialog>>()
const router = useRouter()
const openDetail = (org: Organization) => void router.push(`/organizations/${org.id}`)
function toggleOrg(org: Organization) {
  void withLock(`org:${org.id}`, async () => {
    if (await runAction(() => request(`/api/v1/organizations/${org.id}`, { name: org.name, enabled: !org.enabled }))) await reload(`${org.name} 已${org.enabled ? '停用' : '启用'}。`)
  })
}
const orgMenu = (org: Organization) => [
  { label: '授权插件', run: () => void withLock(`org:${org.id}`, () => grants.value!.show(`/api/v1/organizations/${org.id}`, label(org.id))) },
  { label: '编辑', run: () => edit(org) },
  'divider' as const,
  { label: org.enabled ? '停用' : '启用', danger: org.enabled, run: () => toggleOrg(org) },
]
async function sync() {
  await withLock('sync', async () => {
    let count = 0
    if (await runAction(async () => ((count = (await request<{ count: number }>('/api/v1/organizations/sync', {}, 'POST')).count)))) await reload(`已同步 ${count} 个组织。`)
  })
}

// ── Register / edit ────────────────────────────────────────────────────────
const form = reactive({ open: false, editing: null as Organization | null, id: '' as string | number, name: '', enabled: true, pending: false, error: '', baseline: '' })
const formDraft = () => JSON.stringify([String(form.id).trim(), form.name.trim(), form.enabled])
const formDirty = computed(() => form.open && formDraft() !== form.baseline)
function edit(org: Organization | null = null) {
  Object.assign(form, { open: true, editing: org, id: org?.id ?? '', name: org?.name ?? '', enabled: org?.enabled ?? true, pending: false, error: '' })
  form.baseline = formDraft()
}
async function save() {
  const id = Number(form.id)
  const name = form.name.trim()
  // Switching an organization off stops all its grants and signs its administrators out: asked first.
  if (form.editing?.enabled && !form.enabled && !(await confirmAction({
    title: `停用组织「${name}」？`, ok: '停用组织',
    text: '停用后该组织的组织授权全部暂停，其管理员立即退出且无法登录；单独 Key 授权和用户授权不受影响。可以随时重新启用。',
  }))) return
  form.pending = true
  form.error = ''
  const ok = await runAction(() => request(`/api/v1/organizations/${id}`, { name, enabled: form.enabled }), {
    onError: (message, cause) => {
      if (!(cause instanceof ApiError && cause.status === 401)) form.error = message
    },
  })
  form.pending = false
  if (!ok) return
  form.open = false
  await reload(form.editing ? '组织已保存。' : `${name} 已登记。`)
}
</script>

<template>
  <PageHeader :title="heading.title" :description="heading.description">
    <template v-if="isPlatform" #actions>
      <ElButton @click="edit()">手动登记</ElButton>
      <ElButton v-if="syncReady" type="primary" class="page-primary" :loading="busy === 'sync'" @click="sync">同步组织</ElButton>
    </template>
  </PageHeader>
  <div class="page-body">
    <div class="container-fluid">
      <section aria-label="组织">
        <OrganizationPlugins v-if="shown !== null" ref="detail" :organization-id="shown" />
        <ListCard
          v-else
          :rows="visible"
          :reset-key="query"
          unit="个组织"
          row-key="id"
          :loading="loading"
          :ready="loaded"
          :error="loadError"
          :row-class="(org: Organization) => (busy === `org:${org.id}` ? 'is-busy' : '')"
          :empty-title="items.length ? '没有匹配的组织' : '暂无组织'"
          :empty-subtitle="items.length ? '' : '可同步 TokensAPI 名录或手动登记。'"
          @retry="load"
        >
          <template #toolbar>
            <div class="card-body border-bottom py-3">
              <ElInput v-model="query" type="search" clearable placeholder="搜索组织名称或 ID" aria-label="搜索组织名录">
                <template #prefix><AppIcon :paths="ICONS.search" /></template>
              </ElInput>
            </div>
          </template>
          <ElTableColumn label="组织" min-width="200">
            <template #default="{ row }">
              <RouterLink class="fw-medium text-break" :to="`/organizations/${row.id}`">{{ row.name }}</RouterLink>
              <div v-if="row.hidden" class="text-secondary small">组织管理员关闭了 {{ row.hidden }} 个插件</div>
            </template>
          </ElTableColumn>
          <ElTableColumn label="组织 ID" min-width="100">
            <template #default="{ row }"><span class="font-monospace">{{ row.id }}</span></template>
          </ElTableColumn>
          <ElTableColumn label="组织授权" min-width="110">
            <template #default="{ row }">{{ row.granted ? `${row.granted} 个插件` : '—' }}</template>
          </ElTableColumn>
          <ElTableColumn label="状态" min-width="90">
            <template #default="{ row }"><span :class="['badge', row.enabled ? 'bg-green-lt' : 'bg-secondary-lt']">{{ row.enabled ? '启用' : '已停用' }}</span></template>
          </ElTableColumn>
          <ElTableColumn label="操作" align="right" min-width="200">
            <template #default="{ row }">
              <RowActions :name="row.name" :primary="{ label: '查看', run: () => openDetail(row as Organization) }" :more="orgMenu(row as Organization)" :disabled="busy !== null && busy !== `org:${row.id}`" :primary-busy="busy === `org:${row.id}`" />
            </template>
          </ElTableColumn>
          <template #footer>
            <div v-if="loaded" class="card-footer text-secondary">{{ note }}</div>
          </template>
        </ListCard>
      </section>
    </div>
  </div>

  <FormDialog :open="form.open" id="org-dialog" :title="form.editing ? '编辑组织' : '登记组织'" close-label="关闭组织编辑" submit-label="保存组织" :pending="form.pending" :error="form.error"
    :dirty="formDirty" @submit="save" @close="form.open = false">
    <FormField label="TokensAPI 组织 ID" for="organization-id" :value="form.id" required :check="positiveId('组织 ID')" hint="组织 ID 保存后不可修改。">
      <ElInput id="organization-id" v-model="form.id" inputmode="numeric" maxlength="16" :readonly="!!form.editing" />
    </FormField>
    <FormField label="组织名称" for="organization-name" :value="form.name" required :max="200">
      <ElInput id="organization-name" v-model="form.name" maxlength="200" />
    </FormField>
    <ElCheckbox v-model="form.enabled">启用此组织</ElCheckbox>
    <div class="form-hint">停用后该组织的组织授权全部暂停、其管理员无法登录；单独 Key 授权不受影响。</div>
  </FormDialog>

  <GrantsDialog ref="grants" :plugins="plugins" @saved="reload" />
</template>
