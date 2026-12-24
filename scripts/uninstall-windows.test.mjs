import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve, win32 } from 'node:path'
import test from 'node:test'
import { keepUserDataOnUninstall } from '../build/modules/platform/overlays.mjs'

import {
  buildUninstallArguments,
  isUninstallComplete,
  normalizeInstallInfo,
  parseUninstallExecutable,
} from './uninstall-windows.mjs'

/* --------------------- _?= 的两条硬约束 --------------------- */

test('puts _?= last so NSIS parses it as the in-place directory', () => {
  const args = buildUninstallArguments('C:\\Apps\\TokensCowork', { deleteAppData: true })
  assert.equal(args.at(-1), `_?=${win32.resolve('C:\\Apps\\TokensCowork')}`)
  assert.deepEqual(args.slice(0, -1), ['/S', '--delete-app-data'])
})

test('leaves the _?= path unquoted because NSIS takes quotes literally', () => {
  const args = buildUninstallArguments('C:\\Program Files\\TokensCowork')
  const flag = args.at(-1)
  assert.ok(!flag.includes('"'), `path must stay unquoted, got ${flag}`)
  assert.equal(flag, `_?=${win32.resolve('C:\\Program Files\\TokensCowork')}`)
})

test('keeps user data by default because deletion is opt-in', () => {
  const args = buildUninstallArguments('C:\\Apps\\TokensCowork')
  assert.deepEqual(args, ['/S', `_?=${win32.resolve('C:\\Apps\\TokensCowork')}`])
})

test('keeps user data when the caller explicitly declines deletion', () => {
  const args = buildUninstallArguments('C:\\Apps\\TokensCowork', { deleteAppData: false })
  assert.ok(!args.includes('--delete-app-data'))
})

test('never emits /KEEP_APP_DATA, which the uninstaller does not parse', () => {
  // uninstaller.nsh 只 GetOptions "--delete-app-data"；/KEEP_APP_DATA 没有解析分支。
  for (const options of [undefined, { deleteAppData: true }, { deleteAppData: false }]) {
    const args = buildUninstallArguments('C:\\Apps\\TokensCowork', options)
    assert.ok(!args.includes('/KEEP_APP_DATA'), `unparsed flag leaked: ${args.join(' ')}`)
  }
})

test('resolves a relative directory so NSIS never receives an ambiguous path', () => {
  const args = buildUninstallArguments('.\\stage')
  assert.equal(args.at(-1), `_?=${win32.resolve('.\\stage')}`)
})

test('rejects an empty or non-string install directory', () => {
  for (const value of ['', '   ', undefined, null, 42, {}]) {
    assert.throws(() => buildUninstallArguments(value), /install directory is required/u)
  }
})

/* ------------------ 注册表记录与卸载命令解析 ------------------ */

test('extracts the quoted uninstaller path and ignores registry arguments', () => {
  assert.equal(
    parseUninstallExecutable('"C:\\Users\\tester\\AppData\\Local\\Programs\\TokensCowork\\Uninstall TokensCowork.exe" /currentuser'),
    'C:\\Users\\tester\\AppData\\Local\\Programs\\TokensCowork\\Uninstall TokensCowork.exe',
  )
})

test('extracts an unquoted executable without retaining arguments', () => {
  assert.equal(
    parseUninstallExecutable('C:\\Tools\\uninstall.exe /S'),
    'C:\\Tools\\uninstall.exe',
  )
})

test('derives the install directory when electron-builder omits InstallLocation', () => {
  assert.deepEqual(
    normalizeInstallInfo({
      InstallLocation: '',
      UninstallString: '"C:\\Users\\tester\\AppData\\Local\\Programs\\TokensCowork\\Uninstall TokensCowork.exe" /currentuser',
    }),
    {
      installLocation: win32.resolve('C:\\Users\\tester\\AppData\\Local\\Programs\\TokensCowork'),
      uninstallString: 'C:\\Users\\tester\\AppData\\Local\\Programs\\TokensCowork\\Uninstall TokensCowork.exe',
    },
  )
})

test('prefers a populated InstallLocation from the registry', () => {
  assert.equal(
    normalizeInstallInfo({
      InstallLocation: 'C:\\Apps\\TokensCowork',
      UninstallString: '"C:\\Elsewhere\\Uninstall TokensCowork.exe" /currentuser',
    }).installLocation,
    win32.resolve('C:\\Apps\\TokensCowork'),
  )
})

/* ------------- 成功判定：只信文件系统，不信退出码 ------------- */

test('treats a removed directory as a completed uninstall', () => {
  assert.equal(isUninstallComplete([], false), true)
})

test('accepts the uninstaller left behind by in-place execution', () => {
  assert.equal(isUninstallComplete(['Uninstall TokensCowork.exe'], true), true)
  assert.equal(isUninstallComplete(['uninstall.exe'], true), true)
})

test('rejects a directory where the application files survived', () => {
  // 这正是缺陷的表现：卸载器返回 0，程序原封不动。
  assert.equal(isUninstallComplete(['TokensCowork.exe', 'resources'], true), false)
  assert.equal(isUninstallComplete(['Uninstall TokensCowork.exe', 'resources'], true), false)
})

test('rejects a directory holding a lookalike that is not the uninstaller', () => {
  assert.equal(isUninstallComplete(['Uninstall TokensCowork.exe.bak'], true), false)
  assert.equal(isUninstallComplete(['NotUninstall.exe'], true), false)
})

/* ---------------------- 官方桌面安装器与产品覆盖 ---------------------- */

function readInstallerFile(path) {
  return readFileSync(resolve(import.meta.dirname, '../deepseek-harness/apps/desktop', path), 'utf8')
    .replaceAll('\r\n', '\n')
}

function nsisFunction(source, name) {
  const body = source.split('Function ' + name + '\n')[1]?.split('\nFunctionEnd')[0]
  assert.ok(body, 'missing NSIS function ' + name)
  return body
}

test('keeps user data even on a manual uninstall and still cleans registration', () => {
  const installer = readInstallerFile('scripts/installer.nsh')
  const uninstall = keepUserDataOnUninstall(readInstallerFile('installer/uninstall.nsh'))
  assert.match(installer, /!macro customUnInstall\s+Call un\.BeginCleanup\s+Call un\.CleanRegistration\s+Call un\.CleanData/u)
  const cleanData = nsisFunction(uninstall, 'un.CleanData')
  // 验证条件块外的提前返回，不能只匹配上游在升级时的条件返回。
  const code = cleanData.replace(/;[^\n]*/gu, '')
  assert.match(code, /^\s*\$\{If\} \$\{isUpdated\}\s+\$\{OrIf\} \$UnDirectoryOnly == 1\s+Return\s+\$\{EndIf\}\s+Return\s+\$\{GetParameters\}/u)
})

test('rejects an unsafe uninstall directory before payload deletion and exits on cleanup failure', () => {
  const begin = nsisFunction(readInstallerFile('installer/uninstall.nsh'), 'un.BeginCleanup')
  assert.match(begin, /::UninstallPrepare[^\n]*\n\s*\$\{If\} \$0 != 0[^]*?SetErrorLevel 2\s+Quit[^]*?::UninstallPayload/u)
  assert.match(begin, /::UninstallPayload[^\n]*\n\s*\$\{If\} \$0 != 0[^]*?Goto cleanupRetry[^]*?SetErrorLevel 2\s+Quit/u)
})

test('backs up an occupied target and removes only an empty target before promotion', () => {
  const promote = nsisFunction(readInstallerFile('scripts/installer-directories.nsh'), 'dshPromoteDirectories')
  assert.match(promote, /"backup"[^]*?StrCpy \$dshOldMoved "1"\s+\$\{Else\}[^]*?"remove-empty"[^]*?"promote"/u)
  for (const operation of ['backup', 'remove-empty', 'promote']) {
    const failure = promote.split('"' + operation + '"')[1]
    assert.match(failure, /^\s*\$\{If\} \$dshDirectoryError != 0\s+Call dshRollbackDirectories\s+!insertmacro dshReportDirectoryFailure\s+SetErrors\s+Return/u)
  }
})

test('restores the old installation on rollback and keeps the backup if restoration fails', () => {
  const rollback = nsisFunction(readInstallerFile('scripts/installer-directories.nsh'), 'dshRollbackDirectories')
  assert.match(rollback, /\$\{If\} \$dshOldMoved == "1"\s+!insertmacro dshDirectoryOperation "\$dshOldDirectory" "\$dshFinalDirectory" \$dshRestoreError "restore"/u)
  assert.match(rollback, /\$\{If\} \$dshRestoreError != 0[^]*?Return\s+\$\{EndIf\}\s+StrCpy \$dshOldMoved ""/u)
  assert.doesNotMatch(rollback, /RMDir[^\n]*\$dshOldDirectory/u)
})
