// platform.foreign-native-files：在固定的上游 runtime-file-policy.ts 上套用覆盖，按三个打包目标核对剔除与保留。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { dropForeignNativeFiles } from './overlays.mjs'

const pristine = readFileSync(resolve(import.meta.dirname, '../../../deepseek-harness/apps/desktop/scripts/runtime-file-policy.ts'), 'utf8')
const load = async source => (await import(`data:text/javascript,${encodeURIComponent(stripTypeScriptTypes(source))}`)).desktopRuntimeFileExclusion
const exclude = await load(dropForeignNativeFiles(pristine))
const upstream = await load(pristine)

const targets = {
  'win-x64': [{ platform: 'win32', arch: 'x64' }, 'win32-x64'],
  'mac-arm64': [{ platform: 'darwin', arch: 'arm64' }, 'darwin-arm64'],
  'mac-x64': [{ platform: 'darwin', arch: 'x64' }, 'darwin-x64'],
}
const frame = 'node_modules/@deepseek-ai/libreoffice-kit/frame-forwarding'
const conpty = 'node_modules/node-pty/third_party/conpty/1.25.260303002'

test('every target keeps only its own frame-forwarding prebuild', () => {
  for (const [name, [target, engine]] of Object.entries(targets)) {
    for (const platform of ['darwin-arm64', 'darwin-x64', 'win32-arm64', 'win32-x64']) {
      for (const file of ['frame-forwarding.node', 'manifest.json']) {
        const path = `${frame}/prebuilds/${platform}/${file}`
        const reason = exclude(path, target, engine)
        if (platform === engine) assert.equal(reason, undefined, `${name} 必须保留 ${path}`)
        else assert.equal(reason, 'frame-forwarding other platform', `${name} 应剔除 ${path}`)
      }
    }
    // 目录本身与加载器、SDK 描述都保留。
    for (const path of [`${frame}/prebuilds`, `${frame}/index.mjs`, `${frame}/sdk.json`, `${frame}/package.json`]) {
      assert.equal(exclude(path, target, engine), undefined, `${name} 必须保留 ${path}`)
    }
  }
})

test('Windows keeps only the ConPTY of its own architecture; node-pty prebuilds are untouched', () => {
  const [win, engine] = targets['win-x64']
  for (const file of ['', '/conpty.dll', '/OpenConsole.exe']) {
    assert.equal(exclude(`${conpty}/win10-arm64${file}`, win, engine), 'node-pty ConPTY other architecture')
    assert.equal(exclude(`${conpty}/win10-x64${file}`, win, engine), undefined)
  }
  // 上游用例里的无版本目录写法同样适用。
  assert.equal(exclude('node_modules/node-pty/third_party/conpty/win10-arm64/conpty.dll', win, engine), 'node-pty ConPTY other architecture')
  assert.equal(exclude('node_modules/node-pty/third_party/conpty/win10-x64/OpenConsole.exe', win, engine), undefined)
  for (const path of ['node_modules/node-pty/prebuilds/win32-x64/conpty.node', 'node_modules/node-pty/prebuilds/win32-x64/conpty/conpty.dll',
    'node_modules/node-pty/build/Release/conpty/OpenConsole.exe', `${conpty}`]) {
    assert.equal(exclude(path, win, engine), undefined, path)
  }
})

test('everything outside the two rules behaves exactly like upstream', () => {
  const samples = [
    'node_modules/@deepseek-ai/libreoffice-kit-win32-x64/bin/dsoffice.exe',
    'node_modules/@deepseek-ai/libreoffice-kit-darwin-arm64/bin/dsoffice',
    'node_modules/@deepseek-ai/libreoffice-kit/lib/index.js',
    'node_modules/@deepseek-ai/libreoffice-kit/prebuilds.json',
    'node_modules/node-pty/prebuilds/win32-arm64/conpty.node',
    'node_modules/node-pty/prebuilds/darwin-x64/pty.node',
    'node_modules/node-pty/prebuilds/win32-x64/conpty.pdb',
    `${conpty}/win10-x64/conpty.dll`,
    'node_modules/@img/sharp-win32-x64/lib/libvips-42.dll',
    'node_modules/sherpa-onnx-win-x64/onnxruntime.dll',
    'node_modules/@koromix/koffi-win32-x64/win32_x64/koffi.lib',
    'node_modules/.pnpm/cache',
    'node_modules/example/index.d.ts',
  ]
  for (const [target, engine] of Object.values(targets)) {
    for (const path of samples) assert.equal(exclude(path, target, engine), upstream(path, target, engine), `${target.platform}-${target.arch} ${path}`)
  }
  // macOS 上整个 third_party/conpty 仍按上游规则剔除。
  assert.equal(exclude(`${conpty}/win10-arm64/conpty.dll`, targets['mac-arm64'][0], 'darwin-arm64'), 'node-pty Windows ConPTY sources')
})

test('the overlay fails loudly when the upstream anchor moves', () => {
  assert.throws(() => dropForeignNativeFiles(pristine.replace("'@koromix/koffi-win32-x64'", "'@koromix/koffi'")), /锚点/u)
})
