import test from 'node:test';
import assert from 'node:assert/strict';
import { Response } from 'undici';
import { SingleFlight, AuthTransport } from '../../dist/worker/jira/transport.js';
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
const aborted=e=>e.name==='AbortError';
test('first waiter cancels immediately while shared authentication completes for the second',async()=>{
 const flight=new SingleFlight(),gate=deferred(),controller=new AbortController();let shared,calls=0;
 const work=signal=>{shared=signal;calls++;return gate.promise;};
 const first=flight.run(work,controller.signal),second=flight.run(work);
 const firstRejected=assert.rejects(first,aborted);await Promise.resolve();
 controller.abort();await firstRejected;assert.equal(shared.aborted,false);assert.equal(calls,1);
 gate.resolve();await second;assert.equal(shared.aborted,false);
});
test('last waiter cancellation aborts shared I/O and a new flight survives old-flight cleanup',async()=>{
 const flight=new SingleFlight(),old=deferred(),fresh=deferred(),a=new AbortController(),b=new AbortController();let shared,calls=0;
 const work=signal=>{shared=signal;calls++;return old.promise;};
 const first=flight.run(work,a.signal),second=flight.run(work,b.signal);
 const failures=Promise.all([assert.rejects(first,aborted),assert.rejects(second,aborted)]);
 await Promise.resolve();a.abort();assert.equal(shared.aborted,false);b.abort();await failures;assert.equal(shared.aborted,true);
 const next=flight.run(async signal=>{calls++;assert.equal(signal.aborted,false);await fresh.promise;});
 await Promise.resolve();old.reject(new DOMException('cancelled','AbortError'));await Promise.resolve();await Promise.resolve();
 const nextWaiter=flight.run(async()=>{throw Error('must join the new flight');});
 fresh.resolve();await Promise.all([next,nextWaiter]);assert.equal(calls,2);
});
test('pre-aborted waiter does not start work and custom reasons still reject as AbortError',async()=>{
 const flight=new SingleFlight(),controller=new AbortController();controller.abort('private reason');let called=false;
 await assert.rejects(flight.run(async()=>{called=true;},controller.signal),aborted);assert.equal(called,false);
 await flight.run(async()=>{called=true;});assert.equal(called,true);
});
test('transport CAS authentication uses a shared signal instead of the first caller signal',async()=>{
 const entered=deferred(),gate=deferred(),firstController=new AbortController();let shared,posts=0;
 const transport=new AuthTransport({jiraUrl:'https://jira.test',casUrl:'https://cas.test',authMode:'cas_only',casAppId:'test',casUsername:'test',proxyUrl:''},{casPassword:'test',casAppKey:'0123456789abcdef'},async(url,init)=>{
  if(url.includes('/auto/login')) {
   posts++;shared=init.signal;entered.resolve();await gate.promise;init.signal.throwIfAborted();
   return Response.json({status:0,data:{redirect_to:'https://jira.test/callback'}});
  }
  return Response.json({ok:true});
 });
 try {
  const first=transport.request('rest/api/2/myself',{},firstController.signal),second=transport.request('rest/api/2/myself');
  const failure=assert.rejects(first,aborted);await entered.promise;firstController.abort();await failure;
  assert.equal(shared.aborted,false);gate.resolve();assert.equal((await second).status,200);assert.equal(posts,1);
 }finally {gate.resolve();await transport.close();}
});
test('raw Jira request and CAS response parsing preserve AbortError',async()=>{
 for(const mode of ['pat_only','cas_only']) {
  const transport=new AuthTransport({jiraUrl:'https://jira.test',casUrl:'https://cas.test',authMode:mode,casAppId:'test',casUsername:'test',proxyUrl:''},{casPassword:'test',casAppKey:'0123456789abcdef'},async(url)=>{
   if(url.includes('/auto/login')) {const response=Response.json({});response.json=async()=>{throw new DOMException('cancelled','AbortError');};return response;}
   if(mode==='pat_only') throw new DOMException('cancelled','AbortError');
   return Response.json({ok:true});
  });
  try {await assert.rejects(transport.request('rest/api/2/myself'),aborted);}finally {await transport.close();}
 }
});
test('all cancelled transport waiters abort underlying CAS I/O and the next request retries cleanly',async()=>{
 const entered=deferred(),a=new AbortController(),b=new AbortController();let posts=0,ioAborted=false;
 const transport=new AuthTransport({jiraUrl:'https://jira.test',casUrl:'https://cas.test',authMode:'cas_only',casAppId:'test',casUsername:'test',proxyUrl:''},{casPassword:'test',casAppKey:'0123456789abcdef'},async(url,init)=>{
  if(url.includes('/auto/login')) {
   posts++;
   if(posts===1) return new Promise((_resolve,reject)=>{init.signal.addEventListener('abort',()=>{ioAborted=true;reject(init.signal.reason);},{once:true});entered.resolve();});
   return Response.json({status:0,data:{redirect_to:'https://jira.test/callback'}});
  }
  return Response.json({ok:true});
 });
 try {
  const first=transport.request('rest/api/2/myself',{},a.signal),second=transport.request('rest/api/2/myself',{},b.signal);
  const failures=Promise.all([assert.rejects(first,aborted),assert.rejects(second,aborted)]);
  await entered.promise;a.abort();assert.equal(ioAborted,false);b.abort();await failures;assert.equal(ioAborted,true);
  assert.equal((await transport.request('rest/api/2/myself')).status,200);assert.equal(posts,2);
 }finally {await transport.close();}
});
