<script setup lang="ts" generic="Row extends object">
import { computed, ref, watch } from 'vue'
import { ElTable } from '@/core/ui'
import DataPager from './DataPager.vue'

/**
 * Every list of the console: a card with a toolbar, Element Plus's table (its columns are the page's
 * ElTableColumn children) or, with `table` off, the page's own `items` layout (cards), the empty
 * state, the pager, and a footer note. The table scrolls sideways inside the card on a narrow screen.
 * While a read is in flight a thin bar runs along the top and the rows dim, but stay; the first read
 * shows 「正在加载…」. A read that failed with nothing to show says so, with 重试.
 *
 * Paging is always here, through the one DataPager:
 * - by default on the client: `rows` is the whole list and one page of it is shown (20 / 50 / 100
 *   per page). The page goes back to 1 when `resetKey` changes (a search or filter), and steps back
 *   when the list shrinks under it. `page` / `pageSize` may be bound (v-model) to keep them elsewhere,
 *   e.g. in the address.
 * - with `server` ({ page, pageSize, total }): `rows` is the page the server answered; `go` and
 *   `size` ask the page for another one.
 * The pager hides itself when everything fits on one page.
 */
const props = withDefaults(
  defineProps<{
    rows: Row[]
    rowKey?: string | ((row: Row) => string)
    loading?: boolean
    ready?: boolean
    error?: string
    emptyTitle: string
    emptySubtitle?: string
    label?: string
    rowLink?: boolean
    rowClass?: (row: Row) => string
    /** Off: the page draws the rows itself in the `items` slot (e.g. as cards). */
    table?: boolean
    server?: { page: number; pageSize: number; total: number } | null
    page?: number
    pageSize?: number
    pageSizes?: number[]
    resetKey?: unknown
    unit?: string
    pagerLabel?: string
  }>(),
  {
    rowKey: undefined, loading: false, ready: true, error: '', emptySubtitle: '', label: undefined, rowLink: false, rowClass: undefined,
    table: true, server: null, page: undefined, pageSize: undefined, pageSizes: () => [20, 50, 100], resetKey: undefined, unit: '条', pagerLabel: '列表分页',
  },
)
const emit = defineEmits<{
  retry: []
  open: [row: Row]
  'row-click': [row: Row, column: unknown, event: Event]
  go: [page: number]
  size: [pageSize: number]
  'update:page': [page: number]
  'update:pageSize': [pageSize: number]
}>()

// ── Paging ─────────────────────────────────────────────────────────────────
const ownPage = ref(1)
const ownSize = ref(props.pageSizes[0] ?? 20)
const clientPage = computed(() => props.page ?? ownPage.value)
const clientSize = computed(() => props.pageSize ?? ownSize.value)
const total = computed(() => (props.server ? props.server.total : props.rows.length))
const current = computed(() => (props.server ? props.server.page : clientPage.value))
const size = computed(() => (props.server ? props.server.pageSize : clientSize.value))
/** The rows on screen: the server's page as it is, or one page of the whole list. */
const shown = computed(() => (props.server ? props.rows : props.rows.slice((clientPage.value - 1) * clientSize.value, clientPage.value * clientSize.value)))

function setPage(page: number) {
  ownPage.value = page
  emit('update:page', page)
}
function go(page: number) {
  if (props.server) emit('go', page)
  else setPage(page)
}
function resize(next: number) {
  if (props.server) return emit('size', next)
  // The first row on screen stays on screen.
  const first = (clientPage.value - 1) * clientSize.value
  ownSize.value = next
  emit('update:pageSize', next)
  setPage(Math.floor(first / next) + 1)
}
watch(() => props.resetKey, () => {
  if (!props.server && clientPage.value !== 1) setPage(1)
})
// A list that shrank under the page (a search, a removal) shows its last page instead of nothing.
watch(() => props.rows.length, (length) => {
  if (props.server) return
  const last = Math.max(1, Math.ceil(length / clientSize.value))
  if (clientPage.value > last) setPage(last)
})

const host = ref<HTMLDivElement>()
defineExpose({ host })
</script>

<template>
  <div class="card list-card">
    <slot name="toolbar" />
    <div v-if="loading && ready" class="progress progress-sm rounded-0 list-loading" aria-hidden="true"><div class="progress-bar progress-bar-indeterminate"></div></div>
    <div v-if="!ready && loading" class="empty" role="status">
      <p class="empty-title text-secondary">正在加载…</p>
    </div>
    <div v-else-if="error && rows.length === 0" class="empty" role="alert">
      <p class="empty-title">加载失败</p>
      <p class="empty-subtitle text-secondary text-break">{{ error }}</p>
      <div class="empty-action"><button type="button" class="btn" @click="emit('retry')">重试</button></div>
    </div>
    <div v-else-if="ready && rows.length === 0" class="empty">
      <p class="empty-title">{{ emptyTitle }}</p>
      <p v-if="emptySubtitle" class="empty-subtitle text-secondary">{{ emptySubtitle }}</p>
    </div>
    <div v-show="rows.length > 0" ref="host" class="table-host" :aria-busy="loading || undefined" :aria-label="label">
      <ElTable
        v-if="table"
        :data="shown"
        :row-key="rowKey"
        :row-class-name="({ row }: { row: Row }) => [rowLink ? 'row-link' : '', rowClass?.(row) ?? ''].join(' ')"
        table-layout="auto"
        @row-click="(row: Row, column: unknown, event: Event) => { emit('row-click', row, column, event); if (rowLink) emit('open', row) }"
      >
        <slot />
      </ElTable>
      <slot v-else name="items" :rows="shown" />
    </div>
    <DataPager
      v-if="rows.length > 0"
      :page="current"
      :page-size="size"
      :total="total"
      :sizes="pageSizes"
      :unit="unit"
      :label="pagerLabel"
      :disabled="loading && !!server"
      @go="go"
      @size="resize"
    />
    <slot name="footer" />
  </div>
</template>
