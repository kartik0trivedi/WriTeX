import { x25519 } from '@noble/curves/ed25519.js'
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js'
import * as Y from 'yjs'
import { detectDialectFromPath } from '../shared/dialect'
import { SyncHost } from '../shared/editSync'
import { extractLabels, parseBibtex } from '../shared/latexIndex'
import type {
  BibEntry,
  EditorCapabilities,
  HostToWebviewMessage,
  LabelEntry,
  LiveSessionPeer,
  WebviewToHostMessage,
} from '../shared/messages'
import type { StyleRulePack } from '../shared/styleRules'
import { extractTypstLabels } from '../shared/typstIndex'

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
let ydoc = new Y.Doc()
let guestSync = new SyncHost(0, '')
let hasPdf = false
let assetReqSeq = 0
let lastPdfBlobUrl: string | null = null
const figureBlobCache = new Map<string, string>()

function resetBrowserSession(reason = 'Disconnected from live session'): void {
  pqChannel = null
  sendChain = Promise.resolve()
  ydoc = new Y.Doc()
  for (const [, pending] of pendingAssets) {
    pending.reject(new Error(reason))
  }
  pendingAssets.clear()
  for (const url of figureBlobCache.values()) {
    URL.revokeObjectURL(url)
  }
  figureBlobCache.clear()
  if (lastPdfBlobUrl) {
    URL.revokeObjectURL(lastPdfBlobUrl)
    lastPdfBlobUrl = null
  }
}

interface PendingAssetFetch {
  mime: string
  total: number
  chunks: Array<Uint8Array | undefined>
  received: number
  resolve: (result: { mime: string; blobUrl: string }) => void
  reject: (err: Error) => void
}
const pendingAssets = new Map<string, PendingAssetFetch>()

function fetchEncryptedAsset(
  kind: 'pdf' | 'figure',
  relPath?: string
): Promise<{ mime: string; blobUrl: string }> {
  if (kind === 'figure' && relPath) {
    const cached = figureBlobCache.get(relPath)
    if (cached) return Promise.resolve({ mime: 'application/octet-stream', blobUrl: cached })
  }
  const requestId = `asset-${++assetReqSeq}`
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      if (pendingAssets.delete(requestId)) {
        reject(new Error('Timed out waiting for encrypted asset from host.'))
      }
    }, 20_000)
    pendingAssets.set(requestId, {
      mime: kind === 'pdf' ? 'application/pdf' : 'application/octet-stream',
      total: 0,
      chunks: [],
      received: 0,
      resolve: (res) => {
        window.clearTimeout(timer)
        if (kind === 'figure' && relPath) figureBlobCache.set(relPath, res.blobUrl)
        resolve(res)
      },
      reject: (err) => {
        window.clearTimeout(timer)
        reject(err)
      },
    })
    sendEncrypted({
      type: 'fetch_asset',
      requestId,
      kind,
      ...(relPath ? { path: relPath } : {}),
    })
  })
}
let entryFile = ''
let activeFile = ''
let sharedFiles: string[] = []
let sharedFolderName: string | undefined
let sharedScope: 'file' | 'folder' = 'file'
let hostName = 'Host'
let guestRole: 'editor' | 'suggest' = 'editor'
let guestAuthor = { id: 'G', name: 'Guest' }
let guestStyleRules: StyleRulePack | undefined
let currentPeers: LiveSessionPeer[] = []
let filesSidebarHidden = false
let pendingInitPayload: HostToWebviewMessage[] = []
let webviewReady = false

function browserCapabilities(): EditorCapabilities {
  return {
    zotero: false,
    sourceToggle: false,
    imageUpload: false,
    buildPdf: hasPdf,
  }
}

function emitBrowserCompletions(): void {
  const citations: BibEntry[] = []
  const labels: LabelEntry[] = []
  for (const file of sharedFiles) {
    const text = ydoc.getText(ytextKey(file, entryFile)).toString()
    const lower = file.toLowerCase()
    if (lower.endsWith('.bib')) {
      citations.push(...parseBibtex(text, file))
    } else if (lower.endsWith('.tex')) {
      labels.push(...extractLabels(text, file))
    } else if (lower.endsWith('.typ')) {
      labels.push(...extractTypstLabels(text, file))
    }
  }
  emitToWebview({ type: 'completions', citations, labels })
}

function activeYText(): Y.Text {
  return ydoc.getText(ytextKey(activeFile || entryFile, entryFile))
}

const FOLDER_ICON_SVG =
  '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M2 4.5A1.5 1.5 0 0 1 3.5 3h3l1.4 1.5h4.6A1.5 1.5 0 0 1 14 6v5.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5v-7Z"/></svg>'

function syncFilesToolbarButton(): void {
  const inner = document.querySelector('#writex-topbar .wx-topbar-inner')
  if (!inner) return
  let btn = document.getElementById('wx-guest-files-tb-btn') as HTMLButtonElement | null
  if (sharedFiles.length <= 1) {
    btn?.remove()
    return
  }
  if (!btn) {
    btn = document.createElement('button')
    btn.id = 'wx-guest-files-tb-btn'
    btn.type = 'button'
    btn.className = 'wx-tb-btn'
    btn.title = 'Toggle Folder Files'
    btn.setAttribute('aria-label', 'Toggle Folder Files')
    btn.innerHTML = FOLDER_ICON_SVG
    btn.addEventListener('click', () => {
      filesSidebarHidden = !filesSidebarHidden
      renderFilesSidebar()
    })
    inner.prepend(btn)
  }
  const open = !filesSidebarHidden
  btn.classList.toggle('wx-active', open)
  btn.setAttribute('aria-pressed', open ? 'true' : 'false')
}

function renderFilesSidebar(): void {
  const aside = document.getElementById('wx-guest-files')
  syncFilesToolbarButton()
  if (!aside) return
  if (sharedFiles.length <= 1 || filesSidebarHidden) {
    aside.classList.add('hidden')
    if (sharedFiles.length <= 1) aside.textContent = ''
    return
  }
  aside.classList.remove('hidden')
  aside.textContent = ''

  const head = document.createElement('div')
  head.className = 'wx-gf-head'

  const title = document.createElement('div')
  title.className = 'wx-gf-title'
  title.textContent = sharedFolderName ? `Folder · ${sharedFolderName}/` : 'Folder Files'
  head.appendChild(title)

  const hideBtn = document.createElement('button')
  hideBtn.type = 'button'
  hideBtn.className = 'wx-gf-hide'
  hideBtn.title = 'Hide files sidebar'
  hideBtn.setAttribute('aria-label', 'Hide files sidebar')
  hideBtn.textContent = '‹'
  hideBtn.addEventListener('click', () => {
    filesSidebarHidden = true
    renderFilesSidebar()
  })
  head.appendChild(hideBtn)

  aside.appendChild(head)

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
  guestSync = new SyncHost(guestSync.epoch + 1, activeYText().toString())
  emitToWebview({
    type: 'init',
    text: activeYText().toString(),
    epoch: guestSync.epoch,
    settings: {
      fontFamily: 'serif',
      pageMaxWidth: 780,
      showLineNumbers: false,
      showToolbar: true,
      reviewAuthor: guestAuthor,
      capabilities: browserCapabilities(),
      dialect: detectDialectFromPath(activeFile),
    },
  })
  if (guestStyleRules) {
    emitToWebview({ type: 'styleRules', pack: guestStyleRules })
  }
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
  sendChain = sendChain
    .then(async () => {
      if (socket.readyState !== WebSocket.OPEN || pqChannel !== chan) return
      const frame = await chan.encryptJson(payload)
      socket.send(JSON.stringify(frame))
    })
    .catch((err) => {
      console.error('[WriTeX Live] Failed to send encrypted frame:', err)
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
    switch (msg.type) {
      case 'ready':
        webviewReady = true
        for (const queued of pendingInitPayload) {
          window.dispatchEvent(new MessageEvent('message', { data: queued }))
        }
        pendingInitPayload = []
        syncFilesToolbarButton()
        return

      case 'edit': {
        // Same page, so edits arrive one at a time and in order
        const prepared = guestSync.prepare(msg)
        if (!prepared) return
        guestSync.commit(prepared)
        applyLocalDiffToYjs(prepared.text)
        emitToWebview({ type: 'editAck', epoch: guestSync.epoch, ack: prepared.seq })
        return
      }

      case 'selection':
        sendEncrypted({ type: 'awareness', cursor: msg.head, anchor: msg.anchor, file: activeFile })
        return

      case 'requestCompletions':
        emitBrowserCompletions()
        return

      case 'openInclude': {
        const cleaned = msg.target.replace(/^\.\//, '')
        const defaultExt = activeFile.toLowerCase().endsWith('.typ') ? '.typ' : '.tex'
        const candidate = /\.(?:tex|typ)$/i.test(cleaned) ? cleaned : `${cleaned}${defaultExt}`
        if (sharedFiles.includes(candidate)) {
          switchGuestFile(candidate)
        }
        return
      }

      case 'resolveResource':
        if (sharedScope === 'folder') {
          const cleaned = msg.path.replace(/^\.\//, '')
          void fetchEncryptedAsset('figure', cleaned)
            .then(({ blobUrl }) => {
              emitToWebview({
                type: 'resourceResolved',
                requestId: msg.requestId,
                path: msg.path,
                uri: blobUrl,
              })
            })
            .catch((err) => {
              emitToWebview({
                type: 'resourceResolved',
                requestId: msg.requestId,
                path: msg.path,
                error: err instanceof Error ? err.message : 'Asset unavailable',
              })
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

      case 'setPageZoom':
        // Kept by the page for as long as it is open; there are no settings to save it in
        return

      case 'openLink':
        if (/^https?:\/\//i.test(msg.url)) {
          window.open(msg.url, '_blank', 'noopener')
        }
        return

      case 'ensureReviewSetup':
        sendEncrypted({ type: 'ensure_review_setup' })
        return

      case 'runCommand':
        if ((msg.command === 'buildPdf' || msg.command === 'viewPdf') && hasPdf) {
          const pdfWin = window.open('', '_blank')
          if (pdfWin) {
            pdfWin.document.title = 'WriTeX Live — Decrypting PDF…'
            pdfWin.document.body.style.fontFamily =
              '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif'
            pdfWin.document.body.style.padding = '24px'
            pdfWin.document.body.textContent = 'Decrypting PDF over post-quantum E2E channel…'
          }
          void fetchEncryptedAsset('pdf')
            .then(({ blobUrl }) => {
              if (lastPdfBlobUrl) URL.revokeObjectURL(lastPdfBlobUrl)
              lastPdfBlobUrl = blobUrl
              if (pdfWin && !pdfWin.closed) {
                pdfWin.location.href = blobUrl
              } else {
                window.open(blobUrl, '_blank', 'noopener')
              }
            })
            .catch((err) => {
              const errMsg = err instanceof Error ? err.message : 'Could not load PDF.'
              if (pdfWin && !pdfWin.closed) {
                pdfWin.document.title = 'WriTeX Live — PDF unavailable'
                pdfWin.document.body.textContent = errMsg
              }
            })
        }
        return

      case 'liveAction':
        if (msg.action === 'stop') {
          ws?.close(1000, 'Guest left')
          location.reload()
        } else if (msg.action === 'switchFile' && msg.file) {
          switchGuestFile(msg.file)
        }
        return

      case 'pickImage':
        emitToWebview({ type: 'imagePicked', requestId: msg.requestId })
        return

      case 'insertImage':
        emitToWebview({
          type: 'imageInserted',
          requestId: msg.requestId,
          error: 'Image upload is only available in VS Code',
        })
        return

      case 'layoutReport':
      case 'markersChanged':
      case 'insertCitation':
        // Local VS Code sidebar / Zotero actions — intentionally no-op in browser guest
        return

      default: {
        // Compile-time guard: any new WebviewToHostMessage variant MUST be handled above
        const _exhaustive: never = msg
        void _exhaustive
      }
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

  // Browsers offer crypto.subtle only on https:// pages and on this computer
  if (!window.isSecureContext || !crypto.subtle) {
    statusEl.textContent =
      'This link starts with http://, and browsers allow encryption only on https:// pages. Ask the host to start the session with Tailscale Funnel or Cloudflare Quick Tunnel, or join from VS Code with WriTeX.'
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

    resetBrowserSession('Starting new connection')
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
    const socket = new WebSocket(`${proto}//${window.location.host}`)
    ws = socket

    socket.addEventListener('error', () => {
      statusEl.textContent = 'Could not connect to host session.'
      statusEl.classList.add('err')
      submitBtn.disabled = false
    })

    socket.addEventListener('close', (ev) => {
      resetBrowserSession(ev.reason || 'Connection closed')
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

    let recvChain: Promise<void> = Promise.resolve()

    socket.addEventListener('message', (ev) => {
      const rawData = String(ev.data)
      recvChain = recvChain
        .then(async () => {
          let envelope: Record<string, unknown>
          try {
            envelope = JSON.parse(rawData) as Record<string, unknown>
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
          hasPdf = Boolean(msg.hasPdf)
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
          guestStyleRules = msg.styleRules as StyleRulePack | undefined
          currentPeers = Array.isArray(msg.peers) ? (msg.peers as LiveSessionPeer[]) : []
          gate.classList.add('hidden')

          guestSync = new SyncHost(guestSync.epoch + 1, activeYText().toString())
          emitToWebview({
            type: 'init',
            text: activeYText().toString(),
            epoch: guestSync.epoch,
            settings: {
              fontFamily: 'serif',
              pageMaxWidth: 780,
              showLineNumbers: false,
              showToolbar: true,
              reviewAuthor: guestAuthor,
              capabilities: browserCapabilities(),
              dialect: detectDialectFromPath(activeFile),
            },
          })
          if (guestStyleRules) {
            emitToWebview({ type: 'styleRules', pack: guestStyleRules })
          }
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
            emitToWebview({ type: 'externalUpdate', ...guestSync.external(nextActive) })
          }
          return
        }

        if (msg.type === 'rejected_edit' && typeof msg.state === 'string') {
          const shown = activeYText().toString()
          ydoc = new Y.Doc()
          Y.applyUpdate(ydoc, fromBase64(msg.state), 'remote-init')
          sendEncrypted({ type: 'resynced' })
          const actual = activeYText().toString()
          if (actual !== shown) {
            emitToWebview({ type: 'externalUpdate', ...guestSync.external(actual) })
          }
          emitToWebview({ type: 'notice', text: String(msg.reason ?? 'The host refused that edit.') })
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

        if (msg.type === 'asset_chunk' && typeof msg.requestId === 'string') {
          const pending = pendingAssets.get(msg.requestId)
          if (!pending) return
          const index = typeof msg.index === 'number' ? msg.index : 0
          const total = typeof msg.total === 'number' ? msg.total : 1
          const data = typeof msg.data === 'string' ? fromBase64(msg.data) : new Uint8Array(0)
          if (typeof msg.mime === 'string') pending.mime = msg.mime
          pending.total = total
          if (!pending.chunks[index]) {
            pending.chunks[index] = data
            pending.received += 1
          }
          if (pending.received >= pending.total) {
            pendingAssets.delete(msg.requestId)
            const totalLen = pending.chunks.reduce((acc, c) => acc + (c?.length ?? 0), 0)
            const merged = new Uint8Array(totalLen)
            let offset = 0
            for (const c of pending.chunks) {
              if (!c) continue
              merged.set(c, offset)
              offset += c.length
            }
            const blobUrl = URL.createObjectURL(new Blob([merged], { type: pending.mime }))
            pending.resolve({ mime: pending.mime, blobUrl })
          }
          return
        }

        if (msg.type === 'asset_error' && typeof msg.requestId === 'string') {
          const pending = pendingAssets.get(msg.requestId)
          if (pending) {
            pendingAssets.delete(msg.requestId)
            pending.reject(new Error(String(msg.error ?? 'Asset unavailable')))
          }
          return
        }

        if (msg.type === 'peer_left' && typeof msg.peerId === 'string') {
          emitToWebview({ type: 'removeRemoteCursor', peerId: msg.peerId })
        }
        })
        .catch((err) => {
          console.error('[WriTeX Live] Failed to process encrypted frame:', err)
        })
    })
  })
})
