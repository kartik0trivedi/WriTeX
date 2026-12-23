import { execFile } from 'node:child_process'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { promisify } from 'node:util'
import * as vscode from 'vscode'
import type { HostToWebviewMessage } from '../shared/messages'
import {
  lineColFromOffset,
  offsetFromLineCol,
  parseSynctexViewOutput,
} from '../shared/pdfSync'
import { normalizeToLf } from '../shared/textDiff'
import { getStoredSelection } from './editorToggle'
import { viewPdf } from './latexBridge'
import { resolveProjectRoot } from './projectIndex'

const execFileAsync = promisify(execFile)
const LATEX_WORKSHOP_ID = 'james-yu.latex-workshop'
const TINYMIST_ID = 'myriad-dreamin.tinymist'
const EXTRA_BIN_DIRS = ['/Library/TeX/texbin', '/opt/homebrew/bin', '/usr/local/bin']

const openVisualPanels = new Map<
  string,
  { panel: vscode.WebviewPanel; document: vscode.TextDocument }
>()

function getAugmentedEnv(): NodeJS.ProcessEnv {
  const parts = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean)
  for (const dir of EXTRA_BIN_DIRS) {
    if (!parts.includes(dir)) parts.push(dir)
  }
  return { ...process.env, PATH: parts.join(path.delimiter) }
}

/** Registers an open WriTeX visual editor panel for bidirectional PDF sync. */
export function registerPdfSyncPanel(
  panel: vscode.WebviewPanel,
  document: vscode.TextDocument
): vscode.Disposable {
  const key = document.uri.toString()
  openVisualPanels.set(key, { panel, document })
  return new vscode.Disposable(() => {
    if (openVisualPanels.get(key)?.panel === panel) {
      openVisualPanels.delete(key)
    }
  })
}

function resolveTargetDocUri(explicitUri?: vscode.Uri): vscode.Uri | undefined {
  const isSupported = (u: vscode.Uri) => /\.(?:tex|typ)$/i.test(u.fsPath)
  if (explicitUri && isSupported(explicitUri)) return explicitUri

  for (const entry of openVisualPanels.values()) {
    if (entry.panel.active) return entry.document.uri
  }

  const activeTab = vscode.window.tabGroups.activeTabGroup.activeTab
  if (activeTab?.input instanceof vscode.TabInputCustom && isSupported(activeTab.input.uri)) {
    return activeTab.input.uri
  }
  if (activeTab?.input instanceof vscode.TabInputText && isSupported(activeTab.input.uri)) {
    return activeTab.input.uri
  }

  const editorUri = vscode.window.activeTextEditor?.document.uri
  if (editorUri && isSupported(editorUri)) return editorUri
  return undefined
}

/**
 * Forward sync (Canvas → PDF): jumps the PDF viewer to the current cursor line
 * in the active `.tex` or `.typ` document.
 */
export async function syncCanvasToPdf(explicitUri?: vscode.Uri): Promise<void> {
  const docUri = resolveTargetDocUri(explicitUri)
  if (!docUri) {
    void vscode.window.showWarningMessage('WriTeX: Open a .tex or .typ file first to sync with PDF.')
    return
  }

  const document = await vscode.workspace.openTextDocument(docUri)
  const text = normalizeToLf(document.getText())
  const stored = getStoredSelection(docUri)
  const activeEditor =
    vscode.window.activeTextEditor?.document.uri.toString() === docUri.toString()
      ? vscode.window.activeTextEditor
      : undefined
  const headOffset = stored
    ? stored.head
    : activeEditor
      ? document.offsetAt(activeEditor.selection.active)
      : 0
  const { line, col } = lineColFromOffset(text, headOffset)

  if (docUri.fsPath.toLowerCase().endsWith('.typ')) {
    await syncTypstToPdf(docUri, line, col)
    return
  }

  await syncLatexToPdf(docUri, line, col)
}

async function syncLatexToPdf(texUri: vscode.Uri, line: number, col: number): Promise<void> {
  const rootUri = (await resolveProjectRoot(texUri)) ?? texUri
  const parsed = path.parse(rootUri.fsPath)
  const pdfPath = path.join(parsed.dir, `${parsed.name}.pdf`)

  // 1. Prefer LaTeX Workshop's built-in SyncTeX forward jump when installed
  // `latex-workshop.synctexto` takes explicit (line, filePath), working even from Custom Editors.
  const lw = vscode.extensions.getExtension(LATEX_WORKSHOP_ID)
  if (lw) {
    if (!lw.isActive) await lw.activate()
    try {
      // Ensure LaTeX Workshop's own SyncTeX-capable PDF viewer tab is open
      const hasLwPdfTab = vscode.window.tabGroups.all.some((g) =>
        g.tabs.some(
          (t) =>
            t.input instanceof vscode.TabInputWebview &&
            t.input.viewType.includes('latex-workshop-pdf')
        )
      )
      if (!hasLwPdfTab) {
        await vscode.commands.executeCommand('latex-workshop.view', rootUri)
        await new Promise((r) => setTimeout(r, 400))
      }
      await vscode.commands.executeCommand('latex-workshop.synctexto', line, texUri.fsPath)
      vscode.window.setStatusBarMessage(
        `WriTeX SyncTeX: Synced line ${line} → ${path.basename(pdfPath)}`,
        3500
      )
      return
    } catch {
      // Fall through to CLI synctex
    }
  }

  // 2. Fallback: run `synctex view` CLI directly
  try {
    await fs.access(pdfPath)
  } catch {
    await viewPdf(texUri)
    return
  }

  try {
    const { stdout } = await execFileAsync(
      'synctex',
      ['view', '-i', `${line}:${col}:${texUri.fsPath}`, '-o', pdfPath],
      { cwd: parsed.dir, env: getAugmentedEnv(), timeout: 4000 }
    )
    const loc = parseSynctexViewOutput(stdout)
    await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(pdfPath), {
      viewColumn: vscode.ViewColumn.Beside,
      preserveFocus: true,
    })
    if (loc) {
      vscode.window.setStatusBarMessage(
        `WriTeX SyncTeX: Line ${line} → Page ${loc.page} (${path.basename(pdfPath)})`,
        4000
      )
    }
  } catch {
    await viewPdf(texUri)
    vscode.window.setStatusBarMessage(
      'WriTeX: Install LaTeX Workshop or build with -synctex=1 for line-level PDF sync.',
      4500
    )
  }
}

async function syncTypstToPdf(typUri: vscode.Uri, line: number, col: number): Promise<void> {
  const tinymist = vscode.extensions.getExtension(TINYMIST_ID)
  if (tinymist) {
    if (!tinymist.isActive) await tinymist.activate()
    try {
      // Tinymist expects args[0] = taskId string ("default"), args[1] = panelScrollTo payload
      await vscode.commands.executeCommand('tinymist.scrollPreview', 'default', {
        event: 'panelScrollTo',
        filepath: typUri.fsPath,
        line: Math.max(0, line - 1),
        character: Math.max(0, col - 1),
      })
      return
    } catch {
      // Fall through to opening compiled PDF
    }
  }

  await viewPdf(typUri)
  vscode.window.setStatusBarMessage(
    'WriTeX: Opened PDF. Install Tinymist for live Typst cursor ↔ preview sync.',
    4500
  )
}

/**
 * Inverse sync (PDF → Canvas): reveals a 1-based line/column in an open WriTeX visual
 * editor (or opens it in WriTeX if not yet open).
 */
export async function syncPdfToCanvas(
  filePathOrUri: string | vscode.Uri,
  line: number,
  col = 1
): Promise<void> {
  const uri =
    typeof filePathOrUri === 'string' ? vscode.Uri.file(filePathOrUri) : filePathOrUri
  const entry = openVisualPanels.get(uri.toString())
  if (!entry) return

  const text = normalizeToLf(entry.document.getText())
  const offset = offsetFromLineCol(text, line, col)
  entry.panel.reveal(entry.panel.viewColumn, false)
  await entry.panel.webview.postMessage({
    type: 'revealOffset',
    from: offset,
  } satisfies HostToWebviewMessage)
}

/**
 * Listens for programmatic source jumps (e.g. from LaTeX Workshop PDF inverse SyncTeX or
 * Tinymist preview clicks) and mirrors them into any open WriTeX visual editor for that file.
 */
export function registerInverseSyncBridge(): vscode.Disposable {
  return vscode.window.onDidChangeTextEditorSelection((event) => {
    // Only intercept programmatic jumps (Command or undefined kind), never manual typing/clicks
    if (
      event.kind === vscode.TextEditorSelectionChangeKind.Keyboard ||
      event.kind === vscode.TextEditorSelectionChangeKind.Mouse
    ) {
      return
    }
    const uri = event.textEditor.document.uri
    if (!/\.(?:tex|typ)$/i.test(uri.fsPath)) return
    const entry = openVisualPanels.get(uri.toString())
    if (!entry) return

    const pos = event.selections[0]?.active
    if (!pos) return
    void syncPdfToCanvas(uri, pos.line + 1, pos.character + 1)
  })
}
