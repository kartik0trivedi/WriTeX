export interface LatexSafetyIssue {
  line: number
  snippet: string
  reason: string
  severity: 'block' | 'warn'
}

const DANGEROUS_PRIMITIVES: Array<{ re: RegExp; reason: string; severity: 'block' | 'warn' }> = [
  {
    re: /\\write18\b/,
    reason: 'Shell execution primitive (\\write18) is blocked during live sessions',
    severity: 'block',
  },
  {
    re: /\\ShellEscape\b/,
    reason: 'Shell execution command (\\ShellEscape) is blocked during live sessions',
    severity: 'block',
  },
  {
    re: /\\(?:directlua|latelua|luaexec|luadirect)\b/,
    reason: 'Embedded Lua execution is blocked during live sessions',
    severity: 'block',
  },
  {
    re: /\\(?:openin|openout|newwrite|newread)\b/,
    reason: 'Low-level TeX file I/O primitive is blocked during live sessions',
    severity: 'block',
  },
  {
    re: /\\immediate\s*\\write\b/,
    reason: 'Immediate TeX file write (\\immediate\\write) is blocked during live sessions',
    severity: 'block',
  },
]

const PATH_COMMANDS_RE =
  /\\(?:input|include|includegraphics|bibliography|addbibresource|lstinputlisting|verbatiminput)\*?(?:\[[^\]]*\])?\{([^}\n]+)\}/g

function isUnsafePath(rawPath: string): string | null {
  const p = rawPath.trim()
  if (!p) return null
  if (p.startsWith('/') || p.startsWith('\\') || p.startsWith('~') || /^[A-Za-z]:[\\/]/.test(p)) {
    return `Absolute or home-directory path "${p}" is not allowed during live sessions`
  }
  if (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(p)) {
    return `Parent-directory traversal "${p}" is not allowed during live sessions`
  }
  return null
}

/**
 * Strips unescaped LaTeX `%` comments from a single line while preserving content before `%`.
 */
function stripLineComment(line: string): string {
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '%') {
      let bs = 0
      for (let j = i - 1; j >= 0 && line[j] === '\\'; j--) bs++
      if (bs % 2 === 0) return line.slice(0, i)
    }
  }
  return line
}

/**
 * Scans a `.tex` document for primitives or paths that could execute shell commands
 * or read/write files outside the workspace when compiled on a Host machine.
 */
export function scanLatexSafety(docText: string): LatexSafetyIssue[] {
  const issues: LatexSafetyIssue[] = []
  const lines = docText.split(/\r?\n/)

  for (let i = 0; i < lines.length; i++) {
    const code = stripLineComment(lines[i])
    if (!code.trim()) continue

    for (const rule of DANGEROUS_PRIMITIVES) {
      const m = rule.re.exec(code)
      if (m) {
        issues.push({
          line: i + 1,
          snippet: m[0],
          reason: rule.reason,
          severity: rule.severity,
        })
      }
    }

    PATH_COMMANDS_RE.lastIndex = 0
    let pathMatch: RegExpExecArray | null
    while ((pathMatch = PATH_COMMANDS_RE.exec(code)) !== null) {
      const target = pathMatch[1]
      const pathReason = isUnsafePath(target)
      if (pathReason) {
        issues.push({
          line: i + 1,
          snippet: pathMatch[0],
          reason: pathReason,
          severity: 'block',
        })
      }
    }
  }

  return issues
}

export function hasBlockingSafetyIssues(docText: string): boolean {
  return scanLatexSafety(docText).some((issue) => issue.severity === 'block')
}
