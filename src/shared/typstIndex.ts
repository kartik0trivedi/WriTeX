import type { LatexSafetyIssue } from './latexSafety'
import type { LabelEntry } from './messages'

/**
 * Extracts `<label>` declarations from Typst source text, skipping line comments.
 */
export function extractTypstLabels(content: string, fileLabel: string): LabelEntry[] {
  const labels: LabelEntry[] = []
  const lines = content.split(/\r?\n/)
  let lastContext: string | undefined
  let inFence = false

  const headingRe = /^\s*={1,6}\s+(.+?)(?:\s*<[A-Za-z0-9_.:-]+>)?\s*$/
  const labelRe = /<([A-Za-z_][A-Za-z0-9_.:-]*)>/g

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]
    if (/^\s*```/.test(raw)) {
      inFence = !inFence
      continue
    }
    if (inFence) continue

    const line = raw.replace(/\/\/.*$/, '')
    const hMatch = headingRe.exec(line)
    if (hMatch) lastContext = hMatch[1].trim()

    labelRe.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = labelRe.exec(line)) !== null) {
      const key = m[1].trim()
      if (!key) continue
      labels.push({
        key,
        file: fileLabel,
        line: i + 1,
        context: lastContext,
      })
    }
  }
  return labels
}

/**
 * Extracts `#include "..."` target paths from Typst source.
 */
export function extractTypstIncludes(content: string): string[] {
  const out: string[] = []
  const re = /#include\s+"([^"\n]+)"/g
  let m: RegExpExecArray | null
  while ((m = re.exec(content)) !== null) {
    out.push(m[1].trim())
  }
  return out
}

/** Blanks out comments, raw text and strings, keeping every offset. */
function maskTypstNonProse(text: string): string {
  return text.replace(
    /```[\s\S]*?```|`[^`\n]*`|"(?:\\.|[^"\\\n])*"|\/\*[\s\S]*?\*\/|(?<!:)\/\/[^\n]*/g,
    (m) => m.replace(/[^\n]/g, ' ')
  )
}

/** `.bib` / `.yml` files named by `#bibliography("a.bib")` or `#bibliography(("a.bib", "b.yml"))`. */
export function extractTypstBibResources(text: string): string[] {
  const masked = maskTypstNonProse(text)
  const out: string[] = []
  const re = /#bibliography\s*\(/g
  let m: RegExpExecArray | null
  while ((m = re.exec(masked)) !== null) {
    const args = /^\s*(?:\(([^)]*)\)|("[^"\n]*"))/.exec(text.slice(m.index + m[0].length))
    if (!args) continue
    for (const name of (args[1] ?? args[2]).matchAll(/"([^"\n]+)"/g)) out.push(name[1])
  }
  return out
}

/** Citations written as `@key` or `#cite(<key>)`. References to labels in the same text are left out. */
export function extractTypstCiteKeys(text: string): Array<{ key: string; from: number; line: number }> {
  const masked = maskTypstNonProse(text)
  const labels = new Set(extractTypstLabels(masked.replace(/#cite\s*\(\s*<[^>]*>/g, ''), '').map((l) => l.key))
  const out: Array<{ key: string; from: number; line: number }> = []
  const re = /(?<![\w.\\])@([A-Za-z_][\w:.-]*)|#cite\s*\(\s*<([^>\s]+)>/g
  let m: RegExpExecArray | null
  while ((m = re.exec(masked)) !== null) {
    const key = m[2] ?? m[1].replace(/[.:-]+$/, '')
    // `@fig:plot` style names are labels, possibly defined in another file
    if (labels.has(key) || (!m[2] && key.includes(':'))) continue
    out.push({ key, from: m.index, line: masked.slice(0, m.index).split('\n').length })
  }
  return out
}

const TYPST_FILE_READ_RE =
  /#?(?:read|image|include|import|csv|json|yaml|toml|xml|cbor|bibliography)\s*\(\s*"([^"\n]+)"/g

/**
 * Pre-compile security scanner for Typst documents during Live Sessions.
 * Typst has no shell escape by default, so the primary risk is reading files
 * outside the shared folder via path traversal (`..`) or absolute paths.
 */
export function scanTypstSafety(content: string): LatexSafetyIssue[] {
  const issues: LatexSafetyIssue[] = []
  const lines = content.split(/\r?\n/)
  let inFence = false

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]
    if (/^\s*```/.test(raw)) {
      inFence = !inFence
      continue
    }
    if (inFence) continue
    const line = raw.replace(/\/\/.*$/, '')

    TYPST_FILE_READ_RE.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = TYPST_FILE_READ_RE.exec(line)) !== null) {
      const target = m[1].trim()
      if (target.startsWith('@')) continue // Typst Universe package import (e.g. @preview/...)
      if (target.includes('..') || target.startsWith('/') || /^[A-Za-z]:[\\/]/.test(target)) {
        issues.push({
          line: i + 1,
          snippet: m[0],
          reason: `Path outside project folder ("${target}") is blocked during live sessions`,
          severity: 'block',
        })
      }
    }
  }
  return issues
}

export interface TypstBuildError {
  message: string
  file?: string
  line?: number
  column?: number
}

/**
 * Parses `typst compile` stderr output:
 *   error: unknown variable: foo
 *     ┌─ main.typ:12:5
 */
export function parseTypstBuildErrors(output: string): TypstBuildError[] {
  const errors: TypstBuildError[] = []
  const lines = output.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const errMatch = /^error:\s*(.+)$/.exec(lines[i].trim())
    if (!errMatch) continue
    const entry: TypstBuildError = { message: errMatch[1].trim() }
    for (let j = i + 1; j < Math.min(lines.length, i + 4); j++) {
      const locMatch = /┌─\s*([^:\n]+):(\d+):(\d+)/.exec(lines[j])
      if (locMatch) {
        entry.file = locMatch[1].trim()
        entry.line = Number.parseInt(locMatch[2], 10)
        entry.column = Number.parseInt(locMatch[3], 10)
        break
      }
    }
    errors.push(entry)
  }
  return errors
}

export interface TypstPreambleSpan {
  from: number
  to: number
  bodyStart: number
  importCount: number
  ruleCount: number
}

/**
 * Finds a leading Typst preamble block consisting of `#import`, `#set`, `#show`, `#let`
 * statements (including multi-line parenthesized/braced rules) and comments/blank lines
 * at the top of a `.typ` file.
 */
export function findTypstPreamble(text: string): TypstPreambleSpan | null {
  const lines = text.split('\n')
  let offset = 0
  let parenDepth = 0
  let braceDepth = 0
  let bracketDepth = 0
  let inDirective = false
  let importCount = 0
  let ruleCount = 0
  let lastDirectiveEnd = -1
  let bodyStart = 0

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const lineStart = offset
    const lineEnd = offset + line.length
    offset = lineEnd + 1 // +1 for '\n'

    const trimmed = line.trim()

    if (!inDirective) {
      if (trimmed === '' || trimmed.startsWith('//')) {
        bodyStart = Math.min(text.length, offset)
        continue
      }
      const dirMatch = /^#(import|set|show|let)\b/.exec(trimmed)
      if (!dirMatch) {
        bodyStart = lineStart
        break
      }
      inDirective = true
      if (dirMatch[1] === 'import') importCount += 1
      else ruleCount += 1
    }

    // Track balanced delimiters across multi-line #set/#show/#let blocks
    let inString = false
    for (let j = 0; j < line.length; j++) {
      const ch = line[j]
      if (ch === '\\' && inString) {
        j += 1
        continue
      }
      if (ch === '"') {
        inString = !inString
        continue
      }
      if (inString) continue
      if (ch === '/' && line[j + 1] === '/') break
      if (ch === '(') parenDepth += 1
      else if (ch === ')') parenDepth = Math.max(0, parenDepth - 1)
      else if (ch === '{') braceDepth += 1
      else if (ch === '}') braceDepth = Math.max(0, braceDepth - 1)
      else if (ch === '[') bracketDepth += 1
      else if (ch === ']') bracketDepth = Math.max(0, bracketDepth - 1)
    }

    lastDirectiveEnd = lineEnd
    if (parenDepth === 0 && braceDepth === 0 && bracketDepth === 0) {
      inDirective = false
      bodyStart = Math.min(text.length, offset)
    }
  }

  if (lastDirectiveEnd < 0 || importCount + ruleCount === 0) return null

  // Skip leading blank lines between preamble and first body line
  while (bodyStart < text.length && (text[bodyStart] === '\n' || text[bodyStart] === '\r')) {
    bodyStart += 1
  }

  return {
    from: 0,
    to: lastDirectiveEnd,
    bodyStart,
    importCount,
    ruleCount,
  }
}
