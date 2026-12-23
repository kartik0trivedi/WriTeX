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
      comment: kind === 'comment' ? body.text : 'comment' in kv ? kv.comment : undefined,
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
 * The default `\highlight` markup is a `\colorbox`, which cannot break across lines and
 * runs off the page; author-coloured text wraps normally.
 */
const WRAPPING_HIGHLIGHT = '\\sethighlightmarkup{\\textcolor{authorcolor}{#1}}'

/**
 * LaTeX has no margin notes inside captions, footnotes, table cells, boxes or slides, so
 * `changes` stops the build there. These lines print such comments inline as `[Name: note]`
 * and keep margin notes everywhere else. `\@arrayparboxrestore` runs at the start of every
 * float, footnote, minipage and paragraph cell. The limits allow many notes in one paragraph.
 */
const BOXED_COMMENTS = [
  '\\extrafloats{500}\\maxdeadcycles=1000',
  '\\makeatletter\\let\\wxmarginnote\\Changes@Markup@comment\\newif\\ifwxboxed',
  '\\g@addto@macro\\@arrayparboxrestore{\\wxboxedtrue}\\@ifclassloaded{beamer}{\\wxboxedtrue}{}',
  '\\setcommentmarkup{\\ifinner\\wxboxedtrue\\fi\\ifwxboxed{\\scriptsize\\textcolor{authorcolor}{\\ [\\textbf{#3}: #1]}}\\else\\wxmarginnote{#1}{#2}{#3}\\fi}\\makeatother',
]

/**
 * `verbatim` and `comment` define a `comment` environment, and `changes` refuses to load when
 * `\comment` exists. These lines free the name while `changes` loads, then make `\comment` a
 * review note everywhere except in `\begin{comment}`.
 */
const COMMENT_CLASH_RE = /\\usepackage\s*(?:\[[^\]]*\])?\s*\{[^}]*\b(?:verbatim|comment|moreverb)\b[^}]*\}/
const FREE_COMMENT_NAME = '\\makeatletter\\let\\wxcommentenv\\comment\\let\\comment\\undefined\\makeatother'
const SHARE_COMMENT_NAME = [
  '\\makeatletter\\let\\wxcommentnote\\comment\\def\\wxcommentname{comment}',
  '\\protected\\def\\wxcomment{\\ifx\\@currenvir\\wxcommentname\\expandafter\\wxcommentenv\\else\\expandafter\\wxcommentnote\\fi}',
  '\\let\\comment\\wxcomment\\makeatother',
]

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
  if (!usesChangesPackage(rootText)) {
    const clash = COMMENT_CLASH_RE.test(masked)
    if (clash) lines.push(FREE_COMMENT_NAME)
    lines.push('\\usepackage{changes}')
    if (clash) lines.push(...SHARE_COMMENT_NAME)
    lines.push(WRAPPING_HIGHLIGHT, ...BOXED_COMMENTS)
  }
  if (!parseChangesAuthors(rootText).some((a) => a.id === author.id)) {
    const safeName = author.name.replace(/[{}\\%#&_$^~]/g, ' ').replace(/\s+/g, ' ').trim()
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

/**
 * Text that can go inside `\highlight{…}`: wrappable, and without half a formula, table cell
 * breaks, headings, list items or `\verb`, which fail inside a command argument.
 */
export function isHighlightable(text: string): boolean {
  if (!isWrappable(text)) return false
  if (/\\(?:part|chapter|(?:sub){0,2}section|(?:sub)?paragraph|item|verb|par)(?![a-zA-Z])/.test(text)) return false
  const bare = text.replace(/\\\\/g, '\n&').replace(/\\./g, '')
  if (bare.includes('&')) return false
  return (bare.match(/\$/g)?.length ?? 0) % 2 === 0
}

export function optionPrefix(author: string): string {
  return author ? `[id=${author}]` : ''
}

// ---------------------------------------------------------------------------
// Comment threads (margin comments)

export interface CommentThread {
  /** `\highlight[comment=…]{…}` or `\comment{…}` that starts the thread. */
  anchor: ReviewMark
  /** `\comment{…}` marks written directly after the anchor (replies). */
  replies: ReviewMark[]
  from: number
  to: number
}

const isNote = (m: ReviewMark) => m.kind === 'comment' || (m.kind === 'highlight' && m.comment !== undefined)

/**
 * Groups comments into threads. A `\comment` that follows another comment (or a
 * commented `\highlight`) with only spaces or a single line break in between is a reply.
 * Threads can be nested: a reply after an outer highlight belongs to that highlight, not
 * to the comments inside it.
 */
export function groupCommentThreads(text: string, marks: ReviewMark[]): CommentThread[] {
  const notes = marks.filter(isNote).sort((a, b) => a.from - b.from)
  const threads: CommentThread[] = []
  for (const mark of notes) {
    let gapStart = mark.from
    while (gapStart > 0 && /\s/.test(text[gapStart - 1])) gapStart -= 1
    const parent =
      mark.kind === 'comment'
        ? threads.find(
            (t) =>
              t.to >= gapStart &&
              t.to <= mark.from &&
              /^[ \t]*(?:\r?\n)?[ \t]*$/.test(text.slice(t.to, mark.from))
          )
        : undefined
    if (parent) {
      parent.replies.push(mark)
      parent.to = mark.to
      continue
    }
    threads.push({ anchor: mark, replies: [], from: mark.from, to: mark.to })
  }
  return threads
}

/** Range of the editable comment text: the `\comment` body, or the `comment=` value of a highlight. */
export function commentTextRange(
  text: string,
  mark: ReviewMark
): { from: number; to: number; braced: boolean } | null {
  if (mark.kind === 'comment') return { from: mark.body.from + 1, to: mark.body.to - 1, braced: true }
  if (!mark.options) return null
  const optStart = mark.options.from + 1
  const optText = text.slice(optStart, mark.options.to - 1)
  const key = /(^|[,\s])comment\s*=\s*/.exec(optText)
  if (!key) return null
  let i = key.index + key[0].length
  if (optText[i] === '{') {
    let depth = 0
    for (let j = i; j < optText.length; j++) {
      if (optText[j] === '\\') {
        j += 1
        continue
      }
      if (optText[j] === '{') depth += 1
      else if (optText[j] === '}') {
        depth -= 1
        if (depth === 0) return { from: optStart + i + 1, to: optStart + j, braced: true }
      }
    }
    return null
  }
  const end = optText.indexOf(',', i)
  const stop = end === -1 ? optText.length : end
  while (i < stop && optText[i] === ' ') i += 1
  return { from: optStart + i, to: optStart + stop, braced: false }
}

const COMMENT_ESCAPES: Record<string, string> = {
  '\\': '\\textbackslash{}',
  '^': '\\textasciicircum{}',
  '~': '\\textasciitilde{}',
}
const COMMENT_UNESCAPES: Record<string, string> = Object.fromEntries(
  Object.entries(COMMENT_ESCAPES).map(([char, command]) => [command, char])
)

/** Makes typed comment text safe inside `{…}`: comments are plain notes, so every TeX special is escaped. */
export function escapeCommentText(value: string): string {
  return value
    .replace(/\r?\n+/g, ' ')
    .replace(/[\\^~%#&{}_$]/g, (c) => COMMENT_ESCAPES[c] ?? `\\${c}`)
    .trim()
}

/** Turns stored comment text back into what the user typed. */
export function unescapeCommentText(value: string): string {
  return value.replace(
    /\\text(?:backslash|asciicircum|asciitilde)\{\}|\\([%#&{}_$])/g,
    (command, char?: string) => char ?? COMMENT_UNESCAPES[command]
  )
}

export function editCommentChange(text: string, mark: ReviewMark, value: string): TextChange | null {
  const range = commentTextRange(text, mark)
  if (!range) return null
  const escaped = escapeCommentText(value)
  return { from: range.from, to: range.to, insert: range.braced ? escaped : `{${escaped}}` }
}

/** Inserts a reply as a `\comment` right after the thread. */
export function replyChange(thread: CommentThread, author: string, value: string): TextChange {
  return { from: thread.to, to: thread.to, insert: `\\comment[id=${author}]{${escapeCommentText(value)}}` }
}

/** Resolving removes the comments but keeps highlighted text. */
export function resolveThreadChanges(thread: CommentThread): TextChange[] {
  const kept = thread.anchor.kind === 'highlight' ? thread.anchor.body.text : ''
  return [{ from: thread.from, to: thread.to, insert: kept }]
}

/** Deletes a single reply `\comment{…}` without resolving the whole thread. */
export function deleteReplyChange(docText: string, reply: ReviewMark): TextChange {
  let from = reply.from
  // Consume a single preceding space or newline gap between replies if present
  if (from > 0 && (docText[from - 1] === ' ' || docText[from - 1] === '\t')) {
    from -= 1
  }
  return { from, to: reply.to, insert: '' }
}

/**
 * Computes changes to cleanly remove a comment at or adjacent to `pos`:
 * - `'at'`: resolves the entire innermost thread covering `pos` (keeping highlighted text).
 * - `'backward'` (Backspace): removes a `\comment{…}` ending right at `pos`.
 * - `'forward'` (Delete): removes a `\comment{…}` starting right at `pos`.
 */
export function removeCommentAtPos(
  docText: string,
  pos: number,
  direction: 'at' | 'backward' | 'forward' = 'at'
): TextChange[] | null {
  const marks = scanReviewMarks(docText)
  if (direction === 'at') {
    const threads = groupCommentThreads(docText, marks)
    const covering = threads.filter((t) => pos >= t.from && pos <= t.to)
    const thread =
      covering.find((t) => t.from === pos) ??
      covering.sort((a, b) => a.to - a.from - (b.to - b.from))[0]
    return thread ? resolveThreadChanges(thread) : null
  }

  const target = marks.find((m) =>
    m.kind === 'comment' && (direction === 'backward' ? m.to === pos : m.from === pos)
  )
  if (!target) return null
  return [{ from: target.from, to: target.to, insert: '' }]
}

/** Stable colour slot (0–5) for an author id. */
export function authorSlot(id: string): number {
  let h = 0
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0
  return h % 6
}
