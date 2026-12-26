import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import {
  type EditorState,
  type Extension,
  type Range,
  StateEffect,
  StateField,
} from '@codemirror/state'
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from '@codemirror/view'
import { layoutCategoryOfCommand } from '../../shared/layout'
import {
  type FootnoteStyle,
  formatFootnoteMarker,
  parsePageSetup,
} from '../../shared/pageSetup'
import {
  type StyleRulePack,
  createEmptyRulePack,
  inferHeuristicEnvRule,
} from '../../shared/styleRules'
import {
  type CustomTextMacro,
  type ExtractedMacros,
  extractLatexMacros,
  extractTextMacros,
} from './macroExtractor'
import {
  collectInlineMarkAndHideDecorations,
  selectionIntersects,
  selectionTouches,
} from './markDecorations'
import {
  type EnvironmentSpan,
  MATH_ENVIRONMENTS,
  type PreambleSpan,
  findEnvironments,
  findPreamble,
  readCommandArgs,
} from './parser'
import {
  AbstractFooterWidget,
  AbstractHeaderWidget,
  BulletWidget,
  DividerWidget,
  FootnoteWidget,
} from './widgets/dividerWidget'
import type { GrammarGap } from '../../shared/messages'
import { findGrammarGaps } from './grammarGaps'
import { getMarkerState, markerStateField, setMarkerStateEffect } from './layoutMarkers'
import {
  commentRailField,
  getReviewView,
  markupViewField,
  setCommentRailEffect,
  setMarkupViewEffect,
} from './reviewState'
import { ImageWidget } from './widgets/imageWidget'
import { MathWidget } from './widgets/mathWidget'
import { PreambleWidget } from './widgets/preambleWidget'
import { TableWidget } from './widgets/tableWidget'

export type CachedBlockItem =
  | { kind: 'displayMath'; from: number; to: number; tex: string; block: boolean }
  | { kind: 'image'; from: number; to: number; imagePath: string; optionsText: string }
  | { kind: 'divider'; from: number; to: number; label: string }
  | { kind: 'footnote'; from: number; to: number; marker: string; preview: string; editPos: number }
  | {
    kind: 'abstractCmd'
    from: number
    to: number
    contentFrom: number
    contentTo: number
  }
  | { kind: 'standaloneLayout'; from: number; to: number; cmd: string }
  | { kind: 'macroClose'; from: number; to: number }

export interface LatexDocIndex {
  preamble: PreambleSpan | null
  preambleEnd: number
  macros: ExtractedMacros
  textMacros: Map<string, CustomTextMacro>
  footnoteStyle: FootnoteStyle
  /** Base font size of the document class in pt (10 when unspecified). */
  fontSizePt: number
  environments: EnvironmentSpan[]
  blockItems: CachedBlockItem[]
  /** Incremented only when the document index is rebuilt (useful for testing/profiling). */
  revision: number
}

function buildDocIndex(
  state: EditorState,
  prev?: LatexDocIndex,
  preambleTouched = true
): LatexDocIndex {
  const docText = state.doc.toString()
  // Parse synchronously up to a short 150 ms budget on initial load so Live View
  // renders completely on the first frame instead of flashing raw LaTeX.
  const tree =
    (!prev ? ensureSyntaxTree(state, state.doc.length, 150) : null) ?? syntaxTree(state)

  const preamble = preambleTouched || !prev ? findPreamble(docText) : prev.preamble
  const preambleEnd = preamble ? preamble.to : 0
  const macros = preambleTouched || !prev ? extractLatexMacros(docText) : prev.macros
  const textMacros = preambleTouched || !prev ? extractTextMacros(docText) : prev.textMacros
  const pageSetup = preambleTouched || !prev ? parsePageSetup(docText) : null
  const footnoteStyle = pageSetup ? pageSetup.footnoteStyle : prev!.footnoteStyle
  const fontSizePt = pageSetup ? Number.parseFloat(pageSetup.fontSize) || 10 : prev!.fontSizePt

  const environments = findEnvironments(tree, docText)
  const mathEnvSpans: Array<{ from: number; to: number }> = []
  const blockItems: CachedBlockItem[] = []

  for (const env of environments) {
    if (env.from < preambleEnd) continue
    if (MATH_ENVIRONMENTS.has(env.name)) {
      mathEnvSpans.push({ from: env.from, to: env.to })
      blockItems.push({
        kind: 'displayMath',
        from: env.from,
        to: env.to,
        tex: docText.slice(env.from, env.to),
        block: true,
      })
    }
  }

  const insideMathEnv = (pos: number) =>
    mathEnvSpans.some((span) => pos >= span.from && pos <= span.to)

  let footnoteCounter = 0

  tree.iterate({
    from: preambleEnd,
    enter(ref) {
      if (insideMathEnv(ref.from)) return false

      if (ref.name === 'DisplayMathDollar' || ref.name === 'DisplayMathBracket') {
        if (ref.to - ref.from >= 4) {
          const inner = docText.slice(ref.from + 2, ref.to - 2)
          const startLine = state.doc.lineAt(ref.from)
          const endLine = state.doc.lineAt(ref.to)
          const spansLines = startLine.number !== endLine.number
          const aloneOnLine =
            !spansLines &&
            docText.slice(startLine.from, ref.from).trim() === '' &&
            docText.slice(ref.to, endLine.to).trim() === ''
          blockItems.push({
            kind: 'displayMath',
            from: ref.from,
            to: ref.to,
            tex: inner,
            block: spansLines || aloneOnLine,
          })
        }
        return false
      }

      if (ref.name !== 'CommandName') return
      const cmd = docText.slice(ref.from, ref.to)

      if (cmd === '\\includegraphics') {
        const args = readCommandArgs(ref.node, docText, 1, 1)
        if (!args) return
        const imgPath = docText
          .slice(args.requiredArgs[0].contentFrom, args.requiredArgs[0].contentTo)
          .trim()
        const opts =
          args.optionalArgs.length > 0
            ? docText
              .slice(args.optionalArgs[0].contentFrom, args.optionalArgs[0].contentTo)
              .trim()
            : ''
        blockItems.push({
          kind: 'image',
          from: args.from,
          to: args.to,
          imagePath: imgPath,
          optionsText: opts,
        })
        return
      }

      if (cmd === '\\abstract') {
        const args = readCommandArgs(ref.node, docText, 1, 0)
        if (!args) return
        const arg = args.requiredArgs[0]
        blockItems.push({
          kind: 'abstractCmd',
          from: args.from,
          to: args.to,
          contentFrom: arg.contentFrom,
          contentTo: arg.contentTo,
        })
        return
      }

      if (cmd === '\\begin') {
        const args = readCommandArgs(ref.node, docText, 1, 0)
        if (!args) return
        const envName = docText
          .slice(args.requiredArgs[0].contentFrom, args.requiredArgs[0].contentTo)
          .trim()
        if (envName === 'document') {
          blockItems.push({
            kind: 'divider',
            from: args.from,
            to: args.to,
            label: 'Document Body',
          })
        }
        return
      }

      if (cmd === '\\footnote') {
        const args = readCommandArgs(ref.node, docText, 1, 1)
        if (!args) return
        footnoteCounter += 1
        const arg = args.requiredArgs[0]
        const raw = docText.slice(arg.contentFrom, arg.contentTo)
        const preview = raw.replace(/\s+/g, ' ').trim()
        blockItems.push({
          kind: 'footnote',
          from: args.from,
          to: args.to,
          marker: formatFootnoteMarker(footnoteCounter, footnoteStyle),
          preview,
          editPos: arg.contentFrom,
        })
        return
      }

      if (cmd === '\\maketitle') {
        blockItems.push({
          kind: 'divider',
          from: ref.from,
          to: ref.to,
          label: 'Title Block',
        })
        return
      }

      if (cmd === '\\bibliography' || cmd === '\\printbibliography') {
        const args = readCommandArgs(ref.node, docText, cmd === '\\bibliography' ? 1 : 0, 1)
        if (cmd === '\\bibliography' && !args) return
        blockItems.push({ kind: 'divider', from: ref.from, to: args?.to ?? ref.to, label: 'References' })
        return
      }

      if (cmd === '\\end') {
        const args = readCommandArgs(ref.node, docText, 1, 0)
        if (!args) return
        const envName = docText
          .slice(args.requiredArgs[0].contentFrom, args.requiredArgs[0].contentTo)
          .trim()
        if (envName === 'document') {
          blockItems.push({
            kind: 'divider',
            from: args.from,
            to: args.to,
            label: 'End of Document',
          })
        }
        return
      }

      // Standalone layout commands on their own line (collapsed cleanly when layout markers are off)
      if (
        /^\\(?:vspace|hspace|addvspace)\*?$/.test(cmd) ||
        cmd === '\\medskip' ||
        cmd === '\\bigskip' ||
        cmd === '\\smallskip' ||
        cmd === '\\centering' ||
        cmd === '\\noindent' ||
        cmd === '\\hrule' ||
        cmd === '\\flushbottom'
      ) {
        const takesArg = /^\\(?:vspace|hspace|addvspace)\*?$/.test(cmd)
        const args = takesArg ? readCommandArgs(ref.node, docText, 1, 0) : null
        if (takesArg && !args) return
        const itemFrom = ref.from
        const itemTo = args ? args.to : ref.to
        const line = state.doc.lineAt(itemFrom)
        const endLine = state.doc.lineAt(itemTo)
        if (
          line.number === endLine.number &&
          docText.slice(line.from, itemFrom).trim() === '' &&
          docText.slice(itemTo, line.to).trim() === ''
        ) {
          blockItems.push({ kind: 'standaloneLayout', from: itemFrom, to: itemTo, cmd })
        }
        return
      }

      // Multi-arg custom text macro whose closing '}' sits alone on its own line (e.g. \entry{...}{...}{...}{\n...\n})
      const customMacro = textMacros.get(cmd)
      if (customMacro && customMacro.argCount > 1) {
        const args = readCommandArgs(ref.node, docText, customMacro.argCount, 0)
        if (args) {
          const lastArg = args.requiredArgs[args.requiredArgs.length - 1]
          const closeFrom = lastArg.contentTo
          const closeTo = args.to
          const closeLine = state.doc.lineAt(closeFrom)
          if (
            closeLine.number === state.doc.lineAt(closeTo).number &&
            docText.slice(closeLine.from, closeFrom).trim() === '' &&
            docText.slice(closeTo, closeLine.to).trim() === ''
          ) {
            blockItems.push({ kind: 'macroClose', from: closeFrom, to: closeTo })
          }
        }
      }
    },
  })

  return {
    preamble,
    preambleEnd,
    macros,
    textMacros,
    footnoteStyle,
    fontSizePt,
    environments,
    blockItems,
    revision: (prev?.revision ?? 0) + 1,
  }
}

/**
 * Caches preamble metadata, extracted KaTeX macros, environments, and block items.
 * Recomputes ONLY when the document actually changes (never on cursor movement),
 * and skips macro re-extraction when edits occur strictly after the preamble.
 */
export const latexDocIndexField = StateField.define<LatexDocIndex>({
  create(state) {
    return buildDocIndex(state)
  },
  update(prev, tr) {
    const treeChanged = syntaxTree(tr.state) !== syntaxTree(tr.startState)
    if (!tr.docChanged && !treeChanged) return prev

    let preambleTouched = prev.preamble === null || (!tr.docChanged && treeChanged)
    if (!preambleTouched) {
      tr.changes.iterChangedRanges((fromA) => {
        if (fromA <= prev.preambleEnd) {
          preambleTouched = true
        }
      })
    }

    return buildDocIndex(tr.state, prev, preambleTouched)
  },
})

export const setStyleRulesEffect = StateEffect.define<StyleRulePack>()
export const setCompletionsVersionEffect = StateEffect.define<number>()

export const styleRulePackField = StateField.define<StyleRulePack>({
  create() {
    return createEmptyRulePack()
  },
  update(prev, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setStyleRulesEffect)) {
        return effect.value
      }
    }
    return prev
  },
})

export function getStyleRules(state: EditorState): StyleRulePack {
  return state.field(styleRulePackField, false) ?? createEmptyRulePack()
}

function getDocIndex(state: EditorState): LatexDocIndex {
  return state.field(latexDocIndexField, false) ?? buildDocIndex(state)
}

/**
 * Zero-height block widget for standalone LaTeX tag lines (`\begin{quote}`, `\end{quote}`,
 * `\begin{itemize}`, hidden `\vspace`, etc.). Using `block: true` on `line.from..line.to`
 * avoids merging lines across newlines, so CodeMirror's `posAtCoords` skips it cleanly on
 * Up/Down arrow without cursor hopping and adjacent `.cm-line` classes stay intact.
 */
class HiddenBlockTagWidget extends WidgetType {
  get estimatedHeight(): number {
    return 0
  }

  eq(): boolean {
    return true
  }

  toDOM(): HTMLElement {
    const el = document.createElement('div')
    el.className = 'wx-hidden-tag'
    el.setAttribute('aria-hidden', 'true')
    return el
  }
}

const HIDDEN_BLOCK_TAG_WIDGET = new HiddenBlockTagWidget()

/**
 * Hides a `\begin{...}` or `\end{...}` tag cleanly. When the tag sits alone on its
 * own line, replaces `line.from..line.to` with a zero-height `block: true` widget so
 * it leaves no blank line, CodeMirror skips it on Up/Down arrow (no cursor hopping),
 * and `Decoration.line` classes on adjacent content lines are preserved natively.
 */
function hideEnvTag(
  state: EditorState,
  from: number,
  to: number,
  ranges: Range<Decoration>[]
): void {
  const line = state.doc.lineAt(from)
  const endLine = state.doc.lineAt(to)
  const aloneOnLine =
    line.number === endLine.number &&
    state.doc.sliceString(line.from, from).trim() === '' &&
    state.doc.sliceString(to, line.to).trim() === ''

  if (aloneOnLine) {
    if (!selectionIntersects(state.selection, line.from, line.to)) {
      ranges.push(
        Decoration.replace({
          widget: HIDDEN_BLOCK_TAG_WIDGET,
          block: true,
        }).range(line.from, line.to)
      )
    }
    return
  }

  if (!selectionIntersects(state.selection, from, to)) {
    ranges.push(Decoration.replace({}).range(from, to))
  }
}

/**
 * Builds block-level & multi-line replace decorations using the cached LatexDocIndex.
 * On cursor movement, this does zero document stringification or syntax-tree walking.
 */
export function buildBlockDecorations(state: EditorState): DecorationSet {
  const index = getDocIndex(state)
  const styleRules = getStyleRules(state)
  const selection = state.selection
  const ranges: Range<Decoration>[] = []
  const { macros, hash: macroHash } = index.macros

  // 1. Collapsible preamble
  if (index.preamble && !selectionIntersects(selection, index.preamble.from, index.preamble.to)) {
    ranges.push(
      Decoration.replace({
        widget: new PreambleWidget(
          index.preamble.from,
          index.preamble.documentClass,
          index.preamble.packageCount,
          index.preamble.macroCount,
          index.preamble.letterheadLines
        ),
        block: true,
      }).range(index.preamble.from, index.preamble.to)
    )
  }

  // 2. Cached environment styling (quote, verbatim, structural tags)
  for (const env of index.environments) {
    if (env.from < index.preambleEnd) continue
    if (MATH_ENVIRONMENTS.has(env.name)) continue

    if (env.name === 'tabular' || env.name === 'tabular*') {
      if (!selectionIntersects(selection, env.from, env.to)) {
        const rawTabular = state.doc.sliceString(env.from, env.to)
        ranges.push(
          Decoration.replace({
            widget: new TableWidget(rawTabular, env.from, macros, macroHash),
            block: true,
          }).range(env.from, env.to)
        )
      }
      continue
    }

    const envRule = styleRules.environments[env.name] ?? inferHeuristicEnvRule(env.name)

    if (envRule?.role === 'abstract') {
      const beginLine = state.doc.lineAt(env.beginFrom).number
      const endLineObj = state.doc.lineAt(env.endTo)
      const endTagAlone =
        state.doc.lineAt(env.endFrom).number === endLineObj.number &&
        state.doc.sliceString(endLineObj.from, env.endFrom).trim() === '' &&
        state.doc.sliceString(env.endTo, endLineObj.to).trim() === '' &&
        endLineObj.number > beginLine

      const lastVisibleLine = endTagAlone ? endLineObj.number - 1 : endLineObj.number
      for (let ln = beginLine; ln <= lastVisibleLine; ln++) {
        const line = state.doc.line(ln)
        const classes = ['wx-abstract-line']
        if (ln === beginLine) classes.push('wx-abstract-top')
        if (ln === lastVisibleLine) classes.push('wx-abstract-bottom')
        ranges.push(Decoration.line({ class: classes.join(' ') }).range(line.from))
      }
      if (!selectionTouches(selection, env.beginFrom, env.beginTo)) {
        ranges.push(
          Decoration.replace({
            widget: new AbstractHeaderWidget(env.beginFrom),
          }).range(env.beginFrom, env.beginTo)
        )
      }
      if (endTagAlone) {
        hideEnvTag(state, env.endFrom, env.endTo, ranges)
      } else if (!selectionTouches(selection, env.endFrom, env.endTo)) {
        ranges.push(
          Decoration.replace({
            widget: new AbstractFooterWidget(env.endFrom),
          }).range(env.endFrom, env.endTo)
        )
      }
      continue
    }

    if (envRule?.role === 'quote') {
      const startLine = state.doc.lineAt(env.contentFrom).number
      const endLine = state.doc.lineAt(env.contentTo).number
      for (let ln = startLine; ln <= endLine; ln++) {
        const line = state.doc.line(ln)
        if (line.from >= env.beginTo && line.to <= env.endFrom) {
          ranges.push(Decoration.line({ class: 'wx-quote-line' }).range(line.from))
        }
      }
      hideEnvTag(state, env.beginFrom, env.beginTo, ranges)
      hideEnvTag(state, env.endFrom, env.endTo, ranges)
      continue
    }

    if (envRule?.role === 'verbatim') {
      const startLine = state.doc.lineAt(env.contentFrom).number
      const endLine = state.doc.lineAt(env.contentTo).number
      for (let ln = startLine; ln <= endLine; ln++) {
        const line = state.doc.line(ln)
        if (line.from >= env.beginTo && line.to <= env.endFrom) {
          ranges.push(Decoration.line({ class: 'wx-verbatim-line' }).range(line.from))
        }
      }
    }

    if (envRule?.role === 'align-center' || envRule?.role === 'align-right' || envRule?.role === 'align-left') {
      const lineClass =
        envRule.role === 'align-center'
          ? 'wx-center-line'
          : envRule.role === 'align-right'
            ? 'wx-align-right'
            : 'wx-align-left'
      const startLine = state.doc.lineAt(env.contentFrom).number
      const endLine = state.doc.lineAt(env.contentTo).number
      for (let ln = startLine; ln <= endLine; ln++) {
        const line = state.doc.line(ln)
        if (line.from >= env.beginTo && line.to <= env.endFrom) {
          ranges.push(Decoration.line({ class: lineClass }).range(line.from))
        }
      }
      hideEnvTag(state, env.beginFrom, env.beginTo, ranges)
      hideEnvTag(state, env.endFrom, env.endTo, ranges)
      continue
    }

    if (envRule?.role === 'list' || envRule?.role === 'hide-tags') {
      hideEnvTag(state, env.beginFrom, env.beginTo, ranges)
      hideEnvTag(state, env.endFrom, env.endTo, ranges)
      continue
    }

    if (
      env.name === 'figure' ||
      env.name === 'figure*' ||
      env.name === 'table' ||
      env.name === 'table*'
    ) {
      hideEnvTag(state, env.beginFrom, env.beginTo, ranges)
      hideEnvTag(state, env.endFrom, env.endTo, ranges)
      continue
    }
  }

  // 3. Cached display math, images, footnotes, abstract commands, standalone layout lines, and dividers
  const markers = getMarkerState(state)
  for (const item of index.blockItems) {
    if (item.kind === 'standaloneLayout') {
      const cat = layoutCategoryOfCommand(item.cmd)
      const shownAsMarker = Boolean(cat && cat !== 'label' && markers.enabled && !markers.hidden.includes(cat))
      if (!shownAsMarker) {
        hideEnvTag(state, item.from, item.to, ranges)
      }
      continue
    }

    if (item.kind === 'macroClose') {
      hideEnvTag(state, item.from, item.to, ranges)
      continue
    }

    if (item.kind === 'abstractCmd') {
      const startLine = state.doc.lineAt(item.from).number
      const endLine = state.doc.lineAt(item.to).number
      for (let ln = startLine; ln <= endLine; ln++) {
        const line = state.doc.line(ln)
        const classes = ['wx-abstract-line']
        if (ln === startLine) classes.push('wx-abstract-top')
        if (ln === endLine) classes.push('wx-abstract-bottom')
        ranges.push(Decoration.line({ class: classes.join(' ') }).range(line.from))
      }
      if (!selectionIntersects(selection, item.from, item.contentFrom)) {
        ranges.push(
          Decoration.replace({
            widget: new AbstractHeaderWidget(item.from),
          }).range(item.from, item.contentFrom)
        )
      }
      if (!selectionIntersects(selection, item.contentTo, item.to)) {
        ranges.push(
          Decoration.replace({
            widget: new AbstractFooterWidget(item.contentTo),
          }).range(item.contentTo, item.to)
        )
      }
      continue
    }

    if (selectionIntersects(selection, item.from, item.to)) continue

    if (item.kind === 'displayMath') {
      ranges.push(
        Decoration.replace({
          widget: new MathWidget(item.tex, item.block, macros, macroHash, item.from, item.to),
          block: item.block,
        }).range(item.from, item.to)
      )
    } else if (item.kind === 'image') {
      ranges.push(
        Decoration.replace({
          widget: new ImageWidget(item.imagePath, item.optionsText, item.from),
          block: true,
        }).range(item.from, item.to)
      )
    } else if (item.kind === 'footnote') {
      ranges.push(
        Decoration.replace({
          widget: new FootnoteWidget(item.marker, item.preview, item.editPos),
        }).range(item.from, item.to)
      )
    } else {
      ranges.push(
        Decoration.replace({
          widget: new DividerWidget(item.label, item.from),
        }).range(item.from, item.to)
      )
    }
  }

  return Decoration.set(ranges, true)
}

/**
 * Builds viewport-windowed inline decorations using cached preambleEnd & macros.
 */
export function buildInlineDecorations(
  state: EditorState,
  visibleRanges: readonly { from: number; to: number }[]
): DecorationSet {
  const index = getDocIndex(state)
  const styleRules = getStyleRules(state)
  const docText = state.doc.toString()
  const selection = state.selection
  const { macros, hash: macroHash } = index.macros

  const ranges = collectInlineMarkAndHideDecorations(
    state,
    visibleRanges,
    index.preambleEnd,
    index.textMacros,
    styleRules,
    getMarkerState(state),
    index.fontSizePt,
    getReviewView(state)
  )
  const tree = syntaxTree(state)

  for (const vis of visibleRanges) {
    const scanFrom = Math.max(vis.from, index.preambleEnd)
    if (scanFrom >= vis.to) continue

    tree.iterate({
      from: scanFrom,
      to: vis.to,
      enter(ref) {
        if (ref.name === 'DisplayMathDollar' || ref.name === 'DisplayMathBracket') {
          return false
        }

        if (ref.name === 'InlineMathDollar' || ref.name === 'InlineMathParen') {
          const delimLen = ref.name === 'InlineMathDollar' ? 1 : 2
          const raw = docText.slice(ref.from, ref.to)
          if (
            ref.to - ref.from >= delimLen * 2 &&
            !raw.includes('\n') &&
            !selectionIntersects(selection, ref.from, ref.to)
          ) {
            const inner = docText.slice(ref.from + delimLen, ref.to - delimLen)
            ranges.push(
              Decoration.replace({
                widget: new MathWidget(inner, false, macros, macroHash, ref.from, ref.to),
              }).range(ref.from, ref.to)
            )
          }
          return false
        }

        if (ref.name === 'CommandName') {
          const cmd = docText.slice(ref.from, ref.to)
          if (cmd === '\\item' && !selectionIntersects(selection, ref.from, ref.to)) {
            ranges.push(
              Decoration.replace({
                widget: new BulletWidget(ref.from),
              }).range(ref.from, ref.to)
            )
          }
        }
      },
    })
  }

  return Decoration.set(ranges, true)
}

const blockDecorationsField = StateField.define<DecorationSet>({
  create(state) {
    return buildBlockDecorations(state)
  },
  update(decorations, tr) {
    if (
      tr.docChanged ||
      tr.selection ||
      syntaxTree(tr.state) !== syntaxTree(tr.startState) ||
      tr.effects.some((e) => e.is(setStyleRulesEffect) || e.is(setMarkerStateEffect))
    ) {
      return buildBlockDecorations(tr.state)
    }
    return decorations
  },
  provide: (field) => EditorView.decorations.from(field),
})

const inlineDecorationsPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet

    constructor(view: EditorView) {
      this.decorations = buildInlineDecorations(view.state, view.visibleRanges)
    }

    update(update: ViewUpdate) {
      const treeChanged = syntaxTree(update.state) !== syntaxTree(update.startState)
      const rulesChanged = update.transactions.some((tr) =>
        tr.effects.some(
          (e) =>
            e.is(setStyleRulesEffect) ||
            e.is(setCompletionsVersionEffect) ||
            e.is(setMarkerStateEffect) ||
            e.is(setMarkupViewEffect) ||
            e.is(setCommentRailEffect)
        )
      )
      if (
        update.docChanged ||
        update.selectionSet ||
        update.viewportChanged ||
        treeChanged ||
        rulesChanged
      ) {
        this.decorations = buildInlineDecorations(update.state, update.view.visibleRanges)
      }
    }
  },
  {
    decorations: (plugin) => plugin.decorations,
  }
)

export function latexVisualDecorations(): Extension {
  return [
    styleRulePackField,
    markerStateField,
    markupViewField,
    commentRailField,
    latexDocIndexField,
    blockDecorationsField,
    inlineDecorationsPlugin,
  ]
}

/** Body commands the visual grammar does not understand (for the WriTeX sidebar). */
export function computeGrammarGaps(state: EditorState): GrammarGap[] {
  const index = getDocIndex(state)
  const mathSpans = index.environments
    .filter((env) => MATH_ENVIRONMENTS.has(env.name))
    .map((env) => ({ from: env.from, to: env.to }))
  return findGrammarGaps(state, index.preambleEnd, getStyleRules(state), index.textMacros, mathSpans)
}
