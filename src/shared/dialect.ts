import { extractLabels } from './latexIndex'
import { type LatexSafetyIssue, scanLatexSafety } from './latexSafety'
import type { DocumentDialect, LabelEntry, TextChange } from './messages'
import {
  type ReviewMark,
  isWrappable,
  reviewSetupChanges,
  scanReviewMarks,
} from './review'
import { typstSharedDialect } from './typstDialect'

/**
 * Pure, environment-agnostic dialect interface shared by Extension Host,
 * Sidebar, LiveSessionServer, Browser Guest, and unit tests.
 */
export interface SharedDialectAdapter {
  readonly id: DocumentDialect
  readonly displayName: string
  readonly fileExtensions: readonly string[]

  /** Extracts `\label{...}` (LaTeX) or `<label>` (Typst) anchors from document text. */
  extractLabels(text: string, fileLabel: string): LabelEntry[]

  /** Scans tracked edits and comments in the document. */
  scanReviewMarks(text: string): ReviewMark[]

  /** Returns preamble/import edits needed before inserting the first review mark. */
  reviewSetupChanges(rootText: string, author: { id: string; name: string }): TextChange[]

  /** True when `selected` text can safely be wrapped in an inline review highlight/edit. */
  isWrappable(selected: string): boolean

  /** Pre-compile security scan run during Live Sessions. */
  scanSafety(text: string): LatexSafetyIssue[]

  /** Formats a citation snippet for one or more BibTeX/Hayagriva keys. */
  formatCitation(keys: readonly string[], rootText?: string): string

  /** Formats an image inclusion snippet for a relative asset path. */
  formatImageSnippet(relativePath: string): string
}

export function detectDialectFromPath(filePath: string): DocumentDialect {
  return filePath.toLowerCase().endsWith('.typ') ? 'typst' : 'latex'
}

export const latexSharedDialect: SharedDialectAdapter = {
  id: 'latex',
  displayName: 'LaTeX',
  fileExtensions: ['.tex'],
  extractLabels,
  scanReviewMarks,
  reviewSetupChanges,
  isWrappable,
  scanSafety: scanLatexSafety,
  formatCitation(keys) {
    return `\\cite{${keys.join(',')}}`
  },
  formatImageSnippet(relativePath) {
    return `\\includegraphics[width=0.8\\textwidth]{${relativePath}}`
  },
}

const sharedDialects = new Map<DocumentDialect, SharedDialectAdapter>([
  ['latex', latexSharedDialect],
  ['typst', typstSharedDialect],
])

export function registerSharedDialect(adapter: SharedDialectAdapter): void {
  sharedDialects.set(adapter.id, adapter)
}

export function getSharedDialect(dialect: DocumentDialect = 'latex'): SharedDialectAdapter {
  return sharedDialects.get(dialect) ?? latexSharedDialect
}
