/* ====================================================================
 * plugins：内置插件（product.json 中 officialBase = "builtin"）
 * 从固定子模块提交取发布文件（package.json files + package.json）放进
 * staging 的产品工作区；插件仓库本身不改，DSH 0.2.3 需要的适配在副本上做，
 * 并作为插件负责人的待办（T0126）。
 * ==================================================================== */
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { AnchorError, replaceOnce } from '../../pipeline/anchors.mjs'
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

/**
 * model-manager：DSH 0.2.2 起未标注 maxTokens 的模型默认按 128K 输出（llm-pi-ai DEFAULT_MAX_TOKENS），
 * TokensAPI 的模型会被要求超过上限；托管路由与静态路由声明 defaultMaxTokens: 32768（deepseek-v4 系列上限）。
 */
export function modelManagerMaxTokens(index, patch) {
  return {
    index: replaceOnce(index,
      '      ...(contextWindow === undefined ? {} : { defaultContextWindow: contextWindow }),\n      models: pinModelFirst(conversationModels, mainModel),',
      '      ...(contextWindow === undefined ? {} : { defaultContextWindow: contextWindow }),\n'
      + '      // TokensCowork (DSH 0.2.2+): unsized models default to 128K output there; TokensAPI routes cap at 32K.\n'
      + '      defaultMaxTokens: 32768,\n'
      + '      models: pinModelFirst(conversationModels, mainModel),',
      'managed route defaultMaxTokens'),
    patch: replaceOnce(patch, '        defaultContextWindow: 262144\n',
      '        defaultContextWindow: 262144\n        defaultMaxTokens: 32768\n', 'static route defaultMaxTokens'),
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
    upstream: ['product', 'plugin:tokens-login', 'plugin:tokens-model-manager'],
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
  {
    id: 'plugins.model-manager-max-tokens',
    phase: 'prepare',
    upstream: ['harness', 'plugin:tokens-model-manager'],
    kind: 'compatibility',
    when: ({ product }) => builtinPlugins(product).some(plugin => plugin.id === 'tokens-model-manager'),
    files: {
      index: `${dir('tokens-model-manager')}/dsh/index.js`,
      patch: `${dir('tokens-model-manager')}/cordis.patch.yml`,
    },
    apply: ({ index, patch }) => modelManagerMaxTokens(index, patch),
    why: 'DSH 0.2.2+ 未标注的模型按 128K 输出请求，超过 TokensAPI 上限；T0123 实测加 defaultMaxTokens 后 8/8 通过。',
    retireWhen: 'T0126：model-manager 发布自带 maxTokens 的版本并换 pin 后删除（锚点失配会提醒）。',
  },
]
