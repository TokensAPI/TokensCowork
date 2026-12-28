// The two synthetic workspace responses in Connect 2.11.1 predate environments.
// Complete only those fixture objects in memory. Never transform the plugin,
// the live-host probe, the host schemas or any assertions.
import { registerHooks } from 'node:module'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { replaceOnce } from './anchors.mjs'

const fixtures = new Set(['host-channel-contract', 'host-rpc-contract']
  .map(name => pathToFileURL(resolve('test', name + '.test.mjs')).href))

registerHooks({
  load(url, context, next) {
    const loaded = next(url, context)
    if (!fixtures.has(url)) return loaded
    let source = loaded.source.toString().replaceAll('\r\n', '\n')
    for (const path of ['WORKSPACE_PATH', 'request.path']) {
      const item = source.match(new RegExp('workspaceId: WORKSPACE_ID,\\n( +)path: ' + path.replace('.', '\\.') + ',', 'u'))
      if (!item) throw new Error('Review Connect workspace fixture: ' + url)
      source = replaceOnce(source, item[0], item[0] + '\n' + item[1] + "defaultEnvironmentId: 'env-test',")
    }
    source = replaceOnce(source, 'archivedSessionIds: [],', `environments: [{
      environmentId: 'env-test', resources: [{ kind: 'dir', path: WORKSPACE_PATH }],
      createdAt: '2026-10-22T00:00:00.000Z', updatedAt: '2026-10-22T00:00:00.000Z',
    }], archivedSessionIds: [],`)
    return { ...loaded, source }
  },
})
