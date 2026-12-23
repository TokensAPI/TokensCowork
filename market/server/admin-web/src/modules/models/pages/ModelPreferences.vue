<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { request } from '@/core/api'
import { runAction } from '@/core/feedback'
import { confirmAction } from '@/core/confirm'
import { ElButton, ElInput } from '@/core/ui'
import { REASONING_LEVELS, type ModelPolicy, type ModelPreference } from '../modelPolicy'

const props = defineProps<{ policy: ModelPolicy }>()
const emit = defineEmits<{ saved: [message: string] }>()
const busy = ref(false)
const query = ref('')
const selected = ref('')
const rows = ref<ModelPreference[]>([])
const page = ref(1)
const size = 8
const visible = computed(() => props.policy.models.items.filter(m => m.visible && !m.pluginHidden))
watch(() => props.policy, policy => {
  selected.value = policy.preferences?.defaultModel ?? ''
  const saved = new Map(policy.preferences?.models.map(row => [row.id, row]))
  const ids = new Set([...visible.value.map(m => m.id), ...saved.keys()])
  rows.value = [...ids].map(id => ({ id, priority: saved.get(id)?.priority ?? 0, defaultEffort: saved.get(id)?.defaultEffort ?? null }))
    .sort((a, b) => b.priority - a.priority)
  page.value = 1
}, { immediate: true })
watch(query, () => { page.value = 1 })
const shown = computed(() => rows.value.filter(m => m.id.toLowerCase().includes(query.value.trim().toLowerCase())))
const pages = computed(() => Math.max(1, Math.ceil(shown.value.length / size)))
const available = (id: string) => visible.value.some(m => m.id === id)
const invalid = computed(() => (!!selected.value && !available(selected.value)) ||
  rows.value.some(m => !Number.isInteger(m.priority) || m.priority < 0 || m.priority > 9999))

async function save(reset: boolean) {
  if (busy.value) return
  const organizationId = props.policy.organizationId
  const preferences = reset ? null : { defaultModel: selected.value || null,
    models: rows.value.filter(m => m.priority || m.defaultEffort !== null) }
  busy.value = true
  try {
    if (reset && !await confirmAction({ title: '重置模型偏好', text: organizationId ? '删除这个组织的偏好，恢复跟随全局配置？' : '清除全局默认模型、排序和默认思考强度？', ok: '重置' })) return
    if (await runAction(() => request('/api/v1/model-policy/preferences', { organizationId, preferences }, 'PUT'))) {
      emit('saved', reset ? '已重置模型偏好。' : '已保存模型偏好。')
    }
  } finally { busy.value = false }
}
</script>

<template>
  <section class="card" aria-label="模型偏好">
    <div class="card-body">
      <div class="d-flex align-items-center flex-wrap gap-2">
        <h3 class="card-title mb-0">默认模型与排序</h3>
        <span class="badge bg-blue-lt">{{ policy.organizationId === null ? '全局' : policy.inheritsPreferences ? '跟随全局' : '组织自定义' }}</span>
      </div>
      <p class="text-secondary small my-2">用户主动选择的模型优先。权重越大越靠前，同权重沿用客户端排序。默认思考强度只影响没有手动选档的请求。</p>
      <p v-if="policy.organizationId" class="small">保存会为本组织单独保留整套偏好，重置后重新跟随全局。</p>
      <div class="d-flex align-items-center flex-wrap gap-2 mb-3">
        <label for="preferred-model">默认模型</label>
        <select id="preferred-model" v-model="selected" class="form-select pref-control" aria-label="默认模型">
          <option value="">客户端默认</option>
          <option v-if="selected && !available(selected)" :value="selected">{{ selected }}（不可用）</option>
          <option v-for="m in visible" :key="m.id" :value="m.id">{{ m.id }}</option>
        </select>
        <ElInput v-model="query" class="pref-control ms-auto" placeholder="搜索模型偏好" clearable aria-label="搜索模型偏好" />
      </div>
      <div class="table-responsive">
        <table class="table table-vcenter">
          <thead><tr><th>模型</th><th>排序权重 · 0–9999</th><th>默认思考强度</th></tr></thead>
          <tbody>
            <tr v-for="row in shown.slice((page-1)*size, page*size)" :key="row.id">
              <td>{{ row.id }} <span v-if="!available(row.id)" class="text-secondary">暂不可用</span></td>
              <td><input v-model.number="row.priority" class="form-control weight" type="number" min="0" max="9999" :aria-label="row.id + ' 排序权重'" /></td>
              <td><select v-model="row.defaultEffort" class="form-select effort" :aria-label="row.id + ' 默认思考强度'">
                <option :value="null">客户端默认</option>
                <option v-for="level in REASONING_LEVELS" :key="level.key" :value="level.key">{{ level.label }}</option>
              </select></td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-if="!shown.length" class="text-secondary">{{ policy.models.message || '没有匹配的可见模型' }}</p>
      <p v-if="invalid" class="text-danger">请选择可用的默认模型，并填写 0 至 9999 之间的整数权重。</p>
      <div class="d-flex align-items-center flex-wrap gap-2 mt-2">
        <ElButton type="primary" class="save-preferences" :disabled="invalid || !policy.models.available" :loading="busy" @click="save(false)">保存模型偏好</ElButton>
        <ElButton :disabled="busy || policy.inheritsPreferences" @click="save(true)">{{ policy.organizationId ? '恢复跟随全局' : '重置偏好' }}</ElButton>
        <template v-if="pages > 1">
          <ElButton class="ms-auto" :disabled="page === 1" @click="page--">上一页</ElButton>
          <span>{{ page }} / {{ pages }}</span>
          <ElButton :disabled="page === pages" @click="page++">下一页</ElButton>
        </template>
      </div>
    </div>
  </section>
</template>

<style scoped>
.pref-control { width: min(100%, 280px); }
.weight { width: 100px; }
.effort { width: 150px; }
</style>
