# Comments and suggested edits

## Comments

Select some text and click the comment button. The comment appears in the margin beside the text. Click a comment to edit it, reply under it, or click **✓** to resolve it. Resolving removes the comment from the file.

## Suggest edits

Click **Suggest** in the toolbar. From then on, what you type is marked as added and what you delete is struck out. Click **Suggest** again to go back to normal editing.

To decide on a suggestion, hover over it:

![A suggestion with Accept and Reject buttons](img/suggestion.webp)

The arrows go to the next and previous suggestion. The sidebar's **Review** section lists them all, with **Accept all** and **Reject all**.

<div class="next-release">

**In the next release** (after 0.6.5): decide from the keyboard with `Cmd+Alt+Enter` (accept) and `Cmd+Alt+Backspace` (reject), move with `Cmd+Alt+.` and `Cmd+Alt+,`, or select a passage to accept or reject everything in it.

</div>

## Read without the marks

Use the menu that says **All markup** to change what is shown. **Simple markup** puts a bar in the margin next to changed lines. **No markup** shows the text as if every suggestion were accepted. The file does not change.

![The same passage with No markup selected](img/nomarkup.webp)

## Your name

Comments carry the name in `writex.review.authorName`. If that is empty, WriTeX uses your Git name, then your computer's user name.

## What is in the file

In LaTeX, comments and suggestions are commands from the standard `changes` package:

```latex
one of the \replaced[id=TO]{cheapest}{most cost-effective} ways
```

A co-author who does not use WriTeX sees them in the source and in the PDF.
