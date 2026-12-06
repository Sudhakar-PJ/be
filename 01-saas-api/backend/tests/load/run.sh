#!/usr/bin/env bash
# Runs the k6 load test: a local k6 if installed, otherwise the grafana/k6 Docker image.
# Settings come from environment variables (see tests/load/README.md); extra arguments go to
# `k6 run` (e.g. npm run loadtest -- --out json=../results/raw.json).
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p results

VARS=(BASE_URL PROFILE SCENARIOS VUS_SCALE LATENCY_SCALE THINK_SCALE SPOOF_IPS ALLOW_EMAIL ABUSE EDGE_AUTH
  WEBHOOK_URL SOAK_DURATION SEED_FILE RESULTS_DIR ABUSE_AT)
ENV_ARGS=()
for v in "${VARS[@]}"; do
  if [ -n "${!v:-}" ]; then ENV_ARGS+=(-e "$v=${!v}"); fi
done

if command -v k6 >/dev/null 2>&1; then
  cd k6 && exec k6 run "${ENV_ARGS[@]}" "$@" main.js
fi
# --network host: "localhost" inside the container is this machine (Linux).
exec docker run --rm -i --network host --user "$(id -u):$(id -g)" \
  -v "$PWD:/load" -w /load/k6 grafana/k6:latest run "${ENV_ARGS[@]}" "$@" main.js
