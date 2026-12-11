import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import https from 'node:https'
import { EventEmitter } from 'node:events'
import { addMarketAuth } from './market-auth-overlay.mjs'
import { allowMarketSourceSyntheticProxy } from './market-source-overlay.mjs'

const base = new URL('../../../desktop/dsh-community-market/src/', import.meta.url)
const sources = Object.fromEntries(Object.entries({http:'network/restricted-http.ts',routes:'host/routes.ts',index:'index.ts'})
  .map(([k,p]) => [k,readFileSync(new URL(p,base),'utf8').replaceAll('\r\n','\n')]))
const origin = 'https://tokenscowork-market.pages.dev'
// 镜像 prepare 的真实顺序:fake-IP 豁免先改写单例,授权覆盖锚定其改写后形态。
sources.http = allowMarketSourceSyntheticProxy(sources.http, new URL(origin).hostname)
const output = addMarketAuth(sources, origin)
const blocked = stripTypeScriptTypes(readFileSync(new URL('network/blocked-subnets.ts', base), 'utf8'), {mode:'transform',disableExperimentalWarning:true})
const blockedUrl = 'data:text/javascript;base64,' + Buffer.from(blocked).toString('base64')
const compiled = stripTypeScriptTypes(output.http, {mode:'transform',disableExperimentalWarning:true}).replace('./blocked-subnets.js', blockedUrl)
const {createProductMarketAuthorization,createRestrictedHttpClient} = await import('data:text/javascript;base64,'+Buffer.from(compiled).toString('base64'))

test('only product catalog receives current Key, never third-party or unrelated paths', async () => {
  let key='sk-first', reads=0
  const auth=createProductMarketAuthorization(async()=>{reads++;return key})
  assert.equal(await auth(new URL(origin+'/v1/plugins')),'Bearer sk-first')
  key='sk-second'
  assert.equal(await auth(new URL(origin+'/roster.json')),'Bearer sk-second')
  for(const url of ['https://registry.npmjs.org/v1/plugins','https://github.com/v1/plugins',origin+'.evil.test/v1/plugins',origin+'/api/admin/access','http://tokenscowork-market.pages.dev/v1/plugins']) assert.equal(await auth(new URL(url)),undefined)
  assert.equal(reads,2)
  // 插件更新说明与目录同一可见性判定，也要带 Key（T0114）；别的子路径与畸形插件 ID 不带。
  key='sk-notes'
  assert.equal(await auth(new URL(origin+'/v1/plugins/tokens-connect/notes?from=1.0.0&to=1.2.0')),'Bearer sk-notes')
  for(const url of [origin+'/v1/plugins/tokens-connect',origin+'/v1/plugins/tokens-connect/notes/1.2.0',origin+'/v1/plugins/../api/notes',origin+'/v1/plugins/Bad_Id/notes',origin+'/api/v1/plugins/tokens-connect/notes','https://registry.npmjs.org/v1/plugins/tokens-connect/notes']) assert.equal(await auth(new URL(url)),undefined,url)
  assert.equal(reads,3)
  for(const value of ['', 'sk-test\r\nInjected: yes']) {key=value;assert.equal(await auth(new URL(origin+'/v1/plugins')),undefined)}
})

test('real HTTP request construction sends header and strips it on foreign redirect', async t => {
  const original=https.request, observed=[]
  t.after(()=>{https.request=original})
  https.request=(url, options, callback)=>{
    observed.push({url:url.href,headers:options.headers})
    const req=new EventEmitter();req.destroy=()=>{};req.end=()=>queueMicrotask(()=>{
      const res=new EventEmitter();res.statusCode=observed.length===1?302:200
      res.headers=observed.length===1?{location:'https://example.com/v1/plugins'}:{'content-type':'application/json'}
      callback(res);res.emit('data',Buffer.from('{}'));res.emit('end')
    });return req
  }
  const client=createRestrictedHttpClient({resolveAddress:async()=>({address:'8.8.8.8',family:4}),authorization:createProductMarketAuthorization(async()=> 'sk-fixture')})
  await client.getJson(origin+'/v1/plugins',new AbortController().signal)
  assert.equal(observed[0].headers.authorization,'Bearer sk-fixture')
  assert.equal(observed[1].headers.authorization,undefined)
  assert.ok(!observed[0].url.includes('sk-fixture'))
})

test('overlay fails on source drift and avoids unscoped persisted catalogs',()=>{
  assert.throws(()=>addMarketAuth({...sources,http:''},origin),/anchor changed/)
  assert.match(output.routes,/service.invalidateSource/)
  // The first Key read only records the fingerprint, so opening the market does not abort the
  // update check that starts alongside the catalog request.
  assert.match(output.routes,/if \(credentialIdentity === undefined\) credentialIdentity = identity\n\s+else if \(credentialIdentity !== identity\) \{/)
  assert.match(output.routes,/cachedCatalogResponse\(undefined,/)
  assert.doesNotMatch(output.routes,/state.setCatalogCache\(cache\)/)
  // cordis 4.0.2 的 Inject.resolve 只认数组或「服务名 -> 拦截配置」映射，
  // {required,optional} 会被当成两个服务名而永远等不到；credentials 走
  // ctx.reflect.get 免 inject 读取，因此 inject 必须保持上游原样。
  assert.match(output.index,/export const inject = \['webServer'\]/)
  assert.doesNotMatch(output.index,/optional:/)
  assert.match(output.routes,/ctx\.reflect\?\.get\?\.\('credentials'\)/)
  assert.doesNotMatch(output.routes,/Reflect\.get\(ctx, 'credentials'\)/)
})
