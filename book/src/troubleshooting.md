# When something goes wrong

**My file opens as source instead of the page.** That is the default, so that WriTeX does not take over your `.tex` files. Press `Cmd+Alt+E` (`Ctrl+Alt+E`). To always open the page, run **View: Reopen Editor With…**, choose **Configure default editor**, and pick **WriTeX Visual Editor**.

**A command is shown as raw LaTeX.** WriTeX does not know it. [Add a rule](custom-commands.md) for it. If the cursor is inside the command, move it away first.

**An equation has a red box.** The math could not be drawn. Point at it to see why. In version 0.6.5 this also happens when an equation contains `\label`. The PDF is not affected, and the next release fixes it.

**The PDF does not build.** Check that `latexmk` or `typst` runs in a terminal. If you have just added your first comment, check that the `changes` package is installed.

**Zotero is "not running".** Start Zotero, check that Better BibTeX is installed, and click **Retry** in the sidebar.

**A guest cannot join.** Check that the host's session is still running and that the link includes the part after `#`. Then check that the guest can reach the network the host chose. A "This computer only" session cannot be reached from another computer, and a guest in a web browser needs an `https://` link.

If none of this helps, [open an issue](https://github.com/kartik0trivedi/WriTeX/issues) with a short example file.
