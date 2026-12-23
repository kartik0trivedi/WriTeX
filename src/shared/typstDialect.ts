import type { SharedDialectAdapter } from './dialect'
import type { TextChange } from './messages'
import { extractTypstLabels, scanTypstSafety } from './typstIndex'

const ZEBRA_IMPORT_RE = /#import\s+"@preview\/zebra-mark:[^"]+"/

export const typstSharedDialect: SharedDialectAdapter = {
  id: 'typst',
  displayName: 'Typst',
  fileExtensions: ['.typ'],

  extractLabels: extractTypstLabels,

  scanReviewMarks() {
    // Full @preview/zebra-mark review mark scanning is implemented in Phase 4
    return []
  },

  reviewSetupChanges(rootText: string): TextChange[] {
    if (ZEBRA_IMPORT_RE.test(rootText)) return []
    return [{ from: 0, to: 0, insert: '#import "@preview/zebra-mark:0.1.0": *\n' }]
  },

  isWrappable(selected: string): boolean {
    if (selected.length === 0) return false
    if (/\n\s*\n/.test(selected)) return false
    let depth = 0
    for (let i = 0; i < selected.length; i++) {
      const ch = selected[i]
      if (ch === '\\') {
        i += 1
        continue
      }
      if (ch === '[') depth += 1
      else if (ch === ']') {
        depth -= 1
        if (depth < 0) return false
      }
    }
    return depth === 0
  },

  scanSafety: scanTypstSafety,

  formatCitation(keys) {
    return keys.map((k) => `@${k}`).join(' ')
  },

  formatImageSnippet(relativePath) {
    return `#image("${relativePath}", width: 80%)`
  },
}
