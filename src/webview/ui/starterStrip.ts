import type { EditorView } from '@codemirror/view'
import type { DocumentDialect } from '../../shared/messages'
import { LATEX_TEMPLATES, type LatexTemplate } from '../../shared/templates'
import { TYPST_TEMPLATES } from '../../shared/typstTemplates'

export class StarterStripController {
  constructor(
    private readonly container: HTMLElement,
    private readonly view: EditorView,
    private readonly dialect: DocumentDialect = 'latex'
  ) {
    this.render()
    this.update()
  }

  private applyTemplate(tpl: LatexTemplate): void {
    const content = tpl.content
    const beginDoc = content.indexOf('\\begin{document}')
    const cursorPos = beginDoc >= 0 ? Math.min(content.length, beginDoc + '\\begin{document}\n'.length) : 0

    this.view.dispatch({
      changes: { from: 0, to: this.view.state.doc.length, insert: content },
      selection: { anchor: cursorPos },
      scrollIntoView: true,
    })
    this.view.focus()
    this.update()
  }

  private render(): void {
    this.container.textContent = ''

    const title = document.createElement('div')
    title.className = 'wx-starter-title'
    title.textContent = 'Start typing, or choose a starter template:'

    const templates = this.dialect === 'typst' ? TYPST_TEMPLATES : LATEX_TEMPLATES
    const docs = templates.filter((t) => t.category === 'document')
    const slides = templates.filter((t) => t.category === 'presentation')

    const makeRow = (categoryLabel: string, list: LatexTemplate[]) => {
      const row = document.createElement('div')
      row.className = 'wx-starter-row'

      const cat = document.createElement('span')
      cat.className = 'wx-starter-cat'
      cat.textContent = categoryLabel

      const pills = document.createElement('div')
      pills.className = 'wx-starter-pills'

      for (const tpl of list) {
        const btn = document.createElement('button')
        btn.type = 'button'
        btn.className = 'wx-starter-pill'
        btn.textContent = tpl.shortLabel
        btn.title = tpl.description
        btn.addEventListener('mousedown', (event) => {
          event.preventDefault()
          this.applyTemplate(tpl)
        })
        pills.appendChild(btn)
      }

      row.append(cat, pills)
      return row
    }

    this.container.append(
      title,
      makeRow('Document', docs),
      makeRow('Presentation', slides)
    )
  }

  update(): void {
    const isEmpty = this.view.state.doc.toString().trim().length === 0
    this.container.classList.toggle('wx-starter-visible', isEmpty)
  }
}
