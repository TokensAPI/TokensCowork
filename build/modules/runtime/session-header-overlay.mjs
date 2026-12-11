// Product adaptation: every model request carries `X-Session-Id: <session id>`.
//
// DSH's agent loop, compaction and session-title calls all stamp GenerateOptions.sessionId, and
// @deepseek-ai/dsh-llm-pi-ai forwards it to pi-ai as `options.sessionId`. pi-ai only turns that
// into a header when `compat.sendSessionAffinityHeaders` is on, and the DSH adapter withholds
// both affinity compat fields, so no session header reaches the provider today. pi-ai merges
// `options.headers` last for every protocol (OpenAI completions, Responses, Anthropic Messages),
// so adding the header at the adapter's single streamSimple call covers all of them, for every
// provider and domain.
//
// Choices:
// - A route that configures its own X-Session-Id (any case) keeps it: configuration wins, and
//   sending both would merge into "a, b" on the wire.
// - The value is the session id trimmed of surrounding whitespace; if anything else is not a
//   visible ASCII character, or it is longer than 256, the header is left out rather than
//   altered, so a request never fails over it and never carries a wrong id.
import { replaceOnce } from '../../pipeline/anchors.mjs'

const marker = '// TokensCowork: model requests carry X-Session-Id (T0117)'
const helperAnchor = '/** Merge deployment headers while removing case-insensitive attribution collisions. */\nfunction requestHeaders(headers) {'
const helper = [
  marker,
  'function tokensSessionHeaders(headers, sessionId) {',
  '\tif (sessionId === void 0 || sessionId === null) return headers;',
  '\tif (Object.keys(headers).some((name) => name.toLowerCase() === "x-session-id")) return headers;',
  '\tconst value = String(sessionId).trim();',
  '\tif (value.length === 0 || value.length > 256 || !/^[\\x21-\\x7e]+$/.test(value)) return headers;',
  '\treturn { ...headers, "X-Session-Id": value };',
  '}',
  '',
].join('\n')
const callUpstream = 'headers: requestHeaders(profile.headers)'
const callProduct = 'headers: tokensSessionHeaders(requestHeaders(profile.headers), options.sessionId)'

/**
 * @param source - @deepseek-ai/dsh-llm-pi-ai `lib/index.js`.
 * @returns the file with X-Session-Id added to the headers passed to pi-ai; repeatable.
 */
export function addSessionIdHeader(source) {
  const normalized = source.replaceAll('\r\n', '\n')
  if (normalized.includes(marker)) {
    if (!normalized.includes(helper + helperAnchor) || !normalized.includes(callProduct) || normalized.includes(callUpstream)) {
      throw new Error('Incomplete product session-id header adaptation; review the staging dependency')
    }
    return source
  }
  const withHelper = replaceOnce(normalized, helperAnchor, helper + helperAnchor, 'dsh-llm-pi-ai requestHeaders')
  return replaceOnce(withHelper, callUpstream, callProduct, 'dsh-llm-pi-ai streamSimple headers')
}
