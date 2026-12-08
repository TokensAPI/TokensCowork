import type { InjectionKey } from 'vue'

/**
 * How the console checks a dialog's fields before it saves (components/FormDialog.vue and
 * FormField.vue): each field states its rule -- required, a length limit matching the server, a
 * pattern, or a check of its own -- and is read trimmed. FormDialog asks every field on submit; a
 * field that fails shows its message under itself, the first one takes the focus, and nothing is
 * sent. DOM-free, so the rules are tested directly.
 */
export interface FieldRule {
  label: string
  required?: boolean
  /** The most characters the server takes (after trimming). */
  max?: number
  pattern?: RegExp
  patternMessage?: string
  /** A rule of its own: the message, or '' when the value is fine. */
  check?: (value: string) => string
}

/** What is wrong with `value` under `rule`, or '' when nothing is. */
export function fieldError(value: unknown, rule: FieldRule): string {
  const text = value === null || value === undefined ? '' : String(value).trim()
  if (!text) return rule.required ? `请填写${rule.label}` : ''
  if (rule.max !== undefined && [...text].length > rule.max) return `${rule.label}最多 ${rule.max} 个字符`
  if (rule.pattern && !rule.pattern.test(text)) return rule.patternMessage ?? `${rule.label}格式不对`
  return rule.check?.(text) ?? ''
}

/** A positive whole number (an organization or user id). */
export const positiveId = (label: string) => (value: string) =>
  /^[1-9][0-9]{0,15}$/u.test(value) && Number.isSafeInteger(Number(value)) ? '' : `${label}须为正整数`

/** One field as FormDialog sees it: check it (showing its message), focus it, and clear its message. */
export interface FieldHandle {
  validate: () => boolean
  focus: () => void
  reset: () => void
}
export interface FieldRegistry {
  add: (field: FieldHandle) => () => void
}
export const FIELDS: InjectionKey<FieldRegistry> = Symbol('form fields')
