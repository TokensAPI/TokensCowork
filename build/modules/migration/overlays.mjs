/* ====================================================================
 * migration：产品自己的 Harness 目录与 0.7.x 数据迁移
 * - 默认 Harness 目录改为 ~/<officialBase.home.directoryName>（DSH_HOME 仍优先），
 *   不与官方 DeepSeek Harness、也不与 0.7.x 共用 ~/.dsh
 * - 该目录不存在时，首次启动从 0.7.x 的目录（~/.dsh 或其恢复界面记录的目录）
 *   复制会话、凭据、工作区等数据；旧目录只读，重装 0.7.x 即可回退
 * 设计与取舍见 assets/legacy-home-migration.ts 文件头。
 * ==================================================================== */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { insertAfter, insertBefore } from '../../pipeline/anchors.mjs'

const assets = resolve(import.meta.dirname, 'assets')
const main = 'apps/desktop/src/main.ts'

export function productHome(source, product) {
  const { directoryName, legacyDirectoryName, legacyProfile } = product.officialBase.home
  let text = insertAfter(source, "import { join } from 'node:path'\n",
    "import { homedir } from 'node:os'\n"
    + "import { migrateLegacyHome } from './legacy-home-migration.ts'\n", 'node:path import')
  text = insertBefore(text, 'let focusPrimaryWindow = (): void => {}\n',
    '// TokensCowork: the product keeps its own Harness home unless DSH_HOME names one. A default home that does not\n'
    + '// exist yet is first filled from the 0.7.x home (legacy-home-migration.ts) when main() starts.\n'
    + "const tokensCoworkDefaultHome = process.env.DSH_HOME === undefined || process.env.DSH_HOME.trim() === ''\n"
    + `if (tokensCoworkDefaultHome) process.env.DSH_HOME = join(homedir(), '${directoryName}')\n`,
    'DSH_HOME default')
  return insertBefore(text, '  const paths = resolveDesktopPaths()\n',
    '  if (tokensCoworkDefaultHome) {\n'
    + `    const migration = migrateLegacyHome({ home: join(homedir(), '${directoryName}'), userData: app.getPath('userData'),\n`
    + `      legacyDirectoryName: '${legacyDirectoryName}', legacyProfile: '${legacyProfile}' })\n`
    + "    if (migration.status !== 'skipped' || migration.reason !== 'home-exists') {\n"
    + '      console.info(`TokensCowork legacy home: ${JSON.stringify(migration)}`)\n'
    + '    }\n'
    + '  }\n',
    'migration before profile paths')
}

export default [
  {
    id: 'migration.legacy-home-source',
    phase: 'prepare',
    upstream: ['product'],
    kind: 'customization',
    files: { source: { path: 'apps/desktop/src/legacy-home-migration.ts', optional: true } },
    // 夹具测试在外层：legacy-home-migration.test.mjs 直接加载这份源码。
    apply: () => ({ source: readFileSync(resolve(assets, 'legacy-home-migration.ts'), 'utf8') }),
    why: '老用户升级到 0.8 后会话、登录与工作区不丢；旧目录只读，可回退到 0.7.x。',
    retireWhen: '0.7.x 用户基本升级完成（如 0.9 起）后删除迁移，保留产品目录默认值。',
  },
  {
    id: 'migration.product-home',
    phase: 'prepare',
    upstream: ['harness', 'product'],
    kind: 'customization',
    files: { main },
    apply: ({ main: source }, { product }) => ({ main: productHome(source, product) }),
    why: 'DSH 0.2.3 会就地把 0.2.1 的会话升级成新格式，与 0.7.x 共用 ~/.dsh 会让回退版本读不了；官方 DeepSeek Harness 也用 ~/.dsh。',
    retireWhen: '不删除：产品数据目录；迁移调用随 migration.legacy-home-source 删除。',
  },
]
