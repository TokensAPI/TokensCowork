/** Incremental indexing across forks and removal after reopening the index. @module */
import { expect, it } from 'vitest'
import { SessionId } from '@deepseek-ai/dsh-session'
import { holdSlice, ids, jsonlStore, turns } from './fixtures.ts'

it('continues a partial search until the shared prefix is found on both branches', async () => {
  const s = await jsonlStore()
  await s.store('parent', turns(0, 'shared harbor', 'parent tide'), { cwd: '/w/p' })
  await s.fork('child', 'parent', 6, turns(7, 'child lagoon'))
  await s.append('parent', turns(12, 'later reef'))
  const search = await s.mount({ buildSessions: 1, queryWaitMs: 20, backgroundPauseMs: 100, warmup: false })
  const gate = holdSlice()
  const query = { query: 'harbor' }
  try {
    expect((await search.search(query)).complete).toBe(false)
  } finally {
    gate.release()
  }
  await gate.outcome
  await expect.poll(async () => {
    const result = await search.search(query)
    return { complete: result.complete, found: result.items.map(hit => hit.sessionId).sort() }
  }, { timeout: 5000 }).toEqual({ complete: true, found: ['child', 'parent'] })
})

it('drops deleted hits and retains unrelated hits after reopening the index', async () => {
  const s = await jsonlStore()
  for (const id of ['removed', 'kept']) await s.store(id, turns(0, 'harbor', 'tide'))
  const search = await s.mount()
  const query = { query: 'harbor' }
  expect(await ids(search, query)).toHaveLength(2)
  const reservation = await s.ctx.sessionPersistence.reserveDeletion(SessionId('removed'))
  try {
    await reservation.delete()
  } finally {
    await reservation.release()
  }
  await expect.poll(() => ids(search, query)).toEqual(['kept'])
  await search.close()
  expect(await ids(await s.peer(), query)).toEqual(['kept'])
})
