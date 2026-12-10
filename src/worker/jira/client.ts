import type { JiraIssue, SearchResult, JiraComment } from '../../shared/contracts.js';
import { AuthTransport } from './transport.js';
export function issueKey(value: string): string {if (typeof value !== 'string' || !/^[A-Z][A-Z0-9_]*-\d+$/.test(value)) throw new Error('Invalid Jira issue key'); return value;}
export class JiraClient {
 constructor(readonly transport: AuthTransport) {}
 async json<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await this.transport.request(path,{method: body === undefined?'GET':'POST',headers:{accept:'application/json',...(body===undefined?{}:{'content-type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})},signal);
  if (!response.ok) {await response.body?.cancel(); throw new Error(`Jira request failed (HTTP ${response.status})`);}
  if (!(response.headers.get('content-type') || '').includes('json')) {await response.body?.cancel(); throw new Error('Jira returned a login page or non-JSON response');}
  return response.json() as Promise<T>;
 }
 myself(signal?: AbortSignal) {return this.json<{displayName?: string; name?: string}>('rest/api/2/myself',undefined,signal);}
 search(jql: string, startAt = 0, maxResults = 30, signal?: AbortSignal) {
  if (typeof jql !== 'string' || !Number.isInteger(startAt) || startAt<0 || !Number.isInteger(maxResults) || maxResults<1 || maxResults>100) throw new Error('Invalid search parameters');
  return this.json<SearchResult>('rest/api/2/search',{jql,startAt,maxResults,fields:['summary','description','status','assignee','updated','attachment','comment']},signal);
 }
 async issue(key: string, signal?: AbortSignal) {
  const path=`rest/api/2/issue/${issueKey(key)}`;
  const issue=await this.json<JiraIssue>(path,undefined,signal);
  const comments=issue.fields.comment as {comments: JiraComment[]; total?: number; startAt?: number} | undefined;
  if (comments && (comments.total??0)>comments.comments.length) {
   const all: JiraComment[]=[];let offset=0;
   while (offset<(comments.total??0)) {
    const page=await this.json<{comments: JiraComment[];total: number}>(`${path}/comment?startAt=${offset}&maxResults=100`,undefined,signal);
    if (!page.comments.length) break;all.push(...page.comments);offset+=page.comments.length;
    if (offset>=page.total) break;
   }
   issue.fields.comment={comments:all};
  }
  return issue;
 }
 comment(key: string, body: string, signal?: AbortSignal) {if (typeof body!=='string'||!body.trim()||body.length>32767) throw new Error('Invalid comment'); return this.json<JiraComment>(`rest/api/2/issue/${issueKey(key)}/comment`,{body},signal);}
}
