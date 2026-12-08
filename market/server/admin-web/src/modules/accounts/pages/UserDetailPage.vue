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
import RolloutMembership from '@/components/releases/RolloutMembership.vue'
import GrantsDialog from '@/components/GrantsDialog.vue'
import ActivityList from '@/modules/system/components/ActivityList.vue'
import type { AuditEvent } from '@/modules/system/activity'
import UserHoldings, { type UserAccess } from '../components/UserHoldings.vue'

/**
 * One TokensAPI user from the people side (#users/<id>; any user number, in the directory or not):
 * the restricted plugins they really hold and where each comes from (GET …/plugins), which rollout
 * lists name them or their organization and what each gives them now (GET …/rollouts), and the
 * latest changes made to them. A user in the directory is granted plugins in the same 授权插件
 * dialog as on the users page; one outside it is only looked at, never added.
 */
const route = useRoute()
const id = computed(() => Number(route.params.user))
const access = useRequest(() => request<UserAccess>(`/api/v1/users/${id.value}/plugins`))
const rollouts = useRequest(() => request<SubjectRollouts>(`/api/v1/users/${id.value}/rollouts`))
// The plugin list the grants dialog chooses from; 授权插件 waits for it, and a failed read says so
// (with 重试) instead of offering a dialog with nothing to choose.
const index = useRequest<PluginIndexEntry[]>(loadPluginIndex)
const plugins = computed(() => index.data.value ?? [])
const activity = ref<InstanceType<typeof ActivityList>>()
const grants = ref<InstanceType<typeof GrantsDialog>>()
const view = computed(() => access.data.value ?? null)
const title = computed(() => (view.value ? `${view.value.name} (#${id.value})` : `用户 #${id.value}`))
const organization = computed(() => {
  const org = view.value?.organization
  if (!org) return null
  return { id: org.id, text: `${org.name ? `${org.name} (#${org.id})` : `组织 #${org.id}`}${!org.registered ? ' · 市场未登记' : !org.enabled ? ' · 已停用' : ''}`, registered: !!org.registered }
})
// The changes made to this user: their directory entry and their grants.
const onlyThis = (event: AuditEvent) => (event.action.startsWith('user.') && event.target === String(id.value)) || (event.action === 'grants.updated' && event.target === `user:${id.value}`)

const readIndex = () => index.run()
async function load() {
  const [heldOk, rolloutsOk] = await Promise.all([access.run(), rollouts.run(), activity.value?.load(), readIndex()])
  shell.lastRefresh = Date.now()
  return heldOk && rolloutsOk
}
useRefresh(async () => {
  if (!(await load())) throw access.error.value ?? rollouts.error.value ?? new Error('刷新失败')
})
watch(id, () => {
  void access.run()
  void rollouts.run()
}, { immediate: true })
void readIndex()
async function saved(message: string) {
  if (await load()) notify(message)
  else notify(`${message} 但页面刷新失败，请刷新核对，无需重复保存。`, 'error')
}
const busy = ref(false)
async function openGrants() {
  busy.value = true
  try {
    await grants.value!.show(`/api/v1/users/${id.value}`, title.value)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="page-header d-print-none">
    <div class="container-fluid">
      <RouterLink class="d-inline-block mb-2 small" to="/users">← 用户</RouterLink>
      <div class="d-flex flex-wrap align-items-center gap-2">
        <div class="min-w-0 flex-fill">
          <div class="page-pretitle">用户</div>
          <div class="d-flex flex-wrap align-items-center gap-2">
            <h2 class="page-title text-break">{{ title }}</h2>
            <span v-if="view" :class="['badge', view.registered ? 'bg-green-lt' : 'bg-secondary-lt']">{{ view.registered ? '已登记' : '未登记（只查看）' }}</span>
          </div>
          <div class="text-secondary mt-1">
            所属组织：
            <RouterLink v-if="organization?.registered" :to="`/organizations/${organization.id}`">{{ organization.text }}</RouterLink>
            <template v-else-if="organization">{{ organization.text }}</template>
            <template v-else>{{ view?.notice ? '未知' : '无' }}</template>
          </div>
        </div>
        <ElButton v-if="view?.registered" type="primary" class="page-primary" :loading="busy" :disabled="!index.data.value" @click="openGrants">授权插件</ElButton>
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
      <section class="card" aria-labelledby="user-holdings-title">
        <div class="card-header">
          <div>
            <h3 id="user-holdings-title" class="card-title">能用的受限插件</h3>
            <div class="card-subtitle">单独授权给本人的，以及经所属组织得到的；公开插件所有人可见，按 Key 的单独授权不归属于用户，均不列出。</div>
          </div>
        </div>
        <div class="card-body">
          <UserHoldings v-if="view" :view="view" :plugins="plugins" />
          <p v-else-if="access.error.value" class="text-danger mb-0" role="alert">{{ access.error.value.message }}</p>
          <p v-else class="text-secondary mb-0" role="status">正在读取…</p>
        </div>
      </section>
      <section aria-label="灰度发布">
        <RolloutMembership :rollouts="rollouts.data.value ?? null" :loading="rollouts.loading.value" :error="rollouts.error.value?.message" @retry="rollouts.run()" />
      </section>
      <section class="card" aria-labelledby="user-keys-title">
        <div class="card-body">
          <h3 id="user-keys-title" class="card-title mb-1">Key</h3>
          <p class="text-secondary mb-0">用户授权对这个用户名下所有 Key 生效；市场登记的 Key 不记录归属，单独授权在 <RouterLink to="/keys">Key</RouterLink> 页。</p>
        </div>
      </section>
      <section aria-label="最近的操作记录">
        <ActivityList ref="activity" :only="onlyThis" empty-title="最近 100 条操作记录里没有这个用户的变更">
          <template #toolbar><div class="card-header"><h3 class="card-title">最近的操作记录</h3></div></template>
        </ActivityList>
      </section>
    </div>
  </div>
  <GrantsDialog ref="grants" :plugins="plugins" @saved="saved" />
</template>
