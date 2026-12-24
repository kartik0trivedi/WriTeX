import { EditorView, WidgetType } from '@codemirror/view'
import katex from 'katex'
import { maskComments, readBraceArg } from '../../../shared/layout'
import { openCellInput, registerCell } from '../../ui/cellInput'

export type ColAlign = 'left' | 'center' | 'right'

export interface ParsedTableCell {
  raw: string
  colSpan: number
  align?: ColAlign
  /** Document offset of this cell's start (alias of `from`). */
  offset: number
  /** Exact editable start offset in the document (inside `\multicolumn` braces if applicable). */
  from: number
  /** Exact editable end offset in the document. */
  to: number
  /** Contains a `%` comment, which a one-line text box cannot hold. */
  hasComment: boolean
}

export interface ParsedTableRow {
  cells: ParsedTableCell[]
  ruleAbove: boolean
  ruleBelow: boolean
}

export interface ParsedTable {
  alignments: ColAlign[]
  rows: ParsedTableRow[]
}

/**
 * Parses a LaTeX column specification like `{l c r | p{3cm}}` into alignments.
 */
export function parseColSpec(spec: string): ColAlign[] {
  const aligns: ColAlign[] = []
  let i = 0
  while (i < spec.length) {
    const ch = spec[i]
    if (ch === '@' || ch === '!' || ch === '>' || ch === '<') {
      // Spacing or formatting around a column, not a column
      i = readBraceArg(spec, i + 1)?.to ?? i + 1
    } else if (ch === '*') {
      const count = readBraceArg(spec, i + 1)
      const repeated = count && readBraceArg(spec, count.to)
      if (repeated) {
        const times = Math.min(50, Number.parseInt(count.text, 10) || 0)
        const inner = parseColSpec(repeated.text)
        for (let n = 0; n < times; n++) aligns.push(...inner)
      }
      i = repeated ? repeated.to : i + 1
    } else if (ch === 'l') {
      aligns.push('left')
      i += 1
    } else if (ch === 'c') {
      aligns.push('center')
      i += 1
    } else if (ch === 'r') {
      aligns.push('right')
      i += 1
    } else if (ch === 'p' || ch === 'm' || ch === 'b' || ch === 'X') {
      aligns.push('left')
      i += 1
      // Skip {width} if present
      if (spec[i] === '{') {
        let depth = 1
        i += 1
        while (i < spec.length && depth > 0) {
          if (spec[i] === '{') depth += 1
          else if (spec[i] === '}') depth -= 1
          i += 1
        }
      }
    } else {
      i += 1
    }
  }
  return aligns
}

function splitUnescaped(text: string, delimiter: string): Array<{ slice: string; offset: number }> {
  const parts: Array<{ slice: string; offset: number }> = []
  let depth = 0
  let inMath = false
  let start = 0
  let i = 0

  while (i < text.length) {
    const ch = text[i]
    if (ch === '\\') {
      if (delimiter === '\\\\' && text[i + 1] === '\\' && depth === 0 && !inMath) {
        parts.push({ slice: text.slice(start, i), offset: start })
        i += 2
        // Skip optional spacing [4pt] after \\
        const optMatch = /^(?:\*?[ \t]*\[[^\]]*\]|\*)/.exec(text.slice(i))
        if (optMatch) i += optMatch[0].length
        start = i
        continue
      }
      i += 2
      continue
    }
    if (ch === '$') {
      inMath = !inMath
      i += 1
      continue
    }
    if (ch === '{') depth += 1
    else if (ch === '}' && depth > 0) depth -= 1
    else if (delimiter === '&' && ch === '&' && depth === 0 && !inMath) {
      parts.push({ slice: text.slice(start, i), offset: start })
      start = i + 1
    }
    i += 1
  }

  parts.push({ slice: text.slice(start), offset: start })
  return parts
}

/** Lines, spacing and row colours that sit between rows and are not part of any cell. */
const RULE_SOURCE = String.raw`\\(?:(?:hline|toprule|midrule|bottomrule|addlinespace|morecmidrules|cmidrule|cline|hhline|specialrule|rowcolor|noalign|endhead|endfirsthead|endfoot|endlastfoot)(?![a-zA-Z]))(?:[ \t]*(?:\[[^\]]*\]|\([^)]*\)|\{[^{}]*\}))*`
const LEADING_RULES_RE = new RegExp(String.raw`^(?:\s*${RULE_SOURCE})+`)

interface TabularParts {
  spec: string
  /** Offset just before the closing brace of the column specification. */
  specEnd: number
  bodyStart: number
  bodyEnd: number
}

/** Finds the column specification and body, allowing nested braces such as `@{}` and `p{3cm}`. */
function splitTabular(rawTabular: string): TabularParts | null {
  const begin = /^\\begin\{tabular(\*?)\}/.exec(rawTabular)
  if (!begin) return null
  let pos = begin[0].length
  if (begin[1]) {
    const width = readBraceArg(rawTabular, pos)
    if (!width) return null
    pos = width.to
  }
  const position = /^\s*\[[^\]]*\]/.exec(rawTabular.slice(pos))
  if (position) pos += position[0].length
  const spec = readBraceArg(rawTabular, pos)
  const bodyEnd = rawTabular.lastIndexOf('\\end{tabular')
  if (!spec || bodyEnd < spec.to) return null
  return { spec: spec.text, specEnd: spec.to - 1, bodyStart: spec.to, bodyEnd }
}

/**
 * Parses a `\begin{tabular}{colspec} ... \end{tabular}` block into rows and cells,
 * preserving document offsets for click-to-edit navigation.
 */
export function parseTabular(rawTabular: string, baseOffset = 0): ParsedTable | null {
  const parts = splitTabular(rawTabular)
  if (!parts) return null

  const alignments = parseColSpec(parts.spec)
  // Comments become spaces of the same length, so offsets still match the document
  const body = maskComments(rawTabular.slice(parts.bodyStart, parts.bodyEnd))
  const bodyBase = baseOffset + parts.bodyStart

  const rows: ParsedTableRow[] = []
  let pendingRuleAbove = false

  for (const rawRow of splitUnescaped(body, '\\\\')) {
    const leadingRules = LEADING_RULES_RE.exec(rawRow.slice)?.[0] ?? ''
    const rowContent = rawRow.slice.slice(leadingRules.length)

    // Only lines and spacing, e.g. a trailing \bottomrule
    if (!rowContent.trim()) {
      if (leadingRules) {
        if (rows.length > 0) rows[rows.length - 1].ruleBelow = true
        else pendingRuleAbove = true
      }
      continue
    }

    const ruleAbove = pendingRuleAbove || /rule|line(?!space)/.test(leadingRules)
    pendingRuleAbove = false

    const cells = splitUnescaped(rowContent, '&').map((part): ParsedTableCell => {
      const cellBase = rawRow.offset + leadingRules.length + part.offset
      const cellAt = (from: number, to: number) => {
        const raw = rawTabular.slice(parts.bodyStart + from, parts.bodyStart + to)
        return {
          raw,
          offset: bodyBase + from,
          from: bodyBase + from,
          to: bodyBase + to,
          hasComment: raw !== body.slice(from, to),
        }
      }
      const trimmed = part.slice.trim()
      const lead = trimmed ? part.slice.indexOf(trimmed) : Math.min(1, part.slice.length)
      const from = cellBase + lead

      const multi = /^\\multicolumn\s*(?=\{)/.exec(trimmed)
      const span = multi && readBraceArg(trimmed, multi[0].length)
      const spec = span && readBraceArg(trimmed, span.to)
      const content = spec && readBraceArg(trimmed, spec.to)
      if (content && content.to === trimmed.length) {
        const inner = content.text.trim()
        const innerLead = inner ? content.text.indexOf(inner) : 0
        const innerFrom = from + content.to - 1 - content.text.length + innerLead
        return {
          ...cellAt(innerFrom, innerFrom + inner.length),
          colSpan: Math.max(1, Number.parseInt(span.text, 10) || 1),
          align: parseColSpec(spec.text)[0],
        }
      }
      return { ...cellAt(from, from + trimmed.length), colSpan: 1 }
    })

    rows.push({ cells, ruleAbove, ruleBelow: false })
  }

  return { alignments, rows }
}

/**
 * Computes a lossless document change that appends a blank row to `rawTabular`,
 * right before `\bottomrule` (or `\end{tabular}`).
 */
export function computeAddRowChange(
  rawTabular: string,
  baseOffset: number
): { from: number; to: number; insert: string } | null {
  const parsed = parseTabular(rawTabular, baseOffset)
  if (!parsed) return null
  const colCount = Math.max(
    1,
    parsed.alignments.length,
    parsed.rows[0]?.cells.reduce((sum, c) => sum + c.colSpan, 0) ?? 1
  )
  const endIdx = rawTabular.lastIndexOf('\\end{tabular')
  if (endIdx < 0) return null

  const beforeEnd = rawTabular.slice(0, endIdx)
  // Insert right before trailing \bottomrule or \hline if present
  const trailingRuleRe = /(\n?[ \t]*\\(?:bottomrule|hline)[ \t]*\n?[ \t]*)$/
  const trailingMatch = trailingRuleRe.exec(beforeEnd)
  const insertRel = trailingMatch ? endIdx - trailingMatch[1].length : endIdx

  // Infer indentation from the last non-empty line before insertRel
  const prefixText = rawTabular.slice(0, insertRel)
  const indentMatch = /\n([ \t]*)[^\n]*$/.exec(prefixText.trimEnd())
  const indent = indentMatch ? indentMatch[1] : '  '
  const needsLeadingBreak = prefixText.length > 0 && !prefixText.endsWith('\n')
  const cells = Array.from({ length: colCount }, () => ' ').join('&')
  const newRow = `${needsLeadingBreak ? '\n' : ''}${indent}${cells.trim()} \\\\\n`

  return {
    from: baseOffset + insertRel,
    to: baseOffset + insertRel,
    insert: newRow,
  }
}

/**
 * Computes a lossless document change that appends a new column (`l`) to `rawTabular`.
 */
export function computeAddColChange(
  rawTabular: string,
  baseOffset: number
): { from: number; to: number; insert: string } | null {
  const parts = splitTabular(rawTabular)
  if (!parts) return null
  const source = rawTabular.slice(parts.bodyStart, parts.bodyEnd)
  const body = maskComments(source)

  // Keep a closing `@{}` last: `lc@{}` becomes `lcl@{}`
  const tail = /(?:\s*@\{[^{}]*\})?\s*$/.exec(parts.spec)?.[0].length ?? 0
  const specPos = parts.specEnd - tail

  let rebuilt = ''
  let cursor = 0
  for (const row of splitUnescaped(body, '\\\\')) {
    const rules = LEADING_RULES_RE.exec(row.slice)?.[0].length ?? 0
    const content = row.slice.slice(rules)
    if (!content.trim()) continue
    const lead = content.length - content.trimStart().length
    // Before any trailing comment or line break, which would otherwise swallow the new cell
    const end = row.offset + rules + Math.max(lead, content.trimEnd().length)
    rebuilt += `${source.slice(cursor, end)} & `
    cursor = end
  }
  rebuilt += source.slice(cursor)

  return {
    from: baseOffset + specPos,
    to: baseOffset + parts.bodyEnd,
    insert: `l${rawTabular.slice(specPos, parts.bodyStart)}${rebuilt}`,
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

/**
 * Renders lightweight inline LaTeX inside a table cell (bold, italic, inline math, escapes).
 */
function renderCellHtml(source: string, macros: Record<string, string>): string {
  const raw = maskComments(source)
  // Replace inline $...$ with KaTeX
  const parts: string[] = []
  const mathRe = /(?<!\\)\$([^$\n]+?)(?<!\\)\$/g
  let last = 0
  let m: RegExpExecArray | null

  const formatText = (segment: string): string => {
    let s = escapeHtml(segment)
    s = s.replace(/\\textbf\{([^}]*)\}/g, '<strong>$1</strong>')
    s = s.replace(/\\(?:textit|emph)\{([^}]*)\}/g, '<em>$1</em>')
    s = s.replace(/\\texttt\{([^}]*)\}/g, '<code>$1</code>')
    s = s.replace(/\\&amp;/g, '&amp;')
    s = s.replace(/\\%/g, '%')
    s = s.replace(/\\\$/g, '$')
    s = s.replace(/---/g, '—').replace(/--/g, '–')
    return s
  }

  while ((m = mathRe.exec(raw)) !== null) {
    if (m.index > last) parts.push(formatText(raw.slice(last, m.index)))
    parts.push(
      katex.renderToString(m[1], {
        throwOnError: false,
        strict: 'ignore',
        trust: false,
        macros: { ...macros },
      })
    )
    last = m.index + m[0].length
  }
  if (last < raw.length) parts.push(formatText(raw.slice(last)))
  return parts.join('') || '&nbsp;'
}

/** Next cell to auto-focus after a Tab / Enter / +Row / +Col rebuild. */
let pendingCellFocus: { nodeFrom: number; rowIdx: number; cellIdx: number } | null = null

export class TableWidget extends WidgetType {
  constructor(
    readonly rawTabular: string,
    readonly nodeFrom: number,
    readonly macros: Record<string, string>,
    readonly macroHash: string
  ) {
    super()
  }

  eq(other: TableWidget): boolean {
    return (
      other.rawTabular === this.rawTabular &&
      other.macroHash === this.macroHash &&
      other.nodeFrom === this.nodeFrom
    )
  }

  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement('div')
    wrap.className = 'wx-block-wrap'

    const container = document.createElement('div')
    container.className = 'wx-table-card'

    const parsed = parseTabular(this.rawTabular, this.nodeFrom)
    if (!parsed || parsed.rows.length === 0) {
      const pre = document.createElement('pre')
      pre.className = 'wx-table-fallback'
      pre.textContent = this.rawTabular
      container.appendChild(pre)
      wrap.appendChild(container)
      return wrap
    }

    const table = document.createElement('table')
    table.className = 'wx-table'

    const tbody = document.createElement('tbody')
    const cellElements: Array<Array<{ td: HTMLTableCellElement; cell: ParsedTableCell; align: ColAlign }>> = []

    const startEditing = (rowIdx: number, cellIdx: number, draft?: string) => {
      const entry = cellElements[rowIdx]?.[cellIdx]
      if (!entry) return
      const { td, cell, align } = entry
      if (td.classList.contains('wx-table-editing')) return
      if (cell.hasComment) {
        // Show the source instead, where the comment can be seen and kept
        view.dispatch({ selection: { anchor: cell.from }, scrollIntoView: true })
        view.focus()
        return
      }

      td.classList.add('wx-table-editing')
      const input = document.createElement('input')
      input.type = 'text'
      input.className = 'wx-table-input'
      input.style.textAlign = align
      input.setAttribute('aria-label', `Table row ${rowIdx + 1}, column ${cellIdx + 1}`)

      const editing = openCellInput({
        view,
        input,
        cell,
        draft,
        restore: () => {
          td.classList.remove('wx-table-editing')
          td.innerHTML = renderCellHtml(cell.raw, this.macros)
        },
      })

      const commit = (nextTarget?: { rowIdx: number; cellIdx: number }) => {
        // Saving redraws the table, which then opens the next cell itself
        if (nextTarget) pendingCellFocus = { nodeFrom: this.nodeFrom, ...nextTarget }
        if (editing.commit()) return
        pendingCellFocus = null
        if (nextTarget) startEditing(nextTarget.rowIdx, nextTarget.cellIdx)
      }

      input.addEventListener('keydown', (event) => {
        event.stopPropagation()
        if (event.key === 'Escape') {
          event.preventDefault()
          editing.cancel()
          return
        }
        if (event.key === 'Tab') {
          event.preventDefault()
          const dir = event.shiftKey ? -1 : 1
          let nr = rowIdx
          let nc = cellIdx + dir
          if (nc >= cellElements[nr].length) {
            nr += 1
            nc = 0
          } else if (nc < 0) {
            nr -= 1
            nc = nr >= 0 ? cellElements[nr].length - 1 : 0
          }
          const target = nr >= 0 && nr < cellElements.length ? { rowIdx: nr, cellIdx: nc } : undefined
          commit(target)
          return
        }
        if (event.key === 'Enter') {
          event.preventDefault()
          const nextRow = rowIdx + 1
          const target =
            nextRow < cellElements.length
              ? { rowIdx: nextRow, cellIdx: Math.min(cellIdx, cellElements[nextRow].length - 1) }
              : undefined
          commit(target)
        }
      })

      td.textContent = ''
      td.appendChild(input)
      input.focus()
      if (draft === undefined) input.select()
    }

    parsed.rows.forEach((row, rowIdx) => {
      const tr = document.createElement('tr')
      if (rowIdx === 0 && parsed.rows.length > 1) tr.classList.add('wx-table-header-row')
      if (row.ruleAbove) tr.classList.add('wx-table-rule-top')
      if (row.ruleBelow) tr.classList.add('wx-table-rule-bottom')

      const rowEntries: Array<{ td: HTMLTableCellElement; cell: ParsedTableCell; align: ColAlign }> = []
      let colIdx = 0
      row.cells.forEach((cell, cellIdx) => {
        const tag = rowIdx === 0 && parsed.rows.length > 1 ? 'th' : 'td'
        const td = document.createElement(tag)
        if (cell.colSpan > 1) td.colSpan = cell.colSpan
        const align = cell.align ?? parsed.alignments[colIdx] ?? 'left'
        td.style.textAlign = align
        td.innerHTML = renderCellHtml(cell.raw, this.macros)
        td.title = cell.hasComment
          ? 'This cell has a LaTeX comment: click to edit its source'
          : 'Click to edit cell (Tab for next cell, Esc to cancel)'
        td.addEventListener('mousedown', (event) => {
          if (td.classList.contains('wx-table-editing')) return
          event.preventDefault()
          event.stopPropagation()
          startEditing(rowIdx, cellIdx)
        })
        registerCell(td, cell.from, (draft) => startEditing(rowIdx, cellIdx, draft))
        tr.appendChild(td)
        rowEntries.push({ td, cell, align })
        colIdx += cell.colSpan
      })
      cellElements.push(rowEntries)
      tbody.appendChild(tr)
    })

    table.appendChild(tbody)

    const footer = document.createElement('div')
    footer.className = 'wx-table-meta'

    const info = document.createElement('span')
    info.textContent = `Table · ${parsed.rows.length} × ${Math.max(1, parsed.alignments.length)} · Click any cell to edit`

    const actions = document.createElement('span')
    actions.className = 'wx-table-actions'

    const makeAction = (label: string, title: string, onClick: () => void) => {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'wx-table-action-btn'
      btn.textContent = label
      btn.title = title
      btn.addEventListener('mousedown', (event) => {
        event.preventDefault()
        event.stopPropagation()
        onClick()
      })
      return btn
    }

    const addRowBtn = makeAction('+ Row', 'Add a row to the table', () => {
      const change = computeAddRowChange(this.rawTabular, this.nodeFrom)
      if (!change) return
      pendingCellFocus = { nodeFrom: this.nodeFrom, rowIdx: parsed.rows.length, cellIdx: 0 }
      view.dispatch({ changes: change })
    })

    const addColBtn = makeAction('+ Col', 'Add a column to the table', () => {
      const change = computeAddColChange(this.rawTabular, this.nodeFrom)
      if (!change) return
      const nextColIdx = parsed.rows[0]?.cells.length ?? 0
      pendingCellFocus = { nodeFrom: this.nodeFrom, rowIdx: 0, cellIdx: nextColIdx }
      view.dispatch({ changes: change })
    })

    const rawBtn = makeAction('LaTeX', 'Edit raw LaTeX tabular source', () => {
      view.dispatch({ selection: { anchor: this.nodeFrom }, scrollIntoView: true })
      view.focus()
    })

    actions.append(addRowBtn, addColBtn, rawBtn)
    footer.append(info, actions)

    container.append(table, footer)
    wrap.appendChild(container)

    if (pendingCellFocus && pendingCellFocus.nodeFrom === this.nodeFrom) {
      const target = pendingCellFocus
      pendingCellFocus = null
      window.requestAnimationFrame(() => startEditing(target.rowIdx, target.cellIdx))
    }

    return wrap
  }

  ignoreEvent(): boolean {
    return true
  }
}
