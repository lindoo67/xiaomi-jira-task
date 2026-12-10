import { build } from 'esbuild';
import { isBuiltin } from 'node:module';
// Bundled CommonJS dependencies still require Node builtins. createRequire also
// works when the ESM worker is copied outside the development checkout.
const result = await build({
 entryPoints: ['src/worker/main.ts'], outfile: 'worker/main.mjs',
 bundle: true, platform: 'node', target: 'node22', format: 'esm',
 banner: {js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);"},
 metafile: true,
});
if (result.metafile.outputs['worker/main.mjs'].imports.some(i => !isBuiltin(i.path))) {
 throw new Error('Worker contains an external non-builtin import');
}
