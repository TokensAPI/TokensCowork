// package-env：Windows 打包配置带上产品选定的 7z 压缩级别，且该级别是上游接受的档位。
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { WINDOWS_COMPRESSION_LEVEL, writePackageEnvironment } from './package-env.mjs'

test('the Windows package environment selects compression level 7', () => {
  assert.equal(WINDOWS_COMPRESSION_LEVEL, '7')
  const stage = mkdtempSync(join(tmpdir(), 'tcw-package-env-'))
  try {
    mkdirSync(join(stage, 'apps/desktop'), { recursive: true })
    const product = { product: { appId: 'com.example.app' } }
    const env = writePackageEnvironment({ product, stage, platform: 'win32', environment: {} })
    const text = readFileSync(env.path, 'utf8')
    assert.match(text, /^DSH_DESKTOP_WINDOWS_COMPRESSION_LEVEL='7'$/mu)
    assert.equal(env.signing, 'unsigned')
    env.cleanup()
    assert.equal(existsSync(env.path), false)
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
})
