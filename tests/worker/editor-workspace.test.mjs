import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, symlink, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { openEditor, writePointer } from '../../dist/worker/editor.js';
import { EditorPreferenceStore, listWorkspaces } from '../../dist/worker/workspace.js';
import { activate, deactivate } from '../../dist/worker/main.js';

function mockHost(workspaces=[],context=null,settings={}) {
 const values=new Map(),handlers=new Map(),calls=[];
 return {
  calls,handlers,values,
  host:{has:()=>true,call:async(method,params)=>{
   calls.push([method,params]);
   if (method==='workspace.list') return {workspaces};
   if (method==='workspace.readContext') return context;
   if (method==='workspace.open') return {opened:true};
   if (method==='editor.open') return {};
   throw new Error('Unexpected host method '+method);
  }},
  storage:{get:async key=>values.get(key),set:async(key,value)=>{values.set(key,value);}},
  settings:{get:async()=>settings,onDidChange:()=>({dispose(){}})},
  panels:{handle:(name,fn)=>{handlers.set(name,fn);return {dispose(){}};},post(){}},
  secrets:{get:async()=>null,set:async()=>{},delete:async()=>{}},
 };
}

test('default workspace opens through RPC without reading an active workspace',async()=>{
 const root=await mkdtemp(join(tmpdir(),'jira-default-'));
 const workspace={id:'folder-1',name:'Jira views',path:root,hostId:'local'};
 const host=mockHost([workspace],null,{jiraUrl:'https://jira.test',defaultEditorWorkspace:workspace.id});
 try {
  await activate(host);
  const result=await host.handlers.get('jira.openInEditorTab')({issueKey:'TEST-1'},{signal:new AbortController().signal});
  assert.deepEqual(result,{ok:true,workspacePath:root,workspaceId:workspace.id});
  assert.ok(!host.calls.some(([method])=>method==='workspace.readContext'));
  assert.ok(host.calls.some(([method,p])=>method==='workspace.open'&&p.workspaceId===workspace.id));
  assert.deepEqual(host.calls.at(-1),['editor.open',{workspaceId:workspace.id,path:'.orca/jira-views/TEST-1.xiaomi-jira'}]);
  assert.equal(JSON.parse(await readFile(join(root,'.orca/jira-views/TEST-1.xiaomi-jira'),'utf8')).issueKey,'TEST-1');
  await assert.rejects(stat(join(root,'.git')),/ENOENT/);
 } finally {await deactivate();await rm(root,{recursive:true,force:true});}
});

test('unregistered absolute path creates a directory and registers a Folder workspace before opening',async()=>{
 const root=await mkdtemp(join(tmpdir(),'jira-register-'));
 const target=join(root,'new folder','views'),workspaces=[];
 const host=mockHost(workspaces);let count=0;
 try {
  const result=await openEditor(host,'TEST-2','https://jira.test',target,undefined,async(file,args,options)=>{
   count++;
   assert.ok(file);
   assert.deepEqual(args,['repo','add','--path',target,'--kind','folder','--json']);
   assert.equal(options.encoding,'utf8');
   assert.ok((await stat(target)).isDirectory());
   workspaces.push({id:'new-folder',name:'views',path:target});
   return {stdout:JSON.stringify({ok:true,result:{}})};
  });
  assert.deepEqual(result,{ok:true,workspacePath:target,workspaceId:'new-folder'});
  assert.equal(count,1);
  assert.equal(host.calls.filter(([method])=>method==='workspace.list').length,2);
  assert.ok(!host.calls.some(([method])=>method==='workspace.readContext'));
 } finally {await rm(root,{recursive:true,force:true});}
});

test('ambiguous names and invalid targets never register or open an editor',async()=>{
 const host=mockHost([{id:'a',name:'duplicate',path:'/a'},{id:'b',name:'duplicate',path:'/b'}]);
 const run=async()=>assert.fail('must not register');
 for (const target of ['duplicate','','   ','/tmp/bad\npath','/tmp/bad\0path','relative/missing']) {
  const result=await openEditor(host,'TEST-3','https://jira.test',target,undefined,run);
  assert.equal(result.ok,false,target);
  assert.match(result.error,/not unique|Invalid workspace target|not found/);
 }
 assert.ok(!host.calls.some(([method])=>method==='editor.open'));
});

test('realpath aliases select existing workspaces and explicit target overrides stored default',async()=>{
 const root=await mkdtemp(join(tmpdir(),'jira-alias-'));
 try {
  const actual=join(root,'actual'),alias=join(root,'alias');await mkdir(actual);await symlink(actual,alias);
  const host=mockHost([{id:'a',name:'views',path:alias}],null,{defaultEditorWorkspace:'missing'});
  await activate(host);
  const result=await host.handlers.get('jira.openInEditorTab')({issueKey:'TEST-4',workspaceTarget:actual},{signal:new AbortController().signal});
  assert.equal(result.ok,true);assert.equal(result.workspaceId,'a');assert.equal(result.workspacePath,actual);
 } finally {await deactivate();await rm(root,{recursive:true,force:true});}
});

test('active workspace fallback and remote rejection preserve structured results',async()=>{
 const root=await mkdtemp(join(tmpdir(),'jira-active-'));
 try {
  const host=mockHost([{id:'a',name:'active',path:root}],{workspaceId:'a'});
  assert.equal((await openEditor(host,'TEST-5','https://jira.test')).ok,true);
  assert.deepEqual(await listWorkspaces(host),{workspaces:[{id:'a',name:'active',path:root,isActive:true}]});
  assert.match((await openEditor(mockHost(),'TEST-5','https://jira.test')).error,/No active workspace/);
  const remote=mockHost([{id:'r',name:'remote',path:root,hostId:'ssh:other'}],{workspaceId:'r'});
  assert.match((await openEditor(remote,'TEST-5','https://jira.test')).error,/local workspace/);
 } finally {await rm(root,{recursive:true,force:true});}
});

test('registration failure and regular-file paths return errors without opening',async()=>{
 const root=await mkdtemp(join(tmpdir(),'jira-invalid-'));
 try {
  const host=mockHost();
  await writeFile(join(root,'file'),'test');
  assert.equal((await openEditor(host,'TEST-6','https://jira.test',join(root,'file'),undefined,async()=>assert.fail())).ok,false);
  const result=await openEditor(host,'TEST-6','https://jira.test',join(root,'folder'),undefined,async()=>({stdout:'{"ok":false}'}));
  assert.match(result.error,/refused/);
  assert.ok(!host.calls.some(([method])=>method==='editor.open'));
 } finally {await rm(root,{recursive:true,force:true});}
});

test('preferences persist per-field overrides, preserve false and fall back to current settings',async()=>{
 const settings={defaultEditorWorkspace:'configured',clickIssueOpensEditor:false},host=mockHost([],null,settings);
 const preferences=new EditorPreferenceStore(host);
 assert.deepEqual(await preferences.get(),settings);
 await preferences.set({defaultEditorWorkspace:'chosen'});
 settings.clickIssueOpensEditor=true;
 assert.deepEqual(await new EditorPreferenceStore(host).get(),{defaultEditorWorkspace:'chosen',clickIssueOpensEditor:true});
 await Promise.all([preferences.set({clickIssueOpensEditor:false}),preferences.set({defaultEditorWorkspace:''})]);
 assert.deepEqual(await preferences.get(),{defaultEditorWorkspace:'',clickIssueOpensEditor:false});
 await assert.rejects(preferences.set({defaultEditorWorkspace:'\n'}),/Invalid/);
 await assert.rejects(preferences.set({clickIssueOpensEditor:'yes'}),/Invalid/);
 assert.deepEqual(await new EditorPreferenceStore(mockHost()).get(),{defaultEditorWorkspace:'',clickIssueOpensEditor:true});
});

test('pre-cancelled RPC never resolves a workspace or creates a pointer',async()=>{
 const host=mockHost([],null,{defaultEditorWorkspace:'/must-not-create'});
 const controller=new AbortController();controller.abort();
 try {
  await activate(host);
  assert.deepEqual(await host.handlers.get('jira.openInEditorTab')({issueKey:'TEST-10'},{signal:controller.signal}),{ok:false,error:'Editor opening cancelled'});
  assert.equal(host.calls.length,0);
 } finally {await deactivate();}
});

test('late workspace resolution from an old RPC cannot open over a newer issue',async()=>{
 const root=await mkdtemp(join(tmpdir(),'jira-cancel-race-'));
 const host=mockHost([{id:'views',name:'views',path:root}],null,{defaultEditorWorkspace:'views'});
 const controller=new AbortController();
 let release,started;
 const pending=new Promise(resolve=>{release=resolve;});
 const began=new Promise(resolve=>{started=resolve;});
 const call=host.host.call;let first=true;
 host.host.call=async(method,params)=>{
  if (method==='workspace.list' && first) {first=false;started();await pending;}
  return call(method,params);
 };
 try {
  await activate(host);
  const open=host.handlers.get('jira.openInEditorTab');
  const old=open({issueKey:'TEST-11'},{signal:controller.signal});
  await began;controller.abort();
  assert.equal((await open({issueKey:'TEST-12'},{signal:new AbortController().signal})).ok,true);
  release();
  assert.deepEqual(await old,{ok:false,error:'Editor opening cancelled'});
  assert.deepEqual(host.calls.filter(([method])=>method==='editor.open').map(([,params])=>params.path),['.orca/jira-views/TEST-12.xiaomi-jira']);
  assert.equal(existsSync(join(root,'.orca/jira-views/TEST-11.xiaomi-jira')),false);
 } finally {release();await deactivate();await rm(root,{recursive:true,force:true});}
});

test('cancellation during target resolution prevents mkdir and registration',async()=>{
 const root=await mkdtemp(join(tmpdir(),'jira-cancel-resolve-'));
 const host=mockHost();const controller=new AbortController();
 host.host.call=async()=>{controller.abort();return {workspaces:[]};};
 try {
  const target=join(root,'uncreated');
  const result=await openEditor(host,'TEST-13','https://jira.test',target,controller.signal,async()=>assert.fail('must not register'));
  assert.deepEqual(result,{ok:false,error:'Editor opening cancelled'});
  assert.equal(existsSync(target),false);
 } finally {await rm(root,{recursive:true,force:true});}
});

test('cancellation during repo add prevents subsequent workspace lookup and editor opening',async()=>{
 const root=await mkdtemp(join(tmpdir(),'jira-cancel-register-'));
 const host=mockHost();const controller=new AbortController();
 try {
  const target=join(root,'folder');
  const result=await openEditor(host,'TEST-14','https://jira.test',target,controller.signal,async(_file,_args,options)=>{
   assert.equal(options.signal,controller.signal);
   controller.abort();return {stdout:'{"ok":true}'};
  });
  assert.deepEqual(result,{ok:false,error:'Editor opening cancelled'});
  assert.deepEqual(host.calls.map(([method])=>method),['workspace.list']);
  assert.equal(existsSync(join(target,'.orca')),false);
 } finally {await rm(root,{recursive:true,force:true});}
});

test('pointer writing checks cancellation before mutations and after writing before editor.open',async()=>{
 const root=await mkdtemp(join(tmpdir(),'jira-cancel-pointer-'));
 const host=mockHost([{id:'views',name:'views',path:root}]);
 const preCancelled=new AbortController();preCancelled.abort();
 try {
  await assert.rejects(writePointer(root,'TEST-15','https://jira.test',preCancelled.signal),{name:'AbortError'});
  assert.equal(existsSync(join(root,'.orca')),false);
  const controller=new AbortController();
  const pointer=join(root,'.orca/jira-views/TEST-16.xiaomi-jira');
  const check=controller.signal.throwIfAborted.bind(controller.signal);
  controller.signal.throwIfAborted=()=>{if (existsSync(pointer)) controller.abort();check();};
  assert.deepEqual(await openEditor(host,'TEST-16','https://jira.test','views',controller.signal),{ok:false,error:'Editor opening cancelled'});
  assert.equal(existsSync(pointer),true);
  assert.ok(!host.calls.some(([method])=>method==='editor.open'));
 } finally {await rm(root,{recursive:true,force:true});}
});
