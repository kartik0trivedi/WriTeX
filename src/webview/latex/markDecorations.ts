import { syntaxTree } from '@codemirror/language'
import type { EditorSelection, EditorState, Range } from '@codemirror/state'
import { Decoration } from '@codemirror/view'
import type { SyntaxNode } from '@lezer/common'
import { layoutCategoryOfCommand, type MarkerState } from '../../shared/layout'
import { includePath } from '../../shared/project'
import { REVIEW_COMMANDS, groupCommentThreads, scanReviewMarks } from '../../shared/review'
import {
  type StyleRulePack,
  createEmptyRulePack,
  inferHeuristicCommandRule,
} from '../../shared/styleRules'
import { decorateLayoutMarker } from './layoutDecorations'
import type { CustomTextMacro } from './macroExtractor'
import {
  decorateCitationOrRef,
  decorateCustomTextMacro,
  decorateStyleRuleCommand,
} from './macroDecorations'
import { readCommandArgs } from './parser'
import { type DecorationContext, decorateReviewCommand } from './reviewDecorations'
import type { ReviewView } from './reviewState'
import { IncludeWidget } from './reviewWidgets'
import { InlineTextWidget } from './widgets/dividerWidget'

/** Like selectionIntersects, but a cursor sitting exactly on either edge does not count. */
export function selectionTouches(selection: EditorSelection, from: number, to: number): boolean {
  for (const range of selection.ranges) {
    if (range.from < to && range.to > from) return true
    if (range.empty && range.from > from && range.from < to) return true
  }
  return false
}

export function selectionIntersects(
  selection: EditorSelection,
  from: number,
  to: number
): boolean {
  for (const range of selection.ranges) {
    if (range.from <= to && range.to >= from) {
      return true
    }
  }
  return false
}

const HEADING_CLASSES: Record<string, string> = {
  '\\part': 'wx-h1',
  '\\part*': 'wx-h1',
  '\\chapter': 'wx-h1',
  '\\chapter*': 'wx-h1',
  '\\section': 'wx-h1',
  '\\section*': 'wx-h1',
  '\\subsection': 'wx-h2',
  '\\subsection*': 'wx-h2',
  '\\subsubsection': 'wx-h3',
  '\\subsubsection*': 'wx-h3',
  '\\paragraph': 'wx-h4',
  '\\paragraph*': 'wx-h4',
  '\\title': 'wx-doc-title',
  '\\author': 'wx-doc-author',
  '\\shorttitle': 'wx-doc-author',
  '\\affiliation': 'wx-doc-author',
  '\\keywords': 'wx-doc-author',
  '\\caption': 'wx-caption',
}

const INLINE_FORMAT_CLASSES: Record<string, string> = {
  '\\textbf': 'wx-bold',
  '\\mathbf': 'wx-bold',
  '\\textit': 'wx-italic',
  '\\emph': 'wx-italic',
  '\\texttt': 'wx-code',
  '\\underline': 'wx-underline',
  '\\textsc': 'wx-smallcaps',
}

const BADGE_KINDS: Record<string, 'cite' | 'ref' | 'label'> = {
  '\\cite': 'cite',
  '\\citep': 'cite',
  '\\citet': 'cite',
  '\\ref': 'ref',
  '\\eqref': 'ref',
  '\\label': 'label',
}

const HIDDEN_LAYOUT_COMMANDS = new Set([
  '\\noindent',
  '\\medskip',
  '\\bigskip',
  '\\smallskip',
  '\\hfill',
  '\\hrule',
  '\\centering',
  '\\small',
  '\\footnotesize',
  '\\scriptsize',
  '\\tiny',
  '\\normalsize',
  '\\large',
  '\\Large',
  '\\LARGE',
  '\\huge',
  '\\Huge',
])

const HIDDEN_ONE_ARG_COMMANDS = new Set(['\\vspace', '\\vspace*', '\\hspace', '\\hspace*'])

const ICON_COMMANDS: Record<string, string> = {
  '\\faEnvelope': '✉',
  '\\faEnvelopeO': '✉',
  '\\faPhone': '☎',
  '\\faMobile': '☎',
  '\\faGlobe': '🌐',
  '\\faHome': '⌂',
  '\\faMapMarker': '📍',
  '\\faGithub': '⌘',
  '\\faLinkedin': 'in',
}

const ESCAPED_SYMBOLS: Record<string, string> = {
  '\\&': '&',
  '\\$': '$',
  '\\%': '%',
  '\\#': '#',
  '\\_': '_',
}

const LITERAL_ARG_COMMANDS = /^\\(?:url|nolinkurl|path|href|includegraphics|input|include|lstinline)\*?$/

/** True when `~` in this text node is an ordinary character instead of a space. */
function isLiteralTilde(docText: string, node: SyntaxNode): boolean {
  const group = node.parent?.name === 'BraceGroup' ? node.parent : null
  let before = group?.prevSibling
  while (before && (before.name === 'BracketGroup' || before.name === 'BraceGroup')) before = before.prevSibling
  if (before?.name === 'CommandName' && LITERAL_ARG_COMMANDS.test(docText.slice(before.from, before.to))) return true
  return ['verbatim', 'lstlisting', 'minted'].some(
    (env) =>
      docText.lastIndexOf(`\\begin{${env}`, node.from) > docText.lastIndexOf(`\\end{${env}`, node.from)
  )
}

/**
 * Collects mark decorations and inline syntax-hiding decorations for the visible
 * document ranges (cursor-aware: reveals raw LaTeX when cursor enters a command).
 */
export function collectInlineMarkAndHideDecorations(
  state: EditorState,
  visibleRanges: readonly { from: number; to: number }[],
  preambleEnd: number,
  textMacros: Map<string, CustomTextMacro> = new Map(),
  styleRules: StyleRulePack = createEmptyRulePack(),
  markers: MarkerState = { enabled: false, hidden: [] },
  fontSizePt = 10,
  review: ReviewView = { markup: 'all', rail: false }
): Range<Decoration>[] {
  const ranges: Range<Decoration>[] = []
  const docText = state.doc.toString()

  const commentReplies = new Set<number>()
  if (review.rail && docText.includes('\\comment')) {
    for (const thread of groupCommentThreads(docText, scanReviewMarks(docText))) {
      for (const reply of thread.replies) commentReplies.add(reply.from)
    }
  }

  const tree = syntaxTree(state)
  const selection = state.selection

  const addHide = (from: number, to: number) => {
    if (from < to && !docText.slice(from, to).includes('\n')) {
      ranges.push(Decoration.replace({}).range(from, to))
    }
  }

  const ctx: DecorationContext = {
    state,
    docText,
    selection,
    ranges,
    addHide,
    selectionIntersects,
    selectionTouches,
  }

  for (const vis of visibleRanges) {
    const scanFrom = Math.max(vis.from, preambleEnd)
    if (scanFrom >= vis.to) continue

    tree.iterate({
      from: scanFrom,
      to: vis.to,
      enter(ref) {
        if (
          ref.name === 'DisplayMathDollar' ||
          ref.name === 'DisplayMathBracket' ||
          ref.name === 'InlineMathDollar' ||
          ref.name === 'InlineMathParen'
        ) {
          return false
        }

        if (ref.name === 'Comment') {
          if (ref.from < ref.to) {
            ranges.push(Decoration.mark({ class: 'wx-comment' }).range(ref.from, ref.to))
          }
          return false
        }

        // TeX typography ligatures (---, --, ``, '')
        if (
          ref.name === 'EmDash' ||
          ref.name === 'EnDash' ||
          ref.name === 'LeftQuote' ||
          ref.name === 'RightQuote'
        ) {
          if (!selectionIntersects(selection, ref.from, ref.to)) {
            const glyph =
              ref.name === 'EmDash'
                ? '—'
                : ref.name === 'EnDash'
                  ? '–'
                  : ref.name === 'LeftQuote'
                    ? '“'
                    : '”'
            ranges.push(
              Decoration.replace({
                widget: new InlineTextWidget(glyph, 'wx-escaped-char', ref.from),
              }).range(ref.from, ref.to)
            )
          }
          return false
        }

        // Non-breaking space (~), except where it is literal (URLs, file paths, verbatim text)
        if (ref.name === 'Text') {
          const raw = docText.slice(ref.from, ref.to)
          if (!raw.includes('~') || isLiteralTilde(docText, ref.node)) return false
          const start = Math.max(ref.from, scanFrom)
          const end = Math.min(ref.to, vis.to)
          for (let at = docText.indexOf('~', start); at !== -1 && at < end; at = docText.indexOf('~', at + 1)) {
            if (selectionIntersects(selection, at, at + 1)) continue
            ranges.push(
              Decoration.replace({
                widget: new InlineTextWidget('\u00a0', 'wx-escaped-char', at, 'Non-breaking space (~)'),
              }).range(at, at + 1)
            )
          }
          return false
        }

        // Clean escaped punctuation (\&, \$, \%, \\, \\[2pt])
        if (ref.name === 'EscapedChar') {
          const raw = docText.slice(ref.from, ref.to)
          if (raw === '\\\\') {
            let end = ref.to
            const next = ref.node.nextSibling
            if (next && next.name === 'BracketGroup') end = next.to
            if (!selectionIntersects(selection, ref.from, end)) addHide(ref.from, end)
            return false
          }
          if (raw === '\\ ') {
            if (!selectionIntersects(selection, ref.from, ref.to)) {
              ranges.push(
                Decoration.replace({
                  widget: new InlineTextWidget(' ', 'wx-escaped-char', ref.from),
                }).range(ref.from, ref.to)
              )
            }
            return false
          }
          const symbol = ESCAPED_SYMBOLS[raw]
          if (symbol && !selectionIntersects(selection, ref.from, ref.to)) {
            ranges.push(
              Decoration.replace({
                widget: new InlineTextWidget(symbol, 'wx-escaped-char', ref.from),
              }).range(ref.from, ref.to)
            )
          }
          return false
        }

        // Handle {\Huge ...} / {\LARGE ...} style brace groups
        if (ref.name === 'BraceGroup') {
          const firstChild = ref.node.firstChild?.nextSibling
          if (firstChild && firstChild.name === 'CommandName') {
            const firstCmd = docText.slice(firstChild.from, firstChild.to)
            if (firstCmd === '\\Huge' || firstCmd === '\\huge' || firstCmd === '\\LARGE') {
              if (ref.from + 1 < ref.to - 1) {
                ranges.push(
                  Decoration.mark({ class: 'wx-text-huge' }).range(ref.from + 1, ref.to - 1)
                )
              }
              if (!selectionIntersects(selection, ref.from, ref.to)) {
                addHide(ref.from, ref.from + 1)
                addHide(ref.to - 1, ref.to)
              }
            }
          }
          return
        }

        if (ref.name !== 'CommandName') return

        const cmd = docText.slice(ref.from, ref.to)

        // 1. FontAwesome & icon commands
        const iconGlyph = ICON_COMMANDS[cmd]
        if (iconGlyph) {
          if (!selectionIntersects(selection, ref.from, ref.to)) {
            ranges.push(
              Decoration.replace({
                widget: new InlineTextWidget(iconGlyph, 'wx-inline-icon', ref.from),
              }).range(ref.from, ref.to)
            )
          }
          return
        }

        // 1b. Review marks (changes package)
        if (decorateReviewCommand(cmd, ref.node, ctx, review, commentReplies)) return

        // 1c. \input / \include / \subfile / \import
        if (/^\\(?:input|include|subfile|import|subimport)$/.test(cmd)) {
          const twoArgs = cmd.endsWith('import')
          const args = readCommandArgs(ref.node, docText, twoArgs ? 2 : 1, 0)
          if (!args || args.requiredArgs.length < (twoArgs ? 2 : 1)) return
          const a0 = args.requiredArgs[0]
          const a1 = args.requiredArgs[1]
          const target = includePath({
            command: cmd,
            target: docText.slice((a1 ?? a0).contentFrom, (a1 ?? a0).contentTo).trim(),
            dir: a1 ? docText.slice(a0.contentFrom, a0.contentTo).trim() : undefined,
            from: args.from,
            to: args.to,
            line: 0,
          })
          if (
            selectionIntersects(selection, args.from, args.to) ||
            docText.slice(args.from, args.to).includes('\n')
          ) {
            return
          }
          ranges.push(
            Decoration.replace({ widget: new IncludeWidget(cmd, target, args.from) }).range(
              args.from,
              args.to
            )
          )
          return
        }

        // 2a. Colour-coded layout markers
        if (decorateLayoutMarker(cmd, ref.node, ref.from, ref.to, ctx, markers, fontSizePt)) return

        // 2b. Layout-only noise commands
        if (HIDDEN_LAYOUT_COMMANDS.has(cmd)) {
          let end = ref.to
          if (docText[end] === ' ') end += 1
          if (!selectionIntersects(selection, ref.from, end)) addHide(ref.from, end)
          return
        }

        if (HIDDEN_ONE_ARG_COMMANDS.has(cmd)) {
          const args = readCommandArgs(ref.node, docText, 1, 0)
          if (args && !selectionIntersects(selection, args.from, args.to)) {
            addHide(args.from, args.to)
          }
          return
        }

        // 3. Custom preamble text macros
        const customMacro = textMacros.get(cmd)
        if (customMacro) {
          decorateCustomTextMacro(customMacro, ref.node, ctx)
          return
        }

        // 4. Headings & front-matter (keep \section{ / } hidden while editing words inside)
        const headingClass = HEADING_CLASSES[cmd]
        if (headingClass) {
          const args = readCommandArgs(ref.node, docText, 1, 1)
          if (!args) return
          const arg = args.requiredArgs[0]
          if (arg.contentFrom < arg.contentTo) {
            ranges.push(
              Decoration.mark({ class: headingClass }).range(arg.contentFrom, arg.contentTo)
            )
          }
          const touchesSyntax =
            selectionTouches(selection, args.from, arg.contentFrom) ||
            selectionTouches(selection, arg.contentTo, args.to)
          if (!touchesSyntax) {
            addHide(args.from, arg.contentFrom)
            addHide(arg.contentTo, args.to)
          }
          return
        }

        // 5. Inline formatting (\textbf, \textit, \emph, \texttt, \underline, \textsc)
        //    Keep wrapper hidden while typing/arrowing inside the text; reveal only when touching syntax
        const inlineClass = INLINE_FORMAT_CLASSES[cmd]
        if (inlineClass) {
          const args = readCommandArgs(ref.node, docText, 1, 0)
          if (!args) return
          const arg = args.requiredArgs[0]
          if (arg.contentFrom < arg.contentTo) {
            ranges.push(
              Decoration.mark({ class: inlineClass }).range(arg.contentFrom, arg.contentTo)
            )
          }
          const touchesSyntax =
            selectionTouches(selection, args.from, arg.contentFrom) ||
            selectionTouches(selection, arg.contentTo, args.to)
          if (!touchesSyntax) {
            addHide(args.from, arg.contentFrom)
            addHide(arg.contentTo, args.to)
          }
          return
        }

        // 6. \href{url}{text}
        if (cmd === '\\href') {
          const args = readCommandArgs(ref.node, docText, 2, 0)
          if (!args) return
          const urlArg = args.requiredArgs[0]
          const textArg = args.requiredArgs[1]
          const url = docText.slice(urlArg.contentFrom, urlArg.contentTo).trim()
          if (textArg.contentFrom < textArg.contentTo) {
            ranges.push(
              Decoration.mark({
                class: 'wx-link',
                attributes: { 'data-href': url, title: url },
              }).range(textArg.contentFrom, textArg.contentTo)
            )
          }
          if (!selectionIntersects(selection, args.from, args.to)) {
            addHide(args.from, textArg.contentFrom)
            addHide(textArg.contentTo, args.to)
          }
          return
        }

        // 7. \cite{}, \ref{}, \label{} (with rich author-year & target tooltips)
        const badgeKind = BADGE_KINDS[cmd]
        if (badgeKind) {
          const args = readCommandArgs(ref.node, docText, 1, 1)
          decorateCitationOrRef(badgeKind, args, ctx)
          return
        }

        // 8. Dynamic StyleRulePack + Layer 1 Universal Heuristics
        decorateStyleRuleCommand(cmd, ref.node, ref.from, ref.to, ctx, styleRules)
      },
    })
  }

  return ranges
}

/** Lengths used inside options such as `width=0.8\textwidth`; they never print anything. */
const LENGTH_COMMANDS =
  /^\\(?:textwidth|linewidth|columnwidth|textheight|paperwidth|paperheight|baselineskip|parindent|parskip|tabcolsep)$/

/** Commands rendered by the block/widget layer (widgetDecorations.ts) rather than here. */
const WIDGET_HANDLED_COMMANDS = new Set([
  '\\begin',
  '\\end',
  '\\item',
  '\\includegraphics',
  '\\abstract',
  '\\footnote',
  '\\maketitle',
  '\\bibliography',
  '\\printbibliography',
  '\\toprule',
  '\\midrule',
  '\\bottomrule',
  '\\cmidrule',
  '\\hline',
  '\\cline',
  '\\addlinespace',
  '\\hhline',
  '\\multicolumn',
  '\\href',
  '\\documentclass',
  '\\usepackage',
])

/**
 * True when the visual grammar knows how to render `cmd` (built-in tables, the
 * merged rule pack, preamble text macros or the universal heuristics).
 */
export function isCommandUnderstood(
  cmd: string,
  styleRules: StyleRulePack,
  textMacros: Map<string, CustomTextMacro>
): boolean {
  return (
    WIDGET_HANDLED_COMMANDS.has(cmd) ||
    cmd in REVIEW_COMMANDS ||
    /^\\(?:input|include|subfile|import|subimport)$/.test(cmd) ||
    cmd in HEADING_CLASSES ||
    cmd in INLINE_FORMAT_CLASSES ||
    cmd in BADGE_KINDS ||
    cmd in ICON_COMMANDS ||
    HIDDEN_LAYOUT_COMMANDS.has(cmd) ||
    HIDDEN_ONE_ARG_COMMANDS.has(cmd) ||
    LENGTH_COMMANDS.test(cmd) ||
    layoutCategoryOfCommand(cmd) !== undefined ||
    textMacros.has(cmd) ||
    cmd in styleRules.commands ||
    inferHeuristicCommandRule(cmd) !== null
  )
}
