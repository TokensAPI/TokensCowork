// The pickers' search over the market's own directories (/organizations/lookup, /keys/lookup,
// /users/lookup): a keyword matches a fragment of the name (or note, or Key) or the exact number,
// which comes first; pages are bounded; a Key only ever comes back masked.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createD1Database } from '../runtime/adapters.mjs'
import { lookupOrganizations } from '../services/organizations.js'
import { lookupDirectoryUsers } from '../services/users.js'
import { addKey, lookupKeys, maskKey } from '../services/keys.js'
import { maskKey as consoleMask } from '../admin-web/src/lib/key-mask.js'

function directory(t) {
  const db = createD1Database(':memory:', resolve(fileURLToPath(new URL('../database/migrations', import.meta.url))))
  t.after(() => db.close())
  return { MARKET_DB: db, MARKET_HMAC_SECRET: 'lookup-hmac', MARKET_KEY_ENCRYPTION_SECRET: 'lookup-vault' }
}
const all = { keyword: '', page: 1, pageSize: 20 }

test('organizations: by name fragment or exact number, the number first, in bounded pages', async t => {
  const env = directory(t)
  await env.MARKET_DB.batch([
    ...Array.from({ length: 65 }, (_, i) => env.MARKET_DB.prepare('INSERT INTO market_organizations(id,name,enabled) VALUES(?,?,?)')
      .bind(100 + i, `演示组织 ${String(i).padStart(2, '0')}`, i % 9 ? 1 : 0)),
    env.MARKET_DB.prepare("INSERT INTO market_organizations(id,name,enabled) VALUES(7,'Acme 101',1)"),
  ])
  const first = await lookupOrganizations(env, all)
  assert.equal(first.total, 66)
  assert.equal(first.items.length, 20)
  assert.deepEqual(first.items[0], { id: 7, name: 'Acme 101', enabled: true })
  const last = await lookupOrganizations(env, { ...all, page: 4 })
  assert.equal(last.items.length, 6)
  assert.deepEqual((await lookupOrganizations(env, { ...all, page: 9 })).items, [])
  // 「101」 is organization 101 by number and Acme by name; the number comes first.
  const both = await lookupOrganizations(env, { ...all, keyword: '101' })
  assert.deepEqual(both.items.map(org => org.id), [101, 7])
  assert.equal((await lookupOrganizations(env, { ...all, keyword: 'acme' })).total, 1)
  assert.equal((await lookupOrganizations(env, { ...all, keyword: '组织 0' })).total, 10)
})

test('users: the market\'s own directory, never TokensAPI', async t => {
  const env = directory(t)
  env.MARKET_ORGANIZATIONS = { searchUsers: async () => { throw new Error('TokensAPI must not be asked') } }
  await env.MARKET_DB.batch(Array.from({ length: 210 }, (_, i) =>
    env.MARKET_DB.prepare('INSERT INTO market_users(id,name,created_at) VALUES(?,?,1)').bind(6000 + i, `测试用户 ${i}`)))
  const page = await lookupDirectoryUsers(env, { keyword: '', page: 2, pageSize: 50 })
  assert.equal(page.total, 210)
  assert.equal(page.items.length, 50)
  assert.deepEqual(Object.keys(page.items[0]).sort(), ['id', 'name'])
  assert.deepEqual((await lookupDirectoryUsers(env, { ...all, keyword: '6007' })).items, [{ id: 6007, name: '测试用户 7' }])
  assert.equal((await lookupDirectoryUsers(env, { ...all, keyword: '用户 20' })).total, 11)
})

test('keys: matched by note or by the Key itself, and only ever returned masked', async t => {
  const env = directory(t)
  for (let i = 0; i < 52; i++) await addKey(env, { key: `sk-demo${String(i).padStart(2, '0')}abcdefghijklmnop`, label: i % 2 ? `客户 ${i}` : '' })
  const page = await lookupKeys(env, all)
  assert.equal(page.total, 52)
  assert.equal(page.items.length, 20)
  // Named Keys first, like the directory.
  assert.equal(page.items[0].label, '客户 1')
  assert.equal(page.items[0].masked, 'sk-demo…klmnop')
  assert.ok(page.items.every(item => !JSON.stringify(item).includes('abcdefghijklmnop')))
  assert.deepEqual((await lookupKeys(env, { ...all, keyword: 'demo07' })).items.map(item => item.label), ['客户 7'])
  assert.equal((await lookupKeys(env, { ...all, keyword: '客户' })).total, 26)
  // Without the secret the value cannot be opened: no masked value, and nothing to match on but the note.
  const sealedOnly = { ...env, MARKET_KEY_ENCRYPTION_SECRET: undefined }
  assert.equal((await lookupKeys(sealedOnly, all)).items[0].masked, null)
  assert.equal((await lookupKeys(sealedOnly, { ...all, keyword: 'demo07' })).total, 0)
})

test('the market and the console mask a Key the same way', () => {
  for (const value of ['sk-abcdefghijklmnopqrstuvwxyz', 'sk-short', 'sk-1234567890123', 'plain-value-without-prefix', '', null])
    assert.equal(consoleMask(value), maskKey(value), String(value))
  assert.equal(maskKey('sk-abcdefghijklmnopqrstuvwxyz'), 'sk-abcd…uvwxyz')
  assert.equal(maskKey('sk-short'), 'sk-sh…')
})
