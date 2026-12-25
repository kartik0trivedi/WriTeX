import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { searchKeymap } from '@codemirror/search'
import { type ChangeSet, Compartment, EditorState } from '@codemirror/state'
import { EditorView, keymap, lineNumbers } from '@codemirror/view'
import type {
  EditorSettings,
  HostToWebviewMessage,
  WebviewToHostMessage,
} from '../shared/messages'
import { setWorkspaceCompletions } from './latex/autocomplete'
import { getWebviewDialect } from './dialect/registry'
import type { WebviewDialectAdapter } from './dialect/types'
import { SyncClient, changesToList, diffChange } from '../shared/editSync'
import { scanLayout } from '../shared/layout'
import { getReviewView, setMarkupViewEffect, type MarkupView } from './latex/reviewState'
import { setIncludeOpener } from './latex/reviewWidgets'
import {
  canShowCommentRail,
  commentRail,
  editCommentAt,
  setRailHooks,
} from './ui/commentRail'
import {
  clearRemoteCursorsEffect,
  remoteCursorsExtension,
  removeRemoteCursorEffect,
  setRemoteCursorEffect,
} from './latex/remoteCursors'
import { awaitsMarkup, getSuggestState, setSuggestEffect, untrackedEdit } from './latex/suggestMode'
import { suggestionMarkup } from './latex/suggestionState'
import { getMarkerState, setMarkerStateEffect } from './latex/layoutMarkers'
import {
  setCompletionsVersionEffect,
  setStyleRulesEffect,
} from './latex/widgetDecorations'
import { setImageResolver } from './latex/widgets/imageWidget'
import {
  floatingToolbarExtension,
  formattingKeymap,
  setCommentAction,
  setFormattingDialect,
} from './ui/floatingToolbar'
import { OutlineController } from './ui/outlineSidebar'
import {
  getGitDiffState,
  gitDiffOverlay,
  setGitDiffBaseEffect,
} from './ui/gitDiffOverlay'
import {
  dispatchWithScrollAnchor,
  isTypewriterOn,
  setTypewriterEffect,
  typewriterMode,
} from './ui/scrollAnchor'
import { StarterStripController } from './ui/starterStrip'
import { setSuggestionHooks, suggestionPopover } from './ui/suggestionPopover'
import { StatusFooterController } from './ui/statusFooter'
import { getPageZoom, setPageZoom } from './ui/pageZoom'
import { mountTopToolbar } from './ui/topToolbar'
import './styles/canvas.css'
import './styles/toolbar.css'

interface VsCodeApi {
  postMessage(message: WebviewToHostMessage): void
  getState(): unknown
  setState(state: unknown): void
}

declare function acquireVsCodeApi(): VsCodeApi

const vscode = acquireVsCodeApi()

let editorView: EditorView | null = null
let activeDialect: WebviewDialectAdapter = getWebviewDialect('latex')
let outlineController: OutlineController | null = null
let starterStrip: StarterStripController | null = null
let statusFooter: StatusFooterController | null = null
let topToolbarHandle: import('./ui/topToolbar').TopToolbarHandle | null = null
let sync = new SyncClient(0)
let applyingExternal = false
let requestSeq = 0
let completionRefreshTimer: number | undefined
let layoutRevision = 0
let reviewAuthor = { id: 'ME', name: 'Me' }
let suggestOnly = false
let layoutReportTimer: number | undefined
let zoomSaveTimer: number | undefined
let typewriterSetting: boolean | undefined

const lineNumbersCompartment = new Compartment()

const pendingResources = new Map<string, (res: { uri?: string; error?: string }) => void>()
const pendingImageInserts = new Map<
  string,
  (res: { relativePath?: string; error?: string }) => void
>()
const pendingImagePicks = new Map<string, (relativePath?: string) => void>()

function nextRequestId(): string {
  requestSeq += 1
  return `req-${requestSeq}`
}

function scheduleCompletionRefresh(): void {
  if (completionRefreshTimer !== undefined) {
    window.clearTimeout(completionRefreshTimer)
  }
  completionRefreshTimer = window.setTimeout(() => {
    completionRefreshTimer = undefined
    vscode.postMessage({ type: 'requestCompletions' })
  }, 600)
}

/** Sends the layout + grammar snapshot that drives the WriTeX sidebar. */
function sendLayoutReport(): void {
  if (!editorView) return
  const state = editorView.state
  const gitDiffState = getGitDiffState(state)
  vscode.postMessage({
    type: 'layoutReport',
    report: {
      revision: layoutRevision,
      scan: scanLayout(state.doc.toString()),
      gaps: activeDialect.computeGrammarGaps(state),
      cursor: state.selection.main.head,
      review: activeDialect.shared.scanReviewMarks(state.doc.toString()),
      suggesting: getSuggestState(state).on,
      gitDiff: gitDiffState
        ? { ref: gitDiffState.ref, hunks: gitDiffState.hunks }
        : undefined,
    },
  })
}

setIncludeOpener((command, target) => vscode.postMessage({ type: 'openInclude', command, target }))

/** Turns suggest mode (track changes) on or off in this editor. */
function setSuggesting(on: boolean): boolean {
  if (!editorView) return false
  editorView.dispatch({ effects: setSuggestEffect.of({ on, author: reviewAuthor.id }) })
  if (on) vscode.postMessage({ type: 'ensureReviewSetup' })
  document.dispatchEvent(new CustomEvent('writex-suggest', { detail: { on } }))
  sendLayoutReport()
  return on
}

/** Adds a comment: highlights the selection with a note, or inserts a standalone \\comment. */
function insertComment(view: EditorView): void {
  const willUseRail = getReviewView(view.state).rail || canShowCommentRail(view.state)
  const plan = activeDialect.planCommentInsert(view, reviewAuthor.id, willUseRail)
  if (willUseRail) editCommentAt(plan.from)
  view.dispatch({
    changes:
      plan.to !== undefined
        ? { from: plan.from, to: plan.to, insert: plan.insert }
        : { from: plan.from, insert: plan.insert },
    selection: { anchor: plan.cursor },
    scrollIntoView: true,
    userEvent: 'input.writex.comment',
  })
  if (!willUseRail) view.focus()
  vscode.postMessage({ type: 'ensureReviewSetup' })
}

let noticeTimer: number | undefined

/** Shows a short message at the bottom of the editor. */
function showNotice(text: string): void {
  let notice = document.getElementById('wx-notice')
  if (!notice) {
    notice = document.createElement('div')
    notice.id = 'wx-notice'
    notice.setAttribute('role', 'status')
    document.body.appendChild(notice)
  }
  notice.textContent = text
  notice.classList.add('visible')
  if (noticeTimer !== undefined) window.clearTimeout(noticeTimer)
  noticeTimer = window.setTimeout(() => notice.classList.remove('visible'), 5000)
}

function scheduleLayoutReport(delay = 250): void {
  if (layoutReportTimer !== undefined) window.clearTimeout(layoutReportTimer)
  layoutReportTimer = window.setTimeout(() => {
    layoutReportTimer = undefined
    sendLayoutReport()
  }, delay)
}

setImageResolver((imagePath) => {
  return new Promise((resolve) => {
    const requestId = nextRequestId()
    pendingResources.set(requestId, resolve)
    vscode.postMessage({ type: 'resolveResource', requestId, path: imagePath })
  })
})

function requestImageInsert(
  fileName: string,
  base64: string
): Promise<{ relativePath?: string; error?: string }> {
  return new Promise((resolve) => {
    const requestId = nextRequestId()
    pendingImageInserts.set(requestId, resolve)
    vscode.postMessage({ type: 'insertImage', requestId, fileName, base64 })
  })
}

function requestImagePick(): Promise<string | undefined> {
  return new Promise((resolve) => {
    const requestId = nextRequestId()
    pendingImagePicks.set(requestId, resolve)
    vscode.postMessage({ type: 'pickImage', requestId })
  })
}

/** Zooms from the footer, and saves the level once the clicking stops. */
function changePageZoom(percent: number): void {
  setPageZoom(percent, editorView)
  statusFooter?.setZoom(getPageZoom())
  if (zoomSaveTimer !== undefined) window.clearTimeout(zoomSaveTimer)
  zoomSaveTimer = window.setTimeout(() => {
    zoomSaveTimer = undefined
    vscode.postMessage({ type: 'setPageZoom', percent: getPageZoom() })
  }, 300)
}

function applySettings(settings: EditorSettings): void {
  if (settings.reviewAuthor) reviewAuthor = settings.reviewAuthor
  document.body.dataset.font = settings.fontFamily
  document.body.dataset.toolbar = settings.showToolbar ? 'true' : 'false'
  document.documentElement.style.setProperty(
    '--wx-page-max-width',
    `${Math.max(520, Math.min(1400, settings.pageMaxWidth))}px`
  )
  // A level still waiting to be saved is newer than the one in these settings
  if (settings.pageZoom !== undefined && zoomSaveTimer === undefined) {
    setPageZoom(settings.pageZoom, editorView)
    statusFooter?.setZoom(getPageZoom())
  }
  // Any settings change arrives here, so leave Typewriter mode alone unless its own setting changed
  const typewriter =
    settings.typewriterMode !== typewriterSetting ? settings.typewriterMode : undefined
  typewriterSetting = settings.typewriterMode
  if (editorView) {
    editorView.dispatch({
      effects: [
        lineNumbersCompartment.reconfigure(settings.showLineNumbers ? lineNumbers() : []),
        ...(typewriter !== undefined ? [setTypewriterEffect.of(typewriter)] : []),
      ],
    })
    if (typewriter !== undefined) {
      statusFooter?.setTypewriterActive(typewriter)
      topToolbarHandle?.setTypewriterActive(typewriter)
    }
  }
  topToolbarHandle?.setCapabilities(settings.capabilities)
}

async function handleImageFile(file: File, view: EditorView): Promise<void> {
  const buffer = await file.arrayBuffer()
  const bytes = new Uint8Array(buffer)
  let binary = ''
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i])
  }
  const base64 = btoa(binary)
  const result = await requestImageInsert(file.name || 'pasted-image.png', base64)
  if (!result.relativePath) return

  const pos = view.state.selection.main.head
  const snippet = activeDialect.shared.formatImageSnippet(result.relativePath)
  view.dispatch({
    changes: { from: pos, to: pos, insert: snippet },
    selection: { anchor: pos + snippet.length },
  })
}

function mountEditor(
  initialText: string,
  settings: EditorSettings,
  selection?: { anchor: number; head: number }
): void {
  const parent = document.getElementById('writex-editor')
  if (!parent) return

  activeDialect = getWebviewDialect(settings.dialect)
  setFormattingDialect(activeDialect.id)
  applySettings(settings)

  const docLen = initialText.length
  let initialSelection: { anchor: number; head: number } | undefined
  if (selection) {
    initialSelection = {
      anchor: Math.max(0, Math.min(docLen, selection.anchor)),
      head: Math.max(0, Math.min(docLen, selection.head)),
    }
  } else {
    const startOffset = activeDialect.initialCursorOffset(initialText)
    if (startOffset !== null) {
      initialSelection = { anchor: startOffset, head: startOffset }
    }
  }

  const state = EditorState.create({
    doc: initialText,
    selection: initialSelection,
    extensions: [
      history(),
      EditorView.lineWrapping,
      lineNumbersCompartment.of(settings.showLineNumbers ? lineNumbers() : []),
      activeDialect.languageExtension(),
      activeDialect.decorationsExtension(),
      remoteCursorsExtension(),
      activeDialect.autocompleteExtension(),
      suggestionMarkup(activeDialect.shared, activeDialect.suggestModeExtension()),
      suggestionPopover(),
      commentRail(),
      typewriterMode(),
      gitDiffOverlay(),
      floatingToolbarExtension(),
      formattingKeymap,
      keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap]),
      EditorView.updateListener.of((update) => {
        if (update.docChanged) {
          layoutRevision += 1
          scheduleLayoutReport()
        }
        if (update.docChanged && !applyingExternal) {
          // The host refuses text a suggest-only guest has not marked up, so wait for the markup
          if (suggestOnly && awaitsMarkup(update.state)) sync.hold(update.changes)
          else vscode.postMessage({ type: 'edit', ...sync.local(update.changes) })
          const touchedLabel = changesToList(update.changes).some(
            (c) => c.insert.includes('label') || c.insert.includes('}')
          )
          if (touchedLabel) scheduleCompletionRefresh()
          if (outlineController?.isOpen()) {
            outlineController.refresh()
          }
          starterStrip?.update()
          statusFooter?.scheduleUpdate()
        }

        if (!awaitsMarkup(update.state)) {
          const held = sync.release()
          if (held) vscode.postMessage({ type: 'edit', ...held })
        }

        if (update.transactions.some((tr) => tr.effects.some((e) => e.is(untrackedEdit)))) {
          showNotice('That edit was made without tracking. Undo it if you want to suggest it another way.')
        }

        if (update.selectionSet && !applyingExternal) {
          const main = update.state.selection.main
          vscode.postMessage({ type: 'selection', anchor: main.anchor, head: main.head })
          outlineController?.highlightActive()
        }
      }),
      EditorView.domEventHandlers({
        click(event) {
          const target = event.target as HTMLElement | null
          const linkEl = target?.closest('.wx-link') as HTMLElement | null
          if (linkEl && (event.metaKey || event.ctrlKey)) {
            const href = linkEl.dataset.href
            if (href) {
              event.preventDefault()
              vscode.postMessage({ type: 'openLink', url: href })
              return true
            }
          }
          return false
        },
        paste(event, view) {
          const items = event.clipboardData?.items
          if (!items) return false
          for (const item of Array.from(items)) {
            if (item.type.startsWith('image/')) {
              const file = item.getAsFile()
              if (file) {
                event.preventDefault()
                void handleImageFile(file, view)
                return true
              }
            }
          }
          return false
        },
        drop(event, view) {
          const files = event.dataTransfer?.files
          if (!files || files.length === 0) return false
          const imageFile = Array.from(files).find((f) => f.type.startsWith('image/'))
          if (!imageFile) return false
          event.preventDefault()
          void handleImageFile(imageFile, view)
          return true
        },
      }),
    ],
  })

  editorView = new EditorView({ state, parent })
  setRailHooks({
    author: () => reviewAuthor,
    ensureSetup: () => vscode.postMessage({ type: 'ensureReviewSetup' }),
  })
  setSuggestionHooks({ authorId: () => reviewAuthor.id, suggestOnly: () => suggestOnly })
  const savedView = (vscode.getState() as { markup?: MarkupView } | undefined)?.markup
  if (savedView && savedView !== 'all') {
    editorView.dispatch({ effects: setMarkupViewEffect.of(savedView) })
  }
  setCommentAction((view) => insertComment(view))

  // Re-measure CM6 HeightMap once KaTeX/web fonts finish loading so click hit-testing stays exact
  void document.fonts?.ready.then(() => editorView?.requestMeasure())

  const outlineEl = document.getElementById('writex-outline')
  outlineController = outlineEl ? new OutlineController(outlineEl, editorView, activeDialect.id) : null

  const starterEl = document.getElementById('writex-starter')
  starterStrip = starterEl ? new StarterStripController(starterEl, editorView, activeDialect.id) : null

  const savedState = (vscode.getState() as Record<string, unknown> | undefined) ?? {}
  const initialTw =
    typeof savedState.typewriter === 'boolean'
      ? savedState.typewriter
      : Boolean(settings.typewriterMode)
  if (initialTw) {
    editorView.dispatch({ effects: setTypewriterEffect.of(true) })
  }

  const toggleTypewriter = (): boolean => {
    if (!editorView) return false
    const next = !isTypewriterOn(editorView.state)
    editorView.dispatch({ effects: setTypewriterEffect.of(next) })
    statusFooter?.setTypewriterActive(next)
    topToolbarHandle?.setTypewriterActive(next)
    vscode.setState({
      ...((vscode.getState() as Record<string, unknown> | undefined) ?? {}),
      typewriter: next,
    })
    return next
  }

  const topbar = document.getElementById('writex-topbar')
  topToolbarHandle = topbar
    ? mountTopToolbar(topbar, editorView, {
        onToggleOutline: () => outlineController?.toggle() ?? false,
        onToggleTypewriter: toggleTypewriter,
        isTypewriterEnabled: () => (editorView ? isTypewriterOn(editorView.state) : initialTw),
        onToggleMarkers: () => {
          if (!editorView) return false
          const current = getMarkerState(editorView.state)
          const next = { ...current, enabled: !current.enabled }
          editorView.dispatch({ effects: setMarkerStateEffect.of(next) })
          vscode.postMessage({ type: 'markersChanged', state: next })
          return next.enabled
        },
        isMarkersEnabled: () => (editorView ? getMarkerState(editorView.state).enabled : true),
        onToggleSuggest: () => setSuggesting(!(editorView && getSuggestState(editorView.state).on)),
        onComment: () => {
          if (editorView) insertComment(editorView)
        },
        onZoteroCite: () => vscode.postMessage({ type: 'insertCitation' }),
        getMarkupView: () => (editorView ? getReviewView(editorView.state).markup : 'all'),
        onMarkupView: (markup: MarkupView) => {
          if (!editorView) return
          editorView.dispatch({ effects: setMarkupViewEffect.of(markup) })
          const prev = (vscode.getState() as Record<string, unknown> | undefined)?.markup
          void prev
          vscode.setState({ ...((vscode.getState() as Record<string, unknown> | undefined) ?? {}), markup })
        },
        onRunCommand: (command) => vscode.postMessage({ type: 'runCommand', command }),
        onPickImage: () => requestImagePick(),
        onLiveAction: (action, peerId) => vscode.postMessage({ type: 'liveAction', action, peerId }),
      })
    : null
  topToolbarHandle?.setCapabilities(settings.capabilities)

  const footerEl = document.getElementById('writex-footer')
  statusFooter = footerEl
    ? new StatusFooterController(
        footerEl,
        editorView,
        () => {
          topToolbarHandle?.openPageSetup()
        },
        toggleTypewriter,
        initialTw,
        changePageZoom,
        getPageZoom()
      )
    : null
}

/** Shows a change that is already in the document, without sending it back. */
function applyExternalChange(view: EditorView, changes: ChangeSet): void {
  if (changes.empty) return
  applyingExternal = true
  try {
    dispatchWithScrollAnchor(view, changes)
  } finally {
    applyingExternal = false
  }
}

window.addEventListener('message', (event: MessageEvent<HostToWebviewMessage>) => {
  const message = event.data
  if (!message || typeof message.type !== 'string') return

  switch (message.type) {
    case 'init':
      sync = new SyncClient(message.epoch)
      if (editorView) {
        editorView.destroy()
        editorView = null
      }
      mountEditor(message.text, message.settings, message.selection)
      vscode.postMessage({ type: 'requestCompletions' })
      scheduleLayoutReport(0)
      break

    case 'externalUpdate':
      if (!editorView) return
      if (message.epoch !== sync.epoch) return
      applyExternalChange(editorView, sync.remote(message))
      break

    case 'editAck':
      if (message.epoch === sync.epoch) sync.ack(message.ack)
      break

    case 'syncReset':
      if (!editorView) return
      sync = new SyncClient(message.epoch)
      applyExternalChange(editorView, diffChange(editorView.state.doc.toString(), message.text))
      break

    case 'settings':
      applySettings(message.settings)
      break

    case 'completions':
      setWorkspaceCompletions(message.citations, message.labels)
      if (editorView) {
        editorView.dispatch({ effects: setCompletionsVersionEffect.of(Date.now()) })
      }
      break

    case 'styleRules':
      if (editorView) {
        editorView.dispatch({ effects: setStyleRulesEffect.of(message.pack) })
        scheduleLayoutReport()
      }
      break

    case 'layoutMarkers':
      if (editorView) {
        editorView.dispatch({ effects: setMarkerStateEffect.of(message.state) })
        document.dispatchEvent(new CustomEvent('writex-markers', { detail: message.state }))
      }
      break

    case 'requestLayoutReport':
      sendLayoutReport()
      break

    case 'setSuggesting':
      setSuggesting(message.on)
      break

    case 'notice':
      showNotice(message.text)
      break

    case 'insertText': {
      if (!editorView) return
      const { from, to } = editorView.state.selection.main
      editorView.dispatch({
        changes: { from, to, insert: message.text },
        selection: { anchor: from + message.text.length },
        scrollIntoView: true,
        userEvent: 'input.writex.citation',
      })
      editorView.focus()
      break
    }

    case 'revealOffset': {
      if (!editorView) return
      const len = editorView.state.doc.length
      const from = Math.max(0, Math.min(len, message.from))
      const to = Math.max(0, Math.min(len, message.to ?? message.from))
      editorView.dispatch({
        selection: { anchor: from, head: to },
        effects: EditorView.scrollIntoView(from, { y: 'center' }),
      })
      editorView.focus()
      break
    }

    case 'applyChanges': {
      if (!editorView) return
      if (message.revision !== layoutRevision) {
        // The document moved on since the sidebar's snapshot; resend a fresh one instead
        sendLayoutReport()
        return
      }
      const len = editorView.state.doc.length
      const changes = message.changes
        .filter((c) => c.from >= 0 && c.to <= len && c.from <= c.to)
        .map((c) => ({ from: c.from, to: c.to, insert: c.insert }))
      if (changes.length === 0) return
      const changeSet = editorView.state.changes(changes)
      const select =
        message.select !== undefined ? changeSet.mapPos(message.select, 1) : undefined
      editorView.dispatch({
        changes: changeSet,
        selection: select !== undefined ? { anchor: select } : undefined,
        scrollIntoView: select !== undefined,
        userEvent: 'input.writex.sidebar',
      })
      // Answer right away so quick successive sidebar edits see the new revision
      if (layoutReportTimer !== undefined) window.clearTimeout(layoutReportTimer)
      layoutReportTimer = undefined
      sendLayoutReport()
      break
    }

    case 'resourceResolved': {
      const resolver = pendingResources.get(message.requestId)
      if (resolver) {
        pendingResources.delete(message.requestId)
        resolver({ uri: message.uri, error: message.error })
      }
      break
    }

    case 'imageInserted': {
      const resolver = pendingImageInserts.get(message.requestId)
      if (resolver) {
        pendingImageInserts.delete(message.requestId)
        resolver({ relativePath: message.relativePath, error: message.error })
      }
      break
    }

    case 'imagePicked': {
      const resolver = pendingImagePicks.get(message.requestId)
      if (resolver) {
        pendingImagePicks.delete(message.requestId)
        resolver(message.relativePath)
      }
      break
    }

    case 'liveState': {
      topToolbarHandle?.setLiveState(message.state)
      suggestOnly = message.state.mode === 'guest' && message.state.role === 'suggest'
      if (message.state.mode === 'idle' && editorView) {
        editorView.dispatch({ effects: clearRemoteCursorsEffect.of(undefined) })
      }
      break
    }

    case 'remoteCursor': {
      if (editorView) {
        editorView.dispatch({
          effects: setRemoteCursorEffect.of({
            peerId: message.peerId,
            authorId: message.authorId,
            name: message.name,
            color: message.color,
            cursor: message.cursor,
            anchor: message.anchor,
          }),
        })
      }
      break
    }

    case 'removeRemoteCursor': {
      if (editorView) {
        editorView.dispatch({ effects: removeRemoteCursorEffect.of(message.peerId) })
      }
      break
    }

    case 'gitDiffBase': {
      if (editorView) {
        editorView.dispatch({
          effects: setGitDiffBaseEffect.of(
            message.ref ? { ref: message.ref, baseText: message.baseText ?? '' } : null
          ),
        })
        sendLayoutReport()
      }
      break
    }
  }
})

vscode.postMessage({ type: 'ready' })
