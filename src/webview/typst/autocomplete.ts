import {
  type Completion,
  type CompletionContext,
  type CompletionResult,
  autocompletion,
  completionKeymap,
  snippetCompletion,
} from '@codemirror/autocomplete'
import type { Extension } from '@codemirror/state'
import { keymap } from '@codemirror/view'
import { extractTypstLabels } from '../../shared/typstIndex'
import {
  formatCitationAuthorYear,
  getWorkspaceCitations,
  getWorkspaceLabels,
} from '../latex/autocomplete'

const TYPST_SNIPPETS: Completion[] = [
  snippetCompletion('#figure(\n  image("${1:path}", width: 80%),\n  caption: [${2:Caption}],\n) <fig:${3:label}>\n${}', {
    label: '#figure',
    type: 'keyword',
    detail: 'Figure with image & caption',
  }),
  snippetCompletion('#table(\n  columns: ${1:2},\n  table.header([${2:Col 1}], [${3:Col 2}]),\n  [${4}], [${5}],\n)\n${}', {
    label: '#table',
    type: 'keyword',
    detail: 'Table block',
  }),
  snippetCompletion('#image("${1:figures/plot.png}", width: 80%)${}', {
    label: '#image',
    type: 'keyword',
    detail: 'Inline image',
  }),
  snippetCompletion('#quote[${1:Quotation}]${}', {
    label: '#quote',
    type: 'keyword',
    detail: 'Block quotation',
  }),
  snippetCompletion('#footnote[${1:Note}]${}', {
    label: '#footnote',
    type: 'keyword',
    detail: 'Footnote',
  }),
  snippetCompletion('#link("${1:https://}")[${2:Label}]${}', {
    label: '#link',
    type: 'keyword',
    detail: 'Hyperlink',
  }),
  snippetCompletion('#include "${1:sections/intro.typ}"\n${}', {
    label: '#include',
    type: 'keyword',
    detail: 'Include another .typ file',
  }),
  snippetCompletion('#bibliography("${1:references.bib}")\n${}', {
    label: '#bibliography',
    type: 'keyword',
    detail: 'Bibliography',
  }),
  snippetCompletion('#outline(indent: auto)\n${}', {
    label: '#outline',
    type: 'keyword',
    detail: 'Table of contents',
  }),
]

function typstCompletionSource(context: CompletionContext): CompletionResult | null {
  // 1. `@` triggers both cross-reference labels (<label>) and BibTeX citations
  const atMatch = context.matchBefore(/@[A-Za-z0-9_.:-]*/)
  if (atMatch && (atMatch.from < atMatch.to || context.explicit || atMatch.text === '@')) {
    const docLabels = extractTypstLabels(context.state.doc.toString(), 'current')
    const seen = new Set<string>()
    const options: Completion[] = []

    for (const lbl of [...docLabels, ...getWorkspaceLabels()]) {
      if (seen.has(lbl.key)) continue
      seen.add(lbl.key)
      options.push({
        label: `@${lbl.key}`,
        type: 'variable',
        detail: lbl.context ? `ref · ${lbl.context}` : `ref · ${lbl.file}`,
      })
    }

    for (const cite of getWorkspaceCitations()) {
      if (seen.has(cite.key)) continue
      seen.add(cite.key)
      options.push({
        label: `@${cite.key}`,
        type: 'constant',
        detail: formatCitationAuthorYear(cite),
        info: cite.title,
      })
    }

    if (options.length > 0) {
      return { from: atMatch.from, options, validFor: /^@[A-Za-z0-9_.:-]*$/ }
    }
  }

  // 2. `#` triggers Typst function snippets
  const hashMatch = context.matchBefore(/#[A-Za-z]*/)
  if (hashMatch && (hashMatch.text.length >= 2 || context.explicit)) {
    return {
      from: hashMatch.from,
      options: TYPST_SNIPPETS,
      validFor: /^#[A-Za-z]*$/,
    }
  }

  return null
}

export function typstAutocompleteExtension(): Extension {
  return [
    autocompletion({
      override: [typstCompletionSource],
      activateOnTyping: true,
      maxRenderedOptions: 40,
    }),
    keymap.of(completionKeymap),
  ]
}
