<p align="center">
  <img src="media/icon.png" alt="WriTeX logo" width="96" height="96" />
</p>

<h1 align="center">WriTeX — Visual LaTeX & Typst Editor for VS Code</h1>

<p align="center">
  A free, open-source <strong>WYSIWYG / visual LaTeX & Typst editor</strong> for <strong>VS Code</strong> and <strong>VSCodium</strong> — a local-first, serverless <strong>Overleaf alternative</strong> with Word-style margin comments, Git workflows, and encrypted P2P live collaboration.
</p>

<p align="center">
  <a href="https://open-vsx.org/extension/writex/writex"><img src="https://img.shields.io/open-vsx/v/writex/writex?label=Open%20VSX&color=blue" alt="Open VSX Version" /></a>
  <a href="https://open-vsx.org/extension/writex/writex"><img src="https://img.shields.io/open-vsx/dt/writex/writex?label=Open%20VSX%20Downloads&color=007acc" alt="Open VSX Downloads" /></a>
  <a href="https://github.com/kartik0trivedi/WriTeX/releases"><img src="https://img.shields.io/github/v/release/kartik0trivedi/WriTeX?label=Release" alt="GitHub Release" /></a>
  <a href="https://github.com/kartik0trivedi/WriTeX/releases"><img src="https://img.shields.io/github/downloads/kartik0trivedi/WriTeX/total?label=VSIX%20Downloads" alt="VSIX Downloads" /></a>
  <a href="https://github.com/kartik0trivedi/WriTeX/stargazers"><img src="https://img.shields.io/github/stars/kartik0trivedi/WriTeX" alt="GitHub Stars" /></a>
  <a href="https://github.com/kartik0trivedi/WriTeX/actions/workflows/ci.yml"><img src="https://github.com/kartik0trivedi/WriTeX/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://doi.org/10.5281/zenodo.25459793"><img src="https://img.shields.io/badge/DOI-10.5281%2Fzenodo.25459793-blue" alt="DOI" /></a>
  <img src="https://img.shields.io/badge/telemetry-none-brightgreen" alt="Zero Telemetry" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-green" alt="MIT License" /></a>
</p>

<p align="center">
  <a href="https://kartik0trivedi.github.io/WriTeX/">Website</a> · <a href="https://kartik0trivedi.github.io/WriTeX/book/">Read the book</a>
</p>

<p align="center">
  <img src="https://raw.githubusercontent.com/kartik0trivedi/WriTeX/main/book/src/img/page.webp" alt="A LaTeX paper open in WriTeX, with a tracked change and a margin comment" width="900" />
</p>

## Why WriTeX

It all started from my personal need.

I use LaTeX because it produces clean documents, but raw markup slows down writing and review. Most writing requires collaboration, and outside of Git, LaTeX isn't very collaboration-friendly.

WriTeX has two goals:

1. **Make LaTeX and technical writing easy to start.** You can write, format text, edit tables, and set up pages much like in Microsoft Word. You do not need to memorize LaTeX commands first.
2. **Collaborate without centralized tools.** You do not need Overleaf or its clones to work with co-authors. WriTeX keeps your document as plain `.tex` files for **Git** (async work), adds **Word-style comments and tracked changes**, and includes **host-led Live Sessions** for real-time editing directly from your computer.

## How WriTeX Compares

WriTeX is not meant to replace every writing tool. Each approach comes with real trade-offs — WriTeX sits as a **middle pathway** between pure Git/LaTeX, cloud LaTeX editors, and traditional word processors. Other emerging LaTeX writing environments exist; WriTeX relies on one of the most common IDE platforms, so there's no new software install. But yeah, will have to install the extension.

### WriTeX vs. Word Processors (Microsoft Word, Google Docs)

| Dimension | Microsoft Word / Google Docs | WriTeX (LaTeX + Git) |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **File format & versioning** | `.docx` is a compressed ZIP archive (hard to diff in Git). Google Docs has effortless built-in history, but it lives inside Google's platform. | Plain-text `.tex` files work naturally with **Git** (clean diffs, branches, offline history). The flip side: Git takes more setup than Google Docs' automatic history and adds one more thing for the team to learn. |
| **Math, citations & layout** | Fast for freeform layout and everyday documents; math and large bibliographies can get fragile. | Strong for equations, cross-references, BibTeX/Zotero citations, and journal classes, while keeping a Word-like visual editing surface. |
| **Comments & review** | Mature margin comments and Track Changes that almost everyone already knows. | Brings Word-style margin comments and Suggest mode into `.tex` via the standard `changes` package, though non-LaTeX co-authors may still prefer `.docx` or Google Docs for quick reviews. |

### WriTeX vs. Overleaf (and Cloud LaTeX Clones)

| Dimension                                | Overleaf & Cloud Clones                                                                                                                                                                                                    | WriTeX                                                                                                                                                                                                                     |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Architecture**                   | **Central server:** always-on access, zero local TeX install, and co-authors can edit even when your laptop is closed. Trade-off: account/plan limits, compile timeouts, and hosting drafts on a third-party server. | **Serverless & local-first:** lean, free, works offline, and keeps unpublished manuscripts on your own machine. Trade-off: you install TeX locally, and Live Sessions only run while the Host's computer is online.  |
| **Collaboration model**            | Always-on cloud workspace (Git sync is typically a paid add-on).                                                                                                                                                           | **Middle pathway:** use **Git** for asynchronous work, and start an on-demand, end-to-end encrypted **Live Session** (in VS Code or a browser) whenever you want to co-edit in real time.                |
| **Visual grammar & custom macros** | Fixed built-in LaTeX-to-visual support; unsupported journal classes or custom macros fall back to raw TeX blocks.                                                                                                          | **Extensible visual grammar:** auto-discovers `.cls`/`.sty` commands and lets you map custom macros in one click or share `.writex/*.json` rule packs (trade-off: rare macros may need a quick one-time rule). |
| **PDF compilation**                | Runs in the cloud provider's container.                                                                                                                                                                                    | Runs locally on your own TeX distribution (fast, unlimited compile time, custom local packages).                                                                                                                           |

## Requirements

- **VS Code** or **VSCodium** (1.95 or newer; also tested on Antigravity).
- **For LaTeX (`.tex`):** A TeX distribution (TeX Live, MacTeX, or MiKTeX) to compile PDFs, plus **LaTeX Workshop** (recommended) for building and viewing PDFs.
- **For Typst (`.typ`):** **`typst` CLI (`0.15.0+`)** (e.g. `brew install typst`) or the **Tinymist** extension to compile PDFs. Typst `0.15.0+` is required for `@preview/zebra-mark` comments and tracked changes.
- **Zotero + Better BibTeX** (optional) to insert citations from your Zotero library (`\cite{key}` in LaTeX, `@key` in Typst).
- **Tailscale** or **`cloudflared`** (optional) to share Live Sessions with remote co-authors over the internet.

### LaTeX Packages Used by WriTeX

WriTeX uses standard LaTeX packages for formatting, page setup, and review marks. Make sure your TeX distribution has these packages installed (included in full TeX Live / MacTeX installs, or installed on demand by MiKTeX):

| Feature                                        | Required LaTeX Packages                                                                             |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Comments and Suggest mode (tracked changes)    | `changes` (added automatically on your first comment or suggestion)                               |
| Page Setup (paper size, margins, line spacing) | `geometry`, `setspace`                                                                          |
| Math, images, and hyperlinks                   | `amsmath`, `amssymb`, `graphicx`, `hyperref`                                                |
| Starter templates (optional)                   | `apa7`, `babel`, `csquotes`, `biblatex` (APA 7); `beamer` (slides); `booktabs` (tables) |

## Install

### VSCodium, Antigravity, Cursor & Open VSX Editors (Recommended)

Search for **`WriTeX`** in the Extensions panel (`Cmd+Shift+X` / `Ctrl+Shift+X`), or install directly from [Open VSX (`writex.writex`)](https://open-vsx.org/extension/writex/writex):

```bash
codium --install-extension writex.writex
```

### Microsoft VS Code (via VSIX)

1. Download the latest `writex-*.vsix` file from [GitHub Releases](https://github.com/kartik0trivedi/WriTeX/releases).
2. Open the **Extensions** panel (`Cmd+Shift+X` / `Ctrl+Shift+X`) → click **`•••`** → **Install from VSIX…** and select the file.

Or install from the terminal:

```bash
code --install-extension writex-0.6.0.vsix
```

## Quick Start

1. Open any `.tex` or `.typ` file in VS Code or VSCodium.
2. Click the **eye icon** in the editor title bar (or press `Cmd+Alt+E` / `Ctrl+Alt+E`) to open the WriTeX visual editor.
3. If the file is empty, pick a starter template (Article, APA 7, IEEE, ACM, Report, Homework, Resume, or Slides for LaTeX; Article, Paper, Report, Slides, or Letter for Typst) from the top strip.
4. Click **PDF** in the toolbar (or press `Cmd+Alt+B` / `Ctrl+Alt+B`) to compile locally (`latexmk` / LaTeX Workshop for `.tex`, `typst compile` / Tinymist for `.typ`).

Switch back to raw source at any time with the **Source** button or `Cmd+Alt+E` / `Ctrl+Alt+E`. Your `.tex` and `.typ` files stay 100% lossless.

## Features

### Writing and Formatting

- **Top editing bar and floating pill toolbar:** Switch block styles (`Body`, `Heading 1–3`, `Quote`), toggle **Bold**, *Italic*, Underline, Small Caps, Code, and Clear Formatting.
- **Clean inline editing:** Formatted text stays styled while you edit words inside it. Raw syntax appears only when you touch the delimiters.
- **Page Setup menu:** Change paper size, font size, margins, columns, line spacing, and footnote style without editing the preamble by hand.
- **Starter templates:** Initialize new `.tex` files with common academic and presentation layouts, or point `writex.templatesDirectory` to your own templates.

### Tables, Math, and Images

- **Editable graphical tables:** Click any table cell to edit it in place. Use `Tab`, `Shift+Tab`, and `Enter` to move between cells. Add rows (`+ Row`), add columns (`+ Col`), or open raw `LaTeX` from the table footer.
- **Offline KaTeX math:** Renders inline math (`$...$`), display math (`$$...$$`, `\[...\]`), and math environments (`equation`, `align`, `gather`, `multline`), including custom `\newcommand` macros. Includes a quick-insert math palette.
- **Inline image previews:** Shows `\includegraphics` images on the page. Paste or drag an image into the editor to save it and insert the figure markup.

### Cross-References and Citations

- **Cross-Reference and Label picker (`#`):** Pick any `\label` in your project to insert `\ref` or `\eqref` without typos. Add new `\label` anchors in one click from the same menu.
- **Zotero integration:** Press `Cmd+Alt+C` / `Ctrl+Alt+C` to pick citations from Zotero (Better BibTeX). WriTeX inserts `\cite{...}` and updates your `.bib` file.

### First-Class Typst (`.typ`) Support

WriTeX uses a multi-dialect architecture so `.typ` manuscripts get the same Word-like visual experience as `.tex`:

- **Visual canvas:** Renders headings (`=`–`====`), `*bold*`, `_italic_`, `` `code` ``, `#underline[]`, `#smallcaps[]`, bullet & auto-numbered lists (`-`, `+`), `#quote[]`, `#footnote[]` badges, `#link()`, `#image()`, `#figure()` captions, `#bibliography()` dividers, `<label>` / `@ref` / `@cite` pills, and a collapsible **Document Preamble** pill for `#import`/`#set`/`#show`/`#let` rules.
- **Offline KaTeX math & editable `#table(...)`:** Translates Typst `$ ... $` equations to KaTeX offline and lets you edit `#table(...)` cells directly in place.
- **Tracked changes & margin comments:** Powered by `@preview/zebra-mark:0.1.0` (`#add`, `#del`, `#replace`, `#comment(by: "...", on: [...])[...]`) — requires Typst `0.15.0+`.
- **Page Setup, Zotero, PDF build & P2P Live Collaboration:** Supports `#set page/text/par/footnote`, `@key` Zotero citations, local `typst compile` (with Tinymist fallback), and encrypted P2P Live Sessions in VS Code and the browser.
- **Extensible Typst visual grammar:** Drop a `.writex/*.json` rule pack with `"dialect": "typst"` to style custom `#functions` on the canvas.

### Collaboration (Git + Comments + Live Sessions)

- **Margin comments (Word-style):** Highlight text and add comments in the right margin. Edit comments in place, add replies, delete replies, or resolve threads with `✓`.
- **Tracked changes (Suggest mode):** Turn on **Suggest** to record insertions, deletions, and replacements using the standard LaTeX `changes` package (`\added`, `\deleted`, `\replaced`, `\comment`, `\highlight`) or Typst `@preview/zebra-mark` (`#add`, `#del`, `#replace`, `#comment`). Hover over a suggestion to accept or reject it on the page, or use `Cmd/Ctrl+Alt+Enter` (accept), `Cmd/Ctrl+Alt+Backspace` (reject), and `Cmd/Ctrl+Alt+.` / `Cmd/Ctrl+Alt+,` (next / previous). Select a passage to accept or reject everything in it at once.
- **Markup views:** Switch between **All markup**, **Simple markup**, and **No markup** from the top bar.
- **Git-ready author identity:** WriTeX reads your name from `writex.review.authorName`, then `git config user.name`, then your system username. Everything saves as standard LaTeX or Typst so Git diffs stay clean.
- **Host-led Live Sessions (P2P):** Click **Live** in the top bar (or **Collaborate → Start Live Session** in the sidebar) to co-edit in real time with no central server:
  - **File or Folder sharing:** Share one `.tex` / `.typ` file or a whole Folder (allowlisted `.tex`, `.typ`, `.bib`, `.sty`, `.cls`, `.bst` files and read-only figures; dotfiles, scripts, and external symlinks are never shared).
  - **VS Code or Browser Guests:** Co-authors can join inside VS Code/VSCodium or directly in a web browser with zero installation, keeping Word-style margin comments, colored live cursors, custom grammar rules, and a collapsible Folder file switcher.
  - **Private or Public links:** Host on **This computer only (`127.0.0.1`)**, auto-detected **Tailscale (`100.x.y.z`)**, **Local Wi-Fi / LAN**, **Tailscale Funnel** (`*.ts.net` HTTPS), or **Cloudflare Quick Tunnel** (`cloudflared`).
  - **Security & Git attribution:** Every session uses hybrid post-quantum E2E encryption (`X25519 + ML-KEM-768 + AES-256-GCM`), a Host Admit/Deny gate, server-enforced **Suggest Only** mode, a pre-compile LaTeX safety check across all shared files, and `.writex/collaborators.json` with ready-to-copy `Co-authored-by:` Git trailers at session end. See [docs/live-collaboration.md](docs/live-collaboration.md) for the full guide.

### Extensible Visual Grammar (Custom Commands and Packages)

No single editor can hardcode every LaTeX package, journal class, or custom macro. Here, think of WriTeX as a framework, that allows for an extensible visual grammar. This lets WriTeX adapt to any document style—from `apa7` and CV templates to your own macros—without changing code or waiting for an extension update:

- **Automatic package discovery:** WriTeX inspects the `.cls` and `.sty` files installed in your TeX distribution and derives visual rules for their commands automatically.
- **One-click rules in the sidebar:** Open **WriTeX → Commands** to see any command in your document that WriTeX does not yet recognize, then assign a visual role (`heading1`, `bold`, `italic`, `cite`, `hide`, etc.) in one click.
- **Shareable JSON rule packs (`.writex/*.json`):** Custom rules are saved as plain JSON files in your project's `.writex/` folder, so co-authors get the exact same visual layout when they clone your Git repository:

```json
{
  "name": "my-journal-rules",
  "dialect": "latex",
  "commands": {
    "\\sectiontitle": { "requiredArgs": 1, "role": "heading1", "hasRule": true },
    "\\keyword": { "requiredArgs": 1, "role": "italic" }
  },
  "environments": {
    "epigraph": { "role": "quote" }
  }
}
```

VS Code and VSCodium suggest and check these options as you type in a `.writex/*.json` file. The format is described in [`schemas/writex-rules.schema.json`](schemas/writex-rules.schema.json), which you can also give to an AI assistant when asking it to write rules for you.

### WriTeX Sidebar

- **Collaborate:** Start, join, or stop Live Sessions, copy the join link, manage connected peers, and switch between shared Folder files.
- **Project:** Detects your main `.tex` file, lists all `\input`/`\include` files and sections, and compiles the main file when you build a PDF.
- **Commands:** Shows active grammar rules, custom commands, Zotero status, and preamble tools.
- **Layout:** Toggles color-coded layout markers for spacing, breaks, indentation, alignment, and labels.
- **Review:** Lists all comments and suggested edits so you can accept or reject changes one by one or all at once.

## Keyboard Shortcuts

| Action                             | macOS                             | Windows / Linux                    |
| ---------------------------------- | --------------------------------- | ---------------------------------- |
| Toggle Visual / Source view        | `Cmd+Alt+E`                     | `Ctrl+Alt+E`                     |
| Build PDF (via LaTeX Workshop)     | `Cmd+Alt+B`                     | `Ctrl+Alt+B`                     |
| Insert citation from Zotero        | `Cmd+Alt+C`                     | `Ctrl+Alt+C`                     |
| Zoom page in / out / reset         | `Cmd+Shift+Alt+=` / `-` / `0`   | `Ctrl+Shift+Alt+=` / `-` / `0`   |
| Bold / Italic / Code / Inline Math | `Cmd+B` / `I` / `E` / `M` | `Ctrl+B` / `I` / `E` / `M` |

## FAQ

**Is WriTeX a free alternative to Overleaf?**
Yes — WriTeX is MIT-licensed and runs locally on your own machine with no account or compile-time limits. It pairs Git (for async work) with host-led, end-to-end encrypted Live Sessions (for real-time co-editing).

**Does WriTeX reformat or lock in my `.tex` files?**
No. WriTeX edits your `.tex` file directly and losslessly, using standard LaTeX commands and the `changes` package for comments and tracked edits. You can switch to raw LaTeX source at any time (`Cmd+Alt+E` / `Ctrl+Alt+E`).

**Does WriTeX work with LaTeX Workshop and Zotero?**
Yes. WriTeX triggers LaTeX Workshop for PDF compilation and preview, and connects to Zotero via Better BibTeX (`Cmd+Alt+C` / `Ctrl+Alt+C`) to insert citations and update your `.bib` file.

**Does WriTeX collect any telemetry?**
No. WriTeX collects zero telemetry, analytics, or crash reports — your files never leave your machine unless you explicitly start a Live Session, and even then all manuscript content (text, comments, cursors, figures, and compiled PDFs) is end-to-end encrypted in transit with hybrid post-quantum encryption (`X25519 + ML-KEM-768 + AES-256-GCM`).

**Can co-authors edit a document without installing VS Code or LaTeX?**
Yes. In a Live Session, co-authors can open your session link directly in Chrome, Safari, or Firefox, edit or comment in the visual editor, and view the Host's compiled PDF with zero installation.

## Contributing

Want to build WriTeX from source or contribute? See [CONTRIBUTING.md](CONTRIBUTING.md).
