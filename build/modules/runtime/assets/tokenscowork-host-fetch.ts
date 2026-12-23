/** A local Host restart can reset a pooled socket before the response headers arrive. */
export async function fetchLocalHost(target: URL, init: RequestInit): Promise<Response> {
  const canRetry = (init.method === 'GET' || init.method === 'HEAD') && init.body == null
  for (let attempt = 0; ; attempt++) {
    try {
      return await fetch(target, init)
    } catch (error) {
      if (init.signal?.aborted) return new Response(null, { status: 499 })
      const cause = error instanceof Error ? error.cause ?? error : error
      const code = cause instanceof Error ? (cause as NodeJS.ErrnoException).code : undefined
      const reset = code === 'ECONNRESET' || code === 'UND_ERR_SOCKET' || code === 'EPIPE'
      if (reset && canRetry && attempt === 0) continue
      if (!reset && code !== 'ECONNREFUSED' && code !== 'UND_ERR_CONNECT_TIMEOUT') throw error
      // Keep the URL, cookies and body private. The caller owns reconnection and any write retry.
      console.warn('[desktop] Local Host unavailable', code)
      return new Response(null, { status: 503, headers: { 'cache-control': 'no-store' } })
    }
  }
}
