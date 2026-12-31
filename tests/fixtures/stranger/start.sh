#!/bin/bash
# The check must keep a login of the shell it runs in from the app.
[ -z "$CLOUDFLARE_API_TOKEN" ] || { echo 'a login from outside reached the app'; exit 1; }
export REVISION=$(git rev-parse HEAD)
exec node app.mjs
