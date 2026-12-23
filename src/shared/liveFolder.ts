import * as fs from 'node:fs/promises'
import * as path from 'node:path'

/** Text files synced via Yjs CRDT in Folder Live Sharing. */
export const EDITABLE_LIVE_EXTS = new Set(['.tex', '.typ', '.bib', '.sty', '.cls', '.bst'])

/** Read-only figure/document assets served via token-gated HTTP in Folder Live Sharing. */
export const ASSET_LIVE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.svg', '.pdf'])

export const MAX_LIVE_FOLDER_FILES = 60
export const MAX_LIVE_FOLDER_BYTES = 2 * 1024 * 1024

export interface LiveFolderFile {
  /** Forward-slash relative path inside the shared folder (e.g. `sections/intro.tex`). */
  path: string
  /** LF-normalized UTF-8 text content. */
  content: string
}

export interface LiveFolderScanResult {
  editableFiles: LiveFolderFile[]
  assetPaths: string[]
  skippedCount: number
}

/**
 * Validates a POSIX-style relative path inside a shared live folder.
 * Rejects absolute paths, backslashes, null bytes, `..` traversal, and dotfiles/dotdirs.
 */
export function isSafeLiveRelPath(relPath: string): boolean {
  if (!relPath || relPath.includes('\0') || relPath.includes('\\')) return false
  if (relPath.startsWith('/') || relPath.endsWith('/')) return false
  const parts = relPath.split('/')
  for (const part of parts) {
    if (!part || part === '.' || part === '..' || part.startsWith('.')) {
      return false
    }
  }
  return true
}

/** Normalizes any OS relative path to POSIX forward slashes. */
export function toPosixRelPath(relPath: string): string {
  return relPath.split(path.sep).join('/')
}

/**
 * Maps a shared relative path to its `Y.Text` key inside the session `Y.Doc`.
 * The primary entry file always uses `'document'` for compatibility with single-file sessions.
 */
export function ytextKeyForLiveFile(relPath: string, entryFile: string): string {
  return relPath === entryFile ? 'document' : `file:${relPath}`
}

/**
 * Recursively scans a designated Folder for editable LaTeX/BibTeX files and read-only
 * figure assets, rejecting dotfiles, symlinks escaping the folder, and oversized sets.
 */
export async function scanLiveFolder(
  rootDir: string,
  entryFile: string,
  opts?: { maxFiles?: number; maxBytes?: number }
): Promise<LiveFolderScanResult> {
  const maxFiles = opts?.maxFiles ?? MAX_LIVE_FOLDER_FILES
  const maxBytes = opts?.maxBytes ?? MAX_LIVE_FOLDER_BYTES
  const realRoot = await fs.realpath(rootDir)

  const editableFiles: LiveFolderFile[] = []
  const assetPaths: string[] = []
  let totalBytes = 0
  let skippedCount = 0

  async function walk(currentDir: string, relPrefix: string): Promise<void> {
    let entries
    try {
      entries = await fs.readdir(currentDir, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))

    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue
      const fullPath = path.join(currentDir, entry.name)
      const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name
      if (!isSafeLiveRelPath(relPath)) continue

      let realTarget: string
      try {
        realTarget = await fs.realpath(fullPath)
      } catch {
        continue
      }
      if (realTarget !== realRoot && !realTarget.startsWith(realRoot + path.sep)) {
        // Symlink escapes the shared folder — skip silently
        skippedCount += 1
        continue
      }

      if (entry.isDirectory()) {
        await walk(fullPath, relPath)
        continue
      }
      if (!entry.isFile() && !entry.isSymbolicLink()) continue

      let stat
      try {
        stat = await fs.stat(realTarget)
      } catch {
        continue
      }
      if (!stat.isFile()) continue

      const ext = path.extname(entry.name).toLowerCase()
      if (EDITABLE_LIVE_EXTS.has(ext)) {
        if (editableFiles.length >= maxFiles || totalBytes + stat.size > maxBytes) {
          skippedCount += 1
          continue
        }
        try {
          const raw = await fs.readFile(realTarget, 'utf8')
          const content = raw.replace(/\r\n/g, '\n')
          editableFiles.push({ path: relPath, content })
          totalBytes += Buffer.byteLength(content, 'utf8')
        } catch {
          skippedCount += 1
        }
      } else if (ASSET_LIVE_EXTS.has(ext)) {
        assetPaths.push(relPath)
      }
    }
  }

  await walk(realRoot, '')

  editableFiles.sort((a, b) => {
    if (a.path === entryFile) return -1
    if (b.path === entryFile) return 1
    return a.path.localeCompare(b.path)
  })
  assetPaths.sort()

  return { editableFiles, assetPaths, skippedCount }
}

/**
 * Resolves a requested read-only asset path inside `rootDir`, enforcing extension allowlist
 * and realpath containment (returns `null` if invalid or outside `rootDir`).
 */
export async function resolveSafeAssetPath(
  rootDir: string,
  relPath: string
): Promise<string | null> {
  if (!isSafeLiveRelPath(relPath)) return null
  const ext = path.extname(relPath).toLowerCase()
  if (!ASSET_LIVE_EXTS.has(ext)) return null

  try {
    const realRoot = await fs.realpath(rootDir)
    const candidate = path.resolve(realRoot, relPath)
    const realTarget = await fs.realpath(candidate)
    if (!realTarget.startsWith(realRoot + path.sep)) return null
    const stat = await fs.stat(realTarget)
    if (!stat.isFile()) return null
    return realTarget
  } catch {
    return null
  }
}
