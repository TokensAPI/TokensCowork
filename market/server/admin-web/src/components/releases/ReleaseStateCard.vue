<script setup lang="ts">
import { STATUS, type ReleaseStatus } from '../../appReleases'

/**
 * A rollout's first card on its detail page (app and plugin versions alike): its status, what that
 * means, and the actions the status allows. The page confirms and performs them.
 */
export type ReleaseAction = 'start' | 'resume' | 'full' | 'pause'
defineProps<{ status: ReleaseStatus; busy: boolean; meaning: string; deletable?: boolean }>()
const emit = defineEmits<{ act: [name: ReleaseAction, status: ReleaseStatus]; remove: [] }>()
</script>

<template>
  <section class="card mb-3" aria-labelledby="release-state-title">
    <div class="card-body">
      <div class="d-flex flex-wrap align-items-start gap-3">
        <div class="flex-fill release-state">
          <h3 id="release-state-title" class="card-title mb-1">现在：{{ STATUS[status].name }}</h3>
          <p class="text-secondary mb-0">{{ meaning }}</p>
        </div>
        <div class="btn-list">
          <button v-if="status === 'draft'" class="btn btn-primary" type="button" :disabled="busy" @click="emit('act', 'start', 'rolling')">开始发布</button>
          <button v-if="status === 'paused'" class="btn btn-primary" type="button" :disabled="busy" @click="emit('act', 'resume', 'rolling')">继续发布</button>
          <button v-if="status === 'rolling' || status === 'paused'" class="btn" type="button" :disabled="busy" @click="emit('act', 'full', 'full')">改为全量</button>
          <button v-if="status === 'rolling' || status === 'full'" class="btn btn-outline-danger" type="button" :disabled="busy" @click="emit('act', 'pause', 'paused')">暂停</button>
          <button v-if="deletable && status === 'draft'" class="btn btn-ghost-danger" type="button" :disabled="busy" @click="emit('remove')">删除草稿</button>
        </div>
      </div>
    </div>
  </section>
</template>
