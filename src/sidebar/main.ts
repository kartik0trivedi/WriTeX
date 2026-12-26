import {
  EDITABLE_UNITS,
  LAYOUT_CATEGORIES,
  LAYOUT_CATEGORY_GLYPHS,
  LAYOUT_CATEGORY_LABELS,
  type LayoutCategory,
  type LayoutItem,
  type LayoutScan,
  type Length,
  type LengthUnit,
  type MarkerState,
  type PreambleKey,
  SKIP_AMOUNTS_PT,
  bibStyleChange,
  convertLength,
  dominantUnit,
  formatLength,
  itemAtOffset,
  parseLength,
  preambleSettingChange,
  removeItem,
  replaceItem,
  replaceItemArg,
  setVspaceStar,
  unitStep,
} from '../shared/layout'
import type { GrammarGap, LayoutReport, LiveSessionState, TextChange } from '../shared/messages'
import { type ReviewMark, acceptMark, rejectMark, resolveAll } from '../shared/review'
import { type GitDiffHunk, revertHunkChange } from '../shared/gitVisualDiff'
import type {
  HostToSidebarMessage,
  SidebarGitRefs,
  SidebarGrammarSource,
  SidebarProject,
  SidebarProjectNode,
  SidebarToHostMessage,
  ZoteroStatus,
} from '../shared/sidebarMessages'
import type { CommandVisualRole } from '../shared/styleRules'
import './sidebar.css'

interface VsCodeApi {
  postMessage(message: SidebarToHostMessage): void
  getState(): unknown
  setState(state: unknown): void
}
declare function acquireVsCodeApi(): VsCodeApi
const vscode = acquireVsCodeApi()

// ---------------------------------------------------------------------------
// State

type Selection =
  | { kind: 'item'; category: LayoutCategory; ordinal: number }
  | { kind: 'preamble' }
  | { kind: 'gaps'; command?: string }
  | null

interface UiState {
  projectOpen: boolean
  collaborateOpen: boolean
  commandsOpen: boolean
  reviewOpen: boolean
  layoutOpen: boolean
  editOpen: boolean
  collapsedFiles: string[]
}

const saved = (vscode.getState() as Partial<UiState> | undefined) ?? {}
const ui: UiState = {
  projectOpen: saved.projectOpen ?? true,
  collaborateOpen: saved.collaborateOpen ?? true,
  reviewOpen: saved.reviewOpen ?? true,
  collapsedFiles: saved.collapsedFiles ?? [],
  commandsOpen: saved.commandsOpen ?? true,
  layoutOpen: saved.layoutOpen ?? true,
  editOpen: saved.editOpen ?? true,
}

let liveState: LiveSessionState = { mode: 'idle' }
let gitInfo: SidebarGitRefs = { inRepo: false, refs: [], activeRef: null }

let fileName: string | null = null
let isGuestEditor = false
let sourceEditorOpen = false
let report: LayoutReport | undefined
let markers: MarkerState = { enabled: true, hidden: [] }
let grammar: SidebarGrammarSource[] = []
let selection: Selection = null
let gapRole: CommandVisualRole = 'bold'
let gapArgs: number | undefined
let pendingEdit = false
let revealSelectedInList = false
/** Edit is the last pane, so a button above that opens something in it must bring it into view. */
let revealEditPane = false
let project: SidebarProject | null = null
let zotero: ZoteroStatus = 'unknown'
let zoteroBusy = false
let showMissing = false

const root = document.getElementById('writex-sidebar') as HTMLElement

function persist(): void {
  vscode.setState(ui)
}

function send(message: SidebarToHostMessage): void {
  vscode.postMessage(message)
}

// ---------------------------------------------------------------------------
// DOM helpers

type Child = Node | string | null | undefined | false

function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Record<string, unknown> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag)
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue
    if (key === 'class') el.className = String(value)
    else if (key.startsWith('on') && typeof value === 'function') {
      el.addEventListener(key.slice(2).toLowerCase(), value as EventListener)
    } else if (key === 'value') (el as HTMLInputElement).value = String(value)
    else if (key === 'selected') (el as HTMLOptionElement).selected = Boolean(value)
    else el.setAttribute(key, value === true ? '' : String(value))
  }
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue
    el.append(typeof child === 'string' ? document.createTextNode(child) : child)
  }
  return el
}

function toggle(on: boolean, label: string, onChange: (next: boolean) => void): HTMLButtonElement {
  return h(
    'button',
    {
      class: `wx-switch${on ? ' on' : ''}`,
      role: 'switch',
      'aria-checked': on ? 'true' : 'false',
      'aria-label': label,
      title: label,
      onClick: () => onChange(!on),
    },
    h('span', { class: 'wx-knob' })
  )
}

function segmented<T extends string>(
  options: Array<{ value: T; label: string }>,
  current: T | undefined,
  onPick: (value: T) => void,
  label: string
): HTMLElement {
  return h(
    'div',
    { class: 'wx-seg', role: 'group', 'aria-label': label },
    ...options.map((o) =>
      h(
        'button',
        {
          class: o.value === current ? 'on' : '',
          'aria-pressed': o.value === current ? 'true' : 'false',
          onClick: () => onPick(o.value),
        },
        o.label
      )
    )
  )
}

function catGlyph(category: LayoutCategory): HTMLElement {
  return h('span', { class: `wx-glyph wx-cat-${category}`, 'aria-hidden': 'true' }, LAYOUT_CATEGORY_GLYPHS[category])
}

function paneHeader(title: string, open: boolean, onToggle: () => void, extra?: Child): HTMLElement {
  return h(
    'div',
    { class: 'wx-pane-header' },
    h(
      'button',
      { class: 'wx-pane-toggle', 'aria-expanded': open ? 'true' : 'false', onClick: onToggle },
      h('span', { class: `wx-chevron${open ? ' open' : ''}`, 'aria-hidden': 'true' }, '›'),
      h('span', { class: 'wx-ellipsis' }, title)
    ),
    extra ?? null
  )
}

function link(text: string, onClick: () => void, cls = ''): HTMLButtonElement {
  return h('button', { class: `wx-link ${cls}`, onClick }, text)
}

function field(label: string, control: Child, forId?: string): HTMLElement {
  return h(
    'div',
    { class: 'wx-field' },
    forId ? h('label', { for: forId }, label) : h('span', { class: 'wx-field-label' }, label),
    control
  )
}

function selectControl(
  options: Array<{ value: string; label: string }>,
  current: string,
  label: string,
  onPick: (v: string) => void
): HTMLSelectElement {
  return h(
    'select',
    { class: 'wx-select', 'aria-label': label, onChange: (e: Event) => onPick((e.target as HTMLSelectElement).value) },
    ...options.map((o) => h('option', { value: o.value, selected: o.value === current }, o.label))
  )
}

// ---------------------------------------------------------------------------
// Selection + edits

function itemText(item: LayoutItem): string {
  return item.arg ? `${item.command}{${item.arg.text}}` : item.command
}

/** Selection is kept as "the n-th item of a category" so it survives edits that shift offsets. */
function selectionKey(item: LayoutItem, scan: LayoutScan): Selection {
  const same = scan.items.filter((i) => i.category === item.category)
  return { kind: 'item', category: item.category, ordinal: same.indexOf(item) }
}

function selectedItem(): LayoutItem | undefined {
  if (!report || selection?.kind !== 'item') return undefined
  const sel = selection
  return report.scan.items.filter((i) => i.category === sel.category)[sel.ordinal]
}

function selectItem(item: LayoutItem): void {
  if (!report) return
  selection = selectionKey(item, report.scan)
  send({ type: 'reveal', from: item.from })
  render()
}

/** Sends edits for the editor to apply; it rejects them if the document moved on meanwhile. */
function edit(changes: Array<TextChange | null>, select?: number): void {
  if (!report || pendingEdit) return
  const valid = changes.filter((c): c is TextChange => c !== null)
  if (valid.length === 0) return
  pendingEdit = true
  window.setTimeout(() => {
    pendingEdit = false
  }, 600)
  send({ type: 'edit', revision: report.revision, changes: valid, select })
}

function round(n: number): number {
  return Math.round(n * 1000) / 1000
}

// ---------------------------------------------------------------------------
// Commands pane: grammar sources, grammar gaps, reference style, preamble

const BIB_STYLES = ['plain', 'unsrt', 'alpha', 'abbrv', 'apalike', 'ieeetr', 'acm', 'plainnat', 'unsrtnat', 'abbrvnat']

function isTypstDoc(): boolean {
  return Boolean(fileName && fileName.toLowerCase().endsWith('.typ'))
}

function renderBibControl(scan: LayoutScan | undefined): HTMLElement {
  const bib = scan?.bibStyle
  if (!bib) return h('span', { class: 'wx-dim' }, '—')
  if (bib.biblatex) {
    return h('span', { class: 'wx-dim', title: 'With biblatex the style is a package option (style=…)' }, 'set in biblatex')
  }
  if (isTypstDoc() && project?.bibFiles.length) {
    return h('span', { class: 'wx-dim', title: 'In Typst the style is an option: #bibliography("…", style: "…")' }, 'set in #bibliography')
  }
  if (bib.value === undefined && bib.insertAt === undefined) {
    return h(
      'span',
      {
        class: 'wx-dim',
        title: isTypstDoc()
          ? 'Add #bibliography("…") to manage references'
          : 'Add \\bibliography{…} to choose a style',
      },
      'no bibliography'
    )
  }
  const options = !bib.value || BIB_STYLES.includes(bib.value) ? BIB_STYLES : [bib.value, ...BIB_STYLES]
  return h(
    'select',
    {
      class: 'wx-select',
      'aria-label': 'Reference style',
      onChange: (e: Event) => edit([bibStyleChange(bib, (e.target as HTMLSelectElement).value)]),
    },
    bib.value ? null : h('option', { value: '', disabled: true, selected: true }, 'choose…'),
    ...options.map((o) => h('option', { value: o, selected: o === bib.value }, o))
  )
}

function renderCommands(): HTMLElement {
  const gaps = report?.gaps ?? []
  const scan = report?.scan
  const body = h('div', { class: 'wx-pane-body' })

  body.append(
    h(
      'div',
      { class: 'wx-row wx-subhead' },
      h('span', { class: 'wx-icon-cell', 'aria-hidden': 'true' }, '⟨⟩'),
      h('span', { class: 'wx-grow' }, 'Grammar'),
      h('span', { class: 'wx-dim' }, isTypstDoc() ? 'Typst → visual rules' : 'LaTeX → visual rules')
    )
  )

  for (const src of grammar) {
    const name =
      src.kind === 'user' && src.path
        ? link(src.name, () => send({ type: 'openGrammarFile', path: src.path! }), 'wx-mono')
        : h('span', {}, src.name)
    body.append(
      h(
        'div',
        { class: 'wx-row wx-row-indent' },
        h(
          'span',
          { class: 'wx-grow wx-ellipsis', title: src.detail ? `${src.name} · ${src.detail}` : src.name },
          name,
          src.detail ? h('span', { class: 'wx-dim' }, ` · ${src.detail}`) : null
        ),
        src.kind === 'builtin' ? null : h('span', { class: 'wx-dim wx-num' }, `${src.ruleCount}`),
        src.kind === 'builtin'
          ? null
          : toggle(src.enabled, `Use ${src.name}`, (next) =>
              send({ type: 'setGrammarSource', id: src.id, enabled: next })
            )
      )
    )
  }

  body.append(
    h('div', { class: 'wx-row wx-row-indent' }, link('+ Add grammar file (.json)', () => send({ type: 'addGrammarFile' })))
  )

  if (report) {
    body.append(
      h(
        'button',
        {
          class: `wx-row wx-row-btn${selection?.kind === 'gaps' ? ' selected' : ''}`,
          onClick: () => {
            selection = { kind: 'gaps', command: gaps[0]?.command }
            gapArgs = undefined
            ui.editOpen = true
            revealEditPane = true
            render()
          },
        },
        h('span', { class: `wx-icon-cell${gaps.length ? ' wx-warn' : ''}`, 'aria-hidden': 'true' }, gaps.length ? '?' : '✓'),
        h(
          'span',
          { class: 'wx-grow' },
          gaps.length
            ? `${gaps.length} command${gaps.length === 1 ? '' : 's'} not understood`
            : 'Every command is understood'
        ),
        gaps.length ? h('span', { class: 'wx-accent' }, 'Review') : null
      )
    )
  }

  body.append(...renderCitations())
  body.append(
    h(
      'div',
      { class: 'wx-row wx-row-indent' },
      h('span', { class: 'wx-grow' }, 'Reference style'),
      renderBibControl(scan)
    )
  )

  const pre = scan?.preamble
  if (pre) {
    body.append(
      h(
        'button',
        {
          class: `wx-row wx-row-btn${selection?.kind === 'preamble' ? ' selected' : ''}`,
          onClick: () => {
            selection = { kind: 'preamble' }
            ui.editOpen = true
            revealEditPane = true
            send({ type: 'reveal', from: 0 })
            render()
          },
        },
        h('span', { class: 'wx-icon-cell', 'aria-hidden': 'true' }, '{ }'),
        h('span', { class: 'wx-grow' }, 'Inspect preamble'),
        h(
          'span',
          { class: 'wx-dim wx-ellipsis' },
          isTypstDoc()
            ? 'Typst setup'
            : [pre.documentClass ?? 'no class', `${pre.fontSizePt}pt`, `${pre.packageCount} pkgs`].join(' · ')
        )
      )
    )
  }
  return body
}

// ---------------------------------------------------------------------------
// Layout pane: category filters + grouped list

function renderLayout(): HTMLElement {
  if (!report) return h('div', { class: 'wx-pane-body wx-dim wx-pad' }, 'Waiting for the editor…')
  const scan = report.scan
  const counts = new Map<LayoutCategory, number>()
  for (const item of scan.items) counts.set(item.category, (counts.get(item.category) ?? 0) + 1)

  const chips = h(
    'div',
    { class: 'wx-chips' },
    ...LAYOUT_CATEGORIES.map((cat) => {
      const shown = !markers.hidden.includes(cat)
      const name = LAYOUT_CATEGORY_LABELS[cat]
      return h(
        'button',
        {
          class: `wx-chip wx-cat-${cat}${shown ? ' on' : ''}`,
          'aria-pressed': shown ? 'true' : 'false',
          title: `${shown ? 'Hide' : 'Show'} ${name.toLowerCase()} in the list and the page`,
          onClick: () => {
            const hidden = shown ? [...markers.hidden, cat] : markers.hidden.filter((c) => c !== cat)
            send({ type: 'setMarkers', markers: { ...markers, hidden } })
          },
        },
        `${LAYOUT_CATEGORY_GLYPHS[cat]} ${name} ${counts.get(cat) ?? 0}`
      )
    })
  )

  const sel = selectedItem()
  const list = h('div', { class: 'wx-list', role: 'list' })

  const pre = scan.preamble
  if (pre.hasDocument) {
    const s = pre.settings
    const summary =
      [
        s.linespread.value ? `spread ${s.linespread.value}` : null,
        s.parskip.value ? `parskip ${s.parskip.value}` : null,
        s.parindent.value ? `indent ${s.parindent.value}` : null,
      ]
        .filter(Boolean)
        .join(' · ') || 'class defaults'
    list.append(
      h(
        'button',
        {
          class: `wx-item${selection?.kind === 'preamble' ? ' selected' : ''}`,
          role: 'listitem',
          onClick: () => {
            selection = { kind: 'preamble' }
            const first = [s.linespread, s.parskip, s.parindent].find((x) => x.from !== undefined)
            send({ type: 'reveal', from: first?.from ?? pre.insertAt })
            render()
          },
        },
        h('span', { class: 'wx-glyph wx-cat-neutral', 'aria-hidden': 'true' }, '{ }'),
        h('span', { class: 'wx-nowrap' }, 'Preamble defaults'),
        h('span', { class: 'wx-grow wx-dim wx-mono wx-ellipsis wx-right', title: summary }, summary)
      )
    )
  }

  const visible = scan.items.filter((i) => !markers.hidden.includes(i.category))
  let lastSection = -2
  for (const item of visible) {
    const sec = scan.sections[item.section]
    if (item.section !== lastSection) {
      lastSection = item.section
      list.append(
        h(
          'button',
          {
            class: 'wx-section',
            style: `padding-left: ${8 + Math.max(0, (sec?.level ?? 1) - 1) * 12}px`,
            title: sec ? `Go to ${sec.title}` : undefined,
            onClick: () => {
              if (sec) send({ type: 'reveal', from: sec.from })
            },
          },
          sec ? sec.title : 'Before the first section'
        )
      )
    }
    const negative = item.category === 'spacing' && item.arg !== undefined && /^\s*-/.test(item.arg.text)
    list.append(
      h(
        'button',
        {
          class: `wx-item${sel === item ? ' selected' : ''}`,
          role: 'listitem',
          style: `padding-left: ${20 + Math.max(0, (sec?.level ?? 1) - 1) * 12}px`,
          title: `${itemText(item)} — line ${item.line}`,
          onClick: () => selectItem(item),
        },
        catGlyph(item.category),
        h('span', { class: 'wx-grow wx-mono wx-ellipsis' }, itemText(item)),
        h('span', { class: `wx-num${negative ? ' wx-warn' : ' wx-dim'}` }, negative ? 'negative' : `L${item.line}`)
      )
    )
  }
  if (visible.length === 0) {
    list.append(
      h(
        'div',
        { class: 'wx-dim wx-pad' },
        scan.items.length ? 'All categories are filtered out.' : 'No layout commands in this document yet.'
      )
    )
  }

  return h(
    'div',
    { class: 'wx-pane-body wx-layout' },
    h(
      'div',
      { class: 'wx-row' },
      h('span', { class: 'wx-grow' }, 'Show markers in the page'),
      toggle(markers.enabled, 'Show layout markers in the page', (next) =>
        send({ type: 'setMarkers', markers: { ...markers, enabled: next } })
      )
    ),
    chips,
    list
  )
}

// ---------------------------------------------------------------------------
// Edit pane

const SIZE_OPTIONS = ['\\tiny', '\\scriptsize', '\\footnotesize', '\\small', '\\normalsize', '\\large', '\\Large', '\\LARGE', '\\huge', '\\Huge']
const BREAK_OPTIONS = ['\\newpage', '\\clearpage', '\\cleardoublepage', '\\pagebreak']
const ALIGN_OPTIONS = [
  { value: '\\raggedright', label: 'Left' },
  { value: '\\centering', label: 'Center' },
  { value: '\\raggedleft', label: 'Right' },
]
const SKIP_OPTIONS = [
  { value: '\\smallskip', label: 'small' },
  { value: '\\medskip', label: 'medium' },
  { value: '\\bigskip', label: 'big' },
]
const UNIT_LABELS: Record<LengthUnit, string> = {
  em: 'em',
  pt: 'pt',
  baselineskip: 'lines',
  ex: 'ex',
  cm: 'cm',
  mm: 'mm',
  in: 'in',
  bp: 'bp',
}

function renderSpacingEditor(item: LayoutItem, scan: LayoutScan): HTMLElement[] {
  const font = scan.preamble.fontSizePt

  if (!item.arg) {
    const amount = SKIP_AMOUNTS_PT[item.command]
    if (amount === undefined) {
      return [h('p', { class: 'wx-note' }, `${item.command} pushes what follows to the bottom of the page.`)]
    }
    const asLen = convertLength({ value: amount, unit: 'pt' }, dominantUnit(scan), font)
    const exact = `\\vspace{${formatLength(asLen)}}`
    return [
      field('Skip size', segmented(SKIP_OPTIONS, item.command, (v) => edit([replaceItem(item, v)]), 'Skip size')),
      h('p', { class: 'wx-note' }, `${item.command} is ${amount}pt and may stretch or shrink slightly to fill the page.`),
      h('div', { class: 'wx-actions' }, link(`Convert to ${exact}`, () => edit([replaceItem(item, exact)]))),
    ]
  }

  const parsed = parseLength(item.arg.text)
  if (!parsed) {
    const input = h('input', { class: 'wx-input wx-mono', id: 'wx-len', value: item.arg.text })
    input.addEventListener('change', () => edit([replaceItemArg(item, input.value.trim())]))
    return [field('Length', input, 'wx-len'), h('p', { class: 'wx-note' }, 'Written with a macro, so it is edited as text.')]
  }

  const write = (len: Length) => edit([replaceItemArg(item, formatLength(len))])
  const step = unitStep(parsed.unit)
  const amount = h('input', {
    class: 'wx-input wx-mono wx-amount',
    id: 'wx-amount',
    type: 'number',
    step: String(step),
    value: String(parsed.value),
  })
  amount.addEventListener('change', () => {
    const v = Number.parseFloat(amount.value)
    if (Number.isFinite(v)) write({ value: v, unit: parsed.unit })
  })

  const units = EDITABLE_UNITS.includes(parsed.unit) ? EDITABLE_UNITS : [parsed.unit, ...EDITABLE_UNITS]
  const vertical = item.command.startsWith('\\vspace') || item.command === '\\addvspace'
  const out: HTMLElement[] = [
    field(
      'Amount',
      h(
        'div',
        { class: 'wx-stepper' },
        h('button', { class: 'wx-btn', 'aria-label': 'Decrease', onClick: () => write({ value: round(parsed.value - step), unit: parsed.unit }) }, '−'),
        amount,
        h('span', { class: 'wx-dim' }, UNIT_LABELS[parsed.unit]),
        h('button', { class: 'wx-btn', 'aria-label': 'Increase', onClick: () => write({ value: round(parsed.value + step), unit: parsed.unit }) }, '+')
      ),
      'wx-amount'
    ),
    field(
      'Unit',
      segmented(
        units.map((u) => ({ value: u, label: UNIT_LABELS[u] })),
        parsed.unit,
        (u) => write(convertLength(parsed, u, font)),
        'Unit'
      )
    ),
  ]

  if (vertical) {
    const preset = (pt: number) => write(convertLength({ value: pt, unit: 'pt' }, parsed.unit, font))
    out.push(
      field(
        'Presets',
        h(
          'div',
          { class: 'wx-seg' },
          h('button', { onClick: () => preset(3) }, 'small'),
          h('button', { onClick: () => preset(6) }, 'med'),
          h('button', { onClick: () => preset(12) }, 'big'),
          h('button', {
            onClick: () => write(convertLength({ value: 1, unit: 'baselineskip' }, parsed.unit, font)),
          }, '1 line')
        )
      )
    )
  }

  if (item.command.startsWith('\\vspace') || item.command.startsWith('\\hspace')) {
    out.push(
      field(
        vertical ? 'Keep at top of page (*)' : 'Keep at start of line (*)',
        toggle(item.command.endsWith('*'), 'Starred form', (next) => edit([setVspaceStar(item, next)]))
      )
    )
  }

  if (parsed.value < 0) {
    out.push(h('p', { class: 'wx-note wx-warn-box' }, 'Negative space pulls what follows up into the content above it.'))
  }
  return out
}

function renderItemEditor(item: LayoutItem, scan: LayoutScan): HTMLElement[] {
  switch (item.category) {
    case 'spacing':
      return renderSpacingEditor(item, scan)
    case 'break':
      return [
        field(
          'Break type',
          selectControl(BREAK_OPTIONS.map((v) => ({ value: v, label: v.slice(1) })), item.command, 'Break type', (v) =>
            edit([replaceItem(item, v)])
          )
        ),
        h('p', { class: 'wx-note' }, '\\clearpage also places any figures and tables still waiting.'),
      ]
    case 'indent':
      return [
        field(
          'First-line indent',
          toggle(item.command === '\\indent', 'First-line indent', (next) =>
            edit([replaceItem(item, next ? '\\indent' : '\\noindent')])
          )
        ),
      ]
    case 'align':
      if (item.command.startsWith('\\begin')) {
        return [h('p', { class: 'wx-note' }, `${item.command} is an environment; edit it in the page or the source.`)]
      }
      return [field('Alignment', segmented(ALIGN_OPTIONS, item.command, (v) => edit([replaceItem(item, v)]), 'Alignment'))]
    case 'size':
      return [
        field(
          'Text size',
          selectControl(SIZE_OPTIONS.map((v) => ({ value: v, label: v.slice(1) })), item.command, 'Text size', (v) =>
            edit([replaceItem(item, v)])
          )
        ),
        h('p', { class: 'wx-note' }, 'Applies until the end of the enclosing group or environment.'),
      ]
    case 'label': {
      const input = h('input', { class: 'wx-input wx-mono', id: 'wx-label', value: item.arg?.text ?? '' })
      input.addEventListener('change', () => edit([replaceItemArg(item, input.value.trim())]))
      return [
        field('Label', input, 'wx-label'),
        h('p', { class: 'wx-note' }, 'Renames this label only; update the matching \\ref{…} too.'),
      ]
    }
  }
}

function renderPreambleEditor(scan: LayoutScan): HTMLElement[] {
  const pre = scan.preamble
  if (!pre.hasDocument) {
    return [h('p', { class: 'wx-note' }, 'This file has no \\begin{document}, so it has no preamble.')]
  }
  const set = (key: PreambleKey, value: string | null) => edit([preambleSettingChange(pre, key, value)])
  const spread = pre.settings.linespread.value ?? '1'
  const spreadOptions = ['1', '1.15', '1.3', '1.5', '2']
  if (!spreadOptions.includes(spread)) spreadOptions.unshift(spread)

  const lengthInput = (key: 'parskip' | 'parindent', id: string) => {
    const input = h('input', {
      class: 'wx-input wx-mono',
      id,
      value: pre.settings[key].value ?? '',
      placeholder: 'class default',
    })
    input.addEventListener('change', () => {
      const v = input.value.trim()
      if (v === '') set(key, null)
      else if (parseLength(v) || v.startsWith('\\')) set(key, v)
    })
    return input
  }

  return [
    field('Line spacing', segmented(spreadOptions.map((v) => ({ value: v, label: v })), spread, (v) => set('linespread', v), 'Line spacing')),
    field('Paragraph gap', lengthInput('parskip', 'wx-parskip'), 'wx-parskip'),
    field('Paragraph indent', lengthInput('parindent', 'wx-parindent'), 'wx-parindent'),
    h('p', { class: 'wx-note' }, 'Paper, margins and font size are in Page Setup on the editor toolbar.'),
  ]
}

const ROLE_OPTIONS: Array<{ value: CommandVisualRole; label: string }> = [
  { value: 'bold', label: 'bold' },
  { value: 'italic', label: 'italic' },
  { value: 'underline', label: 'underline' },
  { value: 'code', label: 'code' },
  { value: 'heading2', label: 'heading' },
  { value: 'hide', label: 'hide' },
]

function renderGapsEditor(gaps: GrammarGap[]): HTMLElement[] {
  if (gaps.length === 0) {
    return [h('p', { class: 'wx-note' }, 'The grammar renders every command in this document.')]
  }
  const current =
    gaps.find((g) => selection?.kind === 'gaps' && g.command === selection.command) ?? gaps[0]
  const args = gapArgs ?? current.requiredArgs

  const list = h(
    'div',
    { class: 'wx-gaps' },
    ...gaps.map((g) =>
      h(
        'button',
        {
          class: `wx-item${g === current ? ' selected' : ''}`,
          onClick: () => {
            selection = { kind: 'gaps', command: g.command }
            gapArgs = undefined
            send({ type: 'reveal', from: g.firstFrom })
            render()
          },
        },
        h('span', { class: 'wx-grow wx-mono wx-ellipsis' }, g.command + '{…}'.repeat(g.requiredArgs)),
        h('span', { class: 'wx-dim wx-num' }, `${g.count}× · L${g.firstLine}`)
      )
    )
  )

  const argsInput = h('input', {
    class: 'wx-input wx-mono wx-amount',
    id: 'wx-gap-args',
    type: 'number',
    min: '0',
    max: '9',
    value: String(args),
  })
  argsInput.addEventListener('change', () => {
    gapArgs = Math.max(0, Math.min(9, Number.parseInt(argsInput.value, 10) || 0))
    render()
  })

  const preview = `"${current.command.replace(/\\/g, '\\\\')}": { "requiredArgs": ${args}, "role": "${gapRole}" }`
  return [
    h('p', { class: 'wx-note' }, 'These commands show as raw LaTeX in the page. Pick how one should look and save a rule.'),
    list,
    field('Show as', segmented(ROLE_OPTIONS, gapRole, (r) => { gapRole = r; render() }, 'Show as')),
    field('Arguments', argsInput, 'wx-gap-args'),
    h('pre', { class: 'wx-source' }, preview),
    h(
      'div',
      { class: 'wx-actions' },
      h(
        'button',
        {
          class: 'wx-primary',
          onClick: () => send({ type: 'saveRule', command: current.command, requiredArgs: args, role: gapRole }),
        },
        'Save rule to .writex/writex-rules.json'
      )
    ),
  ]
}

function renderEdit(): { title?: string; detail?: string; body: HTMLElement } {
  const body = h('div', { class: 'wx-pane-body wx-edit' })
  if (!report) return { body }
  const scan = report.scan

  if (selection?.kind === 'preamble') {
    body.append(...renderPreambleEditor(scan))
    return { title: 'Preamble', body }
  }
  if (selection?.kind === 'gaps') {
    body.append(...renderGapsEditor(report.gaps))
    return { title: 'Grammar gaps', body }
  }

  const item = selectedItem()
  if (!item) {
    body.append(
      h('p', { class: 'wx-note' }, 'Click a command in the list, or a coloured marker in the page, to edit it here.')
    )
    return { body }
  }

  body.append(
    ...renderItemEditor(item, scan),
    h('pre', { class: `wx-source wx-cat-${item.category}` }, itemText(item)),
    h(
      'div',
      { class: 'wx-actions' },
      link('Remove', () => {
        edit([removeItem(item, scan.length)])
        selection = null
      }),
      link('Show in editor', () => send({ type: 'reveal', from: item.from, to: item.to }))
    )
  )
  return { title: LAYOUT_CATEGORY_LABELS[item.category], detail: `${item.command} · L${item.line}`, body }
}

// ---------------------------------------------------------------------------
// Render loop

const PEER_COLORS = ['#2f6fdb', '#c25a12', '#8a44c4', '#1f8a5b', '#c2337a', '#0f7f8f']

function renderLiveFilesList(
  files: string[] | undefined,
  activeFile: string | undefined,
  peers: Array<{ name: string; color: number; activeFile?: string }>
): HTMLElement | null {
  if (!files || files.length <= 1) return null
  const wrap = h('div', { class: 'wx-live-files' })
  wrap.append(
    h(
      'div',
      { class: 'wx-row wx-subhead' },
      h('span', { class: 'wx-grow' }, 'Files'),
      h('span', { class: 'wx-dim wx-num' }, `${files.length}`)
    )
  )
  const list = h('div', { class: 'wx-list' })
  for (const file of files) {
    const here = peers.filter((p) => p.activeFile === file)
    const dots =
      here.length > 0
        ? h(
            'span',
            { class: 'wx-peer-dots' },
            ...here.map((p) =>
              h('span', {
                class: 'wx-peer-dot',
                style: `background:${PEER_COLORS[p.color % PEER_COLORS.length]}`,
                title: p.name,
              })
            )
          )
        : null
    list.append(
      h(
        'button',
        {
          class: `wx-item${file === activeFile ? ' selected' : ''}`,
          title: file,
          onClick: () => send({ type: 'liveAction', action: 'switchFile', file }),
        },
        h('span', { class: 'wx-grow wx-mono wx-ellipsis' }, file),
        dots
      )
    )
  }
  wrap.append(list)
  return wrap
}

function renderCollaborate(): HTMLElement {
  const body = h('div', { class: 'wx-pane-body' })

  if (liveState.mode === 'idle') {
    body.append(
      h(
        'p',
        { class: 'wx-note' },
        'Start a secure, host-led session on this file or folder, or join a co-author with a join code.'
      ),
      h(
        'div',
        { class: 'wx-row' },
        h(
          'button',
          { class: 'wx-primary', onClick: () => send({ type: 'liveAction', action: 'start' }) },
          'Start Live Session'
        ),
        h(
          'button',
          { class: 'wx-secondary', onClick: () => send({ type: 'liveAction', action: 'join' }) },
          'Join Session'
        )
      )
    )
    return body
  }

  if (liveState.mode === 'hosting') {
    const label =
      liveState.scope === 'folder' && liveState.folderName
        ? `Hosting · ${liveState.folderName}/`
        : `Hosting · ${liveState.fileName}`
    body.append(
      h(
        'div',
        { class: 'wx-row' },
        h('span', { class: 'wx-grow wx-accent wx-ellipsis', title: label }, label),
        h('span', { class: 'wx-dim' }, `${liveState.peers.length} peer${liveState.peers.length === 1 ? '' : 's'}`)
      ),
      h(
        'div',
        { class: 'wx-row' },
        h(
          'button',
          { class: 'wx-primary', onClick: () => send({ type: 'liveAction', action: 'copyJoinCode' }) },
          'Copy Join Link'
        ),
        h(
          'button',
          { class: 'wx-secondary', onClick: () => send({ type: 'liveAction', action: 'stop' }) },
          'Stop Session'
        )
      )
    )
    if (liveState.peers.length > 0) {
      const list = h('div', { class: 'wx-list' })
      for (const peer of liveState.peers) {
        list.append(
          h(
            'div',
            { class: 'wx-row' },
            h('span', {
              class: 'wx-peer-dot',
              style: `background:${PEER_COLORS[peer.color % PEER_COLORS.length]}`,
            }),
            h('span', { class: 'wx-grow wx-ellipsis' }, `${peer.name} [${peer.authorId}] · ${peer.role}`),
            link('Kick', () => send({ type: 'liveAction', action: 'kick', peerId: peer.peerId }))
          )
        )
      }
      body.append(list)
    }
    const filesEl = renderLiveFilesList(liveState.files, liveState.activeFile, liveState.peers)
    if (filesEl) body.append(filesEl)
    return body
  }

  // Guest mode
  const guestLabel =
    liveState.scope === 'folder' && liveState.folderName
      ? `Joined · ${liveState.folderName}/`
      : `Joined · ${liveState.hostName}`
  body.append(
    h(
      'div',
      { class: 'wx-row' },
      h('span', { class: 'wx-grow wx-accent wx-ellipsis', title: guestLabel }, guestLabel),
      h('span', { class: 'wx-dim' }, liveState.role === 'suggest' ? 'Suggest Only' : 'Editor')
    ),
    h(
      'div',
      { class: 'wx-row' },
      h(
        'button',
        { class: 'wx-secondary', onClick: () => send({ type: 'liveAction', action: 'stop' }) },
        'Leave Session'
      )
    )
  )
  if (liveState.peers.length > 0) {
    const list = h('div', { class: 'wx-list' })
    for (const peer of liveState.peers) {
      list.append(
        h(
          'div',
          { class: 'wx-row' },
          h('span', {
            class: 'wx-peer-dot',
            style: `background:${PEER_COLORS[peer.color % PEER_COLORS.length]}`,
          }),
          h('span', { class: 'wx-grow wx-ellipsis' }, `${peer.name} [${peer.authorId}]`),
          peer.activeFile
            ? h('span', { class: 'wx-dim wx-mono' }, peer.activeFile.split('/').pop() ?? peer.activeFile)
            : null
        )
      )
    }
    body.append(list)
  }
  const filesEl = renderLiveFilesList(liveState.files, liveState.activeFile, liveState.peers)
  if (filesEl) body.append(filesEl)
  return body
}

function render(): void {
  const rootScrollTop = root.scrollTop
  const scrollTops = Array.from(root.querySelectorAll('.wx-scroll')).map((el) => el.scrollTop)
  root.textContent = ''

  const collabBadge =
    liveState.mode === 'hosting'
      ? `Live · ${liveState.peers.length}`
      : liveState.mode === 'guest'
        ? 'Joined'
        : null

  const collabSection = h(
    'section',
    { class: 'wx-pane' },
    paneHeader(
      'Collaborate',
      ui.collaborateOpen,
      () => {
        ui.collaborateOpen = !ui.collaborateOpen
        persist()
        render()
      },
      collabBadge ? h('span', { class: 'wx-accent wx-header-extra' }, collabBadge) : null
    ),
    ui.collaborateOpen ? renderCollaborate() : null
  )

  if (!fileName) {
    if (liveState.mode === 'guest') {
      root.append(
        collabSection,
        h(
          'div',
          { class: 'wx-empty' },
          h('p', {}, 'Focus the WriTeX Live tab to view Review comments and Layout for this session.')
        )
      )
    } else {
      root.append(
        collabSection,
        h(
          'div',
          { class: 'wx-empty' },
          h(
            'p',
            {},
            sourceEditorOpen
              ? 'This .tex file is open as plain text.'
              : 'Open a .tex file in the WriTeX visual editor to see its commands and layout here.'
          ),
          sourceEditorOpen
            ? h('button', { class: 'wx-primary', onClick: () => send({ type: 'openVisualEditor' }) }, 'Open in Visual Editor')
            : null
        )
      )
    }
    root.scrollTop = rootScrollTop
    return
  }

  const layoutCount = report?.scan.items.length ?? 0
  const editInfo = renderEdit()
  const reviewCount = report?.review.length ?? 0
  const isSuggestLocked = liveState.mode === 'guest' && liveState.role === 'suggest'

  const reviewSection = h(
    'section',
    { class: 'wx-pane' },
    paneHeader(
      'Review',
      ui.reviewOpen,
      () => {
        ui.reviewOpen = !ui.reviewOpen
        persist()
        render()
      },
      report?.suggesting
        ? h('span', { class: 'wx-accent wx-header-extra' }, 'Suggesting')
        : reviewCount
          ? h('span', { class: 'wx-dim wx-header-extra' }, `${reviewCount}`)
          : null
    ),
    ui.reviewOpen ? h('div', { class: 'wx-scroll wx-scroll-review' }, renderReview()) : null
  )

  const layoutSection = h(
    'section',
    { class: `wx-pane${ui.layoutOpen ? ' wx-pane-grow' : ''}` },
    paneHeader(
      'Layout',
      ui.layoutOpen,
      () => {
        ui.layoutOpen = !ui.layoutOpen
        persist()
        render()
      },
      h('span', { class: 'wx-dim wx-header-extra' }, `${layoutCount} command${layoutCount === 1 ? '' : 's'}`)
    ),
    ui.layoutOpen ? h('div', { class: 'wx-scroll' }, renderLayout()) : null
  )

  if (isGuestEditor) {
    root.append(collabSection, reviewSection, layoutSection)
    if (!isSuggestLocked) {
      root.append(
        h(
          'section',
          { class: 'wx-pane wx-pane-edit' },
          paneHeader(
            editInfo.title ? `Edit · ${editInfo.title}` : 'Edit',
            ui.editOpen,
            () => {
              ui.editOpen = !ui.editOpen
              persist()
              render()
            },
            editInfo.detail ? h('span', { class: 'wx-accent wx-mono wx-header-extra' }, editInfo.detail) : null
          ),
          ui.editOpen ? h('div', { class: 'wx-scroll' }, editInfo.body) : null
        )
      )
    }
  } else {
    root.append(
      collabSection,
      h(
        'section',
        { class: 'wx-pane' },
        paneHeader(
          'Project',
          ui.projectOpen,
          () => {
            ui.projectOpen = !ui.projectOpen
            persist()
            render()
          },
          project ? h('span', { class: 'wx-dim wx-header-extra wx-ellipsis' }, project.rootLabel) : null
        ),
        ui.projectOpen ? h('div', { class: 'wx-scroll wx-scroll-project' }, renderProject()) : null
      ),
      h(
        'section',
        { class: 'wx-pane' },
        paneHeader('Commands', ui.commandsOpen, () => {
          ui.commandsOpen = !ui.commandsOpen
          persist()
          render()
        }),
        ui.commandsOpen ? renderCommands() : null
      ),
      reviewSection,
      layoutSection,
      h(
        'section',
        { class: 'wx-pane wx-pane-edit' },
        paneHeader(
          editInfo.title ? `Edit · ${editInfo.title}` : 'Edit',
          ui.editOpen,
          () => {
            ui.editOpen = !ui.editOpen
            persist()
            render()
          },
          editInfo.detail ? h('span', { class: 'wx-accent wx-mono wx-header-extra' }, editInfo.detail) : null
        ),
        ui.editOpen ? h('div', { class: 'wx-scroll' }, editInfo.body) : null
      )
    )
  }

  root.querySelectorAll('.wx-scroll').forEach((el, i) => {
    if (scrollTops[i] !== undefined) el.scrollTop = scrollTops[i]
  })
  root.scrollTop = rootScrollTop
  if (revealSelectedInList) {
    const selected = root.querySelector('.wx-layout .wx-item.selected') as HTMLElement | null
    selected?.scrollIntoView({ block: 'nearest' })
    revealSelectedInList = false
  }
  if (revealEditPane) {
    root.querySelector('.wx-pane-edit')?.scrollIntoView({ block: 'nearest' })
    revealEditPane = false
  }
}

window.addEventListener('message', (event: MessageEvent<HostToSidebarMessage>) => {
  const message = event.data
  if (!message || typeof message.type !== 'string') return

  switch (message.type) {
    case 'state':
      if ((message.editor?.fileName ?? null) !== fileName) selection = null
      fileName = message.editor?.fileName ?? null
      isGuestEditor = Boolean(message.editor?.isGuest)
      sourceEditorOpen = message.sourceEditorOpen
      markers = message.markers
      grammar = message.grammar
      report = message.editor?.report
      if (!message.editor) project = null
      break
    case 'report':
      report = message.report
      pendingEdit = false
      if (selection?.kind === 'item' && !selectedItem()) selection = null
      break
    case 'cursor':
      if (report) {
        report = { ...report, cursor: message.offset }
        const item = itemAtOffset(report.scan.items, message.offset)
        if (item) {
          selection = selectionKey(item, report.scan)
          revealSelectedInList = true
        }
      }
      break
    case 'markers':
      markers = message.markers
      break
    case 'grammar':
      grammar = message.grammar
      break
    case 'project':
      project = message.project
      break
    case 'zotero':
      zotero = message.status
      zoteroBusy = Boolean(message.busy)
      break
    case 'liveState':
      liveState = message.state
      break
    case 'gitRefs':
      gitInfo = message.git
      break
  }
  render()
})

render()
send({ type: 'ready' })

// ---------------------------------------------------------------------------
// Project pane (multi-file)

function renderProjectNode(node: SidebarProjectNode, depth: number, out: HTMLElement): void {
  const collapsed = ui.collapsedFiles.includes(node.path)
  const hasKids = node.children.length > 0 || node.sections.length > 0
  const pad = 4 + depth * 14
  out.append(
    h(
      'div',
      { class: `wx-file${node.current ? ' current' : ''}`, style: `padding-left: ${pad}px` },
      hasKids
        ? h(
            'button',
            {
              class: 'wx-twisty',
              'aria-label': collapsed ? `Expand ${node.label}` : `Collapse ${node.label}`,
              'aria-expanded': collapsed ? 'false' : 'true',
              onClick: () => {
                ui.collapsedFiles = collapsed
                  ? ui.collapsedFiles.filter((p) => p !== node.path)
                  : [...ui.collapsedFiles, node.path]
                persist()
                render()
              },
            },
            h('span', { class: `wx-chevron${collapsed ? '' : ' open'}`, 'aria-hidden': 'true' }, '›')
          )
        : h('span', { class: 'wx-twisty-space' }),
      h(
        'button',
        {
          class: 'wx-file-name wx-ellipsis',
          title: node.exists ? `Open ${node.label}` : `${node.label} does not exist`,
          onClick: () => send({ type: 'openProjectFile', path: node.path }),
        },
        node.label
      ),
      depth === 0 ? h('span', { class: 'wx-dim wx-num' }, 'main') : null,
      node.exists
        ? null
        : link('Create', () => send({ type: 'openProjectFile', path: node.path, create: true }), 'wx-warn')
    )
  )
  if (collapsed) return
  for (const sec of node.sections) {
    out.append(
      h(
        'button',
        {
          class: 'wx-outline-row wx-ellipsis',
          style: `padding-left: ${pad + 22 + Math.max(0, sec.level - 1) * 10}px`,
          title: `${sec.title} — line ${sec.line}`,
          onClick: () => send({ type: 'openProjectFile', path: node.path, from: sec.from }),
        },
        sec.title
      )
    )
  }
  for (const child of node.children) renderProjectNode(child, depth + 1, out)
}

function renderProject(): HTMLElement {
  const body = h('div', { class: 'wx-pane-body' })
  if (!project) {
    body.append(h('p', { class: 'wx-note wx-pad' }, 'Reading project…'))
    return body
  }
  const tree = h('div', { class: 'wx-tree', role: 'tree' })
  renderProjectNode(project.tree, 0, tree)
  body.append(tree)
  if (!project.isMultiFile) {
    body.append(
      h(
        'p',
        { class: 'wx-note' },
        isTypstDoc()
          ? 'Single file. Split chapters out with #include "…" and they appear here.'
          : 'Single file. Split chapters out with \\input{…} and they appear here.'
      )
    )
  }
  if (project.bibFiles.length) {
    body.append(h('div', { class: 'wx-row wx-subhead' }, h('span', { class: 'wx-grow' }, 'Bibliography')))
    for (const bib of project.bibFiles) {
      body.append(
        h(
          'div',
          { class: 'wx-row wx-row-indent' },
          link(bib.label, () => send({ type: 'openBibFile', path: bib.path }), 'wx-mono wx-ellipsis'),
          bib.exists ? null : h('span', { class: 'wx-warn wx-num' }, 'missing')
        )
      )
    }
  }
  return body
}

// ---------------------------------------------------------------------------
// Citations (Zotero via Better BibTeX), shown in the Commands pane

function renderCitations(): HTMLElement[] {
  const rows: HTMLElement[] = []
  const status =
    zotero === 'ready' ? 'Zotero connected' : zotero === 'offline' ? 'Zotero not running' : 'Checking Zotero…'
  rows.push(
    h(
      'div',
      { class: 'wx-row' },
      h('span', { class: 'wx-icon-cell', 'aria-hidden': 'true' }, '“”'),
      h('span', { class: 'wx-grow' }, 'Citations'),
      h('span', { class: `wx-dot wx-dot-${zotero}`, title: status, role: 'img', 'aria-label': status }),
      h(
        'button',
        {
          class: 'wx-btn-text',
          disabled: zoteroBusy,
          title: 'Pick references in Zotero and insert \\cite{…} (Cmd/Ctrl+Alt+C)',
          onClick: () => send({ type: 'insertCitation' }),
        },
        zoteroBusy ? 'Waiting for Zotero…' : 'Insert from Zotero'
      )
    )
  )
  if (zotero === 'offline') {
    rows.push(
      h(
        'p',
        { class: 'wx-note wx-row-indent' },
        'Start Zotero with the Better BibTeX add-on. ',
        link('Retry', () => send({ type: 'checkZotero' }))
      )
    )
  }
  if (project) {
    const missing = project.citations.unresolved
    rows.push(
      h(
        'button',
        {
          class: 'wx-row wx-row-btn wx-row-indent',
          disabled: missing.length === 0,
          'aria-expanded': showMissing ? 'true' : 'false',
          onClick: () => {
            showMissing = !showMissing
            render()
          },
        },
        h('span', { class: 'wx-grow' }, `${project.citations.cited} cited`),
        missing.length
          ? h('span', { class: 'wx-warn wx-num' }, `${missing.length} not in bibliography`)
          : h('span', { class: 'wx-dim wx-num' }, 'all found')
      )
    )
    if (showMissing && missing.length) {
      for (const m of missing) {
        rows.push(
          h(
            'button',
            {
              class: 'wx-item',
              style: 'padding-left: 34px',
              title: `${m.key} — ${m.fileLabel}:${m.line}`,
              onClick: () => send({ type: 'openProjectFile', path: m.file, from: m.from }),
            },
            h('span', { class: 'wx-grow wx-mono wx-ellipsis' }, m.key),
            h('span', { class: 'wx-dim wx-num' }, `${m.fileLabel}:${m.line}`)
          )
        )
      }
      rows.push(
        h(
          'div',
          { class: 'wx-actions', style: 'padding: 4px 0 4px 34px' },
          h(
            'button',
            {
              class: 'wx-primary',
              disabled: zoteroBusy,
              onClick: () => send({ type: 'fetchCitations', keys: missing.map((m) => m.key) }),
            },
            'Fetch missing from Zotero'
          )
        )
      )
    }
  }
  return rows
}

// ---------------------------------------------------------------------------
// Review pane (changes package)

const REVIEW_GLYPH: Record<ReviewMark['kind'], string> = {
  added: '+',
  deleted: '−',
  replaced: '⇄',
  comment: '✎',
  highlight: '✎',
}

function reviewSnippet(mark: ReviewMark): string {
  const clip = (t: string) => {
    const one = t.replace(/\s+/g, ' ').trim()
    return one.length > 70 ? `${one.slice(0, 67)}…` : one
  }
  switch (mark.kind) {
    case 'replaced':
      return `${clip(mark.old?.text ?? '')} → ${clip(mark.body.text)}`
    case 'comment':
      return clip(mark.comment ?? '')
    case 'highlight':
      return `“${clip(mark.body.text)}” ${mark.comment ? `— ${clip(mark.comment)}` : ''}`
    default:
      return clip(mark.body.text)
  }
}

function renderReview(): HTMLElement {
  const body = h('div', { class: 'wx-pane-body' })
  if (!report) return body
  const marks = report.review
  const suggestions = marks.filter((m) => m.kind === 'added' || m.kind === 'deleted' || m.kind === 'replaced')
  const notes = marks.filter((m) => m.kind === 'comment' || m.kind === 'highlight')
  const suggestLocked = liveState.mode === 'guest' && liveState.role === 'suggest'

  body.append(
    h(
      'div',
      { class: 'wx-row' },
      h('span', { class: 'wx-grow' }, 'Suggest edits (track changes)'),
      suggestLocked
        ? h('span', { class: 'wx-dim' }, 'Locked by host')
        : toggle(report.suggesting, 'Suggest edits', (next) => send({ type: 'setSuggesting', on: next }))
    )
  )
  if (marks.length === 0) {
    body.append(
      h(
        'p',
        { class: 'wx-note' },
        'No suggestions or comments. Turn on Suggest edits, or select text and choose Comment.'
      )
    )
  } else {
    body.append(
      h(
        'div',
        { class: 'wx-row' },
        h('span', { class: 'wx-grow wx-dim' }, `${suggestions.length} suggestion${suggestions.length === 1 ? '' : 's'} · ${notes.length} comment${notes.length === 1 ? '' : 's'}`),
        !suggestLocked && suggestions.length ? link('Accept all', () => edit(resolveAll(suggestions, true))) : null,
        !suggestLocked && suggestions.length ? link('Reject all', () => edit(resolveAll(suggestions, false))) : null
      )
    )

    const list = h('div', { class: 'wx-list' })
    for (const mark of marks) {
      const isNote = mark.kind === 'comment' || mark.kind === 'highlight'
      list.append(
        h(
          'div',
          { class: `wx-review wx-rv-${mark.kind}`, role: 'listitem' },
          h(
            'button',
            {
              class: 'wx-review-main',
              title: `${mark.kind} by ${mark.author ?? 'unknown'} — line ${mark.line}`,
              onClick: () => send({ type: 'reveal', from: mark.from }),
            },
            h('span', { class: 'wx-review-glyph', 'aria-hidden': 'true' }, REVIEW_GLYPH[mark.kind]),
            h('span', { class: 'wx-author' }, mark.author ?? '?'),
            h('span', { class: 'wx-grow wx-review-text' }, reviewSnippet(mark)),
            h('span', { class: 'wx-dim wx-num' }, `L${mark.line}`)
          ),
          suggestLocked
            ? null
            : isNote
              ? h('button', { class: 'wx-icon-btn', title: 'Resolve (remove the comment)', 'aria-label': 'Resolve comment', onClick: () => edit([acceptMark(mark)]) }, '✓')
              : h('button', { class: 'wx-icon-btn wx-ok', title: 'Accept', 'aria-label': 'Accept change', onClick: () => edit([acceptMark(mark)]) }, '✓'),
          suggestLocked || isNote
            ? null
            : h('button', { class: 'wx-icon-btn wx-no', title: 'Reject', 'aria-label': 'Reject change', onClick: () => edit([rejectMark(mark)]) }, '✕')
        )
      )
    }
    body.append(list)
  }

  // Git-Native Visual Review (read-only inline diff overlay, zero source markup)
  if (!isGuestEditor && gitInfo.inRepo) {
    const activeRef = report.gitDiff?.ref ?? gitInfo.activeRef ?? ''
    body.append(
      h(
        'div',
        { class: 'wx-row wx-subhead', style: 'margin-top: 8px;' },
        h('span', { class: 'wx-grow' }, 'Git visual diff'),
        h(
          'select',
          {
            class: 'wx-select',
            'aria-label': 'Compare with Git ref',
            onChange: (e: Event) => {
              const val = (e.target as HTMLSelectElement).value
              send({ type: 'setGitDiffRef', ref: val || null })
            },
          },
          h('option', { value: '', selected: activeRef === '' }, 'Off'),
          ...gitInfo.refs.map((r) =>
            h('option', { value: r.ref, selected: r.ref === activeRef }, r.label)
          )
        )
      )
    )

    if (report.gitDiff) {
      const hunks = report.gitDiff.hunks
      if (hunks.length === 0) {
        body.append(h('p', { class: 'wx-note' }, `No changes compared to ${report.gitDiff.ref}.`))
      } else {
        body.append(
          h(
            'div',
            { class: 'wx-row' },
            h(
              'span',
              { class: 'wx-grow wx-dim' },
              `${hunks.length} change${hunks.length === 1 ? '' : 's'} vs ${report.gitDiff.ref}`
            )
          )
        )
        const hunkList = h('div', { class: 'wx-list' })
        for (const hunk of hunks) {
          const snippet = formatGitHunkSnippet(hunk)
          hunkList.append(
            h(
              'div',
              { class: 'wx-review wx-rv-replaced', role: 'listitem' },
              h(
                'button',
                {
                  class: 'wx-review-main',
                  title: `Line ${hunk.line} — click to jump`,
                  onClick: () => send({ type: 'reveal', from: hunk.curFrom }),
                },
                h('span', { class: 'wx-review-glyph', 'aria-hidden': 'true' }, '±'),
                h('span', { class: 'wx-grow wx-review-text' }, snippet),
                h('span', { class: 'wx-dim wx-num' }, `L${hunk.line}`)
              ),
              h(
                'button',
                {
                  class: 'wx-icon-btn wx-no',
                  title: `Revert change back to ${report.gitDiff.ref}`,
                  'aria-label': 'Revert change',
                  onClick: () => edit([revertHunkChange(hunk)]),
                },
                '↺'
              )
            )
          )
        }
        body.append(hunkList)
      }
    }
  }

  return body
}

function formatGitHunkSnippet(hunk: GitDiffHunk): string {
  const clip = (s: string) => {
    const clean = s.replace(/\s+/g, ' ').trim()
    return clean.length > 26 ? `${clean.slice(0, 25)}…` : clean
  }
  if (hunk.deletedText.trim() && hunk.insertedText.trim()) {
    return `${clip(hunk.deletedText)} → ${clip(hunk.insertedText)}`
  }
  if (hunk.insertedText.trim()) return `+ ${clip(hunk.insertedText)}`
  return `− ${clip(hunk.deletedText)}`
}
