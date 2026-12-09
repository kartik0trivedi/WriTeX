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
  const beginDoc = /\\begin\{document\}/.exec(docText)
  if (!beginDoc) return { preamble: docText, preambleEnd: docText.length }
  return { preamble: docText.slice(0, beginDoc.index), preambleEnd: beginDoc.index }
}

/**
 * Reads current Word/Presentation setup settings from a LaTeX document's preamble.
 */
export function parsePageSetup(docText: string): PageSetup {
  const { preamble } = getPreambleSlice(docText)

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

function insertInPreamble(source: string, line: string): string {
  const dc = /\\documentclass(?:\[[^\]]*\])?\{[^}]*\}[^\n]*\n?/.exec(source)
  if (dc) {
    const insertAt = dc.index + dc[0].length
    const prefix = source.slice(0, insertAt)
    const suffix = source.slice(insertAt)
    const needsNl = prefix.endsWith('\n') ? '' : '\n'
    return `${prefix}${needsNl}${line}\n${suffix}`
  }
  return `${line}\n${source}`
}

/**
 * Losslessly updates the LaTeX preamble to reflect the chosen PageSetup,
 * preserving all other user packages, custom macros, and document content.
 * If the document has no `\documentclass` yet, wraps the existing text in an article preamble first.
 */
export function applyPageSetup(docText: string, next: PageSetup): string {
  let workingText = docText
  if (!/\\documentclass(?:\[[^\]]*\])?\{[^}]*\}/.test(workingText)) {
    const trimmed = workingText.trim()
    workingText = `\\documentclass[${next.paperSize}, ${next.fontSize}]{article}\n\\usepackage{amsmath, amssymb}\n\\usepackage{graphicx}\n\\usepackage{hyperref}\n\n\\begin{document}\n\n${trimmed}\n\n\\end{document}\n`
  }

  const { preamble, preambleEnd } = getPreambleSlice(workingText)
  let updatedPreamble = preamble

  const docClassRe = /\\documentclass(?:\[([^\]]*)\])?\{([^}]*)\}/
  const docClassMatch = docClassRe.exec(updatedPreamble)

  // Presentation (Beamer) mode — only touch aspectratio & \usetheme, never inject geometry
  if (next.isPresentation && docClassMatch && docClassMatch[2].trim() === 'beamer') {
    const existingOpts = docClassMatch[1]
      ? docClassMatch[1]
          .split(',')
          .map((o) => o.trim())
          .filter((o) => o && !o.startsWith('aspectratio='))
      : []
    const newOpts = [`aspectratio=${next.beamerAspect}`, ...existingOpts]
    updatedPreamble = updatedPreamble.replace(
      docClassRe,
      `\\documentclass[${newOpts.join(', ')}]{beamer}`
    )

    updatedPreamble = updatedPreamble.replace(/^[ \t]*\\usetheme\{[^}]*\}[ \t]*\n?/gm, '')
    if (next.beamerTheme !== 'default') {
      updatedPreamble = insertInPreamble(updatedPreamble, `\\usetheme{${next.beamerTheme}}`)
    }
    return updatedPreamble + workingText.slice(preambleEnd)
  }

  // Standard Document mode
  if (docClassMatch) {
    const existingOpts = docClassMatch[1]
      ? docClassMatch[1]
          .split(',')
          .map((o) => o.trim())
          .filter(Boolean)
      : []

    const filtered = existingOpts.filter(
      (o) => !PAPER_SIZES.has(o) && !FONT_SIZES.has(o) && o !== 'onecolumn' && o !== 'twocolumn'
    )

    const newOpts: string[] = [next.paperSize, next.fontSize]
    if (next.columns === 'twocolumn') newOpts.push('twocolumn')
    newOpts.push(...filtered)

    const replacement = `\\documentclass[${newOpts.join(', ')}]{${docClassMatch[2]}}`
    updatedPreamble = updatedPreamble.replace(docClassRe, replacement)
  }

  // Update or insert \usepackage[...]{geometry}
  const geoRe = /\\usepackage(?:\[([^\]]*)\])?\{geometry\}/
  const geoMatch = geoRe.exec(updatedPreamble)
  if (next.margins !== 'default') {
    const marginVal = MARGIN_VALUES[next.margins]
    if (geoMatch) {
      const existing = geoMatch[1]
        ? geoMatch[1]
            .split(',')
            .map((o) => o.trim())
            .filter(Boolean)
        : []
      const filtered = existing.filter(
        (o) => !PAPER_SIZES.has(o) && !/^margin\s*=/.test(o)
      )
      const newOpts = [next.paperSize, `margin=${marginVal}`, ...filtered]
      updatedPreamble = updatedPreamble.replace(
        geoRe,
        `\\usepackage[${newOpts.join(', ')}]{geometry}`
      )
    } else {
      updatedPreamble = insertInPreamble(
        updatedPreamble,
        `\\usepackage[${next.paperSize}, margin=${marginVal}]{geometry}`
      )
    }
  } else if (geoMatch && geoMatch[1]) {
    const existing = geoMatch[1]
      .split(',')
      .map((o) => o.trim())
      .filter((o) => o && !PAPER_SIZES.has(o) && !/^margin\s*=/.test(o))
    const newOpts = [next.paperSize, ...existing]
    updatedPreamble = updatedPreamble.replace(
      geoRe,
      `\\usepackage[${newOpts.join(', ')}]{geometry}`
    )
  }

  // Update or insert line spacing (setspace)
  updatedPreamble = updatedPreamble.replace(
    /^[ \t]*\\(?:singlespacing|onehalfspacing|doublespacing|setstretch\{[^}]*\})[ \t]*\n?/gm,
    ''
  )

  if (next.lineSpacing !== 'single') {
    const spacingCmd =
      next.lineSpacing === 'double'
        ? '\\doublespacing'
        : next.lineSpacing === '1.5'
          ? '\\onehalfspacing'
          : '\\setstretch{1.15}'

    if (/\\usepackage(?:\[[^\]]*\])?\{setspace\}/.test(updatedPreamble)) {
      updatedPreamble = updatedPreamble.replace(
        /(\\usepackage(?:\[[^\]]*\])?\{setspace\}[^\n]*\n?)/,
        `$1${spacingCmd}\n`
      )
    } else {
      updatedPreamble = insertInPreamble(
        updatedPreamble,
        `\\usepackage{setspace}\n${spacingCmd}`
      )
    }
  }

  // Update or insert footnote numbering style (\renewcommand{\thefootnote}{...})
  updatedPreamble = updatedPreamble.replace(
    /^[ \t]*\\renewcommand\*?\{\\thefootnote\}\{[^}]*\{footnote\}\}[ \t]*(?:%[^\n]*)?\n?/gm,
    ''
  )
  if (next.footnoteStyle !== 'arabic') {
    updatedPreamble = insertInPreamble(
      updatedPreamble,
      `\\renewcommand{\\thefootnote}{\\${next.footnoteStyle}{footnote}}`
    )
  }

  return updatedPreamble + workingText.slice(preambleEnd)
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
