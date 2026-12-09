import { type EditorState, StateEffect, StateField } from '@codemirror/state'
import { type EditorView, WidgetType } from '@codemirror/view'
import {
  DEFAULT_MARKER_STATE,
  LAYOUT_CATEGORY_GLYPHS,
  type LayoutCategory,
  type MarkerState,
  SKIP_AMOUNTS_PT,
  lengthToPt,
  parseLength,
} from '../../shared/layout'

export const setMarkerStateEffect = StateEffect.define<MarkerState>()

export const markerStateField = StateField.define<MarkerState>({
  create() {
    return DEFAULT_MARKER_STATE
  },
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setMarkerStateEffect)) return effect.value
    }
    return value
  },
})

export function getMarkerState(state: EditorState): MarkerState {
  return state.field(markerStateField, false) ?? { enabled: false, hidden: [] }
}

export function markerVisible(markers: MarkerState, category: LayoutCategory): boolean {
  return markers.enabled && !markers.hidden.includes(category)
}

const SIZE_NAMES: Record<string, string> = {
  '\\tiny': 'tiny',
  '\\scriptsize': 'scriptsize',
  '\\footnotesize': 'footnotesize',
  '\\small': 'small',
  '\\normalsize': 'normal',
  '\\large': 'large',
  '\\Large': 'Large',
  '\\LARGE': 'LARGE',
  '\\huge': 'huge',
  '\\Huge': 'Huge',
}

const BREAK_NAMES: Record<string, string> = {
  '\\newpage': 'new page',
  '\\clearpage': 'clear page',
  '\\cleardoublepage': 'clear double page',
  '\\pagebreak': 'page break',
}

const ALIGN_NAMES: Record<string, string> = {
  '\\centering': 'centered',
  '\\raggedright': 'left',
  '\\raggedleft': 'right',
}

/** Short marker text for a layout command, e.g. `↕ 12pt`, `⤓ new page`, `Aa small`. */
export function markerLabel(category: LayoutCategory, command: string, argText?: string): string {
  const glyph = LAYOUT_CATEGORY_GLYPHS[category]
  switch (category) {
    case 'spacing': {
      const horizontal = command.startsWith('\\hspace')
      const g = horizontal ? '↔' : glyph
      if (argText !== undefined) return `${g} ${argText.trim()}`
      if (command === '\\vfill') return `${g} fill`
      return `${g} ${command.slice(1)}`
    }
    case 'break':
      return `${glyph} ${BREAK_NAMES[command] ?? command.slice(1)}`
    case 'indent':
      return command === '\\noindent' ? `${glyph} no indent` : `${glyph} indent`
    case 'align':
      return `${glyph} ${ALIGN_NAMES[command] ?? command.slice(1)}`
    case 'size':
      return `${glyph} ${SIZE_NAMES[command] ?? command.slice(1)}`
    case 'label':
      return `${glyph} ${argText ?? ''}`
  }
}

/** Approximate on-screen height (px) for a vertical space, used for the band under the marker. */
export function spacingBandPx(command: string, argText: string | undefined, fontSizePt: number): number | null {
  if (command.startsWith('\\hspace')) return null
  let pt: number | null = null
  if (argText !== undefined) {
    const len = parseLength(argText)
    pt = len ? lengthToPt(len, fontSizePt) : null
  } else if (SKIP_AMOUNTS_PT[command] !== undefined) {
    pt = SKIP_AMOUNTS_PT[command]
  }
  if (pt === null) return null
  return Math.max(-40, Math.min(96, Math.round(pt * 1.333)))
}

export class LayoutMarkerWidget extends WidgetType {
  constructor(
    readonly category: LayoutCategory,
    readonly label: string,
    readonly title: string,
    readonly nodeFrom: number
  ) {
    super()
  }

  eq(other: LayoutMarkerWidget): boolean {
    return (
      other.category === this.category &&
      other.label === this.label &&
      other.title === this.title &&
      other.nodeFrom === this.nodeFrom
    )
  }

  toDOM(view: EditorView): HTMLElement {
    const span = document.createElement('span')
    span.className = `wx-lm wx-lm-${this.category}`
    span.textContent = this.label
    span.title = `${this.title} — click to edit`
    span.dataset.from = String(this.nodeFrom)
    span.addEventListener('mousedown', (event) => {
      event.preventDefault()
      view.dispatch({ selection: { anchor: this.nodeFrom }, scrollIntoView: true })
      view.focus()
    })
    return span
  }

  ignoreEvent(): boolean {
    return true
  }
}
