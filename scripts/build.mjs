import * as esbuild from 'esbuild'
import { cp, mkdir } from 'node:fs/promises'

const watch = process.argv.includes('--watch')
await mkdir('dist', { recursive: true })
await mkdir('dist/katex', { recursive: true })

const builds = [
  {
    entryPoints: ['src/extension.ts'],
    outfile: 'dist/extension.js',
    platform: 'node',
    format: 'cjs',
    external: ['vscode'],
  },
  {
    entryPoints: ['src/webview/main.ts'],
    outfile: 'dist/webview.js',
    platform: 'browser',
    format: 'iife',
    loader: { '.css': 'css', '.woff2': 'file', '.woff': 'file', '.ttf': 'file' },
  },
  {
    entryPoints: ['src/webview/browserGuest.ts'],
    outfile: 'dist/browserGuest.js',
    platform: 'browser',
    format: 'iife',
  },
  {
    entryPoints: ['src/sidebar/main.ts'],
    outfile: 'dist/sidebar.js',
    platform: 'browser',
    format: 'iife',
    loader: { '.css': 'css' },
  },
]

for (const options of builds) {
  const config = {
    ...options,
    bundle: true,
    sourcemap: watch,
    minify: !watch,
    target: 'es2022',
    logLevel: 'info',
  }
  if (watch) {
    const ctx = await esbuild.context(config)
    await ctx.watch()
  } else {
    await esbuild.build(config)
  }
}

await cp('node_modules/katex/dist/katex.min.css', 'dist/katex/katex.min.css')
await cp('node_modules/katex/dist/fonts', 'dist/katex/fonts', { recursive: true })
console.log('Copied KaTeX assets to dist/katex/')
