import { typst } from 'codemirror-typst'
import type { EditorState } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { typstSharedDialect } from '../../shared/typstDialect'
import { typstVisualDecorations } from '../typst/decorations'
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
    // Phase 3 adds full @ref / @cite / #fn autocomplete for Typst
    return []
  },

  suggestModeExtension() {
    // Phase 4 wires @preview/zebra-mark Suggest mode for Typst
    return []
  },

  initialCursorOffset(): number | null {
    return 0
  },

  computeGrammarGaps(_state: EditorState) {
    return []
  },

  planCommentInsert(view: EditorView, authorId: string, useRail: boolean): CommentInsertPlan {
    const { from, to } = view.state.selection.main
    const selected = view.state.sliceDoc(from, to)
    const wrap = from !== to && typstSharedDialect.isWrappable(selected)
    // Uses @preview/zebra-mark syntax
    const insert = wrap
      ? `#hl(author: "${authorId}", comment: [])[${selected}]`
      : `#comment(author: "${authorId}")[]`
    const start = wrap ? from : from === to ? from : to
    const cursor = useRail
      ? start + insert.length
      : start +
        (wrap
          ? `#hl(author: "${authorId}", comment: [`.length
          : `#comment(author: "${authorId}")[`.length)
    return wrap ? { from, to, insert, cursor } : { from: start, insert, cursor }
  },
}
