<p align="center">
  <img src="media/logo.svg" alt="WriTeX logo" width="96" height="96" />
</p>

<h1 align="center">WriTeX — Visual LaTeX Editor for VS Code</h1>

<p align="center">
  A free, MIT-licensed visual LaTeX editor for VS Code and clones.
</p>

## Why WriTeX

LaTeX produces clean documents, but raw markup slows down writing and review.

WriTeX has two goals:

1. **Make LaTeX easy to start.** You can write, format text, edit tables, and set up pages much like in Microsoft Word. You do not need to memorize LaTeX commands first.
2. **Collaborate without centralized tools.** You do not need Overleaf or its clones to work with co-authors. WriTeX keeps your document as a plain `.tex` file so you can share it through **Git**, while giving you Word-style **comments** and **tracked changes** right beside the text.

## Requirements

- **VS Code** or **VSCodium** (1.95 or newer; also tested on Antigravity).
- **A TeX distribution** (such as TeX Live, MacTeX, or MiKTeX) to compile PDFs.
- **LaTeX Workshop** (recommended) to build and view PDFs. WriTeX pairs with LaTeX Workshop and does not bundle its own PDF viewer.
- **Zotero + Better BibTeX** (optional) to insert citations from your Zotero library.

### LaTeX Packages Used by WriTeX

WriTeX uses standard LaTeX packages for formatting, page setup, and review marks. Make sure your TeX distribution has these packages installed (included in full TeX Live / MacTeX installs, or installed on demand by MiKTeX):

| Feature                                        | Required LaTeX Packages                                                                             |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Comments and Suggest mode (tracked changes)    | `changes` (added automatically on your first comment or suggestion)                               |
| Page Setup (paper size, margins, line spacing) | `geometry`, `setspace`                                                                          |
| Math, images, and hyperlinks                   | `amsmath`, `amssymb`, `graphicx`, `hyperref`                                                |
| Starter templates (optional)                   | `apa7`, `babel`, `csquotes`, `biblatex` (APA 7); `beamer` (slides); `booktabs` (tables) |

## Quick Start

1. Open any `.tex` file in VS Code or VSCodium.
2. Click the **eye icon** in the editor title bar (or press `Cmd+Alt+E` / `Ctrl+Alt+E`) to open the WriTeX visual editor.
3. If the file is empty, pick a starter template (Article, APA 7, Beamer, or Letter) from the top strip.
4. Click **PDF** in the toolbar (or press `Cmd+Alt+B` / `Ctrl+Alt+B`) to compile with LaTeX Workshop.

Switch back to raw LaTeX source at any time with the **Source** button or `Cmd+Alt+E` / `Ctrl+Alt+E`. Your `.tex` file stays 100% lossless.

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

### Collaboration (Git + Comments)

- **Margin comments (Word-style):** Highlight text and add comments in the right margin. Edit comments in place, add replies, delete replies, or resolve threads with `✓`.
- **Tracked changes (Suggest mode):** Turn on **Suggest** to record insertions, deletions, and replacements using the standard LaTeX `changes` package (`\added`, `\deleted`, `\replaced`, `\comment`, `\highlight`).
- **Markup views:** Switch between **All markup**, **Simple markup**, and **No markup** from the top bar.
- **Git-ready author identity:** WriTeX reads your name from `writex.review.authorName`, then `git config user.name`, then your system username. Everything saves as standard LaTeX so Git diffs stay clean.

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

### WriTeX Sidebar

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
| Bold / Italic / Code / Inline Math | `Cmd+B` / `I` / `E` / `M` | `Ctrl+B` / `I` / `E` / `M` |

## Development

WriTeX is built with **CodeMirror 6**, a custom **Lezer** LaTeX grammar, and **KaTeX**.

```bash
npm install
npm run check     # typecheck + vitest + production bundle
npm run watch     # rebuild on file changes
npm run package   # build writex-*.vsix
```

Press `F5` in VS Code to launch the Extension Development Host and open any `.tex` file.
