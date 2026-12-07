<script setup lang="ts">
import { computed, ref } from 'vue'
import FormDialog from '@/components/FormDialog.vue'
import EntityPicker from '@/components/EntityPicker.vue'
import { request, ApiError } from '@/core/api'
import { runAction } from '@/core/feedback'
import { grantable, type PluginIndexEntry } from '@/shared/plugins'
import { localSearch, pluginItem, type PickerSelection, type PickerTab } from '@/shared/picker'

/**
 * The per-subject grant dialog: every plugin one organization, Key or user holds, chosen in the
 * picker and saved as a whole. `subject` is /api/v1/{organizations|keys|users}/{id}; `who` titles
 * the dialog and the success message. The page opens it once the subject's grants are read (see
 * show()) and reloads itself on `saved`. Only restricted plugins are offered; one the subject held
 * before it turned public is kept, untouched, so it applies again if the plugin is restricted again.
 */
const props = defineProps<{ plugins: PluginIndexEntry[] }>()
const emit = defineEmits<{ saved: [message: string] }>()

const open = ref(false)
const pending = ref(false)
const error = ref('')
const subject = ref('')
const who = ref('')
const chosen = ref(new Set<string>())
const held = ref('')
const sorted = (ids: Iterable<string>) => [...ids].sort().join()
const dirty = computed(() => open.value && sorted(chosen.value) !== held.value)
const serial = ref(0)

const options = computed(() => grantable(props.plugins).map(pluginItem))
const TABS: PickerTab[] = [{ key: 'plugins', title: '插件', placeholder: '搜索插件名称或包名', search: localSearch(() => options.value),
  empty: '暂无受限插件；公开插件所有人都能用，无需授权。' }]
const selected = computed<PickerSelection>(() => ({ plugins: options.value.filter((item) => chosen.value.has(String(item.id))) }))
function choose(next: PickerSelection) {
  const offered = new Set(options.value.map((item) => String(item.id)))
  const picked = new Set((next.plugins ?? []).map((item) => String(item.id)))
  // In the order held, then what was added; a plugin not offered here is kept as it was.
  chosen.value = new Set([...[...chosen.value].filter((id) => !offered.has(id) || picked.has(id)), ...[...picked].filter((id) => !chosen.value.has(id))])
}
const count = computed(() => selected.value.plugins!.length)

/** Reads what the subject holds, then opens. Resolves whether it opened. */
async function show(subjectPath: string, title: string) {
  return runAction(async () => {
    const current = await request<{ plugins: string[] }>(`${subjectPath}/grants`)
    subject.value = subjectPath
    who.value = title
    chosen.value = new Set(current.plugins)
    held.value = sorted(chosen.value)
    error.value = ''
    serial.value++
    open.value = true
  })
}
async function save() {
  pending.value = true
  error.value = ''
  const ok = await runAction(() => request(`${subject.value}/grants`, { plugins: [...chosen.value] }), {
    onError: (message, cause) => {
      if (!(cause instanceof ApiError && cause.status === 401)) error.value = message
    },
  })
  pending.value = false
  if (!ok) return
  open.value = false
  emit('saved', `${who.value} 的插件授权已保存。`)
}
defineExpose({ show })
</script>

<template>
  <FormDialog :open="open" id="grants" kicker="授权插件" :title="who" close-label="关闭授权插件" :pending="pending" :error="error" :dirty="dirty" size="lg" @submit="save" @close="open = false">
    <div class="alert alert-info">选中的受限插件对它可见。公开插件本来就所有人可见；插件的公开/受限在「插件」页设置。</div>
    <EntityPicker v-if="open" :key="serial" :selected="selected" :tabs="TABS" :disabled="pending" @update:selected="choose" />
    <template #footer>
      <span class="text-secondary grants-count">已选 {{ count }} 个插件</span>
    </template>
  </FormDialog>
</template>
