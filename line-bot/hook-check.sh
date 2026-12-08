#!/bin/bash
# Claude Code PostToolUse hook：改完檔案後自動檢查，失敗時 exit 2 讓 Claude 看到錯誤並修正
f=$(python3 -I -c 'import sys,json; print(json.load(sys.stdin).get("tool_input",{}).get("file_path",""))' 2>/dev/null)
dir=/Users/sfsf7/Desktop/fmc

case "$f" in
  "$dir/line-bot/worker.js"|"$dir/line-bot/worker.test.mjs"|"$dir/line-bot/health-check.js")
    cd "$dir/line-bot" || exit 0
    if ! out=$(node --check "${f}" 2>&1); then echo "語法錯誤：$out" >&2; exit 2; fi
    if ! out=$(node --test worker.test.mjs 2>&1); then echo "worker 測試失敗：$out" | tail -40 >&2; exit 2; fi
    ;;
  "$dir/gym_admin.html"|"$dir/booking.html")
    tmp=$(mktemp -d)
    python3 -I - "$f" "$tmp" <<'EOF'
import re,sys
html=open(sys.argv[1],encoding='utf-8').read()
blocks=re.findall(r'<script(?![^>]*\bsrc=)[^>]*>(.*?)</script>',html,re.S)
for i,b in enumerate(blocks): open(f"{sys.argv[2]}/b{i}.js",'w',encoding='utf-8').write(b)
EOF
    for js in "$tmp"/*.js; do
      [ -e "$js" ] || continue
      if ! out=$(node --check "$js" 2>&1); then echo "$(basename "$f") 內嵌 JS 語法錯誤：$out" | head -20 >&2; rm -rf "$tmp"; exit 2; fi
    done
    rm -rf "$tmp"
    ;;
esac
exit 0
