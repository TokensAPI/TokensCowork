// The packaged Host signals readiness over IPC. Its stdout is diagnostic only.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { packagedHostOutput } from './overlays.mjs'

const desktop = resolve(import.meta.dirname, '../../../deepseek-harness/apps/desktop/src')
test('packaged host drops stdout while preserving development output, stderr and IPC', {
  skip: !existsSync(desktop),
}, () => {
  const read = name => readFileSync(resolve(desktop, name), 'utf8')
  const { main, host } = packagedHostOutput({ main: read('main.ts'), host: read('host-process.ts') })
  assert.ok(main.includes('forwardStdout: !app.isPackaged,'))
  assert.ok(host.includes("stdio: ['ignore', this.options.forwardStdout === false ? 'ignore' : 'pipe', 'pipe', 'ipc']"))
  assert.ok(host.includes('child.stdout?.pipe(process.stdout)'))
  assert.ok(host.includes("child.stderr?.on('data'"))
})
