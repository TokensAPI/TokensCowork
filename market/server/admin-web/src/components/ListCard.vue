<script setup lang="ts" generic="Row extends object">
import { ElTable } from '@/core/ui'

/**
 * A list page's card: a toolbar, Element Plus's table (its columns are the page's ElTableColumn
 * children), the empty state, and a footer (a note, or a DataPager). The table scrolls sideways
 * inside the card on a narrow screen. While a read is in flight a thin bar runs along the top and
 * the rows dim, but stay; the first read shows 「正在加载…」. A read that failed with nothing to show
 * says so, with 重试. A row that opens something (`rowLink`) is clicked anywhere on it.
 */
withDefaults(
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
  }>(),
  { rowKey: undefined, loading: false, ready: true, error: '', emptySubtitle: '', label: undefined, rowLink: false, rowClass: undefined },
)
const emit = defineEmits<{ retry: []; open: [row: Row] }>()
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
    <div v-show="rows.length > 0" class="table-host" :aria-busy="loading || undefined" :aria-label="label">
      <ElTable
        :data="rows"
        :row-key="rowKey"
        :row-class-name="({ row }: { row: Row }) => [rowLink ? 'row-link' : '', rowClass?.(row) ?? ''].join(' ')"
        table-layout="auto"
        @row-click="(row: Row) => rowLink && emit('open', row)"
      >
        <slot />
      </ElTable>
    </div>
    <slot name="footer" />
  </div>
</template>
