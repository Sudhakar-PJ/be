#!/usr/bin/env bash
# Usage: scripts/test-slot.sh <a|b|c|d> [vitest args...]   (run from backend/)
# Runs the backend tests against slot <x>: its own test database (saas_test_<x> on the
# postgres-test container, :5433) and its own Redis index, so agents working in parallel never
# truncate or flush each other's data. Credentials come from .env.test and are never printed.
# One-time setup per slot (the container keeps data in tmpfs: redo after it restarts):
#   docker exec saas-postgres-test psql -U saas_owner -d saas_test -c "CREATE DATABASE saas_test_<x> OWNER saas_owner"
#   MIGRATION_DATABASE_URL=postgresql://saas_owner:saas_owner_local@localhost:5433/saas_test_<x> \
#     npx node-pg-migrate -m migrations --database-url-var MIGRATION_DATABASE_URL --ignore-pattern ".*\.down\..*" up
set -euo pipefail
x="${1:?slot a, b, c or d}"; shift
case "$x" in a) r=2;; b) r=3;; c) r=4;; d) r=5;; *) echo "slot must be a, b, c or d" >&2; exit 2;; esac
cd "$(dirname "$0")/.."
mig=$(grep -E '^MIGRATION_DATABASE_URL=' .env.test | cut -d= -f2- | sed -E "s#/saas_test\$#/saas_test_$x#")
db=$(grep -E '^DATABASE_URL=' .env.test | cut -d= -f2- | sed -E "s#/saas_test\$#/saas_test_$x#")
export MIGRATION_DATABASE_URL="$mig" DATABASE_URL="$db" REDIS_URL="redis://localhost:6379/$r"
exec npx vitest run "$@"
