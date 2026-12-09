import { describe, expect, it } from 'vitest'
import {
  applyPageSetup,
  formatFootnoteMarker,
  formatPageSetupSummary,
  parsePageSetup,
} from '../src/shared/pageSetup'
import { hasDocumentClass, wrapExistingContent } from '../src/shared/templates'

describe('Page Setup preamble parser & lossless updater', () => {
  it('parses defaults and updates paper size, font size, margins, columns, spacing, and footnotes losslessly', () => {
    const doc = [
      String.raw`\documentclass[12pt]{article}`,
      String.raw`\usepackage{amsmath}`,
      String.raw`\newcommand{\R}{\mathbb{R}}`,
      String.raw`\begin{document}`,
      String.raw`Hello world.`,
      String.raw`\end{document}`,
    ].join('\n')

    const initial = parsePageSetup(doc)
    expect(initial).toMatchObject({
      hasPreamble: true,
      isPresentation: false,
      paperSize: 'letterpaper',
      fontSize: '12pt',
      margins: 'default',
      columns: 'onecolumn',
      lineSpacing: 'single',
      footnoteStyle: 'arabic',
    })

    const updated = applyPageSetup(doc, {
      ...initial,
      paperSize: 'a4paper',
      fontSize: '11pt',
      margins: 'narrow',
      columns: 'twocolumn',
      lineSpacing: '1.5',
      footnoteStyle: 'fnsymbol',
    })

    expect(updated).toContain('\\documentclass[a4paper, 11pt, twocolumn]{article}')
    expect(updated).toContain('\\usepackage[a4paper, margin=0.5in]{geometry}')
    expect(updated).toContain('\\usepackage{setspace}')
    expect(updated).toContain('\\onehalfspacing')
    expect(updated).toContain('\\renewcommand{\\thefootnote}{\\fnsymbol{footnote}}')
    expect(updated).toContain('\\usepackage{amsmath}')
    expect(updated).toContain('\\newcommand{\\R}{\\mathbb{R}}')
    expect(updated).toContain('Hello world.')

    const reparsed = parsePageSetup(updated)
    expect(reparsed).toMatchObject({
      paperSize: 'a4paper',
      fontSize: '11pt',
      margins: 'narrow',
      columns: 'twocolumn',
      lineSpacing: '1.5',
      footnoteStyle: 'fnsymbol',
    })
    expect(formatPageSetupSummary(reparsed)).toBe('A4 · 11pt · 0.5 in margins · 2-col')
  })

  it('handles Beamer presentations without injecting geometry', () => {
    const slides = [
      String.raw`\documentclass[aspectratio=169]{beamer}`,
      String.raw`\usetheme{Madrid}`,
      String.raw`\begin{document}`,
      String.raw`\begin{frame}{Intro}Hi\end{frame}`,
      String.raw`\end{document}`,
    ].join('\n')

    const setup = parsePageSetup(slides)
    expect(setup.isPresentation).toBe(true)
    expect(setup.beamerAspect).toBe('169')
    expect(setup.beamerTheme).toBe('Madrid')
    expect(formatPageSetupSummary(setup)).toBe('Slides · 16:9 · Madrid')

    const updated = applyPageSetup(slides, {
      ...setup,
      beamerAspect: '43',
      beamerTheme: 'Warsaw',
    })
    expect(updated).toContain('\\documentclass[aspectratio=43]{beamer}')
    expect(updated).toContain('\\usetheme{Warsaw}')
    expect(updated).not.toContain('geometry')
  })

  it('wraps prose without \\documentclass cleanly into Document or Presentation templates', () => {
    const prose = 'My rough draft paragraph.'
    expect(hasDocumentClass(prose)).toBe(false)

    const asApa = wrapExistingContent(prose, 'apa7')
    expect(hasDocumentClass(asApa)).toBe(true)
    expect(asApa).toContain('\\documentclass[man, 12pt]{apa7}')
    expect(asApa).toContain(prose)

    const asSlides = wrapExistingContent(prose, 'beamer-slides')
    expect(asSlides).toContain('\\documentclass[aspectratio=169]{beamer}')
    expect(asSlides).toContain('\\begin{frame}{Slide 1}')
    expect(asSlides).toContain(prose)
  })

  it('formats footnote markers for all 6 LaTeX styles', () => {
    expect(formatFootnoteMarker(3, 'arabic')).toBe('3')
    expect(formatFootnoteMarker(4, 'roman')).toBe('iv')
    expect(formatFootnoteMarker(4, 'Roman')).toBe('IV')
    expect(formatFootnoteMarker(2, 'alph')).toBe('b')
    expect(formatFootnoteMarker(2, 'Alph')).toBe('B')
    expect(formatFootnoteMarker(1, 'fnsymbol')).toBe('*')
    expect(formatFootnoteMarker(2, 'fnsymbol')).toBe('†')
    expect(formatFootnoteMarker(3, 'fnsymbol')).toBe('‡')
  })
})
