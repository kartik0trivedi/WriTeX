import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import * as vscode from 'vscode'
import {
  type CollaboratorRecord,
  formatSessionSummary,
  parseCollaboratorsJson,
  serializeCollaboratorsJson,
} from '../shared/collaborators'
import type {
  HostToWebviewMessage,
  LiveSessionState,
  WebviewToHostMessage,
} from '../shared/messages'
import { parseChangesAuthors } from '../shared/review'
import { denormalizeLineEndings, normalizeToLf } from '../shared/textDiff'
import { buildEditorWebviewHtml, gitUserEmail, readWritexSettings, reviewAuthor } from './baseTextProvider'
import { LiveSessionClient } from './liveSessionClient'
import { LiveSessionServer } from './liveSessionServer'
import { type ActiveTunnel, startCloudflaredTunnel } from './tunnelManager'

export class LiveSessionManager implements vscode.Disposable {
  private hostServer: LiveSessionServer | null = null
  private hostTunnel: ActiveTunnel | null = null
  private hostDocUri: vscode.Uri | null = null
  private hostPanel: vscode.WebviewPanel | null = null
  private hostDocListener: vscode.Disposable | null = null
  private applyingRemoteToHost = false
  private hostWriteTimer: ReturnType<typeof setTimeout> | null = null
  private hostPendingText: string | null = null
  private hostLanMode = false

  private guestClient: LiveSessionClient | null = null
  private guestPanel: vscode.WebviewPanel | null = null
  private guestDocText = ''
  private guestVersion = 1

  private readonly panelsByUri = new Map<string, { panel: vscode.WebviewPanel; document: vscode.TextDocument }>()

  constructor(private readonly context: vscode.ExtensionContext) {}

  registerPanel(panel: vscode.WebviewPanel, document: vscode.TextDocument): vscode.Disposable {
    const key = document.uri.toString()
    this.panelsByUri.set(key, { panel, document })
    if (this.hostDocUri?.toString() === key) {
      this.hostPanel = panel
      void this.pushHostState()
    }
    return new vscode.Disposable(() => {
      if (this.panelsByUri.get(key)?.panel === panel) {
        this.panelsByUri.delete(key)
      }
      if (this.hostPanel === panel) {
        this.hostPanel = null
      }
    })
  }

  isHostedDocument(uri: vscode.Uri): boolean {
    return this.hostServer !== null && this.hostDocUri?.toString() === uri.toString()
  }

  private currentJoinCode(): string {
    if (!this.hostServer) return ''
    if (this.hostTunnel) {
      return `${this.hostTunnel.publicUrl}#${this.hostServer.token}`
    }
    return this.hostServer.getJoinCode()
  }

  getActiveLiveState(documentUri?: vscode.Uri): LiveSessionState {
    if (this.hostServer && this.hostDocUri && (!documentUri || this.hostDocUri.toString() === documentUri.toString())) {
      return {
        mode: 'hosting',
        fileName: path.basename(this.hostDocUri.fsPath),
        joinCode: this.currentJoinCode(),
        lanMode: this.hostLanMode,
        peers: this.hostServer.getConnectedPeers().map((p) => ({
          peerId: p.peerId,
          authorId: p.authorId,
          name: p.name,
          role: p.role,
          color: p.color,
        })),
      }
    }
    return { mode: 'idle' }
  }

  observeEditorMessage(
    document: vscode.TextDocument,
    panel: vscode.WebviewPanel,
    message: WebviewToHostMessage
  ): void {
    if (message.type === 'ready') {
      if (this.hostDocUri?.toString() === document.uri.toString()) {
        this.hostPanel = panel
        void this.pushHostState()
      }
      return
    }

    if (message.type === 'selection') {
      if (this.hostServer && this.hostDocUri?.toString() === document.uri.toString()) {
        this.hostServer.broadcastHostAwareness(message.head, message.anchor)
      }
      return
    }

    if (message.type === 'liveAction') {
      void this.handleLiveAction(document, panel, message)
    }
  }

  private async handleLiveAction(
    document: vscode.TextDocument,
    panel: vscode.WebviewPanel,
    message: Extract<WebviewToHostMessage, { type: 'liveAction' }>
  ): Promise<void> {
    if (message.action === 'start') {
      await this.startHosting(document, panel)
    } else if (message.action === 'join') {
      await this.joinSession()
    } else if (message.action === 'stop') {
      await this.stopSession()
    } else if (message.action === 'copyJoinCode') {
      if (this.hostServer) {
        await vscode.env.clipboard.writeText(this.currentJoinCode())
        void vscode.window.showInformationMessage('WriTeX Live join code copied to clipboard.')
      }
    } else if (message.action === 'kick' && message.peerId) {
      this.hostServer?.kickPeer(message.peerId)
    }
  }

  private resolveActiveTexDocument(): { document: vscode.TextDocument; panel: vscode.WebviewPanel | null } | null {
    for (const entry of this.panelsByUri.values()) {
      if (entry.panel.active) return entry
    }
    const activeEditor = vscode.window.activeTextEditor
    if (activeEditor && activeEditor.document.uri.fsPath.toLowerCase().endsWith('.tex')) {
      const panel = this.panelsByUri.get(activeEditor.document.uri.toString())?.panel ?? null
      return { document: activeEditor.document, panel }
    }
    const first = this.panelsByUri.values().next().value
    return first ?? null
  }

  private async readCollaborators(docUri: vscode.Uri): Promise<{ filePath: string; list: CollaboratorRecord[] }> {
    const folder = vscode.workspace.getWorkspaceFolder(docUri)?.uri.fsPath ?? path.dirname(docUri.fsPath)
    const filePath = path.join(folder, '.writex', 'collaborators.json')
    try {
      const raw = await fs.readFile(filePath, 'utf8')
      return { filePath, list: parseCollaboratorsJson(raw) }
    } catch {
      return { filePath, list: [] }
    }
  }

  private async saveCollaborator(filePath: string, list: CollaboratorRecord[], record: CollaboratorRecord): Promise<void> {
    if (list.some((c) => c.id === record.id)) return
    const next = [...list, record]
    await fs.mkdir(path.dirname(filePath), { recursive: true })
    await fs.writeFile(filePath, serializeCollaboratorsJson(next), 'utf8')
  }

  async startHosting(explicitDoc?: vscode.TextDocument, explicitPanel?: vscode.WebviewPanel | null): Promise<void> {
    if (this.hostServer) {
      const code = this.hostServer.getJoinCode()
      await vscode.env.clipboard.writeText(code)
      void vscode.window.showInformationMessage('Live session already running. Join code copied to clipboard.')
      return
    }
    if (this.guestClient) {
      void vscode.window.showWarningMessage('Leave your current guest session before hosting a new one.')
      return
    }

    const target = explicitDoc
      ? { document: explicitDoc, panel: explicitPanel ?? this.panelsByUri.get(explicitDoc.uri.toString())?.panel ?? null }
      : this.resolveActiveTexDocument()

    if (!target) {
      void vscode.window.showWarningMessage('Open a .tex file first to start a WriTeX Live Session.')
      return
    }

    const modePick = await vscode.window.showQuickPick(
      [
        {
          label: '$(lock) Local / Loopback (127.0.0.1)',
          description: 'Safest default — local testing or bring-your-own tunnel (Tailscale, SSH, bore)',
          bind: '127.0.0.1' as const,
          useTunnel: false,
        },
        {
          label: '$(broadcast) LAN / Tailscale (0.0.0.0)',
          description: 'Direct over Wi-Fi or Tailscale VPN (hybrid PQ E2E encrypted)',
          bind: '0.0.0.0' as const,
          useTunnel: false,
        },
        {
          label: '$(globe) Internet Quick Tunnel (cloudflared — optional, no account)',
          description: 'Temporary https:// URL; payloads stay hybrid PQ E2E encrypted',
          bind: '127.0.0.1' as const,
          useTunnel: true,
        },
      ],
      { title: 'Start WriTeX Live Session', placeHolder: 'Choose network scope for this session' }
    )
    if (!modePick) return

    const { document, panel } = target
    const author = reviewAuthor(document.uri)
    const email = gitUserEmail(document.uri)
    const initialText = normalizeToLf(document.getText())
    const preambleAuthors = parseChangesAuthors(initialText)
    const { filePath: collabPath, list: collaborators } = await this.readCollaborators(document.uri)

    this.hostLanMode = modePick.bind === '0.0.0.0'
    const server = new LiveSessionServer({
      initialText,
      fileName: path.basename(document.uri.fsPath),
      hostAuthor: { ...author, email },
      collaborators,
      preambleAuthors,
      bindAddress: modePick.bind,
      onApprovalRequest: async (req) => {
        const identityDesc = req.email ? `${req.name} <${req.email}>` : req.name
        const tag = req.isKnown ? 'Known collaborator' : 'Guest'
        const pick = await vscode.window.showInformationMessage(
          `${identityDesc} (${tag} · ID: ${req.suggestedAuthorId}) wants to join ${path.basename(document.uri.fsPath)}.`,
          { modal: false },
          'Admit (Edit)',
          'Admit (Suggest Only)',
          'Deny'
        )
        if (pick === 'Admit (Edit)' || pick === 'Admit (Suggest Only)') {
          const role = pick === 'Admit (Suggest Only)' ? 'suggest' : 'editor'
          if (!req.isKnown && req.email) {
            void this.saveCollaborator(collabPath, collaborators, {
              id: req.suggestedAuthorId,
              name: req.name,
              email: req.email,
              role,
              color: req.color,
            })
          }
          return role
        }
        return 'deny'
      },
      onRemoteDocChange: (newText) => {
        this.scheduleHostDocWrite(document, newText)
      },
      onPeerAwareness: (cursor) => {
        void this.hostPanel?.webview.postMessage({
          type: 'remoteCursor',
          ...cursor,
        } satisfies HostToWebviewMessage)
      },
      onPeersChanged: () => {
        void this.pushHostState()
      },
      onIdleClose: () => {
        this.cleanupHostRefs()
        void vscode.window.showInformationMessage('WriTeX Live Session closed due to inactivity.')
      },
    })

    await server.start()

    let tunnel: ActiveTunnel | null = null
    if (modePick.useTunnel) {
      try {
        tunnel = await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: 'WriTeX Live: Opening temporary cloudflared tunnel…',
          },
          () => startCloudflaredTunnel(server.getPort())
        )
      } catch (err) {
        await server.stop()
        const msg = err instanceof Error ? err.message : String(err)
        void vscode.window.showErrorMessage(`Could not start tunnel: ${msg}`)
        return
      }
    }

    this.hostServer = server
    this.hostTunnel = tunnel
    this.hostDocUri = document.uri
    this.hostPanel = panel

    this.hostDocListener = vscode.workspace.onDidChangeTextDocument((event) => {
      if (this.applyingRemoteToHost) return
      if (event.document.uri.toString() !== document.uri.toString()) return
      if (event.contentChanges.length === 0) return
      this.hostServer?.applyHostText(normalizeToLf(event.document.getText()))
    })

    const joinCode = this.currentJoinCode()
    await vscode.env.clipboard.writeText(joinCode)
    await this.pushHostState()

    const modeNote = tunnel
      ? ' (Internet tunnel · PQ E2E encrypted)'
      : this.hostLanMode
        ? ' (LAN/Tailscale · PQ E2E encrypted)'
        : ' (127.0.0.1 · PQ E2E encrypted)'
    void vscode.window.showInformationMessage(
      `WriTeX Live Session started${modeNote}. Join code copied to clipboard.`
    )
  }

  private scheduleHostDocWrite(document: vscode.TextDocument, newText: string): void {
    this.hostPendingText = newText
    if (this.hostWriteTimer) return
    this.hostWriteTimer = setTimeout(() => {
      this.hostWriteTimer = null
      const textToWrite = this.hostPendingText
      this.hostPendingText = null
      if (textToWrite === null) return

      const currentLf = normalizeToLf(document.getText())
      if (currentLf === textToWrite) return

      const eol = document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n'
      const fullRange = new vscode.Range(
        document.positionAt(0),
        document.positionAt(document.getText().length)
      )
      const edit = new vscode.WorkspaceEdit()
      edit.replace(document.uri, fullRange, denormalizeLineEndings(textToWrite, eol))

      this.applyingRemoteToHost = true
      void vscode.workspace.applyEdit(edit).then(
        () => {
          this.applyingRemoteToHost = false
        },
        () => {
          this.applyingRemoteToHost = false
        }
      )
    }, 60)
  }

  private async pushHostState(): Promise<void> {
    if (!this.hostPanel) return
    const msg: HostToWebviewMessage = {
      type: 'liveState',
      state: this.getActiveLiveState(this.hostDocUri ?? undefined),
    }
    await this.hostPanel.webview.postMessage(msg)
  }

  async joinSession(): Promise<void> {
    if (this.hostServer) {
      void vscode.window.showWarningMessage('Stop your hosted live session before joining another.')
      return
    }
    if (this.guestClient) {
      this.guestPanel?.reveal()
      return
    }

    const joinCode = await vscode.window.showInputBox({
      title: 'Join WriTeX Live Session',
      prompt: 'Paste the join code from the host (writex-live://<host>:<port>#<token>)',
      placeHolder: 'writex-live://127.0.0.1:54321#...',
      ignoreFocusOut: true,
    })
    if (!joinCode?.trim()) return

    const author = reviewAuthor()
    const email = gitUserEmail()

    const client = new LiveSessionClient({
      joinCode: joinCode.trim(),
      name: author.name,
      email,
      preferredId: author.id,
      onRemoteDocChange: (text) => {
        this.guestDocText = text
        this.guestVersion += 1
        void this.guestPanel?.webview.postMessage({
          type: 'externalUpdate',
          text,
          version: this.guestVersion,
        } satisfies HostToWebviewMessage)
      },
      onAwareness: (cursor) => {
        void this.guestPanel?.webview.postMessage({
          type: 'remoteCursor',
          ...cursor,
        } satisfies HostToWebviewMessage)
      },
      onPeersChanged: (peers) => {
        const info = client.getAdmittedInfo()
        if (!info || !this.guestPanel) return
        void this.guestPanel.webview.postMessage({
          type: 'liveState',
          state: {
            mode: 'guest',
            fileName: info.fileName,
            hostName: info.hostName,
            role: info.role,
            peers: peers.map((p) => ({
              peerId: p.peerId,
              authorId: p.authorId,
              name: p.name,
              role: p.role,
              color: p.color,
            })),
          },
        } satisfies HostToWebviewMessage)
      },
      onDisconnected: (reason) => {
        void vscode.window.showInformationMessage(`WriTeX Live: ${reason}`)
        this.guestClient = null
        void this.guestPanel?.webview.postMessage({
          type: 'liveState',
          state: { mode: 'idle' },
        } satisfies HostToWebviewMessage)
      },
    })

    try {
      const admitted = await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: 'WriTeX Live: Waiting for host to admit you…',
          cancellable: true,
        },
        async (_progress, cancelToken) => {
          cancelToken.onCancellationRequested(() => client.disconnect())
          return client.connect()
        }
      )

      this.guestClient = client
      this.guestDocText = admitted.initialText
      this.guestVersion = 1

      const panel = vscode.window.createWebviewPanel(
        'writex.liveGuest',
        `WriTeX Live: ${admitted.fileName}`,
        vscode.ViewColumn.Active,
        {
          enableScripts: true,
          retainContextWhenHidden: true,
          localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'dist')],
        }
      )
      this.guestPanel = panel
      panel.webview.html = buildEditorWebviewHtml(this.context.extensionUri, panel.webview)

      panel.webview.onDidReceiveMessage((msg: WebviewToHostMessage) => {
        if (msg.type === 'ready') {
          const settings = readWritexSettings()
          settings.reviewAuthor = { id: admitted.assignedAuthorId, name: admitted.assignedName }
          void panel.webview.postMessage({
            type: 'init',
            text: this.guestDocText,
            version: this.guestVersion,
            settings,
          } satisfies HostToWebviewMessage)
          void panel.webview.postMessage({
            type: 'liveState',
            state: {
              mode: 'guest',
              fileName: admitted.fileName,
              hostName: admitted.hostName,
              role: admitted.role,
              peers: admitted.peers.map((p) => ({
                peerId: p.peerId,
                authorId: p.authorId,
                name: p.name,
                role: p.role,
                color: p.color,
              })),
            },
          } satisfies HostToWebviewMessage)
          if (admitted.role === 'suggest') {
            void panel.webview.postMessage({ type: 'setSuggesting', on: true } satisfies HostToWebviewMessage)
          }
          return
        }

        if (msg.type === 'edit') {
          let next = this.guestDocText
          // Apply changes in reverse offset order
          const sorted = [...msg.changes].sort((a, b) => b.from - a.from)
          for (const ch of sorted) {
            next = next.slice(0, ch.from) + ch.insert + next.slice(ch.to)
          }
          this.guestDocText = next
          this.guestVersion = msg.version
          this.guestClient?.applyLocalText(next)
          return
        }

        if (msg.type === 'selection') {
          this.guestClient?.sendAwareness(msg.head, msg.anchor)
          return
        }

        if (msg.type === 'liveAction' && msg.action === 'stop') {
          void this.stopSession()
        }
      })

      panel.onDidDispose(() => {
        if (this.guestPanel === panel) {
          this.guestPanel = null
          this.guestClient?.disconnect()
          this.guestClient = null
        }
      })
    } catch (err) {
      client.disconnect()
      const msg = err instanceof Error ? err.message : String(err)
      void vscode.window.showErrorMessage(`Could not join WriTeX Live Session: ${msg}`)
    }
  }

  async stopSession(): Promise<void> {
    if (this.hostServer) {
      const server = this.hostServer
      const panel = this.hostPanel
      this.cleanupHostRefs()
      const { stats, coAuthoredBy } = await server.stop()
      if (panel) {
        void panel.webview.postMessage({
          type: 'liveState',
          state: { mode: 'idle' },
        } satisfies HostToWebviewMessage)
      }
      const summary = formatSessionSummary(stats)
      if (coAuthoredBy) {
        const pick = await vscode.window.showInformationMessage(
          `WriTeX Live Session ended. ${summary}`,
          'Copy Co-authored-by'
        )
        if (pick === 'Copy Co-authored-by') {
          await vscode.env.clipboard.writeText(coAuthoredBy)
        }
      } else {
        void vscode.window.showInformationMessage(`WriTeX Live Session ended. ${summary}`)
      }
      return
    }

    if (this.guestClient) {
      this.guestClient.disconnect()
      this.guestClient = null
      this.guestPanel?.dispose()
      this.guestPanel = null
      void vscode.window.showInformationMessage('Left WriTeX Live Session.')
    }
  }

  private cleanupHostRefs(): void {
    this.hostTunnel?.stop()
    this.hostTunnel = null
    this.hostServer = null
    this.hostDocUri = null
    this.hostDocListener?.dispose()
    this.hostDocListener = null
    if (this.hostWriteTimer) {
      clearTimeout(this.hostWriteTimer)
      this.hostWriteTimer = null
    }
    this.hostPendingText = null
  }

  dispose(): void {
    void this.stopSession()
    this.panelsByUri.clear()
  }
}
