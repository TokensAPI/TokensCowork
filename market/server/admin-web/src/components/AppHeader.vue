<script setup lang="ts">
import { computed, ref } from 'vue'
import AppIcon from '@/components/AppIcon.vue'
import { ElButton, ElOption, ElSelect } from '@/core/ui'
import { environmentLabel, isPlatform, signOut, state } from '@/core/session'
import { runAction } from '@/core/feedback'
import { shell } from '@/core/shell'
import { chooseTheme, themePreference } from '@/core/theme'
import { ICONS } from '@/components/icons'

/**
 * The top bar: the environment, 刷新 and 退出登录 once signed in, and the theme.
 */
const pending = ref<'' | 'refresh' | 'logout'>('')
const environmentTitle = computed(() => (isPlatform.value ? state.session?.environment?.origin || '尚未配置 TokensAPI 地址' : environmentLabel.value))

async function refresh() {
  if (pending.value || !shell.refresh) return
  pending.value = 'refresh'
  await runAction(shell.refresh, { success: '已刷新。' })
  pending.value = ''
}
async function logout() {
  if (pending.value) return
  pending.value = 'logout'
  await runAction(signOut, { success: '已安全退出登录。' })
  pending.value = ''
}
</script>

<template>
  <header class="navbar navbar-expand d-print-none">
    <div class="container-fluid">
      <div class="navbar-nav flex-row align-items-center gap-2 ms-auto">
        <div v-if="state.session" class="d-flex align-items-center gap-2">
          <span class="badge bg-green-lt text-truncate environment-badge" :title="environmentTitle">{{ environmentLabel }}</span>
          <ElButton aria-label="刷新" :loading="pending === 'refresh'" :disabled="!!pending || !shell.refresh" @click="refresh">
            <AppIcon :paths="ICONS.refresh" /><span class="d-none d-sm-inline">刷新</span>
          </ElButton>
          <ElButton text aria-label="退出登录" :loading="pending === 'logout'" :disabled="!!pending" @click="logout">
            <AppIcon :paths="ICONS.logout" /><span class="d-none d-sm-inline">退出登录</span>
          </ElButton>
        </div>
        <ElSelect class="theme-select" aria-label="主题外观" :model-value="themePreference" :teleported="false" @change="chooseTheme">
          <ElOption value="system" label="跟随系统" />
          <ElOption value="light" label="浅色" />
          <ElOption value="dark" label="深色" />
        </ElSelect>
      </div>
    </div>
  </header>
</template>
