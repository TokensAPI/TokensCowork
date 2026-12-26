import { randomUUID, createHash, createHmac } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { chmod, mkdir, mkdtemp, readdir, lstat, rename, rm, stat, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { deflateZipEntry, sessionLogZipCompressed, zipEntryBytes, ZIP_END_BYTES, MAX_ZIP_BYTES, ZIP32_MAX_ENTRIES } from './session-log-zip.js'
import { invalid } from './plugins.js'

export const MAX_EXPORT_SESSIONS = 100000
export const EXPORT_PART_BYTES = 500 * 1024 ** 2
const managers = new WeakMap()
const ROOT = join(tmpdir(), 'tokenscowork-session-exports')
const TTL = 60 * 60 * 1000
const PREPARATION_TIMEOUT = 6 * 60 * 60 * 1000
const expired = job => job.expiresAt !== null && job.expiresAt <= Date.now()
const activeDirectories = new Set()

/** Cookie 平台管理员在现有身份契约里都叫 session，额外按认证会话隔离任务。 */
export function sessionLogExportOwner(request, env, principal) {
  const session = principal.via === 'session' ? request.headers.get('cookie')?.split(';').map(value => value.trim())
    .find(value => value.startsWith('__Host-market_session=')) ?? '' : ''
  return createHmac('sha256', env.MARKET_HMAC_SECRET).update('session-log-export\0' + JSON.stringify([principal.actor, principal.via, session])).digest('hex')
}

/** 只清理专用目录中已逾期、且不属于本进程在管任务的导出目录。 */
export async function cleanupExpiredSessionLogExports({ root = ROOT, ttl = TTL, now = Date.now() } = {}) {
  const info = await lstat(root).catch(error => { if (error.code !== 'ENOENT') throw error })
  if (!info) return
  if (!info.isDirectory() || (process.getuid && info.uid !== process.getuid())) throw new Error('unsafe export root')
  for (const name of await readdir(root)) {
    if (!/^job-[A-Za-z0-9_-]+$/u.test(name)) continue
    const path = join(root, name)
    if (activeDirectories.has(path)) continue
    const entry = await lstat(path).catch(error => { if (error.code !== 'ENOENT') throw error })
    if (entry?.isDirectory() && entry.mtimeMs < now - ttl) await rm(path, { recursive: true, force: true })
  }
}

export function startSessionLogExportCleanup({ intervalMs = 60000, ...options } = {}) {
  const sweep = () => cleanupExpiredSessionLogExports(options).catch(error => console.error('session export cleanup failed:', error.code ?? error.name))
  void sweep()
  return setInterval(sweep, intervalMs).unref()
}

/** 后台生成完整文件再开放下载：内存只含地址清单、一份原文批次和流缓冲。 */
export class SessionLogExports {
  constructor({ root = ROOT, partBytes = EXPORT_PART_BYTES, maxBytes = 8 * 1024 ** 3, ttl = TTL, preparationTimeout = PREPARATION_TIMEOUT } = {}) {
    Object.assign(this, { root, partBytes, maxBytes, ttl, preparationTimeout })
    this.jobs = new Map()
  }

  view(job) {
    return { id: job.id, scope: job.scope, state: job.state, total: job.rows.length, completed: job.completed, expiresAt: job.expiresAt,
      ...(job.error ? { error: job.error } : {}),
      parts: job.state === 'ready' ? job.parts.map(({ number, filename, bytes, count, sha256, oversized }) => ({ number, filename, bytes, count, sha256, oversized })) : [] }
  }

  start(rows, chunks, { owner = 'fixture', scope = {}, filterKey } = {}) {
    const operation = (this.starting ?? Promise.resolve()).then(() => this.create(rows, chunks, owner, scope, filterKey))
    this.starting = operation.catch(() => {})
    return operation
  }

  async create(rows, chunks, owner, scope, filterKey) {
    for (const job of [...this.jobs.values()]) {
      if (expired(job) || (job.owner === owner && job.state === 'failed')) await this.remove(job.id)
    }
    const digest = createHash('sha256')
    digest.update(filterKey ?? JSON.stringify(Object.entries(scope).sort(([a], [b]) => a.localeCompare(b))))
    for (const row of rows) digest.update(`${row.session_id}\0${row.format_version}\0${row.max_seq}\0${row.event_count}\n`)
    const signature = digest.digest('hex')
    const existing = [...this.jobs.values()].find(job => job.owner === owner && job.signature === signature && job.state !== 'failed' && !expired(job))
    // A lost POST answer can be retried safely: return the same frozen job, never read logs twice.
    if (existing) return this.view(existing)
    if ([...this.jobs.values()].some(job => job.state === 'preparing')) throw invalid('已有日志导出正在生成，请稍后重试', 429)
    if ([...this.jobs.values()].filter(job => job.owner === owner).length >= 2) throw invalid('请在“我的导出任务”清除旧任务后重试', 429)
    if (this.jobs.size >= 16) throw invalid('服务导出任务已满，请稍后重试', 429)
    await mkdir(this.root, { recursive: true, mode: 0o700 })
    const rootInfo = await lstat(this.root)
    if (!rootInfo.isDirectory() || (process.getuid && rootInfo.uid !== process.getuid())) throw invalid('导出临时目录不可用，请联系管理员', 503)
    await chmod(this.root, 0o700)
    // 崩溃重启后遗留的临时敏感文件，也按同一保留期清理；不扫描用户数据目录。
    await cleanupExpiredSessionLogExports({ root: this.root, ttl: this.ttl })
    const dir = await mkdtemp(join(this.root, 'job-'))
    const job = { id: randomUUID(), dir, owner, scope, signature, rows, state: 'preparing', completed: 0, parts: [], expiresAt: null, controller: new AbortController() }
    activeDirectories.add(dir)
    this.jobs.set(job.id, job)
    // 生成时限独立于下载保留期，慢任务不会提前消耗下载时间。
    job.timer = setTimeout(() => {
      job.controller.abort(Object.assign(new Error('export preparation timeout'), { exportMessage: '导出生成超过 6 小时，已停止并清理；请缩小范围后重试。' }))
    }, this.preparationTimeout).unref()
    job.done = this.build(job, chunks).catch(async error => {
      job.state = 'failed'
      // Never quote object names, raw text or credentials in status/errors.
      job.error = error.code === 'ENOSPC' ? '导出临时空间不足，请缩小范围或联系管理员。'
        : job.controller.signal.reason?.exportMessage ?? error.exportMessage ?? '日志导出生成失败（原文读取、审计或索引发生变化），请刷新后重试。'
      this.retain(job)
      await rm(job.dir, { recursive: true, force: true }).catch(() => {})
    })
    return this.view(job)
  }

  retain(job) {
    clearTimeout(job.timer)
    job.expiresAt = Date.now() + this.ttl
    job.timer = setTimeout(() => { void this.remove(job.id).catch(() => {}) }, this.ttl).unref()
  }

  async build(job, chunks) {
    const { signal } = job.controller
    const budget = this.maxBytes - [...this.jobs.values()].filter(other => other !== job && other.state === 'ready')
      .reduce((sum, other) => sum + other.parts.reduce((bytes, part) => bytes + part.bytes, 0), 0)
    let part = [], plannedBytes = ZIP_END_BYTES, used = 0
    const spaceError = () => Object.assign(new Error('export space limit'), { exportMessage: '导出临时空间超过 8 GiB，请分次筛选导出。' })
    const flush = async () => {
      if (!part.length) return
      const number = job.parts.length + 1, filename = 'session-logs-' + String(number).padStart(3, '0') + '.zip'
      const path = join(job.dir, filename), hash = createHash('sha256')
      const files = part
      let bytes = 0
      async function* inputs() {
        for (const entry of files) yield { ...entry, chunks: createReadStream(entry.path, { highWaterMark: 64 * 1024 }) }
      }
      async function* output() {
        for await (const chunk of sessionLogZipCompressed(inputs())) {
          bytes += chunk.length
          // 暂存压缩项与正在写的新卷共存，全部计入临时盘预算。
          if (used + bytes > budget) throw spaceError()
          hash.update(chunk)
          yield chunk
        }
      }
      await pipeline(Readable.from(output()), createWriteStream(path + '.partial', { flags: 'wx', mode: 0o600 }), { signal })
      if (bytes !== plannedBytes) throw new Error('ZIP planned size mismatch')
      await rename(path + '.partial', path)
      job.parts.push({ number, filename, path, bytes, count: files.length, sha256: hash.digest('hex'),
        oversized: bytes > this.partBytes, rows: files.map(entry => entry.row) })
      for (const entry of files) { await rm(entry.path); used -= entry.compressedSize }
      used += bytes
      part = []
      plannedBytes = ZIP_END_BYTES
    }
    for (const [index, row] of job.rows.entries()) {
      signal.throwIfAborted()
      const entry = { row, name: String(index + 1).padStart(5, '0') + '-' + row.session_id + '-v' + row.format_version + '.json',
        path: join(job.dir, 'entry-' + index + '.deflate'), size: 0, compressedSize: 0, checksum: 0 }
      async function* compressed() {
        for await (const chunk of deflateZipEntry(chunks(row), entry)) {
          signal.throwIfAborted()
          if (used + entry.compressedSize > budget) throw spaceError()
          yield chunk
        }
      }
      // 原文直接流经 DEFLATE，一次只暂存一个新压缩项，不堆积原始 JSON。
      await pipeline(Readable.from(compressed()), createWriteStream(entry.path, { flags: 'wx', mode: 0o600 }), { signal })
      used += entry.compressedSize
      const cost = zipEntryBytes(entry.name, entry.compressedSize)
      if (ZIP_END_BYTES + cost > MAX_ZIP_BYTES) throw Object.assign(new Error('single ZIP32 boundary'), {
        exportMessage: '单个会话压缩后连同 ZIP 开销超过 ZIP32 技术边界，无法生成完整文件。',
      })
      if (part.length && (plannedBytes + cost > this.partBytes || plannedBytes + cost > MAX_ZIP_BYTES || part.length >= ZIP32_MAX_ENTRIES)) await flush()
      part.push(entry)
      plannedBytes += cost
      job.completed++
      // 等于阈值不分卷；单个完整 JSON 超过阈值时独占一卷，并在清单明确标记。
      if (plannedBytes > this.partBytes) await flush()
    }
    await flush()
    signal.throwIfAborted()
    // 崩溃恢复清理也从完成时间计算，不能用生成早期的目录 mtime。
    const completedAt = new Date()
    await utimes(job.dir, completedAt, completedAt)
    signal.throwIfAborted()
    job.state = 'ready'
    this.retain(job)
  }

  async list(owner) {
    for (const job of [...this.jobs.values()]) if (expired(job)) await this.remove(job.id)
    return [...this.jobs.values()].filter(job => job.owner === owner).reverse().map(job => this.view(job))
  }

  get(id, owner = 'fixture') {
    const job = this.jobs.get(id)
    if (job && job.owner !== owner) throw invalid('无权访问此导出任务', 403)
    if (!job || expired(job)) throw invalid('导出已过期或服务已重启，请重新生成', 410)
    return job
  }

  async download(id, number, request, audit, owner = 'fixture') {
    const job = this.get(id, owner)
    if (job.state !== 'ready') throw invalid('导出尚未完整生成，请查看导出状态', 409)
    const part = job.parts.find(item => String(item.number) === number)
    if (!part) throw invalid('导出分卷不存在', 404)
    let start = 0, end = part.bytes - 1, partial = false
    const range = request.headers.get('range')
    const etag = `"${part.sha256}"`
    if (range && (!request.headers.has('if-range') || request.headers.get('if-range') === etag)) {
      const match = /^bytes=(\d+)-(\d*)$/u.exec(range)
      start = match ? Number(match[1]) : -1
      end = match?.[2] ? Math.min(Number(match[2]), end) : end
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start > end)
        return new Response(null, { status: 416, headers: { 'content-range': `bytes */${part.bytes}`, 'cache-control': 'no-store' } })
      partial = true
    }
    // Every re-download/resume is audited too, before any original content leaves the temp store.
    await audit(part.rows)
    await stat(part.path)
    return new Response(Readable.toWeb(createReadStream(part.path, { start, end })), {
      status: partial ? 206 : 200,
      headers: { 'content-type': 'application/zip', 'content-disposition': `attachment; filename="${part.filename}"`,
        'content-length': String(end - start + 1), 'accept-ranges': 'bytes', etag, 'cache-control': 'no-store', 'vary': 'Authorization, Cookie',
        ...(partial ? { 'content-range': `bytes ${start}-${end}/${part.bytes}` } : {}) },
    })
  }

  async remove(id, owner) {
    const job = this.jobs.get(id)
    if (!job) return
    if (owner !== undefined && job.owner !== owner) throw invalid('无权清除此导出任务', 403)
    job.controller.abort()
    await job.done
    try {
      await rm(job.dir, { recursive: true, force: true })
    } catch (error) {
      job.timer = setTimeout(() => { void this.remove(id).catch(() => {}) }, 30000).unref()
      throw error
    }
    clearTimeout(job.timer)
    this.jobs.delete(id)
    activeDirectories.delete(job.dir)
  }

  async close() { await this.starting; for (const id of this.jobs.keys()) await this.remove(id) }
}

export function sessionLogExports(env) {
  let manager = managers.get(env)
  if (!manager) managers.set(env, manager = new SessionLogExports())
  return manager
}
export async function closeSessionLogExports(env) { await managers.get(env)?.close() }
