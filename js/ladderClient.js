/**
 * 前端雲端天梯客戶端（GitHub Pages 跨網域呼叫 Cloud Run API）
 * - Firebase Auth Google Sign-In（signInWithPopup，免登入看榜、登入上傳與檢舉）
 * - 雙層 5 分鐘刷新快取（依伺服器 nextRefreshAtMs 自動重抓）
 * - 離線斷網暫存待傳佇列（mvs_ladder_pending_v1，上限 10 筆）
 */

const PENDING_KEY = "mvs_ladder_pending_v1";
const MAX_PENDING_ITEMS = 10;
const FIREBASE_SDK_VER = "11.6.0";

function safeReadPending() {
  try {
    const raw = window.localStorage?.getItem(PENDING_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.slice(0, MAX_PENDING_ITEMS) : [];
  } catch {
    return [];
  }
}

function safeWritePending(list) {
  try {
    window.localStorage?.setItem(PENDING_KEY, JSON.stringify((list || []).slice(0, MAX_PENDING_ITEMS)));
  } catch {
    // 忽略儲存空間錯誤
  }
}

export function createLadderClient(onStateChange = () => {}) {
  let config = null;
  let apiBaseUrl = "";
  let firebaseApp = null;
  let firebaseAuth = null;
  let firebaseMod = null;
  let authUser = null;
  let profile = {
    uid: null,
    ownerTag: null,
    displayName: "",
    isAdmin: false,
    mySubmissions: [],
  };
  let boardCache = new Map(); // key -> { data, nextRefreshAtMs }
  let lastMeta = {
    generatedAtMs: 0,
    nextRefreshAtMs: 0,
    availableTiers: [],
    totalEntries: 0,
  };
  let initPromise = null;
  let authReady = false;
  let cloudAvailable = false;
  let lastError = "";
  let authFallbackUrl = null;
  let adminQueue = { pendingSubmissions: [], openReports: [], loaded: false };

  function emit() {
    onStateChange(getState());
  }

  function getState() {
    return {
      cloudAvailable,
      authReady,
      signedIn: Boolean(authUser),
      uid: authUser?.uid || null,
      email: authUser?.email || "",
      ownerTag: profile.ownerTag || null,
      displayName: profile.displayName || authUser?.displayName || "",
      isAdmin: Boolean(profile.isAdmin),
      mySubmissions: profile.mySubmissions || [],
      pendingCount: safeReadPending().length,
      lastMeta,
      lastError,
      authFallbackUrl,
      adminQueue,
    };
  }

  async function ensureConfig() {
    if (config) return config;
    try {
      const res = await fetch(`./data/cloud_config.json?v=${Date.now()}`, { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      config = await res.json();
      apiBaseUrl = String(config?.apiBaseUrl || "").replace(/\/+$/, "");
      cloudAvailable = Boolean(apiBaseUrl);
      return config;
    } catch {
      cloudAvailable = false;
      return null;
    }
  }

  async function ensureFirebaseAuth() {
    if (firebaseAuth) return firebaseAuth;
    const cfg = await ensureConfig();
    if (!cfg?.firebaseConfig?.apiKey) return null;
    const appMod = await import(`https://www.gstatic.com/firebasejs/${FIREBASE_SDK_VER}/firebase-app.js`);
    const authMod = await import(`https://www.gstatic.com/firebasejs/${FIREBASE_SDK_VER}/firebase-auth.js`);
    firebaseMod = authMod;
    const existingApps = appMod.getApps();
    firebaseApp = existingApps.length > 0 ? existingApps[0] : appMod.initializeApp(cfg.firebaseConfig);
    firebaseAuth = authMod.getAuth(firebaseApp);

    authMod.onAuthStateChanged(firebaseAuth, async (user) => {
      authUser = user || null;
      authReady = true;
      authFallbackUrl = null;
      if (user) {
        await fetchMe().catch(() => {});
        await flushPendingQueue().catch(() => {});
      } else {
        profile = { uid: null, ownerTag: null, displayName: "", isAdmin: false, mySubmissions: [] };
        adminQueue = { pendingSubmissions: [], openReports: [], loaded: false };
      }
      emit();
    });
    return firebaseAuth;
  }

  async function init() {
    if (initPromise) return initPromise;
    initPromise = (async () => {
      const cfg = await ensureConfig();
      if (!cfg) {
        authReady = true;
        emit();
        return getState();
      }
      // 預載 Firebase Auth 僅在瀏覽器環境且有設定時執行
      if (typeof window !== "undefined") {
        ensureFirebaseAuth().catch((err) => {
          lastError = String(err?.message || "無法初始化登入模組");
          authReady = true;
          emit();
        });
      }
      return getState();
    })();
    return initPromise;
  }

  async function getIdToken(forceRefresh = false) {
    if (!firebaseAuth || !firebaseAuth.currentUser) return null;
    return firebaseAuth.currentUser.getIdToken(forceRefresh);
  }

  async function apiFetch(pathname, { method = "GET", body = null, authRequired = false } = {}) {
    await ensureConfig();
    if (!apiBaseUrl) {
      return { ok: false, status: 0, error: "尚未設定雲端天梯伺服器連線。" };
    }
    const headers = {};
    if (body !== null) headers["Content-Type"] = "application/json";
    const token = await getIdToken(false).catch(() => null);
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    } else if (authRequired) {
      return { ok: false, status: 401, error: "請先使用 Google 帳號登入。" };
    }
    try {
      const res = await fetch(`${apiBaseUrl}${pathname}`, {
        method,
        headers,
        body: body !== null ? JSON.stringify(body) : undefined,
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        return {
          ok: false,
          status: res.status,
          error: json?.error || `連線錯誤 (${res.status})`,
          hardErrors: json?.hardErrors || [],
          data: json,
        };
      }
      lastError = "";
      return { ok: true, status: res.status, data: json };
    } catch {
      lastError = "目前無法連線至雲端天梯伺服器。";
      return { ok: false, status: 0, error: lastError };
    }
  }

  async function signIn() {
    if (typeof window !== "undefined" && window.location?.hostname === "127.0.0.1") {
      const standalone = new URL(window.location.href);
      standalone.hostname = "localhost";
      window.location.replace(standalone.toString());
      return { ok: false, error: "正在切換至 localhost 以進行 Google 登入…" };
    }
    const auth = await ensureFirebaseAuth();
    if (!auth || !firebaseMod) {
      return { ok: false, error: "雲端登入服務尚未就緒。" };
    }
    const standaloneUrl = typeof window !== "undefined" ? window.location.href : "";
    try {
      const provider = new firebaseMod.GoogleAuthProvider();
      await firebaseMod.signInWithPopup(auth, provider);
      authFallbackUrl = null;
      await fetchMe().catch(() => {});
      await flushPendingQueue().catch(() => {});
      emit();
      return { ok: true };
    } catch (err) {
      const code = err?.code || "";
      if (
        (typeof window !== "undefined" && window.self !== window.top) ||
        code === "auth/popup-blocked" ||
        code === "auth/popup-closed-by-user" ||
        code === "auth/cancelled-popup-request" ||
        code === "auth/unauthorized-domain"
      ) {
        authFallbackUrl = standaloneUrl;
        emit();
        return {
          ok: false,
          code,
          fallbackUrl: standaloneUrl,
          error: "瀏覽器阻擋或限制了登入彈窗，請點選「在新分頁開啟登入」完成 Google 驗證。",
        };
      }
      return { ok: false, error: `Google 登入失敗：${err?.message || code || "未知錯誤"}` };
    }
  }

  async function signOut() {
    if (!firebaseAuth || !firebaseMod) return;
    await firebaseMod.signOut(firebaseAuth);
    authUser = null;
    profile = { uid: null, ownerTag: null, displayName: "", isAdmin: false, mySubmissions: [] };
    adminQueue = { pendingSubmissions: [], openReports: [], loaded: false };
    emit();
  }

  async function fetchBoard({ view = "tier", tier = 1, pantheon = "all", force = false } = {}) {
    const cleanView = view === "overview" ? "overview" : "tier";
    const cleanTier = Math.max(1, Math.round(Number(tier) || 1));
    const cleanPan = pantheon || "all";
    const cacheKey = `${cleanView}|${cleanTier}|${cleanPan}`;
    const cached = boardCache.get(cacheKey);
    const now = Date.now();
    if (!force && cached && now < (cached.nextRefreshAtMs || 0)) {
      return { ok: true, fromCache: true, data: cached.data };
    }
    const qs = new URLSearchParams({
      view: cleanView,
      tier: String(cleanTier),
      pantheon: cleanPan,
    });
    const res = await apiFetch(`/api/v1/ladder/board?${qs.toString()}`);
    if (res.ok && res.data) {
      const nextRefreshAtMs = Number(res.data.nextRefreshAtMs) || now + 300_000;
      boardCache.set(cacheKey, { data: res.data, nextRefreshAtMs });
      lastMeta = {
        generatedAtMs: Number(res.data.generatedAtMs) || now,
        nextRefreshAtMs,
        availableTiers: Array.isArray(res.data.availableTiers) ? res.data.availableTiers : [],
        totalEntries: Number(res.data.totalEntries) || 0,
      };
      emit();
    }
    return res;
  }

  async function fetchEntryDetail(submissionId) {
    return apiFetch(`/api/v1/ladder/entry/${encodeURIComponent(submissionId)}`);
  }

  async function fetchMe() {
    if (!authUser) return { ok: false, status: 401, error: "尚未登入" };
    const res = await apiFetch("/api/v1/ladder/me", { authRequired: true });
    if (res.ok && res.data) {
      profile = {
        uid: res.data.uid,
        ownerTag: res.data.ownerTag || null,
        displayName: res.data.displayName || authUser.displayName || "",
        isAdmin: Boolean(res.data.isAdmin),
        mySubmissions: Array.isArray(res.data.mySubmissions) ? res.data.mySubmissions : [],
      };
      emit();
    }
    return res;
  }

  async function updateDisplayName(displayName) {
    const res = await apiFetch("/api/v1/ladder/profile", {
      method: "POST",
      body: { displayName },
      authRequired: true,
    });
    if (res.ok && res.data?.displayName) {
      profile.displayName = res.data.displayName;
      boardCache.clear();
      emit();
    }
    return res;
  }

  function enqueuePending(payload) {
    if (!payload?.runId) return;
    const list = safeReadPending().filter((it) => it?.runId !== payload.runId);
    list.unshift(payload);
    safeWritePending(list);
    emit();
  }

  async function submitRun(payload, { enqueueOnOffline = true } = {}) {
    if (!payload) return { ok: false, error: "缺少結算資料。" };
    if (!authUser) {
      return { ok: false, status: 401, error: "請先使用 Google 帳號登入後上傳。" };
    }
    const res = await apiFetch("/api/v1/ladder/submit", {
      method: "POST",
      body: payload,
      authRequired: true,
    });
    if (res.ok) {
      const next = safeReadPending().filter((it) => it?.runId !== payload.runId);
      safeWritePending(next);
      await fetchMe().catch(() => {});
      emit();
      return res;
    }
    if (enqueueOnOffline && (res.status === 0 || res.status >= 500 || res.status === 429)) {
      enqueuePending(payload);
    }
    return res;
  }

  async function flushPendingQueue() {
    if (!authUser) return { uploaded: 0, remaining: safeReadPending().length };
    const queue = safeReadPending();
    if (queue.length === 0) return { uploaded: 0, remaining: 0 };
    const remain = [];
    let uploaded = 0;
    for (const payload of queue) {
      const res = await apiFetch("/api/v1/ladder/submit", {
        method: "POST",
        body: payload,
        authRequired: true,
      });
      if (res.ok) {
        uploaded += 1;
      } else if (res.status === 422 || res.status === 400) {
        // 硬拒絕不再重試
      } else {
        remain.push(payload);
      }
    }
    safeWritePending(remain);
    if (uploaded > 0) await fetchMe().catch(() => {});
    emit();
    return { uploaded, remaining: remain.length };
  }

  async function reportEntry({ submissionId, reasonCode, detail = "" }) {
    return apiFetch("/api/v1/ladder/report", {
      method: "POST",
      body: { submissionId, reasonCode, detail },
      authRequired: true,
    });
  }

  async function fetchAdminQueue() {
    const res = await apiFetch("/api/v1/ladder/admin/queue", { authRequired: true });
    if (res.ok && res.data) {
      adminQueue = {
        pendingSubmissions: res.data.pendingSubmissions || [],
        openReports: res.data.openReports || [],
        loaded: true,
      };
      emit();
    }
    return res;
  }

  async function adminReview(payload) {
    const res = await apiFetch("/api/v1/ladder/admin/review", {
      method: "POST",
      body: payload,
      authRequired: true,
    });
    if (res.ok) {
      boardCache.clear();
      await fetchAdminQueue().catch(() => {});
      await fetchBoard({ force: true }).catch(() => {});
    }
    return res;
  }

  return {
    init,
    getState,
    signIn,
    signOut,
    fetchBoard,
    fetchEntryDetail,
    fetchMe,
    updateDisplayName,
    submitRun,
    flushPendingQueue,
    getPendingCount: () => safeReadPending().length,
    reportEntry,
    fetchAdminQueue,
    adminReview,
  };
}
