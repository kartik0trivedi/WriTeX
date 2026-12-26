# Teach WriTeX your commands

LaTeX has thousands of packages, and your own document may define more commands. WriTeX knows the common ones and reads the `.cls` and `.sty` files your document uses to work out others. Anything it still does not know is shown as source.

You can add a rule that says how such a command should look. A rule changes only the page view, never the PDF.

## From the sidebar

1. Open the WriTeX sidebar. If there are unknown commands, the **Commands** section says how many are not understood.
2. Click **Review**.
3. Pick a command, choose how to show it, and click **Save rule**.

## As a file

Rules are saved in JSON files in your project's `.writex` folder. Commit that folder so that your co-authors see the same page.

```json
{
  "name": "house-style",
  "dialect": "latex",
  "commands": {
    "\\keyterm": { "requiredArgs": 1, "role": "italic" },
    "\\internalnote": { "requiredArgs": 1, "role": "hide" }
  },
  "environments": {
    "epigraph": { "role": "quote" }
  }
}
```

In JSON, the backslash is written twice. For Typst, set `"dialect": "typst"` and use names such as `"#callout"`.

### Roles for commands

| Role | Shown as |
| --- | --- |
| `heading1` to `heading4` | A heading |
| `bold`, `italic`, `underline`, `code` | Formatted text |
| `cite`, `ref`, `label` | A citation, cross-reference, or label tag |
| `hide` | Nothing on the page. The source keeps it. |
| `structured` | LaTeX only. Each argument gets its own style, listed in `argRoles`. |

`requiredArgs` is the number of `{...}` arguments the command takes. LaTeX rules need it.

### Roles for environments

`abstract`, `quote`, `verbatim`, `list`, `align-left`, `align-center`, `align-right`, and `hide-tags`, which shows the content as normal text.

<div class="next-release">

**In the next release** (after 0.6.5): the editor suggests and checks these options while you type, and `structured`, `quote`, `verbatim`, `abstract`, and `hide-tags` work in LaTeX rules.

</div>

The full format is in [`writex-rules.schema.json`](https://github.com/kartik0trivedi/WriTeX/blob/main/schemas/writex-rules.schema.json). You can give that file to an AI assistant and ask it to write rules for your document.
