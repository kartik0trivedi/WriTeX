import { maskComments } from './layout'

export type PaperSize = 'letterpaper' | 'a4paper' | 'a5paper' | 'legalpaper'
export type FontSize = '10pt' | '11pt' | '12pt'
export type MarginPreset = 'default' | 'normal' | 'narrow' | 'wide'
export type ColumnLayout = 'onecolumn' | 'twocolumn'
export type LineSpacing = 'single' | '1.15' | '1.5' | 'double'
export type FootnoteStyle = 'arabic' | 'roman' | 'Roman' | 'alph' | 'Alph' | 'fnsymbol'
export type BeamerAspect = '169' | '43'
export type BeamerTheme = 'Madrid' | 'Boadilla' | 'Warsaw' | 'Singapore' | 'default'

export interface PageSetup {
  hasPreamble: boolean
  isPresentation: boolean
  paperSize: PaperSize
  fontSize: FontSize
  margins: MarginPreset
  columns: ColumnLayout
  lineSpacing: LineSpacing
  footnoteStyle: FootnoteStyle
  beamerAspect: BeamerAspect
  beamerTheme: BeamerTheme
}

const PAPER_SIZES = new Set<string>(['letterpaper', 'a4paper', 'a5paper', 'legalpaper'])
const FONT_SIZES = new Set<string>(['10pt', '11pt', '12pt'])
const BEAMER_THEMES = new Set<string>(['Madrid', 'Boadilla', 'Warsaw', 'Singapore', 'default'])
const MARGIN_VALUES: Record<Exclude<MarginPreset, 'default'>, string> = {
  normal: '1in',
  narrow: '0.5in',
  wide: '1.5in',
}

function getPreambleSlice(docText: string): { preamble: string; preambleEnd: number } {
  const beginDoc = execOutsideComments(/\\begin\{document\}/, docText)
  if (!beginDoc) return { preamble: docText, preambleEnd: docText.length }
  return { preamble: docText.slice(0, beginDoc.index), preambleEnd: beginDoc.index }
}

/**
 * Reads current Word/Presentation setup settings from a LaTeX document's preamble.
 */
export function parsePageSetup(docText: string): PageSetup {
  const preamble = maskComments(getPreambleSlice(docText).preamble)

  let hasPreamble = false
  let isPresentation = false
  let paperSize: PaperSize = 'letterpaper'
  let fontSize: FontSize = '10pt'
  let margins: MarginPreset = 'default'
  let columns: ColumnLayout = 'onecolumn'
  let lineSpacing: LineSpacing = 'single'
  let footnoteStyle: FootnoteStyle = 'arabic'
  let beamerAspect: BeamerAspect = '43'
  let beamerTheme: BeamerTheme = 'default'

  const docClassMatch = /\\documentclass(?:\[([^\]]*)\])?\{([^}]*)\}/.exec(preamble)
  if (docClassMatch) {
    hasPreamble = true
    const docClass = docClassMatch[2].trim()
    isPresentation = docClass === 'beamer'

    if (docClassMatch[1]) {
      const opts = docClassMatch[1].split(',').map((o) => o.trim())
      for (const opt of opts) {
        if (PAPER_SIZES.has(opt)) paperSize = opt as PaperSize
        if (FONT_SIZES.has(opt)) fontSize = opt as FontSize
        if (opt === 'twocolumn') columns = 'twocolumn'
        if (opt === 'aspectratio=169') beamerAspect = '169'
        if (opt === 'aspectratio=43') beamerAspect = '43'
      }
    }
  }

  const themeMatch = /\\usetheme\{([^}]+)\}/.exec(preamble)
  if (themeMatch && BEAMER_THEMES.has(themeMatch[1].trim())) {
    beamerTheme = themeMatch[1].trim() as BeamerTheme
  }

  const geoMatch = /\\usepackage(?:\[([^\]]*)\])?\{geometry\}/.exec(preamble)
  if (geoMatch && geoMatch[1]) {
    const opts = geoMatch[1].split(',').map((o) => o.trim())
    for (const opt of opts) {
      if (PAPER_SIZES.has(opt)) paperSize = opt as PaperSize
      const m = /^margin\s*=\s*(.+)$/.exec(opt)
      if (m) {
        const val = m[1].trim().toLowerCase()
        if (val === '1in' || val === '2.54cm') margins = 'normal'
        else if (val === '0.5in' || val === '1.27cm') margins = 'narrow'
        else if (val === '1.5in' || val === '3.81cm') margins = 'wide'
      }
    }
  }

  if (/\\doublespacing\b/.test(preamble)) {
    lineSpacing = 'double'
  } else if (/\\onehalfspacing\b/.test(preamble)) {
    lineSpacing = '1.5'
  } else if (/\\setstretch\{1\.15\}/.test(preamble)) {
    lineSpacing = '1.15'
  }

  const fnMatch =
    /\\renewcommand\*?\{\\thefootnote\}\{\\(arabic|roman|Roman|alph|Alph|fnsymbol)\{footnote\}\}/.exec(
      preamble
    )
  if (fnMatch) {
    footnoteStyle = fnMatch[1] as FootnoteStyle
  }

  return {
    hasPreamble,
    isPresentation,
    paperSize,
    fontSize,
    margins,
    columns,
    lineSpacing,
    footnoteStyle,
    beamerAspect,
    beamerTheme,
  }
}

const DOC_CLASS_RE = /\\documentclass(?:\[([^\]]*)\])?\{([^}]*)\}/
const GEOMETRY_RE = /\\usepackage(?:\[([^\]]*)\])?\{geometry\}/
/** Geometry options that set margins, which a margin preset replaces. */
const MARGIN_OPTION_RE =
  /^(?:margin|[hv]margin|left|right|top|bottom|inner|outer|lmargin|rmargin|tmargin|bmargin)\s*=/

const splitOptions = (options: string | undefined): string[] =>
  (options ?? '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean)

/** Like `re.exec(text)`, but skips anything in a `%` comment. Offsets match `text`. */
function execOutsideComments(re: RegExp, text: string): RegExpExecArray | null {
  return re.exec(maskComments(text))
}

function replaceRange(text: string, from: number, length: number, insert: string): string {
  return text.slice(0, from) + insert + text.slice(from + length)
}

function insertInPreamble(source: string, line: string): string {
  const dc = execOutsideComments(/\\documentclass(?:\[[^\]]*\])?\{[^}]*\}[^\n]*\n?/, source)
  if (dc) {
    const insertAt = dc.index + dc[0].length
    const prefix = source.slice(0, insertAt)
    const suffix = source.slice(insertAt)
    const needsNl = prefix.endsWith('\n') ? '' : '\n'
    return `${prefix}${needsNl}${line}\n${suffix}`
  }
  return `${line}\n${source}`
}

/** Removes whole-line commands, but not ones in comments or inside the user's own definitions. */
function removeTopLevel(preamble: string, re: RegExp): string {
  const masked = maskComments(preamble)
  let out = ''
  let pos = 0
  let depth = 0
  let scanned = 0
  for (const m of masked.matchAll(re)) {
    for (; scanned < m.index; scanned++) {
      if (masked[scanned] === '\\') scanned++
      else if (masked[scanned] === '{') depth++
      else if (masked[scanned] === '}') depth--
    }
    if (depth > 0) continue
    out += preamble.slice(pos, m.index)
    pos = m.index + m[0].length
  }
  return out + preamble.slice(pos)
}

/**
 * Updates the LaTeX preamble with the settings in `next` that differ from the document's own,
 * and leaves everything else as the author wrote it.
 * If the document has no `\documentclass` yet, wraps the existing text in an article preamble first.
 */
export function applyPageSetup(docText: string, next: PageSetup): string {
  let workingText = docText
  if (!execOutsideComments(DOC_CLASS_RE, workingText)) {
    const trimmed = workingText.trim()
    workingText = `\\documentclass[${next.paperSize}, ${next.fontSize}]{article}\n\\usepackage{amsmath, amssymb}\n\\usepackage{graphicx}\n\\usepackage{hyperref}\n\n\\begin{document}\n\n${trimmed}\n\n\\end{document}\n`
  }

  const current = parsePageSetup(workingText)
  const changed = (key: keyof PageSetup) => current[key] !== next[key]
  const { preamble, preambleEnd } = getPreambleSlice(workingText)
  const body = workingText.slice(preambleEnd)
  let updated = preamble

  const setClassOptions = (added: string[], isReplaced: (option: string) => boolean) => {
    const match = execOutsideComments(DOC_CLASS_RE, updated)
    if (!match) return
    const options = [...added, ...splitOptions(match[1]).filter((o) => !isReplaced(o))]
    const list = options.length > 0 ? `[${options.join(', ')}]` : ''
    updated = replaceRange(updated, match.index, match[0].length, `\\documentclass${list}{${match[2]}}`)
  }

  // Presentation (Beamer) mode — only touch aspectratio & \usetheme, never inject geometry
  if (next.isPresentation && current.isPresentation) {
    if (changed('beamerAspect')) {
      setClassOptions([`aspectratio=${next.beamerAspect}`], (o) => o.startsWith('aspectratio='))
    }
    if (changed('beamerTheme')) {
      updated = removeTopLevel(updated, /^[ \t]*\\usetheme(?:\[[^\]]*\])?\{[^}]*\}[ \t]*\n?/gm)
      if (next.beamerTheme !== 'default') {
        updated = insertInPreamble(updated, `\\usetheme{${next.beamerTheme}}`)
      }
    }
    return updated + body
  }

  // Standard Document mode
  const classOptions: string[] = []
  if (changed('paperSize')) classOptions.push(next.paperSize)
  if (changed('fontSize')) classOptions.push(next.fontSize)
  if (changed('columns') && next.columns === 'twocolumn') classOptions.push('twocolumn')
  if (changed('paperSize') || changed('fontSize') || changed('columns')) {
    setClassOptions(
      classOptions,
      (o) =>
        (changed('paperSize') && PAPER_SIZES.has(o)) ||
        (changed('fontSize') && FONT_SIZES.has(o)) ||
        (changed('columns') && (o === 'onecolumn' || o === 'twocolumn'))
    )
  }

  // Update or insert \usepackage[...]{geometry}
  const geometry = execOutsideComments(GEOMETRY_RE, updated)
  const margin = next.margins === 'default' ? [] : [`margin=${MARGIN_VALUES[next.margins]}`]
  if (geometry) {
    const existing = splitOptions(geometry[1])
    const paper = changed('paperSize') && existing.some((o) => PAPER_SIZES.has(o))
    if (paper || changed('margins')) {
      const options = [
        ...(paper ? [next.paperSize] : []),
        ...(changed('margins') ? margin : []),
        ...existing.filter(
          (o) => !(paper && PAPER_SIZES.has(o)) && !(changed('margins') && MARGIN_OPTION_RE.test(o))
        ),
      ]
      const list = options.length > 0 ? `[${options.join(', ')}]` : ''
      updated = replaceRange(updated, geometry.index, geometry[0].length, `\\usepackage${list}{geometry}`)
    }
  } else if (changed('margins') && margin.length > 0) {
    const options = changed('paperSize') ? [next.paperSize, ...margin] : margin
    updated = insertInPreamble(updated, `\\usepackage[${options.join(', ')}]{geometry}`)
  }

  // Update or insert line spacing (setspace)
  if (changed('lineSpacing')) {
    updated = removeTopLevel(
      updated,
      /^[ \t]*\\(?:singlespacing|onehalfspacing|doublespacing|setstretch\{[^}]*\})(?![a-zA-Z])[ \t]*\n?/gm
    )
    if (next.lineSpacing !== 'single') {
      const command =
        next.lineSpacing === 'double'
          ? '\\doublespacing'
          : next.lineSpacing === '1.5'
            ? '\\onehalfspacing'
            : '\\setstretch{1.15}'
      const setspace = execOutsideComments(/\\usepackage(?:\[[^\]]*\])?\{setspace\}[^\n]*\n?/, updated)
      if (setspace) {
        const at = setspace.index + setspace[0].length
        const newline = setspace[0].endsWith('\n') ? '' : '\n'
        updated = replaceRange(updated, at, 0, `${newline}${command}\n`)
      } else {
        updated = insertInPreamble(updated, `\\usepackage{setspace}\n${command}`)
      }
    }
  }

  // Update or insert footnote numbering style (\renewcommand{\thefootnote}{...})
  if (changed('footnoteStyle')) {
    updated = removeTopLevel(
      updated,
      /^[ \t]*\\renewcommand\*?\{\\thefootnote\}\{[^}]*\{footnote\}\}[ \t]*\n?/gm
    )
    if (next.footnoteStyle !== 'arabic') {
      updated = insertInPreamble(
        updated,
        `\\renewcommand{\\thefootnote}{\\${next.footnoteStyle}{footnote}}`
      )
    }
  }

  return updated + body
}

const FNSYMBOLS = ['*', '†', '‡', '§', '¶', '‖', '**', '††', '‡‡']

function toRoman(num: number): string {
  const table: Array<[number, string]> = [
    [1000, 'm'],
    [900, 'cm'],
    [500, 'd'],
    [400, 'cd'],
    [100, 'c'],
    [90, 'xc'],
    [50, 'l'],
    [40, 'xl'],
    [10, 'x'],
    [9, 'ix'],
    [5, 'v'],
    [4, 'iv'],
    [1, 'i'],
  ]
  let n = Math.max(1, Math.floor(num))
  let out = ''
  for (const [val, sym] of table) {
    while (n >= val) {
      out += sym
      n -= val
    }
  }
  return out
}

export function formatFootnoteMarker(index: number, style: FootnoteStyle): string {
  const n = Math.max(1, Math.floor(index))
  switch (style) {
    case 'roman':
      return toRoman(n)
    case 'Roman':
      return toRoman(n).toUpperCase()
    case 'alph':
      return String.fromCharCode(97 + ((n - 1) % 26))
    case 'Alph':
      return String.fromCharCode(65 + ((n - 1) % 26))
    case 'fnsymbol':
      return FNSYMBOLS[(n - 1) % FNSYMBOLS.length]
    default:
      return String(n)
  }
}

export function formatPageSetupSummary(setup: PageSetup): string {
  if (!setup.hasPreamble) {
    return 'No document setup · Initialize…'
  }
  if (setup.isPresentation) {
    const aspect = setup.beamerAspect === '169' ? '16:9' : '4:3'
    return `Slides · ${aspect} · ${setup.beamerTheme}`
  }

  const paperLabels: Record<PaperSize, string> = {
    letterpaper: 'Letter',
    a4paper: 'A4',
    a5paper: 'A5',
    legalpaper: 'Legal',
  }
  const marginLabels: Record<MarginPreset, string> = {
    default: 'Default margins',
    normal: '1 in margins',
    narrow: '0.5 in margins',
    wide: '1.5 in margins',
  }
  const parts = [paperLabels[setup.paperSize], setup.fontSize, marginLabels[setup.margins]]
  if (setup.columns === 'twocolumn') parts.push('2-col')
  return parts.join(' · ')
}
