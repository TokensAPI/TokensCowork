#!/usr/bin/env node
/* ====================================================================
 * 安装包核对（只读，不运行应用）
 * 用法：node build/pipeline/packaged-verify.mjs <打包输出目录> --target win-x64|mac-arm64|mac-x64
 *       [--version <构建版本>] [--json <报告路径>]
 * 打包输出目录是官方打包脚本的 artifacts / unsigned-artifacts，里面同时有
 * 安装包、blockmap / zip，以及 electron-builder 留下的未压缩应用（与安装包同一载荷）。
 * 核对：名称与应用标识、Electron 包名、版本、内置插件与版本、产品 bundle 关掉的服务行、
 * 无强制更新策略、更新源、用户可见处无「DeepSeek Harness」、增量更新所需文件。
 * ==================================================================== */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { execFileSync } from 'node:child_process'
import { checkBuiltinCompatibility } from './builtin-compatibility.mjs'
import { builtinPackages, readProduct } from './paths.mjs'

/* ----------------------------- asar ----------------------------- */

/** 最小只读 asar 读取器：头部是 Chromium pickle 包着的 JSON 目录树。 */
export function openAsar(path) {
  const buffer = readFileSync(path)
  const headerSize = buffer.readUInt32LE(4)
  const jsonSize = buffer.readUInt32LE(12)
  const header = JSON.parse(buffer.toString('utf8', 16, 16 + jsonSize))
  const base = 8 + headerSize
  const entry = name => name.split('/').filter(Boolean).reduce((node, part) => node?.files?.[part], header)
  return {
    has: name => entry(name) !== undefined,
    list(prefix = '') {
      const out = []
      const walk = (node, at) => {
        for (const [name, child] of Object.entries(node.files ?? {})) {
          const path = at ? `${at}/${name}` : name
          if (child.files) walk(child, path)
          else out.push(path)
        }
      }
      const start = entry(prefix)
      if (start !== undefined) walk(start, prefix)
      return out
    },
    read(name) {
      const node = entry(name)
      if (node === undefined || node.files) throw new Error(`asar: ${name} missing`)
      if (node.unpacked) return readFileSync(join(`${path}.unpacked`, ...name.split('/')))
      const offset = base + Number(node.offset)
      return buffer.subarray(offset, offset + node.size)
    },
  }
}

/* ----------------------------- 核对 ----------------------------- */

const files = dir => existsSync(dir) ? readdirSync(dir) : []

function locateApp(output, target) {
  if (target === 'win-x64') {
    const dir = join(output, 'win-unpacked')
    return { appDir: dir, resources: join(dir, 'resources') }
  }
  const folder = target === 'mac-arm64' ? 'mac-arm64' : 'mac'
  const app = files(join(output, folder)).find(name => name.endsWith('.app'))
  const appDir = join(output, folder, app ?? 'missing.app')
  return { appDir, resources: join(appDir, 'Contents/Resources') }
}

export function verifyPackage({ output, target, version, product = readProduct() }) {
  const checks = []
  const check = (name, ok, detail = '') => checks.push({ name, ok: Boolean(ok), detail: String(detail) })
  const name = product.product.name
  const listing = files(output)

  // 1. 安装包与增量更新文件
  if (target === 'win-x64') {
    const installer = listing.find(file => file.endsWith('.exe'))
    check('Windows installer', installer?.startsWith(`${name}-`), installer)
    check('NSIS blockmap (differential download)', installer && listing.includes(`${installer}.blockmap`), `${installer}.blockmap`)
  } else {
    const dmg = listing.find(file => file.endsWith('.dmg'))
    const zip = listing.find(file => file.endsWith('.zip'))
    check('macOS DMG', dmg?.startsWith(`${name}-`), dmg)
    check('macOS update ZIP (signed builds only)', zip !== undefined, zip ?? 'absent: unsigned build')
    if (zip !== undefined) check('ZIP blockmap (differential download)', listing.includes(`${zip}.blockmap`), `${zip}.blockmap`)
  }
  const feeds = listing.filter(file => /^(?:latest|stable|develop|nightly)(?:-mac)?\.yml$/u.test(file))
  // Windows ships the feed signed or not (updates.unsigned-windows-feed); macOS updates need the signed ZIP.
  const feedExpected = target === 'win-x64' || listing.some(file => file.endsWith('.zip'))
  const channelFeed = `${product.officialBase.updates.channel}${target === 'win-x64' ? '' : '-mac'}.yml`
  check('update feed metadata', feedExpected ? feeds.includes(channelFeed) : true,
    feeds.length ? feeds.join(', ') : `none (unsigned macOS build carries no update feed)`)

  // 2. 应用身份
  const { appDir, resources } = locateApp(output, target)
  check('unpacked application', existsSync(resources), relative(output, appDir))
  if (target === 'win-x64') {
    check('executable name', existsSync(join(appDir, `${name}.exe`)), `${name}.exe`)
    if (process.platform === 'win32' && existsSync(join(appDir, `${name}.exe`))) {
      const info = execFileSync('powershell.exe', ['-NoProfile', '-Command',
        `$v=(Get-Item -LiteralPath '${join(appDir, `${name}.exe`)}').VersionInfo; "$($v.ProductName)|$($v.FileDescription)|$($v.CompanyName)|$($v.FileVersion)"`],
      { encoding: 'utf8' }).trim()
      const [productName, description, company, fileVersion] = info.split('|')
      check('exe ProductName / FileDescription', productName === name && description === name, `${productName} / ${description} (${company}, ${fileVersion})`)
      check('exe metadata without DeepSeek (name, description, company)', !/DeepSeek/u.test(info), info)
      check('exe CompanyName is the product publisher', company === product.officialBase.publisher, company)
    }
  } else {
    const plist = readFileSync(join(appDir, 'Contents/Info.plist'), 'utf8')
    const value = key => new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`, 'u').exec(plist)?.[1]
    check('CFBundleIdentifier', value('CFBundleIdentifier') === product.product.appId, value('CFBundleIdentifier'))
    check('CFBundleName', value('CFBundleName') === name, value('CFBundleName'))
    check('Info.plist without DeepSeek Harness', !/DeepSeek Harness/u.test(plist))
  }

  const asarPath = join(resources, 'app.asar')
  check('app.asar', existsSync(asarPath))
  if (!existsSync(asarPath)) return checks
  const asar = openAsar(asarPath)
  const manifest = JSON.parse(asar.read('package.json').toString('utf8'))
  check('Electron package name (user data dir)', manifest.name === name, manifest.name)
  check('application id', manifest.dshDesktopAppId === product.product.appId, manifest.dshDesktopAppId)
  if (version) check('application version', manifest.version === version, manifest.version)
  check('no mandatory-update policy', manifest.dshMandatoryUpdatePolicy === undefined)
  const updateConfig = join(resources, 'app-update.yml')
  if (existsSync(updateConfig)) {
    const text = readFileSync(updateConfig, 'utf8')
    check('update feed origin', text.includes(new URL(product.officialBase.updates.origin).origin) && !/deepseek\.com/u.test(text), text.replace(/\s+/gu, ' '))
  } else {
    check('update feed origin', !feedExpected, 'no app-update.yml (unsigned macOS build: no automatic updates)')
  }

  // 3. 内置插件与产品 bundle
  const expected = {
    [product.officialBase.productBundle.package]: product.product.version,
    ...Object.fromEntries(product.plugins.filter(plugin => plugin.officialBase === 'builtin').map(plugin => [plugin.package, plugin.version])),
    [product.officialBase.market.package]: undefined,
  }
  for (const pkg of builtinPackages(product)) {
    const path = `dsh/node_modules/${pkg}/package.json`
    const shipped = asar.has(path) ? JSON.parse(asar.read(path).toString('utf8')).version : undefined
    check(`built-in ${pkg}`, shipped !== undefined && (expected[pkg] === undefined || shipped === expected[pkg]), shipped ?? 'missing')
  }
  const runtime = JSON.parse(asar.read('dsh/node_modules/@deepseek-ai/dsh-app-boot/package.json').toString('utf8')).version
  check('DSH runtime matches pin', runtime === product.harness.runtimeVersion, runtime)
  checks.push(...checkBuiltinCompatibility(product, pkg =>
    JSON.parse(asar.read(`dsh/node_modules/${pkg}/package.json`).toString('utf8'))))
  const bundlePatch = `dsh/node_modules/${product.officialBase.productBundle.package}/cordis.patch.yml`
  const disabled = asar.has(bundlePatch) ? [...asar.read(bundlePatch).toString('utf8').matchAll(/^- id: (\S+)\r?\n {2}disabled: true$/gmu)].map(m => m[1]) : []
  for (const row of ['desktop-product-telemetry', 'product-analytics', 'session-telemetry-otel', 'remote-config', 'plugin-package-inventory-deepseek', 'session-log-deepseek', 'llm-deepseek', 'llm-deepseek-account']) {
    check(`service row disabled: ${row}`, disabled.includes(row))
  }
  check('upstream repeat reminders only', asar.has(bundlePatch) && !disabled.includes('repeat-tool-reminder')
    && asar.has('dsh/node_modules/@deepseek-ai/dsh-repeat-tool-reminder/package.json')
    && !asar.has('dsh/node_modules/@tokens/dsh-loop-guard/package.json'))
  check('upstream remote component retained for web', asar.has(bundlePatch) && !disabled.includes('remote-connection')
    && asar.has('dsh/node_modules/@deepseek-ai/dsh-client-remote-connection/package.json'))
  const dsh = 'dsh/node_modules/@deepseek-ai/dsh-'
  for (const row of ['plugin-recommendations', 'client-ui-plugin-recommendations', 'ui-settings-account']) {
    check(`official service stays disabled: ${row}`, disabled.includes(row))
  }
  for (const row of ['action-cards', 'client-ui-action-cards', 'creation-recommendations', 'client-ui-creation-recommendations', 'deepseek-chat-import']) {
    check(`local feature available: ${row}`, !disabled.includes(row) && asar.has(dsh + row + '/package.json'))
  }
  const voice = dsh + 'experimental-voice-input-bundle/cordis.patch.yml'
  const speech = asar.has(voice) ? asar.read(voice).toString('utf8') : ''
  check('voice input is local only', speech.includes('defaultProvider: sensevoice-local')
    && !/speech-to-text-deepseek|deepseek-asr/u.test(speech))
  check('MCP settings available', asar.has(dsh + 'client-ui-connectors/package.json'))
  for (const preset of ['standard', 'chat', 'minimal', 'ptc', 'cordis']) {
    const path = dsh + `web-app/presets/${preset}.patch.yml`
    const text = asar.has(path) ? asar.read(path).toString('utf8') : ''
    check(`preset identity and native compaction: ${preset}`, text.includes('TokensCowork')
      && text.includes("name: '@deepseek-ai/dsh-compaction-basic'")
      && !/name: '@deepseek-ai\/dsh-compaction-basic'\s+config:\s+maxTokens:/u.test(text))
  }
  const main = asar.read('lib/main.js').toString('utf8')
  check('main bundles the built-in list', builtinPackages(product).every(pkg => main.includes(pkg)))
  check('main keeps the official Harness home (~/.dsh)', !main.includes('tokensCoworkDefaultHome') && !main.includes('migrateLegacyHome'))
  check('updater: Key and UI language on feed requests, single-range downloads, release notes',
    ['x-client-locale', 'TOKENSAPI_API_KEY', 'releaseNotes'].every(marker => main.includes(marker))
    && /isUseMultipleRangeRequest:\s*(?:false|!1)/u.test(main))
  check('main never claims dsh://',!main.includes("setAsDefaultProtocolClient('dsh')") && !main.includes('setAsDefaultProtocolClient("dsh")'))

  // 4. 只带本平台本架构的原生文件（platform.foreign-native-files）
  const own = { 'win-x64': 'win32-x64', 'mac-arm64': 'darwin-arm64', 'mac-x64': 'darwin-x64' }[target]
  const subdirs = prefix => [...new Set(asar.list(prefix).map(path => path.slice(prefix.length + 1).split('/')[0]))].sort()
  const prebuilds = subdirs('dsh/node_modules/@deepseek-ai/libreoffice-kit/frame-forwarding/prebuilds')
  check('frame-forwarding prebuilds: own platform only', prebuilds.length === 1 && prebuilds[0] === own, prebuilds.join(', ') || 'none')
  if (target === 'win-x64') {
    const conpty = asar.list('dsh/node_modules/node-pty/third_party/conpty').map(path => /\/(win10-[^/]+)\//u.exec(path)?.[1]).filter(Boolean)
    const architectures = [...new Set(conpty)].sort()
    check('node-pty ConPTY: x64 only', architectures.length === 1 && architectures[0] === 'win10-x64', architectures.join(', ') || 'none')
  }

  // 5. 用户可见文本：壳、窗口页面、网页前端
  const visible = [
    ...asar.list('lib').filter(path => /\.(?:c?js|html)$/u.test(path)),
    ...asar.list('renderer').filter(path => /\.(?:c?js|html)$/u.test(path)),
    ...asar.list('dsh/node_modules/@deepseek-ai/dsh-web-frontend/dist').filter(path => /\.(?:js|html|json)$/u.test(path)),
  ]
  // 代码注释（bundled 源码里保留的 JSDoc）用户看不到，不算。
  const userVisible = text => text.split('\n').some(line => line.includes('DeepSeek Harness') && !/^\s*(?:\*|\/\*|\/\/)/u.test(line))
  const hits = visible.filter(path => userVisible(asar.read(path).toString('utf8')))
  check('no "DeepSeek Harness" in shell, windows and web frontend', hits.length === 0, hits.length ? hits.slice(0, 8).join(', ') : `${visible.length} files scanned`)
  const title = asar.list('dsh/node_modules/@deepseek-ai/dsh-web-frontend/dist').find(path => path.endsWith('index.html'))
  if (title) check('web page title', asar.read(title).toString('utf8').includes(`<title>${name}</title>`), title)
  return checks
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    target: { type: 'string' }, version: { type: 'string' }, json: { type: 'string' },
  } })
  const output = resolve(positionals[0] ?? '')
  if (!statSync(output).isDirectory()) throw new Error(`${output} is not a directory`)
  const checks = verifyPackage({ output, target: values.target, version: values.version })
  for (const { name, ok, detail } of checks) console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`)
  if (values.json) writeFileSync(values.json, `${JSON.stringify(checks, undefined, 2)}\n`)
  const failed = checks.filter(item => !item.ok)
  console.log(`\n${checks.length - failed.length}/${checks.length} checks passed`)
  process.exitCode = failed.length ? 1 : 0
}
