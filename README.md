# MockForge for MockServer

[![Latest release](https://img.shields.io/github/v/release/jvictororiz/Mock-Forge)](https://github.com/jvictororiz/Mock-Forge/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/jvictororiz/Mock-Forge/total)](https://github.com/jvictororiz/Mock-Forge/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Platforms](https://img.shields.io/badge/platform-Windows%20%7C%20macOS-lightgrey.svg)](#download)

Visual, offline desktop manager for [MockServer](https://www.mock-server.com/) — create, edit and inspect API mocks in a desktop interface (Windows and macOS), with no account and no cloud service. Everything runs on your machine.

![MockForge demo: mock editor, live traffic, mirrored device with logcat and analytics, QR pairing](docs/demo.gif)

![MockForge editor with mock routes and a response body](docs/screenshot.png)

![MockForge traffic view with captured requests and a request body](docs/screenshot-traffic.png)

## Mock both ways: response and request

Most mock tools only control what comes back. MockForge controls what goes out, too — on the same route, independently:

- **Mock Response** — the call hits the route and MockForge answers locally, without touching the backend: status, headers, body, delay, and variants selected by matching rules. Every matching call gets the mocked response.
- **Mock Request** — the same interaction, the other side: your app makes the real call, MockForge changes only what you marked — one body field, one header — and forwards it to the real backend. The response is real; only the request was mocked.

Request overrides merge field by field (pick exactly which JSON leaf paths and headers to override, everything else arrives untouched) or replace body/headers wholesale, with variants selected by header, query or body-field rules. Toggle each side separately: response only, request only, both, or full passthrough.

![MockForge request mock editor overriding total and coupon in merge mode](docs/screenshot-request-mock.png)

## Features

- **Embedded MockServer** — start and stop the local server in one click, with the runtime bundled and a configurable port.
- **Live traffic inspection** — watch method, path, headers and body in real time while your app or HTTP client talks to MockForge.
- **Matching rules** — match on path, query, headers and body fields, so a mock only answers when the call makes sense.
- **Tailored responses** — build a response from a captured call, with templates, variants and full payload editing in a Monaco-based JSON editor that stays responsive with large payloads.
- **Mock request + mock response** — both directions on the same route, with independent variants and rules: answer locally, modify-and-forward to the real backend, both, or passthrough.
- **Shareable environments** — save configurations as JSON, export them and share with your team.
- **Android integration** — ADB tunnel for physical devices and emulators, ready-to-paste URLs, plus device screen mirroring next to the traffic, with screenshot and recording.
- **History and comparison** — record traffic sessions and compare flows to spot API changes.
- **MCP ready** — connect MCP-compatible assistants to query environments, sessions and diffs.
- **Auto-update** — check for updates in the app under **Settings → System → Check for updates**.

## Download

Installers ship on [GitHub Releases](https://github.com/jvictororiz/Mock-Forge/releases/latest):

- **Windows** — `MockForge-win-x64-setup.exe` (installer) or `MockForge-win-x64-portable.exe` (portable)
- **macOS** — `MockForge-mac-arm64.dmg` (Apple Silicon) or `MockForge-mac-x64.dmg` (Intel)

macOS via Homebrew:

```bash
brew install --cask jvictororiz/homebrew-mockforge/mockforge
```

The release workflow pushes the cask to [jvictororiz/homebrew-mockforge](https://github.com/jvictororiz/homebrew-mockforge). The DMG stays on this repository's GitHub Releases.

## Quick start

1. **Install and open MockForge**, pick a port and start the server. The app shows the local, emulator and LAN URLs you can point your client at.
2. **Send traffic** from your app or HTTP client to one of those URLs and watch the calls arrive in the traffic monitor.
3. **Turn a call into a mock** — select a captured request, refine the matching rules and the response (status, headers and body), and save. The next matching call gets your mocked response instead of hitting the real backend.

For example, to mock `GET /users`, create a mock matching that method and path, set the response to `200` with a JSON body such as `[{"id": 1, "name": "Ada"}]`, then verify it:

```bash
curl http://localhost:<port>/users
```

## Repository layout

This repository is a monorepo:

| Path | What it is |
|------|------------|
| [`mock-forge-client/`](mock-forge-client/) | Desktop Electron app (Windows + macOS) |
| [`mock-forge-site/`](mock-forge-site/) | Marketing site (Astro → Cloudflare Pages) |

## Develop the app

```bash
cd mock-forge-client
npm install
npm run download-mockserver
npm run dev
```

## Develop the site

```bash
cd mock-forge-site
npm install
npm run dev
```

## Cloudflare Pages

Connect this GitHub repo in Cloudflare Pages with:

- **Root directory:** `mock-forge-site`
- **Build command:** `npm ci && npm run build`
- **Build output:** `dist`

See [`mock-forge-site/README.md`](mock-forge-site/README.md) for details.

## License

MIT — see [`LICENSE`](LICENSE).
