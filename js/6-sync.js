import { firebaseConfig, isFirebaseConfigured } from "../firebase-config.js";

const ROOM_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function normalizeRoomCode(code = "") {
  return String(code)
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 5);
}

export function generateRoomCode(length = 5) {
  let out = "";
  const arr = new Uint32Array(length);
  if (window.crypto && window.crypto.getRandomValues) {
    window.crypto.getRandomValues(arr);
    for (let i = 0; i < length; i++) {
      out += ROOM_CODE_ALPHABET[arr[i] % ROOM_CODE_ALPHABET.length];
    }
  } else {
    for (let i = 0; i < length; i++) {
      out += ROOM_CODE_ALPHABET[Math.floor(Math.random() * ROOM_CODE_ALPHABET.length)];
    }
  }
  return out;
}

class FirebaseSyncAdapter {
  constructor() {
    this.initialized = false;
    this.db = null;
    this.auth = null;
    this.uid = null;
    this.serverTimeOffset = 0;
    this.connected = true;
    this.listeners = new Map();
  }

  async init() {
    if (this.initialized) return this.uid;
    if (!isFirebaseConfigured()) {
      throw new Error("FIREBASE_NOT_CONFIGURED");
    }

    const [appMod, authMod, dbMod] = await Promise.all([
      import("https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js"),
      import("https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js"),
      import("https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js")
    ]);

    this._dbMod = dbMod;
    const app = appMod.getApps().length ? appMod.getApp() : appMod.initializeApp(firebaseConfig);
    this.auth = authMod.getAuth(app);
    this.db = dbMod.getDatabase(app);

    const cred = await authMod.signInAnonymously(this.auth);
    this.uid = cred.user.uid;
    this.initialized = true;

    const offsetRef = dbMod.ref(this.db, ".info/serverTimeOffset");
    dbMod.onValue(offsetRef, (snap) => {
      const val = snap.val();
      if (typeof val === "number") {
        this.serverTimeOffset = val;
      }
    });

    const connRef = dbMod.ref(this.db, ".info/connected");
    dbMod.onValue(connRef, (snap) => {
      this.connected = Boolean(snap.val());
      this.listeners.forEach((cbSet) => {
        cbSet.forEach((entry) => {
          if (entry.onConnection) entry.onConnection(this.connected);
        });
      });
    });

    return this.uid;
  }

  getServerNow() {
    return Date.now() + this.serverTimeOffset;
  }

  getUid() {
    return this.uid;
  }

  async createRoom(code, initialRoomData) {
    await this.init();
    const { ref, set } = this._dbMod;
    const roomRef = ref(this.db, `rooms/${code}`);
    await set(roomRef, {
      ...initialRoomData,
      hostUid: this.uid,
      createdAt: this.getServerNow()
    });
    return code;
  }

  async fetchRoom(code) {
    await this.init();
    const { ref, get } = this._dbMod;
    const snap = await get(ref(this.db, `rooms/${code}`));
    return snap.exists() ? snap.val() : null;
  }

  async joinPlayer(code, playerId, playerData) {
    await this.init();
    const { ref, set, onDisconnect } = this._dbMod;
    const playerRef = ref(this.db, `rooms/${code}/players/${playerId}`);
    await set(playerRef, {
      ...playerData,
      uid: this.uid,
      connected: true,
      joinedAt: this.getServerNow()
    });

    const connFieldRef = ref(this.db, `rooms/${code}/players/${playerId}/connected`);
    onDisconnect(connFieldRef).set(false);
    return playerId;
  }

  async bindPresence(code, playerId) {
    if (!this.initialized || !code || !playerId) return;
    const { ref, set, onDisconnect } = this._dbMod;
    const connFieldRef = ref(this.db, `rooms/${code}/players/${playerId}/connected`);
    await set(connFieldRef, true);
    onDisconnect(connFieldRef).set(false);
  }

  subscribe(code, onData, onConnection) {
    if (!this.initialized) return () => {};
    const { ref, onValue } = this._dbMod;
    const roomRef = ref(this.db, `rooms/${code}`);
    const unsub = onValue(roomRef, (snap) => {
      onData(snap.val());
    });

    const key = code;
    if (!this.listeners.has(key)) this.listeners.set(key, new Set());
    const entry = { onConnection };
    this.listeners.get(key).add(entry);
    if (onConnection) onConnection(this.connected);

    return () => {
      unsub();
      const setObj = this.listeners.get(key);
      if (setObj) {
        setObj.delete(entry);
        if (setObj.size === 0) this.listeners.delete(key);
      }
    };
  }

  async setValue(code, path, value) {
    await this.init();
    const { ref, set } = this._dbMod;
    await set(ref(this.db, `rooms/${code}/${path}`), value);
  }

  async removeValue(code, path) {
    await this.init();
    const { ref, remove } = this._dbMod;
    await remove(ref(this.db, `rooms/${code}/${path}`));
  }

  async runTransaction(code, path, updaterFn) {
    await this.init();
    const { ref, runTransaction } = this._dbMod;
    const targetRef = ref(this.db, `rooms/${code}/${path}`);
    const result = await runTransaction(targetRef, (currentVal) => {
      return updaterFn(currentVal);
    });
    return result.snapshot.val();
  }
}

export const syncService = new FirebaseSyncAdapter();
export { isFirebaseConfigured };
