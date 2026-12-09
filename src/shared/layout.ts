/**
 * Layout scanner shared by the visual editor (webview), the WriTeX sidebar and tests.
 *
 * It finds the layout commands that the visual canvas normally swallows (spacing,
 * page breaks, indentation, alignment, size switches, labels), the paragraph
 * defaults set in the preamble, and the bibliography style. All offsets are in
 * LF-normalised document text, matching the CodeMirror document in the webview.
 */
import type { TextChange } from './messages'

export type LayoutCategory = 'spacing' | 'break' | 'indent' | 'align' | 'size' | 'label'

export const LAYOUT_CATEGORIES: LayoutCategory[] = [
  'spacing',
  'break',
  'indent',
  'align',
  'size',
  'label',
]

export const LAYOUT_CATEGORY_LABELS: Record<LayoutCategory, string> = {
  spacing: 'Spacing',
  break: 'Breaks',
  indent: 'Indent',
  align: 'Align',
  size: 'Size',
  label: 'Labels',
}

export const LAYOUT_CATEGORY_GLYPHS: Record<LayoutCategory, string> = {
  spacing: '↕',
  break: '⤓',
  indent: '¶',
  align: '≡',
  size: 'Aa',
  label: '#',
}

export interface ArgSpan {
  from: number
  to: number
  /** Text between the braces. */
  text: string
}

export interface LayoutItem {
  id: string
  category: LayoutCategory
  /** Command as written, e.g. `\vspace*`, `\small`, `\begin{center}`. */
  command: string
  /** Whole command including arguments. */
  from: number
  to: number
  /** 1-based line number. */
  line: number
  /** First required argument, when the command takes one (`\vspace{…}`, `\label{…}`). */
  arg?: ArgSpan
  /** Index into `LayoutScan.sections` of the section this item sits in (-1 = before any). */
  section: number
  /** True when nothing but whitespace shares the line with the command. */
  alone: boolean
  /** Line bounds (start offset, end offset excluding the newline). */
  lineFrom: number
  lineTo: number
  /** True when a space directly follows the command. */
  trailingSpace: boolean
}

export interface SectionInfo {
  title: string
  level: number
  from: number
  line: number
}

export type PreambleKey = 'linespread' | 'parskip' | 'parindent'

export interface PreambleSetting {
  key: PreambleKey
  /** Value as written (`1.15`, `6pt`, `0pt`), or undefined when not set. */
  value?: string
  /** Range of the whole setting command when present. */
  from?: number
  to?: number
}

export interface PreambleInfo {
  /** Offset of `\begin{document}` (or 0 when the file has no preamble). */
  bodyStart: number
  /** Where new preamble lines are inserted (start of the `\begin{document}` line). */
  insertAt: number
  hasDocument: boolean
  documentClass?: string
  /** Base font size in pt from the class options (10 when unspecified). */
  fontSizePt: number
  packageCount: number
  settings: Record<PreambleKey, PreambleSetting>
}

export interface BibStyleInfo {
  value?: string
  from?: number
  to?: number
  /** Where `\bibliographystyle{}` can be inserted when absent (before `\bibliography{…}`). */
  insertAt?: number
  /** True when the document uses biblatex, where the style is a package option instead. */
  biblatex: boolean
}

export interface LayoutScan {
  /** Length of the scanned text. */
  length: number
  items: LayoutItem[]
  sections: SectionInfo[]
  preamble: PreambleInfo
  bibStyle: BibStyleInfo
}

// ---------------------------------------------------------------------------
// Text helpers

/** Replaces comments with spaces so offsets stay identical to the source. */
export function maskComments(text: string): string {
  let out = ''
  let i = 0
  while (i < text.length) {
    const ch = text[i]
    if (ch === '\\' && i + 1 < text.length) {
      out += text.slice(i, i + 2)
      i += 2
      continue
    }
    if (ch === '%') {
      const nl = text.indexOf('\n', i)
      const end = nl === -1 ? text.length : nl
      out += ' '.repeat(end - i)
      i = end
      continue
    }
    out += ch
    i += 1
  }
  return out
}

function lineStarts(text: string): number[] {
  const starts = [0]
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) starts.push(i + 1)
  }
  return starts
}

function lineOf(starts: number[], offset: number): number {
  let lo = 0
  let hi = starts.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (starts[mid] <= offset) lo = mid
    else hi = mid - 1
  }
  return lo + 1
}

/** Reads a balanced `{…}` group starting at `start` (whitespace before it is skipped). */
export function readBraceArg(text: string, start: number): ArgSpan | null {
  let i = start
  while (i < text.length && (text[i] === ' ' || text[i] === '\t')) i += 1
  if (text[i] !== '{') return null
  let depth = 0
  for (let j = i; j < text.length; j++) {
    const c = text[j]
    if (c === '\\') {
      j += 1
      continue
    }
    if (c === '{') depth += 1
    else if (c === '}') {
      depth -= 1
      if (depth === 0) return { from: i, to: j + 1, text: text.slice(i + 1, j) }
    }
  }
  return null
}

function readBracketArg(text: string, start: number): { from: number; to: number } | null {
  let i = start
  while (i < text.length && (text[i] === ' ' || text[i] === '\t')) i += 1
  if (text[i] !== '[') return null
  const close = text.indexOf(']', i)
  if (close === -1) return null
  return { from: i, to: close + 1 }
}

// ---------------------------------------------------------------------------
// Scanner

const SIZE_COMMANDS = [
  'tiny',
  'scriptsize',
  'footnotesize',
  'small',
  'normalsize',
  'large',
  'Large',
  'LARGE',
  'huge',
  'Huge',
]

const CATEGORY_OF: Record<string, LayoutCategory> = {
  vspace: 'spacing',
  'vspace*': 'spacing',
  hspace: 'spacing',
  'hspace*': 'spacing',
  addvspace: 'spacing',
  smallskip: 'spacing',
  medskip: 'spacing',
  bigskip: 'spacing',
  vfill: 'spacing',
  newpage: 'break',
  clearpage: 'break',
  cleardoublepage: 'break',
  pagebreak: 'break',
  noindent: 'indent',
  indent: 'indent',
  centering: 'align',
  raggedright: 'align',
  raggedleft: 'align',
  label: 'label',
}
for (const s of SIZE_COMMANDS) CATEGORY_OF[s] = 'size'

const ONE_ARG = new Set(['vspace', 'vspace*', 'hspace', 'hspace*', 'addvspace', 'label'])

const SECTION_LEVELS: Record<string, number> = {
  part: 0,
  chapter: 0,
  section: 1,
  subsection: 2,
  subsubsection: 3,
}

export function scanLayout(text: string): LayoutScan {
  const masked = maskComments(text)
  const starts = lineStarts(text)

  const beginDoc = /\\begin\s*\{document\}/.exec(masked)
  const hasDocument = Boolean(beginDoc)
  const bodyStart = beginDoc ? beginDoc.index : 0
  const bodyScanFrom = beginDoc ? beginDoc.index + beginDoc[0].length : 0
  const endDoc = /\\end\s*\{document\}/.exec(masked)
  const bodyEnd = endDoc ? endDoc.index : text.length

  // Sections
  const sections: SectionInfo[] = []
  const secRe = /\\(part|chapter|section|subsection|subsubsection)\*?(?![a-zA-Z])/g
  secRe.lastIndex = bodyScanFrom
  let m: RegExpExecArray | null
  while ((m = secRe.exec(masked)) !== null && m.index < bodyEnd) {
    let after = m.index + m[0].length
    const opt = readBracketArg(masked, after)
    if (opt) after = opt.to
    const arg = readBraceArg(text, after)
    if (!arg) continue
    sections.push({
      title: arg.text.replace(/\\[a-zA-Z]+\*?\{([^}]*)\}/g, '$1').replace(/\s+/g, ' ').trim(),
      level: SECTION_LEVELS[m[1]],
      from: m.index,
      line: lineOf(starts, m.index),
    })
  }

  const sectionIndexAt = (offset: number): number => {
    let idx = -1
    for (let i = 0; i < sections.length; i++) {
      if (sections[i].from <= offset) idx = i
      else break
    }
    return idx
  }

  const lineInfo = (from: number, to: number) => {
    const lineFrom = starts[lineOf(starts, from) - 1]
    const nl = text.indexOf('\n', to)
    const lineTo = nl === -1 ? text.length : nl
    return {
      lineFrom,
      lineTo,
      alone: masked.slice(lineFrom, from).trim() === '' && masked.slice(to, lineTo).trim() === '',
      trailingSpace: text[to] === ' ',
    }
  }

  // Layout commands
  const items: LayoutItem[] = []
  const cmdRe = /\\([a-zA-Z]+\*?)/g
  cmdRe.lastIndex = bodyScanFrom
  while ((m = cmdRe.exec(masked)) !== null && m.index < bodyEnd) {
    // `\\noindent` is a line break followed by the word "noindent", not a command
    let slashes = 0
    for (let k = m.index - 1; k >= 0 && masked[k] === '\\'; k--) slashes += 1
    if (slashes % 2 === 1) continue
    let name = m[1]
    let category = CATEGORY_OF[name]
    if (!category && name.endsWith('*')) {
      // `\small*` is not a thing; only keep the star for commands that define one
      const bare = name.slice(0, -1)
      if (CATEGORY_OF[bare]) {
        name = bare
        category = CATEGORY_OF[bare]
        cmdRe.lastIndex = m.index + 1 + bare.length
      }
    }
    if (name === 'begin') {
      const arg = readBraceArg(masked, m.index + m[0].length)
      const env = arg?.text.trim()
      if (arg && (env === 'center' || env === 'flushleft' || env === 'flushright')) {
        items.push({
          id: `${m.index}:begin-${env}`,
          category: 'align',
          command: `\\begin{${env}}`,
          from: m.index,
          to: arg.to,
          line: lineOf(starts, m.index),
          section: sectionIndexAt(m.index),
          ...lineInfo(m.index, arg.to),
        })
      }
      continue
    }
    if (!category) continue

    let to = m.index + 1 + name.length
    let arg: ArgSpan | undefined
    if (ONE_ARG.has(name)) {
      const a = readBraceArg(text, to)
      if (!a) continue
      arg = { from: a.from, to: a.to, text: a.text }
      to = a.to
    } else if (name === 'pagebreak') {
      const opt = readBracketArg(masked, to)
      if (opt) to = opt.to
    }

    items.push({
      id: `${m.index}:${name}`,
      category,
      command: `\\${name}`,
      from: m.index,
      to,
      line: lineOf(starts, m.index),
      arg,
      section: sectionIndexAt(m.index),
      ...lineInfo(m.index, to),
    })
  }

  return {
    length: text.length,
    items,
    sections,
    preamble: scanPreamble(text, masked, hasDocument, bodyStart, starts),
    bibStyle: scanBibStyle(text, masked),
  }
}

function scanPreamble(
  text: string,
  masked: string,
  hasDocument: boolean,
  bodyStart: number,
  starts: number[]
): PreambleInfo {
  const pre = hasDocument ? masked.slice(0, bodyStart) : ''
  const dc = /\\documentclass\s*(?:\[([^\]]*)\])?\s*\{([^}]+)\}/.exec(pre)
  const sizeOpt = dc?.[1] ? /(\d+(?:\.\d+)?)pt/.exec(dc[1]) : null
  const fontSizePt = sizeOpt ? Number.parseFloat(sizeOpt[1]) : 10

  let packageCount = 0
  const pkgRe = /\\usepackage\s*(?:\[[^\]]*\])?\s*\{([^}]+)\}/g
  let m: RegExpExecArray | null
  while ((m = pkgRe.exec(pre)) !== null) {
    packageCount += m[1].split(',').filter((p) => p.trim()).length
  }

  const settings: Record<PreambleKey, PreambleSetting> = {
    linespread: { key: 'linespread' },
    parskip: { key: 'parskip' },
    parindent: { key: 'parindent' },
  }

  const ls = /\\linespread\s*\{([^}]*)\}/.exec(pre)
  const stretch = /\\renewcommand\s*\{?\\baselinestretch\}?\s*\{([^}]*)\}/.exec(pre)
  const setstretch = /\\setstretch\s*\{([^}]*)\}/.exec(pre)
  const named = /\\(singlespacing|onehalfspacing|doublespacing)(?![a-zA-Z])/.exec(pre)
  const lsHit = ls ?? stretch ?? setstretch
  if (lsHit) {
    settings.linespread = {
      key: 'linespread',
      value: lsHit[1].trim(),
      from: lsHit.index,
      to: lsHit.index + lsHit[0].length,
    }
  } else if (named) {
    const map: Record<string, string> = {
      singlespacing: '1',
      onehalfspacing: '1.5',
      doublespacing: '2',
    }
    settings.linespread = {
      key: 'linespread',
      value: map[named[1]],
      from: named.index,
      to: named.index + named[0].length,
    }
  }

  for (const key of ['parskip', 'parindent'] as const) {
    const re = new RegExp(`\\\\setlength\\s*\\{?\\\\${key}\\}?\\s*\\{([^}]*)\\}`)
    const hit = re.exec(pre)
    if (hit) {
      settings[key] = {
        key,
        value: hit[1].trim(),
        from: hit.index,
        to: hit.index + hit[0].length,
      }
    }
  }

  const insertAt = hasDocument ? starts[lineOf(starts, bodyStart) - 1] : 0
  void text
  return {
    bodyStart,
    insertAt,
    hasDocument,
    documentClass: dc?.[2]?.trim(),
    fontSizePt,
    packageCount,
    settings,
  }
}

function scanBibStyle(text: string, masked: string): BibStyleInfo {
  const biblatex = /\\usepackage\s*(?:\[[^\]]*\])?\s*\{[^}]*\bbiblatex\b[^}]*\}/.test(masked)
  const style = /\\bibliographystyle\s*\{([^}]*)\}/.exec(masked)
  if (style) {
    return {
      value: text.slice(style.index, style.index + style[0].length).replace(/^[^{]*\{|\}$/g, '').trim(),
      from: style.index,
      to: style.index + style[0].length,
      biblatex,
    }
  }
  const bib = /\\bibliography\s*\{/.exec(masked)
  return { insertAt: bib ? bib.index : undefined, biblatex }
}

// ---------------------------------------------------------------------------
// Lengths

export type LengthUnit = 'pt' | 'em' | 'ex' | 'cm' | 'mm' | 'in' | 'bp' | 'baselineskip'

export interface Length {
  value: number
  unit: LengthUnit
}

export const EDITABLE_UNITS: LengthUnit[] = ['em', 'pt', 'baselineskip']

export const SKIP_AMOUNTS_PT: Record<string, number> = {
  '\\smallskip': 3,
  '\\medskip': 6,
  '\\bigskip': 12,
}

export function parseLength(raw: string): Length | null {
  const s = raw.trim()
  const bs = /^(-?\d*\.?\d*)\s*\\baselineskip$/.exec(s)
  if (bs) {
    const num = bs[1] === '' || bs[1] === '-' ? (bs[1] === '-' ? -1 : 1) : Number.parseFloat(bs[1])
    return Number.isFinite(num) ? { value: num, unit: 'baselineskip' } : null
  }
  const m = /^(-?\d*\.?\d+)\s*(pt|em|ex|cm|mm|in|bp)$/.exec(s)
  if (!m) return null
  return { value: Number.parseFloat(m[1]), unit: m[2] as LengthUnit }
}

function trimNumber(n: number): string {
  const rounded = Math.round(n * 1000) / 1000
  return String(Object.is(rounded, -0) ? 0 : rounded)
}

export function formatLength(len: Length): string {
  if (len.unit === 'baselineskip') {
    if (len.value === 1) return '\\baselineskip'
    if (len.value === -1) return '-\\baselineskip'
    return `${trimNumber(len.value)}\\baselineskip`
  }
  return `${trimNumber(len.value)}${len.unit}`
}

export function lengthToPt(len: Length, fontSizePt = 10): number {
  switch (len.unit) {
    case 'pt':
      return len.value
    case 'em':
      return len.value * fontSizePt
    case 'ex':
      return len.value * fontSizePt * 0.43
    case 'cm':
      return len.value * 28.4528
    case 'mm':
      return len.value * 2.84528
    case 'in':
      return len.value * 72.27
    case 'bp':
      return len.value * 1.00375
    case 'baselineskip':
      return len.value * fontSizePt * 1.2
  }
}

export function convertLength(len: Length, unit: LengthUnit, fontSizePt = 10): Length {
  if (len.unit === unit) return len
  const pt = lengthToPt(len, fontSizePt)
  const one = lengthToPt({ value: 1, unit }, fontSizePt)
  const raw = pt / one
  const step = unitStep(unit)
  return { value: Math.round(raw / step) * step, unit }
}

export function unitStep(unit: LengthUnit): number {
  switch (unit) {
    case 'pt':
    case 'bp':
      return 1
    case 'em':
    case 'baselineskip':
      return 0.25
    case 'ex':
      return 0.5
    case 'cm':
      return 0.1
    case 'mm':
      return 1
    case 'in':
      return 0.05
  }
}

/** Unit used most often by the document's spacing commands (defaults to em). */
export function dominantUnit(scan: LayoutScan): LengthUnit {
  const counts = new Map<LengthUnit, number>()
  for (const item of scan.items) {
    if (item.category !== 'spacing' || !item.arg) continue
    const len = parseLength(item.arg.text)
    if (len) counts.set(len.unit, (counts.get(len.unit) ?? 0) + 1)
  }
  let best: LengthUnit = 'em'
  let bestCount = 0
  for (const [unit, count] of counts) {
    if (count > bestCount) {
      best = unit
      bestCount = count
    }
  }
  return best
}

// ---------------------------------------------------------------------------
// Edit builders (pure: return the TextChange to apply)

export function replaceItemArg(item: LayoutItem, newArgText: string): TextChange | null {
  if (!item.arg) return null
  return { from: item.arg.from + 1, to: item.arg.to - 1, insert: newArgText }
}

export function replaceItem(item: LayoutItem, insert: string): TextChange {
  return { from: item.from, to: item.to, insert }
}

/** Removes a layout command together with a trailing space, or its whole line when alone on it. */
export function removeItem(item: LayoutItem, docLength: number): TextChange {
  if (item.alone) {
    const to = item.lineTo < docLength ? item.lineTo + 1 : item.lineTo
    return { from: item.lineFrom, to, insert: '' }
  }
  return { from: item.from, to: item.trailingSpace ? item.to + 1 : item.to, insert: '' }
}

export function setVspaceStar(item: LayoutItem, starred: boolean): TextChange | null {
  if (!item.arg) return null
  const base = item.command.replace(/\*$/, '')
  return { from: item.from, to: item.arg.from, insert: starred ? `${base}*` : base }
}

export function preambleSettingChange(
  info: PreambleInfo,
  key: PreambleKey,
  value: string | null
): TextChange | null {
  const current = info.settings[key]
  const command =
    value === null
      ? ''
      : key === 'linespread'
        ? `\\linespread{${value}}`
        : `\\setlength{\\${key}}{${value}}`
  if (current.from !== undefined && current.to !== undefined) {
    return { from: current.from, to: current.to, insert: command }
  }
  if (value === null || !info.hasDocument) return null
  return { from: info.insertAt, to: info.insertAt, insert: `${command}\n` }
}

export function bibStyleChange(info: BibStyleInfo, style: string): TextChange | null {
  if (info.from !== undefined && info.to !== undefined) {
    return { from: info.from, to: info.to, insert: `\\bibliographystyle{${style}}` }
  }
  if (info.insertAt !== undefined) {
    return { from: info.insertAt, to: info.insertAt, insert: `\\bibliographystyle{${style}}\n` }
  }
  return null
}

/** Finds the item the cursor is in (or the nearest one ending right before it on the same line). */
export function itemAtOffset(items: LayoutItem[], offset: number): LayoutItem | undefined {
  return items.find((item) => offset >= item.from && offset <= item.to)
}

/** Category of a layout command name such as `\vspace*` or `\small` (undefined when not a layout command). */
export function layoutCategoryOfCommand(command: string): LayoutCategory | undefined {
  return CATEGORY_OF[command.replace(/^\\/, '')]
}

export interface MarkerState {
  enabled: boolean
  hidden: LayoutCategory[]
}

export const DEFAULT_MARKER_STATE: MarkerState = { enabled: true, hidden: [] }
