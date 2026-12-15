import { type EditorView, WidgetType } from '@codemirror/view'
import { removeCommentAtPos } from '../../shared/review'

let includeOpener: ((command: string, target: string) => void) | null = null

/** Set by main.ts: asks the host to open an `\input`/`\include` target. */
export function setIncludeOpener(fn: (command: string, target: string) => void): void {
  includeOpener = fn
}

/** Small author-coloured chip for `\comment{…}` and commented `\highlight`. */
export class ReviewNoteWidget extends WidgetType {
  constructor(
    readonly author: string,
    readonly text: string,
    readonly nodeFrom: number
  ) {
    super()
  }

  eq(other: ReviewNoteWidget): boolean {
    return other.author === this.author && other.text === this.text && other.nodeFrom === this.nodeFrom
  }

  toDOM(view: EditorView): HTMLElement {
    const span = document.createElement('span')
    span.className = 'wx-rv-note'
    span.dataset.author = this.author
    span.title = `${this.author ? `${this.author}: ` : ''}${this.text}`
    const who = document.createElement('b')
    who.textContent = this.author || '✎'
    const body = document.createElement('span')
    body.textContent = this.text.length > 60 ? `${this.text.slice(0, 57)}…` : this.text
    const del = document.createElement('button')
    del.type = 'button'
    del.className = 'wx-rv-note-del'
    del.textContent = '×'
    del.title = 'Remove comment'
    del.setAttribute('aria-label', 'Remove comment')
    del.addEventListener('mousedown', (event) => {
      event.preventDefault()
      event.stopPropagation()
      const changes = removeCommentAtPos(view.state.doc.toString(), this.nodeFrom, 'at')
      if (changes && changes.length > 0) {
        view.dispatch({ changes, userEvent: 'delete.writex.comment' })
      }
      view.focus()
    })
    span.append(who, body, del)
    span.addEventListener('mousedown', (event) => {
      event.preventDefault()
      view.dispatch({ selection: { anchor: this.nodeFrom }, scrollIntoView: true })
      view.focus()
    })
    return span
  }

  ignoreEvent(): boolean {
    return true
  }
}

/** Chip for `\input{…}` / `\include{…}` with an Open button. */
export class IncludeWidget extends WidgetType {
  constructor(
    readonly command: string,
    readonly target: string,
    readonly nodeFrom: number
  ) {
    super()
  }

  eq(other: IncludeWidget): boolean {
    return other.command === this.command && other.target === this.target && other.nodeFrom === this.nodeFrom
  }

  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement('span')
    wrap.className = 'wx-include'
    const label = document.createElement('span')
    label.className = 'wx-include-label'
    label.textContent = `${this.command.slice(1)} · ${this.target}`
    label.title = 'Click to edit the path'
    label.addEventListener('mousedown', (event) => {
      event.preventDefault()
      view.dispatch({ selection: { anchor: this.nodeFrom } })
      view.focus()
    })
    const open = document.createElement('button')
    open.type = 'button'
    open.className = 'wx-include-open'
    open.textContent = 'Open ↗'
    open.title = `Open ${this.target} in the visual editor`
    open.addEventListener('mousedown', (event) => {
      event.preventDefault()
      event.stopPropagation()
      includeOpener?.(this.command, this.target)
    })
    wrap.append(label, open)
    return wrap
  }

  ignoreEvent(): boolean {
    return true
  }
}

/** Small author-coloured marker where a `\\comment` sits; its text is shown in the margin. */
export class CommentAnchorWidget extends WidgetType {
  constructor(
    readonly author: string,
    readonly slot: number,
    readonly nodeFrom: number,
    readonly active: boolean
  ) {
    super()
  }

  eq(other: CommentAnchorWidget): boolean {
    return (
      other.author === this.author &&
      other.slot === this.slot &&
      other.nodeFrom === this.nodeFrom &&
      other.active === this.active
    )
  }

  toDOM(view: EditorView): HTMLElement {
    const span = document.createElement('span')
    span.className = `wx-rv-anchor wx-rv-a${this.slot}${this.active ? ' wx-rv-active' : ''}`
    span.textContent = this.author || '✎'
    span.title = 'Comment — see the margin'
    span.addEventListener('mousedown', (event) => {
      event.preventDefault()
      view.dispatch({ selection: { anchor: this.nodeFrom } })
      view.focus()
    })
    return span
  }

  ignoreEvent(): boolean {
    return true
  }
}
