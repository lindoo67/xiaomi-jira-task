import type { Credentials, AuthStatus, JiraSettings } from '../shared/contracts.js';
import type { WorkerHost } from './host.js';
export class CredentialStore {
 private memory: Credentials = {};
 private keys = ['patToken','casPassword','casAppKey'] as const;
 constructor(private host: WorkerHost) {}
 async protected(): Promise<boolean> {try {return (await this.host.host.call('secrets.protection')).status==='os-keyring';} catch {return false;}}
 async read(): Promise<Credentials> {
  if (await this.protected()) for (const key of this.keys) {const value = await this.host.secrets.get(key); if (value && this.memory[key]===undefined) this.memory[key]=value;}
  return {...this.memory};
 }
 async save(input: Credentials) {
  for (const key of Object.keys(input)) if (!this.keys.includes(key as any) || typeof input[key as keyof Credentials] !== 'string') throw new Error('Invalid credential field');
  const encrypted = await this.protected();
  for (const key of this.keys) if (input[key]!==undefined) {this.memory[key]=input[key]; if (encrypted) await this.host.secrets.set(key,input[key]!);}
 }
 async clear() {this.memory={}; await Promise.all(this.keys.map(k=>this.host.secrets.delete(k)));}
 async status(settings: JiraSettings): Promise<AuthStatus> {
  const c=await this.read(); const cas=!!(c.casAppKey&&c.casPassword&&settings.casUsername&&settings.casAppId);
  return {configured: settings.authMode==='pat_only'?!!c.patToken:settings.authMode==='cas_only'?cas:cas&&!!c.patToken,hasPatToken:!!c.patToken,hasCasPassword:!!c.casPassword,hasCasAppKey:!!c.casAppKey,persistence:await this.protected()?'encrypted':'memory',authMode:settings.authMode};
 }
}
