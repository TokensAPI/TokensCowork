<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { ApiError, request } from '@/core/api'
import { notify, runAction } from '@/core/feedback'
import { confirmAction } from '@/core/confirm'
import { shell, useRefresh } from '@/core/shell'
import { useRequest } from '@/core/useRequest'
import { useRowReads } from '@/core/useRowReads'
import { ElButton, ElInput, ElTableColumn } from '@/core/ui'
import { loadUsers, userLabel, type MarketUser } from '@/shared/directory'
import { loadPluginIndex, type PluginIndexEntry } from '@/shared/plugins'
import { ICONS } from '@/components/icons'
import { NAV } from '../module'
import AppIcon from '@/components/AppIcon.vue'
import PageHeader from '@/components/PageHeader.vue'
import ListCard from '@/components/ListCard.vue'
import RowActions from '@/components/RowActions.vue'
import FormDialog from '@/components/FormDialog.vue'
import FormField from '@/components/FormField.vue'
import RemoteSelect from '@/components/RemoteSelect.vue'
import { positiveId } from '@/core/form'
import { searchTokensApiUsers, type PickerItem } from '@/shared/picker'
import GrantsDialog from '@/components/GrantsDialog.vue'
import type { UserAccess } from '@/modules/accounts/components/UserHoldings.vue'
import UserAccessCell from '@/modules/accounts/components/UserAccessCell.vue'

/**
 * The Users page (#users): TokensAPI users the platform grants plugins
 * to one by one. A user grant follows the user to every Key they own. TokensAPI keeps the accounts;
 * the market only records the user number and the name shown here. The effective plugins of the users
 * on the current page are asked once per load and drawn in when they arrive, so a slow TokensAPI never
 * holds up the page.
 */
const view = NAV.users
const directory = useRequest(async () => {
  const [list, plugins] = await Promise.all([loadUsers(), loadPluginIndex()])
  return { users: list.items, searchReady: list.searchReady, plugins }
})
const users = computed(() => directory.data.value?.users ?? [])
const plugins = computed<PluginIndexEntry[]>(() => directory.data.value?.plugins ?? [])
const searchReady = computed(() => directory.data.value?.searchReady ?? false)
const query = ref('')
const visible = computed(() => {
  const term = query.value.trim().toLowerCase()
  return users.value.filter((user) => `${user.name} ${user.id}`.toLowerCase().includes(term))
})
const label = (id: number) => userLabel(users.value, id)
const note = computed(() =>
  searchReady.value
    ? `共 ${users.value.length} 个用户。添加时可从 TokensAPI 搜索。`
    : `共 ${users.value.length} 个用户。未配置 TokensAPI 用户搜索，添加时需手动填写用户 ID。`,
)

// Each user's restricted plugins with where they come from ({ value } once read, { error } if not).
// Every user costs the market a TokensAPI lookup, so only the rows on the current page are read, a
// few at a time, each once per load; turning the page reads the new rows, and a reload starts over.
const access = useRowReads((id: number) => request<UserAccess>(`/api/v1/users/${id}/plugins`))
const page = ref(1)
const pageSize = ref(20)
const pageIds = computed(() => visible.value.slice((page.value - 1) * pageSize.value, page.value * pageSize.value).map((user) => user.id))
// A new list starts the reads over (synchronously, so the page watcher below never asks for the new
// rows under the old load first); a failed reload keeps what was read.
watch(() => directory.data.value, () => {
  access.reset()
  access.want(pageIds.value)
}, { flush: 'sync' })
watch(pageIds, (ids) => access.want(ids))

async function load() {
  const ok = await directory.run()
  if (ok) {
    shell.counts.users = users.value.length
    shell.lastRefresh = Date.now()
  }
  return ok
}
async function reload(message: string) {
  if (await load()) notify(message)
  else notify(`${message} 但页面刷新失败：${directory.error.value?.message ?? ''} 请刷新核对，无需重复保存。`, 'error')
}
useRefresh(async () => {
  if (!(await load())) throw directory.error.value ?? new Error('刷新失败')
})
onMounted(load)

// ── Add / rename ───────────────────────────────────────────────────────────
// Someone TokensAPI knows is found by search (a page at a time) and fills both fields; either can
// also be typed. Closing with something typed asks first.
const form = reactive({ open: false, editing: null as MarketUser | null, id: '' as string | number, name: '', found: '' as string | number, pending: false, error: '', baseline: '' })
const formDraft = () => JSON.stringify([String(form.id).trim(), form.name.trim()])
const formDirty = computed(() => form.open && formDraft() !== form.baseline)
function edit(user: MarketUser | null = null) {
  Object.assign(form, { open: true, editing: user, id: user?.id ?? '', name: user?.name ?? '', found: '', pending: false, error: '' })
  form.baseline = formDraft()
}
function pick(user: PickerItem | null) {
  if (!user) return
  form.id = user.id
  form.name = user.name ?? ''
}
const grants = ref<InstanceType<typeof GrantsDialog>>()
async function save() {
  const id = Number(form.id)
  const name = form.name.trim()
  const adding = !form.editing
  form.pending = true
  form.error = ''
  const ok = await runAction(() => request(`/api/v1/users/${id}`, { name }), {
    onError: (message, cause) => {
      if (!(cause instanceof ApiError && cause.status === 401)) form.error = message
    },
  })
  form.pending = false
  if (!ok) return
  form.open = false
  await reload(adding ? `${name} 已添加。` : '名称已保存。')
  // A new user is added to be granted something; go straight there.
  if (adding && users.value.some((user) => user.id === id)) void grants.value?.show(`/api/v1/users/${id}`, label(id))
}

// ── Rows ───────────────────────────────────────────────────────────────────
const busy = ref<number | null>(null)
async function withRow(user: MarketUser, fn: () => Promise<unknown>) {
  if (busy.value !== null) return
  busy.value = user.id
  try {
    await fn()
  } finally {
    busy.value = null
  }
}
async function remove(user: MarketUser) {
  const held = user.plugins.length ? `它的 ${user.plugins.length} 项插件授权一并撤掉，对该用户名下所有 Key 生效。` : '它目前没有单独授权的插件。'
  if (!(await confirmAction({ title: `移除用户 ${label(user.id)}？`, ok: '移除用户', text: `${held}TokensAPI 里的账号、组织授权和单独登记的 Key 不受影响。` }))) return
  await withRow(user, async () => {
    if (await runAction(() => request(`/api/v1/users/${user.id}`, undefined, 'DELETE'))) await reload('用户已移除。')
  })
}
const moreFor = (user: MarketUser) => [{ label: '改名', run: () => edit(user) }, 'divider' as const, { label: '移除', danger: true, run: () => void remove(user) }]
const openGrants = (user: MarketUser) => void withRow(user, () => grants.value!.show(`/api/v1/users/${user.id}`, label(user.id)))

// ── Any user's effective plugins ───────────────────────────────────────────
// Any TokensAPI user by number, registered here or not: read-only, nothing is added to the list.
const lookupId = ref<string | number>('')
const router = useRouter()
// Any TokensAPI user by number, in the directory or not: their detail is read-only for those outside it.
function showAccess() {
  const id = Number(lookupId.value)
  if (Number.isSafeInteger(id) && id > 0) void router.push(`/users/${id}`)
}
</script>

<template>
  <PageHeader :title="view.title" :description="view.description">
    <template #actions>
      <ElButton type="primary" class="page-primary" @click="edit()"><AppIcon :paths="ICONS.plus" />添加用户</ElButton>
    </template>
  </PageHeader>
  <div class="page-body">
    <div class="container-fluid">
      <section aria-label="用户">
        <ListCard
          v-model:page="page"
          v-model:page-size="pageSize"
          :rows="visible"
          :reset-key="query"
          unit="个用户"
          row-key="id"
          :loading="directory.loading.value"
          :ready="!!directory.data.value"
          :error="directory.error.value?.message"
          :row-class="(user: MarketUser) => (busy === user.id ? 'is-busy' : '')"
          :empty-title="users.length ? '没有匹配的用户' : '暂无用户'"
          :empty-subtitle="users.length ? '' : '添加后可单独给该用户授权插件，对其名下所有 Key 生效。'"
          @retry="load"
        >
          <template #toolbar>
            <div class="card-body border-bottom py-3 d-flex flex-wrap gap-2">
              <ElInput v-model="query" class="flex-grow-1 w-auto" type="search" clearable placeholder="搜索用户名称或 ID" aria-label="搜索用户名录">
                <template #prefix><AppIcon :paths="ICONS.search" /></template>
              </ElInput>
              <form class="d-flex gap-2 user-lookup" @submit.prevent="showAccess">
                <ElInput v-model="lookupId" type="number" min="1" max="9007199254740991" step="1" required placeholder="任意用户 ID" aria-label="按用户 ID 查看授权" />
                <ElButton native-type="submit">查看</ElButton>
              </form>
            </div>
          </template>
          <ElTableColumn label="用户" min-width="160">
            <template #default="{ row }"><RouterLink class="fw-medium text-break" :to="`/users/${row.id}`">{{ row.name }}</RouterLink></template>
          </ElTableColumn>
          <ElTableColumn label="用户 ID" min-width="100">
            <template #default="{ row }"><span class="font-monospace">{{ row.id }}</span></template>
          </ElTableColumn>
          <ElTableColumn label="授权插件" min-width="260">
            <template #default="{ row }">
              <UserAccessCell :reads="access.rows" :id="row.id" :granted="row.plugins" :plugins="plugins" @retry="access.retry(row.id)" />
            </template>
          </ElTableColumn>
          <ElTableColumn label="操作" align="right" min-width="200">
            <template #default="{ row }">
              <RowActions :name="label(row.id)" :primary="{ label: '授权插件', run: () => openGrants(row as MarketUser) }" :more="moreFor(row as MarketUser)" :disabled="busy === row.id" />
            </template>
          </ElTableColumn>
          <template #footer>
            <div v-if="directory.data.value" class="card-footer text-secondary">{{ note }}</div>
          </template>
        </ListCard>
      </section>
    </div>
  </div>

  <FormDialog :open="form.open" id="user-dialog" :title="form.editing ? '修改名称' : '添加用户'" close-label="关闭用户编辑" :pending="form.pending" :error="form.error" :dirty="formDirty"
    @submit="save" @close="form.open = false">
    <FormField v-if="!form.editing && searchReady" label="在 TokensAPI 搜索" hint="选中后自动填写下面的 ID 和名称。">
      <RemoteSelect v-model="form.found" label="在 TokensAPI 搜索用户" placeholder="用户名、显示名或用户 ID" :search="searchTokensApiUsers" needs-keyword class="user-lookup" @change="pick" />
    </FormField>
    <FormField label="TokensAPI 用户 ID" for="user-id" :value="form.id" required :check="positiveId('用户 ID')" :hint="form.editing ? '用户 ID 不可修改。' : ''">
      <ElInput id="user-id" v-model="form.id" inputmode="numeric" maxlength="16" :readonly="!!form.editing" />
    </FormField>
    <FormField label="显示名称" for="user-name" :value="form.name" required :max="200" hint="只记用户 ID 和名称，账号本身在 TokensAPI。">
      <ElInput id="user-name" v-model="form.name" maxlength="200" />
    </FormField>
  </FormDialog>


  <GrantsDialog ref="grants" :plugins="plugins" @saved="reload" />
</template>
