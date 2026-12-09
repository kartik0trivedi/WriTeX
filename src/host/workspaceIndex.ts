import * as path from 'node:path'
import * as vscode from 'vscode'
import { extractLabels, parseBibtex } from '../shared/latexIndex'
import type { BibEntry, LabelEntry } from '../shared/messages'

export { extractLabels, parseBibtex }

/**
 * Scans workspace `.bib` and `.tex` files to supply `\cite{}` and `\ref{}` completions.
 */
export async function collectWorkspaceCompletions(
  activeDocument: vscode.TextDocument
): Promise<{ citations: BibEntry[]; labels: LabelEntry[] }> {
  const decoder = new TextDecoder('utf-8')
  const citations: BibEntry[] = []
  const labels: LabelEntry[] = []
  const seenCitations = new Set<string>()
  const seenLabels = new Set<string>()

  const activePath = activeDocument.uri.fsPath
  const activeRel = vscode.workspace.asRelativePath(activeDocument.uri, false)

  // 1. Always include live (possibly unsaved) labels from the active document first
  for (const label of extractLabels(activeDocument.getText(), activeRel)) {
    if (!seenLabels.has(label.key)) {
      seenLabels.add(label.key)
      labels.push(label)
    }
  }

  // 2. Scan workspace .bib files
  const bibFiles = await vscode.workspace.findFiles('**/*.bib', '**/node_modules/**', 50)
  for (const uri of bibFiles) {
    try {
      const bytes = await vscode.workspace.fs.readFile(uri)
      const rel = vscode.workspace.asRelativePath(uri, false) || path.basename(uri.fsPath)
      for (const entry of parseBibtex(decoder.decode(bytes), rel)) {
        if (!seenCitations.has(entry.key)) {
          seenCitations.add(entry.key)
          citations.push(entry)
        }
      }
    } catch {
      // Ignore unreadable files
    }
  }

  // 3. Scan other workspace .tex files for \label{}
  const texFiles = await vscode.workspace.findFiles('**/*.tex', '**/node_modules/**', 150)
  for (const uri of texFiles) {
    if (uri.fsPath === activePath) continue
    try {
      const bytes = await vscode.workspace.fs.readFile(uri)
      const rel = vscode.workspace.asRelativePath(uri, false) || path.basename(uri.fsPath)
      for (const label of extractLabels(decoder.decode(bytes), rel)) {
        if (!seenLabels.has(label.key)) {
          seenLabels.add(label.key)
          labels.push(label)
        }
      }
    } catch {
      // Ignore unreadable files
    }
  }

  citations.sort((a, b) => a.key.localeCompare(b.key))
  labels.sort((a, b) => a.key.localeCompare(b.key))

  return { citations, labels }
}
