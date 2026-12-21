#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
if [[ ! -s data/processed/viz_data.json ]]; then ./run.sh all; fi
echo "新版地图 http://127.0.0.1:8767/frontend/"
exec "${PYTHON:-python3}" -m http.server 8767 --bind 127.0.0.1 --directory atlas
