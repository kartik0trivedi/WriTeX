import type { EditorView } from '@codemirror/view'
import type { DocumentDialect } from '../../shared/messages'
import { extractTextMacros } from '../latex/macroExtractor'

export interface OutlineItem {
  level: number
  title: string
  from: number
}

const LEVEL_MAP: Record<string, number> = {
  part: 1,
  chapter: 1,
  section: 1,
  subsection: 2,
  subsubsection: 3,
  paragraph: 4,
}

/**
 * Extracts document section headings for the outline sidebar, skipping preamble & comments.
 */
export function extractOutline(docText: string, dialect: DocumentDialect = 'latex'): OutlineItem[] {
  if (dialect === 'typst') {
    const items: OutlineItem[] = []
    const lines = docText.split('\n')
    let offset = 0
    let inFence = false
    for (const rawLine of lines) {
      if (/^\s*```/.test(rawLine)) {
        inFence = !inFence
      } else if (!inFence) {
        const clean = rawLine.replace(/\/\/.*$/, '')
        const m = /^\s*(={1,4})\s+(.+?)(?:\s*<[A-Za-z0-9_.:-]+>)?\s*$/.exec(clean)
        if (m) {
          items.push({
            level: m[1].length,
            title: m[2].trim(),
            from: offset,
          })
        }
      }
      offset += rawLine.length + 1
    }
    return items
  }

  const beginDoc = /\\begin\{document\}/.exec(docText)
  const startOffset = beginDoc ? beginDoc.index + beginDoc[0].length : 0
  const body = docText.slice(startOffset)

  const customMacros = extractTextMacros(docText)
  const headingCmds = ['part', 'chapter', 'section', 'subsection', 'subsubsection', 'paragraph']
  const customHeadingLevel = new Map<string, number>()
  for (const [macroName, info] of customMacros) {
    if (info.isHeading) {
      const bare = macroName.slice(1)
      headingCmds.push(bare)
      const role = info.argRoles[0]
      customHeadingLevel.set(bare, role === 'heading2' ? 2 : role === 'heading3' ? 3 : 1)
    }
  }

  const escapedCmds = headingCmds.map((c) => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')
  const items: OutlineItem[] = []
  const re = new RegExp(
    `(?:^|\\n)[^\\n%]*?\\\\(${escapedCmds})\\*?(?:\\[[^\\]]*\\])?\\{([^}\\n]+)\\}`,
    'g'
  )
  let match: RegExpExecArray | null

  while ((match = re.exec(body)) !== null) {
    const cmd = match[1]
    const rawTitle = match[2].trim()
    if (!rawTitle) continue
    const cmdPos = body.indexOf(`\\${cmd}`, match.index)
    items.push({
      level: LEVEL_MAP[cmd] ?? customHeadingLevel.get(cmd) ?? 1,
      title: rawTitle.replace(/\\[a-zA-Z]+\{([^}]*)\}/g, '$1'),
      from: startOffset + (cmdPos >= 0 ? cmdPos : match.index),
    })
  }

  return items
}

export class OutlineController {
  private open = false
  private items: OutlineItem[] = []
  private listEl: HTMLUListElement

  constructor(
    private readonly container: HTMLElement,
    private readonly view: EditorView,
    private readonly dialect: DocumentDialect = 'latex'
  ) {
    this.container.textContent = ''
    const header = document.createElement('div')
    header.className = 'wx-outline-header'
    header.textContent = 'Outline'

    this.listEl = document.createElement('ul')
    this.listEl.className = 'wx-outline-list'

    this.container.append(header, this.listEl)
    this.refresh()
  }

  isOpen(): boolean {
    return this.open
  }

  toggle(): boolean {
    this.open = !this.open
    this.container.classList.toggle('wx-outline-open', this.open)
    if (this.open) this.refresh()
    return this.open
  }

  refresh(): void {
    this.items = extractOutline(this.view.state.doc.toString(), this.dialect)
    this.listEl.textContent = ''

    if (this.items.length === 0) {
      const empty = document.createElement('li')
      empty.className = 'wx-outline-empty'
      empty.textContent = 'No sections yet'
      this.listEl.appendChild(empty)
      return
    }

    for (const item of this.items) {
      const li = document.createElement('li')
      li.className = `wx-outline-item wx-outline-l${item.level}`
      li.dataset.from = String(item.from)

      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'wx-outline-btn'
      btn.textContent = item.title
      btn.title = item.title
      btn.addEventListener('mousedown', (event) => {
        event.preventDefault()
        this.view.dispatch({
          selection: { anchor: item.from },
          scrollIntoView: true,
        })
        this.view.focus()
      })

      li.appendChild(btn)
      this.listEl.appendChild(li)
    }

    this.highlightActive()
  }

  highlightActive(): void {
    if (!this.open || this.items.length === 0) return
    const cursor = this.view.state.selection.main.head
    let activeIdx = -1
    for (let i = 0; i < this.items.length; i++) {
      if (this.items[i].from <= cursor) activeIdx = i
      else break
    }

    const nodes = this.listEl.querySelectorAll('.wx-outline-item')
    nodes.forEach((node, idx) => {
      node.classList.toggle('wx-outline-active', idx === activeIdx)
    })
  }
}
