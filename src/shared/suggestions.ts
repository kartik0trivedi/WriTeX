/**
 * Tracked changes as the reader sees them: grouped, accepted or rejected as a unit, and checked
 * for guests who may only suggest. Works on `ReviewMark`s, so LaTeX and Typst share it.
 */
import type { TextChange } from './messages'
import { type ReviewMark, resolveAll } from './review'

type Scan = (text: string) => ReviewMark[]

export interface Suggestion {
  /** One mark, or a deletion and an insertion side by side by the same author. */
  marks: ReviewMark[]
  kind: 'added' | 'deleted' | 'replaced'
  author: string
  from: number
  to: number
}

export const isSuggestion = (mark: ReviewMark): boolean =>
  mark.kind === 'added' || mark.kind === 'deleted' || mark.kind === 'replaced'

/** Suggestions in document order. Marks nested inside another suggestion belong to the outer one. */
export function groupSuggestions(marks: readonly ReviewMark[]): Suggestion[] {
  const out: Suggestion[] = []
  for (const mark of marks.filter(isSuggestion).sort((a, b) => a.from - b.from)) {
    const last = out[out.length - 1]
    if (last && mark.from < last.to) continue
    const author = mark.author ?? ''
    const pairs =
      last !== undefined &&
      last.marks.length === 1 &&
      last.to === mark.from &&
      last.author === author &&
      ((last.kind === 'deleted' && mark.kind === 'added') ||
        (last.kind === 'added' && mark.kind === 'deleted'))
    if (pairs) {
      last.marks.push(mark)
      last.kind = 'replaced'
      last.to = mark.to
    } else {
      const kind = mark.kind as Suggestion['kind']
      out.push({ marks: [mark], kind, author, from: mark.from, to: mark.to })
    }
  }
  return out
}

export function resolveSuggestion(suggestion: Suggestion, accept: boolean): TextChange[] {
  return resolveAll(suggestion.marks, accept)
}

/** The parts of a mark that are markup rather than text, e.g. `\added[id=A]{` and `}`. */
export function markupRanges(mark: ReviewMark): Array<{ from: number; to: number }> {
  const bodies = mark.old ? [mark.body, mark.old].sort((a, b) => a.from - b.from) : [mark.body]
  const out: Array<{ from: number; to: number }> = []
  let pos = mark.from
  for (const body of bodies) {
    out.push({ from: pos, to: body.from + 1 })
    pos = body.to - 1
  }
  out.push({ from: pos, to: mark.to })
  return out
}

/** The text with every suggestion rejected and every comment removed. */
export function originalText(text: string, scan: Scan): string {
  let out = text
  // Marks inside a deletion or a highlight come to the surface one level at a time
  for (let depth = 0; depth < 20; depth++) {
    const marks = scan(out)
    if (marks.length === 0) break
    let next = ''
    let pos = 0
    for (const c of resolveAll(marks, false)) {
      next += out.slice(pos, c.from) + c.insert
      pos = c.to
    }
    out = next + out.slice(pos)
  }
  return out
}

/** Paragraph breaks, row ends, `&`, `\item` and empty headings: what stays between tracked pieces. */
const STRUCTURE_ONLY =
  /^(?:\s|&|\\\\\*?(?:\[[\d.]*[a-z]*\])?|\\item(?![a-zA-Z])|\\par(?![a-zA-Z])|\\(?:part|chapter|(?:sub){0,2}section|(?:sub)?paragraph)\*?\s*\{\s*\})*$/

/** The part of each text that differs. */
function difference(a: string, b: string): [string, string] {
  const min = Math.min(a.length, b.length)
  let from = 0
  while (from < min && a[from] === b[from]) from++
  let end = 0
  while (end < min - from && a[a.length - 1 - end] === b[b.length - 1 - end]) end++
  return [a.slice(from, a.length - end), b.slice(from, b.length - end)]
}

function countByAuthor(marks: ReviewMark[]): Map<string, number> {
  const counts = new Map<string, number>()
  for (const mark of marks.filter(isSuggestion)) {
    counts.set(mark.author ?? '', (counts.get(mark.author ?? '') ?? 0) + 1)
  }
  return counts
}

/**
 * Checks an edit by a guest who may only suggest. Rejecting every suggestion must still give the
 * same text as before, and nobody else's suggestions may disappear.
 *  - `settles`: accepts a suggestion, or removes someone else's
 *  - `edits`: changes the text itself
 */
export function checkSuggestOnlyEdit(
  prev: string,
  next: string,
  scan: Scan,
  authorId: string
): 'ok' | 'settles' | 'edits' {
  const marksBefore = scan(prev)
  const marksAfter = scan(next)
  const before = countByAuthor(marksBefore)
  const after = countByAuthor(marksAfter)
  let removed = false
  for (const [author, count] of before) {
    if ((after.get(author) ?? 0) >= count) continue
    if (author !== authorId) return 'settles'
    removed = true
  }
  const [was, now] = difference(originalText(prev, scan), originalText(next, scan))
  if (was === now) return 'ok'
  // Suggestions across paragraphs or cells come (and go) together with the breaks between them
  const breaksOnly =
    (was.trim() === '' && STRUCTURE_ONLY.test(now)) || (now.trim() === '' && STRUCTURE_ONLY.test(was))
  if (breaksOnly && marksBefore.length !== marksAfter.length) return 'ok'
  return removed ? 'settles' : 'edits'
}
