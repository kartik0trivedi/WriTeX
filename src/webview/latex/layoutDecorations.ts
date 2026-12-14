import type { SyntaxNode } from '@lezer/common'
import { Decoration } from '@codemirror/view'
import { layoutCategoryOfCommand, type MarkerState } from '../../shared/layout'
import { LayoutMarkerWidget, markerLabel, markerVisible, spacingBandPx } from './layoutMarkers'
import { readCommandArgs } from './parser'
import type { DecorationContext } from './reviewDecorations'

/**
 * Decorates colour-coded layout commands (`\vspace`, `\newpage`, `\noindent`, etc.)
 * as compact interactive chips and spacing bands when layout markers are enabled.
 * Returns true if `cmd` was handled.
 */
export function decorateLayoutMarker(
  cmd: string,
  node: SyntaxNode,
  from: number,
  to: number,
  ctx: DecorationContext,
  markers: MarkerState,
  fontSizePt: number
): boolean {
  const layoutCategory = layoutCategoryOfCommand(cmd)
  if (!layoutCategory || layoutCategory === 'label' || !markerVisible(markers, layoutCategory)) {
    return false
  }

  const { state, docText, selection, ranges, selectionIntersects } = ctx
  const takesArg = /^\\(?:vspace|hspace|addvspace)\*?$/.test(cmd)
  let end = to
  let argText: string | undefined
  if (takesArg) {
    const args = readCommandArgs(node, docText, 1, 0)
    if (!args) return true
    end = args.to
    const a = args.requiredArgs[0]
    argText = docText.slice(a.contentFrom, a.contentTo)
  } else if (cmd === '\\pagebreak') {
    const args = readCommandArgs(node, docText, 0, 1)
    if (args) end = args.to
  }

  const lineFrom = state.doc.lineAt(from)
  const aloneOnLine =
    docText.slice(lineFrom.from, from).trim() === '' &&
    docText.slice(end, lineFrom.to).trim() === ''

  if (selectionIntersects(selection, from, end) || docText.slice(from, end).includes('\n')) {
    ranges.push(Decoration.mark({ class: `wx-lm-raw wx-lm-${layoutCategory}` }).range(from, end))
    return true
  }

  let hideTo = end
  if (!aloneOnLine && docText[hideTo] === ' ') hideTo += 1
  const label = markerLabel(layoutCategory, cmd, argText)
  ranges.push(
    Decoration.replace({
      widget: new LayoutMarkerWidget(layoutCategory, label, docText.slice(from, end), from),
    }).range(from, hideTo)
  )

  if (aloneOnLine) {
    const band = layoutCategory === 'spacing' ? spacingBandPx(cmd, argText, fontSizePt) : null
    const classes = ['wx-lm-line', `wx-lm-line-${layoutCategory}`]
    const attributes: Record<string, string> = {}
    if (band !== null) {
      classes.push(band < 0 ? 'wx-lm-band wx-lm-band-negative' : 'wx-lm-band')
      attributes.style = `--wx-lm-gap: ${Math.abs(band)}px`
    }
    ranges.push(Decoration.line({ class: classes.join(' '), attributes }).range(lineFrom.from))
  }

  return true
}
