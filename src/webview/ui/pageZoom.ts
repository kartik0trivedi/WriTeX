/**
 * Applies the page zoom. CSS `zoom` scales the page and lays it out again, so lines still wrap to
 * fit. Rects and `coordsAtPos` are in screen pixels; `offsetHeight` and styles set inside the page
 * are not, so convert with `getPageScale()`.
 */
import { EditorView } from '@codemirror/view'
import { DEFAULT_ZOOM, clampZoom } from '../../shared/pageZoom'

let zoom = DEFAULT_ZOOM

export const getPageZoom = (): number => zoom
export const getPageScale = (): number => zoom / 100

/** Sets the zoom and keeps the text being read in place. */
export function setPageZoom(percent: number, view: EditorView | null): void {
  const next = clampZoom(percent)
  if (next === zoom) return
  const anchor = view ? readingAnchor(view) : null
  zoom = next
  document.documentElement.style.setProperty('--wx-zoom', String(next / 100))
  if (!view) return
  view.requestMeasure()
  if (anchor) {
    view.dispatch({
      effects: EditorView.scrollIntoView(anchor.pos, { y: 'start', yMargin: anchor.offset }),
    })
  }
}

/** The cursor when it is on screen, otherwise the text at the top. */
function readingAnchor(view: EditorView): { pos: number; offset: number } | null {
  const shell = document.getElementById('writex-shell')
  if (!shell || shell.scrollTop === 0) return null
  const area = shell.getBoundingClientRect()
  const { head } = view.state.selection.main
  const cursor = view.coordsAtPos(head)
  if (cursor && cursor.top >= area.top && cursor.bottom <= area.bottom) {
    return { pos: head, offset: cursor.top - area.top }
  }
  const x = view.contentDOM.getBoundingClientRect().left + 4
  const pos = view.posAtCoords({ x, y: area.top + 8 }, false)
  return { pos, offset: (view.coordsAtPos(pos)?.top ?? area.top) - area.top }
}
