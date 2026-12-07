<script setup lang="ts">
import { computed, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { formatTime, shell, useRefresh } from '@/core/shell'
import { useRequest } from '@/core/useRequest'
import { ElTableColumn } from '@/core/ui'
import { STATUS } from '@/shared/rollout'
import { NAV } from '../module'
import { loadPluginReleaseSummary, summaryScope, type PluginReleaseSummaryItem, type PluginReleaseSummaryVersion } from '../pluginReleases'
import PageHeader from '@/components/PageHeader.vue'
import ListCard from '@/components/ListCard.vue'

/**
 * 插件 → 版本发布 (#plugin-releases): every plugin's staged rollout in one table -- one row per
 * version that has settings, under its plugin, with its status, who receives it and 已提供; a plugin
 * whose switch is on but has nothing set up yet gets one row saying so. A row opens that version
 * where it is changed, the plugin's own 版本发布 (#plugins/<id>/releases/<version>), so this page
 * only reads (GET /api/v1/plugin-releases).
 */
interface Row {
  key: string
  plugin: PluginReleaseSummaryItem
  /** The plugin's first row carries its name. */
  first: boolean
  version: PluginReleaseSummaryVersion | null
}
const view = NAV.pluginReleases
const router = useRouter()
const summary = useRequest(loadPluginReleaseSummary)
const rows = computed<Row[]>(() =>
  (summary.data.value?.items ?? []).flatMap((plugin): Row[] =>
    plugin.versions.length
      ? plugin.versions.map((version, index) => ({ key: `${plugin.pluginId}:${version.version}`, plugin, first: index === 0, version }))
      : [{ key: plugin.pluginId, plugin, first: true, version: null }],
  ),
)
const days = computed(() => summary.data.value?.days ?? 7)

async function load() {
  const ok = await summary.run()
  if (ok) shell.lastRefresh = Date.now()
  return ok
}
useRefresh(async () => {
  if (!(await load())) throw summary.error.value ?? new Error('刷新失败')
})
onMounted(load)

const releasesPath = (row: Row) => `/plugins/${encodeURIComponent(row.plugin.pluginId)}/releases${row.version ? `/${row.version.version}` : ''}`
const open = (row: object) => void router.push(releasesPath(row as Row))
</script>

<template>
  <PageHeader :title="view.title" :description="view.description" />
  <div class="page-body">
    <div class="container-fluid">
      <section aria-label="各插件的版本发布">
        <ListCard
          :rows="rows"
          row-key="key"
          :loading="summary.loading.value"
          :ready="!!summary.data.value"
          :error="summary.error.value?.message"
          row-link
          :row-class="(row: Row) => (row.first ? 'plugin-first' : 'plugin-more')"
          empty-title="还没有插件打开灰度发布"
          empty-subtitle="在插件详情的「版本发布」里打开开关后，这个插件之后发布的版本会出现在这里。"
          @retry="load"
          @open="open"
        >
          <ElTableColumn label="插件" min-width="200">
            <template #default="{ row }">
              <template v-if="row.first">
                <RouterLink class="fw-medium text-break plugin-link" :to="`/plugins/${encodeURIComponent(row.plugin.pluginId)}`" @click.stop>{{ row.plugin.displayName }}</RouterLink>
                <div class="text-secondary small text-break">基线 <span class="font-monospace">{{ row.plugin.baseline }}</span> 及更早算全量</div>
              </template>
            </template>
          </ElTableColumn>
          <ElTableColumn label="版本" min-width="110">
            <template #default="{ row }">
              <span v-if="row.version" class="fw-bold font-monospace">{{ row.version.version }}</span>
              <span v-else class="text-secondary">—</span>
            </template>
          </ElTableColumn>
          <ElTableColumn label="状态" min-width="90">
            <template #default="{ row }">
              <span v-if="row.version" :class="['badge', `bg-${STATUS[row.version.status as keyof typeof STATUS].color}-lt`]">{{ STATUS[row.version.status as keyof typeof STATUS].name }}</span>
            </template>
          </ElTableColumn>
          <ElTableColumn label="谁能收到" min-width="260">
            <template #default="{ row }">
              <template v-if="row.version">
                <span class="text-break">{{ summaryScope(row.version) }}</span>
                <div v-if="row.version.note" class="small text-secondary text-break">备注：{{ row.version.note }}</div>
              </template>
              <span v-else class="text-secondary">基线之后还没有设置过的版本；新版本发布后先是草稿，在插件的版本发布里设置。</span>
            </template>
          </ElTableColumn>
          <ElTableColumn label="比例" min-width="70" align="right">
            <template #default="{ row }">{{ row.version ? (row.version.status === 'full' ? '100%' : `${row.version.percent}%`) : '' }}</template>
          </ElTableColumn>
          <ElTableColumn label="已提供" min-width="80" align="right">
            <template #default="{ row }">{{ row.version ? row.version.offered : '' }}</template>
          </ElTableColumn>
          <ElTableColumn label="更新于" min-width="160">
            <template #default="{ row }"><span class="text-secondary text-nowrap">{{ row.version ? formatTime(row.version.updatedAt) : '' }}</span></template>
          </ElTableColumn>
          <template #footer>
            <div v-if="summary.data.value" class="card-footer text-secondary">
              共 {{ summary.data.value.items.length }} 个插件打开了灰度发布。点一行到该插件的版本发布里查看与设置；从没设置过的新版本（草稿）只在那里列出。「已提供」= 最近 {{ days }} 天内，市场最近一次告诉它「最新版本是这个」的账号数（没带 Key 的不计）。
            </div>
          </template>
        </ListCard>
      </section>
    </div>
  </div>
</template>
