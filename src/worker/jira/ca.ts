import * as tls from 'node:tls';
import { readFileSync } from 'node:fs';
/** Preserve Node roots and add OS/enterprise roots, including older Node workers. */
export function trustedCertificates(): string[] {
 const extended=tls as typeof tls & {getCACertificates?: (type: string)=>string[]};
 const certificates=[...tls.rootCertificates];
 if (extended.getCACertificates) certificates.push(...extended.getCACertificates('system'),...extended.getCACertificates('extra'));
 for (const path of ['/etc/ssl/certs/ca-certificates.crt','/etc/pki/tls/certs/ca-bundle.crt',process.env.NODE_EXTRA_CA_CERTS]) {
  if (!path) continue;try {certificates.push(readFileSync(path,'utf8'));}catch {/* Optional system locations vary by platform. */}
 }
 return [...new Set(certificates)];
}
