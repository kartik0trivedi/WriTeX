import { syntaxTree } from '@codemirror/language'
import type { EditorSelection, EditorState, Range } from '@codemirror/state'
import { Decoration } from '@codemirror/view'
import {
  type StyleRulePack,
  createEmptyRulePack,
  inferHeuristicCommandRule,
} from '../../shared/styleRules'
import { layoutCategoryOfCommand, type MarkerState } from '../../shared/layout'
import { includePath } from '../../shared/project'
import {
  REVIEW_COMMANDS,
  authorSlot,
  groupCommentThreads,
  parseKeyVals,
  scanReviewMarks,
} from '../../shared/review'
import type { ReviewView } from './reviewState'
import { LayoutMarkerWidget, markerLabel, markerVisible, spacingBandPx } from './layoutMarkers'
import { CommentAnchorWidget, IncludeWidget, ReviewNoteWidget } from './reviewWidgets'
import type { CustomTextMacro, MacroArgRole } from './macroExtractor'
import { readCommandArgs } from './parser'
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

const BADGE_CLASSES: Record<string, string> = {
  '\\cite': 'wx-badge-cite',
  '\\citep': 'wx-badge-cite',
  '\\citet': 'wx-badge-cite',
  '\\ref': 'wx-badge-ref',
  '\\eqref': 'wx-badge-ref',
  '\\label': 'wx-badge-label',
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

function roleToClass(role: MacroArgRole, hasRule: boolean): string | null {
  switch (role) {
    case 'heading1':
      return hasRule ? 'wx-h1 wx-h1-rule' : 'wx-h1'
    case 'heading2':
      return 'wx-h2'
    case 'heading3':
      return 'wx-h3'
    case 'bold':
      return 'wx-bold'
    case 'italic':
      return 'wx-italic'
    case 'meta':
      return 'wx-macro-meta'
    default:
      return null
  }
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
  // \\comment marks that are replies inside a thread (rendered in the margin card, not inline)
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

        // Clean escaped punctuation (\&, \$, \%, \\, \\[2pt])
        if (ref.name === 'EscapedChar') {
          const raw = docText.slice(ref.from, ref.to)
          if (raw === '\\\\') {
            let end = ref.to
            const next = ref.node.nextSibling
            if (next && next.name === 'BracketGroup') {
              end = next.to
            }
            if (!selectionIntersects(selection, ref.from, end)) {
              addHide(ref.from, end)
            }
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

        // Handle {\Huge ...} / {\Large ...} style brace groups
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

        // 1b. Review marks from the changes package (\\added, \\deleted, \\replaced, \\comment, \\highlight)
        const reviewKind = REVIEW_COMMANDS[cmd]
        if (reviewKind) {
          const needed = reviewKind === 'replaced' ? 2 : 1
          const args = readCommandArgs(ref.node, docText, needed, 1)
          if (!args || args.requiredArgs.length < needed) return
          const opt = args.optionalArgs[0]
          const kv = opt ? parseKeyVals(docText.slice(opt.contentFrom, opt.contentTo)) : {}
          const author = kv.id ?? ''
          const slot = authorSlot(author)
          const body = args.requiredArgs[0]
          const old = reviewKind === 'replaced' ? args.requiredArgs[1] : undefined
          const last = old ?? body
          const multiLine = docText.slice(args.from, args.to).includes('\n')
          // Syntax is revealed only when the cursor touches the command itself, not the text it wraps
          const touchesSyntax =
            selectionTouches(selection, args.from, body.contentFrom) ||
            (old !== undefined && selectionTouches(selection, body.contentTo, old.contentFrom)) ||
            selectionTouches(selection, last.contentTo, args.to)
          const inside = selectionIntersects(selection, args.from, args.to)
          const active = review.rail && inside
          const authorAttr = { 'data-author': author, title: `${author || 'Unknown'} · ${reviewKind}` }

          if (reviewKind === 'comment') {
            const text = docText.slice(body.contentFrom, body.contentTo)
            if (inside && !review.rail) {
              ranges.push(Decoration.mark({ class: 'wx-rv-raw' }).range(args.from, args.to))
              return
            }
            if (multiLine) {
              ranges.push(Decoration.mark({ class: 'wx-rv-raw' }).range(args.from, args.to))
              return
            }
            if (review.rail || review.markup === 'none') {
              // Text lives in the margin card; replies collapse into their thread
              if (review.markup === 'none' || commentReplies.has(args.from)) {
                ranges.push(Decoration.replace({}).range(args.from, args.to))
              } else {
                ranges.push(
                  Decoration.replace({
                    widget: new CommentAnchorWidget(author, slot, args.from, active),
                  }).range(args.from, args.to)
                )
              }
            } else {
              ranges.push(
                Decoration.replace({ widget: new ReviewNoteWidget(author, text, args.from) }).range(args.from, args.to)
              )
            }
            return
          }

          const showMarks = review.markup === 'all'
          if (reviewKind === 'highlight') {
            if (review.markup !== 'none' && body.contentFrom < body.contentTo) {
              const cls = `wx-rv-highlight wx-rv-a${slot}${active ? ' wx-rv-active' : ''}`
              ranges.push(Decoration.mark({ class: cls, attributes: authorAttr }).range(body.contentFrom, body.contentTo))
            }
          } else if (reviewKind === 'deleted') {
            if (showMarks && body.contentFrom < body.contentTo) {
              ranges.push(Decoration.mark({ class: 'wx-rv-deleted', attributes: authorAttr }).range(body.contentFrom, body.contentTo))
            }
          } else if (showMarks && body.contentFrom < body.contentTo) {
            ranges.push(Decoration.mark({ class: 'wx-rv-added', attributes: authorAttr }).range(body.contentFrom, body.contentTo))
          }
          if (old && showMarks && old.contentFrom < old.contentTo) {
            ranges.push(Decoration.mark({ class: 'wx-rv-deleted', attributes: authorAttr }).range(old.contentFrom, old.contentTo))
          }

          if (touchesSyntax) return

          // Simple / no markup: show the text as if the suggestion were accepted
          if (!showMarks && reviewKind === 'deleted' && !multiLine && !inside) {
            ranges.push(Decoration.replace({}).range(args.from, args.to))
          } else if (!showMarks && old && !inside && !docText.slice(body.contentTo, args.to).includes('\n')) {
            addHide(args.from, body.contentFrom)
            ranges.push(Decoration.replace({}).range(body.contentTo, args.to))
          } else {
            addHide(args.from, body.contentFrom)
            if (old) addHide(body.contentTo, old.contentFrom)
            addHide(last.contentTo, args.to)
          }
          if (review.markup === 'simple' && reviewKind !== 'highlight') {
            ranges.push(Decoration.line({ class: 'wx-rv-changebar' }).range(state.doc.lineAt(args.from).from))
          }
          if (reviewKind === 'highlight' && kv.comment && !review.rail && review.markup !== 'none') {
            ranges.push(
              Decoration.widget({ widget: new ReviewNoteWidget(author, kv.comment, args.from), side: 1 }).range(args.to)
            )
          }
          return
        }

        // 1c. \input / \include / \subfile / \import: a chip that opens the file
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
          if (selectionIntersects(selection, args.from, args.to) || docText.slice(args.from, args.to).includes('\n')) return
          ranges.push(
            Decoration.replace({ widget: new IncludeWidget(cmd, target, args.from) }).range(args.from, args.to)
          )
          return
        }

        // 2a. Colour-coded layout markers: show hidden layout commands as small chips
        //     (spacing, breaks, indentation, alignment, size) instead of swallowing them.
        const layoutCategory = layoutCategoryOfCommand(cmd)
        if (layoutCategory && layoutCategory !== 'label' && markerVisible(markers, layoutCategory)) {
          const takesArg = /^\\(?:vspace|hspace|addvspace)\*?$/.test(cmd)
          let end = ref.to
          let argText: string | undefined
          if (takesArg) {
            const args = readCommandArgs(ref.node, docText, 1, 0)
            if (!args) return
            end = args.to
            const a = args.requiredArgs[0]
            argText = docText.slice(a.contentFrom, a.contentTo)
          } else if (cmd === '\\pagebreak') {
            const args = readCommandArgs(ref.node, docText, 0, 1)
            if (args) end = args.to
          }
          const lineFrom = state.doc.lineAt(ref.from)
          const aloneOnLine =
            docText.slice(lineFrom.from, ref.from).trim() === '' &&
            docText.slice(end, lineFrom.to).trim() === ''
          // Unbalanced braces can make an argument run across lines; never replace a line break
          if (selectionIntersects(selection, ref.from, end) || docText.slice(ref.from, end).includes('\n')) {
            ranges.push(
              Decoration.mark({ class: `wx-lm-raw wx-lm-${layoutCategory}` }).range(ref.from, end)
            )
            return
          }
          let hideTo = end
          if (!aloneOnLine && docText[hideTo] === ' ') hideTo += 1
          const label = markerLabel(layoutCategory, cmd, argText)
          ranges.push(
            Decoration.replace({
              widget: new LayoutMarkerWidget(
                layoutCategory,
                label,
                docText.slice(ref.from, end),
                ref.from
              ),
            }).range(ref.from, hideTo)
          )
          if (aloneOnLine) {
            const band =
              layoutCategory === 'spacing' ? spacingBandPx(cmd, argText, fontSizePt) : null
            const classes = [`wx-lm-line`, `wx-lm-line-${layoutCategory}`]
            const attributes: Record<string, string> = {}
            if (band !== null) {
              classes.push(band < 0 ? 'wx-lm-band wx-lm-band-negative' : 'wx-lm-band')
              attributes.style = `--wx-lm-gap: ${Math.abs(band)}px`
            }
            ranges.push(
              Decoration.line({ class: classes.join(' '), attributes }).range(lineFrom.from)
            )
          }
          return
        }

        // 2. Layout-only noise commands (\noindent, \medskip, \Huge, \small, etc.)
        if (HIDDEN_LAYOUT_COMMANDS.has(cmd)) {
          let end = ref.to
          // Also consume a single trailing space if present so words don't get double-spaced
          if (docText[end] === ' ') end += 1
          if (!selectionIntersects(selection, ref.from, end)) {
            addHide(ref.from, end)
          }
          return
        }

        if (HIDDEN_ONE_ARG_COMMANDS.has(cmd)) {
          const args = readCommandArgs(ref.node, docText, 1, 0)
          if (args && !selectionIntersects(selection, args.from, args.to)) {
            addHide(args.from, args.to)
          }
          return
        }

        // 3. Custom preamble text macros (\sectiontitle{...}, \entry{...}{...}{...}{...})
        const customMacro = textMacros.get(cmd)
        if (customMacro) {
          const args = readCommandArgs(ref.node, docText, customMacro.argCount, 0)
          if (!args) return

          // Style each argument based on its inferred role
          for (let i = 0; i < args.requiredArgs.length; i++) {
            const arg = args.requiredArgs[i]
            const cls = roleToClass(customMacro.argRoles[i], customMacro.hasRule)
            if (cls && arg.contentFrom < arg.contentTo) {
              ranges.push(Decoration.mark({ class: cls }).range(arg.contentFrom, arg.contentTo))
            }
          }

          // Hide \macro{ opening when cursor is not touching it
          const firstArg = args.requiredArgs[0]
          if (!selectionIntersects(selection, args.from, firstArg.contentFrom)) {
            addHide(args.from, firstArg.contentFrom)
          }

          // Between adjacent arguments: replace "}{" with a clean separator " · " if same line
          for (let i = 0; i < args.requiredArgs.length - 1; i++) {
            const curArg = args.requiredArgs[i]
            const nextArg = args.requiredArgs[i + 1]
            const gapFrom = curArg.contentTo
            const gapTo = nextArg.contentFrom
            if (selectionIntersects(selection, gapFrom, gapTo)) continue
            if (docText.slice(gapFrom, gapTo).includes('\n')) continue

            const curHasText = docText.slice(curArg.contentFrom, curArg.contentTo).trim().length > 0
            const nextHasText =
              docText.slice(nextArg.contentFrom, nextArg.contentTo).trim().length > 0 &&
              !docText.slice(nextArg.contentFrom, nextArg.contentTo).trim().startsWith('\\begin{')

            if (curHasText && nextHasText) {
              ranges.push(
                Decoration.replace({
                  widget: new InlineTextWidget(' · ', 'wx-macro-sep', gapFrom),
                }).range(gapFrom, gapTo)
              )
            } else {
              addHide(gapFrom, gapTo)
            }
          }

          // Hide closing "}" when cursor is not touching it
          const lastArg = args.requiredArgs[args.requiredArgs.length - 1]
          if (!selectionIntersects(selection, lastArg.contentTo, args.to)) {
            addHide(lastArg.contentTo, args.to)
          }
          return
        }

        // 4. Headings & front-matter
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
          if (!selectionIntersects(selection, args.from, args.to)) {
            addHide(args.from, arg.contentFrom)
            addHide(arg.contentTo, args.to)
          }
          return
        }

        // 5. Inline formatting (\textbf, \textit, \emph, \texttt, \underline, \textsc)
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
          if (!selectionIntersects(selection, args.from, args.to)) {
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

        // 7. \cite{}, \ref{}, \label{}
        const badgeClass = BADGE_CLASSES[cmd]
        if (badgeClass) {
          const args = readCommandArgs(ref.node, docText, 1, 1)
          if (!args) return
          const arg = args.requiredArgs[0]
          if (arg.contentFrom < arg.contentTo) {
            ranges.push(
              Decoration.mark({ class: badgeClass }).range(arg.contentFrom, arg.contentTo)
            )
          }
          if (!selectionIntersects(selection, args.from, args.to)) {
            addHide(args.from, arg.contentFrom)
            addHide(arg.contentTo, args.to)
          }
          return
        }

        // 8. Dynamic StyleRulePack (kpsewhich / .writex/*.json) + Layer 1 Universal Heuristics
        const rule = styleRules.commands[cmd] ?? inferHeuristicCommandRule(cmd)
        if (!rule) return

        if (rule.role === 'hide') {
          if (rule.requiredArgs === 0) {
            if (!selectionIntersects(selection, ref.from, ref.to)) {
              addHide(ref.from, ref.to)
            }
          } else {
            const args = readCommandArgs(ref.node, docText, rule.requiredArgs, rule.optionalArgs ?? 1)
            if (args && !selectionIntersects(selection, args.from, args.to)) {
              addHide(args.from, args.to)
            }
          }
          return
        }

        const args = readCommandArgs(ref.node, docText, Math.max(1, rule.requiredArgs), rule.optionalArgs ?? 1)
        if (!args) return
        const targetArg = args.requiredArgs[0]
        const roleClassMap: Record<string, string> = {
          heading1: 'wx-h1',
          heading2: 'wx-h2',
          heading3: 'wx-h3',
          heading4: 'wx-h4',
          bold: 'wx-bold',
          italic: 'wx-italic',
          code: 'wx-code',
          underline: 'wx-underline',
          cite: 'wx-badge-cite',
          ref: 'wx-badge-ref',
          label: 'wx-badge-label',
        }
        const cls = roleClassMap[rule.role]
        if (cls && targetArg.contentFrom < targetArg.contentTo) {
          ranges.push(
            Decoration.mark({ class: cls }).range(targetArg.contentFrom, targetArg.contentTo)
          )
        }
        if (cls && !selectionIntersects(selection, args.from, args.to)) {
          addHide(args.from, targetArg.contentFrom)
          addHide(targetArg.contentTo, args.to)
        }
      },
    })
  }

  return ranges
}

/** Commands rendered by the block/widget layer (widgetDecorations.ts) rather than here. */
const WIDGET_HANDLED_COMMANDS = new Set([
  '\\begin',
  '\\end',
  '\\item',
  '\\includegraphics',
  '\\abstract',
  '\\footnote',
  '\\maketitle',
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
    cmd in BADGE_CLASSES ||
    cmd in ICON_COMMANDS ||
    HIDDEN_LAYOUT_COMMANDS.has(cmd) ||
    HIDDEN_ONE_ARG_COMMANDS.has(cmd) ||
    layoutCategoryOfCommand(cmd) !== undefined ||
    textMacros.has(cmd) ||
    cmd in styleRules.commands ||
    inferHeuristicCommandRule(cmd) !== null
  )
}
