# Money Graph

Phone-first personal spending analytics app (formerly SpendLens). 100% client-side — all data lives on
your device (IndexedDB) and in your own Google Drive backups via your personal
Apps Script endpoint. This repository contains **only app code** — no
transactions, tokens, URLs, or any personal data.

> **About this project**
> This is an experiment to check the capabilities of **Qwen4-35B-A3B running locally** on a single
> consumer GPU. The entire app — design, code, Android build, and releases — was produced by a local
> LLM as a capability test. It is a personal project, not a commercial product.

## Files

| File | Purpose |
|---|---|
| `index.html` | App shell — dashboard / transactions / settings views |
| `app.js` | App logic, importers, Gmail sync, Drive backup |
| `engine.js` | Classification engine (rules, memory, transfers) |
| `styles.css` | Mobile-first styling + card mode |
| `manifest.json` | PWA manifest |
| `sw.js` | Service worker (offline, network-first) |
| `icon-192.png` / `icon-512.png` | App icons |

## Run locally

Open `index.html` in any browser, or serve the folder:

```
npx serve .        # or: python -m http.server 8765
```

## Deploy to GitHub Pages (required for phone install + APK)

1. Create a **public** repo and push this folder:
   ```
   git remote set-url origin https://github.com/Ayallore1995/moneygraph.git
   git branch -M main
   git push -u origin main
   ```
2. Repo → **Settings → Pages** → Source: *Deploy from a branch* → Branch: `main` / root.
3. The site goes live at `https://ayallore1995.github.io/moneygraph/`.

## Generate an Android APK (PWABuilder / TWA)

1. Open <https://www.pwabuilder.com>, enter your Pages URL.
2. Pick **Android** → it generates a signed/unsigned project and an
   `assetlinks.json` snippet.
3. Commit the snippet to this repo at `.well-known/assetlinks.json`
   (Pages serves it at `https://ayallore1995.github.io/moneygraph/.well-known/assetlinks.json`),
   then re-run PWABuilder so the APK is treated as a trusted TWA
   (no browser UI, verified install).
4. Download the APK and sideload it on your phone.

## Privacy

- No server, no analytics, no tracking — static files only.
- Your Apps Script URL + token are entered by you in the app's Settings and
  stored only in your browser's localStorage on your device.
- Backups go to *your* Google Drive folder ("Money Graph Backups").