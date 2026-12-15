// The TokensAPI model list, for the console's 模型管理 only: GET <site>/v1/models with the Key the
// server is configured with (MARKET_MODELS_API_KEY, a `sk-` Key kept in the server's .env). The site
// is the one the organization integration talks to, so the market never sends a credential anywhere
// else. Nothing here is on the path of a desktop request.
const ORIGINS = new Set(['https://tokensapi.ai', 'https://dev.tokensapi.ai'])
const MAX_BYTES = 2 * 1024 * 1024
const MAX_MODELS = 5000

export class ModelListError extends Error {
  constructor(code) { super('TokensAPI model list unavailable'); this.code = code }
}

export function createTokensApiModels(env, fetchImpl = globalThis.fetch.bind(globalThis)) {
  const base = env.MARKET_ORGANIZATIONS_BASE_URL
  const key = typeof env.MARKET_MODELS_API_KEY === 'string' ? env.MARKET_MODELS_API_KEY.trim() : ''
  if (!ORIGINS.has(base) || !/^sk-\S{1,509}$/u.test(key)) return null
  return {
    async listModels() {
      const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 8000)
      try {
        const response = await fetchImpl(base + '/v1/models', { method: 'GET', redirect: 'manual', signal: controller.signal,
          headers: { Authorization: 'Bearer ' + key, Accept: 'application/json', 'Cache-Control': 'no-store' } })
        if (!response.ok) { await response.body?.cancel(); throw new ModelListError('HTTP_' + response.status) }
        const reader = response.body?.getReader()
        if (!reader) throw new ModelListError('INVALID_RESPONSE')
        const chunks = []
        let size = 0
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          size += value.length
          if (size > MAX_BYTES) { await reader.cancel(); throw new ModelListError('TOO_LARGE') }
          chunks.push(value)
        }
        const bytes = new Uint8Array(size)
        let offset = 0
        for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length }
        let data
        try { data = JSON.parse(new TextDecoder().decode(bytes)) } catch { throw new ModelListError('INVALID_JSON') }
        return parseModels(data)
      } catch (error) {
        if (error instanceof ModelListError) throw error
        throw new ModelListError(controller.signal.aborted ? 'TIMEOUT' : 'TRANSPORT')
      } finally { clearTimeout(timer) }
    },
  }
}

// The OpenAI-shaped answer, { data: [{ id }, …] }: the ids, each once, in the order given.
export function parseModels(data) {
  if (!data || !Array.isArray(data.data) || data.data.length > MAX_MODELS) throw new ModelListError('INVALID_RESPONSE')
  const ids = new Set()
  for (const entry of data.data) {
    if (!entry || typeof entry.id !== 'string' || !entry.id.trim() || entry.id.length > 200) throw new ModelListError('INVALID_RESPONSE')
    ids.add(entry.id)
  }
  return [...ids]
}
