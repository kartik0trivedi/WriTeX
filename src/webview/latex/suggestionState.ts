/**
 * Keeps suggestion markup out of the way in the visual editor. The commands around suggested
 * text are hidden, so the cursor steps over them and deleting never removes half of one.
 */
import {
  EditorSelection,
  EditorState,
  type Extension,
  Facet,
  Prec,
  StateField,
  Transaction,
  type TransactionSpec,
} from '@codemirror/state'
import { Decoration, type DecorationSet, EditorView, type KeyBinding, keymap } from '@codemirror/view'
import type { SharedDialectAdapter } from '../../shared/dialect'
import type { ReviewMark } from '../../shared/review'
import { type Suggestion, groupSuggestions, isSuggestion, markupRanges } from '../../shared/suggestions'

interface Suggestions {
  marks: ReviewMark[]
  groups: Suggestion[]
  /** Hidden markup. */
  markup: DecorationSet
}

const SUGGESTION_RE = /\\(?:added|deleted|replaced)(?![a-zA-Z@])|#(?:add|del|replace)[([]/
const EMPTY: Suggestions = { marks: [], groups: [], markup: Decoration.none }

type Dialect = Pick<SharedDialectAdapter, 'id' | 'scanReviewMarks'>

function readSuggestions(dialect: Dialect, text: string): Suggestions {
  if (!SUGGESTION_RE.test(text)) return EMPTY
  const bodyFrom = dialect.id === 'latex' ? text.indexOf('\\begin{document}') : -1
  const marks = dialect.scanReviewMarks(text).filter((m) => isSuggestion(m) && m.from > bodyFrom)
  if (marks.length === 0) return EMPTY
  const markup = marks
    .flatMap(markupRanges)
    // Markup across lines cannot be hidden, so it stays editable
    .filter((r) => !text.slice(r.from, r.to).includes('\n'))
    .map((r) => Decoration.replace({}).range(r.from, r.to))
  return { marks, groups: groupSuggestions(marks), markup: Decoration.set(markup, true) }
}

const dialectFacet = Facet.define<Dialect>()

const suggestionsField = StateField.define<Suggestions>({
  create: (state) => readSuggestions(state.facet(dialectFacet)[0], state.doc.toString()),
  update: (value, tr) =>
    tr.docChanged ? readSuggestions(tr.startState.facet(dialectFacet)[0], tr.newDoc.toString()) : value,
})

export function getSuggestions(state: EditorState): Suggestions {
  return state.field(suggestionsField, false) ?? EMPTY
}

/** The suggestion at `pos`, preferring one that contains it over one that only touches it. */
export function suggestionAt(state: EditorState, pos: number): Suggestion | undefined {
  const { groups } = getSuggestions(state)
  return (
    groups.find((g) => pos > g.from && pos < g.to) ?? groups.find((g) => pos >= g.from && pos <= g.to)
  )
}

/** Where the suggested text starts. */
export const suggestionStart = (s: Suggestion): number =>
  Math.min(s.marks[0].body.from, s.marks[0].old?.from ?? Infinity) + 1

const isUserEdit = (tr: Transaction) =>
  tr.docChanged &&
  (tr.isUserEvent('input') || tr.isUserEvent('delete') || tr.isUserEvent('move')) &&
  !tr.isUserEvent('input.writex') &&
  !tr.isUserEvent('delete.writex') &&
  !tr.isUserEvent('input.type.compose')

/** Leaves the markup of a suggestion alone unless the edit covers the whole suggestion. */
function protectMarkup(tr: Transaction): Transaction | TransactionSpec {
  if (!isUserEdit(tr)) return tr
  const { marks } = getSuggestions(tr.startState)
  if (marks.length === 0) return tr

  const changes: Array<{ from: number; to: number; insert: string }> = []
  let edits = 0
  let trimmed = false
  tr.changes.iterChanges((from, to, _fromB, _toB, inserted) => {
    edits += 1
    const kept = marks
      .filter((m) => m.from < to && m.to > from && !(m.from >= from && m.to <= to))
      .flatMap(markupRanges)
      .filter((r) => r.from < to && r.to > from)
      .sort((a, b) => a.from - b.from)
    if (kept.length === 0) {
      changes.push({ from, to, insert: inserted.toString() })
      return
    }
    trimmed = true
    const pieces: Array<{ from: number; to: number }> = []
    let pos = from
    for (const r of kept) {
      if (r.from > pos) pieces.push({ from: pos, to: r.from })
      pos = Math.max(pos, r.to)
    }
    if (pos < to) pieces.push({ from: pos, to })
    if (pieces.length === 0 && inserted.length > 0) pieces.push({ from: pos, to: pos })
    pieces.forEach((p, i) => changes.push({ ...p, insert: i === 0 ? inserted.toString() : '' }))
  })
  if (!trimmed) return tr
  const first = changes[0]
  return {
    changes,
    selection:
      edits === 1 && first ? EditorSelection.cursor(first.from + first.insert.length) : undefined,
    userEvent: tr.annotation(Transaction.userEvent),
    scrollIntoView: true,
  }
}

/** Removes suggestions whose text was just deleted, so no invisible empty command stays behind. */
function dropEmptied(dialect: Dialect, tr: Transaction): Transaction | readonly TransactionSpec[] {
  if (!isUserEdit(tr) || getSuggestions(tr.startState).marks.length === 0) return tr
  const text = tr.newDoc.toString()
  const touched: Array<{ from: number; to: number }> = []
  tr.changes.iterChanges((_fromA, _toA, from, to) => touched.push({ from, to }))
  const changes: Array<{ from: number; to: number; insert: string }> = []
  for (const mark of readSuggestions(dialect, text).marks) {
    const isEmpty = mark.body.text === '' || mark.old?.text === ''
    if (!isEmpty || !touched.some((t) => t.from <= mark.to && t.to >= mark.from)) continue
    if (changes.some((c) => mark.from < c.to)) continue
    let insert = ''
    if (mark.old && (mark.body.text || mark.old.text)) {
      // Half a replacement is left: it becomes a plain insertion or deletion
      const kept = mark.body.text ? mark.body : mark.old
      const [added, deleted] = dialect.id === 'typst' ? ['#add', '#del'] : ['\\added', '\\deleted']
      const options = mark.options ? text.slice(mark.options.from, mark.options.to) : ''
      insert = (mark.body.text ? added : deleted) + options + text.slice(kept.from, kept.to)
    }
    changes.push({ from: mark.from, to: mark.to, insert })
  }
  return changes.length ? [tr, { changes, sequential: true }] : tr
}

/** Moves the cursor over hidden markup so the key that follows acts on the text beyond it. */
function stepOverMarkup(forward: boolean) {
  return (view: EditorView): boolean => {
    const { main, ranges } = view.state.selection
    if (ranges.length > 1 || !main.empty) return false
    const { markup } = getSuggestions(view.state)
    let pos = main.head
    for (let moved = true; moved; ) {
      moved = false
      markup.between(pos, pos, (from, to) => {
        if ((forward ? from : to) !== pos) return
        pos = forward ? to : from
        moved = true
        return false
      })
    }
    if (pos !== main.head) view.dispatch({ selection: { anchor: pos } })
    return false
  }
}

const deleteKeys: KeyBinding[] = [
  ...['Backspace', 'Shift-Backspace', 'Alt-Backspace', 'Mod-Backspace', 'Ctrl-Backspace'].map(
    (key) => ({ key, run: stepOverMarkup(false) })
  ),
  ...['Delete', 'Alt-Delete', 'Mod-Delete', 'Ctrl-Delete'].map((key) => ({
    key,
    run: stepOverMarkup(true),
  })),
]

/** Wraps the dialect's suggest mode: edits are cleaned up before it runs and tidied after. */
export function suggestionMarkup(dialect: Dialect, suggestMode: Extension): Extension {
  return [
    dialectFacet.of(dialect),
    suggestionsField,
    EditorView.atomicRanges.of((view) => getSuggestions(view.state).markup),
    Prec.high(keymap.of(deleteKeys)),
    // Transaction filters run last to first
    EditorState.transactionFilter.of((tr) => dropEmptied(dialect, tr)),
    suggestMode,
    EditorState.transactionFilter.of(protectMarkup),
  ]
}
