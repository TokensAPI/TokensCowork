/* ====================================================================
 * plugins：内置插件（product.json 中 officialBase = "builtin"）
 * 从固定子模块提交取发布文件（package.json files + package.json）放进
 * staging 的产品工作区；DSH 0.2.3 的适配已回写插件仓库（T0126，next/dsh-0.2.3 分支）。
 * ==================================================================== */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { reasoningDefaults } from './model-preferences.mjs'
import { routeModelRequests, syncLoginKey } from './model-endpoint.mjs'
import { modelOutputLimits } from './model-output.mjs'
import { sessionLogDelivery } from './session-log-delivery.mjs'
import { AnchorError } from '../../pipeline/anchors.mjs'
import { PRODUCT_PACKAGES, root } from '../../pipeline/paths.mjs'

export const builtinPlugins = product => product.plugins.filter(plugin => plugin.officialBase === 'builtin')

/** 下载缓存：按 sha256 命名，内容不变就不再下载。 */
const ARTIFACT_CACHE = '.build/cache/plugin-artifacts'

const digest = (algorithm, bytes, encoding) => createHash(algorithm).update(bytes).digest(encoding)

/** 校验 tarball 与 product.json 的 sha256（必填）和 integrity（可选，npm 的 sha512 SRI）一致。 */
export function verifyArtifact(plugin, bytes) {
  const { sha256, integrity } = plugin.artifact
  if (!/^[0-9a-f]{64}$/u.test(sha256 ?? '')) throw new AnchorError(`${plugin.id}: artifact.sha256 必须是 64 位小写十六进制`)
  const actual = digest('sha256', bytes, 'hex')
  if (actual !== sha256) throw new AnchorError(`${plugin.id}: ${plugin.artifact.url} 的 sha256 是 ${actual}，product.json 写的是 ${sha256}`)
  if (integrity !== undefined) {
    const [algorithm, expected] = integrity.split('-', 2)
    if (!['sha512', 'sha384', 'sha256'].includes(algorithm)) throw new AnchorError(`${plugin.id}: 不支持的 artifact.integrity 算法 ${algorithm}`)
    const got = digest(algorithm, bytes, 'base64')
    if (got !== expected) throw new AnchorError(`${plugin.id}: artifact.integrity 不一致（${algorithm}-${got}）`)
  }
}

/** 取 npm-tgz 产物的字节：先查缓存（同样校验），没有再下载，校验通过才写缓存。 */
async function fetchArtifact(plugin, base, fetchImpl) {
  const { url, sha256 } = plugin.artifact
  if (!/^https:\/\//u.test(url ?? '')) throw new AnchorError(`${plugin.id}: artifact.url 必须是 https 地址`)
  const cached = resolve(base, ARTIFACT_CACHE, `${sha256}.tgz`)
  if (existsSync(cached)) {
    const bytes = readFileSync(cached)
    try {
      verifyArtifact(plugin, bytes)
      return bytes
    } catch {
      rmSync(cached, { force: true })
    }
  }
  const response = await fetchImpl(url, { redirect: 'follow' })
  if (!response.ok) throw new AnchorError(`${plugin.id}: 下载 ${url} 失败（HTTP ${response.status}）`)
  const bytes = Buffer.from(await response.arrayBuffer())
  verifyArtifact(plugin, bytes)
  mkdirSync(dirname(cached), { recursive: true })
  writeFileSync(cached, bytes)
  return bytes
}

/** 把 npm 形状的 tarball（文件都在 package/ 下）解到 tree，返回包根目录。 */
function unpackTarball(bytes, tmp) {
  writeFileSync(join(tmp, 'pkg.tar'), gunzipSync(bytes))
  const tree = join(tmp, 'tree')
  mkdirSync(tree)
  // 相对路径：Git 自带的 GNU tar 会把 C:\ 当成远程主机。
  execFileSync('tar', ['-xf', '../pkg.tar'], { cwd: tree })
  const packageRoot = join(tree, 'package')
  if (!existsSync(join(packageRoot, 'package.json'))) throw new Error('tarball 里没有 package/package.json')
  return packageRoot
}

/** 从源码树（git archive）或包根（npm-tgz）按 package.json files 复制发布文件。 */
function copyPublished(plugin, tree, target, { requireEntries }) {
  const manifest = JSON.parse(readFileSync(join(tree, 'package.json'), 'utf8'))
  if (manifest.name !== plugin.package || manifest.version !== plugin.version) {
    throw new AnchorError(`${plugin.id}: ${plugin.artifact ? plugin.artifact.url : plugin.commit.slice(0, 10)} 是 ${manifest.name}@${manifest.version}，product.json 写的是 ${plugin.package}@${plugin.version}`)
  }
  if (requireEntries) {
    // 构建产物（lib/）不进 git，所以只有 tarball 能保证入口存在；缺了就是坏包。
    const entries = [manifest.main, ...Object.values(manifest.exports ?? {}).filter(value => typeof value === 'string')]
    const missing = entries.filter(Boolean).filter(entry => !existsSync(join(tree, entry)))
    if (missing.length) throw new AnchorError(`${plugin.id}: tarball 缺少入口 ${missing.join(', ')}`)
  }
  rmSync(target, { recursive: true, force: true })
  mkdirSync(target, { recursive: true })
  for (const entry of [...(manifest.files ?? []), 'package.json']) {
    const relative = entry.replace(/\/\*\*$/u, '')
    if (/[*?]/u.test(relative)) {
      // files 里的通配（如 session-log 的 locale/*.json）：按 npm 的含义逐个匹配文件。
      const pattern = globPattern(relative)
      for (const file of listFiles(tree)) {
        if (pattern.test(file)) cpSync(join(tree, file), join(target, file), { recursive: true })
      }
    } else if (existsSync(join(tree, relative))) {
      cpSync(join(tree, relative), join(target, relative), { recursive: true })
    }
  }
}

/** package.json files 的通配转正则：`**` 跨目录，`*` / `?` 不跨目录。 */
export function globPattern(glob) {
  const source = glob.replace(/^\.\//u, '').split(/(\*\*\/?|\*|\?)/u).map(part => {
    if (part === '**/') return '(?:.*/)?'
    if (part === '**') return '.*'
    if (part === '*') return '[^/]*'
    if (part === '?') return '[^/]'
    return part.replace(/[.+^${}()|[\]\\]/gu, '\\$&')
  }).join('')
  return new RegExp(`^${source}(?:/.*)?$`, 'u')
}

/** tree 下全部文件的相对路径（正斜杠）。 */
function listFiles(tree, prefix = '') {
  return readdirSync(join(tree, prefix), { withFileTypes: true }).flatMap(item => {
    const relative = prefix === '' ? item.name : `${prefix}/${item.name}`
    return item.isDirectory() ? listFiles(tree, relative) : [relative]
  })
}

/**
 * artifact.type = npm-tgz：插件需要构建（lib/ 不进 git），按 product.json 的地址下载发布的 tarball，
 * sha256（及可选 integrity）校验后解包。commit 只记来源，不参与导入。
 */
export async function importArtifact(plugin, target, { base = root, fetchImpl = globalThis.fetch } = {}) {
  if (plugin.artifact.type !== 'npm-tgz') throw new AnchorError(`${plugin.id}: 未知 artifact.type ${plugin.artifact.type}`)
  const bytes = await fetchArtifact(plugin, base, fetchImpl)
  const tmp = mkdtempSync(join(tmpdir(), `tcw-${plugin.id}-`))
  try {
    copyPublished(plugin, unpackTarball(bytes, tmp), target, { requireEntries: true })
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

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
    copyPublished(plugin, tree, target, { requireEntries: false })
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
    upstream: ['product', 'plugin:dsh-tokensapi-ui', 'plugin:tokens-login', 'plugin:tokens-model-manager', 'plugin:tokens-dsh-web-search',
      'plugin:tokens-session-log'],
    kind: 'customization',
    run: async ({ product, stage }) => {
      for (const plugin of builtinPlugins(product)) {
        const target = resolve(stage, dir(plugin.id))
        if (plugin.artifact) await importArtifact(plugin, target)
        else importPlugin(plugin, target)
      }
    },
    why: '内置插件按 product.json 固定提交进入安装包（与 0.7.x 相同的插件、相同的 pin）；需要构建的插件（dsh-tokensapi-ui）用发布的 npm-tgz，按 sha256 校验。',
    retireWhen: '不删除：内置插件来源。',
  },
  {
    id: 'plugins.model-endpoint',
    phase: 'prepare',
    upstream: ['harness', 'plugin:tokens-model-manager', 'plugin:tokens-login'],
    kind: 'customization',
    files: { host: dir('tokens-model-manager/dsh/index.js'), client: dir('tokens-model-manager/dsh/client.js'),
      login: dir('tokens-login/dsh/index.js'), bootstrap: dir('tokens-model-manager/cordis.patch.yml'),
      adapter: 'packages/llm/llm-pi-ai/src/config.ts' },
    apply: files => {
      const { host, client } = routeModelRequests(files)
      return { ...modelOutputLimits(host, files.bootstrap, files.adapter), client, login: syncLoginKey(files.login) }
    },
    why: '模型目录、对话、视觉和探测共用所选地址的自定义 Key，清空后跟随登录 Key。保留用户手选，否则依次采用后台默认值、排序后的首个可用模型。刷新时按模型读取容量，缺省上下文为 262,144，输出沿用 DSH 默认值。',
    retireWhen: '模型插件原生支持独立切换模型接口且同步目录、探测、视觉和主线路后移除。复查启动同步、跨地址隔离、清空恢复、失败回退和登录状态。',
  },
  {
    id: 'plugins.session-log-delivery',
    phase: 'prepare',
    upstream: ['plugin:tokens-session-log'],
    kind: 'customization',
    files: { host: dir('tokens-session-log/dsh/index.js') },
    apply: ({ host }) => ({ host: sessionLogDelivery(host) }),
    why: '回合结束时补齐最后一条回答，失败时按账号和会话断点补传，避免等待用户再次发送消息。',
    retireWhen: '内置日志插件原生支持回合结束上传、合并并发通知和失败补传后移除。',
  },
  reasoningDefaults,
  {
    id: 'plugins.lifecycle-scripts',
    phase: 'prepare',
    upstream: ['product'],
    kind: 'workaround',
    files: ({ product }) => Object.fromEntries(builtinPlugins(product)
      .map(plugin => [plugin.id, { path: `${dir(plugin.id)}/package.json`, json: true }])),
    apply: input => Object.fromEntries(Object.entries(input).map(([key, manifest]) => [key, withoutLifecycleScripts(manifest)])),
    why: '副本只有发布文件，pnpm pack / install 会跑插件仓库的 prepack、prepare（测试 / 构建），在副本里必然失败；npm-tgz 导入的包同样带这些脚本。',
    retireWhen: '所有内置插件都改为 npm-tgz 且发布的 package.json 不带生命周期脚本后删除。',
  },
  {
    id: 'plugins.prebuilt-dependency-graph',
    phase: 'prepare',
    upstream: ['product', 'plugin:dsh-tokensapi-ui'],
    kind: 'workaround',
    files: ({ product }) => Object.fromEntries(builtinPlugins(product).filter(plugin => plugin.artifact)
      .map(plugin => [plugin.id, { path: `${dir(plugin.id)}/package.json`, json: true }])),
    apply: input => Object.fromEntries(Object.entries(input).map(([key, manifest]) => [key, withoutBuildGraph(manifest)])),
    why: 'npm-tgz 是已构建的包（lib/ 不再 import 宿主包，宿主模块运行时注入）；它的 devDependencies 是 DSH 0.2.1 的构建工具链，'
      + '在 staging 工作区里会被当成工作区依赖整套装进来，并让 pnpm 为 peer 另装一份旧版 @deepseek-ai/dsh / cordis。',
    retireWhen: '插件发布的 package.json 不带 devDependencies，且 peer 范围能被 staging 的 DSH 预发布版本满足时删除。',
  },
]

/** 已构建包：去掉构建期依赖与 peer（宿主在运行时提供，版本由 product.json 的 harness 固定）。 */
export function withoutBuildGraph(manifest) {
  const { devDependencies: _dev, peerDependencies: _peer, peerDependenciesMeta: _meta, ...rest } = manifest
  return rest
}
