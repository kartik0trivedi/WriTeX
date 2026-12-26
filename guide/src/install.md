# Install WriTeX

## 1. Add the extension

**VSCodium, Antigravity, Cursor, and other Open VSX editors.** Open the Extensions panel (`Cmd+Shift+X` on macOS, `Ctrl+Shift+X` elsewhere), search for **WriTeX**, and install it. Or use the terminal:

```bash
codium --install-extension writex.writex
```

**Microsoft VS Code.** Download the newest `writex-*.vsix` file from [GitHub Releases](https://github.com/kartik0trivedi/WriTeX/releases). In the Extensions panel, open the **•••** menu, choose **Install from VSIX…**, and pick the file.

WriTeX needs version 1.95 or newer of the editor.

## 2. Add what you need for PDFs

You can write without this step. You need it to build a PDF.

| You write | Install |
| --- | --- |
| LaTeX (`.tex`) | A TeX distribution: TeX Live, MacTeX, or MiKTeX. The **LaTeX Workshop** extension is recommended for viewing PDFs. |
| Typst (`.typ`) | The `typst` command, version 0.15 or newer, or the **Tinymist** extension. |

A full TeX Live or MacTeX install already has the LaTeX packages WriTeX uses. With a smaller install, make sure you have these:

| For | Packages |
| --- | --- |
| Comments and suggested edits | `changes` |
| Page Setup | `geometry`, `setspace` |
| Math, images, and links | `amsmath`, `amssymb`, `graphicx`, `hyperref` |

## 3. Optional extras

- **Zotero with Better BibTeX**, to [insert citations](citations.md) from your library.
- **Tailscale** or **cloudflared**, to host a [Live Session](live-sessions.md) for people outside your network.
