import { EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import {
  computeBlockStyleChange,
  computeClearFormatting,
  computeWrapToggle,
  detectBlockStyle,
  detectListEnvironment,
  isFormatActive,
} from '../src/webview/ui/floatingToolbar'

function applyToggle(state: EditorState, prefix: string, suffix: string): EditorState {
  const { changes, selection } = computeWrapToggle(state, prefix, suffix)
  return state.update({ changes, selection }).state
}

describe('Reactive formatting toggles', () => {
  it('toggles bold on and off cleanly without nesting duplicates', () => {
    const doc = 'Simplicity — Edsger W. Dijkstra'
    const start = doc.indexOf('Edsger')
    const end = doc.length

    let state = EditorState.create({ doc, selection: { anchor: start, head: end } })
    expect(isFormatActive(state, '\\textbf{', '}')).toBe(false)

    // First click: wraps
    state = applyToggle(state, '\\textbf{', '}')
    expect(state.doc.toString()).toBe('Simplicity — \\textbf{Edsger W. Dijkstra}')
    expect(state.sliceDoc(state.selection.main.from, state.selection.main.to)).toBe('Edsger W. Dijkstra')
    expect(isFormatActive(state, '\\textbf{', '}')).toBe(true)

    // Second click: unwraps instead of nesting \textbf{\textbf{...}}
    state = applyToggle(state, '\\textbf{', '}')
    expect(state.doc.toString()).toBe('Simplicity — Edsger W. Dijkstra')
    expect(state.sliceDoc(state.selection.main.from, state.selection.main.to)).toBe('Edsger W. Dijkstra')
    expect(isFormatActive(state, '\\textbf{', '}')).toBe(false)
  })

  it('toggles nested bold + italic independently in any order', () => {
    const doc = 'Edsger W. Dijkstra'
    let state = EditorState.create({ doc, selection: { anchor: 0, head: doc.length } })

    state = applyToggle(state, '\\textbf{', '}')
    state = applyToggle(state, '\\textit{', '}')
    expect(state.doc.toString()).toBe('\\textbf{\\textit{Edsger W. Dijkstra}}')
    expect(isFormatActive(state, '\\textbf{', '}')).toBe(true)
    expect(isFormatActive(state, '\\textit{', '}')).toBe(true)

    // Toggle outer bold off while keeping inner italic
    state = applyToggle(state, '\\textbf{', '}')
    expect(state.doc.toString()).toBe('\\textit{Edsger W. Dijkstra}')
    expect(isFormatActive(state, '\\textbf{', '}')).toBe(false)
    expect(isFormatActive(state, '\\textit{', '}')).toBe(true)

    // Toggle italic off
    state = applyToggle(state, '\\textit{', '}')
    expect(state.doc.toString()).toBe('Edsger W. Dijkstra')
    expect(isFormatActive(state, '\\textit{', '}')).toBe(false)
  })

  it('splits a formatted run when toggling off a partial selection', () => {
    const doc = '\\textbf{Hello world today}'
    const start = doc.indexOf('world')
    const state = EditorState.create({
      doc,
      selection: { anchor: start, head: start + 'world'.length },
    })

    const next = applyToggle(state, '\\textbf{', '}')
    expect(next.doc.toString()).toBe('\\textbf{Hello }world\\textbf{ today}')
    expect(next.sliceDoc(next.selection.main.from, next.selection.main.to)).toBe('world')
  })

  it('trims trailing newline so inline formatting never breaks \\end{quote}', () => {
    const doc = [
      '\\begin{quote}',
      '  Simplicity — Edsger W. Dijkstra',
      '\\end{quote}',
    ].join('\n')
    const start = doc.indexOf('Edsger')
    // Selection includes the trailing newline before \end{quote}
    const end = doc.indexOf('\\end{quote}')

    const state = EditorState.create({ doc, selection: { anchor: start, head: end } })
    const next = applyToggle(state, '\\textbf{', '}')
    expect(next.doc.toString()).toBe(
      ['\\begin{quote}', '  Simplicity — \\textbf{Edsger W. Dijkstra}', '\\end{quote}'].join('\n')
    )
  })

  it('recognizes \\emph as italic and toggles inline math $...$', () => {
    const doc = '\\emph{italic} and $x + 1$'
    const emphPos = doc.indexOf('italic')
    const emphState = EditorState.create({
      doc,
      selection: { anchor: emphPos, head: emphPos + 'italic'.length },
    })
    expect(isFormatActive(emphState, '\\textit{', '}')).toBe(true)
    const unwrappedEmph = applyToggle(emphState, '\\textit{', '}')
    expect(unwrappedEmph.doc.toString()).toBe('italic and $x + 1$')

    const mathPos = doc.indexOf('x + 1')
    const mathState = EditorState.create({
      doc,
      selection: { anchor: mathPos, head: mathPos + 'x + 1'.length },
    })
    expect(isFormatActive(mathState, '$', '$')).toBe(true)
    const unwrappedMath = applyToggle(mathState, '$', '$')
    expect(unwrappedMath.doc.toString()).toBe('\\emph{italic} and x + 1')
  })

  it('detects and switches block styles (Body, H1, H2, Quote)', () => {
    let state = EditorState.create({
      doc: 'Introduction',
      selection: { anchor: 0, head: 'Introduction'.length },
    })
    expect(detectBlockStyle(state)).toBe('body')

    const toH1 = computeBlockStyleChange(state, 'section')
    expect(toH1).not.toBeNull()
    state = state.update(toH1!).state
    expect(state.doc.toString()).toBe('\\section{Introduction}')
    expect(detectBlockStyle(state)).toBe('section')

    const toH2 = computeBlockStyleChange(state, 'subsection')
    state = state.update(toH2!).state
    expect(state.doc.toString()).toBe('\\subsection{Introduction}')
    expect(detectBlockStyle(state)).toBe('subsection')

    const toBody = computeBlockStyleChange(state, 'body')
    state = state.update(toBody!).state
    expect(state.doc.toString()).toBe('Introduction')
    expect(detectBlockStyle(state)).toBe('body')

    const toQuote = computeBlockStyleChange(state, 'quote')
    state = state.update(toQuote!).state
    expect(state.doc.toString()).toBe('\\begin{quote}\n  Introduction\n\\end{quote}')
    expect(detectBlockStyle(state)).toBe('quote')
    expect(detectListEnvironment(state)).toBe('quote')
  })

  it('clears nested inline formatting in one click', () => {
    const doc = 'Before \\textit{\\textbf{\\underline{Edsger}}} after'
    const start = doc.indexOf('Edsger')
    const state = EditorState.create({
      doc,
      selection: { anchor: start, head: start + 'Edsger'.length },
    })
    const cleared = computeClearFormatting(state)
    expect(cleared).not.toBeNull()
    const next = state.update(cleared!).state
    expect(next.doc.toString()).toBe('Before Edsger after')
  })
})
