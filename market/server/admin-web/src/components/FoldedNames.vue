<script setup lang="ts">
import FoldedList from '@/components/FoldedList.vue'

/** Names run together with 、 in a table cell, folded past `limit` (「还有 N 个」); 「—」 for none. */
withDefaults(defineProps<{ names: string[]; limit?: number }>(), { limit: 12 })
</script>

<template>
  <FoldedList v-if="names.length" :items="names" :limit="limit" tag="span" class="folded-names"><template #default="{ item }">{{ item }}</template></FoldedList>
  <span v-else class="text-secondary">—</span>
</template>
