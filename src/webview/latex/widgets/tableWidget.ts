import { EditorView, WidgetType } from '@codemirror/view'
import katex from 'katex'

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
    if (ch === 'l') {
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
        const optMatch = /^[ \t]*\[[^\]]*\]/.exec(text.slice(i))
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

/**
 * Parses a `\begin{tabular}{colspec} ... \end{tabular}` block into rows and cells,
 * preserving document offsets for click-to-edit navigation.
 */
export function parseTabular(rawTabular: string, baseOffset = 0): ParsedTable | null {
  const beginRe =
    /^\\begin\{tabular\*?\}(?:\[[^\]]*\])?(?:\{[^}]*\})?\{([^}]*)\}/
  const beginMatch = beginRe.exec(rawTabular)
  if (!beginMatch) return null

  const endIdx = rawTabular.lastIndexOf('\\end{tabular')
  if (endIdx < beginMatch[0].length) return null

  const alignments = parseColSpec(beginMatch[1])
  const bodyStart = beginMatch[0].length
  const body = rawTabular.slice(bodyStart, endIdx)

  const rawRows = splitUnescaped(body, '\\\\')
  const rows: ParsedTableRow[] = []
  let pendingRuleAbove = false

  const ruleRe = /\\(?:hline|toprule|midrule|bottomrule|cline\{[^}]*\})/g

  for (const rawRow of rawRows) {
    // Mask % comments with spaces of identical length so character offsets stay 1:1 with the document
    const cleaned = rawRow.slice.replace(
      /(^|[^\\])(%[^\n]*)/g,
      (_m, pre: string, cmt: string) => pre + ' '.repeat(cmt.length)
    )
    const hasRule = ruleRe.test(cleaned)
    ruleRe.lastIndex = 0

    // Check if this row is purely rule commands & whitespace (e.g. trailing \bottomrule)
    const withoutRules = cleaned.replace(ruleRe, '').trim()
    if (!withoutRules) {
      if (hasRule) {
        if (rows.length > 0) rows[rows.length - 1].ruleBelow = true
        else pendingRuleAbove = true
      }
      continue
    }

    // Detect if a rule appeared before the first cell text
    const leadingRuleRe = /^[\s]*(?:\\(?:hline|toprule|midrule|bottomrule|cline\{[^}]*\})[\s]*)+/
    const leadingRule = leadingRuleRe.exec(cleaned)
    const ruleAbove = pendingRuleAbove || Boolean(leadingRule)
    pendingRuleAbove = false

    const rowOffsetDelta = leadingRule ? leadingRule[0].length : 0
    const rowContent = leadingRule ? cleaned.slice(leadingRule[0].length) : cleaned

    const rawCells = splitUnescaped(rowContent, '&')
    const cells: ParsedTableCell[] = rawCells.map((part) => {
      const cellBase = baseOffset + bodyStart + rawRow.offset + rowOffsetDelta + part.offset
      // Strip trailing rule commands if any while preserving start offset
      const stripped = part.slice.replace(ruleRe, '')
      const trimmed = stripped.trim()
      const leadWs = trimmed.length > 0 ? stripped.indexOf(trimmed) : Math.min(1, part.slice.length)
      const cellFrom = cellBase + leadWs
      const cellTo = cellFrom + trimmed.length

      const mcMatch = /^(\\multicolumn\{(\d+)\}\{([^}]*)\}\{)([\s\S]*)(\})$/.exec(trimmed)
      if (mcMatch) {
        const mcAligns = parseColSpec(mcMatch[3])
        const innerRaw = mcMatch[4]
        const innerTrim = innerRaw.trim()
        const innerLead = innerTrim.length > 0 ? innerRaw.indexOf(innerTrim) : 0
        const innerFrom = cellFrom + mcMatch[1].length + innerLead
        const innerTo = innerFrom + innerTrim.length
        return {
          raw: innerTrim,
          colSpan: Math.max(1, Number.parseInt(mcMatch[2], 10) || 1),
          align: mcAligns[0],
          offset: innerFrom,
          from: innerFrom,
          to: innerTo,
        }
      }
      return {
        raw: trimmed,
        colSpan: 1,
        offset: cellFrom,
        from: cellFrom,
        to: cellTo,
      }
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
  const beginRe = /^(\\begin\{tabular\*?\}(?:\[[^\]]*\])?(?:\{[^}]*\})?\{)([^}]*)(\})/
  const beginMatch = beginRe.exec(rawTabular)
  if (!beginMatch) return null

  const endIdx = rawTabular.lastIndexOf('\\end{tabular')
  if (endIdx < beginMatch[0].length) return null

  const newBegin = `${beginMatch[1]}${beginMatch[2]}l${beginMatch[3]}`
  const body = rawTabular.slice(beginMatch[0].length, endIdx)
  const rawRows = splitUnescaped(body, '\\\\')
  const ruleRe = /\\(?:hline|toprule|midrule|bottomrule|cline\{[^}]*\})/g

  let rebuilt = ''
  let cursor = 0
  for (let i = 0; i < rawRows.length; i++) {
    const rawRow = rawRows[i]
    // Preserve any separator (`\\` + optional `[4pt]`) between previous row and this one
    if (rawRow.offset > cursor) {
      rebuilt += body.slice(cursor, rawRow.offset)
    }
    const stripped = rawRow.slice.replace(/(^|[^\\])%[^\n]*/g, '$1').replace(ruleRe, '').trim()
    if (stripped.length > 0) {
      const trimmedEnd = rawRow.slice.replace(/[ \t]+$/, '')
      const trailingSpaces = rawRow.slice.slice(trimmedEnd.length)
      rebuilt += `${trimmedEnd} & ${trailingSpaces}`
    } else {
      rebuilt += rawRow.slice
    }
    cursor = rawRow.offset + rawRow.slice.length
  }
  if (cursor < body.length) {
    rebuilt += body.slice(cursor)
  }

  return {
    from: baseOffset,
    to: baseOffset + endIdx,
    insert: `${newBegin}${rebuilt}`,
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
function renderCellHtml(raw: string, macros: Record<string, string>): string {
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

    const startEditing = (rowIdx: number, cellIdx: number) => {
      const entry = cellElements[rowIdx]?.[cellIdx]
      if (!entry) return
      const { td, cell, align } = entry
      if (td.classList.contains('wx-table-editing')) return

      td.classList.add('wx-table-editing')
      const input = document.createElement('input')
      input.type = 'text'
      input.className = 'wx-table-input'
      input.style.textAlign = align
      input.value = cell.raw
      input.setAttribute('aria-label', `Table row ${rowIdx + 1}, column ${cellIdx + 1}`)

      let finished = false
      const restore = () => {
        td.classList.remove('wx-table-editing')
        td.innerHTML = renderCellHtml(cell.raw, this.macros)
      }

      const commit = (nextTarget?: { rowIdx: number; cellIdx: number }) => {
        if (finished) return
        finished = true
        const nextVal = input.value.trim()
        const changed = nextVal !== cell.raw

        if (changed) {
          if (nextTarget) {
            pendingCellFocus = { nodeFrom: this.nodeFrom, ...nextTarget }
          }
          // Replace ONLY this cell's [from, to] span without moving CM6 selection into the table
          view.dispatch({
            changes: { from: cell.from, to: cell.to, insert: nextVal },
          })
          return
        }

        restore()
        if (nextTarget) {
          startEditing(nextTarget.rowIdx, nextTarget.cellIdx)
        }
      }

      input.addEventListener('keydown', (event) => {
        event.stopPropagation()
        if (event.key === 'Escape') {
          event.preventDefault()
          finished = true
          restore()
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

      input.addEventListener('blur', () => commit())
      // Prevent CM6 from stealing mousedown inside the active input
      input.addEventListener('mousedown', (event) => event.stopPropagation())

      td.textContent = ''
      td.appendChild(input)
      input.focus()
      input.select()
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
        td.title = 'Click to edit cell (Tab for next cell, Esc to cancel)'
        td.addEventListener('mousedown', (event) => {
          if (td.classList.contains('wx-table-editing')) return
          event.preventDefault()
          event.stopPropagation()
          startEditing(rowIdx, cellIdx)
        })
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
