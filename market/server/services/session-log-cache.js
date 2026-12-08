// A small in-process LRU with a byte budget and an idle expiry, for the session-log console.
// The console reads a session page by page and every page used to inflate and parse the whole
// batch object it touches; this keeps the parsed batches of the session being read so each one is
// inflated once. One process owns the data volume, so an in-process cache sees every write and
// delete the service makes and is told about each of them (see forget/forgetPrefix).
//
// Entries are only what the caller computed from storage; nothing here reads storage itself.
// A caller about to read storage for a key takes a ticket (`reading(key)`) and keeps what it read
// only if the ticket is still fresh: forgetting that key -- or a prefix of it -- while the read ran
// spoils the ticket, so a read that raced a delete or a re-upload never puts the old data back.
// Forgetting other keys leaves the ticket alone, so uploads to other sessions never stop a read
// from being kept.
//
// Expired entries are also swept on a timer (unref'd, so it never keeps the process alive) that
// runs only while something is kept, so an idle console's memory is given back.

export function createLru({ maxBytes, maxEntries = Infinity, idleMs, now = () => Date.now(), sweepMs = idleMs }) {
  const entries = new Map() // insertion order = least recently used first
  const tickets = new Set() // reads in flight: { key, fresh }
  let bytes = 0
  let timer = null

  const stopTimer = () => {
    if (timer) clearInterval(timer)
    timer = null
  }
  const drop = (key, entry) => {
    entries.delete(key)
    bytes -= entry.bytes
    if (!entries.size) stopTimer()
  }
  const sweep = time => { for (const [key, entry] of entries) if (entry.expires <= time) drop(key, entry) }
  const startTimer = () => {
    if (timer || !(sweepMs > 0) || !Number.isFinite(sweepMs)) return
    timer = setInterval(() => sweep(now()), sweepMs)
    timer.unref?.()
  }
  const spoil = matches => { for (const ticket of tickets) if (matches(ticket.key)) ticket.fresh = false }

  return {
    get bytes() { return bytes },
    get size() { return entries.size },
    /** Whether the sweep timer is running (it runs only while something is kept). */
    get sweeping() { return timer !== null },
    get(key) {
      const time = now()
      const entry = entries.get(key)
      if (!entry) return undefined
      if (entry.expires <= time) { drop(key, entry); return undefined }
      // Touch: move to the most recently used end and extend its idle window.
      entries.delete(key)
      entry.expires = time + idleMs
      entries.set(key, entry)
      return entry.value
    },
    /**
     * A ticket for a read of `key` about to start: `fresh` until that key (or a prefix of it) is
     * forgotten; `done()` when the read is over, kept or not.
     */
    reading(key) {
      const ticket = { key, fresh: true, done: () => { tickets.delete(ticket) } }
      tickets.add(ticket)
      return ticket
    },
    /** Keeps value unless it alone exceeds the budget; evicts the least recently used to fit it. */
    set(key, value, size = 0) {
      const time = now()
      const old = entries.get(key)
      if (old) drop(key, old)
      if (size > maxBytes) return false
      sweep(time)
      for (const [oldest, entry] of entries) {
        if (bytes + size <= maxBytes && entries.size < maxEntries) break
        drop(oldest, entry)
      }
      entries.set(key, { value, bytes: size, expires: time + idleMs })
      bytes += size
      startTimer()
      return true
    },
    forget(key) {
      spoil(name => name === key)
      const entry = entries.get(key)
      if (entry) drop(key, entry)
    },
    forgetPrefix(prefix) {
      spoil(name => name.startsWith(prefix))
      for (const [key, entry] of entries) if (key.startsWith(prefix)) drop(key, entry)
    },
    /** Drops everything and stops the sweep timer. */
    clear() {
      entries.clear()
      bytes = 0
      stopTimer()
    },
  }
}

/** One cache per owner object (the object store, the index), created on first use. */
export function cacheFor(owners, owner, options) {
  let cache = owners.get(owner)
  if (!cache) owners.set(owner, (cache = createLru(options)))
  return cache
}
