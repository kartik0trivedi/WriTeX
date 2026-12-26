import { randomBytes } from 'node:crypto'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import * as vscode from 'vscode'
import { DEFAULT_MARKER_STATE, LAYOUT_CATEGORIES, type MarkerState } from '../shared/layout'
import type { HostToWebviewMessage, LayoutReport, LiveSessionState, WebviewToHostMessage } from '../shared/messages'
import { bibKeys, usesBiblatex } from '../shared/project'
import { reviewSetupChanges } from '../shared/review'
import { TYPST_REVIEW_PREAMBLE, hasTypstReviewSetup } from '../shared/typstReview'
import type {
  HostToSidebarMessage,
  SidebarGitRefs,
  SidebarGrammarSource,
  SidebarProject,
  SidebarToHostMessage,
  ZoteroStatus,
} from '../shared/sidebarMessages'
import type { CommandVisualRole } from '../shared/styleRules'
import { reviewAuthor } from './baseTextProvider'
import { TEX_VIEW_TYPE, viewTypeForUri } from './editorToggle'
import { listGitRefs, readGitFileAtRef } from './gitDiffService'
import {
  type ProjectData,
  collectProject,
  forgetProjectRoots,
  readText,
  resolveIncludeTarget,
  resolveProjectRoot,
} from './projectIndex'
import { ZoteroError, exportEntries, pickCitationKeys, probeBetterBibTeX } from './zotero'
import {
  collectGrammarForDocument,
  getDisabledGrammarSources,
  setDisabledGrammarSources,
} from './packageIntrospector'

const MARKERS_KEY = 'writex.layoutMarkers'
const DISABLED_SOURCES_KEY = 'writex.disabledGrammarSources'
const RULES_FILE = 'writex-rules.json'

const VALID_ROLES = new Set<CommandVisualRole>([
  'heading1',
  'heading2',
  'heading3',
  'heading4',
  'bold',
  'italic',
  'code',
  'underline',
  'cite',
  'ref',
  'label',
  'hide',
])

interface PanelEntry {
  document?: vscode.TextDocument
  guestFileName?: string
  report?: LayoutReport
}

/**
 * The WriTeX activity-bar view (Commands · Layout · Edit) and the bridge between it
 * and the visual editor panels. Only the active visual editor is shown in the view.
 */
export class WritexSidebarProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  static readonly viewId = 'writex.sidebar'

  private view?: vscode.WebviewView
  private liveState: LiveSessionState = { mode: 'idle' }
  private liveActionHandler: ((
    action: 'start' | 'join' | 'stop' | 'copyJoinCode' | 'kick' | 'switchFile',
    peerId?: string,
    file?: string
  ) => void) | null = null

  setLiveActionHandler(
    fn: (
      action: 'start' | 'join' | 'stop' | 'copyJoinCode' | 'kick' | 'switchFile',
      peerId?: string,
      file?: string
    ) => void
  ): void {
    this.liveActionHandler = fn
  }

  setLiveState(state: LiveSessionState): void {
    this.liveState = state
    this.post({ type: 'liveState', state })
  }
  private readonly panels = new Map<vscode.WebviewPanel, PanelEntry>()
  private active?: vscode.WebviewPanel
  private markers: MarkerState
  private grammar: SidebarGrammarSource[] = []
  private project: ProjectData | null = null
  private projectTimer: NodeJS.Timeout | undefined
  private zotero: ZoteroStatus = 'unknown'
  private gitRefs: SidebarGitRefs = { inRepo: false, refs: [], activeRef: null }
  /** Offsets to reveal once a just-opened editor has loaded, keyed by file path. */
  private readonly pendingReveal = new Map<string, number>()
  private readonly grammarChangedEmitter = new vscode.EventEmitter<void>()
  private readonly disposables: vscode.Disposable[] = []

  /** Fires when grammar sources or rule files change, so editors can re-push style rules. */
  readonly onDidChangeGrammar = this.grammarChangedEmitter.event

  constructor(private readonly context: vscode.ExtensionContext) {
    const stored = context.globalState.get<MarkerState>(MARKERS_KEY)
    this.markers = sanitizeMarkers(stored) ?? DEFAULT_MARKER_STATE
    setDisabledGrammarSources(context.workspaceState.get<string[]>(DISABLED_SOURCES_KEY, []))

    this.disposables.push(
      vscode.window.onDidChangeActiveTextEditor(() => this.pushState()),
      vscode.workspace.onDidSaveTextDocument((doc) => {
        if (doc.uri.fsPath.endsWith('.json') && doc.uri.fsPath.includes(`${path.sep}.writex${path.sep}`)) {
          this.grammarChangedEmitter.fire()
          void this.refreshGrammar()
        }
        if (/\.(tex|bib)$/i.test(doc.uri.fsPath)) {
          forgetProjectRoots()
          this.scheduleProjectRefresh(200)
        }
      })
    )
  }

  static register(context: vscode.ExtensionContext, provider: WritexSidebarProvider): vscode.Disposable {
    return vscode.window.registerWebviewViewProvider(WritexSidebarProvider.viewId, provider, {
      webviewOptions: { retainContextWhenHidden: true },
    })
  }

  dispose(): void {
    for (const d of this.disposables) d.dispose()
    this.grammarChangedEmitter.dispose()
  }

  get markerState(): MarkerState {
    return this.markers
  }

  // ---------------------------------------------------------------------------
  // Visual editor panels

  registerPanel(panel: vscode.WebviewPanel, document: vscode.TextDocument): vscode.Disposable {
    this.panels.set(panel, { document })
    if (panel.active) this.setActive(panel)

    const viewState = panel.onDidChangeViewState((event) => {
      if (event.webviewPanel.active) this.setActive(event.webviewPanel)
      else if (this.active === event.webviewPanel) {
        this.active = undefined
        this.pushState()
        this.post({ type: 'liveState', state: this.liveState })
      }
    })

    return new vscode.Disposable(() => {
      viewState.dispose()
      this.panels.delete(panel)
      if (this.active === panel) {
        this.active = undefined
        this.pushState()
      }
    })
  }

  /** Registers a joined Live Guest panel so the sidebar shows Review & Layout for it. */
  registerGuestPanel(panel: vscode.WebviewPanel, fileName: string): vscode.Disposable {
    this.panels.set(panel, { guestFileName: fileName })
    if (panel.active) this.setActive(panel)

    const viewState = panel.onDidChangeViewState((event) => {
      if (event.webviewPanel.active) this.setActive(event.webviewPanel)
      else if (this.active === event.webviewPanel) {
        this.active = undefined
        this.pushState()
      }
    })

    return new vscode.Disposable(() => {
      viewState.dispose()
      this.panels.delete(panel)
      if (this.active === panel) {
        this.active = undefined
        this.pushState()
      }
    })
  }

  updateGuestPanelFile(panel: vscode.WebviewPanel, fileName: string): void {
    const entry = this.panels.get(panel)
    if (!entry) return
    entry.guestFileName = fileName
    entry.report = undefined
    if (this.active === panel) {
      this.pushState()
    }
  }

  /** Called for every message a visual editor sends to the host. */
  observeEditorMessage(panel: vscode.WebviewPanel, message: WebviewToHostMessage): void {
    const entry = this.panels.get(panel)
    if (!entry) return

    switch (message.type) {
      case 'ready':
        void panel.webview.postMessage({
          type: 'layoutMarkers',
          state: this.markers,
        } satisfies HostToWebviewMessage)
        break
      case 'layoutReport': {
        const first = !entry.report
        entry.report = message.report
        if (panel === this.active) {
          this.post({ type: 'report', report: message.report })
          if (entry.document) this.scheduleProjectRefresh(first ? 0 : 800)
        }
        if (entry.document) {
          const reveal = this.pendingReveal.get(entry.document.uri.fsPath)
          if (reveal !== undefined) {
            this.pendingReveal.delete(entry.document.uri.fsPath)
            void panel.webview.postMessage({ type: 'revealOffset', from: reveal } satisfies HostToWebviewMessage)
          }
        }
        break
      }
      case 'openInclude':
        if (entry.document) {
          void this.openInclude(entry.document, message.command, message.target)
        }
        break
      case 'ensureReviewSetup':
        if (entry.document) {
          void this.ensureReviewSetup(entry.document)
        }
        break
      case 'insertCitation':
        if (entry.document) {
          void this.insertCitation(panel)
        }
        break
      case 'selection':
        if (entry.report) entry.report = { ...entry.report, cursor: message.head }
        if (panel === this.active) this.post({ type: 'cursor', offset: message.head })
        break
      case 'markersChanged':
        void this.setMarkers(message.state)
        break
    }
  }

  private setActive(panel: vscode.WebviewPanel): void {
    if (this.active === panel) return
    this.active = panel
    this.pushState()
    const entry = this.panels.get(panel)
    if (entry?.document) {
      void this.refreshGrammar()
      void this.refreshGitRefs(entry.document)
      this.scheduleProjectRefresh(0)
    } else {
      this.gitRefs = { inRepo: false, refs: [], activeRef: null }
      this.post({ type: 'gitRefs', git: this.gitRefs })
    }
  }

  // ---------------------------------------------------------------------------
  // Multi-file project

  private scheduleProjectRefresh(delay: number): void {
    if (this.projectTimer) clearTimeout(this.projectTimer)
    this.projectTimer = setTimeout(() => {
      this.projectTimer = undefined
      void this.refreshProject()
    }, delay)
  }

  private async refreshProject(): Promise<ProjectData | null> {
    const entry = this.active ? this.panels.get(this.active) : undefined
    if (!entry || !entry.document) {
      this.project = null
      return null
    }
    try {
      const root = (await resolveProjectRoot(entry.document.uri)) ?? entry.document.uri
      this.project = await collectProject(entry.document.uri.fsPath, root)
      this.post({ type: 'project', project: this.project.sidebar })
    } catch (err) {
      console.error('[WriTeX] Failed to index project:', err)
    }
    return this.project
  }

  private panelFor(filePath: string): vscode.WebviewPanel | undefined {
    for (const [panel, entry] of this.panels) {
      if (entry.document?.uri.fsPath === filePath) return panel
    }
    return undefined
  }

  /** Opens a project file in the visual editor, optionally moving the cursor to `from`. */
  private async openProjectFile(filePath: string, from?: number, create = false): Promise<void> {
    if (create) {
      const isTypst = filePath.toLowerCase().endsWith('.typ')
      const root = this.project?.root
      const header =
        !isTypst && root
          ? `% !TEX root = ${path.relative(path.dirname(filePath), root).split(path.sep).join('/')}\n\n`
          : ''
      try {
        await fs.mkdir(path.dirname(filePath), { recursive: true })
        await fs.writeFile(filePath, header, { flag: 'wx' })
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') {
          void vscode.window.showErrorMessage(`WriTeX: could not create ${path.basename(filePath)}.`)
          return
        }
      }
    }
    const existing = this.panelFor(filePath)
    if (existing) {
      existing.reveal(existing.viewColumn, false)
      if (from !== undefined) {
        void existing.webview.postMessage({ type: 'revealOffset', from } satisfies HostToWebviewMessage)
      }
      return
    }
    if (from !== undefined) this.pendingReveal.set(filePath, from)
    const targetUri = vscode.Uri.file(filePath)
    await vscode.commands.executeCommand('vscode.openWith', targetUri, viewTypeForUri(targetUri))
    this.scheduleProjectRefresh(300)
  }

  private async openInclude(document: vscode.TextDocument, command: string, target: string): Promise<void> {
    if (document.uri.fsPath.toLowerCase().endsWith('.typ')) {
      const cleaned = target.endsWith('.typ') ? target : `${target}.typ`
      const resolvedPath = path.resolve(path.dirname(document.uri.fsPath), cleaned)
      try {
        await fs.access(resolvedPath)
        await this.openProjectFile(resolvedPath)
        return
      } catch {
        const choice = await vscode.window.showWarningMessage(
          `WriTeX: ${path.basename(resolvedPath)} does not exist yet.`,
          'Create File'
        )
        if (choice === 'Create File') await this.openProjectFile(resolvedPath, undefined, true)
        return
      }
    }
    const root = (await resolveProjectRoot(document.uri)) ?? document.uri
    const resolved = await resolveIncludeTarget(
      command,
      target,
      path.dirname(root.fsPath),
      path.dirname(document.uri.fsPath)
    )
    if (resolved.exists) {
      await this.openProjectFile(resolved.path)
      return
    }
    const choice = await vscode.window.showWarningMessage(
      `WriTeX: ${path.basename(resolved.path)} does not exist yet.`,
      'Create File'
    )
    if (choice === 'Create File') await this.openProjectFile(resolved.path, undefined, true)
  }

  // ---------------------------------------------------------------------------
  // Zotero (Better BibTeX)

  private async checkZotero(): Promise<boolean> {
    const ok = await probeBetterBibTeX()
    this.zotero = ok ? 'ready' : 'offline'
    this.post({ type: 'zotero', status: this.zotero })
    return ok
  }

  private citeCommand(rootText: string): string {
    const config = vscode.workspace.getConfiguration('writex')
    const chosen = config.get<string>('citeCommand', 'auto')
    if (chosen && chosen !== 'auto') return chosen
    if (usesBiblatex(rootText)) return 'autocite'
    if (/\\usepackage\s*(?:\[[^\]]*\])?\s*\{[^}]*\bnatbib\b/.test(rootText)) return 'citep'
    return 'cite'
  }

  /** Opens Zotero's picker, makes sure the entries are in the project's .bib, then inserts the citation. */
  private async insertCitation(panel: vscode.WebviewPanel | undefined): Promise<void> {
    if (!panel) return
    if (!(await this.checkZotero())) {
      const choice = await vscode.window.showErrorMessage(
        'WriTeX: Zotero with Better BibTeX is not reachable. Start Zotero (with the Better BibTeX add-on) and try again.',
        'About Better BibTeX'
      )
      if (choice) void vscode.env.openExternal(vscode.Uri.parse('https://retorque.re/zotero-better-bibtex/'))
      return
    }
    this.post({ type: 'zotero', status: 'ready', busy: true })
    try {
      const keys = await pickCitationKeys()
      if (keys.length === 0) return
      const activeEntry = this.panels.get(panel)
      const isTypst = Boolean(activeEntry?.document?.uri.fsPath.toLowerCase().endsWith('.typ'))
      const project = isTypst ? null : await this.refreshProject()
      if (project) await this.addEntriesToBib(keys, project, false)
      const rootText = project ? ((await readText(project.root)) ?? '') : ''
      const text = isTypst
        ? keys.map((k) => `@${k}`).join(' ')
        : `\\${this.citeCommand(rootText)}{${keys.join(',')}}`
      panel.reveal(panel.viewColumn, false)
      void panel.webview.postMessage({ type: 'insertText', text } satisfies HostToWebviewMessage)
    } catch (err) {
      void vscode.window.showErrorMessage(`WriTeX: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      this.post({ type: 'zotero', status: this.zotero, busy: false })
    }
  }

  private async fetchCitations(keys: string[]): Promise<void> {
    const project = await this.refreshProject()
    if (!project || keys.length === 0) return
    if (!(await this.checkZotero())) {
      void vscode.window.showErrorMessage('WriTeX: start Zotero (with Better BibTeX) to fetch missing references.')
      return
    }
    this.post({ type: 'zotero', status: 'ready', busy: true })
    try {
      await this.addEntriesToBib(keys, project, true)
    } catch (err) {
      void vscode.window.showErrorMessage(`WriTeX: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      this.post({ type: 'zotero', status: this.zotero, busy: false })
      this.scheduleProjectRefresh(0)
    }
  }

  /** Appends entries missing from the project's bibliography, creating a .bib if the project has none. */
  private async addEntriesToBib(keys: string[], project: ProjectData, report: boolean): Promise<void> {
    const known = new Set<string>()
    for (const bib of project.bibFiles) {
      const text = bib.exists ? await readText(bib.path) : null
      if (text) for (const k of bibKeys(text)) known.add(k)
    }
    const needed = keys.filter((k) => !known.has(k))
    if (needed.length === 0) {
      if (report) void vscode.window.showInformationMessage('WriTeX: those references are already in your bibliography.')
      return
    }

    const { text, found, missing } = await exportEntries(needed, project.biblatex)

    const bibtex = project.bibFiles.filter((b) => !/\.ya?ml$/i.test(b.path))
    let target = bibtex.find((b) => b.exists)?.path ?? bibtex[0]?.path
    let addedCommand: string | undefined
    if (!target) {
      target = path.join(path.dirname(project.root), 'references.bib')
      addedCommand = await this.addBibliographyCommand(project)
    }

    if (found.length > 0) {
      const open = vscode.workspace.textDocuments.find((d) => d.uri.fsPath === target)
      if (open) {
        const edit = new vscode.WorkspaceEdit()
        const end = open.positionAt(open.getText().length)
        const sep = open.getText().endsWith('\n') || open.getText().length === 0 ? '' : '\n'
        edit.insert(open.uri, end, `${sep}\n${text}\n`)
        await vscode.workspace.applyEdit(edit)
        await open.save()
      } else {
        let current = ''
        try {
          current = await fs.readFile(target, 'utf8')
        } catch {
          // new file
        }
        const sep = current.length === 0 || current.endsWith('\n') ? '' : '\n'
        await fs.writeFile(target, `${current}${sep}${current ? '\n' : ''}${text}\n`, 'utf8')
      }
    }

    const parts: string[] = []
    if (found.length) parts.push(`added ${found.length} reference${found.length === 1 ? '' : 's'} to ${path.basename(target)}`)
    if (addedCommand) parts.push(`added ${addedCommand} to ${path.basename(project.root)}`)
    if (missing.length) parts.push(`not found in Zotero: ${missing.join(', ')}`)
    if (parts.length) {
      const message = `WriTeX: ${parts.join('; ')}.`
      if (missing.length) void vscode.window.showWarningMessage(message)
      else void vscode.window.showInformationMessage(message)
    }
  }

  /** Adds `\addbibresource{references.bib}` or `\bibliography{references}` to the root file. */
  private async addBibliographyCommand(project: ProjectData): Promise<string | undefined> {
    const doc = await vscode.workspace.openTextDocument(project.root)
    const text = doc.getText()
    const edit = new vscode.WorkspaceEdit()
    let command: string
    if (project.biblatex) {
      const begin = /\\begin\s*\{document\}/.exec(text)
      if (!begin) return undefined
      command = '\\addbibresource{references.bib}'
      edit.insert(doc.uri, doc.positionAt(begin.index), `${command}\n`)
    } else {
      const end = /\\end\s*\{document\}/.exec(text)
      if (!end) return undefined
      const style = /\\bibliographystyle\s*\{/.test(text) ? '' : '\\bibliographystyle{plain}\n'
      command = '\\bibliography{references}'
      edit.insert(doc.uri, doc.positionAt(end.index), `${style}${command}\n`)
    }
    await vscode.workspace.applyEdit(edit)
    return command
  }

  // ---------------------------------------------------------------------------
  // Review marks (changes package)

  /** Adds `\usepackage{changes}` (LaTeX) or `#import "@preview/zebra-mark:0.1.0": *` (Typst). */
  private async ensureReviewSetup(document: vscode.TextDocument): Promise<void> {
    if (document.uri.fsPath.toLowerCase().endsWith('.typ')) {
      const text = document.getText()
      if (hasTypstReviewSetup(text)) return
      const edit = new vscode.WorkspaceEdit()
      edit.insert(document.uri, new vscode.Position(0, 0), TYPST_REVIEW_PREAMBLE)
      await vscode.workspace.applyEdit(edit)
      return
    }
    const rootUri = (await resolveProjectRoot(document.uri)) ?? document.uri
    const rootDoc = await vscode.workspace.openTextDocument(rootUri)
    const changes = reviewSetupChanges(rootDoc.getText(), reviewAuthor(document.uri))
    if (changes.length === 0) return
    const edit = new vscode.WorkspaceEdit()
    for (const c of changes) {
      edit.replace(rootDoc.uri, new vscode.Range(rootDoc.positionAt(c.from), rootDoc.positionAt(c.to)), c.insert)
    }
    await vscode.workspace.applyEdit(edit)
  }

  // ---------------------------------------------------------------------------
  // Sidebar view

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view
    const distUri = vscode.Uri.joinPath(this.context.extensionUri, 'dist')
    view.webview.options = { enableScripts: true, localResourceRoots: [distUri] }
    view.webview.html = this.buildHtml(view.webview, distUri)

    view.webview.onDidReceiveMessage((raw: unknown) => {
      const message = raw as SidebarToHostMessage
      if (!message || typeof message.type !== 'string') return
      void this.handleSidebarMessage(message)
    })
    view.onDidChangeVisibility(() => {
      if (view.visible) this.pushState()
    })
    view.onDidDispose(() => {
      if (this.view === view) this.view = undefined
    })
  }

  private post(message: HostToSidebarMessage): void {
    void this.view?.webview.postMessage(message)
  }

  private pushState(): void {
    if (!this.view) return
    const entry = this.active ? this.panels.get(this.active) : undefined
    const activeText = vscode.window.activeTextEditor?.document
    const isGuest = Boolean(entry && !entry.document)
    this.post({
      type: 'state',
      editor: entry
        ? {
            fileName: entry.document
              ? path.basename(entry.document.uri.fsPath)
              : (entry.guestFileName ?? 'Live Session'),
            report: entry.report,
            isGuest,
          }
        : null,
      sourceEditorOpen:
        !entry &&
        Boolean(
          activeText &&
            /\.(?:tex|typ)$/i.test(activeText.uri.fsPath)
        ),
      markers: this.markers,
      grammar: this.grammar,
    })
    this.post({ type: 'liveState', state: this.liveState })
    this.post({
      type: 'project',
      project: entry && entry.document ? (this.project?.sidebar ?? null) : null,
    })
    this.post({ type: 'zotero', status: this.zotero })
    this.post({ type: 'gitRefs', git: this.gitRefs })
  }

  private async refreshGitRefs(document: vscode.TextDocument): Promise<void> {
    const res = await listGitRefs(document.uri)
    this.gitRefs = {
      inRepo: res.inRepo,
      refs: res.refs,
      activeRef: res.inRepo ? this.gitRefs.activeRef : null,
    }
    this.post({ type: 'gitRefs', git: this.gitRefs })
  }

  private async refreshGrammar(): Promise<void> {
    const entry = this.active ? this.panels.get(this.active) : undefined
    if (!entry || !entry.document) return
    try {
      const { sources } = await collectGrammarForDocument(entry.document)
      this.grammar = sources
      this.post({ type: 'grammar', grammar: sources })
    } catch (err) {
      console.error('[WriTeX] Failed to collect grammar sources:', err)
    }
  }

  private async setMarkers(state: MarkerState): Promise<void> {
    const next = sanitizeMarkers(state)
    if (!next) return
    this.markers = next
    await this.context.globalState.update(MARKERS_KEY, next)
    for (const panel of this.panels.keys()) {
      void panel.webview.postMessage({ type: 'layoutMarkers', state: next } satisfies HostToWebviewMessage)
    }
    this.post({ type: 'markers', markers: next })
  }

  /** Public entry point for the `writex.insertCitation` command. */
  async insertCitationInActiveEditor(): Promise<void> {
    await this.insertCitation(this.active)
  }

  /** Public entry point for the `writex.toggleLayoutMarkers` command. */
  async toggleMarkers(): Promise<void> {
    await this.setMarkers({ ...this.markers, enabled: !this.markers.enabled })
  }

  private async handleSidebarMessage(message: SidebarToHostMessage): Promise<void> {
    const panel = this.active
    switch (message.type) {
      case 'ready': {
        this.pushState()
        this.post({ type: 'liveState', state: this.liveState })
        void this.checkZotero()
        await this.refreshGrammar()
        const activeEntry = panel ? this.panels.get(panel) : undefined
        if (activeEntry?.document) {
          void this.refreshGitRefs(activeEntry.document)
        }
        if (panel) {
          void panel.webview.postMessage({ type: 'requestLayoutReport' } satisfies HostToWebviewMessage)
        }
        return
      }

      case 'reveal':
        if (!panel) return
        panel.reveal(panel.viewColumn, false)
        void panel.webview.postMessage({
          type: 'revealOffset',
          from: message.from,
          to: message.to,
        } satisfies HostToWebviewMessage)
        return

      case 'edit':
        if (!panel) return
        void panel.webview.postMessage({
          type: 'applyChanges',
          revision: message.revision,
          changes: message.changes,
          select: message.select,
        } satisfies HostToWebviewMessage)
        return

      case 'setMarkers':
        await this.setMarkers(message.markers)
        return

      case 'setGrammarSource': {
        const disabled = getDisabledGrammarSources()
        if (message.enabled) disabled.delete(message.id)
        else disabled.add(message.id)
        setDisabledGrammarSources(disabled)
        await this.context.workspaceState.update(DISABLED_SOURCES_KEY, Array.from(disabled))
        this.grammarChangedEmitter.fire()
        await this.refreshGrammar()
        return
      }

      case 'addGrammarFile':
        await this.addGrammarFile()
        return

      case 'openGrammarFile':
        await vscode.window.showTextDocument(vscode.Uri.file(message.path), { preview: false })
        return

      case 'saveRule':
        await this.saveRule(message.command, message.requiredArgs, message.role)
        return

      case 'openVisualEditor':
        await vscode.commands.executeCommand('writex.openVisual')
        return

      case 'openProjectFile':
        await this.openProjectFile(message.path, message.from, message.create)
        return

      case 'openBibFile':
        await vscode.window.showTextDocument(vscode.Uri.file(message.path), { preview: false })
        return

      case 'insertCitation':
        await this.insertCitation(panel)
        return

      case 'fetchCitations':
        await this.fetchCitations(message.keys)
        return

      case 'checkZotero':
        await this.checkZotero()
        return

      case 'setSuggesting':
        if (panel) {
          void panel.webview.postMessage({ type: 'setSuggesting', on: message.on } satisfies HostToWebviewMessage)
        }
        return

      case 'setGitDiffRef': {
        this.gitRefs = { ...this.gitRefs, activeRef: message.ref }
        this.post({ type: 'gitRefs', git: this.gitRefs })
        if (!panel) return
        const activeEntry = this.panels.get(panel)
        if (!activeEntry?.document) return
        if (!message.ref) {
          void panel.webview.postMessage({
            type: 'gitDiffBase',
            ref: null,
          } satisfies HostToWebviewMessage)
          return
        }
        const loaded = await readGitFileAtRef(activeEntry.document.uri, message.ref)
        if (!loaded.ok) {
          void vscode.window.showWarningMessage(`WriTeX Git Diff: ${loaded.error}`)
          this.gitRefs = { ...this.gitRefs, activeRef: null }
          this.post({ type: 'gitRefs', git: this.gitRefs })
          return
        }
        void panel.webview.postMessage({
          type: 'gitDiffBase',
          ref: message.ref,
          baseText: loaded.text,
        } satisfies HostToWebviewMessage)
        return
      }

      case 'liveAction':
        this.liveActionHandler?.(message.action, message.peerId, message.file)
        return
    }
  }

  // ---------------------------------------------------------------------------
  // Grammar files

  private rulesFolder(): string | undefined {
    const entry = this.active ? this.panels.get(this.active) : undefined
    if (!entry || !entry.document) {
      const folder = vscode.workspace.workspaceFolders?.[0]
      return folder ? path.join(folder.uri.fsPath, '.writex') : undefined
    }
    const folder = vscode.workspace.getWorkspaceFolder(entry.document.uri)
    const base = folder ? folder.uri.fsPath : path.dirname(entry.document.uri.fsPath)
    return path.join(base, '.writex')
  }

  private async addGrammarFile(): Promise<void> {
    const target = this.rulesFolder()
    if (!target) {
      void vscode.window.showWarningMessage('WriTeX: open a .tex file or a folder first.')
      return
    }
    const picked = await vscode.window.showOpenDialog({
      canSelectMany: true,
      openLabel: 'Add Grammar Rules',
      filters: { 'WriTeX grammar (JSON)': ['json'] },
    })
    if (!picked || picked.length === 0) return

    await fs.mkdir(target, { recursive: true })
    const added: string[] = []
    for (const uri of picked) {
      try {
        const raw = await fs.readFile(uri.fsPath, 'utf8')
        const parsed = JSON.parse(raw) as { commands?: unknown; environments?: unknown }
        if (!parsed || (typeof parsed.commands !== 'object' && typeof parsed.environments !== 'object')) {
          void vscode.window.showErrorMessage(
            `WriTeX: ${path.basename(uri.fsPath)} has no "commands" or "environments" section.`
          )
          continue
        }
        let dest = path.join(target, path.basename(uri.fsPath))
        if (path.resolve(dest) !== path.resolve(uri.fsPath)) {
          dest = await uniquePath(dest)
          await fs.copyFile(uri.fsPath, dest)
        }
        added.push(path.basename(dest))
      } catch (err) {
        void vscode.window.showErrorMessage(
          `WriTeX: could not read ${path.basename(uri.fsPath)} (${err instanceof Error ? err.message : String(err)}).`
        )
      }
    }
    if (added.length > 0) {
      void vscode.window.showInformationMessage(`WriTeX: added grammar ${added.join(', ')} to .writex/`)
      this.grammarChangedEmitter.fire()
      await this.refreshGrammar()
    }
  }

  private async saveRule(command: string, requiredArgs: number, role: CommandVisualRole): Promise<void> {
    if (!/^\\[a-zA-Z@]+\*?$/.test(command) || !VALID_ROLES.has(role)) return
    const folder = this.rulesFolder()
    if (!folder) return
    const file = path.join(folder, RULES_FILE)
    await fs.mkdir(folder, { recursive: true })

    let data: { name?: string; dialect?: string; commands: Record<string, unknown>; environments: Record<string, unknown> } = {
      name: 'My WriTeX rules',
      dialect: 'latex',
      commands: {},
      environments: {},
    }
    try {
      const parsed = JSON.parse(await fs.readFile(file, 'utf8'))
      if (parsed && typeof parsed === 'object') {
        data = {
          ...parsed,
          commands: parsed.commands && typeof parsed.commands === 'object' ? parsed.commands : {},
          environments:
            parsed.environments && typeof parsed.environments === 'object' ? parsed.environments : {},
        }
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        void vscode.window.showErrorMessage(`WriTeX: ${RULES_FILE} is not valid JSON; fix it before adding rules.`)
        return
      }
    }

    data.commands[command] = { requiredArgs: Math.max(0, Math.min(9, requiredArgs)), role }
    await fs.writeFile(file, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
    this.grammarChangedEmitter.fire()
    await this.refreshGrammar()
  }

  // ---------------------------------------------------------------------------

  private buildHtml(webview: vscode.Webview, distUri: vscode.Uri): string {
    const nonce = randomBytes(16).toString('base64')
    const script = webview.asWebviewUri(vscode.Uri.joinPath(distUri, 'sidebar.js'))
    const style = webview.asWebviewUri(vscode.Uri.joinPath(distUri, 'sidebar.css'))
    const csp = [
      `default-src 'none'`,
      `style-src ${webview.cspSource} 'unsafe-inline'`,
      `font-src ${webview.cspSource}`,
      `script-src 'nonce-${nonce}'`,
    ].join('; ')
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="${csp}" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>WriTeX</title>
  <link rel="stylesheet" href="${style}" />
</head>
<body>
  <div id="writex-sidebar"></div>
  <script nonce="${nonce}" src="${script}"></script>
</body>
</html>`
  }
}

function sanitizeMarkers(value: unknown): MarkerState | undefined {
  if (!value || typeof value !== 'object') return undefined
  const v = value as Partial<MarkerState>
  return {
    enabled: v.enabled !== false,
    hidden: Array.isArray(v.hidden) ? v.hidden.filter((c) => LAYOUT_CATEGORIES.includes(c)) : [],
  }
}

async function uniquePath(dest: string): Promise<string> {
  const ext = path.extname(dest)
  const stem = dest.slice(0, dest.length - ext.length)
  let candidate = dest
  for (let i = 2; i < 100; i++) {
    try {
      await fs.access(candidate)
      candidate = `${stem}-${i}${ext}`
    } catch {
      return candidate
    }
  }
  return candidate
}
