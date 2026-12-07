<script setup lang="ts">
import { computed, reactive, ref, shallowRef, watch } from 'vue'
import { ApiError, request } from '@/core/api'
import { notify, runAction } from '@/core/feedback'
import { confirmAction } from '@/core/confirm'
import { ElTableColumn } from '@/core/ui'
import { userItem, type PickerItem, type PickerSelection, type PickerTab } from '@/shared/picker'
import type { Organization } from '@/shared/directory'
import ListCard from '@/components/ListCard.vue'
import RowActions from '@/components/RowActions.vue'
import FormDialog from '@/components/FormDialog.vue'
import EntityPicker from '@/components/EntityPicker.vue'

/**
 * What one organization's members are offered (GET /api/v1/organizations/{id}/plugins): every plugin
 * they can use, where it comes from, and who in the organization sees it. A plugin the platform
 * granted to the organization can be switched off for it, or narrowed to named members (none named
 * = every member) -- the organization administrator's own page (「我的组织」), and the platform's view
 * of an organization. Reads on mount and on `organizationId` changes; load() reads again.
 */
export interface OrgPlugin {
  id: string
  displayName: string
  package: string
  source: string
  switchable: boolean
  enabled: boolean
  visible: boolean
  members: { id: number; name: string }[]
}
const props = withDefaults(defineProps<{ organizationId: number; title?: boolean }>(), { title: true })
const emit = defineEmits<{ loaded: [organization: Organization] }>()

const detail = shallowRef<{ organization: Organization; items: OrgPlugin[] } | null>(null)
const loading = ref(false)
const error = ref('')
let turn = 0
/** Reads the organization and its plugins; resolves whether its answer was taken. */
async function load() {
  const mine = ++turn
  loading.value = true
  error.value = ''
  try {
    const id = props.organizationId
    const [organization, list] = await Promise.all([request<Organization>(`/api/v1/organizations/${id}`), request<{ items: OrgPlugin[] }>(`/api/v1/organizations/${id}/plugins`)])
    if (mine !== turn) return false
    detail.value = { organization, items: list.items }
    emit('loaded', organization)
    return true
  } catch (cause) {
    if (mine === turn) error.value = cause instanceof Error ? cause.message : String(cause)
    return false
  } finally {
    if (mine === turn) loading.value = false
  }
}
async function reload(message: string) {
  if (await load()) notify(message)
  else notify(`${message} 但页面刷新失败：${error.value} 请刷新核对，无需重复保存。`, 'error')
}
watch(() => props.organizationId, () => void load(), { immediate: true })
defineExpose({ load, error })

const pluginPath = (plugin: OrgPlugin) => `/api/v1/organizations/${props.organizationId}/plugins/${encodeURIComponent(plugin.id)}`
const SOURCES: Record<string, string> = { public: '公开', organization: '组织授权' }
const reach = (plugin: OrgPlugin) =>
  !plugin.visible ? (plugin.enabled ? '不可见（组织已停用）' : '已关闭') : plugin.members.length ? `仅 ${plugin.members.length} 位成员可见` : '全员可见'

const busy = ref<string | null>(null)
function togglePlugin(plugin: OrgPlugin) {
  if (busy.value) return
  busy.value = plugin.id
  void (async () => {
    try {
      // Switching a plugin off hides it from every member at once: asked first.
      if (plugin.enabled && !(await confirmAction({
        title: `对本组织关闭「${plugin.displayName}」？`, ok: '关闭',
        text: '关闭后本组织成员都看不到这个插件（有单独 Key 或用户授权的人除外）；可以随时重新开启。',
      }))) return
      if (await runAction(() => request(pluginPath(plugin), { enabled: !plugin.enabled })))
        await reload(`${plugin.displayName} 已对本组织${plugin.enabled ? '关闭' : '开启'}。`)
    } finally {
      busy.value = null
    }
  })()
}

// ── Members of one granted plugin ──────────────────────────────────────────
// Found through TokensAPI's search, answered for this organization only (a keyword is needed).
const members = reactive({ open: false, plugin: null as OrgPlugin | null, chosen: [] as PickerItem[], pending: false, error: '', serial: 0 })
const showError = (message: string, cause: unknown) => {
  if (!(cause instanceof ApiError && cause.status === 401)) members.error = message
}
const MEMBER_TABS: PickerTab[] = [{
  key: 'members', title: '成员', placeholder: '用户名、显示名或用户 ID', needsKeyword: true,
  search: async (keyword) => {
    const found = await request<{ items: { id: number; name: string; username?: string }[]; more?: boolean }>(
      `/api/v1/organizations/${props.organizationId}/members?keyword=${encodeURIComponent(keyword)}`)
    return { items: found.items.map(userItem), more: !!found.more }
  },
}]
const memberSelection = computed<PickerSelection>(() => ({ members: members.chosen }))
const memberIds = (list: { id: number | string }[]) => list.map((item) => Number(item.id)).sort((a, b) => a - b).join()
const membersDirty = computed(() => members.open && !!members.plugin && memberIds(members.chosen) !== memberIds(members.plugin.members))
function editMembers(plugin: OrgPlugin) {
  Object.assign(members, { open: true, plugin, chosen: plugin.members.map(userItem), pending: false, error: '', serial: members.serial + 1 })
}
async function saveMembers() {
  const plugin = members.plugin!
  const ids = members.chosen.map((item) => Number(item.id))
  if (!ids.length && plugin.members.length && !(await confirmAction({
    title: `清空「${plugin.displayName}」的可见成员？`, ok: '清空并保存',
    text: `清空后 ${plugin.displayName} 对本组织全员可见，不再只限名单上的 ${plugin.members.length} 位成员；只影响本组织。`,
  }))) return
  members.pending = true
  members.error = ''
  const ok = await runAction(() => request(pluginPath(plugin), { members: ids }), { onError: showError })
  members.pending = false
  if (!ok) return
  members.open = false
  await reload(ids.length ? `${plugin.displayName} 已指定 ${ids.length} 位成员可见。` : `${plugin.displayName} 已恢复本组织全员可见。`)
}
</script>

<template>
  <ListCard
    :rows="detail?.items ?? []"
    row-key="id"
    :loading="loading"
    :ready="!!detail"
    :error="error"
    :row-class="(plugin) => (busy === plugin.id ? 'is-busy' : '')"
    empty-title="暂无本组织可用的插件"
    label="本组织可用的插件"
    @retry="load"
  >
    <template #toolbar>
      <div v-if="title && detail" class="card-header">
        <div>
          <h3 class="card-title">{{ detail.organization.name }} (#{{ detail.organization.id }}){{ detail.organization.enabled ? '' : ' · 已停用' }}</h3>
          <p class="card-subtitle">公开插件对所有人可见，不受这里约束。平台授权给本组织的插件默认本组织全员可见，可在这里关闭，或指定只给哪些成员；只影响本组织。</p>
        </div>
        <div class="card-actions"><slot name="actions" /></div>
      </div>
    </template>
    <ElTableColumn label="插件" min-width="200">
      <template #default="{ row }">
        <div class="fw-medium text-break">{{ row.displayName }}</div>
        <div class="text-secondary small text-break">{{ row.package }}</div>
      </template>
    </ElTableColumn>
    <ElTableColumn label="来源" min-width="100">
      <template #default="{ row }">
        <span :class="['badge', row.source === 'public' ? 'bg-green-lt' : 'bg-yellow-lt']">{{ SOURCES[row.source] || row.source }}</span>
      </template>
    </ElTableColumn>
    <ElTableColumn label="本组织成员" min-width="160">
      <template #default="{ row }"><span :class="row.visible ? '' : 'text-secondary'">{{ reach(row as OrgPlugin) }}</span></template>
    </ElTableColumn>
    <ElTableColumn label="操作" align="right" min-width="200">
      <template #default="{ row }">
        <RowActions
          v-if="row.switchable"
          :name="row.displayName"
          :primary="{ label: '指定成员', run: () => editMembers(row as OrgPlugin) }"
          :more="[{ label: row.enabled ? '对本组织关闭' : '对本组织开启', danger: row.enabled, run: () => togglePlugin(row as OrgPlugin) }]"
          :busy="busy === row.id"
        />
        <span v-else class="text-secondary text-nowrap">所有人可见</span>
      </template>
    </ElTableColumn>
  </ListCard>

  <FormDialog :open="members.open" id="members" kicker="指定成员" :title="members.plugin?.displayName ?? ''" close-label="关闭指定成员" :dirty="membersDirty" :pending="members.pending" :error="members.error" @submit="saveMembers" @close="members.open = false">
    <div class="alert alert-info">不指定成员时本组织全员可见；指定后只有名单里的成员可见。清空名单即恢复全员可见。</div>
    <EntityPicker v-if="members.open" :key="members.serial" :selected="memberSelection" :tabs="MEMBER_TABS" :disabled="members.pending" @update:selected="(next) => (members.chosen = next.members ?? [])" />
    <template #footer>
      <span class="text-secondary members-summary">{{ members.chosen.length ? `只有这 ${members.chosen.length} 位成员可见` : '本组织全员可见' }}</span>
    </template>
  </FormDialog>
</template>
