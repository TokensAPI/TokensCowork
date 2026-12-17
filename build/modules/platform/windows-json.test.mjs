import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { harnessDir } from '../../pipeline/paths.mjs'
import platform from './overlays.mjs'

const overlay = platform.find(item => item.id === 'platform.windows-json')
const root = harnessDir()
test('Windows helpers and protocol tests use the patched JSON package in each target', {
  skip: !existsSync(resolve(root, overlay.files.protocol)) && 'deepseek-harness not checked out',
}, () => {
  const input = Object.fromEntries(Object.entries(overlay.files).map(([key, path]) =>
    [key, readFileSync(resolve(root, path), 'utf8')]))
  const { protocol, animator, ...locks } = overlay.apply(input)
  assert.ok(protocol.includes('<TargetFrameworks>net48;net10.0</TargetFrameworks>'))
  for (const project of [protocol, animator]) assert.ok(project.includes('Include="System.Text.Json" Version="11.0.1"'))
  for (const [key, text] of Object.entries(locks)) {
    const groups = JSON.parse(text).dependencies
    if (key === 'protocolLock') assert.ok(groups['net10.0'])
    const entries = Object.values(groups).map(group => group['System.Text.Json']).filter(Boolean)
    assert.ok(entries.length > 0, key)
    for (const entry of entries) assert.equal(entry.resolved, '11.0.1', key)
  }
  assert.throws(() => overlay.apply({ ...input, protocolLock: locks.protocolLock }), /System.Text.Json/)
})
