/**
 * Multi-file project helpers shared by the host, the visual editor and tests:
 * root detection, `\input`/`\include` discovery, bibliography resources and
 * citation keys. Pure functions over LaTeX text (comments are ignored).
 */
import { maskComments, readBraceArg } from './layout'

export interface IncludeRef {
  /** `\input`, `\include`, `\subfile`, `\import`, `\subimport`, `\includeonly` is ignored. */
  command: string
  /** File as written (without the directory for `\import{dir}{file}`). */
  target: string
  /** Directory argument of `\import`/`\subimport` (relative), if any. */
  dir?: string
  from: number
  to: number
  line: number
}

export interface CiteRef {
  key: string
  command: string
  from: number
  to: number
  line: number
}

function lineAt(text: string, offset: number): number {
  let line = 1
  for (let i = 0; i < offset && i < text.length; i++) if (text.charCodeAt(i) === 10) line += 1
  return line
}

/** `% !TEX root = ../main.tex` (also `!TeX root`), searched in the first 40 lines. */
export function findMagicRoot(text: string): string | undefined {
  const head = text.split('\n', 40).join('\n')
  const m = /^\s*%\s*!\s*tex\s+root\s*=\s*(.+?)\s*$/im.exec(head)
  return m ? m[1].trim() : undefined
}

export function hasDocumentClass(text: string): boolean {
  return /\\documentclass\s*(?:\[[^\]]*\])?\s*\{/.test(maskComments(text))
}

/** Adds `.tex` when the include target has no extension (as LaTeX does). */
export function withTexExtension(target: string): string {
  const base = target.split('/').pop() ?? target
  return base.includes('.') ? target : `${target}.tex`
}

const INCLUDE_RE = /\\(input|include|subfile|import|subimport|subinputfrom|inputfrom)(?![a-zA-Z])\*?/g

export function extractIncludes(text: string): IncludeRef[] {
  const masked = maskComments(text)
  const out: IncludeRef[] = []
  INCLUDE_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = INCLUDE_RE.exec(masked)) !== null) {
    const command = `\\${m[1]}`
    const first = readBraceArg(masked, m.index + m[0].length)
    if (!first) continue
    const twoArgs = /import|inputfrom/.test(m[1])
    if (twoArgs) {
      const second = readBraceArg(masked, first.to)
      if (!second) continue
      out.push({
        command,
        dir: first.text.trim(),
        target: second.text.trim(),
        from: m.index,
        to: second.to,
        line: lineAt(text, m.index),
      })
    } else {
      const target = first.text.trim()
      // `\input` without braces (`\input file`) is rare in modern files; skip it
      if (!target || target.includes('\\')) continue
      out.push({ command, target, from: m.index, to: first.to, line: lineAt(text, m.index) })
    }
  }
  return out
}

/** Relative path of the included file, joined with POSIX separators. */
export function includePath(ref: IncludeRef): string {
  const file = withTexExtension(ref.target)
  if (!ref.dir) return file
  return `${ref.dir.replace(/\/+$/, '')}/${file}`
}

/** `.bib` files named by `\bibliography{a,b}` and `\addbibresource{x.bib}`. */
export function extractBibResources(text: string): string[] {
  const masked = maskComments(text)
  const out: string[] = []
  const bib = /\\bibliography\s*\{([^}]*)\}/g
  let m: RegExpExecArray | null
  while ((m = bib.exec(masked)) !== null) {
    for (const part of m[1].split(',')) {
      const name = part.trim()
      if (name) out.push(name.endsWith('.bib') ? name : `${name}.bib`)
    }
  }
  const res = /\\addbibresource\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}/g
  while ((m = res.exec(masked)) !== null) {
    const name = m[1].trim()
    if (name) out.push(name)
  }
  return out
}

export function usesBiblatex(text: string): boolean {
  return /\\usepackage\s*(?:\[[^\]]*\])?\s*\{[^}]*\bbiblatex\b[^}]*\}/.test(maskComments(text))
}

const CITE_RE = /\\([a-zA-Z]*cite[a-zA-Z]*)\*?((?:\s*\[[^\]]*\]){0,2})\s*\{([^}]*)\}/g

/** Citation keys used in `\cite`, `\citep`, `\parencite`, `\autocite`, `\nocite`, … */
export function extractCiteKeys(text: string): CiteRef[] {
  const masked = maskComments(text)
  const out: CiteRef[] = []
  CITE_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = CITE_RE.exec(masked)) !== null) {
    const command = `\\${m[1]}`
    if (/style|punct|alias|def/.test(m[1])) continue
    const line = lineAt(text, m.index)
    for (const raw of m[3].split(',')) {
      const key = raw.trim()
      if (!key || key === '*') continue
      out.push({ key, command, from: m.index, to: m.index + m[0].length, line })
    }
  }
  return out
}

/** Keys defined in a .bib file. */
export function bibKeys(bibText: string): Set<string> {
  const keys = new Set<string>()
  const re = /@\s*([a-zA-Z]+)\s*[{(]\s*([^,\s]+)\s*,/g
  let m: RegExpExecArray | null
  while ((m = re.exec(bibText)) !== null) {
    const type = m[1].toLowerCase()
    if (type === 'comment' || type === 'string' || type === 'preamble') continue
    keys.add(m[2])
  }
  return keys
}

/** Pulls citation keys out of a Better BibTeX CAYW result such as `\cite{a,b}`. */
export function keysFromCaywResult(result: string): string[] {
  const out: string[] = []
  const re = /\{([^}]*)\}/g
  let m: RegExpExecArray | null
  while ((m = re.exec(result)) !== null) {
    for (const k of m[1].split(',')) {
      const key = k.trim()
      if (key && !out.includes(key)) out.push(key)
    }
  }
  return out
}
