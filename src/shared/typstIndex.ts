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
