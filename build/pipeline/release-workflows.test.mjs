import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const workflow = name => readFileSync(new URL('../../.github/workflows/' + name + '.yml', import.meta.url), 'utf8')
  .replaceAll('\r\n', '\n')

test('market deployment requires passing tests and an unchanged desktop version or manual master dispatch', () => {
  const source = workflow('deploy-plugin-market')
  const [check, deploy] = source.split('\n  deploy:')
  assert.match(deploy, /needs: test\n    if: >-\n      github.ref == 'refs\/heads\/master' &&\n      \(github.event_name == 'workflow_dispatch' \|\| needs.test.outputs.allow_auto_deploy == 'true'\)\n/)
  assert.match(check, /allow_auto_deploy: \$\{\{ steps\.scope\.outputs\.allow_auto_deploy \}\}/)
  assert.match(check, /BEFORE: \$\{\{ github\.event\.before \}\}/)
  const script = check.split('id: scope')[1].split('run: |\n')[1].split('\n      - name:')[0]
  const bash = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : 'bash'
  for (const [previous, permitted] of [['same', true], ['older', false], ['', false]]) {
    // Exercise the workflow shell without a token, network, or repository writes.
    const result = spawnSync(bash, ['-c', `
      GITHUB_REPOSITORY=owner/repo BEFORE=previous GITHUB_STEP_SUMMARY=/dev/null
      GITHUB_OUTPUT=$(mktemp) || exit 1
      trap 'rm -f "$GITHUB_OUTPUT"' EXIT
      gh() { [[ "$2" == "repos/owner/repo/contents/VERSION?ref=previous" && -n "$PREVIOUS" ]] || return 1; echo "$PREVIOUS"; }
      git() { [[ "$*" == "rev-parse HEAD:VERSION" ]] || return 1; echo same; }
      ${script}
      cat "$GITHUB_OUTPUT"
    `], { encoding: 'utf8', env: { PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT, PREVIOUS: previous } })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout.trim(), permitted ? 'allow_auto_deploy=true' : '')
  }
})

test('both desktop operations check notes and upgrade from 0.8.7 before the build-only prerelease step', () => {
  const source = workflow('release-desktop')
  assert.match(source, /--check\n          version=.*\n          node scripts\/validate-release-notes\.mjs .*--format full/)
  assert.match(source, /previous_tag=v0\.8\.7[\s\S]*0\.8\.7 launched[\s\S]*test "\$\(tree_hash/)
  assert.match(source, /\$previousTag = 'v0\.8\.7'[\s\S]*0\.8\.7 first launch failed[\s\S]*session marker changed[\s\S]*attachment marker changed/)
  assert.match(source, /if: inputs\.operation == 'build'[\s\S]*gh release create .*--prerelease/)
  assert.match(source, /default: rehearse/)
})
