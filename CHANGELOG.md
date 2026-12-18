# Changelog

All notable changes to **WriTeX** are documented in this file.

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
