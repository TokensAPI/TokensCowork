/**
 * TokensCowork runtime.output-limit: a long replayed conversation keeps the configured output limit.
 *
 * DSH replays history to pi-ai without provider usage, so pi-ai's clamp estimates the whole
 * conversation at 3.5 characters per token. Without the product hunk on the pi-ai patch a
 * conversation estimated near the window sends max_tokens in the hundreds; with it the request
 * body carries the route's configured limit. Copied into staging by build/modules/runtime.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime, { createUserMessage } from '@deepseek-ai/dsh-llm'
import * as LlmPiAi from '@deepseek-ai/dsh-llm-pi-ai'
import { clampMaxTokensToContext } from '@earendil-works/pi-ai/api/simple-options'
import { assemble } from './assemble.ts'
import { closeMockServers, mockServer, textEvents } from './mock-server.ts'

const WINDOW = 262_144
const LIMIT = 128_000
/** About 257K estimated tokens: upstream's clamp leaves fewer than 1,000 output tokens. */
const LONG_TEXT = 'x'.repeat(900_000)

afterEach(async () => {
  vi.unstubAllEnvs()
  await closeMockServers()
})

async function route(baseURL: string, modelLimit?: number, contextWindow = WINDOW): Promise<Context> {
  vi.stubEnv('TCW_TEST_KEY', 'test-key')
  const ctx = new Context()
  await ctx.plugin(LlmRuntime)
  // The shape model-manager writes for a TokensAPI route (defaultMaxTokens from the product's plugin adaptation).
  await ctx.plugin(LlmPiAi, {
    providers: {
      tokensapi: {
        apiKeyEnv: 'TCW_TEST_KEY',
        api: 'openai-completions',
        baseURL,
        defaultContextWindow: contextWindow,
        defaultMaxTokens: LIMIT,
        models: [{ id: 'tc-model', ...(modelLimit === undefined ? {} : { maxTokens: modelLimit }) }],
      },
    },
  })
  return ctx
}

function sentLimit(body: unknown): unknown {
  const request = body as { max_tokens?: unknown; max_completion_tokens?: unknown }
  return request.max_completion_tokens ?? request.max_tokens
}

describe('TokensCowork output limit', { timeout: 60_000 }, () => {
  it.each([32_768, undefined])('keeps the same 1M context with model limit %s', async modelLimit => {
    const server = await mockServer([{ events: textEvents }])
    const ctx = await route(server.url, modelLimit, 1_048_576)
    await assemble(ctx, {
      provider: 'tokensapi',
      model: 'tc-model',
      messages: [createUserMessage({
        content: [{ type: 'text', text: 'Write a short HTML page.' }],
        source: { kind: 'model', provider: 'tokensapi', model: 'tc-model' },
      })],
    })
    expect(sentLimit(server.requests[0])).toBe(modelLimit ?? LIMIT)
  })

  it.each([8192, 65536, 98304])('sends the advertised model output limit %i instead of the route fallback', async modelLimit => {
    const server = await mockServer([{ events: textEvents }])
    const ctx = await route(server.url, modelLimit)
    await assemble(ctx, {
      provider: 'tokensapi',
      model: 'tc-model',
      messages: [createUserMessage({
        content: [{ type: 'text', text: 'OK' }],
        source: { kind: 'model', provider: 'tokensapi', model: 'tc-model' },
      })],
    })
    expect(sentLimit(server.requests[0])).toBe(modelLimit)
  })

  it('sends the configured max tokens for a long conversation without reported usage', async () => {
    const server = await mockServer([{ events: textEvents }])
    const ctx = await route(server.url)
    await assemble(ctx, {
      provider: 'tokensapi',
      model: 'tc-model',
      messages: [createUserMessage({
        content: [{ type: 'text', text: LONG_TEXT }],
        source: { kind: 'model', provider: 'tokensapi', model: 'tc-model' },
      })],
    })
    expect(sentLimit(server.requests[0])).toBe(LIMIT)
  })

  it('keeps an explicit smaller request limit', async () => {
    const server = await mockServer([{ events: textEvents }])
    const ctx = await route(server.url)
    await assemble(ctx, {
      provider: 'tokensapi',
      model: 'tc-model',
      maxTokens: 777,
      messages: [createUserMessage({
        content: [{ type: 'text', text: LONG_TEXT }],
        source: { kind: 'model', provider: 'tokensapi', model: 'tc-model' },
      })],
    })
    expect(sentLimit(server.requests[0])).toBe(777)
  })

  it('still clamps when the history reports real usage near the window', () => {
    const model = { contextWindow: WINDOW } as Parameters<typeof clampMaxTokensToContext>[0]
    const assistant = {
      role: 'assistant', content: [{ type: 'text', text: 'ok' }], stopReason: 'stop', timestamp: 1,
      usage: { input: 250_000, output: 1000, cacheRead: 0, cacheWrite: 0, totalTokens: 251_000 },
    }
    const context = { messages: [assistant] } as unknown as Parameters<typeof clampMaxTokensToContext>[1]
    expect(clampMaxTokensToContext(model, context, LIMIT)).toBeLessThan(LIMIT)
  })
})
