<script setup lang="ts">
import { computed, onMounted } from 'vue'
import { request } from '@/core/api'
import { formatTime } from '@/core/shell'
import { useRequest } from '@/core/useRequest'
import { ElTableColumn } from '@/core/ui'
import { keyLabel, loadKeys, loadOrganizations, loadUsers, organizationLabel, userLabel } from '@/shared/directory'
import { loadPluginIndex, pluginName } from '@/shared/plugins'
import ListCard from '@/components/ListCard.vue'
import { ACTIONS, actorText, factsText, targetText, type AuditEvent, type Names } from '../activity'

/**
 * The activity log as a table (GET /api/v1/audit, the latest 100 changes): each change, what it was
 * made to (named from the directories, read alongside), its facts, who made it and when. The
 * activity page shows all of it; an organization's or a user's detail shows the changes made to it
 * (`only`). load() reads it again.
 */
const props = withDefaults(defineProps<{ only?: (event: AuditEvent) => boolean; emptyTitle?: string }>(), { only: undefined, emptyTitle: '暂无操作记录' })
const log = useRequest(async () => {
  const [audit, orgs, keys, users, plugins] = await Promise.all([
    request<{ items: AuditEvent[] }>('/api/v1/audit'), loadOrganizations(), loadKeys(), loadUsers(), loadPluginIndex(),
  ])
  const names: Names = {
    organization: (id) => organizationLabel(orgs.items, id),
    key: (fingerprint) => keyLabel(keys.items, fingerprint),
    user: (id) => userLabel(users.items, id),
    plugin: (id) => pluginName(plugins, id),
  }
  return audit.items.map((event, index) => ({
    index, event, title: ACTIONS[event.action] || '管理变更', target: targetText(event, names), facts: factsText(event), actor: actorText(event.actor), time: formatTime(event.createdAt),
  }))
})
const rows = computed(() => (log.data.value ?? []).filter((row) => !props.only || props.only(row.event)))
const emit = defineEmits<{ loaded: [] }>()
async function load() {
  const ok = await log.run()
  if (ok) emit('loaded')
  return ok
}
defineExpose({ load, error: log.error })
onMounted(load)
</script>

<template>
  <ListCard :rows="rows" row-key="index" :loading="log.loading.value" :ready="!!log.data.value" :error="log.error.value?.message" :empty-title="emptyTitle" @retry="load">
    <template #toolbar><slot name="toolbar" /></template>
    <ElTableColumn label="操作" min-width="180">
      <template #default="{ row }">
        <div class="fw-medium">{{ row.title }}</div>
        <div v-if="row.target" class="text-secondary small text-break">{{ row.target }}</div>
      </template>
    </ElTableColumn>
    <ElTableColumn label="详情" min-width="240" prop="facts" />
    <ElTableColumn label="操作人" min-width="160">
      <template #default="{ row }"><span class="text-secondary">{{ row.actor }}</span></template>
    </ElTableColumn>
    <ElTableColumn label="时间" min-width="160">
      <template #default="{ row }"><span class="text-secondary text-nowrap">{{ row.time }}</span></template>
    </ElTableColumn>
    <template #footer><slot name="footer" /></template>
  </ListCard>
</template>
