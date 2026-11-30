#!/usr/bin/env bash
# Pocket Diary — rebuild backend/dist for the development server.
#
# The dev container (docker-compose.dev.yaml) bind-mounts backend/dist,
# and this script restarts that container at the end, so the backend
# loads the new build cleanly — no image rebuild needed.
# (Frontend changes need nothing at all: the source is served live.)
#
# TypeScript + backend dependencies are heavy and the project lives on
# an exFAT SD card (no symlinks, slow), so the toolchain is kept once in
# /tmp and only the sources are synced into it on each run.
set -e
cd "$(dirname "$0")/.."

TC=/tmp/pocket-diary-backend-toolchain
if [ ! -d "$TC/node_modules" ]; then
  echo "First run: creating backend toolchain in $TC ..."
  rm -rf "$TC"
  cp -r backend "$TC"
  (cd "$TC" && npm ci --no-audit --no-fund)
fi

rsync -a --delete backend/src/ "$TC/src/"
cp backend/tsconfig.json backend/package.json "$TC/"
(cd "$TC" && npx tsc -p tsconfig.json)

rm -rf backend/dist.new
cp -r "$TC/dist" backend/dist.new
rm -rf backend/dist.old
[ ! -d backend/dist ] || mv backend/dist backend/dist.old
mv backend/dist.new backend/dist
rm -rf backend/dist.old
echo "backend/dist rebuilt."
# Restart the dev container so the backend loads the complete new build.
# (node --watch can otherwise try to run mid-swap, fail with
# MODULE_NOT_FOUND, and sit waiting while the frontend proxy reports
# "Unable to reach backend service at http://127.0.0.1:3000".)
if docker ps --format "{{.Names}}" | grep -qx pocket-diary-dev; then
  docker restart pocket-diary-dev >/dev/null
  echo "pocket-diary-dev restarted on the new backend build."
fi
