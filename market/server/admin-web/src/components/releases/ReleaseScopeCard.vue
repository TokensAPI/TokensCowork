<script setup lang="ts">
import { computed, reactive, watch } from 'vue'
import { formatTime } from '@/core/shell'
import { organizationLabel, type Organization } from '@/shared/directory'
import { releaseUserLabel, type ReleaseScope, type ReleaseUser } from '@/shared/rollout'
import { ICONS } from '@/components/icons'
import AppIcon from '@/components/AppIcon.vue'
import FormDialog from '@/components/FormDialog.vue'
import EntityPicker from '@/components/EntityPicker.vue'
import FoldedList from '@/components/FoldedList.vue'
import { foldNames, organizationItem, searchKnownUsers, searchOrganizations, userItem, type PickerSelection, type PickerTab } from '@/shared/picker'
import { ElButton, ElInput, ElSlider } from '@/core/ui'

/**
 * 谁能收到, for one version in rollout (app and plugin versions alike): 先发 (always offered),
 * 其余按比例 (the percentage of everyone else) and 暂缓 (never offered), with organizations and
 * users, and the note. Edits go to a local draft that follows the server copy until it is edited;
 * a refresh never overwrites unsaved changes. 「保存范围」 asks the page to save (`save`); the page
 * reads the draft, confirms when the version is being offered, and calls reset() once saved.
 */
type Kind = 'early' | 'hold'
const props = defineProps<{
  release: ReleaseScope
  organizations: Organization[]
  searchReady: boolean
  busy: boolean
  /** What the percentage means here, in one line. */
  restLead: string
  /** The line under the percentage for a valid percentage that is not full. */
  estimate: (percent: number) => string
  /** The closing hint of the 添加 dialog: who cannot be named. */
  adderHint: string
}>()
const emit = defineEmits<{ save: [] }>()

const draft = reactive({ version: '', percent: 0, note: '', early: [] as number[], hold: [] as number[], earlyUsers: [] as ReleaseUser[], holdUsers: [] as ReleaseUser[] })
const snapshot = (source: Pick<ReleaseScope, 'percent' | 'note' | 'early' | 'hold' | 'earlyUsers' | 'holdUsers'>) => JSON.stringify([
  source.percent, source.note.trim(), [...source.early].sort((a, b) => a - b), [...source.hold].sort((a, b) => a - b),
  source.earlyUsers.map((user) => user.id).sort((a, b) => a - b), source.holdUsers.map((user) => user.id).sort((a, b) => a - b),
])
function discard() {
  const release = props.release
  Object.assign(draft, { version: release.version, percent: release.percent, note: release.note, early: [...release.early], hold: [...release.hold],
    earlyUsers: release.earlyUsers.map((user) => ({ ...user })), holdUsers: release.holdUsers.map((user) => ({ ...user })) })
}
const dirty = computed(() => draft.version === props.release.version && snapshot(draft) !== snapshot(props.release))
const percentValid = computed(() => Number.isInteger(draft.percent) && draft.percent >= 0 && draft.percent <= 100)
watch(() => props.release, (release, old) => {
  if (release.version !== old?.version || draft.version !== release.version || !dirty.value) discard()
}, { immediate: true })

const orgList = (kind: Kind) => draft[kind]
const userList = (kind: Kind) => (kind === 'early' ? draft.earlyUsers : draft.holdUsers)
/** One list's organizations then users, as the card shows them (folded past 12). */
const entries = (kind: Kind): { org?: number; user?: ReleaseUser }[] => [...orgList(kind).map((org) => ({ org })), ...userList(kind).map((user) => ({ user }))]
function dropOrg(kind: Kind, id: number) {
  draft[kind] = draft[kind].filter((item) => item !== id)
}
function dropUser(kind: Kind, id: number) {
  if (kind === 'early') draft.earlyUsers = draft.earlyUsers.filter((user) => user.id !== id)
  else draft.holdUsers = draft.holdUsers.filter((user) => user.id !== id)
}
const SECTION: Record<Kind, { title: string; lead: string; empty: string }> = {
  early: { title: '先发', lead: '名单里的组织和用户一定能收到这个版本，不看比例。', empty: '还没有先发的组织或用户。' },
  hold: { title: '暂缓', lead: '名单里的组织和用户收不到这个版本。', empty: '没有暂缓的组织或用户。' },
}

/** The draft as three lines for a confirmation: 先发、其余的人、暂缓. */
function planItems(full = props.release.status === 'full'): [string, string, string] {
  const names = (ids: number[], users: ReleaseUser[]) => foldNames([...ids.map((id) => organizationLabel(props.organizations, id)), ...users.map(releaseUserLabel)])
  return [`先发：${names(draft.early, draft.earlyUsers)}`, `其余的人：${full ? '全部' : `${draft.percent}%`}`, `暂缓：${names(draft.hold, draft.holdUsers)}`]
}
/** After a save: the next copy from the server replaces the draft. */
function reset() {
  draft.version = ''
}
defineExpose({ draft, dirty, percentValid, discard, reset, planItems })

// ── 添加组织或用户 ─────────────────────────────────────────────
// The picker edits the list the dialog was opened for; the other list's members are marked and
// cannot be added (a subject is on one list at most). Users are anyone TokensAPI knows: the market's
// own users are listed at once, a keyword also searches TokensAPI, and a number can be added as is.
const adder = reactive({ open: false, kind: 'early' as Kind, serial: 0 })
function openAdder(kind: Kind) {
  Object.assign(adder, { open: true, kind, serial: adder.serial + 1 })
}
const other = (kind: Kind): Kind => (kind === 'early' ? 'hold' : 'early')
const adderTabs = computed<PickerTab[]>(() => {
  const away = other(adder.kind)
  const elsewhere = `已在${SECTION[away].title}名单`
  return [
    { key: 'organizations', title: '组织', placeholder: '搜索组织名称或组织号', search: searchOrganizations, empty: '还没有登记组织，先到「组织」页同步。',
      blocked: (item) => (draft[away].includes(Number(item.id)) ? elsewhere : '') },
    { key: 'users', title: '用户', placeholder: props.searchReady ? '用户名、显示名或 TokensAPI 用户 ID' : '搜索已登记的用户，或填 TokensAPI 用户 ID',
      search: searchKnownUsers(props.searchReady),
      empty: props.searchReady ? '还没有登记的用户。输入关键词在 TokensAPI 搜索，或填用户 ID。' : '还没有登记的用户。填 TokensAPI 用户 ID 添加。',
      byId: (id) => userItem({ id, name: null }), hint: props.adderHint,
      blocked: (item) => (userList(away).some((user) => user.id === Number(item.id)) ? elsewhere : '') },
  ]
})
const orgItemOf = (id: number) => organizationItem(props.organizations.find((org) => org.id === id) ?? { id, name: '组织' })
const adderSelected = computed<PickerSelection>(() => ({
  organizations: orgList(adder.kind).map(orgItemOf),
  users: userList(adder.kind).map(userItem),
}))
function adderChoose(next: PickerSelection) {
  const kind = adder.kind
  draft[kind] = (next.organizations ?? []).map((item) => Number(item.id))
  const kept = new Map(userList(kind).map((user) => [user.id, user]))
  const users = (next.users ?? []).map((item) => kept.get(Number(item.id)) ?? { id: Number(item.id), name: item.name ?? null })
  if (kind === 'early') draft.earlyUsers = users
  else draft.holdUsers = users
}
</script>

<template>
  <section class="card mb-3" aria-labelledby="release-scope-title">
    <div class="card-header">
      <div>
        <h3 id="release-scope-title" class="card-title">谁能收到</h3>
        <div class="card-subtitle">按下面三段从上到下判断。同一个人既被点名、所在组织又有设置时，以对这个人的设置为准。</div>
      </div>
    </div>
    <div class="card-body">
      <div class="row g-3">
        <template v-for="kind in (['early', 'rest', 'hold'] as const)" :key="kind">
          <div v-if="kind !== 'rest'" class="col-lg-4">
            <div :class="['scope-box', `scope-${kind}`]">
              <div class="d-flex align-items-center mb-1">
                <h4 class="scope-title mb-0">{{ SECTION[kind].title }}</h4>
                <ElButton size="small" class="ms-auto" :disabled="busy" @click="openAdder(kind)"><AppIcon :paths="ICONS.plus" />添加</ElButton>
              </div>
              <p class="text-secondary small mb-2">{{ SECTION[kind].lead }}</p>
              <p v-if="!orgList(kind).length && !userList(kind).length" class="text-secondary mb-0">{{ SECTION[kind].empty }}</p>
              <FoldedList v-else :items="entries(kind)" class="list-unstyled mb-0 scope-list" item-class="scope-item">
                <template #default="{ item }">
                  <template v-if="item.org !== undefined">
                    <span class="badge bg-secondary-lt">组织</span>
                    <span class="text-break flex-fill">{{ organizationLabel(organizations, item.org) }}</span>
                    <ElButton size="small" text :aria-label="`从${SECTION[kind].title}移除 ${organizationLabel(organizations, item.org)}`" :disabled="busy" @click="dropOrg(kind, item.org)">移除</ElButton>
                  </template>
                  <template v-else-if="item.user">
                    <span class="badge bg-azure-lt">用户</span>
                    <span class="text-break flex-fill">{{ releaseUserLabel(item.user) }}<span v-if="item.user.organization?.name" class="text-secondary"> · {{ item.user.organization.name }}</span></span>
                    <ElButton size="small" text :aria-label="`从${SECTION[kind].title}移除 ${releaseUserLabel(item.user)}`" :disabled="busy" @click="dropUser(kind, item.user.id)">移除</ElButton>
                  </template>
                </template>
              </FoldedList>
            </div>
          </div>
          <div v-else class="col-lg-4">
            <div class="scope-box scope-rest">
              <h4 class="scope-title mb-1">其余的人：按比例</h4>
              <p class="text-secondary small mb-2">{{ restLead }}</p>
              <div class="d-flex align-items-center gap-3">
                <ElSlider :model-value="release.status === 'full' ? 100 : percentValid ? draft.percent : 0" class="flex-fill percent-slider" :min="0" :max="100" :step="1"
                  :disabled="busy || release.status === 'full'" :show-tooltip="false" aria-label="比例滑块" @update:model-value="(value: number | number[]) => (draft.percent = Number(value))" />
                <ElInput id="release-percent" :model-value="String(release.status === 'full' ? 100 : draft.percent)" class="percent-input" type="number" min="0" max="100" step="1" aria-label="比例（%）"
                  :disabled="busy || release.status === 'full'" @update:model-value="(value: string) => (draft.percent = Number(value))">
                  <template #suffix>%</template>
                </ElInput>
              </div>
              <p class="small mb-0 mt-2">
                <template v-if="release.status === 'full'">全量：其余的人全部能收到。</template>
                <template v-else-if="percentValid">{{ estimate(draft.percent) }}</template>
              </p>
            </div>
          </div>
        </template>
      </div>
      <div class="mt-3">
        <label class="form-label" for="release-note">备注</label>
        <ElInput id="release-note" v-model="draft.note" maxlength="200" placeholder="例如 先给内部组织试用一周" :disabled="busy" />
      </div>
    </div>
    <div class="card-footer d-flex flex-wrap align-items-center gap-2">
      <span class="text-secondary small me-auto">
        <template v-if="dirty">有未保存的修改{{ release.status === 'rolling' || release.status === 'full' ? '，保存后立即生效' : '' }}。</template>
        <template v-else-if="release.updatedAt">上次修改 {{ formatTime(release.updatedAt) }}</template>
        <template v-else>还没有设置过。</template>
      </span>
      <ElButton :disabled="!dirty || busy" @click="discard">撤销修改</ElButton>
      <ElButton type="primary" :loading="busy" :disabled="!dirty || busy || !percentValid" @click="emit('save')">保存范围</ElButton>
    </div>
  </section>

  <FormDialog :open="adder.open" id="release-adder" :kicker="release.version" :title="`添加到${SECTION[adder.kind].title}名单`" close-label="关闭添加" submit-label="完成" size="lg" scrollable
    @submit="adder.open = false" @close="adder.open = false">
    <p class="text-secondary small">{{ SECTION[adder.kind].lead }} 点一下加入或移出，保存范围后才生效。</p>
    <EntityPicker v-if="adder.open" :key="adder.serial" :selected="adderSelected" :tabs="adderTabs" @update:selected="adderChoose" />
    <template #footer>
      <span class="text-secondary me-auto adder-summary">{{ SECTION[adder.kind].title }}名单：{{ orgList(adder.kind).length }} 个组织 · {{ userList(adder.kind).length }} 个用户</span>
    </template>
  </FormDialog>
</template>
