export interface LatexBuildError {
  file?: string
  line?: number
  message: string
  friendlyMessage: string
}

function makeFriendlyMessage(raw: string): string {
  const lower = raw.toLowerCase()
  if (lower.includes('undefined control sequence')) {
    return 'Unknown LaTeX command (check spelling or missing \\usepackage)'
  }
  if (lower.includes('missing $ inserted')) {
    return 'Math symbol used outside $...$ math mode'
  }
  if (lower.includes('file') && lower.includes('not found')) {
    return `Missing file or package: ${raw}`
  }
  if (lower.includes('environment') && lower.includes('undefined')) {
    return `${raw} (you may need a \\usepackage in the preamble)`
  }
  if (lower.includes('missing }') || lower.includes('extra }')) {
    return 'Unmatched curly brace { or }'
  }
  return raw
}

/**
 * Parses LaTeX compiler logs (`-file-line-error` or standard `! ... / l.<n>`)
 * into concise, human-readable diagnostics with line numbers.
 */
export function parseLatexBuildErrors(logOutput: string): LatexBuildError[] {
  const errors: LatexBuildError[] = []
  const lines = logOutput.split(/\r?\n/)

  // 1. Standard -file-line-error format: ./demo.tex:42: Undefined control sequence.
  const fileLineRe = /^([^\s:]+\.tex):(\d+):\s*(.+)$/

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim()
    const flMatch = fileLineRe.exec(line)
    if (flMatch) {
      const message = flMatch[3].trim()
      errors.push({
        file: flMatch[1],
        line: Number(flMatch[2]),
        message,
        friendlyMessage: makeFriendlyMessage(message),
      })
      continue
    }

    // 2. Classic TeX "! Error message" followed within a few lines by "l.42 ..."
    if (line.startsWith('! ')) {
      const message = line.slice(2).trim()
      let lineNum: number | undefined
      for (let j = i + 1; j < Math.min(lines.length, i + 8); j++) {
        const lMatch = /^l\.(\d+)\b/.exec(lines[j].trim())
        if (lMatch) {
          lineNum = Number(lMatch[1])
          break
        }
      }
      errors.push({
        line: lineNum,
        message,
        friendlyMessage: makeFriendlyMessage(message),
      })
    }
  }

  return errors
}

/**
 * Counts human-readable prose words in a LaTeX document, skipping the preamble,
 * comments, and structural LaTeX commands.
 */
export function countLatexWords(docText: string): number {
  const beginDoc = /\\begin\{document\}/.exec(docText)
  let body = beginDoc ? docText.slice(beginDoc.index + beginDoc[0].length) : docText
  const endDoc = /\\end\{document\}/.exec(body)
  if (endDoc) body = body.slice(0, endDoc.index)

  // Strip % line comments
  body = body.replace(/(^|[^\\])%[^\n]*/g, '$1')
  // Strip \begin{...}, \end{...}, \label{...}, \ref{...}, \cite{...}, \includegraphics[...]{...}
  body = body.replace(
    /\\(?:begin|end|label|ref|eqref|pageref|cite[pt]?|includegraphics)\*?(?:\[[^\]]*\])*\{[^}]*\}/g,
    ' '
  )
  // Strip remaining command names like \textbf, \section, \item
  body = body.replace(/\\[a-zA-Z@]+\*?/g, ' ')
  // Strip braces, math delimiters, and punctuation-only tokens
  body = body.replace(/[{}[\]$\\~^_&]/g, ' ')

  const words = body.match(/[A-Za-z0-9\u00C0-\u024F]+(?:['’-][A-Za-z0-9\u00C0-\u024F]+)*/g)
  return words ? words.length : 0
}
