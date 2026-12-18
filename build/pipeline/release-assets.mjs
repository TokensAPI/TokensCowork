#!/usr/bin/env node
/* ====================================================================
 * 0.8.x Release 附件（官方底座）
 *   node build/pipeline/release-assets.mjs --version <版本> --from <目录> --out <目录> [--targets win-x64,mac-arm64,mac-x64]
 * --from 下每个 target 一个子目录（名字含 target 即可，如 CI 附件 rehearsal-win-x64-<版本>），
 * 内容是 build.mjs package 收集的产物（安装包、blockmap、zip、electron-builder 的 stable[-mac].yml）。
 *
 * 输出（文件名除版本号外各版一致，增量更新按「把新版本号换成旧版本号」推出旧 blockmap，T0127）：
 *   TokensCowork-<v>-win-x64.exe / .exe.blockmap            Windows 安装包（签名与否同名）
 *   TokensCowork-<v>-mac-<arch>.zip / .zip.blockmap / .dmg   macOS 更新包与安装镜像
 *   TokensCowork-<v>-<target>.yml                            该平台的 electron-builder 更新清单（文件名改写成上面的名字）
 *   TokensCowork-<v>-windows-amd64-installer.exe             0.7.x 更新插件认的旧名安装包（0.7 → 0.8 直升）
 *   TokensCowork-<v>-macos-arm64-installer.dmg / -macos-amd64-installer.dmg
 *   TokensCowork-<v>-plugins.json                           下载页的内置插件清单
 *   TokensCowork-<v>-SHA256SUMS.txt                          以上全部文件
 * 清单里每个文件的 sha512 / size 都与输出文件核对；版本号必须等于 --version。
 * ==================================================================== */
import { createHash } from 'node:crypto'
import { copyFileSync, createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { buildPluginManifest } from '../../scripts/generate-plugin-manifest.mjs'
import { readProduct, root } from './paths.mjs'

export const TARGETS = {
  'win-x64': { kind: 'win', legacy: 'windows-amd64-installer.exe' },
  'mac-arm64': { kind: 'mac', legacy: 'macos-arm64-installer.dmg' },
  'mac-x64': { kind: 'mac', legacy: 'macos-amd64-installer.dmg' },
}

/** 正式文件名（不含 -unsigned 等构建后缀，签名前后一致）。 */
export function releaseNames(product, version, target) {
  const base = `${product}-${version}-${target}`
  return target === 'win-x64'
    ? { installer: `${base}.exe`, blockmap: `${base}.exe.blockmap`, feed: `${base}.yml`, legacy: `${product}-${version}-${TARGETS[target].legacy}` }
    : { zip: `${base}.zip`, blockmap: `${base}.zip.blockmap`, dmg: `${base}.dmg`, dmgBlockmap: `${base}.dmg.blockmap`, feed: `${base}.yml`,
        legacy: `${product}-${version}-${TARGETS[target].legacy}` }
}

const digest = (path, algorithm, encoding) => new Promise((done, fail) => {
  const hash = createHash(algorithm)
  createReadStream(path).on('data', chunk => hash.update(chunk)).on('end', () => done(hash.digest(encoding))).on('error', fail)
})

/**
 * electron-builder 更新清单（js-yaml 输出的子集）：顶层 `key: value`、`files:` 下 `- key: value` 列表；
 * 值可以是 plain / 单引号 / 双引号，或 `>-` 折叠到下一行。其他写法直接报错。
 */
export function parseFeed(text) {
  const lines = text.split(/\r?\n/u)
  const feed = { files: [] }
  const unquote = raw => {
    const value = raw.trim()
    if (value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1).replaceAll("''", "'")
    if (value.startsWith('"') && value.endsWith('"')) return JSON.parse(value)
    return value
  }
  let entry
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (line.trim() === '' || line.trimStart().startsWith('#')) continue
    const match = /^(\s*)(- )?([A-Za-z0-9]+):(?: (.*))?$/u.exec(line)
    if (!match) throw new Error(`update feed line ${i + 1} is not a key: value line`)
    const [, indent, dash, key, rest = ''] = match
    let value = rest
    if (/^>-?$/u.test(value.trim())) {
      const folded = []
      while (i + 1 < lines.length && /^\s+\S/u.test(lines[i + 1]) && lines[i + 1].search(/\S/u) > indent.length + (dash ? 2 : 0)) folded.push(lines[++i].trim())
      value = folded.join(' ')
    } else value = unquote(value)
    if (indent === '' && !dash) {
      if (key === 'files') { if (value !== '') throw new Error('update feed files must be a list'); continue }
      entry = undefined
      feed[key] = value
    } else if (dash) {
      entry = { [key]: value }
      feed.files.push(entry)
    } else if (entry) entry[key] = value
    else throw new Error(`update feed line ${i + 1} is indented outside files`)
  }
  return feed
}

const scalar = value => /^[A-Za-z0-9._/+=-]+$/u.test(String(value)) && !/^\d/u.test(String(value)) ? String(value) : `'${String(value).replaceAll("'", "''")}'`
const number = (value, label) => { if (!/^\d+$/u.test(String(value))) throw new Error(`update feed ${label} is not a number`); return String(value) }

/**
 * electron-builder 清单里引用的文件名换成正式名并重写（同一子集），核对版本；
 * stagingPercentage 不许出现（灰度由市场决定）。
 */
export function rewriteFeed(text, version, renames) {
  const feed = parseFeed(text)
  if (feed.version !== version) throw new Error(`update feed version ${feed.version ?? '(none)'} differs from ${version}`)
  if (feed.stagingPercentage !== undefined) throw new Error('update feed must not carry stagingPercentage (the market decides the rollout)')
  if (feed.files.length === 0) throw new Error('update feed lists no files')
  const rename = name => {
    const renamed = renames.get(name)
    if (renamed === undefined) throw new Error(`update feed references ${name}, which is not among the collected artifacts`)
    return renamed
  }
  const out = [`version: ${scalar(version)}`, 'files:']
  for (const file of feed.files) {
    out.push(`  - url: ${scalar(rename(file.url))}`, `    sha512: ${scalar(file.sha512)}`, `    size: ${number(file.size, 'size')}`)
    if (file.blockMapSize !== undefined) out.push(`    blockMapSize: ${number(file.blockMapSize, 'blockMapSize')}`)
    if (file.isAdminRightsRequired !== undefined) out.push(`    isAdminRightsRequired: ${file.isAdminRightsRequired === 'true' ? 'true' : 'false'}`)
  }
  if (feed.path !== undefined) out.push(`path: ${scalar(rename(feed.path))}`)
  if (feed.sha512 !== undefined) out.push(`sha512: ${scalar(feed.sha512)}`)
  if (feed.releaseDate !== undefined) out.push(`releaseDate: ${scalar(feed.releaseDate)}`)
  return `${out.join('\n')}\n`
}

/** 清单里每个文件的 sha512 / size 与输出文件一致。 */
export async function verifyFeed(text, dir) {
  const { files } = parseFeed(text)
  if (files.length === 0) throw new Error('update feed has no files entries')
  for (const { url, sha512, size } of files) {
    const path = join(dir, url)
    if (!existsSync(path)) throw new Error(`update feed file ${url} is missing`)
    if (statSync(path).size !== Number(size)) throw new Error(`${url}: size differs from the update feed`)
    if (await digest(path, 'sha512', 'base64') !== sha512) throw new Error(`${url}: sha512 differs from the update feed`)
  }
  return files.map(file => file.url)
}

function only(dir, predicate, label) {
  const found = readdirSync(dir).filter(predicate)
  if (found.length !== 1) throw new Error(`${dir}: expected one ${label}, found ${found.length ? found.join(', ') : 'none'}`)
  return found[0]
}

/** 一个 target 的产物目录 → 输出目录里的正式附件；返回写出的文件名。 */
export async function assembleTarget({ product, version, target, from, out }) {
  const names = releaseNames(product, version, target)
  const renames = new Map()
  const copies = []
  const take = (source, name) => { renames.set(source, name); copies.push([source, name]) }
  let feedSource
  if (TARGETS[target].kind === 'win') {
    const exe = only(from, name => name.endsWith('.exe'), 'Windows installer')
    if (!existsSync(join(from, `${exe}.blockmap`))) throw new Error(`${exe}.blockmap is missing`)
    take(exe, names.installer)
    take(`${exe}.blockmap`, names.blockmap)
    feedSource = only(from, name => /^(?:stable|latest)\.yml$/u.test(name), 'Windows update feed (stable.yml)')
  } else {
    const zip = only(from, name => name.endsWith('.zip'), 'macOS update ZIP')
    const dmg = only(from, name => name.endsWith('.dmg'), 'macOS DMG')
    if (!existsSync(join(from, `${zip}.blockmap`))) throw new Error(`${zip}.blockmap is missing`)
    take(zip, names.zip)
    take(`${zip}.blockmap`, names.blockmap)
    take(dmg, names.dmg)
    if (existsSync(join(from, `${dmg}.blockmap`))) take(`${dmg}.blockmap`, names.dmgBlockmap)
    feedSource = only(from, name => /^(?:stable|latest)-mac\.yml$/u.test(name), 'macOS update feed (stable-mac.yml)')
  }
  const feed = rewriteFeed(readFileSync(join(from, feedSource), 'utf8'), version, renames)
  for (const [source, name] of copies) copyFileSync(join(from, source), join(out, name))
  writeFileSync(join(out, names.feed), feed)
  await verifyFeed(feed, out)
  copyFileSync(join(out, TARGETS[target].kind === 'win' ? names.installer : names.dmg), join(out, names.legacy))
  return [...copies.map(([, name]) => name), names.feed, names.legacy]
}

// 0.8 uses the official desktop package list. The legacy updater is still
// pinned for upgrade tests, but it is no longer installed in the application.
function bundledPlugins(name, version) {
  const { product, plugins, officialBase } = readProduct()
  const market = JSON.parse(readFileSync(resolve(root, officialBase.market.source, 'package.json'), 'utf8'))
  if (market.name !== officialBase.market.package) throw new Error('market package name differs from product.json')
  const manifest = buildPluginManifest({
    product: { name, version },
    plugins: plugins.filter(plugin => plugin.officialBase === 'builtin')
      .map(plugin => ({ ...plugin, enabledByDefault: true })),
  })
  manifest.plugins.push({
    id: officialBase.market.directory,
    name: '插件市场',
    description: '浏览、安装和管理 TokensCowork 插件，查看版本兼容性。',
    package: market.name,
    version: market.version,
    homepage: `https://github.com/${product.repository}`,
  })
  return manifest
}

export async function assembleRelease({ product, version, from, out, targets = Object.keys(TARGETS) }) {
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.test(version)) throw new Error(`invalid version ${version}`)
  rmSync(out, { recursive: true, force: true })
  mkdirSync(out, { recursive: true })
  const directories = readdirSync(from).filter(name => statSync(join(from, name)).isDirectory())
  const written = []
  for (const target of targets) {
    if (!Object.hasOwn(TARGETS, target)) throw new Error(`unknown target ${target}`)
    // rehearsal-mac-x64-… must not match mac-x64 inside other names; the target is a whole dash-separated segment.
    const dir = directories.filter(name => new RegExp(`(?:^|-)${target}(?:-|$)`, 'u').test(name))
    if (dir.length !== 1) throw new Error(`${from}: expected one directory for ${target}, found ${dir.length ? dir.join(', ') : 'none'}`)
    written.push(...await assembleTarget({ product, version, target, from: join(from, dir[0]), out }))
  }
  const plugins = `${product}-${version}-plugins.json`
  writeFileSync(join(out, plugins), JSON.stringify(bundledPlugins(product, version), null, 2) + '\n')
  written.push(plugins)
  const sums = `${product}-${version}-SHA256SUMS.txt`
  const lines = []
  for (const name of written.sort()) lines.push(`${await digest(join(out, name), 'sha256', 'hex')}  ${name}`)
  writeFileSync(join(out, sums), `${lines.join('\n')}\n`)
  return [...written, sums].sort()
}

if (import.meta.main) {
  const { values } = parseArgs({ options: {
    version: { type: 'string' }, from: { type: 'string' }, out: { type: 'string' }, targets: { type: 'string' },
  } })
  const product = readProduct().product.name
  const files = await assembleRelease({ product, version: values.version, from: resolve(values.from), out: resolve(values.out),
    ...(values.targets ? { targets: values.targets.split(',') } : {}) })
  for (const name of files) console.log(`${String(statSync(join(resolve(values.out), name)).size).padStart(12)}  ${basename(name)}`)
}
