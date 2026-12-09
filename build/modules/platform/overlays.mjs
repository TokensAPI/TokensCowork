/* platform：与产品身份无关的平台与安装器调整。 */
import { insertBefore, replaceOnce } from '../../pipeline/anchors.mjs'

const uninstall = 'apps/desktop/installer/uninstall.nsh'
const devtools = 'packages/experimental/inspector/scripts/build-devtools.ts'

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

export default [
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
]
