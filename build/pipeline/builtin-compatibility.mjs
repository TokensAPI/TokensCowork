import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { builtinPackageDirs, builtinPackages, PRODUCT_PACKAGES, stageDir } from './paths.mjs'

// 与启动时的检查共用固定基座的实现。只读取清单，不加载插件，也不继承本机的版本豁免。
export function checkBuiltinCompatibility(product, readManifest, stage = stageDir()) {
  const { evaluatePluginCompatibility } = createRequire(import.meta.url)(
    join(stage, 'packages/boot/app-boot/src/plugin-compatibility.ts'))
  const runtime = product.harness.runtimeVersion
  return builtinPackages(product).map((pkg, index) => {
    const name = `DSH compatibility: ${pkg}`
    try {
      const manifest = readManifest(pkg, index)
      if (manifest.name !== pkg) throw new Error(`expected ${pkg}, found ${manifest.name}`)
      const issue = evaluatePluginCompatibility(manifest, {}, runtime)
      const detail = issue ? `DSH ${runtime} does not satisfy ${JSON.stringify(issue.requirements)}` : runtime
      return { name, ok: !issue, detail }
    } catch (error) {
      return { name, ok: false, detail: error.message }
    }
  })
}

export function verifyStagedBuiltins(stage, product) {
  const dirs = builtinPackageDirs(product)
  const checks = checkBuiltinCompatibility(product, (_, index) =>
    JSON.parse(readFileSync(join(stage, PRODUCT_PACKAGES, dirs[index], 'package.json'), 'utf8')), stage)
  const failed = checks.filter(check => !check.ok)
  if (failed.length) throw new Error(failed.map(item => `${item.name}: ${item.detail}`).join('\n'))
  console.log(`DSH ${product.harness.runtimeVersion}: ${checks.length} compatible built-ins`)
}
