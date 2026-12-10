import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp,mkdir,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Response } from 'undici';
import { AuthTransport } from '../../dist/worker/jira/transport.js';
import { JiraClient } from '../../dist/worker/jira/client.js';
import { CredentialStore } from '../../dist/worker/credentials.js';
import { BotBridge } from '../../dist/worker/bots/bridge.js';
const settings={jiraUrl:'https://jira.test',casUrl:'https://cas.test',authMode:'pat_only',proxyUrl:''};
test('encrypted secrets store uses host only when keyring is available',async()=>{
 const values=new Map();const host={host:{call:async()=>({status:'os-keyring'})},secrets:{get:async k=>values.get(k)||null,set:async(k,v)=>values.set(k,v),delete:async k=>values.delete(k)}};
 const store=new CredentialStore(host);await store.save({patToken:'unit-test'});assert.equal(values.get('patToken'),'unit-test');assert.equal((await new CredentialStore(host).read()).patToken,'unit-test');await store.clear();assert.equal(values.size,0);
});
test('CAS failure clears singleflight state and next request retries',async()=>{
 let count=0;const t=new AuthTransport({...settings,authMode:'cas_only',casAppId:'a',casUsername:'u'},{casAppKey:'0123456789abcdef',casPassword:'p'},async(url)=>{if(url.includes('/auto/login')) count++;return Response.json({status:-1});});
 try {await assert.rejects(t.request('rest/api/2/myself'),error=>error.stage==='cas_rejected');await assert.rejects(t.request('rest/api/2/myself'));assert.equal(count,2);}finally {await t.close();}
});
test('client refuses login HTML and fetches paginated comments',async()=>{
 let html=true;const t=new AuthTransport(settings,{patToken:'unit'},async(url)=>{
  if(html) return new Response('<html>Login</html>',{headers:{'content-type':'text/html'}});
  if(url.includes('/comment?')) return Response.json({comments:[{body:'one'},{body:'two'}],total:2});
  return Response.json({key:'TEST-1',fields:{summary:'s',comment:{comments:[{body:'two'}],total:2,startAt:1}}});
 });
 try {const c=new JiraClient(t);await assert.rejects(c.myself(),/login page/);html=false;const i=await c.issue('TEST-1');assert.deepEqual(i.fields.comment.comments.map(c=>c.body),['one','two']);}finally {await t.close();}
});
test('Bot send executes body-file command and persists unknown delivery failures without retry',async()=>{
 const root=await mkdtemp(join(tmpdir(),'jira-bot-'));await mkdir(join(root,'attachments'));await mkdir(join(root,'jobs'));let stored,invocations=0;
 const host={storage:{get:async()=>[],set:async(_,v)=>{stored=v;}},panels:{post:()=>{}}};
 const bridge=new BotBridge(host,join(root,'jobs'),async(_file,args)=>{invocations++;assert.equal(args[0],'orchestration');assert.ok(args.includes('--body-file'));throw Error('ambiguous');});
 try {await bridge.init();const job=await bridge.analyze({key:'TEST-1',fields:{summary:'test'}},'test-bot',[]);assert.equal(job.state,'unknown');assert.equal(invocations,1);assert.equal(stored[0].state,'unknown');await bridge.poll();assert.equal(invocations,1);}finally {bridge.dispose();await rm(root,{recursive:true,force:true});}
});
