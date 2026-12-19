import { type Extension, type Range, StateEffect, StateField } from '@codemirror/state'
import { Decoration, type DecorationSet, EditorView, WidgetType } from '@codemirror/view'

export interface RemoteCursorState {
  peerId: string
  authorId: string
  name: string
  color: number
  cursor: number
  anchor: number
}

export const setRemoteCursorEffect = StateEffect.define<RemoteCursorState>()
export const removeRemoteCursorEffect = StateEffect.define<string>()
export const clearRemoteCursorsEffect = StateEffect.define<void>()

class RemoteCaretWidget extends WidgetType {
  constructor(
    readonly name: string,
    readonly color: number
  ) {
    super()
  }

  eq(other: RemoteCaretWidget): boolean {
    return other.name === this.name && other.color === this.color
  }

  toDOM(): HTMLElement {
    const caret = document.createElement('span')
    caret.className = `wx-remote-caret wx-rv-a${this.color % 6}`
    caret.setAttribute('aria-hidden', 'true')
    const label = document.createElement('span')
    label.className = 'wx-remote-label'
    label.textContent = this.name
    caret.appendChild(label)
    return caret
  }

  ignoreEvent(): boolean {
    return true
  }
}

interface RemoteCursorMap {
  peers: Map<string, RemoteCursorState>
  decorations: DecorationSet
}

function buildRemoteDecos(docLen: number, peers: Map<string, RemoteCursorState>): DecorationSet {
  if (peers.size === 0) return Decoration.none
  const ranges: Range<Decoration>[] = []
  for (const peer of peers.values()) {
    const pos = Math.max(0, Math.min(docLen, peer.cursor))
    const anchor = Math.max(0, Math.min(docLen, peer.anchor))
    const from = Math.min(pos, anchor)
    const to = Math.max(pos, anchor)
    if (to > from) {
      ranges.push(
        Decoration.mark({ class: `wx-remote-sel wx-rv-a${peer.color % 6}` }).range(from, to)
      )
    }
    ranges.push(
      Decoration.widget({
        widget: new RemoteCaretWidget(peer.name, peer.color),
        side: 1,
      }).range(pos)
    )
  }
  return Decoration.set(ranges, true)
}

const remoteCursorsField = StateField.define<RemoteCursorMap>({
  create() {
    return { peers: new Map(), decorations: Decoration.none }
  },
  update(prev, tr) {
    let changed = false
    let nextPeers = prev.peers

    if (tr.docChanged && prev.peers.size > 0) {
      nextPeers = new Map()
      for (const [id, peer] of prev.peers.entries()) {
        nextPeers.set(id, {
          ...peer,
          cursor: tr.changes.mapPos(peer.cursor, 1),
          anchor: tr.changes.mapPos(peer.anchor, 1),
        })
      }
      changed = true
    }

    for (const effect of tr.effects) {
      if (effect.is(clearRemoteCursorsEffect)) {
        if (nextPeers.size > 0) {
          nextPeers = new Map()
          changed = true
        }
      } else if (effect.is(removeRemoteCursorEffect)) {
        if (nextPeers.has(effect.value)) {
          if (nextPeers === prev.peers) nextPeers = new Map(prev.peers)
          nextPeers.delete(effect.value)
          changed = true
        }
      } else if (effect.is(setRemoteCursorEffect)) {
        if (nextPeers === prev.peers) nextPeers = new Map(prev.peers)
        nextPeers.set(effect.value.peerId, effect.value)
        changed = true
      }
    }

    if (!changed) return prev
    return {
      peers: nextPeers,
      decorations: buildRemoteDecos(tr.state.doc.length, nextPeers),
    }
  },
  provide: (field) => EditorView.decorations.from(field, (s) => s.decorations),
})

export function remoteCursorsExtension(): Extension {
  return remoteCursorsField
}
