import * as vscode from 'vscode'
import { openSourceEditor, openVisualEditor, toggleEditor } from './host/editorToggle'
import { buildPdf, viewPdf } from './host/latexBridge'
import { createNewDocumentFromTemplate } from './host/templates'
import { WritexSidebarProvider } from './host/sidebar'
import { TexEditorProvider } from './host/texProvider'

export function activate(context: vscode.ExtensionContext): void {
  const sidebar = new WritexSidebarProvider(context)
  context.subscriptions.push(
    sidebar,
    WritexSidebarProvider.register(context, sidebar),
    TexEditorProvider.register(context, sidebar),
    vscode.commands.registerCommand('writex.toggleLayoutMarkers', () => sidebar.toggleMarkers()),
    vscode.commands.registerCommand('writex.insertCitation', () => sidebar.insertCitationInActiveEditor()),
    vscode.commands.registerCommand('writex.toggleEditor', toggleEditor),
    vscode.commands.registerCommand('writex.openVisual', openVisualEditor),
    vscode.commands.registerCommand('writex.openSource', openSourceEditor),
    vscode.commands.registerCommand('writex.buildPdf', buildPdf),
    vscode.commands.registerCommand('writex.viewPdf', viewPdf),
    vscode.commands.registerCommand('writex.newDocument', createNewDocumentFromTemplate)
  )
}

export function deactivate(): void {}
