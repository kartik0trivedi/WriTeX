import type { LatexTemplate } from './templates'

export const TYPST_TEMPLATES: LatexTemplate[] = [
  {
    id: 'typst-article',
    label: 'Article (Blank)',
    shortLabel: 'Article',
    category: 'document',
    defaultFileName: 'article.typ',
    description: 'Clean US-Letter Typst article with 1in margins and section numbering',
    content: `#set page(paper: "us-letter", margin: 1in)
#set text(size: 11pt)
#set heading(numbering: "1.")

#align(center)[
  #text(17pt, weight: "bold")[Untitled Article]
  #v(0.4em)
  Author Name
]

= Introduction

Start writing here.
`,
  },
  {
    id: 'typst-academic',
    label: 'Academic Paper (Double-Spaced)',
    shortLabel: 'Academic',
    category: 'document',
    defaultFileName: 'manuscript.typ',
    description: 'Double-spaced academic manuscript with abstract and bibliography placeholder',
    content: `#set page(paper: "us-letter", margin: 1in)
#set text(size: 12pt)
#set par(leading: 1.5em, first-line-indent: 0.5in)

#align(center)[
  #text(16pt, weight: "bold")[Manuscript Title]
  #v(0.5em)
  Author Name \\
  Institution
]

#v(1em)
*Abstract* — Write a concise summary of your paper here.

= Introduction

Begin your manuscript here.

= Methods

Describe your study design and data.

= Results

Present your findings.

= Discussion

Interpret your results and limitations.
`,
  },
  {
    id: 'typst-report',
    label: 'Report / Policy Brief',
    shortLabel: 'Report',
    category: 'document',
    defaultFileName: 'report.typ',
    description: 'Structured report with numbered sections and table of contents',
    content: `#set page(paper: "us-letter", margin: 1in, numbering: "1")
#set text(size: 11pt)
#set heading(numbering: "1.1")

#align(center)[
  #text(18pt, weight: "bold")[Report Title]
  #v(0.5em)
  Author Name
]

#outline(indent: auto)
#pagebreak()

= Executive Summary

Summarize key takeaways here.

= Background

Provide context and objectives.
`,
  },
  {
    id: 'typst-slides',
    label: 'Presentation Slides (16:9)',
    shortLabel: 'Slides',
    category: 'presentation',
    defaultFileName: 'slides.typ',
    description: 'Clean 16:9 widescreen Typst slide deck with zero external packages',
    content: `#set page(paper: "presentation-16-9", margin: 1.5cm)
#set text(size: 22pt)

#align(center + horizon)[
  #text(36pt, weight: "bold")[Presentation Title]
  #v(0.6em)
  #text(20pt)[Presenter Name]
]

#pagebreak()

= Agenda

- Motivation and context
- Key findings
- Next steps

#pagebreak()

= Key Takeaway

Add your main point or figure here.
`,
  },
  {
    id: 'typst-letter',
    label: 'Formal Letter',
    shortLabel: 'Letter',
    category: 'document',
    defaultFileName: 'letter.typ',
    description: 'Clean formal letter with sender block, date, and signature',
    content: `#set page(paper: "us-letter", margin: 1in)
#set text(size: 11pt)

#align(right)[
  *Your Name* \\
  #datetime.today().display("[month repr:long] [day], [year]")
]

Recipient Name \\
Organization \\
Address

#v(0.8em)
Dear Recipient,

Write your letter here.

#v(0.8em)
Sincerely,

*Your Name*
`,
  },
]
