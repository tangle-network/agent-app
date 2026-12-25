#!/usr/bin/env bash
# Makes both starter projects from the packed release, as a new person would, and stops if one does not install or build.
# Usage: build-starters.sh <agent-app.tgz> <create-agent-app.tgz>
set -euo pipefail

agent_app=$(realpath "$1") create_agent_app=$(realpath "$2")
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cd "$work"
tar -xzf "$create_agent_app"

# The headless starter has no page to build, so its types are checked instead.
for starter in 'chat build' 'headless typecheck'; do
  read -r kind script <<< "$starter"
  node package/index.mjs "$kind" "--$kind" --agent-app-version "file:$agent_app"
  (cd "$kind" && pnpm install --strict-peer-dependencies --no-frozen-lockfile) || {
    echo "::error::A new $kind project does not install. If a version is refused, run pnpm build and then pnpm adopt:sync, and commit the starters."
    exit 1
  }
  (cd "$kind" && pnpm run "$script") || {
    echo "::error::A new $kind project installs, but 'pnpm $script' fails."
    exit 1
  }
done
echo 'both starter projects install and build'
