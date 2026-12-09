/* ====================================================================
 * market：产品插件市场
 * dsh-community-market/ 是 anywhere-labs dsh-community-market（MIT）加上 0.7.x
 * 的 39 条市场覆盖重放后的源码（T0123 replay-market.mjs，0 失败），再按 DSH 0.2.3
 * 适配：peer 改到 >=0.2.3-alpha.4 <0.3.0-0、React 19 的 useRef 初值、删除已不存在
 * 的 settings.plugins.tab 注册、tsdown + tsc 构建（打包前 prepack 自动构建）。
 * T0125 把它独立成 @tokensapi/dsh-market 仓库后，这里改为按版本取产物。
 * ==================================================================== */
import { resolve } from 'node:path'
import { PRODUCT_PACKAGES } from '../../pipeline/paths.mjs'

export default [
  {
    id: 'market.package',
    phase: 'prepare',
    upstream: ['product', 'market-server'],
    kind: 'customization',
    copy: ({ product }) => [[resolve(import.meta.dirname, 'dsh-community-market'),
      `${PRODUCT_PACKAGES}/${product.officialBase.market.directory}`]],
    why: '产品市场（市场服务目录、带 Key 授权、私有 Registry 安装 / 更新、灰度答案、发现首页、更新说明）作为内置插件随安装包提供。',
    retireWhen: 'T0125：市场独立成插件仓库并发布后，改为从 Registry / Release 取固定版本产物。',
  },
]
