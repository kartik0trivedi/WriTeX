/**
 * Suggest mode (track changes) for Typst visual editing using `@preview/zebra-mark`:
 *   typing      → #add(author: "ID")[…]
 *   deleting    → #del(author: "ID")[…]
 *   overwriting → #replace(author: "ID")[old][new]
 * Edits inside your own #add[…] and in math, code or #set/#import lines are made directly.
 * Edits across paragraphs are tracked in pieces; see `latex/suggestCore.ts`.
 */
import { syntaxTree } from '@codemirror/language'
import type { EditorState, Extension, Transaction } from '@codemirror/state'
import { typstSharedDialect } from '../../shared/typstDialect'
import { scanTypstReviewMarks } from '../../shared/typstReview'
import { type SuggestDialect, type SuggestPiece, rewriteSuggestion, suggestExtension } from '../latex/suggestCore'

const NON_PROSE_NODES = new Set([
  'Equation',
  'Raw',
  'LineComment',
  'BlockComment',
  'Label',
  'Ref',
  'Link',
  'ModuleImport',
  'ModuleInclude',
  'SetRule',
  'ShowRule',
  'LetBinding',
])

export function isTypstProsePosition(state: EditorState, pos: number): boolean {
  const line = state.doc.lineAt(Math.min(pos, state.doc.length))
  if (/^\s*#(?:import|include|set|show|let)\b/.test(line.text)) return false

  const node = syntaxTree(state).resolveInner(pos, 0)
  for (let cur: typeof node | null = node; cur; cur = cur.parent) {
    if (NON_PROSE_NODES.has(cur.name)) return false
  }
  return true
}

/** Half a formula, or a `//` comment that would swallow the closing bracket, cannot be marked up. */
function canTrack(text: string): boolean {
  if (!typstSharedDialect.isWrappable(text)) return false
  if (/(?:^|[^:])\/\/|\/\*|\*\//.test(text)) return false
  const dollars = text.replace(/\\./g, '').match(/\$/g)
  return (dollars?.length ?? 0) % 2 === 0
}

function splitParagraphs(text: string): SuggestPiece[] {
  return text
    .split(/(\n[ \t]*\n\s*)/)
    .map((piece, i) => ({ text: piece, structure: i % 2 === 1 }))
    .filter((piece) => piece.text !== '')
}

const by = (author: string) => (author ? `(by: "${author}")` : '')

const typstSuggestDialect: SuggestDialect = {
  scanMarks: scanTypstReviewMarks,
  isProse: isTypstProsePosition,
  canTrack,
  split: splitParagraphs,
  addedOpen: (author) => `#add${by(author)}[`,
  deletedOpen: (author) => `#del${by(author)}[`,
  close: ']',
  replaced: (author, newText, oldText) => {
    const start = `#replace${by(author)}[${oldText}][${newText}`
    return { text: `${start}]`, cursor: start.length }
  },
}

export function rewriteTypstForSuggest(state: EditorState, tr: Transaction) {
  return rewriteSuggestion(typstSuggestDialect, state, tr)
}

export function typstSuggestMode(): Extension {
  return suggestExtension(typstSuggestDialect)
}
