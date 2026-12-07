<script setup lang="ts">
import { ref } from 'vue'
import { ElButton, ElDialog } from '@/core/ui'
import { pendingConfirm, settleConfirm } from '@/core/confirm'

/**
 * The console's one confirmation (see core/confirm.ts), on Element Plus's dialog: mounted once by
 * the app. Focus starts on 取消 (继续编辑 in the discard form), so Enter never confirms by accident;
 * Esc and the X answer no. `.el-dialog[data-dialog=confirm]` is the dialog.
 */
const cancel = ref<InstanceType<typeof ElButton>>()
const keep = ref<InstanceType<typeof ElButton>>()
// Once the dialog has trapped the focus (it then puts it on the dialog itself, a tick later), the
// safe button takes it.
const focusSafe = () => setTimeout(() => (pendingConfirm.discard ? keep : cancel).value?.ref?.focus())
</script>

<template>
  <ElDialog
    :model-value="pendingConfirm.open"
    :width="pendingConfirm.discard ? '24rem' : '30rem'"
    data-dialog="confirm"
    :close-on-click-modal="false"
    :show-close="false"
    :before-close="() => settleConfirm(false)"
    class="confirm-dialog"
    @open-auto-focus="focusSafe"
  >
    <template #header="{ titleId }">
      <div :class="['dialog-status', pendingConfirm.discard ? 'bg-warning' : pendingConfirm.danger ? 'bg-danger' : 'bg-primary']"></div>
      <h2 :id="titleId" class="h3 m-0 text-break confirm-title">{{ pendingConfirm.title }}</h2>
    </template>
    <p :class="['text-secondary', 'text-break', 'confirm-text', !pendingConfirm.items.length && !pendingConfirm.note && 'mb-0']">{{ pendingConfirm.text }}</p>
    <ul v-if="pendingConfirm.items.length" class="log-confirm-list">
      <li v-for="(item, index) in pendingConfirm.items" :key="index">{{ item }}</li>
      <li v-if="pendingConfirm.more" class="text-secondary">…以及另外 {{ pendingConfirm.more }} 个</li>
    </ul>
    <p v-if="pendingConfirm.note" class="text-secondary small mb-0">{{ pendingConfirm.note }}</p>
    <template #footer>
      <div v-if="pendingConfirm.discard" class="d-flex justify-content-end gap-2">
        <ElButton type="danger" plain class="confirm-ok" @click="settleConfirm(true)">{{ pendingConfirm.ok }}</ElButton>
        <ElButton ref="keep" type="primary" class="confirm-cancel" @click="settleConfirm(false)">继续编辑</ElButton>
      </div>
      <div v-else class="d-flex justify-content-end gap-2">
        <ElButton ref="cancel" class="confirm-cancel" @click="settleConfirm(false)">取消</ElButton>
        <ElButton :type="pendingConfirm.danger ? 'danger' : 'primary'" class="confirm-ok" @click="settleConfirm(true)">{{ pendingConfirm.ok }}</ElButton>
      </div>
    </template>
  </ElDialog>
</template>
