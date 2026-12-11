/* ====================================================================
 * platform 覆盖登记表
 * 系统代理回退、Windows ACL 启动链与安装器、打包身份与 macOS 单架构签名。
 * ==================================================================== */
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { desktopFiles as d, installedOverlay } from '../../pipeline/stage-targets.mjs'
import {
  alignFsExtArchitecture,
  alignMacEntitlementArchitecture,
  alignMacReleaseChecks,
  alignMacReleaseVerification,
  alignPackagedAgentsAnywhereCheck,
  configureDesktopPackage,
} from './desktop-packaging-overlay.mjs'
import { bridgeDesktopSystemProxy, bridgeWebFetchSystemProxy } from './system-proxy-overlay.mjs'
import { addWindowsAclHostConsole, addWindowsAclInfrastructureFuse, alignWindowsAclConsoleSpec } from './windows-acl-overlay.mjs'
import { addWindowsInstallerGuard, pinNsisResources } from './windows-installer-overlay.mjs'
import { configureWindowsStorePackage, skipAppUserModelIdInStorePackage, storeManifestTemplate } from './windows-store-overlay.mjs'

const asset = (...parts) => resolve(import.meta.dirname, ...parts)

/** MSIX 商店包图标：assets/windows/store/ 下全部 PNG（generate.mjs 从品牌图标生成，入库）。 */
const STORE_ASSETS = readdirSync(asset('assets/windows/store')).filter(name => name.endsWith('.png')).sort()

export default [
  {
    id: 'platform.system-proxy-bridge',
    phase: 'prepare',
    upstream: ['desktop'],
    kind: 'compatibility',
    files: { main: d.main, supervisor: d.hostProcess, host: d.hostProcessEntry },
    apply: ({ main, supervisor, host }) => ({
      main: bridgeDesktopSystemProxy(main, 'main'),
      supervisor: bridgeDesktopSystemProxy(supervisor, 'supervisor'),
      host: bridgeDesktopSystemProxy(host, 'host'),
    }),
    changes: '在主进程、supervisor 与隔离 Host 之间新增按 URL 查询 Electron 系统代理的通道（上游没有）。',
    requirements: ['E10'],
    why: '主进程、supervisor 与隔离 Host 之间建立按 URL 查询 Electron 系统代理的通道，供 web-fetch 回退使用。',
    retireWhen: '随 platform.web-fetch-proxy-fallback 一起移除。',
  },
  {
    id: 'platform.mac-adhoc-sign',
    phase: 'prepare',
    upstream: ['desktop'],
    kind: 'compatibility',
    copy: [[asset('mac-adhoc-sign.ts'), 'dsh-plugin-desktop/scripts/mac-unsigned-after-pack.ts']],
    changes: '没有正式签名凭据时，用产品的 ad-hoc 签名脚本替换上游 mac 未签名打包的 afterPack 回调。',
    requirements: ['B9'],
    why: '无正式签名凭据时，替换上游 afterPack 回调为 ad-hoc 签名。',
    retireWhen: '上游提供等效的未签名打包接口后复用。',
  },
  {
    id: 'platform.mac-entitlements-plist',
    phase: 'prepare',
    upstream: ['dsh'],
    kind: 'compatibility',
    // macos-entitlements：应用与 Helper 的签名；jit / node-x64：2.0.18 起给解释器载荷里的 Node 二进制签名（sign-runtime.ts）。
    copy: ['macos-entitlements.plist', 'jit-entitlements.plist', 'node-x64-entitlements.plist'].map(file => [
      resolve(import.meta.dirname, '../../..', 'desktop/deepseek-harness/apps/desktop/scripts', file),
      `deepseek-harness/apps/desktop/scripts/${file}`,
    ]),
    changes: '把上游打包配置引用的 Harness 仓库 entitlements 清单放到 staging 的同一路径。',
    requirements: ['B9'],
    why: '上游 mac 打包配置与解释器载荷签名都把 entitlements 指向同级 Harness 仓库，而 staging 不复制 Harness；按原路径放入清单，codesign 才能读到。',
    retireWhen: '上游把 entitlements 清单移回 dsh-plugin-desktop 内部后移除。',
  },
  {
    id: 'platform.harness-primary-runtime-lock',
    phase: 'prepare',
    upstream: ['dsh'],
    kind: 'compatibility',
    copy: [
      [resolve(import.meta.dirname, '../../..', 'desktop/deepseek-harness/scripts/primary-runtime/lock.json'), 'deepseek-harness/scripts/primary-runtime/lock.json'],
      [resolve(import.meta.dirname, '../../..', 'desktop/deepseek-harness/scripts/primary-runtime/smoke.py'), 'deepseek-harness/scripts/primary-runtime/smoke.py'],
    ],
    changes: '把解释器载荷准备脚本要读的 primary-runtime/lock.json 与 smoke.py 放到 staging 的同一路径。',
    requirements: ['B10'],
    why: '2.0.18 起随包分发 Python/Node 解释器载荷，准备脚本从同级 Harness 读 primary-runtime/lock.json 与 smoke.py，而 staging 不复制 Harness；按原路径放入这两个文件。',
    retireWhen: '上游把解释器锁文件移进 dsh-plugin-desktop 后移除。',
  },
  {
    id: 'platform.windows-acl-assets',
    phase: 'prepare',
    upstream: ['desktop'],
    kind: 'workaround',
    copy: [
      [asset('assets/windows/acl/host-console.ts'), 'dsh-plugin-desktop/src/windows-acl-host-console.ts'],
      [asset('assets/windows/acl/infrastructure-fuse.ts'), 'dsh-plugin-desktop/src/windows-acl-infrastructure-fuse.ts'],
      [asset('assets/windows/acl/product.spec.ts'), 'dsh-plugin-desktop/tests/windows-acl-product.spec.ts'],
    ],
    changes: '向 Desktop 源码加入产品的无窗口宿主控制台、基础设施熔断实现及其 staging 用例。',
    requirements: ['B8'],
    why: '宿主控制台、基础设施熔断的实现与其 staging 回归，供下面两条 ACL 覆盖引用。',
    retireWhen: '随 platform.windows-acl-console 与 platform.windows-acl-fuse 一起移除。',
  },
  {
    id: 'platform.fs-ext-architecture',
    phase: 'prepare',
    upstream: ['desktop'],
    kind: 'compatibility',
    files: { script: d.fsExtPrepare },
    apply: ({ script }) => ({ script: alignFsExtArchitecture(script) }),
    changes: '上游 fs-ext 原生绑定准备脚本改为按外层指定的架构编译，不再只按本机架构。',
    requirements: ['B9'],
    why: 'fs-ext 原生绑定按外层显式指定的架构编译，macOS 两个架构分别构建。',
    retireWhen: '上游 CLI 接受架构参数后移除。',
  },
  {
    id: 'platform.windows-acl-console',
    phase: 'prepare',
    upstream: ['desktop'],
    kind: 'workaround',
    files: { runner: d.windowsAclRunner, spec: d.windowsPwshSandboxTests },
    apply: ({ runner, spec }) => ({
      runner: addWindowsAclHostConsole(runner),
      spec: alignWindowsAclConsoleSpec(spec),
    }),
    changes: '上游 ACL 运行器的 AllocConsole 换成产品无窗口控制台。',
    requirements: ['B8'],
    why: '以产品无窗口控制台替换上游 AllocConsole，修复 0xC0000142 与连续闪窗。',
    retireWhen: '上游覆盖等效启动与后台窗口行为，并通过相同 Windows 真机回归后删除。',
  },
  {
    id: 'platform.windows-acl-fuse',
    phase: 'prepare',
    upstream: ['desktop', 'dsh'],
    kind: 'workaround',
    files: { sandbox: d.windowsPwshSandbox },
    apply: ({ sandbox }) => ({ sandbox: addWindowsAclInfrastructureFuse(sandbox) }),
    changes: '上游 pwsh 沙箱遇到空输出的 0xC0000142 时按会话与模式熔断，不再反复启动。',
    requirements: ['B8'],
    why: '空输出的 0xC0000142 归类为沙箱基础设施失败，按会话与模式熔断，避免重复启动。',
    retireWhen: '上游提供等效 ACL 失败恢复，并通过相同 Windows 真机回归后删除。',
  },
  {
    id: 'platform.windows-store-app-id',
    phase: 'prepare',
    upstream: ['desktop'],
    kind: 'compatibility',
    files: { main: d.main },
    apply: ({ main }) => ({ main: skipAppUserModelIdInStorePackage(main) }),
    changes: '商店包里跳过上游设置 AppUserModelID 的调用，EXE 版不变。',
    requirements: ['B5'],
    why: '商店包已有包标识分配的应用 ID；程序再设 com.tokensapi.tokenscowork 会让任务栏图标分成两个、通知不显示。商店包里跳过，EXE 版不变。',
    retireWhen: '上游按 process.windowsStore 自行跳过，或产品不再上架 Microsoft Store 时删除。',
  },
  {
    id: 'platform.web-fetch-proxy-fallback',
    phase: 'installed',
    upstream: ['dsh'],
    kind: 'compatibility',
    ...installedOverlay('@deepseek-ai/dsh-web-fetch-http', bridgeWebFetchSystemProxy,
      'web-fetch-http is not installed; system proxy bridge cannot be verified'),
    changes: '已安装的 dsh-web-fetch-http 在没有现有路由和显式代理变量时按请求 URL 回退到系统代理。',
    requirements: ['E10'],
    why: '上游已有统一出站代理；仅在没有现有路由和显式代理变量时按请求 URL 查询系统代理，NO_PROXY 与内网限制优先。',
    retireWhen: '上游网页抓取原生支持按 URL 的系统代理回退，且无代理、PAC、取消和内网拒绝回归通过后删除。',
  },
  {
    id: 'platform.package-identity',
    phase: 'configure',
    upstream: ['desktop', 'product'],
    kind: 'customization',
    files: { desktopPackage: d.desktopPackage },
    apply: ({ desktopPackage }, { product, options }) => {
      configureDesktopPackage(desktopPackage, product.product, options.packagingTarget ?? 'default')
      return { desktopPackage }
    },
    changes: '改写 Desktop package.json 的产品版本、appId、安装器名称与 GUID、afterSign 回调，并按打包目标剔除异架构原生依赖。',
    requirements: ['B1', 'B6'],
    why: '产品版本、appId、安装器名称与 GUID、afterSign 公证回调；按打包目标剔除异架构原生依赖（Windows 剔 arm64/ia32，单架构 macOS 按上游 x64ArchFiles 清单剔另一个架构），否则安装包翻倍、签名公证时间翻倍。',
    retireWhen: '产品身份始终保留；上游支持配置化架构裁剪后缩减对应部分。',
  },
  {
    id: 'platform.windows-store-package',
    phase: 'configure',
    upstream: ['desktop', 'product'],
    kind: 'customization',
    files: { desktopPackage: d.desktopPackage },
    apply: ({ desktopPackage }, { product }) => {
      configureWindowsStorePackage(desktopPackage, product.product)
      return { desktopPackage }
    },
    changes: 'electron-builder 配置增加 appx（MSIX）目标与商店包标识。',
    requirements: ['B5'],
    why: 'Microsoft Store 商店包（MSIX）：和 EXE 同一份程序目录多打一个 appx 目标；包标识按 Partner Center 精确填写，不签名（商店收包后签）。',
    retireWhen: '产品不再上架 Microsoft Store 时删除。',
  },
  {
    id: 'platform.windows-store-assets',
    phase: 'configure',
    upstream: ['product'],
    kind: 'customization',
    copy: STORE_ASSETS.map(name => [asset('assets/windows/store', name), `dsh-plugin-desktop/build/appx/${name}`]),
    changes: '向 build/appx 放入产品的开始菜单、任务栏与商店图标。',
    requirements: ['B5'],
    why: 'electron-builder 的 appx 目标从 build/appx 读开始菜单、任务栏、商店图标；不给就用 Electron 默认图标。浅色任务栏要 lightunplated 变体，否则显示带底板的图标。',
    retireWhen: '随 platform.windows-store-package 一起删除。',
  },
  {
    id: 'platform.windows-store-manifest',
    phase: 'configure',
    upstream: ['desktop'],
    kind: 'compatibility',
    files: {
      template: 'dsh-plugin-desktop/node_modules/app-builder-lib/templates/appx/appxmanifest.xml',
      manifest: { path: 'dsh-plugin-desktop/build/appxmanifest.xml', optional: true },
    },
    apply: ({ template }) => ({ manifest: storeManifestTemplate(template) }),
    changes: 'appx 清单模板声明关闭文件与注册表写入重定向。',
    requirements: ['B5'],
    why: 'MSIX 默认把 %APPDATA% 下新建的文件夹转到商店私有目录（本机实测）：没装过 EXE 版的电脑上数据外部看不到、和 EXE 版不互通。在 electron-builder 的清单模板上声明关闭文件与注册表写入重定向。',
    retireWhen: 'electron-builder 的 appx 选项能直接声明关闭写入重定向，或产品不再上架 Microsoft Store 时删除。',
  },
  {
    id: 'platform.mac-packaged-uv-check',
    phase: 'configure',
    upstream: ['desktop'],
    kind: 'compatibility',
    files: { verifier: d.verifyPackagedRuntime },
    apply: ({ verifier }) => ({ verifier: alignPackagedAgentsAnywhereCheck(verifier) }),
    changes: '上游 afterPack 的 uv 检查只检查 DSH_MAC_ARCH 本架构那一个。',
    requirements: ['B9'],
    why: '上游 afterPack 要求两个架构的 uv 都在包里；剔除异架构后只按 DSH_MAC_ARCH 检查本架构那一个。',
    retireWhen: '随 platform.mac-single-arch-release 一起移除。',
  },
  {
    id: 'platform.nsis-resources',
    phase: 'configure',
    upstream: ['desktop'],
    kind: 'workaround',
    files: { desktopPackage: d.desktopPackage },
    apply: ({ desktopPackage }) => {
      pinNsisResources(desktopPackage)
      return { desktopPackage }
    },
    changes: 'NSIS 解压改用验证过的 Unicode 资源，替换捆绑包里错放的 ANSI nsisunz.dll。',
    requirements: ['B1'],
    why: 'NSIS 3.12 捆绑包把 ANSI 版 nsisunz.dll 放进 Unicode 目录；保留新编译器，解压改用验证过的资源。',
    retireWhen: 'electron-builder 资源修复后，覆盖安装与卸载 smoke 通过再删除。',
  },
  {
    id: 'platform.windows-installer-guard',
    phase: 'configure',
    upstream: ['desktop'],
    kind: 'workaround',
    files: {
      desktopPackage: d.desktopPackage,
      guard: { path: 'dsh-plugin-desktop/build/tokenscowork-upgrade-guard.nsh', optional: true },
    },
    apply: ({ desktopPackage }) => addWindowsInstallerGuard(desktopPackage,
      readFileSync(asset('assets/windows/installer/upgrade-guard.nsh'), 'utf8')),
    changes: '安装器增加升级时的文件占用检查，并让卸载保留用户数据（不采用上游的卸载删数据）。',
    requirements: ['B1', 'B2'],
    why: '升级时检查占用、卸载时保留用户数据；拒绝上游改为卸载删除用户数据。',
    retireWhen: '上游安装器等效处理占用与卸载，覆盖安装与卸载 smoke 通过后逐项移除。',
  },
  {
    id: 'platform.mac-single-arch-release',
    phase: 'configure',
    upstream: ['desktop'],
    kind: 'compatibility',
    files: { script: d.releaseMac },
    apply: ({ script }) => ({ script: alignMacReleaseChecks(script) }),
    changes: '上游 release-mac 改为只构建 runner 原生架构，公证交给产品回调，DMG 用 ULFO 且不生成 blockmap。',
    requirements: ['B9'],
    why: 'macOS 只构建 runner 原生架构，不重复 Universal；共享质量检查由 Windows 任务承担，公证交给产品回调；DMG 用 ULFO 压缩并不生成 blockmap（产品更新整包下载，不走 electron-updater 差分），缩短打包时间。',
    retireWhen: '上游支持配置化架构与质量门禁后缩减；上游自己配置 dmg.format / writeUpdateInfo 时删掉对应两项。',
  },
  {
    id: 'platform.mac-release-verification',
    phase: 'configure',
    upstream: ['desktop'],
    kind: 'compatibility',
    files: { script: d.verifyMacRelease },
    apply: ({ script }) => ({ script: alignMacReleaseVerification(script) }),
    changes: '上游 macOS 发布校验只校验所选原生架构。',
    requirements: ['B3'],
    why: '只校验所选原生架构，保留全部签名与公证门禁。',
    retireWhen: '随 platform.mac-single-arch-release 一起移除。',
  },
  {
    id: 'platform.mac-entitlement-arch',
    phase: 'configure',
    upstream: ['desktop'],
    kind: 'compatibility',
    files: { script: d.verifyMacEntitlements },
    apply: ({ script }) => ({ script: alignMacEntitlementArchitecture(script) }),
    changes: '上游 entitlements 校验按所选原生架构核对主程序与全部 Helper。',
    requirements: ['B3'],
    why: '按所选原生架构核对主程序与全部 Helper 的实际签名。',
    retireWhen: '随 platform.mac-single-arch-release 一起移除。',
  },
  {
    id: 'platform.mac-notarization-hook',
    phase: 'configure',
    upstream: ['product'],
    kind: 'customization',
    copy: [[asset('mac-notarization.mjs'), 'dsh-plugin-desktop/scripts/product-notarize.mjs']],
    changes: '加入产品 afterSign 公证脚本：先保存已签名应用与 Apple 提交编号再等待公证，超时可续接。',
    requirements: ['B4'],
    why: 'afterSign 先保存已签名应用、摘要和 Apple 提交编号，再等待公证；超时后可由恢复工作流续接原提交。',
    retireWhen: '始终保留；签名凭据隔离与可恢复公证是产品发布要求。',
  },
]

/** 本模块不修改 staging 的脚本：诊断与外层工具。 */
export const checks = [
  { file: 'staging-windows-acl-smoke.mjs', runBy: '手动：构建后用真实 Electron 验证 ACL runner' },
  { file: 'mac-signing-resolve.mjs', runBy: 'build/build.mjs、macos-build.mjs 与发布工作流选择签名模式' },
  { file: 'mac-notarization.mjs', runBy: '复制为 afterSign 回调；恢复工作流直接调用' },
]
