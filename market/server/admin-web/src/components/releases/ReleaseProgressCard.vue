<script setup lang="ts">
/** A rollout's 进度 card (app and plugin versions alike): its counts, and how they are counted. */
defineProps<{ counts: { label: string; value: number; unit: string }[]; note: string }>()
</script>

<template>
  <section class="card mb-3" aria-labelledby="release-progress-title">
    <div class="card-header"><h3 id="release-progress-title" class="card-title">进度</h3></div>
    <div class="card-body">
      <div class="row g-3">
        <div v-for="count in counts" :key="count.label" class="col-6 col-md-3"><div class="text-secondary small">{{ count.label }}</div><div class="h2 mb-0">{{ count.value }} <span class="fs-5 fw-normal text-secondary">{{ count.unit }}</span></div></div>
      </div>
      <p class="text-secondary small mb-0 mt-2">{{ note }}</p>
    </div>
  </section>
</template>
