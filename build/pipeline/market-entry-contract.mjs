// Run in a separate process against a clean export. DSH peers must come from
// the built product, even when the plugin's own tests install an older SDK.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire, registerHooks } from 'node:module'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'

const home = process.env.DSH_HOME
assert.ok(home && resolve(home) === home)
process.env.HOME = process.env.USERPROFILE = home
const host = createRequire(join(process.env.DSH_HOST_ROOT, 'package.json'))
const load = name => import(pathToFileURL(host.resolve('@deepseek-ai/' + name)).href)
const manifest = JSON.parse(readFileSync('package.json', 'utf8'))
const entry = pathToFileURL(resolve(manifest.main)).href
const { evaluatePluginCompatibility } = await load('dsh-app-boot')
assert.equal(evaluatePluginCompatibility(manifest, {}), undefined, 'compiled app-boot refused entry')
registerHooks({
  resolve(name, context, next) {
    if (context.parentURL === entry && name.startsWith('@deepseek-ai/dsh-')) {
      return { url: pathToFileURL(host.resolve(name)).href, shortCircuit: true }
    }
    return next(name, context)
  },
})
const plugin = await import(entry)
assert.equal(typeof plugin.apply, 'function')
const { Context } = await load('cordis')
const ctx = new Context()
const errors = []
ctx.logger.exporters.set(Number.MAX_SAFE_INTEGER, {
  levels: { default: 1 },
  export(message) {
    if (message.type === 'error') errors.push(message.name + ': ' + message.args.map(String).join(' '))
  },
})
const routes = new Set()
const register = route => {
  assert.ok(route.path && !routes.has(route.path), 'missing or duplicate route ' + route.path)
  routes.add(route.path)
  return () => routes.delete(route.path)
}
const connect = manifest.name === '@tokensapi/dsh-connect'
const expected = {
  '@tokensapi/dsh-connect': ['feishu_status', 'dingtalk_status', 'dsh_im_return_file'],
  '@tokensapi/dsh-media-gen': ['media_wizard', 'media_generate_image', 'media_edit_image', 'media_generate_video', 'media_list_models', 'media_task_status'],
  '@tokensapi/dsh-dark-image-edit': ['image_edit', 'image_edit_status'],
}[manifest.name]
assert.ok(expected, 'no entry contract for ' + manifest.name)
try {
  for (const name of ['dsh-session-data-persisted', 'dsh-session-projection', 'dsh-system-prompt', 'dsh-tools']) {
    await ctx.plugin((await load(name)).default)
  }
  await ctx.plugin(await load('dsh-tool-registry-native'))
  // Keep traffic, account data and external channels out of this lifecycle check.
  const secrets = new Map()
  ctx.provide('credentials', {
    resolve: async key => secrets.has(key) ? { value: secrets.get(key) } : undefined,
    set: async (key, value) => { secrets.set(key, value) },
    unset: async key => { secrets.delete(key) },
  })
  ctx.provide('webServer', { register })
  if (connect) {
    await ctx.plugin(await load('dsh-client-connection'))
    ctx.provide('typertGateway', { invoke: async () => undefined, stream() {} })
    ctx.provide('sessionController', {})
    ctx.provide('workspaceController', {})
  } else {
    ctx.provide('attachments', {})
    ctx.provide('userQuestions', {})
  }
  const toolNames = () => ctx.tools.getAll().map(tool => tool.name).sort()
  await ctx.fiber.await()
  const baseline = toolNames()
  const baselineRoutes = new Set(routes)
  // Exercise the real Connection registry without invoking an external channel.
  // A non-owner gets 403 on a mounted exact route and 404 after it is removed.
  const transport = connect && ctx.connection.createSharedFetchHandler('/api')
  const routeStatus = async () => (await transport.fetch(new Request('http://localhost/api/dsh-im/feishu',
    { method: 'POST' }), { principal: { kind: 'guest' } })).status
  for (let cycle = 1; cycle <= 2; cycle++) {
    const fiber = ctx.plugin(plugin, connect ? { dshHome: home, rpcAuthority: 'trusted-host' } : {})
    await fiber.await()
    if (connect) {
      const deadline = Date.now() + 90_000
      while (!errors.length && (await routeStatus() !== 403 || !ctx.tools.get('feishu_status')) && Date.now() < deadline) await delay(50)
      assert.deepEqual(errors, [])
      assert.equal(await routeStatus(), 403, 'missing connector route or guest guard')
    }
    for (const name of expected) assert.equal(ctx.tools.get(name)?.name, name, 'missing tool ' + name)
    if (!connect) assert.ok(routes.size > 0, 'missing plugin routes')
    console.log(manifest.name, 'cycle', cycle, 'tools', toolNames(), 'routes', connect ? 'guest denied' : routes.size)
    await fiber.dispose()
    assert.deepEqual(errors, [])
    assert.deepEqual(toolNames(), baseline, 'tool leak after unload')
    if (connect) assert.equal(await routeStatus(), 404, 'connection route leak after unload')
    assert.deepEqual(routes, baselineRoutes, 'route leak after unload')
  }
} finally {
  await ctx.fiber.dispose()
}
