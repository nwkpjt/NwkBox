import { build } from 'esbuild'
import { build as renderer } from 'vite'
import { cpSync, rmSync, mkdirSync, writeFileSync } from 'node:fs'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { resolve } from 'node:path'

rmSync('dist', { recursive: true, force: true })
mkdirSync('dist', { recursive: true })
cpSync('assets/tinyasr', 'dist/tinyasr', { recursive: true })
const icon = createCanvas(512, 512)
// Frame the supplied monochrome SVG in the app palette for the window and both installers.
const ctx = icon.getContext('2d')
ctx.drawImage(await loadImage('assets/brand/icon.svg'), 0, 0, 512, 512)
for (const [mode, color] of [
  ['difference', '#ffffff'],
  ['multiply', '#ff7921'],
  ['screen', '#191a1d'],
]) {
  ctx.globalCompositeOperation = mode
  ctx.fillStyle = color
  ctx.fillRect(0, 0, 512, 512)
}
ctx.globalCompositeOperation = 'destination-in'
ctx.beginPath()
ctx.roundRect(0, 0, 512, 512, 108)
ctx.fill()
writeFileSync('dist/icon.png', icon.toBuffer('image/png'))
await build({
  entryPoints: {
    main: 'src/main/index.ts',
    preload: 'src/preload/index.ts',
    worker: 'src/workers/index.ts',
    voice: 'src/workers/voice.ts',
  },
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
