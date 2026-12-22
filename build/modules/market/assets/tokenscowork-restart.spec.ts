import { describe, expect, it, vi } from 'vitest'
import { createTokensCoworkRestartChannel, TOKENSCOWORK_RESTART_REQUEST } from '../src/tokenscowork-restart.ts'
import type { DesktopHostChild } from '../src/host-process.ts'

const child = {} as DesktopHostChild
const host = { fail: () => {}, stopping: () => false }

function channel(confirm: () => Promise<boolean>, quitting = () => false) {
  const relaunch = vi.fn()
  const receive = createTokensCoworkRestartChannel({ quitting, confirm, relaunch }).attach(child, host)
  return { receive, relaunch }
}

describe('TokensCowork restart channel', () => {
  it('claims only restart requests', () => {
    const { receive } = channel(async () => true)
    expect(receive({ type: 'ready', url: 'http://127.0.0.1:1/' })).toBe(false)
    expect(receive('restart')).toBe(false)
    expect(receive({ type: TOKENSCOWORK_RESTART_REQUEST })).toBe(true)
  })

  it('relaunches after the quit confirmation approves', async () => {
    const { receive, relaunch } = channel(async () => true)
    receive({ type: TOKENSCOWORK_RESTART_REQUEST })
    await vi.waitFor(() => { expect(relaunch).toHaveBeenCalledTimes(1) })
  })

  it('does nothing when the person cancels or the application is already quitting', async () => {
    const cancelled = channel(async () => false)
    cancelled.receive({ type: TOKENSCOWORK_RESTART_REQUEST })
    const quitting = channel(async () => true, () => true)
    quitting.receive({ type: TOKENSCOWORK_RESTART_REQUEST })
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(cancelled.relaunch).not.toHaveBeenCalled()
    expect(quitting.relaunch).not.toHaveBeenCalled()
  })

  it('joins repeated requests into the open decision', async () => {
    let approve: (value: boolean) => void = () => {}
    const confirm = vi.fn(() => new Promise<boolean>((resolve) => { approve = resolve }))
    const { receive, relaunch } = channel(confirm)
    receive({ type: TOKENSCOWORK_RESTART_REQUEST })
    receive({ type: TOKENSCOWORK_RESTART_REQUEST })
    approve(true)
    await vi.waitFor(() => { expect(relaunch).toHaveBeenCalledTimes(1) })
    expect(confirm).toHaveBeenCalledTimes(1)
  })
})
