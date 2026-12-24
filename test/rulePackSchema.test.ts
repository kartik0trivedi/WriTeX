import { readFileSync } from 'node:fs'
import { EditorState } from '@codemirror/state'
import { type DecorationSet, EditorView } from '@codemirror/view'
import { describe, expect, it } from 'vitest'
import { type StyleRulePack, readRulePack } from '../src/shared/styleRules'
import { getWebviewDialect } from '../src/webview/dialect/registry'
import {
  buildBlockDecorations,
  buildInlineDecorations,
  setStyleRulesEffect,
} from '../src/webview/latex/widgetDecorations'

const schema = JSON.parse(readFileSync('schemas/writex-rules.schema.json', 'utf8'))
const commandRoles: string[] = schema.definitions.commandRule.properties.role.enum
const environmentRoles: string[] = schema.definitions.environmentRule.properties.role.enum
const typstOnly = ['abstract', 'header-box']

/** Everything drawn on the page, as text, so two renderings can be compared. */
function drawn(doc: string, dialect: 'latex' | 'typst', pack: StyleRulePack): string {
  const adapter = getWebviewDialect(dialect)
  const state = EditorState.create({
    doc,
    extensions: [adapter.languageExtension(), adapter.decorationsExtension()],
  }).update({ effects: setStyleRulesEffect.of(pack) }).state
  const sets: DecorationSet[] =
    dialect === 'latex'
      ? [buildInlineDecorations(state, [{ from: 0, to: doc.length }]), buildBlockDecorations(state)]
      : state.facet(EditorView.decorations).filter((d): d is DecorationSet => typeof d !== 'function')
  const out: string[] = []
  for (const set of sets) {
    set.between(0, doc.length, (from, to, value) => {
      out.push(`${from}-${to}:${value.spec.class ?? value.spec.widget?.constructor.name ?? 'hidden'}`)
    })
  }
  return out.join('\n')
}

const pack = (raw: object) => readRulePack(raw, 'test')!

describe('rule pack schema', () => {
  it('lists only command roles that change the page', () => {
    const tex = 'Text before.\n\n\\zzcmd{one}{two} after'
    const typ = 'Text before.\n\n#zzcmd[one] after'
    const texRule = (role: string) =>
      pack({ commands: { '\\zzcmd': { role, requiredArgs: 2, argRoles: ['bold', 'meta'] } } })
    const typRule = (role: string) => pack({ dialect: 'typst', commands: { '#zzcmd': { role } } })
    for (const role of commandRoles) {
      if (!typstOnly.includes(role)) {
        expect(drawn(tex, 'latex', texRule(role)), role).not.toBe(drawn(tex, 'latex', texRule('unknown')))
      }
      if (role !== 'structured') {
        expect(drawn(typ, 'typst', typRule(role)), role).not.toBe(drawn(typ, 'typst', typRule('unknown')))
      }
    }
  })

  it('lists only environment roles that change the page', () => {
    const doc = 'Text before.\n\n\\begin{zzenv}\nInside\n\\end{zzenv}\n\nafter'
    const rule = (role: string) => pack({ environments: { zzenv: { role } } })
    for (const role of environmentRoles) {
      expect(drawn(doc, 'latex', rule(role)), role).not.toBe(drawn(doc, 'latex', rule('unknown')))
    }
  })

  it('draws argument roles and the heading line', () => {
    const doc = 'Text before.\n\n\\zzcmd{one}{two}{three} after'
    const rule = { role: 'structured', argRoles: ['heading1', 'meta', 'italic'], hasRule: true }
    const out = drawn(doc, 'latex', pack({ commands: { '\\zzcmd': rule } }))
    for (const cls of ['wx-h1 wx-h1-rule', 'wx-macro-meta', 'wx-italic']) expect(out).toContain(cls)
    const heading = pack({ commands: { '\\zzcmd': { role: 'heading1', requiredArgs: 1, hasRule: true } } })
    expect(drawn(doc, 'latex', heading)).toContain('wx-h1-rule')
  })
})

describe('reading rule packs', () => {
  it('fills in missing argument counts and skips unusable rules', () => {
    const read = pack({
      commands: {
        '\\a': { role: 'bold' },
        '\\b': { role: 'hide' },
        '\\c': { role: 'structured', argRoles: ['bold', 'plain'] },
        '\\d': { role: 'bold', requiredArgs: 'two' },
        '\\e': null,
        '\\f': { requiredArgs: 1 },
      },
      environments: { x: { role: 'quote' }, y: 'quote' },
    })
    expect(Object.entries(read.commands).map(([k, r]) => [k, r.requiredArgs])).toEqual([
      ['\\a', 1], ['\\b', 0], ['\\c', 2], ['\\d', 1],
    ])
    expect(Object.keys(read.environments)).toEqual(['x'])
    expect(readRulePack({ collaborators: [] }, 'x')).toBeNull()
    expect(readRulePack([], 'x')).toBeNull()
  })
})
