<script setup lang="ts">
import { computed, reactive } from 'vue'
import FormDialog from '@/components/FormDialog.vue'
import FormField from '@/components/FormField.vue'
import { ElButton, ElInput, ElOption, ElSelect } from '@/core/ui'
import { ApiError, request } from '@/core/api'
import { runAction } from '@/core/feedback'
import { state as session } from '@/core/session'
import type { MarketPlugin } from '@/shared/plugins'

/**
 * A plugin's metadata: create a draft or edit one, filled
 * by hand or read from npm (「读取并自动填写」, with a README summary to adopt). An npm package
 * follows the registry's stable latest; a fixed Git commit is pinned. Closing it with changes asks
 * first (and so does leaving the page; see dirty()).
 */
const emit = defineEmits<{ saved: [message: string] }>()

const fields = () => ({ id: '', package: '', importVersion: '', name: '', summary: '', repository: '', version: '1.0.0', kind: 'npm', registry: 'npm', commit: '' })
const form = reactive({ open: false, editing: null as MarketPlugin | null, ...fields(), generatedId: '', readme: '', readmeNotice: '', baseline: '', pending: false, reading: false, error: '' })
const npm = computed(() => form.kind === 'npm')
const mode = computed(() => (npm.value ? 'latest' : 'pinned'))
const privateRegistry = computed(() => session.session?.environment?.privateRegistryReady === true)
const draft = () => JSON.stringify([form.id, form.package, form.name, form.summary, form.repository, form.version, form.kind, form.registry, form.commit])
const dirty = () => form.open && draft() !== form.baseline

function open(plugin: MarketPlugin | null = null) {
  Object.assign(form, fields(), {
    open: true, editing: plugin, generatedId: '', readme: '', readmeNotice: '', pending: false, reading: false, error: '',
    id: plugin?.id ?? '', package: plugin?.package ?? '', name: plugin?.displayName ?? '', summary: plugin?.summary ?? '', repository: plugin?.repository ?? '',
    version: plugin?.version ?? '1.0.0', kind: plugin?.npm === false ? 'github' : 'npm', registry: plugin?.registry ?? 'npm', commit: plugin?.installSource?.commit ?? '',
  })
  form.baseline = draft()
}
// FormDialog asks before a dialog with changes closes (`dirty`).
function close() {
  if (form.pending || form.reading) return
  form.open = false
}
// The market's rules (services/plugins.js), so a mistake shows under its field before anything is sent.
const RULES = {
  id: /^[a-z0-9][a-z0-9-]{0,79}$/u,
  repository: /^https:\/\/github\.com\/[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/u,
  version: /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u,
  commit: /^[a-f0-9]{40}$/u,
}
const onError = (message: string, cause: unknown) => {
  if (!(cause instanceof ApiError && cause.status === 401)) form.error = message
}

interface NpmLookup {
  package: string
  suggestedId: string
  version: string
  displayName: string
  summary: string
  readmeSummary?: string
  readmeNotice?: string
  repository: string
  prerelease?: boolean
  license?: string
}
async function readNpm() {
  if (form.reading || form.pending) return
  form.reading = true
  form.error = ''
  await runAction(async () => {
    const pkg = form.package.trim()
    if (!pkg) throw new Error('请先填写 npm 包名或粘贴 npm 链接')
    const data = await request<NpmLookup>(`/api/v1/npm-package?name=${encodeURIComponent(pkg)}&version=${encodeURIComponent(form.importVersion.trim() || 'latest')}&registry=${encodeURIComponent(form.registry)}`)
    form.package = data.package
    if (!form.editing && (!form.id.trim() || form.id === form.generatedId)) {
      form.generatedId = data.suggestedId
      form.id = data.suggestedId
    }
    Object.assign(form, { version: data.version, name: data.displayName, summary: data.summary, readme: data.readmeSummary || '', readmeNotice: data.readmeNotice || '', repository: data.repository, kind: 'npm' })
    form.error = '已读取，可核对资料后保存草稿。' +
      (data.prerelease ? '当前是预发布版本，桌面安装器暂不支持上架安装。' : '') +
      (data.license ? `npm 许可证：${data.license}。` : 'npm 未声明许可证。') +
      '上架前仍须完成完整生产依赖许可证检查。' +
      (data.readmeSummary ? '下方提供 README 简介建议，可点击采用。' : data.readmeNotice || '')
  }, { onError })
  form.reading = false
}

async function save() {
  const editing = form.editing
  const metadata = {
    id: form.id.trim(), package: form.package.trim(), displayName: form.name.trim(), summary: form.summary.trim(), repository: form.repository.trim(), version: form.version.trim(),
    npm: npm.value, ...(npm.value ? { registry: form.registry } : { installSource: { kind: 'github', commit: form.commit.trim() } }),
  }
  form.pending = true
  form.error = ''
  let state = ''
  const ok = await runAction(async () => {
    const result = editing
      ? await request<{ state?: string }>(`/api/v1/plugins/${encodeURIComponent(editing.id)}`, { revision: editing.revision, metadata }, 'PATCH')
      : await request<{ state?: string }>('/api/v1/plugins', { id: metadata.id, metadata }, 'POST')
    state = result.state ?? ''
  }, { onError })
  form.pending = false
  if (!ok) return
  form.open = false
  emit('saved', !editing
    ? '插件已保存为草稿，访问范围默认「受限」：上架后只有授权的组织、Key 或用户能看到。先在「访问范围」里授权，再点击上架。'
    : state === 'draft' ? '插件已保存为草稿。配置访问范围并完成检查后，再点击上架。' : '插件信息已保存。')
}
// Placeholders holding an address are bound, not written in the tag: vue-tsc reads a literal `//` in
// a component's attribute as the start of a comment and loses the rest of the template's types.
const HINTS = { package: '粘贴 https://www.npmjs.com/package/包名 或输入包名', repository: 'https://github.com/组织/仓库', repositoryError: '仓库地址须为 https://github.com/组织/仓库，不含查询参数' }
defineExpose({ open, dirty })
</script>

<template>
  <FormDialog
    :open="form.open"
    id="catalog"
    :title="form.editing ? '编辑插件' : '新建插件'"
    close-label="关闭插件资料"
    submit-label="保存插件"
    size="lg"
    error-class=""
    :pending="form.pending"
    :error="form.error"
    :dirty="dirty()"
    @submit="save"
    @close="close"
  >
    <div class="alert alert-info">新插件默认保存为草稿。已上架插件若更换包、仓库或版本，会退回草稿，需重新检查后上架；仅修改名称、简介即时生效。</div>
    <FormField label="插件 ID" for="catalog-id" :value="form.id" required :max="80" :pattern="RULES.id" pattern-message="插件 ID 只能用小写字母、数字和 -，且以字母或数字开头"
      hint="从 npm 读取时自动填写，也可自定义；创建后不可修改。">
      <ElInput id="catalog-id" v-model="form.id" maxlength="80" placeholder="例如 tokens-my-tool" :readonly="!!form.editing" />
    </FormField>
    <FormField label="npm 包名或链接" for="catalog-package" :value="form.package" required :max="512">
      <ElInput id="catalog-package" v-model="form.package" maxlength="512" :placeholder="HINTS.package" />
    </FormField>
    <div class="d-flex gap-2 mb-3 catalog-read">
      <ElInput v-model="form.importVersion" class="flex-fill" aria-label="读取的 npm 版本" placeholder="latest 或指定版本" />
      <ElButton class="catalog-read-button" :loading="form.reading" @click="readNpm">读取并自动填写</ElButton>
    </div>
    <FormField label="显示名称" for="catalog-name" :value="form.name" required :max="120">
      <ElInput id="catalog-name" v-model="form.name" maxlength="120" />
    </FormField>
    <FormField label="简介" for="catalog-summary" :value="form.summary" required :max="1000">
      <ElInput id="catalog-summary" v-model="form.summary" type="textarea" maxlength="1000" show-word-limit :rows="3" />
    </FormField>
    <div v-if="form.readme" class="alert alert-secondary">
      <strong>README 简介建议</strong>
      <p class="my-2">{{ form.readme }}</p>
      <div class="text-secondary small mb-2">{{ form.readmeNotice }}</div>
      <ElButton size="small" class="catalog-adopt" @click="form.summary = form.readme">采用这段简介</ElButton>
    </div>
    <FormField :label="npm ? 'GitHub 仓库（npm 安装选填）' : 'GitHub 仓库'" for="catalog-repository" :value="form.repository" :required="!npm" :pattern="RULES.repository"
      :pattern-message="HINTS.repositoryError">
      <ElInput id="catalog-repository" v-model="form.repository" :placeholder="HINTS.repository" />
    </FormField>
    <div class="row g-3">
      <div class="col-sm-6">
        <FormField label="版本（支持 Beta 草稿）" for="catalog-version" :value="form.version" required :max="64" :pattern="RULES.version" pattern-message="版本号形如 1.0.0 或 0.1.0-beta.1">
          <ElInput id="catalog-version" v-model="form.version" maxlength="64" placeholder="例如 0.1.0-beta.1" />
        </FormField>
      </div>
      <div class="col-sm-6">
        <FormField label="安装方式" for="catalog-kind">
          <ElSelect id="catalog-kind" v-model="form.kind" class="w-100">
            <ElOption value="npm" label="npm 包" />
            <ElOption value="github" label="固定 Git commit" />
          </ElSelect>
        </FormField>
      </div>
    </div>
    <FormField v-if="npm" label="npm 来源" for="catalog-registry"
      hint="兼容来源保留旧版的公开 npm 安装方式；新版经市场从自建仓库下载。仅自建的新插件请选择自建 Registry。新插件统一使用 @tokensapi/包名：仓库限制直连，用户公开或受限由市场范围决定，无需改包名。公开 npm 历史包和第三方兜底规则下的包不受市场权限保护。">
      <ElSelect id="catalog-registry" v-model="form.registry" class="w-100">
        <ElOption value="npm" label="兼容来源（新版自建仓库 / 旧版公开 npm）" />
        <ElOption v-if="privateRegistry" value="tokenscowork" label="TokensCowork 自建 Registry（需服务器配置）" />
      </ElSelect>
    </FormField>
    <FormField v-else label="Git commit" for="catalog-commit" :value="form.commit" required :pattern="RULES.commit" pattern-message="须为完整的 40 位小写 commit">
      <ElInput id="catalog-commit" v-model="form.commit" maxlength="40" placeholder="完整的 40 位 commit" />
    </FormField>
    <FormField label="版本策略" for="catalog-mode"
      hint="npm 插件首次上架后自动跟随所选 Registry 的稳定版 latest，不需要重复保存或上架。名称、简介与权限保持不变；下架和草稿不会自动上架。依赖许可证检查应在发布前完成。Registry 查询失败或 latest 为预发布版时，暂不向应用提供该条目。">
      <ElSelect id="catalog-mode" :model-value="mode" class="w-100" disabled>
        <ElOption value="pinned" label="固定 Git 版本" />
        <ElOption value="latest" label="自动跟随 npm 稳定版 latest" />
      </ElSelect>
    </FormField>
    <template #footer>
      <span class="text-secondary">下一步：访问范围 → 上架</span>
    </template>
  </FormDialog>
</template>
