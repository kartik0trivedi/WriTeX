/**
 * Review marks written with the LaTeX `changes` package:
 * `\added`, `\deleted`, `\replaced`, `\comment`, `\highlight`.
 * Scanning, accept/reject and preamble setup are pure text functions.
 */
import { maskComments } from './layout'
import type { TextChange } from './messages'

export type ReviewKind = 'added' | 'deleted' | 'replaced' | 'comment' | 'highlight'

export const REVIEW_COMMANDS: Record<string, ReviewKind> = {
  '\\added': 'added',
  '\\deleted': 'deleted',
  '\\replaced': 'replaced',
  '\\comment': 'comment',
  '\\highlight': 'highlight',
}

export interface BodySpan {
  /** Offset of `{`. */
  from: number
  /** Offset after `}`. */
  to: number
  text: string
}

export interface ReviewMark {
  kind: ReviewKind
  from: number
  to: number
  line: number
  /** Author id from `id=…`, if given. */
  author?: string
  /** Comment text from `comment=…` (or the body of `\comment`). */
  comment?: string
  /** Main body (new text for `\replaced`). */
  body: BodySpan
  /** Old text for `\replaced`. */
  old?: BodySpan
  /** Range of the `[…]` options, if present. */
  options?: { from: number; to: number; text: string }
}

export interface ChangesAuthor {
  id: string
  name?: string
  color?: string
}

/** Reads `{…}` at `start` (no whitespace skipping inside the command), honouring nesting and escapes. */
function readGroup(text: string, start: number, open: string, close: string): { from: number; to: number; text: string } | null {
  let i = start
  while (i < text.length && (text[i] === ' ' || text[i] === '\t')) i += 1
  if (text[i] !== open) return null
  let depth = 0
  let brace = 0
  for (let j = i; j < text.length; j++) {
    const c = text[j]
    if (c === '\\') {
      j += 1
      continue
    }
    if (open === '[') {
      if (c === '{') brace += 1
      else if (c === '}') brace -= 1
      else if (c === ']' && brace === 0) return { from: i, to: j + 1, text: text.slice(i + 1, j) }
      continue
    }
    if (c === open) depth += 1
    else if (c === close) {
      depth -= 1
      if (depth === 0) return { from: i, to: j + 1, text: text.slice(i + 1, j) }
    }
  }
  return null
}

/** Parses `key=value, key={value, with commas}` option lists. */
export function parseKeyVals(options: string): Record<string, string> {
  const out: Record<string, string> = {}
  let i = 0
  while (i < options.length) {
    while (i < options.length && /[\s,]/.test(options[i])) i += 1
    const eq = options.indexOf('=', i)
    const comma = options.indexOf(',', i)
    if (eq === -1 || (comma !== -1 && comma < eq)) {
      const end = comma === -1 ? options.length : comma
      const key = options.slice(i, end).trim()
      if (key) out[key] = ''
      i = end + 1
      continue
    }
    const key = options.slice(i, eq).trim()
    let j = eq + 1
    while (j < options.length && options[j] === ' ') j += 1
    let value = ''
    if (options[j] === '{') {
      const g = readGroup(options, j, '{', '}')
      value = g ? g.text : options.slice(j + 1)
      j = g ? g.to : options.length
    } else {
      const end = options.indexOf(',', j)
      value = options.slice(j, end === -1 ? options.length : end).trim()
      j = end === -1 ? options.length : end
    }
    if (key) out[key] = value
    i = j + 1
  }
  return out
}

export function scanReviewMarks(text: string): ReviewMark[] {
  const masked = maskComments(text)
  const marks: ReviewMark[] = []
  const re = /\\(added|deleted|replaced|comment|highlight)(?![a-zA-Z@])/g
  let m: RegExpExecArray | null
  let line = 1
  let lineScan = 0
  while ((m = re.exec(masked)) !== null) {
    // skip escaped backslash (`\\added` = line break + "added")
    let slashes = 0
    for (let k = m.index - 1; k >= 0 && masked[k] === '\\'; k--) slashes += 1
    if (slashes % 2 === 1) continue

    const kind = REVIEW_COMMANDS[`\\${m[1]}`]
    let pos = m.index + m[0].length
    const options = readGroup(masked, pos, '[', ']') ?? undefined
    if (options) pos = options.to
    const body = readGroup(text, pos, '{', '}')
    if (!body) continue
    let old: BodySpan | undefined
    let to = body.to
    if (kind === 'replaced') {
      const o = readGroup(text, body.to, '{', '}')
      if (!o) continue
      old = o
      to = o.to
    }
    for (; lineScan < m.index; lineScan++) if (text.charCodeAt(lineScan) === 10) line += 1
    const kv = options ? parseKeyVals(options.text) : {}
    marks.push({
      kind,
      from: m.index,
      to,
      line,
      author: kv.id || undefined,
      comment: kind === 'comment' ? body.text : kv.comment || undefined,
      body,
      old,
      options,
    })
    // Continue scanning inside the body so nested marks (e.g. a comment inside an addition) are found
    re.lastIndex = body.from + 1
  }
  return marks
}

/** Accepting keeps the suggestion; for comments and highlights it resolves (removes) the note. */
export function acceptMark(mark: ReviewMark): TextChange {
  switch (mark.kind) {
    case 'added':
    case 'highlight':
      return { from: mark.from, to: mark.to, insert: mark.body.text }
    case 'deleted':
    case 'comment':
      return { from: mark.from, to: mark.to, insert: '' }
    case 'replaced':
      return { from: mark.from, to: mark.to, insert: mark.body.text }
  }
}

/** Rejecting restores the original text; for comments and highlights it also removes the note. */
export function rejectMark(mark: ReviewMark): TextChange {
  switch (mark.kind) {
    case 'added':
    case 'comment':
      return { from: mark.from, to: mark.to, insert: '' }
    case 'deleted':
    case 'highlight':
      return { from: mark.from, to: mark.to, insert: mark.body.text }
    case 'replaced':
      return { from: mark.from, to: mark.to, insert: mark.old?.text ?? '' }
  }
}

/** Applies accept/reject to many marks at once, skipping marks nested inside another. */
export function resolveAll(marks: ReviewMark[], accept: boolean): TextChange[] {
  const sorted = [...marks].sort((a, b) => a.from - b.from)
  const top: ReviewMark[] = []
  for (const mark of sorted) {
    const last = top[top.length - 1]
    if (last && mark.from < last.to) continue
    top.push(mark)
  }
  return top.map((m) => (accept ? acceptMark(m) : rejectMark(m)))
}

export function parseChangesAuthors(text: string): ChangesAuthor[] {
  const masked = maskComments(text)
  const out: ChangesAuthor[] = []
  const re = /\\definechangesauthor\s*(\[[^\]]*\])?\s*\{([^}]*)\}/g
  let m: RegExpExecArray | null
  while ((m = re.exec(masked)) !== null) {
    const kv = m[1] ? parseKeyVals(m[1].slice(1, -1)) : {}
    out.push({ id: m[2].trim(), name: kv.name || undefined, color: kv.color || undefined })
  }
  return out
}

export function usesChangesPackage(text: string): boolean {
  return /\\usepackage\s*(?:\[[^\]]*\])?\s*\{[^}]*\bchanges\b[^}]*\}/.test(maskComments(text))
}

/** Initials for an author id: "Kartik Trivedi" → "KT". */
export function initialsOf(name: string): string {
  const parts = name.trim().split(/[\s._-]+/).filter(Boolean)
  if (parts.length === 0) return 'ME'
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase()
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase()
}

/**
 * Edits that make a root document ready for review marks: `\usepackage{changes}`
 * and `\definechangesauthor` for the author, inserted before `\begin{document}`.
 */
export function reviewSetupChanges(rootText: string, author: { id: string; name: string }): TextChange[] {
  const masked = maskComments(rootText)
  const begin = /\\begin\s*\{document\}/.exec(masked)
  if (!begin) return []
  const lineStart = rootText.lastIndexOf('\n', begin.index - 1) + 1
  const lines: string[] = []
  if (!usesChangesPackage(rootText)) lines.push('\\usepackage{changes}')
  if (!parseChangesAuthors(rootText).some((a) => a.id === author.id)) {
    const safeName = author.name.replace(/[{}\\]/g, '')
    lines.push(`\\definechangesauthor[name={${safeName}}]{${author.id}}`)
  }
  if (lines.length === 0) return []
  return [{ from: lineStart, to: lineStart, insert: `${lines.join('\n')}\n` }]
}

/** Text is safe to wrap in a review command (balanced braces, no paragraph break or environment edges). */
export function isWrappable(text: string): boolean {
  if (text.length === 0) return false
  if (/\n\s*\n/.test(text)) return false
  if (/\\(?:begin|end)\s*\{/.test(text)) return false
  let depth = 0
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (c === '\\') {
      i += 1
      continue
    }
    if (c === '%') return false
    if (c === '{') depth += 1
    else if (c === '}') {
      depth -= 1
      if (depth < 0) return false
    }
  }
  return depth === 0
}

export function optionPrefix(author: string): string {
  return author ? `[id=${author}]` : ''
}
