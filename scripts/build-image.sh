#!/bin/sh
# Local build of the render image on the boat server itself. Tags both :dev
# and :<plugin version>, so imageTag "auto" finds the local image without a
# registry pull.
#
# Runs niced: the build is CPU and IO heavy and this host is also the live
# Signal K server.
set -eu

cd "$(dirname "$0")/.."
VERSION=$(node -p "require('./package.json').version")
IMAGE=ghcr.io/signalk-espos/signalk-espos-charts

exec nice -n 15 ionice -c 3 podman build \
    -f container/Containerfile \
    -t "$IMAGE:dev" \
    -t "$IMAGE:$VERSION" \
    container/
