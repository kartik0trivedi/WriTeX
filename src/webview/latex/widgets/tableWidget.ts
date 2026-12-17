import { EditorView, WidgetType } from '@codemirror/view'
import katex from 'katex'

export type ColAlign = 'left' | 'center' | 'right'

export interface ParsedTableCell {
  raw: string
  colSpan: number
  align?: ColAlign
  /** Document offset of this cell's text so clicking jumps right into it. */
  offset: number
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
    // Strip % comments
    const cleaned = rawRow.slice.replace(/(^|[^\\])%[^\n]*/g, '$1')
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
      const cellStr = part.slice.replace(ruleRe, '').trim()
      const mcMatch = /^\\multicolumn\{(\d+)\}\{([^}]*)\}\{([\s\S]*)\}$/.exec(cellStr)
      if (mcMatch) {
        const mcAligns = parseColSpec(mcMatch[2])
        return {
          raw: mcMatch[3].trim(),
          colSpan: Math.max(1, Number.parseInt(mcMatch[1], 10) || 1),
          align: mcAligns[0],
          offset: baseOffset + bodyStart + rawRow.offset + rowOffsetDelta + part.offset,
        }
      }
      return {
        raw: cellStr,
        colSpan: 1,
        offset: baseOffset + bodyStart + rawRow.offset + rowOffsetDelta + part.offset,
      }
    })

    rows.push({ cells, ruleAbove, ruleBelow: false })
  }

  return { alignments, rows }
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
    return other.rawTabular === this.rawTabular && other.macroHash === this.macroHash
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
    parsed.rows.forEach((row, rowIdx) => {
      const tr = document.createElement('tr')
      if (rowIdx === 0 && parsed.rows.length > 1) tr.classList.add('wx-table-header-row')
      if (row.ruleAbove) tr.classList.add('wx-table-rule-top')
      if (row.ruleBelow) tr.classList.add('wx-table-rule-bottom')

      let colIdx = 0
      for (const cell of row.cells) {
        const tag = rowIdx === 0 && parsed.rows.length > 1 ? 'th' : 'td'
        const td = document.createElement(tag)
        if (cell.colSpan > 1) td.colSpan = cell.colSpan
        const align = cell.align ?? parsed.alignments[colIdx] ?? 'left'
        td.style.textAlign = align
        td.innerHTML = renderCellHtml(cell.raw, this.macros)
        td.title = 'Click to edit table in LaTeX'
        td.addEventListener('mousedown', (event) => {
          event.preventDefault()
          view.dispatch({
            selection: { anchor: Math.min(view.state.doc.length, cell.offset) },
            scrollIntoView: true,
          })
          view.focus()
        })
        tr.appendChild(td)
        colIdx += cell.colSpan
      }
      tbody.appendChild(tr)
    })

    table.appendChild(tbody)

    const footer = document.createElement('div')
    footer.className = 'wx-table-meta'
    footer.textContent = `Table · ${parsed.rows.length} × ${Math.max(1, parsed.alignments.length)} · Click any cell to edit`
    footer.addEventListener('mousedown', (event) => {
      event.preventDefault()
      view.dispatch({ selection: { anchor: this.nodeFrom }, scrollIntoView: true })
      view.focus()
    })

    container.append(table, footer)
    wrap.appendChild(container)
    return wrap
  }

  ignoreEvent(): boolean {
    return true
  }
}
