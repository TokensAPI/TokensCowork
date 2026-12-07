<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { runAction } from '@/core/feedback'
import { shell, useRefresh } from '@/core/shell'
import RemoteSelect from '@/components/RemoteSelect.vue'
import { localSearch, pluginItem } from '@/shared/picker'
import { loadPluginIndex, type PluginIndexEntry } from '@/shared/plugins'
import { NAV } from '../module'
import PageHeader from '@/components/PageHeader.vue'
import PluginNotesList from '../components/PluginNotesList.vue'

/**
 * 插件 → 更新说明 (#plugin-notes): pick a market plugin, see each version's notes and where they
 * come from, and edit one version (the same notes dialog as the plugin list's). The plugin picked is
 * in the address (?plugin=<id>), so a link or a refresh keeps it.
 */
const view = NAV.pluginNotes
const route = useRoute()
const router = useRouter()
const plugins = ref<PluginIndexEntry[]>([])
const loaded = ref(false)
const notable = computed(() => plugins.value.filter((plugin) => plugin.category !== 'builtin' && plugin.state !== 'deleted'))
const chosenId = computed(() => {
  const asked = typeof route.query.plugin === 'string' ? route.query.plugin : ''
  return notable.value.some((plugin) => plugin.id === asked) ? asked : (notable.value[0]?.id ?? '')
})
const chosen = computed(() => notable.value.find((plugin) => plugin.id === chosenId.value) ?? null)
const pluginSearch = localSearch(() => notable.value.map(pluginItem), (item) => `${item.label} ${item.detail} ${item.id}`)
const list = ref<InstanceType<typeof PluginNotesList>>()

async function load() {
  plugins.value = await loadPluginIndex()
  loaded.value = true
  await list.value?.load()
  shell.lastRefresh = Date.now()
}
useRefresh(load)
const choose = (id: string) => void router.replace({ query: { plugin: id } })
// The list's page and page size live in the address too, beside the plugin.
const queryNumber = (name: string) => (typeof route.query[name] === 'string' && Number(route.query[name]) > 0 ? Number(route.query[name]) : undefined)
const listPage = computed(() => queryNumber('page') ?? 1)
const listSize = computed(() => queryNumber('size') ?? 20)
// A new page size also moves the page: both changes go into one replace.
let pendingQuery: Record<string, string> | null = null
function setQuery(name: string, value: number) {
  const first = !pendingQuery
  pendingQuery = { ...(pendingQuery ?? {}), [name]: String(value) }
  if (first) queueMicrotask(() => {
    const change = pendingQuery
    pendingQuery = null
    void router.replace({ query: { ...route.query, ...change } })
  })
}

function beforeUnload(event: BeforeUnloadEvent) {
  if (list.value?.dirty()) event.preventDefault()
}
onMounted(() => {
  void runAction(load)
  window.addEventListener('beforeunload', beforeUnload)
})
onBeforeUnmount(() => window.removeEventListener('beforeunload', beforeUnload))
</script>

<template>
  <PageHeader :title="view.title" :description="view.description" />
  <div class="page-body">
    <div class="container-fluid">
      <div class="card mb-3">
        <div class="card-body py-3 d-flex flex-wrap align-items-center gap-2">
          <label class="form-label m-0" for="notes-plugin">插件</label>
          <RemoteSelect id="notes-plugin" class="notes-plugin" :model-value="chosenId" label="选择插件" placeholder="选择插件（名称、包名或 ID）" :clearable="false" :search="pluginSearch"
            :selected="chosen ? pluginItem(chosen) : null" empty="暂无插件" @update:model-value="(id) => choose(String(id))" />
          <RouterLink v-if="chosen" class="ms-auto" :to="`/plugins/${encodeURIComponent(chosen.id)}/notes`">在插件详情中查看</RouterLink>
        </div>
      </div>
      <section aria-label="各版本的更新说明">
        <PluginNotesList v-if="chosen" ref="list" :plugin="chosen" :page="listPage" :page-size="listSize" @update:page="setQuery('page', $event)" @update:page-size="setQuery('size', $event)" />
        <div v-else-if="loaded" class="card"><div class="empty"><p class="empty-title">没有可写更新说明的插件</p></div></div>
        <div v-else class="card"><div class="empty" role="status"><p class="empty-title text-secondary">正在加载…</p></div></div>
      </section>
    </div>
  </div>
</template>
