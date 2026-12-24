import * as Y from 'yjs'
import { WebSocket } from 'ws'
import type { PeerRole } from '../shared/collaborators'
import { ytextKeyForLiveFile } from '../shared/liveFolder'
import {
  type EncryptedFrame,
  type HostHelloPayload,
  type PqChannel,
  completeGuestHandshake,
} from '../shared/pqCrypto'
import type { StyleRulePack } from '../shared/styleRules'
import { type ConnectedPeerInfo, parseJoinCode } from './liveSessionServer'

export interface RemoteCursorInfo {
  peerId: string
  authorId: string
  name: string
  color: number
  cursor: number
  anchor: number
  file?: string
}

export interface AdmittedSessionInfo {
  peerId: string
  fileName: string
  hostName: string
  role: PeerRole
  assignedAuthorId: string
  assignedName: string
  color: number
  initialText: string
  peers: ConnectedPeerInfo[]
  scope: 'file' | 'folder'
  folderName?: string
  entryFile: string
  files: string[]
  styleRules?: StyleRulePack
}

export interface LiveSessionClientOptions {
  joinCode: string
  name: string
  email?: string
  preferredId?: string
  onWaitingApproval?: () => void
  onRemoteDocChange: (text: string, filePath?: string) => void
  onAwareness?: (cursor: RemoteCursorInfo) => void
  onPeerLeft?: (peerId: string) => void
  onPeersChanged?: (peers: ConnectedPeerInfo[]) => void
  onDisconnected?: (reason: string) => void
  /** The host refused an edit; the text has been set back to the host's. */
  onEditRejected?: (reason: string) => void
}

/**
 * Guest-side WebSocket + Yjs client for joining a Host's WriTeX Live Session.
 */
export class LiveSessionClient {
  ydoc: Y.Doc
  ytext: Y.Text
  private ws: WebSocket | null = null
  private channel: PqChannel | null = null
  private admittedInfo: AdmittedSessionInfo | null = null
  private assetReqSeq = 0
  private readonly pendingAssets = new Map<
    string,
    {
      mime: string
      total: number
      chunks: Array<Buffer | undefined>
      received: number
      resolve: (res: { mime: string; data: Buffer }) => void
      reject: (err: Error) => void
    }
  >()
  private closed = false

  constructor(private readonly opts: LiveSessionClientOptions) {
    this.ydoc = new Y.Doc()
    this.ytext = this.ydoc.getText('document')
  }

  getAdmittedInfo(): AdmittedSessionInfo | null {
    return this.admittedInfo
  }

  getFileText(relPath: string): string {
    const entry = this.admittedInfo?.entryFile ?? this.admittedInfo?.fileName ?? ''
    return this.ydoc.getText(ytextKeyForLiveFile(relPath, entry)).toString()
  }

  async connect(): Promise<AdmittedSessionInfo> {
    const parsed = parseJoinCode(this.opts.joinCode)
    if (!parsed) {
      throw new Error('Invalid join code. Expected writex-live://<host>:<port>#<token>')
    }

    return new Promise<AdmittedSessionInfo>((resolve, reject) => {
      let settled = false
      const ws = new WebSocket(parsed.wsUrl)
      this.ws = ws

      ws.once('error', (err) => {
        if (!settled) {
          settled = true
          reject(err)
        }
      })

      ws.on('message', (raw) => {
        let envelope: Record<string, unknown>
        try {
          envelope = JSON.parse(raw.toString('utf8')) as Record<string, unknown>
        } catch {
          return
        }

        // Step 1: Receive Host's ephemeral X25519 + ML-KEM-768 hello, encapsulate & send encrypted auth
        if (!this.channel) {
          if (
            envelope.type !== 'hello' ||
            typeof envelope.salt !== 'string' ||
            typeof envelope.hostX25519Pub !== 'string' ||
            typeof envelope.hostMlKemPub !== 'string'
          ) {
            ws.close(4001, 'Expected PQ hello')
            return
          }
          const hs = completeGuestHandshake(envelope as unknown as HostHelloPayload, parsed.token)
          this.channel = hs.channel
          const encAuth = this.channel.encryptJson({
            type: 'auth',
            token: parsed.token,
            name: this.opts.name,
            email: this.opts.email,
            preferredId: this.opts.preferredId,
          })
          ws.send(
            JSON.stringify({
              type: 'pq_auth',
              guestX25519Pub: hs.guestX25519Pub,
              mlkemCipherText: hs.mlkemCipherText,
              encAuth,
            })
          )
          return
        }

        let msg: Record<string, unknown>
        try {
          msg = this.channel.decryptJson(envelope as unknown as EncryptedFrame)
        } catch {
          ws.close(4002, 'Decryption failed')
          return
        }

        if (msg.type === 'waiting_approval') {
          this.opts.onWaitingApproval?.()
          return
        }

        if (msg.type === 'denied') {
          const reason = typeof msg.reason === 'string' ? msg.reason : 'Denied by host'
          if (!settled) {
            settled = true
            reject(new Error(reason))
          }
          return
        }

        if (msg.type === 'admitted' && typeof msg.state === 'string') {
          const bytes = Buffer.from(msg.state, 'base64')
          Y.applyUpdate(this.ydoc, bytes, 'remote-init')
          const fileName = String(msg.fileName ?? 'session.tex')
          const entryFile = typeof msg.entryFile === 'string' ? msg.entryFile : fileName
          const files =
            Array.isArray(msg.files) && msg.files.length > 0
              ? msg.files.map(String)
              : [entryFile]
          const info: AdmittedSessionInfo = {
            peerId: String(msg.peerId ?? ''),
            fileName,
            hostName: String(msg.hostName ?? 'Host'),
            role: msg.role === 'suggest' ? 'suggest' : 'editor',
            assignedAuthorId: String(msg.assignedAuthorId ?? 'G'),
            assignedName: String(msg.assignedName ?? this.opts.name),
            color: typeof msg.color === 'number' ? msg.color : 1,
            initialText: this.ytext.toString(),
            peers: Array.isArray(msg.peers) ? (msg.peers as ConnectedPeerInfo[]) : [],
            scope: msg.scope === 'folder' ? 'folder' : 'file',
            folderName: typeof msg.folderName === 'string' ? msg.folderName : undefined,
            entryFile,
            files,
            styleRules: msg.styleRules as StyleRulePack | undefined,
          }
          this.admittedInfo = info
          if (!settled) {
            settled = true
            resolve(info)
          }
          return
        }

        if (msg.type === 'yjs_update' && typeof msg.update === 'string') {
          const bytes = Buffer.from(msg.update, 'base64')
          const files = this.admittedInfo?.files ?? ['']
          const prevTexts = new Map<string, string>()
          for (const relPath of files) {
            prevTexts.set(relPath, this.getFileText(relPath))
          }
          Y.applyUpdate(this.ydoc, bytes, 'remote-update')
          for (const relPath of files) {
            const nextText = this.getFileText(relPath)
            if (nextText !== prevTexts.get(relPath)) {
              this.opts.onRemoteDocChange(nextText, relPath || undefined)
            }
          }
          return
        }

        if (msg.type === 'rejected_edit' && typeof msg.state === 'string') {
          const files = this.admittedInfo?.files ?? ['']
          const prevTexts = new Map(files.map((f) => [f, this.getFileText(f)]))
          this.ydoc = new Y.Doc()
          this.ytext = this.ydoc.getText('document')
          Y.applyUpdate(this.ydoc, Buffer.from(msg.state, 'base64'), 'remote-init')
          ws.send(JSON.stringify(this.channel.encryptJson({ type: 'resynced' })))
          for (const relPath of files) {
            const nextText = this.getFileText(relPath)
            if (nextText !== prevTexts.get(relPath)) {
              this.opts.onRemoteDocChange(nextText, relPath || undefined)
            }
          }
          this.opts.onEditRejected?.(String(msg.reason ?? 'The host refused that edit.'))
          return
        }

        if (msg.type === 'awareness' && typeof msg.cursor === 'number') {
          this.opts.onAwareness?.({
            peerId: String(msg.peerId ?? ''),
            authorId: String(msg.authorId ?? ''),
            name: String(msg.name ?? ''),
            color: typeof msg.color === 'number' ? msg.color : 1,
            cursor: msg.cursor,
            anchor: typeof msg.anchor === 'number' ? msg.anchor : msg.cursor,
            file: typeof msg.file === 'string' ? msg.file : undefined,
          })
          return
        }

        if (msg.type === 'asset_chunk' && typeof msg.requestId === 'string') {
          const pending = this.pendingAssets.get(msg.requestId)
          if (!pending) return
          const index = typeof msg.index === 'number' ? msg.index : 0
          const total = typeof msg.total === 'number' ? msg.total : 1
          const chunk = typeof msg.data === 'string' ? Buffer.from(msg.data, 'base64') : Buffer.alloc(0)
          if (typeof msg.mime === 'string') pending.mime = msg.mime
          pending.total = total
          if (!pending.chunks[index]) {
            pending.chunks[index] = chunk
            pending.received += 1
          }
          if (pending.received >= pending.total) {
            this.pendingAssets.delete(msg.requestId)
            const merged = Buffer.concat(pending.chunks.filter((c): c is Buffer => Boolean(c)))
            pending.resolve({ mime: pending.mime, data: merged })
          }
          return
        }

        if (msg.type === 'asset_error' && typeof msg.requestId === 'string') {
          const pending = this.pendingAssets.get(msg.requestId)
          if (pending) {
            this.pendingAssets.delete(msg.requestId)
            pending.reject(new Error(String(msg.error ?? 'Asset unavailable')))
          }
          return
        }

        if (msg.type === 'peer_left' && typeof msg.peerId === 'string') {
          this.opts.onPeerLeft?.(msg.peerId)
          return
        }

        if (msg.type === 'peers' && Array.isArray(msg.peers)) {
          this.opts.onPeersChanged?.(msg.peers as ConnectedPeerInfo[])
          return
        }

        if (msg.type === 'kicked' || msg.type === 'session_ended') {
          const reason =
            msg.type === 'kicked' ? 'Removed from session by host' : 'Live session ended by host'
          this.opts.onDisconnected?.(reason)
        }
      })

      ws.on('close', (_code, reasonBuf) => {
        const reason = reasonBuf?.toString('utf8') || 'Disconnected from live session'
        this.rejectPendingAssets(reason)
        if (!settled) {
          settled = true
          reject(new Error(reason))
        } else if (!this.closed) {
          this.opts.onDisconnected?.(reason)
        }
      })
    })
  }

  /** Applies a local guest edit into the Y.Doc and sends the minimal Yjs delta to the Host. */
  applyLocalText(nextText: string, relPath?: string): void {
    if (this.closed || !this.ws || this.ws.readyState !== WebSocket.OPEN) return
    const entry = this.admittedInfo?.entryFile ?? this.admittedInfo?.fileName ?? ''
    const targetYText = relPath
      ? this.ydoc.getText(ytextKeyForLiveFile(relPath, entry))
      : this.ytext
    const current = targetYText.toString()
    if (current === nextText) return

    let prefix = 0
    const minLen = Math.min(current.length, nextText.length)
    while (prefix < minLen && current.charCodeAt(prefix) === nextText.charCodeAt(prefix)) {
      prefix++
    }
    let oldEnd = current.length
    let newEnd = nextText.length
    while (
      oldEnd > prefix &&
      newEnd > prefix &&
      current.charCodeAt(oldEnd - 1) === nextText.charCodeAt(newEnd - 1)
    ) {
      oldEnd--
      newEnd--
    }

    const onUpdate = (update: Uint8Array, origin: unknown) => {
      if (origin === 'guest-edit' && this.ws?.readyState === WebSocket.OPEN && this.channel) {
        this.ws.send(
          JSON.stringify(
            this.channel.encryptJson({
              type: 'yjs_update',
              update: Buffer.from(update).toString('base64'),
            })
          )
        )
      }
    }
    this.ydoc.on('update', onUpdate)
    try {
      this.ydoc.transact(() => {
        if (oldEnd > prefix) targetYText.delete(prefix, oldEnd - prefix)
        if (newEnd > prefix) targetYText.insert(prefix, nextText.slice(prefix, newEnd))
      }, 'guest-edit')
    } finally {
      this.ydoc.off('update', onUpdate)
    }
  }

  sendAwareness(cursor: number, anchor: number, file?: string): void {
    if (this.closed || !this.ws || this.ws.readyState !== WebSocket.OPEN || !this.channel) return
    this.ws.send(
      JSON.stringify(
        this.channel.encryptJson({
          type: 'awareness',
          cursor,
          anchor,
          ...(file ? { file } : {}),
        })
      )
    )
  }

  sendEnsureReviewSetup(): void {
    if (this.closed || !this.ws || this.ws.readyState !== WebSocket.OPEN || !this.channel) return
    this.ws.send(JSON.stringify(this.channel.encryptJson({ type: 'ensure_review_setup' })))
  }

  /** Fetches a compiled PDF or shared Folder figure over the PQ-encrypted WebSocket channel. */
  fetchAsset(kind: 'pdf' | 'figure', relPath?: string): Promise<{ mime: string; data: Buffer }> {
    if (this.closed || !this.ws || this.ws.readyState !== WebSocket.OPEN || !this.channel) {
      return Promise.reject(new Error('Not connected to live session'))
    }
    const requestId = `asset-${++this.assetReqSeq}`
    return new Promise((resolve, reject) => {
      this.pendingAssets.set(requestId, {
        mime: kind === 'pdf' ? 'application/pdf' : 'application/octet-stream',
        total: 0,
        chunks: [],
        received: 0,
        resolve,
        reject,
      })
      this.ws!.send(
        JSON.stringify(
          this.channel!.encryptJson({
            type: 'fetch_asset',
            requestId,
            kind,
            ...(relPath ? { path: relPath } : {}),
          })
        )
      )
    })
  }

  private rejectPendingAssets(reason: string): void {
    for (const [, pending] of this.pendingAssets) {
      pending.reject(new Error(reason))
    }
    this.pendingAssets.clear()
  }

  disconnect(): void {
    this.closed = true
    this.rejectPendingAssets('Guest left session')
    this.channel?.destroy()
    this.channel = null
    if (this.ws) {
      try {
        this.ws.close(1000, 'Guest left session')
      } catch {
        // ignore
      }
      this.ws = null
    }
  }
}
