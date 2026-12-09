#!/usr/bin/env node
/* ====================================================================
 * 重新生成 brand/assets 下的图标与安装器图片（只在换标志或上游换画布尺寸时手动运行）。
 * 用法：node build/modules/brand/generate-artwork.mjs <已 pnpm install 的 staging>
 * 依赖 staging 工作区里的 sharp；读取上游安装器图片的画布尺寸，输出到本模块 assets/。
 * 生成结果要提交；构建流水线只复制，不再生成。
 * ==================================================================== */
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'

const stage = resolve(process.argv[2] ?? '')
const NAME = JSON.parse(readFileSync(resolve(import.meta.dirname, '../../../product.json'), 'utf8')).product.name
const assets = resolve(import.meta.dirname, 'assets')
const sharp = createRequire(join(stage, 'packages/client/ui-primitives/package.json'))('sharp')
const appIcon = join(assets, 'source/app-icon.png')
const mark = readFileSync(join(assets, 'source/app-mark.svg'), 'utf8')

await sharp(appIcon).resize(1024, 1024).png().toFile(join(assets, 'resources/icon.png'))
writeFileSync(join(assets, 'resources/icon.svg'), mark)

// Tray: PNG frames in an ICO container (16/20/24/32/48/256).
const sizes = [16, 20, 24, 32, 48, 256]
const frames = await Promise.all(sizes.map(size => sharp(appIcon).resize(size, size).png().toBuffer()))
const header = Buffer.alloc(6 + 16 * frames.length)
header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(frames.length, 4)
let offset = header.length
frames.forEach((frame, index) => {
  const entry = 6 + 16 * index
  header.writeUInt8(sizes[index] >= 256 ? 0 : sizes[index], entry)
  header.writeUInt8(sizes[index] >= 256 ? 0 : sizes[index], entry + 1)
  header.writeUInt16LE(1, entry + 4); header.writeUInt16LE(32, entry + 6)
  header.writeUInt32LE(frame.length, entry + 8); header.writeUInt32LE(offset, entry + 12)
  offset += frame.length
})
writeFileSync(join(assets, 'resources/tray-windows.ico'), Buffer.concat([header, ...frames]))

// Installer brand strips keep the upstream canvas sizes (read from the pinned commit): mark + product name.
const harness = resolve(import.meta.dirname, '../../../deepseek-harness')
for (const name of ['brand', 'brand-2x', 'brand-dark', 'brand-dark-2x', 'uninstaller-sidebar']) {
  const upstream = execFileSync('git', ['-C', harness, 'show', `HEAD:apps/desktop/installer/assets/${name}.png`], { maxBuffer: 1 << 24 })
  const { width, height } = await sharp(upstream).metadata()
  const dark = name.includes('dark')
  const sidebar = name === 'uninstaller-sidebar'
  const ink = dark ? '#FFFFFF' : '#111111'
  const markSize = Math.round(Math.min(height * (sidebar ? 0.22 : 0.62), width * 0.3))
  const markSvg = mark.replace(/fill="black"/gu, `fill="${ink}"`).replace('width="108" height="108"', `width="${markSize}" height="${markSize}"`)
  const gap = Math.round(markSize * 0.35)
  const fontSize = Math.round(Math.min(height * 0.42, (width - markSize - gap - 4) / 6.6))
  const text = sidebar ? '' : `<text x="${markSize + gap}" y="${Math.round(height / 2 + fontSize * 0.36)}" font-family="Segoe UI, Microsoft YaHei, Arial" font-size="${fontSize}" font-weight="600" fill="${ink}">${NAME}</text>`
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${text}</svg>`
  const top = sidebar ? Math.round(height * 0.08) : Math.round((height - markSize) / 2)
  const left = sidebar ? Math.round((width - markSize) / 2) : 0
  const output = join(assets, 'installer', `${name}.png`)
  await sharp({ create: { width, height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: Buffer.from(svg), top: 0, left: 0 }, { input: Buffer.from(markSvg), top, left }])
    .png().toFile(`${output}.tmp.png`)
  writeFileSync(output, readFileSync(`${output}.tmp.png`))
  rmSync(`${output}.tmp.png`)
}
console.log('brand artwork regenerated under', assets)
