import { setTimeout as sleep } from 'node:timers/promises'

// Upload can finish before the run's artifact list catches up. Only retry reads.
export async function waitForPagesArtifact(env, request = fetch, pause = sleep) {
  const { GITHUB_API_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID, GH_TOKEN, PAGES_ARTIFACT, ARTIFACT_ID } = env
  if (!GITHUB_API_URL || !GITHUB_REPOSITORY || !GITHUB_RUN_ID || !GH_TOKEN ||
      !PAGES_ARTIFACT || !/^[1-9]\d*$/.test(ARTIFACT_ID)) {
    throw new Error('Missing Pages run information or upload artifact ID')
  }
  const url = new URL(`${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}/artifacts`)
  url.searchParams.set('name', PAGES_ARTIFACT)
  let visible = false
  for (const delay of [0, 2000, 2000, 4000, 8000, 8000, 8000, 8000]) {
    if (delay) await pause(delay)
    const response = await request(url, {
      headers: { Authorization: `Bearer ${GH_TOKEN}` },
      signal: AbortSignal.timeout(8000),
    }).catch(error => {
      if (error.name !== 'TimeoutError' && !(error instanceof TypeError)) throw error
      return null
    })
    if (!response || [408, 429].includes(response.status) || response.status >= 500) {
      console.warn(`Pages artifact lookup failed (${response?.status ?? 'network'}), waiting for ${ARTIFACT_ID}`)
      visible = false
      continue
    }
    if (!response.ok) throw new Error(`Pages artifact lookup failed: HTTP ${response.status}`)
    const { total_count, artifacts } = await response.json()
    if (total_count === 0 && artifacts.length === 0) {
      console.log(`Waiting for Pages artifact ${ARTIFACT_ID} in run ${GITHUB_RUN_ID}`)
      visible = false
      continue
    }
    const [artifact] = artifacts
    if (total_count !== 1 || artifacts.length !== 1 || artifact.name !== PAGES_ARTIFACT ||
        String(artifact.id) !== ARTIFACT_ID || artifact.expired !== false) {
      throw new Error(`Unexpected, duplicate or expired Pages artifact for ${PAGES_ARTIFACT}`)
    }
    // Require two consecutive observations before handing off to the deployment job.
    if (visible) return
    visible = true
  }
  throw new Error(`Timed out waiting for Pages artifact ${ARTIFACT_ID} in run ${GITHUB_RUN_ID}`)
}

if (import.meta.main) await waitForPagesArtifact(process.env)
