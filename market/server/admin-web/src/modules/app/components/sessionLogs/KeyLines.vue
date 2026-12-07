<script setup lang="ts">
import { runAction } from '@/core/feedback'
import { maskKey } from '@/lib/key-mask.js'
import { copyText } from '@/modules/app/sessionLogs'

/** A Key masked when the server kept it (sealed), with 复制 for the full value, else only its fingerprint; its note above it. */
defineProps<{ item: { key?: string | null; fingerprint: string; label?: string | null } }>()
const copy = (key: string) => runAction(() => copyText(key, '浏览器不允许复制。'), { success: 'Key 已复制。' })
</script>

<template>
  <div v-if="item.label">{{ item.label }}</div>
  <div v-if="item.key" class="font-monospace small">
    <span class="key-masked">{{ maskKey(item.key) }}</span>
    <button type="button" class="btn btn-link btn-sm p-0 ms-2" @click="copy(item.key)">复制</button>
  </div>
  <div v-else class="font-monospace small text-secondary">未保存原文 · 指纹 {{ (item.fingerprint || '').slice(0, 16) }}</div>
</template>
