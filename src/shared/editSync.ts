/**
 * Keeps the visual editor and the text document identical while both sides change at once.
 *
 * Each side applies its own edits immediately and rebases the other side's edits over the ones
 * that were still on the way (two-party operational transform). Where both insert at the same
 * place, the outside edit goes first on both sides, so the two copies always end up the same.
 * All text here is LF-normalized.
 */
import { ChangeSet } from '@codemirror/state'
import type { TextChange } from './messages'

export interface EditPayload {
  epoch: number
  /** Running number of this editor edit (1, 2, 3, …). */
  seq: number
  /** Last outside edit the editor had seen when it made this one. */
  rev: number
  changes: unknown
}

export interface ExternalPayload {
  epoch: number
  rev: number
  /** Last editor edit already included in the document. */
  ack: number
  changes: unknown
}

export function changesToList(set: ChangeSet): TextChange[] {
  const out: TextChange[] = []
  set.iterChanges((from, to, _fromB, _toB, inserted) => {
    out.push({ from, to, insert: inserted.toString() })
  })
  return out
}

export function applyToString(set: ChangeSet, text: string): string {
  let out = ''
  let pos = 0
  for (const c of changesToList(set)) {
    out += text.slice(pos, c.from) + c.insert
    pos = c.to
  }
  return out + text.slice(pos)
}

/** Smallest single replacement that turns `prev` into `next`. */
export function diffChange(prev: string, next: string): ChangeSet {
  const min = Math.min(prev.length, next.length)
  let from = 0
  while (from < min && prev.charCodeAt(from) === next.charCodeAt(from)) from++
  let to = prev.length
  let end = next.length
  while (to > from && end > from && prev.charCodeAt(to - 1) === next.charCodeAt(end - 1)) {
    to--
    end--
  }
  if (from === to && from === end) return ChangeSet.empty(prev.length)
  return ChangeSet.of({ from, to, insert: next.slice(from, end) }, prev.length)
}

/** Uses the exact reported changes when they reproduce `next`, otherwise a single-range diff. */
export function changeBetween(prev: string, next: string, reported?: readonly TextChange[]): ChangeSet {
  if (reported && reported.length > 0 && reported.every((c) => c.from <= c.to && c.to <= prev.length)) {
    const set = ChangeSet.of([...reported], prev.length)
    if (applyToString(set, prev) === next) return set
  }
  return diffChange(prev, next)
}

interface LogEntry {
  rev: number
  changes: ChangeSet
}

export interface PreparedEdit {
  seq: number
  changes: ChangeSet
  log: LogEntry[]
  /** Document text once the edit is applied. */
  text: string
}

/** Document side. */
export class SyncHost {
  rev = 0
  ack = 0
  private log: LogEntry[] = []

  constructor(
    readonly epoch: number,
    public text: string
  ) {}

  /** Rebases an editor edit onto the current text. Null when edits were lost and a reset is needed. */
  prepare(edit: EditPayload): PreparedEdit | null {
    if (edit.epoch !== this.epoch || edit.seq !== this.ack + 1) return null
    try {
      let changes = ChangeSet.fromJSON(edit.changes)
      const log = this.log
        .filter((entry) => entry.rev > edit.rev)
        .map((entry) => {
          const rebased = { rev: entry.rev, changes: entry.changes.map(changes, true) }
          changes = changes.map(entry.changes)
          return rebased
        })
      if (changes.length !== this.text.length) return null
      return { seq: edit.seq, changes, log, text: applyToString(changes, this.text) }
    } catch {
      return null
    }
  }

  commit(prepared: PreparedEdit): void {
    this.text = prepared.text
    this.log = prepared.log
    this.ack = prepared.seq
  }

  /** Records a change made outside the editor and returns the message for the editor. */
  external(next: string, reported?: readonly TextChange[]): ExternalPayload {
    const changes = changeBetween(this.text, next, reported)
    this.text = next
    this.rev += 1
    this.log.push({ rev: this.rev, changes })
    return { epoch: this.epoch, rev: this.rev, ack: this.ack, changes: changes.toJSON() }
  }
}

/** Editor side. */
export class SyncClient {
  private seq = 0
  private rev = 0
  private pending: Array<{ seq: number; changes: ChangeSet }> = []
  private held: ChangeSet | null = null

  constructor(readonly epoch: number) {}

  /** Keeps an edit back; it is sent together with the next one, or by `release`. */
  hold(changes: ChangeSet): void {
    this.held = this.held ? this.held.compose(changes) : changes
  }

  release(): EditPayload | null {
    return this.held && this.local(ChangeSet.empty(this.held.newLength))
  }

  local(edit: ChangeSet): EditPayload {
    const changes = this.held ? this.held.compose(edit) : edit
    this.held = null
    this.seq += 1
    this.pending.push({ seq: this.seq, changes })
    return { epoch: this.epoch, seq: this.seq, rev: this.rev, changes: changes.toJSON() }
  }

  ack(seq: number): void {
    this.pending = this.pending.filter((p) => p.seq > seq)
  }

  /** Returns the outside change rebased onto what the editor shows now. */
  remote(message: ExternalPayload): ChangeSet {
    this.ack(message.ack)
    let changes = ChangeSet.fromJSON(message.changes)
    this.pending = this.pending.map((p) => {
      const rebased = { seq: p.seq, changes: p.changes.map(changes) }
      changes = changes.map(p.changes, true)
      return rebased
    })
    if (this.held) {
      const held = this.held
      this.held = held.map(changes)
      changes = changes.map(held, true)
    }
    this.rev = message.rev
    return changes
  }
}

/**
 * Merges guests' edits into the host's open document during a live session. Guests' edits reach
 * the document after a short delay; anything the host types meanwhile is merged, not overwritten.
 */
export class HostFileMerge {
  /** Text shared with guests: `base` plus everything not yet written to the document. */
  private shared: string
  private waiting: ChangeSet
  private writing: ChangeSet | null = null

  constructor(public base: string) {
    this.shared = base
    this.waiting = ChangeSet.empty(base.length)
  }

  get busy(): boolean {
    return this.writing !== null
  }

  get hasPending(): boolean {
    return !this.waiting.empty
  }

  guestEdited(nextShared: string): void {
    this.waiting = this.waiting.compose(diffChange(this.shared, nextShared))
    this.shared = nextShared
  }

  /** Returns the new shared text, or null when this was our own write arriving. */
  documentChanged(next: string, reported?: readonly TextChange[]): string | null {
    if (this.writing && applyToString(this.writing, this.base) === next) {
      this.base = next
      this.writing = null
      return null
    }
    let edit = changeBetween(this.base, next, reported)
    if (this.writing) {
      const writing = this.writing.map(edit, true)
      edit = edit.map(this.writing)
      this.writing = writing
    }
    const waiting = this.waiting.map(edit, true)
    edit = edit.map(this.waiting)
    this.waiting = waiting
    this.base = next
    this.shared = applyToString(edit, this.shared)
    return this.shared
  }

  /** Changes to write to the document now. */
  beginWrite(): TextChange[] {
    this.writing = this.waiting
    this.waiting = ChangeSet.empty(this.shared.length)
    return changesToList(this.writing)
  }

  /** Call once the write settles; a refused write goes back to waiting. */
  endWrite(applied: boolean): void {
    if (!this.writing) return
    this.waiting = applied ? diffChange(this.base, this.shared) : this.writing.compose(this.waiting)
    this.writing = null
  }
}
