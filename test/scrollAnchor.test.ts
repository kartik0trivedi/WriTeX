import { EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import {
  computeAnchoredScrollDelta,
  computeTypewriterScrollTop,
  isTypewriterOn,
  setTypewriterEffect,
  typewriterField,
} from '../src/webview/ui/scrollAnchor'

describe('Collaborative scroll anchoring & Typewriter Mode (Phase A)', () => {
  it('computes scroll compensation delta and suppresses sub-pixel noise', () => {
    expect(computeAnchoredScrollDelta(200, 248)).toBe(48)
    expect(computeAnchoredScrollDelta(248, 200)).toBe(-48)
    expect(computeAnchoredScrollDelta(200, 200.3)).toBe(0)
    expect(computeAnchoredScrollDelta(null, 200)).toBe(0)
  })

  it('computes centered Typewriter Mode scrollTop and clamps at 0', () => {
    // Viewport height 800, 45% target = 360px from shell top
    // Cursor currently at 560px below shell top with scrollTop 100 -> needs +200 -> 300
    expect(computeTypewriterScrollTop(100, 600, 40, 800, 0.45)).toBe(300)
    // Near top of document -> clamps to 0
    expect(computeTypewriterScrollTop(0, 80, 40, 800, 0.45)).toBe(0)
  })

  it('toggles typewriterField cleanly via setTypewriterEffect', () => {
    let state = EditorState.create({ doc: 'Hello world', extensions: [typewriterField] })
    expect(isTypewriterOn(state)).toBe(false)
    state = state.update({ effects: setTypewriterEffect.of(true) }).state
    expect(isTypewriterOn(state)).toBe(true)
    state = state.update({ effects: setTypewriterEffect.of(false) }).state
    expect(isTypewriterOn(state)).toBe(false)
  })
})
