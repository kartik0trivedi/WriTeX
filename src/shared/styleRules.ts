import { type MacroArgRole } from '../webview/latex/macroExtractor'

export type MarkupDialect = 'latex' | 'typst' | 'markdown' | 'html'

export type CommandVisualRole =
  | 'heading1'
  | 'heading2'
  | 'heading3'
  | 'heading4'
  | 'bold'
  | 'italic'
  | 'code'
  | 'underline'
  | 'cite'
  | 'ref'
  | 'label'
  | 'abstract'
  | 'header-box'
  | 'hide'
  | 'structured'

export type EnvVisualRole =
  | 'abstract'
  | 'align-center'
  | 'align-right'
  | 'align-left'
  | 'quote'
  | 'verbatim'
  | 'list'
  | 'math'
  | 'hide-tags'

export interface CommandRule {
  /** Number of required {brace} arguments (0, 1, 2, ...). */
  requiredArgs: number
  /** Maximum optional [bracket] arguments. */
  optionalArgs?: number
  role: CommandVisualRole
  /** Optional per-argument roles when role === 'structured'. */
  argRoles?: MacroArgRole[]
  hasRule?: boolean
  /** Keep visible even when defined before \begin{document} (e.g., \abstract, \chead). */
  preambleVisible?: boolean
}

export interface EnvRule {
  role: EnvVisualRole
  hideTags?: boolean
  title?: string
}

/**
 * Plain JSON semantic rule pack — dialect-agnostic schema so the same format
 * can extend LaTeX, Typst, Markdown, or HTML without recompiling any parser.
 */
export interface StyleRulePack {
  name: string
  dialect?: MarkupDialect
  commands: Record<string, CommandRule>
  environments: Record<string, EnvRule>
}

export function createEmptyRulePack(name = 'merged'): StyleRulePack {
  return { name, dialect: 'latex', commands: {}, environments: {} }
}

/**
 * Reads a rule pack from a user's JSON file, or null when it has no rules. Entries that cannot
 * be used are skipped, so a slip in one rule does not stop the others.
 */
export function readRulePack(raw: unknown, fallbackName: string): StyleRulePack | null {
  const isObject = (v: unknown): v is Record<string, unknown> =>
    typeof v === 'object' && v !== null && !Array.isArray(v)
  if (!isObject(raw) || (!isObject(raw.commands) && !isObject(raw.environments))) return null
  const pack = createEmptyRulePack(typeof raw.name === 'string' ? raw.name : fallbackName)
  if (typeof raw.dialect === 'string') pack.dialect = raw.dialect as MarkupDialect

  for (const [name, rule] of Object.entries(isObject(raw.commands) ? raw.commands : {})) {
    if (!isObject(rule) || typeof rule.role !== 'string') continue
    const argRoles = Array.isArray(rule.argRoles) ? rule.argRoles : undefined
    const given = rule.requiredArgs
    const requiredArgs =
      typeof given === 'number' && Number.isInteger(given) && given >= 0
        ? Math.min(9, given)
        : rule.role === 'hide'
          ? 0
          : (argRoles?.length ?? 1)
    pack.commands[name] = { ...(rule as unknown as CommandRule), requiredArgs, argRoles }
  }
  for (const [name, rule] of Object.entries(isObject(raw.environments) ? raw.environments : {})) {
    if (!isObject(rule) || typeof rule.role !== 'string') continue
    pack.environments[name] = rule as unknown as EnvRule
  }
  return pack
}

export function mergeRulePacks(packs: StyleRulePack[]): StyleRulePack {
  const merged = createEmptyRulePack('merged')
  for (const pack of packs) {
    Object.assign(merged.commands, pack.commands)
    Object.assign(merged.environments, pack.environments)
  }
  return merged
}

/**
 * Layer 1 Universal Heuristics: infers sensible visual behavior for ANY unseen
 * package command (e.g. Harvard's \citeasnoun, \possessivecite, \citationstyle)
 * without hardcoding that package.
 */
export function inferHeuristicCommandRule(cmdName: string): CommandRule | null {
  const bare = cmdName.replace(/^\\/, '').replace(/\*$/, '').toLowerCase()
  if (!bare) return null

  // Citation commands across natbib, biblatex, harvard, apacite, chicago, etc.
  if (
    bare.includes('cite') &&
    !bare.includes('style') &&
    !bare.includes('punct') &&
    !bare.includes('alias') &&
    !bare.includes('def')
  ) {
    return { requiredArgs: 1, optionalArgs: 2, role: 'cite' }
  }

  // Reference commands (\cref, \vref, \fref, \autoref, etc.)
  if (/^(?:[a-z]{0,4})ref$/.test(bare) && bare !== 'href') {
    return { requiredArgs: 1, optionalArgs: 1, role: 'ref' }
  }

  // Layout / configuration noise commands (\pagestyle, \setlength, \flushbottom, \fancyhf, \citationstyle)
  if (
    bare === 'flushbottom' ||
    bare === 'raggedbottom' ||
    bare === 'raggedright' ||
    bare === 'raggedleft' ||
    bare === 'fancyhf' ||
    bare === 'clearpage' ||
    bare === 'newpage' ||
    bare === 'pagebreak'
  ) {
    return { requiredArgs: 0, optionalArgs: 1, role: 'hide' }
  }

  if (
    bare === 'pagestyle' ||
    bare === 'thispagestyle' ||
    bare === 'bibliographystyle' ||
    bare === 'citationstyle' ||
    bare === 'citationmode' ||
    bare === 'usetheme' ||
    bare === 'usecolortheme'
  ) {
    return { requiredArgs: 1, optionalArgs: 0, role: 'hide' }
  }

  if (bare === 'setlength' || bare === 'addtolength') {
    return { requiredArgs: 2, optionalArgs: 0, role: 'hide' }
  }

  return null
}

/**
 * Layer 1 Universal Environment Heuristics for unseen packages/classes.
 */
export function inferHeuristicEnvRule(envName: string): EnvRule | null {
  const lower = envName.replace(/\*$/, '').toLowerCase()
  if (lower === 'abstract' || lower.endsWith('abstract')) {
    return { role: 'abstract', title: 'Abstract' }
  }
  if (lower === 'center' || lower === 'centering') {
    return { role: 'align-center', hideTags: true }
  }
  if (lower === 'flushright') {
    return { role: 'align-right', hideTags: true }
  }
  if (lower === 'flushleft') {
    return { role: 'align-left', hideTags: true }
  }
  if (lower === 'quote' || lower === 'quotation' || lower === 'epigraph') {
    return { role: 'quote', hideTags: true }
  }
  if (lower === 'itemize' || lower === 'enumerate' || lower === 'description') {
    return { role: 'list', hideTags: true }
  }
  if (lower === 'verbatim' || lower === 'lstlisting' || lower === 'minted') {
    return { role: 'verbatim' }
  }
  return null
}

function readBalanced(text: string, start: number): { content: string; end: number } | null {
  if (text[start] !== '{') return null
  let depth = 0
  let i = start
  while (i < text.length) {
    if (text[i] === '\\') {
      i += 2
      continue
    }
    if (text[i] === '{') depth += 1
    else if (text[i] === '}') {
      depth -= 1
      if (depth === 0) return { content: text.slice(start + 1, i), end: i + 1 }
    }
    i += 1
  }
  return null
}

/**
 * Layer 2 Package Introspector: scans any `.cls` or `.sty` file (e.g., `harvard.sty`,
 * `apa7.cls`, `fancyhdr.sty`, or a custom university `.cls`) and synthesizes a
 * `StyleRulePack` from its `\newcommand`, `\DeclareRobustCommand`, `\NewDocumentCommand`,
 * and `\newenvironment` definitions.
 */
export function analyzeStyOrCls(content: string, sourceName: string): StyleRulePack {
  const pack = createEmptyRulePack(sourceName)
  const stripped = content.replace(/(^|[^\\])%[^\n]*/g, '$1')

  // 1. \newcommand / \renewcommand / \DeclareRobustCommand / \providecommand
  const cmdRe = /\\(?:re|provide)?newcommand\*?|\\DeclareRobustCommand\*?/g
  let match: RegExpExecArray | null
  while ((match = cmdRe.exec(stripped)) !== null) {
    let idx = match.index + match[0].length
    while (idx < stripped.length && /\s/.test(stripped[idx])) idx += 1

    let cmdName: string | null = null
    if (stripped[idx] === '{') {
      const g = readBalanced(stripped, idx)
      if (!g) continue
      cmdName = g.content.trim()
      idx = g.end
    } else if (stripped[idx] === '\\') {
      const nm = /^\\[a-zA-Z@]+/.exec(stripped.slice(idx))
      if (!nm) continue
      cmdName = nm[0]
      idx += nm[0].length
    }
    // Skip internal @-macros (users don't call \foo@bar directly)
    if (!cmdName || !cmdName.startsWith('\\') || cmdName.includes('@')) continue

    while (idx < stripped.length && /\s/.test(stripped[idx])) idx += 1
    let argCount = 0
    let optionalArgs = 0
    if (stripped[idx] === '[') {
      const close = stripped.indexOf(']', idx + 1)
      if (close > idx) {
        argCount = Number.parseInt(stripped.slice(idx + 1, close).trim(), 10) || 0
        idx = close + 1
        while (idx < stripped.length && /\s/.test(stripped[idx])) idx += 1
        if (stripped[idx] === '[') {
          const close2 = stripped.indexOf(']', idx + 1)
          if (close2 > idx) {
            optionalArgs = 1
            argCount = Math.max(0, argCount - 1)
            idx = close2 + 1
          }
        }
      }
    }

    while (idx < stripped.length && /\s/.test(stripped[idx])) idx += 1
    const bodyGroup = readBalanced(stripped, idx)
    const body = bodyGroup?.content ?? ''

    const heuristic = inferHeuristicCommandRule(cmdName)
    if (heuristic) {
      pack.commands[cmdName] = {
        ...heuristic,
        requiredArgs: argCount > 0 ? argCount : heuristic.requiredArgs,
        optionalArgs: Math.max(optionalArgs, heuristic.optionalArgs ?? 0),
      }
      continue
    }

    if (argCount === 1) {
      if (/\\section\*?\{/.test(body)) {
        pack.commands[cmdName] = { requiredArgs: 1, optionalArgs, role: 'heading1' }
      } else if (/\\subsection\*?\{/.test(body)) {
        pack.commands[cmdName] = { requiredArgs: 1, optionalArgs, role: 'heading2' }
      } else if (/\\textbf\{/.test(body)) {
        pack.commands[cmdName] = { requiredArgs: 1, optionalArgs, role: 'bold' }
      } else if (/\\(?:textit|emph)\{/.test(body)) {
        pack.commands[cmdName] = { requiredArgs: 1, optionalArgs, role: 'italic' }
      }
    }
  }

  // 2. LaTeX3 xparse: \NewDocumentCommand{\foo}{s o m}{...}
  const xparseRe = /\\(?:New|Renew|Provide|Declare)DocumentCommand\s*\{?(\\[a-zA-Z]+)\}?\s*\{([^}]*)\}/g
  while ((match = xparseRe.exec(stripped)) !== null) {
    const cmdName = match[1]
    const spec = match[2]
    const requiredArgs = (spec.match(/m/g) ?? []).length
    const optionalArgs = (spec.match(/[oOdD]/g) ?? []).length
    const heuristic = inferHeuristicCommandRule(cmdName)
    if (heuristic) {
      pack.commands[cmdName] = {
        ...heuristic,
        requiredArgs: requiredArgs || heuristic.requiredArgs,
        optionalArgs,
      }
    }
  }

  // 3. \newenvironment{name}
  const envRe = /\\(?:re)?newenvironment\*?\{([a-zA-Z*]+)\}/g
  while ((match = envRe.exec(stripped)) !== null) {
    const envName = match[1]
    const heuristic = inferHeuristicEnvRule(envName)
    if (heuristic) {
      pack.environments[envName] = heuristic
    }
  }

  return pack
}

/**
 * Extracts referenced `\documentclass{...}` and `\usepackage{...}` names from a `.tex` file.
 */
export function extractUsedPackages(docText: string): {
  documentClass?: string
  packages: string[]
} {
  const beginDoc = docText.indexOf('\\begin{document}')
  const preamble = beginDoc >= 0 ? docText.slice(0, beginDoc) : docText.slice(0, 12000)
  const stripped = preamble.replace(/(^|[^\\])%[^\n]*/g, '$1')

  const dcMatch = /\\documentclass(?:\[[^\]]*\])?\{([^}]+)\}/.exec(stripped)
  const documentClass = dcMatch ? dcMatch[1].trim() : undefined

  const packages = new Set<string>()
  const pkgRe = /\\usepackage(?:\[[^\]]*\])?\{([^}]+)\}/g
  let m: RegExpExecArray | null
  while ((m = pkgRe.exec(stripped)) !== null) {
    for (const part of m[1].split(',')) {
      const name = part.trim()
      if (name) packages.add(name)
    }
  }

  return { documentClass, packages: Array.from(packages) }
}
