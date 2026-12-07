<script setup lang="ts" generic="T">
import { computed, ref } from 'vue'

/**
 * A read-only list of names that folds past `limit` like the picker's chips: the first ones, then
 * 「还有 N 个」 to show the rest and 「收起」 to fold them again. The slot draws one item; `tag` is the
 * list element (`ul` with `li` items by default, or `span` for names run together with 、).
 */
const props = withDefaults(defineProps<{ items: T[]; limit?: number; tag?: 'ul' | 'span'; itemClass?: string }>(), { limit: 12, tag: 'ul', itemClass: '' })
const open = ref(false)
const shown = computed(() => (open.value ? props.items : props.items.slice(0, props.limit)))
const hidden = computed(() => props.items.length - shown.value.length)
const child = computed(() => (props.tag === 'ul' ? 'li' : 'span'))
</script>

<template>
  <component :is="tag" class="folded-list">
    <component :is="child" v-for="(item, index) in shown" :key="index" :class="itemClass"><template v-if="tag === 'span' && index">、</template><slot :item="item" /></component>
    <component :is="child" v-if="hidden > 0 || (open && items.length > limit)" class="folded-toggle ms-1">
      <button type="button" class="btn btn-link btn-sm p-0 folded-more" @click="open = !open">{{ hidden > 0 ? `还有 ${hidden} 个` : '收起' }}</button>
    </component>
  </component>
</template>
