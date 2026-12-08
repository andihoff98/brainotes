#!/bin/sh
# the sync tests against a real pocketbase: a throwaway container, the tests, gone again
set -e
cd "$(dirname "$0")/.."

COMPOSE="docker compose -f compose.test.yaml"
$COMPOSE up --build --detach --wait
trap '$COMPOSE down --volumes' EXIT

PB_TEST_URL=http://127.0.0.1:8091 pnpm exec vitest run src/lib/sync/server.test.ts "$@"
