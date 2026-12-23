import { execFile } from 'node:child_process'
import * as path from 'node:path'
import { promisify } from 'node:util'
import type * as vscode from 'vscode'
import { normalizeToLf } from '../shared/textDiff'

const execFileAsync = promisify(execFile)

export interface GitRefOption {
  ref: string
  label: string
}

async function runGit(args: string[], cwd: string): Promise<string> {
  const { stdout } = await execFileAsync('git', args, {
    cwd,
    maxBuffer: 8 * 1024 * 1024,
    timeout: 5000,
  })
  return stdout
}

/** Lists available Git refs (`HEAD`, branches, recent commits) for the repo containing `docUri`. */
export async function listGitRefs(
  docUri: vscode.Uri
): Promise<{ inRepo: boolean; refs: GitRefOption[] }> {
  const cwd = path.dirname(docUri.fsPath)
  try {
    await runGit(['rev-parse', '--is-inside-work-tree'], cwd)
  } catch {
    return { inRepo: false, refs: [] }
  }

  const refs: GitRefOption[] = [{ ref: 'HEAD', label: 'HEAD (last commit)' }]
  const seen = new Set<string>(['HEAD'])

  try {
    const branchOut = await runGit(['branch', '--format=%(refname:short)'], cwd)
    for (const line of branchOut.split(/\r?\n/)) {
      const name = line.trim()
      if (name && !seen.has(name)) {
        seen.add(name)
        refs.push({ ref: name, label: `branch · ${name}` })
      }
    }
  } catch {
    // ignore branch listing errors
  }

  try {
    const logOut = await runGit(['log', '-n', '6', '--pretty=format:%h%x09%s'], cwd)
    for (const line of logOut.split(/\r?\n/)) {
      const tab = line.indexOf('\t')
      if (tab <= 0) continue
      const hash = line.slice(0, tab).trim()
      const subject = line.slice(tab + 1).trim()
      if (hash && !seen.has(hash)) {
        seen.add(hash)
        const shortSubj = subject.length > 36 ? `${subject.slice(0, 35)}…` : subject
        refs.push({ ref: hash, label: `${hash} · ${shortSubj}` })
      }
    }
  } catch {
    // ignore log errors (e.g. unborn repo)
  }

  return { inRepo: true, refs }
}

/** Reads `docUri`'s content at the specified Git `ref` (LF-normalized). */
export async function readGitFileAtRef(
  docUri: vscode.Uri,
  ref: string
): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  if (!ref || /[\s~^:?*[\]\\]/.test(ref) && ref !== 'HEAD') {
    // Allow standard branch names, commit hashes, HEAD~N
    if (!/^[A-Za-z0-9._/@~^-]+$/.test(ref)) {
      return { ok: false, error: 'Invalid Git ref.' }
    }
  }

  const cwd = path.dirname(docUri.fsPath)
  try {
    const root = (await runGit(['rev-parse', '--show-toplevel'], cwd)).trim()
    const relPath = path.relative(root, docUri.fsPath).split(path.sep).join('/')
    const raw = await runGit(['show', `${ref}:${relPath}`], root)
    return { ok: true, text: normalizeToLf(raw) }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    if (/exists on disk, but not in|does not exist in/i.test(msg)) {
      return { ok: true, text: '' }
    }
    return { ok: false, error: 'File not found in Git ref.' }
  }
}
