/** Shared route selection through live Loader configuration. */
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime, { LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, LlmModelInfo, StreamChunk } from '@deepseek-ai/dsh-llm'
import { expect, it, onTestFinished, vi } from 'vitest'
import AuxiliaryModel from '../src/index.ts'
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
