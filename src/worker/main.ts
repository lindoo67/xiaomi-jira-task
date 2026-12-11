import { homedir } from 'node:os';
import { join } from 'node:path';
import type { JiraSettings, DownloadedAttachment, RpcMap, RpcMethod } from '../shared/contracts.js';
import type { WorkerHost, Disposable } from './host.js';
import { CredentialStore } from './credentials.js';
import { AuthTransport, type TransportSettings } from './jira/transport.js';
import { JiraClient, issueKey } from './jira/client.js';
import { downloadAttachment, privateDirectory, saveAs } from './attachments/download.js';
import { BotBridge } from './bots/bridge.js';
import { editorContext, openEditor } from './editor.js';
import { EditorPreferenceStore, listWorkspaces } from './workspace.js';
export const defaults: TransportSettings={jiraUrl:'',casUrl:'https://cas.mioffice.cn',authMode:'cas_and_pat',casAppId:'',casUsername:'',defaultJql:'assignee = currentUser() ORDER BY updated DESC',proxyUrl:'',attachmentAutoConfirmMb:20,insecureSkipTlsVerify:false};
let shutdown: (()=>Promise<void>)|undefined;
export async function activate(host: WorkerHost) {
 const root=await privateDirectory(join(homedir(),'.cache','orca','plugins','xiaomi-jira-task'));
 const attachmentRoot=await privateDirectory(join(root,'attachments')); await privateDirectory(join(root,'jobs'));
 const credentials=new CredentialStore(host); const bots=new BotBridge(host,join(root,'jobs')); await bots.init();
 const registrations: Disposable[]=[]; let client: JiraClient|undefined; let fingerprint='';
 const downloads=new Map<string,DownloadedAttachment>();
 const editorPreferences=new EditorPreferenceStore(host);
 const stored=await host.storage.get('downloads'); if (Array.isArray(stored)) for (const d of stored) downloads.set(d.id,d);
 async function settings(): Promise<TransportSettings> {const s={...defaults,...await host.settings.get() as Partial<TransportSettings>};if (!['cas_only','pat_only','cas_and_pat'].includes(s.authMode)) throw new Error('Invalid authentication mode');return s;}
 async function jira() {const s=await settings(),c=await credentials.read(),key=JSON.stringify([s,c]);if (!client||fingerprint!==key) {await client?.transport.close();client=new JiraClient(new AuthTransport(s,c));fingerprint=key;}return client;}
 const methods: {[K in RpcMethod]: (input: RpcMap[K]['input'],signal?: AbortSignal)=>Promise<RpcMap[K]['output']>}={
  'auth.getStatus':async()=>credentials.status(await settings()),
  'auth.saveCredentials':async input=>{await credentials.save(input);return credentials.status(await settings());},
  'auth.clearCredentials':async()=>{await credentials.clear();await client?.transport.close();client=undefined;return credentials.status(await settings());},
  'auth.testConnection':async(_,signal)=>({ok:true,user:await (await jira()).myself(signal)}),
  'jira.searchIssues':async(input,signal)=>(await jira()).search(input?.jql??(await settings()).defaultJql,input?.startAt,input?.maxResults,signal),
  'jira.getIssue':async(input,signal)=>(await jira()).issue(input.issueKey,signal),
  'jira.addComment':async(input,signal)=>(await jira()).comment(input.issueKey,input.body,signal),
  'workspace.listWorkspaces':async()=>listWorkspaces(host),
  'workspace.getEditorPreferences':async()=>editorPreferences.get(),
  'workspace.setEditorPreferences':async input=>editorPreferences.set(input),
  'jira.openInEditorTab':async(input,signal)=>openEditor(host,input.issueKey,(await settings()).jiraUrl,input.workspaceTarget??((await editorPreferences.get()).defaultEditorWorkspace||undefined),signal),
  'jira.getEditorContext':async input=>editorContext(input.content,(await settings()).jiraUrl),
  'attachment.download':async(input,signal)=>{
   const j=await jira(),issue=await j.issue(input.issueKey,signal),a=issue.fields.attachment?.find(a=>a.id===input.attachmentId);
   if (!a) throw new Error('Attachment not found on issue');
   if (a.size>(await settings()).attachmentAutoConfirmMb*1024**2&&!input.confirmed) throw new Error('ATTACHMENT_CONFIRM_REQUIRED');
   const d=await downloadAttachment({root:attachmentRoot,issueKey:issue.key,attachment:a,transport:j.transport,signal,progress:p=>host.panels.post('attachment:progress',p)});
   downloads.set(d.id,d);await host.storage.set('downloads',[...downloads.values()]);return d;
  },
  'attachment.saveAs':async input=>{const d=downloads.get(input.downloadId);if (!d) throw new Error('Download not found');return saveAs(d,input.destination);},
  'bots.list':async()=>bots.list(),
  'bots.analyzeIssue':async(input,signal)=>{
   const attachments=[...downloads.values()].filter(d=>d.issueKey===input.issueKey&&(!input.attachmentIds||input.attachmentIds.includes(d.attachmentId)||input.attachmentIds.includes(d.id)));
   return bots.analyze(await (await jira()).issue(input.issueKey,signal),input.botName,attachments,input.question,input.type);
  },
  'bots.getJob':async input=>bots.getJob(input.jobId),
  'bots.listJobs':async input=>bots.listJobs(input?.issueKey),
  'bots.openChat':async input=>bots.openChat(input.jobId),
 };
 for (const [name,handler] of Object.entries(methods)) registrations.push(host.panels.handle(name,async(input,context)=>{const res=await (handler as (i: unknown,s?: AbortSignal)=>Promise<unknown>)(input,context?.signal);return res===undefined?null:JSON.parse(JSON.stringify(res));}));
 shutdown=async()=>{registrations.forEach(d=>d.dispose());bots.dispose();await client?.transport.close();};
}
export default activate;
export async function deactivate() {await shutdown?.();shutdown=undefined;}
