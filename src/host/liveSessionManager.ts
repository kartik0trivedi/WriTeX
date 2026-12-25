import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import * as vscode from 'vscode'
import {
  type CollaboratorRecord,
  formatSessionSummary,
  parseCollaboratorsJson,
  serializeCollaboratorsJson,
} from '../shared/collaborators'
import { detectDialectFromPath } from '../shared/dialect'
import { extractLabels, parseBibtex } from '../shared/latexIndex'
import { scanLiveFolder, toPosixRelPath } from '../shared/liveFolder'
import type {
  BibEntry,
  HostToWebviewMessage,
  LabelEntry,
  LiveSessionState,
  WebviewToHostMessage,
} from '../shared/messages'
import { HostFileMerge, SyncHost } from '../shared/editSync'
import { parseChangesAuthors } from '../shared/review'
import { denormalizeLineEndings, lfOffsetToHostOffset, normalizeToLf } from '../shared/textDiff'
import { extractTypstLabels } from '../shared/typstIndex'
import {
  buildEditorWebviewHtml,
  gitUserEmail,
  readWritexSettings,
  reviewAuthor,
  savePageZoom,
} from './baseTextProvider'
import { LiveSessionClient } from './liveSessionClient'
import { LiveSessionServer, getLanIpv4, getTailscaleIpv4 } from './liveSessionServer'
import { collectStyleRulesForDocument } from './packageIntrospector'
import {
  type ActiveTunnel,
  startCloudflaredTunnel,
  startTailscaleFunnel,
} from './tunnelManager'

export class LiveSessionManager implements vscode.Disposable {
  private hostServer: LiveSessionServer | null = null
  private hostTunnel: ActiveTunnel | null = null
  private hostDocUri: vscode.Uri | null = null
  private hostFolderDir: string | null = null
  private hostFolderName: string | null = null
  private hostPanel: vscode.WebviewPanel | null = null
  private hostDocListener: vscode.Disposable | null = null
  private readonly hostWriteTimers = new Map<
    string,
    { run: () => void; timer: ReturnType<typeof setTimeout> }
  >()
  private readonly hostMerges = new Map<string, HostFileMerge>()
  private hostLanMode = false

  private guestClient: LiveSessionClient | null = null
  private guestPanel: vscode.WebviewPanel | null = null
  private guestSync = new SyncHost(0, '')
  private guestActiveFile = ''

  private readonly panelsByUri = new Map<string, { panel: vscode.WebviewPanel; document: vscode.TextDocument }>()

  constructor(private readonly context: vscode.ExtensionContext) {}

  private onStateChanged: ((state: LiveSessionState) => void) | null = null
  private guestPanelBridge: {
    registerGuestPanel: (panel: vscode.WebviewPanel, fileName: string) => vscode.Disposable
    updateGuestPanelFile: (panel: vscode.WebviewPanel, fileName: string) => void
    observeGuestMessage: (panel: vscode.WebviewPanel, message: WebviewToHostMessage) => void
  } | null = null

  setStateListener(fn: (state: LiveSessionState) => void): void {
    this.onStateChanged = fn
  }

  setGuestPanelBridge(bridge: {
    registerGuestPanel: (panel: vscode.WebviewPanel, fileName: string) => vscode.Disposable
    updateGuestPanelFile: (panel: vscode.WebviewPanel, fileName: string) => void
    observeGuestMessage: (panel: vscode.WebviewPanel, message: WebviewToHostMessage) => void
  }): void {
    this.guestPanelBridge = bridge
  }

  async runLiveAction(
    action: 'start' | 'join' | 'stop' | 'copyJoinCode' | 'kick' | 'switchFile',
    peerId?: string,
    file?: string
  ): Promise<void> {
    if (action === 'start') {
      await this.startHosting()
    } else if (action === 'join') {
      await this.joinSession()
    } else if (action === 'stop') {
      await this.stopSession()
    } else if (action === 'copyJoinCode') {
      if (this.hostServer) {
        await vscode.env.clipboard.writeText(this.currentJoinCode())
        void vscode.window.showInformationMessage('WriTeX Live join code copied to clipboard.')
      }
    } else if (action === 'kick' && peerId) {
      this.hostServer?.kickPeer(peerId)
    } else if (action === 'switchFile' && file) {
      await this.switchLiveFile(file)
    }
  }

  private async switchLiveFile(relPath: string): Promise<void> {
    if (this.hostServer && this.hostFolderDir) {
      if (!this.hostServer.getSharedFiles().includes(relPath)) return
      const targetUri = vscode.Uri.file(path.join(this.hostFolderDir, relPath))
      const lower = relPath.toLowerCase()
      if (lower.endsWith('.tex')) {
        await vscode.commands.executeCommand('vscode.openWith', targetUri, 'writex.visualEditor')
      } else if (lower.endsWith('.typ')) {
        await vscode.commands.executeCommand('vscode.openWith', targetUri, 'writex.typEditor')
      } else {
        await vscode.window.showTextDocument(targetUri)
      }
      void this.pushHostState()
      return
    }

    if (this.guestClient && this.guestPanel) {
      const info = this.guestClient.getAdmittedInfo()
      if (!info || !info.files.includes(relPath)) return
      this.guestActiveFile = relPath
      this.resetGuestSync(this.guestClient.getFileText(relPath))
      this.guestPanel.title = `WriTeX Live: ${relPath}`
      this.guestPanelBridge?.updateGuestPanelFile(this.guestPanel, relPath)
      const settings = readWritexSettings()
      settings.dialect = detectDialectFromPath(relPath)
      settings.reviewAuthor = { id: info.assignedAuthorId, name: info.assignedName }
      settings.capabilities = {
        zotero: false,
        sourceToggle: false,
        imageUpload: false,
        buildPdf: false,
      }
      void this.guestPanel.webview.postMessage({
        type: 'init',
        text: this.guestSync.text,
        epoch: this.guestSync.epoch,
        settings,
      } satisfies HostToWebviewMessage)
      if (info.styleRules) {
        void this.guestPanel.webview.postMessage({
          type: 'styleRules',
          pack: info.styleRules,
        } satisfies HostToWebviewMessage)
      }
      this.guestClient.sendAwareness(0, 0, relPath)
      const state = this.buildGuestState(info, info.peers)
      this.onStateChanged?.(state)
      void this.guestPanel.webview.postMessage({
        type: 'liveState',
        state,
      } satisfies HostToWebviewMessage)
      if (info.role === 'suggest') {
        void this.guestPanel.webview.postMessage({
          type: 'setSuggesting',
          on: true,
        } satisfies HostToWebviewMessage)
      }
    }
  }

  private resetGuestSync(text: string): void {
    this.guestSync = new SyncHost(this.guestSync.epoch + 1, text)
  }

  private relPathForHostUri(uri: vscode.Uri): string | null {
    if (!this.hostServer) return null
    if (this.hostFolderDir) {
      const rel = toPosixRelPath(path.relative(this.hostFolderDir, uri.fsPath))
      return this.hostServer.getSharedFiles().includes(rel) ? rel : null
    }
    if (this.hostDocUri?.toString() === uri.toString()) {
      return this.hostServer.entryFile
    }
    return null
  }

  private buildGuestState(
    info: NonNullable<ReturnType<LiveSessionClient['getAdmittedInfo']>>,
    peers: ReturnType<LiveSessionServer['getConnectedPeers']>
  ): LiveSessionState {
    return {
      mode: 'guest',
      fileName: this.guestActiveFile || info.fileName,
      hostName: info.hostName,
      role: info.role,
      scope: info.scope,
      folderName: info.folderName,
      files: info.files,
      activeFile: this.guestActiveFile || info.entryFile,
      peers: peers.map((p) => ({
        peerId: p.peerId,
        authorId: p.authorId,
        name: p.name,
        role: p.role,
        color: p.color,
        activeFile: p.activeFile,
      })),
    }
  }

  private activeHostedUri(): vscode.Uri | undefined {
    for (const entry of this.panelsByUri.values()) {
      if (entry.panel.active && this.relPathForHostUri(entry.document.uri) !== null) {
        return entry.document.uri
      }
    }
    return this.hostDocUri ?? undefined
  }

  registerPanel(panel: vscode.WebviewPanel, document: vscode.TextDocument): vscode.Disposable {
    const key = document.uri.toString()
    this.panelsByUri.set(key, { panel, document })
    if (this.relPathForHostUri(document.uri) !== null) {
      if (this.hostDocUri?.toString() === key) this.hostPanel = panel
      void this.pushHostState()
    }
    const viewState = panel.onDidChangeViewState((event) => {
      if (!event.webviewPanel.active) return
      const rel = this.relPathForHostUri(document.uri)
      if (rel !== null) {
        this.hostServer?.broadcastHostAwareness(0, 0, rel)
        void this.pushHostState()
      }
    })
    return new vscode.Disposable(() => {
      viewState.dispose()
      if (this.panelsByUri.get(key)?.panel === panel) {
        this.panelsByUri.delete(key)
      }
      if (this.hostPanel === panel) {
        this.hostPanel = null
      }
    })
  }

  isHostedDocument(uri: vscode.Uri): boolean {
    return this.relPathForHostUri(uri) !== null
  }

  /** Returns all shared LaTeX source files for pre-compile safety scanning when hosting. */
  getHostedFilesForSafetyScan(uri: vscode.Uri): Array<{ name: string; content: string }> | null {
    if (!this.hostServer || this.relPathForHostUri(uri) === null) return null
    return this.hostServer
      .getSharedFiles()
      .filter((f) => /\.(?:tex|sty|cls)$/i.test(f))
      .map((f) => ({ name: f, content: this.hostServer!.getFileText(f) }))
  }

  /** Returns all shared Typst source files for pre-compile safety scanning when hosting. */
  getHostedTypstFilesForSafetyScan(
    uri: vscode.Uri
  ): Array<{ name: string; content: string }> | null {
    if (!this.hostServer || this.relPathForHostUri(uri) === null) return null
    return this.hostServer
      .getSharedFiles()
      .filter((f) => f.toLowerCase().endsWith('.typ'))
      .map((f) => ({ name: f, content: this.hostServer!.getFileText(f) }))
  }

  private currentJoinCode(): string {
    if (!this.hostServer) return ''
    if (this.hostTunnel) {
      return `${this.hostTunnel.publicUrl}#${this.hostServer.token}`
    }
    return this.hostServer.getJoinCode()
  }

  getActiveLiveState(documentUri?: vscode.Uri): LiveSessionState {
    if (this.hostServer && this.hostDocUri) {
      const rel = documentUri ? this.relPathForHostUri(documentUri) : this.hostServer.entryFile
      if (!documentUri || rel !== null) {
        return {
          mode: 'hosting',
          fileName: path.basename(this.hostDocUri.fsPath),
          joinCode: this.currentJoinCode(),
          lanMode: this.hostLanMode,
          scope: this.hostServer.scope,
          folderName: this.hostFolderName ?? undefined,
          files: this.hostServer.getSharedFiles(),
          activeFile: rel ?? this.hostServer.entryFile,
          peers: this.hostServer.getConnectedPeers().map((p) => ({
            peerId: p.peerId,
            authorId: p.authorId,
            name: p.name,
            role: p.role,
            color: p.color,
            activeFile: p.activeFile,
          })),
        }
      }
    }
    if (this.guestClient) {
      const info = this.guestClient.getAdmittedInfo()
      if (info) {
        return this.buildGuestState(info, info.peers)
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
      if (this.relPathForHostUri(document.uri) !== null) {
        if (this.hostDocUri?.toString() === document.uri.toString()) {
          this.hostPanel = panel
        }
        void this.pushHostState()
      }
      return
    }

    if (message.type === 'selection') {
      const rel = this.relPathForHostUri(document.uri)
      if (this.hostServer && rel !== null) {
        this.hostServer.broadcastHostAwareness(message.head, message.anchor, rel)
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
    } else if (message.action === 'switchFile' && message.file) {
      await this.switchLiveFile(message.file)
    }
  }

  private resolveActiveTexDocument(): { document: vscode.TextDocument; panel: vscode.WebviewPanel | null } | null {
    for (const entry of this.panelsByUri.values()) {
      if (entry.panel.active) return entry
    }
    const activeEditor = vscode.window.activeTextEditor
    if (activeEditor && /\.(?:tex|typ)$/i.test(activeEditor.document.uri.fsPath)) {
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
      void vscode.window.showWarningMessage('Open a .tex or .typ file first to start a WriTeX Live Session.')
      return
    }

    const { document, panel } = target
    const folderDir = path.dirname(document.uri.fsPath)
    const folderName = path.basename(folderDir)
    const entryFile = path.basename(document.uri.fsPath)

    const scopePick = await vscode.window.showQuickPick(
      [
        {
          label: `$(file) This file (${entryFile})`,
          description: 'Share only this single file',
          scope: 'file' as const,
        },
        {
          label: `$(folder) Folder (${folderName}/)`,
          description: 'Share all .tex, .typ, .bib, .sty/.cls, and figure files in this folder',
          scope: 'folder' as const,
        },
      ],
      { title: 'Start WriTeX Live Session (1/2)', placeHolder: 'Choose what to share' }
    )
    if (!scopePick) return

    const tailscaleIp = getTailscaleIpv4()
    const lanIp = getLanIpv4()
    type NetworkPickItem = vscode.QuickPickItem & {
      bind?: string
      tunnelKind?: 'none' | 'tailscale-funnel' | 'cloudflared'
      modeLabel?: string
    }
    const networkOptions: NetworkPickItem[] = [
      { label: 'Private', kind: vscode.QuickPickItemKind.Separator },
      {
        label: '$(lock) This computer only (127.0.0.1)',
        description: 'Local testing, or pair with your own SSH / ngrok tunnel',
        bind: '127.0.0.1',
        tunnelKind: 'none',
        modeLabel: '127.0.0.1 · PQ E2E encrypted',
      },
    ]
    if (tailscaleIp) {
      networkOptions.push({
        label: `$(shield) Tailscale (${tailscaleIp})`,
        description: 'Co-authors on your Tailscale network only',
        bind: tailscaleIp,
        tunnelKind: 'none',
        modeLabel: `Tailscale ${tailscaleIp} · PQ E2E encrypted`,
      })
    }
    networkOptions.push(
      {
        label: `$(broadcast) Local Wi-Fi / LAN (${lanIp})`,
        description: 'Co-authors on the same Wi-Fi or office network',
        bind: '0.0.0.0',
        tunnelKind: 'none',
        modeLabel: `LAN ${lanIp} · PQ E2E encrypted`,
      },
      { label: 'Public link', kind: vscode.QuickPickItemKind.Separator },
      {
        label: '$(globe) Tailscale Funnel',
        description: 'Your *.ts.net HTTPS link — no Tailscale needed for guests',
        bind: '127.0.0.1',
        tunnelKind: 'tailscale-funnel',
        modeLabel: 'Tailscale Funnel · PQ E2E encrypted',
      },
      {
        label: '$(globe) Cloudflare Quick Tunnel',
        description: 'Throwaway HTTPS link — no account needed',
        bind: '127.0.0.1',
        tunnelKind: 'cloudflared',
        modeLabel: 'Cloudflare tunnel · PQ E2E encrypted',
      }
    )

    const modePick = await vscode.window.showQuickPick(networkOptions, {
      title: 'Start WriTeX Live Session (2/2)',
      placeHolder: 'Choose who can reach this session (all are E2E encrypted & require your approval)',
    })
    if (!modePick || !modePick.bind || !modePick.tunnelKind) return

    const author = reviewAuthor(document.uri)
    const email = gitUserEmail(document.uri)
    const initialText = normalizeToLf(document.getText())
    const preambleAuthors = parseChangesAuthors(initialText)
    const { filePath: collabPath, list: collaborators } = await this.readCollaborators(document.uri)

    const distDir = path.join(this.context.extensionUri.fsPath, 'dist')
    const parsedTex = path.parse(document.uri.fsPath)
    const pdfPath = path.join(parsedTex.dir, `${parsedTex.name}.pdf`)

    let additionalFiles: Array<{ path: string; content: string }> | undefined
    if (scopePick.scope === 'folder') {
      const scan = await scanLiveFolder(folderDir, entryFile)
      additionalFiles = scan.editableFiles.filter((f) => f.path !== entryFile)
    }
    const styleRules = await collectStyleRulesForDocument(document)

    this.hostLanMode = modePick.bind !== '127.0.0.1'
    const server = new LiveSessionServer({
      initialText,
      fileName: entryFile,
      hostAuthor: { ...author, email },
      collaborators,
      preambleAuthors,
      bindAddress: modePick.bind,
      staticDistDir: distDir,
      pdfPath,
      folderRootDir: scopePick.scope === 'folder' ? folderDir : undefined,
      folderName: scopePick.scope === 'folder' ? folderName : undefined,
      entryRelPath: entryFile,
      additionalFiles,
      styleRules,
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
      onRemoteDocChange: (newText, _peer, filePath) => {
        const targetRel = filePath ?? entryFile
        this.scheduleHostDocWrite(targetRel, document, newText)
      },
      onPeerAwareness: (cursor) => {
        for (const entry of this.panelsByUri.values()) {
          const panelRel = this.relPathForHostUri(entry.document.uri)
          if (panelRel === null) continue
          if (!cursor.file || cursor.file === panelRel) {
            void entry.panel.webview.postMessage({
              type: 'remoteCursor',
              ...cursor,
            } satisfies HostToWebviewMessage)
          } else {
            void entry.panel.webview.postMessage({
              type: 'removeRemoteCursor',
              peerId: cursor.peerId,
            } satisfies HostToWebviewMessage)
          }
        }
      },
      onPeerDisconnected: (peerId) => {
        for (const entry of this.panelsByUri.values()) {
          if (this.relPathForHostUri(entry.document.uri) === null) continue
          void entry.panel.webview.postMessage({
            type: 'removeRemoteCursor',
            peerId,
          } satisfies HostToWebviewMessage)
        }
      },
      onPeersChanged: () => {
        void this.pushHostState()
      },
      onIdleClose: () => {
        this.cleanupHostRefs()
        this.onStateChanged?.({ mode: 'idle' })
        for (const entry of this.panelsByUri.values()) {
          void entry.panel.webview.postMessage({
            type: 'liveState',
            state: { mode: 'idle' },
          } satisfies HostToWebviewMessage)
        }
        void vscode.window.showInformationMessage('WriTeX Live Session closed due to inactivity.')
      },
    })

    await server.start()

    let tunnel: ActiveTunnel | null = null
    if (modePick.tunnelKind !== 'none') {
      const isFunnel = modePick.tunnelKind === 'tailscale-funnel'
      try {
        tunnel = await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: isFunnel
              ? 'WriTeX Live: Opening Tailscale Funnel…'
              : 'WriTeX Live: Opening temporary cloudflared tunnel…',
          },
          () =>
            isFunnel
              ? startTailscaleFunnel(server.getPort())
              : startCloudflaredTunnel(server.getPort())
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
    this.hostFolderDir = scopePick.scope === 'folder' ? folderDir : null
    this.hostFolderName = scopePick.scope === 'folder' ? folderName : null
    this.hostPanel = panel

    this.hostDocListener = vscode.workspace.onDidChangeTextDocument((event) => {
      if (event.contentChanges.length === 0) return
      const rel = this.relPathForHostUri(event.document.uri)
      if (rel === null || !this.hostServer) return
      let merge = this.hostMerges.get(rel)
      if (!merge) {
        merge = new HostFileMerge(this.hostServer.getFileText(rel))
        this.hostMerges.set(rel, merge)
      }
      const shared = merge.documentChanged(
        normalizeToLf(event.document.getText()),
        event.document.eol === vscode.EndOfLine.LF
          ? event.contentChanges.map((c) => ({
              from: c.rangeOffset,
              to: c.rangeOffset + c.rangeLength,
              insert: c.text,
            }))
          : undefined
      )
      if (shared !== null) this.hostServer.applyHostFileText(rel, shared)
    })

    const joinCode = this.currentJoinCode()
    await vscode.env.clipboard.writeText(joinCode)
    await this.pushHostState()

    const modeNote = ` (${modePick.modeLabel})`
    void vscode.window.showInformationMessage(
      `WriTeX Live Session started${modeNote}. Join code copied to clipboard.`
    )
  }

  /** Queues a guest's edit for the host's copy of the file. */
  private scheduleHostDocWrite(relPath: string, entryDocument: vscode.TextDocument, newText: string): void {
    const targetUri =
      this.hostFolderDir && relPath !== this.hostServer?.entryFile
        ? vscode.Uri.file(path.join(this.hostFolderDir, relPath))
        : entryDocument.uri
    const openDoc = this.findOpenDocument(targetUri)
    if (openDoc) {
      const documentText = normalizeToLf(openDoc.getText())
      let merge = this.hostMerges.get(relPath)
      if (!merge || (!merge.busy && merge.base !== documentText)) {
        merge = new HostFileMerge(documentText)
        this.hostMerges.set(relPath, merge)
      }
      merge.guestEdited(newText)
    } else {
      this.hostMerges.delete(relPath)
    }
    this.queueHostWrite(relPath, targetUri)
  }

  private findOpenDocument(uri: vscode.Uri): vscode.TextDocument | undefined {
    return vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString())
  }

  private queueHostWrite(relPath: string, targetUri: vscode.Uri, attempt = 0): void {
    if (this.hostWriteTimers.has(relPath)) return
    const run = () => {
      this.hostWriteTimers.delete(relPath)
      void this.writeGuestEdits(relPath, targetUri, attempt)
    }
    this.hostWriteTimers.set(relPath, { run, timer: setTimeout(run, 60) })
  }

  private async writeGuestEdits(relPath: string, targetUri: vscode.Uri, attempt: number): Promise<void> {
    const server = this.hostServer
    if (!server) return
    const openDoc = this.findOpenDocument(targetUri)
    if (!openDoc) {
      // Not open in VS Code: write directly to disk inside the shared folder
      this.hostMerges.delete(relPath)
      if (this.hostFolderDir) await fs.writeFile(targetUri.fsPath, server.getFileText(relPath), 'utf8')
      return
    }

    let merge = this.hostMerges.get(relPath)
    if (!merge) {
      // Opened since the guest's edit arrived
      merge = new HostFileMerge(normalizeToLf(openDoc.getText()))
      merge.guestEdited(server.getFileText(relPath))
      this.hostMerges.set(relPath, merge)
    }
    if (merge.busy || !merge.hasPending) return

    const rawText = openDoc.getText()
    const eol = openDoc.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n'
    const edit = new vscode.WorkspaceEdit()
    for (const change of merge.beginWrite()) {
      const range = new vscode.Range(
        openDoc.positionAt(lfOffsetToHostOffset(rawText, change.from)),
        openDoc.positionAt(lfOffsetToHostOffset(rawText, change.to))
      )
      edit.replace(openDoc.uri, range, denormalizeLineEndings(change.insert, eol))
    }
    let applied = false
    try {
      applied = await vscode.workspace.applyEdit(edit)
    } catch (err) {
      console.error('[WriTeX Live] Failed to write guest edit:', err)
    }
    merge.endWrite(applied)
    // Refused because the host was typing at that moment, or more arrived meanwhile
    if (this.hostServer === server && merge.hasPending && attempt < 20) {
      this.queueHostWrite(relPath, targetUri, applied ? 0 : attempt + 1)
    }
  }

  private async pushHostState(): Promise<void> {
    const state = this.getActiveLiveState(this.activeHostedUri())
    this.onStateChanged?.(state)
    for (const entry of this.panelsByUri.values()) {
      const rel = this.relPathForHostUri(entry.document.uri)
      if (rel === null) continue
      const panelState = this.getActiveLiveState(entry.document.uri)
      await entry.panel.webview.postMessage({
        type: 'liveState',
        state: panelState,
      } satisfies HostToWebviewMessage)
    }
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
      onRemoteDocChange: (text, filePath) => {
        const active = this.guestActiveFile || client.getAdmittedInfo()?.entryFile || ''
        if (filePath && filePath !== active) return
        void this.guestPanel?.webview.postMessage({
          type: 'externalUpdate',
          ...this.guestSync.external(text),
        } satisfies HostToWebviewMessage)
      },
      onEditRejected: (text) => {
        void this.guestPanel?.webview.postMessage({ type: 'notice', text } satisfies HostToWebviewMessage)
      },
      onAwareness: (cursor) => {
        const active = this.guestActiveFile || client.getAdmittedInfo()?.entryFile || ''
        if (cursor.file && active && cursor.file !== active) {
          void this.guestPanel?.webview.postMessage({
            type: 'removeRemoteCursor',
            peerId: cursor.peerId,
          } satisfies HostToWebviewMessage)
          return
        }
        void this.guestPanel?.webview.postMessage({
          type: 'remoteCursor',
          ...cursor,
        } satisfies HostToWebviewMessage)
      },
      onPeerLeft: (peerId) => {
        void this.guestPanel?.webview.postMessage({
          type: 'removeRemoteCursor',
          peerId,
        } satisfies HostToWebviewMessage)
      },
      onPeersChanged: (peers) => {
        const info = client.getAdmittedInfo()
        if (!info || !this.guestPanel) return
        info.peers = peers
        const state = this.buildGuestState(info, peers)
        this.onStateChanged?.(state)
        void this.guestPanel.webview.postMessage({
          type: 'liveState',
          state,
        } satisfies HostToWebviewMessage)
      },
      onDisconnected: (reason) => {
        void vscode.window.showInformationMessage(`WriTeX Live: ${reason}`)
        this.guestClient = null
        this.onStateChanged?.({ mode: 'idle' })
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
      this.guestActiveFile = admitted.entryFile
      this.resetGuestSync(admitted.initialText)
      this.onStateChanged?.(this.buildGuestState(admitted, admitted.peers))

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
      const sidebarReg = this.guestPanelBridge?.registerGuestPanel(panel, admitted.entryFile)

      const guestSettings = () => {
        const settings = readWritexSettings()
        settings.dialect = detectDialectFromPath(this.guestActiveFile || admitted.entryFile)
        settings.reviewAuthor = { id: admitted.assignedAuthorId, name: admitted.assignedName }
        settings.capabilities = {
          zotero: false,
          sourceToggle: false,
          imageUpload: false,
          buildPdf: false,
        }
        return settings
      }
      const zoomListener = vscode.workspace.onDidChangeConfiguration((event) => {
        if (!event.affectsConfiguration('writex.pageZoom')) return
        void panel.webview.postMessage({
          type: 'settings',
          settings: guestSettings(),
        } satisfies HostToWebviewMessage)
      })
      panel.onDidDispose(() => zoomListener.dispose())

      panel.webview.onDidReceiveMessage((msg: WebviewToHostMessage) => {
        this.guestPanelBridge?.observeGuestMessage(panel, msg)
        if (msg.type === 'setPageZoom') {
          savePageZoom(msg.percent)
          return
        }

        if (msg.type === 'ready') {
          const settings = guestSettings()
          this.resetGuestSync(this.guestSync.text)
          void panel.webview.postMessage({
            type: 'init',
            text: this.guestSync.text,
            epoch: this.guestSync.epoch,
            settings,
          } satisfies HostToWebviewMessage)
          if (admitted.styleRules) {
            void panel.webview.postMessage({
              type: 'styleRules',
              pack: admitted.styleRules,
            } satisfies HostToWebviewMessage)
          }
          const guestState = this.buildGuestState(admitted, admitted.peers)
          this.onStateChanged?.(guestState)
          void panel.webview.postMessage({
            type: 'liveState',
            state: guestState,
          } satisfies HostToWebviewMessage)
          if (admitted.role === 'suggest') {
            void panel.webview.postMessage({ type: 'setSuggesting', on: true } satisfies HostToWebviewMessage)
          }
          this.guestClient?.sendAwareness(0, 0, this.guestActiveFile)
          return
        }

        if (msg.type === 'requestCompletions') {
          const citations: BibEntry[] = []
          const labels: LabelEntry[] = []
          for (const f of admitted.files) {
            const text = this.guestClient?.getFileText(f) ?? ''
            const lower = f.toLowerCase()
            if (lower.endsWith('.bib')) citations.push(...parseBibtex(text, f))
            else if (lower.endsWith('.tex')) labels.push(...extractLabels(text, f))
            else if (lower.endsWith('.typ')) labels.push(...extractTypstLabels(text, f))
          }
          void panel.webview.postMessage({
            type: 'completions',
            citations,
            labels,
          } satisfies HostToWebviewMessage)
          return
        }

        if (msg.type === 'ensureReviewSetup') {
          this.guestClient?.sendEnsureReviewSetup()
          return
        }

        if (msg.type === 'openLink') {
          if (/^https?:\/\//i.test(msg.url)) {
            void vscode.env.openExternal(vscode.Uri.parse(msg.url))
          }
          return
        }

        if (msg.type === 'edit') {
          if (msg.epoch !== this.guestSync.epoch) return
          const prepared = this.guestSync.prepare(msg)
          if (!prepared) {
            this.resetGuestSync(this.guestSync.text)
            void panel.webview.postMessage({
              type: 'syncReset',
              epoch: this.guestSync.epoch,
              text: this.guestSync.text,
            } satisfies HostToWebviewMessage)
            return
          }
          this.guestSync.commit(prepared)
          void panel.webview.postMessage({
            type: 'editAck',
            epoch: this.guestSync.epoch,
            ack: prepared.seq,
          } satisfies HostToWebviewMessage)
          this.guestClient?.applyLocalText(prepared.text, this.guestActiveFile)
          return
        }

        if (msg.type === 'selection') {
          this.guestClient?.sendAwareness(msg.head, msg.anchor, this.guestActiveFile)
          return
        }

        if (msg.type === 'openInclude') {
          const isTyp = this.guestActiveFile.toLowerCase().endsWith('.typ')
          const defaultExt = isTyp ? '.typ' : '.tex'
          const targetRel = /\.(?:tex|typ)$/i.test(msg.target)
            ? msg.target
            : `${msg.target}${defaultExt}`
          const normalized = targetRel.replace(/^\.\//, '')
          if (admitted.files.includes(normalized)) {
            void this.switchLiveFile(normalized)
          }
          return
        }

        if (msg.type === 'liveAction' && msg.action === 'stop') {
          void this.stopSession()
        } else if (msg.type === 'liveAction' && msg.action === 'switchFile' && msg.file) {
          void this.switchLiveFile(msg.file)
        }
      })

      panel.onDidDispose(() => {
        sidebarReg?.dispose()
        if (this.guestPanel === panel) {
          this.guestPanel = null
          this.guestClient?.disconnect()
          this.guestClient = null
          this.onStateChanged?.({ mode: 'idle' })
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
      const panels = Array.from(this.panelsByUri.values()).map((e) => e.panel)
      this.cleanupHostRefs()
      const { stats, coAuthoredBy } = await server.stop()
      this.onStateChanged?.({ mode: 'idle' })
      for (const panel of panels) {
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
      this.onStateChanged?.({ mode: 'idle' })
      void vscode.window.showInformationMessage('Left WriTeX Live Session.')
    }
  }

  private cleanupHostRefs(): void {
    // Save guests' last edits before the session goes away
    for (const { run, timer } of [...this.hostWriteTimers.values()]) {
      clearTimeout(timer)
      run()
    }
    this.hostWriteTimers.clear()
    this.hostTunnel?.stop()
    this.hostTunnel = null
    this.hostServer = null
    this.hostDocUri = null
    this.hostFolderDir = null
    this.hostFolderName = null
    this.hostDocListener?.dispose()
    this.hostDocListener = null
    this.hostMerges.clear()
  }

  dispose(): void {
    void this.stopSession()
    this.panelsByUri.clear()
  }
}
