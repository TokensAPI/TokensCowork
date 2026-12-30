import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** Match the upstream signed Desktop workflows. prepare:dsh expects the verified native app in the staged provider. */
export function prepareMacCuaHelper({ stage, target, unsigned, run, environment = process.env }) {
  if (unsigned || target === 'win-x64') return
  if (target !== 'mac-arm64' && target !== 'mac-x64') throw new Error(`Unknown Mac target: ${target}`)
  const env = { ...environment, CUA_DESKTOP_ARCH: target.slice(4) }
  // A resumed Desktop submission covers only the archived desktop app, never this newly built helper.
  delete env.TOKENSCOWORK_NOTARY_RESUME
  delete env.TOKENSCOWORK_MAC_RESUME_APP
  const options = { cwd: stage, env }
  const work = mkdtempSync(join(tmpdir(), 'tcw-mac-cua-'))
  const output = join(work, 'payload')
  const extracted = join(work, 'extracted')
  try {
    run('pnpm', ['exec', 'tsx', 'scripts/cua-helper/package.ts', '--out', output], options)
    mkdirSync(extracted)
    run('tar', ['-xzf', join(output, 'cua-helper.tgz'), '-C', extracted], options)
    run('pnpm', ['exec', 'tsx', 'scripts/cua-helper/stage.ts', '--from', extracted], options)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}
