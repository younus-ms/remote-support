#!/usr/bin/env sh
cd "$(dirname "$0")/.." || exit 1
exec node server/server.js --port 4100 --host 0.0.0.0
