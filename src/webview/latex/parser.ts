import { LRLanguage, LanguageSupport } from '@codemirror/language'
import type { SyntaxNode, Tree } from '@lezer/common'
import { styleTags, tags as t } from '@lezer/highlight'
import { parser as rawLatexParser } from './generated/parser.js'

export const latexParser = rawLatexParser.configure({
  props: [
    styleTags({
      Comment: t.lineComment,
      CommandName: t.keyword,
      EscapedChar: t.escape,
      DisplayMathDollar: t.special(t.string),
      DisplayMathBracket: t.special(t.string),
      InlineMathDollar: t.string,
      InlineMathParen: t.string,
      BraceOpen: t.brace,
      BraceClose: t.brace,
      BracketOpen: t.squareBracket,
      BracketClose: t.squareBracket,
    }),
  ],
})

export const latexLanguage = LRLanguage.define({
  name: 'latex',
  parser: latexParser,
  languageData: {
    commentTokens: { line: '%' },
  },
})

export function latex(): LanguageSupport {
  return new LanguageSupport(latexLanguage)
}

export interface CommandArgs {
  /** Total span from command start to the end of its last consumed argument. */
  from: number
  to: number
  name: string
  optionalArgs: Array<{ from: number; to: number; contentFrom: number; contentTo: number }>
  requiredArgs: Array<{ from: number; to: number; contentFrom: number; contentTo: number }>
}

/**
 * Skips whitespace-only Text nodes between a command and its arguments.
 */
function nextNonWhitespaceSibling(node: SyntaxNode | null, docText: string): SyntaxNode | null {
  let cur = node
  while (cur) {
    if (cur.name === 'Text') {
      const slice = docText.slice(cur.from, cur.to)
      if (/^\s*$/.test(slice)) {
        cur = cur.nextSibling
        continue
      }
    }
    return cur
  }
  return null
}

/**
 * Given a CommandName syntax node, collects up to `maxOptional` bracket arguments
 * and `requiredCount` brace arguments immediately following it.
 */
export function readCommandArgs(
  cmdNode: SyntaxNode,
  docText: string,
  requiredCount: number,
  maxOptional = 1
): CommandArgs | null {
  const name = docText.slice(cmdNode.from, cmdNode.to)
  const optionalArgs: CommandArgs['optionalArgs'] = []
  const requiredArgs: CommandArgs['requiredArgs'] = []
  let end = cmdNode.to
  let cur = nextNonWhitespaceSibling(cmdNode.nextSibling, docText)

  while (cur && cur.name === 'BracketGroup' && optionalArgs.length < maxOptional) {
    if (cur.to - cur.from >= 2) {
      optionalArgs.push({
        from: cur.from,
        to: cur.to,
        contentFrom: cur.from + 1,
        contentTo: cur.to - 1,
      })
      end = cur.to
    }
    cur = nextNonWhitespaceSibling(cur.nextSibling, docText)
  }

  while (cur && cur.name === 'BraceGroup' && requiredArgs.length < requiredCount) {
    if (cur.to - cur.from >= 2) {
      requiredArgs.push({
        from: cur.from,
        to: cur.to,
        contentFrom: cur.from + 1,
        contentTo: cur.to - 1,
      })
      end = cur.to
    }
    cur = nextNonWhitespaceSibling(cur.nextSibling, docText)
  }

  if (requiredArgs.length < requiredCount) return null

  return {
    from: cmdNode.from,
    to: end,
    name,
    optionalArgs,
    requiredArgs,
  }
}

export interface EnvironmentSpan {
  name: string
  from: number
  to: number
  beginFrom: number
  beginTo: number
  endFrom: number
  endTo: number
  contentFrom: number
  contentTo: number
}

export const MATH_ENVIRONMENTS = new Set([
  'equation',
  'equation*',
  'align',
  'align*',
  'gather',
  'gather*',
  'multline',
  'multline*',
  'flalign',
  'flalign*',
  'alignat',
  'alignat*',
  'eqnarray',
  'eqnarray*',
])

/**
 * Finds matched \begin{env}...\end{env} spans across the document.
 */
export function findEnvironments(tree: Tree, docText: string): EnvironmentSpan[] {
  const spans: EnvironmentSpan[] = []
  const stack: Array<{ name: string; beginFrom: number; beginTo: number }> = []

  tree.cursor().iterate((ref) => {
    if (ref.name !== 'CommandName') return
    const cmd = docText.slice(ref.from, ref.to)
    if (cmd !== '\\begin' && cmd !== '\\end') return

    const args = readCommandArgs(ref.node, docText, 1, 0)
    if (!args) return

    const envName = docText
      .slice(args.requiredArgs[0].contentFrom, args.requiredArgs[0].contentTo)
      .trim()

    if (cmd === '\\begin') {
      let beginTo = args.to
      // Consume trailing optional env options like \begin{itemize}[leftmargin=*]
      const trailingOpt = /^[ \t]*\[[^\]]*\]/.exec(docText.slice(args.to))
      if (trailingOpt) {
        beginTo = args.to + trailingOpt[0].length
      }
      stack.push({ name: envName, beginFrom: args.from, beginTo })
    } else {
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i].name === envName) {
          const open = stack.splice(i, 1)[0]
          spans.push({
            name: envName,
            from: open.beginFrom,
            to: args.to,
            beginFrom: open.beginFrom,
            beginTo: open.beginTo,
            endFrom: args.from,
            endTo: args.to,
            contentFrom: open.beginTo,
            contentTo: args.from,
          })
          break
        }
      }
    }
  })

  spans.sort((a, b) => a.from - b.from)
  return spans
}

export interface PreambleSpan {
  from: number
  to: number
  documentClass?: string
  packageCount: number
  macroCount: number
  letterheadLines?: string[]
}

function extractLetterheadLines(preambleSlice: string): string[] | undefined {
  const cheadMatch = /\\chead\s*\{/.exec(preambleSlice)
  if (!cheadMatch) return undefined

  let depth = 0
  let i = cheadMatch.index + cheadMatch[0].length - 1
  const start = i + 1
  let content = ''
  while (i < preambleSlice.length) {
    if (preambleSlice[i] === '\\') {
      i += 2
      continue
    }
    if (preambleSlice[i] === '{') depth += 1
    else if (preambleSlice[i] === '}') {
      depth -= 1
      if (depth === 0) {
        content = preambleSlice.slice(start, i)
        break
      }
    }
    i += 1
  }
  if (!content.trim()) return undefined

  const cleaned = content
    .replace(/\\faEnvelopeO?/g, '✉')
    .replace(/\\faPhone|\\faMobile/g, '☎')
    .replace(/\\faGlobe/g, '🌐')
    .replace(/\$\|\$/g, '|')
    .replace(/\\(?:LARGE|Large|large|Huge|huge|small|footnotesize|normalsize|noindent)\b/g, '')
    .replace(/\\(?:textbf|textit|emph|texttt)\{([^}]*)\}/g, '$1')
    .replace(/\\ /g, ' ')

  const lines = cleaned
    .split(/\\\\(?:\[[^\]]*\])?/)
    .map((l) => l.replace(/[{}]/g, '').replace(/\s+/g, ' ').trim())
    .filter(Boolean)

  return lines.length > 0 ? lines : undefined
}

/**
 * Finds the collapsible LaTeX preamble. Normally spans from \documentclass through
 * \begin{document}, but if \abstract{...} or \begin{abstract} appears BEFORE
 * \begin{document} (as in APA 7, ACM, AMS, RevTeX), stops just before the abstract
 * so the Abstract box stays visible and editable on the canvas.
 */
export function findPreamble(docText: string): PreambleSpan | null {
  const docClassMatch = /\\documentclass(?:\[[^\]]*\])?\{([^}]*)\}/.exec(docText)
  const beginDocMatch = /\\begin\{document\}/.exec(docText)
  if (!docClassMatch || !beginDocMatch) return null
  if (beginDocMatch.index < docClassMatch.index) return null

  const from = docClassMatch.index
  let to = beginDocMatch.index + beginDocMatch[0].length

  const beforeBeginDoc = docText.slice(from, beginDocMatch.index)
  const preAbstractMatch = /(?:^|\n)[ \t]*(?:\\abstract\s*\{|\\begin\{abstract\*?\})/.exec(
    beforeBeginDoc
  )
  if (preAbstractMatch) {
    const absStart = from + preAbstractMatch.index
    // Trim trailing whitespace/newlines before the abstract
    let cut = absStart
    while (cut > from && (docText[cut - 1] === '\n' || docText[cut - 1] === '\r')) {
      cut -= 1
    }
    if (cut > from) {
      to = cut
    }
  }

  const slice = docText.slice(from, beginDocMatch.index)

  const packageCount = (slice.match(/\\usepackage(?:\[[^\]]*\])?\{[^}]+\}/g) ?? []).length
  const macroCount = (
    slice.match(/\\(?:re)?newcommand\*?|\\DeclareMathOperator\*?/g) ?? []
  ).length

  return {
    from,
    to,
    documentClass: docClassMatch[1].trim() || undefined,
    packageCount,
    macroCount,
    letterheadLines: extractLetterheadLines(slice),
  }
}
