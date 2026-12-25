import * as vscode from 'vscode'
import { changePageZoom } from './host/baseTextProvider'
import { openSourceEditor, openVisualEditor, toggleEditor } from './host/editorToggle'
import { buildPdf, setLiveSessionSafetyHook, viewPdf } from './host/latexBridge'
import { LiveSessionManager } from './host/liveSessionManager'
import { syncCanvasToPdf, syncPdfToCanvas } from './host/pdfSync'
import { createNewDocumentFromTemplate } from './host/templates'
import { WritexSidebarProvider } from './host/sidebar'
import { TexEditorProvider } from './host/texProvider'
import { TypEditorProvider } from './host/typProvider'
import { setLiveSessionTypstSafetyHook } from './host/typstBridge'

export function activate(context: vscode.ExtensionContext): void {
  const sidebar = new WritexSidebarProvider(context)
  const liveSessions = new LiveSessionManager(context)
  setLiveSessionSafetyHook((uri) => liveSessions.getHostedFilesForSafetyScan(uri))
  setLiveSessionTypstSafetyHook((uri) => liveSessions.getHostedTypstFilesForSafetyScan(uri))
  liveSessions.setStateListener((state) => sidebar.setLiveState(state))
  liveSessions.setGuestPanelBridge({
    registerGuestPanel: (panel, fileName) => sidebar.registerGuestPanel(panel, fileName),
    updateGuestPanelFile: (panel, fileName) => sidebar.updateGuestPanelFile(panel, fileName),
    observeGuestMessage: (panel, msg) => sidebar.observeEditorMessage(panel, msg),
  })
  sidebar.setLiveActionHandler((action, peerId, file) => void liveSessions.runLiveAction(action, peerId, file))

  context.subscriptions.push(
    sidebar,
    liveSessions,
    WritexSidebarProvider.register(context, sidebar),
    TexEditorProvider.register(context, sidebar, liveSessions),
    TypEditorProvider.register(context, sidebar, liveSessions),
    vscode.commands.registerCommand('writex.toggleLayoutMarkers', () => sidebar.toggleMarkers()),
    vscode.commands.registerCommand('writex.insertCitation', () => sidebar.insertCitationInActiveEditor()),
    vscode.commands.registerCommand('writex.zoomPageIn', () => changePageZoom(1)),
    vscode.commands.registerCommand('writex.zoomPageOut', () => changePageZoom(-1)),
    vscode.commands.registerCommand('writex.resetPageZoom', () => changePageZoom(0)),
    vscode.commands.registerCommand('writex.toggleEditor', toggleEditor),
    vscode.commands.registerCommand('writex.openVisual', openVisualEditor),
    vscode.commands.registerCommand('writex.openSource', openSourceEditor),
    vscode.commands.registerCommand('writex.buildPdf', buildPdf),
    vscode.commands.registerCommand('writex.viewPdf', viewPdf),
    vscode.commands.registerCommand('writex.syncToPdf', syncCanvasToPdf),
    vscode.commands.registerCommand('writex.syncFromPdf', syncPdfToCanvas),
    vscode.commands.registerCommand('writex.newDocument', createNewDocumentFromTemplate),
    vscode.commands.registerCommand('writex.startLiveSession', () => liveSessions.startHosting()),
    vscode.commands.registerCommand('writex.joinLiveSession', () => liveSessions.joinSession()),
    vscode.commands.registerCommand('writex.stopLiveSession', () => liveSessions.stopSession())
  )
}

export function deactivate(): void {}
