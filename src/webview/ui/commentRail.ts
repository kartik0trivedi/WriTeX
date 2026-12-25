/**
 * Word-style comment margin: comment threads (changes package `\comment` and
 * commented `\highlight`) are shown as cards beside the page, level with the text
 * they refer to. Cards are edited in place; replies and resolving write LaTeX back.
 */
import { getPageScale } from './pageZoom'
import type { Extension } from '@codemirror/state'
import { type EditorView, ViewPlugin, type ViewUpdate, keymap } from '@codemirror/view'
import {
  type CommentThread,
  type ReviewMark,
  authorSlot,
  deleteReplyChange,
  editCommentChange,
  groupCommentThreads,
  parseChangesAuthors,
  removeCommentAtPos,
  replyChange,
  resolveThreadChanges,
  scanReviewMarks,
  unescapeCommentText,
} from '../../shared/review'
import {
  editTypstCommentChange,
  replyTypstChange,
  scanTypstReviewMarks,
} from '../../shared/typstReview'
import {
  getReviewView,
  setCommentRailEffect,
  setMarkupViewEffect,
} from '../latex/reviewState'
import { getFormattingDialect } from './floatingToolbar'

export interface RailHooks {
  author: () => { id: string; name: string }
  /** Adds \usepackage{changes} and the author to the main file when needed. */
  ensureSetup: () => void
}

let hooks: RailHooks = { author: () => ({ id: 'ME', name: 'Me' }), ensureSetup: () => {} }
let pendingEditAt: number | null = null

/** Asks the margin to open the comment that starts at `pos` for typing (used right after inserting one). */
export function editCommentAt(pos: number): void {
  pendingEditAt = pos
}

export function setRailHooks(next: RailHooks): void {
  hooks = next
}

const RAIL_WIDTH = 260
const RAIL_GAP = 28
const MIN_PAGE = 340
const CARD_GAP = 8

/** True when the viewport is wide enough (and markup is visible) for the margin comment rail. */
export function canShowCommentRail(state: import('@codemirror/state').EditorState): boolean {
  const { markup } = getReviewView(state)
  if (markup === 'none') return false
  return railFits(document.getElementById('writex-shell'))
}

/** Whether the zoomed page and the comment margin fit side by side. */
function railFits(shell: HTMLElement | null): boolean {
  return (shell?.clientWidth ?? 0) >= (MIN_PAGE + RAIL_WIDTH + RAIL_GAP) * getPageScale() + 56
}

interface Measured {
  want: boolean
  rail: boolean
  threads: CommentThread[]
  ys: number[]
  active: number
  names: Map<string, string>
}

const anchorPos = (t: CommentThread) => (t.anchor.kind === 'highlight' ? t.anchor.body.from + 1 : t.from)

function threadKey(threads: CommentThread[]): string {
  return threads
    .map((t) => [t.anchor, ...t.replies].map((m) => `${m.author}|${m.comment}`).join('/'))
    .join('#')
}

function scanDialectMarks(doc: string): ReviewMark[] {
  return getFormattingDialect() === 'typst' ? scanTypstReviewMarks(doc) : scanReviewMarks(doc)
}

function hasCommentSyntax(doc: string): boolean {
  return getFormattingDialect() === 'typst'
    ? doc.includes('#comment') || doc.includes('#hl')
    : doc.includes('\\comment') || doc.includes('\\highlight')
}

function formatDisplayComment(raw: string): string {
  return getFormattingDialect() === 'typst' ? raw : unescapeCommentText(raw)
}

function removeDialectCommentAtPos(
  doc: string,
  pos: number,
  direction: 'backward' | 'forward'
): Array<{ from: number; to: number; insert: string }> | null {
  if (getFormattingDialect() !== 'typst') {
    return removeCommentAtPos(doc, pos, direction)
  }
  const marks = scanTypstReviewMarks(doc)
  const target = marks.find(
    (m) => m.kind === 'comment' && (direction === 'backward' ? m.to === pos : m.from === pos)
  )
  return target ? [{ from: target.from, to: target.to, insert: '' }] : null
}

const commentBackspaceKeymap = keymap.of([
  {
    key: 'Backspace',
    run(view) {
      const sel = view.state.selection.main
      if (!sel.empty) return false
      const changes = removeDialectCommentAtPos(view.state.doc.toString(), sel.head, 'backward')
      if (!changes) return false
      view.dispatch({ changes, userEvent: 'delete.writex.comment' })
      return true
    },
  },
  {
    key: 'Delete',
    run(view) {
      const sel = view.state.selection.main
      if (!sel.empty) return false
      const changes = removeDialectCommentAtPos(view.state.doc.toString(), sel.head, 'forward')
      if (!changes) return false
      view.dispatch({ changes, userEvent: 'delete.writex.comment' })
      return true
    },
  },
])

export function commentRail(): Extension {
  return [
    commentBackspaceKeymap,
    ViewPlugin.fromClass(
    class {
      readonly rail: HTMLDivElement
      private readonly shell: HTMLElement | null
      private readonly page: HTMLElement | null
      private readonly observer: ResizeObserver | null
      private cards: HTMLDivElement[] = []
      private renderedKey = ''
      private renderedActive = -2
      private replyDrafts = new Map<number, string>()

      constructor(private readonly view: EditorView) {
        this.shell = document.getElementById('writex-shell')
        this.page = document.getElementById('writex-page')
        this.rail = document.createElement('div')
        this.rail.className = 'wx-comment-rail'
        this.rail.setAttribute('role', 'complementary')
        this.rail.setAttribute('aria-label', 'Comments')
        this.rail.hidden = true
        this.page?.appendChild(this.rail)
        this.observer =
          typeof ResizeObserver !== 'undefined' && this.shell
            ? new ResizeObserver(() => this.schedule())
            : null
        if (this.shell) this.observer?.observe(this.shell)
        this.schedule()
      }

      update(update: ViewUpdate) {
        if (update.docChanged && pendingEditAt !== null) {
          pendingEditAt = update.changes.mapPos(pendingEditAt, 1)
        }
        const viewChanged = update.transactions.some((tr) =>
          tr.effects.some((e) => e.is(setMarkupViewEffect) || e.is(setCommentRailEffect))
        )
        if (update.docChanged || update.selectionSet || update.viewportChanged || update.geometryChanged || viewChanged) {
          this.schedule()
        }
      }

      destroy() {
        this.observer?.disconnect()
        this.rail.remove()
        this.shell?.classList.remove('wx-rail-on')
      }

      private schedule() {
        this.view.requestMeasure({
          key: this,
          read: (view) => this.measure(view),
          write: (m) => this.render(m),
        })
      }

      private measure(view: EditorView): Measured {
        const state = view.state
        const { markup, rail } = getReviewView(state)
        const doc = state.doc.toString()
        const threads = hasCommentSyntax(doc)
          ? groupCommentThreads(doc, scanDialectMarks(doc))
          : []
        const want = markup !== 'none' && threads.length > 0 && railFits(this.shell)
        const pageTop = this.page?.getBoundingClientRect().top ?? 0
        // Screen pixels here, page pixels for the cards
        const scale = getPageScale()
        const ys = threads.map((t) => {
          const pos = Math.min(anchorPos(t), state.doc.length)
          const coords = view.coordsAtPos(pos)
          if (coords) return (coords.top - pageTop) / scale
          return view.lineBlockAt(pos).top + (view.documentTop - pageTop) / scale
        })
        const head = state.selection.main.head
        const active = threads.findIndex((t) => head >= t.from && head <= t.to)
        const names = new Map<string, string>()
        for (const a of parseChangesAuthors(doc)) if (a.name) names.set(a.id, a.name)
        const me = hooks.author()
        if (!names.has(me.id)) names.set(me.id, me.name)
        return { want, rail, threads, ys, active, names }
      }

      private render(m: Measured) {
        if (m.want !== m.rail) {
          // Decorations switch between inline notes and margin anchors
          setTimeout(() => this.view.dispatch({ effects: setCommentRailEffect.of(m.want) }), 0)
        }
        this.shell?.classList.toggle('wx-rail-on', m.want)
        this.rail.hidden = !m.want
        if (!m.want) {
          this.rail.textContent = ''
          this.cards = []
          this.renderedKey = ''
          return
        }

        const editing = this.rail.contains(document.activeElement)
        const key = threadKey(m.threads)
        if (!editing && (key !== this.renderedKey || m.active !== this.renderedActive || this.cards.length !== m.threads.length)) {
          this.rail.textContent = ''
          this.cards = m.threads.map((t, i) => this.buildCard(t, i, i === m.active, m.names))
          this.rail.append(...this.cards)
          this.renderedKey = key
          this.renderedActive = m.active
        }

        if (pendingEditAt !== null) {
          const at = pendingEditAt
          const i = m.threads.findIndex((t) => at >= t.from && at <= t.to)
          if (i >= 0 && this.cards[i]) {
            pendingEditAt = null
            const text = this.cards[i].querySelector('.wx-card-text') as HTMLElement | null
            requestAnimationFrame(() => text?.click())
          }
        }

        // Stack cards: each sits level with its text, pushed down to avoid overlaps.
        // The active card keeps its exact position; cards above it move up if needed.
        const heights = this.cards.map((c) => c.offsetHeight)
        const tops = m.ys.map((y) => Math.max(0, y - 6))
        let cursor = 0
        for (let i = 0; i < tops.length; i++) {
          tops[i] = Math.max(tops[i], cursor)
          cursor = tops[i] + heights[i] + CARD_GAP
        }
        if (m.active >= 0) {
          const target = Math.max(0, m.ys[m.active] - 6)
          const shift = tops[m.active] - target
          if (shift > 0) {
            tops[m.active] = target
            for (let i = m.active - 1; i >= 0; i--) {
              tops[i] = Math.min(tops[i], tops[i + 1] - heights[i] - CARD_GAP)
            }
            for (let i = m.active + 1; i < tops.length; i++) {
              tops[i] = Math.max(m.ys[i] - 6, tops[i - 1] + heights[i - 1] + CARD_GAP)
            }
          }
        }
        this.cards.forEach((card, i) => {
          card.style.top = `${Math.round(tops[i])}px`
        })
        const bottom = tops.length ? tops[tops.length - 1] + heights[heights.length - 1] : 0
        this.rail.style.minHeight = `${Math.round(bottom + 24)}px`
      }

      // ---------------------------------------------------------------------

      private currentThread(index: number): CommentThread | undefined {
        const doc = this.view.state.doc.toString()
        return groupCommentThreads(doc, scanDialectMarks(doc))[index]
      }

      private apply(changes: Array<{ from: number; to: number; insert: string }>, userEvent: string) {
        if (changes.length === 0) return
        this.view.dispatch({ changes, userEvent })
      }

      private focusThread(index: number) {
        const t = this.currentThread(index)
        if (!t) return
        const pos = anchorPos(t)
        this.view.dispatch({ selection: { anchor: pos }, scrollIntoView: true })
      }

      private buildCard(thread: CommentThread, index: number, active: boolean, names: Map<string, string>): HTMLDivElement {
        const card = document.createElement('div')
        card.className = `wx-card wx-rv-a${authorSlot(thread.anchor.author ?? '')}${active ? ' active' : ''}`
        card.setAttribute('role', 'article')
        card.addEventListener('mousedown', (event) => {
          const target = event.target as HTMLElement
          if (target.closest('button, textarea, [contenteditable="true"]')) return
          event.preventDefault()
          this.focusThread(index)
        })

        const header = this.personRow(thread.anchor, names)
        const resolve = document.createElement('button')
        resolve.type = 'button'
        resolve.className = 'wx-card-resolve'
        resolve.textContent = '✓'
        resolve.title = 'Resolve & remove comment thread'
        resolve.setAttribute('aria-label', 'Resolve and remove comment thread')
        // Use mousedown so clicking Resolve while editing text never races with blur()
        resolve.addEventListener('mousedown', (event) => {
          event.preventDefault()
          event.stopPropagation()
          const t = this.currentThread(index)
          if (t) {
            this.renderedKey = ''
            this.apply(resolveThreadChanges(t), 'delete.writex.comment')
            this.view.focus()
          }
        })
        header.append(resolve)
        card.append(header)

        if (thread.anchor.kind === 'highlight') {
          const quote = document.createElement('div')
          quote.className = 'wx-card-quote'
          const text = thread.anchor.body.text.replace(/\s+/g, ' ').trim()
          quote.textContent = text.length > 80 ? `${text.slice(0, 77)}…` : text
          card.append(quote)
        }
        card.append(this.textBlock(thread.anchor, index, 0))

        thread.replies.forEach((reply, r) => {
          const row = document.createElement('div')
          row.className = 'wx-card-reply'
          const replyHead = this.personRow(reply, names)
          const delReply = document.createElement('button')
          delReply.type = 'button'
          delReply.className = 'wx-card-reply-del'
          delReply.textContent = '×'
          delReply.title = 'Delete this reply'
          delReply.setAttribute('aria-label', 'Delete reply')
          delReply.addEventListener('mousedown', (event) => {
            event.preventDefault()
            event.stopPropagation()
            const t = this.currentThread(index)
            const target = t?.replies[r]
            if (target) {
              this.renderedKey = ''
              this.apply([deleteReplyChange(this.view.state.doc.toString(), target)], 'delete.writex.comment')
            }
          })
          replyHead.append(delReply)
          row.append(replyHead, this.textBlock(reply, index, r + 1))
          card.append(row)
        })

        const hasAnchorText = formatDisplayComment(thread.anchor.comment ?? '').trim().length > 0
        if (active && hasAnchorText) card.append(this.replyBox(index))
        return card
      }

      private personRow(mark: ReviewMark, names: Map<string, string>): HTMLDivElement {
        const row = document.createElement('div')
        row.className = 'wx-card-head'
        const id = mark.author ?? ''
        const avatar = document.createElement('span')
        avatar.className = `wx-avatar wx-rv-a${authorSlot(id)}`
        avatar.textContent = (id || '?').slice(0, 3)
        avatar.setAttribute('aria-hidden', 'true')
        const name = document.createElement('span')
        name.className = 'wx-card-name'
        name.textContent = names.get(id) ?? (id || 'Unknown')
        row.append(avatar, name)
        return row
      }

      /** Comment text that becomes editable on click; Enter saves, Escape cancels. */
      private textBlock(mark: ReviewMark, threadIndex: number, markIndex: number): HTMLDivElement {
        const el = document.createElement('div')
        el.className = 'wx-card-text'
        const original = formatDisplayComment(mark.comment ?? '')
        el.textContent = original || '(empty comment)'
        if (!original) el.classList.add('empty')
        el.title = 'Click to edit'
        el.tabIndex = 0
        const startEdit = () => {
          if (el.isContentEditable) return
          el.contentEditable = 'true'
          el.classList.remove('empty')
          if (!original) el.textContent = ''
          el.focus()
          const range = document.createRange()
          range.selectNodeContents(el)
          range.collapse(false)
          const sel = window.getSelection()
          sel?.removeAllRanges()
          sel?.addRange(range)
        }
        let cancelled = false
        const finish = () => {
          if (!el.isContentEditable) return
          el.contentEditable = 'false'
          const value = (el.textContent ?? '').trim()
          if (cancelled || value === original) {
            el.textContent = original || '(empty comment)'
            cancelled = false
            this.renderedKey = ''
            this.schedule()
            return
          }
          const t = this.currentThread(threadIndex)
          const target = t ? [t.anchor, ...t.replies][markIndex] : undefined
          if (t && target && value === '') {
            // Clearing a reply deletes it; clearing a lone comment removes the thread
            if (markIndex > 0) {
              this.apply([deleteReplyChange(this.view.state.doc.toString(), target)], 'delete.writex.comment')
            } else if (t.replies.length === 0) {
              this.apply(resolveThreadChanges(t), 'delete.writex.comment')
            }
            this.renderedKey = ''
            return
          }
          const docText = this.view.state.doc.toString()
          const change = target
            ? getFormattingDialect() === 'typst'
              ? editTypstCommentChange(docText, target, value)
              : editCommentChange(docText, target, value)
            : null
          if (change) this.apply([change], 'input.writex.comment')
          this.renderedKey = ''
        }
        el.addEventListener('click', startEdit)
        el.addEventListener('keydown', (event) => {
          if (!el.isContentEditable) {
            if (event.key === 'Enter') {
              event.preventDefault()
              startEdit()
            }
            return
          }
          if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault()
            el.blur()
          } else if (event.key === 'Escape') {
            event.preventDefault()
            cancelled = true
            el.blur()
          }
        })
        el.addEventListener('blur', finish)
        return el
      }

      private replyBox(index: number): HTMLDivElement {
        const box = document.createElement('div')
        box.className = 'wx-card-replybox'
        const input = document.createElement('textarea')
        input.rows = 1
        input.placeholder = 'Reply…'
        input.setAttribute('aria-label', 'Reply to this comment')
        input.value = this.replyDrafts.get(index) ?? ''
        input.addEventListener('input', () => this.replyDrafts.set(index, input.value))
        input.addEventListener('keydown', (event) => {
          if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault()
            const value = input.value.trim()
            if (!value) return
            const t = this.currentThread(index)
            if (!t) return
            this.replyDrafts.delete(index)
            input.value = ''
            input.blur()
            const change =
              getFormattingDialect() === 'typst'
                ? replyTypstChange(t, hooks.author().id, value)
                : replyChange(t, hooks.author().id, value)
            this.apply([change], 'input.writex.comment')
            hooks.ensureSetup()
          } else if (event.key === 'Escape') {
            input.blur()
          }
        })
        input.addEventListener('blur', () => {
          this.renderedKey = ''
          this.schedule()
        })
        box.append(input)
        return box
      }
    }
  ),
  ]
}
