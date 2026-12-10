import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { isMajorUpdate, releasePageUrl, TokensCoworkUpdatePrompts, viewNotesLabel } from '../src/tokenscowork-update-prompt.ts'

const dirs: string[] = []
const file = () => {
  const dir = mkdtempSync(join(tmpdir(), 'tcw-prompts-'))
  dirs.push(dir)
  return join(dir, 'tokenscowork-update-prompts.json')
}
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

describe('TokensCowork update reminders', () => {
  it('calls a change of the first or second number a big update', () => {
    expect(isMajorUpdate('0.8.1', '0.9.0')).toBe(true)
    expect(isMajorUpdate('0.7.24', '0.8.0')).toBe(true)
    expect(isMajorUpdate('0.8.1', '1.0.0')).toBe(true)
    expect(isMajorUpdate('0.8.1', '0.8.2')).toBe(false)
    expect(isMajorUpdate('0.8.0-alpha.0.20261210.80', '0.8.1')).toBe(false)
    expect(isMajorUpdate('0.8.1', 'garbage')).toBe(false)
  })

  it('prompts once per big version, also across restarts', () => {
    const path = file()
    const prompts = new TokensCoworkUpdatePrompts(path)
    expect(prompts.shouldPrompt('0.8.1', '0.8.2')).toBe(false)
    expect(prompts.shouldPrompt('0.8.1', '0.9.0')).toBe(true)
    prompts.remember('0.9.0')
    expect(prompts.shouldPrompt('0.8.1', '0.9.0')).toBe(false)
    expect(new TokensCoworkUpdatePrompts(path).shouldPrompt('0.8.1', '0.9.0')).toBe(false)
    expect(new TokensCoworkUpdatePrompts(path).shouldPrompt('0.8.1', '0.10.0')).toBe(true)
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ version: 1, promptedVersions: ['0.9.0'] })
  })

  it('names the release page and the button in the UI language', () => {
    expect(releasePageUrl('0.9.0')).toMatch(/\/releases\/tag\/v0\.9\.0$/u)
    expect(viewNotesLabel('zh-CN')).toBe('查看完整说明')
    expect(viewNotesLabel('en')).toBe('View full notes')
  })
})
