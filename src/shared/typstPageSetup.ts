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

interface SetRule {
  from: number
  to: number
  args: string[]
}

/** Finds `#set name(...)` at the start of a line, with its top-level arguments. */
function findSetRule(text: string, name: string): SetRule | null {
  const start = new RegExp(`^#set\\s+${name}\\(`, 'm').exec(text)
  if (!start) return null
  const args: string[] = []
  let depth = 0
  let quoted = false
  let argFrom = start.index + start[0].length
  for (let i = argFrom; i < text.length; i++) {
    const ch = text[i]
    if (quoted) {
      if (ch === '\\') i += 1
      else if (ch === '"') quoted = false
      continue
    }
    if (ch === '"') quoted = true
    else if (ch === '(' || ch === '[' || ch === '{') depth += 1
    else if (depth > 0 && (ch === ')' || ch === ']' || ch === '}')) depth -= 1
    else if (depth === 0 && (ch === ',' || ch === ')')) {
      const arg = text.slice(argFrom, i).trim()
      if (arg) args.push(arg)
      argFrom = i + 1
      if (ch === ')') return { from: start.index, to: i + 1, args }
    }
  }
  return null
}

/** Sets or removes (`null`) one argument of a `#set` rule and keeps the author's other arguments. */
function setRuleArgument(text: string, name: string, key: string, value: string | null): string {
  const rule = findSetRule(text, name)
  if (!rule) return value === null ? text : `#set ${name}(${key}: ${value})\n${text}`
  const args = [...rule.args]
  const index = args.findIndex((arg) => new RegExp(`^${key}\\s*:`).test(arg))
  if (value === null) {
    if (index < 0) return text
    args.splice(index, 1)
  } else if (index < 0) {
    args.push(`${key}: ${value}`)
  } else {
    args[index] = `${key}: ${value}`
  }
  if (args.length === 0) {
    const end = text[rule.to] === '\n' ? rule.to + 1 : rule.to
    return text.slice(0, rule.from) + text.slice(end)
  }
  return `${text.slice(0, rule.from)}#set ${name}(${args.join(', ')})${text.slice(rule.to)}`
}

/** Updates only the settings in `next` that differ from the document's own. */
export function applyTypstPageSetup(text: string, next: PageSetup): string {
  const current = parseTypstPageSetup(text)
  const changed = (key: keyof PageSetup) => current[key] !== next[key]
  let out = text
  if (changed('footnoteStyle')) {
    const numbering = next.footnoteStyle === 'arabic' ? null : `"${FOOTNOTE_TO_TYPST[next.footnoteStyle]}"`
    out = setRuleArgument(out, 'footnote', 'numbering', numbering)
  }
  if (changed('lineSpacing')) {
    const leading = next.lineSpacing === 'single' ? null : LEADING_TO_TYPST[next.lineSpacing]
    out = setRuleArgument(out, 'par', 'leading', leading)
  }
  if (changed('fontSize')) out = setRuleArgument(out, 'text', 'size', next.fontSize)
  if (changed('paperSize')) {
    out = setRuleArgument(out, 'page', 'paper', `"${PAPER_TO_TYPST[next.paperSize]}"`)
  }
  if (changed('margins')) {
    const margin = next.margins === 'default' ? null : MARGIN_TO_TYPST[next.margins]
    out = setRuleArgument(out, 'page', 'margin', margin)
  }
  if (changed('columns')) {
    out = setRuleArgument(out, 'page', 'columns', next.columns === 'twocolumn' ? '2' : null)
  }
  return out
}
