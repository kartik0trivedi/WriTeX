import { EditorView, WidgetType } from '@codemirror/view'

export class PreambleWidget extends WidgetType {
  constructor(
    readonly from: number,
    readonly documentClass: string | undefined,
    readonly packageCount: number,
    readonly macroCount: number,
    readonly letterheadLines?: string[]
  ) {
    super()
  }

  eq(other: PreambleWidget): boolean {
    return (
      other.documentClass === this.documentClass &&
      other.packageCount === this.packageCount &&
      other.macroCount === this.macroCount &&
      JSON.stringify(other.letterheadLines ?? null) === JSON.stringify(this.letterheadLines ?? null)
    )
  }

  toDOM(view: EditorView): HTMLElement {
    const wrapper = document.createElement('div')
    wrapper.className = 'wx-preamble-wrap'

    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'wx-preamble-pill'

    const parts: string[] = ['Document Preamble']
    if (this.documentClass) parts.push(this.documentClass)
    if (this.packageCount > 0) {
      parts.push(`${this.packageCount} ${this.packageCount === 1 ? 'package' : 'packages'}`)
    }
    if (this.macroCount > 0) {
      parts.push(`${this.macroCount} ${this.macroCount === 1 ? 'macro' : 'macros'}`)
    }

    const label = document.createElement('span')
    label.className = 'wx-preamble-label'
    label.textContent = parts.join(' · ')

    const hint = document.createElement('span')
    hint.className = 'wx-preamble-hint'
    hint.textContent = 'Click to edit'

    button.append(label, hint)

    const openPreamble = (event: MouseEvent) => {
      event.preventDefault()
      view.dispatch({
        selection: { anchor: this.from },
        scrollIntoView: true,
      })
      view.focus()
    }
    button.addEventListener('mousedown', openPreamble)
    wrapper.appendChild(button)

    if (this.letterheadLines && this.letterheadLines.length > 0) {
      const card = document.createElement('div')
      card.className = 'wx-letterhead-card'
      card.title = 'Letterhead from \\chead (click to edit preamble)'
      card.addEventListener('mousedown', openPreamble)

      this.letterheadLines.forEach((lineText, idx) => {
        const div = document.createElement('div')
        div.className = idx === 0 ? 'wx-letterhead-primary' : 'wx-letterhead-sub'
        div.textContent = lineText
        card.appendChild(div)
      })
      wrapper.appendChild(card)
    }

    return wrapper
  }

  ignoreEvent(): boolean {
    return true
  }
}
