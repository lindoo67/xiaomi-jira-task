import { fetch, Agent, ProxyAgent, type Dispatcher, type RequestInit, type Response } from 'undici';
import { CookieJar } from 'tough-cookie';
import type { Credentials, JiraSettings } from '../../shared/contracts.js';
import { x5Data } from './x5.js';
import { trustedCertificates } from './ca.js';
export type Fetcher = (url: string, init: RequestInit) => Promise<Response>;
export type TransportSettings = JiraSettings & {insecureSkipTlsVerify?: boolean};
export type AuthStage = 'configuration' | 'jira_initial' | 'cas_payload' | 'cas_post' | 'cas_response' | 'cas_rejected' | 'cas_redirect' | 'jira_session' | 'jira_request' | 'network';
export class AuthTransportError extends Error {
 constructor(readonly stage: AuthStage, readonly status?: number) {super(`Authentication transport failed at ${stage}${status===undefined?'':` (HTTP ${status})`}`);}
}
function abortError(signal?: AbortSignal): Error {
 return signal?.reason instanceof Error && signal.reason.name==='AbortError'
  ? signal.reason : new DOMException('The operation was aborted','AbortError');
}
function preserveAbort(error: unknown, signal?: AbortSignal): void {
 if (signal?.aborted) throw abortError(signal);
 if (error instanceof Error && error.name==='AbortError') throw error;
}
interface Flight {controller: AbortController; promise: Promise<void>; waiters: number; settled: boolean}
export class SingleFlight {
 private pending?: Flight;
 run(fn: (signal: AbortSignal) => Promise<void>, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(abortError(signal));
  if (!this.pending) {
   const controller=new AbortController();
   const flight: Flight={controller,promise:undefined!,waiters:0,settled:false};
   this.pending=flight;
   flight.promise=Promise.resolve().then(()=>{controller.signal.throwIfAborted();return fn(controller.signal);}).finally(()=>{
    flight.settled=true;if (this.pending===flight) this.pending=undefined;
   });
  }
  const flight=this.pending;flight.waiters++;
  return new Promise<void>((resolve,reject)=>{
   let finished=false;
   const release=()=>{
    if (finished) return false;finished=true;signal?.removeEventListener('abort',cancel);flight.waiters--;
    if (!flight.waiters&&!flight.settled) {
     // Detach before aborting, so a new caller can start a fresh flight immediately.
     if (this.pending===flight) this.pending=undefined;
     flight.controller.abort();
    }
    return true;
   };
   const cancel=()=>{if (release()) reject(abortError(signal));};
   signal?.addEventListener('abort',cancel,{once:true});
   flight.promise.then(()=>{if (release()) resolve();},error=>{if (release()) reject(error);});
  });
 }
}
export class AuthTransport {
 readonly jar = new CookieJar();
 private flight = new SingleFlight();
 private dispatcher?: Dispatcher;
 private ready = false;
 private generation = 0;
 private jira: URL;
 private cas: URL;
 constructor(readonly settings: TransportSettings, private credentials: Credentials, private fetcher: Fetcher = fetch, private timeoutMs = 30000, private diagnostic?: (stage: AuthStage,status: number)=>void) {
  this.jira = new URL(settings.jiraUrl); this.cas = new URL(settings.casUrl.replace(/\/+$/,'')+'/');
  for (const url of [this.jira,this.cas]) if (!['http:','https:'].includes(url.protocol) || url.username || url.password) throw new Error('Invalid service URL');
  if (this.jira.origin === this.cas.origin) throw new Error('CAS and Jira must use separate origins');
  const ca=trustedCertificates();
  const tls={ca,rejectUnauthorized:settings.insecureSkipTlsVerify!==true};
  if (settings.proxyUrl) this.dispatcher = new ProxyAgent({uri:settings.proxyUrl,requestTls:tls,proxyTls:tls});
  else this.dispatcher = new Agent({connect:tls});
 }
 private async raw(url: URL, init: RequestInit = {}, signal?: AbortSignal): Promise<Response> {
  if (signal?.aborted) throw abortError(signal);
  if (!['http:','https:'].includes(url.protocol) || url.username || url.password) throw new Error('Unsafe redirect');
  const headers = new Headers(init.headers as HeadersInit);
  headers.delete('authorization'); headers.delete('cookie');
  if (url.origin === this.jira.origin && this.settings.authMode !== 'cas_only' && this.credentials.patToken) headers.set('authorization', `Bearer ${this.credentials.patToken}`);
  const cookie = await this.jar.getCookieString(url.href); if (cookie) headers.set('cookie', cookie);
  let response: Response;
  try {response = await this.fetcher(url.href, {...init, headers: Object.fromEntries(headers), redirect:'manual', dispatcher:this.dispatcher, signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(this.timeoutMs)]) : AbortSignal.timeout(this.timeoutMs)});}
  catch(error) {preserveAbort(error,signal); throw new AuthTransportError('network'); }
  for (const cookie of response.headers.getSetCookie()) await this.jar.setCookie(cookie,url.href,{ignoreError:true});
  return response;
 }
 private isLogin(url: URL): boolean {return url.origin===this.cas.origin && url.pathname===new URL('login',this.cas).pathname;}
 private async autoLogin(service: string, signal?: AbortSignal): Promise<URL> {
  const c=this.credentials, target=new URL(service);
  if (!['http:','https:'].includes(target.protocol)||target.username||target.password) throw new AuthTransportError('cas_redirect');
  let body: URLSearchParams;
  try {body=x5Data(this.settings.casAppId,c.casAppKey!,this.settings.casUsername,c.casPassword!,service);}catch {throw new AuthTransportError('cas_payload');}
  const response=await this.raw(new URL('v2/api/auto/login',this.cas),{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded','accept':'application/json'},body:body.toString()},signal);
  this.diagnostic?.('cas_post',response.status);
  if (!response.ok) {await response.body?.cancel();throw new AuthTransportError('cas_post',response.status);}
  let data: {status?: number; data?: {redirect_to?: string}};
  try {data=await response.json() as typeof data;}catch(error) {preserveAbort(error,signal);throw new AuthTransportError('cas_response',response.status);}
  if (data?.status!==0||!data.data?.redirect_to) throw new AuthTransportError('cas_rejected',response.status);
  return new URL(data.data.redirect_to,this.cas);
 }
 private async follow(start: URL, signal?: AbortSignal, allowMissingHome=false): Promise<void> {
  let url = start;
  for (let i=0;i<12;i++) {
   // Redirects may traverse corporate SSO hosts; cookies remain scoped and PAT is Jira-only.
   if (this.isLogin(url)) {const service=url.searchParams.get('service');if (!service) throw new AuthTransportError('cas_redirect');url=await this.autoLogin(service,signal);continue;}
   const response = await this.raw(url,{},signal);
   this.diagnostic?.('cas_redirect',response.status);
   const location = response.headers.get('location'); await response.body?.cancel();
   if (response.status < 300 || response.status >= 400 || !location) {
    if (!response.ok && !(allowMissingHome && response.status===404 && url.href===this.jira.href)) throw new AuthTransportError('cas_redirect',response.status);
    return;
   }
   url = new URL(location,url);
  }
  throw new Error('Too many login redirects');
 }
 private login(service: string, signal?: AbortSignal): Promise<void> {
  return this.flight.run(async sharedSignal => {
   // Every waiter owns its cancellation. Only the shared controller reaches I/O.
   const signal=sharedSignal;
   const c = this.credentials;
   if (!c.casPassword || !c.casAppKey || !this.settings.casAppId || !this.settings.casUsername) throw new Error('CAS credentials are incomplete');
   // Jira's CAS callback can differ from its public home URL. Discover it as the reference session does.
   if (!this.ready && service===this.jira.href) {
    const initial=await this.raw(this.jira,{},signal);
    this.diagnostic?.('jira_initial',initial.status);
    const location=initial.headers.get('location');await initial.body?.cancel();
    if (location) {const redirect=new URL(location,this.jira);if (this.isLogin(redirect)) service=redirect.searchParams.get('service')||service;}
   }
   await this.follow(await this.autoLogin(service,signal),signal);
   // CAS gateway cookies and Jira's own session cookie are established separately.
   await this.follow(this.jira,signal,true);
   signal.throwIfAborted();
   this.ready = true; this.generation++;
  },signal);
 }
 async request(path: string, init: RequestInit = {}, signal?: AbortSignal): Promise<Response> {
  const url = new URL(path, this.jira.href.endsWith('/') ? this.jira : this.jira.href+'/');
  if (url.origin !== this.jira.origin) throw new Error('Request must belong to Jira origin');
  if (this.settings.authMode !== 'pat_only' && !this.ready) await this.login(this.jira.href,signal);
  const generation = this.generation;
  let response = await this.raw(url,init,signal);
  if ([301,302,303,307,308].includes(response.status)) {
   const location = new URL(response.headers.get('location') || '',url);
   await response.body?.cancel();
   if (this.settings.authMode === 'pat_only' || !this.isLogin(location)) throw new Error('Unexpected Jira authentication redirect');
   if (this.generation === generation) await this.login(location.searchParams.get('service') || this.jira.href,signal);
   response = await this.raw(url,init,signal);
  }
  if (response.status>=300 && response.status<400) {await response.body?.cancel(); throw new Error('Jira authentication redirect persisted');}
  return response;
 }
 async close() {await this.dispatcher?.close();}
}
