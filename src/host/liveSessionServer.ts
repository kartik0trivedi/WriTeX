import { randomBytes, timingSafeEqual } from 'node:crypto'
import * as os from 'node:os'
import * as Y from 'yjs'
import { WebSocket, WebSocketServer } from 'ws'
import {
  type CollaboratorRecord,
  type PeerEditStats,
  type PeerRole,
  formatCoAuthoredBy,
  resolvePeerIdentity,
} from '../shared/collaborators'
import {
  type EncryptedFrame,
  type HostHandshakeState,
  type PqChannel,
  completeHostHandshake,
  createHostHandshake,
} from '../shared/pqCrypto'

export interface ConnectedPeerInfo {
  peerId: string
  authorId: string
  name: string
  email?: string
  role: PeerRole
  color: number
  isKnown: boolean
}

export interface ApprovalRequest {
  peerId: string
  suggestedAuthorId: string
  name: string
  email?: string
  color: number
  isKnown: boolean
  defaultRole: PeerRole
}

export interface LiveSessionServerOptions {
  /** Initial `.tex` document text (LF-normalized). */
  initialText: string
  /** Document display name (e.g. `paper.tex`). */
  fileName: string
  /** Host's own author identity. */
  hostAuthor: { id: string; name: string; email?: string }
  /** Known collaborators from `.writex/collaborators.json`. */
  collaborators?: readonly CollaboratorRecord[]
  /** Existing `\definechangesauthor` entries from the `.tex` preamble. */
  preambleAuthors?: ReadonlyArray<{ id: string; name?: string }>
  /** Bind `127.0.0.1` (default) or `0.0.0.0` (LAN/Tailscale). */
  bindAddress?: '127.0.0.1' | '0.0.0.0'
  /** Max simultaneous guests (default 5). */
  maxPeers?: number
  /** Idle auto-shutdown in ms (default 2 hours). */
  idleTimeoutMs?: number
  /** Host Admit / Deny callback. */
  onApprovalRequest: (req: ApprovalRequest) => Promise<PeerRole | 'deny'>
  /** Called whenever a remote peer mutates the Yjs document. */
  onRemoteDocChange: (newText: string, peer: ConnectedPeerInfo) => void
  /** Called whenever a remote peer updates its cursor/selection. */
  onPeerAwareness?: (cursor: {
    peerId: string
    authorId: string
    name: string
    color: number
    cursor: number
    anchor: number
  }) => void
  /** Called whenever the admitted peer roster changes. */
  onPeersChanged?: (peers: ConnectedPeerInfo[]) => void
  /** Called whenever the session auto-closes due to idle timeout. */
  onIdleClose?: () => void
}

export interface ParsedJoinCode {
  wsUrl: string
  token: string
}

export function parseJoinCode(raw: string): ParsedJoinCode | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const hashIdx = trimmed.indexOf('#')
  if (hashIdx < 0) return null
  const base = trimmed.slice(0, hashIdx).trim()
  const token = trimmed.slice(hashIdx + 1).trim()
  if (!token || token.length < 16) return null

  if (base.startsWith('writex-live://')) {
    return { wsUrl: `ws://${base.slice('writex-live://'.length)}`, token }
  }
  if (base.startsWith('ws://') || base.startsWith('wss://')) {
    return { wsUrl: base, token }
  }
  if (base.startsWith('https://')) {
    return { wsUrl: `wss://${base.slice('https://'.length)}`, token }
  }
  if (base.startsWith('http://')) {
    return { wsUrl: `ws://${base.slice('http://'.length)}`, token }
  }
  return null
}

function getLanIpv4(): string {
  const nets = os.networkInterfaces()
  for (const list of Object.values(nets)) {
    if (!list) continue
    for (const net of list) {
      if (net.family === 'IPv4' && !net.internal) return net.address
    }
  }
  return '127.0.0.1'
}

function safeTokenEqual(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, 'utf8')
  const b = Buffer.from(expected, 'utf8')
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

function findSectionNearOffset(text: string, offset: number): string | null {
  const before = text.slice(0, Math.max(0, Math.min(text.length, offset)))
  const re = /\\(?:chapter|section|subsection)\*?\{([^}\n]+)\}/g
  let last: string | null = null
  let m: RegExpExecArray | null
  while ((m = re.exec(before)) !== null) {
    last = m[1].trim()
  }
  return last
}

interface InternalPeer {
  socket: WebSocket
  channel: PqChannel
  info: ConnectedPeerInfo
  admitted: boolean
  stats: PeerEditStats
}

/**
 * Server-side enforcement for `role === 'suggest'`: checks that the edited span
 * introduces or modifies a `changes`-package review mark (`\added`, `\deleted`,
 * `\replaced`, `\highlight`, `\comment`, `\definechangesauthor`, `\usepackage{changes}`)
 * rather than silently rewriting plain body prose.
 */
export function isAllowedSuggestEdit(prevText: string, nextText: string): boolean {
  if (prevText === nextText) return true
  let prefix = 0
  const minLen = Math.min(prevText.length, nextText.length)
  while (prefix < minLen && prevText.charCodeAt(prefix) === nextText.charCodeAt(prefix)) {
    prefix++
  }
  let prevEnd = prevText.length
  let nextEnd = nextText.length
  while (
    prevEnd > prefix &&
    nextEnd > prefix &&
    prevText.charCodeAt(prevEnd - 1) === nextText.charCodeAt(nextEnd - 1)
  ) {
    prevEnd--
    nextEnd--
  }
  const inserted = nextText.slice(prefix, nextEnd)
  const deleted = prevText.slice(prefix, prevEnd)
  const reviewCmdRe = /\\(?:added|deleted|replaced|highlight|comment|definechangesauthor)\b|\\usepackage(?:\[[^\]]*\])?\{changes\}/
  if (reviewCmdRe.test(inserted) || reviewCmdRe.test(deleted)) return true

  const ctxStart = Math.max(0, prefix - 160)
  const ctxEnd = Math.min(nextText.length, nextEnd + 40)
  const surrounding = nextText.slice(ctxStart, ctxEnd)
  return reviewCmdRe.test(surrounding)
}

const MAX_FRAME_BYTES = 1024 * 1024 // 1 MB
const MAX_DOC_CHARS = 5 * 1024 * 1024 // 5 MB
const MAX_AUTH_FAILS_PER_MIN = 5

/**
 * Host-side embedded WebSocket + Yjs CRDT server.
 * Security invariants:
 * - Loopback (`127.0.0.1`) by default
 * - 256-bit random token verified via `timingSafeEqual` in first WS frame (never URL query)
 * - Per-IP auth failure rate limiting
 * - Host Admit / Deny gate before any document state is sent
 * - Single `.tex` document scope only (zero filesystem access)
 */
export class LiveSessionServer {
  readonly token: string
  readonly ydoc: Y.Doc
  readonly ytext: Y.Text
  private wss: WebSocketServer | null = null
  private port = 0
  private readonly peers = new Map<string, InternalPeer>()
  private readonly authFailures = new Map<string, number[]>()
  private readonly maxPeers: number
  private readonly bindAddress: '127.0.0.1' | '0.0.0.0'
  private readonly idleTimeoutMs: number
  private idleTimer: ReturnType<typeof setTimeout> | null = null
  private closed = false

  constructor(private readonly opts: LiveSessionServerOptions) {
    this.token = randomBytes(32).toString('base64url')
    this.bindAddress = opts.bindAddress ?? '127.0.0.1'
    this.maxPeers = opts.maxPeers ?? 5
    this.idleTimeoutMs = opts.idleTimeoutMs ?? 2 * 60 * 60 * 1000
    this.ydoc = new Y.Doc()
    this.ytext = this.ydoc.getText('document')
    this.ydoc.transact(() => {
      this.ytext.insert(0, opts.initialText)
    }, 'host-init')
  }

  getPort(): number {
    return this.port
  }

  getJoinCode(): string {
    const host = this.bindAddress === '0.0.0.0' ? getLanIpv4() : '127.0.0.1'
    return `writex-live://${host}:${this.port}#${this.token}`
  }

  getConnectedPeers(): ConnectedPeerInfo[] {
    const out: ConnectedPeerInfo[] = []
    for (const peer of this.peers.values()) {
      if (peer.admitted) out.push(peer.info)
    }
    return out
  }

  getEditStats(): PeerEditStats[] {
    const out: PeerEditStats[] = []
    for (const peer of this.peers.values()) {
      if (peer.stats.charsInserted > 0 || peer.stats.charsDeleted > 0) {
        out.push({ ...peer.stats, sectionsTouched: [...peer.stats.sectionsTouched] })
      }
    }
    return out
  }

  getCoAuthoredBy(): string {
    return formatCoAuthoredBy(
      Array.from(this.peers.values())
        .filter((p) => p.admitted)
        .map((p) => ({ name: p.info.name, email: p.info.email }))
    )
  }

  async start(): Promise<void> {
    if (this.wss) return
    await new Promise<void>((resolve, reject) => {
      const server = new WebSocketServer({
        host: this.bindAddress,
        port: 0,
        maxPayload: MAX_FRAME_BYTES,
      })
      server.once('error', reject)
      server.once('listening', () => {
        const addr = server.address()
        if (addr && typeof addr === 'object') {
          this.port = addr.port
        }
        this.wss = server
        this.resetIdleTimer()
        resolve()
      })
      server.on('connection', (socket, req) => {
        const ip = req.socket.remoteAddress ?? 'unknown'
        this.handleConnection(socket, ip)
      })
    })
  }

  /**
   * Applies a Host-side edit (from VS Code) into the authoritative Y.Doc and broadcasts
   * the minimal Yjs binary delta to all admitted peers.
   */
  applyHostText(nextText: string): void {
    if (this.closed) return
    const current = this.ytext.toString()
    if (current === nextText) return

    // Compute minimal prefix/suffix diff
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
      if (origin === 'host-edit') {
        this.broadcastJson({
          type: 'yjs_update',
          update: Buffer.from(update).toString('base64'),
          authorId: this.opts.hostAuthor.id,
        })
      }
    }
    this.ydoc.on('update', onUpdate)
    try {
      this.ydoc.transact(() => {
        if (oldEnd > prefix) this.ytext.delete(prefix, oldEnd - prefix)
        if (newEnd > prefix) this.ytext.insert(prefix, nextText.slice(prefix, newEnd))
      }, 'host-edit')
    } finally {
      this.ydoc.off('update', onUpdate)
    }
    this.resetIdleTimer()
  }

  /** Broadcasts the Host's cursor/selection awareness to all admitted guests. */
  broadcastHostAwareness(cursor: number, anchor: number): void {
    if (this.closed) return
    this.broadcastJson({
      type: 'awareness',
      peerId: 'host',
      authorId: this.opts.hostAuthor.id,
      name: this.opts.hostAuthor.name,
      color: 0,
      cursor,
      anchor,
    })
  }

  kickPeer(peerId: string): boolean {
    const peer = this.peers.get(peerId)
    if (!peer) return false
    try {
      this.sendEncrypted(peer, { type: 'kicked', reason: 'Removed by host' })
      peer.socket.close(4003, 'Removed by host')
    } catch {
      // ignore close errors
    }
    peer.channel.destroy()
    this.peers.delete(peerId)
    this.notifyPeersChanged()
    return true
  }

  async stop(): Promise<{ stats: PeerEditStats[]; coAuthoredBy: string }> {
    const summary = {
      stats: this.getEditStats(),
      coAuthoredBy: this.getCoAuthoredBy(),
    }
    this.closed = true
    if (this.idleTimer) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
    for (const peer of this.peers.values()) {
      try {
        this.sendEncrypted(peer, { type: 'session_ended' })
        peer.socket.close(1000, 'Session ended by host')
      } catch {
        // ignore
      }
      peer.channel.destroy()
    }
    this.peers.clear()
    if (this.wss) {
      const server = this.wss
      this.wss = null
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
    return summary
  }

  private resetIdleTimer(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    if (this.idleTimeoutMs <= 0 || this.closed) return
    this.idleTimer = setTimeout(() => {
      void this.stop().then(() => this.opts.onIdleClose?.())
    }, this.idleTimeoutMs)
  }

  private isRateLimited(ip: string): boolean {
    const now = Date.now()
    const recent = (this.authFailures.get(ip) ?? []).filter((t) => now - t < 60_000)
    this.authFailures.set(ip, recent)
    return recent.length >= MAX_AUTH_FAILS_PER_MIN
  }

  private recordAuthFailure(ip: string): void {
    const now = Date.now()
    const recent = (this.authFailures.get(ip) ?? []).filter((t) => now - t < 60_000)
    recent.push(now)
    this.authFailures.set(ip, recent)
  }

  private handleConnection(socket: WebSocket, ip: string): void {
    if (this.closed) {
      socket.close(1001, 'Session closed')
      return
    }
    if (this.isRateLimited(ip)) {
      socket.close(4029, 'Too many failed authentication attempts')
      return
    }
    if (this.peers.size >= this.maxPeers) {
      socket.close(4028, 'Session is full')
      return
    }

    const peerId = randomBytes(8).toString('hex')
    let authed = false
    let handshake: HostHandshakeState | null = createHostHandshake()

    // Send ephemeral hybrid X25519 + ML-KEM-768 public keys immediately
    socket.send(JSON.stringify({ type: 'hello', ...handshake.hello }))

    // Require PQ-encrypted auth frame within 10 seconds
    const authTimeout = setTimeout(() => {
      if (!authed) {
        if (handshake) {
          handshake.secretMlKem.fill(0)
          handshake = null
        }
        socket.close(4001, 'Authentication timeout')
      }
    }, 10_000)

    socket.on('message', (raw) => {
      if (this.closed) return
      let envelope: Record<string, unknown>
      try {
        envelope = JSON.parse(raw.toString('utf8')) as Record<string, unknown>
      } catch {
        socket.close(4000, 'Invalid JSON')
        return
      }

      if (!authed) {
        if (
          !handshake ||
          envelope.type !== 'pq_auth' ||
          typeof envelope.guestX25519Pub !== 'string' ||
          typeof envelope.mlkemCipherText !== 'string' ||
          typeof envelope.encAuth !== 'object' ||
          envelope.encAuth === null
        ) {
          this.recordAuthFailure(ip)
          socket.close(4001, 'Hybrid post-quantum authentication required')
          return
        }

        let channel: PqChannel
        let msg: Record<string, unknown>
        try {
          channel = completeHostHandshake(
            handshake,
            envelope.guestX25519Pub,
            envelope.mlkemCipherText,
            this.token
          )
          handshake = null
          msg = channel.decryptJson(envelope.encAuth as EncryptedFrame)
        } catch {
          handshake = null
          this.recordAuthFailure(ip)
          socket.close(4001, 'Invalid session token or handshake')
          return
        }

        if (msg.type !== 'auth' || typeof msg.token !== 'string' || !safeTokenEqual(msg.token, this.token)) {
          channel.destroy()
          this.recordAuthFailure(ip)
          socket.close(4001, 'Invalid session token')
          return
        }
        authed = true
        clearTimeout(authTimeout)

        const activeIds = new Set<string>([this.opts.hostAuthor.id])
        const usedColors = new Set<number>([0])
        for (const p of this.peers.values()) {
          activeIds.add(p.info.authorId)
          usedColors.add(p.info.color)
        }

        const resolved = resolvePeerIdentity(
          {
            name: typeof msg.name === 'string' ? msg.name : 'Guest',
            email: typeof msg.email === 'string' ? msg.email : undefined,
            preferredId: typeof msg.preferredId === 'string' ? msg.preferredId : undefined,
            isBrowserGuest: Boolean(msg.isBrowserGuest),
          },
          this.opts.collaborators ?? [],
          this.opts.preambleAuthors ?? [],
          activeIds,
          usedColors
        )

        const peerRecord: InternalPeer = {
          socket,
          channel,
          admitted: false,
          info: {
            peerId,
            authorId: resolved.id,
            name: resolved.name,
            email: resolved.email,
            role: resolved.defaultRole,
            color: resolved.color,
            isKnown: resolved.isKnown,
          },
          stats: {
            id: resolved.id,
            name: resolved.name,
            email: resolved.email,
            charsInserted: 0,
            charsDeleted: 0,
            sectionsTouched: [],
          },
        }
        this.peers.set(peerId, peerRecord)
        this.sendEncrypted(peerRecord, { type: 'waiting_approval' })

        void this.opts
          .onApprovalRequest({
            peerId,
            suggestedAuthorId: resolved.id,
            name: resolved.name,
            email: resolved.email,
            color: resolved.color,
            isKnown: resolved.isKnown,
            defaultRole: resolved.defaultRole,
          })
          .then((decision) => {
            if (this.closed || socket.readyState !== WebSocket.OPEN) {
              peerRecord.channel.destroy()
              this.peers.delete(peerId)
              return
            }
            if (decision === 'deny') {
              this.sendEncrypted(peerRecord, { type: 'denied', reason: 'Host declined join request' })
              peerRecord.channel.destroy()
              this.peers.delete(peerId)
              socket.close(4003, 'Denied by host')
              return
            }
            peerRecord.info.role = decision
            peerRecord.admitted = true
            const fullState = Buffer.from(Y.encodeStateAsUpdate(this.ydoc)).toString('base64')
            this.sendEncrypted(peerRecord, {
              type: 'admitted',
              peerId,
              fileName: this.opts.fileName,
              hostName: this.opts.hostAuthor.name,
              role: decision,
              assignedAuthorId: peerRecord.info.authorId,
              assignedName: peerRecord.info.name,
              color: peerRecord.info.color,
              state: fullState,
              peers: this.getConnectedPeers(),
            })
            this.notifyPeersChanged()
          })
          .catch(() => {
            peerRecord.channel.destroy()
            this.peers.delete(peerId)
            socket.close(1011, 'Approval error')
          })
        return
      }

      const peer = this.peers.get(peerId)
      if (!peer || !peer.admitted) return

      let msg: Record<string, unknown>
      try {
        msg = peer.channel.decryptJson(envelope as unknown as EncryptedFrame)
      } catch {
        peer.channel.destroy()
        this.peers.delete(peerId)
        socket.close(4002, 'Decryption or replay check failed')
        this.notifyPeersChanged()
        return
      }
      this.resetIdleTimer()

      if (msg.type === 'yjs_update' && typeof msg.update === 'string') {
        const bytes = Buffer.from(msg.update, 'base64')
        if (bytes.length > MAX_FRAME_BYTES) return
        const prevLen = this.ytext.length
        const prevText = this.ytext.toString()

        // Enforce suggest-only role on a scratch clone before mutating authoritative Y.Doc
        if (peer.info.role === 'suggest') {
          const probe = new Y.Doc()
          Y.applyUpdate(probe, Y.encodeStateAsUpdate(this.ydoc))
          try {
            Y.applyUpdate(probe, bytes)
          } catch {
            return
          }
          const candidateText = probe.getText('document').toString()
          if (!isAllowedSuggestEdit(prevText, candidateText)) {
            this.sendEncrypted(peer, {
              type: 'rejected_edit',
              reason: 'Suggest-only role cannot edit prose directly',
            })
            return
          }
        }

        try {
          Y.applyUpdate(this.ydoc, bytes, peerId)
        } catch {
          return
        }

        const nextText = this.ytext.toString()
        if (nextText.length > MAX_DOC_CHARS) {
          socket.close(4009, 'Document size limit exceeded')
          return
        }

        const delta = nextText.length - prevLen
        if (delta > 0) peer.stats.charsInserted += delta
        else if (delta < 0) peer.stats.charsDeleted += Math.abs(delta)

        let diffPos = 0
        const minL = Math.min(prevText.length, nextText.length)
        while (diffPos < minL && prevText.charCodeAt(diffPos) === nextText.charCodeAt(diffPos)) {
          diffPos++
        }
        const sec = findSectionNearOffset(nextText, diffPos)
        if (sec && !peer.stats.sectionsTouched.includes(sec)) {
          peer.stats.sectionsTouched.push(sec)
        }

        this.broadcastJson(
          {
            type: 'yjs_update',
            update: msg.update,
            authorId: peer.info.authorId,
          },
          peerId
        )
        this.opts.onRemoteDocChange(nextText, peer.info)
        return
      }

      if (msg.type === 'awareness' && typeof msg.cursor === 'number') {
        const cursorPayload = {
          peerId,
          authorId: peer.info.authorId,
          name: peer.info.name,
          color: peer.info.color,
          cursor: msg.cursor,
          anchor: typeof msg.anchor === 'number' ? msg.anchor : msg.cursor,
        }
        this.opts.onPeerAwareness?.(cursorPayload)
        this.broadcastJson({ type: 'awareness', ...cursorPayload }, peerId)
      }
    })

    socket.on('close', () => {
      clearTimeout(authTimeout)
      if (handshake) {
        handshake.secretMlKem.fill(0)
        handshake = null
      }
      const existing = this.peers.get(peerId)
      if (existing) {
        existing.channel.destroy()
        this.peers.delete(peerId)
        this.notifyPeersChanged()
      }
    })
  }

  private sendEncrypted(peer: InternalPeer, payload: Record<string, unknown>): void {
    if (peer.socket.readyState !== WebSocket.OPEN) return
    peer.socket.send(JSON.stringify(peer.channel.encryptJson(payload)))
  }

  private broadcastJson(payload: Record<string, unknown>, excludePeerId?: string): void {
    for (const [id, peer] of this.peers.entries()) {
      if (id === excludePeerId || !peer.admitted) continue
      this.sendEncrypted(peer, payload)
    }
  }

  private notifyPeersChanged(): void {
    const list = this.getConnectedPeers()
    this.broadcastJson({ type: 'peers', peers: list })
    this.opts.onPeersChanged?.(list)
  }
}
