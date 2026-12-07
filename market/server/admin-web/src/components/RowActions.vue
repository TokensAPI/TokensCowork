<script setup lang="ts">
import { ElButton, ElDropdown, ElDropdownItem, ElDropdownMenu } from '@/core/ui'

/**
 * A row's actions: one button, then 「更多」 with the rest (Element Plus's dropdown). The menu is
 * placed `fixed` beside its toggle, so a scrolling table never clips it, and stays in the row's
 * DOM (not moved to <body>), so whatever reads the row finds its actions. Esc or a click elsewhere
 * closes it. `name` labels each control for assistive technology.
 */
export interface RowAction {
  label: string
  run: () => void
  danger?: boolean
  /** 'primary' draws the button filled; the old Tabler class names are understood too. */
  className?: string
}
/**
 * `compact` draws the menu's toggle as a small 「⋯」 (the session-log rows and bulk bar);
 * `busy` / `primaryBusy` spin that button while a change it started is saved, which also keeps a
 * second click from sending it twice.
 */
const props = withDefaults(
  defineProps<{ name: string; primary?: RowAction | null; more?: (RowAction | 'divider')[]; disabled?: boolean; compact?: boolean; busy?: boolean; primaryBusy?: boolean }>(),
  { primary: null, more: () => [], disabled: false, compact: false, busy: false, primaryBusy: false },
)

type Entry = RowAction & { divided: boolean }
/** The menu's items, each knowing whether a divider comes before it. */
function entries(): Entry[] {
  const list: Entry[] = []
  let divided = false
  for (const item of props.more) {
    if (item === 'divider') divided = list.length > 0
    else {
      list.push({ ...item, divided })
      divided = false
    }
  }
  return list
}
function pick(action: RowAction) {
  if (!props.disabled) action.run()
}
const primaryType = (action: RowAction) => (/primary/u.test(action.className ?? '') ? 'primary' : 'default')
</script>

<template>
  <div class="row-actions">
    <ElButton v-if="primary" :type="primaryType(primary)" :size="compact ? 'small' : 'default'" :loading="primaryBusy" :disabled="disabled" :aria-label="`${name} ${primary.label}`" @click="pick(primary)">
      {{ primary.label }}
    </ElButton>
    <ElDropdown v-if="more.length" trigger="click" :teleported="false" persistent :disabled="disabled || busy" :popper-options="{ strategy: 'fixed' }" placement="bottom-end">
      <ElButton :size="compact ? 'small' : 'default'" :text="compact" :loading="busy" :disabled="disabled" :title="compact ? '更多操作' : undefined" :aria-label="`${name} 更多操作`">
        {{ compact ? '⋯' : '更多' }}<span v-if="!compact" class="row-actions-caret" aria-hidden="true">▾</span>
      </ElButton>
      <template #dropdown>
        <ElDropdownMenu>
          <ElDropdownItem v-for="item in entries()" :key="item.label" :divided="item.divided" :class="item.danger && 'is-danger'" :aria-label="`${name} ${item.label}`" @click="pick(item)">
            {{ item.label }}
          </ElDropdownItem>
        </ElDropdownMenu>
      </template>
    </ElDropdown>
  </div>
</template>
