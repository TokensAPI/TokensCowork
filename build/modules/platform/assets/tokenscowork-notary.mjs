/**
 * TokensCowork: Apple notarization that survives a slow Apple (IN3, the 0.7.x product-notarize successor).
 *
 * - Every `notarytool wait` is bounded (TOKENSCOWORK_NOTARY_WAIT_TIMEOUT, default 40m) below the packaging job's
 *   timeout, so a slow submission fails the job instead of being cancelled with it; the release workflow then saves
 *   the signed App and the submission ids the packaging journal recorded (`notary-submission` events).
 * - A resumed run restores that same signed App (same code directory hash) and points
 *   TOKENSCOWORK_NOTARY_RESUME at the saved record: the App's submission is not uploaded again, the run waits for the
 *   original one and electron-notarize staples its ticket. Disk images are rebuilt, so they are always submitted anew.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu
const DURATION = /^\d{1,3}[smh]$/u

/** The `--timeout` of every wait; notarytool accepts values such as 30s, 40m, 2h. */
export function notaryWaitTimeout(env = process.env) {
  const value = env.TOKENSCOWORK_NOTARY_WAIT_TIMEOUT?.trim() || '40m'
  if (!DURATION.test(value)) throw new Error(`TOKENSCOWORK_NOTARY_WAIT_TIMEOUT must look like 40m, 90s or 2h, not ${value}`)
  return value
}

/** Wait arguments with the bound appended (a bound given by the caller is kept). */
export function boundedWaitArgs(args, env = process.env) {
  return args.includes('--timeout') ? [...args] : [...args, '--timeout', notaryWaitTimeout(env)]
}

/** The saved App submission to wait for instead of uploading, when this run resumes one. */
export function resumedSubmission(artifact, env = process.env, read = path => readFileSync(path, 'utf8')) {
  const file = env.TOKENSCOWORK_NOTARY_RESUME?.trim()
  // electron-notarize uploads the App as a zip it makes; disk images are rebuilt by a resumed run.
  if (!file || !artifact.endsWith('.zip')) return undefined
  const record = JSON.parse(read(file))
  if (!UUID.test(record.appSubmissionId ?? '')) throw new Error('notarization resume record has no valid App submission id')
  return record.appSubmissionId
}

/**
 * The App submission a failed run leaves behind, from the packaging journal (events.jsonl lines).
 * @returns the last `notary-submission` of a zip (the App), or undefined.
 */
export function appSubmissionFromJournal(text) {
  let found
  for (const line of String(text).split('\n')) {
    if (!line.trim()) continue
    let event
    try { event = JSON.parse(line) } catch { continue }
    if (event.type === 'notary-submission' && String(event.artifact ?? '').endsWith('.zip') && UUID.test(event.submissionId ?? '')) found = event.submissionId
  }
  return found
}

// CLI for the release workflow: print the App submission id recorded in a packaging journal.
if (process.argv[1] && import.meta.filename === resolve(process.argv[1]) && process.argv[2] === 'journal') {
  const id = appSubmissionFromJournal(readFileSync(process.argv[3], 'utf8'))
  if (id) process.stdout.write(`${id}\n`)
}
