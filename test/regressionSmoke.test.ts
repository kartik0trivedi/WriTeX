import { readFileSync } from 'node:fs'
import path from 'node:path'
import { EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { latex } from '../src/webview/latex/parser'
import {
  buildBlockDecorations,
  buildInlineDecorations,
  latexDocIndexField,
} from '../src/webview/latex/widgetDecorations'

describe('DOM / CSS cursor-navigation & first-frame regression guards', () => {
  it('never applies display: flex or vertical margin directly on .cm-line in canvas.css', () => {
    const css = readFileSync(
      path.resolve(__dirname, '../src/webview/styles/canvas.css'),
      'utf8'
    )

    // Extract every CSS rule block whose selector targets .cm-line
    const ruleRe = /([^{}]*\.cm-line[^{}]*)\{([^}]*)\}/g
    let match: RegExpExecArray | null
    while ((match = ruleRe.exec(css)) !== null) {
      const selector = match[1].trim()
      const body = match[2]
      // Pseudo-elements like ::before/::after are not the .cm-line box itself
      if (selector.includes('::')) continue
      expect(body, `${selector} must not set display: flex`).not.toMatch(/display\s*:\s*flex/i)
      expect(body, `${selector} must not set vertical margin`).not.toMatch(
        /margin(?:-(?:top|bottom))?\s*:/i
      )
    }

    // Top-level block: true widget roots must not have non-zero vertical margin
    // (CM6 HeightMap measures getBoundingClientRect().height, which ignores CSS margin
    // and shifts mouse-click hit-testing downward on subsequent lines).
    const blockWidgetSelectors = [
      '.wx-preamble-wrap',
      '.wx-block-wrap',
      '.wx-math-display',
      '.wx-hidden-tag',
      '.wx-image-card',
      '.wx-table-card',
    ]
    for (const sel of blockWidgetSelectors) {
      const re = new RegExp(`(?:^|\\n)\\${sel}\\s*\\{([^}]*)\\}`)
      const m = re.exec(css)
      expect(m, `${sel} rule should exist in canvas.css`).not.toBeNull()
      const marginMatch = /margin\s*:\s*([^;]+);/.exec(m![1])
      if (marginMatch) {
        expect(marginMatch[1].trim(), `${sel} must have margin: 0`).toBe('0')
      }
      expect(m![1], `${sel} must not set margin-top/margin-bottom`).not.toMatch(
        /margin-(?:top|bottom)\s*:/i
      )
    }
  })

  it('keeps topbar pinned via flex-column viewport layout instead of fragile position: sticky', () => {
    const toolbarCss = readFileSync(
      path.resolve(__dirname, '../src/webview/styles/toolbar.css'),
      'utf8'
    )
    const topbarMatch = /(?:^|\n)\.writex-topbar\s*\{([^}]*)\}/.exec(toolbarCss)
    expect(topbarMatch).not.toBeNull()
    expect(topbarMatch![1]).not.toMatch(/position\s*:\s*sticky/i)
    expect(topbarMatch![1]).toMatch(/flex-shrink\s*:\s*0/i)
  })

  it('decorates a long document completely on frame 1 (no raw LaTeX leak at end of file)', () => {
    const paragraphs = Array.from(
      { length: 40 },
      (_, i) => `Paragraph ${i + 1} with \\textbf{bold${i}} and $x_${i} + 1$.`
    )
    const doc = [
      String.raw`\documentclass[12pt]{article}`,
      String.raw`\begin{document}`,
      ...paragraphs,
      String.raw`\begin{tabular}{ll}`,
      String.raw`  A & B \\`,
      String.raw`\end{tabular}`,
      String.raw`\end{document}`,
    ].join('\n')

    const bodyStart = doc.indexOf('Paragraph 1')
    const state = EditorState.create({
      doc,
      selection: { anchor: bodyStart },
      extensions: [latex(), latexDocIndexField],
    })

    const blockDecos = buildBlockDecorations(state)
    const inlineDecos = buildInlineDecorations(state, [{ from: 0, to: doc.length }])

    // Verify the very last paragraph's \textbf{bold39} is decorated on frame 1
    const lastBoldFrom = doc.indexOf('\\textbf{bold39}')
    let foundLastBold = false
    const iter = inlineDecos.iter()
    while (iter.value) {
      if (iter.from === lastBoldFrom) foundLastBold = true
      iter.next()
    }
    expect(foundLastBold).toBe(true)

    // Verify tabular block at the end of the file is replaced by TableWidget on frame 1
    const tabFrom = doc.indexOf('\\begin{tabular}')
    let foundTable = false
    const bIter = blockDecos.iter()
    while (bIter.value) {
      if (bIter.from === tabFrom) foundTable = true
      bIter.next()
    }
    expect(foundTable).toBe(true)
  })
})
