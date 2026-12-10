#!/usr/bin/env bash
# 만든 결과(패치)를 최신 data/chat.json 에 덧붙여서 올림
#   그 사이 사이트에서 메시지를 또 보냈어도 겹치지 않게: 최신본을 받고 결과만 덧붙임 (5번까지 다시 시도)
#   bash .github/scripts/save.sh <patch.json>
p="$1"
[ -f "$p" ] || { echo '저장할 것 없음'; exit 0; }
git config user.name 'ai-bot'
git config user.email '41898282+github-actions[bot]@users.noreply.github.com'
for i in 1 2 3 4 5; do
  git fetch -q origin "$GITHUB_REF_NAME"
  git reset -q --hard FETCH_HEAD
  python .github/scripts/ai.py apply "$p"
  git add data
  git diff --cached --quiet && { echo '바뀐 것 없음'; exit 0; }
  git commit -q -m "AI: $MODE"
  git push -q origin "HEAD:$GITHUB_REF_NAME" && exit 0
  sleep $((i * 3))
done
exit 1
