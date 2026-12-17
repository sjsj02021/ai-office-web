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
  var KEY_ORDER = "aiOffice.order.v1";
  var KEY_CHAT_ROOM = "aiOffice.chatRoom.v1";
  var KEY_CHAT_MEMBERS = "aiOffice.chatMembers.v1";
  var KEY_CHAT_ROLES = "aiOffice.chatRoles.v1";
  var KEY_CHAT_STYLE = "aiOffice.chatStyle.v1";

  var ORDER_POLL_MS = 25000; // 비서실 지시: 25초 폴링
  var CHAT_POLL_MS = 4000; // 단톡방: 4초마다 새 답변 확인
  var FIRST_CHECK_MS = 2500;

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

  var els = {};
  var state = {
    session: null,
    tab: "orders",
    target: "muse",
    order: null,
    orderTimer: null,
    toastTimer: null,
    lastErrorAt: 0,
    busy: false,
    chat: {
      rooms: [],
      roomsLoaded: false,
      room: null,
      roomId: null,
      view: "home",
      signature: "",
      pollTimer: null,
      busy: false,
      members: { pickle: true, muse: true, vooy: true, claude: true, gemini: true, keyring: true },
      roles: {},
      targets: null,
      quickTargets: null,
      advanced: false,
      settingsOpen: false,
      settingsRoles: {},
      forceScroll: false,
      atOpen: false,
      sheet: null,
      style: { theme: "sky", font: "gothic", size: 15 }
    },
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

  // 카톡 시간 표기 — "오후 3:21"
  function chatTime(iso) {
    if (!iso) return "";
    var value = new Date(iso);
    if (isNaN(value.getTime())) return "";
    var hours = value.getHours();
    var suffix = hours < 12 ? "오전" : "오후";
    var hour12 = hours % 12;
    if (hour12 === 0) hour12 = 12;
    return suffix + " " + hour12 + ":" + pad(value.getMinutes());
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
      sessionStorage.removeItem(KEY_CHAT_ROOM);
    } catch (error) {
      /* ignore */
    }
    state.order = null;
    state.chat.room = null;
    state.chat.roomId = null;
    state.chat.signature = "";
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
    restoreChatPrefs();
    restoreChatStyle();
    applyChatStyle();
    renderChatCreate();
    setChatAdvanced(false);
    setChatSettings(false);
    renderTarget();
    restoreOrder();
    restoreMissionPrefs();
    renderMissionMode();
    renderMissionAgents();
    loadChatRooms();
    loadMissions();
    switchTab(state.tab);
    setConnection("ok");
  }

  function stopTimers() {
    if (state.orderTimer) window.clearTimeout(state.orderTimer);
    stopChatPoll();
    stopMissionSync();
    state.orderTimer = null;
  }

  function logout() {
    clearSession();
    try {
      sessionStorage.removeItem(KEY_ORDER);
      sessionStorage.removeItem(KEY_CHAT_ROOM);
    } catch (error) {
      /* ignore */
    }
    stopTimers();
    state.order = null;
    state.chat.room = null;
    state.chat.roomId = null;
    state.chat.signature = "";
    state.chat.rooms = [];
    state.chat.roomsLoaded = false;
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
    if (state.tab === "room") enterChatTab();
    else {
      if (els.dashboardEl) els.dashboardEl.classList.remove("is-chat-focus");
      closeChatSheet();
      leaveChatTab();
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

  /* ────────────────────────────── 말풍선(비서실 지시 공용) ────────────────────────────── */

  function assistantNode(speaker, text, turnInfo) {
    var row = create("div", "msg msg--assistant");
    var avatar = create("div", "avatar avatar--" + speaker.key, speaker.emoji);
    avatar.setAttribute("aria-hidden", "true");
    var body = create("div", "msg-body");
    var meta = create("div", "msg-name");
    meta.appendChild(create("span", "", speaker.name));
    if (turnInfo) {
      var total = Number(turnInfo.maxTurns) > 0 ? turnInfo.maxTurns : "∞";
      meta.appendChild(create("span", "turn-badge", turnInfo.turn + "/" + total));
    }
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

  /* ────────────────────────────── 💬 AI 단톡방 (자유 단톡방) ────────────────────────────── */

  var CHAT_AGENTS = [
    { key: "pickle", label: "피클", emoji: "🥒", source: "pickle", role: "실행·생활 기록" },
    { key: "muse", label: "메타 뮤즈", emoji: "🎧", source: "web", role: "기획·아이디어" },
    { key: "vooy", label: "Vooy", emoji: "⚡", source: "vooy", role: "리서치·예약 실무" },
    { key: "claude", label: "Claude", emoji: "🧠", source: "claude", role: "분석·긴 글 정리" },
    { key: "gemini", label: "Gemini", emoji: "✨", source: "gemini", role: "자료·사진 확인" },
    { key: "keyring", label: "키링", emoji: "🔑", source: "keyring", role: "일정·알림 정리" }
  ];

  var CHAT_STATUS_COPY = {
    active: { label: "대화 중", className: "chat-status-pill is-active" },
    closing: { label: "정리 중", className: "chat-status-pill is-closing" },
    closed: { label: "정리 완료", className: "chat-status-pill is-closed" }
  };

  function chatAgentInfo(key) {
    for (var i = 0; i < CHAT_AGENTS.length; i += 1) {
      if (CHAT_AGENTS[i].key === key) return CHAT_AGENTS[i];
    }
    return { key: key, label: key || "에이전트", emoji: "🙂", source: key || "web", role: "" };
  }

  function chatShortName(label) {
    return label === "메타 뮤즈" ? "뮤즈" : label;
  }

  function chatRoleFor(room, key) {
    if (room && room.roles && room.roles[key]) return room.roles[key];
    var agents = (room && room.agents) || [];
    for (var i = 0; i < agents.length; i += 1) {
      if (agents[i].key === key && agents[i].role) return agents[i].role;
    }
    return chatAgentInfo(key).role;
  }

  function chatStatusInfo(status) {
    return CHAT_STATUS_COPY[status] || CHAT_STATUS_COPY.active;
  }

  /* ── 화면 설정: 테마 · 글자체 · 글자 크기 ── */

  var CHAT_THEMES = [
    { key: "sky", label: "카톡 하늘" },
    { key: "dark", label: "다크" },
    { key: "cream", label: "따뜻한 크림" },
    { key: "mint", label: "민트" }
  ];

  var CHAT_FONTS = [
    { key: "gothic", label: "기본 고딕" },
    { key: "gowun", label: "고운돋움" },
    { key: "nanum", label: "나눔명조" },
    { key: "jua", label: "주아체" }
  ];

  var CHAT_SIZES = [13, 15, 16, 18, 20];

  function chatStyleKey(list, key) {
    for (var i = 0; i < list.length; i += 1) {
      if (list[i].key === key) return key;
    }
    return null;
  }

  function chatSizeKey(size) {
    var value = Number(size);
    return CHAT_SIZES.indexOf(value) >= 0 ? value : null;
  }

  // localStorage — 새로고침·다시 열어도 그대로 (이 기기 한정)
  function restoreChatStyle() {
    var style = state.chat.style;
    try {
      var saved = JSON.parse(window.localStorage.getItem(KEY_CHAT_STYLE) || "null");
      if (saved && typeof saved === "object") {
        var theme = chatStyleKey(CHAT_THEMES, saved.theme);
        var font = chatStyleKey(CHAT_FONTS, saved.font);
        var size = chatSizeKey(saved.size);
        if (theme) style.theme = theme;
        if (font) style.font = font;
        if (size) style.size = size;
      }
    } catch (error) {
      /* ignore */
    }
  }

  function persistChatStyle() {
    try {
      window.localStorage.setItem(KEY_CHAT_STYLE, JSON.stringify(state.chat.style));
    } catch (error) {
      /* ignore */
    }
  }

  function applyChatStyle() {
    var root = els.panelRoom;
    if (!root) return;
    var style = state.chat.style;
    root.setAttribute("data-chat-theme", style.theme);
    root.setAttribute("data-chat-font", style.font);
    root.style.setProperty("--chat-size", style.size + "px");
    renderChatStyleOptions();
  }

  function renderChatStyleOptions() {
    var style = state.chat.style;
    if (els.chatThemeOptions) {
      Array.prototype.forEach.call(els.chatThemeOptions.querySelectorAll("[data-chat-theme]"), function (button) {
        var on = button.dataset.chatTheme === style.theme;
        button.classList.toggle("is-active", on);
        button.setAttribute("aria-checked", on ? "true" : "false");
      });
    }
    if (els.chatFontOptions) {
      Array.prototype.forEach.call(els.chatFontOptions.querySelectorAll("[data-chat-font]"), function (button) {
        var on = button.dataset.chatFont === style.font;
        button.classList.toggle("is-active", on);
        button.setAttribute("aria-checked", on ? "true" : "false");
      });
    }
    if (els.chatSizeSteps) {
      Array.prototype.forEach.call(els.chatSizeSteps.querySelectorAll("[data-chat-size]"), function (button) {
        var on = Number(button.dataset.chatSize) === style.size;
        button.classList.toggle("is-active", on);
        button.setAttribute("aria-checked", on ? "true" : "false");
      });
    }
    if (els.chatSizeValue) els.chatSizeValue.textContent = style.size + "px";
    if (els.chatSizeDown) els.chatSizeDown.disabled = style.size === CHAT_SIZES[0];
    if (els.chatSizeUp) els.chatSizeUp.disabled = style.size === CHAT_SIZES[CHAT_SIZES.length - 1];
  }

  function setChatTheme(key) {
    var theme = chatStyleKey(CHAT_THEMES, key);
    if (!theme) return;
    state.chat.style.theme = theme;
    persistChatStyle();
    applyChatStyle();
  }

  function setChatFont(key) {
    var font = chatStyleKey(CHAT_FONTS, key);
    if (!font) return;
    state.chat.style.font = font;
    persistChatStyle();
    applyChatStyle();
  }

  function setChatSize(size) {
    var value = chatSizeKey(size);
    if (!value) return;
    state.chat.style.size = value;
    persistChatStyle();
    applyChatStyle();
  }

  function stepChatSize(direction) {
    var index = CHAT_SIZES.indexOf(state.chat.style.size);
    if (index < 0) index = 1;
    var next = index + (direction > 0 ? 1 : -1);
    if (next < 0 || next >= CHAT_SIZES.length) return;
    setChatSize(CHAT_SIZES[next]);
  }

  /* ── 환경 설정 저장 ── */

  function restoreChatPrefs() {
    try {
      var members = JSON.parse(sessionStorage.getItem(KEY_CHAT_MEMBERS) || "null");
      if (members && typeof members === "object") {
        for (var i = 0; i < CHAT_AGENTS.length; i += 1) {
          var key = CHAT_AGENTS[i].key;
          if (typeof members[key] === "boolean") state.chat.members[key] = members[key];
        }
      }
      var roles = JSON.parse(sessionStorage.getItem(KEY_CHAT_ROLES) || "null");
      if (roles && typeof roles === "object") state.chat.roles = roles;
      var roomId = sessionStorage.getItem(KEY_CHAT_ROOM);
      if (roomId) state.chat.roomId = roomId;
    } catch (error) {
      /* ignore */
    }
  }

  function persistChatPrefs() {
    try {
      sessionStorage.setItem(KEY_CHAT_MEMBERS, JSON.stringify(state.chat.members));
      sessionStorage.setItem(KEY_CHAT_ROLES, JSON.stringify(state.chat.roles));
      if (state.chat.roomId) sessionStorage.setItem(KEY_CHAT_ROOM, state.chat.roomId);
      else sessionStorage.removeItem(KEY_CHAT_ROOM);
    } catch (error) {
      /* ignore */
    }
  }

  function selectedChatMembers() {
    var out = [];
    for (var i = 0; i < CHAT_AGENTS.length; i += 1) {
      if (state.chat.members[CHAT_AGENTS[i].key] !== false) out.push(CHAT_AGENTS[i].key);
    }
    return out;
  }

  function chatRoleValue(key) {
    var raw = state.chat.roles[key];
    if (typeof raw === "string" && raw.trim()) return raw;
    return chatAgentInfo(key).role;
  }

  /* ── 2A. 새 단톡방(바로 선톡) · 지난 단톡방 ── */

  function setChatAdvanced(open) {
    state.chat.advanced = Boolean(open);
    if (els.chatAdvanced) els.chatAdvanced.hidden = !state.chat.advanced;
    if (els.chatAdvancedToggle) {
      els.chatAdvancedToggle.textContent = state.chat.advanced
        ? "− 미션·역할 접기"
        : "+ 미션·역할 정하기";
      els.chatAdvancedToggle.setAttribute("aria-expanded", state.chat.advanced ? "true" : "false");
    }
    if (state.chat.advanced && els.chatQuickInput && els.chatQuickInput.scrollIntoView) {
      // 패널을 펼쳐도 첫 선톡 입력창이 화면 안에 남게 한다.
      window.setTimeout(function () {
        if (els.chatQuickInput && els.chatQuickInput.scrollIntoView) {
          els.chatQuickInput.scrollIntoView({ block: "nearest", behavior: "smooth" });
        }
      }, 30);
    }
  }

  function renderRoleRows(wrap, keys, valueFor, dataKey) {
    if (!wrap) return;
    wrap.textContent = "";
    keys.forEach(function (key) {
      var info = chatAgentInfo(key);
      var row = create("label", "chat-role-row");
      var who = create("span", "chat-role-who");
      who.appendChild(create("span", "chat-role-emoji", info.emoji));
      who.appendChild(create("span", "chat-role-name", info.label));
      row.appendChild(who);
      var input = create("input", "chat-role-input");
      input.type = "text";
      input.maxLength = 60;
      input.setAttribute(dataKey, key);
      input.value = valueFor(key) || "";
      input.placeholder = info.role;
      input.setAttribute("aria-label", info.label + " 역할");
      row.appendChild(input);
      wrap.appendChild(row);
    });
  }

  function renderChatCreate() {
    if (!els.chatMembers) return;
    Array.prototype.forEach.call(els.chatMembers.querySelectorAll(".agent-chip"), function (button) {
      var on = state.chat.members[button.dataset.chatAgent] !== false;
      button.classList.toggle("is-on", on);
      button.setAttribute("aria-checked", on ? "true" : "false");
    });
    var keys = selectedChatMembers();
    els.chatMemberCount.textContent = keys.length + "명 선택";
    renderRoleRows(els.chatRoleList, keys, chatRoleValue, "data-chat-role-input");
    renderQuickTargets();

    var picked = quickTargetKeys();
    if (!keys.length) {
      els.chatQuickHint.textContent = "참여 멤버를 한 명 이상 골라 주세요.";
    } else if (picked) {
      els.chatQuickHint.textContent =
        picked
          .map(function (key) {
            return "@" + chatShortName(chatAgentInfo(key).label);
          })
          .join(" ") + "에게 첫 선톡을 보내고 새 단톡방을 열어요.";
    } else {
      els.chatQuickHint.textContent =
        keys.length + "명 전원에게 첫 선톡을 보내고 새 단톡방을 열어요.";
    }
    els.chatQuickSend.disabled = keys.length === 0 || state.chat.busy;
  }

  function toggleChatMember(key) {
    if (!Object.prototype.hasOwnProperty.call(state.chat.members, key)) return;
    state.chat.members[key] = state.chat.members[key] === false;
    persistChatPrefs();
    renderChatCreate();
  }

  function quickTargetKeys() {
    var members = selectedChatMembers();
    var picked = state.chat.quickTargets;
    if (!picked || !picked.length) return null;
    var valid = picked.filter(function (key) {
      return members.indexOf(key) >= 0;
    });
    return valid.length ? valid : null;
  }

  function renderQuickTargets() {
    if (!els.chatQuickTargetMembers) return;
    var keys = selectedChatMembers();
    var picked = quickTargetKeys();
    els.chatQuickTargetAll.classList.toggle("is-active", !picked);
    els.chatQuickTargetAll.setAttribute("aria-checked", !picked ? "true" : "false");
    els.chatQuickTargetAll.textContent = "참여자 전원 (" + keys.length + ")";

    var wrap = els.chatQuickTargetMembers;
    wrap.textContent = "";
    keys.forEach(function (key) {
      var info = chatAgentInfo(key);
      var on = Boolean(picked && picked.indexOf(key) >= 0);
      var button = create("button", "target-chip" + (on ? " is-active" : ""));
      button.type = "button";
      button.dataset.chatTarget = key;
      button.setAttribute("role", "checkbox");
      button.setAttribute("aria-checked", on ? "true" : "false");
      button.appendChild(create("span", "target-chip-emoji", info.emoji));
      button.appendChild(create("span", "", "@" + chatShortName(info.label)));
      wrap.appendChild(button);
    });
  }

  function toggleQuickTarget(key) {
    var members = selectedChatMembers();
    if (key === "all") {
      state.chat.quickTargets = null;
    } else {
      var current = quickTargetKeys();
      if (!current) {
        // 전원 상태에서 한 명을 누르면 그 한 명만 부른다.
        state.chat.quickTargets = [key];
      } else {
        var index = current.indexOf(key);
        if (index >= 0) current.splice(index, 1);
        else current.push(key);
        var all =
          members.length > 0 &&
          members.every(function (member) {
            return current.indexOf(member) >= 0;
          });
        state.chat.quickTargets = !current.length || all ? null : current;
      }
    }
    renderChatCreate();
  }

  function sendQuickMessage(event) {
    if (event && event.preventDefault) event.preventDefault();
    var keys = selectedChatMembers();
    var text = els.chatQuickInput.value.trim();
    if (!keys.length) {
      toast("참여 멤버를 한 명 이상 골라 주세요");
      return;
    }
    if (!text) {
      toast("하고 싶은 말을 먼저 적어 주세요");
      els.chatQuickInput.focus();
      return;
    }
    if (state.chat.busy) return;

    var roles = {};
    keys.forEach(function (key) {
      var value = chatRoleValue(key).trim();
      if (value) roles[key] = value;
    });
    var payload = { agents: keys, roles: roles, queue_mission: false };
    var mission = els.chatMission.value.trim();
    var title = els.chatTitle.value.trim();
    if (mission) payload.mission = mission;
    if (title) payload.title = title;
    var targets = quickTargetKeys();

    state.chat.busy = true;
    els.chatQuickSend.disabled = true;
    setStatus(els.chatCreateStatus, "새 단톡방을 여는 중…");
    api("/api/chatroom/rooms", { method: "POST", body: payload })
      .then(function (data) {
        var room = data && data.room;
        if (!room) throw new ApiError(0, { error: "room_missing" });
        state.chat.roomId = room.id;
        state.chat.room = room;
        state.chat.signature = roomSignature(room);
        state.chat.targets = targets;
        state.chat.forceScroll = true;
        persistChatPrefs();
        setStatus(els.chatCreateStatus, null);
        setChatAdvanced(false);
        return postRoomMessage(room, text, targets);
      })
      .then(function () {
        els.chatQuickInput.value = "";
        els.chatTitle.value = "";
        els.chatMission.value = "";
        setChatView("room");
        renderChatRoom();
        if (els.chatMessages) els.chatMessages.scrollTop = els.chatMessages.scrollHeight;
        updateChatBadge();
        startChatPoll();
        toast(
          "새 단톡방을 열었어요 · " +
            ((state.chat.room && state.chat.room.agents) || []).length +
            "명에게 첫 선톡을 보냈어요"
        );
        loadChatRooms({ silent: true });
      })
      .catch(function (error) {
        setStatus(els.chatCreateStatus, null);
        reportError(error);
        // 방은 열렸는데 첫 선톡만 실패한 경우 — 방으로 들어가 다시 보낼 수 있게 한다.
        if (state.chat.room) {
          setChatView("room");
          renderChatRoom();
          updateChatBadge();
          startChatPoll();
          loadChatRooms({ silent: true });
        }
      })
      .then(function () {
        state.chat.busy = false;
        renderChatCreate();
        if (state.chat.room && state.chat.view === "room") renderChatRoom();
      });
  }

  function loadChatRooms(options) {
    var opts = options || {};
    if (!state.session && !state.started) return Promise.resolve([]);
    return api("/api/chatroom/rooms?limit=20")
      .then(function (data) {
        state.chat.rooms = (data && data.rooms) || [];
        state.chat.roomsLoaded = true;
        renderChatHistory();
        updateChatBadge();
        return state.chat.rooms;
      })
      .catch(function (error) {
        if (!opts.silent) reportError(error);
        return [];
      });
  }

  function renderChatHistory() {
    var list = els.chatHistoryList;
    if (!list) return;
    list.textContent = "";
    if (els.chatHistorySync) {
      els.chatHistorySync.textContent = state.chat.roomsLoaded
        ? "마지막 확인 " + clockText(new Date())
        : "";
    }
    if (!state.chat.rooms.length) {
      list.appendChild(
        create("p", "history-empty", "아직 연 단톡방이 없어요. 위에 하고 싶은 말을 적어 첫 단톡방을 열어 보세요.")
      );
      return;
    }
    var fragment = document.createDocumentFragment();
    state.chat.rooms.forEach(function (room) {
      var agents = room.agents || [];
      var item = create("button", "ct-item");
      item.type = "button";
      item.dataset.roomId = room.id;

      // 원형 그룹 아이콘 — 참여 멤버 최대 4명 이모지를 2x2로
      var ava = create(
        "span",
        "ct-ava" + (agents.length <= 1 ? " ct-ava--one" : agents.length === 2 ? " ct-ava--two" : "")
      );
      ava.setAttribute("aria-hidden", "true");
      var shown = agents.slice(0, 4);
      if (!shown.length) ava.appendChild(create("span", "", "💬"));
      shown.forEach(function (agent) {
        var info = chatAgentInfo(agent.key);
        ava.appendChild(create("span", "", agent.emoji || info.emoji));
      });
      item.appendChild(ava);

      var main = create("span", "ct-main");
      var top = create("span", "ct-top");
      top.appendChild(create("span", "ct-title", room.title || room.mission || "단톡방"));
      top.appendChild(create("span", "ct-count", agents.length + ""));
      var stamp = room.updated_at || room.created_at;
      top.appendChild(create("span", "ct-time", stamp ? chatTime(stamp) : ""));
      main.appendChild(top);

      var bottom = create("span", "ct-bottom");
      var preview = "…";
      var last = room.last_message;
      if (last) {
        var text = String(last.text || "").replace(/\s+/g, " ").trim();
        var who = last.kind === "user" ? "나" : last.label || chatAgentInfo(last.agent).label || "";
        if (last.status === "pending") text = "답변 대기 중…";
        if (last.status === "stopped") text = "답변이 취소됐어요";
        if (!text) text = "…";
        if (text.length > 80) text = text.slice(0, 80) + "…";
        preview = (who ? who + ": " : "") + text;
      }
      bottom.appendChild(create("span", "ct-preview", preview));
      if (room.status && room.status !== "active") {
        bottom.appendChild(create("span", "ct-status", chatStatusInfo(room.status).label));
      }
      if (Number(room.pending_count) > 0) {
        bottom.appendChild(create("span", "ct-pending", String(room.pending_count)));
      }
      main.appendChild(bottom);
      item.appendChild(main);
      fragment.appendChild(item);
    });
    list.appendChild(fragment);
  }

  /* ── 2B. 단톡방 대화 화면 ── */

  function roomSignature(room) {
    if (!room) return "";
    var messages = (room.messages || []).map(function (msg) {
      return [msg.id, msg.kind, msg.status || "", String(msg.text || "").length].join(":");
    });
    return [room.id, room.status, room.round, room.pending_count || 0, room.title, messages.join("|")].join("~");
  }

  function setChatView(view) {
    state.chat.view = view === "room" ? "room" : "home";
    els.chatHome.hidden = state.chat.view !== "home";
    els.chatRoomEl.hidden = state.chat.view !== "room";
    // 카톡처럼 — 대화 화면에서는 앱 상단바·탭을 숨겨 390px 화면을 대화에 쓴다.
    if (els.dashboardEl) {
      els.dashboardEl.classList.toggle("is-chat-focus", state.chat.view === "room");
    }
    if (state.chat.view === "home") {
      stopChatPoll();
      closeChatSheet();
    }
  }

  function enterChatTab() {
    if (state.chat.roomId) {
      setChatView("room");
      renderChatRoom();
      loadChatRoom({ force: true });
      startChatPoll();
    } else {
      setChatView("home");
      renderChatCreate();
      loadChatRooms();
    }
  }

  function leaveChatTab() {
    stopChatPoll();
  }

  function startChatPoll() {
    stopChatPoll();
    state.chat.pollTimer = window.setInterval(function () {
      if (state.tab === "room" && state.chat.view === "room" && state.chat.roomId) {
        loadChatRoom({ silent: true });
      }
    }, CHAT_POLL_MS);
  }

  function stopChatPoll() {
    if (state.chat.pollTimer) window.clearInterval(state.chat.pollTimer);
    state.chat.pollTimer = null;
  }

  function openChatRoom(roomId) {
    state.chat.roomId = roomId;
    state.chat.room = null;
    state.chat.signature = "";
    state.chat.targets = null;
    state.chat.atOpen = false;
    state.chat.forceScroll = true;
    closeChatSheet();
    persistChatPrefs();
    setChatView("room");
    renderChatRoom();
    loadChatRoom({ force: true });
    startChatPoll();
  }

  function backToChatHome() {
    state.chat.roomId = null;
    state.chat.room = null;
    state.chat.signature = "";
    state.chat.quickTargets = null;
    state.chat.atOpen = false;
    closeChatSheet();
    persistChatPrefs();
    setChatView("home");
    loadChatRooms({ silent: true });
    renderChatCreate();
  }

  function beginNewChat() {
    backToChatHome();
    setChatAdvanced(state.chat.advanced);
    if (els.chatQuickInput) {
      els.chatQuickInput.focus();
    }
  }

  /* ── 시트(≡ 메뉴 · ⚙️ 미션·역할 · 🎨 화면 설정) ── */

  function openChatSheet(name) {
    var next = name === "menu" || name === "settings" || name === "style" ? name : null;
    state.chat.sheet = next;
    state.chat.settingsOpen = next === "settings";
    if (els.chatScrim) els.chatScrim.hidden = !next;
    if (els.chatMenuSheet) els.chatMenuSheet.hidden = next !== "menu";
    if (els.chatSettings) els.chatSettings.hidden = next !== "settings";
    if (els.chatStyleSheet) els.chatStyleSheet.hidden = next !== "style";
    if (els.chatMenuBtn) els.chatMenuBtn.setAttribute("aria-expanded", next === "menu" ? "true" : "false");
    if (els.chatStyleBtn) els.chatStyleBtn.setAttribute("aria-expanded", next === "style" ? "true" : "false");
    if (els.chatSettingsBtn) {
      els.chatSettingsBtn.setAttribute("aria-expanded", next === "settings" ? "true" : "false");
    }
    if (next === "settings") fillChatSettings();
    if (next === "style") renderChatStyleOptions();
    if (next && state.chat.room) renderChatHeader(state.chat.room);
  }

  function closeChatSheet() {
    if (state.chat.sheet) openChatSheet(null);
  }

  function toggleChatSheet(name) {
    openChatSheet(state.chat.sheet === name ? null : name);
  }

  // ≡ 메뉴에서도 화면 설정을 열 수 있게
  function openChatStyleFromMenu() {
    openChatSheet("style");
  }

  function setChatSettings(open) {
    if (open) openChatSheet("settings");
    else if (state.chat.sheet === "settings") openChatSheet(null);
  }

  function fillChatSettings() {
    var room = state.chat.room;
    if (!room || !els.chatSettings) return;
    els.chatSettingsTitle.value = room.title || "";
    els.chatSettingsMission.value = room.mission || "";
    state.chat.settingsRoles = {};
    var keys = (room.agents || []).map(function (agent) {
      return agent.key;
    });
    keys.forEach(function (key) {
      state.chat.settingsRoles[key] = chatRoleFor(room, key);
    });
    renderRoleRows(
      els.chatSettingsRoles,
      keys,
      function (key) {
        return state.chat.settingsRoles[key] || "";
      },
      "data-chat-settings-role"
    );
  }

  function saveChatSettings() {
    var room = state.chat.room;
    if (!room || state.chat.busy) return;
    var roles = {};
    (room.agents || []).forEach(function (agent) {
      var value = (state.chat.settingsRoles[agent.key] || "").trim();
      if (value) roles[agent.key] = value;
    });
    state.chat.busy = true;
    if (els.chatSettingsSave) els.chatSettingsSave.disabled = true;
    setStatus(els.chatSettingsStatus, "방 설정을 저장하는 중…");
    api("/api/chatroom/rooms/" + encodeURIComponent(room.id) + "/settings", {
      method: "POST",
      body: {
        title: els.chatSettingsTitle.value.trim(),
        mission: els.chatSettingsMission.value.trim(),
        roles: roles
      }
    })
      .then(function (data) {
        if (data && data.room) {
          state.chat.room = data.room;
          state.chat.signature = roomSignature(data.room);
        }
        setStatus(els.chatSettingsStatus, null);
        setChatSettings(false);
        renderChatRoom();
        updateChatBadge();
        loadChatRooms({ silent: true });
        toast("방 설정을 저장했어요");
      })
      .catch(function (error) {
        setStatus(els.chatSettingsStatus, null);
        reportError(error);
      })
      .then(function () {
        state.chat.busy = false;
        if (els.chatSettingsSave) els.chatSettingsSave.disabled = false;
        if (state.chat.room) renderChatRoom();
      });
  }

  function loadChatRoom(options) {
    var opts = options || {};
    var roomId = state.chat.roomId;
    if (!roomId) return Promise.resolve(null);
    return api("/api/chatroom/rooms/" + encodeURIComponent(roomId))
      .then(function (data) {
        if (state.chat.roomId !== roomId) return null;
        var room = data && data.room;
        if (!room) return null;
        var signature = roomSignature(room);
        var changed = signature !== state.chat.signature;
        state.chat.room = room;
        state.chat.signature = signature;
        if (changed || opts.force) renderChatRoom();
        updateChatBadge();
        return room;
      })
      .catch(function (error) {
        if (error && error.status === 404) {
          toast("이 단톡방을 찾을 수 없어요");
          backToChatHome();
          return null;
        }
        if (!opts.silent) reportError(error);
        setStatus(els.chatStatus, "서버에 연결하지 못했어요 · 잠시 뒤 다시 확인해요");
        return null;
      });
  }

  function updateChatBadge() {
    if (!els.roomBadge) return;
    var pending = 0;
    if (state.chat.room && state.chat.view === "room") {
      pending = Number(state.chat.room.pending_count) || 0;
    } else {
      state.chat.rooms.forEach(function (room) {
        pending += Number(room.pending_count) || 0;
      });
    }
    if (pending > 0) {
      els.roomBadge.textContent = String(pending);
      els.roomBadge.hidden = false;
    } else {
      els.roomBadge.hidden = true;
    }
  }

  function chatTargetKeys(room) {
    var members = (room.agents || []).map(function (agent) {
      return agent.key;
    });
    var picked = state.chat.targets;
    if (!picked || !picked.length) return null;
    var valid = picked.filter(function (key) {
      return members.indexOf(key) >= 0;
    });
    return valid.length ? valid : null;
  }

  function renderChatTargets(room) {
    var members = room.agents || [];
    var picked = chatTargetKeys(room);
    els.chatTargetAll.classList.toggle("is-active", !picked);
    els.chatTargetAll.setAttribute("aria-checked", !picked ? "true" : "false");
    els.chatTargetAll.textContent = "참여자 전원 (" + members.length + ")";

    var wrap = els.chatTargetMembers;
    wrap.textContent = "";
    members.forEach(function (agent) {
      var info = chatAgentInfo(agent.key);
      var on = Boolean(picked && picked.indexOf(agent.key) >= 0);
      var button = create("button", "target-chip" + (on ? " is-active" : ""));
      button.type = "button";
      button.dataset.chatTarget = agent.key;
      button.setAttribute("role", "checkbox");
      button.setAttribute("aria-checked", on ? "true" : "false");
      button.appendChild(create("span", "target-chip-emoji", agent.emoji || info.emoji));
      button.appendChild(create("span", "", "@" + chatShortName(info.label)));
      wrap.appendChild(button);
    });
  }

  function toggleChatTarget(key) {
    var room = state.chat.room;
    if (!room) return;
    var members = (room.agents || []).map(function (agent) {
      return agent.key;
    });
    if (key === "all") {
      state.chat.targets = null;
    } else {
      var current = chatTargetKeys(room);
      if (!current) {
        // 전원 선택 상태에서 한 명을 누르면 그 한 명만 부른다.
        state.chat.targets = [key];
      } else {
        var index = current.indexOf(key);
        if (index >= 0) current.splice(index, 1);
        else current.push(key);
        var all = members.length > 0 && members.every(function (member) {
          return current.indexOf(member) >= 0;
        });
        state.chat.targets = !current.length || all ? null : current;
      }
    }
    renderChatTargets(room);
    updateChatHint();
  }

  function updateChatHint() {
    var room = state.chat.room;
    if (!room) return;
    var closing = room.status === "closing";
    els.chatInput.disabled = closing;
    els.chatSend.disabled = closing || state.chat.busy;
    var picked = chatTargetKeys(room);
    var names = (picked || []).map(function (key) {
      return "@" + chatShortName(chatAgentInfo(key).label);
    });
    if (closing) {
      els.chatInput.placeholder = "최종 정리 중…";
    } else if (!picked) {
      els.chatInput.placeholder = "메시지를 입력하세요";
    } else {
      els.chatInput.placeholder =
        names.length === 1 ? names[0] + "에게 메시지" : "선택한 멤버에게 메시지";
    }
    if (els.chatAtBtn) {
      els.chatAtBtn.classList.toggle("is-on", Boolean(picked) || state.chat.atOpen);
    }
    if (els.chatTargetIndicator) {
      if (!picked) {
        els.chatTargetIndicator.hidden = true;
        els.chatTargetIndicator.textContent = "";
      } else {
        els.chatTargetIndicator.hidden = false;
        els.chatTargetIndicator.textContent = names.join(" ") + "에게 보내기";
      }
    }
  }

  function toggleAtBar(open) {
    var next = open === undefined ? !state.chat.atOpen : Boolean(open);
    state.chat.atOpen = next;
    if (els.chatTargets) els.chatTargets.hidden = !next;
    if (els.chatAtBtn) els.chatAtBtn.setAttribute("aria-expanded", next ? "true" : "false");
    if (next && state.chat.room) renderChatTargets(state.chat.room);
    updateChatHint();
  }

  function renderChatHeader(room) {
    els.chatRoomTitle.textContent = room.title || room.mission || "단톡방";
    els.chatRoomCount.textContent = (room.agents || []).length + "명";
    var status = chatStatusInfo(room.status);
    els.chatRoomStatusPill.textContent = status.label;
    els.chatRoomStatusPill.className = "cr-status is-" + (room.status || "active");

    // 미션이 있으면 헤더 아래 아주 얇은 1줄 배너
    if (room.mission) {
      els.chatRoomMission.hidden = false;
      els.chatRoomMission.textContent = "🎯 " + room.mission;
      els.chatRoomMission.title = room.mission;
    } else {
      els.chatRoomMission.hidden = true;
      els.chatRoomMission.textContent = "";
      els.chatRoomMission.removeAttribute("title");
    }

    var members = els.chatRoomMembers;
    members.textContent = "";
    (room.agents || []).forEach(function (agent) {
      var info = chatAgentInfo(agent.key);
      var chip = create("span", "chat-member-badge");
      chip.appendChild(create("span", "chat-member-emoji", agent.emoji || info.emoji));
      chip.appendChild(create("span", "chat-member-name", agent.label || info.label));
      var role = chatRoleFor(room, agent.key);
      if (role) chip.appendChild(create("span", "chat-member-role", role));
      members.appendChild(chip);
    });

    var pending = Number(room.pending_count) || 0;
    var active = room.status === "active";
    els.chatRoundBtn.disabled = state.chat.busy || !active;
    els.chatFinishBtn.disabled = state.chat.busy || !active;
    if (els.chatSettingsBtn) els.chatSettingsBtn.disabled = state.chat.busy;
    if (els.chatNewBtn) els.chatNewBtn.disabled = state.chat.busy;
    els.chatFinishBtn.textContent =
      room.status === "closing"
        ? "🏁 정리 중…"
        : room.status === "closed"
          ? "🏁 정리 완료"
          : "🏁 정리하고 끝내기";
    els.chatRoundBtn.textContent =
      "🔄 한 라운드 더" + (Number(room.round) > 1 ? " (라운드 " + room.round + ")" : "");
    els.chatStopBtn.hidden = !(pending > 0 || room.status === "closing");
    els.chatStopBtn.disabled = state.chat.busy;
  }

  function chatMessageNode(msg, room, prev) {
    if (msg.kind === "system") {
      var systemRow = create("div", "cr-system");
      systemRow.appendChild(create("span", "cr-system-pill", msg.text || ""));
      return systemRow;
    }
    if (msg.kind === "user") {
      var meRow = create("div", "cr-row cr-row--me");
      var meStack = create("div", "cr-stack");
      var meLine = create("div", "cr-line");
      if (msg.created_at) meLine.appendChild(create("span", "cr-time", chatTime(msg.created_at)));
      meLine.appendChild(create("div", "cr-bubble cr-bubble--me", msg.text || ""));
      meStack.appendChild(meLine);
      meRow.appendChild(meStack);
      return meRow;
    }

    var agentKey = msg.agent || "pickle";
    var info = chatAgentInfo(agentKey);
    var isFinal = msg.kind === "final";
    // 같은 사람이 이어서 말하면 아바타·이름을 반복하지 않는다 (카톡 방식)
    var cont =
      Boolean(prev) &&
      prev.kind !== "user" &&
      prev.kind !== "system" &&
      (prev.agent || "pickle") === agentKey;

    var row = create("div", "cr-row cr-row--ai" + (cont ? " cr-row--cont" : ""));
    var avatar = create("div", "cr-avatar", msg.emoji || info.emoji);
    avatar.setAttribute("aria-hidden", "true");
    var body = create("div", "cr-stack");

    var name = create("div", "cr-name");
    name.appendChild(create("span", "cr-name-text", msg.label || info.label));
    var role = msg.role || chatRoleFor(room, agentKey);
    if (isFinal) name.appendChild(create("span", "cr-role", "🏁 최종 정리"));
    else if (role) name.appendChild(create("span", "cr-role", role));
    body.appendChild(name);

    var line = create("div", "cr-line");
    if (msg.status === "pending") {
      var typing = create("div", "typing");
      var dots = create("span", "dots");
      dots.appendChild(create("span"));
      dots.appendChild(create("span"));
      dots.appendChild(create("span"));
      typing.appendChild(dots);
      typing.appendChild(
        create("span", "", isFinal ? "최종 정리를 쓰고 있어요" : "내 역할로 답을 준비하고 있어요")
      );
      line.appendChild(typing);
    } else if (msg.status === "stopped") {
      line.appendChild(create("div", "cr-bubble cr-bubble--stopped", "⏹ 답변을 기다리지 않고 취소했어요"));
    } else {
      line.appendChild(
        create("div", isFinal ? "cr-bubble cr-bubble--final" : "cr-bubble", msg.text || "(빈 답변)")
      );
      if (msg.created_at) line.appendChild(create("span", "cr-time", chatTime(msg.created_at)));
    }
    body.appendChild(line);
    row.appendChild(avatar);
    row.appendChild(body);
    return row;
  }

  function renderChatRoom() {
    var room = state.chat.room;
    if (!room) {
      els.chatRoomTitle.textContent = "단톡방 불러오는 중…";
      els.chatRoomCount.textContent = "";
      els.chatRoomMembers.textContent = "";
      return;
    }
    renderChatHeader(room);
    renderChatTargets(room);
    if (els.chatTargets) els.chatTargets.hidden = !state.chat.atOpen;
    updateChatHint();

    var box = els.chatMessages;
    var atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 140;
    box.textContent = "";
    var messages = room.messages || [];
    if (!messages.length) {
      var empty = create("div", "empty-state");
      empty.appendChild(create("span", "emoji", "💬"));
      empty.appendChild(create("p", "", "아직 대화가 없어요. 아래에서 첫 메시지를 보내 보세요."));
      box.appendChild(empty);
      return;
    }
    var fragment = document.createDocumentFragment();
    var prev = null;
    messages.forEach(function (msg) {
      if (msg && msg.id) {
        fragment.appendChild(chatMessageNode(msg, room, prev));
        prev = msg;
      }
    });
    box.appendChild(fragment);
    if (atBottom || state.chat.forceScroll) {
      box.scrollTop = box.scrollHeight;
      state.chat.forceScroll = false;
    }
  }

  function postRoomMessage(room, text, targets) {
    var payload = { message: text };
    if (targets) payload.targets = targets;
    return api("/api/chatroom/rooms/" + encodeURIComponent(room.id) + "/messages", {
      method: "POST",
      body: payload
    }).then(function (data) {
      if (data && data.room) {
        state.chat.room = data.room;
        state.chat.signature = roomSignature(data.room);
        state.chat.forceScroll = true;
      }
      if (state.chat.roomId === room.id) {
        renderChatRoom();
        updateChatBadge();
      }
      return data;
    });
  }

  function sendChatMessage(event) {
    if (event && event.preventDefault) event.preventDefault();
    var room = state.chat.room;
    if (!room || state.chat.busy) return;
    if (room.status === "closing") {
      toast("피클이 최종 정리를 쓰고 있어요");
      return;
    }
    var text = els.chatInput.value.trim();
    if (!text) {
      els.chatInput.focus();
      return;
    }
    state.chat.busy = true;
    els.chatSend.disabled = true;
    var picked = chatTargetKeys(room);
    postRoomMessage(room, text, picked)
      .then(function () {
        els.chatInput.value = "";
        return loadChatRooms({ silent: true });
      })
      .catch(function (error) {
        reportError(error);
      })
      .then(function () {
        state.chat.busy = false;
        updateChatHint();
        if (state.chat.room) renderChatRoom();
      });
  }

  function runChatAction(path, busyLabel, successMessage) {
    var room = state.chat.room;
    if (!room || state.chat.busy) return;
    state.chat.busy = true;
    setStatus(els.chatStatus, busyLabel);
    renderChatHeader(room);
    api("/api/chatroom/rooms/" + encodeURIComponent(room.id) + "/" + path, { method: "POST" })
      .then(function (data) {
        if (data && data.room) {
          state.chat.room = data.room;
          state.chat.signature = roomSignature(data.room);
          state.chat.forceScroll = true;
        }
        setStatus(els.chatStatus, null);
        closeChatSheet();
        if (successMessage) toast(successMessage);
        renderChatRoom();
        updateChatBadge();
        loadChatRooms({ silent: true });
      })
      .catch(function (error) {
        setStatus(els.chatStatus, null);
        reportError(error);
        renderChatRoom();
      })
      .then(function () {
        state.chat.busy = false;
        renderChatRoom();
      });
  }

  function nextChatRound() {
    runChatAction("next-round", "한 라운드 더 의견을 받는 중…", "한 라운드 더 의견을 요청했어요");
  }

  function finishChatRoom() {
    runChatAction("finish", "피클에게 최종 정리를 맡기는 중…", "피클에게 최종 정리를 맡겼어요");
  }

  function stopChatRoom() {
    runChatAction("stop", "대기 중인 답변을 취소하는 중…", "대기 중인 답변을 취소했어요");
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

    els.chatMembers.addEventListener("click", function (event) {
      var button = event.target.closest("[data-chat-agent]");
      if (!button || !button.dataset.chatAgent) return;
      toggleChatMember(button.dataset.chatAgent);
    });

    els.chatRoleList.addEventListener("input", function (event) {
      var input = event.target.closest("[data-chat-role-input]");
      if (!input) return;
      state.chat.roles[input.dataset.chatRoleInput] = input.value;
      persistChatPrefs();
    });

    els.chatCreateForm.addEventListener("submit", sendQuickMessage);
    els.chatQuickInput.addEventListener("keydown", function (event) {
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        sendQuickMessage(event);
      }
    });
    els.chatAdvancedToggle.addEventListener("click", function () {
      setChatAdvanced(!state.chat.advanced);
    });
    els.chatQuickTargets.addEventListener("click", function (event) {
      var button = event.target.closest("[data-chat-target]");
      if (!button) return;
      toggleQuickTarget(button.dataset.chatTarget);
    });
    els.chatMission.addEventListener("keydown", function (event) {
      if ((event.metaKey || event.ctrlKey) && event.key === "Enter") sendQuickMessage(event);
    });

    els.chatHistoryList.addEventListener("click", function (event) {
      var item = event.target.closest("[data-room-id]");
      if (item && item.dataset.roomId) openChatRoom(item.dataset.roomId);
    });

    els.chatBackBtn.addEventListener("click", backToChatHome);
    els.chatNewBtn.addEventListener("click", beginNewChat);
    els.chatSettingsBtn.addEventListener("click", function () {
      setChatSettings(!state.chat.settingsOpen);
    });
    els.chatSettingsCancel.addEventListener("click", function () {
      setChatSettings(false);
    });
    els.chatSettingsSave.addEventListener("click", saveChatSettings);
    els.chatSettingsRoles.addEventListener("input", function (event) {
      var input = event.target.closest("[data-chat-settings-role]");
      if (!input) return;
      state.chat.settingsRoles[input.dataset.chatSettingsRole] = input.value;
    });
    els.chatRoundBtn.addEventListener("click", nextChatRound);
    els.chatFinishBtn.addEventListener("click", finishChatRoom);
    els.chatStopBtn.addEventListener("click", stopChatRoom);

    // ≡ メニュー · Aa 画面設定 시트
    if (els.chatMenuBtn) {
      els.chatMenuBtn.addEventListener("click", function () {
        toggleChatSheet("menu");
      });
    }
    if (els.chatStyleBtn) {
      els.chatStyleBtn.addEventListener("click", function () {
        toggleChatSheet("style");
      });
    }
    if (els.chatMenuClose) els.chatMenuClose.addEventListener("click", closeChatSheet);
    if (els.chatStyleMenuBtn) els.chatStyleMenuBtn.addEventListener("click", openChatStyleFromMenu);
    if (els.chatStyleClose) els.chatStyleClose.addEventListener("click", closeChatSheet);
    if (els.chatScrim) els.chatScrim.addEventListener("click", closeChatSheet);
    if (els.chatStyleSheet) {
      els.chatStyleSheet.addEventListener("click", function (event) {
        // #tab-room 자체도 data-chat-* 속성을 가지므로 시트 안 버튼만 정확히 집는다.
        var theme = event.target.closest(".cr-theme[data-chat-theme]");
        if (theme) {
          setChatTheme(theme.dataset.chatTheme);
          return;
        }
        var font = event.target.closest(".cr-font[data-chat-font]");
        if (font) {
          setChatFont(font.dataset.chatFont);
          return;
        }
        var size = event.target.closest(".cr-size-step[data-chat-size]");
        if (size) setChatSize(Number(size.dataset.chatSize));
      });
    }
    if (els.chatSizeDown) {
      els.chatSizeDown.addEventListener("click", function () {
        stepChatSize(-1);
      });
    }
    if (els.chatSizeUp) {
      els.chatSizeUp.addEventListener("click", function () {
        stepChatSize(1);
      });
    }

    if (els.chatAtBtn) {
      els.chatAtBtn.addEventListener("click", function () {
        toggleAtBar();
      });
    }

    document.addEventListener("keydown", function (event) {
      if (event.key !== "Escape") return;
      if (state.tab !== "room" || state.chat.view !== "room") return;
      if (state.chat.sheet) closeChatSheet();
      else if (state.chat.atOpen) toggleAtBar(false);
    });

    els.chatTargets.addEventListener("click", function (event) {
      var button = event.target.closest("[data-chat-target]");
      if (!button) return;
      toggleChatTarget(button.dataset.chatTarget);
    });

    els.chatForm.addEventListener("submit", sendChatMessage);
    els.chatInput.addEventListener("keydown", function (event) {
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        sendChatMessage(event);
      }
    });
    // 입력창에 @ 를 치면 대상 칩 바가 열린다.
    els.chatInput.addEventListener("input", function () {
      var value = els.chatInput.value;
      if (!state.chat.atOpen && value.charAt(0) === "@") {
        els.chatInput.value = value.slice(1);
        toggleAtBar(true);
      }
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
        if (state.tab === "room") {
          if (state.chat.roomId && state.chat.view === "room") loadChatRoom({ silent: true });
          else loadChatRooms({ silent: true });
        }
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
    els.roomBadge = el("room-badge");
    els.chatHome = el("chat-home");
    els.chatRoomEl = el("chat-room");
    els.chatMembers = el("chat-members");
    els.chatMemberCount = el("chat-member-count");
    els.chatRoleList = el("chat-role-list");
    els.chatCreateForm = el("chat-quick-form");
    els.chatQuickInput = el("chat-quick-input");
    els.chatQuickSend = el("chat-quick-send");
    els.chatQuickHint = el("chat-quick-hint");
    els.chatQuickTargets = el("chat-quick-targets");
    els.chatQuickTargetAll = el("chat-quick-target-all");
    els.chatQuickTargetMembers = el("chat-quick-target-members");
    els.chatAdvanced = el("chat-advanced");
    els.chatAdvancedToggle = el("chat-advanced-toggle");
    els.chatTitle = el("chat-title");
    els.chatMission = el("chat-mission");
    els.chatCreateStatus = el("chat-create-status");
    els.chatNewBtn = el("chat-new-btn");
    els.chatSettingsBtn = el("chat-settings-btn");
    els.chatSettings = el("chat-settings");
    els.chatMenuBtn = el("chat-menu-btn");
    els.chatMenuSheet = el("chat-menu-sheet");
    els.chatMenuClose = el("chat-menu-close");
    els.chatStyleBtn = el("chat-style-btn");
    els.chatStyleMenuBtn = el("chat-style-menu-btn");
    els.chatStyleSheet = el("chat-style-sheet");
    els.chatStyleClose = el("chat-style-close");
    els.chatScrim = el("chat-scrim");
    els.chatThemeOptions = el("chat-theme-options");
    els.chatFontOptions = el("chat-font-options");
    els.chatSizeSteps = el("chat-size-steps");
    els.chatSizeValue = el("chat-size-value");
    els.chatSizeDown = el("chat-size-down");
    els.chatSizeUp = el("chat-size-up");
    els.chatAtBtn = el("chat-at-btn");
    els.chatTargetIndicator = el("chat-target-indicator");
    els.chatRoomCount = el("chat-room-count");
    els.chatSettingsTitle = el("chat-settings-title");
    els.chatSettingsMission = el("chat-settings-mission");
    els.chatSettingsRoles = el("chat-settings-roles");
    els.chatSettingsSave = el("chat-settings-save");
    els.chatSettingsCancel = el("chat-settings-cancel");
    els.chatSettingsStatus = el("chat-settings-status");
    els.chatHistoryList = el("chat-history-list");
    els.chatHistorySync = el("chat-history-sync");
    els.chatBackBtn = el("chat-back-btn");
    els.chatRoomTitle = el("chat-room-title");
    els.chatRoomMission = el("chat-room-mission");
    els.chatRoomStatusPill = el("chat-room-status-pill");
    els.chatRoomMembers = el("chat-room-members");
    els.chatRoundBtn = el("chat-round-btn");
    els.chatFinishBtn = el("chat-finish-btn");
    els.chatStopBtn = el("chat-stop-btn");
    els.chatMessages = el("chat-messages");
    els.chatTargets = el("chat-targets");
    els.chatTargetAll = el("chat-target-all");
    els.chatTargetMembers = el("chat-target-members");
    els.chatForm = el("chat-form");
    els.chatInput = el("chat-input");
    els.chatSend = el("chat-send");
    els.chatStatus = el("chat-status");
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
