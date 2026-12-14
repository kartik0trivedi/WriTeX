import { EditorView, WidgetType } from '@codemirror/view'

export class InlineTextWidget extends WidgetType {
  constructor(
    readonly text: string,
    readonly className: string,
    readonly nodeFrom: number,
    readonly tooltip?: string
  ) {
    super()
  }

  eq(other: InlineTextWidget): boolean {
    return (
      other.text === this.text &&
      other.className === this.className &&
      other.tooltip === this.tooltip
    )
  }

  toDOM(view: EditorView): HTMLElement {
    const span = document.createElement('span')
    span.className = this.className
    span.textContent = this.text
    if (this.tooltip) span.title = this.tooltip
    span.addEventListener('mousedown', (event) => {
      event.preventDefault()
      view.dispatch({ selection: { anchor: this.nodeFrom } })
      view.focus()
    })
    return span
  }

  ignoreEvent(): boolean {
    return true
  }
}

export class BulletWidget extends WidgetType {
  constructor(readonly nodeFrom: number) {
    super()
  }

  eq(): boolean {
    return true
  }

  toDOM(view: EditorView): HTMLElement {
    const span = document.createElement('span')
    span.className = 'wx-list-bullet'
    span.textContent = '•'
    span.addEventListener('mousedown', (event) => {
      event.preventDefault()
      view.dispatch({ selection: { anchor: this.nodeFrom } })
      view.focus()
    })
    return span
  }

  ignoreEvent(): boolean {
    return true
  }
}

export class DividerWidget extends WidgetType {
  constructor(
    readonly label: string,
    readonly nodeFrom: number
  ) {
    super()
  }

  eq(other: DividerWidget): boolean {
    return other.label === this.label
  }

  toDOM(view: EditorView): HTMLElement {
    const span = document.createElement('span')
    span.className = 'wx-divider-pill'
    span.textContent = this.label
    span.addEventListener('mousedown', (event) => {
      event.preventDefault()
      view.dispatch({ selection: { anchor: this.nodeFrom } })
      view.focus()
    })
    return span
  }

  ignoreEvent(): boolean {
    return true
  }
}

export class AbstractHeaderWidget extends WidgetType {
  constructor(readonly nodeFrom: number) {
    super()
  }

  eq(): boolean {
    return true
  }

  toDOM(view: EditorView): HTMLElement {
    const span = document.createElement('span')
    span.className = 'wx-abstract-title'
    span.textContent = 'Abstract'
    span.title = 'Click to edit \\begin{abstract}'
    span.addEventListener('mousedown', (event) => {
      event.preventDefault()
      view.dispatch({ selection: { anchor: this.nodeFrom } })
      view.focus()
    })
    return span
  }

  ignoreEvent(): boolean {
    return true
  }
}

export class AbstractFooterWidget extends WidgetType {
  constructor(readonly nodeFrom: number) {
    super()
  }

  eq(): boolean {
    return true
  }

  toDOM(view: EditorView): HTMLElement {
    const span = document.createElement('span')
    span.className = 'wx-abstract-end'
    span.title = 'Click to edit \\end{abstract}'
    span.addEventListener('mousedown', (event) => {
      event.preventDefault()
      view.dispatch({ selection: { anchor: this.nodeFrom } })
      view.focus()
    })
    return span
  }

  ignoreEvent(): boolean {
    return true
  }
}

export class FootnoteWidget extends WidgetType {
  constructor(
    readonly marker: string,
    readonly previewText: string,
    readonly editPos: number
  ) {
    super()
  }

  eq(other: FootnoteWidget): boolean {
    return other.marker === this.marker && other.previewText === this.previewText
  }

  toDOM(view: EditorView): HTMLElement {
    const sup = document.createElement('sup')
    sup.className = 'wx-footnote-ref'
    sup.textContent = `[${this.marker}]`
    sup.title = this.previewText
      ? `Footnote ${this.marker}: ${this.previewText} (click to edit)`
      : `Footnote ${this.marker} (click to edit)`

    sup.addEventListener('mousedown', (event) => {
      event.preventDefault()
      view.dispatch({
        selection: { anchor: this.editPos },
        scrollIntoView: true,
      })
      view.focus()
    })

    return sup
  }

  ignoreEvent(): boolean {
    return true
  }
}
