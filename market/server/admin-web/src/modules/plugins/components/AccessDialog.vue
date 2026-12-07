<script setup lang="ts">
import { computed, reactive } from 'vue'
import FormDialog from '@/components/FormDialog.vue'
import EntityPicker from '@/components/EntityPicker.vue'
import { ElRadio, ElRadioGroup } from '@/core/ui'
import { ApiError, request } from '@/core/api'
import { runAction } from '@/core/feedback'
import { confirmDiscard } from '@/core/confirm'
import type { MarketPlugin } from '@/shared/plugins'
import type { MarketKey, MarketUser, Organization } from '@/shared/directory'
import { keyItem, organizationItem, searchDirectoryUsers, searchKeys, searchOrganizations, userItem, type PickerSelection, type PickerTab } from '@/shared/picker'

/**
 * A plugin's access scope: public, or restricted to the chosen organizations, Keys and users --
 * saved in one write against the plugin's revision. They are chosen in the picker (searched a page at
 * a time); the lists the page holds only name what is already chosen. Closing it with changes asks
 * first (and so does leaving the page; see dirty()).
 */
const props = defineProps<{ organizations: Organization[]; keys: MarketKey[]; users: MarketUser[] }>()
const emit = defineEmits<{ saved: [message: string] }>()

const TABS: PickerTab[] = [
  { key: 'organizations', title: '组织', placeholder: '搜索组织名称或 ID', search: searchOrganizations, empty: '暂无组织。请先同步组织名录。' },
  { key: 'keys', title: 'Key', placeholder: '搜索 Key 备注或原文', search: searchKeys, empty: '暂无登记的 Key。', hint: '新的 Key 请先在「Key」页登记。' },
  { key: 'users', title: '用户', placeholder: '搜索用户名称或 ID', search: searchDirectoryUsers, empty: '暂无用户。请先在「用户」页添加。',
    hint: '用户授权对该用户名下所有 Key 生效。新用户请先在「用户」页添加。' },
]
const state = reactive({
  open: false, plugin: null as MarketPlugin | null, visibility: 'restricted' as 'public' | 'restricted',
  selected: { organizations: [], keys: [], users: [] } as PickerSelection, baseline: '', pending: false, error: '', serial: 0,
})
const ids = (key: string) => (state.selected[key] ?? []).map((item) => item.id)
const draft = () => JSON.stringify([state.visibility, ...['organizations', 'keys', 'users'].map((key) => [...ids(key)].sort())])
/** Whether the open dialog holds changes not saved yet. */
const dirty = () => state.open && draft() !== state.baseline

function open(plugin: MarketPlugin) {
  const access = plugin.access ?? { organizations: [], keys: [], users: [] }
  const selected: PickerSelection = {
    organizations: access.organizations.map((id) => organizationItem(props.organizations.find((org) => org.id === id) ?? { id, name: '组织' })),
    keys: access.keys.map((fingerprint) => keyItem(props.keys.find((key) => key.fingerprint === fingerprint) ?? { fingerprint, label: 'Key（已删除）' })),
    users: access.users.map((id) => userItem(props.users.find((user) => user.id === id) ?? { id, name: null })),
  }
  Object.assign(state, { open: true, plugin, visibility: plugin.visibility, selected, pending: false, error: '', serial: state.serial + 1 })
  state.baseline = draft()
}
async function close() {
  if (state.pending) return
  if (dirty() && !(await confirmDiscard())) return
  state.open = false
}
const summary = computed(() => {
  const [orgs, keys, users] = ['organizations', 'keys', 'users'].map((key) => ids(key).length)
  return state.visibility === 'public'
    ? '公开 · 所有人可见（下方授权保留，暂不起作用）'
    : orgs || keys || users
      ? `受限 · ${orgs} 个组织 · ${keys} 个 Key · ${users} 个用户`
      : '受限 · 暂无任何授权，无人可见'
})

async function save() {
  const p = state.plugin!
  state.pending = true
  state.error = ''
  const ok = await runAction(
    () => request(`/api/v1/plugins/${encodeURIComponent(p.id)}/access`, { visibility: state.visibility, organizations: ids('organizations'), keys: ids('keys'), users: ids('users'), revision: p.revision }),
    { onError: (message, cause) => { if (!(cause instanceof ApiError && cause.status === 401)) state.error = message } },
  )
  state.pending = false
  if (!ok) return
  state.open = false
  emit('saved', `${p.displayName} 的访问范围已保存。`)
}
defineExpose({ open, dirty })
</script>

<template>
  <FormDialog
    :open="state.open"
    id="plugin"
    :title="`访问范围 · ${state.plugin?.displayName ?? ''}`"
    :subtitle="state.plugin?.package ?? ''"
    close-label="关闭访问范围"
    size="lg"
    scrollable
    :pending="state.pending"
    :error="state.error"
    @submit="save"
    @close="close"
  >
    <div class="alert alert-info">
      公开插件所有人可见。受限插件只对下面选中的组织（且该组织没有自行关闭）、Key 或用户可见，任一命中即可。保存不会改变上架状态。
      访问范围控制本市场的展示与自建 Registry 下载；公开 npm / GitHub 包仍可从原地址下载。
    </div>
    <ElRadioGroup v-model="state.visibility" class="mb-3 d-flex flex-column align-items-start access-visibility" aria-label="访问范围">
      <ElRadio value="public">公开 · 所有人可见</ElRadio>
      <ElRadio value="restricted">受限 · 仅下列组织、Key 或用户可见</ElRadio>
    </ElRadioGroup>
    <EntityPicker v-if="state.open" :key="state.serial" v-model:selected="state.selected" :tabs="TABS" :disabled="state.pending" />
    <template #footer>
      <div class="me-auto min-w-0">
        <div class="text-secondary small">保存后的访问范围</div>
        <div class="fw-medium access-summary">{{ summary }}</div>
      </div>
    </template>
  </FormDialog>
</template>
