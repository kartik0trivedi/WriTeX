import type { EditorView } from '@codemirror/view'
import { countLatexWords } from '../../shared/buildErrors'
import { formatPageSetupSummary, parsePageSetup } from '../../shared/pageSetup'

export class StatusFooterController {
  private readonly wordsEl: HTMLSpanElement
  private readonly pageBtn: HTMLButtonElement
  private timer: number | undefined

  constructor(
    container: HTMLElement,
    private readonly view: EditorView,
    onOpenPageSetup: () => void
  ) {
    container.textContent = ''

    this.wordsEl = document.createElement('span')
    this.wordsEl.className = 'wx-footer-words'

    this.pageBtn = document.createElement('button')
    this.pageBtn.type = 'button'
    this.pageBtn.className = 'wx-footer-page-btn'
    this.pageBtn.title = 'Click to open Page Setup'
    this.pageBtn.addEventListener('mousedown', (event) => {
      event.preventDefault()
      onOpenPageSetup()
    })

    container.append(this.wordsEl, this.pageBtn)
    this.updateNow()
  }

  scheduleUpdate(): void {
    if (this.timer !== undefined) {
      window.clearTimeout(this.timer)
    }
    this.timer = window.setTimeout(() => {
      this.timer = undefined
      this.updateNow()
    }, 250)
  }

  updateNow(): void {
    const docText = this.view.state.doc.toString()
    const words = countLatexWords(docText)
    const minutes = Math.max(1, Math.round(words / 220))
    this.wordsEl.textContent =
      words === 1 ? '1 word' : `${words.toLocaleString()} words · ~${minutes} min read`

    const setup = parsePageSetup(docText)
    this.pageBtn.textContent = formatPageSetupSummary(setup)
  }
}
