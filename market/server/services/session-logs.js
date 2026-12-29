import { reply } from '../http/response.js'
import { bearer } from '../http/request.js'
import { fingerprint } from '../security/key-fingerprint.js'
import { openKey, sealKey } from '../security/key-vault.js'
import { auditStatements } from './audit.js'
import { cacheFor } from './session-log-cache.js'
import { sessionLogZipStream, MAX_ZIP_ENTRIES } from './session-log-zip.js'
import { sessionLogExports, MAX_EXPORT_SESSIONS } from './session-log-exports.js'
import { invalid } from './plugins.js'
import { accountOrganizations, ORGANIZATION_FILTER_LIMIT } from './users.js'
import { resolveIdentity } from './organizations.js'

// Session logs uploaded by the built-in @tokensapi/dsh-session-log plugin
// (agent-hub/docs/session-log-upload-contract.md). Two bindings carry them:
//   MARKET_SESSION_LOG_STORE — raw batches, one gzip object per accepted batch (see
//                              runtime/session-log-storage.mjs for the contract);
//   MARKET_SESSION_LOG_DB    — the index, a SQLite file of its own.
// Only backfill verifies membership. Regular uploads use the account id the client
// reports (unverified) and the Bearer Key. The index keys sessions by the Key's keyed fingerprint
// and keeps the Key itself only sealed with MARKET_KEY_ENCRYPTION_SECRET, so the console can show
// it; without that secret the Key is not kept at all. It is never logged or written to an object.
// The logs are not redacted, so only the platform administrator reads them, and every read is
// written to the activity log.

const MiB = 1024 * 1024
/** Uncompressed JSON per request, as the contract promises the client. */
export const SESSION_LOG_JSON_LIMIT = 8 * MiB
/** Compressed body per request. Incompressible gzip is a little larger than its input. */
export const SESSION_LOG_BODY_LIMIT = SESSION_LOG_JSON_LIMIT + MiB / 2
/** Keep the larger wire allowance exclusive to the two session-log upload paths. */
export function requestBodyLimit(method, url) {
  const path = url?.split('?', 1)[0]
  return method === 'POST' && (path === '/v1/session-logs' || path === '/v1/session-logs/backfill')
    ? SESSION_LOG_BODY_LIMIT : MiB
}
const SESSION_ID = /^[A-Za-z0-9._-]{1,128}$/u
const FINGERPRINT_PREFIX = /^[a-f0-9]{4,64}$/u
/** Bound into the AES-GCM associated data, so a sealed session-log Key opens only as one. */
const SEALED_FOR = 'session-log'
const PAGE_SIZE = 50
/** The page sizes the console offers; anything else is refused rather than silently rounded. */
export const PAGE_SIZES = [10, 20, 50, 100]
/** Sessions one batch delete may name. */
const BATCH_LIMIT = 100
const NOTE_LIMIT = 2000
const TAG_LIMIT = 10
const TAG = /^[^\s,，][^,，\u0000-\u001f]{0,31}$/u
const DEFAULT_RATE = 120
const DAY = 24 * 60 * 60 * 1000

const configured = env => Boolean(env.MARKET_SESSION_LOG_DB && env.MARKET_SESSION_LOG_STORE && env.MARKET_HMAC_SECRET)
const clip = (value, max = 200) => (typeof value === 'string' && value.length ? value.slice(0, max) : null)
const count = value => (Number.isSafeInteger(value) && value > 0 ? value : 0)
const sizedError = (message, status) => Object.assign(new Error(message), { status })

async function readLimited(stream, limit) {
  const reader = stream.getReader()
  const chunks = []
  let size = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > limit) {
      await reader.cancel().catch(() => {})
      throw sizedError('too large', 413)
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
  return bytes
}

// Inflating stops at the limit, so a small bomb cannot expand into memory.
async function gunzip(bytes, limit) {
  try {
    return await readLimited(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')), limit)
  } catch (error) {
    if (error.status === 413) throw error
    throw sizedError('invalid gzip', 400)
  }
}
const gzip = async bytes => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer())

// ── Upload ───────────────────────────────────────────────────────────────────

// A fixed one-minute window per Key fingerprint, or per source address for anonymous uploads.
// Held in memory: it only has to blunt a flood, and one process owns the data volume.
const windows = new WeakMap()
function rateWait(env, bucket, now) {
  const configuredLimit = Number(env.MARKET_SESSION_LOG_RATE_PER_MINUTE)
  const limit = Number.isSafeInteger(configuredLimit) && configuredLimit > 0 ? configuredLimit : DEFAULT_RATE
  let buckets = windows.get(env)
  if (!buckets) windows.set(env, (buckets = new Map()))
  const window = Math.floor(now / 60000)
  if (buckets.size > 10000) for (const [name, entry] of buckets) if (entry.window !== window) buckets.delete(name)
  let entry = buckets.get(bucket)
  if (!entry || entry.window !== window) buckets.set(bucket, (entry = { window, count: 0 }))
  entry.count++
  return entry.count > limit ? Math.max(1, Math.ceil(((window + 1) * 60000 - now) / 1000)) : 0
}

function parseBatch(bytes) {
  let batch
  try { batch = JSON.parse(new TextDecoder().decode(bytes)) } catch { throw sizedError('invalid JSON', 400) }
  if (!batch || typeof batch !== 'object' || Array.isArray(batch)) throw sizedError('JSON object required', 400)
  const id = batch.session?.id
  if (typeof id !== 'string' || !SESSION_ID.test(id)) throw sizedError('session.id required', 400)
  const formatVersion = batch.sessionFormatVersion
  if (!Number.isSafeInteger(formatVersion) || formatVersion < 0 || formatVersion > 999999) throw sizedError('sessionFormatVersion required', 400)
  if (!Array.isArray(batch.events) || !batch.events.length) throw sizedError('events required', 400)
  for (const event of batch.events) {
    if (!event || typeof event !== 'object' || !Number.isSafeInteger(event.seq) || event.seq < 0) throw sizedError('event seq required', 400)
  }
  return { batch, id, formatVersion }
}

// What the index keeps of a batch: models used, token totals and the latest title. Event shapes
// follow dsh_session_log; anything unrecognised is simply not summarised.
function summarize(events) {
  const models = new Set()
  const tokens = { input: 0, output: 0, total: 0 }
  let title = null
  for (const { type, data } of events) {
    if (!data || typeof data !== 'object') continue
    const model = type === 'assistant/message' ? data.message?.source?.model
      : ['request/context', 'model/selection', 'compaction/summary'].includes(type) ? data.model : undefined
    if (clip(model)) models.add(clip(model))
    if ((type === 'assistant/message' || type === 'compaction/summary') && data.usage && typeof data.usage === 'object') {
      const input = count(data.usage.inputTokens), output = count(data.usage.outputTokens)
      tokens.input += input
      tokens.output += output
      tokens.total += count(data.usage.totalTokens) || input + output
    }
    if (type === 'session/title' && clip(data.title)) title = clip(data.title, 300)
  }
  return { models, tokens, title }
}

function objectPrefix(id, formatVersion, createdAt, now) {
  const date = new Date(Number.isSafeInteger(createdAt) && createdAt > 0 ? createdAt : now)
  const month = String(date.getUTCMonth() + 1).padStart(2, '0')
  return `session-logs/${date.getUTCFullYear()}/${month}/${id}/${formatVersion}/`
}

// One upload per session at a time in this process, so the duplicate check, the object write and
// the index update of two overlapping retries cannot interleave.
const sessionQueues = new Map()
async function serialized(name, task) {
  const previous = sessionQueues.get(name) ?? Promise.resolve()
  const current = previous.catch(() => {}).then(task)
  sessionQueues.set(name, current)
  try { return await current } finally { if (sessionQueues.get(name) === current) sessionQueues.delete(name) }
}

async function store(env, { batch, id, formatVersion }, { keyFingerprint, sealedKey }, now) {
  const db = env.MARKET_SESSION_LOG_DB
  const unique = new Map()
  for (const event of batch.events) if (!unique.has(event.seq)) unique.set(event.seq, event)
  const seqs = [...unique.keys()].sort((first, second) => first - second)
  const existing = await db.prepare('SELECT object_prefix,models FROM session_log_sessions WHERE session_id=? AND format_version=?')
    .bind(id, formatVersion).first()
  const { results } = await db.prepare('SELECT seq FROM session_log_events WHERE session_id=? AND format_version=? AND seq BETWEEN ? AND ?')
    .bind(id, formatVersion, seqs[0], seqs.at(-1)).all()
  const known = new Set(results.map(row => row.seq))
  const fresh = seqs.filter(seq => !known.has(seq)).map(seq => unique.get(seq))
  // A batch that only repeats stored events is accepted without writing anything.
  if (!fresh.length) return { stored: 0, duplicates: batch.events.length }

  const session = batch.session
  const prefix = existing?.object_prefix ?? objectPrefix(id, formatVersion, session.createdAt, now)
  const key = `${prefix}${fresh[0].seq - 1}-${fresh.at(-1).seq}.json.gz`
  const object = await gzip(new TextEncoder().encode(JSON.stringify({
    version: batch.version, sessionFormatVersion: formatVersion, session,
    afterSeq: batch.afterSeq, throughSeq: batch.throughSeq, receivedAt: now,
    client: batch.client, account: batch.account, events: fresh,
  })))
  await env.MARKET_SESSION_LOG_STORE.put(key, object)
  // put() replaces an object of the same name (a session deleted and uploaded again): the console
  // must not answer from the copy it read before.
  forgetObjects(env, key)

  const summary = summarize(fresh)
  let models = []
  try { models = JSON.parse(existing?.models ?? '[]') } catch {}
  models = [...new Set([...models, ...summary.models])].slice(0, 50)
  const accountId = typeof batch.account?.id === 'number' ? String(batch.account.id) : clip(batch.account?.id, 128)
  await db.batch([
    db.prepare(`INSERT INTO session_log_sessions(session_id,format_version,object_prefix,key_fingerprint,account_id,client_product,
        client_version,client_platform,cwd,parent_session,origin,title,created_at,first_received_at,last_received_at,stored_bytes,models,
        input_tokens,output_tokens,total_tokens) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(session_id,format_version) DO UPDATE SET
        key_fingerprint=COALESCE(excluded.key_fingerprint,key_fingerprint), account_id=COALESCE(excluded.account_id,account_id),
        client_product=COALESCE(excluded.client_product,client_product), client_version=COALESCE(excluded.client_version,client_version),
        client_platform=COALESCE(excluded.client_platform,client_platform), cwd=COALESCE(excluded.cwd,cwd),
        parent_session=COALESCE(excluded.parent_session,parent_session), origin=COALESCE(excluded.origin,origin),
        title=COALESCE(excluded.title,title), created_at=COALESCE(created_at,excluded.created_at),
        last_received_at=excluded.last_received_at, stored_bytes=stored_bytes+excluded.stored_bytes, models=excluded.models,
        input_tokens=input_tokens+excluded.input_tokens, output_tokens=output_tokens+excluded.output_tokens,
        total_tokens=total_tokens+excluded.total_tokens`)
      .bind(id, formatVersion, prefix, keyFingerprint, accountId, clip(batch.client?.product, 80), clip(batch.client?.version, 80),
        clip(batch.client?.platform, 40), clip(session.cwd, 1000), clip(session.parentSession, 128), clip(session.origin, 200),
        summary.title, Number.isSafeInteger(session.createdAt) ? session.createdAt : null, now, now, object.byteLength,
        JSON.stringify(models), summary.tokens.input, summary.tokens.output, summary.tokens.total),
    // Every Key the session was uploaded with. The newest seal wins, so a rotated encryption
    // secret is healed by the next upload.
    ...(keyFingerprint ? [db.prepare(`INSERT INTO session_log_keys(session_id,format_version,key_fingerprint,encrypted_key,first_used_at,last_used_at)
        VALUES(?,?,?,?,?,?) ON CONFLICT(session_id,format_version,key_fingerprint) DO UPDATE SET
        encrypted_key=COALESCE(excluded.encrypted_key,encrypted_key), last_used_at=excluded.last_used_at`)
      .bind(id, formatVersion, keyFingerprint, sealedKey, now, now)] : []),
    ...fresh.map(event => db.prepare('INSERT OR IGNORE INTO session_log_events(session_id,format_version,seq,object_key,time,type,turn) VALUES(?,?,?,?,?,?,?)')
      .bind(id, formatVersion, event.seq, key, Number.isSafeInteger(event.time) ? event.time : null,
        typeof event.type === 'string' ? event.type.slice(0, 128) : '', Number.isSafeInteger(event.data?.turn) ? event.data.turn : null)),
    // Gaps are kept, not refused: max_seq + 1 - event_count is how many events never arrived.
    db.prepare(`UPDATE session_log_sessions SET
        event_count=(SELECT COUNT(*) FROM session_log_events WHERE session_id=?1 AND format_version=?2),
        max_seq=(SELECT COALESCE(MAX(seq),-1) FROM session_log_events WHERE session_id=?1 AND format_version=?2)
      WHERE session_id=?1 AND format_version=?2`).bind(id, formatVersion),
  ])
  // The session may have gained a Key or a later use of one; the detail pages work it out again.
  forgetSessionContext(env, id, formatVersion)
  return { stored: fresh.length, duplicates: batch.events.length - fresh.length }
}

// 旧水位没有账号。仅允许原 Key 对应的组织成员续传自己的旧会话，不向客户端提供日志正文。
// 每次写入都在正常上传共用的串行队列中重新核对，避免覆盖新进度或重新创建已删日志。
const BACKFILL_PAGE = 50
async function backfillRows(env, owner, id) {
  const exact = id !== undefined
  const { results } = await env.MARKET_SESSION_LOG_DB.prepare(`
    SELECT s.session_id AS id, s.created_at AS createdAt, s.max_seq AS maxSeq,
      s.client_version AS version, t.seq AS startSeq, t.time AS startTime
    FROM session_log_sessions s JOIN session_log_events t
      ON t.session_id=s.session_id AND t.format_version=s.format_version
      AND t.seq=(SELECT MAX(seq) FROM session_log_events WHERE session_id=s.session_id
        AND format_version=s.format_version AND type IN ('turn/start','turn/end'))
    WHERE t.type='turn/start' AND s.format_version=4 AND s.event_count=s.max_seq+1
      AND s.account_id=? AND s.key_fingerprint=? AND s.client_version LIKE '0.7.%'
      AND s.created_at IS NOT NULL AND t.time IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM session_log_keys k WHERE k.session_id=s.session_id
        AND k.format_version=s.format_version AND k.key_fingerprint<>s.key_fingerprint)
      AND s.session_id ${exact ? '=' : '>'} ? ORDER BY s.session_id LIMIT ?`)
    .bind(owner.account, owner.fp, id ?? owner.after, exact ? 1 : BACKFILL_PAGE + 1).all()
  return results
}

export async function sessionLogBackfill(request, env) {
  if (!['GET', 'POST'].includes(request.method)) return reply({ error: 'method not allowed' }, 405)
  const key = bearer(request)
  const account = request.headers.get('x-tcw-account')
  if (!key || !/^[1-9]\d{0,18}$/u.test(account ?? '')) return reply({ error: 'unauthorized' }, 401)
  if (!configured(env)) return reply({ error: 'unavailable' }, 503)
  try {
    const fp = await fingerprint(key, env.MARKET_HMAC_SECRET)
    const wait = rateWait(env, 'backfill:' + fp, Date.now())
    if (wait) return reply({ error: 'too many requests' }, 429, { 'retry-after': String(wait) })
    const identity = await resolveIdentity(key, env)
    if (!identity.organization || !identity.user || String(identity.user.id) !== account) return reply({ error: 'forbidden' }, 403)
    const after = new URL(request.url).searchParams.get('after') || ''
    if (after && !SESSION_ID.test(after)) return reply({ error: 'invalid cursor' }, 400)
    const owner = { account, fp, after }
    if (request.method === 'POST') return sessionLogUpload(request, env, owner)
    const rows = await backfillRows(env, owner)
    const items = rows.slice(0, BACKFILL_PAGE).map(({ id, createdAt, maxSeq, startSeq, startTime }) =>
      ({ id, createdAt, maxSeq, startSeq, startTime }))
    return reply({ account, items, next: rows.length > BACKFILL_PAGE ? items.at(-1).id : null })
  } catch {
    return reply({ error: 'unavailable' }, 503)
  }
}

async function appendBackfill(env, owner, parsed, credentials, now) {
  const { id, formatVersion, batch } = parsed
  const [row] = await backfillRows(env, owner, id)
  if (!row || formatVersion !== 4 || batch.account?.id !== owner.account ||
    batch.session.createdAt !== row.createdAt || batch.afterSeq !== row.maxSeq ||
    batch.throughSeq !== row.maxSeq + batch.events.length ||
    batch.events.some((event, i) => event.seq !== row.maxSeq + 1 + i ||
      event.type === 'turn/start' || event.type === 'step/start' ||
      (event.type === 'turn/end' && (event.seq !== batch.throughSeq || event.data?.reason?.kind !== 'completed')))) {
    throw sizedError('stale or invalid backfill', 409)
  }
  // 保留原始版本号，分批传输被打断后仍能找到同一未结束回合。
  batch.client = { ...batch.client, version: row.version }
  return store(env, parsed, credentials, now)
}

/** POST /v1/session-logs. Regular uploads without a Key remain anonymous. */
export async function sessionLogUpload(request, env, owner = null) {
  if (request.method !== 'POST') return reply({ error: 'method not allowed' }, 405, { allow: 'POST' })
  if (!configured(env)) return reply({ error: '会话日志未配置' }, 503)
  try {
    const now = Date.now()
    const key = bearer(request)
    const keyFingerprint = key ? await fingerprint(key, env.MARKET_HMAC_SECRET) : null
    const wait = rateWait(env, keyFingerprint ? 'key:' + keyFingerprint : 'ip:' + (request.headers.get('cf-connecting-ip') || 'unknown'), now)
    if (wait) return reply({ error: 'too many requests' }, 429, { 'retry-after': String(wait) })
    const declared = Number(request.headers.get('content-length'))
    if (declared > SESSION_LOG_BODY_LIMIT) return reply({ error: 'too large' }, 413)
    if (!request.body) throw sizedError('body required', 400)
    let bytes = await readLimited(request.body, SESSION_LOG_BODY_LIMIT)
    const encoding = (request.headers.get('content-encoding') ?? '').trim().toLowerCase()
    if (encoding === 'gzip') bytes = await gunzip(bytes, SESSION_LOG_JSON_LIMIT)
    else if (encoding && encoding !== 'identity') return reply({ error: 'unsupported content encoding' }, 415)
    else if (bytes.byteLength > SESSION_LOG_JSON_LIMIT) throw sizedError('too large', 413)
    const parsed = parseBatch(bytes)
    // No encryption secret, no Key: it is never stored in the clear.
    const sealedKey = key && env.MARKET_KEY_ENCRYPTION_SECRET ? await sealKey(key, SEALED_FOR, keyFingerprint, env) : null
    const credentials = { keyFingerprint, sealedKey }
    const result = await serialized(`${parsed.id}\0${parsed.formatVersion}`, () => owner
      ? appendBackfill(env, owner, parsed, credentials, now)
      : store(env, parsed, credentials, now))
    return reply({ ok: true, ...result })
  } catch (error) {
    if ([400, 409, 413].includes(error?.status)) return reply({ error: error.message }, error.status)
    // Only the error class is logged: a message could quote the body, and the body is not redacted.
    console.error('session-log upload failed:', error?.code ?? error?.name ?? 'Error')
    return reply({ error: '会话日志暂时不可用' }, 503)
  }
}

// ── Console ──────────────────────────────────────────────────────────────────

const ready = env => { if (!configured(env)) throw invalid('会话日志存储未配置', 503) }
const target = (id, formatVersion) => `${id}:${formatVersion}`
/** Whether Keys are kept (sealed) and can be shown; false means only fingerprints are known. */
const keyDisplayReady = env => Boolean(env.MARKET_KEY_ENCRYPTION_SECRET)
const parsedList = text => { try { const value = JSON.parse(text); return Array.isArray(value) ? value : [] } catch { return [] } }
function sessionView(row, keys) {
  const models = parsedList(row.models)
  return {
    id: row.session_id, formatVersion: row.format_version,
    key: keys.text.get(row.key_fingerprint) ?? null, keyFingerprint: row.key_fingerprint,
    keyLabel: keys.labels.get(row.key_fingerprint) ?? null, accountId: row.account_id,
    client: { product: row.client_product, version: row.client_version, platform: row.client_platform },
    cwd: row.cwd, parentSession: row.parent_session, origin: row.origin, title: row.title,
    createdAt: row.created_at, firstReceivedAt: row.first_received_at, lastReceivedAt: row.last_received_at,
    eventCount: row.event_count, maxSeq: row.max_seq, missingEvents: Math.max(0, row.max_seq + 1 - row.event_count),
    storedBytes: row.stored_bytes, models,
    tokens: { input: row.input_tokens, output: row.output_tokens, total: row.total_tokens },
    note: row.note ?? null, tags: parsedList(row.tags), annotatedAt: row.annotated_at ?? null,
  }
}
const marks = values => values.map(() => '?').join(',')
// The Keys behind some fingerprints, opened from the newest seal of each (every seal of one
// fingerprint holds the same Key). Without the encryption secret nothing can be opened.
async function openKeys(env, fingerprints) {
  const text = new Map()
  if (!env.MARKET_KEY_ENCRYPTION_SECRET) return text
  const { results } = await env.MARKET_SESSION_LOG_DB.prepare(`SELECT key_fingerprint,encrypted_key,MAX(last_used_at) FROM session_log_keys
    WHERE encrypted_key IS NOT NULL${fingerprints ? ` AND key_fingerprint IN (${marks(fingerprints)})` : ''} GROUP BY key_fingerprint`)
    .bind(...(fingerprints ?? [])).all()
  for (const row of results) {
    try { text.set(row.key_fingerprint, await openKey(row.encrypted_key, SEALED_FOR, row.key_fingerprint, env)) } catch {}
  }
  return text
}
// Each Key as text where it was sealed, and its note where the Key directory knows it.
async function describeKeys(env, fingerprints) {
  const unique = [...new Set(fingerprints.filter(Boolean))]
  if (!unique.length) return { text: new Map(), labels: new Map() }
  const labels = new Map()
  if (env.MARKET_DB) {
    const { results } = await env.MARKET_DB.prepare(`SELECT fingerprint,label FROM market_keys WHERE fingerprint IN (${marks(unique)})`).bind(...unique).all()
    for (const row of results) labels.set(row.fingerprint, row.label || null)
  }
  return { text: await openKeys(env, unique), labels }
}
// The fingerprints a Key filter names: the whole Key, the beginning of a Key that was sealed, or
// (as before the Keys were kept) the beginning of a fingerprint.
async function keysMatching(env, value) {
  const found = new Set([await fingerprint(value, env.MARKET_HMAC_SECRET)])
  for (const [print, key] of await openKeys(env)) if (key.startsWith(value)) found.add(print)
  if (FINGERPRINT_PREFIX.test(value)) {
    const { results } = await env.MARKET_SESSION_LOG_DB.prepare("SELECT DISTINCT key_fingerprint FROM session_log_keys WHERE key_fingerprint LIKE ? || '%'")
      .bind(value).all()
    for (const row of results) found.add(row.key_fingerprint)
  }
  return [...found]
}
function timestamp(value, name) {
  if (value === null || value === undefined || value === '') return null
  const number = Number(value)
  if (!Number.isSafeInteger(number) || number < 0) throw invalid(`${name} 应为毫秒时间戳`)
  return number
}
const sessionTime = 'COALESCE(created_at,first_received_at)'

// `organization=<id>` or `organization=none`: the organization each reported account belongs to
// now, as the console's column shows it -- not where it was when the log was uploaded. Every
// distinct numeric account in the index is resolved through TokensAPI (cached five minutes, four at
// a time) and the filter becomes account_id IN (the matching accounts). Anonymous sessions, accounts
// that are not user numbers and users TokensAPI does not know match neither an organization nor
// "none". Beyond ORGANIZATION_FILTER_LIMIT accounts the filter is refused (409) rather than
// sending that many upstream calls at once; TokensAPI failing is a 503, never a partial answer.
const ACCOUNT_NUMBER = /^[1-9][0-9]{0,15}$/u
async function organizationFilter(env, value, where, values) {
  if (!value) return
  const wanted = value === 'none' ? null : ACCOUNT_NUMBER.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : 0
  if (wanted === 0) throw invalid('筛选条件 organization 无效')
  const { results } = await env.MARKET_SESSION_LOG_DB.prepare('SELECT DISTINCT account_id FROM session_log_sessions WHERE account_id IS NOT NULL').all()
  const accounts = results.map(row => row.account_id).filter(id => ACCOUNT_NUMBER.test(id) && Number.isSafeInteger(Number(id))).map(Number)
  if (accounts.length > ORGANIZATION_FILTER_LIMIT)
    throw invalid(`上报账号超过 ${ORGANIZATION_FILTER_LIMIT} 个（当前 ${accounts.length} 个），暂不支持按组织筛选，请改用账号筛选`, 409)
  const owners = await accountOrganizations(env, accounts)
  const matched = accounts.filter(id => owners.get(id) === wanted).map(String)
  if (!matched.length) { where.push('0'); return }
  where.push(`account_id IN (${marks(matched)})`)
  values.push(...matched)
}

async function sessionLogFilter(env, params) {
  const where = [], values = []
  const filter = (name, sql, check = value => value.length <= 200) => {
    const value = params.get(name)?.trim()
    if (!value) return
    if (!check(value)) throw invalid(`筛选条件 ${name} 无效`)
    where.push(sql)
    values.push(value)
  }
  filter('account', 'account_id=?')
  // Any Key the session used, not only its latest one.
  const key = params.get('key')?.trim()
  if (key) {
    if (key.length > 300) throw invalid('筛选条件 key 无效')
    const prints = await keysMatching(env, key)
    where.push(`EXISTS (SELECT 1 FROM session_log_keys k WHERE k.session_id=session_log_sessions.session_id
      AND k.format_version=session_log_sessions.format_version AND k.key_fingerprint IN (${marks(prints)}))`)
    values.push(...prints)
  }
  filter('clientVersion', 'client_version=?')
  filter('model', 'EXISTS (SELECT 1 FROM json_each(models) WHERE value=?)')
  filter('session', 'session_id=?', value => SESSION_ID.test(value))
  const from = timestamp(params.get('from'), 'from'), to = timestamp(params.get('to'), 'to')
  if (from !== null && to !== null && from >= to) throw invalid('开始时间必须早于结束时间')
  if (from !== null) { where.push(`${sessionTime}>=?`); values.push(from) }
  if (to !== null) { where.push(`${sessionTime}<?`); values.push(to) }
  filter('tag', 'EXISTS (SELECT 1 FROM json_each(tags) WHERE value=?)', value => value.length <= 32)
  if (params.get('anonymous') === 'true') where.push('key_fingerprint IS NULL')
  await organizationFilter(env, params.get('organization')?.trim(), where, values)
  return { clause: where.length ? ' WHERE ' + where.join(' AND ') : '', values }
}

const sessionOrder = ' ORDER BY last_received_at DESC,session_id,format_version'

export async function listSessionLogs(env, url) {
  ready(env)
  const requested = Number(url.searchParams.get('page') || '1')
  if (!Number.isSafeInteger(requested) || requested < 1 || requested > 100000) throw invalid('页码无效')
  const pageSize = Number(url.searchParams.get('pageSize') || PAGE_SIZE)
  if (!PAGE_SIZES.includes(pageSize)) throw invalid(`每页条数应为 ${PAGE_SIZES.join('、')} 之一`)
  const { clause, values } = await sessionLogFilter(env, url.searchParams)
  const db = env.MARKET_SESSION_LOG_DB
  // The size is what the index recorded per session -- gzip bytes actually written -- summed in the
  // same query as the count, so no object store is touched.
  const { total, storedBytes } = await db.prepare('SELECT COUNT(*) AS total,COALESCE(SUM(stored_bytes),0) AS storedBytes FROM session_log_sessions' + clause)
    .bind(...values).first()
  // A page past the end (the last rows of the last page were just deleted, or a stale link) is
  // answered with the last page, so the console never shows "page 4 of 3" with nothing on it.
  const page = Math.min(requested, Math.max(1, Math.ceil(total / pageSize)))
  // format_version breaks the last tie, so a page boundary never repeats or skips a row.
  const { results } = await db.prepare(`SELECT * FROM session_log_sessions${clause}${sessionOrder} LIMIT ? OFFSET ?`)
    .bind(...values, pageSize, (page - 1) * pageSize).all()
  const keys = await describeKeys(env, results.map(row => row.key_fingerprint))
  return { items: results.map(row => sessionView(row, keys)), total, storedBytes, page, pageSize, keyDisplayReady: keyDisplayReady(env) }
}

function address(id, version) {
  const formatVersion = /^[0-9]{1,6}$/u.test(version ?? '') ? Number(version) : -1
  if (!SESSION_ID.test(id ?? '') || formatVersion < 0) throw invalid('会话无效')
  return { id, formatVersion }
}
async function sessionRow(env, id, formatVersion) {
  const row = await env.MARKET_SESSION_LOG_DB.prepare('SELECT * FROM session_log_sessions WHERE session_id=? AND format_version=?')
    .bind(id, formatVersion).first()
  if (!row) throw invalid('会话不存在', 404)
  return row
}

// Parsed batches the console read recently, so paging through a session inflates and parses each
// batch object once instead of once per page. Bounded by the inflated JSON size of what is kept
// (OBJECT_CACHE_BYTES; parsed objects take roughly two to three times that in the heap), dropped
// after OBJECT_CACHE_IDLE without a read, and told about every put and delete the service makes.
// One cache per object store, so separate stores (tests, a reconfigured binding) never share one.
const OBJECT_CACHE_BYTES = 32 * MiB
const OBJECT_CACHE_IDLE = 5 * 60 * 1000
const objectCaches = new WeakMap()
const objectCache = env => cacheFor(objectCaches, env.MARKET_SESSION_LOG_STORE, { maxBytes: OBJECT_CACHE_BYTES, idleMs: OBJECT_CACHE_IDLE })
function forgetObjects(env, keyOrPrefix, { prefix = false } = {}) {
  const cache = objectCaches.get(env.MARKET_SESSION_LOG_STORE)
  if (cache) prefix ? cache.forgetPrefix(keyOrPrefix) : cache.forget(keyOrPrefix)
}

// One stored batch as { events: Map(seq -> event), header }; null when the object is gone or
// unreadable (a missing object is not cached, so it is looked for again next time). Only the
// detail pages pass `cached`; the whole-session download always reads storage, so it stays the
// authoritative copy and never flushes the session being paged through.
async function readObject(env, key, { cached: useCache = false } = {}) {
  const cache = objectCache(env)
  const cached = useCache ? cache.get(key) : undefined
  if (cached) return cached
  const ticket = useCache ? cache.reading(key) : null
  try {
    const bytes = await env.MARKET_SESSION_LOG_STORE.get(key)
    if (!bytes) return null
    let object, size
    try {
      const json = await gunzip(bytes, 64 * MiB)
      size = json.byteLength
      object = JSON.parse(new TextDecoder().decode(json))
    } catch { return null }
    const parsed = {
      events: new Map((Array.isArray(object?.events) ? object.events : []).map(event => [event.seq, event])),
      header: object && typeof object === 'object' ? { version: object.version, sessionFormatVersion: object.sessionFormatVersion,
        session: object.session, client: object.client, account: object.account } : null,
    }
    // This object was forgotten while the read ran (a delete or a re-upload of it): answer this
    // request with what was read, but do not keep it.
    if (ticket?.fresh) cache.set(key, parsed, size)
    return parsed
  } finally {
    ticket?.done()
  }
}
// The index says which object holds each seq; an overlapping batch never stored a copy twice, so
// taking each seq from its indexed object is the merge. Returns the events in seq order and the
// header (version, session, client, account) of the object that holds the newest seq.
async function readEvents(env, rows, headerKey, options) {
  const objects = new Map()
  for (const key of new Set([...rows.map(item => item.object_key), ...(headerKey ? [headerKey] : [])]))
    objects.set(key, await readObject(env, key, options))
  return {
    header: headerKey ? objects.get(headerKey)?.header ?? null : null,
    events: rows.map(item => objects.get(item.object_key)?.events.get(item.seq) ?? { seq: item.seq, time: item.time, type: item.type, unavailable: true }),
  }
}

// What a detail page says about the session's Keys depends on the session, not on the page. The
// first page (which is also the audited one) always works it out afresh and keeps it here; the
// following pages reuse it for SESSION_CONTEXT_IDLE. An upload to the session or its deletion
// drops it. Holds the opened Keys of at most SESSION_CONTEXT_LIMIT sessions -- the same Keys the
// console was just shown.
const SESSION_CONTEXT_IDLE = 5 * 60 * 1000
const SESSION_CONTEXT_LIMIT = 64
const contextCaches = new WeakMap()
const contextCache = env => cacheFor(contextCaches, env.MARKET_SESSION_LOG_DB,
  { maxBytes: Infinity, maxEntries: SESSION_CONTEXT_LIMIT, idleMs: SESSION_CONTEXT_IDLE })
function forgetSessionContext(env, id, formatVersion) {
  contextCaches.get(env.MARKET_SESSION_LOG_DB)?.forget(target(id, formatVersion))
}
async function sessionContext(env, row, fresh) {
  const cache = contextCache(env)
  const name = target(row.session_id, row.format_version)
  const cached = fresh ? undefined : cache.get(name)
  // The latest Key is on the row, which every page reads anew; a context that does not know it
  // is out of date.
  if (cached && cached.fingerprints.has(row.key_fingerprint ?? null)) return cached
  // An upload to (or deletion of) this session while this ran spoils the ticket; others do not.
  const ticket = cache.reading(name)
  try {
    const used = (await env.MARKET_SESSION_LOG_DB.prepare(
      'SELECT key_fingerprint,first_used_at,last_used_at FROM session_log_keys WHERE session_id=? AND format_version=? ORDER BY first_used_at,key_fingerprint',
    ).bind(row.session_id, row.format_version).all()).results
    const keys = await describeKeys(env, [row.key_fingerprint, ...used.map(item => item.key_fingerprint)])
    const context = { used, keys, fingerprints: new Set([row.key_fingerprint ?? null, ...used.map(item => item.key_fingerprint)]) }
    if (ticket.fresh) cache.set(name, context)
    return context
  } finally {
    ticket.done()
  }
}
const newestObject = async (env, id, formatVersion) => (await env.MARKET_SESSION_LOG_DB.prepare(
  'SELECT object_key FROM session_log_events WHERE session_id=? AND format_version=? ORDER BY seq DESC LIMIT 1',
).bind(id, formatVersion).first())?.object_key ?? null

/**
 * One page of a session's events, read from the raw objects and merged by seq. The first page
 * (no `after`) also carries the upload header and is the one that is audited: opening a session
 * is one read, however many pages it then takes to load.
 */
export async function sessionLogDetail(env, segments, url, actor) {
  ready(env)
  const { id, formatVersion } = address(...segments)
  const row = await sessionRow(env, id, formatVersion)
  const after = url.searchParams.has('after') ? Number(url.searchParams.get('after')) : -1
  const limit = url.searchParams.has('limit') ? Number(url.searchParams.get('limit')) : 200
  if (!Number.isSafeInteger(after) || after < -1) throw invalid('after 无效')
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw invalid('limit 应为 1-1000')
  const opening = after === -1
  const { results } = await env.MARKET_SESSION_LOG_DB.prepare(
    'SELECT seq,object_key,time,type FROM session_log_events WHERE session_id=? AND format_version=? AND seq>? ORDER BY seq LIMIT ?',
  ).bind(id, formatVersion, after, limit).all()
  const { header, events } = await readEvents(env, results, opening ? await newestObject(env, id, formatVersion) : null, { cached: true })
  if (opening) await env.MARKET_DB.batch(auditStatements(env, 'session-log.viewed', target(id, formatVersion), {}, actor))
  const { used, keys } = await sessionContext(env, row, opening)
  return {
    session: sessionView(row, keys),
    keys: used.map(item => ({ key: keys.text.get(item.key_fingerprint) ?? null, fingerprint: item.key_fingerprint,
      label: keys.labels.get(item.key_fingerprint) ?? null, firstUsedAt: item.first_used_at, lastUsedAt: item.last_used_at })),
    keyDisplayReady: keyDisplayReady(env),
    ...(opening ? { header } : {}),
    events,
    next: results.length === limit ? results.at(-1).seq : null,
  }
}

/**
 * The whole session as one download: `{ version, sessionFormatVersion, session, client, account,
 * events }` in the upload format, events merged and de-duplicated by seq, or the events alone as
 * JSON Lines. The header is the newest upload's, the same one the detail's first page carries, so
 * the console's raw view and this file are the same text. Every download is audited.
 */
export async function sessionLogRaw(env, segments, url, actor) {
  ready(env)
  const { id, formatVersion } = address(...segments)
  const format = url.searchParams.get('format') ?? 'json'
  if (!['json', 'jsonl'].includes(format)) throw invalid('format 应为 json 或 jsonl')
  await sessionRow(env, id, formatVersion)
  const { results } = await env.MARKET_SESSION_LOG_DB.prepare(
    'SELECT seq,object_key,time,type FROM session_log_events WHERE session_id=? AND format_version=? ORDER BY seq',
  ).bind(id, formatVersion).all()
  const { header, events } = await readEvents(env, results, results.at(-1)?.object_key ?? null)
  await env.MARKET_DB.batch(auditStatements(env, 'session-log.downloaded', target(id, formatVersion), { format }, actor))
  const text = format === 'json'
    ? JSON.stringify({ ...(header ?? { version: null, sessionFormatVersion: formatVersion, session: { id } }), events }, null, 2) + '\n'
    : events.map(event => JSON.stringify(event) + '\n').join('')
  return new Response(text, {
    headers: {
      'content-type': format === 'json' ? 'application/json; charset=utf-8' : 'application/x-ndjson; charset=utf-8',
      // The session id is [A-Za-z0-9._-] only, so it is safe in the header as it is.
      'content-disposition': `attachment; filename="${id}.${format}"`,
      'cache-control': 'no-store',
      'vary': 'Authorization, Cookie',
    },
  })
}

const exportFields = new Set(['account', 'session', 'key', 'organization', 'model', 'clientVersion', 'tag', 'from', 'to', 'anonymous'])

/** 与单条下载相同的 JSON，事件分页读取，每次只持有一个解压批次及一页索引。 */
async function* sessionJsonChunks(env, id, formatVersion, maxSeq, actor, expectedEvents) {
  await sessionRow(env, id, formatVersion)
  // 必须先写审计再读/输出原文：下载中断也留下记录，审计失败则不泄出原文。
  try {
    await env.MARKET_DB.batch(auditStatements(env, 'session-log.downloaded', target(id, formatVersion), { format: 'json' }, actor))
  } catch (error) {
    if (expectedEvents !== undefined) error.exportMessage = '操作记录写入失败，导出已停止且未开放下载；请联系管理员后重试。'
    throw error
  }
  let key = (await env.MARKET_SESSION_LOG_DB.prepare(
    'SELECT object_key FROM session_log_events WHERE session_id=? AND format_version=? AND seq<=? ORDER BY seq DESC LIMIT 1',
  ).bind(id, formatVersion, maxSeq).first())?.object_key ?? null
  let object = key ? await readObject(env, key) : null
  if (expectedEvents !== undefined && key && !object) throw Object.assign(new Error('export source unavailable'), { exportMessage: '部分原文缺失或损坏，未生成下载文件；请联系管理员核对日志存储。' })
  const header = object?.header ?? { version: null, sessionFormatVersion: formatVersion, session: { id } }
  const prefix = JSON.stringify({ ...header, events: [] }, null, 2)
  yield prefix.slice(0, -4) // replace the final [] and closing } with streamed events
  yield '['
  let after = -1, first = true, seen = 0
  while (true) {
    const { results } = await env.MARKET_SESSION_LOG_DB.prepare(
      'SELECT seq,object_key,time,type FROM session_log_events WHERE session_id=? AND format_version=? AND seq>? AND seq<=? ORDER BY seq LIMIT 200',
    ).bind(id, formatVersion, after, maxSeq).all()
    if (!results.length) break
    for (const row of results) {
      if (row.object_key !== key) {
        key = row.object_key
        object = await readObject(env, key)
      }
      const event = object?.events.get(row.seq) ?? { seq: row.seq, time: row.time, type: row.type, unavailable: true }
      if (expectedEvents !== undefined && event.unavailable) throw Object.assign(new Error('export source unavailable'), { exportMessage: '部分原文缺失或损坏，未生成下载文件；请联系管理员核对日志存储。' })
      yield (first ? '\n' : ',\n') + JSON.stringify(event, null, 2).split('\n').map(line => '    ' + line).join('\n')
      first = false
      after = row.seq
      seen++
    }
  }
  if (expectedEvents !== undefined && seen !== expectedEvents) throw Object.assign(new Error('export event count changed'), { exportMessage: '生成期间会话内容发生变化，未开放下载；请刷新列表后重新生成。' })
  yield (first ? '' : '\n  ') + ']\n}\n'
}

export async function exportSessionLogs(env, data, actor, owner) {
  ready(env)
  const { filters, expectedCount } = data ?? {}
  if (!filters || typeof filters !== 'object' || Array.isArray(filters)
    || !Number.isSafeInteger(expectedCount) || expectedCount < 1
    || Object.keys(data).some(name => !['filters', 'expectedCount', 'prepare'].includes(name))
    || (data.prepare !== undefined && typeof data.prepare !== 'boolean'))
    throw invalid('请提供筛选条件和会话数量')
  for (const [name, value] of Object.entries(filters)) {
    if (!exportFields.has(name) || typeof value !== 'string' || !value.trim()
      || (name === 'anonymous' && !['true', 'false'].includes(value))
      || (['from', 'to'].includes(name) && !/^\d+$/u.test(value)))
      throw invalid('导出筛选条件无效')
  }
  const { clause, values } = await sessionLogFilter(env, new URLSearchParams(filters))
  // Freeze the matching addresses before streaming. Paging a live list can skip or duplicate sessions.
  const { results } = await env.MARKET_SESSION_LOG_DB.prepare(
    `SELECT session_id,format_version,max_seq,event_count FROM session_log_sessions${clause}${sessionOrder} LIMIT ?`,
  ).bind(...values, MAX_EXPORT_SESSIONS + 1).all()
  if (results.length > MAX_EXPORT_SESSIONS) throw invalid('一次导出最多 100000 个会话，请分次筛选导出', 413)
  if (!results.length) throw invalid('没有符合筛选条件的会话，请刷新列表', 409)
  if (results.length !== expectedCount) throw invalid('匹配的会话数量已变化，请刷新列表后重试', 409)
  if (data.prepare) return reply(await sessionLogExports(env).start(results, row => sessionJsonChunks(
    env, row.session_id, row.format_version, row.max_seq, actor, row.event_count,
  ), { owner, filterKey: await fingerprint('session-log-export-filter\0' + JSON.stringify(Object.entries(filters).sort(([a], [b]) => a.localeCompare(b))), env.MARKET_HMAC_SECRET),
    scope: Object.fromEntries(Object.entries(filters).map(([name, value]) => [name,
    name === 'key' ? (value.length > 12 ? value.slice(0, 6) + '…' + value.slice(-4) : '（已隐藏 Key）') : value])) }), 202)
  if (results.length > MAX_ZIP_ENTRIES) throw invalid('大范围导出请使用 prepare=true 生成独立分卷', 409)

  async function* files() {
    for (const [index, row] of results.entries()) {
      const { id, formatVersion } = address(row.session_id, row.format_version)
      const name = `${String(index + 1).padStart(5, '0')}-${id}-v${formatVersion}.json`
      yield { name, chunks: sessionJsonChunks(env, id, formatVersion, row.max_seq, actor) }
    }
  }
  return new Response(sessionLogZipStream(files()), {
    headers: {
      'content-type': 'application/zip',
      'content-disposition': 'attachment; filename="session-logs.zip"',
      'cache-control': 'no-store',
      'vary': 'Authorization, Cookie',
    },
  })
}

/** 已生成的临时 ZIP：所有操作仍在平台管理员路由内，每次下载均逐会话审计。 */
export async function sessionLogExport(env, id, part, request, actor, owner) {
  ready(env)
  const manager = sessionLogExports(env)
  if (!id) return { items: await manager.list(owner) }
  if (request.method === 'DELETE') { await manager.remove(id, owner); return { ok: true } }
  if (!part) return manager.view(manager.get(id, owner))
  return manager.download(id, part, request, async rows => {
    // 会话数不再决定分卷，审计按 100 项分批，全部成功后才开放响应正文。
    for (let offset = 0; offset < rows.length; offset += 100) {
      const statements = rows.slice(offset, offset + 100).map(row => auditStatements(env, 'session-log.downloaded', target(row.session_id, row.format_version), { format: 'json' }, actor))
      // 同一事务内只做一次既有的 5000 条保留清理，避免每条审计都扫描历史。
      await env.MARKET_DB.batch([...statements.map(group => group[0]), statements[0][1]])
      await new Promise(resolve => setImmediate(resolve))
    }
  }, owner)
}

// Objects first: a failure then leaves an index row to retry the deletion from, never an orphan.
async function removeSession(env, row) {
  for (const key of await env.MARKET_SESSION_LOG_STORE.list(row.object_prefix)) await env.MARKET_SESSION_LOG_STORE.delete(key)
  forgetObjects(env, row.object_prefix, { prefix: true })
  await env.MARKET_SESSION_LOG_DB.prepare('DELETE FROM session_log_sessions WHERE session_id=? AND format_version=?')
    .bind(row.session_id, row.format_version).run()
  forgetSessionContext(env, row.session_id, row.format_version)
}

export async function deleteSessionLog(env, segments, actor) {
  ready(env)
  const { id, formatVersion } = address(...segments)
  await removeSession(env, await sessionRow(env, id, formatVersion))
  await env.MARKET_DB.batch(auditStatements(env, 'session-log.deleted', target(id, formatVersion), { count: 1 }, actor))
  return { ok: true, count: 1 }
}

async function removeWhere(env, clause, values) {
  const { results } = await env.MARKET_SESSION_LOG_DB.prepare('SELECT session_id,format_version,object_prefix FROM session_log_sessions WHERE ' + clause)
    .bind(...values).all()
  for (const row of results) await removeSession(env, row)
  return results.length
}

/** Deletes every session whose creation time falls in [from, to). */
export async function deleteSessionLogRange(env, data, actor) {
  ready(env)
  const from = timestamp(data?.from, 'from') ?? 0, to = timestamp(data?.to, 'to')
  if (to === null || to <= from) throw invalid('请提供有效的时间范围（to 必须晚于 from）')
  const removed = await removeWhere(env, `${sessionTime}>=? AND ${sessionTime}<?`, [from, to])
  await env.MARKET_DB.batch(auditStatements(env, 'session-log.deleted', 'range', { count: removed, from, to }, actor))
  return { ok: true, count: removed }
}

/**
 * Deletes the sessions named one by one (the console's ticked rows), at most BATCH_LIMIT per call.
 * Sessions already gone are reported as missing rather than failing the rest; each removed one
 * is recorded under its own name, the same as a single delete.
 */
export async function deleteSessionLogBatch(env, data, actor) {
  ready(env)
  const named = data?.sessions
  if (!Array.isArray(named) || !named.length || named.length > BATCH_LIMIT) throw invalid(`请提供 1-${BATCH_LIMIT} 个要删除的会话`)
  const unique = new Map()
  for (const item of named) {
    const { id, formatVersion } = address(typeof item?.id === 'string' ? item.id : '', String(item?.formatVersion ?? ''))
    unique.set(target(id, formatVersion), { id, formatVersion })
  }
  const removed = []
  for (const [name, { id, formatVersion }] of unique) {
    const row = await env.MARKET_SESSION_LOG_DB.prepare('SELECT session_id,format_version,object_prefix FROM session_log_sessions WHERE session_id=? AND format_version=?')
      .bind(id, formatVersion).first()
    if (!row) continue
    await removeSession(env, row)
    removed.push(name)
  }
  if (removed.length) await env.MARKET_DB.batch(removed.flatMap(name => auditStatements(env, 'session-log.deleted', name, { count: 1 }, actor)))
  return { ok: true, count: removed.length, missing: unique.size - removed.length }
}

/** DELETE /session-logs: `{ sessions }` removes the named sessions, `{ from?, to }` a creation-time range. */
export const deleteSessionLogs = (env, data, actor) => (data && 'sessions' in data
  ? deleteSessionLogBatch(env, data, actor) : deleteSessionLogRange(env, data, actor))

function cleanTags(value) {
  if (!Array.isArray(value)) throw invalid('tags 应为字符串数组')
  const tags = [...new Set(value.map(tag => (typeof tag === 'string' ? tag.trim() : tag)))]
  if (tags.length > TAG_LIMIT) throw invalid(`标签最多 ${TAG_LIMIT} 个`)
  for (const tag of tags) if (typeof tag !== 'string' || !TAG.test(tag)) throw invalid('标签为 1-32 个字符，不含逗号和换行')
  return tags
}

/**
 * The console's own metadata on a session: a note (up to NOTE_LIMIT characters; empty clears it)
 * and tags. Either may be given alone. The uploaded log is not touched. The activity log keeps the
 * tags and whether there is a note, never the note's text.
 */
export async function annotateSessionLog(env, segments, data, actor) {
  ready(env)
  const { id, formatVersion } = address(...segments)
  if (!data || typeof data !== 'object' || (!('note' in data) && !('tags' in data))) throw invalid('请提供 note 或 tags')
  const row = await sessionRow(env, id, formatVersion)
  let note = row.note ?? null
  if ('note' in data) {
    if (data.note !== null && typeof data.note !== 'string') throw invalid('note 应为字符串或 null')
    note = data.note?.trim() || null
    if (note && note.length > NOTE_LIMIT) throw invalid(`备注最多 ${NOTE_LIMIT} 个字符`)
  }
  const tags = 'tags' in data ? cleanTags(data.tags) : parsedList(row.tags)
  const annotatedAt = Date.now()
  await env.MARKET_SESSION_LOG_DB.prepare('UPDATE session_log_sessions SET note=?,tags=?,annotated_at=? WHERE session_id=? AND format_version=?')
    .bind(note, JSON.stringify(tags), annotatedAt, id, formatVersion).run()
  await env.MARKET_DB.batch(auditStatements(env, 'session-log.annotated', target(id, formatVersion), { tags, note: Boolean(note) }, actor))
  return { note, tags, annotatedAt }
}

async function retentionDays(env) {
  const row = await env.MARKET_SESSION_LOG_DB.prepare("SELECT value FROM session_log_settings WHERE name='retentionDays'").first()
  const days = row ? Number(row.value) : null
  return Number.isSafeInteger(days) && days > 0 ? days : null
}

export async function sessionLogSettings(env) {
  ready(env)
  return { retentionDays: await retentionDays(env) }
}

/** retentionDays: null keeps everything (the default); N removes sessions idle for more than N days. */
export async function saveSessionLogSettings(env, data, actor) {
  ready(env)
  const days = data?.retentionDays
  if (days !== null && !(Number.isSafeInteger(days) && days >= 1 && days <= 36500)) throw invalid('保留天数应为 1-36500 的整数，或留空表示永久保留')
  await env.MARKET_SESSION_LOG_DB.prepare(days === null
    ? "DELETE FROM session_log_settings WHERE name='retentionDays'"
    : "INSERT INTO session_log_settings(name,value) VALUES('retentionDays',?) ON CONFLICT(name) DO UPDATE SET value=excluded.value")
    .bind(...(days === null ? [] : [String(days)])).run()
  await env.MARKET_DB.batch(auditStatements(env, 'session-log.settings', 'retention', { retentionDays: days }, actor))
  return { retentionDays: days }
}

/** The retention job: removes sessions last uploaded more than retentionDays ago. Returns how many. */
export async function purgeExpiredSessionLogs(env, now = Date.now()) {
  if (!configured(env)) return 0
  const days = await retentionDays(env)
  if (days === null) return 0
  const removed = await removeWhere(env, 'last_received_at<?', [now - days * DAY])
  if (removed) await env.MARKET_DB.batch(auditStatements(env, 'session-log.purged', 'retention', { count: removed, retentionDays: days },
    { kind: 'root', id: 'retention', organizationId: null }))
  return removed
}

/**
 * The models, or the tags, the indexed sessions carry, for the console's filters: one page of
 * distinct values matching a fragment, the most used first, each with how many sessions carry it.
 * Read from the index only.
 */
export async function sessionLogValues(env, column, { keyword, page, pageSize }) {
  ready(env)
  if (!['models', 'tags'].includes(column)) throw invalid('无效的字段')
  const from = `FROM session_log_sessions s, json_each(s.${column}) v WHERE (?='' OR instr(lower(v.value),lower(?))>0)`
  const db = env.MARKET_SESSION_LOG_DB
  const [{ results }, count] = await Promise.all([
    db.prepare(`SELECT v.value AS value, COUNT(*) AS sessions ${from} GROUP BY v.value ORDER BY sessions DESC, v.value LIMIT ? OFFSET ?`)
      .bind(keyword, keyword, pageSize, (page - 1) * pageSize).all(),
    db.prepare(`SELECT COUNT(DISTINCT v.value) AS total ${from}`).bind(keyword, keyword).first(),
  ])
  return { items: results.map(row => ({ value: String(row.value), sessions: row.sessions })), total: count.total, page, pageSize }
}
