// IN3: bounded notarization waits and resuming a saved App submission (simulated; the real path runs in a macOS rehearsal).
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { appSubmissionFromJournal, boundedWaitArgs, notaryWaitTimeout, resumedSubmission } from './assets/tokenscowork-notary.mjs'
import { boundedNotarytool, resumeSignedApp } from './overlays.mjs'

const root = resolve(import.meta.dirname, '..', '..', '..')
const scripts = resolve(root, 'deepseek-harness/apps/desktop/scripts')
const APP_ID = '2a0f1c64-9d3e-4f8b-a6c2-5b7e8d9f0a1b'
const DMG_ID = '7c1d2e3f-4a5b-4c6d-8e9f-0a1b2c3d4e5f'

test('every notarization wait is bounded below the packaging job timeout', () => {
  assert.equal(notaryWaitTimeout({}), '40m')
  assert.equal(notaryWaitTimeout({ TOKENSCOWORK_NOTARY_WAIT_TIMEOUT: '1m' }), '1m')
  assert.throws(() => notaryWaitTimeout({ TOKENSCOWORK_NOTARY_WAIT_TIMEOUT: 'forever' }), /must look like/u)
  assert.deepEqual(boundedWaitArgs(['wait', APP_ID, '--output-format', 'json'], {}), ['wait', APP_ID, '--output-format', 'json', '--timeout', '40m'])
  assert.deepEqual(boundedWaitArgs(['wait', APP_ID, '--timeout', '5m'], {}), ['wait', APP_ID, '--timeout', '5m'])
})

test('a failed run leaves the App submission in its packaging journal', () => {
  const journal = [
    JSON.stringify({ type: 'step', name: 'App notarization and ZIP' }),
    JSON.stringify({ type: 'notary-submission', artifact: 'TokensCowork.zip', submissionId: APP_ID }),
    JSON.stringify({ type: 'notary-submission', artifact: 'tokenscowork-0.8.1-mac-arm64.dmg', submissionId: DMG_ID }),
    'not json',
    '',
  ].join('\n')
  assert.equal(appSubmissionFromJournal(journal), APP_ID)
  assert.equal(appSubmissionFromJournal(JSON.stringify({ type: 'notary-submission', artifact: 'x.dmg', submissionId: DMG_ID })), undefined)
})

test('a resumed run waits for the saved App submission; disk images are submitted anew', () => {
  const env = { TOKENSCOWORK_NOTARY_RESUME: '/tmp/recovery.json' }
  const read = () => JSON.stringify({ appSubmissionId: APP_ID })
  assert.equal(resumedSubmission('TokensCowork.zip', env, read), APP_ID)
  assert.equal(resumedSubmission('tokenscowork-0.8.1-mac-arm64.dmg', env, read), undefined)
  assert.equal(resumedSubmission('TokensCowork.zip', {}, read), undefined)
  assert.throws(() => resumedSubmission('TokensCowork.zip', env, () => '{"appSubmissionId":"nope"}'), /no valid App submission id/u)
})

test('the notarytool adapter skips the upload when resuming and bounds the wait (simulated Apple)', { skip: !existsSync(scripts) && 'deepseek-harness not checked out' }, async () => {
  const patched = boundedNotarytool(readFileSync(resolve(scripts, 'logged-notarytool.mjs'), 'utf8'))
  assert.match(patched, /resumedSubmission\(artifact\)/u)
  assert.match(patched, /boundedWaitArgs\(\['wait'/u)
  // Run the adapter's own logic on a fake Apple: the patched source with its imports replaced by stand-ins.
  const calls = []
  const source = patched
    .replace(/^#!.*$/mu, '')
    .replace(/^import .*$/gmu, '')
    .replace(/^if \(process\.argv\[1\][\s\S]*$/mu, '')
  const factory = new Function('helpers', `
    const { execFile, basename, resolve, fileURLToPath, promisify, recordPackagingEvent, packagingOutputRedactor, packagingErrorDetails, packagingStep, boundedWaitArgs, resumedSubmission } = helpers
    ${source.replaceAll('export async function', 'async function')}
    return runLoggedNotarytool
  `)
  const run = factory({
    execFile: () => {}, basename: path => path.split('/').pop(), resolve, fileURLToPath: () => '', promisify: fn => fn,
    recordPackagingEvent: () => {}, packagingOutputRedactor: () => ({ write() {}, end() {} }), packagingErrorDetails: () => '',
    packagingStep: (_directory, _name, action) => action(),
    boundedWaitArgs: args => boundedWaitArgs(args, { TOKENSCOWORK_NOTARY_WAIT_TIMEOUT: '1m' }),
    resumedSubmission: artifact => (artifact.endsWith('.zip') ? APP_ID : undefined),
  })
  const apple = async args => {
    calls.push(args)
    if (args[0] === 'submit') return JSON.stringify({ id: DMG_ID })
    return JSON.stringify({ id: args[1], status: 'Accepted' })
  }
  const auth = ['--apple-id', 'a@b.c', '--password', 'secret', '--team-id', 'TEAM']
  await run(['submit', '/tmp/x/TokensCowork.zip', ...auth, '--wait', '--output-format', 'json'], undefined, apple)
  assert.deepEqual(calls.map(args => args[0]), ['wait'])
  assert.equal(calls[0][1], APP_ID)
  assert.deepEqual(calls[0].slice(-2), ['--timeout', '1m'])
  calls.length = 0
  await run(['submit', '/tmp/x/tokenscowork-0.8.1-mac-arm64.dmg', ...auth, '--wait', '--output-format', 'json'], undefined, apple)
  assert.deepEqual(calls.map(args => args[0]), ['submit', 'wait'])
  assert.equal(calls[1][1], DMG_ID)
})

test('the resumed package step restores the saved App instead of building a signed directory', { skip: !existsSync(scripts) && 'deepseek-harness not checked out' }, () => {
  const patched = resumeSignedApp(readFileSync(resolve(scripts, 'package-target.ts'), 'utf8'))
  assert.match(patched, /process\.env\.TOKENSCOWORK_MAC_RESUME_APP/u)
  assert.match(patched, /'\/usr\/bin\/ditto', \['-x', '-k', resumeApp, appDirectory\]/u)
  // The packaged smoke compares against this run's runtime preparation, so it runs only for a freshly built App.
  assert.match(patched, /if \(!process\.env\.TOKENSCOWORK_MAC_RESUME_APP\) await execute\(\['exec', 'tsx', 'scripts\/smoke-packaged-runtime\.ts'\], targetEnv\)/u)
  // The normal path is unchanged inside the else branch.
  assert.ok(patched.includes('    } else {\n      await execute([\n        ...desktopElectronBuilderArguments(target, true),\n'))
})
