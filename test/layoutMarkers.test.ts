import { EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { setMarkerStateEffect, markerLabel, markerStateField } from '../src/webview/latex/layoutMarkers'
import { latex } from '../src/webview/latex/parser'
import { buildInlineDecorations, computeGrammarGaps, latexDocIndexField, styleRulePackField } from '../src/webview/latex/widgetDecorations'

const DOC = String.raw`\documentclass[12pt]{article}
\begin{document}
First.
\vspace{12pt}
\noindent Second \keyword{x} and \keyword{y}.
\newpage
\end{document}
`

function widgetLabels(state: EditorState): string[] {
  const set = buildInlineDecorations(state, [{ from: 0, to: state.doc.length }])
  const out: string[] = []
  const iter = set.iter()
  while (iter.value) {
    const w = (iter.value.spec as { widget?: { label?: string } }).widget
    if (w?.label) out.push(w.label)
    iter.next()
  }
  return out
}

describe('layout markers', () => {
  const base = EditorState.create({
    doc: DOC,
    selection: { anchor: 0 },
    extensions: [latex(), markerStateField, styleRulePackField, latexDocIndexField],
  })

  it('shows colour-coded chips for layout commands when markers are on', () => {
    expect(widgetLabels(base)).toEqual(['↕ 12pt', '¶ no indent', '⤓ new page'])
  })

  it('hides them again when markers are off or the category is filtered out', () => {
    const off = base.update({ effects: setMarkerStateEffect.of({ enabled: false, hidden: [] }) }).state
    expect(widgetLabels(off)).toEqual([])
    const noBreaks = base.update({
      effects: setMarkerStateEffect.of({ enabled: true, hidden: ['break'] }),
    }).state
    expect(widgetLabels(noBreaks)).toEqual(['↕ 12pt', '¶ no indent'])
  })

  it('shows the raw command when the cursor is inside it', () => {
    const at = DOC.indexOf('\\vspace') + 2
    const inside = base.update({ selection: { anchor: at } }).state
    expect(widgetLabels(inside)).toEqual(['¶ no indent', '⤓ new page'])
  })

  it('labels commands sensibly', () => {
    expect(markerLabel('spacing', '\\hspace', '1em')).toBe('↔ 1em')
    expect(markerLabel('spacing', '\\medskip')).toBe('↕ medskip')
    expect(markerLabel('size', '\\small')).toBe('Aa small')
  })

  it('reports commands the grammar does not understand', () => {
    const gaps = computeGrammarGaps(base)
    expect(gaps).toHaveLength(1)
    expect(gaps[0]).toMatchObject({ command: '\\keyword', count: 2, requiredArgs: 1, firstLine: 5 })
  })
})

describe('review marks and includes in the page', () => {
  const doc = String.raw`\documentclass{article}
\begin{document}
We \added[id=KT]{really} ran \deleted[id=AB]{two} studies \comment[id=KT]{Cite this}.
\highlight[id=AB, comment={Check, please}]{This claim} holds.
\input{chapters/intro}
\end{document}
`
  const state = EditorState.create({
    doc,
    selection: { anchor: 0 },
    extensions: [latex(), markerStateField, styleRulePackField, latexDocIndexField],
  })
  const set = buildInlineDecorations(state, [{ from: 0, to: doc.length }])
  const classes: string[] = []
  const widgets: string[] = []
  const iter = set.iter()
  while (iter.value) {
    const spec = iter.value.spec as { class?: string; widget?: { constructor: { name: string } } }
    if (spec.class) classes.push(spec.class)
    if (spec.widget) widgets.push(spec.widget.constructor.name)
    iter.next()
  }

  it('styles additions, deletions and highlights', () => {
    const flat = classes.join(' ').split(' ')
    expect(flat).toEqual(expect.arrayContaining(['wx-rv-added', 'wx-rv-deleted', 'wx-rv-highlight']))
  })

  it('shows comments as notes and includes as chips', () => {
    expect(widgets.filter((w) => w === 'ReviewNoteWidget')).toHaveLength(2)
    expect(widgets).toContain('IncludeWidget')
  })

  it('does not list review or include commands as grammar gaps', () => {
    expect(computeGrammarGaps(state)).toEqual([])
  })
})

describe('broken braces', () => {
  it('never produces a replace decoration across a line break', () => {
    const doc = String.raw`\documentclass{article}
\begin{document}
Text \cite{a, b\deleted[id=KT]{9.}.
\vspace{12pt
more text
\comment[id=KT]{x
y}
\input{chap
ters}
\end{document}
`
    const state = EditorState.create({
      doc,
      selection: { anchor: 0 },
      extensions: [latex(), markerStateField, styleRulePackField, latexDocIndexField],
    })
    const set = buildInlineDecorations(state, [{ from: 0, to: doc.length }])
    const iter = set.iter()
    while (iter.value) {
      const spec = iter.value.spec as { widget?: unknown; class?: string }
      if (iter.from < iter.to && !spec.class) {
        expect(doc.slice(iter.from, iter.to)).not.toContain('\n')
      }
      iter.next()
    }
  })
})

import { commentRailField, markupViewField, setCommentRailEffect, setMarkupViewEffect } from '../src/webview/latex/reviewState'

describe('markup views and the comment margin', () => {
  const doc = String.raw`\documentclass{article}
\begin{document}
We \added[id=KT]{really} ran \deleted[id=AB]{two} studies \comment[id=KT]{Cite this}\comment[id=AB]{Agreed}.
\end{document}
`
  const base = EditorState.create({
    doc,
    selection: { anchor: 0 },
    extensions: [latex(), markerStateField, styleRulePackField, latexDocIndexField, markupViewField, commentRailField],
  })
  const summary = (state: EditorState) => {
    const set = buildInlineDecorations(state, [{ from: 0, to: doc.length }])
    const out: string[] = []
    const iter = set.iter()
    while (iter.value) {
      const spec = iter.value.spec as { class?: string; widget?: { constructor: { name: string } } }
      if (spec.class) out.push(spec.class)
      if (spec.widget) out.push(spec.widget.constructor.name)
      if (!spec.class && !spec.widget && iter.to > iter.from) out.push(`hide:${doc.slice(iter.from, iter.to)}`)
      iter.next()
    }
    return out
  }

  it('shows one anchor per thread when the margin is on', () => {
    const s = base.update({ effects: setCommentRailEffect.of(true) }).state
    const out = summary(s)
    expect(out.filter((x) => x === 'CommentAnchorWidget')).toHaveLength(1)
    expect(out).toContain('hide:\\comment[id=AB]{Agreed}')
    expect(out).not.toContain('ReviewNoteWidget')
  })

  it('simple markup hides deletions and adds change bars', () => {
    const s = base.update({ effects: setMarkupViewEffect.of('simple') }).state
    const out = summary(s)
    expect(out).toContain('hide:\\deleted[id=AB]{two}')
    expect(out).toContain('wx-rv-changebar')
    expect(out).not.toContain('wx-rv-added')
  })

  it('no markup hides comments entirely', () => {
    const s = base.update({ effects: setMarkupViewEffect.of('none') }).state
    const out = summary(s)
    expect(out).not.toContain('ReviewNoteWidget')
    expect(out).not.toContain('CommentAnchorWidget')
  })
})
