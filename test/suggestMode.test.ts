import { syntaxTreeAvailable } from '@codemirror/language'
import { EditorState } from '@codemirror/state'
import { latex } from '../src/webview/latex/parser'
import { describe, expect, it } from 'vitest'
import { setSuggestEffect, suggestField, suggestMode } from '../src/webview/latex/suggestMode'

function start(doc: string, on = true) {
  const s = EditorState.create({ doc, extensions: [suggestMode()] })
  return s.update({ effects: setSuggestEffect.of({ on, author: 'KT' }) }).state
}

const type = (s: EditorState, at: number, text: string) =>
  s.update({ changes: { from: at, insert: text }, selection: { anchor: at + text.length }, userEvent: 'input.type' }).state
const backspace = (s: EditorState, at: number) =>
  s.update({ changes: { from: at - 1, to: at }, selection: { anchor: at - 1 }, userEvent: 'delete.backward' }).state

describe('suggest mode', () => {
  it('wraps typing in \\added and keeps extending it', () => {
    let s = start('We ran studies.')
    s = type(s, 7, 'two ')
    expect(s.doc.toString()).toBe('We ran \\added[id=KT]{two }studies.')
    const cursor = s.selection.main.head
    s = type(s, cursor, 'big ')
    expect(s.doc.toString()).toBe('We ran \\added[id=KT]{two big }studies.')
  })

  it('wraps deletions in \\deleted and grows them with repeated Backspace', () => {
    let s = start('We ran two studies.')
    s = backspace(s, 10)
    expect(s.doc.toString()).toBe('We ran tw\\deleted[id=KT]{o} studies.')
    expect(s.selection.main.head).toBe(9)
    s = backspace(s, 9)
    s = backspace(s, 8)
    expect(s.doc.toString()).toBe('We ran \\deleted[id=KT]{two} studies.')
  })

  it('turns typing over a selection into \\replaced', () => {
    let s = start('We ran two studies.')
    s = s.update({ changes: { from: 7, to: 10, insert: 'three' }, userEvent: 'input.type' }).state
    expect(s.doc.toString()).toBe('We ran \\replaced[id=KT]{three}{two} studies.')
  })

  it('edits my own addition directly and leaves unsafe edits alone', () => {
    let s = start('A \\added[id=KT]{new} B')
    s = backspace(s, 19)
    expect(s.doc.toString()).toBe('A \\added[id=KT]{ne} B')
    let t = start('a\n\nb')
    t = t.update({ changes: { from: 1, to: 3 }, userEvent: 'delete.backward' }).state
    expect(t.doc.toString()).toBe('ab')
  })

  it('does nothing when suggest mode is off', () => {
    const s = type(start('ab', false), 1, 'X')
    expect(s.doc.toString()).toBe('aXb')
  })
})

describe('suggest mode leaves LaTeX syntax alone', () => {
  const doc = String.raw`\documentclass{article}
\begin{document}
See \cite{smith2020} and \textbf{bold words} here.
\end{document}`
  function startLatex() {
    const s = EditorState.create({ doc, extensions: [latex(), suggestMode()] })
    return s.update({ effects: setSuggestEffect.of({ on: true, author: 'KT' }) }).state
  }

  it('edits citation keys directly', () => {
    const s = startLatex()
    const at = doc.indexOf('2020}') + 4
    const out = s.update({ changes: { from: at - 1, to: at }, userEvent: 'delete.backward' }).state
    expect(out.doc.toString()).toContain('\\cite{smith202}')
  })

  it('still tracks edits inside formatted text', () => {
    const s = startLatex()
    const at = doc.indexOf('bold words') + 5
    const out = s.update({ changes: { from: at, insert: 'new ' }, userEvent: 'input.type' }).state
    expect(out.doc.toString()).toContain('\\textbf{bold \\added[id=KT]{new }words}')
  })

  it('does not track edits in the preamble', () => {
    const s = startLatex()
    const out = s.update({ changes: { from: 15, insert: 'x' }, userEvent: 'input.type' }).state
    expect(out.doc.toString().startsWith('\\documentclass{xarticle}')).toBe(true)
  })

  // CodeMirror reads only the start of a long document at first, and the rest in the background
  const filler = 'Some ordinary words to make the document long.\n\n'.repeat(200)
  const longDoc = doc.replace('See ', () => `${filler}See `).replace(' here.', () => ' and $a+b$ here.')
  // Suggest mode is on from the start, since every update lets the parser read further
  const longState = () =>
    EditorState.create({
      doc: longDoc,
      extensions: [latex(), suggestField.init(() => ({ on: true, author: 'KT' })), suggestMode()],
    })

  it('edits citation keys and math directly before the whole document has been parsed', () => {
    expect(syntaxTreeAvailable(longState())).toBe(false)
    const out = backspace(longState(), longDoc.indexOf('2020}') + 4)
    expect(out.doc.toString()).toContain('See \\cite{smith202} and')
    expect(type(longState(), longDoc.indexOf('+b'), 'x').doc.toString()).toContain('$ax+b$')
  })

  it('handles text and citation keys changed together, as Replace All does', () => {
    const changes = [longDoc.indexOf('smith2020'), longDoc.indexOf('bold words')].map((from) => ({
      from,
      insert: 'x',
    }))
    const out = longState().update({ changes, userEvent: 'input.replace.all' }).state.doc.toString()
    expect(out).toContain('See \\cite{xsmith2020} and \\textbf{\\added[id=KT]{x}bold words}')
  })
})
