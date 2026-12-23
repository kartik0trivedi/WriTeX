import { spawn } from 'node:child_process'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import * as vscode from 'vscode'
import { parseLatexBuildErrors } from '../shared/buildErrors'
import { scanLatexSafety } from '../shared/latexSafety'
import { LATEX_TEMPLATES, hasDocumentClass, wrapExistingContent } from '../shared/templates'
import { resolveProjectRoot } from './projectIndex'
import { buildTypstPdf, viewTypstPdf } from './typstBridge'

let getLiveHostedScanFiles:
  | ((uri: vscode.Uri) => Array<{ name: string; content: string }> | null)
  | null = null

export function setLiveSessionSafetyHook(
  fn: (uri: vscode.Uri) => Array<{ name: string; content: string }> | null
): void {
  getLiveHostedScanFiles = fn
}

const LATEX_WORKSHOP_ID = 'james-yu.latex-workshop'
const EXTRA_BIN_DIRS = ['/Library/TeX/texbin', '/opt/homebrew/bin', '/usr/local/bin']

let outputChannel: vscode.OutputChannel | undefined
const activeBuilds = new Set<string>()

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

function resolveActiveDocUri(explicitUri?: vscode.Uri): vscode.Uri | undefined {
  const isSupported = (u: vscode.Uri) => /\.(?:tex|typ)$/i.test(u.fsPath)
  if (explicitUri && isSupported(explicitUri)) {
    return explicitUri
  }

  const activeTab = vscode.window.tabGroups.activeTabGroup.activeTab
  if (activeTab?.input instanceof vscode.TabInputCustom) {
    if (isSupported(activeTab.input.uri)) {
      return activeTab.input.uri
    }
  }
  if (activeTab?.input instanceof vscode.TabInputText) {
    if (isSupported(activeTab.input.uri)) {
      return activeTab.input.uri
    }
  }

  const editorUri = vscode.window.activeTextEditor?.document.uri
  if (editorUri && isSupported(editorUri)) {
    return editorUri
  }

  return undefined
}

function getPdfUri(texUri: vscode.Uri): vscode.Uri {
  const parsed = path.parse(texUri.fsPath)
  return vscode.Uri.file(path.join(parsed.dir, `${parsed.name}.pdf`))
}

function getBuildArtifactPaths(texUri: vscode.Uri): string[] {
  const parsed = path.parse(texUri.fsPath)
  const stem = path.join(parsed.dir, parsed.name)
  return [`${stem}.pdf`, `${stem}.log`, `${stem}.aux`, `${stem}.fls`, `${stem}.fdb_latexmk`]
}

async function mtimeOf(filePath: string): Promise<number | null> {
  try {
    return (await fs.stat(filePath)).mtimeMs
  } catch {
    return null
  }
}

async function maxMtimeOf(paths: string[]): Promise<number> {
  let max = 0
  for (const p of paths) {
    const m = await mtimeOf(p)
    if (m !== null && m > max) max = m
  }
  return max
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
  const run = vscode.workspace
    .getConfiguration('latex-workshop')
    .get<string>('latex.autoBuild.run', 'onFileChange')
  return run === 'onFileChange' || run === 'onSave'
}

/**
 * Polls until `pdfPath` has a modification time newer than `pdfBefore`.
 * Also monitors `artifactPaths` during `activityGraceMs`: if LaTeX Workshop
 * never touches any build artifact within `activityGraceMs`, returns `'inactive'`
 * so WriTeX can fall back cleanly instead of hanging for minutes.
 */
async function waitForLatexWorkshopBuild(
  pdfPath: string,
  pdfBefore: number | null,
  artifactPaths: string[],
  artifactBefore: number,
  activityGraceMs: number,
  totalTimeoutMs: number
): Promise<'updated' | 'inactive' | 'timeout'> {
  const start = Date.now()
  let sawActivity = false

  while (Date.now() - start < totalTimeoutMs) {
    await new Promise((r) => setTimeout(r, 400))

    const pdfNow = await mtimeOf(pdfPath)
    if (pdfNow !== null && (pdfBefore === null || pdfNow > pdfBefore)) {
      await new Promise((r) => setTimeout(r, 350))
      return 'updated'
    }

    if (!sawActivity) {
      const artNow = await maxMtimeOf(artifactPaths)
      if (artNow > artifactBefore) {
        sawActivity = true
      } else if (Date.now() - start >= activityGraceMs) {
        return 'inactive'
      }
    }
  }

  return 'timeout'
}

/** Opens a PDF beside the editor; with LaTeX Workshop installed this uses its PDF viewer. */
async function openPdf(pdfUri: vscode.Uri): Promise<void> {
  await vscode.commands.executeCommand('vscode.open', pdfUri, {
    viewColumn: vscode.ViewColumn.Beside,
    preserveFocus: true,
  })
}

async function triggerLatexWorkshopBuild(texUri: vscode.Uri): Promise<boolean> {
  const ext = vscode.extensions.getExtension(LATEX_WORKSHOP_ID)
  if (!ext) return false
  if (!ext.isActive) await ext.activate()
  // Pass rootFile & languageId explicitly so LaTeX Workshop knows which file to compile
  // even when WriTeX's CustomTextEditor is focused (activeTextEditor === undefined).
  await vscode.commands.executeCommand('latex-workshop.build', false, texUri.fsPath, 'latex')
  return true
}

/**
 * Called when a `.tex` file is saved while open in WriTeX.
 * Because `vscode.window.activeTextEditor` is undefined in a Custom Editor, LaTeX Workshop
 * often misses saves from WriTeX. If LaTeX Workshop auto-build is enabled and it didn't
 * already start compiling within 500 ms, we nudge it with the explicit root `.tex` path.
 */
export async function notifyLatexWorkshopOnSave(savedUri: vscode.Uri): Promise<void> {
  if (!latexWorkshopAutoBuilds()) return
  const config = vscode.workspace.getConfiguration('writex', savedUri)
  const choice = config.get<CompilerChoice>('pdfCompiler', 'auto')
  if (choice !== 'auto' && choice !== 'latex-workshop') return

  const texUri = (await resolveProjectRoot(savedUri)) ?? savedUri
  const key = texUri.fsPath
  if (activeBuilds.has(key)) return

  const artifacts = getBuildArtifactPaths(texUri)
  const before = await maxMtimeOf(artifacts)

  // Give LaTeX Workshop's own file watcher / save listener a brief chance to react first
  await new Promise((r) => setTimeout(r, 500))
  if (activeBuilds.has(key)) return

  const after = await maxMtimeOf(artifacts)
  if (after > before) {
    // LaTeX Workshop is already building on its own — don't double-trigger
    return
  }

  activeBuilds.add(key)
  try {
    await triggerLatexWorkshopBuild(texUri)
  } catch (err) {
    console.warn('[WriTeX] Failed to nudge LaTeX Workshop on save:', err)
  } finally {
    // Keep guard briefly so rapid saves don't pile up
    setTimeout(() => activeBuilds.delete(key), 1500)
  }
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
  const activeUri = resolveActiveDocUri(uri)
  if (!activeUri) {
    void vscode.window.showWarningMessage('WriTeX: Open a .tex or .typ file first to build a PDF.')
    return
  }
  if (activeUri.fsPath.toLowerCase().endsWith('.typ')) {
    await buildTypstPdf(activeUri)
    return
  }

  await vscode.workspace.saveAll(false)
  // In a multi-file project, always compile the main file
  const texUri = (await resolveProjectRoot(activeUri)) ?? activeUri
  const pdfUri = getPdfUri(texUri)

  // If the file has no \documentclass yet, offer a 1-click wrap before compiling
  const texDoc = await vscode.workspace.openTextDocument(texUri)
  const rawText = texDoc.getText()

  // Pre-compile security guard when a live session is active on this document or Folder
  const hostedFiles =
    getLiveHostedScanFiles?.(activeUri) ?? getLiveHostedScanFiles?.(texUri) ?? null
  if (hostedFiles) {
    const toScan = [{ name: path.basename(texUri.fsPath), content: rawText }, ...hostedFiles]
    for (const file of toScan) {
      const issues = scanLatexSafety(file.content).filter((i) => i.severity === 'block')
      if (issues.length > 0) {
        const first = issues[0]
        void vscode.window.showErrorMessage(
          `WriTeX blocked PDF build during Live Session (${file.name} line ${first.line}): ${first.reason}`
        )
        return
      }
    }
  }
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
        placeHolder:
          'Wrap your text in a LaTeX style (or press Esc if this is an included subfile)',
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

  const key = texUri.fsPath
  if (activeBuilds.has(key)) {
    void vscode.window.showInformationMessage('WriTeX: A PDF build is already in progress.')
    return
  }

  activeBuilds.add(key)
  try {
    const pdfBefore = await mtimeOf(pdfUri.fsPath)
    const artifacts = getBuildArtifactPaths(texUri)
    const artifactBefore = await maxMtimeOf(artifacts)

    // 1. When LaTeX Workshop is installed (in 'auto' or 'latex-workshop' mode),
    // explicitly trigger its build with the root .tex path so it works even from a Custom Editor.
    if ((choice === 'auto' || choice === 'latex-workshop') && latexWorkshopInstalled()) {
      const triggered = await triggerLatexWorkshopBuild(texUri)
      if (triggered) {
        const status = await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: `WriTeX: Building ${path.basename(pdfUri.fsPath)} via LaTeX Workshop…`,
          },
          () =>
            waitForLatexWorkshopBuild(
              pdfUri.fsPath,
              pdfBefore,
              artifacts,
              artifactBefore,
              4_000,
              120_000
            )
        )

        if (status === 'updated') {
          await openPdf(pdfUri)
          return
        }

        if (choice === 'latex-workshop' || status === 'timeout') {
          void vscode.window.showWarningMessage(
            'WriTeX: LaTeX Workshop did not produce an updated PDF. Check View → Output → LaTeX Compiler.'
          )
          if (pdfBefore !== null) await openPdf(pdfUri)
          return
        }

        // status === 'inactive' in 'auto' mode: LaTeX Workshop didn't start a build,
        // so fall through cleanly to WriTeX's local compiler with zero collision.
      }
    }

    // 2. Local compiler build (latexmk / pdflatex / xelatex / lualatex / tectonic)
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
      void vscode.window.showErrorMessage(
        'WriTeX: No LaTeX compiler found (checked latexmk, pdflatex, xelatex, lualatex, tectonic). Install MacTeX/TeX Live or LaTeX Workshop.'
      )
      return
    }

    const fileName = path.basename(texUri.fsPath)
    const cwd = path.dirname(texUri.fsPath)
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

    let pdfExists = false
    try {
      await fs.access(pdfUri.fsPath)
      pdfExists = true
    } catch {
      pdfExists = false
    }

    if (result.ok && pdfExists) {
      await openPdf(pdfUri)
      return
    }

    if (pdfExists) {
      await openPdf(pdfUri)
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
  } finally {
    activeBuilds.delete(key)
  }
}

export async function viewPdf(uri?: vscode.Uri): Promise<void> {
  const activeUri = resolveActiveDocUri(uri)
  if (!activeUri) {
    void vscode.window.showWarningMessage('WriTeX: Open a .tex or .typ file first to preview its PDF.')
    return
  }
  if (activeUri.fsPath.toLowerCase().endsWith('.typ')) {
    await viewTypstPdf(activeUri)
    return
  }
  const texUri = (await resolveProjectRoot(activeUri)) ?? activeUri

  const pdfUri = getPdfUri(texUri)
  try {
    await fs.access(pdfUri.fsPath)
    await openPdf(pdfUri)
  } catch {
    // PDF doesn't exist yet — build it now
    await buildPdf(texUri)
  }
}
