<script setup lang="ts">
import { computed } from 'vue'
import { ElPagination } from '@/core/ui'

/**
 * The pager every paged list shares (Element Plus's pagination): 「第 x-y 个 · 共 N 个」 on the
 * left, the pages and the page size on the right. Goes in a card's footer; the list asks the server
 * for the page it is told (`go`, `size`).
 */
const props = withDefaults(
  defineProps<{ page: number; pageSize: number; total: number; unit?: string; sizeUnit?: string; sizeLabel?: string; label: string; sizes?: number[]; disabled?: boolean }>(),
  { unit: '个', sizeUnit: '', sizeLabel: '', sizes: () => [10, 20, 50, 100], disabled: false },
)
const emit = defineEmits<{ go: [page: number]; size: [pageSize: number] }>()

const info = computed(() => {
  const first = props.total ? (props.page - 1) * props.pageSize + 1 : 0
  return `第 ${first}-${Math.min(props.total, props.page * props.pageSize)} ${props.unit} · 共 ${props.total} ${props.unit}`
})
const go = (page: number) => {
  if (!props.disabled && page !== props.page) emit('go', page)
}
const size = (pageSize: number) => {
  if (!props.disabled && pageSize !== props.pageSize) emit('size', pageSize)
}
</script>

<template>
  <div class="card-footer d-flex flex-wrap align-items-center gap-2">
    <p class="m-0 text-secondary pager-info">{{ info }}</p>
    <nav class="ms-auto" :aria-label="label">
      <ElPagination
        :current-page="page"
        :page-size="pageSize"
        :total="total"
        :page-sizes="sizes"
        :disabled="disabled"
        :pager-count="7"
        layout="prev, pager, next, sizes"
        background
        size="small"
        :aria-label="sizeLabel || `每页${sizeUnit || unit}数`"
        @current-change="go"
        @size-change="size"
      />
    </nav>
  </div>
</template>
