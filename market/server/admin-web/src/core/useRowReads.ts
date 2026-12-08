import { reactive } from 'vue'
import { errorText } from '@/core/api'

/** One row's extra read: the answer once it is in, or why it failed. Absent while it is pending. */
export interface RowRead<V> {
  value?: V
  error?: string
}

/**
 * Per-row reads for a list whose rows each need one more request (a user's effective plugins): only
 * the rows asked for (those on screen) are read, at most `limit` at a time, each once per load.
 *
 * - `want(keys)` names the rows on screen now. Rows not yet read are queued in that order; queued rows
 *   that left the screen are dropped before they are asked for.
 * - `reset()` starts a new load: everything read is forgotten and answers still on the way are
 *   ignored when they arrive (and no longer hold a slot), so a superseded load never paints over the
 *   new one or holds it up.
 * - `retry(key)` reads one failed row again.
 *
 * The request is only started when a slot is free, so its own timeout never runs out while it waits.
 */
export function useRowReads<K, V>(read: (key: K) => Promise<V>, limit = 4) {
  const rows = reactive(new Map<K, RowRead<V>>()) as Map<K, RowRead<V>>
  let load = 0
  let waiting: K[] = []
  let asking = new Set<K>()
  let running = 0

  function pump() {
    while (running < limit && waiting.length) {
      const key = waiting.shift()!
      const mine = load
      asking.add(key)
      running++
      read(key)
        .then((value) => {
          if (mine === load) rows.set(key, { value })
        })
        .catch((error: unknown) => {
          if (mine === load) rows.set(key, { error: errorText(error) })
        })
        .finally(() => {
          if (mine !== load) return
          asking.delete(key)
          running--
          pump()
        })
    }
  }
  let shown: K[] = []
  function want(keys: K[]) {
    shown = [...keys]
    waiting = shown.filter((key) => !rows.has(key) && !asking.has(key))
    pump()
  }
  function reset() {
    load++
    rows.clear()
    waiting = []
    asking = new Set()
    running = 0
  }
  function retry(key: K) {
    if (!rows.get(key)?.error) return
    rows.delete(key)
    want(shown.includes(key) ? shown : [key, ...shown])
  }
  return { rows, want, reset, retry }
}
