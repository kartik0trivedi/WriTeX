# Live Collaboration in WriTeX

WriTeX lets you co-edit and comment on LaTeX manuscripts **in real time** directly from your own computer — with no central server, no user accounts, and no Overleaf subscription.

- **Use Git** for everyday asynchronous work, version history, and branches.
- **Use WriTeX Live** when you want to edit, discuss comments, or polish a section together in real time.

During a Live Session, the **Host's** local files remain the source of truth, and the Host's local TeX installation builds the PDF. When the session ends, the Host commits and pushes to Git as usual.

---

<!-- ANCHOR: guide -->

## Starting a Session (Host)

1. Open your `.tex` file in the WriTeX visual editor.
2. Click **Live** in the top bar (or open **WriTeX → Collaborate → Start Live Session** in the left sidebar).
3. **Choose what to share:**
   - **This file:** Shares only the active `.tex` file.
   - **Folder:** Shares all editable LaTeX/BibTeX files and read-only figures in the current folder (see [What Folder Sharing Includes](#what-folder-sharing-includes)).
4. **Choose who can reach the session** (see [Network Options](#network-options)).
5. WriTeX copies a one-time join link to your clipboard. Send it to your co-authors.
6. When someone requests to join, VS Code shows an approval prompt:
   - **Admit (Edit):** Can edit text, add/reply to comments, and toggle Suggest mode.
   - **Admit (Suggest Only):** Can only add comments and tracked suggestions (`\added`, `\deleted`, `\replaced`, `\highlight`, `\comment`), enforced by the Host: rejecting every suggestion must give back the original text, so any direct edit is refused and undone. Guests can withdraw their own suggestions, but not accept any or remove anyone else's.
   - **Deny:** Rejects the request immediately.

Click **Stop Session** at any time to disconnect all guests, close any tunnel, and discard the session token.

---

## Joining a Session (Guests)

Co-authors can join in two ways:

### In a Web Browser (zero install)
The Host must choose **Tailscale Funnel** or **Cloudflare Quick Tunnel**. Browsers allow encryption only on `https://` pages, so browser guests cannot join over the plain Tailscale or Wi-Fi options.

1. Open the `https://...#<token>` link in Chrome, Safari, or Firefox.
2. Enter your display name and click **Request to Join**.
3. Once the Host admits you, you get the full WriTeX visual editor — including Word-style margin comments, colored collaborator cursors, `\cite`/`\ref` autocomplete, custom project grammar rules, a collapsible **Files** sidebar (in Folder mode), and a read-only **PDF** button to view the Host's compiled PDF.

### In VS Code / VSCodium (with WriTeX)
1. Open the **WriTeX** sidebar → **Collaborate** → **Join Session** (or click **Live → Join Session** in the top bar).
2. Paste the Host's join code (`writex-live://...#<token>` or `https://...#<token>`).
3. Your Git name and email are sent automatically so your comments and edits are attributed cleanly. In Folder mode, use the **Files** list in the Collaborate sidebar to switch between shared files.

---

## Network Options

All five options use the same end-to-end encryption and require Host approval.

| Option | Who can connect | Notes |
| --- | --- | --- |
| **This computer only (`127.0.0.1`)** | Only your own machine | Best for local testing, or pairing with your own SSH / ngrok tunnel. Works in a browser on the same machine. |
| **Tailscale (`100.x.y.z`)** | Co-authors on your Tailscale network | Auto-detected when Tailscale is running. Binds only to your Tailscale interface (zero Wi-Fi exposure). Guests join from VS Code. |
| **Local Wi-Fi / LAN** | Co-authors on the same Wi-Fi or office network | Direct peer-to-peer connection on your local network. Guests join from VS Code. |
| **Tailscale Funnel** | Anyone with the link (public HTTPS) | Exposes `127.0.0.1` via your `*.ts.net` URL. Works in a browser. Guests need no Tailscale; TLS terminates on your Mac. |
| **Cloudflare Quick Tunnel** | Anyone with the link (public HTTPS) | Creates a temporary `*.trycloudflare.com` URL via `cloudflared`. Works in a browser. No account required. |

---

## What Folder Sharing Includes

When you share a **Folder**, WriTeX applies a strict file allowlist so private notes, scripts, and credentials are never exposed:

- **Synced & editable (via Yjs CRDT):** `.tex`, `.bib`, `.sty`, `.cls`, `.bst`
- **Served read-only (for figure previews):** `.png`, `.jpg`, `.jpeg`, `.svg`, `.pdf`
- **Never shared:** dotfiles and hidden folders (`.git/`, `.env`, `.writex/`), analysis scripts (`.R`, `.py`, `.do`, `.sh`), LaTeX build artifacts (`.aux`, `.log`), and symlinks pointing outside the folder.

---

## Security & Privacy

- **Hybrid Post-Quantum E2E Encryption:** Every WebSocket connection performs an ephemeral **`X25519` + `ML-KEM-768` (NIST FIPS 203)** key exchange combined with the 256-bit session token via `HKDF-SHA-256`, encrypting all document edits, comments, cursors, shared figures, and compiled PDFs with directional **`AES-256-GCM`** and monotonic anti-replay nonces. No user content is ever served over plain HTTP, so even when using a public tunnel, the tunnel provider sees only opaque ciphertext.
- **Private URL tokens:** The 256-bit session token is placed in the URL `#fragment` (which browsers never send to HTTP servers or proxy logs) and verified inside the encrypted WebSocket handshake using constant-time comparison.
- **Pre-compile LaTeX safety check:** While a Live Session is active, WriTeX scans all shared `.tex`, `.sty`, and `.cls` files before building a PDF and blocks dangerous shell/file primitives (`\write18`, `\directlua`, path traversal like `\input{../../...}`). WriTeX never passes `--shell-escape`.
- **Automatic cleanup:** Sessions cap at 5 concurrent guests, rate-limit failed authentication attempts, and close automatically after 2 hours of inactivity or when the Host exits VS Code.

---

## Collaborator Identity & Git Attribution

- WriTeX remembers known co-authors in `.writex/collaborators.json` inside your project folder and assigns collision-free `changes`-package author IDs (for example, `KT`, `CA`) so comments and tracked edits stay cleanly attributed in LaTeX.
- When the Host stops a session, WriTeX summarizes each collaborator's edits and offers a one-click **Copy Co-authored-by** button so you can paste standard `Co-authored-by: Name <email>` trailers straight into your Git commit message.

<!-- ANCHOR_END: guide -->
