import { EditorState, type TransactionSpec } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { LiveSessionClient } from '../src/host/liveSessionClient'
import { LiveSessionServer } from '../src/host/liveSessionServer'
import { scanReviewMarks } from '../src/shared/review'
import { groupSuggestions, resolveSuggestion, settlesSuggestions } from '../src/shared/suggestions'
import { scanTypstReviewMarks } from '../src/shared/typstReview'
import { getWebviewDialect } from '../src/webview/dialect/registry'
import { setSuggestEffect } from '../src/webview/latex/suggestMode'
import { suggestionMarkup } from '../src/webview/latex/suggestionState'

function editor(doc: string, dialect: 'latex' | 'typst' = 'latex', suggesting = false) {
  const d = getWebviewDialect(dialect)
  const state = EditorState.create({
    doc,
    extensions: [d.languageExtension(), suggestionMarkup(d.shared, d.suggestModeExtension())],
  })
  return state.update({ effects: setSuggestEffect.of({ on: suggesting, author: 'KT' }) }).state
}

const run = (state: EditorState, spec: TransactionSpec) => state.update(spec).state.doc.toString()

/** Deletes from the start of `first` to the end of `last`. */
function cut(doc: string, first: string, last = first, dialect: 'latex' | 'typst' = 'latex') {
  const changes = { from: doc.indexOf(first), to: doc.indexOf(last) + last.length }
  return run(editor(doc, dialect), { changes, userEvent: 'delete.selection' })
}

describe('suggestion groups', () => {
  const settle = (text: string, accept: boolean, scan = scanReviewMarks) =>
    groupSuggestions(scan(text))
      .flatMap((s) => resolveSuggestion(s, accept))
      .reverse()
      .reduce((out, c) => out.slice(0, c.from) + c.insert + out.slice(c.to), text)

  it('treats a deletion next to an insertion by the same author as one replacement', () => {
    const doc = 'a \\deleted[id=KT]{old}\\added[id=KT]{new} b'
    expect(groupSuggestions(scanReviewMarks(doc)).map((s) => s.kind)).toEqual(['replaced'])
    expect([settle(doc, true), settle(doc, false)]).toEqual(['a new b', 'a old b'])
    const twoAuthors = doc.replace('\\added[id=KT]', '\\added[id=CA]')
    expect(groupSuggestions(scanReviewMarks(twoAuthors))).toHaveLength(2)
  })

  it('works for Typst', () => {
    const doc = 'a #del(by: "K")[old]#add(by: "K")[new] #replace(by: "K")[x][y]'
    expect(groupSuggestions(scanTypstReviewMarks(doc))).toHaveLength(2)
    expect(settle(doc, true, scanTypstReviewMarks)).toBe('a new y')
  })
})

describe('hidden suggestion markup', () => {
  it('survives deletions that cross its edge', () => {
    const doc = 'one \\added[id=CA]{two three} four'
    expect(cut(doc, 'one', 'two')).toBe('\\added[id=CA]{ three} four')
    expect(cut(doc, 'three', 'four')).toBe('one \\added[id=CA]{two }')
    expect(cut(doc, '}')).toBe(doc)
    expect(cut(doc, 'one', 'four')).toBe('')
  })

  it('keeps typed text when a selection across the edge is overwritten', () => {
    const doc = 'one \\added[id=CA]{two three} four'
    const changes = { from: doc.indexOf('\\added'), to: doc.indexOf(' three'), insert: 'X' }
    expect(run(editor(doc), { changes, userEvent: 'input.type' })).toBe('one \\added[id=CA]{X three} four')
  })

  it('goes away with the last of its text', () => {
    expect(cut('a \\added[id=CA]{new} b', 'new')).toBe('a  b')
    expect(cut('a \\replaced[id=CA]{new}{old} b', 'new')).toBe('a \\deleted[id=CA]{old} b')
    expect(cut('a #replace(by: "CA")[old][new] b', 'new', 'new', 'typst')).toBe('a #del(by: "CA")[old] b')
  })

  it('is not re-tracked when a suggestion is settled in suggest mode', () => {
    const doc = 'a \\added[id=CA]{new} b'
    const [change] = resolveSuggestion(groupSuggestions(scanReviewMarks(doc))[0], true)
    const state = editor(doc, 'latex', true)
    expect(run(state, { changes: change, userEvent: 'input.writex.review' })).toBe('a new b')
    // Ordinary typing still is
    expect(run(state, { changes: { from: 0, insert: 'x' }, userEvent: 'input.type' })).toContain('\\added[id=KT]{x}')
  })
})

describe('suggest-only guests', () => {
  const settles = (prev: string, next: string) => settlesSuggestions(prev, next, scanReviewMarks, 'CA')

  it('may withdraw their own suggestions but settle no others', () => {
    const own = 'a \\replaced[id=CA]{new}{old} b'
    expect(settles(own, 'a old b')).toBe(false)
    expect(settles(own, 'a new b')).toBe(true)
    const other = 'a \\added[id=KT]{new} b'
    expect(settles(other, 'a  b')).toBe(true)
    expect(settles(other, 'a new b')).toBe(true)
    expect(settles('a b', 'a \\added[id=CA]{x} b')).toBe(false)
  })

  for (const [fileName, mark] of [
    ['paper.tex', (id: string) => `\\added[id=${id}]{new}`],
    ['paper.typ', (id: string) => `#add(by: "${id}")[new]`],
  ] as const) {
    it(`are set back to the host's text after a refused edit and can carry on (${fileName})`, async () => {
      const pad = 'Some words that keep the marks well apart from each other. '.repeat(4)
      const initial = `Start. ${mark('KT')} ${pad}${mark('CA')} ${pad}End.`
      let hostText = initial
      const server = new LiveSessionServer({
        initialText: initial,
        fileName,
        hostAuthor: { id: 'KT', name: 'Host' },
        collaborators: [{ id: 'CA', name: 'Guest', role: 'suggest', color: 1 }],
        onApprovalRequest: async () => 'suggest',
        onRemoteDocChange: (text) => {
          hostText = text
        },
      })
      await server.start()
      let shown = ''
      const reasons: string[] = []
      const guest = new LiveSessionClient({
        joinCode: server.getJoinCode(),
        name: 'Guest',
        preferredId: 'CA',
        onRemoteDocChange: (text) => {
          shown = text
        },
        onEditRejected: (reason) => reasons.push(reason),
      })
      const settle = () => new Promise((r) => setTimeout(r, 80))
      try {
        const { assignedAuthorId } = await guest.connect()
        expect(assignedAuthorId).toBe('CA')

        const accepted = initial.replace(mark('KT'), 'new')
        guest.applyLocalText(accepted)
        guest.applyLocalText(accepted.replace('End.', `End.${mark('CA')}`))
        await settle()
        expect(hostText).toBe(initial)
        expect(shown).toBe(initial)
        expect(reasons).toHaveLength(1)

        const withdrawn = initial.replace(mark('CA'), '')
        guest.applyLocalText(withdrawn)
        await settle()
        expect(hostText).toBe(withdrawn)
        expect(reasons).toHaveLength(1)

        server.applyHostText(withdrawn.replace('Start.', 'Begin.'))
        await settle()
        expect(shown).toBe(withdrawn.replace('Start.', 'Begin.'))
      } finally {
        guest.disconnect()
        await server.stop()
      }
    })
  }
})
