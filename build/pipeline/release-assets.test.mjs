// 0.8.x Release 附件组装：正式文件名、清单改写与核对、0.7 旧名安装包、SHA256SUMS。
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { builtinPackages, readProduct } from './paths.mjs'
import { assembleRelease, parseFeed, rewriteFeed } from './release-assets.mjs'

const V = '0.8.0-alpha.0.20261210.80'
const sha512 = data => createHash('sha512').update(data).digest('base64')
const sha256 = data => createHash('sha256').update(data).digest('hex')

function target(root, dir, files, feedName, feedFiles, extra = '') {
  const at = join(root, dir)
  mkdirSync(at, { recursive: true })
  for (const [name, data] of Object.entries(files)) writeFileSync(join(at, name), data)
  const entries = feedFiles.map(name => `  - url: ${name}\n    sha512: ${sha512(files[name])}\n    size: ${Buffer.byteLength(files[name])}\n`).join('')
  writeFileSync(join(at, feedName), `version: ${V}\nfiles:\n${entries}path: ${feedFiles[0]}\nsha512: ${sha512(files[feedFiles[0]])}\nreleaseDate: '2026-12-10T08:00:00.000Z'\n${extra}`)
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'tcw-release-'))
  const from = join(root, 'in')
  const exe = `TokensCowork-${V}-win-x64-unsigned.exe`
  target(from, `rehearsal-win-x64-${V}`, { [exe]: 'win installer', [`${exe}.blockmap`]: 'win map', 'packaged-verify.json': '[]' }, 'stable.yml', [exe])
  for (const arch of ['arm64', 'x64']) {
    const zip = `TokensCowork-${V}-mac-${arch}.zip`, dmg = `TokensCowork-${V}-mac-${arch}.dmg`
    target(from, `rehearsal-mac-${arch}-${V}`, { [zip]: `zip ${arch}`, [`${zip}.blockmap`]: `map ${arch}`, [dmg]: `dmg ${arch}` }, 'stable-mac.yml', [zip, dmg])
  }
  return { root, from, out: join(root, 'out') }
}

test('assembles the release: stable names per target, rewritten feeds, 0.7 installer names, checksums', async () => {
  const { root, from, out } = fixture()
  try {
    const files = await assembleRelease({ product: 'TokensCowork', version: V, from, out })
    const expected = [
      `TokensCowork-${V}-SHA256SUMS.txt`, `TokensCowork-${V}-plugins.json`,
      `TokensCowork-${V}-mac-arm64.dmg`, `TokensCowork-${V}-mac-arm64.yml`, `TokensCowork-${V}-mac-arm64.zip`, `TokensCowork-${V}-mac-arm64.zip.blockmap`,
      `TokensCowork-${V}-mac-x64.dmg`, `TokensCowork-${V}-mac-x64.yml`, `TokensCowork-${V}-mac-x64.zip`, `TokensCowork-${V}-mac-x64.zip.blockmap`,
      `TokensCowork-${V}-macos-amd64-installer.dmg`, `TokensCowork-${V}-macos-arm64-installer.dmg`,
      `TokensCowork-${V}-win-x64.exe`, `TokensCowork-${V}-win-x64.exe.blockmap`, `TokensCowork-${V}-win-x64.yml`,
      `TokensCowork-${V}-windows-amd64-installer.exe`,
    ].sort()
    assert.deepEqual(files, expected)
    assert.deepEqual(readdirSync(out).sort(), expected)
    const manifestName = `TokensCowork-${V}-plugins.json`
    const rawManifest = readFileSync(join(out, manifestName), 'utf8')
    const manifest = JSON.parse(rawManifest)
    assert.equal(manifest.product, 'TokensCowork')
    assert.equal(manifest.version, V)
    const { productBundle } = readProduct().officialBase
    assert.deepEqual(manifest.plugins.map(plugin => plugin.package),
      builtinPackages().filter(name => name !== productBundle.package))
    assert.ok(manifest.plugins.every(plugin => plugin.version && plugin.name && plugin.description))
    const win = parseFeed(readFileSync(join(out, `TokensCowork-${V}-win-x64.yml`), 'utf8'))
    assert.equal(win.version, V)
    assert.deepEqual(win.files.map(file => file.url), [`TokensCowork-${V}-win-x64.exe`])
    assert.equal(win.path, `TokensCowork-${V}-win-x64.exe`)
    assert.equal(win.files[0].sha512, sha512('win installer'))
    const mac = parseFeed(readFileSync(join(out, `TokensCowork-${V}-mac-x64.yml`), 'utf8'))
    assert.deepEqual(mac.files.map(file => file.url), [`TokensCowork-${V}-mac-x64.zip`, `TokensCowork-${V}-mac-x64.dmg`])
    assert.equal(readFileSync(join(out, `TokensCowork-${V}-windows-amd64-installer.exe`), 'utf8'), 'win installer')
    assert.equal(readFileSync(join(out, `TokensCowork-${V}-macos-amd64-installer.dmg`), 'utf8'), 'dmg x64')
    // 0.7.x 更新插件（tokens_DshVersionUpdates_code）按旧名选安装包：三个平台都要选中旧名附件。
    const plugin = join(import.meta.dirname, '../../plugins/tokens_DshVersionUpdates_code/download.js')
    if (existsSync(plugin)) {
      const { selectInstallerAsset } = await import(pathToFileURL(plugin).href)
      const assets = files.map(name => ({ name, url: `https://example.invalid/${name}`, size: 1, digest: null }))
      assert.equal(selectInstallerAsset(assets, 'win32', 'x64')?.name, `TokensCowork-${V}-windows-amd64-installer.exe`)
      assert.equal(selectInstallerAsset(assets, 'darwin', 'arm64')?.name, `TokensCowork-${V}-macos-arm64-installer.dmg`)
      assert.equal(selectInstallerAsset(assets, 'darwin', 'x64')?.name, `TokensCowork-${V}-macos-amd64-installer.dmg`)
    }
    const sums = readFileSync(join(out, `TokensCowork-${V}-SHA256SUMS.txt`), 'utf8')
    assert.match(sums, new RegExp(`^${sha256('win installer')}  TokensCowork-${V}-windows-amd64-installer\\.exe$`, 'mu'))
    assert.ok(sums.trim().split('\n').includes(`${sha256(rawManifest)}  ${manifestName}`))
    assert.equal(sums.trim().split('\n').length, expected.length - 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('refuses a feed for another version, with stagingPercentage, or naming files that were not collected', () => {
  const renames = new Map([['a.exe', 'b.exe']])
  const feed = version => `version: ${version}\nfiles:\n  - url: a.exe\n    sha512: x\n    size: 1\npath: a.exe\n`
  assert.throws(() => rewriteFeed(feed('0.8.0'), '0.8.1', renames), /differs from 0\.8\.1/u)
  assert.throws(() => rewriteFeed(`${feed('0.8.1')}stagingPercentage: 50\n`, '0.8.1', renames), /stagingPercentage/u)
  assert.throws(() => rewriteFeed(feed('0.8.1'), '0.8.1', new Map()), /not among the collected/u)
  assert.match(rewriteFeed(feed('0.8.1'), '0.8.1', renames), /^ {2}- url: b\.exe$/mu)
})

test('reads folded and quoted values as electron-builder may write them', () => {
  const feed = parseFeed("version: '0.8.1'\nfiles:\n  - url: >-\n      TokensCowork-0.8.1-win-x64.exe\n    sha512: \"abc==\"\n    size: 12\n    blockMapSize: 3\npath: >-\n  TokensCowork-0.8.1-win-x64.exe\n")
  assert.deepEqual(feed, { files: [{ url: 'TokensCowork-0.8.1-win-x64.exe', sha512: 'abc==', size: '12', blockMapSize: '3' }], version: '0.8.1', path: 'TokensCowork-0.8.1-win-x64.exe' })
})

test('a size or checksum that does not match the file stops the release', async () => {
  const { root, from, out } = fixture()
  try {
    const dir = join(from, `rehearsal-win-x64-${V}`)
    writeFileSync(join(dir, `TokensCowork-${V}-win-x64-unsigned.exe`), 'tampered installer')
    await assert.rejects(assembleRelease({ product: 'TokensCowork', version: V, from, out, targets: ['win-x64'] }), /differs from the update feed/u)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
