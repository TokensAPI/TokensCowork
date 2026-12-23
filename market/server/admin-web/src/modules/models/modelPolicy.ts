/**
 * The 模型管理 page's data (GET /api/v1/model-policy) and the decisions it makes from it, DOM-free so
 * they are tested directly. The server merges and decides; the page only chooses what to write.
 */
export interface ModelRule {
  id: number
  /** null: a global rule. */
  organizationId: number | null
  pattern: string
  visible: boolean
  note: string
  updatedAt: number
  updatedBy: string
}
export interface PolicyModel {
  id: string
  /** The id without its provider/ prefix, lower-cased: what rules are compared with. */
  name: string
  visible: boolean
  rule: { id: number; pattern: string; organizationId: number | null } | null
  switchable: boolean
  /**
   * Set (embedding, speech, media, …) for a model a conversation cannot use: the model plugin always
   * hides it, before any market rule (the server mirrors the plugin's excludedModelKind).
   */
  pluginHidden: string | null
}
/** What a model always hidden by the plugin says in place of the rule that decided it. */
export const PLUGIN_HIDDEN_TEXT = '不能对话的模型（向量 / 语音 / 生图…），插件始终隐藏'
/** The model table's state filter. */
export type ModelFilter = '' | 'shown' | 'hidden' | 'plugin'
export function filterModels(items: PolicyModel[], keyword: string, state: ModelFilter) {
  const term = keyword.trim().toLowerCase()
  return items.filter((model) => (!term || model.id.toLowerCase().includes(term))
    && (state === '' || (state === 'shown' && model.visible) || (state === 'hidden' && !model.visible) || (state === 'plugin' && !!model.pluginHidden)))
}
/** The Key the model list is read with: where it comes from and its hint; never the Key itself. */
export interface ModelsKey {
  source: 'env' | 'console' | null
  hint: string | null
  updatedAt: number | null
  updatedBy: string | null
  encryptionReady: boolean
}
export interface ModelPreference {
  id: string
  priority: number
  defaultEffort: ReasoningLevel | null
}
export interface ModelPolicy {
  preferences?: { defaultModel: string | null; models: ModelPreference[] }
  inheritsPreferences?: boolean
  organizationId: number | null
  organizationName: string | null
  updatedAt: number
  rules: ModelRule[]
  overrides: ModelRule[]
  /** 思考规则: the global ones, and the organization's own (empty without an organization). */
  reasoningRules: ReasoningRule[]
  reasoningOverrides: ReasoningRule[]
  key: ModelsKey
  models: { available: boolean; message: string | null; items: PolicyModel[] }
}
/** A rule as the page lists it: where it comes from, and whether the organization replaced it. */
export interface ListedRule extends ModelRule {
  scope: 'global' | 'organization'
  /** A global rule the chosen organization has a rule of its own for. */
  replaced: boolean
}

/* ── 思考规则 ─────────────────────────────────────────────────────────── */
/** The four levels the app shows for every model, in its order. */
export const REASONING_LEVELS = [
  { key: 'off', label: 'Off' }, { key: 'low', label: 'Low' }, { key: 'high', label: 'High' }, { key: 'max', label: 'Max' },
] as const
export type ReasoningLevel = (typeof REASONING_LEVELS)[number]['key']
/**
 * What a level may send, as the DeepSeek document's OpenAI format has it: `disabled` sends
 * thinking: {type: "disabled"}, `low` / `high` / `max` send reasoning_effort; null sends nothing.
 */
export const REASONING_EFFORTS = ['disabled', 'low', 'high', 'max'] as const
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number]
export type ReasoningEfforts = Record<ReasoningLevel, ReasoningEffort | null>
export interface ReasoningRule {
  id: number
  organizationId: number | null
  pattern: string
  efforts: ReasoningEfforts
  note: string
  updatedAt: number
  updatedBy: string
}
export interface ListedReasoningRule extends ReasoningRule {
  scope: 'global' | 'organization'
  replaced: boolean
}
/** A new rule starts from what a model no rule matches is sent (the document's default). */
export const DEFAULT_EFFORTS: ReasoningEfforts = { off: 'disabled', low: 'low', high: 'high', max: 'max' }
/** The default, in words, wherever the page explains it. */
export const DEFAULT_EFFORTS_TEXT = 'Off 发 thinking disabled，Low / High / Max 发 reasoning_effort low / high / max（按 DeepSeek 文档）'
/**
 * A select cannot hold null, so 「不发」 travels as this value on screen and as null to the server.
 * The options, in order: 关闭思考 (disabled), low, high, max, then 不发. 关闭思考 turns thinking off,
 * so only Off offers it; Low / High / Max offer low, high, max and 不发 (the server refuses the rest).
 */
export const OMIT = 'omit'
const EFFORT_LABELS: Record<ReasoningEffort, string> = { disabled: '关闭思考', low: 'low', high: 'high', max: 'max' }
export const effortOptions = (level: ReasoningLevel) => [
  ...REASONING_EFFORTS.filter((value) => level === 'off' || value !== 'disabled').map((value) => ({ value, label: EFFORT_LABELS[value] })),
  { value: OMIT, label: '不发' },
]
export const effortChoice = (value: ReasoningEffort | null): string => value ?? OMIT
export const effortValue = (choice: string): ReasoningEffort | null => (choice === OMIT ? null : (choice as ReasoningEffort))
export const effortText = (value: ReasoningEffort | null) => (value === null ? '不发' : EFFORT_LABELS[value])
/** The rule with one level set to the choice made on screen; the server takes all four at once. */
export const withEffort = (efforts: ReasoningEfforts, level: ReasoningLevel, choice: string): ReasoningEfforts => ({ ...efforts, [level]: effortValue(choice) })
export function listedReasoningRules(policy: ModelPolicy): ListedReasoningRule[] {
  return listed(policy.reasoningOverrides, policy.reasoningRules, policy.organizationId)
}

// The organization's own rules first, then the global ones (those it replaced marked).
function listed<T extends { pattern: string }>(own: T[], global: T[], organizationId: number | null) {
  const replaced = new Set(own.map((rule) => rule.pattern))
  return [
    ...own.map((rule) => ({ ...rule, scope: 'organization' as const, replaced: false })),
    ...global.map((rule) => ({ ...rule, scope: 'global' as const, replaced: organizationId !== null && replaced.has(rule.pattern) })),
  ]
}

/** The patterns the market accepts: lower case, digits and . _ -, one trailing * for a prefix, 1-128 long. */
export const PATTERN = /^(?:[a-z0-9._-]{1,128}|[a-z0-9._-]{0,127}\*)$/u
export const isPrefix = (pattern: string) => pattern.endsWith('*')

/**
 * The rules on screen: the global ones alone, or the organization's own first and then the global
 * ones beneath them (those it replaced marked), each group by pattern.
 */
export function listedRules(policy: ModelPolicy): ListedRule[] {
  return listed(policy.overrides, policy.rules, policy.organizationId)
}

/**
 * What one click on a model writes: an exact rule for it in the scope on screen. A rule with that
 * exact name already in this scope is changed; otherwise one is added.
 */
export function switchPlan(policy: ModelPolicy, model: PolicyModel):
  | { method: 'PATCH'; path: string; body: { visible: boolean } }
  | { method: 'POST'; path: string; body: { pattern: string; visible: boolean; organizationId: number | null } } {
  const visible = !model.visible
  const scope = policy.organizationId === null ? policy.rules : policy.overrides
  const exact = scope.find((rule) => rule.pattern === model.name)
  return exact
    ? { method: 'PATCH', path: `/api/v1/model-policy/rules/${exact.id}`, body: { visible } }
    : { method: 'POST', path: '/api/v1/model-policy/rules', body: { pattern: model.name, visible, organizationId: policy.organizationId } }
}

/** Who saved a rule, from its `updatedBy` (root:token, root:tokensapi:5001, tenant:5001, migration). */
export function editorText(updatedBy: string) {
  if (updatedBy === 'migration') return '初始规则'
  if (updatedBy.startsWith('tenant:')) return `组织管理员 · 用户 ${updatedBy.slice('tenant:'.length)}`
  const id = updatedBy.replace(/^root:/u, '')
  if (id.startsWith('tokensapi:')) return `平台管理员 · 用户 ${id.slice('tokensapi:'.length)}`
  return id === 'token' ? '平台管理员 · 口令' : '平台管理员'
}

/** The Key's state in a few words: 未设置, 来自服务器配置 sk-…wxyz, 控制台设置 sk-…abcd. */
export function keyStatus(key: ModelsKey) {
  if (key.source === 'env') return `来自服务器配置 ${key.hint ?? ''}`.trim()
  if (key.source === 'console') return `控制台设置 ${key.hint ?? ''}`.trim()
  return '未设置'
}
