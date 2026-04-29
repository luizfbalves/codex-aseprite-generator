# Codex Aseprite Sprite Generator

Aseprite-first, Codex-assisted sprite generation bridge.

The Aseprite extension opens a generation dialog, sends a persistent job to the local bridge, and imports approved frame artifacts back into Aseprite as a ready timeline animation. Codex still performs the image generation and `generate2dsprite` post-processing outside Aseprite.

## Files

- `extension/package.json`: Aseprite extension manifest.
- `extension/codex-aseprite-bridge.lua`: Aseprite UI, WebSocket client, and frame importer.
- `bridge/server.js`: Local HTTP/WebSocket bridge entrypoint.
- `bridge/server-core.js`: Testable bridge, job store, protocol, and WebSocket helpers.
- `bridge/job.js`: CLI for Codex/pipeline job operations.
- `bridge/send-command.js`: Compatibility CLI for direct Aseprite commands.

## Install

One-command installer:

```sh
curl -fsSL https://raw.githubusercontent.com/luizfbalves/codex-aseprite-generator/main/install.sh | sh
```

Until the npm package is published, install from GitHub directly:

```sh
curl -fsSL https://raw.githubusercontent.com/luizfbalves/codex-aseprite-generator/main/install.sh | INSTALL_SOURCE=github sh
```

Use without installing:

```sh
npx codex-aseprite-sprite-generator server
npx codex-aseprite-sprite-generator worker
```

Or install globally:

```sh
npm install -g codex-aseprite-sprite-generator
codex-aseprite server
codex-aseprite worker
```

Find the packaged Aseprite extension:

```sh
npx codex-aseprite-sprite-generator extension-path
```

Install `codex-aseprite-bridge.aseprite-extension` in Aseprite from `Edit > Preferences > Extensions > Add Extension`, then restart Aseprite or rescan scripts.

For local development, start the bridge:

```sh
node bridge/server.js
```

Start the local Codex-assisted worker in another terminal:

```sh
node bridge/worker.js
```

Package the extension:

```sh
cd extension
zip -r ../codex-aseprite-bridge.aseprite-extension package.json codex-aseprite-bridge.lua
```

Install `codex-aseprite-bridge.aseprite-extension` in Aseprite from `Edit > Preferences > Extensions > Add Extension`, then restart Aseprite or rescan scripts.

Use `File > Scripts > Codex Bridge > Generate Animation`.

## CLI

```sh
codex-aseprite server
codex-aseprite worker [--once]
codex-aseprite job list
codex-aseprite job next
codex-aseprite job status <job-id> status.json
codex-aseprite job event <job-id> event.json
codex-aseprite job artifacts <job-id> artifacts.json
codex-aseprite command ping
codex-aseprite extension-path
codex-aseprite doctor
```

## Aseprite Workflow

1. Open or create a sprite in Aseprite.
2. Run `Codex Bridge > Generate Animation`.
3. Enter prompt, asset type, action, view, frame count, duration, canvas size, and layer name.
4. The extension sends a `job.create` message to the bridge.
5. The local worker claims the job, writes a prompt draft and handoff templates under `jobs/<jobId>/`.
6. Codex uses the generated handoff files to generate and process the sprite sheet with `generate2dsprite`.
7. Codex submits approved artifacts with `node bridge/job.js artifacts <job-id> artifacts.json`.
8. The bridge calls `animation.import_frames`; Aseprite creates/updates the layer, inserts one cel per frame, sets frame duration, and creates an animation tag.

## Job API

Create a job:

```sh
curl -s -X POST http://127.0.0.1:8787/jobs \
  -H 'content-type: application/json' \
  -d @request.json
```

Claim the next queued job:

```sh
node bridge/job.js next
```

Run the worker once for dry-run/manual operation:

```sh
node bridge/worker.js --once
```

Update status:

```sh
node bridge/job.js status <job-id> status.json
```

Append a progress/log event without changing final status:

```sh
node bridge/job.js event <job-id> event.json
```

Submit approved artifacts:

```sh
node bridge/job.js artifacts <job-id> artifacts.json
```

Minimal request:

```json
{
  "prompt": "slime knight idle animation",
  "assetType": "creature",
  "action": "idle",
  "view": "3/4",
  "frames": 5,
  "durationMs": 100,
  "canvas": { "width": 64, "height": 64 },
  "palette": ["#000000", "#ffffff"],
  "import": {
    "mode": "new_layer_animation",
    "layerName": "AI Generated"
  }
}
```

Minimal artifacts:

```json
{
  "frames": [
    "/absolute/path/frames/frame-001.png",
    "/absolute/path/frames/frame-002.png",
    "/absolute/path/frames/frame-003.png",
    "/absolute/path/frames/frame-004.png",
    "/absolute/path/frames/frame-005.png"
  ],
  "sheet": "/absolute/path/sheet-transparent.png",
  "gif": "/absolute/path/animation.gif",
  "durationMs": 100,
  "tagName": "AI idle",
  "width": 64,
  "height": 64
}
```

## Codex Pipeline Contract

For each worker-prepared job:

1. Open `jobs/<jobId>/worker-plan.json` and `prompt-draft.txt`.
2. Mark status with `status-generating.json`.
3. Generate the raw image with image generation.
4. Mark status with `status-processing.json`.
5. Run `generate2dsprite.py process` using `rows`, `cols`, `align`, `componentMode`, and `sharedScale` from `worker-plan.json`.
6. Block the job with `blocked-qc-template.json` if QC fails: wrong frame count, edge touch, broken transparency, bad scale drift, or canvas mismatch.
7. Fill `artifacts-template.json` with real output paths and submit it only after QC passes.

Worker handoff files:

```text
jobs/<jobId>/worker-plan.json
jobs/<jobId>/prompt-draft.txt
jobs/<jobId>/status-generating.json
jobs/<jobId>/status-processing.json
jobs/<jobId>/blocked-qc-template.json
jobs/<jobId>/artifacts-template.json
```

Example blocked status:

```json
{
  "status": "blocked",
  "phase": "qc_failed",
  "message": "Generated sheet touched cell edges; not importing.",
  "error": "edge_touch"
}
```

Example progress event:

```json
{
  "phase": "qc",
  "message": "Checking frame edges and scale consistency",
  "progress": 82
}
```

## Direct Commands

The compatibility command endpoint remains available:

```sh
node bridge/send-command.js ping
node bridge/send-command.js sprite.info
node bridge/send-command.js cel.info
node bridge/send-command.js sprite.new '{"width":32,"height":32}'
node bridge/send-command.js sprite.export_png '{"path":"/tmp/aseprite-export.png"}'
```

## Test

```sh
npm test
```

The automated tests cover job lifecycle, WebSocket frame helpers, and artifact import through a simulated Aseprite WebSocket client. A manual Aseprite smoke test is still required for the Lua extension UI and timeline import.
