import { x25519 } from '@noble/curves/ed25519.js'
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js'
import * as Y from 'yjs'
import type { HostToWebviewMessage, LiveSessionPeer, WebviewToHostMessage } from '../shared/messages'

const PROTOCOL_INFO = new TextEncoder().encode('writex-live-pq-v1')
const PEER_COLORS = ['#2f6fdb', '#c25a12', '#8a44c4', '#1f8a5b', '#c2337a', '#0f7f8f']

function ytextKey(relPath: string, entry: string): string {
  return relPath === entry ? 'document' : `file:${relPath}`
}

function toBase64(bytes: Uint8Array): string {
  let bin = ''
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i])
  return btoa(bin)
}

function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

function buildNonce(dirByte: number, seq: number): Uint8Array {
  const nonce = new Uint8Array(12)
  nonce[0] = dirByte
  const view = new DataView(nonce.buffer)
  view.setBigUint64(4, BigInt(seq), false)
  return nonce
}

class BrowserPqChannel {
  private sendSeq = 0
  private recvSeq = 0

  constructor(
    private readonly sendKey: CryptoKey,
    private readonly recvKey: CryptoKey
  ) {}

  async encryptJson(payload: Record<string, unknown>): Promise<{ type: 'enc'; seq: number; ct: string }> {
    const seq = this.sendSeq++
    const nonce = buildNonce(2, seq)
    const aad = new TextEncoder().encode(`writex-live-pq-v1:2:${seq}`)
    const plain = new TextEncoder().encode(JSON.stringify(payload))
    const ctBuf = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: nonce as BufferSource, additionalData: aad as BufferSource },
      this.sendKey,
      plain as BufferSource
    )
    return { type: 'enc', seq, ct: toBase64(new Uint8Array(ctBuf)) }
  }

  async decryptJson(frame: { type: string; seq: number; ct: string }): Promise<Record<string, unknown>> {
    if (frame.type !== 'enc' || frame.seq !== this.recvSeq) {
      throw new Error('Invalid or out-of-order encrypted frame')
    }
    const nonce = buildNonce(1, frame.seq)
    const aad = new TextEncoder().encode(`writex-live-pq-v1:1:${frame.seq}`)
    const ctBytes = fromBase64(frame.ct)
    const plainBuf = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: nonce as BufferSource, additionalData: aad as BufferSource },
      this.recvKey,
      ctBytes as BufferSource
    )
    this.recvSeq++
    return JSON.parse(new TextDecoder().decode(plainBuf)) as Record<string, unknown>
  }
}

async function completeBrowserHandshake(
  hello: { salt: string; hostX25519Pub: string; hostMlKemPub: string },
  pskToken: string
): Promise<{ guestX25519Pub: string; mlkemCipherText: string; channel: BrowserPqChannel }> {
  const salt = fromBase64(hello.salt)
  const hostX25519Pub = fromBase64(hello.hostX25519Pub)
  const hostMlKemPub = fromBase64(hello.hostMlKemPub)

  const guestSecret = x25519.utils.randomSecretKey()
  const guestPub = x25519.getPublicKey(guestSecret)
  const x25519Shared = x25519.getSharedSecret(guestSecret, hostX25519Pub)
  guestSecret.fill(0)

  const { cipherText, sharedSecret: mlkemShared } = ml_kem768.encapsulate(hostMlKemPub)
  const pskBytes = new TextEncoder().encode(pskToken)
  const ikm = new Uint8Array(pskBytes.length + x25519Shared.length + mlkemShared.length)
  ikm.set(pskBytes, 0)
  ikm.set(x25519Shared, pskBytes.length)
  ikm.set(mlkemShared, pskBytes.length + x25519Shared.length)

  const baseKey = await crypto.subtle.importKey('raw', ikm as BufferSource, 'HKDF', false, ['deriveBits'])
  const bits = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: 'HKDF', hash: 'SHA-256', salt: salt as BufferSource, info: PROTOCOL_INFO as BufferSource },
      baseKey,
      512
    )
  )
  ikm.fill(0)
  x25519Shared.fill(0)
  mlkemShared.fill(0)

  const hostToGuest = await crypto.subtle.importKey(
    'raw',
    bits.slice(0, 32) as BufferSource,
    'AES-GCM',
    false,
    ['decrypt']
  )
  const guestToHost = await crypto.subtle.importKey(
    'raw',
    bits.slice(32, 64) as BufferSource,
    'AES-GCM',
    false,
    ['encrypt']
  )
  bits.fill(0)

  return {
    guestX25519Pub: toBase64(guestPub),
    mlkemCipherText: toBase64(cipherText),
    channel: new BrowserPqChannel(guestToHost, hostToGuest),
  }
}

// ---------------------------------------------------------------------------
// Shim acquireVsCodeApi BEFORE webview.js loads so the real WriTeX canvas runs in-browser

let guestState: Record<string, unknown> = {}
let ws: WebSocket | null = null
let pqChannel: BrowserPqChannel | null = null
let sendChain: Promise<void> = Promise.resolve()
const ydoc = new Y.Doc()
let docVersion = 1
let pdfToken: string | undefined
let entryFile = ''
let activeFile = ''
let sharedFiles: string[] = []
let sharedFolderName: string | undefined
let sharedScope: 'file' | 'folder' = 'file'
let hostName = 'Host'
let guestRole: 'editor' | 'suggest' = 'editor'
let guestAuthor = { id: 'G', name: 'Guest' }
let currentPeers: LiveSessionPeer[] = []
let pendingInitPayload: HostToWebviewMessage[] = []
let webviewReady = false

function activeYText(): Y.Text {
  return ydoc.getText(ytextKey(activeFile || entryFile, entryFile))
}

function renderFilesSidebar(): void {
  const aside = document.getElementById('wx-guest-files')
  if (!aside) return
  if (sharedFiles.length <= 1) {
    aside.classList.add('hidden')
    aside.textContent = ''
    return
  }
  aside.classList.remove('hidden')
  aside.textContent = ''

  const title = document.createElement('div')
  title.className = 'wx-gf-title'
  title.textContent = sharedFolderName ? `Folder · ${sharedFolderName}/` : 'Folder Files'
  aside.appendChild(title)

  for (const file of sharedFiles) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = `wx-gf-item${file === activeFile ? ' active' : ''}`
    btn.title = file
    btn.addEventListener('click', () => switchGuestFile(file))

    const name = document.createElement('span')
    name.className = 'wx-gf-name'
    name.textContent = file
    btn.appendChild(name)

    const here = currentPeers.filter((p) => p.activeFile === file)
    if (here.length > 0) {
      const dots = document.createElement('span')
      dots.className = 'wx-gf-dots'
      for (const p of here) {
        const dot = document.createElement('span')
        dot.className = 'wx-gf-dot'
        dot.style.background = PEER_COLORS[p.color % PEER_COLORS.length]
        dot.title = p.name
        dots.appendChild(dot)
      }
      btn.appendChild(dots)
    }

    aside.appendChild(btn)
  }
}

function pushGuestLiveState(): void {
  emitToWebview({
    type: 'liveState',
    state: {
      mode: 'guest',
      fileName: activeFile || entryFile || 'document.tex',
      hostName,
      role: guestRole,
      scope: sharedScope,
      folderName: sharedFolderName,
      files: sharedFiles,
      activeFile,
      peers: currentPeers,
    },
  })
  renderFilesSidebar()
}

function switchGuestFile(relPath: string): void {
  if (!sharedFiles.includes(relPath) || relPath === activeFile) return
  activeFile = relPath
  docVersion += 1
  emitToWebview({
    type: 'init',
    text: activeYText().toString(),
    version: docVersion,
    settings: {
      fontFamily: 'serif',
      pageMaxWidth: 780,
      showLineNumbers: false,
      showToolbar: true,
      reviewAuthor: guestAuthor,
    },
  })
  if (guestRole === 'suggest') {
    emitToWebview({ type: 'setSuggesting', on: true })
  }
  pushGuestLiveState()
  sendEncrypted({ type: 'awareness', cursor: 0, anchor: 0, file: activeFile })
}

function emitToWebview(msg: HostToWebviewMessage): void {
  if (!webviewReady) {
    pendingInitPayload.push(msg)
    return
  }
  window.dispatchEvent(new MessageEvent('message', { data: msg }))
}

function sendEncrypted(payload: Record<string, unknown>): void {
  if (!ws || ws.readyState !== WebSocket.OPEN || !pqChannel) return
  const socket = ws
  const chan = pqChannel
  sendChain = sendChain.then(async () => {
    if (socket.readyState !== WebSocket.OPEN) return
    const frame = await chan.encryptJson(payload)
    socket.send(JSON.stringify(frame))
  })
}

function applyLocalDiffToYjs(nextText: string): void {
  const target = activeYText()
  const current = target.toString()
  if (current === nextText) return
  let prefix = 0
  const minLen = Math.min(current.length, nextText.length)
  while (prefix < minLen && current.charCodeAt(prefix) === nextText.charCodeAt(prefix)) prefix++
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
    if (origin === 'browser-edit') {
      sendEncrypted({ type: 'yjs_update', update: toBase64(update) })
    }
  }
  ydoc.on('update', onUpdate)
  try {
    ydoc.transact(() => {
      if (oldEnd > prefix) target.delete(prefix, oldEnd - prefix)
      if (newEnd > prefix) target.insert(prefix, nextText.slice(prefix, newEnd))
    }, 'browser-edit')
  } finally {
    ydoc.off('update', onUpdate)
  }
}

;(window as unknown as { acquireVsCodeApi: () => unknown }).acquireVsCodeApi = () => ({
  getState: () => guestState,
  setState: (s: Record<string, unknown>) => {
    guestState = s
  },
  postMessage: (msg: WebviewToHostMessage) => {
    if (msg.type === 'ready') {
      webviewReady = true
      for (const queued of pendingInitPayload) {
        window.dispatchEvent(new MessageEvent('message', { data: queued }))
      }
      pendingInitPayload = []
      return
    }
    if (msg.type === 'edit') {
      let next = activeYText().toString()
      const sorted = [...msg.changes].sort((a, b) => b.from - a.from)
      for (const ch of sorted) {
        next = next.slice(0, ch.from) + ch.insert + next.slice(ch.to)
      }
      docVersion = msg.version
      applyLocalDiffToYjs(next)
      return
    }
    if (msg.type === 'selection') {
      sendEncrypted({ type: 'awareness', cursor: msg.head, anchor: msg.anchor, file: activeFile })
      return
    }
    if (msg.type === 'openInclude') {
      const cleaned = msg.target.replace(/^\.\//, '')
      const candidate = cleaned.endsWith('.tex') ? cleaned : `${cleaned}.tex`
      if (sharedFiles.includes(candidate)) {
        switchGuestFile(candidate)
      }
      return
    }
    if (msg.type === 'resolveResource') {
      if (pdfToken && sharedScope === 'folder') {
        const cleaned = msg.path.replace(/^\.\//, '')
        emitToWebview({
          type: 'resourceResolved',
          requestId: msg.requestId,
          path: msg.path,
          uri: `/project-asset?path=${encodeURIComponent(cleaned)}&t=${encodeURIComponent(pdfToken)}`,
        })
      } else {
        emitToWebview({
          type: 'resourceResolved',
          requestId: msg.requestId,
          path: msg.path,
          error: 'Asset unavailable in single-file session',
        })
      }
      return
    }
    if (msg.type === 'runCommand' && (msg.command === 'buildPdf' || msg.command === 'viewPdf')) {
      if (pdfToken) {
        window.open(`/session.pdf?t=${encodeURIComponent(pdfToken)}`, '_blank', 'noopener')
      }
      return
    }
    if (msg.type === 'liveAction' && msg.action === 'stop') {
      ws?.close(1000, 'Guest left')
      location.reload()
    } else if (msg.type === 'liveAction' && msg.action === 'switchFile' && msg.file) {
      switchGuestFile(msg.file)
    }
  },
})

// ---------------------------------------------------------------------------
// Guest Gate UI (1-field name prompt -> PQ handshake -> Host Admit -> WriTeX Canvas)

window.addEventListener('DOMContentLoaded', () => {
  const gate = document.getElementById('wx-guest-gate')
  const form = document.getElementById('wx-gate-form') as HTMLFormElement | null
  const nameInput = document.getElementById('wx-guest-name') as HTMLInputElement | null
  const submitBtn = document.getElementById('wx-gate-submit') as HTMLButtonElement | null
  const statusEl = document.getElementById('wx-gate-status')
  if (!gate || !form || !nameInput || !submitBtn || !statusEl) return

  const token = window.location.hash.replace(/^#/, '').trim()
  if (!token) {
    statusEl.textContent = 'Missing session token in link (#token). Ask the host for the full join link.'
    statusEl.classList.add('err')
    submitBtn.disabled = true
    return
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault()
    const displayName = nameInput.value.trim()
    if (!displayName) return

    submitBtn.disabled = true
    statusEl.classList.remove('err')
    statusEl.textContent = 'Establishing post-quantum encrypted connection…'

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
    const socket = new WebSocket(`${proto}//${window.location.host}`)
    ws = socket

    socket.addEventListener('error', () => {
      statusEl.textContent = 'Could not connect to host session.'
      statusEl.classList.add('err')
      submitBtn.disabled = false
    })

    socket.addEventListener('close', (ev) => {
      if (!gate.classList.contains('hidden')) {
        statusEl.textContent = ev.reason || 'Connection closed by host.'
        statusEl.classList.add('err')
        submitBtn.disabled = false
      } else {
        emitToWebview({ type: 'liveState', state: { mode: 'idle' } })
        gate.classList.remove('hidden')
        statusEl.textContent = ev.reason || 'Live session ended.'
        submitBtn.disabled = false
      }
    })

    socket.addEventListener('message', (ev) => {
      void (async () => {
        let envelope: Record<string, unknown>
        try {
          envelope = JSON.parse(String(ev.data)) as Record<string, unknown>
        } catch {
          return
        }

        if (!pqChannel) {
          if (envelope.type !== 'hello') return
          const hs = await completeBrowserHandshake(
            envelope as { salt: string; hostX25519Pub: string; hostMlKemPub: string },
            token
          )
          pqChannel = hs.channel
          const encAuth = await pqChannel.encryptJson({
            type: 'auth',
            token,
            name: displayName,
            isBrowserGuest: true,
          })
          socket.send(
            JSON.stringify({
              type: 'pq_auth',
              guestX25519Pub: hs.guestX25519Pub,
              mlkemCipherText: hs.mlkemCipherText,
              encAuth,
            })
          )
          return
        }

        const msg = await pqChannel.decryptJson(
          envelope as { type: string; seq: number; ct: string }
        )

        if (msg.type === 'waiting_approval') {
          statusEl.textContent = 'Waiting for the host to admit you…'
          return
        }

        if (msg.type === 'denied') {
          statusEl.textContent = String(msg.reason ?? 'Host declined your join request.')
          statusEl.classList.add('err')
          submitBtn.disabled = false
          return
        }

        if (msg.type === 'admitted' && typeof msg.state === 'string') {
          Y.applyUpdate(ydoc, fromBase64(msg.state), 'remote-init')
          pdfToken = typeof msg.pdfToken === 'string' ? msg.pdfToken : undefined
          guestRole = msg.role === 'suggest' ? 'suggest' : 'editor'
          hostName = String(msg.hostName ?? 'Host')
          sharedScope = msg.scope === 'folder' ? 'folder' : 'file'
          sharedFolderName = typeof msg.folderName === 'string' ? msg.folderName : undefined
          entryFile = String(msg.entryFile ?? msg.fileName ?? 'document.tex')
          activeFile = entryFile
          sharedFiles =
            Array.isArray(msg.files) && msg.files.length > 0 ? msg.files.map(String) : [entryFile]
          guestAuthor = {
            id: String(msg.assignedAuthorId ?? 'G'),
            name: String(msg.assignedName ?? displayName),
          }
          currentPeers = Array.isArray(msg.peers) ? (msg.peers as LiveSessionPeer[]) : []
          gate.classList.add('hidden')

          emitToWebview({
            type: 'init',
            text: activeYText().toString(),
            version: docVersion,
            settings: {
              fontFamily: 'serif',
              pageMaxWidth: 780,
              showLineNumbers: false,
              showToolbar: true,
              reviewAuthor: guestAuthor,
            },
          })
          pushGuestLiveState()
          if (guestRole === 'suggest') {
            emitToWebview({ type: 'setSuggesting', on: true })
          }
          sendEncrypted({ type: 'awareness', cursor: 0, anchor: 0, file: activeFile })
          return
        }

        if (msg.type === 'yjs_update' && typeof msg.update === 'string') {
          const prevActive = activeYText().toString()
          Y.applyUpdate(ydoc, fromBase64(msg.update), 'remote-update')
          const nextActive = activeYText().toString()
          if (nextActive !== prevActive) {
            docVersion += 1
            emitToWebview({
              type: 'externalUpdate',
              text: nextActive,
              version: docVersion,
            })
          }
          return
        }

        if (msg.type === 'peers' && Array.isArray(msg.peers)) {
          currentPeers = msg.peers as LiveSessionPeer[]
          pushGuestLiveState()
          return
        }

        if (msg.type === 'awareness' && typeof msg.cursor === 'number') {
          const peerId = String(msg.peerId ?? '')
          const peerFile = typeof msg.file === 'string' ? msg.file : undefined
          if (peerFile && activeFile && peerFile !== activeFile) {
            emitToWebview({ type: 'removeRemoteCursor', peerId })
            return
          }
          emitToWebview({
            type: 'remoteCursor',
            peerId,
            authorId: String(msg.authorId ?? ''),
            name: String(msg.name ?? ''),
            color: typeof msg.color === 'number' ? msg.color : 1,
            cursor: msg.cursor,
            anchor: typeof msg.anchor === 'number' ? msg.anchor : msg.cursor,
            file: peerFile,
          })
          return
        }

        if (msg.type === 'peer_left' && typeof msg.peerId === 'string') {
          emitToWebview({ type: 'removeRemoteCursor', peerId: msg.peerId })
        }
      })()
    })
  })
})
