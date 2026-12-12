#!/bin/sh
# Manual refresh of the running container (local or on the VPS).
# Usage: ./scripts/refresh.sh [http://localhost:3000]
set -eu
BASE="${1:-http://localhost:3000}"
echo "POST $BASE/api/refresh"
curl -s -X POST "$BASE/api/refresh" | head -c 600
echo
