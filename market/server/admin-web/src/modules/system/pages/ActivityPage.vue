<script setup lang="ts">
import { ref } from 'vue'
import { shell, useRefresh } from '@/core/shell'
import { NAV } from '../module'
import PageHeader from '@/components/PageHeader.vue'
import ActivityList from '../components/ActivityList.vue'

/** The activity log (#activity): the latest management changes (ActivityList, the whole of it). */
const view = NAV.activity
const list = ref<InstanceType<typeof ActivityList>>()
useRefresh(async () => {
  if (!(await list.value?.load())) throw list.value?.error ?? new Error('刷新失败')
})
</script>

<template>
  <PageHeader :title="view.title" :description="view.description" />
  <div class="page-body">
    <div class="container-fluid">
      <section aria-label="操作记录">
        <ActivityList ref="list" @loaded="shell.lastRefresh = Date.now()">
          <template #footer>
            <div class="card-footer text-secondary">显示最近 100 条管理变更，服务端最多保留 5000 条，不记录 API Key 明文。</div>
          </template>
        </ActivityList>
      </section>
    </div>
  </div>
</template>
