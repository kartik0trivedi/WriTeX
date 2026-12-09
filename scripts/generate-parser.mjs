import { buildParserFile } from '@lezer/generator'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

const grammarPath = path.resolve('src/webview/latex/grammar.grammar')
const outDir = path.resolve('src/webview/latex/generated')

const grammar = await readFile(grammarPath, 'utf8')
const { parser, terms } = buildParserFile(grammar, {
  fileName: 'grammar.grammar',
  moduleStyle: 'es',
  warn(message) {
    console.warn(`[lezer-generator] ${message}`)
  },
})

await mkdir(outDir, { recursive: true })
await writeFile(path.join(outDir, 'parser.js'), parser, 'utf8')
await writeFile(path.join(outDir, 'parser.terms.js'), terms, 'utf8')
console.log('Generated Lezer LaTeX parser in src/webview/latex/generated/')
