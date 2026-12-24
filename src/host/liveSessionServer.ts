import { randomBytes, timingSafeEqual } from 'node:crypto'
import * as fs from 'node:fs/promises'
import * as http from 'node:http'
import * as os from 'node:os'
import * as path from 'node:path'
import * as Y from 'yjs'
import { WebSocket, WebSocketServer } from 'ws'
import {
  type CollaboratorRecord,
  type PeerEditStats,
  type PeerRole,
  formatCoAuthoredBy,
  resolvePeerIdentity,
} from '../shared/collaborators'
import { renderEditorShellBody } from '../shared/editorShellHtml'
import {
  type LiveFolderFile,
  resolveSafeAssetPath,
  ytextKeyForLiveFile,
} from '../shared/liveFolder'
import {
  type EncryptedFrame,
  type HostHandshakeState,
  type PqChannel,
  completeHostHandshake,
  createHostHandshake,
} from '../shared/pqCrypto'
import { reviewSetupChanges, scanReviewMarks } from '../shared/review'
import type { StyleRulePack } from '../shared/styleRules'
import { keepsOriginal, settlesSuggestions } from '../shared/suggestions'
import {
  TYPST_REVIEW_PREAMBLE,
  hasTypstReviewSetup,
  isAllowedTypstSuggestEdit,
  scanTypstReviewMarks,
} from '../shared/typstReview'

export interface ConnectedPeerInfo {
  peerId: string
  authorId: string
  name: string
  email?: string
  role: PeerRole
  color: number
  isKnown: boolean
  activeFile?: string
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
  /** Bind `'127.0.0.1'` (default), `'0.0.0.0'` (LAN), or a specific interface IP (e.g. Tailscale `100.x.y.z`). */
  bindAddress?: string
  /** Max simultaneous guests (default 5). */
  maxPeers?: number
  /** Idle auto-shutdown in ms (default 2 hours). */
  idleTimeoutMs?: number
  /** Optional path to extension `dist/` folder for serving zero-install Browser Guest UI. */
  staticDistDir?: string
  /** Optional path to Host's compiled `.pdf` file (served read-only to admitted guests). */
  pdfPath?: string
  /** Optional designated Folder root for multi-file Folder Live Sharing. */
  folderRootDir?: string
  /** Display name of the shared Folder (e.g. `paper`). */
  folderName?: string
  /** Relative path of the primary entry `.tex` file inside `folderRootDir` (defaults to `fileName`). */
  entryRelPath?: string
  /** Additional editable LaTeX/BibTeX files in the shared Folder. */
  additionalFiles?: readonly LiveFolderFile[]
  /** Optional active visual grammar rules (`StyleRulePack`) from the Host's workspace. */
  styleRules?: StyleRulePack
  /** Host Admit / Deny callback. */
  onApprovalRequest: (req: ApprovalRequest) => Promise<PeerRole | 'deny'>
  /** Called whenever a remote peer mutates a shared Yjs document. */
  onRemoteDocChange: (newText: string, peer: ConnectedPeerInfo, filePath?: string) => void
  /** Called whenever a remote peer updates its cursor/selection. */
  onPeerAwareness?: (cursor: {
    peerId: string
    authorId: string
    name: string
    color: number
    cursor: number
    anchor: number
    file?: string
  }) => void
  /** Called whenever an admitted peer disconnects or is kicked. */
  onPeerDisconnected?: (peerId: string) => void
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

/** True for Tailscale CGNAT IPv4 addresses (`100.64.0.0/10`, i.e. `100.64.*` – `100.127.*`). */
export function isTailscaleIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number)
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return false
  }
  return parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127
}

/** Auto-detects the local machine's Tailscale IPv4 (`100.64.0.0/10`), if connected. */
export function getTailscaleIpv4(): string | null {
  const nets = os.networkInterfaces()
  for (const list of Object.values(nets)) {
    if (!list) continue
    for (const net of list) {
      if (net.family === 'IPv4' && !net.internal && isTailscaleIpv4(net.address)) {
        return net.address
      }
    }
  }
  return null
}

/** Returns the first non-internal LAN IPv4 address (preferring non-Tailscale Wi-Fi/Ethernet). */
export function getLanIpv4(): string {
  const nets = os.networkInterfaces()
  let fallback: string | null = null
  for (const list of Object.values(nets)) {
    if (!list) continue
    for (const net of list) {
      if (net.family === 'IPv4' && !net.internal) {
        if (!isTailscaleIpv4(net.address)) return net.address
        if (!fallback) fallback = net.address
      }
    }
  }
  return fallback ?? '127.0.0.1'
}

function safeTokenEqual(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, 'utf8')
  const b = Buffer.from(expected, 'utf8')
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

function findSectionNearOffset(text: string, offset: number, filePath = ''): string | null {
  const before = text.slice(0, Math.max(0, Math.min(text.length, offset)))
  const re = filePath.toLowerCase().endsWith('.typ')
    ? /^={1,4}\s+([^\n<]+)/gm
    : /\\(?:chapter|section|subsection)\*?\{([^}\n]+)\}/g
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
  /** Set after a refused edit until the guest has gone back to the session's text. */
  resyncing?: boolean
  stats: PeerEditStats
  cursor: number
  anchor: number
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
const ASSET_CHUNK_BYTES = 512 * 1024 // 512 KB binary (~683 KB base64, safely under MAX_FRAME_BYTES)
const MAX_ASSET_BYTES = 25 * 1024 * 1024 // 25 MB max PDF/figure asset

/**
 * Host-side embedded WebSocket + Yjs CRDT server.
 * Security invariants:
 * - Loopback (`127.0.0.1`) by default
 * - 256-bit random token verified via `timingSafeEqual` in first WS frame (never URL query)
 * - Per-IP auth failure rate limiting
 * - Host Admit / Deny gate before any document state is sent
 * - Single `.tex` document scope only (zero filesystem access)
 */
const STATIC_MIME: Record<string, string> = {
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
}

function buildBrowserGuestHtml(fileName: string): string {
  const safeName = fileName.replace(/[&<>"']/g, (ch) =>
    ch === '&' ? '&amp;' : ch === '<' ? '&lt;' : ch === '>' ? '&gt;' : ch === '"' ? '&quot;' : '&#39;'
  )
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>WriTeX Live — ${safeName}</title>
  <link rel="stylesheet" href="/assets/katex/katex.min.css" />
  <link rel="stylesheet" href="/assets/webview.css" />
  <style>
    :root {
      --vscode-editor-background: #ffffff;
      --vscode-editor-foreground: #1f2328;
      --vscode-descriptionForeground: #59636e;
      --vscode-textLink-foreground: #0969da;
      --vscode-editorWidget-background: #f6f8fa;
      --vscode-editorWidget-border: rgba(31, 35, 40, 0.18);
      --vscode-menu-background: #ffffff;
      --vscode-menu-foreground: #1f2328;
      --vscode-input-background: #ffffff;
      --vscode-input-foreground: #1f2328;
      --vscode-input-border: rgba(31, 35, 40, 0.25);
      --vscode-button-background: #0969da;
      --vscode-button-foreground: #ffffff;
      --vscode-button-hoverBackground: #0550ae;
      --vscode-focusBorder: #0969da;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --vscode-editor-background: #1e1e1e;
        --vscode-editor-foreground: #d4d4d4;
        --vscode-descriptionForeground: #9a9a9a;
        --vscode-textLink-foreground: #4da3ff;
        --vscode-editorWidget-background: #252526;
        --vscode-editorWidget-border: rgba(255, 255, 255, 0.16);
        --vscode-menu-background: #252526;
        --vscode-menu-foreground: #d4d4d4;
        --vscode-input-background: #2d2d2d;
        --vscode-input-foreground: #e0e0e0;
        --vscode-input-border: rgba(255, 255, 255, 0.2);
        --vscode-button-background: #0e639c;
        --vscode-button-foreground: #ffffff;
        --vscode-button-hoverBackground: #1177bb;
        --vscode-focusBorder: #4da3ff;
      }
    }
    #wx-guest-gate {
      position: fixed; inset: 0; z-index: 2000;
      display: flex; align-items: center; justify-content: center;
      background: var(--vscode-editor-background);
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
    }
    #wx-guest-gate.hidden { display: none; }
    .wx-gate-card {
      width: 100%; max-width: 360px; padding: 24px; border-radius: 12px;
      border: 1px solid var(--vscode-editorWidget-border);
      background: var(--vscode-editorWidget-background);
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.16);
    }
    .wx-gate-card h2 { margin: 0 0 6px; font-size: 18px; }
    .wx-gate-sub { margin: 0 0 16px; font-size: 13px; color: var(--vscode-descriptionForeground); }
    .wx-gate-input {
      width: 100%; box-sizing: border-box; padding: 9px 11px; border-radius: 6px;
      border: 1px solid var(--vscode-input-border);
      background: var(--vscode-input-background); color: var(--vscode-input-foreground);
      font-size: 14px; margin-bottom: 12px;
    }
    .wx-gate-btn {
      width: 100%; padding: 9px 14px; border: none; border-radius: 6px;
      background: var(--vscode-button-background); color: var(--vscode-button-foreground);
      font-size: 14px; font-weight: 600; cursor: pointer;
    }
    .wx-gate-btn:hover { background: var(--vscode-button-hoverBackground); }
    .wx-gate-status { margin-top: 12px; font-size: 12.5px; color: var(--vscode-descriptionForeground); min-height: 18px; }
    .wx-gate-status.err { color: #e5534b; }
    .writex-workspace { position: relative; }
    #wx-guest-files {
      width: 220px; flex-shrink: 0; overflow-y: auto;
      border-right: 1px solid var(--vscode-editorWidget-border);
      background: var(--vscode-editorWidget-background);
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      font-size: 12.5px;
      padding: 10px 8px;
      box-sizing: border-box;
    }
    #wx-guest-files.hidden { display: none; }
    .wx-gf-head {
      display: flex; align-items: center; gap: 4px;
      padding: 2px 4px 8px 6px;
    }
    .wx-gf-title {
      flex: 1; min-width: 0;
      font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.04em;
      color: var(--vscode-descriptionForeground);
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    }
    .wx-gf-hide {
      border: 0; background: transparent; color: var(--vscode-descriptionForeground);
      cursor: pointer; border-radius: 4px; width: 22px; height: 22px;
      display: inline-flex; align-items: center; justify-content: center;
      font-size: 14px; line-height: 1; flex-shrink: 0;
    }
    .wx-gf-hide:hover {
      background: rgba(127, 127, 127, 0.16);
      color: var(--vscode-editor-foreground);
    }
    .wx-gf-item {
      display: flex; align-items: center; gap: 6px; width: 100%;
      border: 0; background: transparent; color: inherit; cursor: pointer;
      padding: 5px 8px; border-radius: 5px; text-align: left; font: inherit;
    }
    .wx-gf-item:hover { background: rgba(127, 127, 127, 0.14); }
    .wx-gf-item.active {
      background: color-mix(in srgb, var(--vscode-textLink-foreground, #005fb8) 16%, transparent);
      color: var(--vscode-textLink-foreground, #005fb8);
      font-weight: 600;
    }
    .wx-gf-name {
      flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px;
    }
    .wx-gf-dots { display: inline-flex; gap: 3px; flex-shrink: 0; }
    .wx-gf-dot { width: 7px; height: 7px; border-radius: 50%; display: inline-block; }
  </style>
</head>
<body>
${renderEditorShellBody({
  beforeTopbarHtml: `  <div id="wx-guest-gate">
    <div class="wx-gate-card">
      <h2>Join WriTeX Live</h2>
      <p class="wx-gate-sub">Document: <strong>${safeName}</strong> · Hybrid PQ E2E encrypted</p>
      <form id="wx-gate-form">
        <input id="wx-guest-name" class="wx-gate-input" type="text" placeholder="Your name (e.g. Chandra Shekhar Azad)" required autofocus />
        <button id="wx-gate-submit" class="wx-gate-btn" type="submit">Request to Join</button>
      </form>
      <div id="wx-gate-status" class="wx-gate-status"></div>
    </div>
  </div>`,
  beforeOutlineHtml: `<aside id="wx-guest-files" class="hidden" aria-label="Shared Folder Files"></aside>`,
})}
  <script src="/assets/browserGuest.js"></script>
  <script src="/assets/webview.js"></script>
</body>
</html>`
}

export class LiveSessionServer {
  readonly token: string
  readonly pdfToken: string
  readonly ydoc: Y.Doc
  readonly ytext: Y.Text
  private httpServer: http.Server | null = null
  private wss: WebSocketServer | null = null
  private port = 0
  private readonly peers = new Map<string, InternalPeer>()
  private readonly authFailures = new Map<string, number[]>()
  private readonly maxPeers: number
  private readonly bindAddress: string
  private readonly idleTimeoutMs: number
  private idleTimer: ReturnType<typeof setTimeout> | null = null
  private hostCursor = 0
  private hostAnchor = 0
  private hostActiveFile: string
  readonly entryFile: string
  readonly scope: 'file' | 'folder'
  private readonly sharedFiles: string[]
  private closed = false

  constructor(private readonly opts: LiveSessionServerOptions) {
    this.token = randomBytes(32).toString('base64url')
    this.pdfToken = randomBytes(16).toString('base64url')
    this.bindAddress = opts.bindAddress ?? '127.0.0.1'
    this.maxPeers = opts.maxPeers ?? 5
    this.idleTimeoutMs = opts.idleTimeoutMs ?? 2 * 60 * 60 * 1000
    this.entryFile = opts.entryRelPath ?? opts.fileName
    this.hostActiveFile = this.entryFile
    this.scope = opts.folderRootDir ? 'folder' : 'file'
    this.sharedFiles = [this.entryFile]
    this.ydoc = new Y.Doc()
    this.ytext = this.ydoc.getText('document')
    this.ydoc.transact(() => {
      this.ytext.insert(0, opts.initialText)
      for (const extra of opts.additionalFiles ?? []) {
        if (extra.path === this.entryFile) continue
        if (this.sharedFiles.includes(extra.path)) continue
        this.sharedFiles.push(extra.path)
        const yt = this.ydoc.getText(ytextKeyForLiveFile(extra.path, this.entryFile))
        yt.insert(0, extra.content)
      }
    }, 'host-init')
  }

  getSharedFiles(): string[] {
    return [...this.sharedFiles]
  }

  getFileText(relPath: string): string {
    return this.ydoc.getText(ytextKeyForLiveFile(relPath, this.entryFile)).toString()
  }

  getPort(): number {
    return this.port
  }

  getJoinCode(): string {
    const host = this.bindAddress === '0.0.0.0' ? getLanIpv4() : this.bindAddress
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
      const httpSrv = http.createServer((req, res) => {
        void this.handleHttpRequest(req, res)
      })
      const wsSrv = new WebSocketServer({
        server: httpSrv,
        maxPayload: MAX_FRAME_BYTES,
      })

      httpSrv.once('error', reject)
      httpSrv.listen(0, this.bindAddress, () => {
        const addr = httpSrv.address()
        if (addr && typeof addr === 'object') {
          this.port = addr.port
        }
        this.httpServer = httpSrv
        this.wss = wsSrv
        this.resetIdleTimer()
        resolve()
      })

      wsSrv.on('connection', (socket, req) => {
        const ip = req.socket.remoteAddress ?? 'unknown'
        this.handleConnection(socket, ip)
      })
    })
  }

  private async handleHttpRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse
  ): Promise<void> {
    if (req.method !== 'GET' || !req.url) {
      res.writeHead(405)
      res.end('Method Not Allowed')
      return
    }
    const url = new URL(req.url, 'http://127.0.0.1')
    const pathname = url.pathname

    // Serve Browser Guest landing page (public static shell only — zero user content over HTTP)
    if (pathname === '/' || pathname === '/index.html') {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      })
      res.end(buildBrowserGuestHtml(this.opts.fileName))
      return
    }

    // Strictly allowlisted static WriTeX webview assets (zero path traversal)
    if (pathname.startsWith('/assets/') && this.opts.staticDistDir) {
      const rel = pathname.slice('/assets/'.length)
      const allowed =
        rel === 'browserGuest.js' ||
        rel === 'webview.js' ||
        rel === 'webview.css' ||
        rel === 'katex/katex.min.css' ||
        /^katex\/fonts\/[A-Za-z0-9_.-]+\.(?:woff2|woff|ttf)$/.test(rel)
      if (!allowed) {
        res.writeHead(404)
        res.end('Not Found')
        return
      }
      const fullPath = path.resolve(this.opts.staticDistDir, rel)
      const distRoot = path.resolve(this.opts.staticDistDir)
      if (!fullPath.startsWith(distRoot + path.sep)) {
        res.writeHead(403)
        res.end('Forbidden')
        return
      }
      try {
        const data = await fs.readFile(fullPath)
        const ext = path.extname(fullPath)
        res.writeHead(200, {
          'Content-Type': STATIC_MIME[ext] ?? 'application/octet-stream',
          'Cache-Control': 'public, max-age=300',
          'X-Content-Type-Options': 'nosniff',
        })
        res.end(data)
      } catch {
        res.writeHead(404)
        res.end('Asset not found')
      }
      return
    }

    res.writeHead(404)
    res.end('Not Found')
  }

  /**
   * Applies a Host-side edit (from VS Code) into the authoritative Y.Doc and broadcasts
   * the minimal Yjs binary delta to all admitted peers.
   */
  applyHostText(nextText: string): void {
    this.applyHostFileText(this.entryFile, nextText)
  }

  /** Applies a Host-side edit for a specific shared relative file path in Folder mode. */
  applyHostFileText(relPath: string, nextText: string): void {
    if (this.closed) return
    if (!this.sharedFiles.includes(relPath)) return
    const targetYText = this.ydoc.getText(ytextKeyForLiveFile(relPath, this.entryFile))
    const current = targetYText.toString()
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
        if (oldEnd > prefix) targetYText.delete(prefix, oldEnd - prefix)
        if (newEnd > prefix) targetYText.insert(prefix, nextText.slice(prefix, newEnd))
      }, 'host-edit')
    } finally {
      this.ydoc.off('update', onUpdate)
    }
    this.resetIdleTimer()
  }

  /** Broadcasts the Host's cursor/selection awareness to all admitted guests. */
  broadcastHostAwareness(cursor: number, anchor: number, file?: string): void {
    if (this.closed) return
    this.hostCursor = cursor
    this.hostAnchor = anchor
    if (file && this.sharedFiles.includes(file)) {
      this.hostActiveFile = file
    }
    this.broadcastJson({
      type: 'awareness',
      peerId: 'host',
      authorId: this.opts.hostAuthor.id,
      name: this.opts.hostAuthor.name,
      color: 0,
      cursor,
      anchor,
      file: this.hostActiveFile,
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
    this.opts.onPeerDisconnected?.(peerId)
    this.broadcastJson({ type: 'peer_left', peerId })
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
    if (this.httpServer) {
      const httpSrv = this.httpServer
      this.httpServer = null
      await new Promise<void>((resolve) => httpSrv.close(() => resolve()))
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
          cursor: 0,
          anchor: 0,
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
            peerRecord.info.activeFile = this.entryFile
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
              hasPdf: Boolean(this.opts.pdfPath),
              scope: this.scope,
              folderName: this.opts.folderName,
              entryFile: this.entryFile,
              files: this.sharedFiles,
              styleRules: this.opts.styleRules,
              state: fullState,
              peers: this.getConnectedPeers(),
            })
            // Immediately hydrate the new peer with the Host's and existing peers' cursors
            this.sendEncrypted(peerRecord, {
              type: 'awareness',
              peerId: 'host',
              authorId: this.opts.hostAuthor.id,
              name: this.opts.hostAuthor.name,
              color: 0,
              cursor: this.hostCursor,
              anchor: this.hostAnchor,
              file: this.hostActiveFile,
            })
            for (const [otherId, otherPeer] of this.peers.entries()) {
              if (otherId === peerId || !otherPeer.admitted) continue
              this.sendEncrypted(peerRecord, {
                type: 'awareness',
                peerId: otherId,
                authorId: otherPeer.info.authorId,
                name: otherPeer.info.name,
                color: otherPeer.info.color,
                cursor: otherPeer.cursor,
                anchor: otherPeer.anchor,
                file: otherPeer.info.activeFile ?? this.entryFile,
              })
            }
            // Announce the newly admitted peer's initial cursor to Host and other peers
            const initCursor = {
              peerId,
              authorId: peerRecord.info.authorId,
              name: peerRecord.info.name,
              color: peerRecord.info.color,
              cursor: peerRecord.cursor,
              anchor: peerRecord.anchor,
              file: this.entryFile,
            }
            this.opts.onPeerAwareness?.(initCursor)
            this.broadcastJson({ type: 'awareness', ...initCursor }, peerId)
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

      if (msg.type === 'resynced') {
        peer.resyncing = false
        return
      }

      // Edits sent before a guest saw its rejection build on text the session does not have
      if (msg.type === 'yjs_update' && peer.resyncing) return

      if (msg.type === 'yjs_update' && typeof msg.update === 'string') {
        const bytes = Buffer.from(msg.update, 'base64')
        if (bytes.length > MAX_FRAME_BYTES) return

        const prevTexts = new Map<string, string>()
        for (const relPath of this.sharedFiles) {
          prevTexts.set(relPath, this.getFileText(relPath))
        }

        // Enforce suggest-only role on a scratch clone across all shared files
        if (peer.info.role === 'suggest') {
          const probe = new Y.Doc()
          Y.applyUpdate(probe, Y.encodeStateAsUpdate(this.ydoc))
          try {
            Y.applyUpdate(probe, bytes)
          } catch {
            return
          }
          for (const relPath of this.sharedFiles) {
            const prevText = prevTexts.get(relPath) ?? ''
            const candidateText = probe
              .getText(ytextKeyForLiveFile(relPath, this.entryFile))
              .toString()
            if (prevText === candidateText) continue
            const isTypst = relPath.toLowerCase().endsWith('.typ')
            const scan = isTypst ? scanTypstReviewMarks : scanReviewMarks
            const allowed =
              (isTypst
                ? isAllowedTypstSuggestEdit(prevText, candidateText)
                : isAllowedSuggestEdit(prevText, candidateText)) ||
              keepsOriginal(prevText, candidateText, scan)
            if (!allowed || settlesSuggestions(prevText, candidateText, scan, peer.info.authorId)) {
              // The guest already shows the edit, so send the session as it stands to undo it there
              peer.resyncing = true
              this.sendEncrypted(peer, {
                type: 'rejected_edit',
                reason: allowed
                  ? 'Only the host and editors can accept or reject suggestions.'
                  : 'You can suggest changes here, but not edit the text directly.',
                state: Buffer.from(Y.encodeStateAsUpdate(this.ydoc)).toString('base64'),
              })
              return
            }
          }
        }

        try {
          Y.applyUpdate(this.ydoc, bytes, peerId)
        } catch {
          return
        }

        let totalChars = 0
        const changedFiles: Array<{ relPath: string; prevText: string; nextText: string }> = []
        for (const relPath of this.sharedFiles) {
          const prevText = prevTexts.get(relPath) ?? ''
          const nextText = this.getFileText(relPath)
          totalChars += nextText.length
          if (nextText !== prevText) {
            changedFiles.push({ relPath, prevText, nextText })
          }
        }
        if (totalChars > MAX_DOC_CHARS) {
          socket.close(4009, 'Document size limit exceeded')
          return
        }

        for (const { relPath, prevText, nextText } of changedFiles) {
          const delta = nextText.length - prevText.length
          if (delta > 0) peer.stats.charsInserted += delta
          else if (delta < 0) peer.stats.charsDeleted += Math.abs(delta)

          let diffPos = 0
          const minL = Math.min(prevText.length, nextText.length)
          while (diffPos < minL && prevText.charCodeAt(diffPos) === nextText.charCodeAt(diffPos)) {
            diffPos++
          }
          const sec = findSectionNearOffset(nextText, diffPos, relPath)
          if (sec && !peer.stats.sectionsTouched.includes(sec)) {
            peer.stats.sectionsTouched.push(sec)
          }
        }

        this.broadcastJson(
          {
            type: 'yjs_update',
            update: msg.update,
            authorId: peer.info.authorId,
          },
          peerId
        )
        for (const { relPath, nextText } of changedFiles) {
          this.opts.onRemoteDocChange(nextText, peer.info, relPath)
        }
        return
      }

      if (msg.type === 'fetch_asset' && typeof msg.requestId === 'string') {
        void this.handleFetchAsset(
          peer,
          msg.requestId,
          msg.kind === 'pdf' ? 'pdf' : 'figure',
          typeof msg.path === 'string' ? msg.path : ''
        )
        return
      }

      if (msg.type === 'ensure_review_setup') {
        const current = this.ytext.toString()
        if (this.entryFile.toLowerCase().endsWith('.typ')) {
          if (!hasTypstReviewSetup(current)) {
            const next = `${TYPST_REVIEW_PREAMBLE}${current}`
            this.applyHostFileText(this.entryFile, next)
            this.opts.onRemoteDocChange(next, peer.info, this.entryFile)
          }
          return
        }
        const changes = reviewSetupChanges(current, {
          id: peer.info.authorId,
          name: peer.info.name,
        })
        if (changes.length > 0) {
          let next = current
          const sorted = [...changes].sort((a, b) => b.from - a.from)
          for (const ch of sorted) {
            next = next.slice(0, ch.from) + ch.insert + next.slice(ch.to)
          }
          this.applyHostFileText(this.entryFile, next)
          this.opts.onRemoteDocChange(next, peer.info, this.entryFile)
        }
        return
      }

      if (msg.type === 'awareness' && typeof msg.cursor === 'number') {
        const anchor = typeof msg.anchor === 'number' ? msg.anchor : msg.cursor
        const requestedFile =
          typeof msg.file === 'string' && this.sharedFiles.includes(msg.file)
            ? msg.file
            : peer.info.activeFile ?? this.entryFile
        const fileChanged = peer.info.activeFile !== requestedFile
        peer.cursor = msg.cursor
        peer.anchor = anchor
        peer.info.activeFile = requestedFile
        const cursorPayload = {
          peerId,
          authorId: peer.info.authorId,
          name: peer.info.name,
          color: peer.info.color,
          cursor: msg.cursor,
          anchor,
          file: requestedFile,
        }
        this.opts.onPeerAwareness?.(cursorPayload)
        this.broadcastJson({ type: 'awareness', ...cursorPayload }, peerId)
        if (fileChanged) {
          this.notifyPeersChanged()
        }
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
        this.opts.onPeerDisconnected?.(peerId)
        this.broadcastJson({ type: 'peer_left', peerId })
        this.notifyPeersChanged()
      }
    })
  }

  private async handleFetchAsset(
    peer: InternalPeer,
    requestId: string,
    kind: 'pdf' | 'figure',
    relPath: string
  ): Promise<void> {
    let fullPath: string | null = null
    if (kind === 'pdf') {
      fullPath = this.opts.pdfPath ?? null
    } else if (this.opts.folderRootDir) {
      fullPath = await resolveSafeAssetPath(this.opts.folderRootDir, relPath)
    }

    if (!fullPath) {
      this.sendEncrypted(peer, {
        type: 'asset_error',
        requestId,
        error:
          kind === 'pdf'
            ? 'PDF is not configured for this session.'
            : 'Asset not found or not allowed.',
      })
      return
    }

    let data: Buffer
    try {
      const stat = await fs.stat(fullPath)
      if (!stat.isFile() || stat.size > MAX_ASSET_BYTES) {
        this.sendEncrypted(peer, {
          type: 'asset_error',
          requestId,
          error: 'Asset exceeds maximum allowed size (25 MB).',
        })
        return
      }
      data = await fs.readFile(fullPath)
    } catch {
      this.sendEncrypted(peer, {
        type: 'asset_error',
        requestId,
        error:
          kind === 'pdf'
            ? 'PDF not built yet — ask the host to click Build PDF.'
            : 'Asset not found.',
      })
      return
    }

    const ext = path.extname(fullPath).toLowerCase()
    const mime = STATIC_MIME[ext] ?? (kind === 'pdf' ? 'application/pdf' : 'application/octet-stream')
    const total = Math.max(1, Math.ceil(data.length / ASSET_CHUNK_BYTES))
    for (let index = 0; index < total; index++) {
      if (this.closed || peer.socket.readyState !== WebSocket.OPEN) return
      const slice = data.subarray(index * ASSET_CHUNK_BYTES, (index + 1) * ASSET_CHUNK_BYTES)
      this.sendEncrypted(peer, {
        type: 'asset_chunk',
        requestId,
        mime,
        index,
        total,
        data: slice.toString('base64'),
      })
    }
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
