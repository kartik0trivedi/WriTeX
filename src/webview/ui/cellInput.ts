/** The one-line text box used to edit a table cell in place (LaTeX and Typst tables). */
import type { Text } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { diffChange } from '../../shared/editSync'

export interface EditableCell {
  /** Exact source text of the cell, `[from, to)` in the document. */
  raw: string
  from: number
  to: number
}

/** Cells on screen, so an edit can carry on after the table is redrawn. */
const cellsOnScreen = new WeakMap<Element, { from: number; open: (draft?: string) => void }>()

export function registerCell(td: Element, from: number, open: (draft?: string) => void): void {
  cellsOnScreen.set(td, { from, open })
}

/** A text box holds one line, so line breaks inside a cell are shown as spaces. */
export function cellDisplayText(raw: string): string {
  return raw.replace(/\s*\n\s*/g, ' ').trim()
}

/** Where a cell is now, or null when its own text was changed or removed meanwhile. */
export function relocateCell(
  before: string,
  after: string,
  cell: EditableCell
): { from: number; to: number } | null {
  const change = diffChange(before, after)
  const from = change.mapPos(cell.from, 1)
  const to = cell.from === cell.to ? from : change.mapPos(cell.to, -1)
  return after.slice(from, to) === cell.raw ? { from, to } : null
}

export interface CellInput {
  /** Saves the text if it was changed. Returns true when the document changed. */
  commit(): boolean
  cancel(): void
}

export function openCellInput(options: {
  view: EditorView
  input: HTMLInputElement
  cell: EditableCell
  draft?: string
  /** Shows the cell as normal text again. */
  restore: () => void
}): CellInput {
  const { view, input, cell, restore } = options
  const shown = cellDisplayText(cell.raw)
  const startDoc: Text = view.state.doc
  let done = false
  input.value = options.draft ?? shown

  const locate = () =>
    view.state.doc.eq(startDoc)
      ? { from: cell.from, to: cell.to }
      : relocateCell(startDoc.toString(), view.state.doc.toString(), cell)

  const commit = (): boolean => {
    if (done) return false
    done = true
    const value = input.value.trim()
    const at = value === shown ? null : locate()
    if (!at) {
      restore()
      return false
    }
    view.dispatch({ changes: { ...at, insert: value } })
    return true
  }

  // Redrawing the table also fires blur, in the middle of an editor update, so wait for it to end
  input.addEventListener('blur', () => {
    queueMicrotask(() => {
      if (done || !view.dom.isConnected) return
      if (!input.isConnected) {
        const at = locate()
        if (!at) {
          done = true
          return
        }
        for (const td of view.dom.querySelectorAll('td, th')) {
          const onScreen = cellsOnScreen.get(td)
          if (onScreen?.from === at.from) {
            done = true
            onScreen.open(input.value)
            return
          }
        }
      }
      commit()
    })
  })
  // Keep the editor from taking clicks inside the text box
  input.addEventListener('mousedown', (event) => event.stopPropagation())

  return {
    commit,
    cancel: () => {
      done = true
      restore()
    },
  }
}
