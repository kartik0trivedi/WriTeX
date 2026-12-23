import { EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { computeGitDiffHunks, revertHunkChange } from '../src/shared/gitVisualDiff'
import {
  getGitDiffState,
  gitDiffOverlay,
  setGitDiffBaseEffect,
} from '../src/webview/ui/gitDiffOverlay'

describe('Git-Native Visual Review (Phase C)', () => {
  it('computes word-level insertions, deletions, and replacements accurately', () => {
    const base = 'The quick brown fox jumps over the lazy dog.\nSecond line stays.'
    const cur = 'The very quick red fox jumps over the dog.\nSecond line stays.'
    const hunks = computeGitDiffHunks(base, cur)
    expect(hunks.length).toBeGreaterThanOrEqual(2)

    // Reverting every hunk in reverse offset order restores the exact base text
    let restored = cur
    for (const h of [...hunks].sort((a, b) => b.curFrom - a.curFrom)) {
      const ch = revertHunkChange(h)
      restored = restored.slice(0, ch.from) + ch.insert + restored.slice(ch.to)
    }
    expect(restored).toBe(base)
  })

  it('returns empty hunks when identical and handles untracked (empty base) files', () => {
    expect(computeGitDiffHunks('Same text', 'Same text')).toEqual([])

    const untracked = computeGitDiffHunks('', '= New Typst Document\nHello world.')
    expect(untracked).toHaveLength(1)
    expect(untracked[0].deletedText).toBe('')
    expect(untracked[0].insertedText).toBe('= New Typst Document\nHello world.')
  })

  it('updates CM6 gitDiffOverlay state live as edits happen and clears on null', () => {
    const base = 'Alpha beta gamma'
    let state = EditorState.create({
      doc: 'Alpha delta gamma',
      extensions: [gitDiffOverlay()],
    })
    state = state.update({
      effects: setGitDiffBaseEffect.of({ ref: 'HEAD', baseText: base }),
    }).state

    const diff1 = getGitDiffState(state)
    expect(diff1).not.toBeNull()
    expect(diff1!.ref).toBe('HEAD')
    expect(diff1!.hunks).toHaveLength(1)
    expect(diff1!.hunks[0].deletedText).toBe('beta')
    expect(diff1!.hunks[0].insertedText).toBe('delta')

    // Reverting the hunk inside CM6 clears hunks back to 0 automatically
    const revert = revertHunkChange(diff1!.hunks[0])
    state = state.update({ changes: revert }).state
    expect(state.doc.toString()).toBe(base)
    expect(getGitDiffState(state)!.hunks).toEqual([])

    // Turning off diff overlay clears state
    state = state.update({ effects: setGitDiffBaseEffect.of(null) }).state
    expect(getGitDiffState(state)).toBeNull()
  })
})
