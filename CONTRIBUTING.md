# Contributing to WriTeX

Folks, this isn't my top priority. Let's first play it by ear - share your thoughts or feature requests or most commonly bugs. If it's not much, then I will do it myself. If it takes time, and I trust you enough, I will let you contribute.

WriTeX is built with **CodeMirror 6**, a custom **Lezer** LaTeX grammar, **KaTeX**, and **Yjs** (with hybrid post-quantum encryption for Live Sessions).

## Prerequisites

- Node.js 20+
- VS Code or VSCodium 1.95+

## Build and Test

```bash
npm install
npm run check     # typecheck + vitest + production bundle
npm run watch     # rebuild on file changes
npm run package   # build writex-*.vsix
```

Press `F5` in VS Code to launch the Extension Development Host and open any `.tex` file.
