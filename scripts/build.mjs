import { build } from 'esbuild'
import { build as renderer } from 'vite'
import { rmSync, mkdirSync, writeFileSync } from 'node:fs'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { resolve } from 'node:path'

rmSync('dist', { recursive: true, force: true })
mkdirSync('dist', { recursive: true })
const icon = createCanvas(512, 512)
icon.getContext('2d').drawImage(await loadImage('assets/brand/icon.svg'), 0, 0, 512, 512)
writeFileSync('dist/icon.png', icon.toBuffer('image/png'))
await build({
  entryPoints: { main: 'src/main/index.ts', preload: 'src/preload/index.ts', worker: 'src/workers/index.ts' },
  platform: 'node',
  target: 'node24',
  bundle: true,
  packages: 'external',
  format: 'cjs',
  outdir: 'dist',
  outExtension: { '.js': '.cjs' },
})
await renderer({
  root: 'src/renderer',
  base: './',
  build: { outDir: resolve('dist/renderer'), reportCompressedSize: false },
  logLevel: 'warn',
})
