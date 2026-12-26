# Citations and cross-references

## Cite from Zotero

You need Zotero with the [Better BibTeX](https://retorque.re/zotero-better-bibtex/) add-on, and Zotero must be running.

1. Put the cursor where the citation goes.
2. Press `Cmd+Alt+C` (`Ctrl+Alt+C`).
3. Pick your sources in the Zotero window and press `Enter`.

WriTeX inserts the citation and adds the entry to your `.bib` file. In LaTeX it chooses `\autocite`, `\citep`, or `\cite` to match your packages. To always use one of them, set `writex.citeCommand`.

## Cite without Zotero

Type `\cite{` in LaTeX or `@` in Typst. WriTeX suggests the entries in your `.bib` files.

On the page a citation shows the author and year. This is only a reading aid. The PDF uses your bibliography style.

## Missing references

The sidebar's **Commands** section counts your citations and lists any that are not in your bibliography. If Zotero is running, **Fetch missing from Zotero** adds them.

## Refer to a section, table, or equation

Click **#** in the toolbar and pick a label:

![The cross-reference picker, listing the labels in the project](img/crossref.webp)

If the thing you want to refer to has no label yet, put the cursor there, open the same menu, type a name, and click **+ Label**.
