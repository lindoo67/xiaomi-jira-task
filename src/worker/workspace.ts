import type { EditorPreferences, WorkspaceInfo } from '../shared/contracts.js';
import type { WorkerHost } from './host.js';

export function validateWorkspaceTarget(target: unknown): asserts target is string {
 if (typeof target!=='string' || !target.trim() || /[\x00-\x1f\x7f-\x9f]/.test(target)) throw new Error('Invalid workspace target');
}

export class EditorPreferenceStore {
 private write: Promise<unknown>=Promise.resolve();
 constructor(private host: WorkerHost) {}
 async get(): Promise<EditorPreferences> {
  await this.write;
  return this.read();
 }
 private async read(): Promise<EditorPreferences> {
  const settings=await this.host.settings.get() as Partial<EditorPreferences> | undefined;
  const stored=await this.host.storage.get('editorPreferences') as Partial<EditorPreferences> | undefined;
  return {
   defaultEditorWorkspace:stored?.defaultEditorWorkspace??settings?.defaultEditorWorkspace??'',
   clickIssueOpensEditor:stored?.clickIssueOpensEditor??settings?.clickIssueOpensEditor??true,
  };
 }
 set(input: Partial<EditorPreferences>): Promise<EditorPreferences> {
  if (!input || typeof input!=='object') return Promise.reject(new Error('Invalid editor preferences'));
  if (input.defaultEditorWorkspace!==undefined && input.defaultEditorWorkspace!=='') {
   try {validateWorkspaceTarget(input.defaultEditorWorkspace);} catch(e) {return Promise.reject(e);}
  }
  if (input.clickIssueOpensEditor!==undefined && typeof input.clickIssueOpensEditor!=='boolean') return Promise.reject(new Error('Invalid clickIssueOpensEditor'));
  const patch={...input};
  const operation=this.write.then(async()=>{
   const stored=await this.host.storage.get('editorPreferences') as Partial<EditorPreferences> | undefined;
   const next: Partial<EditorPreferences>={...stored};
   if (patch.defaultEditorWorkspace!==undefined) next.defaultEditorWorkspace=patch.defaultEditorWorkspace;
   if (patch.clickIssueOpensEditor!==undefined) next.clickIssueOpensEditor=patch.clickIssueOpensEditor;
   await this.host.storage.set('editorPreferences',next);
   return this.read();
  });
  this.write=operation.catch(()=>{});
  return operation;
 }
}

export async function listWorkspaces(host: WorkerHost): Promise<{workspaces: WorkspaceInfo[]}> {
 const list=await host.host.call('workspace.list');
 const context=await host.host.call('workspace.readContext');
 const candidates=list.workspaces.filter((w: any)=>context && (context.workspaceId?w.id===context.workspaceId:w.name===context.displayName && w.branch===context.branch));
 const activeId=candidates.length===1 && (context?.workspaceId || !list.truncated)?candidates[0].id:undefined;
 return {workspaces:list.workspaces.filter((w: any)=>!w.hostId || w.hostId==='local').map((w: any)=>({id:w.id,name:w.name,path:w.path,isActive:w.id===activeId}))};
}
