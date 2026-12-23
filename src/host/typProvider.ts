import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import * as vscode from 'vscode'
import { parseBibtex } from '../shared/latexIndex'
import type { BibEntry, HostToWebviewMessage, LabelEntry, WebviewToHostMessage } from '../shared/messages'
import { extractTypstLabels } from '../shared/typstIndex'
import { BaseTextEditorProvider } from './baseTextProvider'
import { TYP_VIEW_TYPE } from './editorToggle'
import type { LiveSessionManager } from './liveSessionManager'
import { collectStyleRulesForDocument } from './packageIntrospector'
import { ResourceResolver } from './resourceResolver'
import type { WritexSidebarProvider } from './sidebar'

export class TypEditorProvider extends BaseTextEditorProvider {
  constructor(
    context: vscode.ExtensionContext,
    private readonly sidebar: WritexSidebarProvider,
    private readonly liveSessions: LiveSessionManager
  ) {
    super(context)
  }

  static register(
    context: vscode.ExtensionContext,
    sidebar: WritexSidebarProvider,
    liveSessions: LiveSessionManager
  ): vscode.Disposable {
    const provider = new TypEditorProvider(context, sidebar, liveSessions)
    return vscode.window.registerCustomEditorProvider(TYP_VIEW_TYPE, provider, {
      webviewOptions: { retainContextWhenHidden: true },
      supportsMultipleEditorsPerDocument: true,
    })
  }

  override async resolveCustomTextEditor(
    document: vscode.TextDocument,
    panel: vscode.WebviewPanel
  ): Promise<void> {
    await super.resolveCustomTextEditor(document, panel)

    const pushStyleRules = async () => {
      const pack = await collectStyleRulesForDocument(document)
      await panel.webview.postMessage({
        type: 'styleRules',
        pack,
      } satisfies HostToWebviewMessage)
    }

    const saveDisposable = vscode.workspace.onDidSaveTextDocument((savedDoc) => {
      const file = savedDoc.uri.fsPath.toLowerCase()
      if (file.endsWith('.json')) {
        void pushStyleRules()
      }
    })

    const sidebarRegistration = this.sidebar.registerPanel(panel, document)
    const liveRegistration = this.liveSessions.registerPanel(panel, document)
    const grammarDisposable = this.sidebar.onDidChangeGrammar(() => {
      void pushStyleRules()
    })

    panel.onDidDispose(() => {
      saveDisposable.dispose()
      sidebarRegistration.dispose()
      liveRegistration.dispose()
      grammarDisposable.dispose()
    })
  }

  protected override observeMessage(
    document: vscode.TextDocument,
    panel: vscode.WebviewPanel,
    message: WebviewToHostMessage
  ): void {
    this.sidebar.observeEditorMessage(panel, message)
    this.liveSessions.observeEditorMessage(document, panel, message)
  }

  protected getExtraResourceRoots(document: vscode.TextDocument): vscode.Uri[] {
    const roots: vscode.Uri[] = [vscode.Uri.file(path.dirname(document.uri.fsPath))]
    const workspaceFolder = vscode.workspace.getWorkspaceFolder(document.uri)
    if (workspaceFolder) {
      roots.push(workspaceFolder.uri)
    }
    return roots
  }

  protected async handleCustomMessage(
    document: vscode.TextDocument,
    panel: vscode.WebviewPanel,
    message: WebviewToHostMessage
  ): Promise<void> {
    const resolver = new ResourceResolver(document)

    if (message.type === 'requestCompletions') {
      const docDir = path.dirname(document.uri.fsPath)
      const labels: LabelEntry[] = extractTypstLabels(
        document.getText(),
        path.basename(document.uri.fsPath)
      )
      const citations: BibEntry[] = []
      try {
        const entries = await fs.readdir(docDir, { withFileTypes: true })
        for (const entry of entries) {
          if (!entry.isFile()) continue
          const full = path.join(docDir, entry.name)
          if (full === document.uri.fsPath) continue
          const lower = entry.name.toLowerCase()
          if (lower.endsWith('.bib')) {
            const raw = await fs.readFile(full, 'utf8')
            citations.push(...parseBibtex(raw, entry.name))
          } else if (lower.endsWith('.typ')) {
            const raw = await fs.readFile(full, 'utf8')
            labels.push(...extractTypstLabels(raw, entry.name))
          }
        }
      } catch {
        // Ignore directory read issues
      }
      const pack = await collectStyleRulesForDocument(document)
      await panel.webview.postMessage({
        type: 'completions',
        citations,
        labels,
      } satisfies HostToWebviewMessage)
      await panel.webview.postMessage({
        type: 'styleRules',
        pack,
      } satisfies HostToWebviewMessage)
      return
    }

    if (message.type === 'resolveResource') {
      const resolved = await resolver.resolveImageUri(panel.webview, message.path)
      await panel.webview.postMessage({
        type: 'resourceResolved',
        requestId: message.requestId,
        path: message.path,
        uri: resolved.uri,
        error: resolved.error,
      } satisfies HostToWebviewMessage)
      return
    }

    if (message.type === 'pickImage') {
      const picked = await vscode.window.showOpenDialog({
        canSelectMany: false,
        defaultUri: vscode.Uri.file(resolver.documentDir),
        openLabel: 'Insert Image',
        filters: { Images: ['png', 'jpg', 'jpeg', 'svg', 'gif', 'webp'] },
      })
      const relativePath =
        picked && picked.length > 0
          ? path.relative(resolver.documentDir, picked[0].fsPath).split(path.sep).join('/')
          : undefined
      await panel.webview.postMessage({
        type: 'imagePicked',
        requestId: message.requestId,
        relativePath,
      } satisfies HostToWebviewMessage)
      return
    }

    if (message.type === 'insertImage') {
      try {
        const relativePath = await resolver.saveImage(message.fileName, message.base64)
        await panel.webview.postMessage({
          type: 'imageInserted',
          requestId: message.requestId,
          relativePath,
        } satisfies HostToWebviewMessage)
      } catch (err) {
        await panel.webview.postMessage({
          type: 'imageInserted',
          requestId: message.requestId,
          error: err instanceof Error ? err.message : String(err),
        } satisfies HostToWebviewMessage)
      }
    }
  }
}
