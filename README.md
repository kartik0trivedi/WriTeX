# WriTeX — Visual LaTeX Editor for VS Code

A clean-room, MIT-licensed VS Code extension that combines a distraction-free visual document canvas with lossless live `.tex` editing powered by **CodeMirror 6**, a custom **Lezer** LaTeX grammar, and **KaTeX**.

## Features

- **100% Lossless `.tex` Sync:** Raw `.tex` stays the single source of truth with optimistic versioning and CRLF/LF-safe offset mapping.
- **Instant Source ↔ Visual Toggle:** Click the eye icon in the editor title bar or press `Cmd+Alt+E` / `Ctrl+Alt+E` while preserving cursor position.
- **Cursor-Aware Live Preview:** Headings, bold/italic/code, links, citations, lists, and the document preamble render cleanly when the cursor is outside and reveal raw LaTeX the moment you click into them.
- **Instant Offline KaTeX Math:** Renders `$...$`, `\(...\)`, `$$...$$`, `\[...\]`, and math environments (`equation`, `align`, `gather`, `multline`) with automatic `\newcommand` / `\DeclareMathOperator` macro extraction.
- **Inline Image Previews & Paste/Drop:** Displays `\includegraphics` figures inline and supports pasting or dragging images directly into the canvas.
- **Floating Selection Toolbar & Shortcuts:** Subtle toolbar on text selection plus `Cmd/Ctrl+B`, `Cmd/Ctrl+I`, `Cmd/Ctrl+M`, and `Cmd/Ctrl+E`.

- **WriTeX Sidebar (activity bar):**
  - **Project:** finds the main file (`% !TEX root`, `\documentclass`, or the file that `\input`s this one), shows every included file with its sections, opens files at a section, and creates missing ones. Build PDF always compiles the main file.
  - **Commands:** grammar sources (built-in, package-derived, `.writex/*.json`), commands the grammar does not understand (with one-click rules), Zotero citations, reference style, preamble.
  - **Comments in the margin (Word-style):** comment cards sit beside the page, level with their text; edit them in place, reply (stored as a following `\comment`), and resolve with ✓. Toolbar **All / Simple / No markup** views. Narrow windows fall back to inline notes.
  - **Review:** suggest mode (track changes) and comments using the `changes` package (`\added`, `\deleted`, `\replaced`, `\comment`, `\highlight`), with accept / reject per change or all at once.
  - **Layout / Edit:** colour-coded spacing, breaks, indentation, alignment, size and labels, editable in place (em / pt / lines).
- **Zotero (Better BibTeX):** `Cmd/Ctrl+Alt+C` opens Zotero's citation picker, inserts `\cite{…}` and adds any missing entries to the project's `.bib`. Unresolved keys can be fetched from Zotero in one click.

## Development

```bash
npm install
npm run check   # typecheck + vitest + production bundle
npm run watch   # watch mode for extension development
```

Press `F5` in VS Code to launch the Extension Development Host and open any `.tex` file.
