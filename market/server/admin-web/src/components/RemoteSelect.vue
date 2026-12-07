<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { ElButton, ElOption, ElSelect } from '@/core/ui'
import { errorText } from '@/core/api'
import type { PickerItem, PickerSearch } from '@/shared/picker'

/**
 * The picker's one-item form, as a dropdown (a filter, a plugin to work on, a user to add): Element
 * Plus's select, searched by the market a page at a time (the same PickerSearch sources as
 * EntityPicker), with 「加载更多」 at the foot of the list. Nothing is read until it is opened.
 *
 * `modelValue` is the chosen id ('' for none); `selected` names it before any search has run (a
 * filter restored from the address, the plugin a page opened on). `allowCreate` offers what was
 * typed as a value of its own (a full model name the list does not hold). `change` carries the
 * chosen item, or null once cleared.
 */
const props = withDefaults(defineProps<{
  modelValue: string | number | ''
  search: PickerSearch
  selected?: PickerItem | null
  placeholder?: string
  label: string
  needsKeyword?: boolean
  allowCreate?: boolean
  clearable?: boolean
  disabled?: boolean
  /** Shown in place of the list when there is nothing at all. */
  empty?: string
}>(), { selected: null, placeholder: '', needsKeyword: false, allowCreate: false, clearable: true, disabled: false, empty: '' })
const emit = defineEmits<{ 'update:modelValue': [value: string | number | '']; change: [item: PickerItem | null] }>()

const items = ref<PickerItem[]>([])
const keyword = ref('')
const page = ref(0)
const total = ref<number | null>(null)
const more = ref(false)
const loading = ref(false)
const error = ref('')
const loaded = ref(false)
const chosen = ref<PickerItem | null>(props.selected)
watch(() => props.selected, (value) => (chosen.value = value))
watch(() => props.modelValue, (value) => {
  if (value === '' || value === null || value === undefined) chosen.value = null
})
let turn = 0

async function load(at: number) {
  const text = keyword.value.trim()
  if (props.needsKeyword && !text) {
    items.value = []
    total.value = null
    more.value = false
    loaded.value = false
    turn++
    return
  }
  const mine = ++turn
  loading.value = true
  error.value = ''
  try {
    const found = await props.search(text, at)
    if (mine !== turn) return
    items.value = at === 1 ? found.items : [...items.value, ...found.items.filter((item) => !items.value.some((seen) => seen.id === item.id))]
    page.value = at
    total.value = found.total ?? null
    more.value = !!found.more
    loaded.value = true
  } catch (cause) {
    if (mine === turn) error.value = errorText(cause)
  } finally {
    if (mine === turn) loading.value = false
  }
}
let timer: ReturnType<typeof setTimeout> | undefined
function onQuery(text: string) {
  keyword.value = text
  clearTimeout(timer)
  timer = setTimeout(() => void load(1), 250)
}
onBeforeUnmount(() => clearTimeout(timer))
function onOpen(open: boolean) {
  if (open && !loaded.value && !loading.value) void load(1)
}

/** The list: the chosen item first when a search has not brought it, and what was typed when allowed. */
const options = computed(() => {
  const list = [...items.value]
  const typed = keyword.value.trim()
  if (props.allowCreate && typed && !list.some((item) => String(item.id) === typed)) list.unshift({ id: typed, label: `使用「${typed}」` })
  if (chosen.value && !list.some((item) => item.id === chosen.value!.id)) list.unshift(chosen.value)
  return list
})
const canPageOn = computed(() => total.value !== null && items.value.length < total.value)
const footnote = computed(() => {
  if (error.value) return error.value
  if (props.needsKeyword && !keyword.value.trim()) return '输入关键词搜索'
  if (loaded.value && !items.value.length) return keyword.value.trim() ? '没有匹配项' : props.empty || '暂无可选项'
  if (more.value && total.value === null) return `匹配较多，只列出前 ${items.value.length} 个，请换更具体的关键词`
  return total.value !== null && items.value.length ? `共 ${total.value} 个，已列出 ${items.value.length} 个` : ''
})

function pick(value: string | number | '' | undefined) {
  const id = value ?? ''
  const item = id === '' ? null : options.value.find((entry) => entry.id === id) ?? null
  chosen.value = item && item.label.startsWith('使用「') && item.id === keyword.value.trim() ? { id: item.id, label: String(item.id) } : item
  emit('update:modelValue', id)
  emit('change', chosen.value)
}
</script>

<template>
  <ElSelect
    :model-value="modelValue === '' ? undefined : modelValue"
    class="remote-select"
    filterable
    remote
    :remote-method="onQuery"
    :loading="loading"
    :clearable="clearable"
    :disabled="disabled"
    :placeholder="placeholder"
    :aria-label="label"
    :teleported="false"
    :popper-options="{ strategy: 'fixed' }"
    remote-show-suffix
    @visible-change="onOpen"
    @update:model-value="pick"
  >
    <ElOption v-for="item in options" :key="item.id" :value="item.id" :label="item.chip ?? item.label" class="remote-option">
      <span class="remote-option-label text-truncate">{{ item.label }}</span>
      <span v-if="item.detail" class="remote-option-detail text-secondary small text-truncate">{{ item.detail }}</span>
      <span v-if="item.badge" class="badge bg-yellow-lt ms-1">{{ item.badge }}</span>
    </ElOption>
    <template #empty>
      <div class="remote-select-empty text-secondary small">{{ loading ? '正在读取…' : footnote || '暂无可选项' }}</div>
    </template>
    <template v-if="options.length" #footer>
      <div class="d-flex align-items-center gap-2 small text-secondary remote-select-footer">
        <span class="remote-select-count">{{ loading ? '正在读取…' : footnote }}</span>
        <ElButton v-if="canPageOn" size="small" text class="ms-auto remote-select-more" :loading="loading" @click.stop="load(page + 1)">加载更多</ElButton>
      </div>
    </template>
  </ElSelect>
</template>
