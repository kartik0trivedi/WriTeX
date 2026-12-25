import type { EditorView } from '@codemirror/view'
import { countLatexWords } from '../../shared/buildErrors'
import { formatPageSetupSummary, parsePageSetup } from '../../shared/pageSetup'
import { parseTypstPageSetup } from '../../shared/typstPageSetup'
import { DEFAULT_ZOOM, ZOOM_LEVELS, stepZoom } from '../../shared/pageZoom'
import { getFormattingDialect } from './floatingToolbar'

export class StatusFooterController {
  private readonly wordsEl: HTMLSpanElement
  private readonly twBtn: HTMLButtonElement
  private readonly pageBtn: HTMLButtonElement
  private readonly zoomOutBtn: HTMLButtonElement
  private readonly zoomBtn: HTMLButtonElement
  private readonly zoomInBtn: HTMLButtonElement
  private zoom = DEFAULT_ZOOM
  private timer: number | undefined

  constructor(
    container: HTMLElement,
    private readonly view: EditorView,
    onOpenPageSetup: () => void,
    onToggleTypewriter?: () => boolean,
    initialTypewriter = false,
    onZoom?: (percent: number) => void,
    initialZoom = DEFAULT_ZOOM
  ) {
    container.textContent = ''

    this.wordsEl = document.createElement('span')
    this.wordsEl.className = 'wx-footer-words'

    const right = document.createElement('span')
    right.className = 'wx-footer-right'

    this.twBtn = document.createElement('button')
    this.twBtn.type = 'button'
    this.twBtn.className = `wx-footer-page-btn wx-footer-tw-btn${initialTypewriter ? ' active' : ''}`
    this.twBtn.textContent = 'Typewriter'
    this.twBtn.title = 'Toggle Typewriter Mode (keeps active line vertically centered while typing)'
    this.twBtn.setAttribute('aria-pressed', initialTypewriter ? 'true' : 'false')
    this.twBtn.addEventListener('mousedown', (event) => {
      event.preventDefault()
      if (!onToggleTypewriter) return
      const next = onToggleTypewriter()
      this.setTypewriterActive(next)
    })

    this.pageBtn = document.createElement('button')
    this.pageBtn.type = 'button'
    this.pageBtn.className = 'wx-footer-page-btn'
    this.pageBtn.title = 'Click to open Page Setup'
    this.pageBtn.addEventListener('mousedown', (event) => {
      event.preventDefault()
      onOpenPageSetup()
    })

    const zoomButton = (text: string, label: string, target: () => number) => {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'wx-footer-page-btn'
      btn.textContent = text
      btn.title = label
      btn.setAttribute('aria-label', label)
      // Keep the cursor in the text while clicking; `click` also covers Enter and Space
      btn.addEventListener('mousedown', (event) => event.preventDefault())
      btn.addEventListener('click', () => onZoom?.(target()))
      return btn
    }
    this.zoomOutBtn = zoomButton('−', 'Zoom out', () => stepZoom(this.zoom, -1))
    this.zoomBtn = zoomButton('', '', () => DEFAULT_ZOOM)
    this.zoomBtn.classList.add('wx-footer-zoom-level')
    this.zoomInBtn = zoomButton('+', 'Zoom in', () => stepZoom(this.zoom, 1))
    const zoomGroup = document.createElement('span')
    zoomGroup.className = 'wx-footer-zoom'
    zoomGroup.setAttribute('role', 'group')
    zoomGroup.setAttribute('aria-label', 'Page zoom')
    zoomGroup.append(this.zoomOutBtn, this.zoomBtn, this.zoomInBtn)
    this.setZoom(initialZoom)

    right.append(this.twBtn, this.pageBtn, zoomGroup)
    container.append(this.wordsEl, right)
    this.updateNow()
  }

  setTypewriterActive(active: boolean): void {
    this.twBtn.classList.toggle('active', active)
    this.twBtn.setAttribute('aria-pressed', active ? 'true' : 'false')
  }

  setZoom(percent: number): void {
    this.zoom = percent
    this.zoomBtn.textContent = `${percent}%`
    this.zoomBtn.title = 'Page zoom. Click to go back to 100%. The document and PDF do not change.'
    this.zoomBtn.setAttribute('aria-label', `Page zoom ${percent}%. Reset to 100%`)
    // Not `disabled`, which would drop keyboard focus at either end
    this.zoomOutBtn.setAttribute('aria-disabled', String(percent <= ZOOM_LEVELS[0]))
    this.zoomInBtn.setAttribute('aria-disabled', String(percent >= ZOOM_LEVELS[ZOOM_LEVELS.length - 1]))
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

    const setup =
      getFormattingDialect() === 'typst' ? parseTypstPageSetup(docText) : parsePageSetup(docText)
    this.pageBtn.textContent = formatPageSetupSummary(setup)
  }
}
