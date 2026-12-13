#!/usr/bin/env bash
# Stop hook: 페이지 스크립트가 바뀐 턴 끝에 npm run check(tsc)를 돌려 타입 오류를 Claude 에게 되돌린다(exit 2).
# Rust(src-tauri)는 CI build.yml 의 cargo test 가 본다.
set -uo pipefail
GLOBS=('src/*.js' '*.d.ts' 'tsconfig*.json' 'package.json')   # 이 파일이 바뀌었을 때만 돈다(tsconfig 의 files 목록)
LINT=(npm run -s check)   # tsc && tsc -p tsconfig.index.json
HIT='error TS'            # 되돌릴 줄: tsc 오류

input=$(cat)
# 되돌린 뒤의 두 번째 Stop 은 통과시킨다 — 고치지 못해도 무한 루프가 되지 않게. jq 없는 기기도 있어 grep 으로 본다.
grep -qE '"stop_hook_active"[[:space:]]*:[[:space:]]*true' <<<"$input" && exit 0
cd "${CLAUDE_PROJECT_DIR:-$(git rev-parse --show-toplevel 2>/dev/null)}" || exit 0   # Codex 에는 CLAUDE_PROJECT_DIR 이 없다
[ -n "$(git status --porcelain -- "${GLOBS[@]}" 2>/dev/null)" ] || exit 0

# 마지막 통과 때와 변경 내용이 같으면 건너뛴다 — 커밋 안 된 변경이 남은 채 질문만 한 턴에 lint 를 다시 돌리지 않게.
sig=$({ git diff HEAD -- "${GLOBS[@]}"; git ls-files -o --exclude-standard -- "${GLOBS[@]}"
        git ls-files -oz --exclude-standard -- "${GLOBS[@]}" | xargs -0 cat; } 2>/dev/null | git hash-object --stdin)
ok=$(git rev-parse --git-path lint-stop.ok)

# 한 폴더에서 한 번에 하나만 — 두 세션(Claude·Codex)의 gradle 이 build/ 를 같이 쓰면 가짜 컴파일 오류가 난다.
lock=$(git rev-parse --git-path lint-stop.lock) got=
for _ in $(seq 60); do
  mkdir "$lock" 2>/dev/null && { got=1; break; }
  [ -n "$(find "$lock" -maxdepth 0 -mmin +4 2>/dev/null)" ] && rmdir "$lock" 2>/dev/null   # 타임아웃으로 죽은 hook 이 남긴 잠금
  sleep 2
done
[ -n "$got" ] || exit 0   # 다른 세션이 아직 lint 중이다. 다음 턴에 다시 본다
trap 'rmdir "$lock" 2>/dev/null' EXIT
[ "$(cat "$ok" 2>/dev/null)" = "$sig" ] && exit 0   # 기다리는 동안 다른 세션이 같은 상태를 이미 통과시켰을 수 있다

out=$("${LINT[@]}" 2>&1) && { echo "$sig" > "$ok"; exit 0; }
errs=$(grep -E "$HIT" <<<"$out" | sed "s|$PWD/||" | head -30)
[ -n "$errs" ] || exit 0   # 위반·컴파일 오류가 아닌 실패(네트워크 등)는 이 hook 의 몫이 아니다
printf 'npm run check 실패 — 고친 뒤 끝낼 것:\n%s\n' "$errs" >&2
exit 2
