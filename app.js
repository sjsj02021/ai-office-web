/**
 * AI 비서실 대시보드 (정적 프런트엔드)
 * - Google 로그인 → 릴레이에서 받은 24시간 세션 토큰을 sessionStorage 에만 보관
 * - 401 이 오면 저장된 세션을 지우고 로그인 화면으로 돌아간다
 * - 비밀값은 이 파일에도 config.js 에도 없다
 */
(function () {
  "use strict";

  var CONFIG = window.AI_OFFICE_CONFIG || {};
  var RELAY = String(CONFIG.RELAY_URL || "").trim().replace(/\/+$/, "");
  var CLIENT_ID = String(CONFIG.GOOGLE_CLIENT_ID || "").trim();

  var KEY_SESSION = "aiOffice.session.v1";
  var KEY_MODE = "aiOffice.roomMode.v1";
  var KEY_TURNS = "aiOffice.roomTurns.v1";
  var KEY_INFINITE = "aiOffice.roomInfinite.v1";
  var KEY_ROOM_TARGET = "aiOffice.roomTarget.v1";
  var KEY_ORDER = "aiOffice.order.v1";

  var ORDER_POLL_MS = 25000; // 비서실 지시: 25초 폴링
  var ROOM_SYNC_MS = 28000; // 에이전트 채팅방: 28초 동기화
  var FIRST_CHECK_MS = 2500;
  var DEFAULT_TURNS = 6;
  var MIN_TURNS = 2;
  var MAX_TURNS = 99;

  var SPEAKERS = {
    pickle: { key: "pickle", name: "피클AI", emoji: "🥒" },
    muse: { key: "muse", name: "메타 뮤즈", emoji: "🎧" },
    vooy: { key: "vooy", name: "Vooy", emoji: "⚡" },
    claude: { key: "claude", name: "Claude", emoji: "🧠" },
    gemini: { key: "gemini", name: "Gemini", emoji: "✨" },
    keyring: { key: "keyring", name: "키링", emoji: "🔑" }
  };

  // 릴레이 source → 화면 발화자. muse 의 source 는 "web" 이다.
  function speakerFor(source) {
    if (source === "pickle") return SPEAKERS.pickle;
    if (source === "vooy") return SPEAKERS.vooy;
    if (source === "claude") return SPEAKERS.claude;
    if (source === "gemini") return SPEAKERS.gemini;
    if (source === "keyring") return SPEAKERS.keyring;
    return SPEAKERS.muse;
  }

  // 1회 지시 대상 → 릴레이 source
  function sourceForTarget(target) {
    if (target === "pickle") return "pickle";
    if (target === "vooy") return "vooy";
    if (target === "claude") return "claude";
    if (target === "gemini") return "gemini";
    if (target === "keyring") return "keyring";
    return "web";
  }

  function targetBadge(target) {
    if (target === "pickle") return "피클에게";
    if (target === "vooy") return "Vooy에게";
    if (target === "claude") return "Claude에게";
    if (target === "gemini") return "Gemini에게";
    if (target === "keyring") return "키링에게";
    return "뮤즈에게";
  }

  // 대상별 안내 문구·입력 예시
  var TARGET_COPY = {
    muse: {
      hint: "뮤즈가 기획과 아이디어를 맡아요.",
      placeholder: "예: 다음 주 화요일 저녁 일정 비워 줘"
    },
    pickle: {
      hint: "피클이 실행과 생활 기록을 맡아요.",
      placeholder: "예: 성경 필사 다음 두 절 적어 줘"
    },
    vooy: {
      hint: "Vooy가 생활·예약 실무를 맡아요.",
      placeholder: "예: 다음 주 화요일 병원 예약 잡아 줘"
    },
    claude: {
      hint: "Claude가 긴 글과 코드를 정리해요.",
      placeholder: "예: 이 논문 세 줄로 요약해 줘"
    },
    gemini: {
      hint: "Gemini가 사진·자료를 함께 봐요.",
      placeholder: "예: 이 사진에서 약 이름만 읽어 줘"
    },
    keyring: {
      hint: "키링이 알림과 할 일을 묶어 챙겨요.",
      placeholder: "예: 오늘 남은 할 일 세 개로 정리해 줘"
    }
  };

  var MEETING_PREFIX = /^\s*\[자동 회의\s*(\d+)\s*\/\s*(\d+|∞)\]\s*(?:주제\s*[:：]\s*)?/;

  var els = {};
  var state = {
    session: null,
    tab: "orders",
    target: "muse",
    roomTarget: "muse",
    mode: "single",
    turns: DEFAULT_TURNS,
    infinite: false,
    feed: [],
    feedSignature: "",
    order: null,
    tidy: false,
    roomTimer: null,
    orderTimer: null,
    toastTimer: null,
    lastErrorAt: 0,
    busy: false,
    missionMode: "split",
    missionAgents: {
      muse: true,
      pickle: true,
      vooy: true,
      claude: true,
      gemini: true,
      keyring: true
    },
    missionContextOpen: false,
    missions: [],
    missionView: null,
    missionOpen: null,
    missionSignature: null,
    missionSyncAt: null,
    missionTimer: null
  };

  /* ────────────────────────────── 작은 도우미 ────────────────────────────── */

  function el(id) {
    return document.getElementById(id);
  }

  function create(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function pad(value) {
    return value < 10 ? "0" + value : String(value);
  }

  function clockText(date) {
    var value = date instanceof Date ? date : new Date(date);
    return pad(value.getHours()) + ":" + pad(value.getMinutes()) + ":" + pad(value.getSeconds());
  }

  function timeText(iso) {
    if (!iso) return "";
    var value = new Date(iso);
    if (isNaN(value.getTime())) return "";
    return pad(value.getHours()) + ":" + pad(value.getMinutes());
  }

  function toast(message) {
    els.toast.textContent = message;
    els.toast.hidden = false;
    if (state.toastTimer) window.clearTimeout(state.toastTimer);
    state.toastTimer = window.setTimeout(function () {
      els.toast.hidden = true;
    }, 3200);
  }

  function setConnection(mode) {
    var dot = els.connectionState.querySelector(".dot");
    var label = els.connectionState.querySelector("span:last-child");
    if (!dot || !label) return;
    dot.className = "dot dot--" + (mode === "ok" ? "ok" : mode === "off" ? "off" : "wait");
    if (mode === "ok") label.textContent = "연결됨 · " + clockText(new Date());
    else if (mode === "off") label.textContent = "서버에 연결하지 못했어요";
    else label.textContent = "연결 확인 중…";
  }

  function setStatus(node, message) {
    if (!node) return;
    if (!message) {
      node.hidden = true;
      node.textContent = "";
      return;
    }
    node.hidden = false;
    node.textContent = "";
    var dot = create("span", "dot dot--wait");
    dot.setAttribute("aria-hidden", "true");
    node.appendChild(dot);
    node.appendChild(create("span", "", message));
  }

  function setBusy(button, busy) {
    button.disabled = busy;
    button.dataset.busy = busy ? "1" : "";
  }

  /* ────────────────────────────── 세션 ────────────────────────────── */

  function saveSession(payload) {
    var ttl = Number(payload.expires_in) > 0 ? Number(payload.expires_in) : 86400;
    state.session = {
      token: payload.session_token,
      expiresAt: Date.now() + ttl * 1000,
      user: payload.user || {}
    };
    try {
      sessionStorage.setItem(KEY_SESSION, JSON.stringify(state.session));
    } catch (error) {
      /* 저장 실패해도 메모리 세션으로 계속 */
    }
  }

  function restoreSession() {
    try {
      var raw = sessionStorage.getItem(KEY_SESSION);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (!parsed || !parsed.token || !parsed.expiresAt) return null;
      if (parsed.expiresAt <= Date.now() + 5000) {
        sessionStorage.removeItem(KEY_SESSION);
        return null;
      }
      state.session = parsed;
      return parsed;
    } catch (error) {
      return null;
    }
  }

  function clearSession() {
    state.session = null;
    try {
      sessionStorage.removeItem(KEY_SESSION);
    } catch (error) {
      /* ignore */
    }
  }

  function handleUnauthorized() {
    clearSession();
    try {
      sessionStorage.removeItem(KEY_ORDER);
    } catch (error) {
      /* ignore */
    }
    state.order = null;
    state.feed = [];
    stopTimers();
    showLogin("로그인이 만료됐어요. 다시 들어와 주세요.");
  }

  /* ────────────────────────────── API ────────────────────────────── */

  function ApiError(status, body) {
    this.name = "ApiError";
    this.status = status;
    this.body = body || {};
    this.message = (body && (body.error || body.detail)) || "request_failed";
  }
  ApiError.prototype = Object.create(Error.prototype);

  function api(path, options) {
    var opts = options || {};
    if (!RELAY) return Promise.reject(new ApiError(0, { error: "relay_not_configured" }));

    var headers = { Accept: "application/json" };
    if (opts.body !== undefined) headers["Content-Type"] = "application/json";
    if (state.session && state.session.token) headers.Authorization = "Bearer " + state.session.token;

    return fetch(RELAY + path, {
      method: opts.method || "GET",
      headers: headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      cache: "no-store"
    }).then(
      function (response) {
        if (response.status === 401) {
          handleUnauthorized();
          throw new ApiError(401, { error: "unauthorized" });
        }
        return response
          .json()
          .catch(function () {
            return null;
          })
          .then(function (data) {
            if (!response.ok) throw new ApiError(response.status, data);
            setConnection("ok");
            return data || {};
          });
      },
      function () {
        setConnection("off");
        throw new ApiError(0, { error: "network" });
      }
    );
  }

  function errorMessage(error) {
    if (!error) return "알 수 없는 오류가 났어요.";
    if (error.status === 0) {
      if (error.message === "relay_not_configured") return "config.js 의 RELAY_URL 을 채워 주세요.";
      return "서버에 닿지 않았어요. 잠시 뒤 다시 시도해 주세요.";
    }
    if (error.status === 429) return "잠깐 요청이 많았어요. 1분 뒤에 다시 보내 주세요.";
    if (error.status === 403) return "이 계정으로는 지시할 수 없어요.";
    if (error.status === 422) return "내용을 확인해 주세요 (비어 있거나 너무 길어요).";
    if (error.status >= 500) return "서버가 잠깐 깨어나는 중이에요. 조금 뒤 다시 시도해 주세요.";
    return "요청을 처리하지 못했어요.";
  }

  function reportError(error) {
    var now = Date.now();
    if (now - state.lastErrorAt > 4000) {
      state.lastErrorAt = now;
      toast(errorMessage(error));
    }
  }

  /* ────────────────────────────── 로그인 화면 ────────────────────────────── */

  function showLoginError(message) {
    if (!message) {
      els.loginError.hidden = true;
      els.loginError.textContent = "";
      return;
    }
    els.loginError.textContent = message;
    els.loginError.hidden = false;
  }

  function showLogin(message) {
    els.dashboardEl.hidden = true;
    els.loginScreen.hidden = false;
    if (message) showLoginError(message);
    setupGoogleSignIn();
  }

  function loadScript(src) {
    return new Promise(function (resolve, reject) {
      if (window.google && window.google.accounts && window.google.accounts.id) {
        resolve();
        return;
      }
      var existing = document.querySelector('script[data-gsi="1"]');
      if (existing) {
        existing.addEventListener("load", function () {
          resolve();
        });
        existing.addEventListener("error", function () {
          reject(new Error("gsi_failed"));
        });
        return;
      }
      var script = document.createElement("script");
      script.src = src;
      script.async = true;
      script.defer = true;
      script.dataset.gsi = "1";
      script.onload = function () {
        resolve();
      };
      script.onerror = function () {
        reject(new Error("gsi_failed"));
      };
      document.head.appendChild(script);
    });
  }

  function setupGoogleSignIn() {
    showLoginError("");
    els.googleSlot.textContent = "";
    if (!CLIENT_ID) {
      els.googleSlot.hidden = true;
      els.loginHint.textContent = "설정이 필요해요";
      showLoginError(
        "config.js 의 GOOGLE_CLIENT_ID 가 비어 있어요. Google Cloud 의 OAuth 클라이언트 ID 를 넣어 주세요."
      );
      return;
    }
    if (!RELAY) {
      showLoginError("config.js 의 RELAY_URL 이 비어 있어요. Render 주소를 넣어 주세요.");
    }
    els.googleSlot.hidden = false;

    loadScript("https://accounts.google.com/gsi/client")
      .then(function () {
        if (!window.google || !window.google.accounts || !window.google.accounts.id) {
          throw new Error("gsi_missing");
        }
        window.google.accounts.id.initialize({
          client_id: CLIENT_ID,
          callback: onGoogleCredential,
          ux_mode: "popup",
          auto_select: false,
          cancel_on_tap_outside: true
        });
        window.google.accounts.id.renderButton(els.googleSlot, {
          type: "standard",
          theme: "outline",
          size: "large",
          shape: "pill",
          text: "signin_with",
          logo_alignment: "left",
          locale: "ko",
          width: 280
        });
        els.loginHint.textContent = "허용된 Google 계정으로만 들어올 수 있어요.";
      })
      .catch(function () {
        els.googleSlot.hidden = true;
        showLoginError("Google 로그인을 불러오지 못했어요. 네트워크를 확인하고 새로고침해 주세요.");
      });
  }

  function onGoogleCredential(response) {
    if (!response || !response.credential) {
      showLoginError("로그인이 취소됐어요. 다시 시도해 주세요.");
      return;
    }
    if (!RELAY) {
      showLoginError("RELAY_URL 이 설정되지 않아 로그인할 수 없어요.");
      return;
    }
    showLoginError("");
    els.loginHint.textContent = "확인 중…";

    fetch(RELAY + "/api/auth/google", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ credential: response.credential })
    })
      .then(function (res) {
        return res
          .json()
          .catch(function () {
            return null;
          })
          .then(function (data) {
            if (!res.ok) {
              var code = data && data.detail && data.detail.error;
              if (res.status === 403 && code === "email_not_allowed") {
                throw new Error("이 계정은 비서실 명단에 없어요. 허용된 Google 계정으로 들어와 주세요.");
              }
              if (res.status === 401) throw new Error("Google 인증을 확인하지 못했어요. 다시 시도해 주세요.");
              throw new Error("로그인에 실패했어요. 잠시 뒤 다시 시도해 주세요.");
            }
            return data;
          });
      })
      .then(function (data) {
        saveSession(data);
        enterDashboard();
      })
      .catch(function (error) {
        els.loginHint.textContent = "허용된 Google 계정으로만 들어올 수 있어요.";
        showLoginError(error && error.message ? error.message : "로그인에 실패했어요.");
      });
  }

  /* ────────────────────────────── 대시보드 ────────────────────────────── */

  function renderUser() {
    var user = (state.session && state.session.user) || {};
    var label = user.name || (user.email ? user.email.split("@")[0] : "");
    els.userChip.hidden = !label;
    els.userName.textContent = label || "";
    if (user.picture) {
      els.userAvatar.src = user.picture;
      els.userAvatar.alt = label + " 프로필 사진";
      els.userAvatar.hidden = false;
    } else {
      els.userAvatar.removeAttribute("src");
      els.userAvatar.hidden = true;
    }
  }

  function enterDashboard() {
    els.loginScreen.hidden = true;
    els.dashboardEl.hidden = false;
    renderUser();
    restoreRoomPrefs();
    renderModeUI();
    renderTarget();
    switchTab(state.tab);
    restoreOrder();
    loadFeed();
    restoreMissionPrefs();
    renderMissionMode();
    renderMissionAgents();
    loadMissions();
    startRoomSync();
    setConnection("ok");
  }

  function stopTimers() {
    if (state.roomTimer) window.clearInterval(state.roomTimer);
    if (state.orderTimer) window.clearTimeout(state.orderTimer);
    stopMissionSync();
    state.roomTimer = null;
    state.orderTimer = null;
  }

  function logout() {
    clearSession();
    try {
      sessionStorage.removeItem(KEY_ORDER);
    } catch (error) {
      /* ignore */
    }
    stopTimers();
    state.order = null;
    state.feed = [];
    state.feedSignature = "";
    if (window.google && window.google.accounts && window.google.accounts.id) {
      try {
        window.google.accounts.id.disableAutoSelect();
      } catch (error) {
        /* ignore */
      }
    }
    showLogin("로그아웃했어요.");
  }

  /* ────────────────────────────── 탭 ────────────────────────────── */

  function switchTab(tab) {
    state.tab = tab === "room" ? "room" : tab === "mission" ? "mission" : "orders";
    Array.prototype.forEach.call(document.querySelectorAll(".tab"), function (button) {
      var active = button.dataset.tab === state.tab;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-selected", active ? "true" : "false");
    });
    els.panelOrders.hidden = state.tab !== "orders";
    els.panelRoom.hidden = state.tab !== "room";
    els.panelMission.hidden = state.tab !== "mission";
    if (state.tab === "room") {
      loadFeed();
      window.requestAnimationFrame(function () {
        scrollFeedToBottom(true);
      });
    }
    if (state.tab === "mission") {
      loadMissions();
      startMissionSync();
    } else {
      stopMissionSync();
    }
  }

  /* ────────────────────────────── 비서실 지시 ────────────────────────────── */

  function renderTarget() {
    Array.prototype.forEach.call(els.targetSelector.querySelectorAll(".seg"), function (button) {
      var active = button.dataset.target === state.target;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-checked", active ? "true" : "false");
    });
    var copy = TARGET_COPY[state.target] || TARGET_COPY.muse;
    els.orderHint.textContent = copy.hint;
    els.orderInput.placeholder = copy.placeholder;
  }

  function restoreOrder() {
    var stored = null;
    try {
      stored = JSON.parse(sessionStorage.getItem(KEY_ORDER) || "null");
    } catch (error) {
      stored = null;
    }
    if (!stored || !stored.id) {
      state.order = null;
      renderOrderThread();
      return;
    }
    if (stored.status === "pending" && Date.now() - (stored.sentAt || 0) > 86400000) {
      stored.status = "failed";
    }
    state.order = stored;
    renderOrderThread();
    if (stored.status === "pending") {
      setStatus(els.orderStatus, "답변을 기다리는 중이에요 · 25초마다 확인해요");
      state.orderTimer = window.setTimeout(checkOrderAnswer, FIRST_CHECK_MS);
    }
  }

  function persistOrder() {
    try {
      if (state.order) sessionStorage.setItem(KEY_ORDER, JSON.stringify(state.order));
      else sessionStorage.removeItem(KEY_ORDER);
    } catch (error) {
      /* ignore */
    }
  }

  function orderBubble() {
    var order = state.order;
    var block = create("article", "chat-block");
    block.dataset.id = order.id || "";

    var row = create("div", "msg msg--user");
    var body = create("div", "msg-body");
    var meta = create("div", "msg-name");
    meta.appendChild(create("span", "", "나"));
    meta.appendChild(create("span", "turn-badge", targetBadge(order.target)));
    if (order.sentAt) meta.appendChild(create("span", "msg-time", timeText(new Date(order.sentAt).toISOString())));
    body.appendChild(meta);
    body.appendChild(create("div", "bubble bubble--user", order.question));
    row.appendChild(body);
    block.appendChild(row);
    return block;
  }

  function renderOrderThread() {
    var wrap = els.orderThread;
    wrap.textContent = "";
    var order = state.order;
    if (!order) {
      var empty = create("div", "empty-state");
      empty.appendChild(create("span", "emoji", "🗒️"));
      empty.appendChild(create("p", "", "아직 지시가 없어요. 위에 한 가지를 적어 보내면 답이 여기에 쌓여요."));
      wrap.appendChild(empty);
      return;
    }

    wrap.appendChild(orderBubble());
    var speaker = speakerFor(order.target);

    if (order.status === "answered") {
      wrap.appendChild(assistantNode(speaker, order.reply || "(빈 답변)", null));
    } else if (order.status === "pending") {
      wrap.appendChild(typingNode(speaker, "답변을 준비하고 있어요"));
    } else {
      var failed = create("div", "status-bar");
      failed.textContent = "답변을 받지 못했어요. 다시 지시해 주세요.";
      wrap.appendChild(failed);
    }
  }

  function sendOrder(event) {
    event.preventDefault();
    var text = els.orderInput.value.trim();
    if (!text || state.busy) return;

    state.busy = true;
    setBusy(els.orderSend, true);
    api("/api/muse-chat/send", {
      method: "POST",
      body: { message: text, target: state.target }
    })
      .then(function (data) {
        els.orderInput.value = "";
        state.order = {
          id: (data.item && data.item.id) || "",
          question: text,
          target: state.target,
          sentAt: Date.now(),
          status: "pending",
          reply: ""
        };
        persistOrder();
        renderOrderThread();
        setStatus(els.orderStatus, "답변을 기다리는 중이에요 · 25초마다 확인해요");
        if (els.orderStatus.scrollIntoView) {
          els.orderStatus.scrollIntoView({ block: "nearest", behavior: "smooth" });
        }
        if (state.orderTimer) window.clearTimeout(state.orderTimer);
        state.orderTimer = window.setTimeout(checkOrderAnswer, FIRST_CHECK_MS);
      })
      .catch(function (error) {
        reportError(error);
      })
      .then(function () {
        state.busy = false;
        setBusy(els.orderSend, false);
      });
  }

  function checkOrderAnswer() {
    var order = state.order;
    if (!order || order.status !== "pending") return;

    api("/api/muse-chat/replies?limit=100")
      .then(function (data) {
        var items = (data && data.items) || [];
        var found = null;
        for (var i = 0; i < items.length; i += 1) {
          if (items[i].id === order.id && items[i].status === "done") {
            found = items[i];
            break;
          }
        }
        if (!found) return false;
        order.status = "answered";
        order.reply = found.reply || "(빈 답변)";
        order.answeredAt = found.replied_at || null;
        persistOrder();
        renderOrderThread();
        setStatus(els.orderStatus, null);
        return api("/api/muse-chat/ack", { method: "POST", body: { id: order.id } }).catch(
          function () {
            /* 확인 표시 실패는 조용히 넘어간다 */
          }
        );
      })
      .catch(function (error) {
        reportError(error);
      })
      .then(function () {
        if (state.order && state.order.status === "pending") {
          state.orderTimer = window.setTimeout(checkOrderAnswer, ORDER_POLL_MS);
        }
      });
  }

  /* ────────────────────────────── 에이전트 채팅방 ────────────────────────────── */

  function restoreRoomPrefs() {
    try {
      var mode = sessionStorage.getItem(KEY_MODE);
      if (mode === "meeting" || mode === "single") state.mode = mode;
      var turns = Number(sessionStorage.getItem(KEY_TURNS));
      if (isFinite(turns) && turns >= MIN_TURNS && turns <= MAX_TURNS) {
        state.turns = Math.round(turns);
      }
      state.infinite = sessionStorage.getItem(KEY_INFINITE) === "1";
      var roomTarget = sessionStorage.getItem(KEY_ROOM_TARGET);
      if (roomTarget && Object.prototype.hasOwnProperty.call(SPEAKERS, roomTarget)) {
        state.roomTarget = roomTarget;
      }
    } catch (error) {
      /* ignore */
    }
  }

  function setMode(mode) {
    state.mode = mode === "meeting" ? "meeting" : "single";
    try {
      sessionStorage.setItem(KEY_MODE, state.mode);
    } catch (error) {
      /* ignore */
    }
    renderModeUI();
  }

  function setRoomTarget(target) {
    state.roomTarget = Object.prototype.hasOwnProperty.call(SPEAKERS, target)
      ? target
      : "muse";
    try {
      sessionStorage.setItem(KEY_ROOM_TARGET, state.roomTarget);
    } catch (error) {
      /* ignore */
    }
    renderModeUI();
  }

  function clampTurns(value) {
    var number = Math.round(Number(value));
    if (!isFinite(number)) return DEFAULT_TURNS;
    return Math.min(MAX_TURNS, Math.max(MIN_TURNS, number));
  }

  function rememberTurns() {
    try {
      sessionStorage.setItem(KEY_TURNS, String(state.turns));
      sessionStorage.setItem(KEY_INFINITE, state.infinite ? "1" : "0");
    } catch (error) {
      /* ignore */
    }
  }

  function setTurns(turns) {
    state.turns = clampTurns(turns);
    state.infinite = false;
    rememberTurns();
    renderModeUI();
  }

  function setInfinite(on) {
    state.infinite = Boolean(on);
    rememberTurns();
    renderModeUI();
  }

  function renderModeUI() {
    Array.prototype.forEach.call(els.modeSelector.querySelectorAll(".seg"), function (button) {
      var active = button.dataset.mode === state.mode;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-checked", active ? "true" : "false");
    });

    var meeting = state.mode === "meeting";
    els.turnRow.hidden = !meeting;
    Array.prototype.forEach.call(
      els.turnRow.querySelectorAll(".pill[data-turns]"),
      function (button) {
        var active = !state.infinite && Number(button.dataset.turns) === state.turns;
        button.classList.toggle("is-active", active);
        button.setAttribute("aria-checked", active ? "true" : "false");
      }
    );
    Array.prototype.forEach.call(
      els.turnRow.querySelectorAll("[data-infinite]"),
      function (button) {
        button.classList.toggle("is-active", state.infinite);
        button.setAttribute("aria-checked", state.infinite ? "true" : "false");
      }
    );
    if (els.turnInput) {
      if (document.activeElement !== els.turnInput) {
        els.turnInput.value = String(state.turns);
      }
      els.turnInput.disabled = state.infinite;
    }

    // 1회 질문일 때만 대상 선택을 보여 준다(자동 회의는 3자가 순서대로 발화).
    els.roomTargetSelector.hidden = meeting;
    Array.prototype.forEach.call(
      els.roomTargetSelector.querySelectorAll(".seg"),
      function (button) {
        var active = button.dataset.roomTarget === state.roomTarget;
        button.classList.toggle("is-active", active);
        button.setAttribute("aria-checked", active ? "true" : "false");
      }
    );

    els.roomHint.classList.toggle("is-meeting", meeting);
    if (meeting) {
      els.roomHint.textContent = state.infinite
        ? "메타 뮤즈 → 피클AI → Vooy → Claude → Gemini → 키링 순서로 끝없이 이어 가요. '회의 중지'를 누를 때까지 계속돼요."
        : "메타 뮤즈 → 피클AI → Vooy → Claude → Gemini → 키링 순서로 " +
          state.turns +
          "턴 회의를 열어요. 마지막 답변까지 자동으로 이어져요.";
      els.roomInput.placeholder = state.infinite
        ? "회의 주제 (무한 회의)"
        : "회의 주제 (예: 다음 주 계획 · " + state.turns + "턴)";
    } else {
      var speaker = speakerFor(state.roomTarget);
      var copy = TARGET_COPY[state.roomTarget] || TARGET_COPY.muse;
      els.roomHint.textContent = copy.hint + " 답이 오면 이 대화에 남아요.";
      els.roomInput.placeholder = speaker.name + "에게 한 가지 물어보기";
    }
  }

  function startRoomSync() {
    if (state.roomTimer) window.clearInterval(state.roomTimer);
    state.roomTimer = window.setInterval(function () {
      loadFeed({ silent: true });
    }, ROOM_SYNC_MS);
  }

  function feedSignature(items) {
    return items
      .map(function (item) {
        return [
          item.id,
          item.status,
          item.acked ? 1 : 0,
          item.reply ? String(item.reply).length : 0,
          item.turn_index,
          item.turns_left
        ].join(":");
      })
      .join("|");
  }

  function loadFeed(options) {
    var opts = options || {};
    return api("/api/agent-chat/feed?limit=100")
      .then(function (data) {
        var items = (data && data.items) || [];
        var signature = feedSignature(items);
        var changed = signature !== state.feedSignature;
        state.feed = items;
        state.feedSignature = signature;
        if (changed) renderFeed();
        updateRoomStatus();
        if (state.tab === "room" && changed) scrollFeedToBottom(false);
        if (!opts.silent) setConnection("ok");
        return items;
      })
      .catch(function (error) {
        if (!opts.silent) reportError(error);
        if (state.tab === "room") {
          setStatus(els.roomStatus, "서버에 연결하지 못했어요 · 잠시 뒤 다시 확인해요");
        }
        return [];
      });
  }

  function scrollFeedToBottom(force) {
    var feed = els.feed;
    var nearBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 120;
    if (force || nearBottom) feed.scrollTop = feed.scrollHeight;
  }

  function cleanMessage(item) {
    var raw = String(item.message || "");
    if (MEETING_PREFIX.test(raw)) return raw.replace(MEETING_PREFIX, "").trim();
    return raw.trim();
  }

  function meetingBadge(turn, maxTurns) {
    var total = Number(maxTurns) > 0 ? maxTurns : "∞";
    return create("span", "turn-badge", turn + "/" + total);
  }

  function assistantNode(speaker, text, turnInfo) {
    var row = create("div", "msg msg--assistant");
    var avatar = create("div", "avatar avatar--" + speaker.key, speaker.emoji);
    avatar.setAttribute("aria-hidden", "true");
    var body = create("div", "msg-body");
    var meta = create("div", "msg-name");
    meta.appendChild(create("span", "", speaker.name));
    if (turnInfo) meta.appendChild(meetingBadge(turnInfo.turn, turnInfo.maxTurns));
    body.appendChild(meta);
    body.appendChild(create("div", "bubble bubble--" + speaker.key, text));
    row.appendChild(avatar);
    row.appendChild(body);
    return row;
  }

  function typingNode(speaker, label) {
    var row = create("div", "msg msg--assistant");
    var avatar = create("div", "avatar avatar--" + speaker.key, speaker.emoji);
    avatar.setAttribute("aria-hidden", "true");
    var body = create("div", "msg-body");
    var meta = create("div", "msg-name");
    meta.appendChild(create("span", "", speaker.name + " · 답변 준비 중"));
    body.appendChild(meta);
    var typing = create("div", "typing");
    var dots = create("span", "dots");
    dots.appendChild(create("span"));
    dots.appendChild(create("span"));
    dots.appendChild(create("span"));
    typing.appendChild(dots);
    typing.appendChild(create("span", "", label || "다음 답변을 기다려요"));
    body.appendChild(typing);
    row.appendChild(avatar);
    row.appendChild(body);
    return row;
  }

  function relayNode(speaker, turn, maxTurns) {
    var row = create("div", "relay-row");
    var badge = create("div", "relay-badge");
    var total = Number(maxTurns) > 0 ? maxTurns : "∞";
    badge.textContent = "🤝 회의 " + turn + "/" + total + " · " + speaker.name + "에게 전달 중";
    badge.title = "회의 " + turn + "/" + total + " · " + speaker.name + "에게 전달";
    row.appendChild(badge);
    return row;
  }

  function userNode(item, meeting) {
    var row = create("div", "msg msg--user");
    var body = create("div", "msg-body");
    var meta = create("div", "msg-name");
    meta.appendChild(create("span", "", "나"));
    if (meeting) meta.appendChild(meetingBadge(Number(item.turn_index) || 1, Number(item.max_turns) || 0));
    else meta.appendChild(create("span", "turn-badge", targetBadge(item.source)));
    if (item.created_at) meta.appendChild(create("span", "msg-time", timeText(item.created_at)));
    body.appendChild(meta);
    body.appendChild(create("div", "bubble bubble--user", cleanMessage(item)));
    row.appendChild(body);
    return row;
  }

  function feedItemNode(item) {
    var block = create("article", "chat-block");
    block.dataset.id = item.id || "";

    var turn = Number(item.turn_index) || 1;
    var maxTurns = Number(item.max_turns) || 0;
    var meeting = Boolean(item.meeting_id) && (maxTurns === 0 || maxTurns > 1);
    var responder = speakerFor(item.source);

    // 분담 미션 항목은 긴 지시문 대신 한 줄 배지로 보여 준다(진행 상황은 🤝 분담 미션 탭에 있다).
    if (item.mission_id) {
      var missionRow = create("div", "relay-row");
      var missionChip = create("div", "relay-badge mission-feed-badge");
      missionChip.textContent =
        (item.mission_role === "synthesize" ? "🏁 종합 · " : "🤝 분담 미션 · ") + (item.topic || "");
      missionRow.appendChild(missionChip);
      block.appendChild(missionRow);
      if (item.reply) {
        block.appendChild(assistantNode(responder, item.reply, null));
      } else if (item.status === "pending") {
        block.appendChild(typingNode(responder, "답변을 기다려요"));
      }
      return block;
    }

    if (meeting && turn > 1) {
      block.appendChild(relayNode(responder, turn, maxTurns));
    } else {
      block.appendChild(userNode(item, meeting));
    }

    if (item.reply) {
      block.appendChild(assistantNode(responder, item.reply, meeting ? { turn: turn, maxTurns: maxTurns } : null));
    } else if (item.status === "pending") {
      block.appendChild(typingNode(responder, "다음 답변을 기다려요"));
    }
    if (item.stopped) {
      block.appendChild(create("p", "stop-note", "⏹ 중지된 회의예요 · 이 턴은 더 진행되지 않아요"));
    }
    return block;
  }

  function renderFeed() {
    var feed = els.feed;
    var atBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 120;
    feed.textContent = "";

    if (!state.feed.length) {
      var empty = create("div", "empty-state");
      empty.appendChild(create("span", "emoji", "💬"));
      empty.appendChild(
        create(
          "p",
          "",
          "아직 대화가 없어요. 아래에 첫 질문을 보내면 여기서 피클AI·메타 뮤즈·Vooy·Claude·Gemini·키링과 이어집니다."
        )
      );
      feed.appendChild(empty);
      applyTidyState();
      return;
    }

    var fragment = document.createDocumentFragment();
    state.feed.forEach(function (item) {
      if (item && item.id) fragment.appendChild(feedItemNode(item));
    });
    feed.appendChild(fragment);
    applyTidyState();
    if (atBottom) feed.scrollTop = feed.scrollHeight;
  }

  function updateRoomStatus() {
    var pending = state.feed.filter(function (item) {
      return item.status === "pending";
    }).length;
    if (pending > 0) {
      setStatus(
        els.roomStatus,
        "다음 답변을 기다려요 · 대기 " + pending + "건 · 28초마다 새로 확인해요"
      );
    } else {
      setStatus(els.roomStatus, "마지막 확인 " + clockText(new Date()));
    }
    var badge = els.roomBadge;
    if (pending > 0) {
      badge.textContent = String(pending);
      badge.hidden = false;
    } else {
      badge.hidden = true;
    }
    renderStopButton();
  }

  function activeMeeting() {
    var latest = null;
    state.feed.forEach(function (item) {
      if (item && item.meeting_id && !item.stopped) latest = item;
    });
    if (!latest) return null;
    var pending = state.feed.some(function (item) {
      return item && item.meeting_id === latest.meeting_id && item.status === "pending";
    });
    return pending ? latest : null;
  }

  function renderStopButton() {
    if (!els.stopBtn) return;
    var active = activeMeeting();
    els.stopBtn.hidden = !active;
    if (active) {
      els.stopBtn.textContent =
        Number(active.max_turns) === 0 ? "⏹ 무한 회의 중지" : "⏹ 회의 중지";
    }
  }

  function stopMeeting() {
    var meeting = activeMeeting();
    if (!meeting) {
      toast("지금 진행 중인 회의가 없어요");
      return;
    }
    setStatus(els.roomStatus, "회의를 멈추는 중…");
    api("/api/muse-chat/stop", { method: "POST", body: { meeting_id: meeting.meeting_id } })
      .then(function () {
        toast("회의를 멈췄어요 · 다음 턴은 생기지 않아요");
        return loadFeed();
      })
      .catch(function (error) {
        reportError(error);
        updateRoomStatus();
      });
  }

  function applyTidyState() {
    els.feed.classList.toggle("is-tidy", state.tidy);
    els.tidyBtn.disabled = state.tidy;
    els.restoreBtn.disabled = !state.tidy;
  }

  function sendRoomMessage(event) {
    event.preventDefault();
    var text = els.roomInput.value.trim();
    if (!text || state.busy) return;

    var meeting = state.mode === "meeting";
    state.busy = true;
    setBusy(els.roomSend, true);

    api("/api/muse-chat/send", {
      method: "POST",
      body: meeting
        ? {
            message: text,
            source: "web",
            meeting_turns: state.turns,
            infinite: state.infinite
          }
        : {
            message: text,
            source: sourceForTarget(state.roomTarget),
            meeting_turns: 1
          }
    })
      .then(function (data) {
        els.roomInput.value = "";
        if (data && data.item) {
          state.feed = state.feed.concat([data.item]);
          state.feedSignature = "";
          renderFeed();
          window.requestAnimationFrame(function () {
            scrollFeedToBottom(true);
          });
          updateRoomStatus();
        }
        return loadFeed();
      })
      .catch(function (error) {
        reportError(error);
      })
      .then(function () {
        state.busy = false;
        setBusy(els.roomSend, false);
      });
  }

  /* ────────────────────────────── 🤝 분담 미션 ────────────────────────────── */

  var MISSION_SYNC_MS = 15000;
  var KEY_MISSION_MODE = "aiOffice.missionMode.v1";
  var KEY_MISSION_AGENTS = "aiOffice.missionAgents.v1";

  var MISSION_AGENTS = [
    { key: "muse", label: "메타 뮤즈", emoji: "🎧" },
    { key: "pickle", label: "피클", emoji: "🥒" },
    { key: "vooy", label: "Vooy", emoji: "⚡" },
    { key: "claude", label: "Claude", emoji: "🧠" },
    { key: "gemini", label: "Gemini", emoji: "✨" },
    { key: "keyring", label: "키링", emoji: "🔑" }
  ];

  var MISSION_MODES = {
    split: { label: "분담 분석", caption: "겹치지 않게 나눠 맡아요", cta: "피클에게 분담 맡기기" },
    verify: {
      label: "교차 검증",
      caption: "같은 주제를 서로 다른 시각에서 검증해요",
      cta: "교차 검증 맡기기"
    },
    brainstorm: {
      label: "아이디어 발산",
      caption: "다양한 각도의 아이디어를 모아요",
      cta: "아이디어 발산 맡기기"
    }
  };

  var MISSION_BADGES = {
    running: { label: "진행 중", className: "badge badge--running" },
    ready_to_synthesize: { label: "분석 중", className: "badge badge--analyzing" },
    completed: { label: "종합 완료", className: "badge badge--done" }
  };

  function missionAgentInfo(key) {
    for (var index = 0; index < MISSION_AGENTS.length; index += 1) {
      if (MISSION_AGENTS[index].key === key) return MISSION_AGENTS[index];
    }
    return { key: key, label: key || "", emoji: "" };
  }

  function missionModeInfo(mode) {
    return MISSION_MODES[mode] || MISSION_MODES.split;
  }

  function missionBadgeInfo(status) {
    return MISSION_BADGES[status] || MISSION_BADGES.running;
  }

  function ampmTime(value) {
    if (!value) return "";
    var date = value instanceof Date ? value : new Date(value);
    if (isNaN(date.getTime())) return "";
    var hours = date.getHours();
    var half = hours < 12 ? "오전" : "오후";
    var hour12 = hours % 12;
    if (hour12 === 0) hour12 = 12;
    return half + " " + hour12 + ":" + pad(date.getMinutes());
  }

  function selectedMissionAgents() {
    var out = [];
    for (var index = 0; index < MISSION_AGENTS.length; index += 1) {
      var key = MISSION_AGENTS[index].key;
      if (state.missionAgents[key] !== false) out.push(key);
    }
    return out;
  }

  function restoreMissionPrefs() {
    try {
      var mode = sessionStorage.getItem(KEY_MISSION_MODE);
      if (mode && Object.prototype.hasOwnProperty.call(MISSION_MODES, mode)) {
        state.missionMode = mode;
      }
      var raw = sessionStorage.getItem(KEY_MISSION_AGENTS);
      if (raw) {
        var saved = JSON.parse(raw);
        if (saved && typeof saved === "object") {
          for (var index = 0; index < MISSION_AGENTS.length; index += 1) {
            var key = MISSION_AGENTS[index].key;
            if (typeof saved[key] === "boolean") state.missionAgents[key] = saved[key];
          }
        }
      }
    } catch (error) {
      /* ignore */
    }
  }

  function rememberMissionPrefs() {
    try {
      sessionStorage.setItem(KEY_MISSION_MODE, state.missionMode);
      sessionStorage.setItem(KEY_MISSION_AGENTS, JSON.stringify(state.missionAgents));
    } catch (error) {
      /* ignore */
    }
  }

  function renderMissionMode() {
    if (!els.missionMode) return;
    var copy = missionModeInfo(state.missionMode);
    Array.prototype.forEach.call(els.missionMode.querySelectorAll(".seg"), function (button) {
      var active = button.dataset.missionMode === state.missionMode;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-checked", active ? "true" : "false");
    });
    els.missionModeCaption.textContent = copy.caption;
    els.missionSend.textContent = copy.cta;
  }

  function renderMissionAgents() {
    if (!els.missionAgents) return;
    Array.prototype.forEach.call(els.missionAgents.querySelectorAll(".agent-chip"), function (button) {
      var on = state.missionAgents[button.dataset.agent] !== false;
      button.classList.toggle("is-on", on);
      button.setAttribute("aria-checked", on ? "true" : "false");
    });
    var count = selectedMissionAgents().length;
    els.missionAgentCount.textContent = count + "명 선택";
    if (count === 0) {
      els.missionHint.textContent = "한 명 이상 골라 주세요.";
    } else if (count === 1) {
      els.missionHint.textContent = "한 명에게 맡기면 그 한 사람이 결론까지 정리해요.";
    } else {
      els.missionHint.textContent = count + "명에게 나눠 맡기면 피클이 결론을 하나로 합쳐요.";
    }
    els.missionSend.disabled = count === 0;
  }

  function setMissionMode(mode) {
    if (!Object.prototype.hasOwnProperty.call(MISSION_MODES, mode)) return;
    state.missionMode = mode;
    rememberMissionPrefs();
    renderMissionMode();
  }

  function toggleMissionAgent(key) {
    if (!Object.prototype.hasOwnProperty.call(state.missionAgents, key)) return;
    state.missionAgents[key] = state.missionAgents[key] === false;
    rememberMissionPrefs();
    renderMissionAgents();
  }

  function toggleMissionContext() {
    state.missionContextOpen = !state.missionContextOpen;
    els.missionContextWrap.hidden = !state.missionContextOpen;
    els.contextToggle.setAttribute("aria-expanded", state.missionContextOpen ? "true" : "false");
    els.contextToggle.textContent = state.missionContextOpen ? "− 배경·맥락 접기" : "+ 배경·맥락 추가";
    if (state.missionContextOpen && els.missionContext.focus) els.missionContext.focus();
  }

  function submitMission(event) {
    if (event && event.preventDefault) event.preventDefault();
    var title = els.missionInput.value.trim();
    var agents = selectedMissionAgents();
    if (!title) {
      toast("미션 주제를 먼저 적어 주세요");
      els.missionInput.focus();
      return;
    }
    if (!agents.length) {
      toast("참여 에이전트를 한 명 이상 골라 주세요");
      return;
    }
    if (state.busy) return;
    state.busy = true;
    setBusy(els.missionSend, true);
    setStatus(els.missionStatus, "분담을 맡기는 중…");
    api("/api/missions", {
      method: "POST",
      body: {
        title: title,
        context: els.missionContext.value.trim(),
        mode: state.missionMode,
        agents: agents
      }
    })
      .then(function (data) {
        var mission = data && data.mission;
        els.missionInput.value = "";
        els.missionContext.value = "";
        if (mission) {
          state.missions = [mission].concat(state.missions);
          state.missionView = null;
          state.missionOpen = null;
          state.missionSyncAt = new Date();
          state.missionSignature = missionSignature(state.missions);
          renderMissionBoard();
          renderMissionHistory();
        }
        setStatus(els.missionStatus, "분담을 맡겼어요 · 답이 오면 현황판에 바로 올라가요");
        window.setTimeout(function () {
          setStatus(els.missionStatus, null);
        }, 5000);
        return loadMissions();
      })
      .catch(function (error) {
        setStatus(els.missionStatus, null);
        reportError(error);
      })
      .then(function () {
        state.busy = false;
        setBusy(els.missionSend, false);
        renderMissionAgents();
      });
  }

  function missionSignature(missions) {
    return missions
      .map(function (mission) {
        return [
          mission.id,
          mission.status,
          mission.done_count,
          mission.total_count,
          mission.conclusion ? 1 : 0,
          mission.updated_at
        ].join(":");
      })
      .join("|");
  }

  function loadMissions(options) {
    var opts = options || {};
    if (!state.session && !state.started) return Promise.resolve([]);
    return api("/api/missions?limit=20")
      .then(function (data) {
        var missions = (data && data.items) || [];
        var signature = missionSignature(missions);
        var changed = signature !== state.missionSignature;
        state.missions = missions;
        state.missionSignature = signature;
        state.missionSyncAt = new Date();
        if (changed) {
          renderMissionBoard();
          renderMissionHistory();
        } else {
          renderMissionMeta();
        }
        return missions;
      })
      .catch(function (error) {
        if (!opts.silent) reportError(error);
        if (els.boardSync) els.boardSync.textContent = "동기화하지 못했어요 · 잠시 뒤 다시 확인해요";
        return [];
      });
  }

  function currentMission() {
    if (!state.missions.length) return null;
    if (state.missionView) {
      for (var index = 0; index < state.missions.length; index += 1) {
        if (state.missions[index].id === state.missionView) return state.missions[index];
      }
    }
    return state.missions[0];
  }

  function renderMissionMeta() {
    var mission = currentMission();
    if (els.boardSync) {
      els.boardSync.textContent = mission
        ? "마지막 동기화 " + ampmTime(state.missionSyncAt || mission.updated_at)
        : "";
    }
    var sub = document.getElementById("mission-sub");
    if (sub && mission) {
      var viewingOld = state.missionView && state.missions[0] && state.missionView !== state.missions[0].id;
      sub.textContent = (viewingOld ? "이전 미션" : "최신 미션") + " · 마지막 동기화 " + ampmTime(mission.updated_at);
    }
  }

  function ringNode(progress, done, total) {
    var size = 82;
    var stroke = 8;
    var radius = (size - stroke) / 2;
    var circumference = 2 * Math.PI * radius;
    var value = Math.max(0, Math.min(100, Number(progress) || 0));
    var wrap = create("div", "ring");
    var ns = "http://www.w3.org/2000/svg";
    var svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 " + size + " " + size);
    svg.setAttribute("class", "ring-svg");
    svg.setAttribute("aria-hidden", "true");
    var back = document.createElementNS(ns, "circle");
    back.setAttribute("class", "ring-bg");
    back.setAttribute("cx", String(size / 2));
    back.setAttribute("cy", String(size / 2));
    back.setAttribute("r", String(radius));
    back.setAttribute("stroke-width", String(stroke));
    var front = document.createElementNS(ns, "circle");
    front.setAttribute("class", "ring-fg");
    front.setAttribute("cx", String(size / 2));
    front.setAttribute("cy", String(size / 2));
    front.setAttribute("r", String(radius));
    front.setAttribute("stroke-width", String(stroke));
    front.setAttribute("stroke-dasharray", String(circumference));
    front.setAttribute("stroke-dashoffset", String(circumference * (1 - value / 100)));
    front.setAttribute("transform", "rotate(-90 " + size / 2 + " " + size / 2 + ")");
    svg.appendChild(back);
    svg.appendChild(front);
    wrap.appendChild(svg);
    var label = create("div", "ring-label");
    label.appendChild(create("strong", "", value + "%"));
    label.appendChild(create("span", "", done + "/" + total + " 완료"));
    wrap.appendChild(label);
    return wrap;
  }

  function agentCardNode(agent) {
    var info = missionAgentInfo(agent.key);
    var done = agent.status === "done";
    var open = state.missionOpen === agent.key;
    var card = create("button", "agent-card" + (done ? " is-done" : "") + (open ? " is-open" : ""));
    card.type = "button";
    card.dataset.agentKey = agent.key;
    card.setAttribute("aria-expanded", open ? "true" : "false");

    var top = create("span", "agent-card-top");
    top.appendChild(create("span", "agent-card-emoji", agent.emoji || info.emoji));
    top.appendChild(create("span", "agent-card-name", agent.label || info.label));
    top.appendChild(
      create("span", done ? "badge badge--done" : "badge badge--pending", done ? "완료" : "대기")
    );
    card.appendChild(top);

    var reply = String(agent.reply || "").trim();
    if (done && reply) {
      if (open) {
        card.appendChild(create("span", "agent-card-reply", reply));
      } else {
        var line = reply.replace(/\s+/g, " ");
        if (line.length > 46) line = line.slice(0, 46) + "…";
        card.appendChild(create("span", "agent-card-line", line));
      }
    } else if (done) {
      card.appendChild(create("span", "agent-card-line", "답변이 비어 있어요"));
    } else {
      card.appendChild(create("span", "agent-card-line", "답변 기다리는 중"));
    }
    return card;
  }

  function renderMissionBoard() {
    var board = els.missionBoard;
    if (!board) return;
    board.textContent = "";
    var mission = currentMission();
    renderMissionMeta();
    if (!mission) {
      var empty = create("div", "empty-state");
      empty.appendChild(create("span", "emoji", "🤝"));
      empty.appendChild(
        create("p", "", "아직 미션이 없어요. 위에서 주제를 적고 참여 에이전트를 고른 뒤 맡겨 보세요.")
      );
      board.appendChild(empty);
      return;
    }

    var card = create("article", "mission-latest");
    var head = create("div", "mission-latest-head");
    head.appendChild(ringNode(mission.progress, mission.done_count, mission.total_count));

    var meta = create("div", "mission-latest-meta");
    var badges = create("div", "mission-badges");
    var badge = missionBadgeInfo(mission.status);
    badges.appendChild(create("span", badge.className, badge.label));
    badges.appendChild(create("span", "mode-mini", missionModeInfo(mission.mode).label));
    meta.appendChild(badges);
    meta.appendChild(create("h4", "mission-title", mission.title));
    var sub = create("p", "mission-sub", "");
    sub.id = "mission-sub";
    meta.appendChild(sub);
    head.appendChild(meta);
    card.appendChild(head);

    var grid = create("div", "agent-grid");
    (mission.agents || []).forEach(function (agent) {
      grid.appendChild(agentCardNode(agent));
    });
    card.appendChild(grid);

    if (mission.status === "ready_to_synthesize" && !mission.conclusion) {
      var wait = create("div", "synthesis-wait");
      wait.appendChild(
        create("p", "", "답변이 모두 모였어요. 피클이 하나의 결론으로 합치는 중이에요.")
      );
      var retry = create("button", "ghost-btn", "🤝 종합 다시 요청");
      retry.type = "button";
      retry.dataset.missionSynthesize = mission.id;
      wait.appendChild(retry);
      card.appendChild(wait);
    }

    if (mission.conclusion) {
      var box = create("div", "mission-conclusion");
      var headRow = create("div", "mission-conclusion-head");
      headRow.appendChild(create("span", "", "🏁 최종 결론"));
      if (mission.conclusion_at) {
        headRow.appendChild(create("span", "msg-time", ampmTime(mission.conclusion_at)));
      }
      box.appendChild(headRow);
      box.appendChild(create("p", "", mission.conclusion));
      card.appendChild(box);
    } else if (mission.context) {
      card.appendChild(create("p", "mission-context-note", "배경·맥락 · " + mission.context));
    }

    board.appendChild(card);
    renderMissionMeta();
  }

  function renderMissionHistory() {
    var list = els.missionHistory;
    if (!list) return;
    list.textContent = "";
    if (!state.missions.length) {
      list.appendChild(create("p", "history-empty", "미션을 맡기면 여기에 하나씩 쌓여요."));
      return;
    }
    var active = currentMission();
    state.missions.forEach(function (mission) {
      var badge = missionBadgeInfo(mission.status);
      var item = create(
        "button",
        "history-item" + (active && active.id === mission.id ? " is-active" : "")
      );
      item.type = "button";
      item.dataset.missionId = mission.id;
      var left = create("span", "history-left");
      left.appendChild(create("span", "history-title", mission.title));
      left.appendChild(
        create(
          "span",
          "history-meta",
          ampmTime(mission.created_at) +
            " · " +
            mission.done_count +
            "/" +
            mission.total_count +
            " 완료"
        )
      );
      item.appendChild(left);
      item.appendChild(create("span", badge.className, badge.label));
      list.appendChild(item);
    });
  }

  function selectMission(id) {
    state.missionView = id || null;
    state.missionOpen = null;
    renderMissionBoard();
    renderMissionHistory();
  }

  function toggleMissionAgentReply(key) {
    state.missionOpen = state.missionOpen === key ? null : key;
    renderMissionBoard();
  }

  function askMissionSynthesis() {
    var mission = currentMission();
    if (!mission) return;
    api("/api/missions/" + mission.id + "/synthesize", { method: "POST" })
      .then(function () {
        toast("피클에게 종합을 다시 맡겼어요");
        return loadMissions();
      })
      .catch(function (error) {
        reportError(error);
      });
  }

  function startMissionSync() {
    stopMissionSync();
    state.missionTimer = window.setInterval(function () {
      loadMissions({ silent: true });
    }, MISSION_SYNC_MS);
  }

  function stopMissionSync() {
    if (state.missionTimer) window.clearInterval(state.missionTimer);
    state.missionTimer = null;
  }

  /* ────────────────────────────── 이벤트 연결 ────────────────────────────── */

  function bindEvents() {
    els.logoutBtn.addEventListener("click", logout);

    Array.prototype.forEach.call(document.querySelectorAll(".tab"), function (button) {
      button.addEventListener("click", function () {
        switchTab(button.dataset.tab);
      });
    });

    els.targetSelector.addEventListener("click", function (event) {
      var button = event.target.closest(".seg");
      if (!button || !button.dataset.target) return;
      state.target = button.dataset.target;
      renderTarget();
    });

    els.orderForm.addEventListener("submit", sendOrder);
    els.orderInput.addEventListener("keydown", function (event) {
      if ((event.metaKey || event.ctrlKey) && event.key === "Enter") sendOrder(event);
    });

    els.modeSelector.addEventListener("click", function (event) {
      var button = event.target.closest(".seg");
      if (!button || !button.dataset.mode) return;
      setMode(button.dataset.mode);
    });

    els.turnRow.addEventListener("click", function (event) {
      var infiniteButton = event.target.closest("[data-infinite]");
      if (infiniteButton) {
        setInfinite(!state.infinite);
        return;
      }
      var button = event.target.closest(".pill[data-turns]");
      if (!button || !button.dataset.turns) return;
      setTurns(button.dataset.turns);
    });

    if (els.turnInput) {
      els.turnInput.addEventListener("input", function () {
        var value = Number(els.turnInput.value);
        if (!isFinite(value) || value <= 0) return;
        state.turns = clampTurns(value);
        state.infinite = false;
        rememberTurns();
        renderModeUI();
      });
      els.turnInput.addEventListener("change", function () {
        setTurns(els.turnInput.value);
      });
    }

    if (els.stopBtn) {
      els.stopBtn.addEventListener("click", stopMeeting);
    }

    els.roomTargetSelector.addEventListener("click", function (event) {
      var button = event.target.closest(".seg");
      if (!button || !button.dataset.roomTarget) return;
      setRoomTarget(button.dataset.roomTarget);
    });

    els.roomForm.addEventListener("submit", sendRoomMessage);
    els.roomInput.addEventListener("keydown", function (event) {
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        sendRoomMessage(event);
      }
    });

    els.tidyBtn.addEventListener("click", function () {
      state.tidy = true;
      applyTidyState();
      toast("화면에서만 정리했어요 · 서버 기록은 그대로예요");
    });

    els.restoreBtn.addEventListener("click", function () {
      state.tidy = false;
      applyTidyState();
      toast("정리하기 전 화면으로 되돌렸어요");
    });

    if (els.missionForm) {
      els.missionForm.addEventListener("submit", submitMission);
      els.contextToggle.addEventListener("click", toggleMissionContext);
      els.missionMode.addEventListener("click", function (event) {
        var button = event.target.closest(".seg");
        if (!button || !button.dataset.missionMode) return;
        setMissionMode(button.dataset.missionMode);
      });
      els.missionAgents.addEventListener("click", function (event) {
        var button = event.target.closest(".agent-chip");
        if (!button || !button.dataset.agent) return;
        toggleMissionAgent(button.dataset.agent);
      });
      els.missionInput.addEventListener("keydown", function (event) {
        if ((event.metaKey || event.ctrlKey) && event.key === "Enter") submitMission(event);
      });
      els.missionBoard.addEventListener("click", function (event) {
        var retry = event.target.closest("[data-mission-synthesize]");
        if (retry) {
          askMissionSynthesis();
          return;
        }
        var card = event.target.closest(".agent-card");
        if (card && card.dataset.agentKey) toggleMissionAgentReply(card.dataset.agentKey);
      });
      els.missionHistory.addEventListener("click", function (event) {
        var item = event.target.closest("[data-mission-id]");
        if (item) selectMission(item.dataset.missionId);
      });
    }

    document.addEventListener("visibilitychange", function () {
      if (document.visibilityState === "visible" && state.session) {
        loadFeed({ silent: true });
        if (state.order && state.order.status === "pending") checkOrderAnswer();
        if (state.tab === "mission") loadMissions({ silent: true });
      }
    });
  }

  function bindElements() {
    els.loginScreen = el("login-screen");
    els.dashboardEl = el("dashboard");
    els.googleSlot = el("google-signin");
    els.loginHint = el("login-hint");
    els.loginError = el("login-error");
    els.connectionState = el("connection-state");
    els.userChip = el("user-chip");
    els.userAvatar = el("user-avatar");
    els.userName = el("user-name");
    els.logoutBtn = el("logout-btn");
    els.panelOrders = el("tab-orders");
    els.panelRoom = el("tab-room");
    els.targetSelector = el("target-selector");
    els.orderForm = el("order-form");
    els.orderInput = el("order-input");
    els.orderHint = el("order-hint");
    els.orderSend = el("order-send");
    els.orderStatus = el("order-status");
    els.orderThread = el("order-thread");
    els.feed = el("feed");
    els.roomBadge = el("room-badge");
    els.tidyBtn = el("tidy-btn");
    els.restoreBtn = el("restore-btn");
    els.modeSelector = el("mode-selector");
    els.turnRow = el("turn-row");
    els.turnInput = el("turn-input");
    els.stopBtn = el("stop-btn");
    els.roomTargetSelector = el("room-target-selector");
    els.roomForm = el("room-form");
    els.roomInput = el("room-input");
    els.roomSend = el("room-send");
    els.roomHint = el("room-hint");
    els.roomStatus = el("room-status");
    els.panelMission = el("tab-mission");
    els.missionForm = el("mission-form");
    els.missionInput = el("mission-input");
    els.contextToggle = el("context-toggle");
    els.missionContextWrap = el("mission-context-wrap");
    els.missionContext = el("mission-context");
    els.missionMode = el("mission-mode");
    els.missionModeCaption = el("mission-mode-caption");
    els.missionAgents = el("mission-agents");
    els.missionAgentCount = el("mission-agent-count");
    els.missionHint = el("mission-hint");
    els.missionSend = el("mission-send");
    els.missionStatus = el("mission-status");
    els.missionBoard = el("mission-board");
    els.missionHistory = el("mission-history");
    els.boardSync = el("board-sync");
    els.toast = el("toast");
  }

  function boot() {
    bindElements();
    bindEvents();
    if (!RELAY) {
      showLogin();
    } else if (restoreSession()) {
      enterDashboard();
    } else {
      showLogin();
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
