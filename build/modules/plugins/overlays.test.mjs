import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { gzipSync } from 'node:zlib'
import { importArtifact } from './overlays.mjs'

/** npm 形状的 tarball：文件都在 package/ 下。 */
function makeTarball(t, files) {
  const dir = mkdtempSync(join(tmpdir(), 'npm-tgz-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(dir, 'package', path, '..'), { recursive: true })
    writeFileSync(join(dir, 'package', path), content)
  }
  execFileSync('tar', ['-cf', 'out.tar', 'package'], { cwd: dir })
  return gzipSync(readFileSync(join(dir, 'out.tar')))
}

const manifest = { name: 'dsh-tokensapi-ui', version: '0.2.32-rc.1', main: 'lib/index.js', exports: { '.': './lib/index.js', './package.json': './package.json' }, files: ['lib', 'cordis.patch.yml'] }
const files = { 'package.json': JSON.stringify(manifest), 'lib/index.js': 'export {}', 'cordis.patch.yml': '- insert: []', 'src/ignored.ts': '' }

function setup(t, bytes, overrides = {}) {
  const base = mkdtempSync(join(tmpdir(), 'tcw-base-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const plugin = {
    id: 'dsh-tokensapi-ui', package: manifest.name, version: manifest.version,
    artifact: { type: 'npm-tgz', url: 'https://example.test/ui.tgz', sha256: createHash('sha256').update(bytes).digest('hex'), ...overrides },
  }
  let calls = 0
  const fetchImpl = async () => { calls += 1; return { ok: true, status: 200, arrayBuffer: async () => bytes } }
  return { base, plugin, fetchImpl, target: join(base, 'stage/pkg'), calls: () => calls }
}

test('imports the published files of a checksum-verified npm tarball and caches it', async t => {
  const bytes = makeTarball(t, files)
  const integrity = `sha512-${createHash('sha512').update(bytes).digest('base64')}`
  const { base, plugin, fetchImpl, target, calls } = setup(t, bytes, { integrity })
  await importArtifact(plugin, target, { base, fetchImpl })
  assert.ok(existsSync(join(target, 'lib/index.js')))
  assert.ok(existsSync(join(target, 'cordis.patch.yml')))
  assert.ok(!existsSync(join(target, 'src')))
  await importArtifact(plugin, target, { base, fetchImpl })
  assert.equal(calls(), 1, 'second import reads the verified cache')
})

test('rejects a tarball whose sha256 or integrity differs', async t => {
  const bytes = makeTarball(t, files)
  const bad = setup(t, bytes, { sha256: '0'.repeat(64) })
  await assert.rejects(importArtifact(bad.plugin, bad.target, bad), /sha256/u)
  const badIntegrity = setup(t, bytes, { integrity: 'sha512-AAAA' })
  await assert.rejects(importArtifact(badIntegrity.plugin, badIntegrity.target, badIntegrity), /integrity/u)
  assert.ok(!existsSync(bad.target))
})

test('copies files entries given as globs (session-log locale/*.json)', async t => {
  const globbed = { ...manifest, files: ['lib', 'locale/*.json', 'docs/**/*.md'] }
  const bytes = makeTarball(t, { ...files, 'package.json': JSON.stringify(globbed), 'locale/en.json': '{}', 'locale/zh.json': '{}',
    'locale/notes.txt': '', 'locale/sub/x.json': '{}', 'docs/a/b.md': '', 'docs/c.md': '' })
  const { base, plugin, fetchImpl, target } = setup(t, bytes)
  await importArtifact(plugin, target, { base, fetchImpl })
  for (const path of ['locale/en.json', 'locale/zh.json', 'docs/a/b.md', 'docs/c.md']) assert.ok(existsSync(join(target, path)), path)
  for (const path of ['locale/notes.txt', 'locale/sub/x.json', 'cordis.patch.yml']) assert.ok(!existsSync(join(target, path)), path)
})

test('rejects a tarball without its built entry or with another version', async t => {
  const noLib = makeTarball(t, Object.fromEntries(Object.entries(files).filter(([path]) => path !== 'lib/index.js')))
  const missing = setup(t, noLib)
  await assert.rejects(importArtifact(missing.plugin, missing.target, missing), /lib\/index\.js/u)
  const other = makeTarball(t, { ...files, 'package.json': JSON.stringify({ ...manifest, version: '0.2.31' }) })
  const wrong = setup(t, other)
  await assert.rejects(importArtifact(wrong.plugin, wrong.target, wrong), /0\.2\.31/u)
})
