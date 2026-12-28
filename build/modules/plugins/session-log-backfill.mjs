// 随产品副本注入日志插件。旧客户端只记录了已传位置，不能按本机当前登录者推断归属。
export function createHistoryBackfill(uploader, persistence, signal, pause = async ms => {
  const { setTimeout } = await import('node:timers/promises')
  await setTimeout(ms, undefined, { signal, ref: false })
}) {
  let running, timer, nextRequest = 0
  const active = () => !signal.aborted && uploader.active()
  const endpoint = uploader.target + '/backfill'
  const transient = () => { throw new Error('backfill incomplete') }

  // 不用列表枚举本地文件。rc.3 的 SQLite 路由即使 open('read') 也可能导入旧 JSONL。
  async function tail(row) {
    const { id, createdAt, startSeq, startTime, maxSeq } = row
    const stat = await persistence.stat(id, { signal })
    const matches = header => header?.id === id && header.version === 4 && header.createdAt === createdAt
    if (stat?.formatStatus !== 'current' || !matches(stat.header)) return
    let header, inheritedEventCount, first, events
    // 仅检查已上传回合的尾巴，过长、截断或混入其他回合时不做推断。
    const limit = 512
    if (stat.location?.kind === 'jsonl') {
      const jsonl = persistence.jsonl ?? persistence
      if (!jsonl.readStoredLog || stat.sizeBytes > 128 * 1024 * 1024) return
      const stored = await jsonl.readStoredLog(stat.location.path, id, signal)
      if (stored.status !== 'current' || stored.tornTruncateTo !== undefined) return
      header = stored.meta
      inheritedEventCount = stored.inheritedEventCount
      first = stored.events[startSeq]
      events = stored.events.slice(maxSeq + 1, maxSeq + 1 + limit)
    } else if (!stat.location && stat.eventCount > maxSeq + 1) {
      const handle = await persistence.open(id, 'read', { signal })
      try {
        header = handle.header
        inheritedEventCount = handle.inheritedEventCount
        first = (await handle.read(startSeq, 1, { signal })).events[0]
        events = (await handle.read(maxSeq + 1, limit, { signal })).events
      } finally { await handle.close() }
    } else return
    if (!matches(header) || first?.type !== 'turn/start' || first.time !== startTime ||
        first.seq !== startSeq || startSeq < inheritedEventCount) return
    const end = events.findIndex(e => e.type === 'turn/end')
    if (end < 0 || events[end].data?.reason?.kind !== 'completed') return
    const missing = events.slice(0, end + 1)
    if (missing.some((e, i) => e.seq !== maxSeq + 1 + i || e.type === 'turn/start' || e.type === 'step/start')) return
    return { header, inheritedEventCount, missing, revision: stat.revision }
  }

  async function run() {
    if (!active()) return
    const store = uploader.store
    const state = await store.load()
    const watermarks = state.endpoints[uploader.target]
    if (!watermarks || !Object.keys(watermarks).length) return
    const { userId, apiKey, accessToken } = await uploader.apiKeyAndAccount()
    if (!userId || !apiKey || !accessToken) return
    const marker = JSON.stringify([uploader.target, userId])
    if (state.backfilled087?.includes(marker)) return
    if (!await uploader.orgMember(accessToken, userId)) {
      if (!uploader.membership) transient()
      return
    }
    async function ready() {
      const delay = nextRequest - Date.now()
      if (delay > 0) await pause(delay)
      const now = await uploader.apiKeyAndAccount()
      if (!active() || now.userId !== userId || now.apiKey !== apiKey || now.accessToken !== accessToken) transient()
      nextRequest = Date.now() + 2000
    }
    let after = '', incomplete = false
    do {
      await ready()
      const response = await uploader.fetch(endpoint + '?after=' + encodeURIComponent(after), {
        headers: { authorization: 'Bearer ' + apiKey, 'x-tcw-account': userId },
        redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(uploader.config.timeoutMs)]),
      })
      if (!response.ok) {
        if (response.status === 429) nextRequest = Date.now() + 60000
        await response.body?.cancel()
        if ([401, 403, 404].includes(response.status)) return
        transient()
      }
      const { account, items, next } = await response.json()
      if (account !== userId || !Array.isArray(items) || items.length > 50 ||
          (next !== null && (typeof next !== 'string' || next <= after || next !== items.at(-1)?.id))) transient()
      for (const row of items) {
        const { id, maxSeq, startSeq } = row
        if (!active()) return
        if (!/^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$/u.test(id) ||
            ![maxSeq, startSeq, row.createdAt, row.startTime].every(Number.isSafeInteger) ||
            startSeq < 0 || maxSeq < startSeq) continue
        const local = await store.get(uploader.target, id, 4)
        const key = JSON.stringify([uploader.target, id, 4])
        if (local < startSeq || local > maxSeq || state.pending?.[key] || uploader.delivery.busy(key)) continue
        // 读取失败的单份文件不阻塞其余会话，下一轮重新核对后台位置。
        let history
        try { history = await tail(row) } catch {
          if (!active()) return
          incomplete = true
          continue
        }
        if (!history) continue
        let offset = 0
        const envelope = { version: SESSION_LOG.envelopeVersion, sessionFormatVersion: 4,
          session: wireHeader(history), environment: wireEnvironment(uploader.productVersion(), uploader.platform) }
        const extra = { account: { id: userId }, client: { product: SESSION_LOG.product,
          version: uploader.productVersion(), platform: uploader.platform } }
        while (offset < history.missing.length) {
          const afterSeq = maxSeq + offset
          const remaining = history.missing.slice(offset)
          const limit = Math.min(uploader.config.maxBytes, 768 * 1024)
          let batch = buildBatch({ ...envelope, afterSeq }, extra, remaining, limit, uploader.known)
          if (batch?.blocked && limit < uploader.config.maxBytes) {
            batch = buildBatch({ ...envelope, afterSeq }, extra, remaining.slice(0, 1), uploader.config.maxBytes, uploader.known)
          }
          // 历史补传永不跳过单个事件或挪动尚未确认的水位。
          if (!batch?.count) {
            uploader.warnOnce('history-size', 'historical event could not fit in a batch; leaving it unconfirmed')
            incomplete = true
            break
          }
          await ready()
          // 限速等待期间用户可能已删除会话或开始新一轮，不能继续发送旧快照。
          const latest = await persistence.stat(id, { signal })
          if (!latest || latest.revision !== history.revision) break
          if (uploader.delivery.busy(key) || state.pending?.[key] || await store.get(uploader.target, id, 4) > afterSeq) break
          const result = await uploader.post(id, batch, apiKey, { endpoint, signal, userId })
          if (result.kind !== 'accepted') {
            if (result.status === 429) nextRequest = Date.now() + 60000
            if ([401, 403, 404].includes(result.status)) return
            if ([400, 413].includes(result.status)) {
              incomplete = true
              break
            }
            transient()
          }
          await store.set(uploader.target, id, 4, batch.throughSeq)
          offset += batch.count
        }
      }
      after = next
    } while (after)
    if (!active()) return
    if (incomplete) transient()
    state.backfilled087 ??= []
    state.backfilled087.push(marker)
    await store.persist(state)
  }

  async function attempt() {
    for (const delay of [0, 5000, 15000, 30000, 60000, 120000]) {
      if (!active()) return
      if (delay) await pause(delay)
      try { return await run() } catch {
        if (!active()) return
        uploader.membership = undefined
        uploader.warnOnce('history', 'historical log delivery incomplete; retrying from server position')
      }
    }
  }

  function start() {
    running ??= attempt().finally(() => { running = undefined })
    return running
  }
  function schedule() {
    if (timer || running || !active()) return
    timer = setTimeout(() => {
      timer = undefined
      void start().catch(() => {})
    }, 15000)
    timer.unref?.()
  }
  signal.addEventListener('abort', () => clearTimeout(timer), { once: true })
  return { start, schedule }
}
