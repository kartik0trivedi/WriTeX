import { describe, expect, it } from 'vitest'
import { countLatexWords, parseLatexBuildErrors } from '../src/shared/buildErrors'

describe('Word-friendly helpers (word count & build error parser)', () => {
  it('counts prose words while excluding preamble, comments, and LaTeX markup', () => {
    const doc = [
      String.raw`\documentclass[12pt]{article}`,
      String.raw`\usepackage{amsmath}`,
      String.raw`\begin{document}`,
      String.raw`\section{Introduction}`,
      String.raw`% This comment should not be counted`,
      String.raw`Hello \textbf{world}, this is \textit{WriTeX} \cite{vaswani2017}!`,
      String.raw`\label{sec:intro}`,
      String.raw`\end{document}`,
    ].join('\n')

    // Words: Introduction, Hello, world, this, is, WriTeX => 6
    expect(countLatexWords(doc)).toBe(6)
  })

  it('parses -file-line-error and classic TeX build errors into friendly messages', () => {
    const fileLineLog = `./demo.tex:42: Undefined control sequence.\nl.42 \\badcommand\n`
    const errors1 = parseLatexBuildErrors(fileLineLog)
    expect(errors1).toHaveLength(1)
    expect(errors1[0]).toMatchObject({
      file: './demo.tex',
      line: 42,
    })
    expect(errors1[0].friendlyMessage).toContain('Unknown LaTeX command')

    const classicLog = `! Missing $ inserted.\n<inserted text>\n                $\nl.18 x_1 + y_1\n`
    const errors2 = parseLatexBuildErrors(classicLog)
    expect(errors2).toHaveLength(1)
    expect(errors2[0].line).toBe(18)
    expect(errors2[0].friendlyMessage).toContain('math mode')
  })
})
