import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { replaceOnce } from './overlay-engine.mjs'
import { analyzeInput, changedRanges, parseCandidates, parseHunks, printUpstreamDiff } from './overlay-upstream-diff.mjs'

test('candidates name an upstream input; a bare commit means desktop', () => {
  assert.deepEqual(parseCandidates(['abc123', 'dsh=def456', 'plugin:tokens-login=v1.2.3']),
    { desktop: 'abc123', dsh: 'def456', 'plugin:tokens-login': 'v1.2.3' })
  assert.throws(() => parseCandidates([]), /需要候选提交/u)
  assert.throws(() => parseCandidates(['market=abc']), /无法识别/u)
})

test('hunks keep their old-file range, and pure insertions count as the line they follow', () => {
  const hunks = parseHunks('diff --git a/x b/x\n@@ -3,2 +3,3 @@ head\n a\n-b\n+c\n+d\n@@ -10,0 +12,1 @@\n+e\n\\ No newline at end of file\n')
  assert.deepEqual(hunks.map(hunk => [hunk.old, hunk.added, hunk.removed]), [[[3, 4], 2, 1], [[10, 10], 1, 0]])
  assert.deepEqual(changedRanges('1\n2\n3\n4\n', '1\n2\nX\n4\n'), [[3, 3]])
  assert.deepEqual(changedRanges('same\n', 'same\n'), [])
})

function repository(t) {
  const repo = mkdtempSync(resolve(tmpdir(), 'overlay-upstream-repo-'))
  t.after(() => rmSync(repo, { recursive: true, force: true }))
  const git = (...args) => {
    const result = spawnSync('git', ['-c', 'core.autocrlf=false', '-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', '-C', repo, ...args], { encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    return result.stdout.trim()
  }
  git('init', '-q')
  const commit = (files, message) => {
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(resolve(repo, path)), { recursive: true })
      writeFileSync(resolve(repo, path), content)
    }
    git('add', '-A')
    git('commit', '-q', '-m', message)
    return git('rev-parse', 'HEAD')
  }
  return { repo, commit }
}

const lines = (count, edit = {}) => Array.from({ length: count }, (_, index) => edit[index + 1] ?? `line ${index + 1}`).join('\n') + '\n'
const overlay = (name, fields) => ({
  id: `runtime.${name}`, module: 'runtime', phase: 'prepare', upstream: ['desktop'], kind: 'workaround',
  changes: name, requirements: ['J2'], why: name, retireWhen: `上游实现 ${name} 后删除`, ...fields,
})

test('a candidate commit is trialled per overlay and upstream hunks near an overlay edit are flagged', async t => {
  const { repo, commit } = repository(t)
  const from = commit({ 'src/main.ts': lines(40, { 5: 'anchor-a', 30: 'anchor-b' }), 'src/other.ts': 'anchor-c\n' }, 'pin')
  // 候选提交：anchor-a 旁边新增一行（上游新功能），anchor-b 被上游删掉，other.ts 已自带 our-c，末尾远处也有改动。
  const to = commit({
    'src/main.ts': lines(40, { 5: 'anchor-a', 6: 'upstream feature', 30: 'line 30', 40: 'far away change' }),
    'src/other.ts': 'anchor-c our-c\n',
  }, 'candidate')
  const overlays = [
    overlay('near', { files: { main: 'src/main.ts' }, apply: ({ main }) => ({ main: replaceOnce(main, 'anchor-a', 'anchor-a our-a', 'a') }) }),
    overlay('broken', { files: { main: 'src/main.ts' }, apply: ({ main }) => ({ main: replaceOnce(main, 'anchor-b', 'anchor-b our-b', 'b') }) }),
    overlay('obsolete', { files: { other: 'src/other.ts' }, apply: ({ other }) => ({ other: other.includes('our-c') ? other : other.replace('anchor-c', 'anchor-c our-c') }) }),
  ]
  const product = { plugins: [], desktop: {} }
  const analysis = await analyzeInput({ input: 'desktop', candidate: to, product, overlays, repo, from })
  const status = Object.fromEntries(analysis.results.map(result => [result.id, result.status]))
  assert.deepEqual(status, { 'runtime.near': 'changed', 'runtime.broken': 'failed', 'runtime.obsolete': 'unchanged' })

  const main = analysis.files.find(file => file.file === 'src/main.ts')
  assert.deepEqual(main.overlays, ['runtime.near', 'runtime.broken'])
  const near = main.hunks.find(hunk => hunk.lines.includes('+upstream feature'))
  assert.deepEqual(near.near, ['runtime.near'])
  const far = main.hunks.find(hunk => hunk.lines.includes('+far away change'))
  assert.deepEqual(far.near, [])

  const output = []
  const report = await printUpstreamDiff({
    product: { plugins: [], desktop: { path: basename(repo), commit: from } },
    overlays, candidates: { desktop: to }, base: dirname(repo), log: line => output.push(line),
    differences: [
      { id: 'config.watched', title: '看 main.ts', inputs: ['desktop'], watch: ['desktop:src/main.ts'] },
      { id: 'plugin.sample.quiet', title: '依据未变', plugin: 'sample', inputs: ['desktop'], files: ['x.js'], watch: ['desktop:src/other-unchanged.ts', 'dsh:src/main.ts'] },
      { id: 'config.unrelated', title: '只看 DSH', inputs: ['dsh'], watch: ['dsh:src/main.ts'] },
    ],
  })
  const text = output.join('\n')
  assert.deepEqual(report.map(item => [item.id, item.status]),
    [['runtime.near', 'changed'], ['runtime.broken', 'failed'], ['runtime.obsolete', 'unchanged'],
      ['config.watched', 'watch-changed'], ['plugin.sample.quiet', 'recheck']])
  assert.match(text, /△ config\.watched {2}看 main\.ts {2}→ docs\/upstream-differences\.html#config\.watched\n {6}src\/main\.ts \(\+\d+ −\d+\)/u)
  assert.match(text, /· plugin\.sample\.quiet {2}依据未变/u)
  assert.doesNotMatch(text, /config\.unrelated/u, '只列与该输入相关的条目')
  for (const id of ['runtime.broken', 'runtime.obsolete', 'runtime.near']) {
    assert.ok(text.includes(`  ${id}  → docs/upstream-differences.html#${id}`), `${id} 要指回页面条目`)
  }
  assert.match(text, /✖ 失配 1/u)
  assert.match(text, /✖ runtime\.broken .*锚点应出现 1 次/u)
  assert.match(text, /○ runtime\.obsolete .*上游实现 obsolete 后删除/u)
  const flagged = text.indexOf('⚠ 靠近 runtime.near 的改动处')
  assert.ok(flagged >= 0, text)
  assert.ok(text.indexOf('+upstream feature', flagged) > flagged, '附近片段要列出全文')
  assert.match(text, /· 离覆盖改动较远 {2}@@ -3\d/u)
  assert.doesNotMatch(text, /\+far away change/u, '远处片段默认只列标题')
})
