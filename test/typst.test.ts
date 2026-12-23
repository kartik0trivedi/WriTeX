import { EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { detectDialectFromPath, getSharedDialect } from '../src/shared/dialect'
import { extractTypstIncludes, extractTypstLabels, scanTypstSafety } from '../src/shared/typstIndex'
import { getWebviewDialect } from '../src/webview/dialect/registry'
import { typstMathToLatex } from '../src/webview/typst/mathTranslator'

describe('Typst shared dialect & indexing', () => {
  it('detects dialect from file path and resolves registered adapters', () => {
    expect(detectDialectFromPath('paper.typ')).toBe('typst')
    expect(detectDialectFromPath('sections/intro.TYP')).toBe('typst')
    expect(detectDialectFromPath('paper.tex')).toBe('latex')

    const typ = getSharedDialect('typst')
    expect(typ.id).toBe('typst')
    expect(typ.formatCitation(['smith2024', 'azad2025'])).toBe('@smith2024 @azad2025')
    expect(typ.formatImageSnippet('fig/plot.png')).toBe('#image("fig/plot.png", width: 80%)')
  })

  it('extracts <label> anchors with heading context and skips comments/code fences', () => {
    const src = [
      '= Introduction <sec:intro>',
      '// <ignored-comment>',
      'Some text with a formula.',
      '```typst',
      '<ignored-in-fence>',
      '```',
      '== Methods',
      'See @sec:intro and <eq:loss>.',
      '#include "sections/results.typ"',
    ].join('\n')

    const labels = extractTypstLabels(src, 'main.typ')
    expect(labels.map((l) => ({ key: l.key, context: l.context }))).toEqual([
      { key: 'sec:intro', context: 'Introduction' },
      { key: 'eq:loss', context: 'Methods' },
    ])
    expect(extractTypstIncludes(src)).toEqual(['sections/results.typ'])
  })

  it('blocks path traversal in Typst file reads while allowing Universe imports and local assets', () => {
    const safe = [
      '#import "@preview/zebra-mark:0.1.0": *',
      '#image("figures/chart.png")',
      '#include "sections/intro.typ"',
    ].join('\n')
    expect(scanTypstSafety(safe)).toEqual([])

    const bad = [
      '#read("../../etc/passwd")',
      '#image("/tmp/leak.png")',
    ].join('\n')
    const issues = scanTypstSafety(bad)
    expect(issues).toHaveLength(2)
    expect(issues.every((i) => i.severity === 'block')).toBe(true)
  })
})

describe('Typst math translator (Typst -> KaTeX LaTeX)', () => {
  it('translates common academic Typst math expressions cleanly', () => {
    expect(typstMathToLatex('sum_(i=1)^n alpha_i / n')).toBe('\\sum_{i=1}^n \\frac{\\alpha_i}{n}')
    expect(typstMathToLatex('sqrt(x^2 + y^2) <= infinity')).toBe('\\sqrt{x^2 + y^2}  \\le  \\infty')
    expect(typstMathToLatex('(a + b)/(c + d) => x != 0')).toBe('\\frac{a + b}{c + d}  \\Rightarrow  x  \\ne  0')
    expect(typstMathToLatex('bb(R)^n "for all" x in A')).toBe('\\mathbb{R}^n \\text{for all} x \\in A')
  })
})

describe('Typst CodeMirror 6 dialect & visual decorations', () => {
  it('mounts codemirror-typst and builds visual decorations without errors', () => {
    const adapter = getWebviewDialect('typst')
    expect(adapter.id).toBe('typst')

    const doc = [
      '= Title <sec:title>',
      '',
      'Here is *bold*, _italic_, `code`, #underline[underlined], and #smallcaps[Small].',
      '- Bullet one',
      'Inline math $alpha + beta$ and ref @sec:title with #footnote[A note].',
      '#link("https://typst.app")[Typst Site]',
      '',
      '$ sum_(i=1)^n x_i / n $',
    ].join('\n')

    const state = EditorState.create({
      doc,
      selection: { anchor: 0 },
      extensions: [adapter.languageExtension(), adapter.decorationsExtension()],
    })
    expect(state.doc.toString()).toBe(doc)
  })
})
