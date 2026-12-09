import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

const artifact = new URL('../lib/client.js', import.meta.url)
const registrations = []
const window = {
  __ModuleLoader__: {
    load(registration) {
      registrations.push(registration)
    },
  },
}

runInNewContext(readFileSync(artifact, 'utf8'), { window }, {
  filename: artifact.pathname,
})

if (registrations.length !== 1) {
  throw new Error(`market client registered ${String(registrations.length)} Loader modules`)
}
const [registration] = registrations
if (registration?.id !== '@tokensapi/dsh-market' || typeof registration.factory !== 'function') {
  throw new Error('market client did not register the expected Loader module')
}

const requestedModules = new Set()
registration.factory((specifier) => {
  requestedModules.add(specifier)
  return {}
})
if (requestedModules.has('@deepseek-ai/dsh-client-runtime/client')) {
  throw new Error('market client still requests the removed legacy client runtime')
}

process.stdout.write('verify-market-client-loader: @tokensapi/dsh-market registered one client module\n')
