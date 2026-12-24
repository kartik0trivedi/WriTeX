import { ChangeSet } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { DocumentSync } from '../src/host/documentSync'
import {
  type ExternalPayload,
  HostFileMerge,
  SyncClient,
  SyncHost,
  applyToString,
  changesToList,
  diffChange,
} from '../src/shared/editSync'
import type { HostToWebviewMessage, TextChange } from '../src/shared/messages'

/** Repeatable random numbers. */
function random(seed: number) {
  let s = seed
  return (n: number) => {
    s = (s * 1103515245 + 12345) % 2147483648
    return Math.floor((s / 2147483648) * n)
  }
}

const splice = (text: string, c: TextChange) => text.slice(0, c.from) + c.insert + text.slice(c.to)

/** A document and an editor joined by queues that the test delivers when it likes. */
class World {
  toEditor: HostToWebviewMessage[] = []
  toHost: Array<ReturnType<SyncClient['local']>> = []
  writes: Array<() => void> = []
  client = new SyncClient(0)
  screen = ''
  readOnly = false
  refusals = 0
  private version = 0
  sync: DocumentSync

  constructor(public file: string) {
    this.sync = new DocumentSync({
      getText: () => this.file,
      apply: (changes) => {
        const version = this.version
        return new Promise((resolve) => {
          this.writes.push(() => {
            // VS Code refuses an edit that was prepared for an older version of the document
            if (this.readOnly || version !== this.version) return resolve(false)
            const set = ChangeSet.of(changes, this.file.length)
            this.version += 1
            this.file = applyToString(set, this.file)
            this.sync.documentChanged(changes)
            resolve(true)
          })
        })
      },
      post: (m) => this.toEditor.push(m),
      onRefused: () => {
        this.refusals += 1
      },
    })
    this.sync.start((text, epoch) => {
      this.toEditor.push({ type: 'init', text, epoch } as HostToWebviewMessage)
    })
  }

  type(change: TextChange) {
    const set = ChangeSet.of(change, this.screen.length)
    this.screen = applyToString(set, this.screen)
    this.toHost.push(this.client.local(set))
  }

  outside(change: TextChange) {
    this.version += 1
    this.file = splice(this.file, change)
    this.sync.documentChanged([change])
  }

  deliverToEditor() {
    const m = this.toEditor.shift()
    if (!m) return
    if (m.type === 'init' || m.type === 'syncReset') {
      this.client = new SyncClient(m.epoch)
      this.screen = m.text
    } else if (m.type === 'externalUpdate' && m.epoch === this.client.epoch) {
      this.screen = applyToString(this.client.remote(m as ExternalPayload), this.screen)
    } else if (m.type === 'editAck' && m.epoch === this.client.epoch) this.client.ack(m.ack)
  }

  deliverToHost() {
    const m = this.toHost.shift()
    if (m) this.sync.editorChanged(m)
  }

  async settle() {
    for (let i = 0; i < 400; i++) {
      this.deliverToHost()
      this.writes.shift()?.()
      this.deliverToEditor()
      await tick()
    }
  }
}

const tick = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve()
}

async function open(text: string) {
  const w = new World(text)
  await tick()
  w.deliverToEditor()
  return w
}

describe('keeping the editor and the file identical', () => {
  it('keeps typing in place when the file changes while keystrokes are on the way', async () => {
    const w = await open('alpha beta')
    w.outside({ from: 0, to: 0, insert: 'NEW ' })
    w.type({ from: 5, to: 5, insert: 'X' })
    w.type({ from: 6, to: 6, insert: 'Y' })
    await w.settle()
    expect(w.file).toBe('NEW alphaXY beta')
    expect(w.screen).toBe(w.file)
  })

  it('writes again when the file changes while an edit is being written', async () => {
    const w = await open('alpha beta')
    w.type({ from: 5, to: 5, insert: 'X' })
    w.deliverToHost()
    await tick()
    expect(w.writes).toHaveLength(1)
    w.outside({ from: 0, to: 0, insert: 'NEW ' })
    await w.settle()
    expect(w.file).toBe('NEW alphaX beta')
    expect(w.screen).toBe(w.file)
  })

  it('shows the file again, and says so, when the file cannot be changed', async () => {
    const w = await open('alpha beta')
    w.readOnly = true
    w.type({ from: 5, to: 5, insert: 'X' })
    await w.settle()
    expect(w.refusals).toBe(1)
    expect(w.screen).toBe('alpha beta')
    w.readOnly = false
    w.type({ from: 0, to: 0, insert: 'Z' })
    await w.settle()
    expect(w.file).toBe('Zalpha beta')
    expect(w.screen).toBe(w.file)
  })

  it('ends up identical, with nothing typed lost, for random interleavings', async () => {
    for (let seed = 1; seed <= 400; seed++) {
      const rnd = random(seed)
      const w = await open('one two three\nfour five')
      const typed: string[] = []
      for (let step = 0; step < 40; step++) {
        const action = rnd(6)
        if (action < 2) {
          const mine = action === 0
          const length = mine ? w.screen.length : w.file.length
          const from = rnd(length + 1)
          const insert = String.fromCharCode((mine ? 0x4e00 : 0x3b1) + step)
          // Insertions only, so every character must survive
          if (mine) w.type({ from, to: from, insert })
          else w.outside({ from, to: from, insert })
          typed.push(insert)
        } else if (action === 2) w.deliverToHost()
        else if (action === 3) w.deliverToEditor()
        else w.writes.shift()?.()
        await tick()
      }
      await w.settle()
      expect(w.screen, `seed ${seed}`).toBe(w.file)
      for (const ch of typed) expect(w.file.split(ch), `seed ${seed}`).toHaveLength(2)
      expect(w.refusals).toBe(0)
    }
  })

  it('ends up identical when both sides also delete', async () => {
    for (let seed = 1; seed <= 400; seed++) {
      const rnd = random(seed + 5000)
      const w = await open('one two three\nfour five')
      const edit = (length: number, ch: string) => {
        const from = rnd(length + 1)
        return { from, to: Math.min(length, from + rnd(5)), insert: rnd(2) ? ch : '' }
      }
      for (let step = 0; step < 40; step++) {
        const action = rnd(6)
        if (action === 0) w.type(edit(w.screen.length, 'm'))
        else if (action === 1) w.outside(edit(w.file.length, 'o'))
        else if (action === 2) w.deliverToHost()
        else if (action === 3) w.deliverToEditor()
        else w.writes.shift()?.()
        await tick()
      }
      await w.settle()
      expect(w.screen, `seed ${seed}`).toBe(w.file)
    }
  })
})

describe('merging guests and host in a live session', () => {
  it('keeps both when the host types before a guest edit is written', () => {
    const merge = new HostFileMerge('alpha beta')
    merge.guestEdited('alpha beta guest')
    expect(merge.documentChanged('HOST alpha beta')).toBe('HOST alpha beta guest')
    const [change] = merge.beginWrite()
    const next = splice('HOST alpha beta', change)
    expect(next).toBe('HOST alpha beta guest')
    expect(merge.documentChanged(next)).toBeNull()
    merge.endWrite(true)
    expect(merge.hasPending).toBe(false)
  })

  it('keeps every edit for random interleavings, including refused writes', () => {
    for (let seed = 1; seed <= 2000; seed++) {
      const rnd = random(seed)
      let file = 'one two three'
      let shared = file
      const merge = new HostFileMerge(file)
      const typed: string[] = []
      let write: { text: string; changes: TextChange[] } | null = null
      const finishWrite = () => {
        if (!write) return
        const applied = write.text === file
        if (applied) {
          file = applyToString(ChangeSet.of(write.changes, file.length), file)
          const result = merge.documentChanged(file, write.changes)
          expect(result).toBeNull()
        }
        merge.endWrite(applied)
        write = null
      }
      const insertInto = (text: string, base: number, step: number) => {
        const at = rnd(text.length + 1)
        const ch = String.fromCharCode(base + step)
        typed.push(ch)
        return text.slice(0, at) + ch + text.slice(at)
      }
      for (let step = 0; step < 30; step++) {
        const action = rnd(4)
        if (action === 0) {
          shared = insertInto(shared, 0x4e00, step)
          merge.guestEdited(shared)
        } else if (action === 1) {
          file = insertInto(file, 0x3b1, step)
          shared = merge.documentChanged(file) ?? shared
        } else if (action === 2 && !write && merge.hasPending) {
          write = { text: file, changes: merge.beginWrite() }
        } else finishWrite()
      }
      finishWrite()
      while (merge.hasPending) {
        write = { text: file, changes: merge.beginWrite() }
        finishWrite()
      }
      expect(file, `seed ${seed}`).toBe(shared)
      for (const ch of typed) expect(file.split(ch), `seed ${seed}`).toHaveLength(2)
    }
  })
})

describe('diffChange', () => {
  it('finds the smallest replacement and moves positions with it', () => {
    const change = diffChange('one two three', 'one big two three')
    expect(changesToList(change)).toEqual([{ from: 4, to: 4, insert: 'big ' }])
    expect(change.mapPos(8)).toBe(12)
    expect(diffChange('same', 'same').empty).toBe(true)
  })
})

describe('edits held back while text is being composed', () => {
  it('are sent as one edit that already includes outside changes', () => {
    const host = new SyncHost(1, 'one two')
    const client = new SyncClient(1)
    let screen = 'one two'
    const type = (from: number, to: number, insert: string) => {
      const set = ChangeSet.of({ from, to, insert }, screen.length)
      screen = applyToString(set, screen)
      return set
    }
    client.hold(type(3, 3, '´'))
    screen = applyToString(client.remote(host.external('zero one two')), screen)
    client.hold(type(8, 9, 'é'))
    const sent = client.local(type(9, 9, '!'))
    const prepared = host.prepare(sent)!
    host.commit(prepared)
    expect(host.text).toBe('zero oneé! two')
    expect(screen).toBe(host.text)
    expect(client.release()).toBeNull()
  })
})
