import {
  type Completion,
  type CompletionContext,
  type CompletionResult,
  autocompletion,
  completionKeymap,
  snippetCompletion,
} from '@codemirror/autocomplete'
import type { Extension } from '@codemirror/state'
import { keymap } from '@codemirror/view'
import type { BibEntry, LabelEntry } from '../../shared/messages'

let cachedCitations: BibEntry[] = []
let cachedLabels: LabelEntry[] = []
let citationMap = new Map<string, BibEntry>()
let labelMap = new Map<string, LabelEntry>()

export function setWorkspaceCompletions(
  citations: BibEntry[],
  labels: LabelEntry[]
): void {
  cachedCitations = citations
  cachedLabels = labels
  citationMap = new Map(citations.map((c) => [c.key, c]))
  labelMap = new Map(labels.map((l) => [l.key, l]))
}

export function getCitationByKey(key: string): BibEntry | undefined {
  return citationMap.get(key.trim())
}

export function getLabelByKey(key: string): LabelEntry | undefined {
  return labelMap.get(key.trim())
}

export function getWorkspaceLabels(): readonly LabelEntry[] {
  return cachedLabels
}

export function getWorkspaceCitations(): readonly BibEntry[] {
  return cachedCitations
}

function extractSurname(rawAuthor: string): string {
  const cleaned = rawAuthor.replace(/[{}]/g, '').trim()
  if (!cleaned) return ''
  if (cleaned.includes(',')) {
    return cleaned.split(',')[0].trim()
  }
  const parts = cleaned.split(/\s+/)
  return parts[parts.length - 1] ?? cleaned
}

/**
 * Formats a BibEntry into a compact author-year label (e.g. "Vaswani et al., 2017",
 * "Trivedi & Azad, 2026", "Einstein, 1905").
 */
export function formatCitationAuthorYear(entry: BibEntry): string {
  const authors = (entry.author ?? '')
    .split(/\s+and\s+/i)
    .map(extractSurname)
    .filter(Boolean)

  let authorStr = ''
  if (authors.length === 1) authorStr = authors[0]
  else if (authors.length === 2) authorStr = `${authors[0]} & ${authors[1]}`
  else if (authors.length >= 3) authorStr = `${authors[0]} et al.`

  if (authorStr && entry.year) return `${authorStr}, ${entry.year}`
  if (authorStr) return authorStr
  if (entry.year) return `${entry.key} (${entry.year})`
  return entry.key
}

export function formatCitationTooltip(entry: BibEntry): string {
  const head = formatCitationAuthorYear(entry)
  return entry.title ? `${head} — ${entry.title}` : head
}

const COMMAND_SNIPPETS: Completion[] = [
  snippetCompletion('\\section{${1:Title}}\n${}', {
    label: '\\section',
    type: 'keyword',
    detail: 'Section heading',
  }),
  snippetCompletion('\\subsection{${1:Title}}\n${}', {
    label: '\\subsection',
    type: 'keyword',
    detail: 'Subsection heading',
  }),
  snippetCompletion('\\subsubsection{${1:Title}}\n${}', {
    label: '\\subsubsection',
    type: 'keyword',
    detail: 'Subsubsection heading',
  }),
  snippetCompletion('\\textbf{${1:text}}${}', {
    label: '\\textbf',
    type: 'function',
    detail: 'Bold text',
  }),
  snippetCompletion('\\textit{${1:text}}${}', {
    label: '\\textit',
    type: 'function',
    detail: 'Italic text',
  }),
  snippetCompletion('\\emph{${1:text}}${}', {
    label: '\\emph',
    type: 'function',
    detail: 'Emphasized text',
  }),
  snippetCompletion('\\texttt{${1:code}}${}', {
    label: '\\texttt',
    type: 'function',
    detail: 'Monospace text',
  }),
  snippetCompletion('\\href{${1:https://}}{${2:text}}${}', {
    label: '\\href',
    type: 'function',
    detail: 'Hyperlink',
  }),
  snippetCompletion('\\cite{${1}}${}', {
    label: '\\cite',
    type: 'function',
    detail: 'Citation',
  }),
  snippetCompletion('\\ref{${1}}${}', {
    label: '\\ref',
    type: 'function',
    detail: 'Cross-reference',
  }),
  snippetCompletion('\\eqref{${1}}${}', {
    label: '\\eqref',
    type: 'function',
    detail: 'Equation reference',
  }),
  snippetCompletion('\\label{${1:key}}${}', {
    label: '\\label',
    type: 'function',
    detail: 'Define label',
  }),
  snippetCompletion('\\includegraphics[width=0.8\\textwidth]{${1:path}}${}', {
    label: '\\includegraphics',
    type: 'function',
    detail: 'Insert image',
  }),
  snippetCompletion('\\begin{equation}\n  ${1}\n\\end{equation}', {
    label: '\\begin{equation}',
    type: 'namespace',
    detail: 'Numbered equation',
  }),
  snippetCompletion('\\begin{align*}\n  ${1}\n\\end{align*}', {
    label: '\\begin{align*}',
    type: 'namespace',
    detail: 'Aligned equations',
  }),
  snippetCompletion('\\begin{itemize}\n  \\item ${1}\n\\end{itemize}', {
    label: '\\begin{itemize}',
    type: 'namespace',
    detail: 'Bulleted list',
  }),
  snippetCompletion('\\begin{enumerate}\n  \\item ${1}\n\\end{enumerate}', {
    label: '\\begin{enumerate}',
    type: 'namespace',
    detail: 'Numbered list',
  }),
]

/**
 * Provides context-aware completions for:
 * - `\cite{...}`, `\citep{...}`, `\citet{...}`, `\autocite{...}`, `\parencite{...}`
 * - `\ref{...}`, `\eqref{...}`, `\pageref{...}`, `\autoref{...}`, `\cref{...}`
 * - Common LaTeX commands & environment snippets
 */
export function latexCompletionSource(context: CompletionContext): CompletionResult | null {
  const line = context.state.doc.lineAt(context.pos)
  const before = line.text.slice(0, context.pos - line.from)

  // 1. Citation keys across natbib, biblatex, harvard (\citeasnoun, \possessivecite), apacite, etc.
  const citeMatch = /\\[a-zA-Z]*cite[a-zA-Z]*\*?(?:\[[^\]]*\])*\{([^}]*)$/.exec(before)
  if (citeMatch) {
    const inside = citeMatch[1]
    const lastComma = inside.lastIndexOf(',')
    const fragment = (lastComma >= 0 ? inside.slice(lastComma + 1) : inside).trimStart()
    const from = context.pos - fragment.length

    if (cachedCitations.length === 0) return null
    return {
      from,
      options: cachedCitations.map((entry) => {
        const meta = [entry.author, entry.year].filter(Boolean).join(' · ')
        return {
          label: entry.key,
          type: 'variable',
          detail: meta || entry.file,
          info: entry.title,
        }
      }),
      validFor: /^[^\s,}]*$/,
    }
  }

  // 2. Label references: \ref{partial, \eqref{partial, \cref{key1, partial
  const refMatch = /\\(?:eq|page|auto|name|[cC])?ref\*?\{([^}]*)$/.exec(before)
  if (refMatch) {
    const inside = refMatch[1]
    const lastComma = inside.lastIndexOf(',')
    const fragment = (lastComma >= 0 ? inside.slice(lastComma + 1) : inside).trimStart()
    const from = context.pos - fragment.length

    if (cachedLabels.length === 0) return null
    return {
      from,
      options: cachedLabels.map((entry) => ({
        label: entry.key,
        type: 'constant',
        detail: entry.context
          ? `${entry.context} (${entry.file}:${entry.line})`
          : `${entry.file}:${entry.line}`,
      })),
      validFor: /^[^\s,}]*$/,
    }
  }

  // 3. Backslash command snippets (e.g. \sec, \textb, \begin)
  const cmdMatch = /\\[a-zA-Z*]*$/.exec(before)
  if (cmdMatch && (cmdMatch[0].length >= 2 || context.explicit)) {
    return {
      from: context.pos - cmdMatch[0].length,
      options: COMMAND_SNIPPETS,
      validFor: /^\\[a-zA-Z*{}]*$/,
    }
  }

  return null
}

export function latexAutocompleteExtension(): Extension {
  return [
    autocompletion({
      override: [latexCompletionSource],
      activateOnTyping: true,
      maxRenderedOptions: 40,
    }),
    keymap.of(completionKeymap),
  ]
}
