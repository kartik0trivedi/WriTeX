import * as vscode from 'vscode'
import type { SelectionRange } from '../shared/messages'
import { hostOffsetToLfOffset, lfOffsetToHostOffset } from '../shared/textDiff'

export const TEX_VIEW_TYPE = 'writex.texEditor'
export const TYP_VIEW_TYPE = 'writex.typEditor'

export function viewTypeForUri(uri: vscode.Uri): string {
  return uri.fsPath.toLowerCase().endsWith('.typ') ? TYP_VIEW_TYPE : TEX_VIEW_TYPE
}

const selectionStore = new Map<string, SelectionRange>()

export function setStoredSelection(uri: vscode.Uri, selection: SelectionRange): void {
  selectionStore.set(uri.toString(), selection)
}

export function getStoredSelection(uri: vscode.Uri): SelectionRange | undefined {
  return selectionStore.get(uri.toString())
}

function getActiveTexUri(): { uri: vscode.Uri; isVisual: boolean } | undefined {
  const activeTab = vscode.window.tabGroups.activeTabGroup.activeTab
  if (!activeTab) return undefined

  if (activeTab.input instanceof vscode.TabInputCustom) {
    if (
      activeTab.input.viewType === TEX_VIEW_TYPE ||
      activeTab.input.viewType === TYP_VIEW_TYPE
    ) {
      return { uri: activeTab.input.uri, isVisual: true }
    }
  }

  if (activeTab.input instanceof vscode.TabInputText) {
    return { uri: activeTab.input.uri, isVisual: false }
  }

  const activeEditor = vscode.window.activeTextEditor
  if (activeEditor) {
    return { uri: activeEditor.document.uri, isVisual: false }
  }

  return undefined
}

export async function openVisualEditor(uri?: vscode.Uri): Promise<void> {
  const target = uri ?? getActiveTexUri()?.uri
  if (!target) return

  const activeEditor = vscode.window.activeTextEditor
  if (activeEditor && activeEditor.document.uri.toString() === target.toString()) {
    const doc = activeEditor.document
    const hostText = doc.getText()
    const anchor = hostOffsetToLfOffset(hostText, doc.offsetAt(activeEditor.selection.anchor))
    const head = hostOffsetToLfOffset(hostText, doc.offsetAt(activeEditor.selection.active))
    setStoredSelection(target, { anchor, head })
  }

  await vscode.commands.executeCommand('vscode.openWith', target, viewTypeForUri(target))
}

export async function openSourceEditor(uri?: vscode.Uri): Promise<void> {
  const target = uri ?? getActiveTexUri()?.uri
  if (!target) return

  const stored = getStoredSelection(target)
  await vscode.commands.executeCommand('vscode.openWith', target, 'default')

  if (stored) {
    const editor = vscode.window.activeTextEditor
    if (editor && editor.document.uri.toString() === target.toString()) {
      const hostText = editor.document.getText()
      const anchorPos = editor.document.positionAt(lfOffsetToHostOffset(hostText, stored.anchor))
      const headPos = editor.document.positionAt(lfOffsetToHostOffset(hostText, stored.head))
      editor.selection = new vscode.Selection(anchorPos, headPos)
      editor.revealRange(
        new vscode.Range(headPos, headPos),
        vscode.TextEditorRevealType.InCenterIfOutsideViewport
      )
    }
  }
}

export async function toggleEditor(uri?: vscode.Uri): Promise<void> {
  if (uri) {
    const active = getActiveTexUri()
    if (active && active.uri.toString() === uri.toString() && active.isVisual) {
      await openSourceEditor(uri)
    } else {
      await openVisualEditor(uri)
    }
    return
  }

  const active = getActiveTexUri()
  if (!active) return

  if (active.isVisual) {
    await openSourceEditor(active.uri)
  } else {
    await openVisualEditor(active.uri)
  }
}
