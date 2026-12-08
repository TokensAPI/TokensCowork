import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createLru } from '../services/session-log-cache.js'

// The cache behind the session-log console's paging (services/session-logs.js).
function clock() {
  let time = 1000
  return { now: () => time, advance: ms => { time += ms } }
}

test('the byte budget holds: the least recently used entries go first and an oversized entry is not kept', () => {
  const cache = createLru({ maxBytes: 100, idleMs: 60000 })
  assert.ok(cache.set('a', 'A', 40))
  assert.ok(cache.set('b', 'B', 40))
  assert.equal(cache.get('a'), 'A') // a is now the most recently used
  assert.ok(cache.set('c', 'C', 40))
  assert.deepEqual([cache.get('a'), cache.get('b'), cache.get('c')], ['A', undefined, 'C'])
  assert.equal(cache.bytes, 80)
  assert.equal(cache.set('huge', 'H', 101), false)
  assert.equal(cache.get('huge'), undefined)
  assert.equal(cache.bytes, 80)
  // Replacing an entry counts its new size only.
  cache.set('a', 'A2', 60)
  assert.deepEqual([cache.get('a'), cache.get('c'), cache.bytes, cache.size], ['A2', 'C', 100, 2])
  for (let i = 0; i < 50; i++) cache.set('k' + i, i, 10)
  assert.equal(cache.bytes, 100)
  assert.equal(cache.size, 10)
})

test('the entry limit holds as well as the byte budget', () => {
  const cache = createLru({ maxBytes: Infinity, maxEntries: 2, idleMs: 60000 })
  cache.set('a', 1)
  cache.set('b', 2)
  cache.set('c', 3)
  assert.deepEqual([cache.get('a'), cache.get('b'), cache.get('c'), cache.size], [undefined, 2, 3, 2])
})

test('entries expire after the idle time, and a read extends it', () => {
  const { now, advance } = clock()
  const cache = createLru({ maxBytes: 100, idleMs: 1000, now })
  cache.set('a', 'A', 10)
  cache.set('b', 'B', 10)
  advance(900)
  assert.equal(cache.get('a'), 'A')
  advance(200)
  assert.deepEqual([cache.get('a'), cache.get('b')], ['A', undefined])
  advance(1000)
  assert.equal(cache.get('a'), undefined)
  assert.equal(cache.bytes, 0)
})

test('forgetting drops entries by name or prefix and spoils the reads of them in flight', () => {
  const cache = createLru({ maxBytes: 100, idleMs: 60000, sweepMs: 0 })
  cache.set('logs/s1/4/a', 1, 10)
  cache.set('logs/s1/4/b', 2, 10)
  cache.set('logs/s1/40/a', 3, 10)
  const byPrefix = cache.reading('logs/s1/4/c')
  const byName = cache.reading('missing')
  const other = cache.reading('logs/s1/40/b')
  cache.forgetPrefix('logs/s1/4/')
  assert.deepEqual([cache.get('logs/s1/4/a'), cache.get('logs/s1/4/b'), cache.get('logs/s1/40/a')], [undefined, undefined, 3])
  assert.equal(byPrefix.fresh, false)
  assert.equal(byName.fresh, true)
  // A name not cached yet but being read: forgetting it still spoils that read.
  cache.forget('missing')
  assert.equal(byName.fresh, false)
  assert.equal(other.fresh, true)
  assert.equal(cache.bytes, 10)
  for (const ticket of [byPrefix, byName, other]) ticket.done()
})

test('forgetting an unrelated key (another session\'s upload) does not stop a read from being kept', () => {
  const cache = createLru({ maxBytes: 100, idleMs: 60000, sweepMs: 0 })
  const ticket = cache.reading('logs/s1/4/0-9.json.gz')
  cache.forget('logs/s2/4/0-9.json.gz')
  cache.forgetPrefix('logs/s3/4/')
  assert.equal(ticket.fresh, true)
  if (ticket.fresh) cache.set(ticket.key, 'batch', 10)
  ticket.done()
  assert.equal(cache.get('logs/s1/4/0-9.json.gz'), 'batch')
})

test('expired entries are swept on a timer that runs only while something is kept', async () => {
  const { now, advance } = clock()
  const cache = createLru({ maxBytes: 100, idleMs: 1000, now, sweepMs: 5 })
  assert.equal(cache.sweeping, false)
  cache.set('a', 'A', 10)
  assert.equal(cache.sweeping, true)
  advance(1001)
  await new Promise(done => setTimeout(done, 30))
  // Nobody read it again: the timer released it and stopped.
  assert.equal(cache.size, 0)
  assert.equal(cache.bytes, 0)
  assert.equal(cache.sweeping, false)
  cache.set('b', 'B', 10)
  assert.equal(cache.sweeping, true)
  cache.clear()
  assert.equal(cache.sweeping, false)
})
