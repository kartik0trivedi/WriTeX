import { EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import {
  computeAnchoredScrollDelta,
  computeTypewriterScrollTop,
  isTypewriterOn,
  mapAnchorOffset,
  setTypewriterEffect,
  typewriterField,
} from '../src/webview/ui/scrollAnchor'

describe('Collaborative scroll anchoring & Typewriter Mode (Phase A)', () => {
  it('maps cursor anchor offsets accurately across remote edits', () => {
    // Edit strictly above cursor: cursor shifts by net delta
    expect(mapAnchorOffset(100, 10, 20, 35)).toBe(125) // +25 chars inserted above
    expect(mapAnchorOffset(100, 10, 30, 5)).toBe(85) // -15 chars deleted above
    // Edit strictly below cursor: cursor unchanged
    expect(mapAnchorOffset(50, 80, 90, 200)).toBe(50)
    // Edit spanning cursor: lands at end of inserted text
    expect(mapAnchorOffset(15, 10, 20, 4)).toBe(14)
  })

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
