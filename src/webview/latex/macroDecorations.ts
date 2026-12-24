import type { SyntaxNode } from '@lezer/common'
import { Decoration } from '@codemirror/view'
import { type StyleRulePack, inferHeuristicCommandRule } from '../../shared/styleRules'
import {
  formatCitationAuthorYear,
  formatCitationTooltip,
  getCitationByKey,
  getLabelByKey,
} from './autocomplete'
import type { CustomTextMacro, MacroArgRole } from './macroExtractor'
import { readCommandArgs } from './parser'
import type { DecorationContext } from './reviewDecorations'
import { InlineTextWidget } from './widgets/dividerWidget'

function roleToClass(role: MacroArgRole, hasRule: boolean): string | null {
  switch (role) {
    case 'heading1':
      return hasRule ? 'wx-h1 wx-h1-rule' : 'wx-h1'
    case 'heading2':
      return 'wx-h2'
    case 'heading3':
      return 'wx-h3'
    case 'bold':
      return 'wx-bold'
    case 'italic':
      return 'wx-italic'
    case 'meta':
      return 'wx-macro-meta'
    default:
      return null
  }
}

/**
 * Decorates a citation (`\cite`, `\citep`, `\citet`, `\citeasnoun`, etc.) with
 * formatted author-year display and full BibTeX hover tooltip when resolved.
 */
export function decorateCitationOrRef(
  kind: 'cite' | 'ref' | 'label',
  args: ReturnType<typeof readCommandArgs>,
  ctx: DecorationContext
): void {
  if (!args) return
  const { docText, selection, ranges, addHide, selectionIntersects } = ctx
  const arg = args.requiredArgs[0]
  if (arg.contentFrom >= arg.contentTo) return

  const rawValue = docText.slice(arg.contentFrom, arg.contentTo).trim()
  const cursorOutside = !selectionIntersects(selection, args.from, args.to)

  if (kind === 'cite') {
    const keys = rawValue
      .split(',')
      .map((k) => k.trim())
      .filter(Boolean)
    const entries = keys.map((k) => getCitationByKey(k))
    const allResolved = keys.length > 0 && entries.every((e) => e !== undefined)

    if (cursorOutside && allResolved && !docText.slice(args.from, args.to).includes('\n')) {
      const display = entries.map((e) => formatCitationAuthorYear(e!)).join('; ')
      const tooltip = entries.map((e) => formatCitationTooltip(e!)).join('\n')
      ranges.push(
        Decoration.replace({
          widget: new InlineTextWidget(display, 'wx-badge-cite', arg.contentFrom, tooltip),
        }).range(args.from, args.to)
      )
      return
    }

    const tooltip = entries
      .filter((e): e is NonNullable<typeof e> => e !== undefined)
      .map(formatCitationTooltip)
      .join('\n')
    ranges.push(
      Decoration.mark({
        class: 'wx-badge-cite',
        attributes: tooltip ? { title: tooltip } : undefined,
      }).range(arg.contentFrom, arg.contentTo)
    )
    if (cursorOutside) {
      addHide(args.from, arg.contentFrom)
      addHide(arg.contentTo, args.to)
    }
    return
  }

  if (kind === 'ref') {
    const label = getLabelByKey(rawValue)
    const tooltip = label
      ? label.context
        ? `${label.context} (${label.file}:${label.line})`
        : `${label.file}:${label.line}`
      : undefined
    ranges.push(
      Decoration.mark({
        class: 'wx-badge-ref',
        attributes: tooltip ? { title: tooltip } : undefined,
      }).range(arg.contentFrom, arg.contentTo)
    )
    if (cursorOutside) {
      addHide(args.from, arg.contentFrom)
      addHide(arg.contentTo, args.to)
    }
    return
  }

  ranges.push(Decoration.mark({ class: 'wx-badge-label' }).range(arg.contentFrom, arg.contentTo))
  if (cursorOutside) {
    addHide(args.from, arg.contentFrom)
    addHide(arg.contentTo, args.to)
  }
}

/**
 * Decorates custom preamble text macros (`\sectiontitle`, `\entry`, etc.).
 */
export function decorateCustomTextMacro(
  customMacro: CustomTextMacro,
  node: SyntaxNode,
  ctx: DecorationContext,
  optionalArgs = 0
): void {
  const { docText, selection, ranges, addHide, selectionIntersects } = ctx
  const args = readCommandArgs(node, docText, customMacro.argCount, optionalArgs)
  if (!args) return

  for (let i = 0; i < args.requiredArgs.length; i++) {
    const arg = args.requiredArgs[i]
    const cls = roleToClass(customMacro.argRoles[i], customMacro.hasRule)
    if (cls && arg.contentFrom < arg.contentTo) {
      ranges.push(Decoration.mark({ class: cls }).range(arg.contentFrom, arg.contentTo))
    }
  }

  const firstArg = args.requiredArgs[0]
  if (!selectionIntersects(selection, args.from, firstArg.contentFrom)) {
    addHide(args.from, firstArg.contentFrom)
  }

  for (let i = 0; i < args.requiredArgs.length - 1; i++) {
    const curArg = args.requiredArgs[i]
    const nextArg = args.requiredArgs[i + 1]
    const gapFrom = curArg.contentTo
    const gapTo = nextArg.contentFrom
    if (selectionIntersects(selection, gapFrom, gapTo)) continue
    if (docText.slice(gapFrom, gapTo).includes('\n')) continue

    const curHasText = docText.slice(curArg.contentFrom, curArg.contentTo).trim().length > 0
    const nextHasText =
      docText.slice(nextArg.contentFrom, nextArg.contentTo).trim().length > 0 &&
      !docText.slice(nextArg.contentFrom, nextArg.contentTo).trim().startsWith('\\begin{')

    if (curHasText && nextHasText) {
      ranges.push(
        Decoration.replace({
          widget: new InlineTextWidget(' · ', 'wx-macro-sep', gapFrom),
        }).range(gapFrom, gapTo)
      )
    } else {
      addHide(gapFrom, gapTo)
    }
  }

  const lastArg = args.requiredArgs[args.requiredArgs.length - 1]
  if (!selectionIntersects(selection, lastArg.contentTo, args.to)) {
    addHide(lastArg.contentTo, args.to)
  }
}

const ROLE_CLASS_MAP: Record<string, string> = {
  heading1: 'wx-h1',
  heading2: 'wx-h2',
  heading3: 'wx-h3',
  heading4: 'wx-h4',
  bold: 'wx-bold',
  italic: 'wx-italic',
  code: 'wx-code',
  underline: 'wx-underline',
}

/**
 * Decorates a command matched by a dynamic `StyleRulePack` or Layer 1 universal heuristics.
 */
export function decorateStyleRuleCommand(
  cmd: string,
  node: SyntaxNode,
  from: number,
  to: number,
  ctx: DecorationContext,
  styleRules: StyleRulePack
): void {
  const rule = styleRules.commands[cmd] ?? inferHeuristicCommandRule(cmd)
  if (!rule) return

  const { docText, selection, ranges, addHide, selectionIntersects } = ctx

  if (rule.role === 'hide') {
    if (rule.requiredArgs === 0) {
      if (!selectionIntersects(selection, from, to)) addHide(from, to)
    } else {
      const args = readCommandArgs(node, docText, rule.requiredArgs, rule.optionalArgs ?? 1)
      if (args && !selectionIntersects(selection, args.from, args.to)) {
        addHide(args.from, args.to)
      }
    }
    return
  }

  if (rule.role === 'structured') {
    const macro: CustomTextMacro = {
      name: cmd,
      argCount: Math.max(1, rule.requiredArgs),
      isHeading: false,
      hasRule: rule.hasRule ?? false,
      argRoles: rule.argRoles ?? [],
    }
    decorateCustomTextMacro(macro, node, ctx, rule.optionalArgs ?? 1)
    return
  }

  const args = readCommandArgs(node, docText, Math.max(1, rule.requiredArgs), rule.optionalArgs ?? 1)
  if (!args) return

  if (rule.role === 'cite' || rule.role === 'ref' || rule.role === 'label') {
    decorateCitationOrRef(rule.role, args, ctx)
    return
  }

  const targetArg = args.requiredArgs[0]
  const cls =
    rule.role === 'heading1' ? roleToClass('heading1', rule.hasRule ?? false) : ROLE_CLASS_MAP[rule.role]
  if (cls && targetArg.contentFrom < targetArg.contentTo) {
    ranges.push(Decoration.mark({ class: cls }).range(targetArg.contentFrom, targetArg.contentTo))
  }
  if (cls && !selectionIntersects(selection, args.from, args.to)) {
    addHide(args.from, targetArg.contentFrom)
    addHide(targetArg.contentTo, args.to)
  }
}
