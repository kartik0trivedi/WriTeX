/**
 * Suggest mode (track changes) for the visual editor. While it is on, typing and
 * deleting are rewritten into `changes`-package commands:
 *   typing      → \added[id=A]{…}
 *   deleting    → \deleted[id=A]{…}
 *   overwriting → \replaced[id=A]{new}{old}
 * Edits inside your own \added{…} are made directly. Edits across paragraphs, table cells,
 * list items and headings are tracked in pieces; see `suggestCore.ts`.
 */
import type { EditorState, Extension, Transaction } from '@codemirror/state'
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import { maskComments, readBraceArg } from '../../shared/layout'
import { isHighlightable, scanReviewMarks } from '../../shared/review'
import { type SuggestDialect, type SuggestPiece, rewriteSuggestion, suggestExtension } from './suggestCore'

export {
  type SuggestState,
  awaitsMarkup,
  getSuggestState,
  setSuggestEffect,
  suggestField,
  untrackedEdit,
} from './suggestCore'

/** Commands whose brace arguments are prose, so tracked edits inside them stay valid LaTeX. */
const TEXT_ARG_COMMANDS = new Set([
  '\\textbf', '\\textit', '\\emph', '\\underline', '\\textsc', '\\texttt', '\\textsf', '\\textrm',
  '\\part', '\\chapter', '\\section', '\\subsection', '\\subsubsection', '\\paragraph',
  '\\part*', '\\chapter*', '\\section*', '\\subsection*', '\\subsubsection*', '\\paragraph*',
  '\\caption', '\\footnote', '\\title', '\\author', '\\item', '\\added', '\\highlight', '\\textcolor',
])

const MATH_NODES = new Set(['DisplayMathDollar', 'DisplayMathBracket', 'InlineMathDollar', 'InlineMathParen'])

/**
 * True when `pos` sits in running text: not in the preamble, math, an option bracket,
 * or the argument of a command such as \\cite, \\ref, \\label or \\input.
 */
export function isProsePosition(state: EditorState, pos: number): boolean {
  const doc = state.doc.toString()
  const begin = doc.indexOf('\\begin{document}')
  if (begin !== -1 && pos <= begin + '\\begin{document}'.length) return false
  // The editor parses long documents in the background, and an unread citation key would pass for
  // text. Finish the parse here, however long it takes: later edits reuse it.
  const tree = ensureSyntaxTree(state, state.doc.length, Infinity) ?? syntaxTree(state)
  const node = tree.resolveInner(pos, 0)
  for (let cur: typeof node | null = node; cur; cur = cur.parent) {
    if (MATH_NODES.has(cur.name) || cur.name === 'Comment') return false
    if (cur.name === 'BracketGroup' && pos > cur.from && pos < cur.to) return false
    if (cur.name === 'BraceGroup' && pos > cur.from && pos < cur.to) {
      // Walk back over earlier argument groups to the command this group belongs to
      let prev = cur.prevSibling
      while (prev && (prev.name === 'BraceGroup' || prev.name === 'BracketGroup')) prev = prev.prevSibling
      if (prev && prev.name === 'CommandName') {
        const cmd = doc.slice(prev.from, prev.to)
        if (!TEXT_ARG_COMMANDS.has(cmd)) return false
      }
    }
  }
  return true
}

/** Paragraph breaks, row ends, `&` and `\item`, matched at the current position. */
const STRUCTURE_RE = /\n[ \t]*\n\s*|\\\\\*?(?:[ \t]*\[[^\]]*\])?|&|\\item(?![a-zA-Z])(?:[ \t]*\[[^\]]*\])?[ \t]*|\\par(?![a-zA-Z])[ \t]*/y
const HEADING_RE = /\\(?:part|chapter|(?:sub){0,2}section|(?:sub)?paragraph)\*?(?=[ \t]*\{)/y

/** Splits text into prose and the structure between it. Structure in braces or math is not split. */
export function splitLatexPieces(text: string): SuggestPiece[] {
  const pieces: SuggestPiece[] = []
  let prose = ''
  const push = (piece: string, structure: boolean) => {
    if (piece) pieces.push({ text: piece, structure })
  }
  const structure = (piece: string) => {
    push(prose, false)
    prose = ''
    push(piece, true)
  }

  let depth = 0
  let inMath = false
  let i = 0
  while (i < text.length) {
    if (depth === 0 && !inMath) {
      STRUCTURE_RE.lastIndex = i
      const found = STRUCTURE_RE.exec(text)
      if (found) {
        structure(found[0])
        i += found[0].length
        continue
      }
      HEADING_RE.lastIndex = i
      const heading = HEADING_RE.exec(text)
      const title = heading && readBraceArg(text, i + heading[0].length)
      if (title) {
        // Track the title's text, not the heading command around it
        structure(text.slice(i, title.from + 1))
        pieces.push(...splitLatexPieces(title.text))
        structure('}')
        i = title.to
        continue
      }
    }
    const ch = text[i]
    const length = ch === '\\' && i + 1 < text.length ? 2 : 1
    if (ch === '{') depth += 1
    else if (ch === '}') depth -= 1
    else if (ch === '$') inMath = !inMath
    prose += text.slice(i, i + length)
    i += length
  }
  push(prose, false)
  return pieces
}

const latexSuggestDialect: SuggestDialect = {
  scanMarks: scanReviewMarks,
  isProse: isProsePosition,
  canTrack: (text) => isHighlightable(text) && maskComments(text) === text,
  split: splitLatexPieces,
  addedOpen: (author) => `\\added[id=${author}]{`,
  deletedOpen: (author) => `\\deleted[id=${author}]{`,
  close: '}',
  replaced: (author, newText, oldText) => {
    const start = `\\replaced[id=${author}]{${newText}`
    return { text: `${start}}{${oldText}}`, cursor: start.length }
  },
}

/** Computes the rewritten transaction, or null to let the edit through unchanged. */
export function rewriteForSuggest(state: EditorState, tr: Transaction) {
  return rewriteSuggestion(latexSuggestDialect, state, tr)
}

export function suggestMode(): Extension {
  return suggestExtension(latexSuggestDialect)
}
