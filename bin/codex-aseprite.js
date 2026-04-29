#!/usr/bin/env node

const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

const rootDir = path.resolve(__dirname, "..");
const command = process.argv[2];
const args = process.argv.slice(3);

function usage() {
  console.log([
    "Usage:",
    "  codex-aseprite server",
    "  codex-aseprite worker [--once]",
    "  codex-aseprite job <list|next|create|status|event|artifacts> ...",
    "  codex-aseprite command <aseprite-command> [jsonParams]",
    "  codex-aseprite extension-path",
    "  codex-aseprite doctor"
  ].join("\n"));
}

function runNode(script, scriptArgs = []) {
  const child = spawn(process.execPath, [path.join(rootDir, script), ...scriptArgs], {
    stdio: "inherit",
    env: process.env
  });
  child.on("exit", (code, signal) => {
    if (signal) {
      process.kill(process.pid, signal);
      return;
    }
    process.exit(code ?? 0);
  });
}

function extensionPath() {
  return path.join(rootDir, "codex-aseprite-bridge.aseprite-extension");
}

function doctor() {
  const checks = [
    {
      name: "Node.js",
      ok: true,
      detail: process.version
    },
    {
      name: "Aseprite extension package",
      ok: fs.existsSync(extensionPath()),
      detail: extensionPath()
    },
    {
      name: "Bridge entrypoint",
      ok: fs.existsSync(path.join(rootDir, "bridge", "server.js")),
      detail: path.join(rootDir, "bridge", "server.js")
    },
    {
      name: "Worker entrypoint",
      ok: fs.existsSync(path.join(rootDir, "bridge", "worker.js")),
      detail: path.join(rootDir, "bridge", "worker.js")
    }
  ];

  let failed = false;
  for (const check of checks) {
    console.log(`${check.ok ? "ok" : "missing"} - ${check.name}: ${check.detail}`);
    failed = failed || !check.ok;
  }
  process.exit(failed ? 1 : 0);
}

if (command === "server") {
  runNode("bridge/server.js", args);
} else if (command === "worker") {
  runNode("bridge/worker.js", args);
} else if (command === "job") {
  runNode("bridge/job.js", args);
} else if (command === "command") {
  runNode("bridge/send-command.js", args);
} else if (command === "extension-path") {
  console.log(extensionPath());
} else if (command === "doctor") {
  doctor();
} else {
  usage();
  process.exit(command ? 1 : 0);
}
