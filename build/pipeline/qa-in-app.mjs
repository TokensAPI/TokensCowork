// Run only on an ephemeral GitHub-hosted runner with the previous application installed.
// The old and new installers and the update archive are original artifacts. Redirect only
// the installed test app's feed, then restore app-update.yml as soon as Electron reads it.
import { zstdCompressSync, zstdDecompressSync, constants } from 'node:zlib'
import { strict as assert } from 'node:assert'
import { spawn, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync, readdirSync, mkdirSync, existsSync, createReadStream, statSync, openSync, closeSync } from 'node:fs'
import { createServer } from 'node:http'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { assembleTarget, releaseNames } from './release-assets.mjs'

const [target, version] = process.argv.slice(2)
const win = process.platform === 'win32'
assert.equal(process.env.RUNNER_ENVIRONMENT || process.env.RUNNER_KIND, 'github-hosted')
assert.equal(process.env.GITHUB_REF, 'refs/heads/ci/rehearse-0.9.0')
assert.match(version, /^0\.9\.0-test\.\d{8}\.\d+$/)
assert.equal(target, win ? 'win-x64' : 'mac-' + process.arch)
const temp = process.env.RUNNER_TEMP
const from = join(temp, 'candidate')
const out = join(temp, 'feed')
const journal = join(temp, 'events')
const home = join(homedir(), '.dsh')
const exe = win ? process.env.INSTALLED_EXE : '/Applications/TokensCowork.app/Contents/MacOS/TokensCowork'
const config = win ? join(dirname(exe), 'resources', 'app-update.yml') : resolve(dirname(exe),'../Resources/app-update.yml')
const readVersion = () => win ? execFileSync('pwsh', ['-NoProfile','-Command',
  '(Get-ItemProperty -LiteralPath $env:INSTALL_KEY).DisplayVersion'], {encoding:'utf8'}).trim()
  : ['CFBundleShortVersionString','CFBundleVersion'].map(k=>execFileSync('/usr/libexec/PlistBuddy', ['-c','Print :'+k,resolve(dirname(exe),'../Info.plist')], {encoding:'utf8'}).trim()).find(v=>v===version || v==='0.8.7')
for (const dir of [out, journal]) mkdirSync(dir)
const product = 'TokensCowork'
const names = releaseNames(product,version,target)
const old = releaseNames(product,'0.8.7',target)
assert.equal(readVersion(), '0.8.7')
await assembleTarget({product,version,target,from,out})
const payload = win ? names.installer : names.zip
const size = statSync(join(out,payload)).size
const allowed = new Map([payload, names.blockmap].map(name => [name,join(out,name)]))
allowed.set(old.blockmap, join(temp,'previous',old.blockmap))
const feed = readFileSync(join(out,names.feed),'utf8')
const stats = { checks:0, downloaded:0, ranges:0, full:0, size, oldMap:0, newMap:0 }
const evidence = { target, from:'0.8.7', version, stats }
const record = () => writeFileSync(join(temp,'upgrade-result.json'), JSON.stringify(evidence,null,2))
let restore
const server = createServer((req,res) => {
  const name = basename(decodeURIComponent(new URL(req.url,'http://127.0.0.1').pathname))
  if(req.url==='/api/user/self') {
    res.writeHead(200,{'Content-Type':'application/json'})
    res.end(JSON.stringify({success:true,data:{id:987654,username:'QAIdentity',display_name:'QAIdentity'}}))
    return
  }
  if (/\.yml$/.test(name)) {
    stats.checks++
    restore?.()
    res.writeHead(200, {'Content-Type':'text/yaml','Cache-Control':'no-store'})
    res.end(feed)
    return
  }
  const path = allowed.get(name)
  if (!path || !existsSync(path)) { res.writeHead(404); res.end(); return }
  if (name === old.blockmap) stats.oldMap++
  if (name === names.blockmap) stats.newMap++
  const total = statSync(path).size
  const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '')
  if (req.headers.range && !range) { res.writeHead(416); res.end(); return }
  const start = range ? Number(range[1]) : 0
  const end = range?.[2] ? Number(range[2]) : total-1
  if (start > end || end >= total) { res.writeHead(416); res.end(); return }
  const len = end-start+1
  if (name === payload && req.method !== 'HEAD') {
    stats.downloaded += len
    if (range) stats.ranges++
    else stats.full++
  }
  res.writeHead(range ? 206 : 200, {'Content-Type':'application/octet-stream', 'Content-Length':len,'Accept-Ranges':'bytes',
    ...(range ? {'Content-Range':'bytes '+start+'-'+end+'/'+total} : {})})
  if (req.method === 'HEAD') { res.end(); return }
  const stream = createReadStream(path,{start,end})
  res.on('close',()=>stream.destroy())
  stream.pipe(res)
})
await new Promise(r => server.listen(0,'127.0.0.1',r))
const local = 'http://127.0.0.1:'+server.address().port+'/'
function redirectFeed() {
  const original = readFileSync(config,'utf8')
  const test = original.replace(/^url:.*$/m, 'url: '+local)
  assert.notEqual(test,original)
  writeFileSync(config,test)
  restore = () => {
    if (existsSync(config) && readFileSync(config,'utf8') === test) writeFileSync(config,original)
    restore = undefined
  }
}
const events = () => readdirSync(journal).filter(f=>f.endsWith('.jsonl')).sort().flatMap(f=>readFileSync(join(journal,f),'utf8').split('\n').filter(Boolean).flatMap(line=>{try{return [JSON.parse(line)]}catch{return []}}))
const report = () => {
  const list = events().filter(x=>x.phase!=='downloading'||x.percent===undefined)
  evidence.events = list.slice(-40)
  record()
}
async function wait(label,seconds,fn) {
  const end = Date.now()+seconds*1000
  while(Date.now()<end) {
    if(events().at(-1)?.event==='workspace-failed'){await delay(5500);throw Error('workspace failed')}
    const result = await fn()
    if(result) {console.log('OK',label);report();return result}
    await delay(1000)
  }
  throw Error('Timeout: '+label)
}
const isApp = x => /^dsh-app:\/\/app\//.test(x.url)
const isDialog = x => x.url === 'dsh-app://shell/update-dialog.html'
const port = 25639
async function pages() {
  try {return await (await fetch('http://127.0.0.1:'+port+'/json/list',{signal:AbortSignal.timeout(1800)})).json()}
  catch {return []}
}
async function evaluate(page,expression) {
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  try {
    return await new Promise((yes,no)=>{
      const timer = setTimeout(()=>no(Error('desktop bridge timed out')),5500)
      ws.onopen=()=>ws.send(JSON.stringify({id:1,method:'Runtime.evaluate',params:{expression,returnByValue:true,awaitPromise:true}}))
      ws.onerror=()=>{clearTimeout(timer); no(Error('desktop page unavailable'))}
      ws.onmessage=({data})=>{
        const msg = JSON.parse(data)
        if(msg.id!==1)return
        clearTimeout(timer)
        if(msg.error || msg.result.exceptionDetails)no(Error('desktop API not ready'))
        else yes(msg.result.result.value)
      }
    })
  } finally { ws.close() }
}
function start() {
  redirectFeed()
  const fd = openSync(join(temp,'test-process.log'),'a')
  const env = {...process.env,DSH_DESKTOP_UPDATE_JOURNAL_DIR:journal,DSH_TELEMETRY_DISABLED:'1',DSH_DESKTOP_UPDATE_CHECK_INTERVAL_MS:'600000'}
  delete env.GH_TOKEN
  delete env.GITHUB_TOKEN
  const app = spawn(exe,['--remote-debugging-address=127.0.0.1','--remote-debugging-port='+port,'--lang=en-US'],{env,cwd:homedir(),stdio:['ignore',fd,fd]})
  closeSync(fd)
  app.unref()
  return app
}
function stop(pid) {
  if(win) execFileSync('taskkill',['/PID',String(pid),'/T','/F'],{stdio:'ignore'})
  else process.kill(pid,'SIGTERM')
}
async function readStatus() {
  const page=(await pages()).find(isApp)
  return page && evaluate(page,'window.dshDesktop.updates.status()').catch(()=>null)
}
async function openPrompt() {
  const page=(await pages()).find(isApp)
  if(page) await evaluate(page,'void window.dshDesktop.updates.open()')
}
async function act() {
  const dialog = (await pages()).find(isDialog)
  if(!dialog)return false
  const view = await evaluate(dialog,'window.dshUpdateDialog.status()').catch(()=>null)
  if(!view || view.busyButton!=null)return false
  const primary = view.buttons[0]
  if(!/^(Download update|Install and Restart|下载更新|安装并重启)$/i.test(primary)) {
    if(/error|failed|failure|失败|错误/i.test(view.title+' '+view.message))throw Error('Updater reported an error '+view.title)
    return false
  }
  assert(view.message.includes(version),'wrong version in confirmation')
  console.log('Confirming',primary,version)
  await evaluate(dialog,'void window.dshUpdateDialog.respond('+Number(view.revision)+',0)').catch(()=>{})
  return true
}

async function showPinnedSession(label) {
  let clicked=0
  const seen=await wait(label+' opens pinned session',90,async()=>{
    const page=(await pages()).find(isApp)
    if(!page)return false
    const result=await evaluate(page,`(()=>{
      const row=document.querySelector('[data-row-key="session:${sid}"]')
      const text=document.body.innerText
      if(!row)return {sidebar:false}
      if(row.getAttribute('aria-selected')!=='true')row.click()
      return {
        sidebar:true,selected:row.getAttribute('aria-selected')==='true',
        title:row.textContent.includes('Upgrade acceptance fixture 087'),
        body:text.includes('Synthetic persisted body 087'),
        account:text.includes('QAIdentity'),
        broken:/stored log is corrupt|历史加载失败|failed to load history/i.test(text)
      }
    })()`).catch(()=>null)
    if(result && clicked++%10===0)console.log('Pinned session status',result)
    if(result?.broken) throw Error('session content failed to load')
    return result?.account && result?.selected && result?.title && result?.body ? result : false
  })
  console.log('UI confirms title and message',seen)
  return seen
}
function processRunning() {
  try {
    if(win) return Number(execFileSync('pwsh',['-NoProfile','-Command',"(Get-Process -Name TokensCowork -ErrorAction SilentlyContinue | Where-Object {$_.Path -eq $env:INSTALLED_EXE} | Select-Object -First 1).Id"],{encoding:'utf8'}).trim())
    return Number(execFileSync('pgrep',['-x','TokensCowork'],{encoding:'utf8'}).trim().split('\n')[0])
  } catch {return 0}
}
function stateSeen(v,action) {return events().some(x=>x.version===v && x.event===action)}
const sessionPaths=()=>existsSync(join(home,'sessions'))?readdirSync(join(home,'sessions'),{recursive:true}).filter(f=>/session\.v\d+\.jsonl(\.zstd)?$/.test(f)):[]
const sha=file=>createHash('sha256').update(readFileSync(file)).digest('hex')
const marker=join(home,'attachments','v1','objects','ab','fixture')
assert(!existsSync(home),'runner must have a fresh home')
mkdirSync(dirname(marker),{recursive:true})
writeFileSync(marker,'synthetic-attachment')
const markerHash=sha(marker)
const credentials=join(home,'.credentials.yaml')
writeFileSync(credentials,'version: 1\nrefs:\n  TOKENSAPI_API_KEY: "sk-rehearsal-fixture"\n  TOKENSAPI_API_KEY_VERIFIED_SHA256: "sha256:'+createHash('sha256').update('sk-rehearsal-fixture').digest('hex')+'"\n  TOKENSAPI_ACCESS_TOKEN: "offline-synthetic-test"\n  TOKENSAPI_USER_ID: "987654"\n',{mode:0o600})
if (!win) assert.equal(statSync(credentials).mode & 0o077,0)
const profilePatch=join(home,'profiles','desktop','cordis.patch.yml')
mkdirSync(dirname(profilePatch),{recursive:true})
writeFileSync(profilePatch,'- id: tokens-login\n  config:\n    site: '+local+'\n')
const skill=join(home,'skills','fixture','SKILL.md')
mkdirSync(dirname(skill),{recursive:true})
writeFileSync(skill,'---\nname: fixture\ndescription: upgrade test\n---\nLocal only.\n')
const skillHash=sha(skill)
const wsId='c8c0e718-6831-4a42-a7e0-cc969fddfb09'
const sid='session-2318b706-83e8-4f64-8952-fdbe567938ad'
const cwd=join(homedir(),'QA087')
const workspace=join(home,'storages','workspace.json')
mkdirSync(dirname(workspace),{recursive:true})
mkdirSync(cwd,{recursive:true})
const createdAt=Date.now()-60000
const iso=new Date(createdAt).toISOString()
writeFileSync(workspace,JSON.stringify({unit:{name:'workspace',version:2},global:{initialized:true,defaultWorkspaceId:wsId,workspaceIds:[wsId],archivedSessionIds:[],pinnedSessionIds:[sid]},tables:{workspaces:{[wsId]:{path:cwd,title:'QA087',sessionIds:[sid],createdAt:iso,updatedAt:iso}}}}))
const folder='--'+cwd.replace(/[\\/:]+/g,'-').replace(/^-+/,'')+'--'
const history=join(home,'sessions',folder,sid,'session.v4.jsonl.zstd')
const message='Upgrade acceptance fixture 087'
const seed=[{type:'session',version:4,id:sid,createdAt,cwd,isSeeded:false,delegationDepth:0,agentPreset:'standard'}]
function add(type,data,more={}){seed.push({type,seq:seed.length-1,time:createdAt+seed.length,data,...more})}
add('permission/preset',{preset:'workspace-write'})
add('session/end-seed',{})
add('turn/start',{turn:1})
add('step/start',{turn:1,step:1})
add('user/message',{content:[{type:'text',text:'Synthetic persisted body 087'}],source:{kind:'user'},id:'4b867646-74f5-41aa-9f5e-d5dda15cad53',role:'user'},{surfaceOp:'append'})
add('step/end',{turn:1,step:1})
add('turn/end',{turn:1,reason:{kind:'completed'}})
add('session/title',{title:message,messageSeqs:[],source:{kind:'user'}})
mkdirSync(dirname(history),{recursive:true})
const frames=seed.map(row=>zstdCompressSync(Buffer.from(JSON.stringify(row)+'\n'),{params:{[constants.ZSTD_c_checksumFlag]:1}}))
const originalHistory=Buffer.concat(frames)
writeFileSync(history,originalHistory)
if (target==='mac-x64') {
  const cacheName=/^updaterCacheDirName:\s*(.+)$/m.exec(readFileSync(config,'utf8'))?.[1].trim().replace(/['"]/g,'')
  assert(cacheName && /^[a-zA-Z0-9._-]+$/.test(cacheName) && !cacheName.startsWith('.'))
  const cache=join(homedir(),'Library','Caches',cacheName)
  mkdirSync(cache,{recursive:true})
  const source=join(temp,'previous',old.zip)
  const zip=join(cache,'update.zip')
  writeFileSync(zip,readFileSync(source))
  assert.equal(sha(zip),sha(source))
  evidence.previousZipSeeded=true
}
const checkStored=()=>{
  const r=JSON.parse(readFileSync(workspace,'utf8'))
  assert(r.tables.workspaces[wsId].sessionIds.includes(sid))
  assert(r.global.pinnedSessionIds.includes(sid))
  const bytes=readFileSync(history)
  assert(bytes.subarray(0,originalHistory.length).equals(originalHistory),'original session bytes changed')
  // Node 24.19 stops after the first frame. Decode every original frame individually.
  let offset=0
  const saved=frames.map(frame=>{
    const slice=bytes.subarray(offset,offset+frame.length)
    offset+=frame.length
    return JSON.parse(zstdDecompressSync(slice).toString())
  })
  assert.deepEqual(saved,seed)
  console.log('Session events and pinned workspace verified, schema',r.unit.version)
  return r.unit.version
}
function printErrors(){
  const files=[join(temp,'test-process.log')]
  const logs=win?join(process.env.APPDATA,'TokensCowork','logs'):join(homedir(),'Library','Logs','TokensCowork')
  if(existsSync(logs))for(const f of readdirSync(logs,{recursive:true}).filter(n=>/crash-.*\.log$/.test(n)).slice(-3)) files.push(join(logs,f))
  for (const f of files)if(existsSync(f)){
    const text=readFileSync(f,'utf8').split('\n').filter(l=>/error|failed|exception|cannot|denied|mismatch|invalid|\.dsh|ENOENT|ERR_/i.test(l)&&!/token=|api.key|access.token|password|authorization|bearer|sk-|secret|cookie/i.test(l))
    for(const line of text.slice(-12))console.log('QA diagnostic',line.slice(0,260))
  }
}

let app
try {
  checkStored()
  app=start()
  await wait('previous workspace ready',180,()=>stateSeen('0.8.7','workspace-ready'))
  await wait('running old client exposes update UI',90,readStatus)
  await delay(3000)
  evidence.oldUI=await showPinnedSession('0.8.7')
  evidence.oldSchema=checkStored()
  const oldSessions = sessionPaths().map(f=>basename(dirname(f)))
  evidence.sessionCount=oldSessions.length
  const previousId=app.pid
  let last='',openAt=0
  await wait('0.8.7 confirmed update installation',280,async()=>{
    if(stateSeen('0.8.7','install-confirmed'))return true
    const st=await readStatus()
    if(!st)return false
    if(st.phase!==last){
      console.log('Status',st.phase,st.failure??'',stats)
      last=st.phase
      openAt=0
      report()
    }
    if(st.phase==='error')throw Error('Client update error '+st.failure)
    if(await act()){openAt=Date.now();return false}
    if(['available','idle','ready'].includes(st.phase) && Date.now()-openAt>12000) {
      openAt=Date.now()
      await openPrompt()
    }
    return false
  })
  assert(stats.checks>0 && stats.downloaded>0)
  assert(stateSeen('0.8.7','download-requested'))
  assert(events().some(x=>x.phase==='ready' && x.targetVersion===version))
  evidence.downloadMode=stats.full>0?'full':'differential'
  evidence.ready=true
  report()
  await wait('installed version replaced',300,()=>{try{return readVersion()===version}catch{return false}})
  const restarted=await wait('new process after automatic restart',180,()=>{
    const pid=processRunning()
    return pid && pid!==previousId ? pid : false
  })
  await delay(35000)
  const running = processRunning()
  assert(running && running!==previousId,'new process did not stay open')
  evidence.autoRestart=true
  evidence.journalRestart=stateSeen(version,'workspace-ready')
  console.log('New version',readVersion(),'automatic restart',restarted,'workspace recorded',evidence.journalRestart)
  if(win) execFileSync('taskkill',['/IM','TokensCowork.exe','/T','/F'],{stdio:'ignore'})
  else execFileSync('pkill',['-TERM','-x','TokensCowork'])
  await wait('isolated application exited',35,()=>!processRunning())
  await delay(3000)
  const checks=stats.checks
  const beforeEvents=events().length
  app=start()
  await wait('candidate workspace ready',180,()=>events().slice(beforeEvents).some(x=>x.version===version && x.event==='workspace-ready'))
  await wait('check same release again',75,async()=>{
    const st=await readStatus()
    if(!st)return false
    if(st.phase==='idle' && stats.checks===checks && Date.now()-openAt>9000){openAt=Date.now();await openPrompt()}
    return stats.checks>checks && st.phase==='idle' && !st.version
  })
  await delay(3000)
  // Navigation may replace the startup document between status samples.
  const final=await wait('confirmed settled update status',75,async()=>{
    const sample=await readStatus()
    if(!sample || sample.phase==='checking')return false
    assert.equal(sample.phase,'idle')
    return sample
  })
  evidence.newUI=await showPinnedSession('candidate')
  assert(readFileSync(profilePatch,'utf8').includes('127.0.0.1:'+server.address().port))
  evidence.display=await wait('installed candidate product version',75,async()=>{
    const page=(await pages()).find(isApp)
    if(!page)return false
    const result=await evaluate(page,`({version:window.dshDesktop.appVersion, workspace:document.body.innerText.includes('QA087'), pin:document.body.innerText.includes('Upgrade acceptance fixture 087'), sidebar:document.querySelectorAll('[data-row-key^="session:"]').length})`).catch(()=>null)
    return result?.version===version && result.sidebar>0 ? result : false
  })
  console.log('Installed display',evidence.display)
  assert(evidence.display.workspace && evidence.display.pin)
  assert.equal(final.phase,'idle')
  assert(!final.version)
  assert(!events().slice(beforeEvents).some(x=>['available','downloading','ready'].includes(x.phase)))
  assert.equal(sha(marker),markerHash)
  assert.equal(sha(skill),skillHash)
  assert(readFileSync(credentials,'utf8').includes('sk-rehearsal-fixture'))
  assert(!existsSync(join(homedir(),'.tokenscowork')))
  const ids=sessionPaths().map(f=>basename(dirname(f)))
  assert(oldSessions.every(s=>ids.includes(s)),'old session missing after restart')
  evidence.newSchema=checkStored()
  assert.equal(evidence.newSchema,3)
  evidence.retained={attachment:true,skill:true,credential:true,oldSessions:oldSessions.length}
  evidence.finalStatus=final.phase
  evidence.passed=true
  console.log('PASS',JSON.stringify({...evidence,events:undefined}))
} finally {
  restore?.()
  report()
  if (!evidence.passed) {
    printErrors()
    console.log('Milestones',JSON.stringify(evidence.events),stats)
    console.log('Desktop pages',(await pages()).map(x=>x.url.split('?')[0].slice(0,72)))
  }
  if(app?.exitCode===null)try{stop(app.pid)}catch{}
  server.close()
  server.closeAllConnections()
}
