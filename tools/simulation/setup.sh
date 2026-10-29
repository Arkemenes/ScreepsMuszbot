#!/usr/bin/env bash
set -euo pipefail
# Keep native dependencies on the Linux filesystem, separate from the bot.
runtime="${SCREEPS_LAB_RUNTIME:-${XDG_DATA_HOME:-$HOME/.local/share}/screepsmuszbot-lab/runtime}"
mkdir -p "$runtime"
if [ ! -f "$runtime/package.json" ]; then
  printf '%s\n' '{"name":"screepsmuszbot-lab-runtime","private":true,"dependencies":{"screeps":"4.3.0"}}' > "$runtime/package.json"
fi
cd "$runtime"
npm_config_jobs=4 npm install --no-audit --no-fund
node -e 'console.log("Runtime ready:", process.cwd(), "screeps", require("screeps/package.json").version)'
