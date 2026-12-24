import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { replaceOnce } from './anchors.mjs'
import { root } from './paths.mjs'

// The product sends five environment fields. rc.3's own uploader additionally
// collects optional OS build details. Keep their absence a product assertion.
export function sessionLogContract(source) {
  const before = `        // 0.2.3+: the same host facts under the same names and order; only the
        // app version is the product's own rather than the Host's.
        const { appVersion: _ours, ...facts } = body.environment ?? {}
        const { appVersion: _theirs, ...upstreamFacts } = upstream.environment
        assert.deepEqual(Object.keys(body.environment ?? {}), Object.keys(upstream.environment))
        assert.deepEqual(facts, upstreamFacts)`
  const after = `        const { appVersion, ...facts } = body.environment
        assert.equal(typeof appVersion, 'string')
        assert.deepEqual(Object.keys(body.environment), ['appVersion', 'osName', 'osVersion', 'osArch', 'appArch'])
        assert.deepEqual(facts, {
          osName: upstream.environment.osName,
          osVersion: process.platform + ' ' + fixtureOs.release(),
          osArch: fixtureOs.arch(),
          appArch: upstream.environment.appArch,
        })`
  return "import * as fixtureOs from 'node:os'\n" + replaceOnce(source, before, after, 'session log environment assertion')
}

function editTest(directory, id, file, adapt) {
  if (!['tokens-session-log', 'tokens-flight-booking'].includes(id)) throw new Error('Unexpected test fixture')
  const gate = realpathSync(join(root, '.build/plugin-gate'))
  const path = realpathSync(join(directory, 'test', file))
  const [run, kind, plugin, ...rest] = relative(gate, path).split(sep)
  if (!/^(contracts|cases)-[\w-]+$/u.test(run) || !['builtin', 'market'].includes(kind) ||
      plugin !== id || rest.join('/') !== 'test/' + file) throw new Error('Expected an isolated plugin test fixture')
  writeFileSync(path, adapt(readFileSync(path, 'utf8').replaceAll('\r\n', '\n')))
}

export function prepareSessionLogFixture(directory, stage) {
  editTest(directory, 'tokens-session-log', 'host-contract.test.mjs', sessionLogContract)
  prepareWindowsHelper(directory, stage, 'tokens-session-log')
}

export function prepareWindowsHelper(directory, stage, id) {
  // A running desktop locks its native helper. Reuse that build in the test
  // profile instead of asking dotnet to publish over the running executable.
  const helper = join(stage, 'packages/computer-use/cua-windows/native/bin', 'win-' + process.arch, 'dsh-cua-windows.exe')
  if (process.platform === 'win32' && existsSync(helper)) {
    const config = ['- id: cua-windows', '  config:', '    helperPath: ' + JSON.stringify(helper)]
    editTest(directory, id, 'support/live-host.mjs', source => replaceOnce(source, "    '- id: web-runtime',",
      config.map(line => '    ' + JSON.stringify(line) + ',\n').join('') + "    '- id: web-runtime',", 'log probe profile'))
  }
}
