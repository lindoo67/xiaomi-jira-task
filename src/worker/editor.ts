import { mkdir, readFile, writeFile, lstat, realpath, rm } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join, resolve, relative, isAbsolute } from 'node:path';
import { randomUUID } from 'node:crypto';
import { rename } from 'node:fs/promises';
import type { EditorContext, EditorOpenResult } from '../shared/contracts.js';
import { resolveCli, type Runner } from './bots/bridge.js';
import { validateWorkspaceTarget } from './workspace.js';
import { issueKey } from './jira/client.js';
import type { WorkerHost } from './host.js';
export function editorContext(content: string | EditorContext, jiraUrl: string): EditorContext {
 const data=typeof content==='string'?JSON.parse(content):content;
 if (data?.schema!=='xiaomi-jira/v1' || data.jiraUrl!==jiraUrl) throw new Error('Invalid or foreign Jira view');
 return {schema:'xiaomi-jira/v1',issueKey:issueKey(data.issueKey),jiraUrl};
}
export async function writePointer(root: string, key: string, jiraUrl: string, signal?: AbortSignal): Promise<string> {
 signal?.throwIfAborted();
 issueKey(key); root=await realpath(root);
 for (const path of [join(root,'.orca'),join(root,'.orca','jira-views')]) {signal?.throwIfAborted();await mkdir(path,{recursive:true}); if ((await lstat(path)).isSymbolicLink()) throw new Error('Jira view directory must not be a symlink');}
 const file=join(root,'.orca','jira-views',key+'.xiaomi-jira');
 const temp=file+'.'+randomUUID()+'.tmp';
 signal?.throwIfAborted();
 try {
  await writeFile(temp,JSON.stringify({schema:'xiaomi-jira/v1',issueKey:key,jiraUrl},null,2)+'\n',{flag:'wx',signal});
  signal?.throwIfAborted();
  await rename(temp,file);
 } finally {await rm(temp,{force:true});}
 signal?.throwIfAborted();
 // git resolves linked-worktree .git files and the shared info/exclude correctly; skip when workspace is not a git repo.
 try {
  const {stdout}=await promisify(execFile)('git',['rev-parse','--git-path','info/exclude'],{cwd:root,encoding:'utf8',signal});
  signal?.throwIfAborted();
  const exclude=resolve(root,stdout.trim()); await mkdir(resolve(exclude,'..'),{recursive:true});
  let existing=''; try {existing=await readFile(exclude,'utf8');} catch(e) {if ((e as NodeJS.ErrnoException).code!=='ENOENT') throw e;}
  signal?.throwIfAborted();
  if (!existing.split(/\r?\n/).includes('/.orca/jira-views/')) await writeFile(exclude,(existing.endsWith('\n')||!existing?'':'\n')+'/.orca/jira-views/\n',{flag:'a'});
 } catch {
  // Non-git folder workspaces do not have .git/info/exclude; pointer file is still valid.
 }
 signal?.throwIfAborted();
 return file;
}
async function matchTarget(list: any,target: string,signal?: AbortSignal) {
 signal?.throwIfAborted();
 const local=list.workspaces.filter((w: any)=>!w.hostId || w.hostId==='local');
 let matches=local.filter((w: any)=>w.id===target);
 if (!matches.length && isAbsolute(target)) {
  const canonical=await realpath(target).catch((e: NodeJS.ErrnoException)=>{if(e.code==='ENOENT') return undefined;throw e;});
  if (canonical) {
   const paths=await Promise.all(local.map(async(w: any)=>({w,path:await realpath(w.path).catch(()=>undefined)})));
   matches=paths.filter(entry=>entry.path===canonical).map(entry=>entry.w);
  }
 }
 signal?.throwIfAborted();
 if (!matches.length) {
  if (list.truncated) throw new Error('Workspace list is truncated; cannot identify target');
  matches=local.filter((w: any)=>w.name===target);
 }
 if (matches.length>1) throw new Error('Workspace target is not unique');
 return matches[0];
}

async function resolveWorkspace(host: WorkerHost,target: string | undefined,run: Runner,signal?: AbortSignal) {
 signal?.throwIfAborted();
 if (target!==undefined) {
  validateWorkspaceTarget(target);
  let list=await host.host.call('workspace.list');
  let workspace=await matchTarget(list,target,signal);
  signal?.throwIfAborted();
  if (workspace) return workspace;
  if (!isAbsolute(target)) throw new Error('Workspace target not found; use an ID, unique name or absolute directory path');
  const resolved=resolve(target);
  signal?.throwIfAborted();
  await mkdir(resolved,{recursive:true});
  const canonical=await realpath(resolved);
  const cli=await resolveCli();
  signal?.throwIfAborted();
  const options={timeout:30000,maxBuffer:4*1024*1024,encoding:'utf8' as const,signal};
  const {stdout}=await run(cli,['repo','add','--path',canonical,'--kind','folder','--json'],options);
  signal?.throwIfAborted();
  let receipt; try {receipt=JSON.parse(stdout);} catch {throw new Error('Invalid Orca folder registration receipt');}
  if (receipt.ok!==true) throw new Error('Orca refused folder workspace registration');
  list=await host.host.call('workspace.list');
  workspace=await matchTarget(list,canonical,signal);
  if (!workspace) throw new Error('Registered folder workspace is not available');
  return workspace;
 }
 const context=await host.host.call('workspace.readContext');
 signal?.throwIfAborted();
 if (!context) throw new Error('No active workspace');
 const list=await host.host.call('workspace.list');
 signal?.throwIfAborted();
 const candidates=list.workspaces.filter((w: any)=>context.workspaceId ? w.id===context.workspaceId : w.name===context.displayName && w.branch===context.branch);
 const workspace=candidates.length===1?candidates[0]:undefined;
 if (!workspace?.path || (!context.workspaceId && list.truncated)) throw new Error('Cannot identify current workspace');
 return workspace;
}
export async function openEditor(host: WorkerHost,key: string,jiraUrl: string,target?: string,signal?: AbortSignal,run: Runner=promisify(execFile) as Runner): Promise<EditorOpenResult> {
 try {
 signal?.throwIfAborted();
 issueKey(key);
 const workspace=await resolveWorkspace(host,target,run,signal);
 signal?.throwIfAborted();
 if (workspace.hostId && workspace.hostId!=='local') throw new Error('Editor pointers require a local workspace');
 const root=await realpath(workspace.path);
 signal?.throwIfAborted();
 const path=await writePointer(root,key,jiraUrl,signal); const rel=relative(root,path);
 if (rel.startsWith('..')||isAbsolute(rel)) throw new Error('Invalid editor path');
 signal?.throwIfAborted();
 if (target!==undefined) {
  await host.host.call('workspace.open',{workspaceId:workspace.id});
  signal?.throwIfAborted();
 }
 await host.host.call('editor.open',{workspaceId:workspace.id,path:rel.replaceAll('\\','/')}); return {ok:true,workspacePath:root,workspaceId:workspace.id};
 } catch(e) {return {ok:false,error:signal?.aborted?'Editor opening cancelled':e instanceof Error?e.message:'Could not open Jira editor'};}
}
