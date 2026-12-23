/**
 * Suggest mode (track changes) for Typst visual editing using `@preview/zebra-mark`:
 *   typing      → #add(author: "ID")[…]
 *   deleting    → #del(author: "ID")[…]
 *   overwriting → #replace(author: "ID")[old][new]
 * Edits inside your own #add[…] are made directly. Edits that cannot be wrapped safely
 * (paragraph breaks, unbalanced brackets, math, code, or #set/#import lines) are made directly.
 */
import { syntaxTree } from '@codemirror/language'
import { EditorState, type Extension, type Transaction, type TransactionSpec } from '@codemirror/state'
import type { ReviewMark } from '../../shared/review'
import { typstSharedDialect } from '../../shared/typstDialect'
import { scanTypstReviewMarks } from '../../shared/typstReview'
import { getSuggestState, suggestField } from '../latex/suggestMode'

const NON_PROSE_NODES = new Set([
  'Equation',
  'Raw',
  'LineComment',
  'BlockComment',
  'Label',
  'Ref',
  'Link',
  'ModuleImport',
  'ModuleInclude',
  'SetRule',
  'ShowRule',
  'LetBinding',
])

export function isTypstProsePosition(state: EditorState, pos: number): boolean {
  const line = state.doc.lineAt(Math.min(pos, state.doc.length))
  if (/^\s*#(?:import|include|set|show|let)\b/.test(line.text)) return false

  const node = syntaxTree(state).resolveInner(pos, 0)
  for (let cur: typeof node | null = node; cur; cur = cur.parent) {
    if (NON_PROSE_NODES.has(cur.name)) return false
  }
  return true
}

const inBody = (mark: ReviewMark, from: number, to: number) =>
  from > mark.body.from && to < mark.body.to

export function rewriteTypstForSuggest(
  state: EditorState,
  tr: Transaction
): TransactionSpec | null {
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
  const marks = scanTypstReviewMarks(doc)
  const opt = author ? `(author: "${author}")` : ''

  // Inside one of my own additions: edit directly
  const ownAdded = marks.find(
    (m) => m.kind === 'added' && m.author === author && inBody(m, fromA, toA)
  )
  if (ownAdded) return null

  // Inside any other review mark: leave it alone (or move cursor if deleting inside #del)
  if (marks.some((m) => fromA > m.from && toA < m.to)) {
    const del = marks.find((m) => m.kind === 'deleted' && inBody(m, fromA, toA))
    if (del && text === '') {
      const backward = tr.isUserEvent('delete.backward')
      return { selection: { anchor: backward ? fromA : toA }, scrollIntoView: true }
    }
    return null
  }

  const oldText = doc.slice(fromA, toA)

  if (!isTypstProsePosition(state, fromA) || !isTypstProsePosition(state, toA)) return null

  // Pure insertion
  if (fromA === toA) {
    const before = marks.find(
      (m) => m.kind === 'added' && m.author === author && m.to === fromA
    )
    if (before) {
      const at = before.body.to - 1
      return {
        changes: { from: at, insert: text },
        selection: { anchor: at + text.length },
        scrollIntoView: true,
        userEvent: 'input.writex.suggest',
      }
    }
    if (!typstSharedDialect.isWrappable(text)) return null
    const prefix = `#add${opt}[`
    return {
      changes: { from: fromA, insert: `${prefix}${text}]` },
      selection: { anchor: fromA + prefix.length + text.length },
      scrollIntoView: true,
      userEvent: 'input.writex.suggest',
    }
  }

  if (!typstSharedDialect.isWrappable(oldText)) return null

  // Deletion
  if (text === '') {
    const backward = tr.isUserEvent('delete.backward')
    const delPrefix = `#del${opt}[`
    // Grow my deletion starting right after this range (repeated Backspace)
    const after = marks.find(
      (m) => m.kind === 'deleted' && m.author === author && m.from === toA
    )
    if (after && backward) {
      return {
        changes: { from: fromA, to: after.body.from + 1, insert: `${delPrefix}${oldText}` },
        selection: { anchor: fromA },
        scrollIntoView: true,
        userEvent: 'input.writex.suggest',
      }
    }
    // Grow my deletion ending right before this range (repeated Delete)
    const before = marks.find(
      (m) => m.kind === 'deleted' && m.author === author && m.to === fromA
    )
    if (before && !backward) {
      return {
        changes: { from: before.body.to - 1, to: toA, insert: `${oldText}]` },
        selection: { anchor: toA },
        scrollIntoView: true,
        userEvent: 'input.writex.suggest',
      }
    }
    const wrapped = `${delPrefix}${oldText}]`
    return {
      changes: { from: fromA, to: toA, insert: wrapped },
      selection: { anchor: backward ? fromA : fromA + wrapped.length },
      scrollIntoView: true,
      userEvent: 'input.writex.suggest',
    }
  }

  // Replacement (typing over selection)
  if (!typstSharedDialect.isWrappable(text)) return null
  const prefix = `#replace${opt}[${oldText}][`
  return {
    changes: { from: fromA, to: toA, insert: `${prefix}${text}]` },
    selection: { anchor: fromA + prefix.length + text.length },
    scrollIntoView: true,
    userEvent: 'input.writex.suggest',
  }
}

export function typstSuggestMode(): Extension {
  return [
    suggestField,
    EditorState.transactionFilter.of((tr) => {
      const spec = rewriteTypstForSuggest(tr.startState, tr)
      return spec ?? tr
    }),
  ]
}
