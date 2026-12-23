import { spawn } from 'node:child_process'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import * as vscode from 'vscode'
import { parseTypstBuildErrors, scanTypstSafety } from '../shared/typstIndex'

const TINYMIST_ID = 'myriad-dreamin.tinymist'
const EXTRA_BIN_DIRS = [
  '/opt/homebrew/bin',
  '/usr/local/bin',
  path.join(os.homedir(), '.cargo', 'bin'),
]

let outputChannel: vscode.OutputChannel | undefined
const activeBuilds = new Set<string>()

let getLiveHostedTypstFiles:
  | ((uri: vscode.Uri) => Array<{ name: string; content: string }> | null)
  | null = null

export function setLiveSessionTypstSafetyHook(
  fn: (uri: vscode.Uri) => Array<{ name: string; content: string }> | null
): void {
  getLiveHostedTypstFiles = fn
}

function getOutputChannel(): vscode.OutputChannel {
  if (!outputChannel) {
    outputChannel = vscode.window.createOutputChannel('WriTeX Typst Build')
  }
  return outputChannel
}

function getAugmentedEnv(): NodeJS.ProcessEnv {
  const currentPath = process.env.PATH ?? ''
  const parts = currentPath.split(path.delimiter).filter(Boolean)
  for (const dir of EXTRA_BIN_DIRS) {
    if (!parts.includes(dir)) parts.push(dir)
  }
  return { ...process.env, PATH: parts.join(path.delimiter) }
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
      // try next
    }
  }
  return null
}

export { parseTypstBuildErrors, type TypstBuildError } from '../shared/typstIndex'

function getPdfUri(typUri: vscode.Uri): vscode.Uri {
  const parsed = path.parse(typUri.fsPath)
  return vscode.Uri.file(path.join(parsed.dir, `${parsed.name}.pdf`))
}

async function openPdf(pdfUri: vscode.Uri): Promise<void> {
  await vscode.commands.executeCommand('vscode.open', pdfUri, {
    viewColumn: vscode.ViewColumn.Beside,
    preserveFocus: true,
  })
}

function tinymistInstalled(): boolean {
  return vscode.extensions.getExtension(TINYMIST_ID) !== undefined
}

async function runTypstCompile(
  binPath: string,
  fileName: string,
  cwd: string,
  channel: vscode.OutputChannel
): Promise<{ ok: boolean; code: number | null; output: string }> {
  return new Promise((resolve) => {
    let output = ''
    const args = ['compile', fileName]
    channel.appendLine(`$ ${binPath} ${args.join(' ')}`)
    const proc = spawn(binPath, args, { cwd, env: getAugmentedEnv() })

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
      const msg = `\n[WriTeX] Failed to start typst: ${err.message}`
      output += msg
      channel.appendLine(msg)
      resolve({ ok: false, code: -1, output })
    })
    proc.on('close', (code) => {
      resolve({ ok: code === 0, code, output })
    })
  })
}

export async function buildTypstPdf(typUri: vscode.Uri): Promise<void> {
  await vscode.workspace.saveAll(false)

  const doc = await vscode.workspace.openTextDocument(typUri)
  let rawText = doc.getText()

  // Auto-add @preview/zebra-mark import if review marks exist without it
  if (
    /#(?:add|del|replace|hl|comment)(?=[(\[])/.test(rawText) &&
    !/@preview\/zebra-mark/.test(rawText)
  ) {
    const edit = new vscode.WorkspaceEdit()
    edit.insert(
      typUri,
      new vscode.Position(0, 0),
      '#import "@preview/zebra-mark:0.1.0": *\n#show: zebra-init.with(mode: sys.inputs.at("mode", default: "draft"))\n'
    )
    await vscode.workspace.applyEdit(edit)
    await doc.save()
    rawText = doc.getText()
  }

  // Pre-compile security guard when a live session is active on this file or Folder
  const hostedFiles = getLiveHostedTypstFiles?.(typUri) ?? null
  if (hostedFiles) {
    const toScan = [{ name: path.basename(typUri.fsPath), content: rawText }, ...hostedFiles]
    for (const file of toScan) {
      const issues = scanTypstSafety(file.content).filter((i) => i.severity === 'block')
      if (issues.length > 0) {
        const first = issues[0]
        void vscode.window.showErrorMessage(
          `WriTeX blocked Typst PDF build during Live Session (${file.name} line ${first.line}): ${first.reason}`
        )
        return
      }
    }
  }

  const key = typUri.fsPath
  if (activeBuilds.has(key)) {
    void vscode.window.showInformationMessage('WriTeX: A Typst PDF build is already in progress.')
    return
  }

  const pdfUri = getPdfUri(typUri)
  activeBuilds.add(key)

  try {
    // 1. Prefer local `typst` CLI for deterministic PDF export beside the .typ file
    const typstBin = await resolveExecutable('typst')
    if (typstBin) {
      const fileName = path.basename(typUri.fsPath)
      const cwd = path.dirname(typUri.fsPath)
      const channel = getOutputChannel()
      channel.clear()
      channel.appendLine(`[WriTeX] Compiling ${fileName} with typst...\n`)

      const result = await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: `WriTeX: Building ${path.basename(pdfUri.fsPath)}…`,
          cancellable: false,
        },
        () => runTypstCompile(typstBin, fileName, cwd, channel)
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

      const parsedErrors = parseTypstBuildErrors(result.output)
      const firstErr = parsedErrors[0]
      const summary = firstErr
        ? `${firstErr.line ? `Line ${firstErr.line}: ` : ''}${firstErr.message}`
        : `Typst build failed for ${fileName} (exit ${result.code}).`

      const actions = firstErr?.line ? ['Jump to Line', 'Show Log'] : ['Show Log']
      const choiceBtn = await vscode.window.showErrorMessage(`WriTeX: ${summary}`, ...actions)

      if (choiceBtn === 'Jump to Line' && firstErr?.line) {
        const openDoc = await vscode.workspace.openTextDocument(typUri)
        const editor = await vscode.window.showTextDocument(openDoc)
        const lineIdx = Math.max(0, Math.min(openDoc.lineCount - 1, firstErr.line - 1))
        const pos = new vscode.Position(lineIdx, Math.max(0, (firstErr.column ?? 1) - 1))
        editor.selection = new vscode.Selection(pos, pos)
        editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter)
      } else if (choiceBtn === 'Show Log') {
        channel.show(true)
      }
      return
    }

    // 2. Fallback: if Tinymist is installed, trigger its PDF export command
    if (tinymistInstalled()) {
      const ext = vscode.extensions.getExtension(TINYMIST_ID)
      if (ext && !ext.isActive) await ext.activate()
      await vscode.commands.executeCommand('tinymist.exportCurrentPdf')
      try {
        await fs.access(pdfUri.fsPath)
        await openPdf(pdfUri)
      } catch {
        // Tinymist may export asynchronously
      }
      return
    }

    void vscode.window.showErrorMessage(
      'WriTeX: Neither the `typst` CLI nor the Tinymist extension was found. Install Typst (`brew install typst`) or the Tinymist extension.'
    )
  } finally {
    activeBuilds.delete(key)
  }
}

export async function viewTypstPdf(typUri: vscode.Uri): Promise<void> {
  const pdfUri = getPdfUri(typUri)
  try {
    await fs.access(pdfUri.fsPath)
    await openPdf(pdfUri)
  } catch {
    await buildTypstPdf(typUri)
  }
}
