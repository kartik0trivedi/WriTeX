import type {
  ColumnLayout,
  FontSize,
  FootnoteStyle,
  LineSpacing,
  MarginPreset,
  PageSetup,
  PaperSize,
} from './pageSetup'

const PAPER_TO_TYPST: Record<PaperSize, string> = {
  letterpaper: 'us-letter',
  a4paper: 'a4',
  a5paper: 'a5',
  legalpaper: 'us-legal',
}

const TYPST_TO_PAPER: Record<string, PaperSize> = {
  'us-letter': 'letterpaper',
  a4: 'a4paper',
  a5: 'a5paper',
  'us-legal': 'legalpaper',
}

const MARGIN_TO_TYPST: Record<Exclude<MarginPreset, 'default'>, string> = {
  normal: '1in',
  narrow: '0.5in',
  wide: '1.5in',
}

const LEADING_TO_TYPST: Record<LineSpacing, string> = {
  single: '0.65em',
  '1.15': '0.85em',
  '1.5': '1.15em',
  double: '1.5em',
}

const FOOTNOTE_TO_TYPST: Record<FootnoteStyle, string> = {
  arabic: '1',
  roman: 'i',
  Roman: 'I',
  alph: 'a',
  Alph: 'A',
  fnsymbol: '*',
}

const TYPST_TO_FOOTNOTE: Record<string, FootnoteStyle> = {
  '1': 'arabic',
  i: 'roman',
  I: 'Roman',
  a: 'alph',
  A: 'Alph',
  '*': 'fnsymbol',
}

export function parseTypstPageSetup(text: string): PageSetup {
  let paperSize: PaperSize = 'letterpaper'
  let fontSize: FontSize = '11pt'
  let margins: MarginPreset = 'default'
  let columns: ColumnLayout = 'onecolumn'
  let lineSpacing: LineSpacing = 'single'
  let footnoteStyle: FootnoteStyle = 'arabic'

  const paperMatch = /#set\s+page\([^)]*paper:\s*"([^"]+)"/.exec(text)
  if (paperMatch && TYPST_TO_PAPER[paperMatch[1]]) {
    paperSize = TYPST_TO_PAPER[paperMatch[1]]
  }

  const marginMatch = /#set\s+page\([^)]*margin:\s*([0-9.]+in)/.exec(text)
  if (marginMatch) {
    if (marginMatch[1] === '0.5in') margins = 'narrow'
    else if (marginMatch[1] === '1.5in') margins = 'wide'
    else if (marginMatch[1] === '1in') margins = 'normal'
  }

  const colMatch = /#set\s+page\([^)]*columns:\s*(\d+)/.exec(text)
  if (colMatch && Number(colMatch[1]) >= 2) {
    columns = 'twocolumn'
  }

  const sizeMatch = /#set\s+text\([^)]*size:\s*(10pt|11pt|12pt)/.exec(text)
  if (sizeMatch) {
    fontSize = sizeMatch[1] as FontSize
  }

  const leadMatch = /#set\s+par\([^)]*leading:\s*([0-9.]+em)/.exec(text)
  if (leadMatch) {
    const val = parseFloat(leadMatch[1])
    if (val >= 1.4) lineSpacing = 'double'
    else if (val >= 1.05) lineSpacing = '1.5'
    else if (val >= 0.8) lineSpacing = '1.15'
    else lineSpacing = 'single'
  }

  const fnMatch = /#set\s+footnote\([^)]*numbering:\s*"([^"]+)"/.exec(text)
  if (fnMatch && TYPST_TO_FOOTNOTE[fnMatch[1]]) {
    footnoteStyle = TYPST_TO_FOOTNOTE[fnMatch[1]]
  }

  return {
    hasPreamble: true,
    isPresentation: false,
    paperSize,
    fontSize,
    margins,
    columns,
    lineSpacing,
    footnoteStyle,
    beamerAspect: '169',
    beamerTheme: 'default',
  }
}

function upsertSetRule(text: string, rulePrefix: string, newLine: string | null): string {
  const re = new RegExp(`^#set\\s+${rulePrefix}\\([^\\n]*\\)\\n?`, 'm')
  if (re.test(text)) {
    return text.replace(re, newLine ? `${newLine}\n` : '')
  }
  if (!newLine) return text
  return `${newLine}\n${text}`
}

export function applyTypstPageSetup(text: string, next: PageSetup): string {
  const pageArgs: string[] = [`paper: "${PAPER_TO_TYPST[next.paperSize]}"`]
  if (next.margins !== 'default') {
    pageArgs.push(`margin: ${MARGIN_TO_TYPST[next.margins]}`)
  }
  if (next.columns === 'twocolumn') {
    pageArgs.push('columns: 2')
  }

  let out = text
  out = upsertSetRule(out, 'page', `#set page(${pageArgs.join(', ')})`)
  out = upsertSetRule(out, 'text', `#set text(size: ${next.fontSize})`)
  out = upsertSetRule(
    out,
    'par',
    next.lineSpacing === 'single' ? null : `#set par(leading: ${LEADING_TO_TYPST[next.lineSpacing]})`
  )
  out = upsertSetRule(
    out,
    'footnote',
    next.footnoteStyle === 'arabic'
      ? null
      : `#set footnote(numbering: "${FOOTNOTE_TO_TYPST[next.footnoteStyle]}")`
  )
  return out
}
