import type { EditorState, Extension } from '@codemirror/state'
import { EditorView, ViewPlugin, type ViewUpdate, keymap } from '@codemirror/view'
import type { DocumentDialect } from '../../shared/messages'
import { populateRefPickerMenu } from './refPicker'
import { KEY_HINTS, selectionReview, settleSelected } from './suggestionPopover'

let formattingDialect: DocumentDialect = 'latex'

export function setFormattingDialect(dialect: DocumentDialect): void {
  formattingDialect = dialect
}

export function getFormattingDialect(): DocumentDialect {
  return formattingDialect
}

const TYPST_WRAPPER_MAP: Record<string, [string, string]> = {
  '\\textbf{': ['*', '*'],
  '\\textit{': ['_', '_'],
  '\\emph{': ['_', '_'],
  '\\underline{': ['#underline[', ']'],
  '\\textsc{': ['#smallcaps[', ']'],
  '\\texttt{': ['`', '`'],
  '\\cite{': ['@', ''],
}

function resolveDialectWrapper(prefix: string, suffix: string): [string, string] {
  if (formattingDialect === 'typst') {
    const mapped = TYPST_WRAPPER_MAP[prefix]
    if (mapped) return mapped
  }
  return [prefix, suffix]
}

function findMatchingBracket(text: string, openPos: number): number {
  let depth = 1
  for (let i = openPos + 1; i < text.length; i++) {
    const ch = text[i]
    if (ch === '[' && !isEscaped(text, i)) depth++
    else if (ch === ']' && !isEscaped(text, i)) {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}

export interface WrapperSpan {
  openFrom: number
  openTo: number
  closeFrom: number
  closeTo: number
}

function isEscaped(text: string, index: number): boolean {
  let backslashes = 0
  for (let i = index - 1; i >= 0 && text[i] === '\\'; i--) backslashes++
  return backslashes % 2 === 1
}

function findMatchingBrace(text: string, openBracePos: number): number {
  let depth = 1
  for (let i = openBracePos + 1; i < text.length; i++) {
    const ch = text[i]
    if (ch === '{' && !isEscaped(text, i)) {
      depth++
    } else if (ch === '}' && !isEscaped(text, i)) {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}

function commandAliasesForPrefix(prefix: string): string[] | null {
  // Single-argument LaTeX command prefix like `\textbf{`, `\section{`, `\cite{`
  const match = /^(\\[a-zA-Z]+\*?)\{$/.exec(prefix)
  if (!match) return null
  const cmd = match[1]
  if (cmd === '\\textit') return ['\\textit', '\\emph']
  if (cmd === '\\emph') return ['\\emph', '\\textit']
  return [cmd]
}

/**
 * Trims leading/trailing newlines from a non-empty selection so inline formatting
 * never swallows a line break or pushes closing `}` onto an `\end{quote}` line.
 */
function normalizeInlineRange(state: EditorState, rawFrom: number, rawTo: number): { from: number; to: number } {
  let from = rawFrom
  let to = rawTo
  if (to > from) {
    const slice = state.sliceDoc(from, to)
    let lead = 0
    while (lead < slice.length && (slice[lead] === '\n' || slice[lead] === '\r')) lead++
    let trail = slice.length
    while (trail > lead && (slice[trail - 1] === '\n' || slice[trail - 1] === '\r')) trail--
    if (trail > lead) {
      from += lead
      to = rawFrom + trail
    }
  }
  return { from, to }
}

/**
 * Finds an enclosing formatting wrapper (e.g. `\textbf{...}`, `\textit{...}`, `$...$`)
 * around `[from, to]`, walking outward through any nested formatting commands.
 */
export function findEnclosingWrapper(
  state: EditorState,
  rawFrom: number,
  rawTo: number,
  rawPrefix: string,
  rawSuffix: string
): WrapperSpan | null {
  const [prefix, suffix] = resolveDialectWrapper(rawPrefix, rawSuffix)
  if (!suffix) return null
  const { from, to } = normalizeInlineRange(state, rawFrom, rawTo)
  const docLen = state.doc.length

  // Case 1: Symmetric single-character delimiter (`$...$`, `*...*`, `_..._`, `` `...` ``)
  if (
    prefix.length === 1 &&
    suffix === prefix &&
    (prefix === '$' || prefix === '*' || prefix === '_' || prefix === '`')
  ) {
    const line = state.doc.lineAt(from)
    if (state.doc.lineAt(to).number !== line.number) return null
    const text = line.text
    const relFrom = from - line.from
    const relTo = to - line.from

    const positions: number[] = []
    for (let i = 0; i < text.length; i++) {
      if (text[i] === prefix && !isEscaped(text, i)) {
        if (prefix === '$' && text[i + 1] === '$') {
          i++ // skip $$
          continue
        }
        if (prefix === '`' && text.slice(i, i + 3) === '```') {
          i += 2
          continue
        }
        positions.push(i)
      }
    }
    for (let i = 0; i + 1 < positions.length; i += 2) {
      const open = positions[i]
      const close = positions[i + 1]
      if (open <= relFrom && relTo <= close + 1) {
        return {
          openFrom: line.from + open,
          openTo: line.from + open + 1,
          closeFrom: line.from + close,
          closeTo: line.from + close + 1,
        }
      }
    }
    return null
  }

  // Case 1b: Typst bracketed function wrapper (`#underline[...]`, `#smallcaps[...]`)
  if (prefix.startsWith('#') && prefix.endsWith('[') && suffix === ']') {
    const docText = state.doc.toString()
    let searchFrom = 0
    let best: WrapperSpan | null = null
    while (searchFrom < docLen) {
      const idx = docText.indexOf(prefix, searchFrom)
      if (idx === -1 || idx > from) break
      const openBracket = idx + prefix.length - 1
      const closeBracket = findMatchingBracket(docText, openBracket)
      if (closeBracket !== -1 && idx <= from && to <= closeBracket + 1) {
        best = {
          openFrom: idx,
          openTo: openBracket + 1,
          closeFrom: closeBracket,
          closeTo: closeBracket + 1,
        }
      }
      searchFrom = idx + 1
    }
    return best
  }

  const aliases = commandAliasesForPrefix(prefix)
  if (aliases && suffix === '}') {
    // Bounded paragraph window around the selection for fast scanning
    const windowStart = Math.max(0, from - 4000)
    const windowEnd = Math.min(docLen, to + 4000)
    const chunk = state.sliceDoc(windowStart, windowEnd)
    const relFrom = from - windowStart
    const relTo = to - windowStart

    // Case 2a: Selection itself is `\cmd{...}`
    if (relTo > relFrom) {
      for (const alias of aliases) {
        const openStr = `${alias}{`
        if (
          chunk.startsWith(openStr, relFrom) &&
          relTo >= relFrom + openStr.length + 1 &&
          chunk[relTo - 1] === '}'
        ) {
          const matchClose = findMatchingBrace(chunk, relFrom + openStr.length - 1)
          if (matchClose === relTo - 1) {
            return {
              openFrom: from,
              openTo: from + openStr.length,
              closeFrom: to - 1,
              closeTo: to,
            }
          }
        }
      }
    }

    // Case 2b: Walk outward through enclosing `{...}` groups around `[relFrom, relTo]`
    let depth = 0
    for (let i = relFrom - 1; i >= 0; i--) {
      const ch = chunk[i]
      if (ch === '}' && !isEscaped(chunk, i)) {
        depth++
      } else if (ch === '{' && !isEscaped(chunk, i)) {
        if (depth > 0) {
          depth--
          continue
        }
        // Found an enclosing `{` at `i`
        const closePos = findMatchingBrace(chunk, i)
        if (closePos < 0 || closePos < relTo) {
          continue
        }
        // Check if immediately preceded by `\cmdName`
        let cmdStart = i
        if (cmdStart > 0 && chunk[cmdStart - 1] === '*') cmdStart--
        while (cmdStart > 0 && /[a-zA-Z]/.test(chunk[cmdStart - 1])) cmdStart--
        if (cmdStart > 0 && chunk[cmdStart - 1] === '\\' && !isEscaped(chunk, cmdStart - 1)) {
          const cmdName = chunk.slice(cmdStart - 1, i)
          if (aliases.includes(cmdName)) {
            return {
              openFrom: windowStart + cmdStart - 1,
              openTo: windowStart + i + 1,
              closeFrom: windowStart + closePos,
              closeTo: windowStart + closePos + 1,
            }
          }
        }
      }
    }
    return null
  }

  // Fallback for multi-arg prefixes like `\href{https://}{`
  const selected = state.sliceDoc(from, to)
  if (
    selected.startsWith(prefix) &&
    selected.endsWith(suffix) &&
    selected.length >= prefix.length + suffix.length
  ) {
    return {
      openFrom: from,
      openTo: from + prefix.length,
      closeFrom: to - suffix.length,
      closeTo: to,
    }
  }
  return null
}

/**
 * Returns true if the current primary selection is inside (or equals) the given
 * formatting wrapper.
 */
export function isFormatActive(state: EditorState, prefix: string, suffix: string): boolean {
  const { from, to } = state.selection.main
  return findEnclosingWrapper(state, from, to, prefix, suffix) !== null
}

/**
 * Checks whether the gap between an outer wrapper's opening/closing and the inner
 * selection consists solely of nested formatting wrappers (e.g. `\textbf{` / `}`),
 * meaning unwrapping the outer wrapper does not strip formatting from any sibling text.
 */
function isOnlyNestedWrappers(before: string, after: string): boolean {
  return /^(?:\\[a-zA-Z]+\*?\{|\s)*$/.test(before) && /^[\}\s]*$/.test(after)
}

/**
 * Computes the changes and updated selection for toggling `prefix`...`suffix` on the
 * primary selection. Pure function for easy unit testing.
 */
export function computeWrapToggle(
  state: EditorState,
  rawPrefix: string,
  rawSuffix: string
): {
  changes: Array<{ from: number; to: number; insert: string }>
  selection: { anchor: number; head: number }
} {
  const [prefix, suffix] = resolveDialectWrapper(rawPrefix, rawSuffix)
  const sel = state.selection.main
  const { from, to } = normalizeInlineRange(state, sel.from, sel.to)
  const wrapper = findEnclosingWrapper(state, from, to, rawPrefix, rawSuffix)

  if (wrapper) {
    const openLen = wrapper.openTo - wrapper.openFrom
    const openStr = state.sliceDoc(wrapper.openFrom, wrapper.openTo)
    const closeStr = state.sliceDoc(wrapper.closeFrom, wrapper.closeTo)

    // Case A: Collapsed cursor, exact match, selection covers wrapper, or only nested wrappers around selection -> unwrap cleanly
    const coversWhole =
      from === to ||
      (from <= wrapper.openTo && to >= wrapper.closeFrom) ||
      isOnlyNestedWrappers(
        state.sliceDoc(wrapper.openTo, from),
        state.sliceDoc(to, wrapper.closeFrom)
      )

    if (coversWhole) {
      const nextAnchor =
        from <= wrapper.openTo ? wrapper.openFrom : from - openLen
      const nextHead =
        to >= wrapper.closeFrom ? wrapper.closeFrom - openLen : to - openLen
      return {
        changes: [
          { from: wrapper.openFrom, to: wrapper.openTo, insert: '' },
          { from: wrapper.closeFrom, to: wrapper.closeTo, insert: '' },
        ],
        selection: { anchor: nextAnchor, head: nextHead },
      }
    }

    // Case B: Partial selection inside a formatted run -> split like Word / Google Docs
    const hasBefore = from > wrapper.openTo
    const hasAfter = to < wrapper.closeFrom

    if (!hasBefore && hasAfter) {
      // Selection at start of formatted run: `\textbf{|foo| bar}` -> `foo\textbf{ bar}`
      return {
        changes: [
          { from: wrapper.openFrom, to: wrapper.openTo, insert: '' },
          { from: to, to, insert: openStr },
        ],
        selection: { anchor: wrapper.openFrom, head: wrapper.openFrom + (to - from) },
      }
    }

    if (hasBefore && !hasAfter) {
      // Selection at end of formatted run: `\textbf{foo |bar|}` -> `\textbf{foo }bar`
      return {
        changes: [
          { from, to: from, insert: closeStr },
          { from: wrapper.closeFrom, to: wrapper.closeTo, insert: '' },
        ],
        selection: { anchor: from + closeStr.length, head: to + closeStr.length },
      }
    }

    // Selection in the middle: `\textbf{foo |bar| baz}` -> `\textbf{foo }bar\textbf{ baz}`
    return {
      changes: [
        { from, to: from, insert: closeStr },
        { from: to, to, insert: openStr },
      ],
      selection: { anchor: from + closeStr.length, head: to + closeStr.length },
    }
  }

  // Not currently wrapped -> wrap `[from, to]`
  const selected = state.sliceDoc(from, to)
  return {
    changes: [{ from, to, insert: `${prefix}${selected}${suffix}` }],
    selection: {
      anchor: from + prefix.length,
      head: from + prefix.length + selected.length,
    },
  }
}

/**
 * Toggles `prefix` and `suffix` around the primary selection.
 * If the selection is already inside that formatting (even nested inside other
 * formatting commands), removes it instead of nesting duplicates.
 */
export function wrapSelection(view: EditorView, prefix: string, suffix: string): boolean {
  const { changes, selection } = computeWrapToggle(view.state, prefix, suffix)
  view.dispatch({ changes, selection })
  view.focus()
  return true
}

export type BlockStyle = 'body' | 'section' | 'subsection' | 'subsubsection' | 'quote'

const BLOCK_STYLE_LABELS: Record<BlockStyle, string> = {
  body: 'Body',
  section: 'H1',
  subsection: 'H2',
  subsubsection: 'H3',
  quote: 'Quote',
}

const HEADING_RE = /^(\s*)\\(section|subsection|subsubsection)(\*?)\{([\s\S]*)\}(\s*)$/

/**
 * Finds the innermost enclosing `\begin{env}...\end{env}` among `envNames` around `pos`.
 */
function findEnclosingEnv(
  state: EditorState,
  pos: number,
  envNames: readonly string[]
): { name: string; beginFrom: number; beginTo: number; endFrom: number; endTo: number } | null {
  const doc = state.doc.toString()
  const namesPattern = envNames.join('|')
  const re = new RegExp(`\\\\(begin|end)\\{(${namesPattern})\\}`, 'g')
  const stack: Array<{ name: string; beginFrom: number; beginTo: number }> = []
  let match: RegExpExecArray | null
  while ((match = re.exec(doc)) !== null) {
    const kind = match[1]
    const name = match[2]
    const from = match.index
    const to = match.index + match[0].length
    if (kind === 'begin') {
      stack.push({ name, beginFrom: from, beginTo: to })
    } else if (stack.length > 0) {
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i].name === name) {
          const opened = stack.splice(i, 1)[0]
          if (opened.beginFrom <= pos && pos <= to) {
            return {
              name,
              beginFrom: opened.beginFrom,
              beginTo: opened.beginTo,
              endFrom: from,
              endTo: to,
            }
          }
          break
        }
      }
    }
  }
  return null
}

const TYPST_HEADING_RE = /^(\s*)(={1,3})\s+([\s\S]*)$/
const TYPST_QUOTE_RE = /^(\s*)#quote\[([\s\S]*)\](\s*)$/

/** Detects the active block style (`Body`, `H1`, `H2`, `H3`, `Quote`) at the primary selection. */
export function detectBlockStyle(state: EditorState): BlockStyle {
  const { from } = state.selection.main
  const lineText = state.doc.lineAt(from).text
  if (formattingDialect === 'typst') {
    const hm = TYPST_HEADING_RE.exec(lineText)
    if (hm) {
      return hm[2].length === 1 ? 'section' : hm[2].length === 2 ? 'subsection' : 'subsubsection'
    }
    if (TYPST_QUOTE_RE.test(lineText)) return 'quote'
    return 'body'
  }
  const m = HEADING_RE.exec(lineText)
  if (m) {
    return m[2] as 'section' | 'subsection' | 'subsubsection'
  }
  if (findEnclosingEnv(state, from, ['quote', 'quotation'])) {
    return 'quote'
  }
  return 'body'
}

/** Detects whether the primary selection sits inside a list or quote environment. */
export function detectListEnvironment(state: EditorState): 'itemize' | 'enumerate' | 'quote' | null {
  if (formattingDialect === 'typst') {
    const lineText = state.doc.lineAt(state.selection.main.from).text
    if (/^\s*-\s+/.test(lineText)) return 'itemize'
    if (/^\s*\+\s+/.test(lineText)) return 'enumerate'
    if (TYPST_QUOTE_RE.test(lineText)) return 'quote'
    return null
  }
  const env = findEnclosingEnv(state, state.selection.main.from, ['itemize', 'enumerate', 'quote', 'quotation'])
  if (!env) return null
  if (env.name === 'quotation') return 'quote'
  return env.name as 'itemize' | 'enumerate' | 'quote'
}

/**
 * Computes changes to switch the current line (or enclosing quote) to `target` block style.
 */
export function computeBlockStyleChange(
  state: EditorState,
  target: BlockStyle
): {
  changes: Array<{ from: number; to: number; insert: string }>
  selection: { anchor: number; head: number }
} | null {
  const { from, to } = normalizeInlineRange(state, state.selection.main.from, state.selection.main.to)
  const line = state.doc.lineAt(from)
  const currentStyle = detectBlockStyle(state)
  if (currentStyle === target) return null

  if (formattingDialect === 'typst') {
    const hm = TYPST_HEADING_RE.exec(line.text)
    const qm = TYPST_QUOTE_RE.exec(line.text)
    const indent = hm ? hm[1] : qm ? qm[1] : ''
    const content = hm ? hm[3].trim() : qm ? qm[2].trim() : line.text.trim()
    if (target === 'quote') {
      const body = content || state.sliceDoc(from, to)
      const inserted = `${indent}#quote[${body}]`
      const start = line.from + indent.length + '#quote['.length
      return {
        changes: [{ from: line.from, to: line.to, insert: inserted }],
        selection: { anchor: start, head: start + body.length },
      }
    }
    if (target === 'body') {
      const inserted = `${indent}${content}`
      return {
        changes: [{ from: line.from, to: line.to, insert: inserted }],
        selection: { anchor: line.from + indent.length, head: line.from + inserted.length },
      }
    }
    const eqs = target === 'section' ? '=' : target === 'subsection' ? '==' : '==='
    const prefix = `${eqs} `
    const inserted = `${indent}${prefix}${content}`
    const start = line.from + indent.length + prefix.length
    return {
      changes: [{ from: line.from, to: line.to, insert: inserted }],
      selection: { anchor: start, head: start + content.length },
    }
  }

  // If leaving a quote environment to body/heading, unwrap \begin{quote}...\end{quote} first if it's a single-line quote
  if (currentStyle === 'quote' && target !== 'quote') {
    const env = findEnclosingEnv(state, from, ['quote', 'quotation'])
    if (env) {
      const beginLine = state.doc.lineAt(env.beginFrom)
      const endLine = state.doc.lineAt(env.endTo)
      const innerRaw = state.sliceDoc(beginLine.to + 1, endLine.from).trim()
      const replacement = target === 'body' ? innerRaw : `\\${target}{${innerRaw}}`
      const selStart = target === 'body' ? beginLine.from : beginLine.from + target.length + 2
      return {
        changes: [{ from: beginLine.from, to: endLine.to, insert: replacement }],
        selection: { anchor: selStart, head: selStart + innerRaw.length },
      }
    }
  }

  // Strip any existing heading wrapper on this line
  const headingMatch = HEADING_RE.exec(line.text)
  const indent = headingMatch ? headingMatch[1] : ''
  const content = headingMatch ? headingMatch[4] : line.text.trim()

  if (target === 'quote') {
    const quoteBody = content || state.sliceDoc(from, to)
    const inserted = `\\begin{quote}\n  ${quoteBody}\n\\end{quote}`
    const bodyStart = line.from + '\\begin{quote}\n  '.length
    return {
      changes: [{ from: line.from, to: line.to, insert: inserted }],
      selection: { anchor: bodyStart, head: bodyStart + quoteBody.length },
    }
  }

  if (target === 'body') {
    const inserted = `${indent}${content}`
    return {
      changes: [{ from: line.from, to: line.to, insert: inserted }],
      selection: { anchor: line.from + indent.length, head: line.from + inserted.length },
    }
  }

  // Heading target (section / subsection / subsubsection)
  const prefix = `\\${target}{`
  const inserted = `${indent}${prefix}${content}}`
  const textStart = line.from + indent.length + prefix.length
  return {
    changes: [{ from: line.from, to: line.to, insert: inserted }],
    selection: { anchor: textStart, head: textStart + content.length },
  }
}

const CLEARABLE_INLINE_COMMANDS = [
  '\\textbf{',
  '\\textit{',
  '\\emph{',
  '\\underline{',
  '\\texttt{',
  '\\textsc{',
] as const

/**
 * Strips all inline formatting wrappers (`\textbf`, `\textit`, `\emph`, `\underline`,
 * `\texttt`, `\textsc`) enclosing or nested inside the current selection.
 */
export function computeClearFormatting(state: EditorState): {
  changes: Array<{ from: number; to: number; insert: string }>
  selection: { anchor: number; head: number }
} | null {
  let working = state
  let changed = false

  // 1. Iteratively unwrap enclosing inline formatting commands around the selection
  for (let guard = 0; guard < 12; guard++) {
    let found = false
    for (const prefix of CLEARABLE_INLINE_COMMANDS) {
      if (isFormatActive(working, prefix, '}')) {
        const step = computeWrapToggle(working, prefix, '}')
        working = working.update(step).state
        changed = true
        found = true
        break
      }
    }
    if (!found) break
  }

  // 2. Also strip any inline formatting commands nested *inside* the selected text
  const { from, to } = normalizeInlineRange(working, working.selection.main.from, working.selection.main.to)
  if (to > from) {
    let inner = working.sliceDoc(from, to)
    let stripped = inner
    const innerRe = /\\(?:textbf|textit|emph|underline|texttt|textsc)\{([^{}]*)\}/g
    for (let pass = 0; pass < 8; pass++) {
      const next = stripped.replace(innerRe, '$1')
      if (next === stripped) break
      stripped = next
    }
    if (stripped !== inner) {
      working = working.update({
        changes: { from, to, insert: stripped },
        selection: { anchor: from, head: from + stripped.length },
      }).state
      changed = true
    }
  }

  if (!changed) return null
  return {
    changes: [{ from: 0, to: state.doc.length, insert: working.doc.toString() }],
    selection: {
      anchor: working.selection.main.anchor,
      head: working.selection.main.head,
    },
  }
}

function insertEnvBlock(view: EditorView, before: string, after: string): void {
  const { from, to } = normalizeInlineRange(view.state, view.state.selection.main.from, view.state.selection.main.to)
  const selected = view.state.sliceDoc(from, to)
  const needsLeadingNewline = from > 0 && view.state.sliceDoc(from - 1, from) !== '\n'
  const prefix = (needsLeadingNewline ? '\n' : '') + before
  const insert = `${prefix}${selected}${after}`
  view.dispatch({
    changes: { from, to, insert },
    selection: {
      anchor: from + prefix.length,
      head: from + prefix.length + selected.length,
    },
    scrollIntoView: true,
  })
  view.focus()
}

export const formattingKeymap = keymap.of([
  { key: 'Mod-b', run: (view) => wrapSelection(view, '\\textbf{', '}') },
  { key: 'Mod-i', run: (view) => wrapSelection(view, '\\textit{', '}') },
  { key: 'Mod-m', run: (view) => wrapSelection(view, '$', '$') },
  { key: 'Mod-e', run: (view) => wrapSelection(view, '\\texttt{', '}') },
])

// Crisp 15x15 monochrome SVG icons matching the pill floating bar aesthetic
const FLOAT_ICONS = {
  chevron:
    '<svg class="wx-chevron" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3 4.5 6 7.5 9 4.5"/></svg>',
  bold:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 3h4a2.5 2.5 0 0 1 0 5h-4V3zm0 5h4.5a2.5 2.5 0 0 1 0 5H4.5V8z"/></svg>',
  italic:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M6.5 3h5M4.5 13h5M9.5 3l-3 10"/></svg>',
  underline:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M4.5 3v4.5a3.5 3.5 0 0 0 7 0V3M3.5 13.5h9"/></svg>',
  code:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M5.5 3.5c-1.2 0-1.5.7-1.5 1.8v1.4c0 .7-.4 1.3-1 1.3.6 0 1 .6 1 1.3v1.4c0 1.1.3 1.8 1.5 1.8M10.5 3.5c1.2 0 1.5.7 1.5 1.8v1.4c0 .7.4 1.3 1 1.3-.6 0-1 .6-1 1.3v1.4c0 1.1-.3 1.8-1.5 1.8"/></svg>',
  math:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"><path d="M11.5 3.5h-7L9 8l-4.5 4.5h7"/></svg>',
  list:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M2.5 3.5h1v2.5M2.5 6h1.5M2.5 10.5h1.5l-1.5 2h1.5M6.5 4.5h7M6.5 8.5h7M6.5 12h7"/></svg>',
  ref:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5.5 3v10M10.5 3v10M3 6h10M3 10h10"/></svg>',
  link:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round"><path d="M6.5 9.5a2.8 2.8 0 0 0 4 0l2-2a2.8 2.8 0 0 0-4-4l-1 1"/><path d="M9.5 6.5a2.8 2.8 0 0 0-4 0l-2 2a2.8 2.8 0 0 0 4 4l1-1"/></svg>',
  comment:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"><path d="M2.8 4.2A2.2 2.2 0 0 1 5 2h6a2.2 2.2 0 0 1 2.2 2.2v5.1A2.2 2.2 0 0 1 11 11.5H6.5L3.3 14v-2.5h-.1A2.2 2.2 0 0 1 2.8 9.3V4.2z"/></svg>',
}

let commentAction: ((view: EditorView) => void) | null = null

/** Set by main.ts: adds a comment (review note) for the current selection. */
export function setCommentAction(fn: (view: EditorView) => void): void {
  commentAction = fn
}

export function floatingToolbarExtension(): Extension {
  return ViewPlugin.fromClass(
    class {
      readonly dom: HTMLDivElement
      private readonly openMenus = new Set<HTMLElement>()
      private readonly blockLabel: HTMLSpanElement
      private readonly blockBtn: HTMLButtonElement
      private readonly blockItems: Array<{ style: BlockStyle; btn: HTMLButtonElement }> = []
      private readonly formatButtons: Array<{ prefix: string; suffix: string; btn: HTMLButtonElement }> = []
      private readonly listTrigger: HTMLButtonElement
      private readonly listItems: Array<{ env: 'itemize' | 'enumerate' | 'quote'; btn: HTMLButtonElement }> = []
      private readonly refTrigger: HTMLButtonElement
      private readonly linkTrigger: HTMLButtonElement
      private readonly reviewZone: HTMLSpanElement
      private readonly acceptBtn: HTMLButtonElement
      private readonly rejectBtn: HTMLButtonElement
      private readonly onDocMouseDown: (e: MouseEvent) => void
      private readonly onShellMove = () => this.scheduleReposition()
      private shell: HTMLElement | null = null
      private shellResize?: ResizeObserver
      private destroyed = false

      constructor(private readonly view: EditorView) {
        this.dom = document.createElement('div')
        this.dom.className = 'wx-floating-toolbar'
        this.dom.setAttribute('role', 'toolbar')
        this.dom.setAttribute('aria-label', 'Formatting toolbar')

        const closeMenus = (except?: HTMLElement) => {
          for (const menu of this.openMenus) {
            if (menu !== except) menu.classList.remove('wx-float-menu-open')
          }
        }

        const createDropdown = (
          trigger: HTMLButtonElement,
          menu: HTMLDivElement
        ): HTMLDivElement => {
          const wrap = document.createElement('div')
          wrap.className = 'wx-float-dropdown'
          this.openMenus.add(menu)
          trigger.addEventListener('mousedown', (event) => {
            event.preventDefault()
            const opening = !menu.classList.contains('wx-float-menu-open')
            closeMenus(menu)
            menu.classList.toggle('wx-float-menu-open', opening)
          })
          wrap.append(trigger, menu)
          return wrap
        }

        const createMenuItem = (
          label: string,
          hint: string,
          onSelect: () => void,
          extraClass?: string
        ): HTMLButtonElement => {
          const item = document.createElement('button')
          item.type = 'button'
          item.className = extraClass ? `wx-float-menu-item ${extraClass}` : 'wx-float-menu-item'
          item.innerHTML = `<span>${label}</span><span class="wx-float-menu-hint">${hint}</span>`
          item.addEventListener('mousedown', (event) => {
            event.preventDefault()
            closeMenus()
            onSelect()
          })
          return item
        }

        const createSep = () => {
          const sep = document.createElement('span')
          sep.className = 'wx-tb-sep'
          return sep
        }

        const createIconBtn = (
          svg: string,
          title: string,
          onClick: () => void
        ): HTMLButtonElement => {
          const btn = document.createElement('button')
          btn.type = 'button'
          btn.className = 'wx-tb-btn wx-float-icon-btn'
          btn.title = title
          btn.setAttribute('aria-label', title)
          btn.setAttribute('aria-pressed', 'false')
          btn.innerHTML = `<span class="wx-icon">${svg}</span>`
          btn.addEventListener('mousedown', (event) => {
            event.preventDefault()
            closeMenus()
            onClick()
          })
          return btn
        }

        // --- Zone 1: Block Style + Inline Typography ---
        this.blockBtn = document.createElement('button')
        this.blockBtn.type = 'button'
        this.blockBtn.className = 'wx-tb-btn wx-float-block-btn'
        this.blockBtn.title = 'Block style (Body, Heading, Quote)'
        this.blockLabel = document.createElement('span')
        this.blockLabel.textContent = 'Body'
        this.blockBtn.append(this.blockLabel)
        this.blockBtn.insertAdjacentHTML('beforeend', FLOAT_ICONS.chevron)

        const blockMenu = document.createElement('div')
        blockMenu.className = 'wx-float-menu'
        const blockChoices: Array<{ style: BlockStyle; label: string; hint: string; cls?: string }> = [
          { style: 'body', label: 'Body', hint: 'Normal' },
          { style: 'section', label: 'Heading 1', hint: '\\section', cls: 'wx-menu-h1' },
          { style: 'subsection', label: 'Heading 2', hint: '\\subsection', cls: 'wx-menu-h2' },
          { style: 'subsubsection', label: 'Heading 3', hint: '\\subsubsection', cls: 'wx-menu-h3' },
          { style: 'quote', label: 'Quote', hint: 'quote', cls: 'wx-menu-quote' },
        ]
        for (const choice of blockChoices) {
          const item = createMenuItem(
            choice.label,
            choice.hint,
            () => {
              const change = computeBlockStyleChange(this.view.state, choice.style)
              if (change) {
                this.view.dispatch(change)
              }
              this.view.focus()
            },
            choice.cls
          )
          this.blockItems.push({ style: choice.style, btn: item })
          blockMenu.appendChild(item)
        }
        const blockDropdown = createDropdown(this.blockBtn, blockMenu)

        const boldBtn = createIconBtn(FLOAT_ICONS.bold, 'Bold (Cmd/Ctrl+B)', () =>
          wrapSelection(this.view, '\\textbf{', '}')
        )
        const italicBtn = createIconBtn(FLOAT_ICONS.italic, 'Italic (Cmd/Ctrl+I)', () =>
          wrapSelection(this.view, '\\textit{', '}')
        )
        const underlineBtn = createIconBtn(FLOAT_ICONS.underline, 'Underline (\\underline)', () =>
          wrapSelection(this.view, '\\underline{', '}')
        )

        // Small chevron next to U for Small Caps & Clear Formatting
        const styleExtraBtn = document.createElement('button')
        styleExtraBtn.type = 'button'
        styleExtraBtn.className = 'wx-tb-btn wx-float-caret-btn'
        styleExtraBtn.title = 'More text styles & clear formatting'
        styleExtraBtn.setAttribute('aria-label', 'More text styles')
        styleExtraBtn.innerHTML = FLOAT_ICONS.chevron
        const styleExtraMenu = document.createElement('div')
        styleExtraMenu.className = 'wx-float-menu'
        styleExtraMenu.append(
          createMenuItem('Small Caps', '\\textsc', () => wrapSelection(this.view, '\\textsc{', '}')),
          createMenuItem('Clear formatting', 'Reset', () => {
            const cleared = computeClearFormatting(this.view.state)
            if (cleared) this.view.dispatch(cleared)
            this.view.focus()
          })
        )
        const styleExtraDropdown = createDropdown(styleExtraBtn, styleExtraMenu)

        const codeBtn = createIconBtn(FLOAT_ICONS.code, 'Inline Code (Cmd/Ctrl+E)', () =>
          wrapSelection(this.view, '\\texttt{', '}')
        )
        const mathBtn = createIconBtn(FLOAT_ICONS.math, 'Inline Math (Cmd/Ctrl+M)', () =>
          wrapSelection(this.view, '$', '$')
        )

        this.formatButtons.push(
          { prefix: '\\textbf{', suffix: '}', btn: boldBtn },
          { prefix: '\\textit{', suffix: '}', btn: italicBtn },
          { prefix: '\\underline{', suffix: '}', btn: underlineBtn },
          { prefix: '\\texttt{', suffix: '}', btn: codeBtn },
          { prefix: '$', suffix: '$', btn: mathBtn }
        )

        // --- Zone 2: Lists / Quote + Links / Citations ---
        this.listTrigger = document.createElement('button')
        this.listTrigger.type = 'button'
        this.listTrigger.className = 'wx-tb-btn wx-float-combo-btn'
        this.listTrigger.title = 'Lists & Quote'
        this.listTrigger.setAttribute('aria-label', 'Lists and Quote')
        this.listTrigger.innerHTML = `<span class="wx-icon">${FLOAT_ICONS.list}</span>${FLOAT_ICONS.chevron}`

        const listMenu = document.createElement('div')
        listMenu.className = 'wx-float-menu'
        const bulletItem = createMenuItem('Bulleted List', 'itemize', () =>
          insertEnvBlock(this.view, '\\begin{itemize}\n  \\item ', '\n\\end{itemize}')
        )
        const enumItem = createMenuItem('Numbered List', 'enumerate', () =>
          insertEnvBlock(this.view, '\\begin{enumerate}\n  \\item ', '\n\\end{enumerate}')
        )
        const quoteItem = createMenuItem('Block Quote', 'quote', () => {
          const change = computeBlockStyleChange(this.view.state, 'quote')
          if (change) this.view.dispatch(change)
          this.view.focus()
        })
        this.listItems.push(
          { env: 'itemize', btn: bulletItem },
          { env: 'enumerate', btn: enumItem },
          { env: 'quote', btn: quoteItem }
        )
        listMenu.append(bulletItem, enumItem, quoteItem)
        const listDropdown = createDropdown(this.listTrigger, listMenu)

        this.refTrigger = document.createElement('button')
        this.refTrigger.type = 'button'
        this.refTrigger.className = 'wx-tb-btn wx-float-combo-btn'
        this.refTrigger.title = 'Cross-Reference (\\ref / \\eqref) & Add Label (\\label)'
        this.refTrigger.setAttribute('aria-label', 'Cross-Reference and Label')
        this.refTrigger.innerHTML = `<span class="wx-icon">${FLOAT_ICONS.ref}</span>${FLOAT_ICONS.chevron}`

        const refMenu = document.createElement('div')
        refMenu.className = 'wx-float-menu wx-ref-popover'
        const refWrap = document.createElement('div')
        refWrap.className = 'wx-float-dropdown'
        this.openMenus.add(refMenu)
        this.refTrigger.addEventListener('mousedown', (event) => {
          event.preventDefault()
          const opening = !refMenu.classList.contains('wx-float-menu-open')
          closeMenus(refMenu)
          if (opening) {
            populateRefPickerMenu(refMenu, this.view, () => closeMenus())
          }
          refMenu.classList.toggle('wx-float-menu-open', opening)
        })
        refWrap.append(this.refTrigger, refMenu)

        this.linkTrigger = document.createElement('button')
        this.linkTrigger.type = 'button'
        this.linkTrigger.className = 'wx-tb-btn wx-float-combo-btn'
        this.linkTrigger.title = 'Citation or Hyperlink'
        this.linkTrigger.setAttribute('aria-label', 'Citation or Hyperlink')
        this.linkTrigger.innerHTML = `<span class="wx-icon">${FLOAT_ICONS.link}</span>${FLOAT_ICONS.chevron}`

        const linkMenu = document.createElement('div')
        linkMenu.className = 'wx-float-menu'
        linkMenu.append(
          createMenuItem('Citation', '\\cite', () => wrapSelection(this.view, '\\cite{', '}')),
          createMenuItem('Hyperlink', '\\href', () => wrapSelection(this.view, '\\href{https://}{', '}'))
        )
        const linkDropdown = createDropdown(this.linkTrigger, linkMenu)

        // --- Zone 3: Review / Comment ---
        const commentBtn = createIconBtn(
          FLOAT_ICONS.comment,
          'Add Comment (changes package \\highlight)',
          () => commentAction?.(this.view)
        )

        // Shown when the selection contains suggestions
        const createReviewBtn = (cls: string, accept: boolean): HTMLButtonElement => {
          const btn = document.createElement('button')
          btn.type = 'button'
          btn.className = `wx-tb-btn ${cls}`
          btn.addEventListener('mousedown', (event) => {
            event.preventDefault()
            closeMenus()
            settleSelected(this.view, accept)
          })
          return btn
        }
        this.acceptBtn = createReviewBtn('wx-float-accept', true)
        this.rejectBtn = createReviewBtn('wx-float-reject', false)
        this.reviewZone = document.createElement('span')
        this.reviewZone.className = 'wx-float-review'
        this.reviewZone.hidden = true
        this.reviewZone.append(createSep(), this.acceptBtn, this.rejectBtn)

        this.dom.append(
          blockDropdown,
          boldBtn,
          italicBtn,
          underlineBtn,
          styleExtraDropdown,
          codeBtn,
          mathBtn,
          createSep(),
          listDropdown,
          refWrap,
          linkDropdown,
          createSep(),
          commentBtn,
          this.reviewZone
        )

        this.onDocMouseDown = (event: MouseEvent) => {
          if (!this.dom.contains(event.target as Node)) {
            closeMenus()
          }
        }
        document.addEventListener('mousedown', this.onDocMouseDown)
        document.body.appendChild(this.dom)
        // The editor is attached to the page only after its plugins are created
        requestAnimationFrame(() => this.followShell())
      }

      private syncActiveStates(): void {
        const state = this.view.state

        // Block style label & active item
        const blockStyle = detectBlockStyle(state)
        this.blockLabel.textContent = BLOCK_STYLE_LABELS[blockStyle]
        this.blockBtn.classList.toggle('wx-active', blockStyle !== 'body')
        for (const { style, btn } of this.blockItems) {
          btn.classList.toggle('wx-active', style === blockStyle)
        }

        // Inline format toggles
        for (const { prefix, suffix, btn } of this.formatButtons) {
          const active = isFormatActive(state, prefix, suffix)
          btn.classList.toggle('wx-active', active)
          btn.setAttribute('aria-pressed', active ? 'true' : 'false')
        }

        // List / quote indicator
        const activeEnv = detectListEnvironment(state)
        this.listTrigger.classList.toggle('wx-active', activeEnv !== null)
        for (const { env, btn } of this.listItems) {
          btn.classList.toggle('wx-active', env === activeEnv)
        }

        // Ref / Label indicator
        const refActive =
          isFormatActive(state, '\\ref{', '}') ||
          isFormatActive(state, '\\eqref{', '}') ||
          isFormatActive(state, '\\label{', '}')
        this.refTrigger.classList.toggle('wx-active', refActive)

        // Link / Cite indicator
        const linkActive =
          isFormatActive(state, '\\cite{', '}') ||
          isFormatActive(state, '\\href{https://}{', '}')
        this.linkTrigger.classList.toggle('wx-active', linkActive)

        // Suggestions in the selection
        const review = selectionReview(state)
        this.reviewZone.hidden = review.count === 0
        this.acceptBtn.hidden = !review.accept
        const what = review.count === 1 ? 'the suggestion' : `all ${review.count} suggestions`
        const label = (btn: HTMLButtonElement, glyph: string, verb: string, keys: string) => {
          btn.textContent = `${glyph} ${verb} ${review.count}`
          btn.title = `${verb} ${what} in the selection (${keys})`
          btn.setAttribute('aria-label', btn.title)
        }
        label(this.acceptBtn, '✓', 'Accept', KEY_HINTS.accept)
        label(this.rejectBtn, '✕', review.rejectLabel, KEY_HINTS.reject)

        document.dispatchEvent(new CustomEvent('writex-format-state'))
      }

      update(update: ViewUpdate) {
        if (update.selectionSet || update.docChanged) {
          this.syncActiveStates()
        }
        if (
          update.selectionSet ||
          update.docChanged ||
          update.geometryChanged ||
          update.focusChanged
        ) {
          this.scheduleReposition()
        }
      }

      /** Follows the selection when the page scrolls or a side panel (outline) opens. */
      private followShell() {
        if (this.destroyed) return
        this.shell = this.view.dom.closest<HTMLElement>('.writex-shell')
        if (!this.shell) return
        this.shell.addEventListener('scroll', this.onShellMove, { passive: true })
        this.shellResize = new ResizeObserver(this.onShellMove)
        this.shellResize.observe(this.shell)
      }

      private hideToolbar() {
        this.dom.classList.remove('wx-visible')
        for (const menu of this.openMenus) {
          menu.classList.remove('wx-float-menu-open')
        }
      }

      private scheduleReposition() {
        const sel = this.view.state.selection.main
        const focusInside = this.dom.contains(document.activeElement)
        if (sel.empty || (!this.view.hasFocus && !focusInside)) {
          this.hideToolbar()
          return
        }

        this.view.requestMeasure({
          read: (view) => {
            const current = view.state.selection.main
            if (current.empty || (!view.hasFocus && !this.dom.contains(document.activeElement))) return null
            const startCoords = view.coordsAtPos(current.from)
            const endCoords = view.coordsAtPos(current.to)
            if (!startCoords || !endCoords) return null
            return { startCoords, endCoords }
          },
          write: (coords) => {
            if (!coords) {
              this.hideToolbar()
              return
            }
            const midX = (coords.startCoords.left + coords.endCoords.right) / 2
            const topY = Math.min(coords.startCoords.top, coords.endCoords.top)

            const toolbarHalf = Math.max(140, this.dom.offsetWidth / 2 + 12)
            const clampedX = Math.max(
              toolbarHalf,
              Math.min(window.innerWidth - toolbarHalf, midX)
            )
            const clampedY = Math.max(52, topY)

            this.dom.style.left = `${clampedX}px`
            this.dom.style.top = `${clampedY}px`
            this.dom.classList.add('wx-visible')
          },
        })
      }

      destroy() {
        this.destroyed = true
        this.shellResize?.disconnect()
        this.shell?.removeEventListener('scroll', this.onShellMove)
        document.removeEventListener('mousedown', this.onDocMouseDown)
        this.dom.remove()
      }
    }
  )
}
