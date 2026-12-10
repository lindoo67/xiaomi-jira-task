import { mkdir, open, link, unlink, copyFile, realpath, lstat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join, isAbsolute } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import type { AttachmentProgress, DownloadedAttachment, JiraAttachment } from '../../shared/contracts.js';
import type { AuthTransport } from '../jira/transport.js';
export function safeFilename(name: string): string {
 if (!name || name==='.' || name==='..' || /[\\/\x00-\x1f<>:"|?*]/.test(name) || /[. ]$/.test(name) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) throw new Error('Unsafe attachment filename');
 return name.slice(0,180);
}
export async function privateDirectory(root: string): Promise<string> {
 await mkdir(root,{recursive:true,mode:0o700}); if ((await lstat(root)).isSymbolicLink()) throw new Error('Private directory must not be a symlink');
 return realpath(root);
}
export async function downloadAttachment(options: {root: string; issueKey: string; attachment: JiraAttachment; transport: Pick<AuthTransport,'request'>; progress: (p: AttachmentProgress)=>void; signal?: AbortSignal}): Promise<DownloadedAttachment> {
 const {attachment:a}=options; const filename=safeFilename(a.filename); const id=randomUUID(); const root=await privateDirectory(options.root);
 const target=join(root,`${id}-${filename}`), part=target+'.part'; let bytes=0; const hash=createHash('sha256');
 let lastProgress=0;
 const report=(state: AttachmentProgress['state'])=>{const now=Date.now();if (state==='downloading' && now-lastProgress<250) return;lastProgress=now;options.progress({downloadId:id,issueKey:options.issueKey,attachmentId:a.id,bytes,total:a.size,state});};
 let file: Awaited<ReturnType<typeof open>> | undefined;
 try {
  const response=await options.transport.request(a.content,{},options.signal);
  if (!response.ok || !response.body) {await response.body?.cancel(); throw new Error('Attachment download failed');}
  if (/text\/html|application\/xhtml/i.test(response.headers.get('content-type')||'')) {await response.body.cancel(); throw new Error('Attachment returned login HTML');}
  file=await open(part,'wx',0o600); const reader=response.body.getReader(); let prefix=Buffer.alloc(0); let checked=false;
  try {
   while (true) {
    options.signal?.throwIfAborted(); const {done,value}=await reader.read(); if (done) break;
    const chunk=Buffer.from(value); bytes+=chunk.length;
    if (bytes>Math.max(a.size,0)+1024*1024 || bytes>2*1024**3) throw new Error('Attachment exceeds expected size');
    if (!checked) {
     prefix=Buffer.concat([prefix,chunk]);
     if (prefix.length<512) continue;
     if (/^\s*(?:<!doctype\s+html|<html|<head|<body|<form)/i.test(prefix.toString('utf8'))) throw new Error('Attachment returned login HTML');
     hash.update(prefix); await file.writeFile(prefix); prefix=Buffer.alloc(0); checked=true;
    } else {hash.update(chunk); await file.writeFile(chunk);}
    report('downloading');
   }
   if (prefix.length) {if (/^\s*(?:<!doctype\s+html|<html|<head|<body|<form)/i.test(prefix.toString('utf8'))) throw new Error('Attachment returned login HTML'); hash.update(prefix); await file.writeFile(prefix);}
  } finally {await reader.cancel().catch(()=>{});}
  if (Number.isFinite(a.size) && a.size>=0 && bytes!==a.size) throw new Error('Attachment size mismatch');
  await file.sync(); await file.close(); file=undefined;
  await link(part,target); await unlink(part); report('complete');
  return {id,attachmentId:a.id,issueKey:options.issueKey,path:target,filename,bytes,sha256:hash.digest('hex')};
 } catch(error) {await file?.close(); await unlink(part).catch(()=>{}); report('failed'); throw error;}
}
export async function saveAs(download: DownloadedAttachment, destination: string) {
 if (!isAbsolute(destination)) throw new Error('Choose an absolute destination path');
 await copyFile(download.path,destination,constants.COPYFILE_EXCL); return {path:destination};
}
