#!/bin/sh
set -eu

PACKAGE_NAME="${PACKAGE_NAME:-codex-aseprite-sprite-generator}"
GITHUB_REPO="${GITHUB_REPO:-luizfbalves/codex-aseprite-generator}"
INSTALL_SOURCE="${INSTALL_SOURCE:-npm}"
INSTALL_MODE="${INSTALL_MODE:-global}"

info() {
  printf '%s\n' "$*"
}

fail() {
  printf 'Error: %s\n' "$*" >&2
  exit 1
}

need_cmd() {
  command -v "$1" >/dev/null 2>&1 || fail "missing required command: $1"
}

need_cmd node
need_cmd npm

NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$NODE_MAJOR" -lt 18 ]; then
  fail "Node.js >= 18 is required; found $(node -v)"
fi

if [ "$INSTALL_MODE" != "global" ]; then
  fail "unsupported INSTALL_MODE=$INSTALL_MODE; only global is supported"
fi

install_from_npm() {
  info "Installing $PACKAGE_NAME from npm..."
  npm install -g "$PACKAGE_NAME"
}

install_from_github() {
  info "Installing $PACKAGE_NAME from GitHub repo $GITHUB_REPO..."
  npm install -g "github:$GITHUB_REPO"
}

if [ "$INSTALL_SOURCE" = "github" ]; then
  install_from_github
else
  if ! install_from_npm; then
    info "npm install failed; falling back to GitHub install."
    install_from_github
  fi
fi

need_cmd codex-aseprite

info ""
info "Running doctor..."
codex-aseprite doctor

EXTENSION_PATH="$(codex-aseprite extension-path)"

info ""
info "Installed successfully."
info ""
info "Next steps:"
info "1. Open Aseprite."
info "2. Install this extension file from Edit > Preferences > Extensions > Add Extension:"
info "   $EXTENSION_PATH"
info "3. Start the bridge:"
info "   codex-aseprite server"
info "4. In another terminal, start the worker:"
info "   codex-aseprite worker"
info "5. In Aseprite, use File > Scripts > Codex Bridge > Generate Animation."
