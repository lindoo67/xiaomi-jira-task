import { mkdir, readFile, writeFile, lstat, realpath } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join, resolve, relative, isAbsolute } from 'node:path';
import { randomUUID } from 'node:crypto';
import { rename } from 'node:fs/promises';
import type { EditorContext } from '../shared/contracts.js';
import { issueKey } from './jira/client.js';
import type { WorkerHost } from './host.js';
export function editorContext(content: string | EditorContext, jiraUrl: string): EditorContext {
 const data=typeof content==='string'?JSON.parse(content):content;
 if (data?.schema!=='xiaomi-jira/v1' || data.jiraUrl!==jiraUrl) throw new Error('Invalid or foreign Jira view');
 return {schema:'xiaomi-jira/v1',issueKey:issueKey(data.issueKey),jiraUrl};
}
export async function writePointer(root: string, key: string, jiraUrl: string): Promise<string> {
 issueKey(key); root=await realpath(root);
 for (const path of [join(root,'.orca'),join(root,'.orca','jira-views')]) {await mkdir(path,{recursive:true}); if ((await lstat(path)).isSymbolicLink()) throw new Error('Jira view directory must not be a symlink');}
 const file=join(root,'.orca','jira-views',key+'.xiaomi-jira');
 const temp=file+'.'+randomUUID()+'.tmp'; await writeFile(temp,JSON.stringify({schema:'xiaomi-jira/v1',issueKey:key,jiraUrl},null,2)+'\n',{flag:'wx'}); await rename(temp,file);
 // git resolves linked-worktree .git files and the shared info/exclude correctly; skip when workspace is not a git repo.
 try {
  const {stdout}=await promisify(execFile)('git',['rev-parse','--git-path','info/exclude'],{cwd:root,encoding:'utf8'});
  const exclude=resolve(root,stdout.trim()); await mkdir(resolve(exclude,'..'),{recursive:true});
  let existing=''; try {existing=await readFile(exclude,'utf8');} catch(e) {if ((e as NodeJS.ErrnoException).code!=='ENOENT') throw e;}
  if (!existing.split(/\r?\n/).includes('/.orca/jira-views/')) await writeFile(exclude,(existing.endsWith('\n')||!existing?'':'\n')+'/.orca/jira-views/\n',{flag:'a'});
 } catch {
  // Non-git folder workspaces do not have .git/info/exclude; pointer file is still valid.
 }
 return file;
}
export async function openEditor(host: WorkerHost,key: string,jiraUrl: string) {
 const context=await host.host.call('workspace.readContext');
 if (!context) throw new Error('No active workspace');
 const list=await host.host.call('workspace.list');
 const candidates=list.workspaces.filter((w: any)=>context.workspaceId ? w.id===context.workspaceId : w.name===context.displayName && w.branch===context.branch);
 const workspace=candidates.length===1?candidates[0]:undefined;
 if (!workspace?.path || (!context.workspaceId && list.truncated)) throw new Error('Cannot identify current workspace');
 if (workspace.hostId && workspace.hostId!=='local') throw new Error('Editor pointers require a local workspace');
 const path=await writePointer(workspace.path,key,jiraUrl); const rel=relative(workspace.path,path);
 if (rel.startsWith('..')||isAbsolute(rel)) throw new Error('Invalid editor path');
 await host.host.call('editor.open',{workspaceId:workspace.id,path:rel.replaceAll('\\','/')}); return {path};
}
