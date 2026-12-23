import { syntaxTree } from '@codemirror/language'
import { type EditorState, type Extension, type Range, StateField } from '@codemirror/state'
import { Decoration, type DecorationSet, EditorView, WidgetType } from '@codemirror/view'
import { authorSlot, groupCommentThreads } from '../../shared/review'
import type { CommandVisualRole } from '../../shared/styleRules'
import { findTypstPreamble } from '../../shared/typstIndex'
import { scanTypstReviewMarks } from '../../shared/typstReview'
import {
  commentRailField,
  getReviewView,
  markupViewField,
  setCommentRailEffect,
  setMarkupViewEffect,
} from '../latex/reviewState'
import { CommentAnchorWidget, IncludeWidget, ReviewNoteWidget } from '../latex/reviewWidgets'
import { getStyleRules, setStyleRulesEffect, styleRulePackField } from '../latex/widgetDecorations'
import { ImageWidget } from '../latex/widgets/imageWidget'
import { MathWidget } from '../latex/widgets/mathWidget'
import { PreambleWidget } from '../latex/widgets/preambleWidget'
import { typstMathToLatex } from './mathTranslator'
import { TypstTableWidget } from './tableParser'

class BulletWidget extends WidgetType {
  eq(): boolean {
    return true
  }
  toDOM(): HTMLElement {
    const el = document.createElement('span')
    el.className = 'wx-list-bullet'
    el.textContent = '• '
    return el
  }
  ignoreEvent(): boolean {
    return false
  }
}

class FootnoteBadgeWidget extends WidgetType {
  constructor(
    readonly index: number,
    readonly preview: string
  ) {
    super()
  }
  eq(other: FootnoteBadgeWidget): boolean {
    return other.index === this.index && other.preview === this.preview
  }
  toDOM(): HTMLElement {
    const sup = document.createElement('sup')
    sup.className = 'wx-footnote-ref'
    sup.textContent = String(this.index)
    sup.title = this.preview
    return sup
  }
  ignoreEvent(): boolean {
    return false
  }
}

function selectionTouches(state: EditorState, from: number, to: number): boolean {
  for (const range of state.selection.ranges) {
    if (range.from <= to && range.to >= from) return true
  }
  return false
}

function hideRange(from: number, to: number): Range<Decoration> {
  return Decoration.replace({}).range(from, to)
}

const REVIEW_FN_NAMES = new Set(['add', 'del', 'replace', 'hl', 'comment'])

function roleToCssClass(role: CommandVisualRole): string | null {
  switch (role) {
    case 'heading1':
      return 'wx-heading-1'
    case 'heading2':
      return 'wx-heading-2'
    case 'heading3':
      return 'wx-heading-3'
    case 'heading4':
      return 'wx-heading-4'
    case 'bold':
      return 'wx-bold'
    case 'italic':
      return 'wx-italic'
    case 'code':
      return 'wx-code'
    case 'underline':
      return 'wx-underline'
    case 'cite':
      return 'wx-cite-chip'
    case 'ref':
      return 'wx-ref-chip'
    case 'label':
      return 'wx-label-pill'
    case 'abstract':
    case 'header-box':
      return 'wx-quote-inline'
    default:
      return null
  }
}

function decorateTypstReviewMarks(state: EditorState, ranges: Range<Decoration>[]): void {
  const docText = state.doc.toString()
  if (!/#(?:add|del|replace|hl|comment)(?=[(\[])/.test(docText)) return

  const review = getReviewView(state)
  const marks = scanTypstReviewMarks(docText)
  if (marks.length === 0) return

  const threads = groupCommentThreads(docText, marks)
  const commentReplies = new Set<number>()
  for (const t of threads) {
    for (const r of t.replies) commentReplies.add(r.from)
  }

  for (const mark of marks) {
    const author = mark.author ?? ''
    const slot = authorSlot(author)
    const multiLine = docText.slice(mark.from, mark.to).includes('\n')
    const inside = selectionTouches(state, mark.from, mark.to)
    const active = review.rail && inside
    const authorAttr = { 'data-author': author, title: `${author || 'Unknown'} · ${mark.kind}` }

    if (mark.kind === 'comment') {
      const text = mark.comment ?? ''
      if ((inside && !review.rail) || multiLine) {
        ranges.push(Decoration.mark({ class: 'wx-rv-raw' }).range(mark.from, mark.to))
        continue
      }
      if (review.rail || review.markup === 'none') {
        if (review.markup === 'none' || commentReplies.has(mark.from)) {
          ranges.push(Decoration.replace({}).range(mark.from, mark.to))
        } else {
          ranges.push(
            Decoration.replace({
              widget: new CommentAnchorWidget(author, slot, mark.from, active),
            }).range(mark.from, mark.to)
          )
        }
      } else {
        ranges.push(
          Decoration.replace({ widget: new ReviewNoteWidget(author, text, mark.from) }).range(
            mark.from,
            mark.to
          )
        )
      }
      continue
    }

    const bodyContentFrom = mark.body.from + 1
    const bodyContentTo = mark.body.to - 1
    const oldContentFrom = mark.old ? mark.old.from + 1 : undefined
    const oldContentTo = mark.old ? mark.old.to - 1 : undefined

    const touchesSyntax =
      mark.kind === 'replaced' && mark.old
        ? selectionTouches(state, mark.from, oldContentFrom!) ||
          selectionTouches(state, oldContentTo!, bodyContentFrom) ||
          selectionTouches(state, bodyContentTo, mark.to)
        : selectionTouches(state, mark.from, bodyContentFrom) ||
          selectionTouches(state, bodyContentTo, mark.to)

    const showMarks = review.markup === 'all'

    if (mark.kind === 'highlight') {
      if (review.markup !== 'none' && bodyContentFrom < bodyContentTo) {
        const cls = `wx-rv-highlight wx-rv-a${slot}${active ? ' wx-rv-active' : ''}`
        ranges.push(
          Decoration.mark({ class: cls, attributes: authorAttr }).range(
            bodyContentFrom,
            bodyContentTo
          )
        )
      }
    } else if (mark.kind === 'deleted') {
      if (showMarks && bodyContentFrom < bodyContentTo) {
        ranges.push(
          Decoration.mark({ class: 'wx-rv-deleted', attributes: authorAttr }).range(
            bodyContentFrom,
            bodyContentTo
          )
        )
      }
    } else if (showMarks && bodyContentFrom < bodyContentTo) {
      ranges.push(
        Decoration.mark({ class: 'wx-rv-added', attributes: authorAttr }).range(
          bodyContentFrom,
          bodyContentTo
        )
      )
    }

    if (mark.old && showMarks && oldContentFrom! < oldContentTo!) {
      ranges.push(
        Decoration.mark({ class: 'wx-rv-deleted', attributes: authorAttr }).range(
          oldContentFrom!,
          oldContentTo!
        )
      )
    }

    if (touchesSyntax) continue

    if (!showMarks && mark.kind === 'deleted' && !multiLine && !inside) {
      ranges.push(Decoration.replace({}).range(mark.from, mark.to))
    } else if (
      !showMarks &&
      mark.old &&
      !inside &&
      !docText.slice(mark.from, bodyContentFrom).includes('\n')
    ) {
      ranges.push(Decoration.replace({}).range(mark.from, bodyContentFrom))
      ranges.push(hideRange(bodyContentTo, mark.to))
    } else if (mark.old) {
      ranges.push(hideRange(mark.from, oldContentFrom!))
      ranges.push(hideRange(oldContentTo!, bodyContentFrom))
      ranges.push(hideRange(bodyContentTo, mark.to))
    } else {
      ranges.push(hideRange(mark.from, bodyContentFrom))
      ranges.push(hideRange(bodyContentTo, mark.to))
    }

    if (review.markup === 'simple' && mark.kind !== 'highlight') {
      ranges.push(
        Decoration.line({ class: 'wx-rv-changebar' }).range(state.doc.lineAt(mark.from).from)
      )
    }

    if (mark.kind === 'highlight' && mark.comment && !review.rail && review.markup !== 'none') {
      ranges.push(
        Decoration.widget({
          widget: new ReviewNoteWidget(author, mark.comment, mark.from),
          side: 1,
        }).range(mark.to)
      )
    }
  }
}

function buildTypstDecorations(state: EditorState): DecorationSet {
  const ranges: Range<Decoration>[] = []
  const doc = state.doc
  const docText = doc.toString()
  const tree = syntaxTree(state)
  const styleRules = getStyleRules(state)
  let footnoteCount = 0

  // Collapse leading #import / #set / #show / #let preamble block when cursor is outside it
  const preamble = findTypstPreamble(docText)
  let preambleHiddenEnd = -1
  if (preamble && !selectionTouches(state, preamble.from, preamble.to)) {
    ranges.push(
      Decoration.replace({
        widget: new PreambleWidget(
          preamble.from,
          'Typst',
          preamble.importCount,
          preamble.ruleCount
        ),
        block: true,
      }).range(preamble.from, preamble.to)
    )
    preambleHiddenEnd = preamble.to
  }

  decorateTypstReviewMarks(state, ranges)

  tree.iterate({
    enter(node) {
      const name = node.name
      const from = node.from
      const to = node.to
      if (preambleHiddenEnd >= 0 && to <= preambleHiddenEnd) return false

      if (name === 'Heading') {
        const marker = node.node.getChild('HeadingMarker')
        if (!marker) return
        const level = Math.min(4, Math.max(1, marker.to - marker.from))
        const headingClass = `wx-heading-${level}`
        // Find start of text after `=== `
        let contentFrom = marker.to
        while (contentFrom < to && doc.sliceString(contentFrom, contentFrom + 1) === ' ') {
          contentFrom += 1
        }
        if (!selectionTouches(state, from, contentFrom)) {
          ranges.push(hideRange(from, contentFrom))
        }
        if (contentFrom < to) {
          ranges.push(Decoration.mark({ class: headingClass }).range(contentFrom, to))
        }
        return
      }

      if (name === 'Strong') {
        const markers = node.node.getChildren('StrongMarker')
        if (markers.length >= 2) {
          const open = markers[0]
          const close = markers[markers.length - 1]
          const active = selectionTouches(state, open.from, open.to) || selectionTouches(state, close.from, close.to)
          if (!active) {
            ranges.push(hideRange(open.from, open.to))
            ranges.push(hideRange(close.from, close.to))
          }
          if (open.to < close.from) {
            ranges.push(Decoration.mark({ class: 'wx-bold' }).range(open.to, close.from))
          }
        }
        return
      }

      if (name === 'Emph') {
        const markers = node.node.getChildren('EmphMarker')
        if (markers.length >= 2) {
          const open = markers[0]
          const close = markers[markers.length - 1]
          const active = selectionTouches(state, open.from, open.to) || selectionTouches(state, close.from, close.to)
          if (!active) {
            ranges.push(hideRange(open.from, open.to))
            ranges.push(hideRange(close.from, close.to))
          }
          if (open.to < close.from) {
            ranges.push(Decoration.mark({ class: 'wx-italic' }).range(open.to, close.from))
          }
        }
        return
      }

      if (name === 'Raw') {
        const text = doc.sliceString(from, to)
        const isBlock = text.startsWith('```')
        if (!isBlock) {
          const delims = node.node.getChildren('RawDelim')
          if (delims.length >= 2) {
            const open = delims[0]
            const close = delims[delims.length - 1]
            const active = selectionTouches(state, open.from, open.to) || selectionTouches(state, close.from, close.to)
            if (!active) {
              ranges.push(hideRange(open.from, open.to))
              ranges.push(hideRange(close.from, close.to))
            }
            if (open.to < close.from) {
              ranges.push(Decoration.mark({ class: 'wx-code' }).range(open.to, close.from))
            }
          }
        } else {
          ranges.push(Decoration.mark({ class: 'wx-code-block' }).range(from, to))
        }
        return false
      }

      if (name === 'ListMarker') {
        let markerEnd = to
        if (doc.sliceString(to, to + 1) === ' ') markerEnd = to + 1
        if (!selectionTouches(state, from, markerEnd)) {
          ranges.push(Decoration.replace({ widget: new BulletWidget() }).range(from, markerEnd))
        }
        return
      }

      if (name === 'Equation') {
        if (selectionTouches(state, from, to)) return false
        const raw = doc.sliceString(from, to)
        if (raw.length >= 2 && raw.startsWith('$') && raw.endsWith('$')) {
          const inner = raw.slice(1, -1)
          const displayMode = /^\s/.test(inner) && /\s$/.test(inner)
          const tex = typstMathToLatex(inner)
          const widget = new MathWidget(tex, displayMode, {}, 'typst', from, to)
          ranges.push(
            Decoration.replace({
              widget,
              block: displayMode && doc.lineAt(from).from === from && doc.lineAt(to).to === to,
            }).range(from, to)
          )
        }
        return false
      }

      if (name === 'Ref') {
        if (!selectionTouches(state, from, to)) {
          ranges.push(Decoration.mark({ class: 'wx-ref-chip' }).range(from, to))
        }
        return false
      }

      if (name === 'Label') {
        if (!selectionTouches(state, from, to)) {
          ranges.push(Decoration.mark({ class: 'wx-label-pill' }).range(from, to))
        }
        return false
      }

      if (name === 'Link') {
        const href = doc.sliceString(from, to)
        ranges.push(
          Decoration.mark({
            class: 'wx-link',
            attributes: { 'data-href': href, title: `${href} (Cmd/Ctrl+Click to open)` },
          }).range(from, to)
        )
        return false
      }

      if (name === 'LineComment' || name === 'BlockComment') {
        ranges.push(Decoration.mark({ class: 'wx-comment-muted' }).range(from, to))
        return false
      }

      if (name === 'FuncCall') {
        const raw = doc.sliceString(from, to)
        const identNode = node.node.firstChild
        const fnName = identNode ? doc.sliceString(identNode.from, identNode.to) : ''

        // Check preceding `#`
        const hashFrom = from > 0 && doc.sliceString(from - 1, from) === '#' ? from - 1 : from

        if (REVIEW_FN_NAMES.has(fnName)) {
          return
        }

        if (fnName === 'underline' || fnName === 'smallcaps' || fnName === 'quote') {
          const contentBlock = node.node.getChild('Args')?.getChild('ContentBlock')
          if (contentBlock && contentBlock.to - contentBlock.from >= 2) {
            const innerFrom = contentBlock.from + 1
            const innerTo = contentBlock.to - 1
            const touchEdge =
              selectionTouches(state, hashFrom, innerFrom) ||
              selectionTouches(state, innerTo, to)
            if (!touchEdge) {
              ranges.push(hideRange(hashFrom, innerFrom))
              ranges.push(hideRange(innerTo, to))
            }
            if (innerFrom < innerTo) {
              const cls =
                fnName === 'underline'
                  ? 'wx-underline'
                  : fnName === 'smallcaps'
                    ? 'wx-smallcaps'
                    : 'wx-quote-inline'
              ranges.push(Decoration.mark({ class: cls }).range(innerFrom, innerTo))
            }
          }
          return
        }

        if (fnName === 'footnote') {
          footnoteCount += 1
          if (!selectionTouches(state, hashFrom, to)) {
            const innerMatch = /\[([\s\S]*)\]$/.exec(raw)
            const preview = innerMatch ? innerMatch[1].trim() : raw
            ranges.push(
              Decoration.replace({
                widget: new FootnoteBadgeWidget(footnoteCount, preview),
              }).range(hashFrom, to)
            )
            return false
          }
          return
        }

        if (fnName === 'link') {
          const m = /^link\(\s*"([^"]+)"\s*\)\[([\s\S]*)\]$/.exec(raw)
          if (m) {
            const href = m[1]
            const openEnd = from + raw.indexOf('[') + 1
            const closeStart = to - 1
            if (
              !selectionTouches(state, hashFrom, openEnd) &&
              !selectionTouches(state, closeStart, to)
            ) {
              ranges.push(hideRange(hashFrom, openEnd))
              ranges.push(hideRange(closeStart, to))
            }
            if (openEnd < closeStart) {
              ranges.push(
                Decoration.mark({
                  class: 'wx-link',
                  attributes: { 'data-href': href, title: `${href} (Cmd/Ctrl+Click to open)` },
                }).range(openEnd, closeStart)
              )
            }
          }
          return
        }

        if (fnName === 'image') {
          const imgMatch = /^image\(\s*"([^"]+)"(?:\s*,\s*([^)]*))?\)/.exec(raw)
          if (imgMatch && !selectionTouches(state, hashFrom, to)) {
            const imgPath = imgMatch[1]
            const opts = (imgMatch[2] ?? '').trim()
            const isFullLine = doc.lineAt(hashFrom).from === hashFrom && doc.lineAt(to).to === to
            ranges.push(
              Decoration.replace({
                widget: new ImageWidget(imgPath, opts, hashFrom),
                block: isFullLine,
              }).range(hashFrom, to)
            )
            return false
          }
        }

        if (fnName === 'table') {
          if (!selectionTouches(state, hashFrom, to)) {
            const isFullLine = doc.lineAt(hashFrom).from === hashFrom && doc.lineAt(to).to === to
            ranges.push(
              Decoration.replace({
                widget: new TypstTableWidget(doc.sliceString(hashFrom, to), hashFrom, to),
                block: isFullLine,
              }).range(hashFrom, to)
            )
            return false
          }
        }

        // Extensible JSON visual grammar rules (.writex/*.json with dialect: "typst")
        const customRule =
          styleRules.commands[`#${fnName}`] ?? styleRules.commands[fnName]
        if (customRule) {
          if (customRule.role === 'hide') {
            if (!selectionTouches(state, hashFrom, to)) {
              ranges.push(hideRange(hashFrom, to))
            }
            return false
          }
          const cssClass = roleToCssClass(customRule.role)
          const contentBlock = node.node.getChild('Args')?.getChild('ContentBlock')
          if (cssClass && contentBlock && contentBlock.to - contentBlock.from >= 2) {
            const innerFrom = contentBlock.from + 1
            const innerTo = contentBlock.to - 1
            const touchEdge =
              selectionTouches(state, hashFrom, innerFrom) ||
              selectionTouches(state, innerTo, to)
            if (!touchEdge) {
              ranges.push(hideRange(hashFrom, innerFrom))
              ranges.push(hideRange(innerTo, to))
            }
            if (innerFrom < innerTo) {
              ranges.push(Decoration.mark({ class: cssClass }).range(innerFrom, innerTo))
            }
            return
          }
        }
      }

      if (name === 'ModuleInclude') {
        const hashFrom = from > 0 && doc.sliceString(from - 1, from) === '#' ? from - 1 : from
        const raw = doc.sliceString(hashFrom, to)
        const incMatch = /include\s+"([^"\n]+)"/.exec(raw)
        if (incMatch && !selectionTouches(state, hashFrom, to)) {
          ranges.push(
            Decoration.replace({
              widget: new IncludeWidget('include', incMatch[1], hashFrom),
            }).range(hashFrom, to)
          )
          return false
        }
      }
    },
  })

  return Decoration.set(ranges, true)
}

const typstDecorationsField = StateField.define<DecorationSet>({
  create(state) {
    return buildTypstDecorations(state)
  },
  update(prev, tr) {
    if (
      tr.docChanged ||
      tr.selection ||
      tr.effects.some(
        (e) =>
          e.is(setStyleRulesEffect) ||
          e.is(setMarkupViewEffect) ||
          e.is(setCommentRailEffect)
      )
    ) {
      return buildTypstDecorations(tr.state)
    }
    return prev
  },
  provide: (field) => EditorView.decorations.from(field),
})

export function typstVisualDecorations(): Extension {
  return [styleRulePackField, markupViewField, commentRailField, typstDecorationsField]
}
