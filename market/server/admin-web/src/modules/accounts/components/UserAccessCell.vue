<script setup lang="ts">
import { computed } from 'vue'
import { ElButton } from '@/core/ui'
import type { RowRead } from '@/core/useRowReads'
import { pluginName, type PluginIndexEntry } from '@/shared/plugins'
import FoldedNames from '@/components/FoldedNames.vue'
import UserHoldings, { type UserAccess } from './UserHoldings.vue'

/**
 * One user's 授权插件 cell on the Users page: 正在读取… until their effective plugins are in, then
 * what they hold and where from; if the read failed, their own grants with the reason and 重试.
 * It looks its row up in `reads` itself, so an answer redraws this cell and not the whole table.
 */
const props = defineProps<{ reads: Map<number, RowRead<UserAccess>>; id: number; granted: string[]; plugins: PluginIndexEntry[] }>()
const emit = defineEmits<{ retry: [] }>()
const read = computed(() => props.reads.get(props.id))
</script>

<template>
  <span v-if="!read" class="text-secondary">正在读取…</span>
  <UserHoldings v-else-if="read.value" :view="read.value" :plugins="plugins" />
  <template v-else>
    <div><FoldedNames :names="granted.map((plugin) => pluginName(plugins, plugin))" /></div>
    <div class="text-danger small access-error">
      实际授权读取失败：{{ read.error }}
      <ElButton text size="small" type="primary" class="access-retry" @click="emit('retry')">重试</ElButton>
    </div>
  </template>
</template>
