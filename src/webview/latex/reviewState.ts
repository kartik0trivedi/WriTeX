import { type EditorState, StateEffect, StateField } from '@codemirror/state'

/** Word-style markup views: all marks, the final text with change bars, or clean text. */
export type MarkupView = 'all' | 'simple' | 'none'

export const setMarkupViewEffect = StateEffect.define<MarkupView>()
export const setCommentRailEffect = StateEffect.define<boolean>()

export const markupViewField = StateField.define<MarkupView>({
  create: () => 'all',
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setMarkupViewEffect)) return e.value
    return value
  },
})

/** True while comments are shown as cards in the margin (false = inline notes, e.g. narrow windows). */
export const commentRailField = StateField.define<boolean>({
  create: () => false,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setCommentRailEffect)) return e.value
    return value
  },
})

export interface ReviewView {
  markup: MarkupView
  rail: boolean
}

export function getReviewView(state: EditorState): ReviewView {
  return {
    markup: state.field(markupViewField, false) ?? 'all',
    rail: state.field(commentRailField, false) ?? false,
  }
}
