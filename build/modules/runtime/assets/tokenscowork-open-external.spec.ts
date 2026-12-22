import { describe, expect, it, vi } from 'vitest'
import { allowedExternalUrl, createTokensCoworkOpenExternalChannel, TOKENSCOWORK_OPEN_EXTERNAL } from '../src/tokenscowork-open-external.ts'
import type { DesktopHostChild } from '../src/host-process.ts'

const child = {} as DesktopHostChild
const host = { fail: () => {}, stopping: () => false }

describe('TokensCowork open-external channel', () => {
  it('accepts HTTPS and loopback HTTP only', () => {
    expect(allowedExternalUrl('https://tokensapi.ai/desktop-auth?port=1')).toBe('https://tokensapi.ai/desktop-auth?port=1')
    expect(allowedExternalUrl('http://127.0.0.1:3000/x')).toBe('http://127.0.0.1:3000/x')
    expect(allowedExternalUrl('http://localhost/x')).toBe('http://localhost/x')
    expect(allowedExternalUrl('http://[::1]:8/x')).toBe('http://[::1]:8/x')
    for (const bad of ['http://tokensapi.ai/', 'file:///C:/Windows/System32/calc.exe', 'javascript:alert(1)', 'dsh://x', 'not a url', undefined]) {
      expect(allowedExternalUrl(bad)).toBeUndefined()
    }
  })

  it('opens an allowed address and claims only its own messages', async () => {
    const open = vi.fn(async () => {})
    const receive = createTokensCoworkOpenExternalChannel(open).attach(child, host)
    expect(receive({ type: 'ready', url: 'http://127.0.0.1:1/' })).toBe(false)
    expect(receive({ type: TOKENSCOWORK_OPEN_EXTERNAL, url: 'https://tokensapi.ai/login' })).toBe(true)
    await vi.waitFor(() => { expect(open).toHaveBeenCalledWith('https://tokensapi.ai/login') })
  })

  it('refuses other schemes without opening anything', async () => {
    const open = vi.fn(async () => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const receive = createTokensCoworkOpenExternalChannel(open).attach(child, host)
    expect(receive({ type: TOKENSCOWORK_OPEN_EXTERNAL, url: 'file:///etc/passwd' })).toBe(true)
    await new Promise(resolve => setTimeout(resolve, 5))
    expect(open).not.toHaveBeenCalled()
    error.mockRestore()
  })
})
