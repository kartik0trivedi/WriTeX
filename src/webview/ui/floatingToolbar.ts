import type { Extension } from '@codemirror/state'
import { EditorView, ViewPlugin, type ViewUpdate, keymap } from '@codemirror/view'

/**
 * Wraps or unwraps the primary selection with `prefix` and `suffix`.
 */
export function wrapSelection(view: EditorView, prefix: string, suffix: string): boolean {
  const { from, to } = view.state.selection.main
  const selected = view.state.sliceDoc(from, to)

  // If already wrapped directly inside prefix/suffix, toggle off
  if (
    selected.startsWith(prefix) &&
    selected.endsWith(suffix) &&
    selected.length >= prefix.length + suffix.length
  ) {
    const inner = selected.slice(prefix.length, selected.length - suffix.length)
    view.dispatch({
      changes: { from, to, insert: inner },
      selection: { anchor: from, head: from + inner.length },
    })
    view.focus()
    return true
  }

  const inserted = `${prefix}${selected}${suffix}`
  view.dispatch({
    changes: { from, to, insert: inserted },
    selection: {
      anchor: from + prefix.length,
      head: from + prefix.length + selected.length,
    },
  })
  view.focus()
  return true
}

export const formattingKeymap = keymap.of([
  { key: 'Mod-b', run: (view) => wrapSelection(view, '\\textbf{', '}') },
  { key: 'Mod-i', run: (view) => wrapSelection(view, '\\textit{', '}') },
  { key: 'Mod-m', run: (view) => wrapSelection(view, '$', '$') },
  { key: 'Mod-e', run: (view) => wrapSelection(view, '\\texttt{', '}') },
])

interface ToolbarAction {
  label: string
  title: string
  prefix: string
  suffix: string
  style?: string
}

const ACTIONS: ToolbarAction[] = [
  { label: 'B', title: 'Bold (\\textbf)', prefix: '\\textbf{', suffix: '}', style: 'font-weight:700' },
  { label: 'I', title: 'Italic (\\textit)', prefix: '\\textit{', suffix: '}', style: 'font-style:italic' },
  { label: 'Code', title: 'Monospace (\\texttt)', prefix: '\\texttt{', suffix: '}' },
  { label: 'Math', title: 'Inline Math ($...$)', prefix: '$', suffix: '$' },
  { label: 'H1', title: 'Section (\\section)', prefix: '\\section{', suffix: '}' },
  { label: 'H2', title: 'Subsection (\\subsection)', prefix: '\\subsection{', suffix: '}' },
  { label: 'Cite', title: 'Citation (\\cite)', prefix: '\\cite{', suffix: '}' },
  { label: 'Link', title: 'Hyperlink (\\href)', prefix: '\\href{https://}{', suffix: '}' },
]

let commentAction: ((view: EditorView) => void) | null = null

/** Set by main.ts: adds a comment (review note) for the current selection. */
export function setCommentAction(fn: (view: EditorView) => void): void {
  commentAction = fn
}

export function floatingToolbarExtension(): Extension {
  return ViewPlugin.fromClass(
    class {
      readonly dom: HTMLDivElement

      constructor(private readonly view: EditorView) {
        this.dom = document.createElement('div')
        this.dom.className = 'wx-floating-toolbar'
        this.dom.setAttribute('role', 'toolbar')
        this.dom.setAttribute('aria-label', 'Formatting toolbar')

        ACTIONS.forEach((action, idx) => {
          if (idx === 3 || idx === 4) {
            const sep = document.createElement('span')
            sep.className = 'wx-tb-sep'
            this.dom.appendChild(sep)
          }
          const btn = document.createElement('button')
          btn.type = 'button'
          btn.className = 'wx-tb-btn'
          btn.textContent = action.label
          btn.title = action.title
          if (action.style) btn.setAttribute('style', action.style)
          btn.addEventListener('mousedown', (event) => {
            event.preventDefault()
            wrapSelection(this.view, action.prefix, action.suffix)
          })
          this.dom.appendChild(btn)
        })

        const sep = document.createElement('span')
        sep.className = 'wx-tb-sep'
        const comment = document.createElement('button')
        comment.type = 'button'
        comment.className = 'wx-tb-btn'
        comment.textContent = 'Comment'
        comment.title = 'Comment on the selection (changes package \\highlight)'
        comment.addEventListener('mousedown', (event) => {
          event.preventDefault()
          commentAction?.(this.view)
        })
        this.dom.append(sep, comment)

        document.body.appendChild(this.dom)
      }

      update(update: ViewUpdate) {
        if (
          update.selectionSet ||
          update.docChanged ||
          update.geometryChanged ||
          update.focusChanged
        ) {
          this.scheduleReposition()
        }
      }

      private scheduleReposition() {
        const sel = this.view.state.selection.main
        if (sel.empty || !this.view.hasFocus) {
          this.dom.classList.remove('wx-visible')
          return
        }

        this.view.requestMeasure({
          read: (view) => {
            const current = view.state.selection.main
            if (current.empty || !view.hasFocus) return null
            const startCoords = view.coordsAtPos(current.from)
            const endCoords = view.coordsAtPos(current.to)
            if (!startCoords || !endCoords) return null
            return { startCoords, endCoords }
          },
          write: (coords) => {
            if (!coords) {
              this.dom.classList.remove('wx-visible')
              return
            }
            const midX = (coords.startCoords.left + coords.endCoords.right) / 2
            const topY = Math.min(coords.startCoords.top, coords.endCoords.top)

            const toolbarHalf = Math.max(120, this.dom.offsetWidth / 2 + 12)
            const clampedX = Math.max(
              toolbarHalf,
              Math.min(window.innerWidth - toolbarHalf, midX)
            )
            const clampedY = Math.max(48, topY)

            this.dom.style.left = `${clampedX}px`
            this.dom.style.top = `${clampedY}px`
            this.dom.classList.add('wx-visible')
          },
        })
      }

      destroy() {
        this.dom.remove()
      }
    }
  )
}
