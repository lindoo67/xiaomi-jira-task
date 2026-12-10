import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { copyFile, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
test('production worker bundles all third-party dependencies and imports outside node_modules',async()=>{
 const checkout=fileURLToPath(new URL('../../',import.meta.url));
 const execute=promisify(execFile);
 await execute(process.execPath,['tests/worker/build-worker.mjs'],{cwd:checkout});
 const directory=await mkdtemp(join(tmpdir(),'xiaomi-worker-bundle-'));
 try {
  await copyFile(join(checkout,'worker','main.mjs'),join(directory,'main.mjs'));
  assert.deepEqual(await readdir(directory),['main.mjs']);
  const {stdout}=await execute(process.execPath,['--input-type=module','-e',"const worker=await import('./main.mjs'); if (typeof worker.activate!=='function'||typeof worker.deactivate!=='function') process.exit(1); console.log('bundle-ok');"],{cwd:directory,env:{...process.env,NODE_PATH:''}});
  assert.equal(stdout.trim(),'bundle-ok');
 } finally {await rm(directory,{recursive:true,force:true});}
});
