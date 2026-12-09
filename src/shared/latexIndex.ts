import type { BibEntry, LabelEntry } from './messages'

const IGNORED_BIB_TYPES = new Set(['comment', 'preamble', 'string'])

function cleanBibValue(raw: string): string {
  return raw.replace(/[{}]/g, '').replace(/\s+/g, ' ').trim()
}

function readFieldValue(body: string, start: number): { value: string; nextIndex: number } {
  let i = start
  while (i < body.length && /\s/.test(body[i])) i += 1
  if (i >= body.length) return { value: '', nextIndex: i }

  const opener = body[i]
  if (opener === '{') {
    let depth = 0
    const contentStart = i + 1
    while (i < body.length) {
      if (body[i] === '\\') {
        i += 2
        continue
      }
      if (body[i] === '{') depth += 1
      else if (body[i] === '}') {
        depth -= 1
        if (depth === 0) {
          return { value: cleanBibValue(body.slice(contentStart, i)), nextIndex: i + 1 }
        }
      }
      i += 1
    }
    return { value: cleanBibValue(body.slice(contentStart)), nextIndex: body.length }
  }

  if (opener === '"') {
    const contentStart = i + 1
    i += 1
    while (i < body.length) {
      if (body[i] === '\\') {
        i += 2
        continue
      }
      if (body[i] === '"') {
        return { value: cleanBibValue(body.slice(contentStart, i)), nextIndex: i + 1 }
      }
      i += 1
    }
    return { value: cleanBibValue(body.slice(contentStart)), nextIndex: body.length }
  }

  const contentStart = i
  while (i < body.length && body[i] !== ',' && body[i] !== '}' && body[i] !== '\n') {
    i += 1
  }
  return { value: cleanBibValue(body.slice(contentStart, i)), nextIndex: i }
}

/**
 * Parses BibTeX entries from a `.bib` file into structured `BibEntry` records.
 */
export function parseBibtex(content: string, fileLabel: string): BibEntry[] {
  const entries: BibEntry[] = []
  const headerRe = /@([a-zA-Z]+)\s*([{(])\s*([^,\s}]+)\s*,/g
  let match: RegExpExecArray | null

  while ((match = headerRe.exec(content)) !== null) {
    const entryType = match[1].toLowerCase()
    if (IGNORED_BIB_TYPES.has(entryType)) continue

    const openChar = match[2]
    const closeChar = openChar === '(' ? ')' : '}'
    const key = match[3].trim()
    if (!key) continue

    let depth = 1
    let idx = headerRe.lastIndex
    const bodyStart = idx

    while (idx < content.length && depth > 0) {
      const ch = content[idx]
      if (ch === '\\') {
        idx += 2
        continue
      }
      if (ch === '{' || (openChar === '(' && ch === '(')) depth += 1
      else if (ch === closeChar) depth -= 1
      idx += 1
    }

    const body = content.slice(bodyStart, Math.max(bodyStart, idx - 1))
    const entry: BibEntry = { key, entryType, file: fileLabel }

    const fieldRe = /([a-zA-Z_-]+)\s*=/g
    let fMatch: RegExpExecArray | null
    while ((fMatch = fieldRe.exec(body)) !== null) {
      const fieldName = fMatch[1].toLowerCase()
      const { value, nextIndex } = readFieldValue(body, fieldRe.lastIndex)
      fieldRe.lastIndex = nextIndex
      if (!value) continue
      if (fieldName === 'title' && !entry.title) entry.title = value
      else if (fieldName === 'author' && !entry.author) entry.author = value
      else if (fieldName === 'year' && !entry.year) entry.year = value
    }

    entries.push(entry)
    headerRe.lastIndex = idx
  }

  return entries
}

/**
 * Extracts `\label{...}` declarations from LaTeX source text, skipping commented lines.
 */
export function extractLabels(content: string, fileLabel: string): LabelEntry[] {
  const labels: LabelEntry[] = []
  const lines = content.split(/\r?\n/)
  let lastContext: string | undefined

  const sectionRe = /\\(?:chapter|section|subsection|subsubsection)\*?\{([^}]+)\}/
  const envRe = /\\begin\{(equation|align|figure|table|theorem|lemma|definition)\*?\}/
  const labelRe = /\\label\{([^}]+)\}/g

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].replace(/(^|[^\\])%.*$/, '$1')

    const secMatch = sectionRe.exec(line)
    if (secMatch) lastContext = secMatch[1].trim()

    const envMatch = envRe.exec(line)
    if (envMatch) lastContext = envMatch[1]

    labelRe.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = labelRe.exec(line)) !== null) {
      const key = match[1].trim()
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
