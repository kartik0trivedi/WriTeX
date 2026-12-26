import { redo, undo } from '@codemirror/commands'
import type { EditorView } from '@codemirror/view'
import type { EditorCapabilities, LiveSessionState } from '../../shared/messages'
import {
  type BeamerAspect,
  type BeamerTheme,
  type ColumnLayout,
  type FontSize,
  type FootnoteStyle,
  type LineSpacing,
  type MarginPreset,
  type PageSetup,
  type PaperSize,
  applyPageSetup,
  formatPageSetupSummary,
  parsePageSetup,
} from '../../shared/pageSetup'
import { applyTypstPageSetup, parseTypstPageSetup } from '../../shared/typstPageSetup'
import { LATEX_TEMPLATES, wrapExistingContent } from '../../shared/templates'
import {
  type BlockStyle,
  computeBlockStyleChange,
  computeClearFormatting,
  detectBlockStyle,
  detectListEnvironment,
  getFormattingDialect,
  isFormatActive,
  wrapSelection,
} from './floatingToolbar'
import { createMathPaletteDropdown } from './mathPalette'
import { populateRefPickerMenu } from './refPicker'

export interface TopToolbarCallbacks {
  onToggleOutline: () => boolean
  onToggleTypewriter?: () => boolean
  isTypewriterEnabled?: () => boolean
  onToggleMarkers: () => boolean
  isMarkersEnabled: () => boolean
  onToggleSuggest: () => boolean
  onComment: () => void
  onZoteroCite: () => void
  getMarkupView: () => 'all' | 'simple' | 'none'
  onMarkupView: (markup: 'all' | 'simple' | 'none') => void
  onRunCommand: (command: 'toggleSource' | 'buildPdf' | 'viewPdf' | 'syncToPdf') => void
  onPickImage: () => Promise<string | undefined>
  onLiveAction: (action: 'start' | 'join' | 'stop' | 'copyJoinCode' | 'kick', peerId?: string) => void
}

export interface TopToolbarHandle {
  openPageSetup: () => void
  setLiveState: (state: LiveSessionState) => void
  setCapabilities: (caps?: EditorCapabilities) => void
  setTypewriterActive: (active: boolean) => void
}

// Clean 16x16 monochrome SVG icons (VS Code Codicon / Vditor aesthetic)
const ICONS = {
  suggest:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M10.5 2.5l3 3L6 13H3v-3z"/><path d="M9 4l3 3"/></svg>',
  comment:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z"/></svg>',
  zotero:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 3.5h9L3.5 12.5h9"/></svg>',
  markers:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2v12M5.5 4.5 8 2l2.5 2.5M5.5 11.5 8 14l2.5-2.5"/></svg>',
  outline:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M2.5 3.5h11M2.5 8h8M2.5 12.5h10"/></svg>',
  pageSetup:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 2h6.5L13 5v9H3.5z"/><path d="M10 2v3h3M5.5 7.5h5M5.5 10h3.5"/></svg>',
  heading:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M3.5 3v10M10.5 3v10M3.5 8h7M12.5 7l1.5 2 1.5-2"/></svg>',
  bold:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 3h4a2.5 2.5 0 0 1 0 5h-4V3zm0 5h4.5a2.5 2.5 0 0 1 0 5H4.5V8z"/></svg>',
  italic:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M6.5 3h5M4.5 13h5M9.5 3l-3 10"/></svg>',
  underline:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M4.5 3v4.5a3.5 3.5 0 0 0 7 0V3M3.5 13.5h9"/></svg>',
  code:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M5.5 3.5c-1.2 0-1.5.7-1.5 1.8v1.4c0 .7-.4 1.3-1 1.3.6 0 1 .6 1 1.3v1.4c0 1.1.3 1.8 1.5 1.8M10.5 3.5c1.2 0 1.5.7 1.5 1.8v1.4c0 .7.4 1.3 1 1.3-.6 0-1 .6-1 1.3v1.4c0 1.1-.3 1.8-1.5 1.8"/></svg>',
  chevron:
    '<svg class="wx-chevron" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3 4.5 6 7.5 9 4.5"/></svg>',
  inlineMath:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M11.5 3.5h-7L9 8l-4.5 4.5h7"/></svg>',
  displayMath:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2.5" width="12" height="11" rx="2"/><path d="M10 5.5H6l2.5 2.5L6 10.5h4"/></svg>',
  bulletList:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><circle cx="3" cy="4" r="1" fill="currentColor" stroke="none"/><circle cx="3" cy="8" r="1" fill="currentColor" stroke="none"/><circle cx="3" cy="12" r="1" fill="currentColor" stroke="none"/><path d="M6 4h7.5M6 8h7.5M6 12h7.5"/></svg>',
  orderedList:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M2.5 3.5h1v2.5M2.5 6h1.5M2.5 10.5h1.5l-1.5 2h1.5M6.5 4.5h7M6.5 8.5h7M6.5 12h7"/></svg>',
  quote:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M3 3.5v9M6.5 5.5h6.5M6.5 8.5h5M6.5 11.5h6"/></svg>',
  table:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><rect x="2" y="3" width="12" height="10" rx="1.5"/><path d="M2 6.5h12M2 9.8h12M6 3v10M10 3v10"/></svg>',
  cite:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3.5h8.5a1.5 1.5 0 0 1 1.5 1.5v7.5H4.5A1.5 1.5 0 0 1 3 11V3.5z"/><path d="M5.5 6.5h5M5.5 9h3.5"/></svg>',
  ref:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5.5 3v10M10.5 3v10M3 6h10M3 10h10"/></svg>',
  link:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M6.5 9.5a2.8 2.8 0 0 0 4 0l2-2a2.8 2.8 0 0 0-4-4l-1 1"/><path d="M9.5 6.5a2.8 2.8 0 0 0-4 0l-2 2a2.8 2.8 0 0 0 4 4l1-1"/></svg>',
  image:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"><rect x="2" y="3" width="12" height="10" rx="1.5"/><circle cx="5.5" cy="6.2" r="1" fill="currentColor" stroke="none"/><path d="M2.5 11.5 6 8l2.5 2.5 2-2 3 3"/></svg>',
  undo:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 4.5 2.5 7 5 9.5"/><path d="M3 7h6.5a3.5 3.5 0 1 1 0 7H7"/></svg>',
  redo:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4.5 13.5 7 11 9.5"/><path d="M13 7H6.5a3.5 3.5 0 1 0 0 7H9"/></svg>',
  pdf:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"><path d="M4 2.5h5.5L13 6v7.5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1z"/><path d="M9.5 2.5V6H13M5.5 9.5h5M5.5 12h3.5"/></svg>',
  source:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 5 2 8l3 3M11 5l3 3-3 3M9 3.5 7 12.5"/></svg>',
}

function insertBlock(view: EditorView, before: string, after: string): void {
  const { from, to } = view.state.selection.main
  const selected = view.state.sliceDoc(from, to)
  const needsLeadingNewline = from > 0 && view.state.sliceDoc(from - 1, from) !== '\n'
  const prefix = (needsLeadingNewline ? '\n' : '') + before
  const insert = `${prefix}${selected}${after}`
  view.dispatch({
    changes: { from, to, insert },
    selection: {
      anchor: from + prefix.length,
      head: from + prefix.length + selected.length,
    },
    scrollIntoView: true,
  })
  view.focus()
}

function createIconButton(
  svg: string,
  title: string,
  onClick: (btn: HTMLButtonElement) => void,
  extraLabel?: string
): HTMLButtonElement {
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.className = extraLabel
    ? 'wx-tb-btn wx-topbar-btn wx-topbar-labeled'
    : 'wx-tb-btn wx-topbar-btn'
  btn.title = title
  btn.setAttribute('aria-label', title)
  btn.innerHTML = extraLabel
    ? `<span class="wx-icon">${svg}</span><span class="wx-btn-text">${extraLabel}</span>`
    : `<span class="wx-icon">${svg}</span>`

  btn.addEventListener('mousedown', (event) => {
    event.preventDefault()
    onClick(btn)
  })
  return btn
}

function createSep(): HTMLSpanElement {
  const sep = document.createElement('span')
  sep.className = 'wx-tb-sep'
  return sep
}

function createSelectRow<T extends string>(
  labelText: string,
  options: Array<{ value: T; label: string }>,
  onChange: (value: T) => void
): { row: HTMLDivElement; select: HTMLSelectElement } {
  const row = document.createElement('div')
  row.className = 'wx-form-row'

  const label = document.createElement('label')
  label.className = 'wx-form-label'
  label.textContent = labelText

  const select = document.createElement('select')
  select.className = 'wx-select'
  for (const opt of options) {
    const el = document.createElement('option')
    el.value = opt.value
    el.textContent = opt.label
    select.appendChild(el)
  }
  select.addEventListener('change', () => onChange(select.value as T))

  row.append(label, select)
  return { row, select }
}

function createPageSetupDropdown(
  view: EditorView,
  closeAll: (except?: HTMLElement) => void
): { element: HTMLElement; open: () => void } {
  const wrap = document.createElement('div')
  wrap.className = 'wx-dropdown'

  const menu = document.createElement('div')
  menu.className = 'wx-dropdown-menu wx-popover'

  const title = document.createElement('div')
  title.className = 'wx-popover-title'
  title.textContent = 'Page Setup'

  const parseSetupForDialect = (text: string): PageSetup =>
    getFormattingDialect() === 'typst' ? parseTypstPageSetup(text) : parsePageSetup(text)

  const applySetupForDialect = (text: string, setup: PageSetup): string =>
    getFormattingDialect() === 'typst' ? applyTypstPageSetup(text, setup) : applyPageSetup(text, setup)

  let currentSetup: PageSetup = parseSetupForDialect(view.state.doc.toString())

  const commitSetup = (patch: Partial<PageSetup>) => {
    const docText = view.state.doc.toString()
    // Start from the document as it is now, in case it changed since the menu was opened
    currentSetup = { ...parseSetupForDialect(docText), ...patch }
    const nextText = applySetupForDialect(docText, currentSetup)
    if (nextText !== docText) {
      // Only replace up to \begin{document} so body selection stays intact
      const beginOld = docText.indexOf('\\begin{document}')
      const beginNew = nextText.indexOf('\\begin{document}')
      if (beginOld >= 0 && beginNew >= 0) {
        view.dispatch({
          changes: { from: 0, to: beginOld, insert: nextText.slice(0, beginNew) },
        })
      } else {
        view.dispatch({
          changes: { from: 0, to: docText.length, insert: nextText },
        })
      }
    }
    trigger.title = `Page Setup (${formatPageSetupSummary(currentSetup)})`
  }

  const paperRow = createSelectRow<PaperSize>(
    'Paper Size',
    [
      { value: 'letterpaper', label: 'US Letter (8.5 × 11 in)' },
      { value: 'a4paper', label: 'A4 (210 × 297 mm)' },
      { value: 'a5paper', label: 'A5 (148 × 210 mm)' },
      { value: 'legalpaper', label: 'Legal (8.5 × 14 in)' },
    ],
    (paperSize) => commitSetup({ paperSize })
  )

  const fontRow = createSelectRow<FontSize>(
    'Font Size',
    [
      { value: '10pt', label: '10 pt' },
      { value: '11pt', label: '11 pt' },
      { value: '12pt', label: '12 pt' },
    ],
    (fontSize) => commitSetup({ fontSize })
  )

  const marginRow = createSelectRow<MarginPreset>(
    'Margins',
    [
      { value: 'default', label: 'LaTeX Default' },
      { value: 'normal', label: 'Normal (1 in)' },
      { value: 'narrow', label: 'Narrow (0.5 in)' },
      { value: 'wide', label: 'Wide (1.5 in)' },
    ],
    (margins) => commitSetup({ margins })
  )

  const columnRow = createSelectRow<ColumnLayout>(
    'Columns',
    [
      { value: 'onecolumn', label: '1 Column' },
      { value: 'twocolumn', label: '2 Columns' },
    ],
    (columns) => commitSetup({ columns })
  )

  const spacingRow = createSelectRow<LineSpacing>(
    'Line Spacing',
    [
      { value: 'single', label: 'Single (1.0)' },
      { value: '1.15', label: '1.15' },
      { value: '1.5', label: '1.5' },
      { value: 'double', label: 'Double (2.0)' },
    ],
    (lineSpacing) => commitSetup({ lineSpacing })
  )

  const footnoteRow = createSelectRow<FootnoteStyle>(
    'Footnotes',
    [
      { value: 'arabic', label: '1, 2, 3 (Numbers)' },
      { value: 'roman', label: 'i, ii, iii (Roman lower)' },
      { value: 'Roman', label: 'I, II, III (Roman upper)' },
      { value: 'alph', label: 'a, b, c (Letters lower)' },
      { value: 'Alph', label: 'A, B, C (Letters upper)' },
      { value: 'fnsymbol', label: '*, †, ‡, § (Symbols)' },
    ],
    (footnoteStyle) => commitSetup({ footnoteStyle })
  )

  const aspectRow = createSelectRow<BeamerAspect>(
    'Aspect Ratio',
    [
      { value: '169', label: 'Widescreen (16:9)' },
      { value: '43', label: 'Classic (4:3)' },
    ],
    (beamerAspect) => commitSetup({ beamerAspect })
  )

  const themeRow = createSelectRow<BeamerTheme>(
    'Slide Theme',
    [
      { value: 'Madrid', label: 'Madrid' },
      { value: 'Boadilla', label: 'Boadilla' },
      { value: 'Warsaw', label: 'Warsaw' },
      { value: 'Singapore', label: 'Singapore' },
      { value: 'default', label: 'Default' },
    ],
    (beamerTheme) => commitSetup({ beamerTheme })
  )

  // Quick-init section shown when the file has no \documentclass yet
  const initBox = document.createElement('div')
  initBox.className = 'wx-init-box'
  const initLabel = document.createElement('div')
  initLabel.className = 'wx-init-hint'
  initLabel.textContent = 'No \\documentclass yet — wrap as:'
  const initBtns = document.createElement('div')
  initBtns.className = 'wx-starter-pills'
  for (const id of ['blank-article', 'apa7', 'ieee', 'report', 'beamer-slides']) {
    const tpl = LATEX_TEMPLATES.find((t) => t.id === id)
    if (!tpl) continue
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'wx-starter-pill'
    btn.textContent = tpl.shortLabel
    btn.addEventListener('mousedown', (event) => {
      event.preventDefault()
      const current = view.state.doc.toString()
      const wrapped = wrapExistingContent(current, tpl.id)
      view.dispatch({
        changes: { from: 0, to: current.length, insert: wrapped },
      })
      menu.classList.remove('wx-dropdown-open')
      view.focus()
    })
    initBtns.appendChild(btn)
  }
  initBox.append(initLabel, initBtns)

  const docRows = [paperRow.row, fontRow.row, marginRow.row, columnRow.row, spacingRow.row, footnoteRow.row]
  const slideRows = [aspectRow.row, themeRow.row]

  menu.append(title, initBox, ...docRows, ...slideRows)

  const syncVisibility = (setup: PageSetup) => {
    title.textContent = setup.isPresentation ? 'Slide Setup (Beamer)' : 'Page Setup'
    initBox.style.display = setup.hasPreamble ? 'none' : 'flex'
    docRows.forEach((r) => {
      r.style.display = setup.isPresentation ? 'none' : 'flex'
    })
    slideRows.forEach((r) => {
      r.style.display = setup.isPresentation ? 'flex' : 'none'
    })
  }

  const openPopover = () => {
    const opening = !menu.classList.contains('wx-dropdown-open')
    closeAll(menu)
    if (opening) {
      currentSetup = parseSetupForDialect(view.state.doc.toString())
      paperRow.select.value = currentSetup.paperSize
      fontRow.select.value = currentSetup.fontSize
      marginRow.select.value = currentSetup.margins
      columnRow.select.value = currentSetup.columns
      spacingRow.select.value = currentSetup.lineSpacing
      footnoteRow.select.value = currentSetup.footnoteStyle
      aspectRow.select.value = currentSetup.beamerAspect
      themeRow.select.value = currentSetup.beamerTheme
      syncVisibility(currentSetup)
      trigger.title = `Page Setup (${formatPageSetupSummary(currentSetup)})`
    }
    menu.classList.toggle('wx-dropdown-open', opening)
  }

  const trigger = createIconButton(
    ICONS.pageSetup,
    `Page Setup (${formatPageSetupSummary(currentSetup)})`,
    openPopover,
    'Page'
  )

  wrap.append(trigger, menu)
  return { element: wrap, open: openPopover }
}

const TOP_BLOCK_LABELS: Record<BlockStyle, string> = {
  body: 'Body',
  section: 'H1',
  subsection: 'H2',
  subsubsection: 'H3',
  quote: 'Quote',
}

function createBlockStyleDropdown(
  view: EditorView,
  closeAll: (except?: HTMLElement) => void
): { element: HTMLElement; sync: () => void } {
  const wrap = document.createElement('div')
  wrap.className = 'wx-dropdown'

  const menu = document.createElement('div')
  menu.className = 'wx-dropdown-menu'

  const trigger = document.createElement('button')
  trigger.type = 'button'
  trigger.className = 'wx-tb-btn wx-topbar-btn wx-topbar-block-btn'
  trigger.title = 'Block style (Body, Heading, Quote)'
  trigger.setAttribute('aria-label', 'Block style')
  const label = document.createElement('span')
  label.textContent = 'Body'
  trigger.append(label)
  trigger.insertAdjacentHTML('beforeend', ICONS.chevron)

  trigger.addEventListener('mousedown', (event) => {
    event.preventDefault()
    const opening = !menu.classList.contains('wx-dropdown-open')
    closeAll(menu)
    menu.classList.toggle('wx-dropdown-open', opening)
  })

  const choices: Array<{ style: BlockStyle; label: string; hint: string; cls?: string }> = [
    { style: 'body', label: 'Body', hint: 'Normal' },
    { style: 'section', label: 'Heading 1', hint: '\\section', cls: 'wx-menu-h1' },
    { style: 'subsection', label: 'Heading 2', hint: '\\subsection', cls: 'wx-menu-h2' },
    { style: 'subsubsection', label: 'Heading 3', hint: '\\subsubsection', cls: 'wx-menu-h3' },
    { style: 'quote', label: 'Quote', hint: 'quote', cls: 'wx-menu-quote' },
  ]

  const itemButtons: Array<{ style: BlockStyle; btn: HTMLButtonElement }> = []
  for (const choice of choices) {
    const item = document.createElement('button')
    item.type = 'button'
    item.className = choice.cls ? `wx-float-menu-item ${choice.cls}` : 'wx-float-menu-item'
    item.innerHTML = `<span>${choice.label}</span><span class="wx-float-menu-hint">${choice.hint}</span>`
    item.addEventListener('mousedown', (event) => {
      event.preventDefault()
      menu.classList.remove('wx-dropdown-open')
      const change = computeBlockStyleChange(view.state, choice.style)
      if (change) view.dispatch(change)
      view.focus()
    })
    itemButtons.push({ style: choice.style, btn: item })
    menu.appendChild(item)
  }

  const sync = () => {
    const active = detectBlockStyle(view.state)
    label.textContent = TOP_BLOCK_LABELS[active]
    trigger.classList.toggle('wx-active', active !== 'body')
    for (const { style, btn } of itemButtons) {
      btn.classList.toggle('wx-active', style === active)
    }
  }

  wrap.append(trigger, menu)
  return { element: wrap, sync }
}

function createStyleExtraDropdown(
  view: EditorView,
  closeAll: (except?: HTMLElement) => void
): HTMLElement {
  const wrap = document.createElement('div')
  wrap.className = 'wx-dropdown'

  const menu = document.createElement('div')
  menu.className = 'wx-dropdown-menu'

  const trigger = document.createElement('button')
  trigger.type = 'button'
  trigger.className = 'wx-tb-btn wx-topbar-btn wx-float-caret-btn'
  trigger.title = 'Small Caps & Clear formatting'
  trigger.setAttribute('aria-label', 'More text styles')
  trigger.innerHTML = ICONS.chevron

  trigger.addEventListener('mousedown', (event) => {
    event.preventDefault()
    const opening = !menu.classList.contains('wx-dropdown-open')
    closeAll(menu)
    menu.classList.toggle('wx-dropdown-open', opening)
  })

  const addItem = (text: string, hint: string, onSelect: () => void) => {
    const item = document.createElement('button')
    item.type = 'button'
    item.className = 'wx-float-menu-item'
    item.innerHTML = `<span>${text}</span><span class="wx-float-menu-hint">${hint}</span>`
    item.addEventListener('mousedown', (event) => {
      event.preventDefault()
      menu.classList.remove('wx-dropdown-open')
      onSelect()
    })
    menu.appendChild(item)
  }

  addItem('Small Caps', '\\textsc', () => wrapSelection(view, '\\textsc{', '}'))
  addItem('Clear formatting', 'Reset', () => {
    const cleared = computeClearFormatting(view.state)
    if (cleared) view.dispatch(cleared)
    view.focus()
  })

  wrap.append(trigger, menu)
  return wrap
}

function buildTypstTable(rows: number, cols: number): { before: string; after: string } {
  const headerCells = Array.from({ length: cols }, (_, c) => `[Header ${c + 1}]`).join(', ')
  const bodyRows = Array.from({ length: Math.max(1, rows - 1) }, () =>
    '  ' + Array.from({ length: cols }, () => '[ ]').join(', ') + ','
  ).join('\n')
  const before = `#table(\n  columns: ${cols},\n  table.header(${headerCells}),\n  [`
  const after = `],\n${bodyRows.slice(3)}\n)\n`
  return { before, after }
}

function buildLatexTable(rows: number, cols: number): { before: string; after: string } {
  if (getFormattingDialect() === 'typst') {
    return buildTypstTable(rows, cols)
  }
  const colSpec = 'l'.repeat(cols)
  const headerCells = Array.from({ length: cols }, (_, c) => `Header ${c + 1}`).join(' & ')
  const bodyRows = Array.from({ length: Math.max(1, rows - 1) }, () =>
    Array.from({ length: cols }, () => ' ').join(' & ') + ' \\\\'
  ).join('\n    ')

  const before = [
    '\\begin{table}[h]',
    '  \\centering',
    `  \\begin{tabular}{${colSpec}}`,
    '    \\hline',
    `    ${headerCells} \\\\`,
    '    \\hline',
    '    ',
  ].join('\n')

  const after = [
    bodyRows.slice(1),
    '    \\hline',
    '  \\end{tabular}',
    '  \\caption{Table caption}',
    '\\end{table}\n',
  ].join('\n')

  return { before, after }
}

function createTablePicker(
  view: EditorView,
  closeAll: (except?: HTMLElement) => void
): HTMLElement {
  const wrap = document.createElement('div')
  wrap.className = 'wx-dropdown'

  const menu = document.createElement('div')
  menu.className = 'wx-dropdown-menu wx-popover wx-table-popover'

  const status = document.createElement('div')
  status.className = 'wx-popover-title'
  status.textContent = 'Insert Table (3 × 3)'

  const grid = document.createElement('div')
  grid.className = 'wx-table-grid'

  const MAX_ROWS = 6
  const MAX_COLS = 6
  const cells: HTMLButtonElement[] = []

  const highlight = (r: number, c: number) => {
    status.textContent = `Insert Table (${r} × ${c})`
    cells.forEach((cell) => {
      const cr = Number(cell.dataset.row)
      const cc = Number(cell.dataset.col)
      cell.classList.toggle('wx-cell-active', cr <= r && cc <= c)
    })
  }

  for (let r = 1; r <= MAX_ROWS; r++) {
    for (let c = 1; c <= MAX_COLS; c++) {
      const cell = document.createElement('button')
      cell.type = 'button'
      cell.className = 'wx-table-cell'
      cell.dataset.row = String(r)
      cell.dataset.col = String(c)
      cell.addEventListener('mouseenter', () => highlight(r, c))
      cell.addEventListener('mousedown', (event) => {
        event.preventDefault()
        menu.classList.remove('wx-dropdown-open')
        const { before, after } = buildLatexTable(r, c)
        insertBlock(view, before, after)
      })
      cells.push(cell)
      grid.appendChild(cell)
    }
  }

  highlight(3, 3)
  menu.append(status, grid)

  const trigger = createIconButton(ICONS.table, 'Insert Table', () => {
    const opening = !menu.classList.contains('wx-dropdown-open')
    closeAll(menu)
    menu.classList.toggle('wx-dropdown-open', opening)
  })

  wrap.append(trigger, menu)
  return wrap
}

function createLinkPopover(
  view: EditorView,
  closeAll: (except?: HTMLElement) => void
): HTMLElement {
  const wrap = document.createElement('div')
  wrap.className = 'wx-dropdown'

  const menu = document.createElement('div')
  menu.className = 'wx-dropdown-menu wx-popover'

  const title = document.createElement('div')
  title.className = 'wx-popover-title'
  title.textContent = 'Insert Link'

  const textInput = document.createElement('input')
  textInput.type = 'text'
  textInput.className = 'wx-input'
  textInput.placeholder = 'Link text'

  const urlInput = document.createElement('input')
  urlInput.type = 'url'
  urlInput.className = 'wx-input'
  urlInput.placeholder = 'https://example.com'

  const submitBtn = document.createElement('button')
  submitBtn.type = 'button'
  submitBtn.className = 'wx-primary-btn'
  submitBtn.textContent = 'Insert Link'

  const submit = () => {
    const url = urlInput.value.trim() || 'https://'
    const text = textInput.value.trim() || url
    const { from, to } = view.state.selection.main
    const snippet = `\\href{${url}}{${text}}`
    view.dispatch({
      changes: { from, to, insert: snippet },
      selection: { anchor: from + snippet.length },
      scrollIntoView: true,
    })
    menu.classList.remove('wx-dropdown-open')
    view.focus()
  }

  submitBtn.addEventListener('click', submit)
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      submit()
    } else if (e.key === 'Escape') {
      menu.classList.remove('wx-dropdown-open')
      view.focus()
    }
  }
  textInput.addEventListener('keydown', onKeyDown)
  urlInput.addEventListener('keydown', onKeyDown)

  menu.append(title, textInput, urlInput, submitBtn)

  const trigger = createIconButton(ICONS.link, 'Insert Link (\\href)', () => {
    const opening = !menu.classList.contains('wx-dropdown-open')
    closeAll(menu)
    menu.classList.toggle('wx-dropdown-open', opening)
    if (opening) {
      const { from, to } = view.state.selection.main
      textInput.value = view.state.sliceDoc(from, to)
      urlInput.value = 'https://'
      window.setTimeout(() => (textInput.value ? urlInput : textInput).focus(), 0)
    }
  })

  wrap.append(trigger, menu)
  return wrap
}

function createRefPickerDropdown(
  view: EditorView,
  closeAll: (except?: HTMLElement) => void
): { element: HTMLElement; trigger: HTMLButtonElement } {
  const wrap = document.createElement('div')
  wrap.className = 'wx-dropdown'

  const menu = document.createElement('div')
  menu.className = 'wx-dropdown-menu wx-popover wx-ref-popover'

  const trigger = createIconButton(
    ICONS.ref,
    'Cross-Reference (\\ref / \\eqref) & Add Label (\\label)',
    () => {
      const opening = !menu.classList.contains('wx-dropdown-open')
      closeAll(menu)
      if (opening) {
        populateRefPickerMenu(menu, view, () => menu.classList.remove('wx-dropdown-open'))
      }
      menu.classList.toggle('wx-dropdown-open', opening)
    }
  )

  wrap.append(trigger, menu)
  return { element: wrap, trigger }
}

function createLiveSessionDropdown(
  callbacks: TopToolbarCallbacks,
  closeAll: (except?: HTMLElement) => void
): { element: HTMLElement; setState: (state: LiveSessionState) => void } {
  const wrap = document.createElement('div')
  wrap.className = 'wx-dropdown'

  const menu = document.createElement('div')
  menu.className = 'wx-dropdown-menu wx-popover wx-live-popover'

  const trigger = document.createElement('button')
  trigger.type = 'button'
  trigger.className = 'wx-tb-btn wx-topbar-btn wx-live-btn'
  trigger.title = 'Live collaborative session'
  trigger.setAttribute('aria-label', 'Live session')

  const dot = document.createElement('span')
  dot.className = 'wx-live-dot'
  const label = document.createElement('span')
  label.className = 'wx-btn-text'
  label.textContent = 'Live'
  trigger.append(dot, label)

  let currentState: LiveSessionState = { mode: 'idle' }

  const renderMenu = () => {
    menu.textContent = ''
    if (currentState.mode === 'idle') {
      const title = document.createElement('div')
      title.className = 'wx-popover-title'
      title.textContent = 'Live Session'
      const startBtn = document.createElement('button')
      startBtn.type = 'button'
      startBtn.className = 'wx-float-menu-item'
      startBtn.innerHTML = '<span>Start Live Session</span><span class="wx-float-menu-hint">Host</span>'
      startBtn.addEventListener('mousedown', (e) => {
        e.preventDefault()
        menu.classList.remove('wx-dropdown-open')
        callbacks.onLiveAction('start')
      })
      const joinBtn = document.createElement('button')
      joinBtn.type = 'button'
      joinBtn.className = 'wx-float-menu-item'
      joinBtn.innerHTML = '<span>Join Live Session</span><span class="wx-float-menu-hint">Key</span>'
      joinBtn.addEventListener('mousedown', (e) => {
        e.preventDefault()
        menu.classList.remove('wx-dropdown-open')
        callbacks.onLiveAction('join')
      })
      menu.append(title, startBtn, joinBtn)
      return
    }

    if (currentState.mode === 'hosting') {
      const title = document.createElement('div')
      title.className = 'wx-popover-title'
      title.textContent = `Hosting · ${currentState.fileName}`
      menu.appendChild(title)

      if (currentState.lanMode) {
        const warn = document.createElement('div')
        warn.className = 'wx-live-note'
        warn.textContent = 'Reachable on your network · end-to-end encrypted'
        menu.appendChild(warn)
      }

      if (currentState.peers.length === 0) {
        const empty = document.createElement('div')
        empty.className = 'wx-ref-empty'
        empty.textContent = 'No guests connected yet.'
        menu.appendChild(empty)
      } else {
        for (const peer of currentState.peers) {
          const row = document.createElement('div')
          row.className = 'wx-live-peer-row'
          const name = document.createElement('span')
          name.textContent = `${peer.name} [${peer.authorId}]`
          const kick = document.createElement('button')
          kick.type = 'button'
          kick.className = 'wx-table-action-btn'
          kick.textContent = 'Kick'
          kick.addEventListener('mousedown', (e) => {
            e.preventDefault()
            callbacks.onLiveAction('kick', peer.peerId)
          })
          row.append(name, kick)
          menu.appendChild(row)
        }
      }

      const actions = document.createElement('div')
      actions.className = 'wx-live-actions'
      const copyBtn = document.createElement('button')
      copyBtn.type = 'button'
      copyBtn.className = 'wx-primary-btn'
      copyBtn.textContent = 'Copy Join Code'
      copyBtn.addEventListener('mousedown', (e) => {
        e.preventDefault()
        menu.classList.remove('wx-dropdown-open')
        callbacks.onLiveAction('copyJoinCode')
      })
      const stopBtn = document.createElement('button')
      stopBtn.type = 'button'
      stopBtn.className = 'wx-table-action-btn wx-live-stop'
      stopBtn.textContent = 'Stop'
      stopBtn.addEventListener('mousedown', (e) => {
        e.preventDefault()
        menu.classList.remove('wx-dropdown-open')
        callbacks.onLiveAction('stop')
      })
      actions.append(copyBtn, stopBtn)
      menu.appendChild(actions)
      return
    }

    // Guest mode
    const title = document.createElement('div')
    title.className = 'wx-popover-title'
    title.textContent = `Joined · ${currentState.hostName}`
    const meta = document.createElement('div')
    meta.className = 'wx-ref-empty'
    meta.textContent =
      currentState.role === 'suggest' ? 'Role: Suggest / Comment only' : 'Role: Editor'
    const leaveBtn = document.createElement('button')
    leaveBtn.type = 'button'
    leaveBtn.className = 'wx-table-action-btn wx-live-stop'
    leaveBtn.textContent = 'Leave Session'
    leaveBtn.addEventListener('mousedown', (e) => {
      e.preventDefault()
      menu.classList.remove('wx-dropdown-open')
      callbacks.onLiveAction('stop')
    })
    menu.append(title, meta, leaveBtn)
  }

  const setState = (state: LiveSessionState) => {
    currentState = state
    trigger.classList.toggle('wx-live-hosting', state.mode === 'hosting')
    trigger.classList.toggle('wx-live-guest', state.mode === 'guest')
    if (state.mode === 'hosting') {
      label.textContent = `Live · ${state.peers.length}`
    } else if (state.mode === 'guest') {
      label.textContent = 'Joined'
    } else {
      label.textContent = 'Live'
    }
    if (menu.classList.contains('wx-dropdown-open')) {
      renderMenu()
    }
  }

  trigger.addEventListener('mousedown', (event) => {
    event.preventDefault()
    const opening = !menu.classList.contains('wx-dropdown-open')
    closeAll(menu)
    if (opening) renderMenu()
    menu.classList.toggle('wx-dropdown-open', opening)
  })

  wrap.append(trigger, menu)
  return { element: wrap, setState }
}

export function mountTopToolbar(
  container: HTMLElement,
  view: EditorView,
  callbacks: TopToolbarCallbacks
): TopToolbarHandle {
  container.textContent = ''
  const inner = document.createElement('div')
  inner.className = 'wx-topbar-inner'
  inner.setAttribute('role', 'toolbar')
  inner.setAttribute('aria-label', 'LaTeX editing toolbar')

  const closeAll = (except?: HTMLElement) => {
    inner.querySelectorAll('.wx-dropdown-open').forEach((el) => {
      if (el !== except) el.classList.remove('wx-dropdown-open')
    })
  }

  document.addEventListener('mousedown', (event) => {
    if (!inner.contains(event.target as Node)) {
      closeAll()
    }
  })

  const outlineBtn = createIconButton(ICONS.outline, 'Toggle Document Outline', (btn) => {
    const isOpen = callbacks.onToggleOutline()
    btn.classList.toggle('wx-active', isOpen)
  })

  const typewriterBtn = createIconButton(
    `<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M2 8h12"/><path d="M4 4h8" opacity="0.45"/><path d="M4 12h8" opacity="0.45"/><path d="M1.5 6.5L3 8l-1.5 1.5"/></svg>`,
    'Typewriter Mode (keep active line centered while typing)',
    () => {
      if (!callbacks.onToggleTypewriter) return
      const active = callbacks.onToggleTypewriter()
      setTypewriterActive(active)
    }
  )
  const setTypewriterActive = (active: boolean) => {
    typewriterBtn.classList.toggle('wx-active', active)
    typewriterBtn.setAttribute('aria-pressed', active ? 'true' : 'false')
  }
  setTypewriterActive(callbacks.isTypewriterEnabled?.() ?? false)

  const markersBtn = createIconButton(
    ICONS.markers,
    'Show / hide layout markers (spacing, breaks, indent, alignment, size)',
    (btn) => {
      const enabled = callbacks.onToggleMarkers()
      btn.classList.toggle('wx-active', enabled)
    }
  )
  markersBtn.classList.toggle('wx-active', callbacks.isMarkersEnabled())
  document.addEventListener('writex-markers', (event) => {
    const detail = (event as CustomEvent<{ enabled: boolean }>).detail
    markersBtn.classList.toggle('wx-active', Boolean(detail?.enabled))
  })

  const suggestBtn = createIconButton(
    ICONS.suggest,
    'Suggest edits: track your changes with the changes package',
    (btn) => {
      const on = callbacks.onToggleSuggest()
      btn.classList.toggle('wx-active', on)
    },
    'Suggest'
  )
  document.addEventListener('writex-suggest', (event) => {
    const detail = (event as CustomEvent<{ on: boolean }>).detail
    suggestBtn.classList.toggle('wx-active', Boolean(detail?.on))
  })
  const commentBtn = createIconButton(ICONS.comment, 'Add a comment (changes package)', () => callbacks.onComment())
  const markupSelect = document.createElement('select')
  markupSelect.className = 'wx-markup-select'
  markupSelect.title = 'How suggestions and comments are shown'
  markupSelect.setAttribute('aria-label', 'Markup view')
  for (const [value, label] of [
    ['all', 'All markup'],
    ['simple', 'Simple markup'],
    ['none', 'No markup'],
  ] as const) {
    const option = document.createElement('option')
    option.value = value
    option.textContent = label
    markupSelect.append(option)
  }
  markupSelect.value = callbacks.getMarkupView()
  markupSelect.addEventListener('change', () => {
    callbacks.onMarkupView(markupSelect.value as 'all' | 'simple' | 'none')
    view.focus()
  })

  const zoteroBtn = createIconButton(ICONS.zotero, 'Insert citation from Zotero (Cmd/Ctrl+Alt+C)', () =>
    callbacks.onZoteroCite()
  )

  const imageBtn = createIconButton(ICONS.image, 'Insert Image from File…', () => {
    closeAll()
    void callbacks.onPickImage().then((relativePath) => {
      if (!relativePath) return
      insertBlock(
        view,
        `\\begin{figure}[h]\n  \\centering\n  \\includegraphics[width=0.8\\textwidth]{${relativePath}}\n  \\caption{`,
        '}\n\\end{figure}\n'
      )
    })
  })

  const pageSetup = createPageSetupDropdown(view, closeAll)
  const blockStyle = createBlockStyleDropdown(view, closeAll)
  const liveSession = createLiveSessionDropdown(callbacks, closeAll)

  const boldBtn = createIconButton(ICONS.bold, 'Bold (Cmd/Ctrl+B)', () => wrapSelection(view, '\\textbf{', '}'))
  const italicBtn = createIconButton(ICONS.italic, 'Italic (Cmd/Ctrl+I)', () => wrapSelection(view, '\\textit{', '}'))
  const underlineBtn = createIconButton(ICONS.underline, 'Underline (\\underline)', () =>
    wrapSelection(view, '\\underline{', '}')
  )
  const styleExtra = createStyleExtraDropdown(view, closeAll)
  const codeBtn = createIconButton(ICONS.code, 'Inline Code (Cmd/Ctrl+E)', () => wrapSelection(view, '\\texttt{', '}'))
  const inlineMathBtn = createIconButton(ICONS.inlineMath, 'Inline Math (Cmd/Ctrl+M)', () =>
    wrapSelection(view, '$', '$')
  )
  const bulletListBtn = createIconButton(ICONS.bulletList, 'Bulleted List', () =>
    getFormattingDialect() === 'typst'
      ? insertBlock(view, '- ', '\n')
      : insertBlock(view, '\\begin{itemize}\n  \\item ', '\n\\end{itemize}\n')
  )
  const orderedListBtn = createIconButton(ICONS.orderedList, 'Numbered List', () =>
    getFormattingDialect() === 'typst'
      ? insertBlock(view, '+ ', '\n')
      : insertBlock(view, '\\begin{enumerate}\n  \\item ', '\n\\end{enumerate}\n')
  )
  const quoteBtn = createIconButton(ICONS.quote, 'Block Quote (quote)', () => {
    const target = detectBlockStyle(view.state) === 'quote' ? 'body' : 'quote'
    const change = computeBlockStyleChange(view.state, target)
    if (change) view.dispatch(change)
    view.focus()
  })
  const citeBtn = createIconButton(ICONS.cite, 'Insert Citation (\\cite)', () => wrapSelection(view, '\\cite{', '}'))
  const refPicker = createRefPickerDropdown(view, closeAll)
  const refBtn = refPicker.trigger

  const formatButtons: Array<{ btn: HTMLButtonElement; prefix: string; suffix: string }> = [
    { btn: boldBtn, prefix: '\\textbf{', suffix: '}' },
    { btn: italicBtn, prefix: '\\textit{', suffix: '}' },
    { btn: underlineBtn, prefix: '\\underline{', suffix: '}' },
    { btn: codeBtn, prefix: '\\texttt{', suffix: '}' },
    { btn: inlineMathBtn, prefix: '$', suffix: '$' },
    { btn: citeBtn, prefix: '\\cite{', suffix: '}' },
  ]
  const syncTopFormatButtons = () => {
    const state = view.state
    blockStyle.sync()
    for (const { btn, prefix, suffix } of formatButtons) {
      const active = isFormatActive(state, prefix, suffix)
      btn.classList.toggle('wx-active', active)
      btn.setAttribute('aria-pressed', active ? 'true' : 'false')
    }
    const refActive =
      isFormatActive(state, '\\ref{', '}') ||
      isFormatActive(state, '\\eqref{', '}') ||
      isFormatActive(state, '\\label{', '}')
    refBtn.classList.toggle('wx-active', refActive)
    refBtn.setAttribute('aria-pressed', refActive ? 'true' : 'false')
    const activeEnv = detectListEnvironment(state)
    bulletListBtn.classList.toggle('wx-active', activeEnv === 'itemize')
    bulletListBtn.setAttribute('aria-pressed', activeEnv === 'itemize' ? 'true' : 'false')
    orderedListBtn.classList.toggle('wx-active', activeEnv === 'enumerate')
    orderedListBtn.setAttribute('aria-pressed', activeEnv === 'enumerate' ? 'true' : 'false')
    quoteBtn.classList.toggle('wx-active', activeEnv === 'quote')
    quoteBtn.setAttribute('aria-pressed', activeEnv === 'quote' ? 'true' : 'false')
  }
  document.addEventListener('writex-format-state', syncTopFormatButtons)
  syncTopFormatButtons()

  const pdfBtn = createIconButton(
    ICONS.pdf,
    'Build PDF (Cmd/Ctrl+Alt+B)',
    () => callbacks.onRunCommand('buildPdf'),
    'PDF'
  )
  const syncPdfBtn = createIconButton(
    `<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><circle cx="8" cy="8" r="5"/><path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2"/></svg>`,
    'Sync Cursor to PDF (Cmd/Ctrl+Alt+J)',
    () => callbacks.onRunCommand('syncToPdf')
  )
  const sourceBtn = createIconButton(
    ICONS.source,
    'Switch to Raw Source (Cmd/Ctrl+Alt+E)',
    () => callbacks.onRunCommand('toggleSource'),
    'Source'
  )

  const setCapabilities = (caps?: EditorCapabilities) => {
    zoteroBtn.style.display = caps?.zotero === false ? 'none' : ''
    imageBtn.style.display = caps?.imageUpload === false ? 'none' : ''
    pdfBtn.style.display = caps?.buildPdf === false ? 'none' : ''
    syncPdfBtn.style.display = caps?.buildPdf === false ? 'none' : ''
    sourceBtn.style.display = caps?.sourceToggle === false ? 'none' : ''
  }

  // Single unified flex-wrap row so ALL items (including Page Setup, PDF, Source) adjust together cleanly
  inner.append(
    outlineBtn,
    pageSetup.element,
    createSep(),
    blockStyle.element,
    boldBtn,
    italicBtn,
    underlineBtn,
    styleExtra,
    codeBtn,
    createSep(),
    inlineMathBtn,
    createMathPaletteDropdown(view, ICONS.displayMath, closeAll),
    createSep(),
    bulletListBtn,
    orderedListBtn,
    quoteBtn,
    createTablePicker(view, closeAll),
    createSep(),
    citeBtn,
    zoteroBtn,
    refPicker.element,
    createLinkPopover(view, closeAll),
    imageBtn,
    createSep(),
    typewriterBtn,
    markersBtn,
    commentBtn,
    suggestBtn,
    markupSelect,
    createSep(),
    createIconButton(ICONS.undo, 'Undo (Cmd/Ctrl+Z)', () => {
      undo(view)
      view.focus()
    }),
    createIconButton(ICONS.redo, 'Redo (Cmd/Ctrl+Shift+Z)', () => {
      redo(view)
      view.focus()
    }),
    createSep(),
    liveSession.element,
    createSep(),
    pdfBtn,
    syncPdfBtn,
    sourceBtn
  )

  container.appendChild(inner)
  return {
    openPageSetup: pageSetup.open,
    setLiveState: liveSession.setState,
    setCapabilities,
    setTypewriterActive,
  }
}
