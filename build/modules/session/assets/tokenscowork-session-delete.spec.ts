/** Real DSH registry, JSONL store and product deletion adapter. @module */
import { mkdtemp, mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import WorkspaceRegistry from '../../../workspace/workspace/src/index.ts'
import Storage from '../../../storage/storage/src/index.ts'
import { DomainFacility } from '../../../storage/storage-domain/src/index.ts'
import { MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionHeader, SessionId } from '@deepseek-ai/dsh-session'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import { generationLogPath, toHeaderLine } from '../src/format.ts'
import { meta, oneTurnLog } from '../../session-persistence/tests/contract.ts'
// @ts-expect-error -- plain-JS product bundle code, copied next to the workspace packages.
import { bindSessionDeleteHost, deleteSession } from '../../../../tokenscowork/packages/desktop-product/lib/session-delete.js'

const id = (value: string): SessionId => brandString<SessionId>(value)

let root: string
let ctx: Context
let host: ReturnType<typeof bindSessionDeleteHost>
let calls: string[]

function header(value: string, extra: Partial<SessionHeader> = {}): SessionHeader {
  return { ...meta(value, '/work'), ...extra }
}

async function store(value: SessionHeader): Promise<void> {
  const handle = await ctx.sessionPersistence.create(value)
  await handle.append(oneTurnLog())
  await handle.close()
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'tcw-session-delete-'))
  ctx = new Context()
  await ctx.plugin(JsonlSessionPersistence, { root, compression: 'none' })
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend())
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  await ctx.plugin(WorkspaceRegistry)
  calls = []
  ctx.on('workspace/session-deleted', ({ sessionIds }) => { calls.push(...sessionIds) })
  host = bindSessionDeleteHost({
    on: ctx.on.bind(ctx),
    workspaceRegistry: ctx.workspaceRegistry,
    agents: { tokensReleaseAgent: async (sid: string) => { calls.push('release ' + sid) } },
  })
})

afterEach(async () => {
  await ctx.fiber.dispose()
  await rm(root, { recursive: true, force: true })
})

describe('TokensCowork session deletion on the JSONL backend', () => {
  it('removes the Session, its subagent and side children, and leaves forks and others alone', async () => {
    await store(header('session-parent'))
    await store(header('session-child', { origin: 'subagent', parentSession: id('session-parent'), delegationDepth: 1 }))
    await store(header('session-grandchild', { origin: 'subagent', parentSession: id('session-child'), delegationDepth: 2 }))
    await store(header('session-side', { origin: 'side', parentSession: id('session-parent') }))
    await store(header('session-other'))
    const parentDir = dirname((await ctx.sessionPersistence.stat(id('session-parent')))?.location?.path ?? '')
    expect(await readdir(parentDir)).toContain('session.v4.jsonl')

    await mkdir(join(parentDir, 'attachments'))
    await writeFile(join(parentDir, 'attachments', 'example.txt'), 'fixture')
    await ctx.workspaceRegistry.pinSession(id('session-parent'))
    const result = await deleteSession(host, 'session-parent')
    expect(ctx.workspaceRegistry.pinnedSessionIds).not.toContain('session-parent')

    // Parent first in the report; children were removed deepest first (list order is not promised).
    expect(result.deleted[0]).toBe('session-parent')
    expect([...result.deleted].sort()).toEqual(['session-child', 'session-grandchild', 'session-parent', 'session-side'])
    expect(result.deleted.indexOf('session-child')).toBeLessThan(result.deleted.indexOf('session-grandchild'))
    for (const gone of result.deleted) expect(await ctx.sessionPersistence.stat(id(gone))).toBeUndefined()
    expect((await ctx.sessionPersistence.list()).map(snapshot => String(snapshot.header.id))).toEqual(['session-other'])
    await expect(readdir(parentDir)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(calls.slice(4).sort()).toEqual([...result.deleted].sort())
    expect(calls.filter(call => call.startsWith('release '))).toHaveLength(4)
  })

  it('removes a Session stored only in a historical generation without publishing a successor first', async () => {
    const value = header('session-v2')
    const path = generationLogPath(root, value.cwd, value.id, 2, 'none')
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, [
      JSON.stringify({ ...toHeaderLine(value), version: 2 }),
      JSON.stringify({ type: 'turn/start', seq: 0, time: 1, data: { turn: 1 } }),
      JSON.stringify({ type: 'turn/end', seq: 1, time: 2, data: { turn: 1, reason: { kind: 'completed' } } }),
      '',
    ].join('\n'))
    expect((await ctx.sessionPersistence.stat(value.id))?.formatStatus).toBe('migration-required')

    expect((await deleteSession(host, 'session-v2')).deleted).toEqual(['session-v2'])
    await expect(readdir(dirname(path))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('refuses while another writer owns the log, keeping every file', async () => {
    await store(header('session-held'))
    const writer = await ctx.sessionPersistence.open(id('session-held'), 'write')
    try {
      await expect(deleteSession(host, 'session-held')).rejects.toMatchObject({ name: 'SessionDeleteError', code: 'owned' })
      expect(await ctx.sessionPersistence.stat(id('session-held'))).toBeDefined()
      expect(calls).toEqual(['release session-held'])
    } finally {
      await writer.close()
    }
  })

  it('preserves the entire tree and pin when a child writer is busy, then retries', async () => {
    await store(header('session-root'))
    await store(header('session-busy', { origin: 'side', parentSession: id('session-root') }))
    await ctx.workspaceRegistry.pinSession(id('session-root'))
    const writer = await ctx.sessionPersistence.open(id('session-busy'), 'write')
    try {
      await expect(deleteSession(host, 'session-root')).rejects.toMatchObject({ code: 'owned' })
      expect(ctx.workspaceRegistry.pinnedSessionIds).toContain('session-root')
      expect(ctx.workspaceRegistry.archivedSessionIds).not.toContain('session-root')
      expect(await ctx.sessionPersistence.list()).toHaveLength(2)
    } finally {
      await writer.close()
    }
    expect((await deleteSession(host, 'session-root')).deleted).toHaveLength(2)
    expect(calls.filter(call => call === 'release session-root')).toHaveLength(2)
  })

  it('refuses a child Session on its own and treats a vanished id as already deleted', async () => {
    await store(header('session-a'))
    await store(header('session-a-child', { origin: 'subagent', parentSession: id('session-a'), delegationDepth: 1 }))
    await expect(deleteSession(host, 'session-a-child')).rejects.toMatchObject({ code: 'child' })
    expect(await deleteSession(host, 'session-never-stored')).toEqual({ deleted: [] })
    expect(calls).toEqual([])
  })
})
