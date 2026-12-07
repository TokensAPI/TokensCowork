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

test('forgetting drops entries by name or prefix and moves the generation on', () => {
  const cache = createLru({ maxBytes: 100, idleMs: 60000 })
  cache.set('logs/s1/4/a', 1, 10)
  cache.set('logs/s1/4/b', 2, 10)
  cache.set('logs/s1/40/a', 3, 10)
  const before = cache.generation
  cache.forgetPrefix('logs/s1/4/')
  assert.deepEqual([cache.get('logs/s1/4/a'), cache.get('logs/s1/4/b'), cache.get('logs/s1/40/a')], [undefined, undefined, 3])
  assert.ok(cache.generation > before)
  const middle = cache.generation
  cache.forget('missing')
  assert.ok(cache.generation > middle)
  assert.equal(cache.bytes, 10)
})
