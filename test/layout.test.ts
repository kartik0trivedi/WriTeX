import { describe, expect, it } from 'vitest'
import {
  bibStyleChange,
  convertLength,
  dominantUnit,
  formatLength,
  maskComments,
  parseLength,
  preambleSettingChange,
  removeItem,
  replaceItemArg,
  scanLayout,
  setVspaceStar,
} from '../src/shared/layout'

const DOC = String.raw`\documentclass[12pt]{article}
\usepackage{graphicx,amsmath}
\linespread{1.15}
\setlength{\parskip}{6pt}
\begin{document}
\section{Methods}\label{sec:methods}
First paragraph.
\vspace{12pt}
\noindent Second paragraph. % \vspace{99pt} in a comment
\medskip
\subsection{Sample}
{\small Small text.}
\begin{figure}
\centering
\includegraphics{x}
\label{fig:design}
\end{figure}
\newpage
\section{Results}
\vspace*{-1em}
Text \\noindent here.
\bibliography{refs}
\end{document}
`

describe('scanLayout', () => {
  const scan = scanLayout(DOC)

  it('finds layout commands in the body, ignoring comments and escaped line breaks', () => {
    const cmds = scan.items.map((i) => i.command)
    expect(cmds).toEqual([
      '\\label',
      '\\vspace',
      '\\noindent',
      '\\medskip',
      '\\small',
      '\\centering',
      '\\label',
      '\\newpage',
      '\\vspace*',
    ])
    expect(cmds.filter((c) => c === '\\noindent')).toHaveLength(1)
  })

  it('records categories, arguments, lines and sections', () => {
    const vspace = scan.items.find((i) => i.command === '\\vspace')!
    expect(vspace.category).toBe('spacing')
    expect(vspace.arg?.text).toBe('12pt')
    expect(DOC.slice(vspace.from, vspace.to)).toBe('\\vspace{12pt}')
    expect(vspace.line).toBe(8)
    expect(scan.sections[vspace.section].title).toBe('Methods')

    const neg = scan.items.find((i) => i.command === '\\vspace*')!
    expect(neg.arg?.text).toBe('-1em')
    expect(scan.sections[neg.section].title).toBe('Results')
    expect(scan.items.find((i) => i.command === '\\small')!.category).toBe('size')
  })

  it('reads preamble defaults and font size', () => {
    expect(scan.preamble.fontSizePt).toBe(12)
    expect(scan.preamble.documentClass).toBe('article')
    expect(scan.preamble.packageCount).toBe(2)
    expect(scan.preamble.settings.linespread.value).toBe('1.15')
    expect(scan.preamble.settings.parskip.value).toBe('6pt')
    expect(scan.preamble.settings.parindent.value).toBeUndefined()
  })

  it('offers an insertion point for the bibliography style', () => {
    expect(scan.bibStyle.value).toBeUndefined()
    expect(DOC.slice(scan.bibStyle.insertAt!, scan.bibStyle.insertAt! + 13)).toBe('\\bibliography')
    const change = bibStyleChange(scan.bibStyle, 'apalike')!
    expect(change.insert).toBe('\\bibliographystyle{apalike}\n')
  })
})

describe('edits', () => {
  const scan = scanLayout(DOC)
  const vspace = scan.items.find((i) => i.command === '\\vspace')!

  it('replaces a spacing argument', () => {
    const c = replaceItemArg(vspace, '1em')!
    expect(DOC.slice(0, c.from) + c.insert + DOC.slice(c.to)).toContain('\\vspace{1em}')
  })

  it('toggles the star', () => {
    const c = setVspaceStar(vspace, true)!
    expect(DOC.slice(0, c.from) + c.insert + DOC.slice(c.to)).toContain('\\vspace*{12pt}')
  })

  it('removes a command alone on its line together with the line', () => {
    const c = removeItem(vspace, DOC.length)
    const out = DOC.slice(0, c.from) + c.insert + DOC.slice(c.to)
    expect(out).toContain('First paragraph.\n\\noindent Second')
  })

  it('removes an inline command and its trailing space', () => {
    const noindent = scan.items.find((i) => i.command === '\\noindent')!
    const c = removeItem(noindent, DOC.length)
    expect(DOC.slice(0, c.from) + c.insert + DOC.slice(c.to)).toContain('\nSecond paragraph.')
  })

  it('updates or inserts preamble settings', () => {
    const upd = preambleSettingChange(scan.preamble, 'parskip', '0pt')!
    expect(upd.insert).toBe('\\setlength{\\parskip}{0pt}')
    const ins = preambleSettingChange(scan.preamble, 'parindent', '0pt')!
    expect(ins.from).toBe(DOC.indexOf('\\begin{document}'))
    expect(ins.insert).toBe('\\setlength{\\parindent}{0pt}\n')
  })
})

describe('lengths', () => {
  it('parses and formats lengths', () => {
    expect(parseLength('12pt')).toEqual({ value: 12, unit: 'pt' })
    expect(parseLength('-1.5em')).toEqual({ value: -1.5, unit: 'em' })
    expect(parseLength('\\baselineskip')).toEqual({ value: 1, unit: 'baselineskip' })
    expect(parseLength('0.5\\baselineskip')).toEqual({ value: 0.5, unit: 'baselineskip' })
    expect(parseLength('\\medskipamount')).toBeNull()
    expect(formatLength({ value: 0.5, unit: 'baselineskip' })).toBe('0.5\\baselineskip')
    expect(formatLength({ value: 1, unit: 'baselineskip' })).toBe('\\baselineskip')
  })

  it('converts between units using the document font size', () => {
    expect(convertLength({ value: 12, unit: 'pt' }, 'em', 12)).toEqual({ value: 1, unit: 'em' })
    expect(convertLength({ value: 1, unit: 'em' }, 'pt', 10)).toEqual({ value: 10, unit: 'pt' })
  })

  it('picks the unit the document uses most', () => {
    expect(dominantUnit(scanLayout(DOC))).toBe('pt')
  })

  it('masks comments without shifting offsets', () => {
    const t = 'a % b\nc \\% d'
    expect(maskComments(t)).toHaveLength(t.length)
    expect(maskComments(t)).toBe('a    \nc \\% d')
  })
})
