// 0.7.x → 0.8 数据迁移的夹具测试：只用临时目录，不读也不写真实的 ~/.dsh。
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { test } from 'node:test'
import { MIGRATION_RECORD, LEGACY_PROFILE_ARCHIVE, migrateLegacyHome } from './assets/legacy-home-migration.ts'

function file(path, text = 'x') {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}

/** 0.7.x（DSH 0.2.1）的 Harness 目录：按真实布局造的最小夹具。 */
function legacyHome(root, name = '.dsh') {
  const home = join(root, 'user', name)
  file(join(home, '.credentials.yaml'), 'version: 1\nrefs:\n  TOKENSAPI_API_KEY: "sk-fixture"\n  TOKENS_LOGIN_ACCESS_TOKEN: "token"\n')
  file(join(home, '.anonymous-user-id'), 'anon')
  file(join(home, 'sessions/--C-work--/session-1/session.v3.jsonl.zstd'), 'zstd-v3')
  file(join(home, 'attachments/v1/objects/ab/cdef'), 'blob')
  file(join(home, 'storages/workspace.json'), '{"workspaces":["C:/work"]}')
  file(join(home, 'storages/session_projcache/sessions/session-1.json'), '{}')
  file(join(home, 'skills/my-skill/SKILL.md'), '# skill')
  file(join(home, '.agent-presets/redteam/preset.yml'), 'name: x')
  file(join(home, 'tokens-session-log/queue.json'), '[]')
  file(join(home, 'tokens-session-log/node_modules/dep/index.js'), 'dep')
  file(join(home, 'profiles/desktop/package.json'), JSON.stringify({
    name: 'dsh-profile-desktop',
    dependencies: { '@tokensapi/dsh-connect': '2.10.2', 'dsh-plugin-desktop': '2.0.18' },
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', 'dsh-plugin-desktop'] } },
  }))
  file(join(home, 'profiles/desktop/cordis.patch.yml'), '- id: web-search\n  config: {}\n')
  file(join(home, 'profiles/desktop/node_modules/dsh-plugin-desktop/package.json'), '{}')
  file(join(home, 'profiles/node_modules/.modules.yaml'), 'x')
  file(join(home, 'runtime/0.2.1/dsh.js'), 'old runtime')
  file(join(home, 'backups/deleted-sessions/x'), 'backup')
  file(join(home, 'agents-anywhere/bridge/endpoint.json'), '{}')
  file(join(home, 'dsh-purge-community/x'), 'x')
  return home
}

function tree(root) {
  const out = {}
  const walk = dir => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name)
      if (statSync(path).isDirectory()) walk(path)
      else out[relative(root, path).replaceAll('\\', '/')] = createHash('sha256').update(readFileSync(path)).digest('hex')
    }
  }
  walk(root)
  return out
}

function world(t, legacyName) {
  const root = mkdtempSync(join(tmpdir(), 'tcw-migration-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const legacy = legacyHome(root, legacyName)
  const userData = join(root, 'appdata', 'TokensCowork')
  mkdirSync(userData, { recursive: true })
  const home = join(root, 'user', '.tokenscowork')
  const options = { home, userData, homeDirectory: join(root, 'user'), environment: {}, now: () => new Date('2026-12-10T00:00:00Z') }
  return { root, legacy, userData, home, options }
}

test('first start copies sessions, login and workspace data and archives the 0.2.1 profile, leaving the legacy home untouched', t => {
  const w = world(t)
  const before = tree(w.legacy)
  const result = migrateLegacyHome(w.options)
  assert.equal(result.status, 'migrated')
  assert.deepEqual(result.copied, ['.agent-presets', '.credentials.yaml', 'attachments', 'sessions', 'skills', 'storages', 'tokens-session-log'])
  assert.deepEqual(tree(w.legacy), before, 'legacy home is only read')

  const copied = tree(w.home)
  assert.equal(readFileSync(join(w.home, '.credentials.yaml'), 'utf8'), readFileSync(join(w.legacy, '.credentials.yaml'), 'utf8'))
  assert.ok(copied['sessions/--C-work--/session-1/session.v3.jsonl.zstd'], 'session kept in its original format')
  assert.ok(copied['attachments/v1/objects/ab/cdef'])
  assert.ok(copied['storages/workspace.json'])
  assert.ok(copied['tokens-session-log/queue.json'], 'plugin data directory copied')
  assert.ok(!Object.keys(copied).some(path => path.includes('node_modules')), 'no installed packages')
  for (const skipped of ['runtime', 'backups', 'agents-anywhere', 'dsh-purge-community', '.anonymous-user-id']) {
    assert.ok(!existsSync(join(w.home, skipped)), `${skipped} not copied`)
  }
  assert.ok(!existsSync(join(w.home, 'profiles')), 'the new desktop builds its own 0.2.3 profile')

  const archive = join(w.home, LEGACY_PROFILE_ARCHIVE)
  assert.deepEqual(readdirSync(archive).sort(), ['cordis.patch.yml', 'package.json'])
  const record = JSON.parse(readFileSync(join(w.home, MIGRATION_RECORD), 'utf8'))
  assert.equal(record.from, w.legacy)
  assert.equal(record.migratedAt, '2026-12-10T00:00:00.000Z')
  assert.deepEqual(record.legacyProfile.dependencies, { '@tokensapi/dsh-connect': '2.10.2', 'dsh-plugin-desktop': '2.0.18' })
  assert.match(record.skipped.profiles, /archived/)
  assert.ok(!readdirSync(dirname(w.home)).some(name => name.includes('.migrating-')), 'no staging directory left')
})

test('an existing product home is never touched again', t => {
  const w = world(t)
  file(join(w.home, 'sessions/new/session.v4.jsonl.zstd'), 'v4')
  assert.deepEqual(migrateLegacyHome(w.options), { status: 'skipped', reason: 'home-exists' })
  assert.deepEqual(Object.keys(tree(w.home)), ['sessions/new/session.v4.jsonl.zstd'])
})

test('a home holding only 0.7.x plugin data is migrated into, and that data is kept', t => {
  const w = world(t)
  // 0.7.x 的报告类插件把自己的数据放在 ~/.tokenscowork/<插件>，桌面端还没用过这个目录。
  file(join(w.home, 'runzhou-report/reports/r1.json'), 'report')
  file(join(w.home, 'skills/mine/SKILL.md'), 'already here')
  const plugins = tree(w.home)
  const before = tree(w.legacy)
  const result = migrateLegacyHome(w.options)
  assert.equal(result.status, 'migrated')
  assert.ok(!result.copied.includes('skills') && result.skipped.includes('skills'), 'an entry already in the home is kept')
  assert.deepEqual(tree(w.legacy), before, 'legacy home is only read')
  const after = tree(w.home)
  for (const [path, hash] of Object.entries(plugins)) assert.equal(after[path], hash, `${path} untouched`)
  assert.equal(readFileSync(join(w.home, '.credentials.yaml'), 'utf8'), readFileSync(join(w.legacy, '.credentials.yaml'), 'utf8'))
  assert.ok(after['sessions/--C-work--/session-1/session.v3.jsonl.zstd'])
  const record = JSON.parse(readFileSync(join(w.home, MIGRATION_RECORD), 'utf8'))
  assert.deepEqual(record.keptInHome, ['skills'])
  assert.ok(!readdirSync(dirname(w.home)).some(name => name.includes('.migrating-')), 'no staging directory left')
  assert.deepEqual(migrateLegacyHome(w.options), { status: 'skipped', reason: 'home-exists' }, 'migrated once')
})

test('the home recorded by the 0.7.x Recovery screen wins over ~/.dsh', t => {
  const w = world(t)
  const moved = legacyHome(w.root, 'D-data-dsh')
  file(join(moved, 'sessions/moved/session.v3.jsonl.zstd'), 'moved')
  file(join(w.userData, 'data-directory/state.json'), JSON.stringify({ version: 1, activeHome: moved, previousHome: null, generation: 1 }))
  const result = migrateLegacyHome(w.options)
  assert.equal(result.status, 'migrated')
  assert.equal(result.from, moved)
  assert.ok(existsSync(join(w.home, 'sessions/moved/session.v3.jsonl.zstd')))
})

test('nothing to migrate: no legacy home, migration disabled, or the same directory', t => {
  const w = world(t)
  rmSync(w.legacy, { recursive: true, force: true })
  assert.equal(migrateLegacyHome(w.options).reason, 'no-legacy-home')
  assert.ok(!existsSync(w.home))

  const v = world(t)
  assert.deepEqual(migrateLegacyHome({ ...v.options, environment: { TOKENSCOWORK_SKIP_LEGACY_MIGRATION: '1' } }), { status: 'skipped', reason: 'disabled' })
  assert.equal(migrateLegacyHome({ ...v.options, home: v.legacy }).reason, 'home-exists')
  assert.equal(migrateLegacyHome({ ...v.options, home: join(v.root, 'user', '.dsh-next'), legacyDirectoryName: '.dsh-next' }).reason, 'same-home')
})

test('a failed copy leaves neither a home nor a staging directory, and a crashed copy is cleaned up next time', t => {
  const w = world(t)
  file(join(dirname(w.home), '.tokenscowork.migrating-99999/sessions/partial'), 'partial')
  const blocked = { ...w.options, home: join(w.root, 'not-a-directory', '.tokenscowork') }
  file(join(w.root, 'not-a-directory'), 'a file where the parent directory should be')
  const failed = migrateLegacyHome(blocked)
  assert.equal(failed.status, 'failed')
  assert.ok(!existsSync(blocked.home))

  const result = migrateLegacyHome(w.options)
  assert.equal(result.status, 'migrated')
  assert.ok(!existsSync(join(dirname(w.home), '.tokenscowork.migrating-99999')), 'leftover staging removed')
  assert.ok(!existsSync(join(w.home, 'sessions/partial')))
})

test('allow-listed 0.7.x profile settings go to settings.yaml for the Host to import; routes and wiring do not', () => {
  const root = mkdtempSync(join(tmpdir(), 'tcw-migration-settings-'))
  try {
    const legacy = legacyHome(root)
    file(join(legacy, 'profiles/desktop/cordis.patch.yml'), [
      '- id: llm-pi-ai',
      '  name: "@deepseek-ai/dsh-llm-pi-ai"',
      '  config:',
      '    providers:',
      '      tokensapi:',
      '        baseURL: https://tokensapi.ai/v1',
      '- id: ui-theme',
      '  name: "@deepseek-ai/dsh-client-ui-theme"',
      '  config:',
      '    preference: dark',
      '- id: ui-settings',
      '  config:',
      '    enabled: false',
      '- id: tokens-dsh-web-search',
      '  config: { provider: auto }',
      '- id: tokens-session-log',
      '  disabled: true',
      '- insert:',
      '    - id: tokens-loop-guard',
      '      config:',
      '        remindAfter: 3',
      '- id: ui-chat',
      '  config:',
      '    busySend: queue',
      '    notes: |',
      '      line one',
      '',
      '      line two',
      '',
    ].join('\n'))
    const home = join(root, 'user', '.tokenscowork')
    const result = migrateLegacyHome({ home, userData: join(root, 'userData'), homeDirectory: join(root, 'user') })
    assert.equal(result.status, 'migrated')
    const settings = readFileSync(join(home, 'settings.yaml'), 'utf8')
    assert.match(settings, /^ui-theme:\n {2}preference: dark$/mu)
    assert.match(settings, /^tokens-dsh-web-search: \{ provider: auto \}$/mu)
    assert.match(settings, /^ui-chat:\n {2}busySend: queue\n {2}notes: \|\n {4}line one\n\n {4}line two$/mu)
    for (const absent of ['llm-pi-ai', 'baseURL', 'ui-settings:', 'tokens-session-log', 'tokens-loop-guard']) {
      assert.ok(!settings.includes(absent), `${absent} must not be imported`)
    }
    const record = JSON.parse(readFileSync(join(home, MIGRATION_RECORD), 'utf8'))
    assert.deepEqual(record.settings, { imported: ['ui-theme', 'tokens-dsh-web-search', 'ui-chat'] })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
