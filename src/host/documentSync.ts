import { type EditPayload, type PreparedEdit, SyncHost, changesToList } from '../shared/editSync'
import type { HostToWebviewMessage, TextChange } from '../shared/messages'

export interface DocumentPort {
  /** Current LF-normalized document text. */
  getText(): string
  /** Applies non-overlapping LF-offset changes; false when the document refused them. */
  apply(changes: TextChange[]): Promise<boolean>
  post(message: HostToWebviewMessage): void
  /** The document would not take the user's typing (e.g. a read-only file). */
  onRefused(): void
}

const MAX_REFUSALS = 3

/** Connects one visual editor to its text document. */
export class DocumentSync {
  private epoch = 0
  private host: SyncHost
  private writing: PreparedEdit | null = null
  private queue: Promise<void> = Promise.resolve()

  constructor(private readonly port: DocumentPort) {
    this.host = new SyncHost(0, port.getText())
  }

  /** Starts over with a freshly loaded editor, after edits already on their way are saved. */
  start(send: (text: string, epoch: number) => void): void {
    this.enqueue(async () => {
      this.host = new SyncHost(++this.epoch, this.port.getText())
      send(this.host.text, this.epoch)
    })
  }

  editorChanged(edit: EditPayload): void {
    this.enqueue(() => this.applyEdit(edit))
  }

  /** Call for every change event of the document, including those caused by `apply`. */
  documentChanged(reported?: readonly TextChange[]): void {
    const text = this.port.getText()
    if (this.writing && text === this.writing.text) {
      this.commit(this.writing)
      return
    }
    if (text === this.host.text) return
    // An edit being written was prepared for the old text; it is prepared again after it fails
    this.writing = null
    this.port.post({ type: 'externalUpdate', ...this.host.external(text, reported) })
  }

  private enqueue(job: () => Promise<void>): void {
    this.queue = this.queue.then(job).catch((err) => {
      console.error('[WriTeX] Failed to sync edit:', err)
      this.writing = null
      this.reset()
    })
  }

  private commit(prepared: PreparedEdit): void {
    this.host.commit(prepared)
    this.writing = null
    this.port.post({ type: 'editAck', epoch: this.host.epoch, ack: prepared.seq })
  }

  /** Makes the editor show exactly what the document contains. */
  private reset(): void {
    this.host = new SyncHost(++this.epoch, this.port.getText())
    this.port.post({ type: 'syncReset', epoch: this.epoch, text: this.host.text })
  }

  private async applyEdit(edit: EditPayload): Promise<void> {
    if (edit.epoch !== this.host.epoch) return
    let refusals = 0
    while (refusals < MAX_REFUSALS) {
      const rev = this.host.rev
      const prepared = this.host.prepare(edit)
      if (!prepared) {
        this.reset()
        return
      }
      if (prepared.text === this.host.text) {
        this.commit(prepared)
        return
      }
      this.writing = prepared
      const applied = await this.port.apply(changesToList(prepared.changes))
      if (this.host.ack >= edit.seq) return
      if (this.port.getText() === prepared.text && this.host.text !== prepared.text) {
        this.commit(prepared)
        return
      }
      this.writing = null
      if (applied) {
        // Written, but not as planned: trust the document
        this.reset()
        return
      }
      // A document that changed meanwhile refuses the old edit; only count other refusals
      if (this.host.rev === rev) refusals += 1
    }
    this.reset()
    this.port.onRefused()
  }
}
