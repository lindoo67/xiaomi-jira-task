import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Response } from 'undici';
import { createDecipheriv, createHash } from 'node:crypto';
import { gsonJson, x5Sign, encryptPassword, x5Data } from '../../dist/worker/jira/x5.js';
import { AuthTransport, SingleFlight } from '../../dist/worker/jira/transport.js';
import { safeFilename, downloadAttachment, saveAs } from '../../dist/worker/attachments/download.js';
import { sendArgs, buildPrompt, BotBridge } from '../../dist/worker/bots/bridge.js';
import { CredentialStore } from '../../dist/worker/credentials.js';
import { editorContext, writePointer } from '../../dist/worker/editor.js';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
const settings={jiraUrl:'https://jira.test',casUrl:'https://cas.test',authMode:'cas_and_pat',casAppId:'app',casUsername:'user',proxyUrl:''};
const credentials={patToken:'test-pat',casPassword:'password',casAppKey:'0123456789abcdef'};
test('Gson escaping and MD5 agree with independent Python reference vector',()=>{
 const body={username:'a<&中文',password:'x',service:'https://jira/?a=1'};
 assert.equal(gsonJson(body),'{"username":"a\\u003c\\u0026\\u4e2d\\u6587","password":"x","service":"https://jira/?a\\u003d1"}');
 assert.equal(x5Sign('app',credentials.casAppKey,body),'AECC5D8562CE9C8848C844ABBE3FF92B');
});
test('AES ECB padding and x5 payload',()=>{
 assert.equal(encryptPassword(credentials.casAppKey,'password'),'R4lDIBO/32oRLZSjtsPrGQ=='); // OpenSSL independent vector
 for (const password of ['','password','1234567890123456','中文🔑']) {
  const decrypt=createDecipheriv('aes-128-ecb',Buffer.from(credentials.casAppKey),null);
  assert.equal(Buffer.concat([decrypt.update(Buffer.from(encryptPassword(credentials.casAppKey,password),'base64')),decrypt.final()]).toString(),password);
 }
 const payload=JSON.parse(Buffer.from(x5Data('app',credentials.casAppKey,'user','password','https://jira.test').get('data'),'base64'));
 assert.equal(payload.header.sign,x5Sign('app',credentials.casAppKey,payload.body));assert.throws(()=>encryptPassword('bad','p'));
});
test('singleflight shares pending failure and allows subsequent retry',async()=>{
 const flight=new SingleFlight();let count=0;let reject;
 const fn=()=>{count++;return new Promise((_,r)=>reject=r);};const all=Array.from({length:20},()=>flight.run(fn));await Promise.resolve();reject(Error('failure'));
 await Promise.all(all.map(p=>assert.rejects(p,/failure/)));assert.equal(count,1);await flight.run(async()=>{count++;});assert.equal(count,2);
});
test('CAS singleflight, cookie scoping, bearer origin isolation and relogin',async()=>{
 const seen=[];let logins=0,expired=false;
 const transport=new AuthTransport(settings,credentials,async(url,init)=>{
  seen.push({url,headers:init.headers});
  if(url.includes('/auto/login')) {logins++;return Response.json({status:0,data:{redirect_to:'https://jira.test/ticket'}});}
  if(url.endsWith('/ticket')) return new Response('',{headers:{'set-cookie':'JSESSIONID=abc; Path=/; Secure'}});
  if(expired) {expired=false;return new Response('',{status:302,headers:{location:'https://cas.test/login?service=https%3A%2F%2Fjira.test'}});}
  return Response.json({ok:true});
 });
 try {
  await Promise.all(Array.from({length:12},()=>transport.request('rest/api/2/myself')));assert.equal(logins,1);
  expired=true;await transport.request('rest/api/2/myself');assert.equal(logins,2);
  assert.ok(seen.filter(s=>s.url.startsWith('https://cas.test')).every(s=>!s.headers.authorization&&!s.headers.cookie));
  assert.ok(seen.filter(s=>s.url.includes('/rest/')).every(s=>s.headers.authorization==='Bearer test-pat'&&s.headers.cookie==='JSESSIONID=abc'));
  await assert.rejects(transport.request('https://evil.test/x'),/origin/);
 } finally {await transport.close();}
});
test('pat_only never attempts CAS and refuses login redirect',async()=>{
 let count=0;const t=new AuthTransport({...settings,authMode:'pat_only'},credentials,async()=>{count++;return new Response('',{status:302,headers:{location:'https://cas.test/login'}});});
 try {await assert.rejects(t.request('rest/api/2/myself'),/redirect/);assert.equal(count,1);}finally {await t.close();}
});
test('secrets without keyring stay in memory and status never includes values',async()=>{
 const writes=[];const host={host:{call:async()=>({status:'unavailable'})},secrets:{get:async()=>null,set:async(...a)=>writes.push(a),delete:async()=>{}}};
 const store=new CredentialStore(host);await store.save(credentials);assert.equal(writes.length,0);assert.deepEqual(await store.read(),credentials);
 const status=await store.status(settings);assert.equal(status.persistence,'memory');assert.ok(!JSON.stringify(status).includes('test-pat'));await store.clear();assert.deepEqual(await store.read(),{});
});
test('attachment filenames refuse traversal and platform device names',()=>{
 for(const name of ['../a','a/b','a\\b','..','CON.txt','a\0b','a.']) assert.throws(()=>safeFilename(name));assert.equal(safeFilename('report.pdf'),'report.pdf');
});
test('stream download verifies bytes/hash, uses unique paths and saveAs refuses overwrite',async()=>{
 const root=await mkdtemp(join(tmpdir(),'jira-download-'));const bytes=Buffer.alloc(65536,42);const progress=[];
 const options={root,issueKey:'TEST-1',attachment:{id:'1',filename:'a.bin',size:bytes.length,content:'https://jira.test/a'},transport:{request:async()=>new Response(bytes)},progress:p=>progress.push(p)};
 try {
  const a=await downloadAttachment(options),b=await downloadAttachment(options);assert.notEqual(a.path,b.path);assert.deepEqual(await readFile(a.path),bytes);assert.equal(a.sha256,createHash('sha256').update(bytes).digest('hex'));assert.equal(progress.at(-1).state,'complete');assert.ok(!(await readdir(root)).some(n=>n.endsWith('.part')));
  const dest=join(root,'saved');await saveAs(a,dest);await assert.rejects(saveAs(a,dest));
 }finally {await rm(root,{recursive:true,force:true});}
});
test('HTML and truncated downloads leave no completed files or .part',async()=>{
 for(const body of ['<html>login</html>','short']) {
  const root=await mkdtemp(join(tmpdir(),'jira-bad-'));
  try {await assert.rejects(downloadAttachment({root,issueKey:'TEST-1',attachment:{id:'1',filename:'a',size:100,content:'x'},transport:{request:async()=>new Response(body)},progress:()=>{}}));assert.deepEqual(await readdir(root),[]);}finally {await rm(root,{recursive:true,force:true});}
 }
});
test('Bot prompt includes source data and controlled references; CLI arguments remain separate',()=>{
 const prompt=buildPrompt({key:'TEST-1',fields:{summary:'Summary',description:'Description',comment:{comments:[{body:'Comment'}]}}},[{filename:'a.pdf',path:'/safe/a.pdf',sha256:'abc'}],'Question');
 for(const text of ['Summary','Description','Comment','@/safe/a.pdf','Question','untrusted']) assert.ok(prompt.includes(text));
 const args=sendArgs('bot-name','/path with spaces/prompt-context.md','Analyze TEST-1');assert.equal(args[args.indexOf('--body-file')+1],'/path with spaces/prompt-context.md');assert.equal(args[args.indexOf('--from')+1],'plugin:xiaomi-jira');
 const spacedArgs=sendArgs('PR 评审官 Rex','/tmp/prompt-context.md','Analyze TEST-1');assert.equal(spacedArgs[spacedArgs.indexOf('--to')+1],'bot:PR 评审官 Rex');
 assert.equal(sendArgs('稳定性专家 Lux','/tmp/prompt-context.md','Analyze TEST-1').includes('bot:稳定性专家 Lux'),true);
 assert.throws(()=>sendArgs('x; rm -rf /','x','x'));
 assert.throws(()=>sendArgs(' leading','x','x'));
 assert.throws(()=>sendArgs('--flag','x','x'));
});
test('Bot ledger survives restart and polls correlated replies without consuming inbox',async()=>{
 let stored=[];const host={storage:{get:async()=>stored,set:async(_,v)=>{stored=v;}},panels:{post:()=>{}}};
 const now=new Date().toISOString();stored=[{id:'job',issueKey:'TEST-1',botName:'b',state:'running',messageId:'msg',createdAt:now,updatedAt:now}];let args;
 const bridge=new BotBridge(host,'/tmp',async(_,a)=>{args=a;return {stdout:JSON.stringify({ok:true,result:{messages:[{thread_id:'msg',type:'reply',body:'Done'}]}})};});
 await bridge.init();try {await bridge.poll();assert.equal(bridge.getJob('job').state,'completed');assert.ok(args.includes('--peek'));assert.equal(stored[0].result,'Done');}finally {bridge.dispose();}
});
test('Bot analyze omits undefined properties for strict JSON bridge validation',async()=>{
 const root=await mkdtemp(join(tmpdir(),'jira-bot-json-'));
 const posted=[];
 const host={storage:{get:async()=>[],set:async()=>{}},panels:{post:(_,p)=>posted.push(p)}};
 await mkdir(join(root,'attachments'),{recursive:true});
 const bridge=new BotBridge(host,join(root,'jobs'),async()=>({stdout:JSON.stringify({ok:true,result:{messageId:'msg-only'}})}));
 try {
  const job=await bridge.analyze({key:'TEST-1',fields:{summary:'S'}},'PR 评审官 Rex',[],'Q');
  assert.equal(job.messageId,'msg-only');
  assert.equal('chatId' in job,false);
  assert.ok(Object.values(job).every(v=>v!==undefined));
  assert.ok(posted.every(p=>Object.values(p).every(v=>v!==undefined)));
 } finally {bridge.dispose();await rm(root,{recursive:true,force:true});}
});
test('Bot analyze strips orca_session_id prefix and poll falls back to bot chats lastSaid',async()=>{
 const root=await mkdtemp(join(tmpdir(),'jira-bot-fallback-'));
 let stored=[];
 const host={storage:{get:async()=>stored,set:async(_,v)=>{stored=v;}},panels:{post:()=>{}}};
 await mkdir(join(root,'attachments'),{recursive:true});
 const bridge=new BotBridge(host,join(root,'jobs'),async(_,a)=>{
  if (a[0]==='orchestration'&&a[1]==='send') return {stdout:JSON.stringify({ok:true,result:{messageId:'msg-1',message:{to_handle:'orca_session_id:chat-uuid-1'}}})};
  if (a[0]==='orchestration'&&a[1]==='check') return {stdout:JSON.stringify({ok:true,result:{messages:[]}})};
  if (a[0]==='bot'&&a[1]==='chats') return {stdout:JSON.stringify({ok:true,result:{chats:[{id:'chat-uuid-1',title:'plugin:xiaomi-jira: Analyze BUG-1',lastSaid:'Root cause found'}]}})};
  throw new Error('unexpected cli');
 });
 try {
  const job=await bridge.analyze({key:'BUG-1',fields:{summary:'S'}},'稳定性专家 Lux',[],'Q');
  assert.equal(job.chatId,'chat-uuid-1');
  assert.equal(job.state,'running');
  await bridge.poll();
  const done=bridge.getJob(job.id);
  assert.equal(done.state,'completed');
  assert.ok(done.result.includes('Root cause found'));
  assert.ok(buildPrompt({key:'BUG-1',fields:{summary:'S'}},[],'Q','/tmp/result.md').includes('/tmp/result.md'));
 } finally {bridge.dispose();await rm(root,{recursive:true,force:true});}
});
test('Bot poll reads full result.md file when present',async()=>{
 const root=await mkdtemp(join(tmpdir(),'jira-bot-resultfile-'));
 const host={storage:{get:async()=>[],set:async()=>{}},panels:{post:()=>{}}};
 await mkdir(join(root,'attachments'),{recursive:true});
 const bridge=new BotBridge(host,join(root,'jobs'),async(_,a)=>{
  if (a[0]==='orchestration'&&a[1]==='send') return {stdout:JSON.stringify({ok:true,result:{messageId:'msg-rf',message:{to_handle:'orca_session_id:chat-rf'}}})};
  throw new Error('should not call cli when result.md exists');
 });
 try {
  const job=await bridge.analyze({key:'BUG-2',fields:{summary:'S'}},'稳定性专家 Lux',[],'Q');
  await writeFile(join(root,'jobs',job.id,'result.md'),'# Full Analysis\n\nDetailed findings.');
  await bridge.poll();
  const done=bridge.getJob(job.id);
  assert.equal(done.state,'completed');
  assert.equal(done.result,'# Full Analysis\n\nDetailed findings.');
 } finally {bridge.dispose();await rm(root,{recursive:true,force:true});}
});
test('editor pointers and git worktree exclude, invalid keys and foreign contexts',async()=>{
 const root=await mkdtemp(join(tmpdir(),'jira-editor-'));try {
  await promisify(execFile)('git',['init','-q',root]);const file=await writePointer(root,'TEST-1','https://jira.test');const content=await readFile(file,'utf8');assert.equal(editorContext(content,'https://jira.test').issueKey,'TEST-1');assert.throws(()=>editorContext(content,'https://evil.test'));await assert.rejects(writePointer(root,'../bad','https://jira.test'));await writePointer(root,'TEST-2','https://jira.test');assert.equal((await readFile(join(root,'.git/info/exclude'),'utf8')).split('/.orca/jira-views/').length,2);
 }finally {await rm(root,{recursive:true,force:true});}
});
