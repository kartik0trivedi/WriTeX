import type { TextChange } from './messages'
import type { CommentThread, ReviewKind, ReviewMark } from './review'

/**
 * Self-contained, offline Typst review helpers using the exact `@preview/zebra-mark`
 * call signatures (`#add`, `#del`, `#replace`, `#hl`, `#comment`). Works on Typst 0.12–0.15+
 * with zero network downloads; skipped if the document already imports `@preview/zebra-mark`
 * or defines `#let comment(`.
 */
export const TYPST_REVIEW_PREAMBLE = [
  '#let add(by: "", body) = text(fill: rgb("#1a7f37"), underline(body))',
  '#let del(by: "", body) = text(fill: rgb("#cf222e"), strike(body))',
  '#let replace(by: "", old, new) = { del(by: by, old); [ ]; add(by: by, new) }',
  '#let hl(by: "", body) = highlight(fill: rgb("#fff8c5"), body)',
  '#let comment(by: "", on: none, body) = if on != none { highlight(fill: rgb("#dafbe1"), on) }',
  '',
].join('\n')

export function hasTypstReviewSetup(text: string): boolean {
  return /@preview\/zebra-mark|#let\s+comment\s*\(/.test(text)
}

const REVIEW_FN_MAP: Record<string, ReviewKind> = {
  add: 'added',
  del: 'deleted',
  replace: 'replaced',
  hl: 'highlight',
  comment: 'comment',
}

function findBalanced(text: string, openPos: number, openCh: string, closeCh: string): number {
  let depth = 0
  for (let i = openPos; i < text.length; i++) {
    const ch = text[i]
    if (ch === '\\') {
      i += 1
      continue
    }
    if (ch === openCh) depth += 1
    else if (ch === closeCh) {
      depth -= 1
      if (depth === 0) return i
    }
  }
  return -1
}

function lineAtOffset(text: string, offset: number): number {
  let line = 1
  for (let i = 0; i < offset && i < text.length; i++) {
    if (text[i] === '\n') line += 1
  }
  return line
}

function parseTypstArgs(
  argsInner: string,
  argsInnerOffset: number
): {
  author?: string
  comment?: string
  on?: { from: number; to: number; text: string }
} {
  const out: {
    author?: string
    comment?: string
    on?: { from: number; to: number; text: string }
  } = {}
  const authorMatch = /\b(?:by|author)\s*:\s*"([^"]*)"/.exec(argsInner)
  if (authorMatch) out.author = authorMatch[1].trim()

  const onKey = /\bon\s*:\s*/.exec(argsInner)
  if (onKey) {
    const start = onKey.index + onKey[0].length
    if (argsInner[start] === '[') {
      const end = findBalanced(argsInner, start, '[', ']')
      if (end > start) {
        out.on = {
          from: argsInnerOffset + start,
          to: argsInnerOffset + end + 1,
          text: argsInner.slice(start + 1, end),
        }
      }
    }
  }

  const commentKey = /\b(?:comment|note)\s*:\s*/.exec(argsInner)
  if (commentKey) {
    const start = commentKey.index + commentKey[0].length
    if (argsInner[start] === '[') {
      const end = findBalanced(argsInner, start, '[', ']')
      if (end > start) out.comment = argsInner.slice(start + 1, end)
    } else if (argsInner[start] === '"') {
      const m = /^"((?:\\.|[^"\\])*)"/.exec(argsInner.slice(start))
      if (m) out.comment = m[1]
    }
  }
  return out
}

/**
 * Scans `@preview/zebra-mark` calls (`#add`, `#del`, `#replace`, `#hl`, `#comment`)
 * into WriTeX's dialect-agnostic `ReviewMark` representation.
 */
export function scanTypstReviewMarks(text: string): ReviewMark[] {
  const marks: ReviewMark[] = []
  const re = /#(add|del|replace|hl|comment)(?=[(\[])/g
  let m: RegExpExecArray | null

  while ((m = re.exec(text)) !== null) {
    const fn = m[1]
    const kind = REVIEW_FN_MAP[fn]
    const from = m.index
    let pos = from + m[0].length

    let options: { from: number; to: number; text: string } | undefined
    let author: string | undefined
    let comment: string | undefined
    let onSpan: { from: number; to: number; text: string } | undefined

    if (text[pos] === '(') {
      const closeParen = findBalanced(text, pos, '(', ')')
      if (closeParen < 0) continue
      const innerOpts = text.slice(pos + 1, closeParen)
      options = { from: pos, to: closeParen + 1, text: innerOpts }
      const parsed = parseTypstArgs(innerOpts, pos + 1)
      author = parsed.author
      comment = parsed.comment
      onSpan = parsed.on
      pos = closeParen + 1
    }

    if (text[pos] !== '[') continue
    const closeFirst = findBalanced(text, pos, '[', ']')
    if (closeFirst < 0) continue
    const first = { from: pos, to: closeFirst + 1, text: text.slice(pos + 1, closeFirst) }
    pos = closeFirst + 1

    if (kind === 'comment' && onSpan) {
      // Anchored zebra-mark comment: `#comment(by: "KT", on: [phrase])[note]`
      marks.push({
        kind: 'highlight',
        from,
        to: first.to,
        line: lineAtOffset(text, from),
        author,
        comment: first.text,
        options,
        body: onSpan,
      })
      continue
    }

    if (kind === 'replaced') {
      if (text[pos] !== '[') continue
      const closeSecond = findBalanced(text, pos, '[', ']')
      if (closeSecond < 0) continue
      const second = { from: pos, to: closeSecond + 1, text: text.slice(pos + 1, closeSecond) }
      marks.push({
        kind: 'replaced',
        from,
        to: closeSecond + 1,
        line: lineAtOffset(text, from),
        author,
        comment,
        options,
        old: first,
        body: second,
      })
      continue
    }

    marks.push({
      kind,
      from,
      to: first.to,
      line: lineAtOffset(text, from),
      author,
      comment: kind === 'comment' ? first.text : comment,
      options,
      body: first,
    })
  }

  return marks
}

export function acceptTypstMark(mark: ReviewMark): TextChange {
  switch (mark.kind) {
    case 'added':
    case 'replaced':
    case 'highlight':
      return { from: mark.from, to: mark.to, insert: mark.body.text }
    case 'deleted':
    case 'comment':
      return { from: mark.from, to: mark.to, insert: '' }
  }
}

export function rejectTypstMark(mark: ReviewMark): TextChange {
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

export function editTypstCommentChange(
  text: string,
  mark: ReviewMark,
  newComment: string
): TextChange | null {
  if (mark.kind === 'comment') {
    return { from: mark.body.from + 1, to: mark.body.to - 1, insert: newComment }
  }
  // Anchored `#comment(by: "...", on: [phrase])[note]`: comment text is in the trailing `[...]`
  if (text.startsWith('#comment', mark.from) && mark.options && text[mark.options.to] === '[') {
    const close = findBalanced(text, mark.options.to, '[', ']')
    if (close > mark.options.to) {
      return { from: mark.options.to + 1, to: close, insert: newComment }
    }
  }
  if (!mark.options) return null
  const optStart = mark.options.from + 1
  const optText = text.slice(optStart, mark.options.to - 1)
  const key = /\b(?:comment|note)\s*:\s*/.exec(optText)
  if (!key) return null
  const valStart = key.index + key[0].length
  if (optText[valStart] === '[') {
    const close = findBalanced(optText, valStart, '[', ']')
    if (close > valStart) {
      return {
        from: optStart + valStart + 1,
        to: optStart + close,
        insert: newComment,
      }
    }
  }
  return null
}

export function replyTypstChange(
  thread: CommentThread,
  authorId: string,
  replyText: string
): TextChange {
  const safe = replyText.trim()
  const prefix = authorId ? `(by: "${authorId}")` : ''
  return { from: thread.to, to: thread.to, insert: `#comment${prefix}[${safe}]` }
}

/**
 * Server-side enforcement for Typst `role === 'suggest'`: checks that the edited span
 * only introduces or modifies `@preview/zebra-mark` review calls or its import.
 */
export function isAllowedTypstSuggestEdit(prevText: string, nextText: string): boolean {
  if (prevText === nextText) return true
  let prefix = 0
  const minLen = Math.min(prevText.length, nextText.length)
  while (prefix < minLen && prevText.charCodeAt(prefix) === nextText.charCodeAt(prefix)) {
    prefix++
  }
  let prevEnd = prevText.length
  let nextEnd = nextText.length
  while (
    prevEnd > prefix &&
    nextEnd > prefix &&
    prevText.charCodeAt(prevEnd - 1) === nextText.charCodeAt(nextEnd - 1)
  ) {
    prevEnd--
    nextEnd--
  }
  const winStart = Math.max(0, prefix - 64)
  const winEnd = Math.min(nextText.length, nextEnd + 64)
  const windowSlice = nextText.slice(winStart, winEnd)
  return /#(?:add|del|replace|hl|comment)(?=[(\[])|#import\s+"@preview\/zebra-mark:/.test(
    windowSlice
  )
}
