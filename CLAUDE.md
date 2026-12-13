# GitFolio 앱 — 작업 안내 (Claude Code)

GitFolio CLI(`gitfolio`, 별도 저장소 GitFolio-CLI)를 감싼 트레이 앱. Tauri 2(`src-tauri/`, Rust)와 빌드 없이 그대로 싣는 웹 페이지(`src/`, JS).

## 확인

- `npm run check`: 페이지 스크립트 타입 검사. Claude 에서는 `src/*.js`·`globals.d.ts`·`tsconfig*.json`·`package.json` 이 바뀐 턴 끝에 Stop hook(`.claude/hooks/lint-stop.sh`)이 돌려 오류를 되돌린다
- `cargo test`(`src-tauri/`). CI(`.github/workflows/build.yml`)가 세 OS 에서 빌드·설치·실행·스크린샷까지 한다

## UX 원칙

- 사용자가 고르는 단계를 늘리지 않는다. 기본값으로 자동 진행하고 바꿀 곳은 해당 화면에 둔다. 명시적 동의는 법·개인정보가 요구하는 곳(데이터 정책, 약관, 수집할 저장소)에만 둔다. 설정 끝에는 적용된 기본값과 나중에 바꿀 수 있다는 안내를 보인다
- 이 원칙으로 설정 단계를 줄이더라도 다른 곳의 자동화는 줄이지 않는다. 예: 새로 찾은 git 작성자 이메일 자동 추가, 폴더를 추가하면 하위 git 저장소 자동 탐색
