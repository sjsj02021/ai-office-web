# ai-office-web

AI 비서실 대시보드. 빌드 단계 없는 순수 HTML/CSS/JS 정적 사이트입니다.
GitHub Pages에 **Public** 저장소로 올려도 안전합니다 — 비밀값이 없습니다.
`config.js`에는 공개값(릴레이 URL, Google OAuth 클라이언트 ID)만 들어갑니다.

## 구성

- `index.html` — 로그인 화면 + 두 탭(비서실 지시 / 에이전트 채팅방)
- `styles.css` — 말풍선 스타일 (나: 노랑 `#FEE500` 오른쪽, 피클AI: 민트 왼쪽,
  메타 뮤즈: 연보라 왼쪽), 390px 너비까지 반응형
- `app.js` — Google 로그인 게이트, 25초 답변 폴링(표시 시 ack),
  28초 피드 동기화, 💬 1회 질문 / 🤝 자동 회의(4·6·8턴) 토글
- `config.js` — 공개 설정만

세션 토큰은 `sessionStorage`에만 보관되고, 401 응답 시 로그인 화면으로
돌아갑니다.

## 배포 (GitHub Pages)

1. 이 폴더를 **Public** GitHub 저장소 `ai-office-web`에 푸시합니다.
2. 저장소 Settings → Pages → Source: `main` 브랜치, `/ (root)` 선택.
3. 대시보드 주소는 `https://YOUR_GITHUB_USERNAME.github.io/ai-office-web/`
   형태가 됩니다.
4. `config.js`의 `RELAY_URL`에 Render 릴레이 주소를,
   `GOOGLE_CLIENT_ID`에 Google OAuth 웹 클라이언트 ID를 넣고 다시 푸시합니다.
5. Google Cloud Console의 OAuth 클라이언트에 위 대시보드 주소를
   **승인된 JavaScript 원본**으로 등록합니다 (경로 없이
   `https://YOUR_GITHUB_USERNAME.github.io`).
6. 릴레이(Render) 환경변수 `ALLOWED_ORIGINS`에도 같은 원본을 넣습니다.

## 로컬 미리보기

```sh
python3 -m http.server 8000
# http://localhost:8000 접속 (Google 로그인까지 테스트하려면
# OAuth 클라이언트에 http://localhost:8000 원본도 등록해야 합니다)
```
