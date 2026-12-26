# Edit Typst documents

WriTeX opens `.typ` files in the same way as `.tex` files. The toolbar, comments, suggested edits, Zotero, Page Setup, and Live Sessions all work.

![Typst notes open in WriTeX](img/typst.webp)

A few things are different:

| | LaTeX | Typst |
| --- | --- | --- |
| Cross-references and citations | `\ref{...}`, `\cite{...}` | `@name` |
| Comments and suggested edits | `changes` package | `zebra-mark` package |
| PDF | Your TeX distribution | `typst` 0.15 or newer, or Tinymist |
| Editing a table's code | **LaTeX** button | **Typst** button |

The first time you add a comment, WriTeX adds two lines to the top of the file to load `zebra-mark`. Typst downloads that package the first time you build, so you need to be online once.
