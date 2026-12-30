#!/bin/sh
# Builds dist/ from the Blood code. `dist/` is committed, so a deploy needs no Blood toolchain.
set -eu
cd "$(dirname "$0")"
WEB_REV=7455e0ebf55a8fe4691380ed100dc1eef2054687
mkdir -p target
if [ ! -f "target/web-$WEB_REV/blood-boot.min.js" ]; then
  mkdir -p "target/web-$WEB_REV"
  for f in blood-boot blood-net blood-motion blood-tap; do
    curl -fsSL -o "target/web-$WEB_REV/$f.min.js" "https://raw.githubusercontent.com/anomalyco/blood-web/$WEB_REV/js/$f.min.js"
  done
fi
./blood.sh build server.cap_call -o target/server.wasm --emit cdylib --target wasm32-unknown-unknown --opt z --lto full
./blood.sh build page.bw_call -o target/page.wasm --emit cdylib --target wasm32-unknown-unknown --opt z --lto full
rm -rf target/files
mkdir -p target/files
cp target/page.wasm target/web-$WEB_REV/*.min.js assets/app.css assets/mark.svg assets/fonts/*.woff2 target/files/
# The folder name changes with the files, so browsers can keep them for good.
id=$(cat target/files/* | sha256sum | cut -c1-10)
rm -rf dist
mkdir -p dist/assets/_
cp -r target/files "dist/assets/_/$id"
cp assets/mark.svg dist/assets/favicon.svg
cp target/server.wasm dist/server.wasm
echo "export default \"$id\";" > dist/build.js
printf '/_/*\n  Cache-Control: public, max-age=31536000, immutable\n  X-Content-Type-Options: nosniff\n' > dist/assets/_headers
ls -l "dist/assets/_/$id" dist/server.wasm
