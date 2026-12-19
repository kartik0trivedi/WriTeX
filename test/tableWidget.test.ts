import { describe, expect, it } from 'vitest'
import { formatCitationAuthorYear, formatCitationTooltip } from '../src/webview/latex/autocomplete'
import {
  computeAddColChange,
  computeAddRowChange,
  parseColSpec,
  parseTabular,
} from '../src/webview/latex/widgets/tableWidget'

describe('Visual Table (tabular) parser', () => {
  it('parses column specs including vertical bars and p{width} columns', () => {
    expect(parseColSpec('|l|c|r|p{3cm}|')).toEqual(['left', 'center', 'right', 'left'])
  })

  it('parses booktabs rows, rules, and \\multicolumn cells with offsets', () => {
    const raw = [
      String.raw`\begin{tabular}{lcr}`,
      String.raw`  \toprule`,
      String.raw`  Variable & \multicolumn{2}{c}{Estimates} \\`,
      String.raw`  \midrule`,
      String.raw`  Age & $0.42$ & $p < 0.01$ \\`,
      String.raw`  \bottomrule`,
      String.raw`\end{tabular}`,
    ].join('\n')

    const parsed = parseTabular(raw, 100)
    expect(parsed).not.toBeNull()
    expect(parsed?.alignments).toEqual(['left', 'center', 'right'])
    expect(parsed?.rows).toHaveLength(2)

    expect(parsed?.rows[0].ruleAbove).toBe(true)
    expect(parsed?.rows[0].cells[0].raw).toBe('Variable')
    expect(parsed?.rows[0].cells[1]).toMatchObject({
      raw: 'Estimates',
      colSpan: 2,
      align: 'center',
    })

    expect(parsed?.rows[1].ruleAbove).toBe(true)
    expect(parsed?.rows[1].ruleBelow).toBe(true)
    expect(parsed?.rows[1].cells[1].raw).toBe('$0.42$')
    expect(parsed?.rows[1].cells[0].offset).toBeGreaterThan(100)

    // Verify exact [from, to] cell spans slice out the exact editable text (including inside \multicolumn)
    const mcCell = parsed!.rows[0].cells[1]
    expect(raw.slice(mcCell.from - 100, mcCell.to - 100)).toBe('Estimates')
    const valCell = parsed!.rows[1].cells[1]
    expect(raw.slice(valCell.from - 100, valCell.to - 100)).toBe('$0.42$')
  })

  it('adds a row before \\bottomrule and adds a column losslessly', () => {
    const raw = [
      String.raw`\begin{tabular}{lr}`,
      String.raw`  \toprule`,
      String.raw`  Model & Score \\`,
      String.raw`  \midrule`,
      String.raw`  Base & 84.2 \\`,
      String.raw`  \bottomrule`,
      String.raw`\end{tabular}`,
    ].join('\n')

    const rowChange = computeAddRowChange(raw, 0)
    expect(rowChange).not.toBeNull()
    const withRow = raw.slice(0, rowChange!.from) + rowChange!.insert + raw.slice(rowChange!.to)
    const parsedRow = parseTabular(withRow, 0)
    expect(parsedRow?.rows).toHaveLength(3)
    expect(withRow).toContain('\\bottomrule')

    const colChange = computeAddColChange(raw, 0)
    expect(colChange).not.toBeNull()
    const withCol = raw.slice(0, colChange!.from) + colChange!.insert + raw.slice(colChange!.to)
    const parsedCol = parseTabular(withCol, 0)
    expect(parsedCol?.alignments).toEqual(['left', 'right', 'left'])
    expect(parsedCol?.rows[0].cells).toHaveLength(3)
    expect(parsedCol?.rows[1].cells).toHaveLength(3)
  })
})

describe('Rich citation author-year formatting', () => {
  it('formats 1, 2, and 3+ authors cleanly', () => {
    expect(
      formatCitationAuthorYear({
        key: 'einstein1905',
        entryType: 'article',
        author: 'Albert Einstein',
        year: '1905',
        file: 'refs.bib',
      })
    ).toBe('Einstein, 1905')

    expect(
      formatCitationAuthorYear({
        key: 'trivedi2026',
        entryType: 'article',
        author: 'Trivedi, Kartik and Azad, Chandra Shekhar',
        year: '2026',
        file: 'refs.bib',
      })
    ).toBe('Trivedi & Azad, 2026')

    const entry3 = {
      key: 'vaswani2017',
      entryType: 'inproceedings',
      author: 'Ashish Vaswani and Noam Shazeer and Niki Parmar',
      year: '2017',
      title: 'Attention Is All You Need',
      file: 'refs.bib',
    }
    expect(formatCitationAuthorYear(entry3)).toBe('Vaswani et al., 2017')
    expect(formatCitationTooltip(entry3)).toBe(
      'Vaswani et al., 2017 — Attention Is All You Need'
    )
  })
})
