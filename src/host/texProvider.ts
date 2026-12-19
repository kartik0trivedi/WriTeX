import * as path from 'node:path'
import * as vscode from 'vscode'
import type { HostToWebviewMessage, WebviewToHostMessage } from '../shared/messages'
import { BaseTextEditorProvider } from './baseTextProvider'
import { TEX_VIEW_TYPE } from './editorToggle'
import { notifyLatexWorkshopOnSave } from './latexBridge'
import type { LiveSessionManager } from './liveSessionManager'
import { collectStyleRulesForDocument } from './packageIntrospector'
import { ResourceResolver } from './resourceResolver'
import type { WritexSidebarProvider } from './sidebar'
import { collectWorkspaceCompletions } from './workspaceIndex'

export class TexEditorProvider extends BaseTextEditorProvider {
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
    const provider = new TexEditorProvider(context, sidebar, liveSessions)
    return vscode.window.registerCustomEditorProvider(TEX_VIEW_TYPE, provider, {
      webviewOptions: { retainContextWhenHidden: true },
      supportsMultipleEditorsPerDocument: true,
    })
  }

  override async resolveCustomTextEditor(
    document: vscode.TextDocument,
    panel: vscode.WebviewPanel
  ): Promise<void> {
    await super.resolveCustomTextEditor(document, panel)

    const pushCompletions = async () => {
      const { citations, labels } = await collectWorkspaceCompletions(document)
      const response: HostToWebviewMessage = {
        type: 'completions',
        citations,
        labels,
      }
      await panel.webview.postMessage(response)
    }

    const pushStyleRules = async () => {
      const pack = await collectStyleRulesForDocument(document)
      const response: HostToWebviewMessage = { type: 'styleRules', pack }
      await panel.webview.postMessage(response)
    }

    const saveDisposable = vscode.workspace.onDidSaveTextDocument((savedDoc) => {
      const file = savedDoc.uri.fsPath.toLowerCase()
      if (file.endsWith('.bib') || file.endsWith('.tex')) {
        void pushCompletions()
      }
      if (file.endsWith('.tex') || file.endsWith('.cls') || file.endsWith('.sty') || file.endsWith('.json')) {
        void pushStyleRules()
      }
      if (
        panel.active &&
        savedDoc.uri.toString() === document.uri.toString() &&
        file.endsWith('.tex')
      ) {
        void notifyLatexWorkshopOnSave(savedDoc.uri)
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
    const resolver = new ResourceResolver(document)
    const parentDir = path.dirname(resolver.documentDir)
    return [
      resolver.workspaceRoot,
      vscode.Uri.file(resolver.documentDir),
      vscode.Uri.file(parentDir),
    ]
  }

  protected async handleCustomMessage(
    document: vscode.TextDocument,
    panel: vscode.WebviewPanel,
    message: WebviewToHostMessage
  ): Promise<void> {
    const resolver = new ResourceResolver(document)

    if (message.type === 'requestCompletions') {
      const [{ citations, labels }, pack] = await Promise.all([
        collectWorkspaceCompletions(document),
        collectStyleRulesForDocument(document),
      ])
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
      const result = await resolver.resolveImageUri(panel.webview, message.path)
      const response: HostToWebviewMessage = {
        type: 'resourceResolved',
        requestId: message.requestId,
        path: message.path,
        uri: result.uri,
        error: result.error,
      }
      await panel.webview.postMessage(response)
      return
    }

    if (message.type === 'pickImage') {
      const picked = await vscode.window.showOpenDialog({
        canSelectMany: false,
        defaultUri: vscode.Uri.file(resolver.documentDir),
        openLabel: 'Insert Image',
        filters: {
          Images: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'pdf'],
        },
      })
      const relativePath =
        picked && picked.length > 0
          ? path.relative(resolver.documentDir, picked[0].fsPath).split(path.sep).join('/')
          : undefined
      const response: HostToWebviewMessage = {
        type: 'imagePicked',
        requestId: message.requestId,
        relativePath,
      }
      await panel.webview.postMessage(response)
      return
    }

    if (message.type === 'insertImage') {
      try {
        const relativePath = await resolver.saveImage(message.fileName, message.base64)
        const response: HostToWebviewMessage = {
          type: 'imageInserted',
          requestId: message.requestId,
          relativePath,
        }
        await panel.webview.postMessage(response)
      } catch (err) {
        const response: HostToWebviewMessage = {
          type: 'imageInserted',
          requestId: message.requestId,
          error: err instanceof Error ? err.message : String(err),
        }
        await panel.webview.postMessage(response)
      }
    }
  }
}
