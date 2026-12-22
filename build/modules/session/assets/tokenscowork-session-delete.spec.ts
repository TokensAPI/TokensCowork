/**
 * TokensCowork session.delete-bundle: the product bundle's Session deletion against the real JSONL backend.
 *
 * Sessions are written by the shipped persistence (current format, a historical generation, subagent and side
 * children, an unrelated fork); the Workspace registry and Agent registry are recording stand-ins. The spec checks
 * the on-disk result (every generation, lock and child directory gone; others untouched), the backend's own view
 * (stat / list), the registry cleanup order, and that a Session still owned by a writer is refused and kept.
 * Copied into staging by build/modules/session.
 */
import { mkdtemp, mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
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
let fiber: { dispose(): Promise<unknown> }
let calls: string[]

function header(value: string, extra: Partial<SessionHeader> = {}): SessionHeader {
  return { ...meta(value, '/work'), ...extra }
}

async function store(value: SessionHeader): Promise<void> {
  const handle = await ctx.sessionPersistence.create(value)
  await handle.append(oneTurnLog())
  await handle.close()
}

/** The Host services the bundle binds, around the real persistence. */
function host(agents: Record<string, unknown> = {}) {
  const workspace = { detachSession: async (sid: string) => { calls.push(`detach ${sid}`) } }
  return bindSessionDeleteHost({
    sessionPersistence: ctx.sessionPersistence,
    sessions: { get: () => undefined },
    agents: { get: () => undefined, tokensReleaseAgent: async (sid: string) => { calls.push(`release ${sid}`); return 'absent' }, ...agents },
    workspaceRegistry: {
      archiveSession: async (sid: string, options: unknown) => { calls.push(`archive ${sid} ${JSON.stringify(options)}`) },
      list: () => [workspace],
      unpinSession: async (sid: string) => { calls.push(`unpin ${sid}`) },
      unarchiveSession: async (sid: string) => { calls.push(`unarchive ${sid}`) },
    },
    waterfall: async () => [],
    logger: { warn: (message: string) => { calls.push(`warn ${message.slice(0, 40)}`) } },
  })
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'tcw-session-delete-'))
  ctx = new Context()
  fiber = await ctx.plugin(JsonlSessionPersistence, { root, compression: 'none' })
  calls = []
})

afterEach(async () => {
  await fiber.dispose()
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

    const result = await deleteSession(host(), 'session-parent')

    // Parent first in the report; children were removed deepest first (list order is not promised).
    expect(result.deleted[0]).toBe('session-parent')
    expect([...result.deleted].sort()).toEqual(['session-child', 'session-grandchild', 'session-parent', 'session-side'])
    expect(result.deleted.indexOf('session-child')).toBeLessThan(result.deleted.indexOf('session-grandchild'))
    for (const gone of result.deleted) expect(await ctx.sessionPersistence.stat(id(gone))).toBeUndefined()
    expect((await ctx.sessionPersistence.list()).map(snapshot => String(snapshot.header.id))).toEqual(['session-other'])
    await expect(readdir(parentDir)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(calls[0]).toBe('archive session-parent {"stopActivity":true}')
    // Registry cleanup comes last, after storage is gone, and unarchive is the very last step per Session.
    expect(calls.slice(-3)).toEqual(['detach session-parent', 'unpin session-parent', 'unarchive session-parent'])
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

    expect((await deleteSession(host(), 'session-v2')).deleted).toEqual(['session-v2'])
    await expect(readdir(dirname(path))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(calls.some(call => call.startsWith('warn session delete: "session-v2" is stored'))).toBe(true)
  })

  it('refuses while another writer owns the log, keeping every file', async () => {
    await store(header('session-held'))
    const writer = await ctx.sessionPersistence.open(id('session-held'), 'write')
    try {
      await expect(deleteSession(host(), 'session-held')).rejects.toMatchObject({ name: 'SessionDeleteError', code: 'owned' })
      expect(await ctx.sessionPersistence.stat(id('session-held'))).toBeDefined()
      expect(calls.some(call => call.startsWith('unarchive'))).toBe(false)
    } finally {
      await writer.close()
    }
  })

  it('refuses while a live Agent cannot be released', async () => {
    await store(header('session-live'))
    const agents = { get: () => ({ status: 'idle' }), tokensReleaseAgent: async () => 'unowned' }
    await expect(deleteSession(host(agents), 'session-live')).rejects.toMatchObject({ code: 'owned' })
    expect(await ctx.sessionPersistence.stat(id('session-live'))).toBeDefined()
  })

  it('refuses a child Session on its own and finishes registry cleanup for a vanished id', async () => {
    await store(header('session-a'))
    await store(header('session-a-child', { origin: 'subagent', parentSession: id('session-a'), delegationDepth: 1 }))
    await expect(deleteSession(host(), 'session-a-child')).rejects.toMatchObject({ code: 'child' })
    expect(await deleteSession(host(), 'session-never-stored')).toEqual({ deleted: [] })
    expect(calls).toEqual(['detach session-never-stored', 'unpin session-never-stored', 'unarchive session-never-stored'])
  })
})
