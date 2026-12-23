export interface SynctexViewLocation {
  page: number
  x: number
  y: number
}

export interface SynctexEditLocation {
  file: string
  line: number
  column: number
}

/**
 * Parses `synctex view -i line:col:file -o pdf` stdout.
 * Example block:
 *   Output:main.pdf
 *   Page:3
 *   x:72.000000
 *   y:410.250000
 */
export function parseSynctexViewOutput(stdout: string): SynctexViewLocation | null {
  const pageMatch = /^Page:(\d+)\s*$/m.exec(stdout)
  if (!pageMatch) return null
  const xMatch = /^x:([-\d.]+)\s*$/m.exec(stdout)
  const yMatch = /^y:([-\d.]+)\s*$/m.exec(stdout)
  return {
    page: Number.parseInt(pageMatch[1], 10),
    x: xMatch ? Number.parseFloat(xMatch[1]) : 0,
    y: yMatch ? Number.parseFloat(yMatch[1]) : 0,
  }
}

/**
 * Parses `synctex edit -o page:x:y:pdf` stdout.
 * Example block:
 *   Input:/path/to/main.tex
 *   Line:42
 *   Column:5
 */
export function parseSynctexEditOutput(stdout: string): SynctexEditLocation | null {
  const inputMatch = /^Input:(.+)$/m.exec(stdout)
  const lineMatch = /^Line:(\d+)\s*$/m.exec(stdout)
  if (!inputMatch || !lineMatch) return null
  const colMatch = /^Column:(-?\d+)\s*$/m.exec(stdout)
  return {
    file: inputMatch[1].trim(),
    line: Math.max(1, Number.parseInt(lineMatch[1], 10)),
    column: colMatch ? Math.max(1, Number.parseInt(colMatch[1], 10)) : 1,
  }
}

/** Converts a 0-based LF offset in `text` to 1-based `{ line, col }`. */
export function lineColFromOffset(text: string, offset: number): { line: number; col: number } {
  const clamped = Math.max(0, Math.min(text.length, offset))
  let line = 1
  let lineStart = 0
  for (let i = 0; i < clamped; i++) {
    if (text.charCodeAt(i) === 10) {
      line += 1
      lineStart = i + 1
    }
  }
  return { line, col: clamped - lineStart + 1 }
}

/** Converts a 1-based `{ line, col }` to a 0-based LF offset in `text`. */
export function offsetFromLineCol(text: string, line: number, col = 1): number {
  const targetLine = Math.max(1, line)
  let currentLine = 1
  let pos = 0
  while (currentLine < targetLine && pos < text.length) {
    const nl = text.indexOf('\n', pos)
    if (nl < 0) return text.length
    pos = nl + 1
    currentLine += 1
  }
  const lineEnd = text.indexOf('\n', pos)
  const maxPos = lineEnd < 0 ? text.length : lineEnd
  return Math.min(maxPos, pos + Math.max(0, col - 1))
}
