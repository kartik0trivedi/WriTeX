/**
 * Visual Git Diff overlay for CodeMirror 6.
 * Renders word-level additions (green highlight), inline deleted-text pills (red strikethrough),
 * and left-gutter change bars against any Git ref (`HEAD`, branch, or commit) without modifying
 * the underlying `.tex` or `.typ` source.
 */
import {
  type EditorState,
  type Extension,
  type Range,
  StateEffect,
  StateField,
} from '@codemirror/state'
import { Decoration, type DecorationSet, EditorView, WidgetType } from '@codemirror/view'
import { type GitDiffHunk, computeGitDiffHunks } from '../../shared/gitVisualDiff'

export interface GitDiffState {
  ref: string
  baseText: string
  hunks: GitDiffHunk[]
}

export const setGitDiffBaseEffect = StateEffect.define<{
  ref: string
  baseText: string
} | null>()

class GitDeletedWidget extends WidgetType {
  constructor(
    readonly text: string,
    readonly ref: string
  ) {
    super()
  }

  eq(other: GitDeletedWidget): boolean {
    return other.text === this.text && other.ref === this.ref
  }

  toDOM(): HTMLElement {
    const span = document.createElement('span')
    span.className = 'wx-git-deleted'
    const compact = this.text.replace(/\s+/g, ' ').trim()
    span.textContent = compact.length > 90 ? `${compact.slice(0, 87)}…` : compact
    span.title = `Deleted since ${this.ref}: ${compact}`
    return span
  }

  ignoreEvent(): boolean {
    return false
  }
}

export const gitDiffStateField = StateField.define<GitDiffState | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) {
      if (e.is(setGitDiffBaseEffect)) {
        if (!e.value) return null
        return {
          ref: e.value.ref,
          baseText: e.value.baseText,
          hunks: computeGitDiffHunks(e.value.baseText, tr.state.doc.toString()),
        }
      }
    }
    if (value && tr.docChanged) {
      return {
        ...value,
        hunks: computeGitDiffHunks(value.baseText, tr.state.doc.toString()),
      }
    }
    return value
  },
})

export function getGitDiffState(state: EditorState): GitDiffState | null {
  return state.field(gitDiffStateField, false) ?? null
}

function buildGitDiffDecorations(state: EditorState): DecorationSet {
  const diff = getGitDiffState(state)
  if (!diff || diff.hunks.length === 0) return Decoration.none

  const ranges: Range<Decoration>[] = []
  const markedLines = new Set<number>()
  const docLen = state.doc.length

  for (const hunk of diff.hunks) {
    const from = Math.max(0, Math.min(docLen, hunk.curFrom))
    const to = Math.max(from, Math.min(docLen, hunk.curTo))

    const lineStart = state.doc.lineAt(from).from
    if (!markedLines.has(lineStart)) {
      markedLines.add(lineStart)
      ranges.push(Decoration.line({ class: 'wx-git-bar' }).range(lineStart))
    }

    if (hunk.deletedText.trim().length > 0) {
      ranges.push(
        Decoration.widget({
          widget: new GitDeletedWidget(hunk.deletedText, diff.ref),
          side: -1,
        }).range(from)
      )
    }

    if (from < to) {
      ranges.push(
        Decoration.mark({
          class: 'wx-git-added',
          attributes: { title: `Added since ${diff.ref}` },
        }).range(from, to)
      )
    }
  }

  return Decoration.set(ranges, true)
}

const gitDiffDecorationsField = StateField.define<DecorationSet>({
  create: (state) => buildGitDiffDecorations(state),
  update(prev, tr) {
    if (
      tr.docChanged ||
      tr.effects.some((e) => e.is(setGitDiffBaseEffect))
    ) {
      return buildGitDiffDecorations(tr.state)
    }
    return prev
  },
  provide: (field) => EditorView.decorations.from(field),
})

export function gitDiffOverlay(): Extension {
  return [gitDiffStateField, gitDiffDecorationsField]
}
