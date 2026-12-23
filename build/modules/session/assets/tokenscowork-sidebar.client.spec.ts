// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import type { ISessions, SessionBinding } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { SidebarSessionView } from '../src/client/session-view.ts'

it('ignores only a retired view releasing its own pending reference', async () => {
  const id = 'pending' as SessionId
  const released = new Error(`Session reference "${id}" is released`)
  const report = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    for (const failure of [undefined, released, new Error('opening failed')]) {
      const pending = Promise.withResolvers<SessionBinding>()
      const release = vi.fn(() => pending.reject(failure ?? released))
      const sessions = { retain: () => ({ ready: pending.promise, release }) } as unknown as ISessions
      const view = new SidebarSessionView(id, sessions, () => {}, () => {})
      if (failure === released) pending.reject(failure)
      else view.retire()
      await expect(view.reference.ready).rejects.toBe(failure ?? released)
      if (failure) expect(report).toHaveBeenCalledWith('Sidebar Session opening failed:', failure)
      else expect(report).not.toHaveBeenCalled()
      view.dispose()
      expect(release).toHaveBeenCalledOnce()
      report.mockClear()
    }
  } finally {
    report.mockRestore()
  }
})
