import { EditorView, WidgetType } from '@codemirror/view'

export type ImageResolverFn = (path: string) => Promise<{ uri?: string; error?: string }>

let activeResolver: ImageResolverFn | null = null
const resolvedCache = new Map<string, { uri?: string; error?: string }>()

export function setImageResolver(resolver: ImageResolverFn): void {
  activeResolver = resolver
  resolvedCache.clear()
}

export function clearImageCache(): void {
  resolvedCache.clear()
}

export class ImageWidget extends WidgetType {
  constructor(
    readonly imagePath: string,
    readonly optionsText: string,
    readonly nodeFrom: number
  ) {
    super()
  }

  eq(other: ImageWidget): boolean {
    return other.imagePath === this.imagePath && other.optionsText === this.optionsText
  }

  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement('div')
    wrap.className = 'wx-block-wrap'

    const figure = document.createElement('div')
    figure.className = 'wx-image-card'

    const body = document.createElement('div')
    body.className = 'wx-image-body'
    body.textContent = 'Loading image…'

    const caption = document.createElement('div')
    caption.className = 'wx-image-meta'
    caption.textContent = this.optionsText
      ? `${this.imagePath}  [${this.optionsText}]`
      : this.imagePath
    caption.title = 'Click to edit \\includegraphics'

    caption.addEventListener('mousedown', (event) => {
      event.preventDefault()
      view.dispatch({
        selection: { anchor: this.nodeFrom },
        scrollIntoView: true,
      })
      view.focus()
    })

    figure.append(body, caption)

    const renderResult = (res: { uri?: string; error?: string }) => {
      body.textContent = ''
      if (res.uri) {
        const img = document.createElement('img')
        img.src = res.uri
        img.alt = this.imagePath
        img.className = 'wx-image-preview'
        img.addEventListener('load', () => view.requestMeasure())
        img.addEventListener('error', () => {
          body.textContent = `Could not display image: ${this.imagePath}`
          body.classList.add('wx-image-error')
          view.requestMeasure()
        })
        body.appendChild(img)
      } else {
        body.textContent = res.error ?? `Image not found: ${this.imagePath}`
        body.classList.add('wx-image-error')
      }
    }

    const cached = resolvedCache.get(this.imagePath)
    if (cached) {
      renderResult(cached)
    } else if (activeResolver) {
      void activeResolver(this.imagePath).then((res) => {
        resolvedCache.set(this.imagePath, res)
        renderResult(res)
      })
    } else {
      renderResult({ error: `Image preview unavailable: ${this.imagePath}` })
    }

    wrap.appendChild(figure)
    return wrap
  }

  ignoreEvent(): boolean {
    return true
  }
}
