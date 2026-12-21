#!/usr/bin/env bash
# 便捷入口：等价于 ./scripts/pipeline.sh "$@"
set -euo pipefail
exec "$(cd "$(dirname "$0")" && pwd)/scripts/pipeline.sh" "$@"
