import assert from 'node:assert/strict'
import { test } from 'node:test'
import { closeFailedPair, prepareFlightCases, waitForPopup } from './flight-contract-fixture.mjs'

test('the flight popup waits for initialization before entering the port and clicking once', async () => {
  const source = waitForPopup([
    "      await popup.locator('#port').fill(String(bridge.port))",
    "      await popup.locator('#connect').click()",
  ].join('\n'))
  const actions = []
  const popup = { locator: selector => ({
    waitFor: options => actions.push([selector, options.state]),
    fill: value => actions.push([selector, value]),
    click: () => actions.push([selector, 'click']),
  }) }
  await Function('popup', 'bridge', 'return (async () => {\n' + source + '\n})()')(popup, { port: 1234 })
  assert.deepEqual(actions, [['#connect[data-action]', 'visible'], ['#port', '1234'], ['#connect', 'click']])
})

test('a failed pairing closes the browser and simulation, preserving the original error', async () => {
  const source = closeFailedPair([
    'async function paired() {',
    '  const harness = await extensionHarness()',
    '  await harness.pair()',
    '  return harness',
    '}',
    ...Array.from({ length: 5 }, (_, i) => 'async function call' + i + '(sim) { const harness = await paired(); return harness }'),
  ].join('\n'))
  const closed = []
  const sim = { close: async () => closed.push('simulation') }
  const timeout = new Error('bridge timeout')
  const harness = { pair: async () => { throw timeout }, close: async () => { closed.push('browser') } }
  const paired = Function('extensionHarness', source + '\nreturn call0')(() => harness)
  await assert.rejects(paired(sim), error => error === timeout)
  assert.deepEqual(closed, ['browser', 'simulation'])
  harness.pair = async () => {}
  assert.equal(await paired(sim), harness)
  assert.equal(closed.length, 2)
})

test('refuse an unrecognized fixture or a path outside the isolated checkout', () => {
  assert.throws(() => waitForPopup(''), /flight popup initialization/)
  assert.throws(() => closeFailedPair(''), /Review the flight pairing/)
  assert.throws(() => prepareFlightCases(import.meta.dirname), /isolated flight test fixture/)
})
