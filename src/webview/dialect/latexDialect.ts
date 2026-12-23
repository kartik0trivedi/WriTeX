import type { EditorState } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { latexSharedDialect } from '../../shared/dialect'
import { isHighlightable } from '../../shared/review'
import { latexAutocompleteExtension } from '../latex/autocomplete'
import { findPreamble, latex } from '../latex/parser'
import { suggestMode } from '../latex/suggestMode'
import { computeGrammarGaps, latexVisualDecorations } from '../latex/widgetDecorations'
import type { CommentInsertPlan, WebviewDialectAdapter } from './types'

export const latexWebviewDialect: WebviewDialectAdapter = {
  id: 'latex',
  shared: latexSharedDialect,

  languageExtension() {
    return latex()
  },

  decorationsExtension() {
    return latexVisualDecorations()
  },

  autocompleteExtension() {
    return latexAutocompleteExtension()
  },

  suggestModeExtension() {
    return suggestMode()
  },

  initialCursorOffset(text: string): number | null {
    const docLen = text.length
    const preamble = findPreamble(text)
    if (preamble && preamble.to < docLen) {
      let bodyPos = preamble.to
      while (bodyPos < docLen && /\s/.test(text[bodyPos])) bodyPos += 1
      return bodyPos
    }
    return null
  },

  computeGrammarGaps(state: EditorState) {
    return computeGrammarGaps(state)
  },

  planCommentInsert(view: EditorView, authorId: string, useRail: boolean): CommentInsertPlan {
    const { from, to } = view.state.selection.main
    const selected = view.state.sliceDoc(from, to)
    const wrap = from !== to && isHighlightable(selected)
    const insert = wrap
      ? `\\highlight[id=${authorId}, comment={}]{${selected}}`
      : `\\comment[id=${authorId}]{}`
    const start = wrap ? from : from === to ? from : to
    const cursor = useRail
      ? start + insert.length
      : start +
        (wrap
          ? `\\highlight[id=${authorId}, comment={`.length
          : `\\comment[id=${authorId}]{`.length)
    return wrap
      ? { from, to, insert, cursor }
      : { from: start, insert, cursor }
  },
}
