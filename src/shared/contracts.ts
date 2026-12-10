/** Stable panel/custom-editor RPC contract. Secrets never occur in status or events. */
export type AuthMode = 'cas_and_pat' | 'cas_only' | 'pat_only';
export interface JiraSettings { jiraUrl: string; casUrl: string; authMode: AuthMode; casAppId: string; casUsername: string; defaultJql: string; proxyUrl: string; attachmentAutoConfirmMb: number }
export interface Credentials { patToken?: string; casPassword?: string; casAppKey?: string }
export interface AuthStatus { configured: boolean; hasPatToken: boolean; hasCasPassword: boolean; hasCasAppKey: boolean; persistence: 'encrypted' | 'memory'; authMode: AuthMode }
export interface JiraAttachment { id: string; filename: string; size: number; mimeType?: string; content: string }
export interface JiraComment { id?: string; body: string; author?: {displayName?: string}; created?: string }
export interface JiraIssue { id: string; key: string; fields: {summary: string; description?: string | null; status?: {name: string}; attachment?: JiraAttachment[]; comment?: {comments: JiraComment[]}; [key: string]: unknown} }
export interface SearchResult { issues: JiraIssue[]; startAt: number; maxResults: number; total: number }
export interface DownloadedAttachment { id: string; attachmentId: string; issueKey: string; path: string; filename: string; bytes: number; sha256: string }
export interface AttachmentProgress { downloadId: string; issueKey: string; attachmentId: string; bytes: number; total?: number; state: 'downloading' | 'complete' | 'failed' }
export interface BotInfo { name: string; [key: string]: unknown }
export interface BotAnalysisJob { id: string; issueKey: string; botName: string; state: 'sending' | 'running' | 'completed' | 'failed' | 'unknown'; createdAt: string; updatedAt: string; messageId?: string; chatId?: string; result?: string; error?: string }
export interface EditorContext { schema: 'xiaomi-jira/v1'; issueKey: string; jiraUrl: string }
export interface EditorPreferences { defaultEditorWorkspace: string; clickIssueOpensEditor: boolean }
export interface EditorOpenResult { ok: boolean; workspacePath?: string; workspaceId?: string; error?: string }
export interface WorkspaceInfo { id: string; name: string; path: string; isActive: boolean }
export interface RpcMap {
 'auth.getStatus': {input: undefined; output: AuthStatus};
 'auth.saveCredentials': {input: Credentials; output: AuthStatus};
 'auth.testConnection': {input: undefined; output: {ok: true; user: {displayName?: string; name?: string}}};
 'auth.clearCredentials': {input: undefined; output: AuthStatus};
 'jira.searchIssues': {input: {jql?: string; startAt?: number; maxResults?: number}; output: SearchResult};
 'jira.getIssue': {input: {issueKey: string}; output: JiraIssue};
 'jira.addComment': {input: {issueKey: string; body: string}; output: JiraComment};
 'workspace.listWorkspaces': {input: undefined; output: {workspaces: WorkspaceInfo[]}};
 'workspace.getEditorPreferences': {input: undefined; output: EditorPreferences};
 'workspace.setEditorPreferences': {input: Partial<EditorPreferences>; output: EditorPreferences};
 'jira.openInEditorTab': {input: {issueKey: string; workspaceTarget?: string}; output: EditorOpenResult};
 'jira.getEditorContext': {input: {content: string | EditorContext}; output: EditorContext};
 'attachment.download': {input: {issueKey: string; attachmentId: string; confirmed?: boolean}; output: DownloadedAttachment};
 'attachment.saveAs': {input: {downloadId: string; destination: string}; output: {path: string}};
 'bots.list': {input: undefined; output: BotInfo[]};
 'bots.analyzeIssue': {input: {issueKey: string; botName: string; question?: string; type?: 'question' | 'handoff'; attachmentIds?: string[]}; output: BotAnalysisJob};
 'bots.getJob': {input: {jobId: string}; output: BotAnalysisJob};
 'bots.listJobs': {input: {issueKey?: string} | undefined; output: BotAnalysisJob[]};
 'bots.openChat': {input: {jobId: string}; output: {ok: true}};
}
export type RpcMethod = keyof RpcMap;
export interface EventMap { 'attachment:progress': AttachmentProgress; 'bot:jobUpdated': BotAnalysisJob }
