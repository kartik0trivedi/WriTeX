/**
 * Suggest mode (track changes) for the visual editor. While it is on, typing and
 * deleting are rewritten into `changes`-package commands:
 *   typing      → \added[id=A]{…}
 *   deleting    → \deleted[id=A]{…}
 *   overwriting → \replaced[id=A]{new}{old}
 * Edits inside your own \added{…} are made directly. Edits that cannot be wrapped
 * safely (paragraph breaks, environments, unbalanced braces) are made directly too.
 */
import {
  EditorState,
  type Extension,
  StateEffect,
  StateField,
  type Transaction,
  type TransactionSpec,
} from '@codemirror/state'
import { syntaxTree } from '@codemirror/language'
import { type ReviewMark, isWrappable, scanReviewMarks } from '../../shared/review'

/** Commands whose brace arguments are prose, so tracked edits inside them stay valid LaTeX. */
const TEXT_ARG_COMMANDS = new Set([
  '\\textbf', '\\textit', '\\emph', '\\underline', '\\textsc', '\\texttt', '\\textsf', '\\textrm',
  '\\part', '\\chapter', '\\section', '\\subsection', '\\subsubsection', '\\paragraph',
  '\\part*', '\\chapter*', '\\section*', '\\subsection*', '\\subsubsection*', '\\paragraph*',
  '\\caption', '\\footnote', '\\title', '\\author', '\\item', '\\added', '\\textcolor',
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
  let node = syntaxTree(state).resolveInner(pos, 0)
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
  void node
  return true
}

export interface SuggestState {
  on: boolean
  author: string
}

export const setSuggestEffect = StateEffect.define<SuggestState>()

export const suggestField = StateField.define<SuggestState>({
  create: () => ({ on: false, author: 'ME' }),
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setSuggestEffect)) return e.value
    return value
  },
})

export function getSuggestState(state: EditorState): SuggestState {
  return state.field(suggestField, false) ?? { on: false, author: 'ME' }
}

const inBody = (mark: ReviewMark, from: number, to: number) => from > mark.body.from && to < mark.body.to

/** Computes the rewritten transaction, or null to let the edit through unchanged. */
export function rewriteForSuggest(state: EditorState, tr: Transaction): TransactionSpec | null {
  const { on, author } = getSuggestState(state)
  if (!on || !tr.docChanged) return null
  if (!tr.isUserEvent('input') && !tr.isUserEvent('delete')) return null
  if (tr.isUserEvent('input.writex') || tr.isUserEvent('input.type.compose')) return null

  const changes: Array<{ fromA: number; toA: number; text: string }> = []
  tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
    changes.push({ fromA, toA, text: inserted.toString() })
  })
  if (changes.length !== 1) return null
  const { fromA, toA, text } = changes[0]

  const doc = state.doc.toString()
  const marks = scanReviewMarks(doc)
  const opt = `[id=${author}]`

  // Inside one of my own additions: edit directly
  const ownAdded = marks.find((m) => m.kind === 'added' && m.author === author && inBody(m, fromA, toA))
  if (ownAdded) return null
  // Inside any other review mark: leave it alone
  if (marks.some((m) => fromA > m.from && toA < m.to)) {
    // Deleting inside an existing deletion just moves the cursor
    const del = marks.find((m) => m.kind === 'deleted' && inBody(m, fromA, toA))
    if (del && text === '') {
      const backward = tr.isUserEvent('delete.backward')
      return { selection: { anchor: backward ? fromA : toA }, scrollIntoView: true }
    }
    return null
  }

  const oldText = doc.slice(fromA, toA)

  // Citation keys, labels, paths, options, math and the preamble are edited directly
  if (!isProsePosition(state, fromA) || !isProsePosition(state, toA)) return null

  // Pure insertion
  if (fromA === toA) {
    // Extend my addition that ends right here (`\added[id=A]{abc}|`)
    const before = marks.find((m) => m.kind === 'added' && m.author === author && m.to === fromA)
    if (before) {
      const at = before.body.to - 1
      return {
        changes: { from: at, insert: text },
        selection: { anchor: at + text.length },
        scrollIntoView: true,
        userEvent: 'input.writex.suggest',
      }
    }
    if (!isWrappable(text)) return null
    const prefix = `\\added${opt}{`
    return {
      changes: { from: fromA, insert: `${prefix}${text}}` },
      selection: { anchor: fromA + prefix.length + text.length },
      scrollIntoView: true,
      userEvent: 'input.writex.suggest',
    }
  }

  if (!isWrappable(oldText)) return null

  // Deletion
  if (text === '') {
    const backward = tr.isUserEvent('delete.backward')
    const delPrefix = `\\deleted${opt}{`
    // Grow my deletion that starts right after this range (repeated Backspace)
    const after = marks.find((m) => m.kind === 'deleted' && m.author === author && m.from === toA)
    if (after && backward) {
      return {
        changes: { from: fromA, to: after.body.from + 1, insert: `${delPrefix}${oldText}` },
        selection: { anchor: fromA },
        scrollIntoView: true,
        userEvent: 'input.writex.suggest',
      }
    }
    // Grow my deletion that ends right before this range (repeated Delete)
    const before = marks.find((m) => m.kind === 'deleted' && m.author === author && m.to === fromA)
    if (before && !backward) {
      return {
        changes: { from: before.body.to - 1, to: toA, insert: `${oldText}}` },
        selection: { anchor: toA },
        scrollIntoView: true,
        userEvent: 'input.writex.suggest',
      }
    }
    const wrapped = `${delPrefix}${oldText}}`
    return {
      changes: { from: fromA, to: toA, insert: wrapped },
      selection: { anchor: backward ? fromA : fromA + wrapped.length },
      scrollIntoView: true,
      userEvent: 'input.writex.suggest',
    }
  }

  // Replacement (typing over a selection, paste over text)
  if (!isWrappable(text)) return null
  const prefix = `\\replaced${opt}{`
  return {
    changes: { from: fromA, to: toA, insert: `${prefix}${text}}{${oldText}}` },
    selection: { anchor: fromA + prefix.length + text.length },
    scrollIntoView: true,
    userEvent: 'input.writex.suggest',
  }
}

export function suggestMode(): Extension {
  return [
    suggestField,
    EditorState.transactionFilter.of((tr) => {
      const spec = rewriteForSuggest(tr.startState, tr)
      return spec ?? tr
    }),
  ]
}
