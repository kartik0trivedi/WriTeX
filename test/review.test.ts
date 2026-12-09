import { describe, expect, it } from 'vitest'
import {
  acceptMark,
  initialsOf,
  isWrappable,
  parseChangesAuthors,
  parseKeyVals,
  rejectMark,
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
