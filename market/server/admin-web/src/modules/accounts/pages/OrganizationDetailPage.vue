<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { request } from '@/core/api'
import { notify } from '@/core/feedback'
import { shell, useRefresh } from '@/core/shell'
import { useRequest } from '@/core/useRequest'
import { ElButton } from '@/core/ui'
import { loadPluginIndex, type PluginIndexEntry } from '@/shared/plugins'
import type { SubjectRollouts } from '@/shared/rollout'
import type { Organization } from '@/shared/directory'
import RolloutMembership from '@/components/releases/RolloutMembership.vue'
import GrantsDialog from '@/components/GrantsDialog.vue'
import ActivityList from '@/modules/system/components/ActivityList.vue'
import type { AuditEvent } from '@/modules/system/activity'
import OrganizationPlugins from '../components/OrganizationPlugins.vue'

/**
 * One organization from the people side (#organizations/<id>, platform administrator): what its
 * members can use (OrganizationPlugins, the same view its own administrator has), which rollout
 * lists it is on and what each gives its members now (GET …/rollouts), and the latest changes made
 * to it. Its grants change in the same 授权插件 dialog as on the directory.
 */
const route = useRoute()
const id = computed(() => Number(route.params.org))
const organization = ref<Organization | null>(null)
const rollouts = useRequest(() => request<SubjectRollouts>(`/api/v1/organizations/${id.value}/rollouts`))
// The plugin list the grants dialog chooses from; 授权插件 waits for it, and a failed read says so
// (with 重试) instead of offering a dialog with nothing to choose.
const index = useRequest<PluginIndexEntry[]>(loadPluginIndex)
const plugins = computed(() => index.data.value ?? [])
const pluginsView = ref<InstanceType<typeof OrganizationPlugins>>()
const activity = ref<InstanceType<typeof ActivityList>>()
const grants = ref<InstanceType<typeof GrantsDialog>>()
const title = computed(() => (organization.value ? `${organization.value.name} (#${id.value})` : `组织 #${id.value}`))
// The changes made to this organization: its record, its grants, its administrator's switches.
const onlyThis = (event: AuditEvent) =>
  (event.action === 'organization.updated' && event.target === String(id.value))
  || (event.action === 'grants.updated' && event.target === `org:${id.value}`)
  || (event.action === 'tenant.plugin.updated' && event.target.startsWith(`${id.value}:`))

const readIndex = () => index.run()
async function load() {
  const [ok] = await Promise.all([rollouts.run(), pluginsView.value?.load(), activity.value?.load(), readIndex()])
  shell.lastRefresh = Date.now()
  return ok
}
useRefresh(async () => {
  if (!(await load())) throw rollouts.error.value ?? new Error('刷新失败')
})
watch(id, () => void rollouts.run(), { immediate: true })
void readIndex()
async function saved(message: string) {
  if (await load()) notify(message)
  else notify(`${message} 但页面刷新失败：${rollouts.error.value?.message ?? ''} 请刷新核对，无需重复保存。`, 'error')
}
const busy = ref(false)
async function openGrants() {
  busy.value = true
  try {
    await grants.value!.show(`/api/v1/organizations/${id.value}`, title.value)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="page-header d-print-none">
    <div class="container-fluid">
      <RouterLink class="d-inline-block mb-2 small" to="/organizations">← 组织</RouterLink>
      <div class="d-flex flex-wrap align-items-center gap-2">
        <div class="min-w-0 flex-fill">
          <div class="page-pretitle">组织</div>
          <div class="d-flex flex-wrap align-items-center gap-2">
            <h2 class="page-title text-break">{{ title }}</h2>
            <span v-if="organization" :class="['badge', organization.enabled ? 'bg-green-lt' : 'bg-secondary-lt']">{{ organization.enabled ? '启用' : '已停用' }}</span>
          </div>
          <div class="text-secondary mt-1">能用哪些插件、在哪些灰度名单里、最近的操作记录。</div>
        </div>
        <ElButton type="primary" class="page-primary" :loading="busy" :disabled="!index.data.value" @click="openGrants">授权插件</ElButton>
      </div>
    </div>
    <div v-if="index.error.value" class="container-fluid mt-3">
      <div class="alert alert-danger d-flex flex-wrap align-items-center gap-2 mb-0 plugin-index-error" role="alert">
        <span class="text-break me-auto">插件列表读取失败：{{ index.error.value.message }}（授权插件需要它）</span>
        <ElButton size="small" :loading="index.loading.value" @click="index.run()">重试</ElButton>
      </div>
    </div>
  </div>
  <div class="page-body">
    <div class="container-fluid d-flex flex-column gap-3">
      <section aria-label="能用的插件">
        <OrganizationPlugins ref="pluginsView" :organization-id="id" @loaded="(org) => (organization = org)" />
      </section>
      <section aria-label="灰度发布">
        <RolloutMembership :rollouts="rollouts.data.value ?? null" :loading="rollouts.loading.value" :error="rollouts.error.value?.message" @retry="rollouts.run()" />
      </section>
      <section class="card" aria-labelledby="org-keys-title">
        <div class="card-body">
          <h3 id="org-keys-title" class="card-title mb-1">Key</h3>
          <p class="text-secondary mb-0">市场登记的 Key 不归属于组织：按 Key 的单独授权只对那个 Key 生效，与组织授权互不影响。在 <RouterLink to="/keys">Key</RouterLink> 页查看与授权。</p>
        </div>
      </section>
      <section aria-label="最近的操作记录">
        <ActivityList ref="activity" :only="onlyThis" empty-title="最近 100 条操作记录里没有这个组织的变更">
          <template #toolbar><div class="card-header"><h3 class="card-title">最近的操作记录</h3></div></template>
        </ActivityList>
      </section>
    </div>
  </div>
  <GrantsDialog ref="grants" :plugins="plugins" @saved="saved" />
</template>
