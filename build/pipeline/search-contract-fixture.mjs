import { readFile, realpath, writeFile } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { root } from './paths.mjs'

// rc.3 的 session-projection 依赖 sessionData。临时夹具按 inject 追溯依赖，
// 补齐 dsh-base 的真实服务映射即可，插件自身更新夹具后可移除。
export async function prepareSearchFixture(directory, stage) {
  const cli = JSON.parse(await readFile(join(stage, 'apps', 'cli', 'package.json'), 'utf8'))
  if (!['0.3.0-rc.3', '0.4.0-rc.1'].includes(cli.version)) return

  const gate = await realpath(join(root, '.build', 'plugin-gate'))
  const file = await realpath(join(directory, 'test', 'host-contract', 'live-host.mjs'))
  const target = relative(gate, file).split(sep).join('/')
  if (!/^(contracts|cases)-[\w-]+\/builtin\/tokens-dsh-web-search\/test\/host-contract\/live-host\.mjs$/.test(target)) {
    throw new Error(`Refusing to adapt a search fixture outside the temporary plugin gate: ${file}`)
  }

  const source = await readFile(file, 'utf8')
  const anchor = 'const PREREQUISITE_PROVIDERS = Object.freeze({'
  const mapping = '  sessionData: ["session-data-persisted", "@deepseek-ai/dsh-session-data-persisted"],'
  if (source.includes(mapping)) return
  if (source.split(anchor).length !== 2 || /^\s*sessionData:/m.test(source)) {
    throw new Error('Web search host fixture changed. Recheck its sessionData provider before adapting it.')
  }
  const newline = source.includes('\r\n') ? '\r\n' : '\n'
  await writeFile(file, source.replace(anchor, anchor + newline + mapping), 'utf8')
}
