import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
test('npm delivery includes the standalone worker and every UI resource tree without development files',async()=>{
 const checkout=fileURLToPath(new URL('../../',import.meta.url));
 const npmCli=process.env.npm_execpath;
 const {stdout}=await promisify(execFile)(npmCli?process.execPath:'npm',[...(npmCli?[npmCli]:[]),'pack','--dry-run','--ignore-scripts','--json'],{cwd:checkout,maxBuffer:2*1024*1024});
 const [pack]=JSON.parse(stdout),files=pack.files.map(f=>f.path);
 assert.ok(files.includes('orca-plugin.json'));assert.ok(files.includes('worker/main.mjs'));
 for(const prefix of ['panel/','editor/','src/ui/','assets/']) assert.ok(files.some(p=>p.startsWith(prefix)),`Missing delivery tree ${prefix}`);
 assert.ok(files.every(p=>!/(^|\/)node_modules\//.test(p)&&!/(^|\/)\.env/.test(p)&&!p.startsWith('tests/')&&!p.startsWith('dist/')));
});
