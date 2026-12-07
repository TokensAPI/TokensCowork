<script setup lang="ts">
import { computed } from 'vue'
import { ElTableColumn } from '@/core/ui'
import { listText, rangeText, STATUS, type RolloutListEntry, type RolloutVersionRange, type SubjectRollouts } from '@/shared/rollout'
import ListCard from '@/components/ListCard.vue'

/**
 * 「按人看」 of the staged rollouts: for one organization or user (GET …/rollouts), the desktop app and
 * every plugin whose rollout is on -- which versions' 先发 / 暂缓 lists name it (itself, or through
 * its organization) and the version it gets now. A version links to where it is set up (the app's
 * or the plugin's 版本发布), the same pages as everywhere else.
 */
const props = defineProps<{ rollouts: SubjectRollouts | null; loading?: boolean; error?: string }>()
const emit = defineEmits<{ retry: [] }>()
interface Row {
  key: string
  name: string
  link: string
  versionLink: (version: string) => string
  lists: RolloutListEntry[]
  version: RolloutVersionRange
  none: string
  note: string
}
const rows = computed<Row[]>(() => {
  const data = props.rollouts
  if (!data) return []
  return [
    { key: 'app', name: '桌面应用', link: '/app-releases', versionLink: (version) => `/app-releases/${version}`, lists: data.app.lists, version: data.app.version,
      none: '没有可给的新版本', note: '应用按每台安装分桶，所以是范围' },
    ...data.plugins.map((plugin) => ({
      key: plugin.pluginId, name: plugin.displayName, link: `/plugins/${encodeURIComponent(plugin.pluginId)}/releases`,
      versionLink: (version: string) => `/plugins/${encodeURIComponent(plugin.pluginId)}/releases/${version}`, lists: plugin.lists, version: plugin.version,
      none: plugin.latest ? plugin.baseline : '读不到 Registry 最新版', note: `基线 ${plugin.baseline}`,
    })),
  ]
})
const range = (row: object) => rangeText((row as Row).version, (row as Row).none)
</script>

<template>
  <ListCard :rows="rows" row-key="key" :loading="loading" :ready="!!rollouts" :error="error" empty-title="没有进行中的灰度发布" label="所在的灰度名单" @retry="emit('retry')">
    <template #toolbar>
      <div class="card-header">
        <div>
          <h3 class="card-title">灰度发布</h3>
          <div class="card-subtitle">在应用与各插件的先发 / 暂缓名单里的位置，以及按现有规则现在能拿到的版本（只读；在各自的版本发布里修改）。</div>
        </div>
      </div>
      <div v-if="rollouts?.notice" class="card-body border-bottom py-2"><div class="alert alert-warning mb-0">{{ rollouts.notice }}</div></div>
    </template>
    <ElTableColumn label="发布" min-width="160">
      <template #default="{ row }">
        <RouterLink class="fw-medium text-break" :to="row.link">{{ row.name }}</RouterLink>
        <div class="text-secondary small">{{ row.note }}</div>
      </template>
    </ElTableColumn>
    <ElTableColumn label="所在名单" min-width="260">
      <template #default="{ row }">
        <div v-for="entry in row.lists" :key="`${entry.version}:${entry.via}`" class="d-flex flex-wrap align-items-center gap-2 rollout-entry">
          <RouterLink class="font-monospace" :to="row.versionLink(entry.version)">{{ entry.version }}</RouterLink>
          <span :class="['badge', `bg-${STATUS[entry.status as keyof typeof STATUS].color}-lt`]">{{ STATUS[entry.status as keyof typeof STATUS].name }}</span>
          <span :class="entry.kind === 'hold' ? 'text-warning' : ''">{{ listText(entry) }}</span>
        </div>
        <span v-if="!row.lists.length" class="text-secondary">不在任何名单里（按比例或全量）</span>
      </template>
    </ElTableColumn>
    <ElTableColumn label="现在能拿到" min-width="220">
      <template #default="{ row }"><span class="rollout-range">{{ range(row) }}</span></template>
    </ElTableColumn>
    <template #footer>
      <div v-if="rollouts" class="card-footer text-secondary small">
        一个人既被点名、所在组织又有设置时，以对这个人的设置为准。「按比例最多」= 落在比例里的才能拿到；插件按账号分桶{{ rollouts.subject.kind === 'user' ? '，所以对用户是确定的' : '，组织本身没有账号，所以给范围' }}。
      </div>
    </template>
  </ListCard>
</template>
