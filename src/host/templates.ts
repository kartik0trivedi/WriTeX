import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import * as vscode from 'vscode'
import { LATEX_TEMPLATES, type LatexTemplate } from '../shared/templates'
import { TEX_VIEW_TYPE } from './editorToggle'

async function loadCustomTemplates(): Promise<LatexTemplate[]> {
  const config = vscode.workspace.getConfiguration('writex')
  const rawDir = config.get<string>('templatesDirectory', '').trim()
  if (!rawDir) return []

  const resolvedDir = rawDir.startsWith('~')
    ? path.join(os.homedir(), rawDir.slice(1))
    : path.isAbsolute(rawDir)
      ? rawDir
      : vscode.workspace.workspaceFolders?.[0]
        ? path.resolve(vscode.workspace.workspaceFolders[0].uri.fsPath, rawDir)
        : rawDir

  try {
    const entries = await fs.readdir(resolvedDir, { withFileTypes: true })
    const custom: LatexTemplate[] = []
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.tex')) continue
      const fullPath = path.join(resolvedDir, entry.name)
      const content = await fs.readFile(fullPath, 'utf8')
      const stem = path.parse(entry.name).name
      custom.push({
        id: `custom:${stem}`,
        category: /\\documentclass(?:\[[^\]]*\])?\{beamer\}/.test(content)
          ? 'presentation'
          : 'document',
        label: stem,
        shortLabel: stem,
        description: `Custom template (${entry.name})`,
        defaultFileName: entry.name,
        content,
      })
    }
    return custom
  } catch {
    return []
  }
}

interface TemplatePickItem extends vscode.QuickPickItem {
  template?: LatexTemplate
}

export async function createNewDocumentFromTemplate(): Promise<void> {
  const custom = await loadCustomTemplates()
  const all = [...LATEX_TEMPLATES, ...custom]
  const docs = all.filter((t) => t.category === 'document')
  const presentations = all.filter((t) => t.category === 'presentation')

  const items: TemplatePickItem[] = [
    { label: 'Documents', kind: vscode.QuickPickItemKind.Separator },
    ...docs.map((t) => ({ label: t.label, description: t.description, template: t })),
    { label: 'Presentations', kind: vscode.QuickPickItemKind.Separator },
    ...presentations.map((t) => ({ label: t.label, description: t.description, template: t })),
  ]

  const picked = await vscode.window.showQuickPick(items, {
    placeHolder: 'Choose a Document or Presentation template',
    title: 'WriTeX: New Document from Template',
  })

  if (!picked?.template) return

  const defaultFolder =
    vscode.workspace.workspaceFolders?.[0]?.uri ??
    (vscode.window.activeTextEditor
      ? vscode.Uri.file(path.dirname(vscode.window.activeTextEditor.document.uri.fsPath))
      : undefined)

  const defaultUri = defaultFolder
    ? vscode.Uri.joinPath(defaultFolder, picked.template.defaultFileName)
    : undefined

  const saveUri = await vscode.window.showSaveDialog({
    defaultUri,
    saveLabel: 'Create Document',
    filters: { 'LaTeX Files': ['tex'] },
  })

  if (!saveUri) return

  const encoder = new TextEncoder()
  await vscode.workspace.fs.writeFile(saveUri, encoder.encode(picked.template.content))
  await vscode.commands.executeCommand('vscode.openWith', saveUri, TEX_VIEW_TYPE)
}
