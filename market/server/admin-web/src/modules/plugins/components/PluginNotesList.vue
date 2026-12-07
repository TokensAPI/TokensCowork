<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { request } from '@/core/api'
import { ElButton, ElTableColumn } from '@/core/ui'
import ListCard from '@/components/ListCard.vue'
import NotesDialog, { type NoteList, type PluginNote } from './NotesDialog.vue'

/**
 * One plugin's versions with where each one's 更新说明 comes from (GET /api/v1/plugins/{id}/notes),
 * newest first; 编辑 opens the notes dialog on that version (the same dialog as the plugin list's
 * 「更新说明」). Used by 插件 → 更新说明 and the plugin's own 更新说明 tab. Reads whenever `plugin`
 * changes and after a save.
 */
const props = withDefaults(defineProps<{ plugin: { id: string; displayName: string; package: string }; page?: number; pageSize?: number }>(), { page: undefined, pageSize: undefined })
const emit = defineEmits<{ loaded: []; 'update:page': [page: number]; 'update:pageSize': [pageSize: number] }>()
const list = ref<NoteList | null>(null)
const loading = ref(false)
const error = ref('')
let turn = 0
async function load() {
  const mine = ++turn
  loading.value = true
  error.value = ''
  try {
    const answer = await request<NoteList>(`/api/v1/plugins/${encodeURIComponent(props.plugin.id)}/notes`)
    if (mine !== turn) return false
    list.value = answer
    emit('loaded')
    return true
  } catch (cause) {
    if (mine === turn) error.value = cause instanceof Error ? cause.message : String(cause)
    return false
  } finally {
    if (mine === turn) loading.value = false
  }
}
watch(() => props.plugin.id, () => {
  list.value = null
  void load()
}, { immediate: true })
defineExpose({ load, dirty: () => notes.value?.dirty() ?? false })

const notes = ref<InstanceType<typeof NotesDialog>>()
const items = computed(() => list.value?.items ?? [])
const day = (iso: string | null) => (iso ? iso.slice(0, 10) : '—')
/** Which text the app shows in one language: the console's, the package's, or none (not read yet). */
function source(item: PluginNote, lang: 'zh' | 'en') {
  if (item.admin[lang]) return ['后台填写', 'bg-blue-lt']
  if (item.auto[lang]) return ['自动内容', 'bg-green-lt']
  if (item.extractedAt === null && list.value?.source !== 'github') return ['未读取', 'bg-secondary-lt']
  return ['无说明', 'bg-secondary-lt']
}
const preview = (item: PluginNote) => (item.admin.zh ?? item.auto.zh ?? item.admin.en ?? item.auto.en ?? '').split('\n').find((line) => line.trim())?.replace(/^[-*]\s*/u, '') ?? ''
</script>

<template>
  <ListCard :rows="items" row-key="version" :reset-key="plugin.id" :page="page" :page-size="pageSize" unit="个版本" @update:page="emit('update:page', $event)" @update:page-size="emit('update:pageSize', $event)" :loading="loading" :ready="!!list" :error="error" empty-title="还没有可以填写的版本" empty-subtitle="插件发布稳定版本后，这里会列出它的各个版本。" @retry="load">
    <template #toolbar>
      <div v-if="list && !list.versionsAvailable" class="card-body border-bottom py-2"><div class="alert alert-warning mb-0">暂时读不到 Registry 的版本列表，下面只列出当前版本和已保存过说明的版本。</div></div>
    </template>
    <ElTableColumn label="版本" min-width="120">
      <template #default="{ row, $index }">
        <span class="fw-bold font-monospace">v{{ row.version }}</span>
        <span v-if="$index === 0" class="badge bg-azure-lt ms-2">最新</span>
      </template>
    </ElTableColumn>
    <ElTableColumn label="发布于" min-width="110">
      <template #default="{ row }"><span class="text-secondary text-nowrap">{{ day(row.publishedAt) }}</span></template>
    </ElTableColumn>
    <ElTableColumn label="中文" min-width="100">
      <template #default="{ row }"><span :class="['badge', source(row as PluginNote, 'zh')[1]]">{{ source(row as PluginNote, 'zh')[0] }}</span></template>
    </ElTableColumn>
    <ElTableColumn label="English" min-width="100">
      <template #default="{ row }"><span :class="['badge', source(row as PluginNote, 'en')[1]]">{{ source(row as PluginNote, 'en')[0] }}</span></template>
    </ElTableColumn>
    <ElTableColumn label="内容" min-width="240">
      <template #default="{ row }"><span class="text-secondary text-break notes-preview">{{ preview(row as PluginNote) || '—' }}</span></template>
    </ElTableColumn>
    <ElTableColumn label="操作" align="right" min-width="100">
      <template #default="{ row }">
        <ElButton :aria-label="`v${row.version} 编辑更新说明`" @click="notes!.open(plugin, row.version)">编辑</ElButton>
      </template>
    </ElTableColumn>
    <template #footer>
      <div v-if="list" class="card-footer text-secondary">应用里显示后台填写的内容；没有填写时显示从安装包 CHANGELOG 取出的内容（GitHub 安装的插件只有后台填写的）。中文、英文分别判断。</div>
    </template>
  </ListCard>
  <NotesDialog ref="notes" @saved="load" />
</template>
