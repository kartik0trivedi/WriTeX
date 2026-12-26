# Introduction

WriTeX is a free extension for VS Code, VSCodium, and similar editors. It shows a LaTeX or Typst file as a page you can type on, with headings, equations, tables, and margin comments in place.

![A LaTeX paper open in WriTeX, with a tracked change and a comment in the margin](img/page.webp)

The file underneath stays an ordinary `.tex` or `.typ` file. WriTeX does not convert it or keep a second copy. You can switch to the source at any time, and a co-author who has never heard of WriTeX can open the same file in any other editor.

## What you can do with it

- **Write without memorising commands.** Use the toolbar for headings, bold, lists, tables, and equations.
- **Review as you would in Word.** Leave margin comments, suggest edits, and accept or reject them.
- **Work together in real time.** Start an encrypted session from your own computer. Co-authors can join from a web browser.
- **Keep your files.** Everything is plain text on your disk, so Git works as usual.

## What it does not do

- It does not include LaTeX or Typst. You install one of them to make PDFs. See [Install](install.md).
- It is not always online. A Live Session runs only while the host's computer is on.
- It does not know every LaTeX package. A command it does not know is shown as source, and you can [add a rule for it](custom-commands.md).

WriTeX collects no telemetry. Your files leave your computer only if you start a Live Session.

> The screenshots in this book use a sample paper. Its authors, data, and references are made up.
