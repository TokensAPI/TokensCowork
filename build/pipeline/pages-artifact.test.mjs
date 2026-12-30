import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { waitForPagesArtifact } from './pages-artifact.mjs'

const env = {
  GITHUB_API_URL: 'https://api.github.test', GITHUB_REPOSITORY: 'owner/repo',
  GITHUB_RUN_ID: '123', PAGES_ARTIFACT: 'github-pages-123-2', ARTIFACT_ID: '456', GH_TOKEN: 'test',
}
const uploaded = { id: 456, name: env.PAGES_ARTIFACT, expired: false }
const list = (...artifacts) => Response.json({ total_count: artifacts.length, artifacts })
const noDelay = async () => {}

test('Pages waits for stable visibility in this run, including after an empty result or outage', async () => {
  const replies = [list(), list(uploaded), new Response(null, { status: 503 }), list(uploaded), list(uploaded)]
  const delays = []
  await waitForPagesArtifact(env, async (url, options) => {
    assert.equal(url.href, 'https://api.github.test/repos/owner/repo/actions/runs/123/artifacts?name=github-pages-123-2')
    assert.equal(options.headers.Authorization, 'Bearer test')
    return replies.shift()
  }, async delay => delays.push(delay))
  assert.deepEqual(delays, [2000, 2000, 4000, 8000])
})

test('Pages never accepts a different upload, an expired file or an ambiguous name', async () => {
  for (const reply of [list({ ...uploaded, id: 123 }), list({ ...uploaded, expired: true }),
    list({ ...uploaded, name: 'github-pages-123-1' }), list(uploaded, uploaded)]) {
    await assert.rejects(waitForPagesArtifact(env, async () => reply, noDelay), /Unexpected/)
  }
})

test('Pages stops on missing upload ID or denied access and bounds the wait for missing artifacts', async () => {
  await assert.rejects(waitForPagesArtifact({ ...env, ARTIFACT_ID: '' }, assert.fail), /artifact ID/)
  await assert.rejects(waitForPagesArtifact(env, async () => new Response(null, { status: 403 }), assert.fail), /403/)
  let calls = 0
  await assert.rejects(waitForPagesArtifact(env, async () => {
    calls++
    return list()
  }, noDelay), /Timed out/)
  assert.equal(calls, 8)
})

test('Pages deploys only after the gate, reusing the build name even on a deploy-only rerun', () => {
  const workflow = readFileSync(new URL('../../.github/workflows/deploy-download-page.yml', import.meta.url), 'utf8')
  const [build, deploy] = workflow.split(/\n  deploy:/)
  assert.match(build, /name: \$\{\{ env\.PAGES_ARTIFACT \}\}/)
  assert.match(build, /steps\.upload\.outputs\.artifact_id[\s\S]*node build\/pipeline\/pages-artifact\.mjs/)
  assert.doesNotMatch(build, /pages: write|id-token: write|actions\/deploy-pages/)
  assert.match(build, /verify:[\s\S]*if: github.event_name == 'workflow_dispatch' && github.ref == 'refs\/heads\/ci\/rehearse-0\.9\.0'[\s\S]*actions\/download-artifact/)
  assert.match(deploy, /if: github.ref == 'refs\/heads\/master'\r?\n/)
  assert.match(deploy, /needs: build[\s\S]*actions\/deploy-pages[\s\S]*artifact_name: \$\{\{ needs\.build\.outputs\.artifact_name \}\}/)
})
