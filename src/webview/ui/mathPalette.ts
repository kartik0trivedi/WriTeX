import { syntaxTree } from '@codemirror/language'
import type { EditorView } from '@codemirror/view'
import katex from 'katex'

interface MathTemplate {
  title: string
  previewTex: string
  before: string
  after: string
  block?: boolean
}

const MATH_TEMPLATES: MathTemplate[] = [
  {
    title: 'Display Equation',
    previewTex: 'E = mc^2',
    before: '\\begin{equation}\n  ',
    after: '\n\\end{equation}\n',
    block: true,
  },
  {
    title: 'Aligned Equations',
    previewTex: '\\begin{aligned}a &= b\\\\ c &= d\\end{aligned}',
    before: '\\begin{align*}\n  ',
    after: ' &=  \\\\\n  & =\n\\end{align*}\n',
    block: true,
  },
  {
    title: 'Fraction (\\frac)',
    previewTex: '\\frac{a}{b}',
    before: '\\frac{',
    after: '}{}',
  },
  {
    title: 'Square Root (\\sqrt)',
    previewTex: '\\sqrt{x}',
    before: '\\sqrt{',
    after: '}',
  },
  {
    title: 'Power / Superscript',
    previewTex: 'x^{n}',
    before: '^{',
    after: '}',
  },
  {
    title: 'Subscript',
    previewTex: 'x_{i}',
    before: '_{',
    after: '}',
  },
  {
    title: 'Summation (\\sum)',
    previewTex: '\\sum_{i=1}^{n}',
    before: '\\sum_{i=1}^{n} ',
    after: '',
  },
  {
    title: 'Integral (\\int)',
    previewTex: '\\int_{a}^{b}',
    before: '\\int_{a}^{b} ',
    after: ' \\, dx',
  },
  {
    title: 'Limit (\\lim)',
    previewTex: '\\lim_{x\\to\\infty}',
    before: '\\lim_{x \\to \\infty} ',
    after: '',
  },
  {
    title: '2×2 Matrix',
    previewTex: '\\begin{pmatrix}a & b\\\\ c & d\\end{pmatrix}',
    before: '\\begin{pmatrix} ',
    after: ' & b \\\\ c & d \\end{pmatrix}',
  },
]

const MATH_SYMBOLS: Array<{ tex: string; label: string }> = [
  { tex: '\\alpha', label: 'α' },
  { tex: '\\beta', label: 'β' },
  { tex: '\\gamma', label: 'γ' },
  { tex: '\\delta', label: 'δ' },
  { tex: '\\epsilon', label: 'ε' },
  { tex: '\\theta', label: 'θ' },
  { tex: '\\lambda', label: 'λ' },
  { tex: '\\mu', label: 'μ' },
  { tex: '\\pi', label: 'π' },
  { tex: '\\sigma', label: 'σ' },
  { tex: '\\phi', label: 'φ' },
  { tex: '\\omega', label: 'ω' },
  { tex: '\\Delta', label: 'Δ' },
  { tex: '\\Sigma', label: 'Σ' },
  { tex: '\\Omega', label: 'Ω' },
  { tex: '\\infty', label: '∞' },
  { tex: '\\leq', label: '≤' },
  { tex: '\\geq', label: '≥' },
  { tex: '\\neq', label: '≠' },
  { tex: '\\approx', label: '≈' },
  { tex: '\\in', label: '∈' },
  { tex: '\\to', label: '→' },
  { tex: '\\times', label: '×' },
  { tex: '\\pm', label: '±' },
  { tex: '\\partial', label: '∂' },
  { tex: '\\nabla', label: '∇' },
]

const MATH_NODE_NAMES = new Set([
  'InlineMathDollar',
  'InlineMathParen',
  'DisplayMathDollar',
  'DisplayMathBracket',
])

function isCursorInsideMath(view: EditorView): boolean {
  const pos = view.state.selection.main.head
  let node: ReturnType<ReturnType<typeof syntaxTree>['resolveInner']> | null =
    syntaxTree(view.state).resolveInner(pos, -1)
  while (node) {
    if (MATH_NODE_NAMES.has(node.name)) return true
    node = node.parent
  }

  // Also check if cursor is inside a math environment (\begin{equation}...\end{equation})
  const before = view.state.sliceDoc(Math.max(0, pos - 2000), pos)
  const lastBegin = before.lastIndexOf('\\begin{')
  const lastEnd = before.lastIndexOf('\\end{')
  if (lastBegin > lastEnd) {
    const m = /^\\begin\{(equation|align|gather|multline)\*?\}/.exec(before.slice(lastBegin))
    if (m) return true
  }
  return false
}

function insertMathTemplate(view: EditorView, tpl: MathTemplate): void {
  const { from, to } = view.state.selection.main
  const selected = view.state.sliceDoc(from, to)

  if (tpl.block) {
    const needsNl = from > 0 && view.state.sliceDoc(from - 1, from) !== '\n'
    const prefix = (needsNl ? '\n' : '') + tpl.before
    const insert = `${prefix}${selected}${tpl.after}`
    view.dispatch({
      changes: { from, to, insert },
      selection: {
        anchor: from + prefix.length,
        head: from + prefix.length + selected.length,
      },
      scrollIntoView: true,
    })
    view.focus()
    return
  }

  const inMath = isCursorInsideMath(view)
  const wrapOpen = inMath ? '' : '$'
  const wrapClose = inMath ? '' : '$'
  const prefix = `${wrapOpen}${tpl.before}`
  const suffix = `${tpl.after}${wrapClose}`
  const insert = `${prefix}${selected}${suffix}`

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

export function createMathPaletteDropdown(
  view: EditorView,
  iconSvg: string,
  closeAll: (except?: HTMLElement) => void
): HTMLElement {
  const wrap = document.createElement('div')
  wrap.className = 'wx-dropdown'

  const menu = document.createElement('div')
  menu.className = 'wx-dropdown-menu wx-popover wx-math-popover'

  const tplHeading = document.createElement('div')
  tplHeading.className = 'wx-popover-title'
  tplHeading.textContent = 'Math Templates'

  const tplGrid = document.createElement('div')
  tplGrid.className = 'wx-math-tpl-grid'

  for (const tpl of MATH_TEMPLATES) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'wx-math-tpl-btn'
    btn.title = tpl.title
    btn.innerHTML = katex.renderToString(tpl.previewTex, {
      throwOnError: false,
      strict: 'ignore',
    })
    btn.addEventListener('mousedown', (event) => {
      event.preventDefault()
      menu.classList.remove('wx-dropdown-open')
      insertMathTemplate(view, tpl)
    })
    tplGrid.appendChild(btn)
  }

  const symHeading = document.createElement('div')
  symHeading.className = 'wx-popover-title'
  symHeading.textContent = 'Symbols & Greek'

  const symGrid = document.createElement('div')
  symGrid.className = 'wx-math-sym-grid'

  for (const sym of MATH_SYMBOLS) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'wx-math-sym-btn'
    btn.textContent = sym.label
    btn.title = sym.tex
    btn.addEventListener('mousedown', (event) => {
      event.preventDefault()
      menu.classList.remove('wx-dropdown-open')
      insertMathTemplate(view, {
        title: sym.tex,
        previewTex: sym.tex,
        before: `${sym.tex} `,
        after: '',
      })
    })
    symGrid.appendChild(btn)
  }

  menu.append(tplHeading, tplGrid, symHeading, symGrid)

  const trigger = document.createElement('button')
  trigger.type = 'button'
  trigger.className = 'wx-tb-btn wx-topbar-btn'
  trigger.title = 'Math Palette (Equations, Fractions, Symbols)'
  trigger.setAttribute('aria-label', 'Math Palette')
  trigger.innerHTML = `<span class="wx-icon">${iconSvg}</span>`
  trigger.addEventListener('mousedown', (event) => {
    event.preventDefault()
    const opening = !menu.classList.contains('wx-dropdown-open')
    closeAll(menu)
    menu.classList.toggle('wx-dropdown-open', opening)
  })

  wrap.append(trigger, menu)
  return wrap
}
