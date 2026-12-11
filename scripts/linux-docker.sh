#!/usr/bin/env bash
# Proves the prototype on Linux in Docker (arm64 on an Apple silicon Mac, x64 elsewhere). The image build runs the
# unit tests and builds the AppImage and .deb; the container then runs docker/run-linux-selftest.sh:
#   real CLI not signed in, recorded reply replayed, packaged AppImage, installed .deb.
# Screenshots, stream logs and summaries land in out/linux/.
set -euo pipefail
cd "$(dirname "$0")/.."
docker build -f docker/Dockerfile.linux -t coworker-code-cross-linux .
mkdir -p out/linux
docker run --rm -v "$PWD/out/linux:/out" coworker-code-cross-linux
