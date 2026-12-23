import type { EditorState, Extension } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import type { SharedDialectAdapter } from '../../shared/dialect'
import type { DocumentDialect, GrammarGap } from '../../shared/messages'

export interface CommentInsertPlan {
  from: number
  to?: number
  insert: string
  cursor: number
}

/**
 * Webview-side dialect contract implemented by LaTeX (`latexDialect.ts`)
 * and Typst (`typstDialect.ts`). Keeps `src/webview/main.ts` and shared UI
 * panels independent of any single markup language.
 */
export interface WebviewDialectAdapter {
  readonly id: DocumentDialect
  readonly shared: SharedDialectAdapter

  /** CodeMirror 6 Lezer language extension. */
  languageExtension(): Extension

  /** Visual decorations (headings, inline styles, math, tables, images, layout markers). */
  decorationsExtension(): Extension

  /** Context-aware completions (`\cite`/`\ref`/`\cmd` for LaTeX; `@key`/`@label`/`#fn` for Typst). */
  autocompleteExtension(): Extension

  /** Suggest-mode (track changes) transaction filter. */
  suggestModeExtension(): Extension

  /** Optional initial cursor offset on first open (e.g. start of document body). */
  initialCursorOffset(text: string): number | null

  /** Computes unrecognized commands/functions for the Commands sidebar. */
  computeGrammarGaps(state: EditorState): GrammarGap[]

  /** Computes the insertion & cursor placement when adding a margin/inline comment. */
  planCommentInsert(view: EditorView, authorId: string, useRail: boolean): CommentInsertPlan
}
