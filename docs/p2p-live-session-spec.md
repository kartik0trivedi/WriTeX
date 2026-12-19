# WriTeX Live Session — Security & Minimal UX Specification

**Branch:** `feature/p2p-sharing`  
**Status:** Draft (v0.1)  
**Target:** WriTeX v0.5.0

---

## 1. Goal & Non-Goals

### Goal
Let 2–5 co-authors edit and comment on the same `.tex` file **in real time** without creating an account, deploying a web server, or installing LaTeX on every machine.

- **Async work** stays in **Git** (GitHub, GitLab, self-hosted).
- **Sync work** runs as a temporary **Host-led session** from one collaborator's laptop, syncing directly into WriTeX's CodeMirror 6 canvas (including margin comments and Suggest mode).
- The Host's local `.tex` file on disk is the source of truth during the session, and the Host's local LaTeX toolchain handles PDF builds. When the session ends, the Host commits and pushes to Git as usual.

### Non-Goals
- No central WriTeX cloud server, database, or user accounts.
- No remote terminal, workspace file browser, or remote command execution (unlike full IDE Live Share).
- No multi-file workspace sync in Phase 1 (strictly single-file scope to minimize attack surface).

---

## 2. Threat Model & Security Architecture

Because a Host opens a network endpoint on their personal machine to remote collaborators, **security is the primary design constraint**.

### 2.1 Threat Matrix

| Threat | Risk | Mandatory Mitigation |
| --- | --- | --- |
| **Arbitrary code execution via LaTeX** (`\write18`, `--shell-escape`, `\directlua`, `\input{/etc/passwd}`) | **Critical** | Guests **never** trigger PDF builds automatically. Pre-build scanner flags/blocks dangerous primitives and path traversal (`..`, absolute paths) during live sessions. WriTeX never passes `--shell-escape`. |
| **Unauthorized access / leaked join link** | **High** | 256-bit random session token (`crypto.randomBytes(32)`) checked with `timingSafeEqual`, **Host Admit/Deny gate** on by default, per-peer Kick, and instant Stop Session kill switch. |
| **Token leakage in proxy/tunnel logs** | **Medium** | Token is sent in the **first WebSocket auth frame** (never in HTTP query strings). Browser URLs place secrets only in the `#fragment` (never sent to HTTP proxies or tunnel edges). |
| **Eavesdropping / "harvest now, decrypt later"** | **Medium** | Local server binds to `127.0.0.1` by default. Internet tunnels use hybrid PQ TLS (`X25519MLKEM768`). Application frames use **hybrid post-quantum E2E encryption (`X25519 + ML-KEM-768` + 256-bit PSK → `HKDF-SHA-256` → `AES-256-GCM`)** for both PQ confidentiality and PQ forward secrecy — even the tunnel provider sees only opaque ciphertext. Unencrypted LAN (`ws://`) displays a warning badge. |
| **Filesystem escape / workspace snooping** | **High** | Server exposes **only** the single active `.tex` buffer (in memory via Yjs). No filesystem paths, `.bib` listing, or arbitrary file reads/writes are exposed over the protocol. |
| **DoS / memory exhaustion** | **Medium** | Max 5 concurrent peers (configurable), max WebSocket frame 1 MB, max document size 5 MB, and IP rate limiting (5 failed auth attempts/minute → temporary block). |
| **Accidental overwrite / data loss** | **Medium** | Before starting a session, WriTeX warns if the file has uncommitted Git changes and stores an in-memory pre-session snapshot so the Host can inspect `git diff` or revert cleanly. |

### 2.2 Network Binding & Lifecycle Rules
1. **Loopback by default:** The embedded Node.js WebSocket server binds to `127.0.0.1` on an ephemeral OS-assigned port (`port: 0`). It only binds `0.0.0.0` if the Host explicitly selects **LAN / Tailscale** mode.
2. **Ephemeral sessions:** Every session generates a fresh 256-bit `sessionId` + `authToken`. Stopping the session immediately closes all sockets, kills any spawned tunnel child process (`SIGTERM` → `SIGKILL`), and discards the token.
3. **Auto-shutdown:** Sessions automatically close when the Host closes the `.tex` document, exits VS Code, or exceeds the idle timeout (default: 2 hours).

### 2.3 Authentication, Hybrid Post-Quantum Handshake & Host Approval Flow
```
Guest                                   Host (VS Code Extension Host)
  │                                                   │
  ├─── WebSocket connect (no secret in URL query) ───►│
  │◄── { type: "hello", hostX25519Pub, hostMlKemPub } ┤  (ephemeral per-connection keys)
  │                                                   │
  │  [Guest encapsulates ML-KEM-768 + X25519 ECDH]    │
  │  [Derives sessionKey = HKDF-SHA-256(              │
  │     psk || x25519Shared || mlkemShared)]          │
  │                                                   │
  ├─── { type: "auth", guestX25519Pub, mlkemCipher,   │
  │      encAuthPayload (token, name, authorId) } ───►│
  │                                                   ├─ decapsulate + derive sessionKey
  │                                                   ├─ decrypt & timingSafeEqual(token)
  │                                                   ├─ rate-limit & peer-cap check
  │◄── { type: "waiting_approval" } ──────────────────┤
  │                                                   ├─ VS Code toast:
  │                                                   │  "Alice wants to join paper.tex"
  │                                                   │  [Admit (Edit)] [Admit (Suggest)] [Deny]
  │◄── AES-256-GCM({ type: "admitted", role, state }) ┤
  │◄══ AES-256-GCM(Yjs sync + Awareness updates) ════►│
```

### 2.4 Post-Quantum E2E Cryptography Details
- **Key exchange:** Ephemeral hybrid **`X25519` + `ML-KEM-768` (NIST FIPS 203)** per WebSocket connection, implemented in pure JS (`@noble/post-quantum` + Node `crypto` / WebCrypto) so the `.vsix` stays zero-native and cross-platform.
- **Key derivation:** `HKDF-SHA-256` combining the 256-bit join-link pre-shared key (`psk`), the `X25519` shared secret, and the `ML-KEM-768` shared secret, bound to a session transcript salt.
- **Symmetric cipher:** `AES-256-GCM` with directional keys (`host→guest`, `guest→host`) and monotonically incrementing 96-bit nonces (prevents replay and nonce reuse).
- **Forward secrecy:** Ephemeral `X25519` and `ML-KEM-768` private keys exist only in RAM for the connection and are zeroed on close — so even if a join link is leaked from chat history later, recorded traffic remains unreadable to both classical and quantum attackers.

### 2.5 Guest Permission Modes
- **Editor:** Can edit text, add/reply/resolve comments, and use Suggest mode.
- **Suggest / Comment Only (default option for external reviewers):** Guest edits are forced through WriTeX's existing `suggestMode` (`\added`, `\deleted`, `\replaced`, `\highlight`, `\comment`), so the Host reviews and accepts/rejects every change.

### 2.6 Pre-Compile LaTeX Safety Guard
While a live session is active (or before the first build after a session ends), WriTeX scans the `.tex` buffer before invoking LaTeX Workshop and blocks/warns on:
- `\write18`, `\ShellEscape`, `\directlua`, `\openin`, `\openout`, `\newwrite`
- Absolute or parent-traversing paths in `\input`, `\include`, `\includegraphics`, `\bibliography` (e.g., `/etc/...`, `~/...`, `../../...`)

---

## 3. Identity, Collaborator Registry & Edit Attribution

When working asynchronously, Git commits (`git log` / `git blame`) record who edited what. During a synchronous session, all changes land on the Host's `.tex` file before a single commit — so WriTeX maintains explicit identity and edit provenance.

### 3.1 Project Collaborator Registry (`.writex/collaborators.json`)
A lightweight, Git-tracked JSON file in `.writex/` stores the project's known collaborators with stable IDs, emails, default roles, and colors:

```json
{
  "collaborators": [
    { "id": "KT", "name": "Kartik Trivedi", "email": "hello@kartiktrivedi.in", "role": "editor", "color": 0 },
    { "id": "CA", "name": "Chandra Shekhar Azad", "email": "azad@example.org", "role": "editor", "color": 1 }
  ]
}
```

- **Consistent across async & sync:** Every collaborator keeps the same `id` (`CA`), color slot, and `\definechangesauthor` entry across all Git commits and live sessions.
- **No ID collisions or spoofing:** The Host is the sole authority assigning `assignedAuthorId` in the `admitted` message. Known collaborators match by `git config user.email` (or name); new guests get auto-disambiguated IDs (`KT2`) and can be added to `.writex/collaborators.json` in one click.

### 3.2 Two Join Paths
- **Co-authors in VS Code / WriTeX (Join Key):** WriTeX reads their local `writex.review.authorName` → `git config user.name` (+ `user.email`) → OS username and matches against `.writex/collaborators.json` / `git log`. Host toast shows `Chandra Shekhar Azad <azad@example.org> (Collaborator · ID: CA)`.
- **External Guests via Browser Link:** Opens a minimal 1-field **"Your name"** prompt. Host toast clearly marks them as `Browser Guest` and defaults to **Suggest / Comment Only**.

### 3.3 Tracking "Who Edited What"
1. **In-document attribution:** All comments (`\highlight`, `\comment`) and Suggest-mode edits (`\added`, `\deleted`, `\replaced`) are tagged with each peer's Host-assigned `authorId`, and `\definechangesauthor` is added to the preamble automatically.
2. **Per-peer edit provenance (Yjs origin tracking):** Every Yjs transaction records its originating `authorId`, timestamp, and affected line/section range.
3. **End-of-session handoff to Git:** When the Host stops the session, WriTeX generates:
   - A concise **per-author edit summary** (which sections/lines each collaborator edited).
   - Ready-to-paste **`Co-authored-by: Name <email>`** trailers for the Git commit message so GitHub credits every co-author.
   - *(Optional)* A lightweight JSON provenance log under `.writex/sessions/<timestamp>.json` (opt-in for teams that want full line-level edit history alongside Git).

---

## 4. Sync & Wire Protocol

### 3.1 CRDT Engine
- **Library:** `yjs` + `y-codemirror.next` inside the WriTeX webview.
- **Shared state:**
  - `Y.Text('document')`: the exact UTF-8 `.tex` source (LF-normalized).
  - `Awareness`: `{ name, authorId, color, cursor }` for live colored cursors and name tags.
- **Why comments & tables work automatically:** WriTeX stores margin comments (`\highlight[id=..., comment={...}]{...}`), tracked changes (`\added`, `\deleted`), and table cells directly inside the `.tex` text. Syncing `Y.Text('document')` automatically syncs comments, replies, and inline table edits in real time with zero duplicate state.

### 3.2 Host Disk Persistence
- Host's Extension Host holds the authoritative `Y.Doc` and debounces writes back to the VS Code `TextDocument` (e.g., every 150 ms) using minimal text diffs so Undo history and VS Code dirty state stay clean.
- Guests receive updates over WebSocket into their in-memory WriTeX custom editor tab; guests do **not** overwrite their local Git checkout during the session (avoiding 3-way merge conflicts when they `git pull` after the Host pushes).

### 3.3 Transport Tiers (Pluggable)
1. **Tier 1 — LAN / Tailscale (Phase 1):** Direct `ws://<host-ip>:<port>` over local network or Tailscale VPN. Zero third-party services.
2. **Tier 2 — Zero-Config Tunnel (Phase 2):** Host clicks **Share over Internet** → spawns `cloudflared tunnel --url http://127.0.0.1:<port>` (free, no account required) and produces a temporary `wss://` link with `#token=...` (and optional E2E key in the `#fragment`).
3. **Tier 3 — Browser Guest + Host PDF (Phase 3):** Host's local HTTP server serves WriTeX's existing `webview.js` + `webview.css` + KaTeX assets to a browser tab and streams the Host's locally compiled `.pdf` (read-only) on Host-triggered builds.

---

## 5. Minimal Yet Functional UX

No extra sidebars, no account screens, no settings clutter.

### 4.1 Commands
1. **`WriTeX: Start Live Session`** — Starts the local server on the active `.tex` file, prompts for **LAN/Tailscale** or **Internet (Tunnel)**, copies the join code to the clipboard, and shows the compact session pill.
2. **`WriTeX: Join Live Session`** — Prompts for the join code (and display name, pre-filled from `git config user.name`), connects as a guest, and opens a live WriTeX visual editor tab.
3. **`WriTeX: Stop / Leave Live Session`** — Ends hosting (disconnecting all guests and stopping any tunnel) or disconnects as a guest.

### 4.2 Top Bar Session Pill (only visible when active)
A single compact pill at the right side of the top bar (before `PDF` / `Source`):

- **Idle:** Subtle `Live` button (or icon) → opens a tiny 2-item menu (`Start Live Session`, `Join Live Session`).
- **Hosting:** Green dot + `Live · 2` → clicking opens a tiny popover listing connected peers (with **Kick** button per peer), **Copy Join Code**, and **Stop Session**.
- **Guest:** Blue dot + `Joined · Kartik's session` → clicking shows **Leave Session**.

### 4.3 In-Canvas Presence
- Remote cursors render as thin vertical carets in each collaborator's assigned author color (reusing WriTeX's existing 6-color `--wx-rv-a0..a5` author palette so a peer's cursor color matches their comment cards!).
- A tiny name tag (`Alice`) appears above the caret while they type and fades out after 2 seconds of idle.

---

## 6. Phased Implementation Plan

### Phase 1 — Core Host/Guest Sync & Security Foundation
- [ ] Add `yjs`, `y-codemirror.next`, and `ws` dependencies.
- [ ] Implement `src/shared/collaborators.ts`: read/write `.writex/collaborators.json`, collision-free `authorId` assignment, and `Co-authored-by` / session edit-summary helpers.
- [ ] Implement `src/host/liveSessionServer.ts`: loopback WebSocket server, 256-bit token auth (`timingSafeEqual`), rate limiting, peer cap, Host Admit/Deny gate, per-peer Yjs origin tracking, and clean shutdown.
- [ ] Implement `src/shared/latexSafety.ts`: pre-compile dangerous-primitive & path-traversal scanner (with unit tests).
- [ ] Wire `y-codemirror.next` + remote cursor presence into `src/webview/main.ts` (opt-in only when a session is active; zero overhead when offline).
- [ ] Add `Start Live Session`, `Join Live Session`, `Stop / Leave Live Session` commands + minimal top-bar `Live` pill.
- [ ] Unit & integration tests: auth rejection, rate limit, admit/deny, concurrent 2-peer edit + comment sync, safety scanner.

### Phase 2 — Internet Sharing & Hybrid Post-Quantum E2E Encryption
- [ ] Add optional `cloudflared` quick-tunnel wrapper (auto-detected if installed, clear one-line install hint if missing, guaranteed subprocess cleanup on stop/exit).
- [ ] Implement `src/shared/pqCrypto.ts`: ephemeral hybrid `X25519 + ML-KEM-768` (`@noble/post-quantum`) + `HKDF-SHA-256` + directional `AES-256-GCM` framing with replay-protected monotonic nonces (with unit tests).
- [ ] Add **Suggest / Comment Only** enforcement at the Host server level.

### Phase 3 — Zero-Install Browser Guest & Host-Compiled PDF
- [ ] Serve WriTeX's webview bundle (`webview.js`, `webview.css`, KaTeX) from the Host's local HTTP server for browser-only guests.
- [ ] Stream the Host's locally built PDF (read-only) to connected guests when the Host clicks **Build PDF**.
