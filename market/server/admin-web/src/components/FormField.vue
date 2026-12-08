<script setup lang="ts">
import { computed, inject, onBeforeUnmount, ref, watch } from 'vue'
import { FIELDS, fieldError } from '@/core/form'

/**
 * One field of a dialog, laid out the console's one way: the label (with a red mark when required),
 * the control (the slot), the error under it, then the hint. When `value` is given the field checks
 * it on submit by its rule (FormDialog asks; see core/form.ts) and shows what is wrong under itself;
 * the message clears as soon as the value changes, and when the dialog opens again. `for` is the
 * control's id.
 */
const props = withDefaults(defineProps<{
  label: string
  for?: string
  value?: unknown
  required?: boolean
  max?: number
  pattern?: RegExp
  patternMessage?: string
  check?: (value: string) => string
  hint?: string
}>(), { for: undefined, value: undefined, required: false, max: undefined, pattern: undefined, patternMessage: undefined, check: undefined, hint: '' })

const error = ref('')
const root = ref<HTMLElement>()
const errorId = computed(() => (props.for ? `${props.for}-error` : undefined))
watch(() => props.value, () => (error.value = ''))

const registry = inject(FIELDS, null)
const remove = registry?.add({
  validate() {
    if (props.value === undefined) return true
    error.value = fieldError(props.value, { label: props.label, required: props.required, max: props.max, pattern: props.pattern, patternMessage: props.patternMessage, check: props.check })
    return !error.value
  },
  focus() {
    const control = (props.for && root.value?.querySelector<HTMLElement>(`[id="${props.for}"]`)) || root.value?.querySelector<HTMLElement>('input, textarea, select')
    control?.focus()
  },
  reset() {
    error.value = ''
  },
})
onBeforeUnmount(() => remove?.())
</script>

<template>
  <div ref="root" :class="['form-field', error && 'has-error']">
    <label :class="['form-label', required && 'required']" :for="props.for">{{ label }}</label>
    <slot />
    <div v-if="error" :id="errorId" class="field-error" role="alert">{{ error }}</div>
    <div v-if="hint || $slots.hint" class="form-hint"><slot name="hint">{{ hint }}</slot></div>
  </div>
</template>
