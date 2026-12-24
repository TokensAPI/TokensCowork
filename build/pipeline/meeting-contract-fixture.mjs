import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, relative, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { root } from './paths.mjs'
import { replaceOnce } from './anchors.mjs'

// MEETING-HOST-02 stores its reference path in the probe itself. Exclude
// only that field and compare JSON-escaped paths on Windows as well.
export function containsResultPath(steps, fixture) {
  const recorded = JSON.stringify(steps, function (key, value) {
    return this === fixture && key === 'realResultDir' ? undefined : value
  })
  return recorded.includes(JSON.stringify(fixture.realResultDir).slice(1, -1))
}

export async function prepareFixture({ id, directory, stage, hostRoot, env }) {
  const meeting = id === 'tokens-meeting-transcription'
  if (!meeting && id !== 'tokens-plugin-check') return
  const gate = realpathSync(join(root, '.build/plugin-gate'))
  const dir = realpathSync(directory)
  const target = relative(gate, dir).split(sep).join('/')
  if (!/^(cases|contracts)-[\w-]+\/market\/[^/]+$/.test(target) || !target.endsWith('/' + id))
    throw new Error('Expected exported market fixture: ' + id)
  const edit = (file, adapt) => {
    const path = realpathSync(join(dir, file))
    if (relative(dir, path).split(sep).join('/') !== file) throw new Error('Unexpected test path: ' + path)
    const source = readFileSync(path, 'utf8').replaceAll('\r\n', '\n')
    writeFileSync(path, adapt(source))
  }
  const host = createRequire(join(hostRoot, 'package.json'))
  const entry = name => JSON.stringify(pathToFileURL(host.resolve('@deepseek-ai/dsh-tools' + name)).href)
  const prefix = meeting ? 'test/' : 'tests/support/'
  const ext = meeting ? '.js' : '.mjs'
  const helper = join(stage, 'packages/computer-use/cua-windows/native/bin', 'win-' + process.arch, 'dsh-cua-windows.exe')
  if (process.platform === 'win32' && existsSync(helper)) {
    const anchor = "writeFileSync(join(profile, 'cordis.patch.yml'), ["
    const lines = ['- id: cua-windows', '  config:', '    helperPath: ' + JSON.stringify(helper)]
    edit(prefix + 'live-host' + ext, source => replaceOnce(source, anchor,
      anchor + lines.map(line => '\n    ' + JSON.stringify(line) + ',').join(''), id))
  }
  const adapt = source => {
    const imports = 'import { projectToolSchema as projectFixtureTool } from ' + entry('') + '\n'
    if (!source.includes('ctx.tools.execute(')) throw new Error('Missing tool dispatch in ' + id)
    return imports + source.replaceAll('ctx.tools.schemas()', 'ctx.tools.getAll().map(tool => projectFixtureTool(tool, false))')
      .replaceAll('ctx.tools.execute(', 'executeFixtureCall(ctx, ') + `
async function executeFixtureCall(ctx, { name, callId, arguments: args, signal }) {
  const calls = [{ type: 'tool-call', id: callId, name, arguments: JSON.stringify(args) }]
  const { results } = await ctx.tools.execute({ calls, signal })
  if (results.length !== 1 || results[0].callId !== callId) throw new Error('Unexpected tool batch result')
  return results[0].result
}
`
  }
  edit(prefix + 'live-host-probe' + ext, source => {
    const probe = adapt(source)
    if (meeting) return replaceOnce(probe, 'realResultDir: defaultResultDir(),',
      'realResultDir: process.env.MEETING_LIVE_REAL_RESULT_DIR,', id)
    // official-host is a junction facade, not the runtime manifest.
    const runtimeProbe = replaceOnce(probe, "readFileSync(join(HOST_ROOT, 'package.json'), 'utf8')).engines",
      "readFileSync(hostRequire.resolve('@deepseek-ai/dsh/package.json'), 'utf8')).engines", id)
    return 'import { ToolExecutionPipeline } from ' + entry('/pipeline') + '\n' +
      replaceOnce(runtimeProbe, 'ctx.tools.executionMode(', 'new ToolExecutionPipeline(ctx, { get: name => ctx.tools.get(name) }).executionMode(', id)
  })
  if (!meeting) return
  // Config({}) also records the OS default, independently of explicit outputDir.
  // Sandbox that default in the child. Keep checking the parent's real path.
  edit('test/live-host.js', source => replaceOnce(source, 'DSH_HOME: layout.home,', [
    'DSH_HOME: layout.home,',
    'MEETING_LIVE_REAL_RESULT_DIR: defaultResultDir(),',
    'XDG_DATA_HOME: layout.home,',
    'LOCALAPPDATA: layout.home,',
    'HOME: layout.home,',
  ].join('\n        '), id))
  edit('test/host-contract.test.js', source => {
    let result = "import { createRequire as fixtureRequire } from 'node:module'\nimport { realpathSync as fixtureRealpath } from 'node:fs'\n" + source
    result = replaceOnce(result, 'assert.equal(schema.defaults.backend,',
      "assert.ok(within(report.paths.home, schema.defaults.outputDir), '默认结果目录必须隔离');\n    assert.equal(schema.defaults.backend,", id)
    result = replaceOnce(result, 'JSON.stringify(report.steps).includes(fixture.realResultDir)',
      'containsResultPath(report.steps, fixture)', id) + '\n' + containsResultPath.toString() + '\n'
    for (const [key, pkg] of [['dshTools', 'dsh-tools'], ['schemastery', 'schemastery']]) {
      result = replaceOnce(result, 'within(mount.hostRoot, mount.' + key + ')',
        "mount." + key + " === fixtureRealpath(fixtureRequire(join(mount.hostRoot, 'package.json')).resolve('@deepseek-ai/" + pkg + "'))", id)
    }
    return result
  })
  const standalone = source => adapt(source)
    .replaceAll('fibers.push(await ctx.plugin(ToolRuntime))', "fibers.push(await ctx.plugin(ToolRuntime)); fibers.push(await ctx.plugin(await import('@deepseek-ai/dsh-tool-registry-native')))")
    .replaceAll('fibers.push(await ctx.plugin(SystemPrompt))',
    "fibers.push(await ctx.plugin((await import('@deepseek-ai/dsh-agent-loop-testkit')).MemorySessionDataService)); fibers.push(await ctx.plugin((await import('@deepseek-ai/dsh-session-projection')).default)); fibers.push(await ctx.plugin(SystemPrompt))")
  edit('test/dsh-runtime.test.js', standalone)
  edit('test/meeting-gateway.test.js', standalone)
  edit('test/runtime-loader.js', source => replaceOnce(source, " || specifier === 'yaml'", '', id)
    .replace('if (requireRuntime &&', "if (requireRuntime && context.parentURL?.startsWith(new URL('../', import.meta.url).href) &&"))
  env.DSH_TEST_RUNTIME = join(hostRoot, 'package.json')
  edit('package.json', source => replaceOnce(source, 'node --test test/*.test.js', 'node --import ./test/register-runtime.js --test test/*.test.js', id))
}
