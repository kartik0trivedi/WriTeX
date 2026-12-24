import { EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { computeGitDiffHunks, revertHunkChange } from '../src/shared/gitVisualDiff'
import { type PageSetup, applyPageSetup, parsePageSetup } from '../src/shared/pageSetup'
import { acceptMark, rejectMark, scanReviewMarks } from '../src/shared/review'
import { applyTypstPageSetup, parseTypstPageSetup } from '../src/shared/typstPageSetup'
import { latex } from '../src/webview/latex/parser'
import { setSuggestEffect, suggestMode, untrackedEdit } from '../src/webview/latex/suggestMode'
import {
  computeAddColChange,
  parseColSpec,
  parseTabular,
} from '../src/webview/latex/widgets/tableWidget'
import { cellDisplayText, relocateCell } from '../src/webview/ui/cellInput'

const table = (spec: string, body: string) => `\\begin{tabular}{${spec}}\n${body}\n\\end{tabular}`
const cells = (raw: string) => parseTabular(raw)?.rows.map((r) => r.cells.map((c) => c.raw))
const addColumn = (raw: string) => {
  const c = computeAddColChange(raw, 0)!
  return raw.slice(0, c.from) + c.insert + raw.slice(c.to)
}

describe('tables', () => {
  it('reads column specs with nested braces', () => {
    const body = 'A & B \\\\\n1 & 2 \\\\'
    for (const spec of ['@{}lc@{}', 'lp{3cm}', '@{}>{\\raggedright}p{2cm}l@{}', '*{2}{c}']) {
      expect(cells(table(spec, body)), spec).toEqual([['A', 'B'], ['1', '2']])
      expect(parseColSpec(spec), spec).toHaveLength(2)
    }
    const starred = '\\begin{tabular*}{\\textwidth}{@{\\extracolsep{\\fill}}lc}\nA & B \\\\\n\\end{tabular*}'
    expect(cells(starred)).toEqual([['A', 'B']])
  })

  it('adds a column without damaging the spec, rules or comments', () => {
    expect(addColumn(table('@{}lc@{}', 'A & B \\\\'))).toBe(table('@{}lcl@{}', 'A & B &  \\\\'))
    const withComment = addColumn(table('lc', 'A & B % note & more\n\\\\\n\\cmidrule(lr){1-2}\n1 & 2 \\\\'))
    expect(withComment).toBe(table('lcl', 'A & B &  % note & more\n\\\\\n\\cmidrule(lr){1-2}\n1 & 2 &  \\\\'))
    expect(cells(withComment)?.map((r) => r.length)).toEqual([3, 3])
  })

  it('keeps rules and spacing out of the cells', () => {
    const raw = table('lc', 'A & B \\\\\n\\addlinespace\nAge & 2 \\\\\n\\cmidrule(lr){2-2}\nSex & 3 \\\\ \\addlinespace[2pt] \\bottomrule')
    expect(cells(raw)).toEqual([['A', 'B'], ['Age', '2'], ['Sex', '3']])
  })

  it('reports exact source for every cell and flags comments', () => {
    const raw = table('lc', 'A & x % keep, me\ny \\\\ % after & row\n1 & \\multicolumn{1}{@{}c}{ two } \\\\')
    const parsed = parseTabular(raw, 0)!
    for (const row of parsed.rows) {
      for (const c of row.cells) expect(raw.slice(c.from, c.to)).toBe(c.raw)
    }
    expect(parsed.rows[0].cells.map((c) => c.hasComment)).toEqual([false, true])
    expect(parsed.rows[1].cells.map((c) => c.raw)).toEqual(['1', 'two'])
    expect(cellDisplayText('long\n  text')).toBe('long text')
  })

  it('finds a cell again after the text around it changed', () => {
    const before = `Intro. ${table('l', 'cell \\\\')} End.`
    const from = before.indexOf('cell')
    const cell = { raw: 'cell', from, to: from + 4 }
    expect(relocateCell(before, `NEW ${before}`, cell)).toEqual({ from: from + 4, to: from + 8 })
    expect(relocateCell(before, before.replace('cell', 'gone'), cell)).toBeNull()
  })
})

const body = '\n\\begin{document}\nx\n\\end{document}'
const setup = (doc: string, patch: Partial<PageSetup>) =>
  applyPageSetup(doc, { ...parsePageSetup(doc), ...patch })

describe('Page Setup changes only what was asked', () => {
  it('returns the document unchanged when nothing differs', () => {
    const doc = `% \\documentclass{old}\n\\documentclass[man,floatsintext]{apa7}\n\\usepackage[margin=1.25in]{geometry}${body}`
    expect(setup(doc, {})).toBe(doc)
  })

  it('keeps a custom margin and class options', () => {
    const doc = `\\documentclass[12pt]{article}\n\\usepackage[margin=1.25in]{geometry}${body}`
    expect(setup(doc, { fontSize: '11pt' })).toBe(doc.replace('12pt', '11pt'))
    const apa = `\\documentclass[man,floatsintext]{apa7}${body}`
    expect(setup(apa, { footnoteStyle: 'roman' })).toContain('\\documentclass[man,floatsintext]{apa7}\n')
  })

  it('replaces side margins with a preset, which would otherwise have no effect', () => {
    const doc = `\\documentclass{article}\n\\usepackage[left=1in,right=1in,headheight=14pt]{geometry}${body}`
    expect(setup(doc, { margins: 'narrow' })).toContain('\\usepackage[margin=0.5in, headheight=14pt]{geometry}')
  })

  it('leaves comments and the author’s own definitions alone', () => {
    const doc = `% \\documentclass{old}\n\\documentclass{article}\n\\usepackage{setspace}\n\\doublespacing\n\\newenvironment{q}{%\n  \\singlespacing\n}{}${body}`
    const out = setup(doc, { fontSize: '12pt', lineSpacing: 'single' })
    expect(out).toBe(doc.replace('\\documentclass{article}', '\\documentclass[12pt]{article}').replace('\\doublespacing\n', ''))
  })

  it('keeps other Typst arguments', () => {
    const doc = '#set page(margin: (x: 2cm, y: 3cm), header: [Hi])\n#set text(font: "Inter", size: 10pt)\nBody'
    const out = applyTypstPageSetup(doc, { ...parseTypstPageSetup(doc), fontSize: '12pt', columns: 'twocolumn' })
    expect(out).toBe(
      '#set page(margin: (x: 2cm, y: 3cm), header: [Hi], columns: 2)\n#set text(font: "Inter", size: 12pt)\nBody'
    )
  })
})

const HEAD = '\\begin{document}\n'
type Change = [number, number, string]

function suggest(text: string, changes: Change[], userEvent: string) {
  const off = HEAD.length
  const start = EditorState.create({ doc: HEAD + text, extensions: [latex(), suggestMode()] })
  const on = start.update({ effects: setSuggestEffect.of({ on: true, author: 'KT' }) }).state
  const tr = on.update({
    changes: changes.map(([from, to, insert]) => ({ from: from + off, to: to + off, insert })),
    userEvent,
  })
  return {
    text: tr.state.doc.toString().slice(off),
    warned: tr.effects.some((e) => e.is(untrackedEdit)),
  }
}

/** Applies accept or reject to every mark. */
function resolveAll(text: string, action: typeof acceptMark): string {
  let out = text
  for (let mark = scanReviewMarks(out)[0]; mark; mark = scanReviewMarks(out)[0]) {
    const change = action(mark)
    out = out.slice(0, change.from) + change.insert + out.slice(change.to)
  }
  return out
}

describe('suggest mode', () => {
  it('tracks edits across paragraphs, items, headings and cells in pieces', () => {
    const cases: Array<[string, Change[], string, string]> = [
      ['one two\n\nthree four', [[4, 14, '']], 'delete.selection', 'one \\deleted[id=KT]{two}\n\n\\deleted[id=KT]{three} four'],
      ['ab', [[1, 1, 'x\n\ny']], 'input.paste', 'a\\added[id=KT]{x}\n\n\\added[id=KT]{y}b'],
      ['\\item one\n\\item two', [[9, 19, '']], 'delete.selection', '\\item one\n\\item \\deleted[id=KT]{two}'],
      ['\\section{Hi} text', [[0, 12, '']], 'delete.selection', '\\section{\\deleted[id=KT]{Hi}} text'],
      ['a & b', [[0, 5, '']], 'delete.selection', '\\deleted[id=KT]{a }&\\deleted[id=KT]{ b}'],
      ['cat and cat', [[0, 3, 'dog'], [8, 11, 'dog']], 'input.replace.all', '\\replaced[id=KT]{dog}{cat} and \\replaced[id=KT]{dog}{cat}'],
      ['one two', [[0, 4, ''], [7, 7, ' one']], 'move.drop', '\\deleted[id=KT]{one }two\\added[id=KT]{ one}'],
    ]
    for (const [text, changes, event, expected] of cases) {
      const result = suggest(text, changes, event)
      expect(result).toEqual({ text: expected, warned: false })
      expect(resolveAll(result.text, rejectMark).replace(/\n\n/g, '')).toBe(
        event === 'input.paste' ? text : text.replace(/\n\n/g, '')
      )
    }
  })

  it('says so when an edit cannot be tracked', () => {
    expect(suggest('cost $a+b$ here', [[3, 7, '']], 'delete.selection')).toEqual({ text: 'cos+b$ here', warned: true })
    expect(suggest('ab', [[1, 1, ' 5% ']], 'input.paste')).toEqual({ text: 'a 5% b', warned: true })
    expect(suggest('\\cite{ab}', [[7, 7, 'x']], 'input.type')).toEqual({ text: '\\cite{axb}', warned: false })
  })
})

describe('Git comparison', () => {
  it('sees non-breaking spaces', () => {
    const base = 'Table\u00a01 shows \u00a0 this'
    const current = 'Table 1 shows this'
    let text = current
    for (const hunk of computeGitDiffHunks(base, current).reverse()) {
      const c = revertHunkChange(hunk)
      text = text.slice(0, c.from) + c.insert + text.slice(c.to)
    }
    expect(text).toBe(base)
  })
})
