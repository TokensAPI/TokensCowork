<script setup lang="ts">
import { computed } from 'vue'
import { ElButton, ElDialog } from '@/core/ui'

/**
 * A dialog that edits something and saves it (Element Plus's dialog): the header (title, with a
 * kicker above it or a subtitle under it, and the X), the fields, the error line, and the save
 * button. While `pending` its controls are disabled, the save button spins and it cannot be closed;
 * the page decides when it closes (on success) and whether a close with unsaved edits asks first --
 * Esc, the X and 取消 all only ask (`close`). Clicking beside it does nothing, so a draft is never
 * lost by a stray click. `.el-dialog[data-dialog=<id>]` is the dialog, `#<id>-form` its form.
 */
const props = withDefaults(
  defineProps<{
    open: boolean
    id: string
    title: string
    kicker?: string
    subtitle?: string
    closeLabel: string
    pending?: boolean
    error?: string
    errorClass?: string
    submitLabel?: string
    /** 'primary' or 'danger'; the old Tabler class names are understood too. */
    submitClass?: string
    submitDisabled?: boolean
    /** A coloured bar along the top: 'bg-danger', 'bg-warning' or 'bg-primary'. */
    status?: string
    size?: '' | 'sm' | 'lg'
    scrollable?: boolean
  }>(),
  {
    kicker: '', subtitle: '', pending: false, error: '', errorClass: 'mt-3', submitLabel: '保存', submitClass: 'primary', submitDisabled: false,
    status: '', size: '', scrollable: false,
  },
)
const emit = defineEmits<{ submit: []; close: [] }>()
const WIDTHS = { '': '32rem', sm: '24rem', lg: '50rem' }
const submitType = computed(() => (/danger/u.test(props.submitClass) ? 'danger' : 'primary'))
function requestClose() {
  if (!props.pending) emit('close')
}
</script>

<template>
  <ElDialog
    :model-value="open"
    :width="WIDTHS[size]"
    :data-dialog="id"
    :close-on-click-modal="false"
    :show-close="false"
    :before-close="requestClose"
    :class="['form-dialog', scrollable && 'is-scrollable']"
  >
    <template #header="{ titleId }">
      <div v-if="status" :class="['dialog-status', status]"></div>
      <div class="d-flex align-items-start gap-2">
        <div class="min-w-0 flex-fill">
          <div v-if="kicker" class="text-secondary small">{{ kicker }}</div>
          <h2 :id="titleId" class="modal-title text-break">{{ title }}</h2>
          <div v-if="subtitle" class="text-secondary small text-break">{{ subtitle }}</div>
        </div>
        <button class="btn-close" type="button" :aria-label="closeLabel" :disabled="pending" @click="requestClose"></button>
      </div>
    </template>
    <form :id="`${id}-form`" :aria-busy="pending || undefined" @submit.prevent="pending || submitDisabled || emit('submit')">
      <fieldset class="dialog-fields" :disabled="pending">
        <slot />
        <output :class="['d-block', 'text-danger', errorClass]" role="alert">{{ error }}</output>
      </fieldset>
    </form>
    <template #footer>
      <div class="d-flex flex-wrap align-items-center gap-2">
        <slot name="footer" />
        <ElButton class="ms-auto" :disabled="pending" @click="requestClose">取消</ElButton>
        <ElButton :type="submitType" native-type="submit" :form="`${id}-form`" :loading="pending" :disabled="submitDisabled" class="dialog-submit">{{ submitLabel }}</ElButton>
      </div>
    </template>
  </ElDialog>
</template>
