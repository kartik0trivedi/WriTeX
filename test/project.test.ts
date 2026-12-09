import { describe, expect, it } from 'vitest'
import {
  bibKeys,
  extractBibResources,
  extractCiteKeys,
  extractIncludes,
  findMagicRoot,
  hasDocumentClass,
  includePath,
  keysFromCaywResult,
  usesBiblatex,
} from '../src/shared/project'

describe('project helpers', () => {
  it('finds the magic root comment', () => {
    expect(findMagicRoot('% !TEX root = ../main.tex\n\\section{A}')).toBe('../main.tex')
    expect(findMagicRoot('%!TeX root=thesis.tex')).toBe('thesis.tex')
    expect(findMagicRoot('\\section{A}')).toBeUndefined()
  })

  it('extracts includes, ignoring comments', () => {
    const doc = String.raw`\documentclass{article}
\begin{document}
\input{chapters/intro}
% \input{old}
\include{chapters/methods.tex}
\subimport{appendix/}{tables}
\end{document}`
    const refs = extractIncludes(doc)
    expect(refs.map(includePath)).toEqual(['chapters/intro.tex', 'chapters/methods.tex', 'appendix/tables.tex'])
    expect(refs[0].line).toBe(3)
    expect(doc.slice(refs[0].from, refs[0].to)).toBe('\\input{chapters/intro}')
    expect(hasDocumentClass(doc)).toBe(true)
    expect(hasDocumentClass('% \\documentclass{x}\ntext')).toBe(false)
  })

  it('finds bibliography resources and citation keys', () => {
    const doc = String.raw`\usepackage[style=apa]{biblatex}
\addbibresource{refs.bib}
\bibliography{a, more/b}
See \citep[p.~3]{smith2020, doe2019} and \textcite{lee2021}. \nocite{*}
\bibliographystyle{plain}`
    expect(extractBibResources(doc)).toEqual(['a.bib', 'more/b.bib', 'refs.bib'])
    expect(extractCiteKeys(doc).map((c) => c.key)).toEqual(['smith2020', 'doe2019', 'lee2021'])
    expect(usesBiblatex(doc)).toBe(true)
  })

  it('reads keys from .bib text and CAYW results', () => {
    const bib = '@article{smith2020,\n title={X}}\n@comment{ignored,}\n@Book{ doe2019 , title={Y}}'
    expect([...bibKeys(bib)]).toEqual(['smith2020', 'doe2019'])
    expect(keysFromCaywResult('\\cite{smith2020,doe2019}')).toEqual(['smith2020', 'doe2019'])
    expect(keysFromCaywResult('')).toEqual([])
  })
})
