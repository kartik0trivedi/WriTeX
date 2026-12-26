import { EditorState } from '@codemirror/state'
import { type DecorationSet, EditorView } from '@codemirror/view'
import katex from 'katex'
import { describe, expect, it } from 'vitest'
import { extractTypstBibResources, extractTypstCiteKeys } from '../src/shared/typstIndex'
import { getWebviewDialect } from '../src/webview/dialect/registry'
import { latex } from '../src/webview/latex/parser'
import {
  buildInlineDecorations,
  computeGrammarGaps,
  latexDocIndexField,
} from '../src/webview/latex/widgetDecorations'
import { stripMathLabels } from '../src/webview/latex/widgets/mathWidget'

const stateOf = (doc: string, anchor = 0) =>
  EditorState.create({ doc, selection: { anchor }, extensions: [latex(), latexDocIndexField] })

function replacedAt(set: DecorationSet, pos: number): boolean {
  let hit = false
  set.between(pos, pos + 1, (from, to) => {
    if (from === pos && to === pos + 1) hit = true
  })
  return hit
}

describe('labels in equations', () => {
  it('leaves \\label out of the preview so KaTeX can draw the equation', () => {
    const tex = String.raw`\begin{equation}
y = \alpha + \beta x
\label{eq:model}
\end{equation}`
    const render = (t: string) => katex.renderToString(t, { displayMode: true, throwOnError: true })
    expect(() => render(tex)).toThrow()
    expect(() => render(stripMathLabels(tex))).not.toThrow()
    expect(stripMathLabels(tex)).toContain(String.raw`\beta x`)
    expect(stripMathLabels(String.raw`a \label{x} \\ b \label{y}`)).toBe(String.raw`a  \\ b `)
  })
})

describe('non-breaking spaces', () => {
  const tilde = (doc: string, anchor = 0) =>
    replacedAt(buildInlineDecorations(stateOf(doc, anchor), [{ from: 0, to: doc.length }]), doc.indexOf('~'))

  it('shows ~ as a space, and as ~ when the cursor is on it', () => {
    const doc = String.raw`See Table~\ref{tab:a} for more.`
    expect(tilde(doc)).toBe(true)
    expect(tilde(doc, doc.indexOf('~'))).toBe(false)
    expect(tilde(String.raw`Text \emph{see Table~2} here.`)).toBe(true)
  })

  it('keeps ~ where it is an ordinary character', () => {
    expect(tilde(String.raw`Text \url{https://a.org/~me} here.`)).toBe(false)
    expect(tilde(String.raw`Text \href{https://a.org/~me}{home} here.`)).toBe(false)
    expect(tilde('Text\n\\begin{verbatim}\ncd ~/x\n\\end{verbatim}\n')).toBe(false)
    expect(tilde(String.raw`Text \~n here.`)).toBe(false)
  })
})

describe('commands reported as not understood', () => {
  it('reports only commands the page really cannot show', () => {
    const doc = String.raw`\documentclass{article}
\begin{document}
\includegraphics[width=0.8\textwidth]{a.png}
\begin{tabular}{ll}
\toprule
A & \mystery{B} \\
\midrule
\hline
\bottomrule
\end{tabular}
\bibliography{refs}
\end{document}`
    expect(computeGrammarGaps(stateOf(doc)).map((g) => g.command)).toEqual(['\\mystery'])
  })

  it('shows \\bibliography as a divider', () => {
    const doc = 'Text.\n\n\\bibliography{refs}\n'
    const items = stateOf(doc).field(latexDocIndexField).blockItems
    const from = doc.indexOf('\\bib')
    expect(items).toContainEqual({ kind: 'divider', from, to: from + '\\bibliography{refs}'.length, label: 'References' })
  })
})

describe('Typst citations', () => {
  it('finds bibliography files', () => {
    expect(extractTypstBibResources('#bibliography("refs.bib")')).toEqual(['refs.bib'])
    expect(extractTypstBibResources('#bibliography(("a.bib", "b.yml"), style: "apa")')).toEqual(['a.bib', 'b.yml'])
    expect(extractTypstBibResources('// #bibliography("old.bib")')).toEqual([])
  })

  it('finds citations, not labels, imports, emails or code', () => {
    const doc = [
      '#import "@preview/zebra-mark:0.1.0": *',
      '= Intro <intro>',
      'As @hale2019 and #cite(<brandt2021>) show in @intro and @fig:plot.',
      'Mail me@example.org, or type `@raw`.',
      '// @old',
    ].join('\n')
    const cites = extractTypstCiteKeys(doc)
    expect(cites.map((c) => c.key)).toEqual(['hale2019', 'brandt2021'])
    expect(cites[0]).toMatchObject({ from: doc.indexOf('@hale'), line: 3 })
  })

  it('keeps the full stop after a citation outside its badge', () => {
    const typst = getWebviewDialect('typst')
    const doc = 'As shown by @hale2019. Next.'
    const state = EditorState.create({ doc, extensions: [typst.languageExtension(), typst.decorationsExtension()] })
    const badges: string[] = []
    for (const set of state.facet(EditorView.decorations)) {
      if (typeof set === 'function') continue
      set.between(0, doc.length, (from, to, deco) => {
        if (String(deco.spec.class ?? '').startsWith('wx-badge')) badges.push(doc.slice(from, to))
      })
    }
    expect(badges).toEqual(['hale2019'])
  })
})
