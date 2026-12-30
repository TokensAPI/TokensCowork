import { readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, sep } from 'node:path'
import { countOf, replaceOnce } from './anchors.mjs'
import { root } from './paths.mjs'

// The first show() after storage and runtime initialization sets data-action
// just before the popup registers its click listeners. Page load alone is too early.
export function waitForPopup(source) {
  const fill = "      await popup.locator('#port').fill(String(bridge.port))"
  return replaceOnce(source, fill,
    "      await popup.locator('#connect[data-action]').waitFor({ state: 'visible', timeout: 15_000 })\n" + fill,
    'flight popup initialization')
}

// The tests' finally blocks only start after pairing succeeds. On setup failure
// release the open handles immediately and propagate the original failure.
export function closeFailedPair(source) {
  const call = 'const harness = await paired()'
  if (countOf(source, call) !== 5) throw new Error('Review the flight pairing fixture')
  return replaceOnce(source.replaceAll(call, 'const harness = await paired(sim)'),
    'async function paired() {\n  const harness = await extensionHarness()', [
      'async function paired(sim) {',
      '  let harness',
      '  try {',
      '    harness = await extensionHarness()',
      '    return await connectHarness(harness)',
      '  } catch (error) {',
      '    await Promise.allSettled([harness?.close(), sim.close()])',
      '    throw error',
      '  }',
      '}',
      '',
      'async function connectHarness(harness) {',
    ].join('\n'), 'flight pairing setup')
}

export function prepareFlightCases(directory) {
  const checkout = realpathSync(directory)
  const local = relative(join(realpathSync(root), '.build/plugin-gate'), checkout).split(sep).join('/')
  const scratch = relative(realpathSync(tmpdir()), checkout).split(sep).join('/')
  if (!/^cases-[\w-]+\/market\/tokens-flight-booking$/u.test(local) &&
      !/^tcw-plugin-[\w-]+\/market\/tokens-flight-booking$/u.test(scratch)) {
    throw new Error('Expected an isolated flight test fixture')
  }
  for (const [name, adapt] of [['support/extension.mjs', waitForPopup], ['extension.test.mjs', closeFailedPair]]) {
    const path = join(checkout, 'test', name)
    if (realpathSync(path) !== path) throw new Error('Unexpected flight test path')
    writeFileSync(path, adapt(readFileSync(path, 'utf8').replaceAll('\r\n', '\n')))
  }
}
