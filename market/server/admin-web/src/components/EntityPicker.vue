<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { ElButton, ElInput, ElTabPane, ElTabs } from '@/core/ui'
import { errorText } from '@/core/api'
import type { PickerItem, PickerSelection, PickerTab } from '@/shared/picker'

/**
 * The console's one way to choose organizations, Keys, users, members or plugins: what is chosen
 * as chips on top (× takes one off; past `collapseAt` the rest fold into 「还有 N 个」), and under them
 * a search by name or number that reads a page at a time and marks what is already chosen -- a
 * click adds or takes off. Several kinds are tabs, each titled with how many are chosen.
 *
 * `selected` holds each tab's chosen items by tab key and is replaced, never changed in place
 * (v-model:selected). Searching only narrows the results; nothing chosen is lost by it.
 */
const props = withDefaults(defineProps<{ tabs: PickerTab[]; selected: PickerSelection; disabled?: boolean; collapseAt?: number }>(), { disabled: false, collapseAt: 12 })
const emit = defineEmits<{ 'update:selected': [selected: PickerSelection] }>()

const active = ref(props.tabs[0]?.key ?? '')
const tab = computed(() => props.tabs.find((item) => item.key === active.value) ?? props.tabs[0])
const chosen = (key: string) => props.selected[key] ?? []

interface Results { keyword: string; items: PickerItem[]; page: number; total: number | null; more: boolean; next: boolean; warning: string; loading: boolean; error: string; loaded: boolean; turn: number }
const results = reactive<Record<string, Results>>({})
for (const item of props.tabs) results[item.key] = { keyword: '', items: [], page: 0, total: null, more: false, next: false, warning: '', loading: false, error: '', loaded: false, turn: 0 }
const current = computed(() => results[tab.value!.key]!)
const expanded = ref(false)

/**
 * Reads page `at` of the active search; page 1 starts over, a later page is added to the list. A
 * first page that fails leaves no list behind (the old keyword's results would read as this one's),
 * so 重试 reads page 1 again.
 */
async function load(key: string, at: number) {
  const source = props.tabs.find((item) => item.key === key)
  const state = results[key]!
  const keyword = state.keyword.trim()
  if (!source?.search || (source.needsKeyword && !keyword)) {
    Object.assign(state, { items: [], page: 0, total: null, more: false, next: false, warning: '', loading: false, error: '', loaded: false })
    state.turn++
    return
  }
  const mine = ++state.turn
  state.loading = true
  state.error = ''
  try {
    const found = await source.search(keyword, at)
    if (mine !== state.turn) return
    state.items = at === 1 ? found.items : [...state.items, ...found.items.filter((item) => !state.items.some((seen) => seen.id === item.id))]
    Object.assign(state, { page: at, total: found.total ?? null, more: !!found.more, next: !!found.next, warning: found.warning ?? '', loaded: true })
  } catch (error) {
    if (mine !== state.turn) return
    state.error = errorText(error)
    if (at === 1) Object.assign(state, { items: [], page: 0, total: null, more: false, next: false, warning: '', loaded: false })
  } finally {
    if (mine === state.turn) state.loading = false
  }
}
// Each tab waits out its own typing pause, so switching tabs never drops another tab's search.
const timers = new Map<string, ReturnType<typeof setTimeout>>()
function onKeyword(value: string) {
  current.value.keyword = value
  const key = tab.value!.key
  clearTimeout(timers.get(key))
  timers.set(key, setTimeout(() => {
    timers.delete(key)
    void load(key, 1)
  }, 250))
}
onBeforeUnmount(() => timers.forEach((timer) => clearTimeout(timer)))
// Each tab reads its first page when it is first shown.
watch(active, (key) => {
  expanded.value = false
  if (!results[key]?.loaded && !results[key]?.loading) void load(key, 1)
}, { immediate: true })

const canPageOn = computed(() => (current.value.total !== null ? current.value.items.length < current.value.total : current.value.next))
const isChosen = (item: PickerItem) => chosen(tab.value!.key).some((entry) => entry.id === item.id)
const blockedText = (item: PickerItem) => (isChosen(item) ? '' : tab.value!.blocked?.(item) ?? '')
/** A typed number that names nothing in the results, offered as itself when the tab allows. */
const typedId = computed(() => {
  const source = tab.value!
  const text = current.value.keyword.trim()
  if (!source.byId || !/^[1-9][0-9]{0,15}$/u.test(text)) return null
  const id = Number(text)
  return Number.isSafeInteger(id) && !current.value.items.some((item) => item.id === id) ? source.byId(id) : null
})

function replace(key: string, items: PickerItem[]) {
  emit('update:selected', { ...props.selected, [key]: items })
}
function toggle(item: PickerItem) {
  if (props.disabled) return
  const key = tab.value!.key
  if (isChosen(item)) replace(key, chosen(key).filter((entry) => entry.id !== item.id))
  else if (!blockedText(item)) replace(key, [...chosen(key), item])
}
function remove(item: PickerItem) {
  if (!props.disabled) replace(tab.value!.key, chosen(tab.value!.key).filter((entry) => entry.id !== item.id))
}
const shownChips = computed(() => {
  const list = chosen(tab.value!.key)
  return expanded.value ? list : list.slice(0, props.collapseAt)
})
const hiddenCount = computed(() => chosen(tab.value!.key).length - shownChips.value.length)
const emptyText = computed(() => {
  const source = tab.value!, state = current.value
  if (!source.search) return ''
  if (source.needsKeyword && !state.keyword.trim()) return '输入关键词搜索。'
  if (!state.loaded || state.items.length) return ''
  return state.keyword.trim() ? '没有匹配项，已选的仍保留。' : source.empty ?? '暂无可选项。'
})
const countText = computed(() => {
  const state = current.value
  if (!state.loaded || !state.items.length) return ''
  if (state.total !== null) return `共 ${state.total} 个${state.keyword.trim() ? '匹配' : ''}，已列出 ${state.items.length} 个`
  if (state.next) return `已列出 ${state.items.length} 个`
  return state.more ? `匹配较多，只列出前 ${state.items.length} 个，请换更具体的关键词` : `共 ${state.items.length} 个匹配`
})
</script>

<template>
  <div class="entity-picker">
    <ElTabs v-if="tabs.length > 1" v-model="active" class="picker-tabs">
      <ElTabPane v-for="item in tabs" :key="item.key" :name="item.key">
        <template #label>{{ item.title }}<span class="badge ms-2 picker-tab-count">{{ chosen(item.key).length }}</span></template>
      </ElTabPane>
    </ElTabs>
    <div class="picker-chosen" :aria-label="`已选${tab?.title ?? ''}`">
      <div class="d-flex align-items-center mb-2">
        <span class="fw-medium">已选{{ tab?.title }}</span>
        <span class="ms-2 text-secondary picker-chosen-count">{{ chosen(tab!.key).length }} 个</span>
      </div>
      <div v-if="chosen(tab!.key).length" class="d-flex flex-wrap gap-2 picker-chips">
        <span v-for="item in shownChips" :key="item.id" class="picker-chip" :title="item.chip ?? item.label">
          <span class="picker-chip-text">{{ item.chip ?? item.label }}</span>
          <button v-if="!disabled" type="button" class="picker-chip-remove" :aria-label="`移除 ${item.chip ?? item.label}`" @click="remove(item)">×</button>
        </span>
        <ElButton v-if="hiddenCount > 0" text size="small" class="picker-expand" @click="expanded = true">还有 {{ hiddenCount }} 个</ElButton>
        <ElButton v-else-if="expanded && chosen(tab!.key).length > collapseAt" text size="small" class="picker-expand" @click="expanded = false">收起</ElButton>
      </div>
      <p v-else class="text-secondary small mb-0">还没有选择。</p>
    </div>
    <div class="picker-search">
      <ElInput
        :model-value="current.keyword"
        type="search"
        clearable
        maxlength="100"
        :placeholder="tab?.placeholder"
        :aria-label="tab?.placeholder"
        :disabled="disabled"
        @update:model-value="onKeyword"
        @keydown.enter.prevent
      />
      <div class="list-group picker-results mt-2" role="listbox" :aria-label="`可选${tab?.title ?? ''}`" aria-multiselectable="true" :aria-busy="current.loading">
        <button v-if="typedId" type="button" class="list-group-item list-group-item-action d-flex align-items-center gap-2 picker-option" :disabled="disabled || !!blockedText(typedId)"
          role="option" :aria-selected="isChosen(typedId)" @click="toggle(typedId)">
          <span class="text-break">按 ID 添加：{{ typedId.label }}</span>
          <span class="ms-auto small text-nowrap picker-state">{{ isChosen(typedId) ? '已选' : blockedText(typedId) || '添加' }}</span>
        </button>
        <button
          v-for="item in current.items"
          :key="item.id"
          type="button"
          :class="['list-group-item list-group-item-action d-flex align-items-center gap-2 picker-option', isChosen(item) && 'is-chosen']"
          role="option"
          :aria-selected="isChosen(item)"
          :disabled="disabled || !!blockedText(item)"
          @click="toggle(item)"
        >
          <span class="picker-mark" aria-hidden="true">{{ isChosen(item) ? '✓' : '' }}</span>
          <span class="min-w-0 text-start">
            <span class="d-block text-break">{{ item.label }}</span>
            <span v-if="item.detail" class="d-block text-secondary small text-break">{{ item.detail }}</span>
          </span>
          <span v-if="item.badge" class="badge bg-yellow-lt">{{ item.badge }}</span>
          <span class="ms-auto small text-nowrap picker-state">{{ isChosen(item) ? '已选' : blockedText(item) || '添加' }}</span>
        </button>
        <div v-if="emptyText" class="list-group-item text-secondary picker-empty">{{ emptyText }}</div>
        <div v-if="current.warning" class="list-group-item text-warning picker-warning">{{ current.warning }}</div>
        <div v-if="current.error" class="list-group-item text-danger picker-error" role="alert">
          {{ current.error }}
          <ElButton text size="small" @click="load(tab!.key, Math.max(current.page, 0) + 1)">重试</ElButton>
        </div>
        <div v-if="current.loading" class="list-group-item text-secondary picker-loading" role="status">正在读取…</div>
      </div>
      <div class="d-flex align-items-center gap-2 mt-2 small text-secondary">
        <span class="picker-count">{{ countText }}</span>
        <ElButton v-if="canPageOn" size="small" class="ms-auto picker-more" :loading="current.loading" @click="load(tab!.key, current.page + 1)">加载更多</ElButton>
      </div>
      <div v-if="tab?.hint" class="form-hint">{{ tab.hint }}</div>
    </div>
  </div>
</template>
