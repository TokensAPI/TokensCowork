<script setup lang="ts">
import { reactive, ref, shallowRef, watch } from 'vue'
import { ApiError, request } from '@/core/api'
import { notify, runAction } from '@/core/feedback'
import { confirmAction } from '@/core/confirm'
import { ElButton, ElInput, ElTableColumn } from '@/core/ui'
import type { Organization } from '@/shared/directory'
import ListCard from '@/components/ListCard.vue'
import RowActions from '@/components/RowActions.vue'
import FormDialog from '@/components/FormDialog.vue'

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
      if (await runAction(() => request(pluginPath(plugin), { enabled: !plugin.enabled })))
        await reload(`${plugin.displayName} 已对本组织${plugin.enabled ? '关闭' : '开启'}。`)
    } finally {
      busy.value = null
    }
  })()
}

// ── Members of one granted plugin ──────────────────────────────────────────
interface Member {
  id: number
  name: string
  username?: string
}
const members = reactive({
  open: false, plugin: null as OrgPlugin | null, chosen: new Map<number, string>(), keyword: '', searching: false, found: null as Member[] | null, more: false, pending: false, error: '',
})
const showError = (message: string, cause: unknown) => {
  if (!(cause instanceof ApiError && cause.status === 401)) members.error = message
}
function editMembers(plugin: OrgPlugin) {
  Object.assign(members, { open: true, plugin, chosen: new Map(plugin.members.map((member) => [member.id, member.name])), keyword: '', searching: false, found: null, more: false, pending: false, error: '' })
}
async function searchMembers() {
  const keyword = members.keyword.trim()
  if (!keyword || members.searching) return
  members.searching = true
  members.error = ''
  await runAction(async () => {
    const found = await request<{ items: Member[]; more?: boolean }>(`/api/v1/organizations/${props.organizationId}/members?keyword=${encodeURIComponent(keyword)}`)
    members.found = found.items
    members.more = !!found.more
  }, { onError: showError })
  members.searching = false
}
async function saveMembers() {
  const plugin = members.plugin!
  const ids = [...members.chosen.keys()]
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

  <FormDialog :open="members.open" id="members" kicker="指定成员" :title="members.plugin?.displayName ?? ''" close-label="关闭指定成员" scrollable :pending="members.pending" :error="members.error" @submit="saveMembers" @close="members.open = false">
    <div class="alert alert-info">不指定成员时本组织全员可见；指定后只有名单里的成员可见。清空名单即恢复全员可见。</div>
    <label class="form-label" for="member-lookup">搜索本组织成员</label>
    <div class="d-flex gap-2">
      <ElInput id="member-lookup" v-model="members.keyword" type="search" maxlength="100" placeholder="用户名、显示名或用户 ID" @keydown.enter.prevent="searchMembers" />
      <ElButton :loading="members.searching" @click="searchMembers">搜索</ElButton>
    </div>
    <div class="d-flex flex-wrap gap-2 mt-2 member-found">
      <ElButton v-for="user in members.found ?? []" :key="user.id" size="small" @click="members.chosen.set(user.id, user.name)">
        + {{ user.name }}{{ user.username && user.username !== user.name ? ' · ' + user.username : '' }} (#{{ user.id }})
      </ElButton>
      <p v-if="members.found && !members.found.length" class="text-secondary m-0">没有找到本组织的匹配成员。</p>
      <p v-if="members.more" class="text-secondary m-0">匹配的人较多，只查了前 100 个，可换更具体的关键词。</p>
    </div>
    <div class="form-label mt-3">可见成员（点击移除）</div>
    <div class="d-flex flex-wrap gap-2 member-chosen">
      <ElButton v-for="[id, name] in [...members.chosen]" :key="id" size="small" :aria-label="`移除 ${name} (#${id})`" @click="members.chosen.delete(id)">{{ name }} (#{{ id }}) ✕</ElButton>
    </div>
    <template #footer>
      <span class="text-secondary members-summary">{{ members.chosen.size ? `只有这 ${members.chosen.size} 位成员可见` : '本组织全员可见' }}</span>
    </template>
  </FormDialog>
</template>
