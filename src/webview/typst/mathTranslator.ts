/**
 * Lightweight, pure-TypeScript translator from everyday Typst math syntax
 * (`$a/b + sum_(i=1)^n alpha_i$`) into KaTeX-compatible LaTeX so Typst equations
 * render offline with the exact same typography as LaTeX in WriTeX.
 */

const SYMBOL_MAP: Record<string, string> = {
  // Lowercase Greek
  alpha: '\\alpha',
  beta: '\\beta',
  gamma: '\\gamma',
  delta: '\\delta',
  epsilon: '\\epsilon',
  zeta: '\\zeta',
  eta: '\\eta',
  theta: '\\theta',
  iota: '\\iota',
  kappa: '\\kappa',
  lambda: '\\lambda',
  mu: '\\mu',
  nu: '\\nu',
  xi: '\\xi',
  pi: '\\pi',
  rho: '\\rho',
  sigma: '\\sigma',
  tau: '\\tau',
  upsilon: '\\upsilon',
  phi: '\\phi',
  chi: '\\chi',
  psi: '\\psi',
  omega: '\\omega',
  // Uppercase Greek
  Gamma: '\\Gamma',
  Delta: '\\Delta',
  Theta: '\\Theta',
  Lambda: '\\Lambda',
  Xi: '\\Xi',
  Pi: '\\Pi',
  Sigma: '\\Sigma',
  Upsilon: '\\Upsilon',
  Phi: '\\Phi',
  Psi: '\\Psi',
  Omega: '\\Omega',
  // Common operators & symbols
  infinity: '\\infty',
  oo: '\\infty',
  sum: '\\sum',
  prod: '\\prod',
  integral: '\\int',
  lim: '\\lim',
  sin: '\\sin',
  cos: '\\cos',
  tan: '\\tan',
  log: '\\log',
  ln: '\\ln',
  exp: '\\exp',
  max: '\\max',
  min: '\\min',
  arg: '\\arg',
  det: '\\det',
  dim: '\\dim',
  inf: '\\inf',
  sup: '\\sup',
  times: '\\times',
  dot: '\\cdot',
  pm: '\\pm',
  mp: '\\mp',
  approx: '\\approx',
  equiv: '\\equiv',
  prop: '\\propto',
  in: '\\in',
  notin: '\\notin',
  subset: '\\subset',
  supset: '\\supset',
  union: '\\cup',
  sect: '\\cap',
  emptyset: '\\emptyset',
  forall: '\\forall',
  exists: '\\exists',
  partial: '\\partial',
  diff: '\\partial',
  nabla: '\\nabla',
  dots: '\\dots',
  cdots: '\\cdots',
  ldots: '\\ldots',
  quad: '\\quad',
  wide: '\\qquad',
}

/** Replaces balanced function calls like `sqrt(x + 1)` with `\sqrt{x + 1}`. */
function replaceUnaryFn(src: string, fnName: string, texCmd: string): string {
  const re = new RegExp(`\\b${fnName}\\(`, 'g')
  let out = ''
  let last = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(src)) !== null) {
    out += src.slice(last, m.index)
    let depth = 1
    let i = m.index + m[0].length
    const argStart = i
    while (i < src.length && depth > 0) {
      if (src[i] === '(') depth += 1
      else if (src[i] === ')') depth -= 1
      i += 1
    }
    const inner = src.slice(argStart, Math.max(argStart, i - 1))
    out += `${texCmd}{${inner}}`
    last = i
    re.lastIndex = i
  }
  return out + src.slice(last)
}

/** Converts parenthesized sub/superscripts `_(i=1)` / `^(n+1)` into `_{i=1}` / `^{n+1}`. */
function replaceParenScripts(src: string): string {
  let out = ''
  let i = 0
  while (i < src.length) {
    if ((src[i] === '_' || src[i] === '^') && src[i + 1] === '(') {
      const op = src[i]
      let depth = 1
      let j = i + 2
      const start = j
      while (j < src.length && depth > 0) {
        if (src[j] === '(') depth += 1
        else if (src[j] === ')') depth -= 1
        j += 1
      }
      const inner = src.slice(start, Math.max(start, j - 1))
      out += `${op}{${replaceParenScripts(inner)}}`
      i = j
      continue
    }
    out += src[i]
    i += 1
  }
  return out
}

/** Converts simple `a/b`, `(a+b)^2/n`, or `(a+b)/(c+d)` Typst fractions into `\frac{...}{...}`. */
function replaceSimpleFractions(src: string): string {
  // Handle parenthesized fractions first: (...)/(...)
  let res = src.replace(/\(([^()]+)\)\s*\/\s*\(([^()]+)\)/g, '\\frac{$1}{$2}')
  // Handle parenthesized numerator with optional power over token: (x - mu)^2 / n
  const atom =
    '(?:\\([^()]+\\)|\\\\[A-Za-z]+|[A-Za-z0-9]+)(?:_\\{[^}]+\\}|_[A-Za-z0-9]|\\^\\{[^}]+\\}|\\^[A-Za-z0-9])*'
  res = res.replace(new RegExp(`(${atom})\\s*/\\s*(${atom})`, 'g'), '\\frac{$1}{$2}')
  return res
}

export function typstMathToLatex(raw: string): string {
  let s = raw.trim()
  if (!s) return ''

  // 1. Protect quoted strings `"text"` -> `\text{text}`
  const textPlaceholders: string[] = []
  s = s.replace(/"([^"\n]*)"/g, (_m, inner: string) => {
    const idx = textPlaceholders.length
    textPlaceholders.push(`\\text{${inner}}`)
    return `\u0000TXT${idx}\u0000`
  })

  // 2. Multi-character operators & arrows
  s = s
    .replace(/<=>/g, ' \\Leftrightarrow ')
    .replace(/=>/g, ' \\Rightarrow ')
    .replace(/->/g, ' \\to ')
    .replace(/<-/g, ' \\leftarrow ')
    .replace(/<=/g, ' \\le ')
    .replace(/>=/g, ' \\ge ')
    .replace(/!=/g, ' \\ne ')
    .replace(/==/g, ' \\equiv ')

  // 3. Parenthesized sub/superscripts
  s = replaceParenScripts(s)

  // 4. Common Typst math functions
  s = replaceUnaryFn(s, 'sqrt', '\\sqrt')
  s = replaceUnaryFn(s, 'hat', '\\hat')
  s = replaceUnaryFn(s, 'bar', '\\bar')
  s = replaceUnaryFn(s, 'tilde', '\\tilde')
  s = replaceUnaryFn(s, 'overline', '\\overline')
  s = replaceUnaryFn(s, 'underline', '\\underline')
  s = replaceUnaryFn(s, 'bold', '\\mathbf')
  s = replaceUnaryFn(s, 'italic', '\\mathit')
  s = replaceUnaryFn(s, 'bb', '\\mathbb')
  s = replaceUnaryFn(s, 'cal', '\\mathcal')
  s = replaceUnaryFn(s, 'frak', '\\mathfrak')
  s = replaceUnaryFn(s, 'upright', '\\mathrm')

  // 5. Known Typst math identifiers -> LaTeX commands (note: `_` can follow identifiers like `sum_` or `alpha_i`)
  s = s.replace(/(^|[^\\A-Za-z])([A-Za-z]{2,})(?![A-Za-z])/g, (full, lead: string, word: string) => {
    const mapped = SYMBOL_MAP[word]
    return mapped ? `${lead}${mapped}` : full
  })

  // 6. Simple fractions
  s = replaceSimpleFractions(s)

  // 7. Restore `\text{...}` placeholders
  s = s.replace(/\u0000TXT(\d+)\u0000/g, (_m, idx: string) => textPlaceholders[Number(idx)] ?? '')

  return s
}
