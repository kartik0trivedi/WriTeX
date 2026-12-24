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
function originalText(text: string, scan: Scan): string {
  let out = text
  for (let depth = 0; depth < 20; depth++) {
    const marks = scan(out)
    if (marks.length === 0) break
    for (const c of resolveAll(marks, false).reverse()) {
      out = out.slice(0, c.from) + c.insert + out.slice(c.to)
    }
  }
  return out
}

function countByAuthor(text: string, scan: Scan): Map<string, number> {
  const counts = new Map<string, number>()
  for (const mark of scan(text).filter(isSuggestion)) {
    counts.set(mark.author ?? '', (counts.get(mark.author ?? '') ?? 0) + 1)
  }
  return counts
}

/**
 * True when an edit settles suggestions its author may not settle: it removes someone else's, or
 * removes their own while keeping its effect (accepting it). Withdrawing your own is fine.
 */
export function settlesSuggestions(prev: string, next: string, scan: Scan, authorId: string): boolean {
  const before = countByAuthor(prev, scan)
  const after = countByAuthor(next, scan)
  let removedOwn = false
  for (const [author, count] of before) {
    if ((after.get(author) ?? 0) >= count) continue
    if (author !== authorId) return true
    removedOwn = true
  }
  if (!removedOwn) return false
  const words = (text: string) => originalText(text, scan).replace(/\s+/g, '')
  return words(prev) !== words(next)
}

/** True when an edit changes suggestions and comments only, e.g. withdraws one. */
export function keepsOriginal(prev: string, next: string, scan: Scan): boolean {
  return originalText(prev, scan) === originalText(next, scan)
}
