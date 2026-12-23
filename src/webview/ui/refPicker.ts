import type { EditorView } from '@codemirror/view'
import type { LabelEntry } from '../../shared/messages'
import { extractTypstLabels } from '../../shared/typstIndex'
import { getWorkspaceLabels } from '../latex/autocomplete'
import { getFormattingDialect } from './floatingToolbar'

export interface AvailableLabel {
  key: string
  kind: 'section' | 'equation' | 'table' | 'figure' | 'other'
  context: string
}

function inferLabelKind(key: string, context: string): AvailableLabel['kind'] {
  const lower = key.toLowerCase()
  if (lower.startsWith('eq:') || lower.startsWith('eqn:') || /\\begin\{(?:equation|align|gather)/.test(context)) {
    return 'equation'
  }
  if (lower.startsWith('tab:') || /\\begin\{table/.test(context)) {
    return 'table'
  }
  if (lower.startsWith('fig:') || /\\begin\{figure/.test(context)) {
    return 'figure'
  }
  if (
    lower.startsWith('sec:') ||
    lower.startsWith('subsec:') ||
    lower.startsWith('ch:') ||
    /\\(?:chapter|section|subsection|subsubsection)/.test(context)
  ) {
    return 'section'
  }
  return 'other'
}

/**
 * Extracts all `\label{...}` anchors from the current document (with readable context)
 * and merges them with workspace-indexed labels from other project files.
 */
export function collectAvailableLabels(
  docText: string,
  workspaceLabels: readonly LabelEntry[] = getWorkspaceLabels()
): AvailableLabel[] {
  const seen = new Set<string>()
  const out: AvailableLabel[] = []

  if (getFormattingDialect() === 'typst') {
    for (const entry of extractTypstLabels(docText, 'current')) {
      if (seen.has(entry.key)) continue
      seen.add(entry.key)
      out.push({
        key: entry.key,
        kind: inferLabelKind(entry.key, entry.context ?? ''),
        context: entry.context ?? '',
      })
    }
  } else {
    const labelRe = /\\label\{([^}\n]+)\}/g
    let match: RegExpExecArray | null
    while ((match = labelRe.exec(docText)) !== null) {
      const key = match[1].trim()
      if (!key || seen.has(key)) continue
      seen.add(key)

      // Look up to 240 chars before \label{...} for a heading, caption, or environment
      const before = docText.slice(Math.max(0, match.index - 240), match.index)
      const headingMatch = /\\(?:chapter|section|subsection|subsubsection)\*?\{([^}\n]+)\}[^{]*$/.exec(before)
      const captionMatch = /\\caption(?:\[[^\]]*\])?\{([^}\n]+)\}[^{]*$/.exec(before)
      const envMatch = /\\begin\{(equation|align|gather|table|figure)\*?\}/.exec(before)

      let context = ''
      if (headingMatch) context = headingMatch[1].trim()
      else if (captionMatch) context = captionMatch[1].trim()
      else if (envMatch) context = envMatch[1]

      const kind = inferLabelKind(key, before)
      out.push({ key, kind, context })
    }
  }

  for (const entry of workspaceLabels) {
    const key = entry.key.trim()
    if (!key || seen.has(key)) continue
    seen.add(key)
    const context = (entry.context ?? '').trim()
    out.push({
      key,
      kind: inferLabelKind(key, context),
      context,
    })
  }

  return out
}

/**
 * Chooses `\eqref{key}` for equation labels and `\ref{key}` for everything else.
 */
export function formatRefSnippet(label: Pick<AvailableLabel, 'key' | 'kind'>): string {
  if (getFormattingDialect() === 'typst') {
    return `@${label.key}`
  }
  return label.kind === 'equation' ? `\\eqref{${label.key}}` : `\\ref{${label.key}}`
}

function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/\\[a-zA-Z]+\*?\{([^}]*)\}/g, '$1')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 28)
}

/**
 * Suggests a sensible `\label{...}` key based on the text around `pos` (heading, table,
 * figure, equation, or selected text).
 */
export function suggestLabelKey(docText: string, from: number, to: number): string {
  const selected = to > from ? docText.slice(from, to).trim() : ''
  const lineStart = docText.lastIndexOf('\n', Math.max(0, from - 1)) + 1
  const lineEndIdx = docText.indexOf('\n', from)
  const lineText = docText.slice(lineStart, lineEndIdx < 0 ? docText.length : lineEndIdx)

  const headingMatch = /\\(?:chapter|section|subsection|subsubsection)\*?\{([^}\n]+)\}/.exec(lineText)
  if (headingMatch) {
    const slug = slugify(headingMatch[1]) || 'section'
    return `sec:${slug}`
  }

  const captionMatch = /\\caption(?:\[[^\]]*\])?\{([^}\n]+)\}/.exec(lineText)
  const before = docText.slice(Math.max(0, from - 300), from)
  if (captionMatch) {
    const slug = slugify(captionMatch[1]) || 'item'
    const isFig = before.lastIndexOf('\\begin{figure') > before.lastIndexOf('\\begin{table')
    return `${isFig ? 'fig' : 'tab'}:${slug}`
  }

  const lastBeginEq = Math.max(before.lastIndexOf('\\begin{equation'), before.lastIndexOf('\\begin{align'))
  const lastEndEq = Math.max(before.lastIndexOf('\\end{equation'), before.lastIndexOf('\\end{align'))
  if (lastBeginEq > lastEndEq) {
    return `eq:${slugify(selected) || 'eq1'}`
  }

  const lastBeginTab = before.lastIndexOf('\\begin{table')
  const lastEndTab = before.lastIndexOf('\\end{table')
  if (lastBeginTab > lastEndTab) {
    return `tab:${slugify(selected) || 'table1'}`
  }

  const lastBeginFig = before.lastIndexOf('\\begin{figure')
  const lastEndFig = before.lastIndexOf('\\end{figure')
  if (lastBeginFig > lastEndFig) {
    return `fig:${slugify(selected) || 'fig1'}`
  }

  const slug = slugify(selected)
  return slug ? `sec:${slug}` : 'sec:my-label'
}

/**
 * Inserts `\label{key}` cleanly: if cursor is on a heading or caption line, places
 * `\label{key}` right after that line so it attaches to the heading/caption properly;
 * otherwise inserts at the cursor position.
 */
export function insertLabelAtCursor(view: EditorView, rawKey: string): void {
  const key = rawKey.trim().replace(/[{}<>]/g, '')
  if (!key) return
  const { from, to } = view.state.selection.main
  const line = view.state.doc.lineAt(to)

  if (getFormattingDialect() === 'typst') {
    const isHeading = /^\s*={1,4}\s+/.test(line.text)
    if (isHeading) {
      const insert = ` <${key}>`
      view.dispatch({
        changes: { from: line.to, to: line.to, insert },
        selection: { anchor: line.to + insert.length },
        scrollIntoView: true,
      })
    } else {
      const insert = `<${key}>`
      view.dispatch({
        changes: { from, to, insert },
        selection: { anchor: from + insert.length },
        scrollIntoView: true,
      })
    }
    view.focus()
    return
  }

  const isAnchorLine = /\\(?:chapter|section|subsection|subsubsection|caption)\*?\{/.test(line.text)

  if (isAnchorLine) {
    const insert = `\n\\label{${key}}`
    view.dispatch({
      changes: { from: line.to, to: line.to, insert },
      selection: { anchor: line.to + insert.length },
      scrollIntoView: true,
    })
  } else {
    const insert = `\\label{${key}}`
    view.dispatch({
      changes: { from, to, insert },
      selection: { anchor: from + insert.length },
      scrollIntoView: true,
    })
  }
  view.focus()
}

/**
 * Populates a Cross-Reference & Label popover menu (shared by both top toolbar and floating toolbar).
 */
export function populateRefPickerMenu(
  menu: HTMLElement,
  view: EditorView,
  onClose: () => void
): void {
  menu.textContent = ''
  const docText = view.state.doc.toString()
  const labels = collectAvailableLabels(docText)

  const refTitle = document.createElement('div')
  refTitle.className = 'wx-popover-title'
  refTitle.textContent = 'Insert Cross-Reference'
  menu.appendChild(refTitle)

  if (labels.length === 0) {
    const empty = document.createElement('div')
    empty.className = 'wx-ref-empty'
    empty.textContent = 'No \\label anchors yet — add one below first.'
    menu.appendChild(empty)
  } else {
    const list = document.createElement('div')
    list.className = 'wx-ref-list'
    for (const lbl of labels) {
      const snippet = formatRefSnippet(lbl)
      const item = document.createElement('button')
      item.type = 'button'
      item.className = 'wx-float-menu-item wx-ref-item'
      item.title = `Insert ${snippet}`

      const left = document.createElement('span')
      left.className = 'wx-ref-item-main'
      const keyEl = document.createElement('span')
      keyEl.className = 'wx-ref-key'
      keyEl.textContent = lbl.key
      left.appendChild(keyEl)
      if (lbl.context) {
        const ctxEl = document.createElement('span')
        ctxEl.className = 'wx-ref-ctx'
        ctxEl.textContent = lbl.context
        left.appendChild(ctxEl)
      }

      const cmdHint = document.createElement('span')
      cmdHint.className = 'wx-float-menu-hint'
      cmdHint.textContent =
        getFormattingDialect() === 'typst' ? '@' : lbl.kind === 'equation' ? '\\eqref' : '\\ref'

      item.append(left, cmdHint)
      item.addEventListener('mousedown', (event) => {
        event.preventDefault()
        onClose()
        const { from, to } = view.state.selection.main
        view.dispatch({
          changes: { from, to, insert: snippet },
          selection: { anchor: from + snippet.length },
          scrollIntoView: true,
        })
        view.focus()
      })
      list.appendChild(item)
    }
    menu.appendChild(list)
  }

  // Divider + "Add Label here" form
  const divider = document.createElement('div')
  divider.className = 'wx-ref-divider'
  menu.appendChild(divider)

  const addTitle = document.createElement('div')
  addTitle.className = 'wx-popover-title'
  addTitle.textContent = 'Add Label Anchor (\\label)'
  menu.appendChild(addTitle)

  const row = document.createElement('div')
  row.className = 'wx-ref-add-row'

  const input = document.createElement('input')
  input.type = 'text'
  input.className = 'wx-input wx-ref-input'
  input.placeholder = 'sec:intro'
  const { from, to } = view.state.selection.main
  input.value = suggestLabelKey(docText, from, to)

  const addBtn = document.createElement('button')
  addBtn.type = 'button'
  addBtn.className = 'wx-primary-btn wx-ref-add-btn'
  addBtn.textContent = '+ Label'

  const submitLabel = () => {
    if (!input.value.trim()) return
    onClose()
    insertLabelAtCursor(view, input.value)
  }

  addBtn.addEventListener('mousedown', (event) => {
    event.preventDefault()
    submitLabel()
  })
  input.addEventListener('keydown', (event) => {
    event.stopPropagation()
    if (event.key === 'Enter') {
      event.preventDefault()
      submitLabel()
    } else if (event.key === 'Escape') {
      event.preventDefault()
      onClose()
      view.focus()
    }
  })

  row.append(input, addBtn)
  menu.appendChild(row)
}
