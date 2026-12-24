/**
 * Accept / Reject popover for tracked changes. It opens on the suggestion under the mouse or the
 * cursor, and steps through the document so a draft can be reviewed without leaving the page.
 */
import { type EditorState, type Extension, StateEffect, StateField, Transaction } from '@codemirror/state'
import {
  EditorView,
  type Tooltip,
  type TooltipView,
  ViewPlugin,
  keymap,
  showTooltip,
} from '@codemirror/view'
import { parseChangesAuthors } from '../../shared/review'
import { type Suggestion, resolveSuggestion } from '../../shared/suggestions'
import { getReviewView, markupViewField } from '../latex/reviewState'
import { getSuggestions, suggestionAt, suggestionStart } from '../latex/suggestionState'

interface SuggestionHooks {
  authorId: () => string
  /** True for live guests who may only suggest: they can withdraw their own, not settle others'. */
  suggestOnly: () => boolean
}

let hooks: SuggestionHooks = { authorId: () => 'ME', suggestOnly: () => false }

export function setSuggestionHooks(next: SuggestionHooks): void {
  hooks = next
}

interface Open {
  /** Position the popover hangs from, inside the suggestion. */
  at: number
  hover: boolean
}

const openEffect = StateEffect.define<Open | null>()

const openField = StateField.define<Open | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(openEffect)) return e.value
    if (tr.docChanged) {
      // Your own typing closes it; edits from elsewhere only move it
      if (!value || tr.annotation(Transaction.userEvent)) return null
      const at = tr.changes.mapPos(value.at)
      return suggestionAt(tr.state, at) ? { ...value, at } : null
    }
    if (tr.selection) {
      const { main } = tr.state.selection
      const under = main.empty ? suggestionAt(tr.state, main.head) : undefined
      if (!under) return null
      const same = value && suggestionAt(tr.state, value.at) === under
      return { at: same ? value.at : main.head, hover: false }
    }
    return value
  },
  provide: (field) =>
    showTooltip.compute([field, markupViewField, 'doc'], (state): Tooltip | null => {
      const open = state.field(field)
      if (!open || getReviewView(state).markup === 'none' || !suggestionAt(state, open.at)) return null
      return { pos: open.at, above: true, create: createPopover }
    }),
})

export function openSuggestion(state: EditorState): Suggestion | undefined {
  const open = state.field(openField, false)
  return open ? suggestionAt(state, open.at) : undefined
}

const canSettle = (s: Suggestion) => !hooks.suggestOnly() || s.author === hooks.authorId()

function goTo(view: EditorView, target: Suggestion): void {
  const at = suggestionStart(target)
  view.dispatch({
    selection: { anchor: at },
    effects: [
      openEffect.of({ at, hover: false }),
      EditorView.scrollIntoView(at, { y: 'nearest', yMargin: 80 }),
    ],
  })
  view.focus()
}

/** The open suggestion, or the one at the cursor when its popover is closed. */
function currentSuggestion(state: EditorState): Suggestion | undefined {
  if (getReviewView(state).markup === 'none') return undefined
  const { main } = state.selection
  return openSuggestion(state) ?? (main.empty ? suggestionAt(state, main.head) : undefined)
}

/** Moves to the next or previous suggestion, wrapping at the ends of the document. */
export function stepSuggestion(view: EditorView, direction: 1 | -1): boolean {
  const { groups } = getSuggestions(view.state)
  if (groups.length === 0 || getReviewView(view.state).markup === 'none') return false
  const current = currentSuggestion(view.state)
  const { from, to } = view.state.selection.main
  let index: number
  if (current) index = groups.indexOf(current) + direction
  else if (direction === 1) index = groups.findIndex((g) => g.from >= to)
  else index = groups.filter((g) => g.to <= from).length - 1
  // Past either end (or none found on that side): wrap around
  if (!current && direction === 1 && index === -1) index = 0
  goTo(view, groups[(index + groups.length) % groups.length])
  return true
}

/** Accepts or rejects the current suggestion and moves on to the next one. */
export function settleSuggestion(view: EditorView, accept: boolean): boolean {
  const current = currentSuggestion(view.state)
  if (!current || !canSettle(current) || (accept && hooks.suggestOnly())) return false
  const changes = view.state.changes(resolveSuggestion(current, accept))
  const end = changes.mapPos(current.to, 1)
  view.dispatch({
    changes,
    selection: { anchor: end },
    effects: openEffect.of(null),
    userEvent: 'input.writex.review',
  })
  const left = getSuggestions(view.state).groups.filter(canSettle)
  const next = left.find((g) => g.from >= end) ?? left[0]
  if (next) goTo(view, next)
  else view.focus()
  return true
}

/** Suggestions in the selected passage that may be accepted or rejected here. */
export function selectedSuggestions(state: EditorState): Suggestion[] {
  const { from, to, empty } = state.selection.main
  if (empty || getReviewView(state).markup === 'none') return []
  return getSuggestions(state).groups.filter((g) => g.from < to && g.to > from && canSettle(g))
}

/** Accepts or rejects every suggestion in the selected passage, as one undo step. */
export function settleSelected(view: EditorView, accept: boolean): boolean {
  const selected = selectedSuggestions(view.state)
  if (selected.length === 0 || (accept && hooks.suggestOnly())) return false
  view.dispatch({
    changes: selected.flatMap((s) => resolveSuggestion(s, accept)),
    userEvent: 'input.writex.review',
  })
  view.focus()
  return true
}

/** What the buttons for the selected passage should offer. */
export function selectionReview(state: EditorState): { count: number; accept: boolean; rejectLabel: string } {
  const suggestOnly = hooks.suggestOnly()
  return {
    count: selectedSuggestions(state).length,
    accept: !suggestOnly,
    rejectLabel: suggestOnly ? 'Withdraw' : 'Reject',
  }
}

export const KEY_HINTS = {
  accept: 'Cmd/Ctrl+Alt+Enter',
  reject: 'Cmd/Ctrl+Alt+Backspace',
  previous: 'Cmd/Ctrl+Alt+,',
  next: 'Cmd/Ctrl+Alt+.',
}

const KIND_LABEL = { added: 'added', deleted: 'deleted', replaced: 'replaced' } as const

function createPopover(view: EditorView): TooltipView {
  const dom = document.createElement('div')
  dom.className = 'wx-suggestion-popover'
  dom.setAttribute('role', 'group')
  dom.setAttribute('aria-label', 'Suggested change')
  // Keep the cursor in the text while clicking
  dom.addEventListener('mousedown', (event) => event.preventDefault())

  const button = (cls: string, text: string, label: string, run: () => void) => {
    const el = document.createElement('button')
    el.type = 'button'
    el.className = cls
    el.textContent = text
    el.title = label
    el.setAttribute('aria-label', label)
    el.addEventListener('click', run)
    return el
  }
  const who = document.createElement('span')
  who.className = 'wx-sp-who'
  const accept = button('wx-sp-accept', '✓ Accept', `Accept this change (${KEY_HINTS.accept})`, () => settleSuggestion(view, true))
  const reject = button('wx-sp-reject', '✕ Reject', `Reject this change (${KEY_HINTS.reject})`, () => settleSuggestion(view, false))
  const nav = document.createElement('span')
  nav.className = 'wx-sp-nav'
  const count = document.createElement('span')
  nav.append(
    button('wx-sp-step', '‹', `Previous suggestion (${KEY_HINTS.previous})`, () => stepSuggestion(view, -1)),
    count,
    button('wx-sp-step', '›', `Next suggestion (${KEY_HINTS.next})`, () => stepSuggestion(view, 1))
  )
  dom.append(who, accept, reject, nav)

  const render = (state: EditorState) => {
    const current = openSuggestion(state)
    if (!current) return
    const { groups } = getSuggestions(state)
    const names = parseChangesAuthors(state.doc.toString())
    const name = names.find((a) => a.id === current.author)?.name ?? (current.author || 'Unknown')
    const author = document.createElement('b')
    author.textContent = name
    who.replaceChildren(author, ` · ${KIND_LABEL[current.kind]}`)
    const suggestOnly = hooks.suggestOnly()
    accept.hidden = suggestOnly
    reject.hidden = !canSettle(current)
    const rejectLabel = suggestOnly ? 'Withdraw' : 'Reject'
    reject.textContent = `✕ ${rejectLabel}`
    reject.title = `${rejectLabel} this change (${KEY_HINTS.reject})`
    reject.setAttribute('aria-label', reject.title)
    nav.hidden = groups.length < 2
    count.textContent = `${groups.indexOf(current) + 1} of ${groups.length}`
  }
  render(view.state)
  return { dom, update: (update) => render(update.state) }
}

const OPEN_DELAY_MS = 150
const CLOSE_DELAY_MS = 300

const hoverPlugin = ViewPlugin.fromClass(
  class {
    private timer: ReturnType<typeof setTimeout> | undefined
    private readonly onMove = (event: MouseEvent) => this.move(event)

    constructor(private readonly view: EditorView) {
      document.addEventListener('mouseover', this.onMove)
    }

    destroy() {
      clearTimeout(this.timer)
      document.removeEventListener('mouseover', this.onMove)
    }

    private move(event: MouseEvent) {
      clearTimeout(this.timer)
      const target = event.target instanceof Element ? event.target : null
      if (target?.closest('.wx-suggestion-popover')) return
      const mark = event.buttons === 0 ? target?.closest('.wx-rv-added, .wx-rv-deleted') : null
      if (mark && this.view.contentDOM.contains(mark)) {
        this.timer = setTimeout(() => {
          if (!mark.isConnected || !this.view.state.selection.main.empty) return
          const at = this.view.posAtDOM(mark)
          const found = suggestionAt(this.view.state, at)
          if (!found || found === openSuggestion(this.view.state)) return
          this.view.dispatch({ effects: openEffect.of({ at, hover: true }) })
        }, OPEN_DELAY_MS)
      } else if (this.view.state.field(openField)?.hover) {
        this.timer = setTimeout(
          () => this.view.dispatch({ effects: openEffect.of(null) }),
          CLOSE_DELAY_MS
        )
      }
    }
  }
)

/** In the simple markup view, clicking a change bar opens the suggestion beside it. */
const changeBarClick = EditorView.domEventHandlers({
  mousedown(event, view) {
    const target = event.target instanceof Element ? event.target : null
    const line = target?.closest('.wx-rv-changebar')
    if (!line || event.button !== 0) return false
    const { left } = line.getBoundingClientRect()
    if (event.clientX >= left) return false
    const pos = view.posAtCoords({ x: left + 4, y: event.clientY }, false)
    const { from, to } = view.state.doc.lineAt(pos)
    const onLine = getSuggestions(view.state).groups.filter((g) => g.from <= to && g.to >= from)
    if (onLine.length === 0) return false
    event.preventDefault()
    goTo(view, onLine.find((g) => g.to >= pos) ?? onLine[onLine.length - 1])
    return true
  },
})

export function suggestionPopover(): Extension {
  return [
    openField,
    hoverPlugin,
    changeBarClick,
    markupViewField,
    keymap.of([
      { key: 'Mod-Alt-Enter', run: (view) => settleSelected(view, true) || settleSuggestion(view, true) },
      { key: 'Mod-Alt-Backspace', run: (view) => settleSelected(view, false) || settleSuggestion(view, false) },
      { key: 'Mod-Alt-.', run: (view) => stepSuggestion(view, 1) },
      { key: 'Mod-Alt-,', run: (view) => stepSuggestion(view, -1) },
      {
        key: 'Escape',
        run(view) {
          if (!openSuggestion(view.state)) return false
          view.dispatch({ effects: openEffect.of(null) })
          return true
        },
      },
    ]),
  ]
}
