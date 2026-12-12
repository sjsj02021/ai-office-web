"use strict";

// AI Office dashboard. No secrets here: the session token lives only in
// sessionStorage (cleared when the tab closes) and config.js holds only
// public values (relay URL + Google client ID).

const CONFIG = window.AI_OFFICE_CONFIG || {};
const RELAY_URL = (CONFIG.RELAY_URL || "").replace(/\/$/, "");
const GOOGLE_CLIENT_ID = CONFIG.GOOGLE_CLIENT_ID || "";

const TOKEN_KEY = "aiOffice.sessionToken";
const MODE_KEY = "aiOffice.mode";
const TURNS_KEY = "aiOffice.meetingTurns";

const REPLIES_POLL_MS = 25_000; // 비서실 지시: 답변 폴링
const FEED_POLL_MS = 28_000;    // 에이전트 채팅방: 피드 동기화

const AGENTS = {
  pickle: { name: "피클AI", avatar: "🥒", bubbleClass: "pickle" },
  muse: { name: "메타 뮤즈", avatar: "🧠", bubbleClass: "muse" },
};

let officeTarget = "muse"; // "muse" | "pickle"
let roomMode = sessionStorage.getItem(MODE_KEY) === "meeting" ? "meeting" : "question";
let meetingTurns = [4, 6, 8].includes(Number(sessionStorage.getItem(TURNS_KEY)))
  ? Number(sessionStorage.getItem(TURNS_KEY))
  : 4;

let repliesTimer = null;
let feedTimer = null;
const officeSent = new Map();      // id -> item (내가 보낸 질문, 답변 대기 표시용)
const officeShownReplies = new Set(); // 이미 화면에 표시(ack)한 답변 id

const $ = (id) => document.getElementById(id);

function escapeHtml(text) {
  return String(text ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function agentForSource(source) {
  return source === "pickle" ? AGENTS.pickle : AGENTS.muse;
}

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------

function sessionToken() {
  return sessionStorage.getItem(TOKEN_KEY);
}

async function api(path, options = {}) {
  const headers = { "Content-Type": "application/json", ...(options.headers || {}) };
  const token = sessionToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${RELAY_URL}${path}`, { ...options, headers });
  if (res.status === 401) {
    // 세션 만료/무효: 로그인 화면으로 복귀
    logout("세션이 만료됐어요. 다시 로그인해 주세요.");
    throw new Error("unauthorized");
  }
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`HTTP ${res.status} ${detail}`);
  }
  return res.json();
}

// ---------------------------------------------------------------------------
// 로그인 (Google Identity Services)
// ---------------------------------------------------------------------------

function configLooksReady() {
  return (
    RELAY_URL &&
    !RELAY_URL.includes("YOUR-RELAY") &&
    GOOGLE_CLIENT_ID &&
    !GOOGLE_CLIENT_ID.startsWith("YOUR_")
  );
}

async function handleCredentialResponse(response) {
  const message = $("login-message");
  message.textContent = "로그인 확인 중…";
  try {
    const res = await fetch(`${RELAY_URL}/api/auth/google`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id_token: response.credential }),
    });
    if (!res.ok) {
      message.textContent =
        res.status === 403
          ? "허용되지 않은 계정이에요."
          : "로그인에 실패했어요. 잠시 후 다시 시도해 주세요.";
      return;
    }
    const data = await res.json();
    sessionStorage.setItem(TOKEN_KEY, data.token); // sessionStorage에만 보관
    message.textContent = "";
    showApp();
  } catch {
    message.textContent = "서버에 연결하지 못했어요. (무료 서버가 깨어나는 중일 수 있어요)";
  }
}

function initGoogleSignIn() {
  if (!configLooksReady()) {
    $("login-message").textContent =
      "config.js에 RELAY_URL과 GOOGLE_CLIENT_ID를 먼저 넣어주세요.";
    return;
  }
  if (!window.google?.accounts?.id) {
    setTimeout(initGoogleSignIn, 300); // GIS 스크립트 로딩 대기
    return;
  }
  google.accounts.id.initialize({
    client_id: GOOGLE_CLIENT_ID,
    callback: handleCredentialResponse,
  });
  google.accounts.id.renderButton($("google-signin-button"), {
    theme: "outline",
    size: "large",
    text: "signin_with",
    locale: "ko",
  });
}

function logout(message = "") {
  sessionStorage.removeItem(TOKEN_KEY);
  stopPolling();
  $("app-screen").hidden = true;
  $("login-screen").hidden = false;
  if (message) $("login-message").textContent = message;
  initGoogleSignIn();
}

function showApp() {
  $("login-screen").hidden = true;
  $("app-screen").hidden = false;
  applyRoomMode();
  refreshReplies();
  refreshFeed();
  startPolling();
}

// ---------------------------------------------------------------------------
// 탭
// ---------------------------------------------------------------------------

function switchTab(which) {
  const office = which === "office";
  $("tab-office").classList.toggle("active", office);
  $("tab-room").classList.toggle("active", !office);
  $("panel-office").hidden = !office;
  $("panel-room").hidden = office;
  if (office) refreshReplies();
  else refreshFeed();
}

// ---------------------------------------------------------------------------
// 말풍선 렌더링
// ---------------------------------------------------------------------------

function userBubble(text, badge = "") {
  return `
    <div class="bubble-row me">
      <div class="avatar">🙂</div>
      <div class="bubble-wrap">
        <span class="name-tag">나</span>
        <div class="bubble user">${badge}${escapeHtml(text)}</div>
      </div>
    </div>`;
}

function agentBubble(agent, text, badge = "") {
  return `
    <div class="bubble-row">
      <div class="avatar">${agent.avatar}</div>
      <div class="bubble-wrap">
        <span class="name-tag">${agent.name}</span>
        <div class="bubble ${agent.bubbleClass}">${badge}${escapeHtml(text)}</div>
      </div>
    </div>`;
}

function turnBadge(item) {
  if (!item.meeting_id || item.meeting_turns < 2) return "";
  return `<span class="turn-badge">${item.turn_index}/${item.meeting_turns}</span><br>`;
}

function scrollToBottom(el) {
  el.scrollTop = el.scrollHeight;
}

// ---------------------------------------------------------------------------
// 비서실 지시 (25초 폴링, 답변 표시 시 ack)
// ---------------------------------------------------------------------------

async function refreshReplies() {
  if (!sessionToken()) return;
  try {
    const data = await api("/api/muse-chat/replies");
    renderOffice(data.items || []);
  } catch {
    /* 401은 api()가 처리, 그 외 오류는 다음 폴링에서 재시도 */
  }
}

function renderOffice(replies) {
  const box = $("office-messages");
  const replyById = new Map(replies.map((i) => [i.id, i]));
  const rows = [];

  for (const sent of officeSent.values()) {
    rows.push(userBubble(sent.message));
    const reply = replyById.get(sent.id);
    if (reply) {
      rows.push(agentBubble(agentForSource(reply.source), reply.reply));
      replyById.delete(sent.id);
    } else {
      rows.push(
        `<p class="status-line">${agentForSource(sent.source).name}의 답변을 기다려요…</p>`
      );
    }
  }
  // 이 탭에서 보내지 않았지만 도착한 답변(다른 기기 등)도 보여준다.
  for (const reply of replyById.values()) {
    rows.push(userBubble(stripMeetingHeader(reply.message)));
    rows.push(agentBubble(agentForSource(reply.source), reply.reply, turnBadge(reply)));
  }

  box.innerHTML = rows.length
    ? rows.join("")
    : `<p class="empty-note">아직 지시가 없어요. 아래에 궁금한 걸 적어보세요.</p>`;
  scrollToBottom(box);

  // 화면에 표시한 답변은 ack 해서 다시 폴링되지 않게 한다.
  if (!$("panel-office").hidden) {
    for (const reply of replies) {
      if (!officeShownReplies.has(reply.id)) {
        officeShownReplies.add(reply.id);
        api("/api/muse-chat/ack", {
          method: "POST",
          body: JSON.stringify({ id: reply.id }),
        }).catch(() => officeShownReplies.delete(reply.id));
      }
    }
  }
}

async function sendOffice(event) {
  event.preventDefault();
  const input = $("office-input");
  const message = input.value.trim();
  if (!message) return;
  const source = officeTarget === "pickle" ? "pickle" : "web";
  input.value = "";
  try {
    const item = await api("/api/muse-chat/send", {
      method: "POST",
      body: JSON.stringify({ message, source, meeting_turns: 1 }),
    });
    officeSent.set(item.id, item);
    $("office-status").textContent = "";
    refreshReplies();
  } catch {
    $("office-status").textContent = "전송에 실패했어요. 다시 시도해 주세요.";
    input.value = message;
  }
}

// ---------------------------------------------------------------------------
// 에이전트 채팅방 (28초 피드 동기화)
// ---------------------------------------------------------------------------

function stripMeetingHeader(message) {
  return String(message ?? "").replace(
    /^\[자동 회의 \d+\/\d+\]\s*(주제:\s*)?/,
    ""
  );
}

async function refreshFeed() {
  if (!sessionToken()) return;
  try {
    const data = await api("/api/agent-chat/feed");
    renderFeed(data.items || []);
  } catch {
    /* 다음 폴링에서 재시도 */
  }
}

function renderFeed(items) {
  const box = $("room-messages");
  const rows = [];
  let waiting = false;

  for (const item of items) {
    const agent = agentForSource(item.source);
    const isMeeting = item.meeting_id && item.meeting_turns >= 2;

    if (isMeeting && item.turn_index >= 2) {
      // 릴레이 전달문은 노란 말풍선 대신 가운데 한 줄 배지로 접는다.
      const label =
        item.status === "pending"
          ? `🤝 회의 ${item.turn_index}/${item.meeting_turns} · ${agent.name}에게 전달 중`
          : `🤝 회의 ${item.turn_index}/${item.meeting_turns} · ${agent.name} 답변`;
      rows.push(`<div class="relay-badge">${escapeHtml(label)}</div>`);
    } else {
      // 1회 질문, 또는 회의 1턴: "[자동 회의 n/m] 주제:" 헤더를 떼고 주제만 표시
      rows.push(userBubble(stripMeetingHeader(item.message), turnBadge(item)));
    }

    if (item.status === "done" && item.reply) {
      rows.push(agentBubble(agent, item.reply, turnBadge(item)));
    } else if (item.status === "pending") {
      waiting = true;
    }
  }

  box.innerHTML = rows.length
    ? rows.join("")
    : `<p class="empty-note">아직 대화가 없어요. 질문이나 회의 주제를 던져보세요.</p>`;
  $("room-status").textContent = waiting ? "다음 답변을 기다려요" : "";
  scrollToBottom(box);
}

function applyRoomMode() {
  document.querySelectorAll(".mode-button").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.mode === roomMode);
  });
  document.querySelectorAll(".turn-pill").forEach((pill) => {
    pill.classList.toggle("active", Number(pill.dataset.turns) === meetingTurns);
  });
  const meeting = roomMode === "meeting";
  $("turn-pills").hidden = !meeting;
  $("room-input").placeholder = meeting
    ? `회의 주제를 적어주세요 (두 AI가 총 ${meetingTurns}번 주고받아요)`
    : "궁금한 걸 적어주세요";
  $("room-guide").textContent = meeting
    ? `🤝 자동 회의: 메타 뮤즈부터 시작해 피클AI와 번갈아 총 ${meetingTurns}턴 논의해요.`
    : "💬 1회 질문: 메타 뮤즈가 한 번 답해요. 피클AI에게 묻려면 비서실 지시 탭을 쓰세요.";
}

async function sendRoom(event) {
  event.preventDefault();
  const input = $("room-input");
  const message = input.value.trim();
  if (!message) return;
  const meeting = roomMode === "meeting";
  input.value = "";
  try {
    await api("/api/muse-chat/send", {
      method: "POST",
      body: JSON.stringify({
        message,
        source: meeting ? "agent-room" : "web",
        meeting_turns: meeting ? meetingTurns : 1,
      }),
    });
    $("room-status").textContent = "다음 답변을 기다려요";
    refreshFeed();
  } catch {
    $("room-status").textContent = "전송에 실패했어요. 다시 시도해 주세요.";
    input.value = message;
  }
}

// ---------------------------------------------------------------------------
// 폴링 / 이벤트 연결
// ---------------------------------------------------------------------------

function startPolling() {
  stopPolling();
  repliesTimer = setInterval(refreshReplies, REPLIES_POLL_MS);
  feedTimer = setInterval(refreshFeed, FEED_POLL_MS);
}

function stopPolling() {
  if (repliesTimer) clearInterval(repliesTimer);
  if (feedTimer) clearInterval(feedTimer);
  repliesTimer = feedTimer = null;
}

document.addEventListener("DOMContentLoaded", () => {
  $("tab-office").addEventListener("click", () => switchTab("office"));
  $("tab-room").addEventListener("click", () => switchTab("room"));
  $("logout-button").addEventListener("click", () => logout());
  $("office-form").addEventListener("submit", sendOffice);
  $("room-form").addEventListener("submit", sendRoom);

  document.querySelectorAll(".target-button").forEach((btn) => {
    btn.addEventListener("click", () => {
      officeTarget = btn.dataset.target;
      document.querySelectorAll(".target-button").forEach((b) =>
        b.classList.toggle("active", b === btn)
      );
    });
  });

  document.querySelectorAll(".mode-button").forEach((btn) => {
    btn.addEventListener("click", () => {
      roomMode = btn.dataset.mode;
      sessionStorage.setItem(MODE_KEY, roomMode);
      applyRoomMode();
    });
  });

  document.querySelectorAll(".turn-pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      meetingTurns = Number(pill.dataset.turns);
      sessionStorage.setItem(TURNS_KEY, String(meetingTurns));
      applyRoomMode();
    });
  });

  if (sessionToken()) showApp();
  else initGoogleSignIn();
});
