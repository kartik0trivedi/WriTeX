import { EditorState, Transaction } from '@codemirror/state'
import { afterEach, describe, expect, it } from 'vitest'
import { detectDialectFromPath, getSharedDialect } from '../src/shared/dialect'
import { EDITABLE_LIVE_EXTS } from '../src/shared/liveFolder'
import { groupCommentThreads } from '../src/shared/review'
import {
  extractTypstIncludes,
  extractTypstLabels,
  findTypstPreamble,
  parseTypstBuildErrors,
  scanTypstSafety,
} from '../src/shared/typstIndex'
import { applyTypstPageSetup, parseTypstPageSetup } from '../src/shared/typstPageSetup'
import {
  acceptTypstMark,
  editTypstCommentChange,
  isAllowedTypstSuggestEdit,
  rejectTypstMark,
  replyTypstChange,
  scanTypstReviewMarks,
} from '../src/shared/typstReview'
import { TYPST_TEMPLATES } from '../src/shared/typstTemplates'
import { getWebviewDialect } from '../src/webview/dialect/registry'
import { setSuggestEffect } from '../src/webview/latex/suggestMode'
import { setStyleRulesEffect } from '../src/webview/latex/widgetDecorations'
import { typstMathToLatex } from '../src/webview/typst/mathTranslator'
import { parseTypstTable } from '../src/webview/typst/tableParser'
import {
  computeBlockStyleChange,
  computeWrapToggle,
  detectBlockStyle,
  detectListEnvironment,
  isFormatActive,
  setFormattingDialect,
} from '../src/webview/ui/floatingToolbar'
import { extractOutline } from '../src/webview/ui/outlineSidebar'
import { collectAvailableLabels, formatRefSnippet } from '../src/webview/ui/refPicker'

describe('Typst shared dialect & indexing', () => {
  it('detects dialect from file path and resolves registered adapters', () => {
    expect(detectDialectFromPath('paper.typ')).toBe('typst')
    expect(detectDialectFromPath('sections/intro.TYP')).toBe('typst')
    expect(detectDialectFromPath('paper.tex')).toBe('latex')

    const typ = getSharedDialect('typst')
    expect(typ.id).toBe('typst')
    expect(typ.formatCitation(['smith2024', 'azad2025'])).toBe('@smith2024 @azad2025')
    expect(typ.formatImageSnippet('fig/plot.png')).toBe('#image("fig/plot.png", width: 80%)')
  })

  it('extracts <label> anchors with heading context and skips comments/code fences', () => {
    const src = [
      '= Introduction <sec:intro>',
      '// <ignored-comment>',
      'Some text with a formula.',
      '```typst',
      '<ignored-in-fence>',
      '```',
      '== Methods',
      'See @sec:intro and <eq:loss>.',
      '#include "sections/results.typ"',
    ].join('\n')

    const labels = extractTypstLabels(src, 'main.typ')
    expect(labels.map((l) => ({ key: l.key, context: l.context }))).toEqual([
      { key: 'sec:intro', context: 'Introduction' },
      { key: 'eq:loss', context: 'Methods' },
    ])
    expect(extractTypstIncludes(src)).toEqual(['sections/results.typ'])
  })

  it('blocks path traversal in Typst file reads while allowing Universe imports and local assets', () => {
    const safe = [
      '#import "@preview/zebra-mark:0.1.0": *',
      '#image("figures/chart.png")',
      '#include "sections/intro.typ"',
    ].join('\n')
    expect(scanTypstSafety(safe)).toEqual([])

    const bad = [
      '#read("../../etc/passwd")',
      '#image("/tmp/leak.png")',
    ].join('\n')
    const issues = scanTypstSafety(bad)
    expect(issues).toHaveLength(2)
    expect(issues.every((i) => i.severity === 'block')).toBe(true)
  })
})

describe('Typst math translator (Typst -> KaTeX LaTeX)', () => {
  it('translates common academic Typst math expressions cleanly', () => {
    expect(typstMathToLatex('sum_(i=1)^n alpha_i / n')).toBe('\\sum_{i=1}^n \\frac{\\alpha_i}{n}')
    expect(typstMathToLatex('sqrt(x^2 + y^2) <= infinity')).toBe('\\sqrt{x^2 + y^2}  \\le  \\infty')
    expect(typstMathToLatex('(a + b)/(c + d) => x != 0')).toBe('\\frac{a + b}{c + d}  \\Rightarrow  x  \\ne  0')
    expect(typstMathToLatex('bb(R)^n "for all" x in A')).toBe('\\mathbb{R}^n \\text{for all} x \\in A')
  })
})

describe('Typst CodeMirror 6 dialect & visual decorations', () => {
  it('mounts codemirror-typst and builds visual decorations without errors', () => {
    const adapter = getWebviewDialect('typst')
    expect(adapter.id).toBe('typst')

    const doc = [
      '= Title <sec:title>',
      '',
      'Here is *bold*, _italic_, `code`, #underline[underlined], and #smallcaps[Small].',
      '- Bullet one',
      'Inline math $alpha + beta$ and ref @sec:title with #footnote[A note].',
      '#link("https://typst.app")[Typst Site]',
      '',
      '$ sum_(i=1)^n x_i / n $',
    ].join('\n')

    const state = EditorState.create({
      doc,
      selection: { anchor: 0 },
      extensions: [adapter.languageExtension(), adapter.decorationsExtension()],
    })
    expect(state.doc.toString()).toBe(doc)
  })
})

describe('Typst formatting, Page Setup, templates & outline (Phase 2)', () => {
  afterEach(() => {
    setFormattingDialect('latex')
  })

  it('toggles Typst inline formatting (*bold*, _italic_, #underline[], `code`) without duplicate nesting', () => {
    setFormattingDialect('typst')
    const base = EditorState.create({ doc: 'Hello world', selection: { anchor: 6, head: 11 } })

    const wrapBold = computeWrapToggle(base, '\\textbf{', '}')
    const boldState = base.update({ changes: wrapBold.changes, selection: wrapBold.selection }).state
    expect(boldState.doc.toString()).toBe('Hello *world*')
    expect(isFormatActive(boldState, '\\textbf{', '}')).toBe(true)

    // Toggling again unwraps cleanly instead of producing **world**
    const unwrapBold = computeWrapToggle(boldState, '\\textbf{', '}')
    const plainState = boldState.update({ changes: unwrapBold.changes }).state
    expect(plainState.doc.toString()).toBe('Hello world')

    // Bracketed Typst function wrapper (#underline[...])
    const wrapUl = computeWrapToggle(base, '\\underline{', '}')
    const ulState = base.update({ changes: wrapUl.changes, selection: wrapUl.selection }).state
    expect(ulState.doc.toString()).toBe('Hello #underline[world]')
    expect(isFormatActive(ulState, '\\underline{', '}')).toBe(true)
    const unwrapUl = computeWrapToggle(ulState, '\\underline{', '}')
    expect(ulState.update({ changes: unwrapUl.changes }).state.doc.toString()).toBe('Hello world')
  })

  it('switches Typst block styles (= H1, == H2, #quote[], Body) and detects lists', () => {
    setFormattingDialect('typst')
    const s1 = EditorState.create({ doc: 'Introduction', selection: { anchor: 2 } })
    expect(detectBlockStyle(s1)).toBe('body')

    const toH1 = computeBlockStyleChange(s1, 'section')!
    const sH1 = s1.update({ changes: toH1.changes, selection: toH1.selection }).state
    expect(sH1.doc.toString()).toBe('= Introduction')
    expect(detectBlockStyle(sH1)).toBe('section')

    const toQuote = computeBlockStyleChange(sH1, 'quote')!
    const sQuote = sH1.update({ changes: toQuote.changes, selection: toQuote.selection }).state
    expect(sQuote.doc.toString()).toBe('#quote[Introduction]')
    expect(detectBlockStyle(sQuote)).toBe('quote')
    expect(detectListEnvironment(sQuote)).toBe('quote')

    const sBullet = EditorState.create({ doc: '- First item', selection: { anchor: 4 } })
    expect(detectListEnvironment(sBullet)).toBe('itemize')
    const sEnum = EditorState.create({ doc: '+ First item', selection: { anchor: 4 } })
    expect(detectListEnvironment(sEnum)).toBe('enumerate')
  })

  it('parses and updates Typst #set page/text/par/footnote rules cleanly', () => {
    const initial = '= Hello\n\nBody text.\n'
    const setup = parseTypstPageSetup(initial)
    expect(setup.paperSize).toBe('letterpaper')

    const updated = applyTypstPageSetup(initial, {
      ...setup,
      paperSize: 'a4paper',
      margins: 'narrow',
      columns: 'twocolumn',
      fontSize: '12pt',
      lineSpacing: 'double',
      footnoteStyle: 'roman',
    })
    expect(updated).toContain('#set page(paper: "a4", margin: 0.5in, columns: 2)')
    expect(updated).toContain('#set text(size: 12pt)')
    expect(updated).toContain('#set par(leading: 1.5em)')
    expect(updated).toContain('#set footnote(numbering: "i")')

    const reparsed = parseTypstPageSetup(updated)
    expect(reparsed.paperSize).toBe('a4paper')
    expect(reparsed.margins).toBe('narrow')
    expect(reparsed.columns).toBe('twocolumn')
    expect(reparsed.fontSize).toBe('12pt')
    expect(reparsed.lineSpacing).toBe('double')
    expect(reparsed.footnoteStyle).toBe('roman')
  })

  it('extracts Typst outline headings and provides Typst starter templates', () => {
    const src = [
      '= Introduction <sec:intro>',
      '// == Ignored comment heading',
      '```typst',
      '= Ignored code heading',
      '```',
      '== Methods',
      '=== Sample',
    ].join('\n')
    const outline = extractOutline(src, 'typst')
    expect(outline.map((i) => ({ level: i.level, title: i.title }))).toEqual([
      { level: 1, title: 'Introduction' },
      { level: 2, title: 'Methods' },
      { level: 3, title: 'Sample' },
    ])
    expect(TYPST_TEMPLATES.length).toBeGreaterThanOrEqual(4)
  })

  it('parses Typst #table(...) into exact editable cell spans (Phase 3)', () => {
    const src = `#table(
  columns: 2,
  table.header([Metric], [Value]),
  [Accuracy], [94.2%],
)`
    const parsed = parseTypstTable(src, 0)
    expect(parsed).not.toBeNull()
    expect(parsed!.columns).toBe(2)
    expect(parsed!.rows).toHaveLength(2)
    expect(parsed!.rows[0].cells.map((c) => c.raw)).toEqual(['Metric', 'Value'])
    expect(parsed!.rows[1].cells.map((c) => c.raw)).toEqual(['Accuracy', '94.2%'])

    // Verify exact editable offsets slice back to cell content
    const cell = parsed!.rows[1].cells[1]
    expect(src.slice(cell.from, cell.to)).toBe('94.2%')
  })

  it('collects Typst <label> anchors and formats @key cross-references (Phase 3)', () => {
    setFormattingDialect('typst')
    const doc = '= Results <sec:results>\nSee @sec:results and <tab:summary>.'
    const labels = collectAvailableLabels(doc, [])
    expect(labels.map((l) => l.key)).toEqual(['sec:results', 'tab:summary'])
    expect(formatRefSnippet(labels[0])).toBe('@sec:results')
    expect(formatRefSnippet(labels[1])).toBe('@tab:summary')
  })
})

describe('Typst @preview/zebra-mark review, Suggest mode & JSON grammar (Phase 4)', () => {
  it('scans, accepts, rejects, edits, and replies to @preview/zebra-mark review marks', () => {
    const src = [
      'Hello #add(by: "CA")[new] and #del(by: "CA")[old] and #replace(by: "CA")[before][after].',
      'Check #comment(by: "CA", on: [42 kg])[Check units]#comment(by: "ME")[Fixed!]',
    ].join('\n')

    const marks = scanTypstReviewMarks(src)
    expect(marks.map((m) => m.kind)).toEqual([
      'added',
      'deleted',
      'replaced',
      'highlight',
      'comment',
    ])

    // Accept & reject transforms
    expect(acceptTypstMark(marks[0]).insert).toBe('new')
    expect(rejectTypstMark(marks[0]).insert).toBe('')
    expect(acceptTypstMark(marks[1]).insert).toBe('')
    expect(rejectTypstMark(marks[1]).insert).toBe('old')
    expect(acceptTypstMark(marks[2]).insert).toBe('after')
    expect(rejectTypstMark(marks[2]).insert).toBe('before')
    expect(acceptTypstMark(marks[3]).insert).toBe('42 kg')

    // Comment threading, editing, and replying
    const threads = groupCommentThreads(src, marks)
    expect(threads).toHaveLength(1)
    expect(threads[0].anchor.kind).toBe('highlight')
    expect(threads[0].replies).toHaveLength(1)

    const editChange = editTypstCommentChange(src, threads[0].anchor, 'Verified SI units')
    expect(editChange).not.toBeNull()
    const edited = src.slice(0, editChange!.from) + editChange!.insert + src.slice(editChange!.to)
    expect(edited).toContain('#comment(by: "CA", on: [42 kg])[Verified SI units]')

    const reply = replyTypstChange(threads[0], 'CA', 'Looks good')
    expect(reply.insert).toBe('#comment(by: "CA")[Looks good]')

    // Suggest-only edit enforcement
    expect(isAllowedTypstSuggestEdit('Hello world', 'Hello #add(by: "CA")[new ]world')).toBe(true)
    expect(
      isAllowedTypstSuggestEdit('Hello', '#import "@preview/zebra-mark:0.1.0": *\nHello')
    ).toBe(true)
    expect(isAllowedTypstSuggestEdit('Hello world', 'Hello universe')).toBe(false)
  })

  it('rewrites typing, deletions, and replacements in Typst Suggest mode', () => {
    const adapter = getWebviewDialect('typst')
    let state = EditorState.create({
      doc: '#set text(size: 11pt)\nHello world',
      extensions: [adapter.languageExtension(), adapter.suggestModeExtension()],
    })
    state = state.update({ effects: setSuggestEffect.of({ on: true, author: 'CA' }) }).state

    // Typing prose wraps in #add(by: "CA")[...]
    const addPos = state.doc.length
    state = state.update({
      changes: { from: addPos, insert: '!' },
      annotations: Transaction.userEvent.of('input.type'),
    }).state
    expect(state.doc.toString()).toBe('#set text(size: 11pt)\nHello world#add(by: "CA")[!]')

    // Deleting prose wraps in #del(by: "CA")[...]
    const delFrom = state.doc.toString().indexOf('world')
    state = state.update({
      changes: { from: delFrom, to: delFrom + 5, insert: '' },
      annotations: Transaction.userEvent.of('delete.backward'),
    }).state
    expect(state.doc.toString()).toContain('#del(by: "CA")[world]')

    // Replacing prose wraps in #replace(by: "CA")[old][new]
    const repFrom = state.doc.toString().indexOf('Hello')
    state = state.update({
      changes: { from: repFrom, to: repFrom + 5, insert: 'Hi' },
      annotations: Transaction.userEvent.of('input.type'),
    }).state
    expect(state.doc.toString()).toContain('#replace(by: "CA")[Hello][Hi]')
  })

  it('applies custom Typst JSON visual grammar rules via setStyleRulesEffect', () => {
    const adapter = getWebviewDialect('typst')
    const state = EditorState.create({
      doc: '#callout[Important finding]\n#hiddennote[secret]',
      selection: { anchor: 0 },
      extensions: [adapter.languageExtension(), adapter.decorationsExtension()],
    })
    const updated = state.update({
      effects: setStyleRulesEffect.of({
        name: 'custom-typst',
        dialect: 'typst',
        commands: {
          '#callout': { requiredArgs: 1, role: 'bold' },
          '#hiddennote': { requiredArgs: 1, role: 'hide' },
        },
        environments: {},
      }),
    }).state
    expect(updated.doc.toString()).toContain('#callout[Important finding]')
  })
})

describe('Typst PDF build errors & Live Collaboration support (Phase 5)', () => {
  it('parses typst compile error messages with file, line, and column', () => {
    const stderr = [
      'error: unknown variable: alphaa',
      '  ┌─ main.typ:14:9',
      '  │',
      '14 │ Let $alphaa = 1$.',
      '  │      ^^^^^^',
    ].join('\n')
    const parsed = parseTypstBuildErrors(stderr)
    expect(parsed).toEqual([
      {
        message: 'unknown variable: alphaa',
        file: 'main.typ',
        line: 14,
        column: 9,
      },
    ])
  })

  it('includes .typ in the Folder Live Sharing editable extension allowlist', () => {
    expect(EDITABLE_LIVE_EXTS.has('.typ')).toBe(true)
    expect(EDITABLE_LIVE_EXTS.has('.tex')).toBe(true)
    expect(EDITABLE_LIVE_EXTS.has('.bib')).toBe(true)
    expect(EDITABLE_LIVE_EXTS.has('.py')).toBe(false)
  })

  it('detects leading Typst #import/#set/#show/#let preamble blocks and body start offset', () => {
    const src = [
      '#import "@preview/zebra-mark:0.1.0": *',
      '#set page(paper: "us-letter", margin: 1in)',
      '#set text(size: 11pt)',
      '#set heading(numbering: "1.")',
      '',
      '= Introduction',
      'Body text.',
    ].join('\n')
    const span = findTypstPreamble(src)
    expect(span).not.toBeNull()
    expect(span!.importCount).toBe(1)
    expect(span!.ruleCount).toBe(3)
    expect(src.slice(span!.bodyStart)).toMatch(/^= Introduction/)
  })
})
