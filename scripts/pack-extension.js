const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "..");
const extensionDir = path.join(root, "extension");
const output = path.join(root, "codex-aseprite-bridge.aseprite-extension");

if (fs.existsSync(output)) {
  fs.unlinkSync(output);
}

execFileSync("/usr/bin/zip", [
  "-r",
  output,
  "package.json",
  "codex-aseprite-bridge.lua"
], {
  cwd: extensionDir,
  stdio: "inherit"
});
