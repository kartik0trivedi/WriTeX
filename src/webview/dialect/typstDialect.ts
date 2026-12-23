import { typst } from 'codemirror-typst'
import type { EditorState } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { typstSharedDialect } from '../../shared/typstDialect'
import { findTypstPreamble } from '../../shared/typstIndex'
import { typstAutocompleteExtension } from '../typst/autocomplete'
import { typstVisualDecorations } from '../typst/decorations'
import { typstSuggestMode } from '../typst/suggestMode'
import type { CommentInsertPlan, WebviewDialectAdapter } from './types'

export const typstWebviewDialect: WebviewDialectAdapter = {
  id: 'typst',
  shared: typstSharedDialect,

  languageExtension() {
    return typst()
  },

  decorationsExtension() {
    return typstVisualDecorations()
  },

  autocompleteExtension() {
    return typstAutocompleteExtension()
  },

  suggestModeExtension() {
    return typstSuggestMode()
  },

  initialCursorOffset(text: string): number | null {
    return findTypstPreamble(text)?.bodyStart ?? 0
  },

  computeGrammarGaps(_state: EditorState) {
    return []
  },

  planCommentInsert(view: EditorView, authorId: string, useRail: boolean): CommentInsertPlan {
    const { from, to } = view.state.selection.main
    const selected = view.state.sliceDoc(from, to)
    const wrap = from !== to && typstSharedDialect.isWrappable(selected)
    // Uses @preview/zebra-mark:0.1.0 syntax
    const insert = wrap
      ? `#comment(by: "${authorId}", on: [${selected}])[]`
      : `#comment(by: "${authorId}")[]`
    const start = wrap ? from : from === to ? from : to
    const cursor = useRail
      ? start + insert.length
      : start + insert.length - 1
    return wrap ? { from, to, insert, cursor } : { from: start, insert, cursor }
  },
}
