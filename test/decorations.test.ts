import { EditorState } from '@codemirror/state'
import type { DecorationSet } from '@codemirror/view'
import { describe, expect, it } from 'vitest'
import { latex } from '../src/webview/latex/parser'
import {
  buildBlockDecorations,
  buildInlineDecorations,
  latexDocIndexField,
} from '../src/webview/latex/widgetDecorations'

function listDecoRanges(set: DecorationSet): Array<{ from: number; to: number }> {
  const out: Array<{ from: number; to: number }> = []
  const iter = set.iter()
  while (iter.value) {
    out.push({ from: iter.from, to: iter.to })
    iter.next()
  }
  return out
}

describe('Cursor-aware visual decorations', () => {
  it('keeps \\textbf syntax hidden while editing text and reveals only when cursor touches the wrapper', () => {
    const doc = String.raw`Hello \textbf{world} today.`
    const boldStart = doc.indexOf('\\textbf')

    const stateOutside = EditorState.create({
      doc,
      selection: { anchor: 0 },
      extensions: [latex()],
    })
    const decosOutside = listDecoRanges(
      buildInlineDecorations(stateOutside, [{ from: 0, to: doc.length }])
    )
    // Should include hide ranges for "\textbf{" and "}" plus bold mark on "world"
    expect(decosOutside.some((d) => d.from === boldStart && d.to === boldStart + 8)).toBe(true)

    const stateInsideText = EditorState.create({
      doc,
      selection: { anchor: boldStart + 10 },
      extensions: [latex()],
    })
    const decosInsideText = listDecoRanges(
      buildInlineDecorations(stateInsideText, [{ from: 0, to: doc.length }])
    )
    // Editing inside "world" keeps "\textbf{" hidden (no sideways layout jump)
    expect(decosInsideText.some((d) => d.from === boldStart && d.to === boldStart + 8)).toBe(true)

    const stateOnSyntax = EditorState.create({
      doc,
      selection: { anchor: boldStart + 3 },
      extensions: [latex()],
    })
    const decosOnSyntax = listDecoRanges(
      buildInlineDecorations(stateOnSyntax, [{ from: 0, to: doc.length }])
    )
    // Explicitly entering "\textbf{" reveals the raw syntax
    expect(decosOnSyntax.some((d) => d.from === boldStart && d.to === boldStart + 8)).toBe(false)
  })

  it('replaces inline math when cursor is outside and reveals when cursor enters', () => {
    const doc = 'Formula $E = mc^2$ end.'
    const mathStart = doc.indexOf('$')
    const mathEnd = doc.lastIndexOf('$') + 1

    const stateOutside = EditorState.create({
      doc,
      selection: { anchor: 0 },
      extensions: [latex()],
    })
    const decosOutside = listDecoRanges(
      buildInlineDecorations(stateOutside, [{ from: 0, to: doc.length }])
    )
    expect(decosOutside.some((d) => d.from === mathStart && d.to === mathEnd)).toBe(true)

    const stateInside = EditorState.create({
      doc,
      selection: { anchor: mathStart + 3 },
      extensions: [latex()],
    })
    const decosInside = listDecoRanges(
      buildInlineDecorations(stateInside, [{ from: 0, to: doc.length }])
    )
    expect(decosInside.some((d) => d.from === mathStart && d.to === mathEnd)).toBe(false)
  })

  it('collapses preamble when cursor is in body and expands when cursor is in preamble', () => {
    const doc = [
      String.raw`\documentclass{article}`,
      String.raw`\usepackage{amsmath}`,
      String.raw`\begin{document}`,
      String.raw`\section{Intro}`,
      String.raw`Body text.`,
      String.raw`\end{document}`,
    ].join('\n')

    const bodyPos = doc.indexOf('Body text.')
    const stateInBody = EditorState.create({
      doc,
      selection: { anchor: bodyPos },
      extensions: [latex()],
    })
    const blockInBody = listDecoRanges(buildBlockDecorations(stateInBody))
    const preambleEnd = doc.indexOf('\\begin{document}') + '\\begin{document}'.length
    expect(blockInBody.some((d) => d.from === 0 && d.to === preambleEnd)).toBe(true)

    const stateInPreamble = EditorState.create({
      doc,
      selection: { anchor: 5 },
      extensions: [latex()],
    })
    const blockInPreamble = listDecoRanges(buildBlockDecorations(stateInPreamble))
    expect(blockInPreamble.some((d) => d.from === 0 && d.to === preambleEnd)).toBe(false)
  })

  it('reuses cached LatexDocIndex on cursor movement and skips macro re-extraction on body edits', () => {
    const doc = [
      String.raw`\documentclass{article}`,
      String.raw`\newcommand{\R}{\mathbb{R}}`,
      String.raw`\begin{document}`,
      String.raw`Hello world.`,
      String.raw`\end{document}`,
    ].join('\n')

    const initialState = EditorState.create({
      doc,
      selection: { anchor: doc.indexOf('Hello') },
      extensions: [latex(), latexDocIndexField],
    })
    const initialIndex = initialState.field(latexDocIndexField)
    expect(initialIndex.revision).toBe(1)

    // Selection-only transaction must NOT rebuild index
    const movedState = initialState.update({
      selection: { anchor: doc.indexOf('world') },
    }).state
    expect(movedState.field(latexDocIndexField)).toBe(initialIndex)

    // Body edit rebuilds block index but keeps exact same macros object reference
    const editedBodyState = movedState.update({
      changes: { from: doc.indexOf('world'), to: doc.indexOf('world') + 5, insert: 'WriTeX' },
    }).state
    const bodyIndex = editedBodyState.field(latexDocIndexField)
    expect(bodyIndex.revision).toBe(2)
    expect(bodyIndex.macros).toBe(initialIndex.macros)
  })

  it('collapses \\footnote{...} into a numbered badge when cursor is outside and expands when cursor enters', () => {
    const doc = String.raw`Main claim\footnote{Supporting detail here.} continues.`
    const fnStart = doc.indexOf('\\footnote')
    const fnEnd = doc.indexOf('}') + 1

    const stateOutside = EditorState.create({
      doc,
      selection: { anchor: 0 },
      extensions: [latex(), latexDocIndexField],
    })
    const blockOutside = listDecoRanges(buildBlockDecorations(stateOutside))
    expect(blockOutside.some((d) => d.from === fnStart && d.to === fnEnd)).toBe(true)

    const stateInside = EditorState.create({
      doc,
      selection: { anchor: fnStart + 12 },
      extensions: [latex(), latexDocIndexField],
    })
    const blockInside = listDecoRanges(buildBlockDecorations(stateInside))
    expect(blockInside.some((d) => d.from === fnStart && d.to === fnEnd)).toBe(false)
  })

  it('keeps APA7 pre-document \\abstract{...} outside the collapsed preamble and boxes it', () => {
    const doc = [
      String.raw`\documentclass[man, 12pt]{apa7}`,
      String.raw`\title{APA Study}`,
      String.raw`\abstract{This is an APA abstract placed before begin document.}`,
      String.raw`\begin{document}`,
      String.raw`\maketitle`,
      String.raw`Body text.`,
      String.raw`\end{document}`,
    ].join('\n')

    const absStart = doc.indexOf('\\abstract{')
    const state = EditorState.create({
      doc,
      selection: { anchor: doc.indexOf('Body text.') },
      extensions: [latex(), latexDocIndexField],
    })
    const idx = state.field(latexDocIndexField)

    // Preamble must end BEFORE \abstract{ so the abstract is NOT swallowed
    expect(idx.preamble).not.toBeNull()
    expect(idx.preambleEnd).toBeLessThanOrEqual(absStart)
    expect(idx.blockItems.some((item) => item.kind === 'abstractCmd')).toBe(true)
  })

  it('collapses standalone \\begin{quote}/\\end{quote} tag lines including their newline so cursor stays inside quoted text', () => {
    const doc = [
      'Before quote.',
      String.raw`\begin{quote}`,
      '  Simplicity is prerequisite for reliability.',
      String.raw`\end{quote}`,
      'After quote.',
    ].join('\n')

    const quoteStart = doc.indexOf('  Simplicity')
    const stateInsideQuote = EditorState.create({
      doc,
      selection: { anchor: quoteStart },
      extensions: [latex(), latexDocIndexField],
    })

    const blockDecos = listDecoRanges(buildBlockDecorations(stateInsideQuote))
    const beginLineStart = doc.indexOf('\\begin{quote}')
    const endLineStart = doc.indexOf('\\end{quote}')
    const afterStart = doc.indexOf('After quote.')

    // Both tag lines (including their trailing newline) should be collapsed even when cursor sits right at start of quoted text
    expect(blockDecos.some((d) => d.from === beginLineStart && d.to === quoteStart)).toBe(true)
    expect(blockDecos.some((d) => d.from === endLineStart && d.to === afterStart)).toBe(true)
    // Line decoration (wx-quote-line) must anchor at beginLineStart (the merged visual line start) so the vertical bar renders
    expect(blockDecos.some((d) => d.from === beginLineStart && d.to === beginLineStart)).toBe(true)
  })

  it('collapses standalone \\end{abstract}, float tags, and hidden standalone layout lines including their newline', () => {
    const doc = [
      String.raw`\begin{abstract}`,
      'Abstract body line.',
      String.raw`\end{abstract}`,
      'Intro paragraph.',
      String.raw`\vspace{1em}`,
      'Next paragraph.',
      String.raw`\begin{figure}[ht]`,
      String.raw`\caption{A chart}`,
      String.raw`\end{figure}`,
      'Final line.',
    ].join('\n')

    const state = EditorState.create({
      doc,
      selection: { anchor: doc.indexOf('Intro paragraph.') },
      extensions: [latex(), latexDocIndexField],
    })
    const blockDecos = listDecoRanges(buildBlockDecorations(state))

    const endAbstractStart = doc.indexOf('\\end{abstract}')
    const introStart = doc.indexOf('Intro paragraph.')
    expect(blockDecos.some((d) => d.from === endAbstractStart && d.to === introStart)).toBe(true)

    const vspaceStart = doc.indexOf('\\vspace{1em}')
    const nextParaStart = doc.indexOf('Next paragraph.')
    expect(blockDecos.some((d) => d.from === vspaceStart && d.to === nextParaStart)).toBe(true)

    const beginFigStart = doc.indexOf('\\begin{figure}[ht]')
    const captionStart = doc.indexOf('\\caption{A chart}')
    expect(blockDecos.some((d) => d.from === beginFigStart && d.to === captionStart)).toBe(true)

    const endFigStart = doc.indexOf('\\end{figure}')
    const finalStart = doc.indexOf('Final line.')
    expect(blockDecos.some((d) => d.from === endFigStart && d.to === finalStart)).toBe(true)
  })
})
