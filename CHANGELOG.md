# Changelog

All notable changes to **WriTeX** are documented in this file.

## [Unreleased]

### Added
- **Page zoom:** Make the whole page larger or smaller, from 50% to 200%, with **− 100% +** in the bottom bar or `Cmd/Ctrl+Shift+Alt+=` / `-` / `0`. It scales text, equations, tables, and images together, and does not change the document or PDF. Your level is remembered (`writex.pageZoom`).
- **Review from the keyboard:** `Cmd/Ctrl+Alt+Enter` accepts a suggestion, `Cmd/Ctrl+Alt+Backspace` rejects it, and `Cmd/Ctrl+Alt+.` / `Cmd/Ctrl+Alt+,` go to the next or previous one.
- **Accept or reject a whole passage:** Select text that contains suggestions, and the floating toolbar offers **Accept** and **Reject** for all of them. One undo brings them back.
- **Help while writing rule packs:** `.writex/*.json` files now get autocomplete, descriptions, and warnings for mistakes, for LaTeX and Typst.

### Fixed
- **Typewriter mode turning itself off:** Changing any WriTeX setting no longer resets Typewriter mode in open documents.
- **Broken citations in Suggest mode:** In longer LaTeX documents, editing a citation key, label, or formula before WriTeX had finished reading the file could put tracking markup inside it.
- **Sidebar buttons that seemed to do nothing:** **Review** (commands not understood) and **Inspect preamble** open their details in the **Edit** section at the bottom of the sidebar, and now scroll to it.
- **Rule pack options that did nothing:** `hasRule`, the `structured` role with `argRoles`, and the environment roles `quote`, `verbatim`, `abstract`, and `hide-tags` now work for LaTeX.
- **Incomplete rule packs:** A rule without `requiredArgs`, or with a mistake in it, no longer affects the rest of the page.
- **Labelled equations:** An equation that contains `\label` is drawn normally instead of in a red error box.
- **Non-breaking spaces:** `~` shows as a space on the page, for example in `Table~\ref{…}`. Move the cursor to it to see it.
- **`\bibliography` and `\printbibliography`:** Shown as a **References** divider instead of raw code.
- **Commands wrongly listed as not understood:** Table rules such as `\toprule` and lengths such as `\textwidth` no longer appear in the sidebar's list.
- **Typst citations:** The sidebar now counts `@key` citations and finds the files in `#bibliography(…)`. A full stop after a citation is no longer drawn inside its badge.
- **Floating toolbar:** Stays with the selected text when the page scrolls or the outline opens.
- **Joining from a browser over Wi-Fi or Tailscale:** Browsers do not allow encryption on plain `http://` pages, so this could not work, and nothing said why. The join page now explains it and asks for an `https://` link. Links for **This computer only** now open directly in a browser.
- **Live Session menu:** No longer says that network sessions are unencrypted. They are always end-to-end encrypted.

## [0.6.5] - 2026-12-24

### Fixed
- **Suggest Only guests cannot edit the text directly:** The host now checks that rejecting every suggestion would still give the original text. Before, a plain edit close to a suggestion or comment could get through.
- **Suggest mode inside comments and deletions:** Typing inside a commented phrase is now tracked. Typing inside struck-out text goes after it as a new suggestion instead of changing the original.
- **Accented letters from Suggest Only guests:** They are sent once complete, so the host no longer refuses them.

## [0.6.4] - 2026-12-24

### Added
- **PDF sync (SyncTeX):** Press `Cmd/Ctrl+Alt+J`, or the target button in the top bar, to jump from the cursor to the matching place in the PDF. For `.tex` files it uses LaTeX Workshop when installed, otherwise the `synctex` command. Works for Typst through Tinymist.
- **Git visual diff:** In the sidebar's Review pane, compare the document with the last commit, a branch, or a recent commit. Changes show on the page without adding any markup to the file, and each one can be reverted with ↺.
- **Typewriter mode:** Keeps the line you are typing on near the middle of the window. Turn it on from the top bar or footer, or by default with `writex.typewriterMode`.
- **Accept or reject suggestions on the page:** Hover over a tracked change, or put the cursor in it, for a small popover with **Accept**, **Reject**, and arrows to the previous and next suggestion. After each decision it moves on to the next one. In Simple markup, click the change bar. Works for LaTeX and Typst.

### Changed
- **Suggestion markup stays hidden:** The cursor steps over the code around a suggestion instead of revealing it, and deleting text never leaves half a command behind. Use Source to edit the code itself.

### Fixed
- **Suggest Only guests can no longer accept suggestions or remove other people's:** They can withdraw their own. When the host refuses an edit, the guest now sees why and goes back to the shared text; before, their copy silently drifted out of sync.
- **Comments no longer break the LaTeX build:** `_`, `$`, `^`, and `~` typed in a margin comment are now escaped (and shown as typed in the card), so notes such as `table3_study1` compile. Comments are plain text, so `$…$` in a note prints literally.
- **Nested comment threads:** Replies to a highlight that contains another comment now stay in the outer thread, and × on the inner comment resolves the inner thread only.
- **Comments in captions, footnotes, tables, boxes, and Beamer slides:** These no longer stop the PDF build. LaTeX has no margin notes there, so the comment prints inline as `[Name: note]`. Paragraphs with very many comments also build. Applies to documents newly set up for review.
- **Review setup with `verbatim` / `comment`:** Adding a first comment to a document that loads either package no longer stops the build with "Command comment is already defined"; `\begin{comment}` keeps working.
- **Highlighting awkward selections:** Commenting on half a formula, several table cells, a heading, a list item, or `\verb` now adds a note after the selection instead of a `\highlight` that cannot compile.
- **Author names and Windows line endings:** Special characters in author names no longer break the preamble, and replies on a new line in CRLF files stay in their thread.
- **Long highlights in the PDF:** Documents newly set up for review use author-coloured text for `\highlight`, which wraps across lines instead of running off the page.
- **Edits no longer land in the wrong place when a file changes outside the editor:** Typing while Git, a script, or a second tab changes the same file is now merged, so the screen and the file stay identical. If a file cannot be changed (e.g. read-only), the edit is undone on screen with a warning.
- **Live sessions no longer drop simultaneous edits:** When the host types just as a guest's edit arrives, both are kept.
- **Tables:** Column specs with nested braces (`@{}`, `p{3cm}`, `>{…}`, `*{n}{…}`) are read correctly, and **+ Col** keeps them intact. `\cmidrule`, `\addlinespace`, and similar commands are no longer shown as cell text. Clicking in and out of a cell never changes the file, cells containing a `%` comment open as source, and a half-typed cell survives an edit elsewhere in the document.
- **Suggest mode tracks more edits:** Deleting or pasting across paragraphs, list items, headings, and table cells is tracked piece by piece; Replace All, drag-and-drop, and accented letters are tracked too. When an edit cannot be tracked, the editor says so.
- **Page Setup changes only the setting you pick:** Custom margins, class options, commented-out lines, and spacing commands inside your own definitions are left alone, as are other `#set` arguments in Typst. Margin presets now replace `left=`/`right=`/`top=`/`bottom=` options, which used to override them.

## [0.6.0] - 2026-12-23

### Added
- **First-class Typst (`.typ`) visual editing:** Full multi-dialect support via `SharedDialectAdapter` and `WebviewDialectAdapter` powered by `codemirror-typst` — headings (`=`–`====`), inline formatting (`*bold*`, `_italic_`, `` `code` ``, `#underline[]`, `#smallcaps[]`), bullet & auto-numbered lists (`-`, `+`), `#quote[]`, `#footnote[]` badges, `#link()`, `#image()`, `#figure()` captions, `#bibliography()` dividers, `#include` chips, and a collapsible **Document Preamble** pill for leading `#import`/`#set`/`#show`/`#let` rules.
- **Offline Typst math via KaTeX:** Lightweight `typstMathToLatex()` translator renders inline and display `$ ... $` equations offline using KaTeX.
- **Editable Typst tables & autocomplete:** Click-to-edit `#table(...)` widget with `+ Row` and `Typst` raw toggle; `@label` / `@cite` autocomplete across `.typ` and `.bib` files (plus Zotero `@key` insertion) and `#` snippet completions; `#` cross-reference & label picker.
- **Typst Page Setup, outline & starter templates:** `#set page/text/par/footnote` Page Setup menu, Typst heading outline, and 5 Typst starter templates.
- **Tracked changes & Word-style margin comments for Typst (`@preview/zebra-mark:0.1.0`):** Suggest mode (`#add`, `#del`, `#replace`), anchored margin comments (`#comment(by: "...", on: [...])[...]`), threaded replies, and automatic 2-line `@preview/zebra-mark:0.1.0` preamble setup (requires Typst 0.15.0+).
- **Extensible Typst JSON visual grammar:** Workspace `.writex/*.json` rule packs with `"dialect": "typst"` load and toggle in the WriTeX sidebar and style custom `#fn[…]` calls.
- **Typst PDF build & P2P Live Collaboration:** Local `typst compile` CLI bridge with Tinymist fallback, error line jumping, pre-compile safety scanning, and full hybrid-PQ E2E P2P Live Sharing (single-file, Folder, VS Code Guest, and Browser Guest) for `.typ` files.

### Fixed
- **Margin comment rail focus & split-pane threshold:** Mapped `pendingEditAt` through document edits (so auto-inserting review setup at line 1 still focuses the new margin card) and lowered the margin rail width threshold (`MIN_PAGE = 340`) for split-pane layouts.
- **Sidebar dialect labels & narrow-panel wrapping:** Made sidebar Grammar, Project, and Preamble labels dialect-aware and enabled graceful row wrapping on slim sidebar widths.

## [0.5.3] - 2026-12-20

### Security
- **100% PQ E2E encryption for PDFs and figures:** Removed the `/session.pdf` and `/project-asset` HTTP routes so zero user content ever touches plain HTTP. Compiled PDFs and shared Folder figures are now streamed in 512 KB chunks over the hybrid post-quantum `X25519 + ML-KEM-768 + AES-256-GCM` WebSocket and decrypted locally into `blob:` URLs.

### Fixed
- **Browser Guest encrypted frame ordering:** Serialized incoming WebSocket frames through a `recvChain` promise queue so multi-chunk PDF/figure transfers and rapid bursts never trigger false `recvSeq` out-of-order drops.
- **Browser Guest reconnect & send reliability:** Reset `pqChannel`, `sendChain`, `ydoc`, pending asset promises, and `blob:` caches cleanly on disconnect/reconnect, and guarded `sendChain` against error poisoning.
- **Client disconnect cleanup:** Rejected in-flight `fetchAsset` promises immediately when `LiveSessionClient` disconnects.

### Docs
- Added **Zero Telemetry** badge, privacy FAQ statement, and `no-telemetry` / `privacy` tags in `README.md`, `docs/live-collaboration.md`, and `package.json`.

## [0.5.2] - 2026-12-20

### Added
- Added `CITATION.cff` for GitHub and Zenodo software citation metadata.
- Added Open VSX keywords, repository homepage, Install/FAQ sections, and download/star badges in `README.md`.

## [0.5.0] - 2026-12-19

### Added
- **Host-led P2P Live Collaboration:** Real-time co-editing and commenting powered by Yjs CRDT directly from the Host's machine — no central server required. Supports both **VS Code / VSCodium Guests** and zero-install **Browser Guests**.
- **Hybrid post-quantum E2E encryption & security guardrails:** Every session uses ephemeral `X25519 + ML-KEM-768` key exchange + `HKDF-SHA-256` + directional `AES-256-GCM` with monotonic anti-replay nonces, Host Admit/Deny gate, server-side `Suggest Only` enforcement, and a pre-compile LaTeX safety scanner across all shared files.
- **Single-file and Folder Live Sharing:** Share either the active `.tex` file or an entire Folder (strict allowlist of `.tex`, `.bib`, `.sty`, `.cls`, `.bst` files and read-only `.png`/`.jpg`/`.svg`/`.pdf` figures; ignores dotfiles, scripts, and symlink escapes).
- **Flexible network options:** Start sessions on **This computer only (`127.0.0.1`)**, auto-detected **Tailscale (`100.x.y.z`)**, **Local Wi-Fi / LAN**, **Tailscale Funnel** (1-click public `*.ts.net` HTTPS), or **Cloudflare Quick Tunnel** (`cloudflared`).
- **Collaborate sidebar & persistent colored cursors:** Dedicated **Collaborate** pane in the left sidebar (with Files switcher, connected peers, and purpose-built Guest sidebar showing Review & Layout), collapsible Folder sidebar toggle in Browser Guest, and smooth, non-flickering colored collaborator carets.
- **Collaborator registry & Git attribution:** Tracks known co-authors in `.writex/collaborators.json`, keeps collision-free `changes`-package author IDs, and generates Git `Co-authored-by:` trailers at session end.

### Changed
- Unified the editor DOM shell (`editorShellHtml.ts`), added compile-time exhaustive message handling in `browserGuest.ts`, and introduced `EditorCapabilities` so VS Code and Browser Guest stay in sync (including Word-style margin comments, custom visual grammars, `\cite`/`\ref` autocomplete, and clickable links).
- Expanded the automated test suite to 99 tests across 16 test files.

## [0.4.0] - 2026-12-17

### Added
- **Word-style margin comments and replies:** Comment cards sit beside the page level with their highlighted text, with inline editing, threaded replies, one-click reply deletion, and `✓` resolve buttons. Includes **All markup**, **Simple markup**, and **No markup** views.
- **Git-aware author identity:** New comments and tracked edits resolve author name from `writex.review.authorName`, then `git config user.name`, then the system username.
- **Editable graphical tables:** Click any cell in a rendered `tabular` table to edit it in place (`Tab`, `Shift+Tab`, `Enter`, `Escape`) with lossless single-cell `.tex` updates, plus `+ Row`, `+ Col`, and `LaTeX` footer buttons.
- **Redesigned floating pill toolbar and aligned top bar:** Reactive `Body / H1–H3 / Quote` block switcher, reactive `Bold / Italic / Underline / Code / Math` toggles (no duplicate nesting), `Small Caps`, and one-click `Clear formatting`.
- **Cross-Reference and Label picker (`#`):** Available in both the top bar and floating bar. Lists all `\label` anchors in the project (auto-inserting `\eqref` for equations and `\ref` for sections/tables/figures) and lets you add new `\label` anchors in one click.
- **Page Setup and starter templates:** Word-friendly Page Setup menu (paper size, font size, margins, columns, line spacing, footnote style) and starter templates for empty `.tex` files.

### Fixed
- **Cursor navigation and click accuracy:** Replaced cross-line tag collapsing with zero-height `block: true` tag widgets, removed unmeasured vertical margins on top-level block widgets, and re-measured editor heights after web font and image loads.
- **First-frame rendering:** Ensured full syntax-tree parsing and initial cursor placement in the document body so raw LaTeX does not leak on open.
- **LaTeX Workshop PDF builds:** Improved PDF build triggering and save-time rebuild reliability when paired with LaTeX Workshop.
- **Clean inline editing:** Headings and inline formatting (`\section`, `\textbf`, `\textit`, etc.) stay styled while editing text inside them and reveal syntax only when touching delimiters.

### Changed
- Rewrote `README.md` in Simplified Technical English with mission, Quick Start, and v0.4.0 documentation.
- Modularized decoration helpers (`reviewDecorations`, `layoutDecorations`, `macroDecorations`) and expanded the automated test suite to 91 tests across 15 test files.
- Untracked local example `.tex`/`.pdf` files and ignored LaTeX build artifacts in `.gitignore`.

## [0.3.0] - 2026-12-09

### Added
- Initial visual LaTeX editor powered by CodeMirror 6, a custom Lezer LaTeX grammar, and offline KaTeX math rendering.
- Lossless `.tex` sync with instant Visual ↔ Source toggling (`Cmd/Ctrl+Alt+E`).
- WriTeX Activity Bar sidebar with **Project**, **Commands**, **Layout**, and **Review** panels.
- Color-coded layout markers for spacing, breaks, indentation, alignment, size, and labels.
- Tracked changes (`changes` package) and Zotero (Better BibTeX) citation picker (`Cmd/Ctrl+Alt+C`).
- Inline image previews with paste and drag-and-drop asset saving.
