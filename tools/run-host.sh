#!/usr/bin/env bash
set -euo pipefail

project_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$project_dir/frontend"
npm ci --no-audit --no-fund
npm run build
cd "$project_dir/backend"
mkdir -p ../build
go build -o ../build/dac-sampler-bridge.exe .
exec ../build/dac-sampler-bridge.exe --frontend-dir ../frontend/dist "$@"
