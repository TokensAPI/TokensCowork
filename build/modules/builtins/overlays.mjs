/* ====================================================================
 * builtins：内置插件在线更新（T0123 第 2 项的两处 fork 改动）
 * 1. app-boot resolveBundleDir：profile 直接依赖的产品插件改为 profile 优先读
 *    bundle 层，代码与 patch 层同版本；官方 bundle 仍「安装包优先」。
 * 2. apps/desktop/src/builtin-plugins.ts：每次启动宿主前对账，profile 版高于
 *    自带版保留、等于或低于则移除让自带版生效；新内置插件只自动选中一次。
 * 产品插件名单来自 product.json（pipeline/paths.mjs builtinPackages），不用正则。
 * ==================================================================== */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { insertAfter, replaceOnce } from '../../pipeline/anchors.mjs'
import { builtinPackages } from '../../pipeline/paths.mjs'

const assets = resolve(import.meta.dirname, 'assets')
const profileSource = 'packages/boot/app-boot/src/profile.ts'
const projectManager = 'apps/desktop/src/project-manager.ts'

export function profileFirstForProductBundles(source, names) {
  const text = replaceOnce(source,
    '/**\n * Resolve one bundle package\'s directory: installation anchor first, then the\n',
    `/** TokensCowork: product bundles (built-in plugins the market may update), from product.json. */\n`
    + `const PRODUCT_BUNDLES: ReadonlySet<string> = new Set(${JSON.stringify(names)})\n`
    + 'function profileDeclaresProductBundle(profileAnchor: string, packageName: string): boolean {\n'
    + '  if (!PRODUCT_BUNDLES.has(packageName)) return false\n'
    + '  try {\n'
    + "    const manifest = JSON.parse(readFileSync(profileAnchor, 'utf8')) as { dependencies?: Record<string, string> }\n"
    + '    return Object.hasOwn(manifest.dependencies ?? {}, packageName)\n'
    + '  } catch {\n'
    + '    return false\n'
    + '  }\n'
    + '}\n\n'
    + '/**\n * Resolve one bundle package\'s directory: installation anchor first, then the\n',
    'resolveBundleDir doc')
  return replaceOnce(text,
    "  for (const anchor of [installAnchor, join(profileDir, 'package.json')]) {\n",
    "  const profileAnchor = join(profileDir, 'package.json')\n"
    + '  // TokensCowork: a product bundle the person updated into the profile (a direct dependency there) is read from\n'
    + '  // that copy, so its patch layer matches the code its row loads from the profile. Official bundles keep the\n'
    + '  // installation-first contract.\n'
    + '  const anchors = profileDeclaresProductBundle(profileAnchor, packageName)\n'
    + '    ? [profileAnchor, installAnchor]\n'
    + '    : [installAnchor, profileAnchor]\n'
    + '  for (const anchor of anchors) {\n',
    'resolveBundleDir anchors')
}

/**
 * 产品插件是「自己插入自己」的 bundle（插件行的 name 就是 bundle 包本身）。官方 mergeBundlePlugins 只把
 * bundle 在 dependencies / optionalDependencies 里声明过的包当作它携带的插件；Desktop 宿主的安装范围又从
 * dsh 包出发、不经过 dsh-desktop-host，于是这些行既不在安装范围、也不是 bundle 插件，被静默丢弃（界面上
 * 没有任何产品插件）。只对 product.json 的产品插件放开：自己插入自己的行算作 bundle 自带。
 * 依赖 profileFirstForProductBundles 定义的 PRODUCT_BUNDLES，必须在它之后应用。
 */
export function selfInsertedProductBundles(source) {
  return replaceOnce(source,
    '    const declared = { ...manifest.optionalDependencies, ...manifest.dependencies }\n',
    '    const declared: Record<string, string> = { ...manifest.optionalDependencies, ...manifest.dependencies }\n'
    + '    // TokensCowork: a product bundle whose patch inserts its own package carries that plugin itself.\n'
    + "    const ownVersion = (manifest as { version?: unknown }).version\n"
    + "    if (PRODUCT_BUNDLES.has(layer.packageName) && typeof ownVersion === 'string' && !Object.hasOwn(declared, layer.packageName)) {\n"
    + '      declared[layer.packageName] = ownVersion\n'
    + '    }\n',
    'mergeBundlePlugins declared')
}

export function builtinList(source, names) {
  return replaceOnce(source,
    '  // BUILTIN_PLUGINS: filled from product.json at build time (build/modules/builtins).\n',
    names.map(name => `  '${name}',\n`).join(''), 'BUILTIN_PLUGINS placeholder')
}

export function wireReconciliation(source) {
  let text = insertAfter(source, "import { readDesktopRuntime } from './runtime-tree.ts'\n",
    "import { BUILTIN_PLUGINS, reconcileBuiltinPlugins } from './builtin-plugins.ts'\n", 'import')
  text = replaceOnce(text, 'const DESKTOP_BUNDLES = [...WEB_PROFILE.bundles, DESKTOP_HOST_PACKAGE]\n',
    '// TokensCowork: built-in product plugins are selected after the official bundles.\n'
    + 'const DESKTOP_BUNDLES = [...WEB_PROFILE.bundles, DESKTOP_HOST_PACKAGE, ...BUILTIN_PLUGINS]\n', 'DESKTOP_BUNDLES')
  return replaceOnce(text, '      removeLinkProjections(this.paths.profile)\n    })',
    '      removeLinkProjections(this.paths.profile)\n'
    + '      // TokensCowork: keep the newer of the shipped and the profile-installed copy of each built-in plugin.\n'
    + "      reconcileBuiltinPlugins(this.paths.profile, join(this.runtime.dsh, 'node_modules'))\n    })",
    'applyRelease')
}

export default [
  {
    id: 'builtins.profile-first-bundle',
    phase: 'prepare',
    upstream: ['harness', 'product'],
    kind: 'customization',
    files: { profile: profileSource },
    apply: ({ profile }, { product }) => ({
      profile: selfInsertedProductBundles(profileFirstForProductBundles(profile, builtinPackages(product))),
    }),
    why: '① 官方 resolveBundleDir 写死安装包优先：在线更新到 profile 的内置插件会「新代码配旧 patch 层」（model-manager 的模型表在 patch 里）。'
      + '② 产品插件都是「自己插入自己」的 bundle，官方 mergeBundlePlugins 只认 bundle 声明过的依赖，Desktop 宿主的安装范围又不经过 dsh-desktop-host，'
      + '不放开时所有产品插件的行被静默丢弃（2026-12-12 开发版实测：界面只有上游插件，没有登录、插件市场、TokensAPI 模型与产品品牌）。',
    retireWhen: '上游支持按包声明 profile 优先、并认可自己插入自己的 bundle（或内置插件改为由某个 bundle 声明依赖后插入）后删除。',
  },
  {
    id: 'builtins.reconcile-source',
    phase: 'prepare',
    upstream: ['product'],
    kind: 'customization',
    files: {
      source: { path: 'apps/desktop/src/builtin-plugins.ts', optional: true },
      spec: { path: 'apps/desktop/tests/builtin-plugins.spec.ts', optional: true },
      override: { path: 'packages/boot/app-boot/tests/tokenscowork-builtin-override.spec.ts', optional: true },
    },
    apply: (_input, { product }) => ({
      source: builtinList(readFileSync(resolve(assets, 'builtin-plugins.ts'), 'utf8'), builtinPackages(product)),
      spec: readFileSync(resolve(assets, 'builtin-plugins.spec.ts'), 'utf8'),
      override: readFileSync(resolve(assets, 'tokenscowork-builtin-override.spec.ts'), 'utf8'),
    }),
    why: '启动对账：应用升级不把在线更新过的内置插件换回旧版，新安装包里更新的内置版本也能生效；附官方加载器上的回归用例。',
    retireWhen: '上游提供内置插件与 profile 版本的对账后删除。',
  },
  {
    id: 'builtins.reconcile-wiring',
    phase: 'prepare',
    upstream: ['harness'],
    kind: 'customization',
    files: { manager: projectManager },
    apply: ({ manager }) => ({ manager: wireReconciliation(manager) }),
    why: '对账放在 applyRelease（每次宿主启动前、已持有 profile 锁）；内置插件追加到 Desktop profile 的 bundle 列表。',
    retireWhen: '随 builtins.reconcile-source 一起删除。',
  },
]
