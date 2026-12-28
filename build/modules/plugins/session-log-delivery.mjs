import { replaceOnce } from '../../pipeline/anchors.mjs'
import { createHistoryBackfill } from './session-log-backfill.mjs'

// 此函数随组装副本进入插件。按会话串行，事件监听器不阻塞对话。
function createDelivery(uploader) {
  const jobs = new Map()
  const backoff = [2000, 5000, 15000, 30000, 60000]
  const keyOf = session => JSON.stringify([uploader.target, String(session.id), session.header.version])

  function cancel(job) {
    clearTimeout(job.timer)
    jobs.delete(job.key)
  }

  async function drain(job) {
    while (uploader.active() && jobs.get(job.key) === job) {
      const { session, through } = job
      const result = await uploader.send(session, String(session.id), job, through)
      if (result === 'more') {
        job.failures = 0
        continue
      }
      if (result === 'done') {
        job.confirmed = through
        job.failures = 0
        if (job.through !== through) continue
        await uploader.store.pending(job.key, null)
        if (job.through !== through) continue
      }
      return result
    }
  }

  async function run(job) {
    job.timer = undefined
    if (job.failures) uploader.membership = undefined
    const result = await drain(job).catch(() => {
      uploader.warnOnce('delivery', 'session upload interrupted; retrying from the last accepted event')
      return 'retry'
    })
    if (jobs.get(job.key) !== job) return
    if (uploader.active() && result === 'retry' && job.failures < backoff.length) {
      job.timer = setTimeout(() => run(job), backoff[job.failures++])
      job.timer.unref?.()
    } else if (result === 'done' && job.confirmed < job.through) {
      return run(job)
    } else {
      cancel(job)
    }
  }

  function enqueue(session, through, owner) {
    if (!uploader.active() || !Number.isSafeInteger(through) || through < 0) return
    const key = keyOf(session)
    const current = jobs.get(key)
    if (current) {
      current.session = session
      current.through = Math.max(current.through, through)
      // 前一批仍在传输或退避时，结束事件也要进入可恢复范围。
      if (current.authorized) {
        return uploader.store.pending(key, { owner: current.owner, through: current.through })
          .catch(() => uploader.warnOnce('pending', 'could not record pending log delivery'))
      }
      return
    }
    const job = { key, session, through, owner, failures: 0, authorized: false }
    jobs.set(key, job)
    return run(job)
  }

  uploader.disposal.signal.addEventListener('abort', () => {
    for (const job of jobs.values()) cancel(job)
  }, { once: true })

  return {
    busy: key => jobs.has(key),
    onEvent(session, event) {
      if (event?.type !== TRIGGER_EVENT && event?.type !== 'turn/end') return
      return enqueue(session, Number(event.seq ?? session.seq - 1))
    },
    async resume(session) {
      if (!uploader.active()) return
      const key = keyOf(session)
      const pending = await uploader.store.pending(key)
      // 只恢复有断点的本地会话，不能因浏览历史而触发全量补传。
      if (!pending?.owner || jobs.has(key) || pending.through >= session.seq) return
      return enqueue(session, pending.through, pending.owner)
    },
  }
}

export function sessionLogDelivery(source) {
  let host = source.replaceAll('\r\n', '\n')
  const change = (before, after) => { host = replaceOnce(host, before, after, 'session-log-delivery') }
  change('export class Uploader {', createHistoryBackfill.toString() + '\n\n' + createDelivery.toString() + '\n\nexport class Uploader {')
  change(`    /** Sessions with a request in flight; another model request on them sends nothing. */
    this.busy = new Set()
    /** Set by a 401 or 403: nothing more is sent until the app restarts. */
    this.refused = false`, '')
  change('    this.disposal = new AbortController()', `    this.disposal = new AbortController()
    this.delivery = createDelivery(this)`)
  change('this.disposal.signal.aborted || this.refused', 'this.disposal.signal.aborted')
  change(`    if (event?.type !== TRIGGER_EVENT || !this.active()) return undefined
    const id = String(session.id)
    if (this.busy.has(id)) return undefined
    this.busy.add(id)
    return this.send(session, id)
      .catch((error) => this.warn(\`upload of session "\${id}" stopped: \${error?.message ?? error}\`))
      .finally(() => this.busy.delete(id))`, '    return this.delivery.onEvent(session, event)')
  change("  ctx.on('session/event', (session, event) => {", `  ctx.inject(['sessionPersistence', 'credentials'], scope => {
    const lifetime = new AbortController()
    const signal = AbortSignal.any([lifetime.signal, uploader.disposal.signal])
    const history = createHistoryBackfill(uploader, scope.sessionPersistence, signal)
    scope.effect(() => () => lifetime.abort())
    scope.on('credentials/reference-updated', ref => {
      if ([SESSION_LOG.userIdRef, SESSION_LOG.apiKeyRef, SESSION_LOG.accessTokenRef].includes(ref)) history.schedule()
    })
    history.schedule()
  })
  ctx.on('session/created', session => {
    void uploader.delivery.resume(session).catch(() => uploader.warnOnce('resume', 'could not resume log delivery'))
  })
  ctx.on('session/event', (session, event) => {`)
  // 沿用插件的原子水位文件，断点不含日志正文、密钥或令牌。
  change('    this.state ??= { version: 2, endpoints }', `    const pending = parsed?.version === 2 && parsed.pending && typeof parsed.pending === 'object'
      && !Array.isArray(parsed.pending) ? parsed.pending : undefined
    const backfilled087 = parsed?.version === 2 && Array.isArray(parsed.backfilled087)
      ? parsed.backfilled087.filter(value => typeof value === 'string') : undefined
    this.state ??= { version: 2, endpoints, pending, backfilled087 }`)
  change('    sessions[id] = { ...(sessions[id] ?? {}), [String(formatVersion)]: seq }',
    `    if (sessions[id]?.[String(formatVersion)] >= seq) return
    sessions[id] = { ...(sessions[id] ?? {}), [String(formatVersion)]: seq }`)
  change('    const text = `${JSON.stringify(state)}\\n`', `    await this.persist(state)
  }

  async pending(key, value) {
    const state = await this.load()
    if (value === undefined) return state.pending?.[key]
    if (value === null) {
      if (!state.pending?.[key]) return
      delete state.pending[key]
    } else {
      state.pending ??= {}
      if (state.pending[key]?.owner === value.owner && state.pending[key]?.through === value.through) return
      state.pending[key] = value
    }
    await this.persist(state)
  }

  async persist(state) {
    const text = \`\${JSON.stringify(state)}\\n\``)
  change('  async send(session, id) {', '  async send(session, id, job, through) {')
  change('    if (!(await this.orgMember(accessToken, userId))) return', `    if (!userId || !accessToken) return job.owner ? 'retry' : undefined
    job.owner ??= (await this.store.pending(job.key))?.owner
    if (job.owner && job.owner !== userId) return
    job.owner = userId
    if (!(await this.orgMember(accessToken, userId))) return this.membership ? undefined : 'retry'
    if (!this.active()) return
    job.authorized = true
    await this.store.pending(job.key, { owner: userId, through: job.through })`)
  change('      const events = session.snapshotEvents(afterSeq + 1)', `      if (afterSeq >= through) return 'done'
      const events = session.snapshotEvents(afterSeq + 1, through + 1)`)
  change('      const result = await this.post(id, batch, apiKey)', `      // 身份查询和写入断点期间可能已经退出或切换了账号。
      const current = await this.apiKeyAndAccount()
      if (!this.active() || current.userId !== userId) return
      if (current.accessToken !== accessToken || current.apiKey !== apiKey) return 'retry'
      const result = await this.post(id, batch, apiKey)`)
  change('      if (batch === undefined) return', "      if (batch === undefined) return 'retry'")
  change(`          await this.store.set(this.target, id, formatVersion, batch.throughSeq)
          return`, `          await this.store.set(this.target, id, formatVersion, batch.throughSeq)
          return batch.throughSeq < through ? 'more' : 'done'`)
  change(`          this.refused = true
          this.warn(\`the service answered \${result.status}; nothing more is uploaded until the app restarts\`)
          return`, `          this.membership = undefined
          this.warnOnce('authorization', 'upload refused; rechecking credentials and organization')
          return job.failures === 0 ? 'retry' : undefined`)
  change(`          this.failing = true
          return`, `          this.failing = true
          return result.status === undefined || result.status >= 500 || [408, 425, 429].includes(result.status)
            ? 'retry' : undefined`)
  change('the batch goes with the session\'s next model request', 'retaining the last confirmed position')
  change('  async post(id, batch, apiKey) {', '  async post(id, batch, apiKey, history) {')
  change(`    const signal = AbortSignal.any([timeout, this.disposal.signal])
    try {
      const response = await this.fetch(this.target, {`, `    const signal = AbortSignal.any([timeout, this.disposal.signal, ...(history ? [history.signal] : [])])
    try {
      if (history) {
        const current = await this.apiKeyAndAccount()
        if (!this.active() || !current.accessToken || current.apiKey !== apiKey || current.userId !== history.userId) {
          return { kind: 'unauthorized', status: 401 }
        }
      }
      const response = await this.fetch(history?.endpoint ?? this.target, {
        redirect: 'error',`)
  change("          'content-encoding': 'gzip',", `          'content-encoding': 'gzip',
          ...(history ? { 'x-tcw-account': history.userId } : {}),`)
  change('      // Only the status matters; whatever body came with it is dropped unread.', `      if (history && response.ok) {
        const receipt = await response.json()
        if (receipt.ok !== true || receipt.stored !== batch.count) return { kind: 'failed' }
        return { kind: 'accepted' }
      }`)
  return host
}
