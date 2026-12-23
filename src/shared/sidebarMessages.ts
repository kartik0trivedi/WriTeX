import type { MarkerState } from './layout'
import type { DocumentDialect, LayoutReport, LiveSessionState, TextChange } from './messages'
import type { CommandVisualRole } from './styleRules'

export interface SidebarGrammarSource {
  id: string
  kind: 'builtin' | 'packages' | 'user'
  name: string
  ruleCount: number
  enabled: boolean
  detail?: string
  path?: string
}

export interface SidebarProjectNode {
  path: string
  label: string
  exists: boolean
  /** The file open in the active visual editor. */
  current: boolean
  /** Command that includes this file (`\\input`, `\\include`, …); empty for the root. */
  command: string
  includedAt?: { from: number; line: number }
  sections: Array<{ title: string; level: number; from: number; line: number }>
  children: SidebarProjectNode[]
}

export interface SidebarProject {
  rootPath: string
  rootLabel: string
  isMultiFile: boolean
  tree: SidebarProjectNode
  bibFiles: Array<{ path: string; label: string; exists: boolean }>
  citations: {
    cited: number
    unresolved: Array<{ key: string; file: string; fileLabel: string; line: number; from: number }>
  }
}

export type ZoteroStatus = 'unknown' | 'ready' | 'offline'

export interface SidebarGitRefs {
  inRepo: boolean
  refs: Array<{ ref: string; label: string }>
  activeRef: string | null
}

export interface SidebarEditorState {
  fileName: string
  dialect?: DocumentDialect
  report?: LayoutReport
  /** True when the active tab is a joined WriTeX Live Guest session. */
  isGuest?: boolean
}

export type HostToSidebarMessage =
  | {
      type: 'state'
      editor: SidebarEditorState | null
      /** True when the active editor is a .tex file in the plain text editor. */
      sourceEditorOpen: boolean
      markers: MarkerState
      grammar: SidebarGrammarSource[]
    }
  | { type: 'report'; report: LayoutReport }
  | { type: 'cursor'; offset: number }
  | { type: 'markers'; markers: MarkerState }
  | { type: 'grammar'; grammar: SidebarGrammarSource[] }
  | { type: 'project'; project: SidebarProject | null }
  | { type: 'zotero'; status: ZoteroStatus; busy?: boolean }
  | { type: 'liveState'; state: LiveSessionState }
  | { type: 'gitRefs'; git: SidebarGitRefs }

export type SidebarToHostMessage =
  | { type: 'ready' }
  | { type: 'reveal'; from: number; to?: number }
  | { type: 'edit'; revision: number; changes: TextChange[]; select?: number }
  | { type: 'setMarkers'; markers: MarkerState }
  | { type: 'setGrammarSource'; id: string; enabled: boolean }
  | { type: 'addGrammarFile' }
  | { type: 'openGrammarFile'; path: string }
  | { type: 'saveRule'; command: string; requiredArgs: number; role: CommandVisualRole }
  | { type: 'openVisualEditor' }
  | { type: 'openProjectFile'; path: string; from?: number; create?: boolean }
  | { type: 'openBibFile'; path: string }
  | { type: 'insertCitation' }
  | { type: 'fetchCitations'; keys: string[] }
  | { type: 'checkZotero' }
  | { type: 'setSuggesting'; on: boolean }
  | { type: 'setGitDiffRef'; ref: string | null }
  | {
      type: 'liveAction'
      action: 'start' | 'join' | 'stop' | 'copyJoinCode' | 'kick' | 'switchFile'
      peerId?: string
      file?: string
    }
