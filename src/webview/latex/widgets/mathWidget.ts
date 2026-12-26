import { EditorView, WidgetType } from '@codemirror/view'
import katex from 'katex'

const MAX_CACHE_SIZE = 400
const htmlCache = new Map<string, { html: string; isError: boolean }>()

/** KaTeX has no `\label`; it prints nothing in LaTeX, so it is left out of the preview. */
export function stripMathLabels(tex: string): string {
  return tex.replace(/\\label\s*\{[^{}]*\}/g, '')
}

function renderKatexCached(
  tex: string,
  displayMode: boolean,
  macros: Record<string, string>,
  macroHash: string
): { html: string; isError: boolean } {
  const key = `${displayMode ? 'D' : 'I'}|${macroHash}|${tex}`
  const existing = htmlCache.get(key)
  if (existing) {
    // Refresh LRU order
    htmlCache.delete(key)
    htmlCache.set(key, existing)
    return existing
  }

  let result: { html: string; isError: boolean }
  const trimmed = stripMathLabels(tex).trim()
  if (!trimmed) {
    result = { html: '<span class="wx-math-empty">∅</span>', isError: false }
  } else {
    try {
      const html = katex.renderToString(trimmed, {
        displayMode,
        throwOnError: true,
        strict: 'ignore',
        trust: false,
        macros: { ...macros },
      })
      result = { html, isError: false }
    } catch (err) {
      const fallback = katex.renderToString(trimmed, {
        displayMode,
        throwOnError: false,
        strict: 'ignore',
        trust: false,
        macros: { ...macros },
      })
      const message = err instanceof Error ? err.message : 'Invalid LaTeX math'
      result = {
        html: `<span class="wx-math-error" title="${escapeAttr(message)}">${fallback}</span>`,
        isError: true,
      }
    }
  }

  if (htmlCache.size >= MAX_CACHE_SIZE) {
    const oldestKey = htmlCache.keys().next().value
    if (oldestKey !== undefined) htmlCache.delete(oldestKey)
  }
  htmlCache.set(key, result)
  return result
}

function escapeAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
}

export class MathWidget extends WidgetType {
  constructor(
    readonly tex: string,
    readonly displayMode: boolean,
    readonly macros: Record<string, string>,
    readonly macroHash: string,
    readonly nodeFrom: number,
    readonly nodeTo: number
  ) {
    super()
  }

  eq(other: MathWidget): boolean {
    return (
      other.tex === this.tex &&
      other.displayMode === this.displayMode &&
      other.macroHash === this.macroHash
    )
  }

  toDOM(view: EditorView): HTMLElement {
    const el = document.createElement(this.displayMode ? 'div' : 'span')
    el.className = this.displayMode ? 'wx-math-display' : 'wx-math-inline'
    el.setAttribute('role', 'math')
    el.setAttribute('aria-label', this.tex)

    const { html, isError } = renderKatexCached(
      this.tex,
      this.displayMode,
      this.macros,
      this.macroHash
    )
    if (isError) el.classList.add('wx-math-has-error')
    el.innerHTML = html

    el.addEventListener('mousedown', (event) => {
      event.preventDefault()
      const pos = Math.min(this.nodeFrom + 1, this.nodeTo)
      view.dispatch({
        selection: { anchor: pos },
        scrollIntoView: true,
      })
      view.focus()
    })

    return el
  }

  ignoreEvent(): boolean {
    return true
  }
}
