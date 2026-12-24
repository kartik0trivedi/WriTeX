import type { SyntaxNode } from '@lezer/common'
import type { EditorSelection, EditorState, Range } from '@codemirror/state'
import { Decoration } from '@codemirror/view'
import {
  REVIEW_COMMANDS,
  authorSlot,
  parseKeyVals,
} from '../../shared/review'
import { readCommandArgs } from './parser'
import type { ReviewView } from './reviewState'
import { CommentAnchorWidget, ReviewNoteWidget } from './reviewWidgets'

export interface DecorationContext {
  state: EditorState
  docText: string
  selection: EditorSelection
  ranges: Range<Decoration>[]
  addHide: (from: number, to: number) => void
  selectionIntersects: (sel: EditorSelection, from: number, to: number) => boolean
  selectionTouches: (sel: EditorSelection, from: number, to: number) => boolean
}

/**
 * Decorates a `changes`-package review command (`\added`, `\deleted`, `\replaced`,
 * `\comment`, `\highlight`). Returns true if `cmd` was handled.
 */
export function decorateReviewCommand(
  cmd: string,
  node: SyntaxNode,
  ctx: DecorationContext,
  review: ReviewView,
  commentReplies: Set<number>
): boolean {
  const reviewKind = REVIEW_COMMANDS[cmd]
  if (!reviewKind) return false

  const { state, docText, selection, ranges, addHide, selectionIntersects, selectionTouches } = ctx
  const needed = reviewKind === 'replaced' ? 2 : 1
  const args = readCommandArgs(node, docText, needed, 1)
  if (!args || args.requiredArgs.length < needed) return true

  const opt = args.optionalArgs[0]
  const kv = opt ? parseKeyVals(docText.slice(opt.contentFrom, opt.contentTo)) : {}
  const author = kv.id ?? ''
  const slot = authorSlot(author)
  const body = args.requiredArgs[0]
  const old = reviewKind === 'replaced' ? args.requiredArgs[1] : undefined
  const last = old ?? body
  const multiLine = docText.slice(args.from, args.to).includes('\n')

  // Suggestions are settled from the popover, so only highlights open up for editing
  const touchesSyntax =
    reviewKind === 'highlight' &&
    (selectionTouches(selection, args.from, body.contentFrom) ||
      selectionTouches(selection, last.contentTo, args.to))
  const inside = selectionIntersects(selection, args.from, args.to)
  const active = review.rail && inside
  const authorAttr = { 'data-author': author, title: `${author || 'Unknown'} · ${reviewKind}` }

  if (reviewKind === 'comment') {
    const text = docText.slice(body.contentFrom, body.contentTo)
    if (inside && !review.rail) {
      ranges.push(Decoration.mark({ class: 'wx-rv-raw' }).range(args.from, args.to))
      return true
    }
    if (multiLine) {
      ranges.push(Decoration.mark({ class: 'wx-rv-raw' }).range(args.from, args.to))
      return true
    }
    if (review.rail || review.markup === 'none') {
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
        Decoration.replace({ widget: new ReviewNoteWidget(author, text, args.from) }).range(
          args.from,
          args.to
        )
      )
    }
    return true
  }

  const showMarks = review.markup === 'all' || (review.markup === 'simple' && inside)
  if (reviewKind === 'highlight') {
    if (review.markup !== 'none' && body.contentFrom < body.contentTo) {
      const cls = `wx-rv-highlight wx-rv-a${slot}${active ? ' wx-rv-active' : ''}`
      ranges.push(
        Decoration.mark({ class: cls, attributes: authorAttr }).range(
          body.contentFrom,
          body.contentTo
        )
      )
    }
  } else if (reviewKind === 'deleted') {
    if (showMarks && body.contentFrom < body.contentTo) {
      ranges.push(
        Decoration.mark({ class: 'wx-rv-deleted', attributes: authorAttr }).range(
          body.contentFrom,
          body.contentTo
        )
      )
    }
  } else if (showMarks && body.contentFrom < body.contentTo) {
    ranges.push(
      Decoration.mark({ class: 'wx-rv-added', attributes: authorAttr }).range(
        body.contentFrom,
        body.contentTo
      )
    )
  }
  if (old && showMarks && old.contentFrom < old.contentTo) {
    ranges.push(
      Decoration.mark({ class: 'wx-rv-deleted', attributes: authorAttr }).range(
        old.contentFrom,
        old.contentTo
      )
    )
  }

  if (touchesSyntax) return true

  if (!showMarks && reviewKind === 'deleted' && !multiLine && !inside) {
    ranges.push(Decoration.replace({}).range(args.from, args.to))
  } else if (
    !showMarks &&
    old &&
    !inside &&
    !docText.slice(body.contentTo, args.to).includes('\n')
  ) {
    addHide(args.from, body.contentFrom)
    ranges.push(Decoration.replace({}).range(body.contentTo, args.to))
  } else {
    addHide(args.from, body.contentFrom)
    if (old) addHide(body.contentTo, old.contentFrom)
    addHide(last.contentTo, args.to)
  }
  if (review.markup === 'simple' && reviewKind !== 'highlight') {
    ranges.push(
      Decoration.line({ class: 'wx-rv-changebar' }).range(state.doc.lineAt(args.from).from)
    )
  }
  if (reviewKind === 'highlight' && kv.comment && !review.rail && review.markup !== 'none') {
    ranges.push(
      Decoration.widget({
        widget: new ReviewNoteWidget(author, kv.comment, args.from),
        side: 1,
      }).range(args.to)
    )
  }

  return true
}
