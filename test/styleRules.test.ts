import { EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import {
  analyzeStyOrCls,
  extractUsedPackages,
  inferHeuristicCommandRule,
  inferHeuristicEnvRule,
} from '../src/shared/styleRules'
import { findPreamble, latex } from '../src/webview/latex/parser'
import {
  buildBlockDecorations,
  buildInlineDecorations,
  latexDocIndexField,
} from '../src/webview/latex/widgetDecorations'

describe('Self-adapting JSON StyleRulePack & package introspection', () => {
  it('auto-synthesizes rules from a harvard.sty-like package definition', () => {
    const harvardSty = `
\\ProvidesPackage{harvard}
\\newcommand{\\citeasnoun}[1]{\\harvardcite{#1}}
\\NewDocumentCommand{\\possessivecite}{o m}{\\harvardcite{#2}}
\\newcommand{\\citationstyle}[1]{\\def\\harvard@style{#1}}
\\newenvironment{harvardlist}{}{}
`
    const pack = analyzeStyOrCls(harvardSty, 'harvard')
    expect(pack.commands['\\citeasnoun']?.role).toBe('cite')
    expect(pack.commands['\\possessivecite']?.role).toBe('cite')
    expect(pack.commands['\\citationstyle']?.role).toBe('hide')
  })

  it('infers universal heuristics for unseen citation/alignment commands', () => {
    expect(inferHeuristicCommandRule('\\citeyear')?.role).toBe('cite')
    expect(inferHeuristicCommandRule('\\vref')?.role).toBe('ref')
    expect(inferHeuristicCommandRule('\\flushbottom')?.role).toBe('hide')
    expect(inferHeuristicEnvRule('flushright')?.role).toBe('align-right')
    expect(inferHeuristicEnvRule('flushleft')?.role).toBe('align-left')
  })

  it('parses cover letter letterhead (\\chead), flushright/flushleft, em-dash, and signature cleanly', () => {
    const letter = [
      String.raw`\documentclass[12pt,letterpaper]{article}`,
      String.raw`\usepackage{fancyhdr}`,
      String.raw`\usepackage{fontawesome}`,
      String.raw`\chead{\LARGE\textbf{Kartik Trivedi}\\`,
      String.raw`\small\faEnvelope\ hello@kartiktrivedi.in \ $|$ \ \faPhone\ 617-816-0520}`,
      String.raw`\begin{document}`,
      String.raw`\begin{flushright}`,
      String.raw`\textbf{Kartik Trivedi, Ph.D.}\\`,
      String.raw`December 6, 2026`,
      String.raw`\end{flushright}`,
      String.raw`Focused on people---with a focus on inclusion.`,
      String.raw`\begin{flushleft}`,
      String.raw`\noindent Sincerely,\\[0.3em]`,
      String.raw`\noindent\includegraphics[width=.20\linewidth]{../Signature.png}\\[-0.25em]`,
      String.raw`\end{flushleft}`,
      String.raw`\end{document}`,
    ].join('\n')

    const used = extractUsedPackages(letter)
    expect(used.documentClass).toBe('article')
    expect(used.packages).toEqual(['fancyhdr', 'fontawesome'])

    const preamble = findPreamble(letter)
    expect(preamble?.letterheadLines).toEqual([
      'Kartik Trivedi',
      '✉ hello@kartiktrivedi.in | ☎ 617-816-0520',
    ])

    const state = EditorState.create({
      doc: letter,
      selection: { anchor: letter.indexOf('Focused') },
      extensions: [latex(), latexDocIndexField],
    })

    // Both block and inline decorations must build cleanly with zero exceptions
    const blockDecos = buildBlockDecorations(state)
    const inlineDecos = buildInlineDecorations(state, [{ from: 0, to: letter.length }])
    expect(blockDecos.size).toBeGreaterThan(0)
    expect(inlineDecos.size).toBeGreaterThan(0)
  })
})
