import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { userInfo } from 'node:os'
import * as path from 'node:path'
import * as vscode from 'vscode'
import type {
  EditorSettings,
  FontFamilySetting,
  HostToWebviewMessage,
  TextChange,
  WebviewToHostMessage,
} from '../shared/messages'
import {
  denormalizeLineEndings,
  lfOffsetToHostOffset,
  normalizeToLf,
} from '../shared/textDiff'
import { initialsOf } from '../shared/review'
import { getStoredSelection, setStoredSelection } from './editorToggle'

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
  const fontFamily = config.get<FontFamilySetting>('fontFamily', 'serif')
  const pageMaxWidth = config.get<number>('pageMaxWidth', 780)
  const showLineNumbers = config.get<boolean>('showLineNumbers', false)
  const showToolbar = config.get<boolean>('showToolbar', true)
  return { fontFamily, pageMaxWidth, showLineNumbers, showToolbar, reviewAuthor: reviewAuthor(uri) }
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
  <header id="writex-topbar" class="writex-topbar"></header>
  <div class="writex-workspace">
    <aside id="writex-outline" class="writex-outline" aria-label="Document Outline"></aside>
    <main class="writex-shell">
      <div class="writex-page">
        <div id="writex-starter" class="writex-starter"></div>
        <div id="writex-editor"></div>
      </div>
    </main>
  </div>
  <footer id="writex-footer" class="writex-footer"></footer>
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
    const config = vscode.workspace.getConfiguration('writex', uri)
    const fontFamily = config.get<FontFamilySetting>('fontFamily', 'serif')
    const pageMaxWidth = config.get<number>('pageMaxWidth', 780)
    const showLineNumbers = config.get<boolean>('showLineNumbers', false)
    const showToolbar = config.get<boolean>('showToolbar', true)
    return { fontFamily, pageMaxWidth, showLineNumbers, showToolbar, reviewAuthor: reviewAuthor(uri) }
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

    let editQueue = Promise.resolve()
    let applyingFromWebview = false
    let latestVersion = 0

    const sendInit = () => {
      const text = normalizeToLf(document.getText())
      const selection = getStoredSelection(document.uri)
      return post({
        type: 'init',
        text,
        version: latestVersion,
        settings: this.readSettings(document.uri),
        selection,
      })
    }

    const applyWebviewChanges = async (version: number, changes: TextChange[]) => {
      latestVersion = Math.max(latestVersion, version)
      if (changes.length === 0) return

      const hostText = document.getText()
      const eol: '\r\n' | '\n' = document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n'
      const edit = new vscode.WorkspaceEdit()

      // Apply in descending offset order so earlier offsets remain valid
      const sorted = [...changes].sort((a, b) => b.from - a.from)
      for (const change of sorted) {
        const startOffset = lfOffsetToHostOffset(hostText, change.from)
        const endOffset = lfOffsetToHostOffset(hostText, change.to)
        const range = new vscode.Range(
          document.positionAt(startOffset),
          document.positionAt(endOffset)
        )
        edit.replace(document.uri, range, denormalizeLineEndings(change.insert, eol))
      }

      applyingFromWebview = true
      try {
        await vscode.workspace.applyEdit(edit)
      } finally {
        applyingFromWebview = false
      }
    }

    const messageDisposable = panel.webview.onDidReceiveMessage((raw: unknown) => {
      const message = raw as WebviewToHostMessage
      if (!message || typeof message.type !== 'string') return

      switch (message.type) {
        case 'ready':
          void sendInit()
          break
        case 'edit':
          editQueue = editQueue
            .then(() => applyWebviewChanges(message.version, message.changes))
            .catch((err) => {
              console.error('[WriTeX] Failed to apply edit:', err)
            })
          break
        case 'selection':
          setStoredSelection(document.uri, { anchor: message.anchor, head: message.head })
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
      if (applyingFromWebview) return

      latestVersion += 1
      void post({
        type: 'externalUpdate',
        text: normalizeToLf(event.document.getText()),
        version: latestVersion,
      })
    })

    const configDisposable = vscode.workspace.onDidChangeConfiguration((event) => {
      if (!event.affectsConfiguration('writex')) return
      void post({
        type: 'settings',
        settings: this.readSettings(document.uri),
      })
    })

    panel.onDidDispose(() => {
      messageDisposable.dispose()
      docChangeDisposable.dispose()
      configDisposable.dispose()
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
  <header id="writex-topbar" class="writex-topbar"></header>
  <div id="writex-workspace" class="writex-workspace">
    <aside id="writex-outline" class="writex-outline" aria-label="Document outline"></aside>
    <div id="writex-shell" class="writex-shell">
      <main id="writex-page" class="writex-page">
        <div id="writex-starter" class="writex-starter"></div>
        <div id="writex-editor"></div>
      </main>
    </div>
  </div>
  <footer id="writex-footer" class="writex-footer"></footer>
  <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`
  }
}
