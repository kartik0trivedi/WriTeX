/**
 * Single source of truth for the WriTeX visual editor DOM shell.
 * Used by:
 *   1. Local VS Code custom editor (`BaseTextEditorProvider.buildWebviewHtml`)
 *   2. VS Code Live Guest panel (`buildEditorWebviewHtml`)
 *   3. Browser Live Guest page (`buildBrowserGuestHtml`)
 *
 * Keeping one shared template guarantees DOM IDs (`#writex-shell`, `#writex-page`,
 * `#writex-outline`, `#writex-editor`, etc.) never drift across surfaces.
 */
export interface EditorShellOptions {
  /** Optional markup rendered before the topbar (e.g. Browser Guest join gate). */
  beforeTopbarHtml?: string
  /** Optional markup rendered inside `#writex-workspace` before `#writex-outline` (e.g. Folder files sidebar). */
  beforeOutlineHtml?: string
}

export function renderEditorShellBody(opts: EditorShellOptions = {}): string {
  const beforeTopbar = opts.beforeTopbarHtml ? `${opts.beforeTopbarHtml}\n` : ''
  const beforeOutline = opts.beforeOutlineHtml ? `    ${opts.beforeOutlineHtml}\n` : ''
  return `${beforeTopbar}  <header id="writex-topbar" class="writex-topbar"></header>
  <div id="writex-workspace" class="writex-workspace">
${beforeOutline}    <aside id="writex-outline" class="writex-outline" aria-label="Document outline"></aside>
    <div id="writex-shell" class="writex-shell">
      <main id="writex-page" class="writex-page">
        <div id="writex-starter" class="writex-starter"></div>
        <div id="writex-editor"></div>
      </main>
    </div>
  </div>
  <footer id="writex-footer" class="writex-footer"></footer>`
}
