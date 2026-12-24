import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative, sep } from 'node:path'
import { promisify } from 'node:util'
import { root } from './paths.mjs'

const run = promisify(execFile)

// Windows 的 Git 检出可能带 CRLF。仅将用例读取的网页源码文本还原成仓库的 LF，
// 保留原始断言、二进制读取和实际参与构建的文件。
async function prepareCaseReader(directory) {
  const file = join(directory, 'test', 'run-test-cases.mjs')
  if (await realpath(file) !== file) throw new Error('Unexpected report test path: ' + file)
  const source = await readFile(file, 'utf8')
  const alias = 'readFileSync as readReportFixtureFile'
  if (source.includes(alias) || !source.includes('\r\n')) return
  const anchor = "import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'"
  if (source.split(anchor).length !== 2) throw new Error('Report case reader changed; recheck CRLF handling')
  const reader = [
    anchor.replace('readFileSync', alias),
    'function readFileSync(file, options) {',
    '  const value = readReportFixtureFile(file, options)',
    "  const web = join(root, 'web', 'src', '/')",
    "  return typeof value === 'string' && typeof file === 'string' && file.startsWith(web)",
    "    ? value.replace(/\\r\\n/g, '\\n') : value",
    '}',
  ].join('\r\n')
  await writeFile(file, source.replace(anchor, reader), 'utf8')
}

export async function prepareFixture({ id, directory, stage, hostRoot, env, mode }) {
  if (id !== 'tokens-runzhou-report') return
  const checkout = await realpath(directory)
  const gate = await realpath(join(root, '.build', 'plugin-gate'))
  const local = relative(gate, checkout).split(sep).join('/')
  const external = relative(await realpath(tmpdir()), checkout).split(sep).join('/')
  if (!/^(cases|contracts)-[\w-]+\/market\/tokens-runzhou-report$/.test(local) &&
      !/^tcw-plugin-[\w-]+\/market\/tokens-runzhou-report$/.test(external)) {
    throw new Error('Refusing to prepare report outside the temporary plugin gate: ' + checkout)
  }

  env.RUNZHOU_CORDIS = await realpath(join(hostRoot, 'node_modules', '@deepseek-ai', 'cordis', 'lib', 'index.js'))
  env.RUNZHOU_DSH023 = stage
  // 插件根包没有前端依赖。沿用插件自己的锁文件、类型检查和 Vite 构建。
  const web = join(checkout, 'web')
  if (await realpath(web) !== web) throw new Error('Unexpected report web path: ' + web)
  if (!existsSync(join(web, 'node_modules', '.package-lock.json'))) {
    const args = ['ci', '--ignore-scripts', '--no-audit', '--no-fund']
    if (process.platform === 'win32') {
      await run('cmd.exe', ['/d', '/c', 'npm', ...args], { cwd: web, env, windowsHide: true })
    } else {
      await run('npm', args, { cwd: web, env })
    }
  }
  await run(process.execPath, ['scripts/build-web.mjs'], { cwd: checkout, env, windowsHide: true })
  if (mode === 'cases') await prepareCaseReader(checkout)
  if (mode === 'contracts') {
    // 门禁接着会运行原版 check:host。这里额外用实际宿主的 WebServer、连接和桌面认证验收。
    const result = await run(process.execPath, ['test/host-contract-dsh023.mjs'], { cwd: checkout, env, windowsHide: true })
    process.stdout.write(result.stdout)
  }
}
