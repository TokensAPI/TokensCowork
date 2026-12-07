<script setup lang="ts">
import { computed, reactive, watch } from 'vue'
import { request } from '@/core/api'
import { runAction } from '@/core/feedback'
import { formatTime } from '@/core/shell'
import { organizationLabel, type Organization } from '@/shared/directory'
import { releaseUserLabel, type ReleaseScope, type ReleaseUser } from '@/shared/rollout'
import { ICONS } from '@/components/icons'
import AppIcon from '@/components/AppIcon.vue'
import FormDialog from '@/components/FormDialog.vue'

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
  const names = (ids: number[], users: ReleaseUser[]) => [...ids.map((id) => organizationLabel(props.organizations, id)), ...users.map(releaseUserLabel)].join('、') || '无'
  return [`先发：${names(draft.early, draft.earlyUsers)}`, `其余的人：${full ? '全部' : `${draft.percent}%`}`, `暂缓：${names(draft.hold, draft.holdUsers)}`]
}
/** After a save: the next copy from the server replaces the draft. */
function reset() {
  draft.version = ''
}
defineExpose({ draft, dirty, percentValid, discard, reset, planItems })

// ── 添加组织或用户 ─────────────────────────────────────────────
interface Found { id: number; name: string; username?: string }
const adder = reactive({ open: false, kind: 'early' as Kind, orgTerm: '', keyword: '', searching: false, found: null as Found[] | null, userId: '', error: '' })
function openAdder(kind: Kind) {
  Object.assign(adder, { open: true, kind, orgTerm: '', keyword: '', searching: false, found: null, userId: '', error: '' })
}
const orgTaken = (id: number) => (draft.early.includes(id) ? 'early' : draft.hold.includes(id) ? 'hold' : null)
const userTaken = (id: number) => (draft.earlyUsers.some((user) => user.id === id) ? 'early' : draft.holdUsers.some((user) => user.id === id) ? 'hold' : null)
const adderOrgs = computed(() => {
  const term = adder.orgTerm.trim().toLowerCase()
  return props.organizations.filter((org) => `${org.name} ${org.id}`.toLowerCase().includes(term))
})
const takenText = (taken: Kind | null) => (taken === null ? '' : taken === adder.kind ? '已添加' : `已在${SECTION[taken].title}名单`)
function addOrg(id: number) {
  if (!orgTaken(id)) draft[adder.kind] = [...draft[adder.kind], id]
}
function addUser(user: ReleaseUser) {
  if (userTaken(user.id)) return
  if (adder.kind === 'early') draft.earlyUsers = [...draft.earlyUsers, user]
  else draft.holdUsers = [...draft.holdUsers, user]
}
async function searchUsers() {
  const keyword = adder.keyword.trim()
  if (!keyword || adder.searching) return
  adder.searching = true
  adder.error = ''
  await runAction(async () => {
    adder.found = (await request<{ items: Found[] }>(`/api/v1/users/search?keyword=${encodeURIComponent(keyword)}`)).items
  }, { onError: (message) => (adder.error = message) })
  adder.searching = false
}
function addUserById() {
  const id = Number(adder.userId)
  if (!Number.isSafeInteger(id) || id <= 0) {
    adder.error = '用户 ID 须为正整数'
    return
  }
  adder.error = ''
  addUser({ id, name: null })
  adder.userId = ''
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
                <button class="btn btn-sm ms-auto" type="button" :disabled="busy" @click="openAdder(kind)"><AppIcon :paths="ICONS.plus" />添加</button>
              </div>
              <p class="text-secondary small mb-2">{{ SECTION[kind].lead }}</p>
              <p v-if="!orgList(kind).length && !userList(kind).length" class="text-secondary mb-0">{{ SECTION[kind].empty }}</p>
              <ul v-else class="list-unstyled mb-0 scope-list">
                <li v-for="id in orgList(kind)" :key="`o${id}`" class="scope-item">
                  <span class="badge bg-secondary-lt">组织</span>
                  <span class="text-break flex-fill">{{ organizationLabel(organizations, id) }}</span>
                  <button class="btn btn-sm btn-ghost-secondary px-2" type="button" :aria-label="`从${SECTION[kind].title}移除 ${organizationLabel(organizations, id)}`" :disabled="busy" @click="dropOrg(kind, id)">移除</button>
                </li>
                <li v-for="user in userList(kind)" :key="`u${user.id}`" class="scope-item">
                  <span class="badge bg-azure-lt">用户</span>
                  <span class="text-break flex-fill">{{ releaseUserLabel(user) }}<span v-if="user.organization?.name" class="text-secondary"> · {{ user.organization.name }}</span></span>
                  <button class="btn btn-sm btn-ghost-secondary px-2" type="button" :aria-label="`从${SECTION[kind].title}移除 ${releaseUserLabel(user)}`" :disabled="busy" @click="dropUser(kind, user.id)">移除</button>
                </li>
              </ul>
            </div>
          </div>
          <div v-else class="col-lg-4">
            <div class="scope-box scope-rest">
              <h4 class="scope-title mb-1">其余的人：按比例</h4>
              <p class="text-secondary small mb-2">{{ restLead }}</p>
              <div class="d-flex align-items-center gap-2">
                <input v-model.number="draft.percent" class="form-range flex-fill" type="range" min="0" max="100" step="1" :disabled="busy || release.status === 'full'" aria-label="比例滑块" />
                <input id="release-percent" :value="release.status === 'full' ? 100 : draft.percent" class="form-control percent-input" type="number" min="0" max="100" step="1" aria-label="比例（%）"
                  :disabled="busy || release.status === 'full'" @input="draft.percent = Number(($event.target as HTMLInputElement).value)" />
                <span>%</span>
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
        <input id="release-note" v-model="draft.note" class="form-control" maxlength="200" placeholder="例如 先给内部组织试用一周" :disabled="busy" />
      </div>
    </div>
    <div class="card-footer d-flex flex-wrap align-items-center gap-2">
      <span class="text-secondary small me-auto">
        <template v-if="dirty">有未保存的修改{{ release.status === 'rolling' || release.status === 'full' ? '，保存后立即生效' : '' }}。</template>
        <template v-else-if="release.updatedAt">上次修改 {{ formatTime(release.updatedAt) }}</template>
        <template v-else>还没有设置过。</template>
      </span>
      <button class="btn" type="button" :disabled="!dirty || busy" @click="discard">撤销修改</button>
      <button :class="['btn btn-primary', busy && 'btn-loading']" type="button" :disabled="!dirty || busy || !percentValid" @click="emit('save')">保存范围</button>
    </div>
  </section>

  <FormDialog :open="adder.open" id="release-adder" :kicker="release.version" :title="`添加到${SECTION[adder.kind].title}名单`" close-label="关闭添加" submit-label="完成" :error="adder.error" error-class="" scrollable
    @submit="adder.open = false" @close="adder.open = false">
    <p class="text-secondary small">{{ SECTION[adder.kind].lead }} 点一下就加入，保存范围后才生效。</p>
    <div class="mb-3">
      <label class="form-label" for="adder-org">组织</label>
      <input id="adder-org" v-model="adder.orgTerm" class="form-control mb-2" type="search" placeholder="搜索组织名称或组织号" />
      <div class="list-group grant-list">
        <button v-for="org in adderOrgs" :key="org.id" type="button" class="list-group-item list-group-item-action d-flex align-items-center gap-2" :disabled="!!orgTaken(org.id)" @click="addOrg(org.id)">
          <span class="text-break">{{ org.name }} <span class="text-secondary">#{{ org.id }}</span></span>
          <span v-if="!org.enabled" class="badge bg-secondary-lt">已停用</span>
          <span class="ms-auto text-secondary small text-nowrap">{{ takenText(orgTaken(org.id)) || '添加' }}</span>
        </button>
        <div v-if="!adderOrgs.length" class="list-group-item text-secondary">{{ organizations.length ? '没有匹配的组织。' : '还没有登记组织，先到「组织」页同步。' }}</div>
      </div>
    </div>
    <div>
      <label class="form-label" for="adder-user">用户</label>
      <div v-if="searchReady" class="input-group mb-2">
        <input id="adder-user" v-model="adder.keyword" class="form-control" type="search" maxlength="100" placeholder="用户名或显示名" @keydown.enter.prevent="searchUsers" />
        <button :class="['btn', adder.searching && 'btn-loading']" type="button" :disabled="adder.searching" @click="searchUsers">搜索</button>
      </div>
      <div v-if="adder.found" class="list-group grant-list mb-2">
        <button v-for="user in adder.found" :key="user.id" type="button" class="list-group-item list-group-item-action d-flex align-items-center gap-2" :disabled="!!userTaken(user.id)" @click="addUser({ id: user.id, name: user.name })">
          <span class="text-break">{{ user.name }}<template v-if="user.username && user.username !== user.name"> · {{ user.username }}</template> <span class="text-secondary">#{{ user.id }}</span></span>
          <span class="ms-auto text-secondary small text-nowrap">{{ takenText(userTaken(user.id)) || '添加' }}</span>
        </button>
        <div v-if="!adder.found.length" class="list-group-item text-secondary">没有找到匹配的用户。</div>
      </div>
      <div class="input-group">
        <input v-model="adder.userId" class="form-control" type="number" min="1" step="1" placeholder="或直接填 TokensAPI 用户 ID" aria-label="TokensAPI 用户 ID" @keydown.enter.prevent="addUserById" />
        <button class="btn" type="button" @click="addUserById">按 ID 添加</button>
      </div>
      <div class="form-hint">{{ adderHint }}</div>
    </div>
  </FormDialog>
</template>
