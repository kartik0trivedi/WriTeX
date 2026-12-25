import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { userInfo } from 'node:os'
import * as path from 'node:path'
import * as vscode from 'vscode'
import { detectDialectFromPath } from '../shared/dialect'
import { renderEditorShellBody } from '../shared/editorShellHtml'
import type {
  EditorSettings,
  FontFamilySetting,
  HostToWebviewMessage,
  WebviewToHostMessage,
} from '../shared/messages'
import {
  denormalizeLineEndings,
  lfOffsetToHostOffset,
  normalizeToLf,
} from '../shared/textDiff'
import { initialsOf } from '../shared/review'
import { DEFAULT_ZOOM, clampZoom, stepZoom } from '../shared/pageZoom'
import { getStoredSelection, setStoredSelection } from './editorToggle'
import { DocumentSync } from './documentSync'
import { registerPdfSyncPanel } from './pdfSync'

const gitAuthorCache = new Map<string, string>()
const gitEmailCache = new Map<string, string>()

function gitConfigValue(key: 'user.name' | 'user.email', cache: Map<string, string>, uri?: vscode.Uri): string {
  const cwd =
    (uri?.scheme === 'file' ? path.dirname(uri.fsPath) : undefined) ??
    vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ??
    ''
  const cached = cache.get(cwd)
  if (cached !== undefined) return cached

  let found = ''
  try {
    found = execFileSync('git', ['config', key], {
      cwd: cwd || undefined,
      encoding: 'utf8',
      timeout: 500,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
  } catch {
    // git not installed, not configured, or timed out
  }
  cache.set(cwd, found)
  return found
}

export function gitUserEmail(uri?: vscode.Uri): string | undefined {
  const email = gitConfigValue('user.email', gitEmailCache, uri)
  return email || undefined
}

/** Review author: VS Code setting -> git config user.name -> OS username -> 'Me'. */
export function reviewAuthor(uri?: vscode.Uri): { id: string; name: string } {
  const config = vscode.workspace.getConfiguration('writex', uri)
  let osFallback = 'Me'
  try {
    osFallback = userInfo().username || osFallback
  } catch {
    // userInfo can throw in restricted environments
  }
  const name =
    config.get<string>('review.authorName', '').trim() ||
    gitConfigValue('user.name', gitAuthorCache, uri) ||
    osFallback
  const id = (config.get<string>('review.authorId', '').trim() || initialsOf(name)).replace(/[^A-Za-z0-9]/g, '') || 'ME'
  return { id, name }
}

export function readWritexSettings(uri?: vscode.Uri): EditorSettings {
  const config = vscode.workspace.getConfiguration('writex', uri)
  const dialect = uri ? detectDialectFromPath(uri.fsPath) : 'latex'
  const fontFamily = config.get<FontFamilySetting>('fontFamily', 'serif')
  const pageMaxWidth = config.get<number>('pageMaxWidth', 780)
  const pageZoom = clampZoom(config.get<number>('pageZoom', DEFAULT_ZOOM))
  const showLineNumbers = config.get<boolean>('showLineNumbers', false)
  const showToolbar = config.get<boolean>('showToolbar', true)
  const typewriterMode = config.get<boolean>('typewriterMode', false)
  return {
    dialect,
    fontFamily,
    pageMaxWidth,
    pageZoom,
    showLineNumbers,
    showToolbar,
    typewriterMode,
    reviewAuthor: reviewAuthor(uri),
  }
}

let zoomTarget: number | undefined
let zoomSaved: Promise<void> = Promise.resolve()

/** Saves the page zoom, which reaches every open editor as a settings change. */
export function savePageZoom(percent: number): void {
  const next = clampZoom(percent)
  zoomTarget = next
  zoomSaved = zoomSaved.then(async () => {
    if (zoomTarget !== next) return
    const config = vscode.workspace.getConfiguration('writex')
    // A workspace value wins over the user's, so change the one in use
    const inWorkspace = config.inspect('pageZoom')?.workspaceValue !== undefined
    try {
      await config.update(
        'pageZoom',
        next === DEFAULT_ZOOM && !inWorkspace ? undefined : next,
        inWorkspace ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global
      )
    } catch (err) {
      void vscode.window.showWarningMessage(
        `WriTeX: could not save the page zoom (${err instanceof Error ? err.message : String(err)}).`
      )
    }
    if (zoomTarget === next) zoomTarget = undefined
  })
}

/** Zoom commands. A held key can repeat faster than settings are saved, so step from the target. */
export function changePageZoom(direction: 1 | -1 | 0): void {
  const saved = vscode.workspace.getConfiguration('writex').get<number>('pageZoom', DEFAULT_ZOOM)
  const current = zoomTarget ?? clampZoom(saved)
  savePageZoom(direction === 0 ? DEFAULT_ZOOM : stepZoom(current, direction))
}

export function buildEditorWebviewHtml(extensionUri: vscode.Uri, webview: vscode.Webview): string {
  const nonce = randomBytes(16).toString('base64')
  const distUri = vscode.Uri.joinPath(extensionUri, 'dist')
  const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(distUri, 'webview.js'))
  const styleUri = webview.asWebviewUri(vscode.Uri.joinPath(distUri, 'webview.css'))
  const katexCssUri = webview.asWebviewUri(
    vscode.Uri.joinPath(distUri, 'katex', 'katex.min.css')
  )

  const csp = [
    `default-src 'none'`,
    `style-src ${webview.cspSource} 'unsafe-inline'`,
    `font-src ${webview.cspSource}`,
    `img-src ${webview.cspSource} data:`,
    `script-src 'nonce-${nonce}'`,
  ].join('; ')

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="Content-Security-Policy" content="${csp}" />
  <title>WriTeX</title>
  <link rel="stylesheet" href="${katexCssUri}" />
  <link rel="stylesheet" href="${styleUri}" />
</head>
<body>
${renderEditorShellBody()}
  <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`
}

export abstract class BaseTextEditorProvider implements vscode.CustomTextEditorProvider {
  constructor(protected readonly context: vscode.ExtensionContext) {}

  protected abstract getExtraResourceRoots(document: vscode.TextDocument): vscode.Uri[]

  protected abstract handleCustomMessage(
    document: vscode.TextDocument,
    panel: vscode.WebviewPanel,
    message: WebviewToHostMessage
  ): Promise<void>

  /** Sees every message from the visual editor after the base handling (used by the sidebar). */
  protected observeMessage(
    _document: vscode.TextDocument,
    _panel: vscode.WebviewPanel,
    _message: WebviewToHostMessage
  ): void {}

  protected readSettings(uri: vscode.Uri): EditorSettings {
    return readWritexSettings(uri)
  }

  async resolveCustomTextEditor(
    document: vscode.TextDocument,
    panel: vscode.WebviewPanel
  ): Promise<void> {
    panel.webview.options = {
      enableScripts: true,
      localResourceRoots: [
        vscode.Uri.joinPath(this.context.extensionUri, 'dist'),
        ...this.getExtraResourceRoots(document),
      ],
    }

    panel.webview.html = this.buildWebviewHtml(panel.webview)

    const post = (msg: HostToWebviewMessage) => panel.webview.postMessage(msg)

    const sync = new DocumentSync({
      getText: () => normalizeToLf(document.getText()),
      apply: async (changes) => {
        const hostText = document.getText()
        const eol = document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n'
        const edit = new vscode.WorkspaceEdit()
        for (const change of changes) {
          const range = new vscode.Range(
            document.positionAt(lfOffsetToHostOffset(hostText, change.from)),
            document.positionAt(lfOffsetToHostOffset(hostText, change.to))
          )
          edit.replace(document.uri, range, denormalizeLineEndings(change.insert, eol))
        }
        return vscode.workspace.applyEdit(edit)
      },
      post: (message) => void post(message),
      onRefused: () => {
        void vscode.window.showWarningMessage(
          `WriTeX: ${path.basename(document.uri.fsPath)} could not be changed, so your last edit was undone. Is the file read-only?`
        )
      },
    })

    const messageDisposable = panel.webview.onDidReceiveMessage((raw: unknown) => {
      const message = raw as WebviewToHostMessage
      if (!message || typeof message.type !== 'string') return

      switch (message.type) {
        case 'ready':
          sync.start((text, epoch) => {
            void post({
              type: 'init',
              text,
              epoch,
              settings: this.readSettings(document.uri),
              selection: getStoredSelection(document.uri),
            })
          })
          break
        case 'edit':
          sync.editorChanged(message)
          break
        case 'selection':
          setStoredSelection(document.uri, { anchor: message.anchor, head: message.head })
          break
        case 'setPageZoom':
          savePageZoom(message.percent)
          break
        case 'openLink':
          if (/^https?:\/\//i.test(message.url)) {
            void vscode.env.openExternal(vscode.Uri.parse(message.url))
          }
          break
        case 'runCommand':
          if (message.command === 'toggleSource') {
            void vscode.commands.executeCommand('writex.openSource', document.uri)
          } else if (message.command === 'buildPdf') {
            void vscode.commands.executeCommand('writex.buildPdf', document.uri)
          } else if (message.command === 'viewPdf') {
            void vscode.commands.executeCommand('writex.viewPdf', document.uri)
          } else if (message.command === 'syncToPdf') {
            void vscode.commands.executeCommand('writex.syncToPdf', document.uri)
          }
          break
        case 'layoutReport':
        case 'markersChanged':
        case 'openInclude':
        case 'ensureReviewSetup':
        case 'insertCitation':
          break
        default:
          void this.handleCustomMessage(document, panel, message)
          break
      }
      this.observeMessage(document, panel, message)
    })

    const docChangeDisposable = vscode.workspace.onDidChangeTextDocument((event) => {
      if (event.document.uri.toString() !== document.uri.toString()) return
      if (event.contentChanges.length === 0) return
      // Offsets match the editor's only when the document uses LF line endings
      sync.documentChanged(
        event.document.eol === vscode.EndOfLine.LF
          ? event.contentChanges.map((c) => ({
              from: c.rangeOffset,
              to: c.rangeOffset + c.rangeLength,
              insert: c.text,
            }))
          : undefined
      )
    })

    const configDisposable = vscode.workspace.onDidChangeConfiguration((event) => {
      if (!event.affectsConfiguration('writex')) return
      void post({
        type: 'settings',
        settings: this.readSettings(document.uri),
      })
    })

    const pdfSyncDisposable = registerPdfSyncPanel(panel, document)

    panel.onDidDispose(() => {
      messageDisposable.dispose()
      docChangeDisposable.dispose()
      configDisposable.dispose()
      pdfSyncDisposable.dispose()
    })
  }

  protected buildWebviewHtml(webview: vscode.Webview): string {
    const nonce = randomBytes(16).toString('base64')
    const distUri = vscode.Uri.joinPath(this.context.extensionUri, 'dist')
    const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(distUri, 'webview.js'))
    const styleUri = webview.asWebviewUri(vscode.Uri.joinPath(distUri, 'webview.css'))
    const katexCssUri = webview.asWebviewUri(
      vscode.Uri.joinPath(distUri, 'katex', 'katex.min.css')
    )

    const csp = [
      `default-src 'none'`,
      `style-src ${webview.cspSource} 'unsafe-inline'`,
      `font-src ${webview.cspSource}`,
      `img-src ${webview.cspSource} data:`,
      `script-src 'nonce-${nonce}'`,
    ].join('; ')

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="${csp}" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>WriTeX</title>
  <link rel="stylesheet" href="${katexCssUri}" />
  <link rel="stylesheet" href="${styleUri}" />
</head>
<body>
${renderEditorShellBody()}
  <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`
  }
}
