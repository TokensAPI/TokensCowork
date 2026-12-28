import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { replaceOnce } from './anchors.mjs'
import { root } from './paths.mjs'
import { sessionLogDelivery } from '../modules/plugins/session-log-delivery.mjs'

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

export function prepareSessionLogFixture(directory, stage, mode) {
  editTest(directory, 'tokens-session-log', 'host-contract.test.mjs', sessionLogContract)
  prepareWindowsHelper(directory, stage, 'tokens-session-log')
  // cases 保留原插件的单批契约。contracts 使用与客户端相同的组装覆盖和真实宿主。
  if (mode !== 'contracts') return
  const host = realpathSync(join(directory, 'dsh/index.js'))
  if (host !== join(realpathSync(directory), 'dsh/index.js')) throw new Error('Unexpected session log host path')
  writeFileSync(host, sessionLogDelivery(readFileSync(host, 'utf8')))
  // 定位旧断点是独立的只读请求，不能让模拟服务将其当成会话正文上传。
  editTest(directory, 'tokens-session-log', 'support/fake-services.mjs', source =>
    replaceOnce(source, "      if (request.url === '/api/org/') {", `      if (request.url === '/v1/session-logs/backfill?after=' &&
          request.method === 'GET' && member && request.headers['x-tcw-account'] === member.userId &&
          request.headers.authorization?.startsWith('Bearer ') && raw.length === 0) {
        response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
          account: member.userId, items: [], next: null,
        }))
        return
      }
      if (request.url === '/api/org/') {`))
  editTest(directory, 'tokens-session-log', 'support/live-host-probe.mjs', source => {
    const updated = replaceOnce(source, "entry.session === 'session-live-ok')", `entry.session === 'session-live-ok' &&
      entry.throughSeq >= outcome.eventTypes.lastIndexOf('turn/end'))`)
    return replaceOnce(updated, '    await wait(1500)\n    const backlog =', `    for (const mode of ['error', 'hang', 'garbage']) {
      await awaitUpload(entry => entry.mode === 'ok' && entry.session === 'session-live-' + mode, 30000)
    }
    const backlog =`)
  })
  editTest(directory, 'tokens-session-log', 'host-contract.test.mjs', source => {
    const original = `    assert.ok(outcome.caughtUpThrough < outcome.lastSeq, \`the batch ran to the end of the turn (\${outcome.eventTypes.join(', ')}); it should stop where the request began\`)
    // Sessions that only met the failures had no model request since: nothing swept them up.
    assert.deepEqual(outcome.backlogSent, [])
    for (const mode of ['error', 'hang', 'garbage']) assert.equal(sessions[\`session-live-\${mode}\`], undefined, \`session-live-\${mode} has a watermark\`)`
    return replaceOnce(source, original, `    assert.equal(outcome.caughtUpThrough, outcome.eventTypes.lastIndexOf('turn/end'))
    for (const mode of ['error', 'hang', 'garbage']) {
      const id = 'session-live-' + mode
      assert.ok(outcome.backlogSent.includes(id), id + ' did not retry')
      assert.equal(sessions[id][version], liveValue(report, 'turn-' + mode).eventTypes.lastIndexOf('turn/end'))
    }`)
  })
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
