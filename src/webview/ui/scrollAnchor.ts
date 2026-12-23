/**
 * Collaborative scroll anchoring (always on) + opt-in Typewriter Mode (centered active line).
 *
 * - Scroll anchoring: when a remote collaborator edits text above your viewport during a
 *   Live Session, compensates `#writex-shell.scrollTop` by the exact pixel delta so your
 *   active paragraph never jumps under your eyes.
 * - Typewriter Mode: opt-in toggle that keeps the active editing line anchored near 45% of
 *   the viewport height while typing or navigating with the keyboard, yielding immediately
 *   to manual wheel/trackpad scrolling.
 */
import { type EditorState, type Extension, StateEffect, StateField } from '@codemirror/state'
import { type EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view'

export const setTypewriterEffect = StateEffect.define<boolean>()

export const typewriterField = StateField.define<boolean>({
  create: () => false,
  update(value, tr) {
    for (const e of tr.effects) {
      if (e.is(setTypewriterEffect)) return e.value
    }
    return value
  },
})

export function isTypewriterOn(state: EditorState): boolean {
  return state.field(typewriterField, false) ?? false
}

/** Maps a document offset across a single `{ from, to, insert }` replacement. */
export function mapAnchorOffset(
  anchorPos: number,
  changeFrom: number,
  changeTo: number,
  insertLen: number
): number {
  if (anchorPos <= changeFrom) return anchorPos
  if (anchorPos >= changeTo) return anchorPos + (insertLen - (changeTo - changeFrom))
  return changeFrom + insertLen
}

/**
 * Computes the `scrollTop` delta required to keep an anchor line stationary on screen
 * after a remote edit above it. Returns `0` for sub-pixel noise (`<= 0.5px`).
 */
export function computeAnchoredScrollDelta(
  beforeTop: number | null,
  afterTop: number | null
): number {
  if (beforeTop === null || afterTop === null) return 0
  const delta = afterTop - beforeTop
  return Math.abs(delta) > 0.5 ? delta : 0
}

/**
 * Computes the target `scrollTop` that places the active line at `ratio` (default 45%)
 * of the scroll container's viewport height.
 */
export function computeTypewriterScrollTop(
  currentScrollTop: number,
  cursorTop: number,
  shellTop: number,
  shellHeight: number,
  ratio = 0.45
): number {
  const relativeY = cursorTop - shellTop
  const targetY = shellHeight * ratio
  return Math.max(0, currentScrollTop + (relativeY - targetY))
}

/**
 * Applies a remote (`externalUpdate`) change to `view` while keeping the user's current
 * viewport anchored if the change occurred above the user's cursor.
 */
export function dispatchWithScrollAnchor(
  view: EditorView,
  change: { from: number; to: number; insert: string }
): void {
  const shell = document.getElementById('writex-shell')
  const anchorPos = view.state.selection.main.head
  const editAboveCursor = change.from <= anchorPos
  const beforeTop =
    shell && editAboveCursor ? (view.coordsAtPos(anchorPos)?.top ?? null) : null

  view.dispatch({ changes: change })

  if (!shell || beforeTop === null) return

  const mappedPos = Math.max(
    0,
    Math.min(
      view.state.doc.length,
      mapAnchorOffset(anchorPos, change.from, change.to, change.insert.length)
    )
  )

  view.requestMeasure({
    read: (v) => v.coordsAtPos(mappedPos)?.top ?? null,
    write: (afterTop) => {
      const delta = computeAnchoredScrollDelta(beforeTop, afterTop)
      if (delta !== 0) {
        shell.scrollTop = Math.max(0, shell.scrollTop + delta)
      }
    },
  })
}

export function typewriterMode(): Extension {
  return [
    typewriterField,
    ViewPlugin.fromClass(
      class {
        private readonly shell: HTMLElement | null
        private manualScroll = false
        private readonly onManualScroll = () => {
          this.manualScroll = true
        }

        constructor(private readonly view: EditorView) {
          this.shell = document.getElementById('writex-shell')
          this.shell?.addEventListener('wheel', this.onManualScroll, { passive: true })
          this.shell?.addEventListener('touchmove', this.onManualScroll, { passive: true })
          this.syncClass(isTypewriterOn(view.state))
        }

        update(update: ViewUpdate) {
          const on = isTypewriterOn(update.state)
          const turnedOn = update.transactions.some((tr) =>
            tr.effects.some((e) => e.is(setTypewriterEffect) && e.value)
          )
          const toggled = update.transactions.some((tr) =>
            tr.effects.some((e) => e.is(setTypewriterEffect))
          )
          if (toggled) {
            this.syncClass(on)
          }
          if (!on || !this.shell) return

          const isPointerSelect = update.transactions.some((tr) =>
            tr.isUserEvent('select.pointer')
          )
          const isUserInput = update.transactions.some(
            (tr) => tr.isUserEvent('input') || tr.isUserEvent('delete')
          )
          const isKeyboardMove =
            update.selectionSet && !isPointerSelect && !update.docChanged

          if (turnedOn || isUserInput || isKeyboardMove) {
            this.manualScroll = false
            this.centerActiveLine(turnedOn ? 'smooth' : 'auto')
          }
        }

        destroy() {
          this.shell?.removeEventListener('wheel', this.onManualScroll)
          this.shell?.removeEventListener('touchmove', this.onManualScroll)
          this.shell?.classList.remove('wx-typewriter-on')
        }

        private syncClass(on: boolean) {
          this.shell?.classList.toggle('wx-typewriter-on', on)
        }

        private centerActiveLine(behavior: ScrollBehavior) {
          const shell = this.shell
          if (!shell || this.manualScroll) return
          this.view.requestMeasure({
            key: this,
            read: (v) => {
              const head = v.state.selection.main.head
              const coords = v.coordsAtPos(head)
              if (!coords) return null
              const rect = shell.getBoundingClientRect()
              return computeTypewriterScrollTop(
                shell.scrollTop,
                coords.top,
                rect.top,
                rect.height,
                0.45
              )
            },
            write: (targetTop) => {
              if (targetTop === null || this.manualScroll) return
              if (Math.abs(shell.scrollTop - targetTop) < 4) return
              shell.scrollTo({ top: targetTop, behavior })
            },
          })
        }
      }
    ),
  ]
}
