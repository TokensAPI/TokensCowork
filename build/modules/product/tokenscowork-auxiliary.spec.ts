/** Shared route selection through live Loader configuration. */
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime, { createUserMessage, LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, LlmModelInfo, StreamChunk } from '@deepseek-ai/dsh-llm'
import { expect, it, onTestFinished, vi } from 'vitest'
import AuxiliaryModel from '../src/index.ts'
import * as LlmPiAi from '../../llm-pi-ai/src/index.ts'
import { assemble } from '../../llm-pi-ai/tests/assemble.ts'
import { closeMockServers, mockServer, textEvents } from '../../llm-pi-ai/tests/mock-server.ts'
import { liveConfig } from '../../../settings/settings/tests/live-config.ts'

class CatalogAdapter extends LlmAdapter {
  constructor(private readonly models: readonly string[]) { super() }

  override async listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    return this.models.map(id => ({ provider, id, name: id }))
  }

  override async * stream(_options: GenerateOptions): AsyncIterable<StreamChunk> {
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

async function fixture(config: object = {}) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(LlmRuntime)
  const live = await liveConfig(ctx, AuxiliaryModel, config)
  function register(provider: string, models: readonly string[]) {
    const adapter = new CatalogAdapter(models)
    const release = ctx.llm.registerAdapter([provider], adapter)
    onTestFinished(release)
    return adapter
  }
  const slot = AuxiliaryModel.bindSlot(ctx, task)
  await ctx.fiber.await()
  return { ctx, live, register, slot }
}

const task = { id: 'summary', label: 'Summary', defaultModel: 'auxiliary', defaultEffort: 'inherit' } as const

it('automatic product selection follows the selected model without probing official providers', async () => {
  const { slot, register } = await fixture({ candidates: [] })
  const a = vi.spyOn(register('deepseek-account', ['deepseek-flash']), 'listModels')
  const b = vi.spyOn(register('deepseek-official', ['deepseek-flash']), 'listModels')
  for (const model of ['auto', 'custom']) {
    const route = { provider: 'tokensapi', model }
    expect((await slot.resolve(route)).route).toEqual(route)
  }
  expect(a).not.toHaveBeenCalled()
  expect(b).not.toHaveBeenCalled()
})

it('sends all four automatic task routes to the selected endpoint with its current credential', async () => {
  const { ctx } = await fixture({ candidates: [] })
  onTestFinished(closeMockServers)
  onTestFinished(() => { vi.unstubAllEnvs() })
  const tasks = [
    { id: 'session-title', defaultModel: 'auxiliary', defaultEffort: 'lowest' },
    { id: 'timeline-report', defaultModel: 'auxiliary', defaultEffort: 'inherit' },
    { id: 'translation', defaultModel: 'auxiliary', defaultEffort: 'lowest' },
    { id: 'auto-review', defaultModel: 'primary', defaultEffort: 'inherit' },
  ] as const
  const slots = tasks.map(t => AuxiliaryModel.bindSlot(ctx, { ...t, label: t.id }))
  const replies = () => tasks.map(() => ({ events: textEvents }))
  const first = await mockServer([...replies(), ...replies()])
  const second = await mockServer(replies())
  vi.stubEnv('TCW_AUX_FIRST', 'fixture-first')
  vi.stubEnv('TCW_AUX_SECOND', 'fixture-second')
  const profile = (url: string, apiKeyEnv: string) => ({
    providers: { tokensapi: {
      apiKeyEnv, api: 'openai-completions', baseURL: url + '/v1',
      models: [{ id: 'auto' }, { id: 'custom' }],
    } },
  })
  const original = profile(first.url, 'TCW_AUX_FIRST')
  const provider = await liveConfig(ctx, LlmPiAi, original)
  async function exercise(model: string) {
    const primary = { provider: 'tokensapi', model }
    for (const [i, slot] of slots.entries()) {
      const { route } = await slot.resolve(primary)
      expect(route).toEqual(primary)
      await assemble(ctx, {
        ...route, messages: [createUserMessage({
          content: [{ type: 'text', text: tasks[i]!.id }],
          source: { kind: 'model', ...route },
        })],
      })
    }
  }
  await exercise('auto')
  await provider.replace(profile(second.url, 'TCW_AUX_SECOND'))
  await exercise('custom')
  await provider.replace(original)
  await exercise('auto')
  for (const [server, model, credential, count] of [
    [first, 'auto', 'fixture-first', 8], [second, 'custom', 'fixture-second', 4],
  ] as const) {
    expect(server.paths).toEqual(Array(count).fill('/v1/chat/completions'))
    expect(server.headers.map(h => h.authorization)).toEqual(Array(count).fill('Bearer ' + credential))
    expect(server.requests).toEqual(Array(count).fill(expect.objectContaining({ model })))
  }
}, 30_000)
