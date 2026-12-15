import type { EditorState, Extension } from '@codemirror/state'
import { EditorView, ViewPlugin, type ViewUpdate, keymap } from '@codemirror/view'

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
  prefix: string,
  suffix: string
): WrapperSpan | null {
  const { from, to } = normalizeInlineRange(state, rawFrom, rawTo)
  const docLen = state.doc.length

  // Case 1: Inline math ($...$)
  if (prefix === '$' && suffix === '$') {
    const line = state.doc.lineAt(from)
    if (state.doc.lineAt(to).number !== line.number) return null
    const text = line.text
    const relFrom = from - line.from
    const relTo = to - line.from

    // Find all unescaped single '$' positions on this line
    const dollars: number[] = []
    for (let i = 0; i < text.length; i++) {
      if (text[i] === '$' && !isEscaped(text, i)) {
        if (text[i + 1] === '$') {
          i++ // skip $$
          continue
        }
        dollars.push(i)
      }
    }
    for (let i = 0; i + 1 < dollars.length; i += 2) {
      const open = dollars[i]
      const close = dollars[i + 1]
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
  prefix: string,
  suffix: string
): {
  changes: Array<{ from: number; to: number; insert: string }>
  selection: { anchor: number; head: number }
} {
  const sel = state.selection.main
  const { from, to } = normalizeInlineRange(state, sel.from, sel.to)
  const wrapper = findEnclosingWrapper(state, from, to, prefix, suffix)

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
      private readonly actionButtons: Array<{ action: ToolbarAction; btn: HTMLButtonElement }> = []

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
          btn.setAttribute('aria-pressed', 'false')
          if (action.style) btn.setAttribute('style', action.style)
          btn.addEventListener('mousedown', (event) => {
            event.preventDefault()
            wrapSelection(this.view, action.prefix, action.suffix)
          })
          this.actionButtons.push({ action, btn })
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

      private syncActiveStates(): void {
        const state = this.view.state
        for (const { action, btn } of this.actionButtons) {
          const active = isFormatActive(state, action.prefix, action.suffix)
          btn.classList.toggle('wx-active', active)
          btn.setAttribute('aria-pressed', active ? 'true' : 'false')
        }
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
