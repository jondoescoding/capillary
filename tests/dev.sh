#!/bin/sh
# Serves the app on :8799 with an empty database.
cd "$(dirname "$0")/.."
rm -rf target/state
exec node_modules/.bin/wrangler dev --port 8799 --ip 127.0.0.1 --persist-to target/state --var HOME_URL:https://example.com --show-interactive-dev-session=false
