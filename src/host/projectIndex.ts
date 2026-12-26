import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import * as vscode from 'vscode'
import { scanLayout } from '../shared/layout'
import {
  bibKeys,
  extractBibResources,
  extractCiteKeys,
  extractIncludes,
  findMagicRoot,
  hasDocumentClass,
  includePath,
  usesBiblatex,
} from '../shared/project'
import { extractTypstBibResources, extractTypstCiteKeys } from '../shared/typstIndex'
import type { SidebarProject, SidebarProjectNode } from '../shared/sidebarMessages'

const MAX_DEPTH = 8
const ROOT_CACHE_MS = 15_000
const rootCache = new Map<string, { root: string; at: number }>()

/** Reads a file, preferring the unsaved contents of an open editor. */
export async function readText(filePath: string): Promise<string | null> {
  const open = vscode.workspace.textDocuments.find((d) => d.uri.fsPath === filePath)
  if (open) return open.getText()
  try {
    return await fs.readFile(filePath, 'utf8')
  } catch {
    return null
  }
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath)
    return true
  } catch {
    return false
  }
}

/**
 * Resolves where LaTeX would look for an included file: relative to the root's
 * folder for `\input`/`\include`/`\import`, relative to the including file for
 * `\subfile`/`\subimport`, falling back to the other location.
 */
export async function resolveIncludeTarget(
  command: string,
  rel: string,
  rootDir: string,
  currentDir: string
): Promise<{ path: string; exists: boolean }> {
  const relativeToCurrent = /sub/.test(command)
  const first = path.resolve(relativeToCurrent ? currentDir : rootDir, rel)
  if (await exists(first)) return { path: first, exists: true }
  const second = path.resolve(relativeToCurrent ? rootDir : currentDir, rel)
  if (second !== first && (await exists(second))) return { path: second, exists: true }
  return { path: first, exists: false }
}

async function includedFiles(filePath: string, rootDir: string, seen: Set<string>, depth: number): Promise<string[]> {
  if (depth > MAX_DEPTH || seen.has(filePath)) return []
  seen.add(filePath)
  const text = await readText(filePath)
  if (text === null) return []
  const out: string[] = []
  for (const ref of extractIncludes(text)) {
    const target = await resolveIncludeTarget(ref.command, includePath(ref), rootDir, path.dirname(filePath))
    if (!target.exists) continue
    out.push(target.path, ...(await includedFiles(target.path, rootDir, seen, depth + 1)))
  }
  return out
}

/**
 * Finds the main file of the project a .tex file belongs to: a `% !TEX root`
 * comment, the file itself when it has `\documentclass`, or a workspace file
 * with `\documentclass` that includes it (directly or indirectly).
 */
export async function resolveProjectRoot(uri: vscode.Uri | undefined): Promise<vscode.Uri | undefined> {
  if (!uri) return undefined
  const filePath = uri.fsPath
  const cached = rootCache.get(filePath)
  if (cached && Date.now() - cached.at < ROOT_CACHE_MS) return vscode.Uri.file(cached.root)

  const remember = (root: string) => {
    rootCache.set(filePath, { root, at: Date.now() })
    return vscode.Uri.file(root)
  }

  const text = await readText(filePath)
  if (text === null) return uri

  const magic = findMagicRoot(text)
  if (magic) {
    const candidate = path.resolve(path.dirname(filePath), magic)
    if (await exists(candidate)) return remember(candidate)
  }
  if (hasDocumentClass(text)) return remember(filePath)

  const candidates = await vscode.workspace.findFiles('**/*.tex', '**/node_modules/**', 300)
  for (const candidate of candidates) {
    if (candidate.fsPath === filePath) continue
    const candidateText = await readText(candidate.fsPath)
    if (!candidateText || !hasDocumentClass(candidateText)) continue
    const files = await includedFiles(candidate.fsPath, path.dirname(candidate.fsPath), new Set(), 0)
    if (files.includes(filePath)) return remember(candidate.fsPath)
  }
  return remember(filePath)
}

export function forgetProjectRoots(): void {
  rootCache.clear()
}

export interface ProjectData {
  root: string
  biblatex: boolean
  /** All .tex files in include order (root first). */
  texFiles: string[]
  /** Bibliography files named in the project, with existence. */
  bibFiles: Array<{ path: string; exists: boolean }>
  sidebar: SidebarProject
}

/** Builds the project tree, bibliography list and citation check for the sidebar. */
export async function collectProject(currentPath: string, rootUri: vscode.Uri): Promise<ProjectData> {
  const root = rootUri.fsPath
  const rootDir = path.dirname(root)
  const typst = root.toLowerCase().endsWith('.typ')
  const texFiles: string[] = []
  const seen = new Set<string>()
  let biblatex = false
  const bibNames: string[] = []
  const cites: Array<{ key: string; file: string; line: number; from: number }> = []

  const label = (p: string) => path.relative(rootDir, p).split(path.sep).join('/') || path.basename(p)

  const visit = async (filePath: string, depth: number, viaCommand: string): Promise<SidebarProjectNode> => {
    const node: SidebarProjectNode = {
      path: filePath,
      label: label(filePath),
      exists: true,
      current: filePath === currentPath,
      command: viaCommand,
      sections: [],
      children: [],
    }
    if (seen.has(filePath) || depth > MAX_DEPTH) return node
    seen.add(filePath)
    const text = await readText(filePath)
    if (text === null) {
      node.exists = false
      return node
    }
    texFiles.push(filePath)
    if (usesBiblatex(text)) biblatex = true
    bibNames.push(...(typst ? extractTypstBibResources(text) : extractBibResources(text)))
    for (const c of typst ? extractTypstCiteKeys(text) : extractCiteKeys(text)) cites.push({ key: c.key, file: filePath, line: c.line, from: c.from })

    const scan = scanLayout(text)
    node.sections = scan.sections.map((s) => ({ title: s.title, level: s.level, from: s.from, line: s.line }))

    for (const ref of extractIncludes(text)) {
      const target = await resolveIncludeTarget(ref.command, includePath(ref), rootDir, path.dirname(filePath))
      const child = target.exists
        ? await visit(target.path, depth + 1, ref.command)
        : {
            path: target.path,
            label: label(target.path),
            exists: false,
            current: false,
            command: ref.command,
            sections: [],
            children: [],
          }
      child.includedAt = { from: ref.from, line: ref.line }
      node.children.push(child)
    }
    return node
  }

  const tree = await visit(root, 0, '')

  const bibFiles: Array<{ path: string; exists: boolean }> = []
  const knownKeys = new Set<string>()
  for (const name of Array.from(new Set(bibNames))) {
    const bibPath = path.resolve(rootDir, name)
    const text = await readText(bibPath)
    bibFiles.push({ path: bibPath, exists: text !== null })
    if (text) for (const k of bibKeys(text)) knownKeys.add(k)
  }

  const uniqueKeys = new Set(cites.map((c) => c.key))
  const unresolved: SidebarProject['citations']['unresolved'] = []
  const reported = new Set<string>()
  // A Typst chapter often has its bibliography in another file, and .yml bibliographies are not read,
  // so in those cases nothing can be reported as missing
  const checkable = typst && !(bibFiles.length > 0 && bibFiles.every((b) => b.path.endsWith('.bib'))) ? [] : cites
  for (const c of checkable) {
    if (knownKeys.has(c.key) || reported.has(c.key)) continue
    reported.add(c.key)
    unresolved.push({ key: c.key, file: c.file, fileLabel: label(c.file), line: c.line, from: c.from })
  }

  return {
    root,
    biblatex,
    texFiles,
    bibFiles,
    sidebar: {
      rootPath: root,
      rootLabel: path.basename(root),
      isMultiFile: texFiles.length > 1 || root !== currentPath,
      tree,
      bibFiles: bibFiles.map((b) => ({ path: b.path, label: label(b.path), exists: b.exists })),
      citations: { cited: uniqueKeys.size, unresolved },
    },
  }
}
