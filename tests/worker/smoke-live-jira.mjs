// Intentionally not part of npm test. No credential values, URLs or server errors are logged.
import { readFile } from 'node:fs/promises';
import { AuthTransport, AuthTransportError } from '../../dist/worker/jira/transport.js';
import { JiraClient } from '../../dist/worker/jira/client.js';
if (!process.argv.includes('--live')) {console.log('Skipped: pass --live to allow reading local Jira credentials.');process.exit(0);}
const env={};
for (const line of (await readFile('/data/LinDoo/mcp-atlassian/.env.liuqi','utf8')).split(/\r?\n/)) {
 const match=line.match(/^\s*(?:export\s+)?([A-Z_]+)\s*=\s*(.*?)\s*$/);if (!match) continue;
 let value=match[2];if ((value.startsWith('"')&&value.endsWith('"'))||(value.startsWith("'")&&value.endsWith("'"))) value=value.slice(1,-1);env[match[1]]=value;
}
const settings={jiraUrl:env.JIRA_URL,casUrl:env.JIRA_CAS_URL||'https://cas.mioffice.cn',authMode:'cas_and_pat',casAppId:env.JIRA_CAS_APP_ID,casUsername:env.JIRA_CAS_USERNAME,defaultJql:'',proxyUrl:'',attachmentAutoConfirmMb:20,insecureSkipTlsVerify:env.JIRA_SSL_VERIFY?.toLowerCase()==='false'};
let transport;
try {
 transport=new AuthTransport(settings,{patToken:env.JIRA_PAT_TOKEN,casPassword:env.JIRA_CAS_PASSWORD,casAppKey:env.JIRA_CAS_APP_KEY},undefined,15000,(stage,status)=>console.log(`stage=${stage} http=${status}`));
 const client=new JiraClient(transport);await client.myself();console.log('stage=myself result=PASS');
 await client.search('assignee = currentUser() ORDER BY updated DESC',0,1);console.log('stage=jql result=PASS');
} catch(error) {
 console.log(`stage=${error instanceof AuthTransportError?error.stage:'request'} http=${error instanceof AuthTransportError?error.status??'none':'none'} result=FAIL`);process.exitCode=1;
} finally {await transport?.close();}
