import { syntaxTree } from '@codemirror/language'
import { type EditorState, type Extension, type Range, StateField } from '@codemirror/state'
import { Decoration, type DecorationSet, EditorView, WidgetType } from '@codemirror/view'
import { ImageWidget } from '../latex/widgets/imageWidget'
import { MathWidget } from '../latex/widgets/mathWidget'
import { typstMathToLatex } from './mathTranslator'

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

function buildTypstDecorations(state: EditorState): DecorationSet {
  const ranges: Range<Decoration>[] = []
  const doc = state.doc
  const tree = syntaxTree(state)
  let footnoteCount = 0

  tree.iterate({
    enter(node) {
      const name = node.name
      const from = node.from
      const to = node.to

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
    if (tr.docChanged || tr.selection) {
      return buildTypstDecorations(tr.state)
    }
    return prev
  },
  provide: (field) => EditorView.decorations.from(field),
})

export function typstVisualDecorations(): Extension {
  return typstDecorationsField
}
