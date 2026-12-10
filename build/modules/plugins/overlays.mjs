/* ====================================================================
 * plugins：内置插件（product.json 中 officialBase = "builtin"）
 * 从固定子模块提交取发布文件（package.json files + package.json）放进
 * staging 的产品工作区；DSH 0.2.3 的适配已回写插件仓库（T0126，next/dsh-0.2.3 分支）。
 * ==================================================================== */
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { AnchorError } from '../../pipeline/anchors.mjs'
import { PRODUCT_PACKAGES, root } from '../../pipeline/paths.mjs'

export const builtinPlugins = product => product.plugins.filter(plugin => plugin.officialBase === 'builtin')

/** 取一个插件固定提交里发布的文件；子模块提交与 product.json 不一致直接报错。 */
export function importPlugin(plugin, target, base = root) {
  const repo = resolve(base, plugin.path)
  if (!existsSync(resolve(repo, '.git'))) throw new AnchorError(`${plugin.id}: 子模块 ${plugin.path} 未检出（git submodule update --init ${plugin.path}）`)
  execFileSync('git', ['-C', repo, 'cat-file', '-e', `${plugin.commit}^{commit}`])
  const tmp = mkdtempSync(join(tmpdir(), `tcw-${plugin.id}-`))
  try {
    execFileSync('git', ['-C', repo, 'archive', '--format=tar', '-o', join(tmp, 'src.tar'), plugin.commit])
    const tree = join(tmp, 'tree')
    mkdirSync(tree)
    // 相对路径：Git 自带的 GNU tar 会把 C:\ 当成远程主机。
    execFileSync('tar', ['-xf', '../src.tar'], { cwd: tree })
    const manifest = JSON.parse(readFileSync(join(tree, 'package.json'), 'utf8'))
    if (manifest.name !== plugin.package || manifest.version !== plugin.version) {
      throw new AnchorError(`${plugin.id}: ${plugin.commit.slice(0, 10)} 是 ${manifest.name}@${manifest.version}，product.json 写的是 ${plugin.package}@${plugin.version}`)
    }
    rmSync(target, { recursive: true, force: true })
    mkdirSync(target, { recursive: true })
    for (const entry of [...(manifest.files ?? []), 'package.json']) {
      const relative = entry.replace(/\/\*\*$/u, '')
      if (existsSync(join(tree, relative))) cpSync(join(tree, relative), join(target, relative), { recursive: true })
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

/** 副本只含发布文件，仓库内才能跑的生命周期脚本（prepack 跑测试等）去掉。 */
export function withoutLifecycleScripts(manifest) {
  const { scripts: _scripts, ...rest } = manifest
  return rest
}

const dir = id => `${PRODUCT_PACKAGES}/${id}`

export default [
  {
    id: 'plugins.import',
    phase: 'prepare',
    upstream: ['product', 'plugin:tokens-login', 'plugin:tokens-model-manager', 'plugin:tokens-loop-guard'],
    kind: 'customization',
    run: ({ product, stage }) => {
      for (const plugin of builtinPlugins(product)) importPlugin(plugin, resolve(stage, dir(plugin.id)))
    },
    why: '内置插件按 product.json 固定提交进入安装包（与 0.7.x 相同的插件、相同的 pin）。',
    retireWhen: '不删除：内置插件来源。',
  },
  {
    id: 'plugins.lifecycle-scripts',
    phase: 'prepare',
    upstream: ['product'],
    kind: 'workaround',
    files: ({ product }) => Object.fromEntries(builtinPlugins(product)
      .map(plugin => [plugin.id, { path: `${dir(plugin.id)}/package.json`, json: true }])),
    apply: input => Object.fromEntries(Object.entries(input).map(([key, manifest]) => [key, withoutLifecycleScripts(manifest)])),
    why: '副本只有发布文件，pnpm pack 会跑插件仓库的 prepack（测试 / 构建），在副本里必然失败。',
    retireWhen: '改为直接使用插件发布的 tarball（npm-tgz 产物）后删除。',
  },
]
