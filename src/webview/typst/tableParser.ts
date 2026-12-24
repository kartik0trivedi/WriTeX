import { EditorView, WidgetType } from '@codemirror/view'
import { openCellInput, registerCell } from '../ui/cellInput'
import type { ColAlign, ParsedTableCell, ParsedTableRow } from '../latex/widgets/tableWidget'

export interface ParsedTypstTable {
  columns: number
  alignments: ColAlign[]
  rows: ParsedTableRow[]
  /** Offset right before the closing `)` of `#table(...)` for appending rows. */
  closeParenOffset: number
}

/** Splits top-level comma-separated arguments inside `table(...)`, preserving offsets. */
function splitTopLevelArgs(inner: string, baseOffset: number): Array<{ text: string; from: number; to: number }> {
  const args: Array<{ text: string; from: number; to: number }> = []
  let parenDepth = 0
  let bracketDepth = 0
  let braceDepth = 0
  let inString = false
  let start = 0

  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i]
    if (ch === '\\' && inString) {
      i += 1
      continue
    }
    if (ch === '"') {
      inString = !inString
      continue
    }
    if (inString) continue
    if (ch === '(') parenDepth += 1
    else if (ch === ')') parenDepth = Math.max(0, parenDepth - 1)
    else if (ch === '[') bracketDepth += 1
    else if (ch === ']') bracketDepth = Math.max(0, bracketDepth - 1)
    else if (ch === '{') braceDepth += 1
    else if (ch === '}') braceDepth = Math.max(0, braceDepth - 1)
    else if (ch === ',' && parenDepth === 0 && bracketDepth === 0 && braceDepth === 0) {
      args.push({ text: inner.slice(start, i), from: baseOffset + start, to: baseOffset + i })
      start = i + 1
    }
  }
  const tail = inner.slice(start)
  if (tail.trim().length > 0) {
    args.push({ text: tail, from: baseOffset + start, to: baseOffset + inner.length })
  }
  return args
}

function parseColumnsCount(val: string): number {
  const trimmed = val.trim()
  const intMatch = /^(\d+)$/.exec(trimmed)
  if (intMatch) return Math.max(1, Number(intMatch[1]))
  if (trimmed.startsWith('(') && trimmed.endsWith(')')) {
    const inner = trimmed.slice(1, -1).trim()
    if (!inner) return 1
    return Math.max(1, inner.split(',').filter((p) => p.trim().length > 0).length)
  }
  return 1
}

function extractBracketCell(
  arg: { text: string; from: number; to: number }
): ParsedTableCell | null {
  const leadSpaces = arg.text.length - arg.text.trimStart().length
  const trimmed = arg.text.trim()
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    const openBracket = arg.from + leadSpaces
    const closeBracket = openBracket + trimmed.length - 1
    const raw = trimmed.slice(1, -1)
    return {
      raw,
      colSpan: 1,
      offset: openBracket + 1,
      from: openBracket + 1,
      to: closeBracket,
      hasComment: /(?:^|[^:])\/\/|\/\*/.test(raw),
    }
  }
  return null
}

/**
 * Parses a Typst `#table(...)` call into structured rows & exact editable cell spans.
 */
export function parseTypstTable(raw: string, baseOffset: number): ParsedTypstTable | null {
  const openParen = raw.indexOf('(')
  const closeParen = raw.lastIndexOf(')')
  if (openParen < 0 || closeParen <= openParen) return null

  const inner = raw.slice(openParen + 1, closeParen)
  const topArgs = splitTopLevelArgs(inner, baseOffset + openParen + 1)

  let columns = 1
  const cells: ParsedTableCell[] = []
  let headerRowCount = 0

  for (const arg of topArgs) {
    const trimmed = arg.text.trim()
    if (/^columns\s*:/.test(trimmed)) {
      columns = parseColumnsCount(trimmed.replace(/^columns\s*:/, ''))
      continue
    }
    if (/^[a-zA-Z_-]+\s*:/.test(trimmed)) {
      // Other named args like align:, stroke:, inset:, fill:
      continue
    }
    if (trimmed.startsWith('table.header(') && trimmed.endsWith(')')) {
      const lead = arg.text.length - arg.text.trimStart().length
      const hOpen = trimmed.indexOf('(')
      const hInner = trimmed.slice(hOpen + 1, -1)
      const hArgs = splitTopLevelArgs(hInner, arg.from + lead + hOpen + 1)
      let added = 0
      for (const hArg of hArgs) {
        const cell = extractBracketCell(hArg)
        if (cell) {
          cells.push(cell)
          added += 1
        }
      }
      if (added > 0) headerRowCount = Math.ceil(added / Math.max(1, columns))
      continue
    }
    const cell = extractBracketCell(arg)
    if (cell) cells.push(cell)
  }

  if (cells.length === 0) return null
  const colCount = Math.max(1, columns)
  const rows: ParsedTableRow[] = []
  for (let i = 0; i < cells.length; i += colCount) {
    const rowIdx = rows.length
    rows.push({
      cells: cells.slice(i, i + colCount),
      ruleAbove: rowIdx === 0,
      ruleBelow: rowIdx === (headerRowCount > 0 ? headerRowCount - 1 : 0),
    })
  }

  return {
    columns: colCount,
    alignments: Array.from({ length: colCount }, () => 'left' as ColAlign),
    rows,
    closeParenOffset: baseOffset + closeParen,
  }
}

export class TypstTableWidget extends WidgetType {
  constructor(
    readonly raw: string,
    readonly nodeFrom: number,
    readonly nodeTo: number
  ) {
    super()
  }

  eq(other: TypstTableWidget): boolean {
    return (
      other.raw === this.raw &&
      other.nodeFrom === this.nodeFrom &&
      other.nodeTo === this.nodeTo
    )
  }

  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement('div')
    wrap.className = 'wx-block-wrap wx-table-wrap'

    const parsed = parseTypstTable(this.raw, this.nodeFrom)
    if (!parsed || parsed.rows.length === 0) {
      const pre = document.createElement('pre')
      pre.className = 'wx-code-block'
      pre.textContent = this.raw
      wrap.appendChild(pre)
      return wrap
    }

    const table = document.createElement('table')
    table.className = 'wx-table'
    const tbody = document.createElement('tbody')
    const flatCells: ParsedTableCell[] = []

    parsed.rows.forEach((row, rowIdx) => {
      const tr = document.createElement('tr')
      if (row.ruleAbove) tr.classList.add('wx-tr-rule-top')
      if (row.ruleBelow) tr.classList.add('wx-tr-rule-bottom')
      if (rowIdx === 0 && parsed.rows.length > 1) tr.classList.add('wx-tr-header')

      row.cells.forEach((cell, colIdx) => {
        const td = document.createElement(rowIdx === 0 ? 'th' : 'td')
        td.className = 'wx-td wx-td-editable'
        td.style.textAlign = parsed.alignments[colIdx] ?? 'left'
        td.textContent = cell.raw.trim()
        td.title = 'Click to edit cell'

        const flatIndex = flatCells.length
        flatCells.push(cell)

        td.addEventListener('mousedown', (event) => {
          event.preventDefault()
          event.stopPropagation()
          this.openCellEditor(view, td, cell, flatIndex, flatCells)
        })

        registerCell(td, cell.from, (draft) =>
          this.openCellEditor(view, td, cell, flatIndex, flatCells, draft)
        )

        tr.appendChild(td)
      })
      tbody.appendChild(tr)
    })

    table.appendChild(tbody)

    const container = document.createElement('div')
    container.className = 'wx-table-container'

    const footer = document.createElement('div')
    footer.className = 'wx-table-meta'

    const info = document.createElement('span')
    info.textContent = `Table · ${parsed.rows.length} × ${parsed.columns} · Click any cell to edit`

    const actions = document.createElement('span')
    actions.className = 'wx-table-actions'

    const addRowBtn = document.createElement('button')
    addRowBtn.type = 'button'
    addRowBtn.className = 'wx-table-action-btn'
    addRowBtn.textContent = '+ Row'
    addRowBtn.title = 'Add a row to the table'
    addRowBtn.addEventListener('mousedown', (event) => {
      event.preventDefault()
      event.stopPropagation()
      const newCells = Array.from({ length: parsed.columns }, () => '[ ]').join(', ')
      const before = view.state.sliceDoc(Math.max(0, parsed.closeParenOffset - 10), parsed.closeParenOffset)
      const needsComma = !/,\s*$/.test(before)
      const insert = `${needsComma ? ',' : ''}\n  ${newCells},\n`
      view.dispatch({
        changes: { from: parsed.closeParenOffset, to: parsed.closeParenOffset, insert },
      })
    })

    const rawBtn = document.createElement('button')
    rawBtn.type = 'button'
    rawBtn.className = 'wx-table-action-btn'
    rawBtn.textContent = 'Typst'
    rawBtn.title = 'Edit raw Typst #table(...) source'
    rawBtn.addEventListener('mousedown', (event) => {
      event.preventDefault()
      event.stopPropagation()
      view.dispatch({ selection: { anchor: this.nodeFrom }, scrollIntoView: true })
      view.focus()
    })

    actions.append(addRowBtn, rawBtn)
    footer.append(info, actions)
    container.append(table, footer)
    wrap.appendChild(container)
    return wrap
  }

  private openCellEditor(
    view: EditorView,
    td: HTMLTableCellElement,
    cell: ParsedTableCell,
    flatIndex: number,
    flatCells: ParsedTableCell[],
    draft?: string
  ): void {
    if (td.querySelector('input')) return
    if (cell.hasComment) {
      // Show the source instead, where the comment can be seen and kept
      view.dispatch({ selection: { anchor: cell.from }, scrollIntoView: true })
      view.focus()
      return
    }
    const input = document.createElement('input')
    input.type = 'text'
    input.className = 'wx-table-cell-input'
    const editing = openCellInput({
      view,
      input,
      cell,
      draft,
      restore: () => {
        td.textContent = cell.raw.trim()
      },
    })
    td.textContent = ''
    td.appendChild(input)
    input.focus()
    if (draft === undefined) input.select()

    const commit = (moveDelta = 0) => {
      editing.commit()
      if (moveDelta !== 0) {
        const nextIdx = flatIndex + moveDelta
        if (nextIdx >= 0 && nextIdx < flatCells.length) {
          requestAnimationFrame(() => {
            const cells = view.dom.querySelectorAll('.wx-table-wrap .wx-td-editable')
            const target = cells[nextIdx] as HTMLElement | undefined
            target?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
          })
        }
      }
    }

    input.addEventListener('keydown', (event) => {
      event.stopPropagation()
      if (event.key === 'Escape') {
        editing.cancel()
      } else if (event.key === 'Enter') {
        event.preventDefault()
        commit(0)
      } else if (event.key === 'Tab') {
        event.preventDefault()
        commit(event.shiftKey ? -1 : 1)
      }
    })
  }

  ignoreEvent(): boolean {
    return true
  }
}
