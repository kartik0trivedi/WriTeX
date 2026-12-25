import type { EditPayload, ExternalPayload } from './editSync'
import type { GitDiffHunk } from './gitVisualDiff'
import type { LayoutScan, MarkerState } from './layout'
import type { ReviewMark } from './review'
import type { StyleRulePack } from './styleRules'

export type FontFamilySetting = 'serif' | 'sans-serif' | 'monospace'

export type DocumentDialect = 'latex' | 'typst'

export interface EditorCapabilities {
  zotero?: boolean
  sourceToggle?: boolean
  imageUpload?: boolean
  buildPdf?: boolean
}

export interface EditorSettings {
  /** Active markup dialect (defaults to `'latex'`). */
  dialect?: DocumentDialect
  fontFamily: FontFamilySetting
  pageMaxWidth: number
  /** Size of the page on screen, in percent. Left out where the host does not store it. */
  pageZoom?: number
  showLineNumbers: boolean
  showToolbar: boolean
  /** Keep the active editing line centered vertically while typing (opt-in). */
  typewriterMode?: boolean
  /** Author used for review marks (`changes` package id and display name). */
  reviewAuthor: { id: string; name: string }
  /** Optional host capabilities (all default to `true` in local VS Code). */
  capabilities?: EditorCapabilities
}

export interface TextChange {
  from: number
  to: number
  insert: string
}

export interface SelectionRange {
  anchor: number
  head: number
}

export interface BibEntry {
  key: string
  entryType: string
  title?: string
  author?: string
  year?: string
  file: string
}

export interface LabelEntry {
  key: string
  file: string
  line: number
  context?: string
}

/** A body command the LaTeX → visual grammar does not understand. */
export interface GrammarGap {
  command: string
  count: number
  firstFrom: number
  firstLine: number
  /** Brace groups found after the first occurrence (a guess at its required args). */
  requiredArgs: number
}

/** Layout + grammar snapshot the visual editor sends for the WriTeX sidebar. */
export interface LayoutReport {
  /** Increments on every document change; edits from the sidebar must match it. */
  revision: number
  scan: LayoutScan
  gaps: GrammarGap[]
  cursor: number
  /** Review marks (`changes` package) in this file. */
  review: ReviewMark[]
  /** True while suggest mode (track changes) is on in this editor. */
  suggesting: boolean
  /** Active visual Git diff overlay summary, if enabled. */
  gitDiff?: { ref: string; hunks: GitDiffHunk[] }
}

export interface LiveSessionPeer {
  peerId: string
  authorId: string
  name: string
  role: 'editor' | 'suggest'
  color: number
  /** Active relative file path this peer is currently viewing (in Folder mode). */
  activeFile?: string
}

export type LiveSessionState =
  | { mode: 'idle' }
  | {
      mode: 'hosting'
      fileName: string
      joinCode: string
      lanMode: boolean
      peers: LiveSessionPeer[]
      scope?: 'file' | 'folder'
      folderName?: string
      files?: string[]
      activeFile?: string
    }
  | {
      mode: 'guest'
      fileName: string
      hostName: string
      role: 'editor' | 'suggest'
      peers: LiveSessionPeer[]
      scope?: 'file' | 'folder'
      folderName?: string
      files?: string[]
      activeFile?: string
    }

export type HostToWebviewMessage =
  | {
      type: 'init'
      text: string
      /** Identifies this load of the document; edits from an earlier one are ignored. */
      epoch: number
      settings: EditorSettings
      selection?: SelectionRange
    }
  | ({ type: 'externalUpdate' } & ExternalPayload)
  | { type: 'editAck'; epoch: number; ack: number }
  | { type: 'syncReset'; epoch: number; text: string }
  | {
      type: 'settings'
      settings: EditorSettings
    }
  | {
      type: 'completions'
      citations: BibEntry[]
      labels: LabelEntry[]
    }
  | {
      type: 'styleRules'
      pack: StyleRulePack
    }
  | {
      type: 'resourceResolved'
      requestId: string
      path: string
      uri?: string
      error?: string
    }
  | {
      type: 'imageInserted'
      requestId: string
      relativePath?: string
      error?: string
    }
  | {
      type: 'imagePicked'
      requestId: string
      relativePath?: string
    }
  | { type: 'revealOffset'; from: number; to?: number }
  | { type: 'applyChanges'; revision: number; changes: TextChange[]; select?: number }
  | { type: 'layoutMarkers'; state: MarkerState }
  | { type: 'requestLayoutReport' }
  | { type: 'insertText'; text: string }
  | { type: 'setSuggesting'; on: boolean }
  | { type: 'liveState'; state: LiveSessionState }
  | { type: 'notice'; text: string }
  | {
      type: 'remoteCursor'
      peerId: string
      authorId: string
      name: string
      color: number
      cursor: number
      anchor: number
      file?: string
    }
  | { type: 'removeRemoteCursor'; peerId: string }
  | { type: 'gitDiffBase'; ref: string | null; baseText?: string }

export type WebviewToHostMessage =
  | { type: 'ready' }
  | ({ type: 'edit' } & EditPayload)
  | { type: 'selection'; anchor: number; head: number }
  | { type: 'requestCompletions' }
  | { type: 'resolveResource'; requestId: string; path: string }
  | { type: 'insertImage'; requestId: string; fileName: string; base64: string }
  | { type: 'pickImage'; requestId: string }
  | { type: 'openLink'; url: string }
  | { type: 'runCommand'; command: 'toggleSource' | 'buildPdf' | 'viewPdf' | 'syncToPdf' }
  | { type: 'layoutReport'; report: LayoutReport }
  | { type: 'markersChanged'; state: MarkerState }
  | { type: 'setPageZoom'; percent: number }
  | { type: 'openInclude'; command: string; target: string }
  | { type: 'ensureReviewSetup' }
  | { type: 'insertCitation' }
  | {
      type: 'liveAction'
      action: 'start' | 'join' | 'stop' | 'copyJoinCode' | 'kick' | 'switchFile'
      peerId?: string
      file?: string
    }
