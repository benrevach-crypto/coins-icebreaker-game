import { DEFAULT_QUESTIONS, escapeHtml, assignDerangementTargets, computeEconomyState } from "./game.js";
import { syncService, isFirebaseConfigured, normalizeRoomCode, generateRoomCode } from "./sync.js";

const SESSION_KEY = "bislam_coins_session_v1";
const OFFLINE_KEY = "bislam_coins_offline_v1";

const appState = {
  view: "home", // home | host | join | lobby | play | judge | leaderboard | offline
  roomCode: "",
  role: "guest", // host | player | offline
  playerId: null,
  playerName: "",
  roomData: null,
  questionIdx: 0,
  sidebarOpen: false,
  buySheetOpen: false,
  projectorMode: false,
  judgingIdx: 0,
  connected: true,
  pendingDuplicateName: null,
  offlineState: null
};

let unsubscribeRoom = null;
let tickerTimer = null;
let saveAnswerTimer = null;
let lastToastAnnounced = 0;

function saveSession() {
  try {
    localStorage.setItem(SESSION_KEY, JSON.stringify({
      roomCode: appState.roomCode,
      role: appState.role,
      playerId: appState.playerId,
      playerName: appState.playerName
    }));
  } catch (_) {}
}

function clearSession() {
  try {
    localStorage.removeItem(SESSION_KEY);
  } catch (_) {}
}

function showToast(message) {
  const el = document.getElementById("toast");
  if (!el) return;
  el.textContent = message;
  el.classList.remove("hidden");
  clearTimeout(el._t);
  el._t = setTimeout(() => {
    el.classList.add("hidden");
  }, 3200);
}

function triggerHaptic(pattern = 20) {
  try {
    if (navigator.vibrate) navigator.vibrate(pattern);
  } catch (_) {}
}

function formatSeconds(totalSec) {
  const safe = Math.max(0, Math.floor(totalSec));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function getRemainingSeconds(room) {
  if (!room?.timer) return (room?.settings?.timerMinutes ?? 12) * 60;
  if (room.timer.pausedRemainingSec != null) {
    return Math.max(0, Math.floor(room.timer.pausedRemainingSec));
  }
  const endsAt = Number(room.timer.endsAt || 0);
  const now = syncService.initialized ? syncService.getServerNow() : Date.now();
  return Math.max(0, Math.ceil((endsAt - now) / 1000));
}

function isHost() {
  return appState.role === "host" &&
    appState.roomData?.hostUid &&
    syncService.getUid() === appState.roomData.hostUid;
}

function bindRoomSubscription(code) {
  if (unsubscribeRoom) {
    unsubscribeRoom();
    unsubscribeRoom = null;
  }
  appState.roomCode = code;
  saveSession();

  unsubscribeRoom = syncService.subscribe(
    code,
    (data) => {
      if (!data || data.closed) {
        appState.roomData = null;
        appState.view = "home";
        clearSession();
        showToast("החדר נסגר או אינו פעיל עוד.");
        render();
        return;
      }

      appState.roomData = data;
      const serverPhase = data.phase || "lobby";

      if (appState.role === "player") {
        if (serverPhase === "playing") {
          const me = data.players?.[appState.playerId];
          if (me?.targetId) appState.view = "play";
          else appState.view = "lobby";
        } else if (serverPhase === "judging") {
          appState.view = "judge";
        } else if (serverPhase === "finished") {
          appState.view = "leaderboard";
        } else {
          appState.view = "lobby";
        }
      } else if (appState.role === "host") {
        if (serverPhase === "playing") appState.view = "play";
        else if (serverPhase === "judging") appState.view = "judge";
        else if (serverPhase === "finished") appState.view = "leaderboard";
        else appState.view = "host";
      }

      partialOrFullRender();
    },
    (connected) => {
      appState.connected = connected;
      const banner = document.getElementById("offline-banner");
      if (banner) banner.classList.toggle("hidden", connected);
    }
  );
}

async function createLiveRoom() {
  try {
    await syncService.init();
    const code = generateRoomCode(5);
    const initialRoom = {
      phase: "lobby",
      closed: false,
      settings: {
        questions: [...DEFAULT_QUESTIONS],
        initialCoins: 15,
        timerMinutes: 12
      },
      timer: {
        endsAt: null,
        pausedRemainingSec: null
      },
      players: {},
      answers: {},
      judged: {},
      judgingIdx: 0
    };
    await syncService.createRoom(code, initialRoom);
    appState.role = "host";
    appState.playerId = null;
    appState.questionIdx = 0;
    appState.judgingIdx = 0;
    bindRoomSubscription(code);
  } catch (err) {
    if (String(err.message).includes("FIREBASE_NOT_CONFIGURED")) {
      showToast("יש להגדיר פרטי Firebase בקובץ firebase-config.js עבור חדר חי.");
    } else {
      showToast("שגיאה בפתיחת החדר. בדוק חיבור לאינטרנט.");
    }
  }
}

async function joinLiveRoom(rawCode, rawName, forceClaimPlayerId = null) {
  const code = normalizeRoomCode(rawCode);
  const name = String(rawName || "").trim();
  if (code.length !== 5 || !name) {
    showToast("נא להזין קוד חדר בן 5 תווים ושם מלא.");
    return;
  }

  try {
    await syncService.init();
    const room = await syncService.fetchRoom(code);
    if (!room || room.closed) {
      showToast("לא נמצא חדר פעיל עם הקוד שהוזן.");
      return;
    }

    const playersEntries = Object.entries(room.players || {});
    const duplicateEntry = playersEntries.find(([, p]) => p.name === name);

    if (duplicateEntry && !forceClaimPlayerId && duplicateEntry[0] !== appState.playerId) {
      appState.pendingDuplicateName = { code, name, existingId: duplicateEntry[0] };
      render();
      return;
    }

    const pid = forceClaimPlayerId || appState.playerId || `p_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

    if (!duplicateEntry && room.phase !== "lobby") {
      showToast("המשחק כבר יצא לדרך. הצטרפות למשתתפים חדשים זמינה בלובי לפני השיגור.");
      return;
    }

    const existingPlayer = room.players?.[pid];
    await syncService.joinPlayer(code, pid, {
      name,
      targetId: existingPlayer?.targetId || null,
      coins: existingPlayer?.coins ?? (room.settings?.initialCoins ?? 15)
    });

    appState.role = "player";
    appState.playerId = pid;
    appState.playerName = name;
    appState.pendingDuplicateName = null;
    bindRoomSubscription(code);
  } catch (err) {
    if (String(err.message).includes("FIREBASE_NOT_CONFIGURED")) {
      showToast("Firebase טרם הוגדר. ניתן להשתמש במצב מהיר ללא רשת.");
    } else {
      showToast("לא ניתן להתחבר לחדר כעת.");
    }
  }
}

async function launchRoomGame() {
  if (!isHost() || !appState.roomData) return;
  const playersObj = appState.roomData.players || {};
  const list = Object.entries(playersObj).map(([id, p]) => ({ id, ...p }));
  if (list.length < 2) {
    showToast("נדרשים לפחות 2 משתתפים לשיגור המשחק.");
    return;
  }

  const assigned = assignDerangementTargets(list);
  const updatedPlayers = {};
  assigned.forEach((p) => {
    updatedPlayers[p.id] = {
      ...p,
      coins: appState.roomData.settings.initialCoins
    };
  });

  const timerMinutes = Number(appState.roomData.settings.timerMinutes || 12);
  const endsAt = syncService.getServerNow() + timerMinutes * 60 * 1000;

  await syncService.setValue(appState.roomCode, "players", updatedPlayers);
  await syncService.setValue(appState.roomCode, "answers", {});
  await syncService.setValue(appState.roomCode, "judged", {});
  await syncService.setValue(appState.roomCode, "judgingIdx", 0);
  await syncService.setValue(appState.roomCode, "timer", { endsAt, pausedRemainingSec: null });
  await syncService.setValue(appState.roomCode, "phase", "playing");
  triggerHaptic([30, 40, 30]);
}

async function startJudgingPhase() {
  if (!isHost() || !appState.roomData) return;
  if (appState.roomData.phase === "judging") return;
  await syncService.setValue(appState.roomCode, "judgingIdx", 0);
  await syncService.setValue(appState.roomCode, "phase", "judging");
}

function queueSaveAnswer(qIdx, text, boughtFromId) {
  clearTimeout(saveAnswerTimer);
  saveAnswerTimer = setTimeout(async () => {
    const cleanText = String(text ?? "");
    const payload = {
      text: cleanText,
      boughtFromId: boughtFromId || null
    };

    if (appState.role === "offline" && appState.offlineState) {
      appState.offlineState.answers[qIdx] = payload;
      localStorage.setItem(OFFLINE_KEY, JSON.stringify(appState.offlineState));
      return;
    }

    if (appState.role === "player" && appState.roomCode && appState.playerId) {
      try {
        await syncService.setValue(appState.roomCode, `answers/${appState.playerId}/${qIdx}`, payload);
      } catch (_) {}
    }
  }, 400);
}

function partialOrFullRender() {
  const activeEl = document.activeElement;
  const activeId = activeEl?.id;
  const selStart = activeEl?.selectionStart;
  const selEnd = activeEl?.selectionEnd;

  render();

  if (activeId) {
    const nextEl = document.getElementById(activeId);
    if (nextEl && (nextEl.tagName === "TEXTAREA" || nextEl.tagName === "INPUT")) {
      nextEl.focus();
      if (typeof selStart === "number" && typeof selEnd === "number" && nextEl.setSelectionRange) {
        try {
          nextEl.setSelectionRange(selStart, selEnd);
        } catch (_) {}
      }
    }
  }
}

function renderHome() {
  return `
    <section class="stack-lg">
      <div class="card hero-card">
        <div class="hero-top">
          <div class="stack-md" style="max-width: 40rem;">
            <span class="coin-badge">
              <span class="coin-token">🪙</span>
              <span>משחק היכרות ודינמיקה קבוצתית</span>
            </span>
            <h2 style="font-size: clamp(1.5rem, 3vw, 2.2rem); font-weight: 900;">העמקת היכרות – משחק מטבעות</h2>
            <p style="margin: 0; color: var(--ink-secondary);">
              כל משתתף מקבל בהגרלה שם של משתתף אחר בקבוצה ועונה על שאלות היכרות עליו.
              אפשר לקנות תשובה ממשתתף אחר (לא מהיעד שעליו ממלאים ולא מעצמך) בעלות של <strong>מטבע 1</strong> שעובר למוכר.
            </p>
          </div>
          <img src="assets/bislam-logo.png" alt="ביסל״ם" class="brand-logo-hero" width="200" height="75" />
        </div>

        <div class="rules-grid">
          <div class="rule-box">
            <div style="font-weight: 800;">שאלה ריקה</div>
            <div style="color: var(--danger); font-weight: 800; font-size: 1.1rem;" class="tabular-nums">קנס 3 מטבעות</div>
            <div style="font-size: 0.85rem; color: var(--ink-muted);">נכנס לקופת הקנסות בסוף המילוי</div>
          </div>
          <div class="rule-box">
            <div style="font-weight: 800;">תשובה שגויה</div>
            <div style="color: var(--danger); font-weight: 800; font-size: 1.1rem;" class="tabular-nums">קנס 2 מטבעות</div>
            <div style="font-size: 0.85rem; color: var(--ink-muted);">אם נקנה מידע: 1 מהמציג ו-1 מהמוכר</div>
          </div>
          <div class="rule-box rule-box-gold">
            <div style="font-weight: 800;">המנצח</div>
            <div style="color: #8a5d04; font-weight: 900; font-size: 1.1rem;">הכי הרבה מטבעות</div>
            <div style="font-size: 0.85rem; color: var(--ink-secondary);">זוכה בכל קופת הקנסות בסיום</div>
          </div>
        </div>

        <div class="grid-2">
          <button id="btn-create-room" type="button" class="btn btn-primary" style="justify-content: flex-start; padding: 1rem;">
            <span>פתיחת חדר כמנחה (זמן אמת)</span>
          </button>
          <button id="btn-open-join" type="button" class="btn btn-secondary" style="justify-content: flex-start; padding: 1rem;">
            <span>הצטרפות עם קוד חדר / מצב מהיר ללא רשת</span>
          </button>
        </div>
      </div>
    </section>
  `;
}

function renderHostLobby() {
  const room = appState.roomData;
  const players = Object.entries(room.players || {}).map(([id, p]) => ({ id, ...p }));
  const questions = room.settings?.questions || DEFAULT_QUESTIONS;
  const joinUrl = `${window.location.origin}${window.location.pathname}?room=${encodeURIComponent(appState.roomCode)}`;
  const isLocked = room.phase !== "lobby";

  return `
    <section class="stack-lg">
      <div class="card">
        <div class="hero-top">
          <div>
            <div style="font-size: 0.85rem; font-weight: 700; color: var(--bislam-teal);">מסך מנחה</div>
            <h2 style="font-size: 1.65rem; font-weight: 900;">
              קוד חדר: <span class="ltr-code" style="background: var(--bislam-mist); padding: 0.2rem 0.65rem; border-radius: 0.5rem;">${escapeHtml(appState.roomCode)}</span>
            </h2>
          </div>
          <div class="row-gap">
            <button id="btn-copy-link" type="button" class="btn btn-secondary">העתק קישור</button>
            <button id="btn-share-link" type="button" class="btn btn-secondary">שתף</button>
            <button id="btn-close-room" type="button" class="btn btn-danger-outline">סגור חדר</button>
          </div>
        </div>

        <div class="grid-2" style="margin-top: 1rem;">
          <div class="card card-warm">
            <h3 style="font-size: 1.05rem; font-weight: 800; margin-bottom: 0.5rem;">סריקת QR לכניסה</h3>
            <div id="qr-container" style="min-height: 8.5rem; display: flex; align-items: center;"></div>
            <div class="ltr-code" style="font-size: 0.8rem; color: var(--ink-muted); word-break: break-all; margin-top: 0.4rem;">${escapeHtml(joinUrl)}</div>
          </div>

          <div class="card card-warm">
            <h3 style="font-size: 1.05rem; font-weight: 800; margin-bottom: 0.5rem;">משתתפים מחוברים (<span class="tabular-nums">${players.length}</span>)</h3>
            ${players.length === 0 ? `
              <p style="color: var(--ink-muted); margin: 0;">ממתין להצטרפות משתתפים דרך הקוד או סריקת ה-QR.</p>
            ` : `
              <ul style="list-style: none; padding: 0; margin: 0;" class="stack-md">
                ${players.map((p) => `
                  <li style="display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; background: #fff; padding: 0.55rem 0.75rem; border-radius: 0.6rem; border: 1px solid var(--border-subtle);">
                    <span class="row-gap">
                      <span class="presence-dot ${p.connected ? "presence-online" : "presence-offline"}" aria-label="${p.connected ? "מחובר" : "מנותק"}"></span>
                      <strong>${escapeHtml(p.name)}</strong>
                    </span>
                    <button type="button" class="btn btn-danger-outline" data-remove-player="${escapeHtml(p.id)}" aria-label="הסר את ${escapeHtml(p.name)}">הסר</button>
                  </li>
                `).join("")}
              </ul>
            `}
          </div>
        </div>
      </div>

      <div class="grid-2">
        <div class="card">
          <h3 style="font-size: 1.1rem; font-weight: 800; margin-bottom: 0.75rem;">הגדרות משחק</h3>
          <div class="grid-2">
            <div>
              <label for="cfg-coins" class="field-label">מטבעות התחלה (5–100)</label>
              <input id="cfg-coins" type="number" min="5" max="100" value="${Number(room.settings?.initialCoins ?? 15)}" ${isLocked ? "disabled" : ""} class="input-control ltr-code" />
            </div>
            <div>
              <label for="cfg-timer" class="field-label">זמן מילוי בדקות (1–60)</label>
              <input id="cfg-timer" type="number" min="1" max="60" value="${Number(room.settings?.timerMinutes ?? 12)}" ${isLocked ? "disabled" : ""} class="input-control ltr-code" />
            </div>
          </div>
          <div class="row-gap" style="margin-top: 1rem;">
            <button id="btn-save-settings" type="button" class="btn btn-secondary" ${isLocked ? "disabled" : ""}>שמור הגדרות</button>
            <button id="btn-launch-game" type="button" class="btn btn-primary" ${players.length < 2 || isLocked ? "disabled" : ""}>הגרל שמות ושגר משחק</button>
          </div>
        </div>

        <div class="card">
          <div class="hero-top" style="margin-bottom: 0.75rem;">
            <h3 style="font-size: 1.1rem; font-weight: 800;">שאלות המשחק (<span class="tabular-nums">${questions.length}</span>)</h3>
            <button id="btn-reset-questions" type="button" class="btn btn-secondary" ${isLocked ? "disabled" : ""}>איפוס לברירת מחדל</button>
          </div>

          <div class="stack-md" style="max-height: 22rem; overflow-y: auto; margin-bottom: 0.75rem;">
            ${questions.map((q, idx) => `
              <div class="row-gap" style="align-items: stretch;">
                <input type="text" data-q-edit="${idx}" value="${escapeHtml(q)}" ${isLocked ? "disabled" : ""} class="input-control" style="flex: 1;" aria-label="שאלה ${idx + 1}" />
                <button type="button" class="btn btn-danger-outline" data-q-del="${idx}" ${questions.length <= 1 || isLocked ? "disabled" : ""} aria-label="מחק שאלה ${idx + 1}">מחק</button>
              </div>
            `).join("")}
          </div>

          <div class="row-gap">
            <input id="new-q-input" type="text" placeholder="הוסף שאלה חדשה..." ${isLocked ? "disabled" : ""} class="input-control" style="flex: 1;" />
            <button id="btn-add-q" type="button" class="btn btn-primary" ${isLocked ? "disabled" : ""}>הוסף שאלה</button>
          </div>
        </div>
      </div>
    </section>
  `;
}

function renderJoinAndOffline() {
  const dup = appState.pendingDuplicateName;
  return `
    <section class="stack-lg">
      ${dup ? `
        <div class="card rule-box-gold">
          <h3 style="font-weight: 800;">השם „${escapeHtml(dup.name)}“ כבר מופיע בחדר</h3>
          <p style="margin: 0.4rem 0 0.85rem;">האם זה אתה שחוזר לחדר או שברצונך להיכנס בשם אחר?</p>
          <div class="row-gap">
            <button id="btn-claim-dup" type="button" class="btn btn-primary">זה אני, חזרתי</button>
            <button id="btn-cancel-dup" type="button" class="btn btn-secondary">שם אחר</button>
          </div>
        </div>
      ` : ""}

      <div class="card">
        <h2 style="font-size: 1.35rem; font-weight: 900; margin-bottom: 0.35rem;">הצטרפות לחדר מנחה (זמן אמת)</h2>
        <p style="margin: 0 0 1rem; color: var(--ink-muted);">הזן קוד חדר ושם מלא.</p>
        <div class="grid-2">
          <div>
            <label for="join-code" class="field-label">קוד חדר</label>
            <input id="join-code" type="text" maxlength="5" value="${escapeHtml(appState.roomCode)}" placeholder="למשל: AB12C" class="input-control ltr-code" />
          </div>
          <div>
            <label for="join-name" class="field-label">השם שלך</label>
            <input id="join-name" type="text" value="${escapeHtml(appState.playerName)}" placeholder="השם שלך בקבוצה" class="input-control" />
          </div>
        </div>
        <div style="margin-top: 1rem;">
          <button id="btn-join-submit" type="button" class="btn btn-primary">הצטרף לחדר</button>
        </div>
      </div>

      <div class="card card-warm">
        <span class="coin-badge" style="margin-bottom: 0.5rem;">מצב מקומי (מכשיר אחד – ללא רשת)</span>
        <h2 style="font-size: 1.3rem; font-weight: 900; margin-bottom: 0.35rem;">מצב מהיר ללא רשת</h2>
        <p style="margin: 0 0 1rem; color: var(--ink-muted);">הפעלה מקומית במכשיר זה בלבד ללא חיבור לשרת סנכרון.</p>
        <div class="grid-2">
          <div>
            <label for="off-my-name" class="field-label">השם שלך</label>
            <input id="off-my-name" type="text" placeholder="השם שלך" class="input-control" />
          </div>
          <div>
            <label for="off-target-name" class="field-label">על מי ממלאים?</label>
            <input id="off-target-name" type="text" placeholder="שם המשתתף/ת" class="input-control" />
          </div>
        </div>
        <div style="margin-top: 0.75rem;">
          <label for="off-others" class="field-label">שמות משתתפים נוספים לקניית מידע (מופרדים בפסיק)</label>
          <input id="off-others" type="text" placeholder="דנה, יואב, שירה" class="input-control" />
        </div>
        <div style="margin-top: 1rem;">
          <button id="btn-start-offline" type="button" class="btn btn-accent">התחל מצב מקומי ללא רשת</button>
        </div>
      </div>
    </section>
  `;
}

function renderLobbyWaiting() {
  const players = Object.values(appState.roomData?.players || {});
  return `
    <section class="card stack-md">
      <div style="font-size: 0.85rem; font-weight: 700; color: var(--bislam-teal);">
        חדר <span class="ltr-code">${escapeHtml(appState.roomCode)}</span>
      </div>
      <h2 style="font-size: 1.5rem; font-weight: 900;">ממתין לשיגור המשחק על ידי המנחה</h2>
      <p style="margin: 0; color: var(--ink-muted);">שלום <strong>${escapeHtml(appState.playerName)}</strong>, נרשמת בהצלחה.</p>
      <div class="card card-warm">
        <h3 style="font-size: 1rem; font-weight: 800; margin-bottom: 0.5rem;">משתתפים בחדר (<span class="tabular-nums">${players.length}</span>)</h3>
        <div class="row-gap">
          ${players.map((p) => `<span class="coin-badge">${escapeHtml(p.name)}</span>`).join("")}
        </div>
      </div>
    </section>
  `;
}

function renderPlayScreen() {
  const isOffline = appState.role === "offline";
  const questions = isOffline ? appState.offlineState.questions : (appState.roomData.settings?.questions || DEFAULT_QUESTIONS);
  const qIdx = Math.min(Math.max(0, appState.questionIdx), questions.length - 1);
  const questionText = questions[qIdx];

  let myName = "";
  let targetName = "";
  let myCoins = 15;
  let answersMap = {};
  let candidateSellers = [];
  let remainingSec = 720;

  if (isOffline) {
    const off = appState.offlineState;
    myName = off.myName;
    targetName = off.targetName;
    answersMap = off.answers || {};
    candidateSellers = off.others || [];
    const econ = computeEconomyState({
      phase: "playing",
      settings: { initialCoins: off.initialCoins, questions },
      players: { me: { name: myName } },
      answers: { me: answersMap },
      judged: {}
    });
    myCoins = econ.coinsByPlayer.me ?? off.initialCoins;
    remainingSec = getRemainingSeconds(off);
  } else {
    const room = appState.roomData;
    const playersObj = room.players || {};
    const activePid = appState.playerId || Object.keys(playersObj)[0];
    const me = playersObj[activePid] || {};
    myName = me.name || appState.playerName;
    targetName = playersObj[me.targetId]?.name || "משתתף";
    answersMap = room.answers?.[activePid] || {};
    candidateSellers = Object.entries(playersObj)
      .filter(([pid]) => pid !== activePid && pid !== me.targetId)
      .map(([id, p]) => ({ id, name: p.name }));
    const econ = computeEconomyState(room);
    myCoins = econ.coinsByPlayer[activePid] ?? (room.settings?.initialCoins ?? 15);
    remainingSec = getRemainingSeconds(room);
  }

  const currentAns = answersMap[qIdx] || { text: "", boughtFromId: null };
  const boughtSellerLabel = currentAns.boughtFromId
    ? (isOffline
        ? currentAns.boughtFromId
        : (appState.roomData.players?.[currentAns.boughtFromId]?.name || "משתתף"))
    : null;

  const urgentClass = remainingSec <= 30 ? "timer-urgent" : "";

  return `
    <section class="stack-md">
      <div class="card hud-bar">
        <div>
          <div style="font-size: 0.85rem; color: var(--ink-muted);"><strong>${escapeHtml(myName)}</strong> ממלא/ת על:</div>
          <div style="font-size: 1.25rem; font-weight: 900; color: var(--bislam-teal-deep);">${escapeHtml(targetName)}</div>
        </div>
        <div class="row-gap">
          <div id="timer-display" class="timer-pill tabular-nums ${urgentClass}" aria-label="זמן נותר">${formatSeconds(remainingSec)}</div>
          <div id="player-coins-badge" class="coin-badge tabular-nums" aria-label="יתרת מטבעות">
            <span class="coin-token">🪙</span>
            <span>${myCoins}</span>
          </div>
          ${isHost() && appState.roomData.phase === "playing" ? `
            <button id="btn-host-to-judge" type="button" class="btn btn-primary">עבור להקראה ושיפוט</button>
          ` : ""}
        </div>
      </div>

      <div class="play-grid">
        <aside class="card">
          <div class="hero-top" style="margin-bottom: 0.6rem;">
            <strong style="font-size: 0.95rem;">תפריט שאלות</strong>
            <button id="btn-toggle-sidebar" type="button" class="btn btn-secondary">${appState.sidebarOpen ? "הסתר" : "הצג"}</button>
          </div>
          <div class="${appState.sidebarOpen ? "question-nav-list" : "question-nav-list"}" role="navigation" aria-label="רשימת שאלות">
            ${questions.map((q, idx) => {
              const itemAns = answersMap[idx];
              const hasText = Boolean(itemAns?.text && itemAns.text.trim() !== "");
              const isBought = Boolean(itemAns?.boughtFromId);
              const dotClass = isBought ? "dot-bought" : hasText ? "dot-filled" : "dot-empty";
              return `
                <button type="button" class="q-nav-item ${idx === qIdx ? "active" : ""}" data-jump-q="${idx}">
                  <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${idx + 1}. ${escapeHtml(q)}</span>
                  <span class="status-dot ${dotClass}" aria-hidden="true"></span>
                </button>
              `;
            }).join("")}
          </div>
        </aside>

        <div class="card stack-md">
          <div class="hero-top">
            <span class="coin-badge tabular-nums">שאלה ${qIdx + 1} מתוך ${questions.length}</span>
            ${boughtSellerLabel ? `
              <span class="rule-box-gold" style="padding: 0.35rem 0.7rem; border-radius: 0.5rem; font-size: 0.85rem; font-weight: 700;">
                נקנה מ: ${escapeHtml(boughtSellerLabel)}
              </span>
            ` : ""}
          </div>

          <h2 style="font-size: clamp(1.2rem, 2.5vw, 1.55rem); font-weight: 800;">${escapeHtml(questionText)}</h2>

          <div>
            <label for="answer-textarea" class="field-label">התשובה שלך על ${escapeHtml(targetName)}</label>
            <textarea id="answer-textarea" class="textarea-control" placeholder="כתוב כאן את התשובה...">${escapeHtml(currentAns.text || "")}</textarea>
          </div>

          <div class="row-gap">
            <button id="btn-open-buy-sheet" type="button" class="btn btn-accent" ${candidateSellers.length === 0 ? "disabled" : ""}>
              ${boughtSellerLabel ? "החלף מוכר / בטל קנייה" : "קנה תשובה (1 מטבע)"}
            </button>
          </div>

          <div class="hero-top" style="padding-top: 0.75rem; border-top: 1px solid var(--border-subtle);">
            <button id="btn-prev-q" type="button" class="btn btn-secondary" ${qIdx === 0 ? "disabled" : ""}>→ הקודם</button>
            <button id="btn-next-q" type="button" class="btn btn-primary" ${qIdx >= questions.length - 1 ? "disabled" : ""}>הבא ←</button>
          </div>
        </div>
      </div>
    </section>
  `;
}

function renderJudgeScreen() {
  const isOffline = appState.role === "offline";
  const questions = isOffline ? appState.offlineState.questions : (appState.roomData.settings?.questions || DEFAULT_QUESTIONS);
  const econ = isOffline
    ? computeEconomyState({
        phase: "judging",
        settings: { initialCoins: appState.offlineState.initialCoins, questions },
        players: { me: { name: appState.offlineState.myName } },
        answers: { me: appState.offlineState.answers },
        judged: { me: appState.offlineState.judged }
      })
    : computeEconomyState(appState.roomData);

  const canJudge = isOffline || isHost();

  let presenters = [];
  if (isOffline) {
    presenters = [{
      id: "me",
      name: appState.offlineState.myName,
      targetName: appState.offlineState.targetName,
      answers: appState.offlineState.answers || {},
      judged: appState.offlineState.judged || {}
    }];
  } else {
    const playersObj = appState.roomData.players || {};
    presenters = Object.entries(playersObj).map(([id, p]) => ({
      id,
      name: p.name,
      targetName: playersObj[p.targetId]?.name || "משתתף",
      answers: appState.roomData.answers?.[id] || {},
      judged: appState.roomData.judged?.[id] || {}
    }));
  }

  const idx = Math.min(Math.max(0, appState.judgingIdx), Math.max(0, presenters.length - 1));
  const current = presenters[idx];

  return `
    <section class="stack-lg">
      <div class="projector-banner hero-top">
        <div>
          <div style="font-size: 0.85rem; font-weight: 700;">סבב הקראה ושיפוט (${idx + 1} מתוך ${presenters.length})</div>
          <h2 style="font-size: 1.5rem; font-weight: 900;">
            ${escapeHtml(current.name)} מקריא/ה על ${escapeHtml(current.targetName)}
          </h2>
        </div>
        <div class="row-gap">
          <div class="pot-meter tabular-nums">קופת קנסות: ${econ.finePool}</div>
          ${!isOffline && isHost() ? `
            <button id="btn-toggle-projector" type="button" class="btn btn-ghost">${appState.projectorMode ? "תצוגה רגילה" : "מצב הקרנה"}</button>
          ` : ""}
        </div>
      </div>

      <div class="card">
        ${questions.map((q, qIdx) => {
          const ans = current.answers[qIdx] || { text: "", boughtFromId: null };
          const isEmpty = !ans.text || ans.text.trim() === "";
          const jStatus = current.judged[qIdx] || "correct";
          const sellerName = ans.boughtFromId
            ? (isOffline ? ans.boughtFromId : (appState.roomData.players?.[ans.boughtFromId]?.name || "משתתף"))
            : null;

          return `
            <div class="judge-row">
              <div style="flex: 1; min-width: 14rem;">
                <div style="font-size: 0.82rem; color: var(--ink-muted); font-weight: 700;">${qIdx + 1}. ${escapeHtml(q)}</div>
                <div style="font-weight: 800; margin-top: 0.2rem;">
                  ${isEmpty ? "— הושארה ריקה (קנס 3 מטבעות) —" : escapeHtml(ans.text)}
                </div>
                ${sellerName ? `<div style="font-size: 0.8rem; color: #8a5d04; font-weight: 700; margin-top: 0.2rem;">נקנה מ: ${escapeHtml(sellerName)}</div>` : ""}
              </div>

              ${canJudge ? `
                <div class="row-gap">
                  ${isEmpty ? `
                    <button type="button" class="btn btn-secondary" data-judge-q="${qIdx}" data-judge-val="${jStatus === "waived" ? "empty" : "waived"}">
                      ${jStatus === "waived" ? "בטל פטור קנס" : "בטל קנס ריק"}
                    </button>
                  ` : `
                    <button type="button" class="btn ${jStatus === "correct" ? "btn-primary" : "btn-secondary"}" data-judge-q="${qIdx}" data-judge-val="correct">נכון</button>
                    <button type="button" class="btn ${jStatus === "wrong" ? "btn-danger-outline" : "btn-secondary"}" data-judge-q="${qIdx}" data-judge-val="wrong">שגוי</button>
                  `}
                </div>
              ` : `
                <span class="coin-badge">${isEmpty ? "ריק (3)" : jStatus === "wrong" ? "שגוי" : "נכון"}</span>
              `}
            </div>
          `;
        }).join("")}

        ${canJudge ? `
          <div class="hero-top" style="margin-top: 1rem;">
            <button id="btn-judge-prev" type="button" class="btn btn-secondary" ${idx === 0 ? "disabled" : ""}>→ המציג הקודם</button>
            ${idx < presenters.length - 1 ? `
              <button id="btn-judge-next" type="button" class="btn btn-primary">המציג הבא ←</button>
            ` : `
              <button id="btn-finish-game" type="button" class="btn btn-accent">סיום המשחק ולוח תוצאות</button>
            `}
          </div>
        ` : ""}
      </div>
    </section>
  `;
}

function renderLeaderboard() {
  const isOffline = appState.role === "offline";
  const questions = isOffline ? appState.offlineState.questions : (appState.roomData.settings?.questions || DEFAULT_QUESTIONS);
  const econ = isOffline
    ? computeEconomyState({
        phase: "finished",
        settings: { initialCoins: appState.offlineState.initialCoins, questions },
        players: { me: { name: appState.offlineState.myName } },
        answers: { me: appState.offlineState.answers },
        judged: { me: appState.offlineState.judged }
      })
    : computeEconomyState(appState.roomData);

  const rows = isOffline
    ? [{ id: "me", name: appState.offlineState.myName, coins: econ.coinsByPlayer.me ?? 0 }]
    : Object.entries(appState.roomData.players || {}).map(([id, p]) => ({
        id,
        name: p.name,
        coins: econ.coinsByPlayer[id] ?? 0
      }));

  rows.sort((a, b) => b.coins - a.coins);
  const winner = rows[0];
  const winnerTotal = (winner?.coins ?? 0) + econ.finePool;

  return `
    <section class="stack-lg">
      <div class="projector-banner">
        <div style="font-size: 0.85rem; font-weight: 700;">סיום המשחק</div>
        <h2 style="font-size: 1.8rem; font-weight: 900; margin-top: 0.25rem;">
          המנצח/ת: ${escapeHtml(winner?.name || "")}
        </h2>
        <p style="margin: 0.4rem 0 0;" class="tabular-nums">
          כולל קופת הקנסות (${econ.finePool} מטבעות) • סה״כ: <strong>${winnerTotal}</strong> מטבעות
        </p>
      </div>

      <div class="card stack-md">
        <h3 style="font-size: 1.1rem; font-weight: 800;">דירוג סופי</h3>
        ${rows.map((r, i) => `
          <div class="judge-row">
            <strong>#${i + 1} ${escapeHtml(r.name)}</strong>
            <span class="coin-badge tabular-nums">${i === 0 ? r.coins + econ.finePool : r.coins} מטבעות</span>
          </div>
        `).join("")}
      </div>
    </section>
  `;
}

function renderBuySheet() {
  const backdrop = document.getElementById("sheet-backdrop");
  const sheet = document.getElementById("buy-sheet");
  if (!backdrop || !sheet) return;

  if (!appState.buySheetOpen) {
    backdrop.classList.add("hidden");
    sheet.classList.add("hidden");
    sheet.innerHTML = "";
    return;
  }

  const isOffline = appState.role === "offline";
  const qIdx = appState.questionIdx;
  const currentAns = isOffline
    ? (appState.offlineState.answers?.[qIdx] || { text: "", boughtFromId: null })
    : (appState.roomData.answers?.[appState.playerId]?.[qIdx] || { text: "", boughtFromId: null });

  const options = isOffline
    ? (appState.offlineState.others || []).map((name) => ({ id: name, name }))
    : Object.entries(appState.roomData.players || {})
        .filter(([pid]) => pid !== appState.playerId && pid !== appState.roomData.players?.[appState.playerId]?.targetId)
        .map(([id, p]) => ({ id, name: p.name }));

  backdrop.classList.remove("hidden");
  sheet.classList.remove("hidden");

  sheet.innerHTML = `
    <div class="stack-md">
      <h3 id="buy-sheet-title" style="font-size: 1.15rem; font-weight: 800;">קניית מידע ממשתתף אחר (1 מטבע למוכר)</h3>
      <div>
        <label for="sheet-seller-select" class="field-label">בחר משתתף/ת שממנו קנית את התשובה</label>
        <select id="sheet-seller-select" class="select-control">
          <option value="">-- בחר משתתף --</option>
          ${options.map((opt) => `
            <option value="${escapeHtml(opt.id)}" ${currentAns.boughtFromId === opt.id ? "selected" : ""}>${escapeHtml(opt.name)}</option>
          `).join("")}
        </select>
      </div>
      <div class="row-gap">
        <button id="btn-confirm-buy" type="button" class="btn btn-accent">
          ${currentAns.boughtFromId ? "עדכן מוכר" : "אשר ותן מטבע 1"}
        </button>
        ${currentAns.boughtFromId ? `
          <button id="btn-cancel-buy" type="button" class="btn btn-danger-outline">בטל קנייה (החזר מטבע)</button>
        ` : ""}
        <button id="btn-close-sheet" type="button" class="btn btn-secondary">סגור</button>
      </div>
    </div>
  `;

  document.getElementById("btn-close-sheet")?.addEventListener("click", () => {
    appState.buySheetOpen = false;
    renderBuySheet();
  });
  backdrop.onclick = () => {
    appState.buySheetOpen = false;
    renderBuySheet();
  };

  document.getElementById("btn-confirm-buy")?.addEventListener("click", async () => {
    const selectedId = document.getElementById("sheet-seller-select")?.value;
    if (!selectedId) {
      showToast("יש לבחור משתתף.");
      return;
    }

    if (isOffline) {
      const prevSeller = appState.offlineState.answers?.[qIdx]?.boughtFromId;
      const econ = computeEconomyState({
        phase: "playing",
        settings: { initialCoins: appState.offlineState.initialCoins, questions: appState.offlineState.questions },
        players: { me: { name: appState.offlineState.myName } },
        answers: { me: appState.offlineState.answers },
        judged: {}
      });
      if (!prevSeller && (econ.coinsByPlayer.me ?? 0) < 1) {
        showToast("אין מספיק מטבעות לקנייה.");
        return;
      }
      appState.offlineState.answers[qIdx] = {
        text: appState.offlineState.answers?.[qIdx]?.text || "",
        boughtFromId: selectedId
      };
      localStorage.setItem(OFFLINE_KEY, JSON.stringify(appState.offlineState));
      appState.buySheetOpen = false;
      triggerHaptic(25);
      render();
      return;
    }

    const room = appState.roomData;
    const prevSeller = room.answers?.[appState.playerId]?.[qIdx]?.boughtFromId;
    const econ = computeEconomyState(room);
    if (!prevSeller && (econ.coinsByPlayer[appState.playerId] ?? 0) < 1) {
      showToast("אין מספיק מטבעות לקנייה.");
      return;
    }

    const textVal = document.getElementById("answer-textarea")?.value ?? room.answers?.[appState.playerId]?.[qIdx]?.text ?? "";
    await syncService.setValue(appState.roomCode, `answers/${appState.playerId}/${qIdx}`, {
      text: textVal,
      boughtFromId: selectedId
    });
    appState.buySheetOpen = false;
    triggerHaptic(25);
  });

  document.getElementById("btn-cancel-buy")?.addEventListener("click", async () => {
    if (isOffline) {
      appState.offlineState.answers[qIdx] = {
        text: appState.offlineState.answers?.[qIdx]?.text || "",
        boughtFromId: null
      };
      localStorage.setItem(OFFLINE_KEY, JSON.stringify(appState.offlineState));
      appState.buySheetOpen = false;
      render();
      return;
    }
    const textVal = document.getElementById("answer-textarea")?.value ?? appState.roomData.answers?.[appState.playerId]?.[qIdx]?.text ?? "";
    await syncService.setValue(appState.roomCode, `answers/${appState.playerId}/${qIdx}`, {
      text: textVal,
      boughtFromId: null
    });
    appState.buySheetOpen = false;
  });
}

function attachEvents() {
  document.getElementById("btn-home")?.addEventListener("click", () => {
    if (appState.view !== "home") {
      const ok = window.confirm("לחזור למסך הראשי?");
      if (!ok) return;
    }
    appState.view = "home";
    render();
  });

  document.getElementById("btn-create-room")?.addEventListener("click", createLiveRoom);
  document.getElementById("btn-open-join")?.addEventListener("click", () => {
    appState.view = "join";
    render();
  });

  document.getElementById("btn-join-submit")?.addEventListener("click", () => {
    const code = document.getElementById("join-code")?.value;
    const name = document.getElementById("join-name")?.value;
    joinLiveRoom(code, name);
  });

  document.getElementById("btn-claim-dup")?.addEventListener("click", () => {
    const d = appState.pendingDuplicateName;
    if (d) joinLiveRoom(d.code, d.name, d.existingId);
  });

  document.getElementById("btn-cancel-dup")?.addEventListener("click", () => {
    appState.pendingDuplicateName = null;
    render();
  });

  document.getElementById("btn-start-offline")?.addEventListener("click", () => {
    const myName = (document.getElementById("off-my-name")?.value || "").trim();
    const targetName = (document.getElementById("off-target-name")?.value || "").trim();
    const othersRaw = (document.getElementById("off-others")?.value || "").trim();
    if (!myName || !targetName) {
      showToast("נא להזין את שמך ואת שם המשתתף שעליו ממלאים.");
      return;
    }
    const others = othersRaw
      ? othersRaw.split(",").map((s) => s.trim()).filter((s) => s && s !== myName && s !== targetName)
      : [];
    appState.role = "offline";
    appState.offlineState = {
      myName,
      targetName,
      others,
      initialCoins: 15,
      timerMinutes: 12,
      endsAt: Date.now() + 12 * 60 * 1000,
      questions: [...DEFAULT_QUESTIONS],
      answers: {},
      judged: {}
    };
    localStorage.setItem(OFFLINE_KEY, JSON.stringify(appState.offlineState));
    appState.questionIdx = 0;
    appState.view = "play";
    render();
  });

  // Host lobby actions
  document.getElementById("btn-copy-link")?.addEventListener("click", async () => {
    const url = `${window.location.origin}${window.location.pathname}?room=${encodeURIComponent(appState.roomCode)}`;
    try {
      await navigator.clipboard.writeText(url);
      showToast("הקישור הועתק.");
    } catch (_) {
      showToast(url);
    }
  });

  document.getElementById("btn-share-link")?.addEventListener("click", async () => {
    const url = `${window.location.origin}${window.location.pathname}?room=${encodeURIComponent(appState.roomCode)}`;
    if (navigator.share) {
      try {
        await navigator.share({ title: "העמקת היכרות – משחק מטבעות", url });
      } catch (_) {}
    } else {
      showToast("ניתן להעתיק את הקישור מהשדה.");
    }
  });

  document.getElementById("btn-close-room")?.addEventListener("click", async () => {
    if (!isHost()) return;
    const closingCode = appState.roomCode;
    await syncService.setValue(closingCode, "closed", true);
    // Cleanup: let players see "closed", then delete the room data (host-only by the rules).
    setTimeout(() => { syncService.removeValue(closingCode, "").catch(() => {}); }, 5000);
    appState.view = "home";
    clearSession();
    render();
  });

  document.querySelectorAll("[data-remove-player]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!isHost()) return;
      const pid = btn.getAttribute("data-remove-player");
      await syncService.removeValue(appState.roomCode, `players/${pid}`);
    });
  });

  document.getElementById("btn-save-settings")?.addEventListener("click", async () => {
    if (!isHost() || appState.roomData.phase !== "lobby") return;
    const coins = Math.max(5, Math.min(100, Number(document.getElementById("cfg-coins")?.value) || 15));
    const mins = Math.max(1, Math.min(60, Number(document.getElementById("cfg-timer")?.value) || 12));
    await syncService.setValue(appState.roomCode, "settings/initialCoins", coins);
    await syncService.setValue(appState.roomCode, "settings/timerMinutes", mins);
    showToast("ההגדרות נשמרו.");
  });

  document.getElementById("btn-launch-game")?.addEventListener("click", launchRoomGame);

  document.getElementById("btn-reset-questions")?.addEventListener("click", async () => {
    if (!isHost() || appState.roomData.phase !== "lobby") return;
    await syncService.setValue(appState.roomCode, "settings/questions", [...DEFAULT_QUESTIONS]);
    showToast("השאלות אופסו לברירת מחדל.");
  });

  document.querySelectorAll("[data-q-edit]").forEach((input) => {
    input.addEventListener("change", async () => {
      if (!isHost() || appState.roomData.phase !== "lobby") return;
      const qIndex = Number(input.getAttribute("data-q-edit"));
      const list = [...(appState.roomData.settings?.questions || DEFAULT_QUESTIONS)];
      list[qIndex] = input.value;
      await syncService.setValue(appState.roomCode, "settings/questions", list);
    });
  });

  document.querySelectorAll("[data-q-del]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!isHost() || appState.roomData.phase !== "lobby") return;
      const qIndex = Number(btn.getAttribute("data-q-del"));
      const list = [...(appState.roomData.settings?.questions || DEFAULT_QUESTIONS)];
      if (list.length <= 1) return;
      list.splice(qIndex, 1);
      await syncService.setValue(appState.roomCode, "settings/questions", list);
    });
  });

  document.getElementById("btn-add-q")?.addEventListener("click", async () => {
    if (!isHost() || appState.roomData.phase !== "lobby") return;
    const input = document.getElementById("new-q-input");
    const val = (input?.value || "").trim();
    if (!val) return;
    const list = [...(appState.roomData.settings?.questions || DEFAULT_QUESTIONS), val];
    await syncService.setValue(appState.roomCode, "settings/questions", list);
  });

  // Play screen actions
  const answerEl = document.getElementById("answer-textarea");
  if (answerEl) {
    answerEl.addEventListener("input", () => {
      const qIdx = appState.questionIdx;
      const prevBought = appState.role === "offline"
        ? appState.offlineState.answers?.[qIdx]?.boughtFromId
        : appState.roomData?.answers?.[appState.playerId]?.[qIdx]?.boughtFromId;
      queueSaveAnswer(qIdx, answerEl.value, prevBought || null);
    });
  }

  document.querySelectorAll("[data-jump-q]").forEach((btn) => {
    btn.addEventListener("click", () => {
      appState.questionIdx = Number(btn.getAttribute("data-jump-q"));
      render();
    });
  });

  document.getElementById("btn-prev-q")?.addEventListener("click", () => {
    if (appState.questionIdx > 0) {
      appState.questionIdx -= 1;
      render();
    }
  });

  document.getElementById("btn-next-q")?.addEventListener("click", () => {
    const questions = appState.role === "offline" ? appState.offlineState.questions : (appState.roomData.settings?.questions || DEFAULT_QUESTIONS);
    if (appState.questionIdx < questions.length - 1) {
      appState.questionIdx += 1;
      render();
    }
  });

  document.getElementById("btn-open-buy-sheet")?.addEventListener("click", () => {
    appState.buySheetOpen = true;
    renderBuySheet();
  });

  document.getElementById("btn-host-to-judge")?.addEventListener("click", startJudgingPhase);

  // Judge actions
  document.querySelectorAll("[data-judge-q]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const qIndex = Number(btn.getAttribute("data-judge-q"));
      const val = btn.getAttribute("data-judge-val");
      if (appState.role === "offline") {
        appState.offlineState.judged[qIndex] = val;
        localStorage.setItem(OFFLINE_KEY, JSON.stringify(appState.offlineState));
        render();
        return;
      }
      if (!isHost()) return;
      const playersObj = appState.roomData.players || {};
      const presenterIds = Object.keys(playersObj);
      const pid = presenterIds[appState.judgingIdx];
      if (!pid) return;
      await syncService.setValue(appState.roomCode, `judged/${pid}/${qIndex}`, val);
    });
  });

  document.getElementById("btn-judge-prev")?.addEventListener("click", () => {
    if (appState.judgingIdx > 0) {
      appState.judgingIdx -= 1;
      render();
    }
  });

  document.getElementById("btn-judge-next")?.addEventListener("click", () => {
    appState.judgingIdx += 1;
    render();
  });

  document.getElementById("btn-finish-game")?.addEventListener("click", async () => {
    if (appState.role === "offline") {
      appState.view = "leaderboard";
      render();
      return;
    }
    if (!isHost()) return;
    await syncService.setValue(appState.roomCode, "phase", "finished");
  });
}

function renderQrIfNeeded() {
  const box = document.getElementById("qr-container");
  if (!box || !appState.roomCode) return;
  const joinUrl = `${window.location.origin}${window.location.pathname}?room=${encodeURIComponent(appState.roomCode)}`;
  if (typeof window.qrcode === "function") {
    const qr = window.qrcode(0, "M");
    qr.addData(joinUrl);
    qr.make();
    box.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 2 });
  } else {
    box.innerHTML = `<span class="ltr-code" style="font-size: 0.85rem;">${escapeHtml(joinUrl)}</span>`;
  }
}

function render() {
  const main = document.getElementById("app");
  if (!main) return;

  if (appState.view === "host" && appState.roomData) {
    main.innerHTML = renderHostLobby();
  } else if (appState.view === "join") {
    main.innerHTML = renderJoinAndOffline();
  } else if (appState.view === "lobby") {
    main.innerHTML = renderLobbyWaiting();
  } else if (appState.view === "play") {
    main.innerHTML = renderPlayScreen();
  } else if (appState.view === "judge") {
    main.innerHTML = renderJudgeScreen();
  } else if (appState.view === "leaderboard") {
    main.innerHTML = renderLeaderboard();
  } else {
    main.innerHTML = renderHome();
  }

  attachEvents();
  renderQrIfNeeded();
  renderBuySheet();
}

function startTicker() {
  clearInterval(tickerTimer);
  tickerTimer = setInterval(async () => {
    if (appState.view !== "play") return;
    const sec = appState.role === "offline"
      ? getRemainingSeconds(appState.offlineState)
      : getRemainingSeconds(appState.roomData);

    const timerEl = document.getElementById("timer-display");
    if (timerEl) {
      timerEl.textContent = formatSeconds(sec);
      timerEl.classList.toggle("timer-urgent", sec <= 30);
      if (sec <= 30 && sec > 0 && Date.now() - lastToastAnnounced > 15000) {
        timerEl.setAttribute("aria-live", "polite");
        lastToastAnnounced = Date.now();
      }
    }

    if (sec <= 0) {
      if (appState.role === "offline") {
        appState.view = "judge";
        render();
      } else if (isHost() && appState.roomData?.phase === "playing") {
        await startJudgingPhase();
      }
    }
  }, 1000);
}

window.addEventListener("sync:connection", (e) => {
  appState.connected = Boolean(e.detail?.connected);
  const banner = document.getElementById("offline-banner");
  if (banner) banner.classList.toggle("hidden", appState.connected);
  if (appState.connected && appState.role === "player" && appState.roomCode && appState.playerId) {
    syncService.bindPresence(appState.roomCode, appState.playerId).catch(() => {});
  }
});

window.addEventListener("DOMContentLoaded", async () => {
  const params = new URLSearchParams(window.location.search);
  const roomQuery = normalizeRoomCode(params.get("room") || "");
  if (roomQuery.length === 5) {
    appState.roomCode = roomQuery;
    appState.view = "join";
  }

  try {
    const rawSess = localStorage.getItem(SESSION_KEY);
    if (rawSess && isFirebaseConfigured()) {
      const sess = JSON.parse(rawSess);
      if (sess?.roomCode && sess?.role) {
        await syncService.init();
        const existingRoom = await syncService.fetchRoom(sess.roomCode);
        if (existingRoom && !existingRoom.closed) {
          appState.roomCode = sess.roomCode;
          appState.role = sess.role;
          appState.playerId = sess.playerId || null;
          appState.playerName = sess.playerName || "";
          if (sess.role === "player" && sess.playerId) {
            await syncService.bindPresence(sess.roomCode, sess.playerId);
          }
          bindRoomSubscription(sess.roomCode);
        }
      }
    }
  } catch (_) {}

  render();
  startTicker();
});
