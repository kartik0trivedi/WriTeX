import { execFile } from 'node:child_process'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { promisify } from 'node:util'
import * as vscode from 'vscode'
import {
  type StyleRulePack,
  analyzeStyOrCls,
  extractUsedPackages,
  mergeRulePacks,
} from '../shared/styleRules'

const execFileAsync = promisify(execFile)
const EXTRA_BIN_DIRS = ['/Library/TeX/texbin', '/opt/homebrew/bin', '/usr/local/bin']

// Cache analyzed .cls/.sty packs by absolute file path + mtime
const analyzedCache = new Map<string, { mtimeMs: number; pack: StyleRulePack }>()
const kpsePathCache = new Map<string, string | null>()

function getAugmentedEnv(): NodeJS.ProcessEnv {
  const parts = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean)
  for (const dir of EXTRA_BIN_DIRS) {
    if (!parts.includes(dir)) parts.push(dir)
  }
  return { ...process.env, PATH: parts.join(path.delimiter) }
}

async function resolveTexFile(fileName: string, docDir: string): Promise<string | null> {
  // 1. Check right next to the user's .tex document first (local journal/thesis .cls/.sty)
  const localCandidate = path.join(docDir, fileName)
  try {
    await fs.access(localCandidate)
    return localCandidate
  } catch {
    // Fall through to kpsewhich
  }

  if (kpsePathCache.has(fileName)) {
    return kpsePathCache.get(fileName) ?? null
  }

  try {
    const { stdout } = await execFileAsync('kpsewhich', [fileName], {
      env: getAugmentedEnv(),
      timeout: 3000,
    })
    const resolved = stdout.trim().split(/\r?\n/)[0]?.trim() || null
    kpsePathCache.set(fileName, resolved)
    return resolved
  } catch {
    kpsePathCache.set(fileName, null)
    return null
  }
}

async function loadAnalyzedPack(filePath: string, name: string): Promise<StyleRulePack | null> {
  try {
    const stat = await fs.stat(filePath)
    const cached = analyzedCache.get(filePath)
    if (cached && cached.mtimeMs === stat.mtimeMs) {
      return cached.pack
    }
    const content = await fs.readFile(filePath, 'utf8')
    const pack = analyzeStyOrCls(content, name)
    analyzedCache.set(filePath, { mtimeMs: stat.mtimeMs, pack })
    return pack
  } catch {
    return null
  }
}

/** One source of LaTeX → visual grammar rules, as listed in the WriTeX sidebar. */
export interface GrammarSourceInfo {
  id: string
  kind: 'builtin' | 'packages' | 'user'
  name: string
  ruleCount: number
  enabled: boolean
  /** Extra text shown next to the name (package names, "always on"). */
  detail?: string
  /** Absolute path of a user rule file. */
  path?: string
}

export const BUILTIN_SOURCE_ID = 'builtin'
export const PACKAGES_SOURCE_ID = 'packages'

let disabledSources = new Set<string>()

/** Sources the user switched off in the sidebar (persisted by the sidebar provider). */
export function setDisabledGrammarSources(ids: Iterable<string>): void {
  disabledSources = new Set(ids)
}

export function getDisabledGrammarSources(): Set<string> {
  return new Set(disabledSources)
}

function ruleCount(pack: StyleRulePack): number {
  return Object.keys(pack.commands).length + Object.keys(pack.environments).length
}

/**
 * Loads optional user `.json` grammar rule files from `.writex/*.json` in the workspace.
 */
async function loadWorkspaceRuleOverrides(
  docDir: string
): Promise<Array<{ pack: StyleRulePack; path: string }>> {
  const packs: Array<{ pack: StyleRulePack; path: string }> = []
  const files = await vscode.workspace.findFiles('**/.writex/*.json', '**/node_modules/**', 50)
  // Also look next to the document (covers files opened outside a workspace folder)
  try {
    const localDir = path.join(docDir, '.writex')
    for (const name of await fs.readdir(localDir)) {
      if (!name.endsWith('.json')) continue
      const full = path.join(localDir, name)
      if (!files.some((f) => f.fsPath === full)) files.push(vscode.Uri.file(full))
    }
  } catch {
    // No local .writex folder
  }
  const decoder = new TextDecoder('utf-8')

  for (const uri of files) {
    try {
      const bytes = await vscode.workspace.fs.readFile(uri)
      const parsed = JSON.parse(decoder.decode(bytes)) as Partial<StyleRulePack>
      if (parsed && (parsed.commands || parsed.environments)) {
        packs.push({
          path: uri.fsPath,
          pack: {
            name: parsed.name ?? path.basename(uri.fsPath, '.json'),
            dialect: parsed.dialect ?? 'latex',
            commands: parsed.commands ?? {},
            environments: parsed.environments ?? {},
          },
        })
      }
    } catch {
      // Ignore malformed JSON files
    }
  }

  packs.sort((a, b) => a.path.localeCompare(b.path))
  return packs
}

/**
 * Inspects the active document's `\documentclass` and `\usepackage` declarations,
 * resolves installed `.cls`/`.sty` files via `kpsewhich` (or local folder),
 * analyzes their macros/environments, and merges any `.writex/*.json` rule files.
 * Sources switched off in the sidebar are skipped.
 */
export async function collectGrammarForDocument(
  document: vscode.TextDocument
): Promise<{ pack: StyleRulePack; sources: GrammarSourceInfo[] }> {
  const isTypst = document.uri.fsPath.toLowerCase().endsWith('.typ')
  const docText = document.getText()
  const docDir = path.dirname(document.uri.fsPath)

  const packagePacks: StyleRulePack[] = []
  if (!isTypst) {
    const { documentClass, packages } = extractUsedPackages(docText)
    const targets: Array<{ name: string; file: string }> = []
    if (documentClass) {
      targets.push({ name: documentClass, file: `${documentClass}.cls` })
    }
    for (const pkg of packages) {
      targets.push({ name: pkg, file: `${pkg}.sty` })
    }

    await Promise.all(
      targets.map(async (target) => {
        const resolved = await resolveTexFile(target.file, docDir)
        if (!resolved) return
        const pack = await loadAnalyzedPack(resolved, target.name)
        if (pack) packagePacks.push(pack)
      })
    )
    packagePacks.sort((a, b) => a.name.localeCompare(b.name))
  }

  const allUserPacks = await loadWorkspaceRuleOverrides(docDir)
  const userPacks = allUserPacks.filter(({ pack }) =>
    isTypst ? pack.dialect === 'typst' : pack.dialect !== 'typst'
  )

  const packagesEnabled = !disabledSources.has(PACKAGES_SOURCE_ID)
  const contributing = packagePacks.filter((p) => ruleCount(p) > 0)
  const sources: GrammarSourceInfo[] = [
    {
      id: BUILTIN_SOURCE_ID,
      kind: 'builtin',
      name: isTypst ? 'Built-in (Typst)' : 'Built-in',
      ruleCount: 0,
      enabled: true,
      detail: 'always on',
    },
  ]
  if (!isTypst) {
    sources.push({
      id: PACKAGES_SOURCE_ID,
      kind: 'packages',
      name: 'From packages',
      ruleCount: contributing.reduce((n, p) => n + ruleCount(p), 0),
      enabled: packagesEnabled,
      detail: contributing.map((p) => p.name).join(', ') || 'none found',
    })
  }

  const active: StyleRulePack[] = packagesEnabled ? [...packagePacks] : []
  for (const { pack, path: filePath } of userPacks) {
    const id = `user:${filePath}`
    const enabled = !disabledSources.has(id)
    const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(filePath))
    sources.push({
      id,
      kind: 'user',
      name: folder ? path.relative(folder.uri.fsPath, filePath).split(path.sep).join('/') : path.basename(filePath),
      ruleCount: ruleCount(pack),
      enabled,
      path: filePath,
    })
    if (enabled) active.push(pack)
  }

  return { pack: mergeRulePacks(active), sources }
}

export async function collectStyleRulesForDocument(
  document: vscode.TextDocument
): Promise<StyleRulePack> {
  return (await collectGrammarForDocument(document)).pack
}
