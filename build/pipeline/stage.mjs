/* ====================================================================
 * staging：deepseek-harness 固定提交的 git worktree + 全部产品覆盖 + 产品锁文件
 * 每次都从固定提交重置（保留 node_modules 与 .desktop-build/downloads 加速），
 * 所以覆盖总是作用在原样的上游源码上；锚点变化时整步报错并指出覆盖 id。
 * 开发装配（keepBuildCache）另外保留各包的 lib/ 与 *.tsbuildinfo，tsc -b 只重编源码变了的包；
 * CI、check 与打包仍然全量清理。
 * ==================================================================== */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { loadOverlays, runOverlays } from './overlay-engine.mjs'
import { harnessDir, readProduct, root, stageDir } from './paths.mjs'

export const LOCK_PATCH = resolve(import.meta.dirname, 'product-lock.patch')

const git = (cwd, args, options = {}) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', ...options }).trim()

/** product.json 的 pin、子模块 gitlink 与检出提交必须一致。 */
export function verifyHarnessPin(product = readProduct()) {
  const { commit } = product.harness
  if (!/^[0-9a-f]{40}$/u.test(commit)) throw new Error('product.json harness.commit must be a full commit hash')
  const gitlink = git(root, ['ls-tree', 'HEAD', product.harness.path]).split(/\s+/u)[2]
  if (gitlink !== undefined && gitlink !== commit) {
    throw new Error(`deepseek-harness gitlink ${gitlink} != product.json harness.commit ${commit}`)
  }
  git(harnessDir(product), ['cat-file', '-e', `${commit}^{commit}`])
  return commit
}

/** 建立或重置 staging worktree 到固定提交。 */
export function resetStage({ product = readProduct(), stage = stageDir(), keepBuildCache = false } = {}) {
  const commit = verifyHarnessPin(product)
  const harness = harnessDir(product)
  if (existsSync(resolve(stage, '.git'))) {
    const common = resolve(git(stage, ['rev-parse', '--path-format=absolute', '--git-common-dir']))
    const expected = resolve(git(harness, ['rev-parse', '--path-format=absolute', '--git-common-dir']))
    if (common !== expected) throw new Error(`${stage} is a worktree of another repository (${common})`)
    git(stage, ['checkout', '--quiet', '--detach', '--force', commit])
    const keep = keepBuildCache ? ['-e', 'lib', '-e', '*.tsbuildinfo'] : []
    git(stage, ['clean', '-ffdxq', '-e', 'node_modules', '-e', '.desktop-build', ...keep])
    rmSync(resolve(stage, 'apps/desktop/.desktop-build/targets'), { recursive: true, force: true })
    rmSync(resolve(stage, 'apps/desktop/.env.windows'), { force: true })
    rmSync(resolve(stage, 'apps/desktop/.env.macos'), { force: true })
  } else {
    if (existsSync(stage)) throw new Error(`${stage} exists but is not a git worktree; remove it first`)
    mkdirSync(dirname(stage), { recursive: true })
    git(harness, ['worktree', 'prune'])
    git(harness, ['worktree', 'add', '--quiet', '--detach', '--force', stage, commit])
  }
  return { stage, commit }
}

/** 产品锁文件 = 上游 pnpm-lock.yaml + 本补丁；上游锁变化时 git apply 失败，运行 refresh-lock。 */
export function applyLockPatch(stage) {
  if (!existsSync(LOCK_PATCH)) throw new Error(`${LOCK_PATCH} missing; run node build/build.mjs refresh-lock`)
  try {
    git(stage, ['apply', '--whitespace=nowarn', LOCK_PATCH], { stdio: 'pipe' })
  } catch (error) {
    throw new Error(`product-lock.patch no longer applies to the pinned pnpm-lock.yaml; run node build/build.mjs refresh-lock\n${error.stderr ?? error.message}`)
  }
}

/** 重置 staging、执行全部覆盖、套用产品锁文件。返回覆盖结果。 */
export async function prepareStage({ product = readProduct(), stage = stageDir(), audit = false, lock = true, keepBuildCache = false } = {}) {
  resetStage({ product, stage, keepBuildCache })
  const overlays = await loadOverlays()
  const results = await runOverlays('prepare', { stage, product, overlays, audit })
  if (lock) applyLockPatch(stage)
  return results
}

/** 生成产品锁补丁：只解析依赖，不安装。 */
export async function refreshLockPatch({ product = readProduct(), stage = stageDir(), pnpm = 'pnpm' } = {}) {
  await prepareStage({ product, stage, lock: false })
  execFileSync(pnpm, ['install', '--lockfile-only', '--no-frozen-lockfile', '--ignore-scripts'], { cwd: stage, stdio: 'inherit', shell: process.platform === 'win32' })
  const diff = execFileSync('git', ['-C', stage, 'diff', '--', 'pnpm-lock.yaml'], { maxBuffer: 1 << 26 })
  const { writeFileSync } = await import('node:fs')
  writeFileSync(LOCK_PATCH, diff)
  return { bytes: diff.length, lines: readFileSync(LOCK_PATCH, 'utf8').split('\n').length }
}
