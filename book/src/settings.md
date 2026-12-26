# Settings

Open Settings (`Cmd+,` or `Ctrl+,`) and search for "WriTeX".

| Setting | Default | What it does |
| --- | --- | --- |
| `writex.fontFamily` | `serif` | Document canvas font family. Options: `serif`, `sans-serif`, `monospace`. |
| `writex.pageMaxWidth` | `780` | Maximum width (px) of the centered writing column. |
| `writex.pageZoom` | `100` | In the next release. Size of the page on screen, in percent. Scales text, equations, tables, and images together without changing the document or PDF. |
| `writex.showLineNumbers` | `false` | Show line numbers in the visual editor. |
| `writex.showToolbar` | `true` | Show the pinned top editing toolbar in the visual editor. |
| `writex.assetsDirectory` | `assets` | Workspace-relative folder for pasted or dropped images. |
| `writex.templatesDirectory` | (empty) | Optional folder containing custom .tex starter templates (supports ~ or workspace-relative paths). |
| `writex.pdfCompiler` | `auto` | How WriTeX builds PDFs. 'auto' hands building and viewing to LaTeX Workshop when it is installed (so the two never compile at the same time), otherwise uses the first of latexmk/pdflatex/xelatex/lualatex/tectonic it finds (including /Library/TeX/texbin). Options: `auto`, `latexmk`, `pdflatex`, `xelatex`, `lualatex`, `tectonic`, `latex-workshop`. |
| `writex.citeCommand` | `auto` | Command used when inserting citations from Zotero. 'auto' picks \autocite with biblatex, \citep with natbib, otherwise \cite. Options: `auto`, `cite`, `citep`, `citet`, `parencite`, `autocite`, `textcite`. |
| `writex.review.authorName` | (empty) | Your name for comments and suggested edits (changes package). Defaults to git config user.name, then your system user name. |
| `writex.review.authorId` | (empty) | Short author id used in \added[id=…] etc. Defaults to your initials. |
| `writex.formatOnSave` | `false` | Run your LaTeX formatter (editor.formatOnSave) when saving from the WriTeX visual editor. Off by default so a formatter never rewrites the page while you edit it visually. |
| `writex.typewriterMode` | `false` | Keep the active editing line vertically centered (~45% of the viewport) while typing. Yields immediately to manual scrolling. |
