import test from 'node:test';
import assert from 'node:assert/strict';
import { Response } from 'undici';
import { createServer } from 'node:https';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { AuthTransport } from '../../dist/worker/jira/transport.js';
const settings={jiraUrl:'https://jira.test',casUrl:'https://cas.test',authMode:'cas_and_pat',casAppId:'test',casUsername:'test',proxyUrl:''};
const credentials={patToken:'test-only',casAppKey:'0123456789abcdef',casPassword:'test-only'};
test('CAS follows a gateway service, repeats autologin, preserves cookies and warms Jira session',async()=>{
 let homes=0,logins=0;const seen=[];
 const t=new AuthTransport(settings,credentials,async(url,init)=>{
  seen.push({url,headers:init.headers});
  if(url==='https://jira.test/') {
   homes++;
   if(homes===1) return new Response('',{status:302,headers:{location:'https://cas.test/login?service=https%3A%2F%2Fgateway.test%2Fservice'}});
   assert.equal(init.headers.cookie,'JSESSIONID=unit');return new Response('ok');
  }
  if(url==='https://cas.test/v2/api/auto/login') {
   logins++;assert.equal(init.headers.authorization,undefined);
   assert.equal(init.headers['content-type'],'application/x-www-form-urlencoded');
   const envelope=JSON.parse(Buffer.from(new URLSearchParams(init.body).get('data'),'base64'));
   assert.equal(envelope.body.service,'https://gateway.test/service');
   if(logins===2) assert.equal(init.headers.cookie,'CASTGC=unit');
   return Response.json({status:0,data:{redirect_to:`https://gateway.test/step${logins}`}},{headers:{'set-cookie':'CASTGC=unit; Path=/; Secure'}});
  }
  if(url==='https://gateway.test/step1') {assert.equal(init.headers.authorization,undefined);return new Response('',{status:302,headers:{location:'https://cas.test/login?service=https%3A%2F%2Fgateway.test%2Fservice'}});}
  if(url==='https://gateway.test/step2') return new Response('',{status:302,headers:{location:'https://jira.test/callback'}});
  if(url==='https://jira.test/callback') return new Response('ok',{headers:{'set-cookie':'JSESSIONID=unit; Path=/; Secure'}});
  return Response.json({ok:true});
 });
 try {await t.request('rest/api/2/myself');assert.equal(logins,2);assert.equal(homes,2);assert.ok(seen.filter(s=>!s.url.startsWith('https://jira.test')).every(s=>!s.headers.authorization));}finally {await t.close();}
});
test('CAS base path is preserved and non-JSON errors expose only safe stage/status',async()=>{
 const t=new AuthTransport({...settings,casUrl:'https://cas.test/sso/'},credentials,async(url)=>{
  if(url==='https://jira.test/') return new Response('home');
  assert.equal(url,'https://cas.test/sso/v2/api/auto/login');return new Response('untrusted server response',{status:200});
 });
 try {await assert.rejects(t.request('rest/api/2/myself'),error=>error.stage==='cas_response'&&error.status===200&&!error.message.includes('untrusted'));}finally {await t.close();}
});
test('TLS verification is enabled by default and only explicit true accepts a self-signed gateway',async(t)=>{
 const root=await mkdtemp(join(tmpdir(),'jira-tls-')),key=join(root,'key.pem'),cert=join(root,'cert.pem');let server;
 try {
  try {await promisify(execFile)('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',key,'-out',cert,'-days','1','-subj','/CN=localhost']);}
  catch(error) {if(error.code==='ENOENT') {t.skip('OpenSSL is unavailable');return;}throw error;}
  server=createServer({key:await readFile(key),cert:await readFile(cert)},(_req,res)=>{res.writeHead(200,{'content-type':'application/json'});res.end('{"ok":true}');});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base={...settings,jiraUrl:`https://127.0.0.1:${server.address().port}`,authMode:'pat_only'};
  for(const value of [undefined,false,true]) {
   const transport=new AuthTransport({...base,...(value===undefined?{}:{insecureSkipTlsVerify:value})},credentials);
   try {if(value===true) assert.equal((await transport.request('rest/api/2/myself')).status,200);else await assert.rejects(transport.request('rest/api/2/myself'),e=>e.stage==='network');}finally {await transport.close();}
  }
 } finally {if(server) await new Promise(resolve=>server.close(resolve));await rm(root,{recursive:true,force:true});}
});
