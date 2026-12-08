<script setup lang="ts">
import { computed, provide, watch } from 'vue'
import { ElButton, ElDialog } from '@/core/ui'
import { confirmDiscard } from '@/core/confirm'
import { FIELDS, type FieldHandle } from '@/core/form'

/**
 * A dialog that edits something and saves it (Element Plus's dialog): the header (title, with a
 * kicker above it or a subtitle under it, and the X), the fields, the error line, and the footer --
 * the page's own note (slot `footer`) and then 取消 / the save button, which stay together on one
 * line at any width. The body scrolls inside the dialog, so the header and footer stay in view.
 *
 * While `pending` its controls are disabled, the save button spins and it cannot be closed. Esc,
 * the X and 取消 all only ask (`close`); with `dirty` set they first ask 「放弃未保存的修改？」, so a
 * page passes whether its draft differs instead of guarding each way out. Clicking beside it does
 * nothing, so a draft is never lost by a stray click.
 *
 * Submitting (the save button, or Enter in a single-line field) first checks every FormField inside
 * it: one that fails shows its message under itself, takes the focus, and nothing is sent. The
 * dialog stays mounted while closed, so opening it again clears what the fields said last time.
 * `.el-dialog[data-dialog=<id>]` is the dialog, `#<id>-form` its form.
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
    /** The dialog holds changes not saved yet: closing it asks first. */
    dirty?: boolean
    /** Kept for callers; every dialog's body scrolls inside it now. */
    scrollable?: boolean
  }>(),
  {
    kicker: '', subtitle: '', pending: false, error: '', errorClass: 'mt-3', submitLabel: '保存', submitClass: 'primary', submitDisabled: false,
    status: '', size: '', dirty: false, scrollable: true,
  },
)
const emit = defineEmits<{ submit: []; close: [] }>()
const WIDTHS = { '': '32rem', sm: '24rem', lg: '50rem' }
const submitType = computed(() => (/danger/u.test(props.submitClass) ? 'danger' : 'primary'))

const fields = new Set<FieldHandle>()
provide(FIELDS, {
  add(field) {
    fields.add(field)
    return () => fields.delete(field)
  },
})

watch(() => props.open, (open) => {
  if (open) for (const field of fields) field.reset()
})

let asking = false
async function requestClose() {
  if (props.pending || asking) return
  if (props.dirty) {
    asking = true
    try {
      if (!(await confirmDiscard())) return
    } finally {
      asking = false
    }
  }
  emit('close')
}
function submit() {
  if (props.pending || props.submitDisabled) return
  // Every field shows its own message, not just the first.
  const failed = [...fields].filter((field) => !field.validate())
  if (failed.length) {
    failed[0]!.focus()
    return
  }
  emit('submit')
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
    class="form-dialog is-scrollable"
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
    <form :id="`${id}-form`" :aria-busy="pending || undefined" novalidate @submit.prevent="submit">
      <fieldset class="dialog-fields" :disabled="pending">
        <slot />
        <output :class="['d-block', 'text-danger', errorClass]" role="alert">{{ error }}</output>
      </fieldset>
    </form>
    <template #footer>
      <div class="dialog-footer">
        <div v-if="$slots.footer" class="dialog-footer-note"><slot name="footer" /></div>
        <div class="dialog-footer-actions">
          <ElButton :disabled="pending" class="dialog-cancel" @click="requestClose">取消</ElButton>
          <ElButton :type="submitType" native-type="submit" :form="`${id}-form`" :loading="pending" :disabled="submitDisabled || pending" class="dialog-submit">{{ submitLabel }}</ElButton>
        </div>
      </div>
    </template>
  </ElDialog>
</template>
