/* platform：与产品身份无关的平台与安装器调整。 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { insertAfter, insertBefore, replaceOnce, requireOnce } from '../../pipeline/anchors.mjs'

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
  return insertBefore(source, "  if (file === 'koffi.lib') return 'Koffi import library'\n",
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

/**
 * 公证等待有上限、可续接（IN3，0.7 product-notarize 的后继）：logged-notarytool 每次 wait 带 --timeout
 * （TOKENSCOWORK_NOTARY_WAIT_TIMEOUT，默认 40m，低于打包作业超时）；续接的运行（TOKENSCOWORK_NOTARY_RESUME）
 * 不再上传 App，等原提交并由 electron-notarize 钉票。辅助逻辑在 assets/tokenscowork-notary.mjs。
 */
export function boundedNotarytool(source) {
  let text = insertAfter(source, "import { packagingErrorDetails, packagingStep } from './packaging-step.mjs'\n",
    "import { boundedWaitArgs, resumedSubmission } from './tokenscowork-notary.mjs'\n", 'packaging-step import')
  text = replaceOnce(text,
    '  const artifact = basename(args[1])\n'
    + '  const uploaded = await packagingStep(directory, `notarytool:upload:${artifact}`,\n'
    + "    () => invoke(args.filter(arg => arg !== '--wait').concat('--no-wait')), credentials)\n",
    '  const artifact = basename(args[1])\n'
    + '  // TokensCowork: a resumed run waits for the saved App submission instead of uploading the same App again.\n'
    + '  const resumed = resumedSubmission(artifact)\n'
    + '  if (resumed !== undefined && directory) recordPackagingEvent(directory, { type: \'notary-resume\', artifact, submissionId: resumed })\n'
    + '  const uploaded = resumed !== undefined ? JSON.stringify({ id: resumed }) : await packagingStep(directory, `notarytool:upload:${artifact}`,\n'
    + "    () => invoke(args.filter(arg => arg !== '--wait').concat('--no-wait')), credentials)\n",
    'upload')
  return replaceOnce(text,
    "      const output = await invoke(['wait', submission.id, ...authorization, '--output-format', 'json'])\n",
    '      // TokensCowork: bounded below the packaging job\'s timeout, so a slow Apple fails the job and leaves the\n'
    + '      // signed App and this submission id for a resumed run (release-desktop.yml).\n'
    + "      const output = await invoke(boundedWaitArgs(['wait', submission.id, ...authorization, '--output-format', 'json']))\n",
    'wait')
}

/**
 * 续接的运行恢复失败运行保存的已签名 App（TOKENSCOWORK_MAC_RESUME_APP，ditto zip），不再重新打 --dir；
 * 也不再跑打包冒烟：冒烟把 App 里的运行时描述与「本次」准备的运行时逐字节比较，而这个 App 是原运行准备、
 * 原运行已冒烟过的同一份字节（sha256 在恢复前核对）。签名、Gatekeeper、钉票与升级检查照常在工作流里跑。
 */
export function resumeSignedApp(source) {
  const text = replaceOnce(source,
    "    await execute(['exec', 'tsx', 'scripts/smoke-packaged-runtime.ts'], targetEnv)\n"
    + '    await withMacOSNotarizationProxy(mac?.notarizationProxy, () => packageMacOSArtifacts({\n',
    '    // TokensCowork: the restored App was smoked by the run that built it; its runtime descriptor matches that\n'
    + '    // run\'s preparation, not this one\'s.\n'
    + "    if (!process.env.TOKENSCOWORK_MAC_RESUME_APP) await execute(['exec', 'tsx', 'scripts/smoke-packaged-runtime.ts'], targetEnv)\n"
    + '    await withMacOSNotarizationProxy(mac?.notarizationProxy, () => packageMacOSArtifacts({\n',
    'packaged smoke')
  return replaceOnce(text,
    '    await execute([\n'
    + '      ...desktopElectronBuilderArguments(target, true),\n'
    + "      '--config.mac.notarize=false',\n"
    + '    ], electronBuilderEnv)\n',
    '    // TokensCowork: a resumed notarization restores the signed App the failed run saved (same code directory\n'
    + '    // hash, so the original submission\'s ticket staples to it) instead of building and signing a new one.\n'
    + '    const resumeApp = process.env.TOKENSCOWORK_MAC_RESUME_APP\n'
    + '    if (resumeApp) {\n'
    + "      const appDirectory = join(buildPaths.artifacts, target.arch === 'arm64' ? 'mac-arm64' : 'mac')\n"
    + '      rmSync(appDirectory, { recursive: true, force: true })\n'
    + '      mkdirSync(appDirectory, { recursive: true })\n'
    + "      const { execFileSync } = await import('node:child_process')\n"
    + "      execFileSync('/usr/bin/ditto', ['-x', '-k', resumeApp, appDirectory], { stdio: 'inherit' })\n"
    + "      if (journal) recordPackagingEvent(journal, { type: 'notary-resume-app', directory: appDirectory })\n"
    + '    } else {\n'
    + '      await execute([\n'
    + '        ...desktopElectronBuilderArguments(target, true),\n'
    + "        '--config.mac.notarize=false',\n"
    + '      ], electronBuilderEnv)\n'
    + '    }\n',
    'signed directory build')
}

/** 打包期 Office 自检里 office-kit 的超时，与产品 bundle 给用户的一致（desktop-product.cordis.patch.yml office-kit）。 */
export const OFFICE_SMOKE_TIMEOUT_MS = 150_000

/**
 * 打包期运行时自检（prepare:dsh 的 runtime:smoke）的 Office 一步：自检宿主的 profile 补丁把 office-kit 超时设成
 * 150 s（默认 60 s；GitHub Intel macOS runner 上冷启动 LibreOffice 偶发超过 60 s，T0135 三次 x64 演练 48 / 129 /
 * 207 s，第三次超时），请求等待相应放宽；这一步（只这一步）因 LibreOffice 超时失败时重试一次。
 */
export function officeSmokeTimeout(source) {
  let text = replaceOnce(source,
    "    writeFileSync(join(profile, 'cordis.patch.yml'), '- id: webserver\\n  config:\\n    host: 127.0.0.1\\n    port: 0\\n')\n",
    '    // TokensCowork: the product gives office-kit 150 s (slow cold LibreOffice starts on Intel macOS runners); the smoke\n'
    + '    // Host uses the same, since it checks the shipped runtime, not the 60 s default.\n'
    + "    writeFileSync(join(profile, 'cordis.patch.yml'), '- id: webserver\\n  config:\\n    host: 127.0.0.1\\n    port: 0\\n'\n"
    + `      + '- id: office-kit\\n  config:\\n    timeoutMs: ${OFFICE_SMOKE_TIMEOUT_MS}\\n')\n`,
    'smoke profile patch')
  text = replaceOnce(text,
    '    for (const { extension } of inputs) {\n'
    + '      const converted = await fetch(new URL(`/desktop-smoke-office/${extension}`, ready.url), {\n'
    + '        headers: { cookie }, signal: AbortSignal.timeout(120_000),\n'
    + '      })\n',
    '    // TokensCowork: one retry, for this Office step only, when LibreOffice timed out (a slow runner, not a broken runtime).\n'
    + '    const officeRequest = async (path: string, timeoutMs: number): Promise<Response> => {\n'
    + '      const attempt = () => fetch(new URL(path, ready.url), { headers: { cookie }, signal: AbortSignal.timeout(timeoutMs) })\n'
    + '      const first = await attempt()\n'
    + '      if (first.ok) return first\n'
    + '      const reason = await first.text()\n'
    + '      if (!/timed out/iu.test(reason)) return new Response(reason, { status: first.status })\n'
    + '      console.log(`desktop runtime: ${path} timed out once; retrying (TokensCowork)`)\n'
    + '      return attempt()\n'
    + '    }\n'
    + '    for (const { extension } of inputs) {\n'
    + '      const converted = await officeRequest(`/desktop-smoke-office/${extension}`, 300_000)\n',
    'conversion request')
  return replaceOnce(text,
    '      const operations = await fetch(new URL(`/desktop-smoke-office-operations/${extension}`, ready.url), {\n'
    + '        headers: { cookie }, signal: AbortSignal.timeout(240_000),\n'
    + '      })\n',
    '      const operations = await officeRequest(`/desktop-smoke-office-operations/${extension}`, 600_000)\n',
    'operations request')
}

const windowsNative = 'packages/computer-use/cua-windows/native'
const animator = 'packages/computer-use/cua-animations/native/windows/animator'
// 来自 NuGet 11.0.1 锁定还原。仅更新 Json 闭包中锁在 11.0.0 的条目，保留其他包的依赖约束。
const jsonHashes = {
  'System.Text.Json': 'kG6MwRvVAzYZyiGYddvC9vqL5FXJva0nGCW69oAsCmWh3zxipvz2QC78o+Z42wH8lSCI4E7vP4Hk9TvhcLmCwA==',
  'Microsoft.Bcl.AsyncInterfaces': 'Osa6UQkXbcAwUCKOUHQrIA+BhHp3y49IccCEE2ZYLwYbvdpPkIbrafd71Ry1psNLBz4pc729bbX1Gkrz/XVjFw==',
  'System.IO.Pipelines': 'feMBVdqRSSusRELiA8eS5GTUUbo3nacQMsqlLteqQ1BLkHoW960jgcW8fSwYr483UWn2QL6cZfpp7FFqmvu1tw==',
  'System.Text.Encodings.Web': 'v392Ljqdp5GlxJocaEJ+h0md6vf/7aBhSAYki0rMXw4KzZDkhFT6QdVy8njfdrl8T5Xy48GDa0QB0UTgYYzG8g=='
}

function updateJsonLock(source, key) {
  const lock = JSON.parse(source)
  const groups = Object.values(lock.dependencies)
  if (groups.filter(group => group['System.Text.Json']?.resolved === '11.0.0').length !== 1) {
    throw new Error(`${key}: expected one System.Text.Json 11.0.0 lock entry`)
  }
  for (const group of groups) {
    for (const [name, entry] of Object.entries(group)) {
      if (Object.hasOwn(jsonHashes, name) && entry.resolved === '11.0.0') {
        entry.resolved = '11.0.1'
        entry.contentHash = jsonHashes[name]
        if (entry.requested === '[11.0.0, )') entry.requested = '[11.0.1, )'
      }
      if (name === 'System.Text.Json' || name === 'cuaprotocol') {
        for (const [dep, version] of Object.entries(entry.dependencies ?? {})) {
          if (Object.hasOwn(jsonHashes, dep)) entry.dependencies[dep] = version.replace('11.0.0', '11.0.1')
        }
      }
    }
  }
  if (key === 'protocolLock') {
    if ('net10.0' in lock.dependencies) throw new Error('Recheck upstream protocol targets')
    Object.assign(lock.dependencies, JSON.parse(readFileSync(resolve(assets, 'protocol-net10.lock.json'), 'utf8')))
  }
  return JSON.stringify(lock, null, 2) + (source.endsWith('\n') ? '\n' : '')
}

export default [
  {
    id: 'platform.windows-json',
    phase: 'prepare',
    upstream: ['harness'],
    kind: 'workaround',
    files: {
      protocol: `${windowsNative}/protocol/CuaProtocol.csproj`,
      animator: `${animator}/CuaAnimator.csproj`,
      protocolLock: `${windowsNative}/protocol/packages.lock.json`,
      entryLock: `${windowsNative}/entry/packages.lock.json`,
      testsLock: `${windowsNative}/tests/packages.lock.json`,
      animatorLock: `${animator}/packages.lock.json`,
    },
    apply: ({ protocol, animator, ...locks }) => {
      const upgrade = text => replaceOnce(text, 'Include="System.Text.Json" Version="11.0.0"',
        'Include="System.Text.Json" Version="11.0.1"', 'System.Text.Json')
      return {
        // 11.0.1 的 net48 和 net10.0 程序集版本不同。测试与入口各自引用同一目标框架的协议库。
        protocol: replaceOnce(upgrade(protocol), '<TargetFramework>net48</TargetFramework>',
          '<TargetFrameworks>net48;net10.0</TargetFrameworks>', 'CuaProtocol'),
        animator: upgrade(animator),
        ...Object.fromEntries(Object.entries(locks).map(([key, text]) => [key, updateJsonLock(text, key)])),
      }
    },
    why: 'Windows 电脑操作协议和动画程序固定的 System.Text.Json 11.0.0 触发两项 NU1903。同步更新项目引用、传递依赖与四份 NuGet 锁文件。',
    retireWhen: '上游更新依赖后移除，分别对协议、入口、测试和动画程序执行 dotnet restore --locked-mode 与全依赖审计。',
  },
  {
    id: 'platform.windows-pointer-timeout',
    phase: 'prepare',
    upstream: ['harness'],
    kind: 'workaround',
    files: { feedback: 'packages/computer-use/cua-animations/native/windows/animator/WindowFeedback.cs' },
    apply: ({ feedback }) => {
      // Cold WPF/GPU setup can consume the budget before the first motion is published.
      const start = 'var cooldown = await Invoke<double?>('
      const end = 'if (cooldown is not { } rest)'
      requireOnce(feedback, start)
      requireOnce(feedback, end)
      const block = feedback.slice(feedback.indexOf(start), feedback.indexOf(end))
      const guarded = replaceOnce(block, 'if (Animated)', `// Publish only the missing first frame after a cold start. Never replay input.
                    var expired = token.IsCancellationRequested;
                    if (expired &&
                        (s.LastMotion != null || !s.Acting.Contains(owner) || s.PlacedPointer == null))
                        return null;
                    if (Animated && !expired)`, 'pointer cooldown')
      return { feedback: replaceOnce(feedback, block,
        replaceOnce(guarded, 'token);', 'CancellationToken.None);', 'first frame dispatch'), 'pointer setup') }
    },
    why: 'Windows 首次创建 GPU 边框和 WPF 指针可能耗尽指令时限，导致预览收不到首个坐标。仅允许仍在操作且尚无坐标的窗口补发静态首帧，后续动画仍受原时限约束。',
    retireWhen: '上游能在冷启动超时后发布首帧时移除。用原版 --overlays 和临时将首次 point 限制到 50 ms 的副本检查 40、140、110 三次坐标与淡出。',
  },
  {
    id: 'platform.windows-smoke-path',
    phase: 'prepare',
    upstream: ['harness'],
    kind: 'workaround',
    files: { smoke: 'apps/desktop/scripts/smoke-packaged-runtime.ts' },
    apply: ({ smoke }) => {
      const call = "await smokePreparedRuntime(join(resources, 'app.asar', 'dsh'), executable, join(resources, 'runtime'), descriptor)"
      return { smoke: replaceOnce(smoke, call, `if (!windows) {
  ${call}
} else {
  // A junction still exposes the long real path to LibreOffice. Smoke-test a short-lived copy.
  const { cp, mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const dir = await mkdtemp(join(tmpdir(), 'tc-'))
  try {
    const app = unpackedDesktopPaths(dir, target)
    await cp(dirname(executable), dirname(app.executable), { recursive: true })
    await smokePreparedRuntime(join(app.resources, 'app.asar', 'dsh'), app.executable, join(app.resources, 'runtime'), descriptor)
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 })
  }
}`, 'packaged runtime smoke') }
    },
    why: 'Windows 深层检出目录下，安装包自检的 Python 加载 _elementpath 时超过路径上限。LibreOffice 会把目录联接还原成长路径。将 win-unpacked 复制到临时短路径执行完整自检，结束后清理副本。',
    retireWhen: '上游自检支持短路径或 Python 可在深层路径加载扩展后，去掉覆盖并在长目录重跑 Windows 安装包自检。',
  },
  {
    id: 'platform.office-smoke-timeout',
    phase: 'prepare',
    upstream: ['harness', 'product'],
    kind: 'workaround',
    files: { smoke: 'apps/desktop/scripts/smoke-runtime.ts' },
    apply: ({ smoke }) => ({ smoke: officeSmokeTimeout(smoke) }),
    why: '打包期运行时自检的 Office 一步在 GitHub Intel macOS runner 上偶发超时（同一提交三次 x64 演练 48 / 129 / 207 s，第三次 LibreOffice conversion timed out，ARM64 27–32 s），真发版遇到会整次失败。自检宿主的 office-kit 超时改成与产品一致的 150 s（默认 60 s），请求等待相应放宽，LibreOffice 超时时这一步重试一次。',
    retireWhen: '上游自检的 Office 超时可配置或默认够用，或 x64 不再在 Intel runner 上打包时删除。',
  },
  {
    id: 'platform.notary-resume',
    phase: 'prepare',
    upstream: ['harness'],
    kind: 'customization',
    files: {
      helper: { path: 'apps/desktop/scripts/tokenscowork-notary.mjs', optional: true },
      notarytool: 'apps/desktop/scripts/logged-notarytool.mjs',
      packageTarget: 'apps/desktop/scripts/package-target.ts',
    },
    apply: ({ notarytool, packageTarget }) => ({
      helper: readFileSync(resolve(assets, 'tokenscowork-notary.mjs'), 'utf8'),
      notarytool: boundedNotarytool(notarytool),
      packageTarget: resumeSignedApp(packageTarget),
    }),
    why: '0.7.x 的 macOS 公证超时后能按原提交续等、不用重新打包（IN3，用户 2026-12-11 定移植）。官方流程的 notarytool wait 不设上限，Apple 慢时一直等到打包作业超时被取消，签好的 App 和提交编号一起丢失。这里给每次 wait 加上限（默认 40m，低于作业的 150 分钟），失败时发布工作流保存已签名 App 与 App 提交编号；续接运行恢复同一个 App、等原提交、钉票，DMG 与更新清单照常重新生成并公证。',
    retireWhen: '上游打包流程自己支持公证超时后按原提交续接时删除。',
  },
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
    why: '本机出包 4 次有 3 次在 inspector DevTools 目录改名处 EPERM（Defender 扫描），重试后稳定。',
    retireWhen: '上游加入同类重试，或 CI / 本机连续出包不再出现 EPERM。',
  },
  {
    id: 'platform.mac-cua-lipo',
    phase: 'prepare',
    upstream: ['harness'],
    kind: 'workaround',
    files: { helper: 'scripts/cua-helper/package.ts' },
    apply: ({ helper }) => ({
      helper: replaceOnce(helper,
        "['-verify_arch', architecture === 'x64' ? 'x86_64' : 'arm64', join(application, executable)]",
        "[join(application, executable), '-verify_arch', architecture === 'x64' ? 'x86_64' : 'arm64']",
        'CUA helper lipo input'),
    }),
    why: 'Xcode 26.6 的 lipo 会将 -verify_arch 之后的路径当作架构名。沿用官方 SSH 助手的参数顺序，先给出二进制路径。',
    retireWhen: '官方助手把输入路径放在 -verify_arch 之前，且两种 Mac 架构均通过打包校验后移除。',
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
