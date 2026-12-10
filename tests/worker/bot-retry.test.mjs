import test from 'node:test';
import assert from 'node:assert/strict';
import { BotBridge } from '../../dist/worker/bots/bridge.js';
function fixture(results) {
 let now=0,calls=0;const updates=[];
 const jobs=[{id:'job',issueKey:'TEST-1',botName:'test',state:'running',messageId:'message',createdAt:'2026-01-01',updatedAt:'2026-01-01'}];
 const host={storage:{get:async()=>jobs,set:async()=>{}},panels:{post:(_event,data)=>updates.push(data)}};
 const bridge=new BotBridge(host,'/unused',async(_file,args)=>{
  assert.ok(args.includes('--peek'));const result=results[calls++];if(result instanceof Error) throw result;
  return {stdout:JSON.stringify({ok:true,result:{messages:result||[]}})};
 },{now:()=>now,baseDelayMs:100,maxDelayMs:250,maxFailures:4});
 return {bridge,updates,get calls(){return calls;},at(value){now=value;}};
}
test('transient polling failure retries after backoff and still completes the running job',async()=>{
 const f=fixture([Error('transient'),[{thread_id:'message',type:'reply',body:'done'}]]);await f.bridge.init();
 try {
  await f.bridge.poll();assert.equal(f.bridge.getJob('job').state,'running');assert.equal(f.calls,1);
  f.at(99);await f.bridge.poll();assert.equal(f.calls,1);
  f.at(100);await f.bridge.poll();assert.equal(f.calls,2);assert.equal(f.bridge.getJob('job').state,'completed');assert.equal(f.bridge.getJob('job').result,'done');
 }finally {f.bridge.dispose();}
});
test('consecutive failures use capped exponential backoff before marking unknown',async()=>{
 const f=fixture(Array.from({length:4},()=>Error('transient')));await f.bridge.init();
 try {
  for(const [time,count] of [[0,1],[99,1],[100,2],[299,2],[300,3],[549,3],[550,4]]) {
   f.at(time);await f.bridge.poll();assert.equal(f.calls,count);assert.equal(f.bridge.getJob('job').state,count<4?'running':'unknown');
  }
  f.at(10000);await f.bridge.poll();assert.equal(f.calls,4);assert.equal(f.updates.length,1);
 }finally {f.bridge.dispose();}
});
test('successful empty poll resets the consecutive failure budget and delay',async()=>{
 const f=fixture([Error('one'),[],Error('one again'),[{thread_id:'message',type:'reply',body:'done'}]]);await f.bridge.init();
 try {
  await f.bridge.poll();f.at(100);await f.bridge.poll();await f.bridge.poll();assert.equal(f.calls,3);
  f.at(199);await f.bridge.poll();assert.equal(f.calls,3);
  f.at(200);await f.bridge.poll();assert.equal(f.bridge.getJob('job').state,'completed');
 }finally {f.bridge.dispose();}
});
