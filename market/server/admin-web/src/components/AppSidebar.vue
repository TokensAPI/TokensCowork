<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import AppIcon from './AppIcon.vue'
import { isPlatform } from '@/core/session'
import { shell } from '@/core/shell'
import { navigation } from '@/modules'

/**
 * The sidebar: each module's group (插件、应用、组织与用户、系统) with the entries this account may
 * open, straight under its heading. The directories carry their counts (「—」 until known); a link
 * out of the console (the API reference) is marked as such. On a narrow screen it is a collapsed
 * menu; picking a page closes it.
 */
const route = useRoute()
const expanded = ref(false)
watch(() => route.fullPath, () => (expanded.value = false))

const groups = computed(() =>
  navigation.value.map((group) => ({
    ...group,
    items: group.items.map((item) => ({
      ...item,
      // An organization administrator has exactly one organization; a count means nothing there.
      count: item.counted && isPlatform.value ? String(shell.counts[item.id] ?? '—') : undefined,
      active: !item.href && String(route.meta.view || '') === item.id,
    })),
  })),
)
// An organization administrator has one page; a heading over it says nothing.
const headed = computed(() => groups.value.length > 1)
</script>

<template>
  <aside class="navbar navbar-vertical navbar-expand-lg" data-bs-theme="dark">
    <div class="container-fluid">
      <button class="navbar-toggler" type="button" aria-controls="sidebar-menu" :aria-expanded="expanded ? 'true' : 'false'" aria-label="打开导航" @click="expanded = !expanded">
        <span class="navbar-toggler-icon"></span>
      </button>
      <RouterLink class="navbar-brand" to="/"><img src="/admin/assets/logo-mark.svg" alt="" class="navbar-brand-image" /><span class="brand-name">TokensCowork</span></RouterLink>
      <nav id="sidebar-menu" :class="['collapse', 'navbar-collapse', expanded && 'show']" aria-label="后台导航">
        <div class="pt-lg-2 w-100">
          <section v-for="group in groups" :key="group.id" class="nav-group" :aria-labelledby="headed ? `nav-group-${group.id}` : undefined">
            <h2 v-if="headed" :id="`nav-group-${group.id}`" class="nav-group-title">{{ group.title }}</h2>
            <ul class="navbar-nav">
              <li v-for="item in group.items" :key="item.id" class="nav-item">
                <a v-if="item.href" class="nav-link" :href="item.href">
                  <span class="nav-link-icon"><AppIcon :paths="item.icon" /></span>
                  <span class="nav-link-title">{{ item.title }}</span>
                </a>
                <RouterLink v-else :to="{ name: item.id }" :class="['nav-link', item.active && 'active']" :aria-current="item.active ? 'page' : undefined">
                  <span class="nav-link-icon"><AppIcon :paths="item.icon" /></span>
                  <span class="nav-link-title">{{ item.title }}</span>
                  <span v-if="item.count !== undefined" class="badge badge-sm ms-auto">{{ item.count }}</span>
                </RouterLink>
              </li>
            </ul>
          </section>
        </div>
      </nav>
    </div>
  </aside>
</template>
