import { CompletionContext } from '@codemirror/autocomplete'
import { EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { extractLabels, parseBibtex } from '../src/shared/latexIndex'
import {
  latexCompletionSource,
  setWorkspaceCompletions,
} from '../src/webview/latex/autocomplete'
import {
  collectAvailableLabels,
  formatRefSnippet,
  suggestLabelKey,
} from '../src/webview/ui/refPicker'

describe('BibTeX & label indexing + autocomplete', () => {
  it('parses BibTeX entries with nested braces, quotes, and bare years', () => {
    const bib = `
@comment{ignore me}
@article{einstein1905,
  author = {Albert Einstein},
  title = {{On the Electrodynamics of Moving Bodies}},
  year = 1905,
}
@inproceedings{vaswani2017,
  author = "Ashish Vaswani and Noam Shazeer",
  title = "Attention Is All You Need",
  year = {2017}
}
`
    const entries = parseBibtex(bib, 'refs.bib')
    expect(entries).toHaveLength(2)
    expect(entries[0]).toMatchObject({
      key: 'einstein1905',
      entryType: 'article',
      author: 'Albert Einstein',
      title: 'On the Electrodynamics of Moving Bodies',
      year: '1905',
      file: 'refs.bib',
    })
    expect(entries[1]).toMatchObject({
      key: 'vaswani2017',
      entryType: 'inproceedings',
      year: '2017',
    })
  })

  it('extracts labels with section/environment context and skips comments', () => {
    const tex = [
      String.raw`\section{Introduction}`,
      String.raw`\label{sec:intro}`,
      String.raw`% \label{sec:commented}`,
      String.raw`\begin{equation}`,
      String.raw`  E = mc^2 \label{eq:energy}`,
      String.raw`\end{equation}`,
    ].join('\n')

    const labels = extractLabels(tex, 'main.tex')
    expect(labels).toHaveLength(2)
    expect(labels[0]).toMatchObject({
      key: 'sec:intro',
      line: 2,
      context: 'Introduction',
    })
    expect(labels[1]).toMatchObject({
      key: 'eq:energy',
      line: 5,
      context: 'equation',
    })
  })

  it('suggests citations inside \\cite{...} (including multi-key) and labels inside \\eqref{...}', () => {
    setWorkspaceCompletions(
      [
        {
          key: 'vaswani2017',
          entryType: 'inproceedings',
          author: 'Vaswani',
          year: '2017',
          title: 'Attention Is All You Need',
          file: 'refs.bib',
        },
      ],
      [
        {
          key: 'eq:energy',
          file: 'main.tex',
          line: 5,
          context: 'equation',
        },
      ]
    )

    const citeDoc = String.raw`See \cite{einstein1905, vas`
    const citeState = EditorState.create({ doc: citeDoc })
    const citeRes = latexCompletionSource(new CompletionContext(citeState, citeDoc.length, false))
    expect(citeRes).not.toBeNull()
    expect(citeRes?.from).toBe(citeDoc.length - 3)
    expect(citeRes?.options.map((o) => o.label)).toContain('vaswani2017')

    const refDoc = String.raw`From \eqref{eq:`
    const refState = EditorState.create({ doc: refDoc })
    const refRes = latexCompletionSource(new CompletionContext(refState, refDoc.length, false))
    expect(refRes).not.toBeNull()
    expect(refRes?.from).toBe(refDoc.length - 3)
    expect(refRes?.options.map((o) => o.label)).toContain('eq:energy')
  })

  it('collects live labels, formats \\eqref vs \\ref, and suggests contextual label keys', () => {
    const tex = [
      String.raw`\section{Methods Overview}`,
      String.raw`\label{sec:methods}`,
      String.raw`\begin{equation}`,
      String.raw`  y = mx + b \label{eq:line}`,
      String.raw`\end{equation}`,
      String.raw`\begin{table}`,
      String.raw`  \caption{Summary Results}`,
      String.raw`\end{table}`,
    ].join('\n')

    const labels = collectAvailableLabels(tex, [])
    expect(labels.map((l) => l.key)).toEqual(['sec:methods', 'eq:line'])
    expect(formatRefSnippet(labels[0])).toBe('\\ref{sec:methods}')
    expect(formatRefSnippet(labels[1])).toBe('\\eqref{eq:line}')

    const secPos = tex.indexOf('Methods Overview')
    expect(suggestLabelKey(tex, secPos, secPos)).toBe('sec:methods-overview')

    const capPos = tex.indexOf('Summary Results')
    expect(suggestLabelKey(tex, capPos, capPos)).toBe('tab:summary-results')
  })
})
