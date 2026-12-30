#!/bin/sh
# Serves Capillary on :8797 against a local jons-auth (see tests/dev-auth-up.sh).
cd "$(dirname "$0")/.."
rm -rf target/state-auth
exec node_modules/.bin/wrangler dev --port 8797 --ip 127.0.0.1 --persist-to target/state-auth --var HOME_URL:https://example.com --var AUTH_URL:http://127.0.0.1:4401 --show-interactive-dev-session=false
