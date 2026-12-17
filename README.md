# bailon
A me+AI-generated simple football game

## Build & Local Run

### Prerequisites
- **Node.js** (ES modules support, tested on v22; no external npm packages required)
- Optional for local development on `app/`: any static HTTP server (e.g., `jwebserver` or `python3 -m http.server`)

### Build a Single-File Snapshot
Bundle the ES modules in `app/` into a standalone HTML file under `snapshots/` and update the `snapshots/latest.html` symlink:

```bash
node build.mjs <version>
```

Example:

```bash
node build.mjs v0.5.5
```

This generates `snapshots/v0.5.5.html` and points `snapshots/latest.html` to `v0.5.5.html`.

