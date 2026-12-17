#!/usr/bin/env bash
# 对比 SDK 构建与快速构建产出的 apk 是否等价。
# 用法：bash scripts/verify-apk-parity.sh <sdk-dir> <fast-dir>
# 两个目录里各含 wb2api-*.apk 与 luci-app-wb2api-*.apk。
set -euo pipefail

SDK_DIR="${1:?usage: verify-apk-parity.sh <sdk-dir> <fast-dir>}"
FAST_DIR="${2:?usage: verify-apk-parity.sh <sdk-dir> <fast-dir>}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"

echo "=== apk 文件清单对比（文件名+大小）==="
for d in "$SDK_DIR" "$FAST_DIR"; do
  echo "--- $d ---"
  ls -lh "$d"/*.apk | awk '{print $5, $9}'
done

echo
echo "=== 用 apk adbdump 对比元数据与文件树（alpine edge / apk-tools v3）==="
docker run --rm -v "$ROOT:/work" -w /work alpine:edge sh -c '
  set -e
  apk add --no-cache python3 >/dev/null
  SDK="$1"; FAST="$2"
  for pkg in wb2api luci-app-wb2api; do
    echo "########## $pkg ##########"
    sdk_apk=$(find "$SDK" -name "$pkg-*.apk" | head -1)
    fast_apk=$(find "$FAST" -name "$pkg-*.apk" | head -1)
    echo "SDK : $sdk_apk"
    echo "FAST: $fast_apk"
    # adbdump 输出 JSON：含 info（name/version/arch/depends/provides）与 paths（文件树）
    apk adbdump --format json "$sdk_apk" > /tmp/sdk.json
    apk adbdump --format json "$fast_apk" > /tmp/fast.json
    echo "--- SDK info ---"
    python3 -c "import json;d=json.load(open(\"/tmp/sdk.json\"));print(json.dumps(d.get(\"info\",{}),indent=1,ensure_ascii=False))" 2>/dev/null || head -c 1500 /tmp/sdk.json
    echo "--- FAST info ---"
    python3 -c "import json;d=json.load(open(\"/tmp/fast.json\"));print(json.dumps(d.get(\"info\",{}),indent=1,ensure_ascii=False))" 2>/dev/null || head -c 1500 /tmp/fast.json
    echo "--- paths diff (空=一致) ---"
    python3 - <<PY
import json
def flatten(node, prefix=""):
    out = set()
    if isinstance(node, list):
        for x in node: out |= flatten(x, prefix)
        return out
    if not isinstance(node, dict): return out
    name = node.get("name", "")
    full = (prefix.rstrip("/") + "/" + name) if name else prefix
    if name and ("acl" in node or "size" in node or "hash" in node):
        out.add(full)
    for key in ("children", "files", "paths", "entries"):
        if key in node: out |= flatten(node[key], full)
    return out

def load(p):
    try:
        d = json.load(open(p))
        return flatten(d.get("paths", []), "")
    except Exception as e:
        print("parse err", e); return set()

a = load("/tmp/sdk.json"); b = load("/tmp/fast.json")
print("SDK files:", len(a), "FAST files:", len(b))
only_sdk = sorted(a - b); only_fast = sorted(b - a)
print("only in SDK:", only_sdk)
print("only in FAST:", only_fast)
print("PARITY:", "OK" if not only_sdk and not only_fast and a == b else "DIFF")
PY
  done
' sh "$SDK_DIR" "$FAST_DIR"
