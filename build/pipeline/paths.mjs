/* ====================================================================
 * 路径与产品声明
 * 子模块 deepseek-harness 只读；产品加工只在 staging（默认 .build/official）
 * 里做。staging 是该子模块固定提交的 git worktree，可随时整体重置。
 * ==================================================================== */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

export const root = resolve(import.meta.dirname, '..', '..')

/** product.json 完整内容。 */
export function readProduct(base = root) {
  return JSON.parse(readFileSync(resolve(base, 'product.json'), 'utf8'))
}

/** deepseek-harness 子模块目录。 */
export function harnessDir(product = readProduct(), base = root) {
  return resolve(base, product.harness.path)
}

/**
 * staging 目录：TOKENSCOWORK_STAGE 可指定其他位置（绝对路径或相对仓库根），
 * 并行验证时各用各的，互不覆盖。
 */
export function stageDir(base = root) {
  const configured = process.env.TOKENSCOWORK_STAGE?.trim()
  return resolve(base, configured || '.build/official')
}

/** staging 里放产品包（市场、内置插件、产品 bundle）的工作区目录。 */
export const PRODUCT_PACKAGES = 'tokenscowork/packages'

/** 安装包里随附、并参与「profile 中更高版本优先」对账的内置插件包名（产品 bundle 在最前）。 */
export function builtinPackages(product = readProduct()) {
  return [
    product.officialBase.productBundle.package,
    ...product.plugins.filter(plugin => plugin.officialBase === 'builtin').map(plugin => plugin.package),
    product.officialBase.market.package,
  ]
}

/** 与 builtinPackages 同序：staging 中各包的目录名。 */
export function builtinPackageDirs(product = readProduct()) {
  return [
    product.officialBase.productBundle.directory,
    ...product.plugins.filter(plugin => plugin.officialBase === 'builtin').map(plugin => plugin.id),
    product.officialBase.market.directory,
  ]
}
