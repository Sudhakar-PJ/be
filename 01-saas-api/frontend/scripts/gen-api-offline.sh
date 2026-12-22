#!/usr/bin/env bash
# Regenerates src/lib/api/schema.d.ts from the backend's OpenAPI builder, with no API running
# (`npm run gen:api` needs one). Generated file: never hand-edit it.
set -euo pipefail
frontend="$(cd "$(dirname "$0")/.." && pwd)"
out="$(mktemp)"
trap 'rm -f "$out"' EXIT
cd "$frontend/../backend"
npx tsx -e "import('./src/docs/openapi.ts').then((m) => { process.stdout.write(JSON.stringify(m.buildOpenApiDocument())); process.exit(0); })" > "$out"
cd "$frontend"
npx openapi-typescript "$out" -o src/lib/api/schema.d.ts
npx prettier --write src/lib/api/schema.d.ts
