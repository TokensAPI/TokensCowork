/**
 * How the console shows a Key: 「sk-abcd…uvwxyz」 (the first four and last six characters after
 * `sk-`); a short value keeps only its first two. The full value is only ever copied, never drawn.
 * The market masks the Keys its pickers search the same way (services/keys.js maskKey).
 * @param {string | null | undefined} value
 * @returns {string}
 */
export function maskKey(value) {
  if (!value) return ''
  const prefix = value.startsWith('sk-') ? 'sk-' : ''
  const body = value.slice(prefix.length)
  return body.length > 12 ? `${prefix}${body.slice(0, 4)}…${body.slice(-6)}` : `${prefix}${body.slice(0, 2)}…`
}
