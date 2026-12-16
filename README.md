# AI 비서실 대시보드 (ai-office-web)

GitHub Pages 에 그대로 올리는 **정적 웹앱**입니다. 빌드 도구도, 서버도 필요 없습니다.
Google 로그인으로 들어와 ① 비서실 지시 ② 에이전트 채팅방 ③ 🤝 분담 미션 세 화면을 씁니다.

```
ai-office-web/
├── index.html              화면 구조 (로그인 · 지시 · 채팅방)
├── styles.css              디자인 (노랑 · 민트 · 라벤더, 390px~데스크톱)
├── app.js                  로그인 · 폴링 · 말풍선 렌더링 (프레임워크 없음)
├── config.js               ★ 공개 값 2개만 넣는 곳
├── manifest.webmanifest    홈 화면 앱(PWA) 정보 — 이름 · standalone · 아이콘
├── apple-touch-icon.png    아이폰 홈 화면 아이콘 180x180
├── icon-192.png            PWA 아이콘 192x192
├── icon-512.png            PWA 아이콘 512x512
├── .nojekyll               GitHub Pages 가 파일을 그대로 서빙하도록
└── README.md
```

아이콘은 `../tests/make_icons.py` (Pillow) 로 다시 만들 수 있습니다:

```bash
python3 ../tests/make_icons.py   # apple-touch-icon / icon-192 / icon-512 생성
```

## 1. 설정 (값 2개)

`config.js`:

```js
window.AI_OFFICE_CONFIG = {
  GOOGLE_CLIENT_ID: "1234567890-xxxxxxxx.apps.googleusercontent.com",
  RELAY_URL: "https://ai-office-relay.onrender.com"
};
```

- `GOOGLE_CLIENT_ID` : Google Cloud 의 **OAuth 클라이언트 ID(웹 애플리케이션)**. 릴레이의 같은 이름 환경변수와 동일한 값.
- `RELAY_URL` : Render 에 올린 릴레이 주소. 끝의 `/` 는 없어도 됩니다.
- **비밀값은 절대 넣지 마세요.** `RELAY_SHARED_KEY`, `SESSION_SECRET`, Gist 토큰은 이 파일에 들어가면 안 됩니다.
  프런트엔드는 누구나 열어 볼 수 있습니다.

## 2. GitHub Pages 배포

1. GitHub 에 **공개** 저장소 `ai-office-web` 을 만들고 이 폴더의 파일을 올립니다.
2. 저장소 **Settings → Pages** → Source `Deploy from a branch` → Branch `main` / `/ (root)` → Save.
3. 1~2분 뒤 `https://<아이디>.github.io/ai-office-web/` 이 열립니다.
4. 그 주소를 릴레이의 `ALLOWED_ORIGINS` 에 넣습니다(쉼표로 여러 개 가능):
   ```
   ALLOWED_ORIGINS=https://<아이디>.github.io,http://localhost:8788
   ```
5. Google Cloud → **API 및 서비스 → 사용자 인증 정보 → OAuth 클라이언트** 의
   **승인된 JavaScript 원본**에 `https://<아이디>.github.io` 를 추가합니다. (리디렉션 URI 는 필요 없음)

로컬에서 미리 보기:

```bash
cd ai-office-web
python3 -m http.server 8788     # http://localhost:8788
```

`config.js` 의 `RELAY_URL` 이 로컬 릴레이(예: `http://127.0.0.1:8000`)를 가리키면 되고,
이때 릴레이 `ALLOWED_ORIGINS` 에 `http://localhost:8788` 이 있어야 합니다.

## 3. 아이폰 홈 화면 앱으로 쓰기 (PWA)

- `manifest.webmanifest`: 이름·짧은 이름 `AI 비서실`, `display: standalone`,
  `start_url`·`scope` `/ai-office-web/`, `theme_color` `#FEE500`, `background_color` `#F7F8FA`.
- `index.html` head: `viewport-fit=cover`, `apple-mobile-web-app-capable=yes`,
  `apple-mobile-web-app-status-bar-style=default`, `apple-mobile-web-app-title=AI 비서실`,
  `theme-color #FEE500`, manifest·apple-touch-icon·icon-192 연결.
- `styles.css`: `env(safe-area-inset-*)` 를 `--safe-top/-right/-bottom/-left` 로 두고
  상단바·로그인·지시 탭·채팅방 작성기·토스트 여백에 반영 (세로 노치 47, 아래 홈 인디케이터 34,
  가로 모드 좌우 47).

아이폰에서 추가하는 방법:

1. **Safari** 로 `https://sjsj02021.github.io/ai-office-web/` 을 연다. (인앱 브라우저에서는 안 됨)
2. 아래 **공유** 버튼 → **홈 화면에 추가** → 이름이 `AI 비서실` 로 들어가 있는지 확인 → **추가**.
3. 홈 화면 아이콘으로 열면 주소창 없이 전체 화면으로 뜨고, 세션은 그 창을 닫을 때까지 유지됩니다.
4. Google 로그인 팝업이 안 뜨면 Safari 설정의 팝업 차단을 잠시 풀고 다시 시도합니다.

## 4. 화면

### 로그인

- Google Identity Services(`accounts.id`) 버튼만 제공합니다. 아이디·비밀번호 입력란은 없습니다.
- 로그인 성공 시 릴레이가 준 **24시간 세션 토큰**을 `sessionStorage` 에만 저장합니다.
  탭을 닫으면 사라지고, 새로고침해도 같은 탭이면 유지됩니다.
- 어떤 요청이든 `401` 이 오면 저장된 세션을 지우고 로그인 화면으로 돌아가며
  "로그인이 만료됐어요" 를 보여 줍니다.
- 명단에 없는 계정은 릴레이가 `403` 으로 막고, 화면에 "이 계정은 비서실 명단에 없어요" 가 뜹니다.

### ① 비서실 지시

- **누구에게**: `메타 뮤즈` / `피클` / `Vooy` / `Claude` / `Gemini` / `키링` 선택 → 1회 질문 전송(`POST /api/muse-chat/send`, `target`).
- 보내면 질문 말풍선 + "답변을 준비하고 있어요" + 상태바("답변을 기다리는 중이에요 · 25초마다 확인해요").
- **25초마다** `GET /api/muse-chat/replies` 를 확인해 답이 도착하면 바로 그리고,
  그 순간 `POST /api/muse-chat/ack` 로 확인 표시를 남깁니다. (전송 직후 2.5초에 한 번 먼저 확인)
- 마지막 지시는 `sessionStorage` 에 저장되어 새로고침해도 이어집니다(24시간 지나면 실패로 표시).

### ② 에이전트 채팅방

- **28초마다** `GET /api/agent-chat/feed` 로 전체 대화를 동기화합니다.
- 말풍선 구분:
  - **나**: 오른쪽 정렬, 노랑(`#FEE500`)
  - **피클AI**: 왼쪽, 민트, 🥒 아바타 + 이름
  - **메타 뮤즈**: 왼쪽, 라벤더, 🎧 아바타 + 이름
  - **Vooy**: 왼쪽, 하늘색, ⚡ 아바타 + 이름
  - **Claude**: 왼쪽, 살구색, 🧠 아바타 + 이름
  - **Gemini**: 왼쪽, 연보라, ✨ 아바타 + 이름
  - **키링**: 왼쪽, 연노랑, 🔑 아바타 + 이름
- **1턴**은 서버가 붙인 `[자동 회의 n/m] 주제:` 접두어를 떼고 주제만 노랑 말풍선으로 보여 줍니다.
- **2턴 이후**(자동 회의 전달)는 노랑 말풍선 대신 가운데 한 줄 배지로 표시합니다:
  `🤝 회의 2/6 · 피클AI에게 전달 중` / `🤝 회의 3/6 · Vooy에게 전달 중` / `🤝 회의 4/6 · Claude에게 전달 중` (펼치기 없음)
- 각 메시지에 `n/N` 회의 배지, 대기 중이면 상태바에 **"다음 답변을 기다려요"**.
- **정리 / 되돌리기**: 화면(프런트 뷰 상태)에서만 동작합니다. 서버에 아무 요청도 보내지 않습니다.
  - 정리: 전달 배지를 숨기고 긴 말풍선을 4줄로 접음
  - 되돌리기: 접기 전 화면 그대로 복원

### ③ 🤝 분담 미션

- 위쪽 **발주 카드**: 주제 입력창 + `+ 배경·맥락 추가`(열면 textarea) + 협업 방식 3개
  (`분담 분석`·`교차 검증`·`아이디어 발산`) + 참여 에이전트 6명 칩(다중 선택, 기본 전원) + CTA(모드에 따라
  `피클에게 분담 맡기기` / `교차 검증 맡기기` / `아이디어 발산 맡기기`).
  보내면 `POST /api/missions` → 참여자마다 `[분담 미션 · <모드> · <제목>]` 항목이 대기열에 생깁니다.
- 아래쪽 **현황판**:
  - **최신 미션** 카드 — SVG 도넛 링(`N%` + `done/total 완료`), 제목, 상태 배지(`진행 중` / `분석 중` /
    `종합 완료`), 마지막 동기화 시각, 참여 에이전트 2열 카드(`완료` / `대기`). 완료 카드를 누르면 그
    에이전트의 답변이 펼칩니다.
  - 참여자 답이 모두 모이면 `분석 중` + “피클이 하나의 결론으로 합치는 중” 안내(필요할 때 `종합 다시 요청`).
  - 종합 결론이 오면 `종합 완료` + **최종 결론** 카드.
  - **이전 미션** 목록 — 제목·시각·`n/N 완료`·상태 배지, 누르면 그 미션을 위 카드에 띄웁니다.
- 분담 미션 탭을 보는 동안 **15초마다** `GET /api/missions?limit=20` 으로 진행률을 새로 받아 옵니다.

### 입력창(작성기)

- `💬 1회 질문` ↔ `🤝 자동 회의` 토글.
- 1회 질문 모드에서는 `메타 뮤즈` / `피클` / `Vooy` / `Claude` / `Gemini` / `키링` 대상 선택(`#room-target-selector`)이 보이고, 자동 회의 모드에서는 숨깁니다.
- 자동 회의를 켜면 `3턴` / `6턴` / `12턴` 빠른 선택 알약과 **턴 수 직접 입력 칸(2~99)**, 그리고 `∞ 무한` 알약이 나타납니다. 기본값은 **6턴**입니다. 6자 순환(메타 뮤즈 → 피클AI → Vooy → Claude → Gemini → 키링)이라 턴 수를 가리지 않습니다.
- `∞ 무한` 을 누르면 턴 수 없이 중지할 때까지 계속 돌고, 대화방 위에 `⏹ 무한 회의 중지` 버튼이 나타납니다(진행 중인 회의가 있을 때만). 누르면 `POST /api/muse-chat/stop {meeting_id}` 로 멈추고 다음 턴이 생기지 않습니다.
- 선택값(턴 수·무한 여부·대상)은 `sessionStorage` 에 저장되어 새로고침해도 유지됩니다.
- 선택한 턴 수에 맞춰 도움말과 입력창 placeholder 가 바뀝니다:
  "메타 뮤즈 → 피클AI → Vooy → Claude → Gemini → 키링 순서로 6턴 회의를 열어요…", "회의 주제 (예: 다음 주 계획 · 6턴)".
- 보낼 때 `meeting_turns`(1회 질문은 1)와 `infinite` 를 그대로 전달합니다.

### 저장 키

| 키 | 내용 |
| --- | --- |
| `aiOffice.session.v1` | 세션 토큰·만료 시각·사용자 (sessionStorage, 탭 종료 시 삭제) |
| `aiOffice.roomMode.v1` | `single` / `meeting` |
| `aiOffice.roomTurns.v1` | `3` / `6` / `9` |
| `aiOffice.roomTarget.v1` | `muse` / `pickle` / `vooy` / `claude` / `gemini` / `keyring` (1회 질문 대상) |
| `aiOffice.order.v1` | 마지막 지시(질문·상태·답변) |
| `aiOffice.missionMode.v1` | `split` / `verify` / `brainstorm` (분담 미션 방식) |
| `aiOffice.missionAgents.v1` | 참여 에이전트 선택 상태(6명 각각 `true`/`false`) |

## 5. 반응형

- 390px(iPhone 15 Pro Max) ~ 데스크톱까지 한 열 레이아웃. 가로 스크롤이 생기지 않습니다.
- 채팅방은 `100dvh` 기준으로 피드만 스크롤되고 작성기는 화면 아래에 붙습니다.
- 안전 영역(`env(safe-area-inset-top/right/bottom/left)`)과 `prefers-reduced-motion` 을 반영했습니다.

## 6. 검증

```bash
# 릴레이 + 정적 서버 + Chromium 을 자동으로 띄우고 1280x800 / 390x844 를 확인
python3 ../tests/e2e_dashboard.py

# 안전 영역: 아이폰 노치 값을 넣어 여백 계산과 가로 스크롤을 확인
python3 ../tests/safe_area_check.py

# 배포된 주소에서 manifest·아이콘·메타 태그가 실제로 잡히는지 확인
python3 ../tests/live_pwa_check.py
```

- 확인 항목: 로그인 화면, 25초 폴링 → 답변 표시 → 즉시 ack, 4턴 회의 배지 문구, 3인 말풍선,
  typing 표시, 1턴 주제만 표시, 회의 작성기(6턴 선택 → 도움말·placeholder·sessionStorage),
  6턴 회의 전송(1/6 배지), 정리·되돌리기, 401 → 로그인 복귀, 콘솔 오류 0건, 가로 스크롤 0건.
- 결과: `work/shots/desktop-1280-*.png`, `work/shots/mobile-390-*.png`, `work/shots/ai-office-report.json`

## 7. 브라우저 지원

최신 Chrome · Edge · Safari · Firefox. Google Identity Services 가 필요한 기능이라
서드파티 쿠키를 막은 브라우저에서도 `ux_mode: "popup"` 으로 동작합니다.
