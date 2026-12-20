// The packaged Host signals readiness over IPC. Its stdout is diagnostic only.
import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { packagedHostOutput } from './overlays.mjs'
import { guardDesktopOutput } from './assets/tokenscowork-desktop-output.ts'

const desktop = resolve(import.meta.dirname, '../../../deepseek-harness/apps/desktop/src')
test('packaged host drops stdout while preserving development output, stderr and IPC', {
  skip: !existsSync(desktop),
}, () => {
  const read = name => readFileSync(resolve(desktop, name), 'utf8')
  const { main, host, guard } = packagedHostOutput({ main: read('main.ts'), host: read('host-process.ts') })
  assert.ok(guard.includes('export function guardDesktopOutput'))
  const startup = main.slice(0, main.indexOf('app.setAppLogsPath()'))
  assert.match(startup, /if \(app\.isPackaged\) \{\s+guardDesktopOutput\(process\.stdout\)\s+guardDesktopOutput\(process\.stderr\)\s+\}/u)
  assert.ok(main.includes('forwardStdout: !app.isPackaged,'))
  assert.ok(host.includes("stdio: ['ignore', this.options.forwardStdout === false ? 'ignore' : 'pipe', 'pipe', 'ipc']"))
  assert.ok(host.includes('child.stdout?.pipe(process.stdout)'))
  assert.ok(host.includes("child.stderr?.on('data'"))
})

test('a disconnected launcher cannot turn repeated log writes into uncaught errors', () => {
  const output = new PassThrough()
  guardDesktopOutput(output)
  guardDesktopOutput(output)
  assert.equal(output.listenerCount('error'), 1)
  const broken = Object.assign(new Error('write EPIPE'), { code: 'EPIPE' })
  output.emit('error', broken)
  output.emit('error', broken)
  // An unrelated IPC or network stream must still surface its own broken pipe.
  assert.throws(() => new PassThrough().emit('error', broken), error => error === broken)
})

test('output errors other than EPIPE retain the normal error path', () => {
  const output = new PassThrough()
  const denied = Object.assign(new Error('write EACCES'), { code: 'EACCES' })
  let received
  output.once('error', error => { received = error })
  guardDesktopOutput(output)
  output.emit('error', denied)
  assert.equal(received, denied)
  assert.throws(() => output.emit('error', denied), error => error === denied)
  assert.throws(() => output.emit('error', new Error('EPIPE in message only')), /EPIPE in message only/)
})
