<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { ApiError, request } from '@/core/api'
import { notify, runAction } from '@/core/feedback'
import { confirmAction } from '@/core/confirm'
import { shell, useRefresh } from '@/core/shell'
import { useRequest } from '@/core/useRequest'
import { ElButton, ElInput, ElTableColumn } from '@/core/ui'
import { keyLabel, type MarketKey } from '@/shared/directory'
import { maskKey } from '@/lib/key-mask.js'
import { loadPluginIndex, pluginName, type PluginIndexEntry } from '@/shared/plugins'
import { ICONS } from '@/components/icons'
import { NAV } from '../module'
import AppIcon from '@/components/AppIcon.vue'
import PageHeader from '@/components/PageHeader.vue'
import ListCard from '@/components/ListCard.vue'
import RowActions from '@/components/RowActions.vue'
import FormDialog from '@/components/FormDialog.vue'
import FormField from '@/components/FormField.vue'
import FoldedNames from '@/components/FoldedNames.vue'
import GrantsDialog from '@/components/GrantsDialog.vue'

/**
 * The Key page: the directory of `sk-` Keys the platform grants plugins to one by one, from here
 * or from a plugin's access dialog. A Key grant stands on its own: organizations, their switches
 * and user grants never add to or take away from it (#keys, on the /api/v1/keys routes).
 */
interface KeyDirectory {
  keys: MarketKey[]
  displayReady: boolean
  plugins: PluginIndexEntry[]
}

const view = NAV.keys
const directory = useRequest<KeyDirectory>(async () => {
  const [list, plugins] = await Promise.all([request<{ items: MarketKey[]; displayReady: boolean }>('/api/v1/keys'), loadPluginIndex()])
  return { keys: list.items, displayReady: list.displayReady, plugins }
})
const keys = computed(() => directory.data.value?.keys ?? [])
const plugins = computed(() => directory.data.value?.plugins ?? [])
const displayReady = computed(() => directory.data.value?.displayReady ?? false)

/** Reads the page; true when its answer was taken. Counts and the footer time follow. */
async function load() {
  const ok = await directory.run()
  if (ok) {
    shell.counts.keys = keys.value.length
    shell.lastRefresh = Date.now()
  }
  return ok
}
/** After a save: the page again, or a note that the save stands but the list is stale. */
async function reload(message: string) {
  if (await load()) notify(message)
  else notify(`${message} 但页面刷新失败：${directory.error.value?.message ?? ''} 请刷新核对，无需重复保存。`, 'error')
}
useRefresh(async () => {
  if (!(await load())) throw directory.error.value ?? new Error('刷新失败')
})
onMounted(load)

// Keys are named by their note, else by their masked value; the full value is only ever copied.
const label = (key: MarketKey) => keyLabel([key], key.fingerprint)
const names = (key: MarketKey) => key.plugins.map((id) => pluginName(plugins.value, id))
const note = computed(() =>
  displayReady.value
    ? `共 ${keys.value.length} 个 Key。单独授权只对这个 Key 生效，与组织、用户授权互不影响。`
    : `共 ${keys.value.length} 个 Key。未配置加密密钥，Key 原文不保存。`,
)

// ── 登记 / 改备注 ───────────────────────────────────────────────
const form = reactive({ open: false, editing: null as MarketKey | null, value: '', label: '', pending: false, error: '' })
const formDirty = computed(() => form.open && (form.value.trim() !== '' || form.label.trim() !== (form.editing?.label ?? '')))
function edit(key: MarketKey | null = null) {
  Object.assign(form, { open: true, editing: key, value: '', label: key?.label ?? '', pending: false, error: '' })
}
function closeForm() {
  form.value = ''
  form.open = false
}
const formNote = computed(() =>
  form.editing ? maskKey(form.editing.apiKey) : displayReady.value ? 'Key 原文加密保存' : '未配置加密密钥，原文不会保存',
)
async function saveForm() {
  const editing = form.editing
  form.pending = true
  form.error = ''
  const ok = await runAction(
    () => (editing
      ? request(`/api/v1/keys/${editing.fingerprint}`, { label: form.label.trim() }, 'PATCH')
      : request('/api/v1/keys', { key: form.value.trim(), label: form.label.trim() }, 'POST')),
    { onError: (message, cause) => { if (!(cause instanceof ApiError && cause.status === 401)) form.error = message } },
  )
  form.pending = false
  if (!ok) return
  closeForm()
  await reload(editing ? '备注已保存。' : 'Key 已登记，可点「授权插件」或在插件的「访问范围」里选择。')
}

// ── 行操作 ─────────────────────────────────────────────────────
const busy = ref<string | null>(null)
const grants = ref<InstanceType<typeof GrantsDialog>>()

async function withRow(key: MarketKey, fn: () => Promise<unknown>) {
  if (busy.value) return
  busy.value = key.fingerprint
  try {
    await fn()
  } finally {
    busy.value = null
  }
}
function openGrants(key: MarketKey) {
  void withRow(key, () => grants.value!.show(`/api/v1/keys/${key.fingerprint}`, label(key)))
}
function copy(key: MarketKey) {
  void runAction(() => navigator.clipboard.writeText(key.apiKey ?? ''), { success: 'Key 已复制到剪贴板。' })
}
async function remove(key: MarketKey) {
  const held = key.plugins.length
    ? `它的 ${key.plugins.length} 项插件授权一并移除，只授权给这个 Key 的受限插件，持有它的人将看不到。`
    : '它目前没有单独授权的插件。'
  const confirmed = await confirmAction({
    title: `删除 Key「${label(key)}」？`,
    ok: '删除 Key',
    text: `${held}组织授权和用户授权不受影响；删除后不可恢复，需要时重新登记。`,
  })
  if (!confirmed) return
  await withRow(key, async () => {
    if (await runAction(() => request(`/api/v1/keys/${key.fingerprint}`, undefined, 'DELETE'))) await reload('Key 已删除。')
  })
}
const moreFor = (key: MarketKey) => [
  ...(key.apiKey ? [{ label: '复制 Key', run: () => copy(key) }] : []),
  { label: '改备注', run: () => edit(key) },
  'divider' as const,
  { label: '删除', danger: true, run: () => void remove(key) },
]
</script>

<template>
  <PageHeader :title="view.title" :description="view.description">
    <template #actions>
      <ElButton type="primary" class="page-primary" @click="edit()"><AppIcon :paths="ICONS.plus" />登记 Key</ElButton>
    </template>
  </PageHeader>
  <div class="page-body">
    <div class="container-fluid">
      <section aria-label="Key">
        <ListCard
          :rows="keys"
          unit="个 Key"
          row-key="fingerprint"
          :loading="directory.loading.value"
          :ready="!!directory.data.value"
          :error="directory.error.value?.message"
          :row-class="(key) => (busy === key.fingerprint ? 'is-busy' : '')"
          empty-title="暂无登记的 Key"
          empty-subtitle="登记后可在插件的「访问范围」里直接选择。"
          @retry="load"
        >
          <ElTableColumn label="备注" min-width="140">
            <template #default="{ row }"><span :class="row.label ? 'fw-medium' : 'text-secondary'">{{ row.label || '未命名' }}</span></template>
          </ElTableColumn>
          <ElTableColumn label="API Key" min-width="220">
            <template #default="{ row }">
              <span v-if="row.apiKey" class="font-monospace small">{{ maskKey(row.apiKey) }}<ElButton text size="small" class="ms-1 key-copy" :aria-label="`复制 ${label(row as MarketKey)}`" @click="copy(row as MarketKey)">复制</ElButton></span>
              <span v-else class="text-secondary">原文未保存，需删除后重新登记</span>
            </template>
          </ElTableColumn>
          <ElTableColumn label="授权插件" min-width="200">
            <template #default="{ row }"><FoldedNames :names="names(row as MarketKey)" /></template>
          </ElTableColumn>
          <ElTableColumn label="操作" align="right" min-width="200">
            <template #default="{ row }">
              <RowActions :name="label(row as MarketKey)" :primary="{ label: '授权插件', run: () => openGrants(row as MarketKey) }" :more="moreFor(row as MarketKey)" :disabled="busy === row.fingerprint" />
            </template>
          </ElTableColumn>
          <template #footer>
            <div v-if="directory.data.value" class="card-footer text-secondary">{{ note }}</div>
          </template>
        </ListCard>
      </section>
    </div>
  </div>

  <FormDialog
    :open="form.open"
    id="key-dialog"
    :title="form.editing ? '修改备注' : '登记 Key'"
    close-label="关闭 Key 编辑"
    :pending="form.pending"
    :error="form.error"
    :dirty="formDirty"
    @submit="saveForm"
    @close="closeForm"
  >
    <FormField v-if="!form.editing" label="API Key" for="key-value" :value="form.value" required :max="512" :pattern="/^sk-\S+$/u" pattern-message="API Key 应以 sk- 开头，不含空格">
      <ElInput id="key-value" v-model="form.value" type="password" show-password autocomplete="off" spellcheck="false" maxlength="512" placeholder="sk-…" />
    </FormField>
    <FormField label="备注" for="key-label" :value="form.label" :max="120">
      <ElInput id="key-label" v-model="form.label" maxlength="120" placeholder="例如 某客户测试 Key" />
    </FormField>
    <div class="form-hint text-break">{{ formNote }}</div>
  </FormDialog>

  <GrantsDialog ref="grants" :plugins="plugins" @saved="reload" />
</template>
