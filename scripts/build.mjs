import {build} from 'esbuild'
import {build as renderer} from 'vite'
import {rmSync} from 'node:fs'
import {resolve} from 'node:path'

rmSync('dist',{recursive:true,force:true})
await build({
 entryPoints:{main:'src/main/index.ts',preload:'src/preload/index.ts',worker:'src/workers/index.ts'},
 platform:'node',target:'node24',bundle:true,packages:'external',format:'cjs',
 outdir:'dist',outExtension:{'.js':'.cjs'}
})
await renderer({root:'src/renderer',base:'./',build:{outDir:resolve('dist/renderer'),reportCompressedSize:false},logLevel:'warn'})
