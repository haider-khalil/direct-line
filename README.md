# Direct line

A live chat between browsers. Open the same link in two places and send text, photos, videos, files and voice notes. They arrive byte for byte as they were sent.

- **Live link.** The first visit makes a private link. Open it, or scan its QR code, in the other browser.
- **Original quality.** Nothing is compressed or converted. Every file is checked against the sender's SHA-256 checksum. Voice notes are 24-bit WAV. The limit is 200 MB per file.
- **Password locks.** Turn on the lock to encrypt an item with a password (PBKDF2, AES-256-GCM). There is no way to recover a lost password.
- **Delivery.** Items sent while the other side is away wait in your browser and go across when both are open.

## How it works

It is a static site with no server of its own. Browsers connect directly to each other over WebRTC. To find each other they use [Trystero](https://github.com/dmotz/trystero) and six public Nostr relays, so it still works if some are down. Relays only see an encrypted introduction, never messages or files. The room code sits after the `#` in the link, so it is not sent to GitHub or the relays. A key derived from it encrypts everything sent between browsers.

There is no TURN server, so two browsers behind strict firewalls may fail to connect. To support them, add one to `rtcConfig`/`turnConfig` in `app.js`.

History is stored in each browser (IndexedDB), and deleting an item removes it from the others when they next connect.

**Anyone who has the link can join and read the conversation.** Use "Start a new link" in Settings to move to a new one.

## Run it locally

```
python3 -m http.server 8000
```

Then open http://localhost:8000.

## Hosting

Settings, then Pages, then "Deploy from a branch", `main`, `/ (root)`.

Bundled libraries: Trystero 0.27.0 (MIT) and qrcode-generator 1.4.4 (MIT).

## Changing the code

After editing a `.css` or `.js` file, run `python3 tools/stamp.py` before you commit. It updates the version tags in `index.html`, so browsers do not mix cached old files with new ones.
