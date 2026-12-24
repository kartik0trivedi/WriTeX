import { EditorState, type TransactionSpec } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { LiveSessionClient } from '../src/host/liveSessionClient'
import { LiveSessionServer } from '../src/host/liveSessionServer'
import { scanReviewMarks } from '../src/shared/review'
import { checkSuggestOnlyEdit, groupSuggestions, originalText, resolveSuggestion } from '../src/shared/suggestions'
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

describe('typing around existing marks in suggest mode', () => {
  const type = (doc: string, at: string, insert: string) =>
    run(editor(doc, 'latex', true), { changes: { from: doc.indexOf(at), insert }, userEvent: 'input.type' })

  it('is tracked inside commented text', () => {
    const doc = 'a \\highlight[id=CA, comment={c}]{one two} b'
    expect(type(doc, 'two', 'x')).toBe('a \\highlight[id=CA, comment={c}]{one \\added[id=KT]{x}two} b')
  })

  it('goes after struck-out text', () => {
    expect(type('a \\deleted[id=CA]{one two} b', 'two', 'x')).toBe('a \\deleted[id=CA]{one two}\\added[id=KT]{x} b')
    const replaced = type('a \\replaced[id=CA]{new}{one two} b', 'two', 'x')
    expect(replaced).toBe('a \\replaced[id=CA]{new}{one two}\\added[id=KT]{x} b')
    expect(originalText(replaced, scanReviewMarks)).toBe('a one two b')
  })
})

describe('suggest-only guests', () => {
  const check = (prev: string, next: string, scan = scanReviewMarks) =>
    checkSuggestOnlyEdit(prev, next, scan, 'CA')

  it('may suggest, comment, and withdraw their own suggestions', () => {
    const prev = 'The quick brown fox.'
    expect(check(prev, 'The quick \\added[id=CA]{red }brown fox.')).toBe('ok')
    expect(check(prev, 'The \\replaced[id=CA]{slow}{quick} brown fox.')).toBe('ok')
    expect(check(prev, 'The quick \\highlight[id=CA, comment={Check}]{brown} fox.')).toBe('ok')
    expect(check('Hello world', 'Hello #add(by: "CA")[new ]world', scanTypstReviewMarks)).toBe('ok')
    expect(check('a \\replaced[id=CA]{new}{old} b', 'a old b')).toBe('ok')
    // Several paragraphs, and taking them back
    const pasted = 'The quick \\added[id=CA]{one}\n\n\\item \\added[id=CA]{two}brown fox.'
    expect(check(prev, pasted)).toBe('ok')
    expect(check(pasted, prev)).toBe('ok')
  })

  it('may not accept suggestions or remove other people\'s', () => {
    expect(check('a \\replaced[id=CA]{new}{old} b', 'a new b')).toBe('settles')
    expect(check('a \\added[id=KT]{new} b', 'a  b')).toBe('settles')
    expect(check('a \\added[id=KT]{new} b', 'a new b')).toBe('settles')
  })

  it('may not change the text, however close to a suggestion or comment', () => {
    expect(check('The quick fox.', 'The slow fox.')).toBe('edits')
    expect(check('a \\added[id=CA]{new} b', 'x \\added[id=CA]{new} b')).toBe('edits')
    expect(check('a \\deleted[id=CA]{old} b', 'a \\deleted[id=CA]{odd} b')).toBe('edits')
    expect(check('a \\highlight[id=CA, comment={c}]{one} b', 'a \\highlight[id=CA, comment={c}]{two} b')).toBe('edits')
    expect(check('a b', 'a x\\added[id=CA]{new} b')).toBe('edits')
    expect(check('one\n\ntwo', 'one two')).toBe('edits')
    expect(check('a #del(by: "CA")[old] b', 'c #del(by: "CA")[old] b', scanTypstReviewMarks)).toBe('edits')
  })

  it('never have ordinary typing in suggest mode refused', () => {
    const cases = {
      latex: 'Intro text here.\n\n\\section{One}\nSome \\highlight[id=KT, comment={why}]{noted phrase} and \\deleted[id=KT]{struck words} or \\replaced[id=KT]{fresh}{stale words} end.\n\nLast \\added[id=CA]{mine} line.',
      typst: 'Intro text here.\n\n= One\nSome #comment(by: "KT", on: [noted phrase])[why] and #del(by: "KT")[struck words] or #replace(by: "KT")[stale words][fresh] end.\n\nLast #add(by: "CA")[mine] line.',
    }
    let seed = 7
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n
    const inserts = ['x', 'two words', 'é', 'p\n\nq']
    for (const [dialect, doc] of Object.entries(cases) as Array<['latex' | 'typst', string]>) {
      const scan = dialect === 'latex' ? scanReviewMarks : scanTypstReviewMarks
      const words = [...doc.matchAll(/text|noted|phrase|struck|words|fresh|stale|end|mine|line|One/g)]
      for (let i = 0; i < 400; i++) {
        let state = editor(doc, dialect, true).update({
          effects: setSuggestEffect.of({ on: true, author: 'CA' }),
        }).state
        const word = words[random(words.length)]
        const from = word.index + random(word[0].length)
        const to = random(2) ? from : from + 1 + random(word.index + word[0].length - from)
        let anchor = from
        for (let step = 0; step < 3; step++) {
          const typing = step > 0 || from === to || random(2) === 1
          const before = state.doc.toString()
          state = state.update({
            changes: { from: anchor, to: step === 0 ? to : anchor, insert: typing ? inserts[random(inserts.length)] : '' },
            userEvent: typing ? 'input.type' : 'delete.selection',
          }).state
          const after = state.doc.toString()
          const label = JSON.stringify([before, after])
          // Emptying someone else's insertion withdraws it, which only they and the host may do
          if (check(before, after, scan) !== 'settles') expect(check(before, after, scan), label).toBe('ok')
          else expect(before).toContain('fresh')
          anchor = state.selection.main.head
        }
      }
    }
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

        const near = initial.replace('Start.', 'Begin.')
        guest.applyLocalText(near)
        await settle()
        expect([hostText, shown]).toEqual([initial, initial])
        expect(reasons).toHaveLength(2)

        const withdrawn = initial.replace(mark('CA'), '')
        guest.applyLocalText(withdrawn)
        await settle()
        expect(hostText).toBe(withdrawn)
        expect(reasons).toHaveLength(2)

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
