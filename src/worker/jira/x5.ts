import { createCipheriv, createHash } from 'node:crypto';
// Match Python reference's ensure_ascii=True plus Gson HTML-safe characters.
export function gsonJson(value: unknown): string {
 return JSON.stringify(value).replace(/[<>&='\u007f-\uffff]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
}
export function encryptPassword(key: string, password: string): string {
 const bytes = Buffer.from(key); if (![16,24,32].includes(bytes.length)) throw new Error('CAS app key must contain 16, 24 or 32 bytes');
 const cipher = createCipheriv(`aes-${bytes.length * 8}-ecb`, bytes, null);
 return Buffer.concat([cipher.update(password, 'utf8'), cipher.final()]).toString('base64');
}
export function x5Sign(appId: string, key: string, body: unknown): string {
 return createHash('md5').update(appId + (typeof body === 'string' ? body : gsonJson(body)) + key).digest('hex').toUpperCase();
}
export function x5Data(appId: string, key: string, username: string, password: string, service: string): URLSearchParams {
 const body = {username, password: encryptPassword(key, password), service};
 return new URLSearchParams({data: Buffer.from(gsonJson({header: {appid: appId, sign: x5Sign(appId, key, body)}, body})).toString('base64')});
}
