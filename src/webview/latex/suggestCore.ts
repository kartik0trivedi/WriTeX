/**
 * Suggest mode (track changes), shared by LaTeX and Typst. Each dialect says how marks are
 * written and what can go inside one; this module turns edits into marks.
 *
 * An edit that spans paragraphs, table cells or list items is tracked piece by piece, and the
 * breaks between the pieces stay as they are. An edit that cannot be tracked at all is made
 * directly, with an `untrackedEdit` effect so the editor can say so.
 */
import {
  EditorSelection,
  EditorState,
  type Extension,
  Facet,
  StateEffect,
  StateField,
  type Transaction,
  type TransactionSpec,
} from '@codemirror/state'
import { type EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view'
import type { ReviewMark } from '../../shared/review'

export interface SuggestState {
  on: boolean
  author: string
}

export const setSuggestEffect = StateEffect.define<SuggestState>()

/** An edit was made without being tracked. */
export const untrackedEdit = StateEffect.define<null>()

export const suggestField = StateField.define<SuggestState>({
  create: () => ({ on: false, author: 'ME' }),
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setSuggestEffect)) return e.value
    return value
  },
})

const composingFacet = Facet.define<boolean, boolean>({ combine: (values) => values.some(Boolean) })

/** True while composed text (e.g. an accented letter) is in the document but not marked up yet. */
export function awaitsMarkup(state: EditorState): boolean {
  return state.facet(composingFacet)
}

export function getSuggestState(state: EditorState): SuggestState {
  return state.field(suggestField, false) ?? { on: false, author: 'ME' }
}

export interface SuggestPiece {
  text: string
  /** Structure such as a paragraph break or `&`, which stays outside the marks. */
  structure: boolean
}

export interface SuggestDialect {
  scanMarks(doc: string): ReviewMark[]
  /** False where markup would break the source: math, citation keys, the preamble, … */
  isProse(state: EditorState, pos: number): boolean
  /** Whether the text can go inside one mark. */
  canTrack(text: string): boolean
  split(text: string): SuggestPiece[]
  /** Text before the content of a mark; `close` ends it. */
  addedOpen(author: string): string
  deletedOpen(author: string): string
  close: string
  /** `cursor` is the offset after the new text. */
  replaced(author: string, newText: string, oldText: string): { text: string; cursor: number }
}

interface Rewrite {
  insert: string
  /** Where the cursor goes, relative to the start of `insert`. */
  cursor: number
}

function wrapPieces(dialect: SuggestDialect, text: string, open: string): Rewrite | null {
  if (text === '') return { insert: '', cursor: 0 }
  const pieces = dialect.canTrack(text) ? [{ text, structure: false }] : dialect.split(text)
  let insert = ''
  let cursor = 0
  let tracked = false
  for (const piece of pieces) {
    if (piece.structure || (pieces.length > 1 && !piece.text.trim())) {
      insert += piece.text
      cursor = insert.length
      continue
    }
    if (!dialect.canTrack(piece.text)) return null
    insert += `${open}${piece.text}`
    cursor = insert.length
    insert += dialect.close
    tracked = true
  }
  return tracked ? { insert, cursor } : null
}

/** Marks for replacing `oldText` with `newText`, or null when that cannot be tracked. */
function trackReplacement(
  dialect: SuggestDialect,
  author: string,
  oldText: string,
  newText: string
): Rewrite | null {
  if (oldText && newText && dialect.canTrack(oldText) && dialect.canTrack(newText)) {
    const { text, cursor } = dialect.replaced(author, newText, oldText)
    return { insert: text, cursor }
  }
  const deleted = wrapPieces(dialect, oldText, dialect.deletedOpen(author))
  const added = wrapPieces(dialect, newText, dialect.addedOpen(author))
  if (!deleted || !added) return null
  return { insert: deleted.insert + added.insert, cursor: deleted.insert.length + added.cursor }
}

const within = (span: { from: number; to: number } | undefined, from: number, to: number) =>
  span !== undefined && from > span.from && to < span.to
const inBody = (mark: ReviewMark, from: number, to: number) => within(mark.body, from, to)
/** Text shown struck through. */
const struck = (mark: ReviewMark) => (mark.kind === 'deleted' ? mark.body : mark.old)

/** Inside an addition, or inside any mark's markup: edited as it is. Commented text is not. */
function editedDirectly(
  dialect: SuggestDialect,
  state: EditorState,
  marks: ReviewMark[],
  from: number,
  to: number
): boolean {
  return (
    marks.some((m) => within(m, from, to) && !(m.kind === 'highlight' && inBody(m, from, to))) ||
    !dialect.isProse(state, from) ||
    !dialect.isProse(state, to)
  )
}

interface Edit {
  from: number
  to: number
  text: string
}

function editsOf(tr: Transaction): Edit[] {
  const edits: Edit[] = []
  tr.changes.iterChanges((from, to, _fromB, _toB, inserted) => {
    edits.push({ from, to, text: inserted.toString() })
  })
  return edits
}

const isComposing = (tr: Transaction) => tr.isUserEvent('input.type.compose')

/** Computes the rewritten transaction, or null to let the edit through unchanged. */
export function rewriteSuggestion(
  dialect: SuggestDialect,
  state: EditorState,
  tr: Transaction
): TransactionSpec | readonly TransactionSpec[] | null {
  const { on, author } = getSuggestState(state)
  if (!on || !tr.docChanged) return null
  if (!tr.isUserEvent('input') && !tr.isUserEvent('delete') && !tr.isUserEvent('move')) return null
  // Accented letters are tracked once they are complete: see `trackComposition`
  if (tr.isUserEvent('input.writex') || isComposing(tr)) return null

  const edits = editsOf(tr)
  const doc = state.doc.toString()
  const marks = dialect.scanMarks(doc)

  if (edits.length === 1) {
    const special = extendMark(dialect, author, marks, doc, edits[0], tr)
    if (special) return special
  }

  let untracked = false
  let changed = false
  let shift = 0
  const cursors: number[] = []
  const changes = edits.map(({ from, to, text }) => {
    let rewrite: Rewrite | null = null
    if (!editedDirectly(dialect, state, marks, from, to)) {
      rewrite = trackReplacement(dialect, author, doc.slice(from, to), text)
      if (rewrite) changed = true
      else untracked = true
    } else if (dialect.isProse(state, from) !== dialect.isProse(state, to)) {
      // From text into a formula, citation key, …
      untracked = true
    }
    const { insert, cursor } = rewrite ?? { insert: text, cursor: text.length }
    const atStart = rewrite !== null && text === '' && tr.isUserEvent('delete.backward')
    cursors.push(from + shift + (atStart ? 0 : text === '' ? insert.length : cursor))
    shift += insert.length - (to - from)
    return { from, to, insert }
  })

  if (!changed) return untracked ? [tr, { effects: untrackedEdit.of(null) }] : null
  const onePerCursor = cursors.length === 1 || cursors.length === state.selection.ranges.length
  return {
    changes,
    selection: onePerCursor
      ? EditorSelection.create(cursors.map((at) => EditorSelection.cursor(at)))
      : undefined,
    effects: untracked ? untrackedEdit.of(null) : undefined,
    scrollIntoView: true,
    userEvent: 'input.writex.suggest',
  }
}

/** Edits at the edge of my last mark grow it, so typing or holding Backspace makes one mark. */
function extendMark(
  dialect: SuggestDialect,
  author: string,
  marks: ReviewMark[],
  doc: string,
  { from, to, text }: Edit,
  tr: Transaction
): TransactionSpec | null {
  const state = tr.startState
  const mine = (m: ReviewMark, kind: ReviewMark['kind']) => m.kind === kind && m.author === author
  const backward = tr.isUserEvent('delete.backward')

  // Struck-out text stays as it was: deleting just moves the cursor, and typing goes after it
  const deletion = marks.filter((m) => within(struck(m), from, to)).pop()
  const inAddition = marks.some(
    (m) =>
      (m.kind === 'added' || m.kind === 'replaced') &&
      inBody(m, from, to) &&
      (!deletion || m.from > deletion.from)
  )
  if (deletion && !inAddition) {
    if (text === '') return { selection: { anchor: backward ? from : to }, scrollIntoView: true }
    const added = wrapPieces(dialect, text, dialect.addedOpen(author))
    if (added) {
      return {
        changes: { from: deletion.to, insert: added.insert },
        selection: { anchor: deletion.to + added.cursor },
        scrollIntoView: true,
        userEvent: 'input.writex.suggest',
      }
    }
  }
  if (editedDirectly(dialect, state, marks, from, to)) return null

  if (from === to) {
    const before = marks.find((m) => mine(m, 'added') && m.to === from)
    if (!before || !dialect.canTrack(text)) return null
    const at = before.body.to - 1
    return {
      changes: { from: at, insert: text },
      selection: { anchor: at + text.length },
      scrollIntoView: true,
      userEvent: 'input.writex.suggest',
    }
  }

  const oldText = doc.slice(from, to)
  if (text !== '' || !dialect.canTrack(oldText)) return null
  const after = marks.find((m) => mine(m, 'deleted') && m.from === to)
  if (after && backward) {
    return {
      changes: { from, to: after.body.from + 1, insert: `${dialect.deletedOpen(author)}${oldText}` },
      selection: { anchor: from },
      scrollIntoView: true,
      userEvent: 'input.writex.suggest',
    }
  }
  const before = marks.find((m) => mine(m, 'deleted') && m.to === from)
  if (before && !backward) {
    return {
      changes: { from: before.body.to - 1, to, insert: `${oldText}${dialect.close}` },
      selection: { anchor: to },
      scrollIntoView: true,
      userEvent: 'input.writex.suggest',
    }
  }
  return null
}

interface Composition {
  from: number
  to: number
  /** What the composed text replaced. */
  oldText: string
}

const compositionDone = StateEffect.define<null>()

/**
 * Accented letters and other composed input must reach the document untouched while they are
 * being typed, so remember the span and mark it up once the input method is finished.
 */
function compositionField(dialect: SuggestDialect): StateField<Composition | null> {
  return StateField.define<Composition | null>({
    create: () => null,
    update(value, tr) {
      if (tr.effects.some((e) => e.is(compositionDone) || e.is(setSuggestEffect))) return null
      if (!tr.docChanged) return value
      const edits = editsOf(tr)
      if (!isComposing(tr) || !getSuggestState(tr.startState).on || edits.length !== 1) {
        if (!value) return null
        const from = tr.changes.mapPos(value.from, 1)
        return { ...value, from, to: Math.max(from, tr.changes.mapPos(value.to, -1)) }
      }
      const [{ from, to, text }] = edits
      const doc = tr.startState.doc
      if (!value) {
        const marks = dialect.scanMarks(doc.toString())
        if (editedDirectly(dialect, tr.startState, marks, from, to)) return null
        return { from, to: from + text.length, oldText: doc.sliceString(from, to) }
      }
      const start = Math.min(from, value.from)
      const end = Math.max(to, value.to)
      return {
        from: start,
        to: tr.changes.mapPos(end, 1),
        oldText:
          doc.sliceString(start, value.from) + value.oldText + doc.sliceString(value.to, end),
      }
    },
    provide: (field) => composingFacet.from(field, (value) => value !== null),
  })
}

/** Marks up finished composed text. Exported for tests. */
export function trackComposition(
  dialect: SuggestDialect,
  state: EditorState,
  { from, to, oldText }: Composition
): TransactionSpec {
  const { author } = getSuggestState(state)
  const text = state.doc.sliceString(from, to)
  const done = compositionDone.of(null)
  if (text === oldText) return { effects: done }

  const before = dialect
    .scanMarks(state.doc.toString())
    .find((m) => m.kind === 'added' && m.author === author && m.to === from)
  const extend = before && oldText === '' && dialect.canTrack(text)
  const rewrite = extend
    ? { insert: `${text}${dialect.close}`, cursor: text.length }
    : trackReplacement(dialect, author, oldText, text)
  if (!rewrite) return { effects: [done, untrackedEdit.of(null)] }

  const start = extend ? before.body.to - 1 : from
  const cursorAtEnd = state.selection.main.empty && state.selection.main.head === to
  return {
    changes: { from: start, to, insert: rewrite.insert },
    selection: cursorAtEnd ? { anchor: start + rewrite.cursor } : undefined,
    effects: done,
    userEvent: 'input.writex.suggest',
  }
}

const COMPOSITION_SETTLE_MS = 100

export function suggestExtension(dialect: SuggestDialect): Extension {
  const composition = compositionField(dialect)
  return [
    suggestField,
    composition,
    EditorState.transactionFilter.of((tr) => rewriteSuggestion(dialect, tr.startState, tr) ?? tr),
    ViewPlugin.fromClass(
      class {
        private timer: ReturnType<typeof setTimeout> | undefined

        constructor(private readonly view: EditorView) {}

        update(update: ViewUpdate) {
          if (update.docChanged && update.state.field(composition)) this.schedule()
        }

        destroy() {
          clearTimeout(this.timer)
        }

        private schedule() {
          clearTimeout(this.timer)
          this.timer = setTimeout(() => {
            const value = this.view.state.field(composition)
            if (!value) return
            if (this.view.composing) this.schedule()
            else this.view.dispatch(trackComposition(dialect, this.view.state, value))
          }, COMPOSITION_SETTLE_MS)
        }
      }
    ),
  ]
}
