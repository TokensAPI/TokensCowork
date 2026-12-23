<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { ApiError, request } from '@/core/api'
import { notify, runAction } from '@/core/feedback'
import { confirmAction } from '@/core/confirm'
import { formatTime, shell, useRefresh } from '@/core/shell'
import { useRequest } from '@/core/useRequest'
import { ElButton, ElInput, ElOption, ElRadio, ElRadioGroup, ElSelect, ElTableColumn } from '@/core/ui'
import { searchOrganizations, type PickerItem } from '@/shared/picker'
import { ICONS } from '@/components/icons'
import ModelPreferences from './ModelPreferences.vue'
import { NAV } from '../module'
import { editorText, filterModels, isPrefix, keyStatus, listedRules, PATTERN, PLUGIN_HIDDEN_TEXT, switchPlan, type ModelFilter, type ListedRule, type ModelPolicy, type PolicyModel,
  DEFAULT_EFFORTS, DEFAULT_EFFORTS_TEXT, REASONING_LEVELS, effortChoice, effortOptions, effortText, effortValue, listedReasoningRules, withEffort, type ListedReasoningRule, type ReasoningLevel } from '../modelPolicy'
import AppIcon from '@/components/AppIcon.vue'
import PageHeader from '@/components/PageHeader.vue'
import ListCard from '@/components/ListCard.vue'
import RowActions from '@/components/RowActions.vue'
import FormDialog from '@/components/FormDialog.vue'
import FormField from '@/components/FormField.vue'
import RemoteSelect from '@/components/RemoteSelect.vue'

/**
 * 模型管理 (#model-policy): which TokensAPI models TokensCowork shows. The global rules, or one
 * organization's rules that take the place of the global rules with the same pattern; every model
 * TokensAPI lists, with what the rules make of it and which rule decided. A click on a model writes
 * an exact rule for it in the scope on screen. The model plugin reads the merged answer at
 * GET /v1/model-policy (on the /api/v1/model-policy routes).
 */
const view = NAV.modelPolicy
const organization = ref<PickerItem | null>(null)
const organizationId = ref<number | ''>('')
const policy = useRequest<ModelPolicy>(() =>
  request<ModelPolicy>(`/api/v1/model-policy${organizationId.value === '' ? '' : `?organization=${organizationId.value}`}`))
const data = computed(() => policy.data.value)
const scoped = computed(() => data.value?.organizationId ?? null)
const scopeName = computed(() => (scoped.value === null ? '全局' : `${data.value?.organizationName ?? '组织'} #${scoped.value}`))
const rules = computed(() => (data.value ? listedRules(data.value) : []))
const models = computed(() => data.value?.models.items ?? [])

async function load() {
  const ok = await policy.run()
  if (ok) shell.lastRefresh = Date.now()
  return ok
}
async function reload(message: string) {
  if (await load()) notify(message)
  else notify(`${message} 但页面刷新失败：${policy.error.value?.message ?? ''} 请刷新核对，无需重复保存。`, 'error')
}
useRefresh(async () => {
  if (!(await load())) throw policy.error.value ?? new Error('刷新失败')
})
onMounted(load)
function chooseOrganization(item: PickerItem | null) {
  organization.value = item
  void load()
}

// ── Models ──────────────────────────────────────────────────────────────
const keyword = ref('')
const stateFilter = ref<ModelFilter>('')
const shownModels = computed(() => filterModels(models.value, keyword.value, stateFilter.value))
const hiddenCount = computed(() => models.value.filter((model) => !model.visible).length)
const pluginHiddenCount = computed(() => models.value.filter((model) => model.pluginHidden).length)
const ruleText = (model: PolicyModel) => {
  if (model.pluginHidden) return PLUGIN_HIDDEN_TEXT
  if (!model.rule) return '没有规则命中，默认显示'
  return `${model.rule.pattern}${model.rule.organizationId === null ? '（全局）' : '（本组织）'}`
}
const busy = ref<string | null>(null)
async function switchModel(model: PolicyModel) {
  if (busy.value || !data.value) return
  busy.value = model.id
  try {
    const plan = switchPlan(data.value, model)
    const done = `${model.id} 已设为${model.visible ? '隐藏' : '显示'}（${scoped.value === null ? '全局' : scopeName.value}）。`
    if (await runAction(() => request(plan.path, plan.body, plan.method))) await reload(done)
  } finally {
    busy.value = null
  }
}

// ── The Key the model list is read with ─────────────────────────────────
// Saved only after TokensAPI accepted it, sealed on the server; the page sees its hint, never the Key.
const key = computed(() => data.value?.key ?? null)
const keyForm = reactive({ value: '', pending: false, error: '' })
watch(() => keyForm.value, () => (keyForm.error = ''))
const keyMeta = computed(() => {
  const current = key.value
  if (!current || current.source !== 'console' || current.updatedAt === null) return ''
  return `更新于 ${formatTime(current.updatedAt)} · ${editorText(current.updatedBy ?? '')}`
})
const keyLocked = computed(() => !key.value || key.value.source === 'env' || !key.value.encryptionReady)
async function saveKey() {
  const value = keyForm.value.trim()
  keyForm.error = /^sk-\S{1,509}$/u.test(value) ? '' : 'API Key 应以 sk- 开头，不含空格'
  if (keyForm.error || keyForm.pending) return
  keyForm.pending = true
  const ok = await runAction(() => request('/api/v1/model-policy/key', { key: value }, 'PUT'),
    { onError: (message, cause) => { if (!(cause instanceof ApiError && cause.status === 401)) keyForm.error = message } })
  keyForm.pending = false
  if (!ok) return
  keyForm.value = ''
  await reload('Key 已保存，模型列表已按新 Key 读取。')
}
async function clearKey() {
  const confirmed = await confirmAction({
    title: '清除读取模型列表的 Key？', ok: '清除 Key',
    text: '清除后本页只显示规则，不再列出 TokensAPI 的模型；已有的规则和桌面端拿到的规则都不受影响。',
  })
  if (!confirmed) return
  keyForm.pending = true
  const ok = await runAction(() => request('/api/v1/model-policy/key', undefined, 'DELETE'))
  keyForm.pending = false
  if (ok) await reload('Key 已清除。')
}

// ── Rules ───────────────────────────────────────────────────────────────
const scopeLabel = (rule: ListedRule) => (rule.scope === 'organization' ? '本组织' : '全局')
const editable = (rule: ListedRule) => (rule.scope === 'organization') === (scoped.value !== null)
const form = reactive({ open: false, pattern: '', visible: false, note: '', pending: false, error: '' })
const formDirty = computed(() => form.open && (form.pattern.trim() !== '' || form.note.trim() !== ''))
function addRule() {
  Object.assign(form, { open: true, pattern: '', visible: false, note: '', pending: false, error: '' })
}
const checkPattern = (value: string) => (PATTERN.test(value.trim().toLowerCase()) ? '' : '只能用小写字母、数字和 . _ -，末尾可带一个 *（前缀），长度 1-128')
async function saveRule() {
  form.pending = true
  form.error = ''
  const pattern = form.pattern.trim().toLowerCase()
  const ok = await runAction(
    () => request('/api/v1/model-policy/rules', { pattern, visible: form.visible, organizationId: scoped.value, note: form.note.trim() }, 'POST'),
    { onError: (message, cause) => { if (!(cause instanceof ApiError && cause.status === 401)) form.error = message } },
  )
  form.pending = false
  if (!ok) return
  form.open = false
  await reload(`规则 ${pattern} 已添加。`)
}
async function flipRule(rule: ListedRule) {
  if (busy.value) return
  busy.value = `rule:${rule.id}`
  try {
    if (await runAction(() => request(`/api/v1/model-policy/rules/${rule.id}`, { visible: !rule.visible }, 'PATCH')))
      await reload(`规则 ${rule.pattern} 已改为${rule.visible ? '隐藏' : '显示'}。`)
  } finally {
    busy.value = null
  }
}
async function removeRule(rule: ListedRule) {
  const confirmed = await confirmAction({
    title: `删除规则「${rule.pattern}」？`,
    ok: '删除规则',
    text: rule.scope === 'organization'
      ? '删除后本组织回到同名的全局规则（没有就由其他规则决定，都不命中则显示）。'
      : '删除后命中它的模型改由其他规则决定，都不命中则显示；各组织自己的规则不受影响。',
  })
  if (!confirmed) return
  busy.value = `rule:${rule.id}`
  try {
    if (await runAction(() => request(`/api/v1/model-policy/rules/${rule.id}`, undefined, 'DELETE'))) await reload(`规则 ${rule.pattern} 已删除。`)
  } finally {
    busy.value = null
  }
}
const ruleActions = (rule: ListedRule) => [{ label: '删除', danger: true, run: () => void removeRule(rule) }]

// ── 思考规则 ─────────────────────────────────────────────────────────────
// What the app sends at each of its four levels: per level one of seven efforts, or 不发. A choice in
// a row saves at once (all four levels, as the server takes them); same scopes as the rules above.
const reasoningRules = computed(() => (data.value ? listedReasoningRules(data.value) : []))
const reasoningEditable = (rule: ListedReasoningRule) => (rule.scope === 'organization') === (scoped.value !== null)
const reasoningForm = reactive({ open: false, pattern: '', efforts: { ...DEFAULT_EFFORTS }, note: '', pending: false, error: '' })
const reasoningDirty = computed(() => reasoningForm.open && (reasoningForm.pattern.trim() !== '' || reasoningForm.note.trim() !== ''))
function addReasoningRule() {
  Object.assign(reasoningForm, { open: true, pattern: '', efforts: { ...DEFAULT_EFFORTS }, note: '', pending: false, error: '' })
}
async function saveReasoningRule() {
  reasoningForm.pending = true
  reasoningForm.error = ''
  const pattern = reasoningForm.pattern.trim().toLowerCase()
  const ok = await runAction(
    () => request('/api/v1/model-policy/reasoning-rules', { pattern, efforts: { ...reasoningForm.efforts }, organizationId: scoped.value, note: reasoningForm.note.trim() }, 'POST'),
    { onError: (message, cause) => { if (!(cause instanceof ApiError && cause.status === 401)) reasoningForm.error = message } },
  )
  reasoningForm.pending = false
  if (!ok) return
  reasoningForm.open = false
  await reload(`思考规则 ${pattern} 已添加。`)
}
async function setEffort(rule: ListedReasoningRule, level: ReasoningLevel, choice: string) {
  if (busy.value || effortChoice(rule.efforts[level]) === choice) return
  busy.value = `reasoning:${rule.id}`
  try {
    const label = REASONING_LEVELS.find((item) => item.key === level)!.label
    if (await runAction(() => request(`/api/v1/model-policy/reasoning-rules/${rule.id}`, { efforts: withEffort(rule.efforts, level, choice) }, 'PATCH')))
      await reload(`思考规则 ${rule.pattern} 的 ${label} 已改为${effortText(effortValue(choice))}。`)
  } finally {
    busy.value = null
  }
}
async function removeReasoningRule(rule: ListedReasoningRule) {
  const confirmed = await confirmAction({
    title: `删除思考规则「${rule.pattern}」？`,
    ok: '删除规则',
    text: rule.scope === 'organization'
      ? `删除后本组织回到同名的全局思考规则（没有就由其他规则决定，都不命中则按默认：${DEFAULT_EFFORTS_TEXT}）。`
      : `删除后命中它的模型改由其他思考规则决定，都不命中则按默认：${DEFAULT_EFFORTS_TEXT}；各组织自己的规则不受影响。`,
  })
  if (!confirmed) return
  busy.value = `reasoning:${rule.id}`
  try {
    if (await runAction(() => request(`/api/v1/model-policy/reasoning-rules/${rule.id}`, undefined, 'DELETE'))) await reload(`思考规则 ${rule.pattern} 已删除。`)
  } finally {
    busy.value = null
  }
}
const reasoningActions = (rule: ListedReasoningRule) => [{ label: '删除', danger: true, run: () => void removeReasoningRule(rule) }]
</script>

<template>
  <PageHeader :title="view.title" :description="view.description">
    <template #actions>
      <ElButton type="primary" class="page-primary" :disabled="!data" @click="addRule()"><AppIcon :paths="ICONS.plus" />新增规则</ElButton>
    </template>
  </PageHeader>
  <div class="page-body">
    <div class="container-fluid d-flex flex-column gap-3">
      <div class="alert alert-info mb-0 policy-note" role="note">
        规则改完，用户刷新模型列表后生效（约 1 分钟内）；只对支持此功能的模型插件版本生效。
        精确模型名优先于前缀，前缀越长越优先；组织规则替换同名的全局规则。不能对话的模型（向量、语音、生图等）插件始终隐藏，不受这里控制。
      </div>
      <section v-if="key" class="card models-key" aria-labelledby="models-key-title">
        <div class="card-body">
          <div class="d-flex flex-wrap align-items-center gap-2">
            <h3 id="models-key-title" class="card-title mb-0">读取模型列表的 TokensAPI Key</h3>
            <span :class="['badge', key.source ? 'bg-green-lt' : 'bg-secondary-lt', 'models-key-status']">{{ keyStatus(key) }}</span>
            <span v-if="keyMeta" class="text-secondary small">{{ keyMeta }}</span>
          </div>
          <p v-if="key.source === 'env'" class="text-secondary small mb-0 mt-2">由服务器 .env 的 MARKET_MODELS_API_KEY 提供，以服务器配置为准，这里只读。</p>
          <template v-else>
            <form class="d-flex flex-wrap align-items-center gap-2 mt-3" novalidate @submit.prevent="saveKey">
              <ElInput id="models-key" v-model="keyForm.value" class="models-key-input" type="password" show-password autocomplete="off" spellcheck="false" maxlength="512"
                :placeholder="key.source === 'console' ? '输入新的 Key 替换' : 'sk-…'" aria-label="读取模型列表的 TokensAPI Key" :disabled="keyLocked || keyForm.pending" />
              <ElButton type="primary" native-type="submit" class="models-key-save" :loading="keyForm.pending" :disabled="keyLocked">保存</ElButton>
              <ElButton v-if="key.source === 'console'" class="models-key-clear" :disabled="keyForm.pending" @click="clearKey">清除</ElButton>
            </form>
            <output v-if="keyForm.error" class="d-block text-danger small mt-2" role="alert">{{ keyForm.error }}</output>
            <div v-if="!key.encryptionReady" class="text-danger small mt-2">服务器未配置 Key 加密密钥（MARKET_KEY_ENCRYPTION_SECRET），不能在这里保存。</div>
            <div class="text-secondary small mt-2">只用来读取 TokensAPI 的模型列表。保存前先向 TokensAPI 校验，加密保存，之后只显示末四位。</div>
          </template>
        </div>
      </section>
      <div class="d-flex flex-wrap align-items-center gap-2 policy-scope">
        <span class="text-secondary">查看与编辑：</span>
        <RemoteSelect v-model="organizationId" class="policy-scope-select" label="选择组织，查看和编辑该组织的覆盖规则" placeholder="全局规则"
          :search="searchOrganizations" :selected="organization" empty="暂无组织" @change="chooseOrganization" />
        <span v-if="data" class="text-secondary small">{{ scoped === null ? '新增和切换写入全局规则。' : `新增和切换写入 ${scopeName} 的规则；全局规则在这里只读。` }}</span>
      </div>

      <ModelPreferences v-if="data && (data.organizationId ?? '') === organizationId" :key="scoped ?? 'global'" :policy="data" @saved="reload" />

      <section aria-label="规则">
        <ListCard
          :rows="rules"
          :row-key="(rule: ListedRule) => `${rule.scope}:${rule.id}`"
          unit="条规则"
          :loading="policy.loading.value"
          :ready="!!data"
          :error="policy.error.value?.message"
          :row-class="(rule: ListedRule) => (busy === `rule:${rule.id}` ? 'is-busy' : rule.replaced ? 'text-secondary' : '')"
          empty-title="暂无规则"
          empty-subtitle="没有规则时 TokensAPI 的模型全部显示。"
          @retry="load"
        >
          <template #toolbar>
            <div class="card-header"><h3 class="card-title">规则 · {{ scopeName }}</h3></div>
          </template>
          <ElTableColumn label="规则" min-width="200">
            <template #default="{ row }">
              <span class="font-monospace text-break">{{ row.pattern }}</span>
              <span class="badge bg-secondary-lt ms-2">{{ isPrefix(row.pattern) ? '前缀' : '精确' }}</span>
            </template>
          </ElTableColumn>
          <ElTableColumn label="状态" min-width="90">
            <template #default="{ row }">
              <span :class="['badge', row.visible ? 'bg-green-lt' : 'bg-red-lt']">{{ row.visible ? '显示' : '隐藏' }}</span>
            </template>
          </ElTableColumn>
          <ElTableColumn v-if="scoped !== null" label="范围" min-width="140">
            <template #default="{ row }">{{ scopeLabel(row as ListedRule) }}<span v-if="row.replaced" class="small">（已被本组织替换）</span></template>
          </ElTableColumn>
          <ElTableColumn label="备注" min-width="140">
            <template #default="{ row }"><span :class="row.note ? '' : 'text-secondary'">{{ row.note || '—' }}</span></template>
          </ElTableColumn>
          <ElTableColumn label="更新" min-width="180">
            <template #default="{ row }">
              <div class="small">{{ formatTime(row.updatedAt) }}</div>
              <div class="small text-secondary">{{ editorText(row.updatedBy) }}</div>
            </template>
          </ElTableColumn>
          <ElTableColumn label="操作" align="right" min-width="190">
            <template #default="{ row }">
              <RowActions
                v-if="editable(row as ListedRule)"
                :name="row.pattern"
                :primary="{ label: row.visible ? '改为隐藏' : '改为显示', run: () => void flipRule(row as ListedRule) }"
                :more="ruleActions(row as ListedRule)"
                :busy="busy === `rule:${row.id}`"
              />
              <span v-else class="text-secondary text-nowrap">全局规则</span>
            </template>
          </ElTableColumn>
        </ListCard>
      </section>

      <section aria-label="思考规则">
        <ListCard
          :rows="reasoningRules"
          :row-key="(rule: ListedReasoningRule) => `${rule.scope}:${rule.id}`"
          unit="条思考规则"
          :loading="policy.loading.value"
          :ready="!!data"
          :error="policy.error.value?.message"
          :row-class="(rule: ListedReasoningRule) => (busy === `reasoning:${rule.id}` ? 'is-busy' : rule.replaced ? 'text-secondary' : '')"
          empty-title="暂无思考规则"
          :empty-subtitle="`没有规则时所有模型按默认发：${DEFAULT_EFFORTS_TEXT}。`"
          @retry="load"
        >
          <template #toolbar>
            <div class="card-header d-flex flex-wrap align-items-center gap-2">
              <div class="me-auto">
                <h3 class="card-title">思考规则 · {{ scopeName }}</h3>
                <div class="text-secondary small reasoning-hint">应用里每个模型都显示 Off / Low / High / Max 四档；这里决定每一档实际发什么，「不发」表示这一档不带思考参数。没有命中的模型：{{ DEFAULT_EFFORTS_TEXT }}。</div>
              </div>
              <ElButton class="reasoning-add" :disabled="!data" @click="addReasoningRule()"><AppIcon :paths="ICONS.plus" />新增思考规则</ElButton>
            </div>
          </template>
          <ElTableColumn label="规则" min-width="180">
            <template #default="{ row }">
              <span class="font-monospace text-break">{{ row.pattern }}</span>
              <span class="badge bg-secondary-lt ms-2">{{ isPrefix(row.pattern) ? '前缀' : '精确' }}</span>
            </template>
          </ElTableColumn>
          <ElTableColumn v-for="level in REASONING_LEVELS" :key="level.key" :label="level.label" min-width="120">
            <template #default="{ row }">
              <ElSelect v-if="reasoningEditable(row as ListedReasoningRule)" :model-value="effortChoice(row.efforts[level.key])" size="small" class="reasoning-effort"
                :aria-label="`${row.pattern} ${level.label}`" :disabled="busy !== null"
                @update:model-value="(choice: string) => void setEffort(row as ListedReasoningRule, level.key, choice)">
                <ElOption v-for="option in effortOptions(level.key)" :key="option.value" :value="option.value" :label="option.label" />
              </ElSelect>
              <span v-else :class="['font-monospace', row.efforts[level.key] === null ? 'text-secondary' : '']">{{ effortText(row.efforts[level.key]) }}</span>
            </template>
          </ElTableColumn>
          <ElTableColumn v-if="scoped !== null" label="范围" min-width="140">
            <template #default="{ row }">{{ row.scope === 'organization' ? '本组织' : '全局' }}<span v-if="row.replaced" class="small">（已被本组织替换）</span></template>
          </ElTableColumn>
          <ElTableColumn label="备注" min-width="120">
            <template #default="{ row }"><span :class="row.note ? '' : 'text-secondary'">{{ row.note || '—' }}</span></template>
          </ElTableColumn>
          <ElTableColumn label="更新" min-width="170">
            <template #default="{ row }">
              <div class="small">{{ formatTime(row.updatedAt) }}</div>
              <div class="small text-secondary">{{ editorText(row.updatedBy) }}</div>
            </template>
          </ElTableColumn>
          <ElTableColumn label="操作" align="right" min-width="110">
            <template #default="{ row }">
              <RowActions v-if="reasoningEditable(row as ListedReasoningRule)" :name="row.pattern" :more="reasoningActions(row as ListedReasoningRule)" :busy="busy === `reasoning:${row.id}`" />
              <span v-else class="text-secondary text-nowrap">全局规则</span>
            </template>
          </ElTableColumn>
        </ListCard>
      </section>

      <section aria-label="TokensAPI 模型">
        <div v-if="data && !data.models.available" class="alert alert-warning mb-0 models-unavailable" role="status">{{ data.models.message }}</div>
        <ListCard
          v-else
          :rows="shownModels"
          row-key="id"
          unit="个模型"
          :loading="policy.loading.value"
          :ready="!!data"
          :error="policy.error.value?.message"
          :reset-key="`${keyword}|${stateFilter}`"
          :row-class="(model: PolicyModel) => (busy === model.id ? 'is-busy' : '')"
          :empty-title="keyword || stateFilter ? '没有匹配的模型' : 'TokensAPI 没有返回模型'"
          @retry="load"
        >
          <template #toolbar>
            <div class="card-header d-flex flex-wrap align-items-center gap-2">
              <h3 class="card-title me-auto">TokensAPI 模型 · {{ scopeName }}</h3>
              <ElSelect v-model="stateFilter" class="policy-model-filter" aria-label="按状态筛选模型" placeholder="全部状态">
                <ElOption value="" label="全部状态" />
                <ElOption value="shown" label="显示" />
                <ElOption value="hidden" label="隐藏" />
                <ElOption value="plugin" label="插件始终隐藏" />
              </ElSelect>
              <ElInput v-model="keyword" class="policy-model-search" type="search" clearable maxlength="100" placeholder="搜索模型" aria-label="搜索模型" />
            </div>
          </template>
          <ElTableColumn label="模型" min-width="240">
            <template #default="{ row }"><span class="font-monospace text-break">{{ row.id }}</span></template>
          </ElTableColumn>
          <ElTableColumn label="状态" min-width="90">
            <template #default="{ row }">
              <span :class="['badge', row.visible ? 'bg-green-lt' : 'bg-red-lt']">{{ row.visible ? '显示' : '隐藏' }}</span>
            </template>
          </ElTableColumn>
          <ElTableColumn label="决定它的规则" min-width="220">
            <template #default="{ row }">
              <span :class="row.rule ? 'font-monospace' : 'text-secondary'">{{ ruleText(row as PolicyModel) }}</span>
            </template>
          </ElTableColumn>
          <ElTableColumn label="操作" align="right" min-width="150">
            <template #default="{ row }">
              <RowActions
                v-if="row.switchable"
                :name="row.id"
                :primary="{ label: row.visible ? '隐藏' : '显示', run: () => void switchModel(row as PolicyModel) }"
                :busy="busy === row.id"
              />
              <span v-else-if="row.pluginHidden" class="text-secondary text-nowrap" :title="PLUGIN_HIDDEN_TEXT">插件始终隐藏</span>
              <span v-else class="text-secondary text-nowrap" title="名字含规则不支持的字符，只能用前缀规则">不能单独切换</span>
            </template>
          </ElTableColumn>
          <template #footer>
            <div v-if="data" class="card-footer text-secondary">共 {{ models.length }} 个模型，{{ hiddenCount }} 个隐藏{{ pluginHiddenCount ? `（其中 ${pluginHiddenCount} 个不能对话，插件始终隐藏）` : '' }}。切换写入一条精确规则（{{ scopeName }}）。</div>
          </template>
        </ListCard>
      </section>
    </div>
  </div>

  <FormDialog
    :open="form.open"
    id="model-rule"
    kicker="新增规则"
    :title="scopeName"
    close-label="关闭新增规则"
    :pending="form.pending"
    :error="form.error"
    :dirty="formDirty"
    @submit="saveRule"
    @close="form.open = false"
  >
    <FormField label="模型名或前缀" for="rule-pattern" :value="form.pattern" required :max="128" :check="checkPattern"
      hint="精确名如 claude-sonnet-5-5；前缀以 * 结尾，如 claude-*。和去掉 provider/ 前缀的模型名比，不区分大小写。">
      <ElInput id="rule-pattern" v-model="form.pattern" autocomplete="off" spellcheck="false" maxlength="128" placeholder="例如 claude-*" />
    </FormField>
    <FormField label="命中的模型">
      <ElRadioGroup v-model="form.visible" aria-label="命中的模型">
        <ElRadio :value="false">隐藏</ElRadio>
        <ElRadio :value="true">显示</ElRadio>
      </ElRadioGroup>
    </FormField>
    <FormField label="备注" for="rule-note" :value="form.note" :max="200">
      <ElInput id="rule-note" v-model="form.note" maxlength="200" placeholder="例如 开放试用" />
    </FormField>
  </FormDialog>

  <FormDialog
    :open="reasoningForm.open"
    id="model-reasoning-rule"
    kicker="新增思考规则"
    :title="scopeName"
    close-label="关闭新增思考规则"
    :pending="reasoningForm.pending"
    :error="reasoningForm.error"
    :dirty="reasoningDirty"
    @submit="saveReasoningRule"
    @close="reasoningForm.open = false"
  >
    <FormField label="模型名或前缀" for="reasoning-pattern" :value="reasoningForm.pattern" required :max="128" :check="checkPattern"
      hint="写法与显示规则相同：精确名如 glm-5.3，前缀以 * 结尾，如 glm-5.3*。">
      <ElInput id="reasoning-pattern" v-model="reasoningForm.pattern" autocomplete="off" spellcheck="false" maxlength="128" placeholder="例如 glm-5.3*" />
    </FormField>
    <FormField label="每一档实际发出">
      <div class="d-flex flex-wrap gap-2">
        <label v-for="level in REASONING_LEVELS" :key="level.key" class="reasoning-level">
          <span class="small text-secondary d-block mb-1">{{ level.label }}</span>
          <ElSelect :model-value="effortChoice(reasoningForm.efforts[level.key])" class="reasoning-effort" :aria-label="`新增思考规则 ${level.label}`"
            @update:model-value="(choice: string) => (reasoningForm.efforts = withEffort(reasoningForm.efforts, level.key, choice))">
            <ElOption v-for="option in effortOptions(level.key)" :key="option.value" :value="option.value" :label="option.label" />
          </ElSelect>
        </label>
      </div>
    </FormField>
    <FormField label="备注" for="reasoning-note" :value="reasoningForm.note" :max="200">
      <ElInput id="reasoning-note" v-model="reasoningForm.note" maxlength="200" placeholder="例如 Off 发 low" />
    </FormField>
  </FormDialog>
</template>

