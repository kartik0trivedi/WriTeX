export interface ExtractedMacros {
  macros: Record<string, string>
  hash: string
}

export type MacroArgRole = 'heading1' | 'heading2' | 'heading3' | 'bold' | 'italic' | 'meta' | 'plain'

export interface CustomTextMacro {
  name: string
  argCount: number
  isHeading: boolean
  hasRule: boolean
  argRoles: MacroArgRole[]
}

/**
 * Infers visual roles for custom `\newcommand` text macros defined in the preamble,
 * e.g. `\newcommand{\sectiontitle}[1]{\section*{#1}\hrule\medskip}`
 * or `\newcommand{\entry}[4]{\noindent\textbf{#1} \hfill #2 \\ \textit{#3} \\ #4}`.
 */
export function extractTextMacros(docText: string): Map<string, CustomTextMacro> {
  const result = new Map<string, CustomTextMacro>()
  const beginDocIdx = docText.indexOf('\\begin{document}')
  const preamble = beginDocIdx >= 0 ? docText.slice(0, beginDocIdx) : docText.slice(0, 12000)
  const stripped = preamble.replace(/(^|[^\\])%[^\n]*/g, '$1')

  const cmdPattern = /\\(?:re)?newcommand\*?/g
  let match: RegExpExecArray | null

  while ((match = cmdPattern.exec(stripped)) !== null) {
    let idx = skipWhitespace(stripped, match.index + match[0].length)

    let macroName: string | null = null
    if (stripped[idx] === '{') {
      const nameGroup = readBalancedBraces(stripped, idx)
      if (!nameGroup) continue
      macroName = nameGroup.content.trim()
      idx = nameGroup.endIndex
    } else if (stripped[idx] === '\\') {
      const nameMatch = /^\\[a-zA-Z@]+/.exec(stripped.slice(idx))
      if (!nameMatch) continue
      macroName = nameMatch[0]
      idx += nameMatch[0].length
    }
    if (!macroName || !macroName.startsWith('\\')) continue

    idx = skipWhitespace(stripped, idx)

    let argCount = 0
    if (stripped[idx] === '[') {
      const closeBracket = stripped.indexOf(']', idx + 1)
      if (closeBracket > idx) {
        const parsed = Number.parseInt(stripped.slice(idx + 1, closeBracket).trim(), 10)
        if (!Number.isNaN(parsed) && parsed > 0 && parsed <= 9) {
          argCount = parsed
        }
        idx = skipWhitespace(stripped, closeBracket + 1)
      }
    }
    // Skip optional default arg [default]
    if (stripped[idx] === '[') {
      const closeBracket = stripped.indexOf(']', idx + 1)
      if (closeBracket > idx) {
        idx = skipWhitespace(stripped, closeBracket + 1)
      }
    }

    const bodyGroup = readBalancedBraces(stripped, idx)
    if (!bodyGroup || argCount === 0) continue

    const body = bodyGroup.content
    const hasRule = /\\hrule\b|\\titlerule\b|\\rule\b/.test(body)
    let isHeading = false
    const argRoles: MacroArgRole[] = []

    for (let k = 1; k <= argCount; k++) {
      const placeholder = `#${k}`
      if (new RegExp(`\\\\(?:section|chapter)\\*?\\{[^}]*${placeholder}`).test(body)) {
        argRoles.push('heading1')
        isHeading = true
      } else if (new RegExp(`\\\\subsection\\*?\\{[^}]*${placeholder}`).test(body)) {
        argRoles.push('heading2')
        isHeading = true
      } else if (new RegExp(`\\\\subsubsection\\*?\\{[^}]*${placeholder}`).test(body)) {
        argRoles.push('heading3')
        isHeading = true
      } else if (new RegExp(`\\\\textbf\\{[^}]*${placeholder}`).test(body)) {
        argRoles.push('bold')
      } else if (new RegExp(`\\\\(?:textit|emph)\\{[^}]*${placeholder}`).test(body)) {
        argRoles.push('italic')
      } else if (new RegExp(`\\\\hfill\\s*${placeholder}`).test(body)) {
        argRoles.push('meta')
      } else {
        argRoles.push('plain')
      }
    }

    // Only register macros that have at least one recognized visual formatting role
    if (argRoles.some((r) => r !== 'plain')) {
      result.set(macroName, {
        name: macroName,
        argCount,
        isHeading,
        hasRule,
        argRoles,
      })
    }
  }

  return result
}

/**
 * Reads a balanced {...} group starting at `startIndex` (which must point to '{').
 * Returns the inner content and the index immediately after the closing '}'.
 */
function readBalancedBraces(
  text: string,
  startIndex: number
): { content: string; endIndex: number } | null {
  if (text[startIndex] !== '{') return null
  let depth = 0
  let i = startIndex
  while (i < text.length) {
    const ch = text[i]
    if (ch === '\\') {
      i += 2
      continue
    }
    if (ch === '{') {
      depth += 1
    } else if (ch === '}') {
      depth -= 1
      if (depth === 0) {
        return { content: text.slice(startIndex + 1, i), endIndex: i + 1 }
      }
    }
    i += 1
  }
  return null
}

function skipWhitespace(text: string, index: number): number {
  let i = index
  while (i < text.length && /\s/.test(text[i])) i += 1
  return i
}

/**
 * Extracts KaTeX-compatible macros from the document preamble:
 * - \newcommand{\R}{\mathbb{R}}
 * - \newcommand{\norm}[1]{\left\|#1\right\|}
 * - \renewcommand{\vec}[1]{\mathbf{#1}}
 * - \DeclareMathOperator{\argmin}{arg\,min}
 */
export function extractLatexMacros(docText: string): ExtractedMacros {
  const macros: Record<string, string> = {}
  const beginDocIdx = docText.indexOf('\\begin{document}')
  const preamble = beginDocIdx >= 0 ? docText.slice(0, beginDocIdx) : docText.slice(0, 8000)

  // Strip % line comments before scanning
  const stripped = preamble.replace(/(^|[^\\])%[^\n]*/g, '$1')

  const cmdPattern = /\\(?:re)?newcommand\*?|\\DeclareMathOperator\*?/g
  let match: RegExpExecArray | null

  while ((match = cmdPattern.exec(stripped)) !== null) {
    const isOperator = match[0].startsWith('\\DeclareMathOperator')
    const isStarredOperator = match[0] === '\\DeclareMathOperator*'
    let idx = skipWhitespace(stripped, match.index + match[0].length)

    // Read macro name: either {\name} or \name
    let macroName: string | null = null
    if (stripped[idx] === '{') {
      const nameGroup = readBalancedBraces(stripped, idx)
      if (!nameGroup) continue
      macroName = nameGroup.content.trim()
      idx = nameGroup.endIndex
    } else if (stripped[idx] === '\\') {
      const nameMatch = /^\\[a-zA-Z@]+/.exec(stripped.slice(idx))
      if (!nameMatch) continue
      macroName = nameMatch[0]
      idx += nameMatch[0].length
    }

    if (!macroName || !macroName.startsWith('\\')) continue

    idx = skipWhitespace(stripped, idx)

    // Skip optional [n] arg count and optional [default] for \newcommand
    if (!isOperator) {
      while (stripped[idx] === '[') {
        const closeBracket = stripped.indexOf(']', idx + 1)
        if (closeBracket < 0) break
        idx = skipWhitespace(stripped, closeBracket + 1)
      }
    }

    const bodyGroup = readBalancedBraces(stripped, idx)
    if (!bodyGroup) continue

    if (isOperator) {
      const opCmd = isStarredOperator ? '\\operatorname*' : '\\operatorname'
      macros[macroName] = `${opCmd}{${bodyGroup.content}}`
    } else {
      macros[macroName] = bodyGroup.content
    }
  }

  const hash = Object.entries(macros)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join('\n')

  return { macros, hash }
}
