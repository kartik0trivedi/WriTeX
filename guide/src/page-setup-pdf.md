# Page setup and PDF

## Page setup

Click **Page** in the toolbar to change the paper size, font size, margins, columns, line spacing, or footnote style. WriTeX changes only the setting you pick and leaves the rest of the preamble alone.

![The Page Setup menu](img/pagesetup.webp)

## Build the PDF

Click **PDF**, or press `Cmd+Alt+B` (`Ctrl+Alt+B`).

![The page on the left and the built PDF on the right](img/pdf.webp)

For LaTeX, WriTeX uses LaTeX Workshop if you have it. If not, it uses the first of `latexmk`, `pdflatex`, `xelatex`, `lualatex`, and `tectonic` that it finds. Set `writex.pdfCompiler` to choose one yourself. For Typst, it runs `typst compile`, or uses Tinymist.

If your document is split into several files, WriTeX finds the main file and builds that one.

Comments and suggested edits are printed in the PDF. Resolve them before you send the final version, or add the `final` option to the `changes` package: `\usepackage[final]{changes}`.

## Jump to the same place in the PDF

Press `Cmd+Alt+J` (`Ctrl+Alt+J`), or click the target button next to **PDF**.
