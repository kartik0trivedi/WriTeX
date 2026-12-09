import { spawn } from 'node:child_process'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import * as vscode from 'vscode'
import { parseLatexBuildErrors } from '../shared/buildErrors'
import { LATEX_TEMPLATES, hasDocumentClass, wrapExistingContent } from '../shared/templates'
import { resolveProjectRoot } from './projectIndex'

const LATEX_WORKSHOP_ID = 'james-yu.latex-workshop'
const EXTRA_BIN_DIRS = ['/Library/TeX/texbin', '/opt/homebrew/bin', '/usr/local/bin']

let outputChannel: vscode.OutputChannel | undefined

function getOutputChannel(): vscode.OutputChannel {
  if (!outputChannel) {
    outputChannel = vscode.window.createOutputChannel('WriTeX PDF Build')
  }
  return outputChannel
}

function getAugmentedEnv(): NodeJS.ProcessEnv {
  const currentPath = process.env.PATH ?? ''
  const parts = currentPath.split(path.delimiter).filter(Boolean)
  for (const dir of EXTRA_BIN_DIRS) {
    if (!parts.includes(dir)) parts.push(dir)
  }
  return {
    ...process.env,
    PATH: parts.join(path.delimiter),
  }
}

async function resolveExecutable(name: string): Promise<string | null> {
  const envPath = getAugmentedEnv().PATH ?? ''
  for (const dir of envPath.split(path.delimiter)) {
    if (!dir) continue
    const full = path.join(dir, name)
    try {
      await fs.access(full)
      return full
    } catch {
      // Try next directory
    }
  }
  return null
}

function resolveActiveTexUri(explicitUri?: vscode.Uri): vscode.Uri | undefined {
  if (explicitUri && explicitUri.fsPath.toLowerCase().endsWith('.tex')) {
    return explicitUri
  }

  const activeTab = vscode.window.tabGroups.activeTabGroup.activeTab
  if (activeTab?.input instanceof vscode.TabInputCustom) {
    if (activeTab.input.uri.fsPath.toLowerCase().endsWith('.tex')) {
      return activeTab.input.uri
    }
  }
  if (activeTab?.input instanceof vscode.TabInputText) {
    if (activeTab.input.uri.fsPath.toLowerCase().endsWith('.tex')) {
      return activeTab.input.uri
    }
  }

  const editorUri = vscode.window.activeTextEditor?.document.uri
  if (editorUri && editorUri.fsPath.toLowerCase().endsWith('.tex')) {
    return editorUri
  }

  return undefined
}

function getPdfUri(texUri: vscode.Uri): vscode.Uri {
  const parsed = path.parse(texUri.fsPath)
  return vscode.Uri.file(path.join(parsed.dir, `${parsed.name}.pdf`))
}

async function runCompiler(
  binPath: string,
  args: string[],
  cwd: string,
  channel: vscode.OutputChannel
): Promise<{ ok: boolean; code: number | null; output: string }> {
  return new Promise((resolve) => {
    let output = ''
    channel.appendLine(`$ ${binPath} ${args.join(' ')}`)
    const proc = spawn(binPath, args, {
      cwd,
      env: getAugmentedEnv(),
    })

    proc.stdout.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8')
      output += text
      channel.append(text)
    })
    proc.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8')
      output += text
      channel.append(text)
    })

    proc.on('error', (err) => {
      const msg = `\n[WriTeX] Failed to start compiler: ${err.message}`
      output += msg
      channel.appendLine(msg)
      resolve({ ok: false, code: -1, output })
    })

    proc.on('close', (code) => {
      resolve({ ok: code === 0, code, output })
    })
  })
}

function latexWorkshopInstalled(): boolean {
  return vscode.extensions.getExtension(LATEX_WORKSHOP_ID) !== undefined
}

/** True when LaTeX Workshop is installed and set to rebuild on save / file change. */
function latexWorkshopAutoBuilds(): boolean {
  if (!latexWorkshopInstalled()) return false
  const run = vscode.workspace.getConfiguration('latex-workshop').get<string>('latex.autoBuild.run', 'onFileChange')
  return run === 'onFileChange' || run === 'onSave'
}

async function mtimeOf(filePath: string): Promise<number | null> {
  try {
    return (await fs.stat(filePath)).mtimeMs
  } catch {
    return null
  }
}

/** Polls until `filePath` exists with a modification time newer than `before`. */
async function waitForNewerFile(filePath: string, before: number | null, timeoutMs: number): Promise<boolean> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    await new Promise((r) => setTimeout(r, 500))
    const now = await mtimeOf(filePath)
    if (now !== null && (before === null || now > before)) {
      // Give the engine a moment to finish writing the file
      await new Promise((r) => setTimeout(r, 400))
      return true
    }
  }
  return false
}

/** Opens a PDF beside the editor; with LaTeX Workshop installed this uses its PDF viewer. */
async function openPdf(pdfUri: vscode.Uri): Promise<void> {
  await vscode.commands.executeCommand('vscode.open', pdfUri, {
    viewColumn: vscode.ViewColumn.Beside,
    preserveFocus: true,
  })
}

async function buildWithLatexWorkshop(texUri: vscode.Uri): Promise<boolean> {
  const ext = vscode.extensions.getExtension(LATEX_WORKSHOP_ID)
  if (!ext) return false
  if (!ext.isActive) await ext.activate()
  // LaTeX Workshop builds the root it detects; it takes no file argument
  await vscode.commands.executeCommand('latex-workshop.build')
  void texUri
  return true
}

type CompilerChoice =
  | 'auto'
  | 'latexmk'
  | 'pdflatex'
  | 'xelatex'
  | 'lualatex'
  | 'tectonic'
  | 'latex-workshop'

function buildArgsFor(compiler: string, fileName: string): string[] {
  switch (compiler) {
    case 'latexmk':
      return ['-pdf', '-interaction=nonstopmode', '-file-line-error', '-synctex=1', fileName]
    case 'tectonic':
      return ['--synctex', fileName]
    default:
      return ['-interaction=nonstopmode', '-file-line-error', '-synctex=1', fileName]
  }
}

export async function buildPdf(uri?: vscode.Uri): Promise<void> {
  const activeUri = resolveActiveTexUri(uri)
  if (!activeUri) {
    void vscode.window.showWarningMessage('WriTeX: Open a .tex file first to build a PDF.')
    return
  }

  const hadUnsaved = vscode.workspace.textDocuments.some(
    (d) => d.isDirty && /\.(tex|bib|sty|cls)$/i.test(d.uri.fsPath)
  )
  await vscode.workspace.saveAll(false)
  // In a multi-file project, always compile the main file
  const texUri = (await resolveProjectRoot(activeUri)) ?? activeUri
  const pdfBefore = await mtimeOf(getPdfUri(texUri).fsPath)

  // If the file has no \documentclass yet, offer a 1-click wrap before compiling
  const texDoc = await vscode.workspace.openTextDocument(texUri)
  const rawText = texDoc.getText()
  if (!hasDocumentClass(rawText)) {
    const docs = LATEX_TEMPLATES.filter((t) => t.category === 'document')
    const slides = LATEX_TEMPLATES.filter((t) => t.category === 'presentation')
    const picked = await vscode.window.showQuickPick(
      [
        { label: 'Documents', kind: vscode.QuickPickItemKind.Separator },
        ...docs.map((t) => ({ label: t.label, description: t.description, id: t.id })),
        { label: 'Presentations', kind: vscode.QuickPickItemKind.Separator },
        ...slides.map((t) => ({ label: t.label, description: t.description, id: t.id })),
      ],
      {
        title: 'WriTeX: Choose a Document Style Before Building PDF',
        placeHolder: 'Wrap your text in a LaTeX style (or press Esc if this is an included subfile)',
      }
    )
    if (!picked || !('id' in picked) || !picked.id) return

    const wrapped = wrapExistingContent(rawText, picked.id)
    const edit = new vscode.WorkspaceEdit()
    const fullRange = new vscode.Range(
      texDoc.positionAt(0),
      texDoc.positionAt(rawText.length)
    )
    edit.replace(texUri, fullRange, wrapped)
    await vscode.workspace.applyEdit(edit)
    await texDoc.save()
  }

  const config = vscode.workspace.getConfiguration('writex', texUri)
  const choice = config.get<CompilerChoice>('pdfCompiler', 'auto')

  if (choice === 'latex-workshop' && !latexWorkshopInstalled()) {
    void vscode.window.showWarningMessage(
      'LaTeX Workshop is not installed. Switch writex.pdfCompiler to "auto" to use your local TeX compiler.'
    )
    return
  }

  // LaTeX Workshop rebuilds by itself when files change. Let it, and just show the result,
  // so the two extensions never run latexmk in the same folder at the same time.
  if ((choice === 'auto' || choice === 'latex-workshop') && latexWorkshopAutoBuilds()) {
    const pdfUri = getPdfUri(texUri)
    if (hadUnsaved) {
      const updated = await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: 'WriTeX: Waiting for LaTeX Workshop to build the PDF…',
        },
        () => waitForNewerFile(pdfUri.fsPath, pdfBefore, 180_000)
      )
      if (updated) {
        await openPdf(pdfUri)
        return
      }
      void vscode.window.showWarningMessage(
        'WriTeX: LaTeX Workshop did not produce an updated PDF. Check its output (View → Output → LaTeX Compiler).'
      )
      if (pdfBefore !== null) await openPdf(pdfUri)
      return
    }
    if (pdfBefore !== null) {
      await openPdf(pdfUri)
      return
    }
    // Nothing changed and no PDF yet: LaTeX Workshop has nothing to react to, so build here
  }

  const candidates =
    choice === 'auto'
      ? ['latexmk', 'pdflatex', 'xelatex', 'lualatex', 'tectonic']
      : [choice]

  let resolved: { name: string; bin: string } | null = null
  for (const name of candidates) {
    const bin = await resolveExecutable(name)
    if (bin) {
      resolved = { name, bin }
      break
    }
  }

  if (!resolved) {
    // Fallback to LaTeX Workshop if installed
    if (await buildWithLatexWorkshop(texUri)) {
      const pdfUri = getPdfUri(texUri)
      if (await waitForNewerFile(pdfUri.fsPath, pdfBefore, 180_000)) await openPdf(pdfUri)
      return
    }

    void vscode.window.showErrorMessage(
      'WriTeX: No LaTeX compiler found (checked latexmk, pdflatex, xelatex, lualatex, tectonic). Install MacTeX/TeX Live or LaTeX Workshop.'
    )
    return
  }

  const fileName = path.basename(texUri.fsPath)
  const cwd = path.dirname(texUri.fsPath)
  const pdfUri = getPdfUri(texUri)
  const channel = getOutputChannel()
  channel.clear()
  channel.appendLine(`[WriTeX] Building ${fileName} using ${resolved.name}...\n`)

  const result = await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: `WriTeX: Building ${path.basename(pdfUri.fsPath)}…`,
      cancellable: false,
    },
    async () => {
      return runCompiler(resolved.bin, buildArgsFor(resolved.name, fileName), cwd, channel)
    }
  )

  // Check whether PDF was produced (some TeX runs exit non-zero on minor warnings yet still produce PDF)
  let pdfExists = false
  try {
    await fs.access(pdfUri.fsPath)
    pdfExists = true
  } catch {
    pdfExists = false
  }

  if (result.ok && pdfExists) {
    await vscode.commands.executeCommand('vscode.open', pdfUri, {
      viewColumn: vscode.ViewColumn.Beside,
      preserveFocus: true,
    })
    return
  }

  if (pdfExists) {
    await vscode.commands.executeCommand('vscode.open', pdfUri, {
      viewColumn: vscode.ViewColumn.Beside,
      preserveFocus: true,
    })
    const action = await vscode.window.showWarningMessage(
      `WriTeX: Built ${path.basename(pdfUri.fsPath)} with warnings/errors (exit ${result.code}).`,
      'Show Log'
    )
    if (action === 'Show Log') channel.show(true)
    return
  }

  const parsedErrors = parseLatexBuildErrors(result.output)
  const firstErr = parsedErrors[0]
  const summary = firstErr
    ? `${firstErr.line ? `Line ${firstErr.line}: ` : ''}${firstErr.friendlyMessage}`
    : `PDF build failed for ${fileName} (exit ${result.code}).`

  const actions = firstErr?.line ? ['Jump to Line', 'Show Log'] : ['Show Log']
  const choiceBtn = await vscode.window.showErrorMessage(`WriTeX: ${summary}`, ...actions)

  if (choiceBtn === 'Jump to Line' && firstErr?.line) {
    const doc = await vscode.workspace.openTextDocument(texUri)
    const editor = await vscode.window.showTextDocument(doc)
    const lineIdx = Math.max(0, Math.min(doc.lineCount - 1, firstErr.line - 1))
    const pos = new vscode.Position(lineIdx, 0)
    editor.selection = new vscode.Selection(pos, pos)
    editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter)
  } else if (choiceBtn === 'Show Log') {
    channel.show(true)
  }
}

export async function viewPdf(uri?: vscode.Uri): Promise<void> {
  const activeUri = resolveActiveTexUri(uri)
  const texUri = activeUri ? ((await resolveProjectRoot(activeUri)) ?? activeUri) : undefined
  if (!texUri) {
    void vscode.window.showWarningMessage('WriTeX: Open a .tex file first to preview its PDF.')
    return
  }

  const pdfUri = getPdfUri(texUri)
  try {
    await fs.access(pdfUri.fsPath)
    await vscode.commands.executeCommand('vscode.open', pdfUri, {
      viewColumn: vscode.ViewColumn.Beside,
      preserveFocus: true,
    })
  } catch {
    // PDF doesn't exist yet — build it now
    await buildPdf(texUri)
  }
}
