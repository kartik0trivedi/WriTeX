import { describe, expect, it } from 'vitest'
import {
  acceptMark,
  deleteReplyChange,
  initialsOf,
  isWrappable,
  parseChangesAuthors,
  parseKeyVals,
  rejectMark,
  removeCommentAtPos,
  resolveAll,
  reviewSetupChanges,
  scanReviewMarks,
} from '../src/shared/review'

const apply = (text: string, c: { from: number; to: number; insert: string }) =>
  text.slice(0, c.from) + c.insert + text.slice(c.to)

const DOC = String.raw`We \added[id=KT]{really} ran \deleted[id=AB]{two} \replaced[id=KT]{three}{four} studies.
\highlight[id=AB, comment={Check, please}]{This claim} needs support. \comment[id=KT]{Add a cite}`

describe('review marks', () => {
  const marks = scanReviewMarks(DOC)

  it('finds every kind with authors and comments', () => {
    expect(marks.map((m) => m.kind)).toEqual(['added', 'deleted', 'replaced', 'highlight', 'comment'])
    expect(marks.map((m) => m.author)).toEqual(['KT', 'AB', 'KT', 'AB', 'KT'])
    expect(marks[2].body.text).toBe('three')
    expect(marks[2].old?.text).toBe('four')
    expect(marks[3].comment).toBe('Check, please')
    expect(marks[4].comment).toBe('Add a cite')
    expect(marks[3].line).toBe(2)
  })

  it('accepts and rejects', () => {
    expect(apply(DOC, acceptMark(marks[0])).startsWith('We really ran')).toBe(true)
    expect(apply(DOC, rejectMark(marks[0])).startsWith('We  ran')).toBe(true)
    expect(apply(DOC, acceptMark(marks[2]))).toContain(' three studies')
    expect(apply(DOC, rejectMark(marks[2]))).toContain(' four studies')
    expect(apply(DOC, acceptMark(marks[3]))).toContain('\nThis claim needs')
  })

  it('accepts everything in one go', () => {
    let out = DOC
    for (const c of resolveAll(marks, true).sort((a, b) => b.from - a.from)) out = apply(out, c)
    expect(out).toBe('We really ran  three studies.\nThis claim needs support. ')
  })

  it('parses options and authors', () => {
    expect(parseKeyVals('id=KT, comment={a, b}, final')).toEqual({ id: 'KT', comment: 'a, b', final: '' })
    expect(parseChangesAuthors('\\definechangesauthor[name={Kartik T}, color=orange]{KT}')).toEqual([
      { id: 'KT', name: 'Kartik T', color: 'orange' },
    ])
    expect(initialsOf('Kartik Trivedi')).toBe('KT')
    expect(initialsOf('kartik')).toBe('KA')
  })

  it('adds the package and author once', () => {
    const root = '\\documentclass{article}\n\\begin{document}\nHi\n\\end{document}'
    const changes = reviewSetupChanges(root, { id: 'KT', name: 'Kartik Trivedi' })
    const out = apply(root, changes[0])
    expect(out).toContain('\\usepackage{changes}\n\\definechangesauthor[name={Kartik Trivedi}]{KT}\n\\begin{document}')
    expect(reviewSetupChanges(out, { id: 'KT', name: 'Kartik Trivedi' })).toEqual([])
  })

  it('only wraps text that stays valid LaTeX', () => {
    expect(isWrappable('a word')).toBe(true)
    expect(isWrappable('\\textbf{x}')).toBe(true)
    expect(isWrappable('a}b')).toBe(false)
    expect(isWrappable('para\n\nnext')).toBe(false)
    expect(isWrappable('\\begin{itemize}')).toBe(false)
  })
})

import {
  commentTextRange,
  editCommentChange,
  escapeCommentText,
  groupCommentThreads,
  replyChange,
  resolveThreadChanges,
  unescapeCommentText,
} from '../src/shared/review'

describe('comment threads', () => {
  const doc = String.raw`A \highlight[id=AB, comment={Is this right?}]{claim}\comment[id=KT]{Yes, see p.~3}
\comment[id=AB]{Thanks} and later \comment[id=KT]{Separate note}.`
  const marks = scanReviewMarks(doc)
  const threads = groupCommentThreads(doc, marks)
  const apply = (t: string, cs: Array<{ from: number; to: number; insert: string }>) =>
    [...cs].sort((a, b) => b.from - a.from).reduce((s, c) => s.slice(0, c.from) + c.insert + s.slice(c.to), t)

  it('groups replies under their anchor', () => {
    expect(threads).toHaveLength(2)
    expect(threads[0].replies.map((r) => r.comment)).toEqual(['Yes, see p.~3', 'Thanks'])
    expect(threads[1].anchor.comment).toBe('Separate note')
  })

  it('finds and edits the comment text', () => {
    const r = commentTextRange(doc, threads[0].anchor)!
    expect(doc.slice(r.from, r.to)).toBe('Is this right?')
    const out = apply(doc, [editCommentChange(doc, threads[0].anchor, 'Is 50% right?')!])
    expect(out).toContain('comment={Is 50\\% right?}')
  })

  it('replies and resolves', () => {
    const replied = apply(doc, [replyChange(threads[1], 'AB', 'Done')])
    expect(replied).toContain('\\comment[id=KT]{Separate note}\\comment[id=AB]{Done}.')
    const resolved = apply(doc, resolveThreadChanges(threads[0]))
    expect(resolved).toBe('A claim and later \\comment[id=KT]{Separate note}.')
  })

  it('escapes and unescapes typed text', () => {
    expect(escapeCommentText('a {b} & c\\d')).toBe('a \\{b\\} \\& c\\textbackslash{}d')
    expect(unescapeCommentText(escapeCommentText('50% {x} & y\\z'))).toBe('50% {x} & y\\z')
  })

  it('removes a single reply or deletes an adjacent comment cleanly on Backspace/Delete', () => {
    const replied = apply(doc, [deleteReplyChange(doc, threads[0].replies[0])])
    expect(replied).not.toContain('Agreed')
    expect(replied).toContain('Is this right?')

    // Backspace right after \comment[id=KT]{Separate note} deletes the whole comment
    const endPos = threads[1].to
    const backChanges = removeCommentAtPos(doc, endPos, 'backward')
    expect(backChanges).not.toBeNull()
    expect(apply(doc, backChanges!)).toBe(doc.slice(0, threads[1].from) + '.')

    // Clicking × on the highlighted comment unwraps the highlight while keeping "claim"
    const atChanges = removeCommentAtPos(doc, threads[0].from, 'at')
    expect(atChanges).not.toBeNull()
    expect(apply(doc, atChanges!)).toBe('A claim and later \\comment[id=KT]{Separate note}.')
  })
})
