/* platform：与产品身份无关的平台与安装器调整。 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { insertAfter, insertBefore, replaceOnce } from '../../pipeline/anchors.mjs'

const uninstall = 'apps/desktop/installer/uninstall.nsh'
const devtools = 'packages/experimental/inspector/scripts/build-devtools.ts'
const desktopMain = 'apps/desktop/src/main.ts'
const assets = resolve(import.meta.dirname, 'assets')
/** 随 check 运行：上游代理客户端经系统代理桥按 URL 走系统选的代理。 */
export const SYSTEM_PROXY_SPEC = 'packages/util/http-proxy/tests/tokenscowork-system-proxy.spec.ts'

/**
 * Desktop 启动宿主前，把系统代理桥（system-proxy-bridge.ts）作为 HTTP(S)_PROXY 交给宿主环境；
 * 用户自己设了代理变量（环境或 Harness 目录 .env）时不动。
 */
export function bridgeSystemProxy(source) {
  let text = insertAfter(source, "import { resolveDesktopPaths } from './paths.ts'\n",
    "import { startSystemProxyBridge, systemProxyEnvironment, type SystemProxyBridge } from './system-proxy-bridge.ts'\n",
    'paths import')
  return replaceOnce(text,
    '  const prepareHostEnvironment = async (): Promise<void> => { hostEnvironment = await loginShell }\n',
    '  // TokensCowork: the Host follows the operating system\'s proxy (PAC included) through a loopback bridge that asks\n'
    + '  // Chromium per URL, unless the person set HTTP(S)_PROXY / ALL_PROXY themselves (system-proxy-bridge.ts).\n'
    + '  let systemProxyBridge: Promise<SystemProxyBridge> | undefined\n'
    + '  const prepareHostEnvironment = async (): Promise<void> => {\n'
    + '    hostEnvironment = await systemProxyEnvironment(await loginShell, {\n'
    + '      home: process.env.DSH_HOME,\n'
    + '      start: () => systemProxyBridge ??= startSystemProxyBridge({\n'
    + '        resolveProxy: url => session.defaultSession.resolveProxy(url),\n'
    + '        warn: (message) => { console.warn(`TokensCowork ${message}`) },\n'
    + '      }),\n'
    + '      log: (message) => { console.info(`TokensCowork ${message}`) },\n'
    + '    })\n'
    + '  }\n',
    'prepareHostEnvironment')
}

/** 卸载只删程序本身：Electron 用户数据与更新缓存一律保留（与 0.7.x 一致，Harness 目录上游本就不删）。 */
export function keepUserDataOnUninstall(source) {
  return insertBefore(source,
    '  ; The installer runs an older uninstaller with /KEEP_APP_DATA when replacing it from another directory.\n',
    '  ; TokensCowork: uninstalling keeps all user data (Electron user data and updater cache), like 0.7.x.\n'
    + '  ; Removing it is the user\'s explicit choice outside the uninstaller.\n'
    + '  Return\n',
    'un.CleanData')
}

/** Windows 上 Defender 扫描刚写出的上千个文件时目录改名会短暂 EPERM，按安装器同样的做法重试。 */
export function retryDevtoolsRename(source) {
  return replaceOnce(source, '    await rename(temporary, output)\n',
    '    // TokensCowork: Windows Defender scanning the fresh files makes this rename fail with EPERM for a few\n'
    + '    // seconds; retry like the installer\'s directory promotion does (EPERM/EBUSY/EACCES, growing delay).\n'
    + '    for (let attempt = 1; ; attempt++) {\n'
    + '      try {\n'
    + '        await rename(temporary, output)\n'
    + '        break\n'
    + '      } catch (error) {\n'
    + '        const code = (error as NodeJS.ErrnoException).code\n'
    + '        if (attempt >= 20 || (code !== \'EPERM\' && code !== \'EBUSY\' && code !== \'EACCES\')) throw error\n'
    + '        await new Promise(done => setTimeout(done, 250 * attempt))\n'
    + '      }\n'
    + '    }\n',
    'DevTools directory rename')
}

/**
 * 上游 runtime-file-policy 已按目标剔除 LibreOffice 引擎与 node-pty prebuilds，但漏了两处按平台分目录、
 * 运行时只按 `${process.platform}-${process.arch}` 取一个的原生文件：libreoffice-kit 的
 * frame-forwarding prebuilds（四个平台全带）与 node-pty 自带 ConPTY 的 win10-<arch> 目录（Windows 两个架构全带）。
 * 规则加在上游复制过滤里，运行时描述文件（desktop-runtime.json）在复制之后生成，封存的就是剔除后的树。
 */
export function dropForeignNativeFiles(source) {
  return insertBefore(source, "  if (name === '@koromix/koffi-win32-x64' && entry === 'win32_x64/koffi.lib') return 'Koffi import library'\n",
    '  // TokensCowork: frame-forwarding loads prebuilds/${process.platform}-${process.arch} only; node-pty starts the\n'
    + '  // bundled ConPTY of its own architecture only. Other platforms and architectures are dead weight in the installer.\n'
    + "  if (name === '@deepseek-ai/libreoffice-kit' && entry.startsWith('frame-forwarding/prebuilds/')) {\n"
    + "    const platform = entry.split('/')[2]\n"
    + "    if (platform !== undefined && platform !== `${target.platform}-${target.arch}`) return 'frame-forwarding other platform'\n"
    + '  }\n'
    + "  if (name === 'node-pty' && target.platform === 'win32') {\n"
    + '    const conpty = /^third_party\\/conpty\\/(?:[^/]+\\/)*?win10-([^/]+)(?:\\/|$)/u.exec(entry)\n'
    + "    if (conpty !== null && conpty[1] !== target.arch) return 'node-pty ConPTY other architecture'\n"
    + '  }\n',
    'runtime file policy Koffi rule')
}

export default [
  {
    id: 'platform.system-proxy',
    phase: 'prepare',
    upstream: ['harness'],
    kind: 'compatibility',
    files: {
      bridge: { path: 'apps/desktop/src/system-proxy-bridge.ts', optional: true },
      spec: { path: SYSTEM_PROXY_SPEC, optional: true },
      main: desktopMain,
    },
    apply: ({ main }) => ({
      bridge: readFileSync(resolve(assets, 'system-proxy-bridge.ts'), 'utf8'),
      spec: readFileSync(resolve(assets, 'tokenscowork-system-proxy.spec.ts'), 'utf8'),
      main: bridgeSystemProxy(main),
    }),
    why: 'DSH 0.2.3 只认 HTTP(S)_PROXY 环境变量、不读系统代理（官方文档明说），模型请求、网页抓取 / 搜索、市场都直连；国内用户常用系统代理 / PAC（Clash「系统代理」开关）。0.7.x 用 system-proxy-bridge + web-fetch-proxy-fallback 只覆盖了网页抓取；这里在 Electron 主进程起一个只听 127.0.0.1 的转发代理交给宿主，每条连接按 URL 问 Chromium 的系统代理（PAC、绕过列表、运行中切换都生效），支持 HTTP / HTTPS / SOCKS5 与 DIRECT 回退。用户显式设置的代理变量优先；TOKENSCOWORK_SYSTEM_PROXY=off 关闭。',
    retireWhen: '上游宿主原生读取操作系统代理（含 PAC）后删除；本地代理桩用例（system-proxy-bridge.test.mjs）改为验证上游行为。',
  },
  {
    id: 'platform.keep-user-data-on-uninstall',
    phase: 'prepare',
    upstream: ['harness'],
    kind: 'customization',
    files: { nsis: uninstall },
    apply: ({ nsis }) => ({ nsis: keepUserDataOnUninstall(nsis) }),
    why: '官方卸载器删除 %APPDATA%\\<产品名>、按包名的 Electron 目录与更新缓存；产品承诺卸载保留用户数据（0.7.x 同样不删）。',
    retireWhen: '上游提供「卸载保留数据」的打包开关后改用开关。',
  },
  {
    id: 'platform.devtools-rename-retry',
    phase: 'prepare',
    upstream: ['harness'],
    kind: 'workaround',
    files: { script: devtools },
    apply: ({ script }) => ({ script: retryDevtoolsRename(script) }),
    why: 'T0123 本机出包 4 次有 3 次在 inspector DevTools 目录改名处 EPERM（Defender 扫描），重试后稳定。',
    retireWhen: '上游加入同类重试，或 CI / 本机连续出包不再出现 EPERM。',
  },
  {
    id: 'platform.foreign-native-files',
    phase: 'prepare',
    upstream: ['harness'],
    kind: 'customization',
    files: { policy: 'apps/desktop/scripts/runtime-file-policy.ts' },
    apply: ({ policy }) => ({ policy: dropForeignNativeFiles(policy) }),
    why: '0.7.16 起安装包只带本平台本架构的原生文件。DSH 0.2.3 的复制过滤已剔除其他 LibreOffice 引擎与 node-pty prebuilds，仍漏 libreoffice-kit frame-forwarding 的 darwin-* / win32-arm64 prebuilds 与 node-pty ConPTY 的 win10-arm64（解压后 Windows 约 3.1 MB、macOS 约 2.9 MB）；运行时只按当前平台架构加载其中一个。',
    retireWhen: '上游 runtime-file-policy 自己按目标剔除这两类目录后删除（doctor 显示无变化或锚点失配时复查）。',
  },
]
