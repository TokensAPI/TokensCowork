<script setup lang="ts">
import { computed } from 'vue'
import { ElButton, ElPagination } from '@/core/ui'

/**
 * The console's one pager (Element Plus's pagination; nothing else in the console draws one):
 * 「第 x-y 个 · 共 N 个」 on the left, the pages and the page size on the right. ListCard puts it
 * under every list; the session detail uses it for its events. It only says which page is asked for
 * (`go`, `size`); whoever owns the rows shows that page.
 *
 * It steps aside when it has nothing to offer: when every row fits on one page even at the smallest
 * page size. `jumper` adds 「前往 _ 页」 and `edges` the 「第一页」 / 「最后一页」 buttons, for long
 * runs; `bare` drops the card footer around it (for a pager inside a card body). `count` is how many
 * rows there really are when pages are runs of numbers with gaps (the session detail's seq): the pages
 * span `total`, the summary says `count` and how many are missing.
 */
const props = withDefaults(
  defineProps<{
    page: number
    pageSize: number
    total: number
    count?: number
    unit?: string
    sizeUnit?: string
    sizeLabel?: string
    label: string
    sizes?: number[]
    disabled?: boolean
    jumper?: boolean
    edges?: boolean
    bare?: boolean
  }>(),
  { unit: '个', sizeUnit: '', sizeLabel: '', sizes: () => [20, 50, 100], disabled: false, jumper: false, edges: false, bare: false },
)
const emit = defineEmits<{ go: [page: number]; size: [pageSize: number] }>()

const pages = computed(() => Math.max(1, Math.ceil(props.total / props.pageSize)))
/** Hidden when everything fits on one page at any offered size (and nothing is off the first page). */
const needed = computed(() => props.page > 1 || props.total > Math.min(props.pageSize, ...props.sizes))
const info = computed(() => {
  const first = props.total ? (props.page - 1) * props.pageSize + 1 : 0
  const count = props.count ?? props.total
  const missing = count < props.total ? `（缺 ${props.total - count} ${props.unit}）` : ''
  return `第 ${first}-${Math.min(props.total, props.page * props.pageSize)} ${props.unit} · 共 ${count} ${props.unit}${missing}`
})
const go = (page: number) => {
  if (!props.disabled && page >= 1 && page <= pages.value && page !== props.page) emit('go', page)
}
const size = (pageSize: number) => {
  if (!props.disabled && pageSize !== props.pageSize) emit('size', pageSize)
}
</script>

<template>
  <div v-if="needed" :class="['data-pager d-flex flex-wrap align-items-center gap-2', !bare && 'card-footer']">
    <p class="m-0 text-secondary pager-info">{{ info }}</p>
    <nav class="ms-auto d-flex flex-wrap align-items-center gap-2" :aria-label="label">
      <ElButton v-if="edges" size="small" class="pager-first" :disabled="disabled || page <= 1" @click="go(1)">第一页</ElButton>
      <ElPagination
        :current-page="page"
        :page-size="pageSize"
        :total="total"
        :page-sizes="sizes"
        :disabled="disabled"
        :pager-count="7"
        :layout="jumper ? 'prev, pager, next, sizes, jumper' : 'prev, pager, next, sizes'"
        background
        size="small"
        :aria-label="sizeLabel || `每页${sizeUnit || unit}数`"
        @current-change="go"
        @size-change="size"
      />
      <ElButton v-if="edges" size="small" class="pager-last" :disabled="disabled || page >= pages" @click="go(pages)">最后一页</ElButton>
    </nav>
  </div>
</template>
