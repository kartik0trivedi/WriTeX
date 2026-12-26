# Edit together in a Live Session

In a Live Session, several people edit the same document at once. It runs from the host's computer, with no server or account.

| Host, in the editor | Guest, in a web browser |
| --- | --- |
| ![The host's page with the guest's cursor on it](img/host.webp) | ![The guest's page in a browser, with a file list](img/guest.webp) |

For guests who use a web browser, the host picks **Tailscale Funnel** or **Cloudflare Quick Tunnel** when starting the session. The other network options are for guests who have WriTeX.

A guest opens the link, types a name, and asks to join:

![The page where a guest types a name](img/guest-join.webp)

The host decides whether to let them in, and whether they can edit or only suggest:

![The host's prompt with Admit (Edit), Admit (Suggest Only), and Deny](img/admit.webp)

The rest of this chapter is the full guide.

---

{{#include ../../docs/live-collaboration.md:guide}}
