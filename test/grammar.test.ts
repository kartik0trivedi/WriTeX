import { describe, expect, it } from 'vitest'
import { extractLatexMacros, extractTextMacros } from '../src/webview/latex/macroExtractor'
import { findEnvironments, findPreamble, latexParser } from '../src/webview/latex/parser'
import { extractOutline } from '../src/webview/ui/outlineSidebar'

function collectNodeNames(source: string): string[] {
  const tree = latexParser.parse(source)
  const names: string[] = []
  tree.cursor().iterate((ref) => {
    names.push(ref.name)
  })
  return names
}

describe('Clean-room MIT Lezer LaTeX parser', () => {
  it('parses nested braces and escaped dollar signs without false math', () => {
    const src = String.raw`Price is \$100 and \textbf{outer \emph{inner} text}.`
    const names = collectNodeNames(src)
    expect(names).toContain('EscapedChar')
    expect(names).toContain('CommandName')
    expect(names).toContain('BraceGroup')
    expect(names).not.toContain('InlineMathDollar')
  })

  it('parses inline and display math including half-open intervals and comments', () => {
    const src = [
      String.raw`Inline $x \in [0, 1)$ and \(a + b\).`,
      String.raw`$$`,
      String.raw`% comment inside math`,
      String.raw`\int_0^1 x^2 \, dx = \frac{1}{3}`,
      String.raw`$$`,
      String.raw`\[ E = mc^2 \]`,
    ].join('\n')

    const names = collectNodeNames(src)
    expect(names).toContain('InlineMathDollar')
    expect(names).toContain('InlineMathParen')
    expect(names).toContain('DisplayMathDollar')
    expect(names).toContain('DisplayMathBracket')
    expect(names).toContain('Comment')
    expect(names).not.toContain('⚠')
  })

  it('finds matched environments and preamble metadata', () => {
    const src = [
      String.raw`\documentclass[12pt]{article}`,
      String.raw`\usepackage{amsmath}`,
      String.raw`\usepackage{graphicx}`,
      String.raw`\newcommand{\R}{\mathbb{R}}`,
      String.raw`\DeclareMathOperator*{\argmin}{arg\,min}`,
      String.raw`\begin{document}`,
      String.raw`\begin{equation}`,
      String.raw`  x \in \R`,
      String.raw`\end{equation}`,
      String.raw`\end{document}`,
    ].join('\n')

    const preamble = findPreamble(src)
    expect(preamble).not.toBeNull()
    expect(preamble?.documentClass).toBe('article')
    expect(preamble?.packageCount).toBe(2)
    expect(preamble?.macroCount).toBe(2)

    const tree = latexParser.parse(src)
    const envs = findEnvironments(tree, src)
    expect(envs.map((e) => e.name)).toContain('equation')
    expect(envs.map((e) => e.name)).toContain('document')

    const { macros } = extractLatexMacros(src)
    expect(macros['\\R']).toBe('\\mathbb{R}')
    expect(macros['\\argmin']).toBe('\\operatorname*{arg\\,min}')
  })

  it('extracts document outline headings while skipping comments', () => {
    const src = [
      String.raw`\documentclass{article}`,
      String.raw`\begin{document}`,
      String.raw`\section{Introduction}`,
      String.raw`% \section{Commented Out}`,
      String.raw`\subsection{Background}`,
      String.raw`\subsubsection*{Details}`,
      String.raw`\end{document}`,
    ].join('\n')

    const outline = extractOutline(src)
    expect(outline.map((h) => [h.level, h.title])).toEqual([
      [1, 'Introduction'],
      [2, 'Background'],
      [3, 'Details'],
    ])
  })

  it('infers custom CV text macros (\\sectiontitle, \\entry) and includes custom headings in outline', () => {
    const cv = [
      String.raw`\documentclass[11pt,letterpaper]{article}`,
      String.raw`\newcommand{\sectiontitle}[1]{\section*{#1}\hrule\medskip}`,
      String.raw`\newcommand{\entry}[4]{`,
      String.raw`  \noindent\textbf{#1} \hfill #2 \\`,
      String.raw`  \textit{#3} \\[-1em]`,
      String.raw`  #4 \vspace{0.5em}`,
      String.raw`}`,
      String.raw`\begin{document}`,
      String.raw`\sectiontitle{Education}`,
      String.raw`\entry{Ph.D.}{2024}{University}{`,
      String.raw`  \begin{itemize}[leftmargin=*]`,
      String.raw`    \item Dissertation`,
      String.raw`  \end{itemize}`,
      String.raw`}`,
      String.raw`\sectiontitle{Publications}`,
      String.raw`\end{document}`,
    ].join('\n')

    const textMacros = extractTextMacros(cv)
    expect(textMacros.get('\\sectiontitle')).toMatchObject({
      argCount: 1,
      isHeading: true,
      hasRule: true,
      argRoles: ['heading1'],
    })
    expect(textMacros.get('\\entry')).toMatchObject({
      argCount: 4,
      isHeading: false,
      argRoles: ['bold', 'meta', 'italic', 'plain'],
    })

    const outline = extractOutline(cv)
    expect(outline.map((h) => h.title)).toEqual(['Education', 'Publications'])

    const tree = latexParser.parse(cv)
    const envs = findEnvironments(tree, cv)
    const itemize = envs.find((e) => e.name === 'itemize')
    expect(itemize).toBeDefined()
    // Should consume [leftmargin=*] as part of beginFrom..beginTo
    expect(cv.slice(itemize!.beginFrom, itemize!.beginTo)).toBe('\\begin{itemize}[leftmargin=*]')
  })
})
