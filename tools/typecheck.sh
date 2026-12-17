#!/usr/bin/env bash
# Front-end type check for web/*.js (no emit).
set -euo pipefail
cd "$(dirname "$0")/.."
exec npx tsc -p jsconfig.json
