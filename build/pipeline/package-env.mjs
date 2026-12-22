/* ====================================================================
 * 打包配置：按官方打包脚本的约定写 apps/desktop/.env.windows / .env.macos。
 * 应用标识、更新环境、关闭强制更新来自 product.json；macOS 签名与公证凭据
 * 来自 CI Secrets（APPLE_*，见 mac-signing.mjs），p12 解码到临时文件，
 * 文件与 .env 都只在 staging 里、打包后删除，不进仓库、不打印。
 * ==================================================================== */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { adaptAppleReleaseEnvironment, selectMacSigningMode } from './mac-signing.mjs'

/** Windows 安装包 7z 压缩级别（上游 DSH_DESKTOP_WINDOWS_COMPRESSION_LEVEL 只接受 3 或 7）。 */
export const WINDOWS_COMPRESSION_LEVEL = '7'

/** dotenv 值：单引号原样；含单引号时用双引号；两者都含则拒绝。 */
export function dotenvValue(value) {
  const text = String(value)
  if (/[\r\n\0]/u.test(text)) throw new Error('package env: values cannot contain line breaks')
  if (!text.includes("'")) return `'${text}'`
  if (!text.includes('"') && !text.includes('\\')) return `"${text}"`
  throw new Error('package env: value contains both quote kinds')
}

export function renderDotenv(settings) {
  return `${Object.entries(settings).map(([name, value]) => `${name}=${dotenvValue(value)}`).join('\n')}\n`
}

/** 两个平台共用：应用标识、生产更新环境（源站取 product.json，构建时已写进上游配置）、不带强制更新策略。 */
export function sharedSettings(product) {
  return {
    DSH_DESKTOP_APP_ID: product.product.appId,
    DSH_DESKTOP_AUTO_UPDATE_ENV: 'production',
    DSH_DESKTOP_MANDATORY_UPDATE_CONFIG: 'off',
  }
}

/**
 * 写入目标平台的 .env 文件。
 * @returns {{ path: string, signing: 'unsigned' | 'signed', cleanup: () => void }}
 */
export function writePackageEnvironment({ product, stage, platform, environment = process.env, run }) {
  const desktop = resolve(stage, 'apps/desktop')
  if (platform === 'win32') {
    const path = join(desktop, '.env.windows')
    // 差分更新要求安装包内 7z 非固实、1 MB 字典（electron-builder 固定），能调的只有压缩级别：上游提供 3 / 7 两档。
    // 0.8.0 的载荷实测 3 档 331.0 MB、7 档 305.3 MB；0.7.x 是固实 64 MB 字典、没有差分包，所以更小。
    writeFileSync(path, renderDotenv({ ...sharedSettings(product), DSH_DESKTOP_WINDOWS_COMPRESSION_LEVEL: WINDOWS_COMPRESSION_LEVEL }), { mode: 0o600 })
    // Windows 代码签名证书尚未办理（T0128）：只出未签名安装包。
    return { path, signing: 'unsigned', cleanup: () => rmSync(path, { force: true }) }
  }
  const path = join(desktop, '.env.macos')
  if (selectMacSigningMode(environment) !== 'signed') {
    writeFileSync(path, renderDotenv(sharedSettings(product)), { mode: 0o600 })
    return { path, signing: 'unsigned', cleanup: () => rmSync(path, { force: true }) }
  }
  const apple = adaptAppleReleaseEnvironment(environment, run)
  const secrets = mkdtempSync(join(tmpdir(), 'tcw-mac-signing-'))
  const p12 = join(secrets, 'developer-id.p12')
  writeFileSync(p12, Buffer.from(apple.MAC_CERT_P12_BASE64, 'base64'), { mode: 0o600 })
  writeFileSync(path, renderDotenv({
    ...sharedSettings(product),
    DSH_DESKTOP_MACOS_SIGNING_IDENTITY: apple.MACOS_SIGN_IDENTITY.replace(/^Developer ID Application:\s*/u, ''),
    DSH_DESKTOP_MACOS_TEAM_ID: apple.APPLE_TEAM_ID.trim(),
    CSC_LINK: p12,
    CSC_KEY_PASSWORD: apple.CSC_KEY_PASSWORD,
    APPLE_ID: apple.APPLE_ID.trim(),
    APPLE_APP_SPECIFIC_PASSWORD: apple.APPLE_APP_SPECIFIC_PASSWORD,
    APPLE_TEAM_ID: apple.APPLE_TEAM_ID.trim(),
  }), { mode: 0o600 })
  return {
    path,
    signing: 'signed',
    cleanup: () => { rmSync(path, { force: true }); rmSync(secrets, { recursive: true, force: true }) },
  }
}
