import { syntaxTree } from '@codemirror/language'
import type { EditorState } from '@codemirror/state'
import type { GrammarGap } from '../../shared/messages'
import type { StyleRulePack } from '../../shared/styleRules'
import type { CustomTextMacro } from './macroExtractor'
import { isCommandUnderstood } from './markDecorations'

const MATH_NODES = new Set([
  'DisplayMathDollar',
  'DisplayMathBracket',
  'InlineMathDollar',
  'InlineMathParen',
])

/**
 * Lists body commands that the LaTeX → visual grammar does not understand, so the
 * user can add a rule for them (stored in `.writex/*.json`).
 */
export function findGrammarGaps(
  state: EditorState,
  preambleEnd: number,
  styleRules: StyleRulePack,
  textMacros: Map<string, CustomTextMacro>,
  mathSpans: Array<{ from: number; to: number }> = []
): GrammarGap[] {
  const docText = state.doc.toString()
  const gaps = new Map<string, GrammarGap>()
  const inMath = (pos: number) => mathSpans.some((s) => pos >= s.from && pos <= s.to)

  syntaxTree(state).iterate({
    from: preambleEnd,
    enter(ref) {
      if (MATH_NODES.has(ref.name) || ref.name === 'Comment') return false
      if (ref.name !== 'CommandName') return
      if (inMath(ref.from)) return
      const cmd = docText.slice(ref.from, ref.to)
      if (!/^\\[a-zA-Z@]+\*?$/.test(cmd)) return
      if (isCommandUnderstood(cmd, styleRules, textMacros)) return

      const existing = gaps.get(cmd)
      if (existing) {
        existing.count += 1
        return
      }
      // Count the brace groups that immediately follow (a guess at required args)
      let requiredArgs = 0
      let pos = ref.to
      while (pos < docText.length && docText[pos] === '[') {
        const close = docText.indexOf(']', pos)
        if (close === -1) break
        pos = close + 1
      }
      while (requiredArgs < 4 && docText[pos] === '{') {
        let depth = 0
        let j = pos
        for (; j < docText.length; j++) {
          const c = docText[j]
          if (c === '\\') {
            j += 1
            continue
          }
          if (c === '{') depth += 1
          else if (c === '}') {
            depth -= 1
            if (depth === 0) break
          }
        }
        if (depth !== 0) break
        requiredArgs += 1
        pos = j + 1
      }
      gaps.set(cmd, {
        command: cmd,
        count: 1,
        firstFrom: ref.from,
        firstLine: state.doc.lineAt(ref.from).number,
        requiredArgs,
      })
    },
  })

  return Array.from(gaps.values()).sort((a, b) => b.count - a.count || a.firstFrom - b.firstFrom)
}
