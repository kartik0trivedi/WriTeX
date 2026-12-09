export type TemplateCategory = 'document' | 'presentation'

export interface LatexTemplate {
  id: string
  category: TemplateCategory
  label: string
  shortLabel: string
  description: string
  defaultFileName: string
  content: string
}

export const LATEX_TEMPLATES: LatexTemplate[] = [
  // --- Documents ---
  {
    id: 'blank-article',
    category: 'document',
    label: 'Blank Article',
    shortLabel: 'Article',
    description: 'Clean single-column document (US Letter, 12pt, 1 in margins)',
    defaultFileName: 'untitled.tex',
    content: String.raw`\documentclass[letterpaper, 12pt]{article}
\usepackage[letterpaper, margin=1in]{geometry}
\usepackage{amsmath, amssymb}
\usepackage{graphicx}
\usepackage{hyperref}

\title{Document Title}
\author{Your Name}
\date{\today}

\begin{document}
\maketitle

\section{Introduction}

Start writing here.

\end{document}
`,
  },
  {
    id: 'apa7',
    category: 'document',
    label: 'APA 7th Edition',
    shortLabel: 'APA 7',
    description: 'APA 7 manuscript style with pre-document abstract and keywords',
    defaultFileName: 'apa-paper.tex',
    content: String.raw`\documentclass[man, 12pt]{apa7}
\usepackage[american]{babel}
\usepackage{csquotes}
\usepackage[style=apa, backend=biber]{biblatex}
\usepackage{graphicx}
\usepackage{hyperref}

\title{Full Title of Your APA Paper}
\shorttitle{SHORT RUNNING HEAD}
\author{Your Name}
\affiliation{Department, University Name}

\abstract{Write a concise 150--250 word summary of your research question, method, key findings, and conclusions.}
\keywords{keyword one, keyword two, keyword three}

\begin{document}
\maketitle

\section{Introduction}

Introduce the topic and state your thesis or research questions.

\section{Method}

Describe participants, materials, and procedure.

\section{Results}

Present your findings clearly.

\section{Discussion}

Interpret the results and note limitations and future directions.

\end{document}
`,
  },
  {
    id: 'ieee',
    category: 'document',
    label: 'IEEE Paper',
    shortLabel: 'IEEE',
    description: 'Two-column IEEE conference paper (IEEEtran)',
    defaultFileName: 'ieee-paper.tex',
    content: String.raw`\documentclass[conference]{IEEEtran}
\usepackage{amsmath, amssymb}
\usepackage{graphicx}
\usepackage{hyperref}

\title{Paper Title in IEEE Format}
\author{\IEEEauthorblockN{First Author}
\IEEEauthorblockA{Department, Institution \\
City, Country \\
email@institution.edu}}

\begin{document}
\maketitle

\begin{abstract}
Summarize the problem, proposed method, and main quantitative results in one concise paragraph.
\end{abstract}

\section{Introduction}
\label{sec:intro}

Motivate the problem and summarize your contributions.

\section{Methodology}

Describe your system or algorithm.

\section{Conclusion}

Summarize findings and future work.

\end{document}
`,
  },
  {
    id: 'acm',
    category: 'document',
    label: 'ACM Paper',
    shortLabel: 'ACM',
    description: 'ACM SIGCONF two-column paper (acmart)',
    defaultFileName: 'acm-paper.tex',
    content: String.raw`\documentclass[sigconf]{acmart}

\title{ACM Paper Title}
\author{Your Name}
\affiliation{
  \institution{University Name}
  \city{City}
  \country{Country}
}

\begin{abstract}
Provide a clear, self-contained summary of your work.
\end{abstract}

\begin{document}
\maketitle

\section{Introduction}

Introduce the research problem and contributions.

\section{Conclusion}

Conclude with key takeaways.

\end{document}
`,
  },
  {
    id: 'report',
    category: 'document',
    label: 'Report / Thesis',
    shortLabel: 'Report',
    description: 'Multi-chapter report with title page and table of contents',
    defaultFileName: 'report.tex',
    content: String.raw`\documentclass[letterpaper, 12pt]{report}
\usepackage[letterpaper, margin=1in]{geometry}
\usepackage{amsmath, amssymb}
\usepackage{graphicx}
\usepackage{hyperref}

\title{Report Title}
\author{Your Name}
\date{\today}

\begin{document}
\maketitle
\tableofcontents

\chapter{Introduction}

Begin your first chapter here.

\section{Background}

Provide context and objectives.

\chapter{Methodology}

Describe your approach.

\end{document}
`,
  },
  {
    id: 'homework-report',
    category: 'document',
    label: 'Homework / Lab Report',
    shortLabel: 'Homework',
    description: 'Numbered problems, math macros, and clean header',
    defaultFileName: 'homework.tex',
    content: String.raw`\documentclass[letterpaper, 11pt]{article}
\usepackage[letterpaper, margin=1in]{geometry}
\usepackage{amsmath, amssymb}
\usepackage{graphicx}
\usepackage{hyperref}

\newcommand{\R}{\mathbb{R}}
\newcommand{\N}{\mathbb{N}}

\title{Course Name — Assignment 1}
\author{Your Name}
\date{\today}

\begin{document}
\maketitle

\section*{Problem 1}

State the problem briefly, then write your solution below.

\begin{equation*}
  \sum_{i=1}^{n} i = \frac{n(n+1)}{2}
\end{equation*}

\section*{Problem 2}

Write your next solution here.

\end{document}
`,
  },
  {
    id: 'resume',
    category: 'document',
    label: 'Clean Resume / CV',
    shortLabel: 'Resume',
    description: 'Compact 1-page layout with Experience, Education, and Skills',
    defaultFileName: 'resume.tex',
    content: String.raw`\documentclass[letterpaper, 11pt]{article}
\usepackage[letterpaper, margin=0.6in]{geometry}
\usepackage{hyperref}
\pagestyle{empty}

\begin{document}

\section*{Your Name}
City, State \textbar{} \href{mailto:you@example.com}{you@example.com} \textbar{} \href{https://github.com/yourhandle}{github.com/yourhandle}

\section*{Experience}

\textbf{Role Title} — Company Name \hfill \textit{2024 -- Present}
\begin{itemize}
  \item Led development of a key feature, improving performance by 30\%.
  \item Collaborated across engineering and design to ship on schedule.
\end{itemize}

\section*{Education}

\textbf{B.S. in Computer Science} — University Name \hfill \textit{2020 -- 2024}

\section*{Skills}

\textbf{Languages:} TypeScript, Python, C++ \\
\textbf{Tools:} Git, Linux, Docker, LaTeX

\end{document}
`,
  },
  // --- Presentations ---
  {
    id: 'beamer-slides',
    category: 'presentation',
    label: 'Presentation Slides (16:9)',
    shortLabel: 'Slides 16:9',
    description: 'Widescreen Beamer slide deck with title slide and sample frame',
    defaultFileName: 'slides.tex',
    content: String.raw`\documentclass[aspectratio=169]{beamer}
\usetheme{Madrid}
\usepackage{amsmath, amssymb}
\usepackage{graphicx}

\title{Presentation Title}
\author{Your Name}
\date{\today}

\begin{document}

\begin{frame}
  \titlepage
\end{frame}

\begin{frame}{Key Points}
  \begin{itemize}
    \item First main takeaway
    \item Second main takeaway
    \item Supporting equation: $E = mc^2$
  \end{itemize}
\end{frame}

\end{document}
`,
  },
]

export function hasDocumentClass(docText: string): boolean {
  return /\\documentclass(?:\[[^\]]*\])?\{[^}]+\}/.test(docText)
}

/**
 * Wraps existing user prose (from a file that has no `\documentclass` yet)
 * inside the chosen template's preamble and `\begin{document}...\end{document}`.
 */
export function wrapExistingContent(existingText: string, templateId: string): string {
  const trimmed = existingText.trim()
  const tpl = LATEX_TEMPLATES.find((t) => t.id === templateId) ?? LATEX_TEMPLATES[0]
  if (!trimmed) return tpl.content

  const beginDocMatch = /\\begin\{document\}/.exec(tpl.content)
  if (!beginDocMatch) return `${tpl.content}\n${trimmed}\n`

  const preambleUpToBegin = tpl.content.slice(0, beginDocMatch.index + beginDocMatch[0].length)

  if (tpl.category === 'presentation') {
    return `${preambleUpToBegin}\n\n\\begin{frame}{Slide 1}\n${trimmed}\n\\end{frame}\n\n\\end{document}\n`
  }

  return `${preambleUpToBegin}\n\n${trimmed}\n\n\\end{document}\n`
}
