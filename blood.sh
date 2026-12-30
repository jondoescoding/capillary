#!/bin/sh
# Run the pinned Blood toolchain in Docker: ./blood.sh test
set -eu
cd "$(dirname "$0")"
docker image inspect capillary-blood >/dev/null 2>&1 || docker build -q -t capillary-blood docker >/dev/null
exec docker run --rm --memory 6g -v "$PWD:/work" -v capillary-blood-cache:/root/.cache -e BLOOD_DB=/root/.cache/capillary-store capillary-blood blood "$@"
