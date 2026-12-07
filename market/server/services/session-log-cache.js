// A small in-process LRU with a byte budget and an idle expiry, for the session-log console.
// The console reads a session page by page and every page used to inflate and parse the whole
// batch object it touches; this keeps the parsed batches of the session being read so each one is
// inflated once. One process owns the data volume, so an in-process cache sees every write and
// delete the service makes and is told about each of them (see forget/forgetPrefix).
//
// Entries are only what the caller computed from storage; nothing here reads storage itself.
// `generation` lets a caller detect that something was forgotten while it was reading, so a
// read that raced a delete never puts the deleted data back.

export function createLru({ maxBytes, maxEntries = Infinity, idleMs, now = () => Date.now() }) {
  const entries = new Map() // insertion order = least recently used first
  let bytes = 0
  let generation = 0

  const drop = (key, entry) => { entries.delete(key); bytes -= entry.bytes }
  const sweep = time => { for (const [key, entry] of entries) if (entry.expires <= time) drop(key, entry) }

  return {
    get generation() { return generation },
    get bytes() { return bytes },
    get size() { return entries.size },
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
      return true
    },
    forget(key) {
      generation++
      const entry = entries.get(key)
      if (entry) drop(key, entry)
    },
    forgetPrefix(prefix) {
      generation++
      for (const [key, entry] of entries) if (key.startsWith(prefix)) drop(key, entry)
    },
  }
}

/** One cache per owner object (the object store, the index), created on first use. */
export function cacheFor(owners, owner, options) {
  let cache = owners.get(owner)
  if (!cache) owners.set(owner, (cache = createLru(options)))
  return cache
}
