import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DATA_FILES, buildDataMaps } from "../js/dataLoader.js";
import { LADDER_RULES_VERSION, validateLadderSubmission } from "../js/ladderValidator.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_ROOT_DIR = path.resolve(__dirname, "..");

export const SEASON_ID = "permanent";
export const ADMIN_EMAIL = "workyukai@gmail.com";
export const REFRESH_INTERVAL_MS = 5 * 60 * 1000;
const MAX_BODY_BYTES = 256 * 1024;
const VALID_REPORT_REASONS = new Set(["suspicious_time", "suspicious_dps", "illegal_gear", "other"]);
const REPORT_REASON_LABELS = Object.freeze({
  suspicious_time: "通關時間異常",
  suspicious_dps: "傷害／DPS 異常",
  illegal_gear: "裝備或技能異常",
  other: "其他原因",
});

const MIME_TYPES = Object.freeze({
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
});

export function loadNodeGameData(rootDir = DEFAULT_ROOT_DIR) {
  const raw = {};
  for (const [key, filename] of Object.entries(DATA_FILES)) {
    const filePath = path.join(rootDir, "data", filename);
    raw[key] = JSON.parse(fs.readFileSync(filePath, "utf8"));
  }
  return buildDataMaps(raw);
}

export function sanitizeDisplayName(raw, fallback = "降神挑戰者") {
  const cleaned = String(raw ?? "")
    .replace(/[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 24);
  return cleaned.length >= 1 ? cleaned : fallback;
}

function makeOwnerTag(uid) {
  return crypto.createHash("sha256").update(`mvs-owner:${uid}`).digest("hex").slice(0, 12);
}

function makeSubmissionId(uid, runId) {
  return crypto.createHash("sha256").update(`mvs-sub:${uid}:${runId}`).digest("hex").slice(0, 32);
}

function makeBestDocId(seasonId, fearTier, uid, charId) {
  const safeChar = String(charId || "default").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64);
  return `${seasonId}__t${fearTier}__${uid}__${safeChar}`;
}

function makeReportDocId(submissionId, reporterUid) {
  return `${submissionId}__${reporterUid}`;
}

function isAdminUser(user) {
  return Boolean(user && user.email === ADMIN_EMAIL && user.email_verified === true);
}

function isAllowedOrigin(origin) {
  if (!origin) return false;
  if (origin === "https://cashkg.github.io") return true;
  if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return true;
  if (/^https:\/\/[a-z0-9-]+\.(run\.app|cloud\.run)$/i.test(origin)) return true;
  return false;
}

function setCorsHeaders(req, res) {
  const origin = req.headers.origin;
  if (isAllowedOrigin(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
  }
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
  res.setHeader("Access-Control-Max-Age", "600");
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(body);
}

async function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(Object.assign(new Error("請求內容過大"), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      if (!text.trim()) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(Object.assign(new Error("JSON 格式無效"), { statusCode: 400 }));
      }
    });
    req.on("error", reject);
  });
}

function makeCharTag(uid, charId) {
  return makeOwnerTag(`${uid || ""}:${charId || "default"}`);
}

function toPublicEntry(doc) {
  return {
    submissionId: doc.submissionId,
    ownerTag: doc.ownerTag || makeOwnerTag(doc.accountUid || ""),
    charTag: doc.charTag || makeCharTag(doc.accountUid, doc.charId),
    displayName: doc.displayName || "降神挑戰者",
    charName: doc.charName || "",
    pantheonId: doc.pantheonId || "norse",
    bloodlineId: doc.bloodlineId || "frostborn",
    fearTier: Number(doc.fearTier) || 1,
    clearTimeMs: Number(doc.clearTimeMs) || 0,
    elapsedSec: Number(doc.elapsedSec) || 0,
    level: Number(doc.level) || 1,
    avgDps: Number(doc.avgDps) || 0,
    peakDps: Number(doc.peakDps) || 0,
    maxSingleHit: Number(doc.maxSingleHit) || 0,
    kills: Number(doc.kills) || 0,
    reportCount: Number(doc.reportCount) || 0,
    achievedAtMs: Number(doc.achievedAtMs) || 0,
    status: doc.status || "approved",
  };
}

function compareByTime(a, b) {
  if (a.clearTimeMs !== b.clearTimeMs) return a.clearTimeMs - b.clearTimeMs;
  return a.achievedAtMs - b.achievedAtMs;
}

function compareOverview(a, b) {
  if (a.fearTier !== b.fearTier) return b.fearTier - a.fearTier;
  return compareByTime(a, b);
}

/**
 * 測試用記憶體儲存轉接器（介面與 createFirestoreStore 完全一致）
 */
export function createMemoryStore() {
  const profiles = new Map();
  const submissions = new Map();
  const bests = new Map();
  const snapshots = new Map();
  const reports = new Map();

  return {
    async getProfile(uid) {
      const p = profiles.get(uid);
      return p ? { ...p } : null;
    },
    async setProfile(uid, data) {
      profiles.set(uid, { ...data });
    },
    async getSubmission(submissionId) {
      const s = submissions.get(submissionId);
      return s ? structuredClone(s) : null;
    },
    async setSubmission(submissionId, data) {
      submissions.set(submissionId, structuredClone(data));
    },
    async listSubmissionsByUser(uid, limit = 50) {
      return [...submissions.values()]
        .filter((s) => s.accountUid === uid)
        .sort((a, b) => b.achievedAtMs - a.achievedAtMs)
        .slice(0, limit)
        .map((s) => structuredClone(s));
    },
    async listPendingSubmissions(limit = 100) {
      return [...submissions.values()]
        .filter((s) => s.status === "pending_review")
        .sort((a, b) => b.achievedAtMs - a.achievedAtMs)
        .slice(0, limit)
        .map((s) => structuredClone(s));
    },
    async listApprovedSubmissionsForCharTier(seasonId, fearTier, uid, charId) {
      return [...submissions.values()]
        .filter(
          (s) =>
            s.seasonId === seasonId &&
            s.fearTier === fearTier &&
            s.accountUid === uid &&
            s.charId === charId &&
            s.status === "approved"
        )
        .sort(compareByTime)
        .map((s) => structuredClone(s));
    },
    async getBest(docId) {
      const b = bests.get(docId);
      return b ? structuredClone(b) : null;
    },
    async setBest(docId, data) {
      bests.set(docId, structuredClone(data));
    },
    async deleteBest(docId) {
      bests.delete(docId);
    },
    async listAllBest(seasonId) {
      return [...bests.values()]
        .filter((b) => b.seasonId === seasonId)
        .map((b) => structuredClone(b));
    },
    async getSnapshot(snapshotId) {
      const sn = snapshots.get(snapshotId);
      return sn ? structuredClone(sn) : null;
    },
    async setSnapshot(snapshotId, data) {
      snapshots.set(snapshotId, structuredClone(data));
    },
    async getReport(reportId) {
      const r = reports.get(reportId);
      return r ? structuredClone(r) : null;
    },
    async setReport(reportId, data) {
      reports.set(reportId, structuredClone(data));
    },
    async listOpenReports(limit = 100) {
      return [...reports.values()]
        .filter((r) => r.status === "open")
        .sort((a, b) => b.createdAtMs - a.createdAtMs)
        .slice(0, limit)
        .map((r) => structuredClone(r));
    },
    async listReportsForSubmission(submissionId) {
      return [...reports.values()]
        .filter((r) => r.submissionId === submissionId)
        .map((r) => structuredClone(r));
    },
  };
}

function createFirestoreStore(db) {
  const colProfiles = db.collection("ladder_profiles");
  const colSubs = db.collection("ladder_submissions");
  const colBests = db.collection("ladder_best");
  const colSnapshots = db.collection("ladder_snapshots");
  const colReports = db.collection("ladder_reports");

  return {
    async getProfile(uid) {
      const snap = await colProfiles.doc(uid).get();
      return snap.exists ? snap.data() : null;
    },
    async setProfile(uid, data) {
      await colProfiles.doc(uid).set(data);
    },
    async getSubmission(submissionId) {
      const snap = await colSubs.doc(submissionId).get();
      return snap.exists ? snap.data() : null;
    },
    async setSubmission(submissionId, data) {
      await colSubs.doc(submissionId).set(data);
    },
    async listSubmissionsByUser(uid, limit = 50) {
      const qs = await colSubs.where("accountUid", "==", uid).limit(limit * 2).get();
      return qs.docs
        .map((d) => d.data())
        .sort((a, b) => (b.achievedAtMs || 0) - (a.achievedAtMs || 0))
        .slice(0, limit);
    },
    async listPendingSubmissions(limit = 100) {
      const qs = await colSubs.where("status", "==", "pending_review").limit(limit).get();
      return qs.docs
        .map((d) => d.data())
        .sort((a, b) => (b.achievedAtMs || 0) - (a.achievedAtMs || 0));
    },
    async listApprovedSubmissionsForCharTier(seasonId, fearTier, uid, charId) {
      const qs = await colSubs
        .where("accountUid", "==", uid)
        .limit(200)
        .get();
      return qs.docs
        .map((d) => d.data())
        .filter((s) => s.seasonId === seasonId && s.fearTier === fearTier && s.charId === charId && s.status === "approved")
        .sort(compareByTime);
    },
    async getBest(docId) {
      const snap = await colBests.doc(docId).get();
      return snap.exists ? snap.data() : null;
    },
    async setBest(docId, data) {
      await colBests.doc(docId).set(data);
    },
    async deleteBest(docId) {
      await colBests.doc(docId).delete();
    },
    async listAllBest(seasonId) {
      const qs = await colBests.where("seasonId", "==", seasonId).limit(5000).get();
      return qs.docs.map((d) => d.data());
    },
    async getSnapshot(snapshotId) {
      const snap = await colSnapshots.doc(snapshotId).get();
      return snap.exists ? snap.data() : null;
    },
    async setSnapshot(snapshotId, data) {
      await colSnapshots.doc(snapshotId).set(data);
    },
    async getReport(reportId) {
      const snap = await colReports.doc(reportId).get();
      return snap.exists ? snap.data() : null;
    },
    async setReport(reportId, data) {
      await colReports.doc(reportId).set(data);
    },
    async listOpenReports(limit = 100) {
      const qs = await colReports.where("status", "==", "open").limit(limit).get();
      return qs.docs
        .map((d) => d.data())
        .sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0));
    },
    async listReportsForSubmission(submissionId) {
      const qs = await colReports.where("submissionId", "==", submissionId).limit(200).get();
      return qs.docs.map((d) => d.data());
    },
  };
}

export function createLadderServer({
  data,
  store,
  authVerifier,
  refreshIntervalMs = REFRESH_INTERVAL_MS,
  nowFn = () => Date.now(),
  rootDir = DEFAULT_ROOT_DIR,
} = {}) {
  let memMeta = null;
  const memTiers = new Map();
  let rebuildPromise = null;
  const rateBuckets = new Map();

  function checkRateLimit(key, maxCount, windowMs) {
    const now = nowFn();
    let arr = rateBuckets.get(key);
    if (!arr) {
      arr = [];
      rateBuckets.set(key, arr);
    }
    while (arr.length > 0 && now - arr[0] > windowMs) arr.shift();
    if (arr.length >= maxCount) return false;
    arr.push(now);
    if (rateBuckets.size > 2000) {
      const firstKey = rateBuckets.keys().next().value;
      rateBuckets.delete(firstKey);
    }
    return true;
  }

  async function resolveAuth(req, required = true) {
    const header = String(req.headers.authorization || "");
    const match = header.match(/^Bearer\s+(.+)$/i);
    if (!match) {
      if (required) throw Object.assign(new Error("請先使用 Google 帳號登入"), { statusCode: 401 });
      return null;
    }
    try {
      const decoded = await authVerifier(match[1].trim());
      if (!decoded?.uid) throw new Error("missing uid");
      return {
        uid: String(decoded.uid),
        email: String(decoded.email || ""),
        email_verified: Boolean(decoded.email_verified),
        name: String(decoded.name || ""),
      };
    } catch {
      if (required) throw Object.assign(new Error("登入憑證無效或已過期，請重新登入"), { statusCode: 401 });
      return null;
    }
  }

  async function rebuildSnapshots(force = false) {
    const now = nowFn();
    if (!force && memMeta && now < memMeta.nextRefreshAtMs) {
      return memMeta;
    }
    if (rebuildPromise) return rebuildPromise;

    rebuildPromise = (async () => {
      try {
        if (!force) {
          const persistedMeta = await store.getSnapshot(`${SEASON_ID}_meta`);
          if (persistedMeta && now < persistedMeta.nextRefreshAtMs) {
            memMeta = persistedMeta;
            return memMeta;
          }
        }
        const allBestRaw = await store.listAllBest(SEASON_ID);
        const allBest = allBestRaw.map(toPublicEntry);

        // 1. 各層獨立競速榜
        const tierGroups = new Map();
        for (const e of allBest) {
          if (!tierGroups.has(e.fearTier)) tierGroups.set(e.fearTier, []);
          tierGroups.get(e.fearTier).push(e);
        }
        const availableTiers = [...tierGroups.keys()].sort((a, b) => b - a);
        const generatedAtMs = nowFn();
        const nextRefreshAtMs = generatedAtMs + refreshIntervalMs;

        memTiers.clear();
        for (const tier of availableTiers) {
          const list = tierGroups.get(tier).sort(compareByTime);
          const byPantheon = {};
          for (const e of list) {
            if (!byPantheon[e.pantheonId]) byPantheon[e.pantheonId] = [];
            if (byPantheon[e.pantheonId].length < 100) {
              byPantheon[e.pantheonId].push(e);
            }
          }
          const tierSnap = {
            snapshotId: `${SEASON_ID}_tier_${tier}`,
            seasonId: SEASON_ID,
            tier,
            generatedAtMs,
            nextRefreshAtMs,
            all: list.slice(0, 100),
            byPantheon,
          };
          memTiers.set(tier, tierSnap);
          await store.setSnapshot(tierSnap.snapshotId, tierSnap);
        }

        // 2. 最高層總覽（每隻角色僅取其歷史最高層最佳成績）
        const charPeakMap = new Map();
        for (const e of allBest) {
          const k = e.charTag || `${e.ownerTag}::${e.charName}::${e.pantheonId}`;
          const prev = charPeakMap.get(k);
          if (!prev || compareOverview(e, prev) < 0) {
            charPeakMap.set(k, e);
          }
        }
        const overviewAll = [...charPeakMap.values()].sort(compareOverview);
        const overviewByPantheon = {};
        for (const e of overviewAll) {
          if (!overviewByPantheon[e.pantheonId]) overviewByPantheon[e.pantheonId] = [];
          if (overviewByPantheon[e.pantheonId].length < 100) {
            overviewByPantheon[e.pantheonId].push(e);
          }
        }

        const meta = {
          snapshotId: `${SEASON_ID}_meta`,
          seasonId: SEASON_ID,
          generatedAtMs,
          nextRefreshAtMs,
          availableTiers,
          totalEntries: allBest.length,
          overview: {
            all: overviewAll.slice(0, 100),
            byPantheon: overviewByPantheon,
          },
        };
        memMeta = meta;
        await store.setSnapshot(meta.snapshotId, meta);
        return meta;
      } finally {
        rebuildPromise = null;
      }
    })();
    return rebuildPromise;
  }

  async function upsertBestIfBetter(sub) {
    const docId = makeBestDocId(sub.seasonId, sub.fearTier, sub.accountUid, sub.charId);
    const existing = await store.getBest(docId);
    if (!existing || compareByTime(sub, existing) < 0) {
      await store.setBest(docId, {
        docId,
        submissionId: sub.submissionId,
        seasonId: sub.seasonId,
        fearTier: sub.fearTier,
        accountUid: sub.accountUid,
        ownerTag: sub.ownerTag,
        charTag: sub.charTag || makeCharTag(sub.accountUid, sub.charId),
        displayName: sub.displayName,
        charId: sub.charId,
        charName: sub.charName,
        pantheonId: sub.pantheonId,
        bloodlineId: sub.bloodlineId,
        level: sub.level,
        clearTimeMs: sub.clearTimeMs,
        elapsedSec: sub.elapsedSec,
        avgDps: sub.avgDps,
        peakDps: sub.peakDps,
        maxSingleHit: sub.maxSingleHit,
        kills: sub.kills,
        reportCount: sub.reportCount || 0,
        achievedAtMs: sub.achievedAtMs,
        status: "approved",
      });
      return true;
    }
    return false;
  }

  async function handleStatic(req, res, pathname) {
    const rel = pathname === "/" ? "/index.html" : pathname;
    const forbidden = ["/server", "/node_modules", "/.git", "/firestore.rules", "/firebase-blueprint.json", "/firebase-applet-config.json", "/package.json", "/package-lock.json", "/.firebaserc", "/.gcloudignore"];
    if (forbidden.some((prefix) => rel === prefix || rel.startsWith(`${prefix}/`))) {
      sendJson(res, 404, { error: "Not found" });
      return;
    }
    const safePath = path.resolve(rootDir, `.${path.posix.normalize(rel)}`);
    if (!safePath.startsWith(rootDir + path.sep)) {
      sendJson(res, 403, { error: "Forbidden" });
      return;
    }
    try {
      const stat = fs.statSync(safePath);
      if (!stat.isFile()) {
        sendJson(res, 404, { error: "Not found" });
        return;
      }
      const ext = path.extname(safePath).toLowerCase();
      const noStoreExts = new Set([".html", ".js", ".mjs", ".css", ".json"]);
      res.writeHead(200, {
        "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
        "Cache-Control": noStoreExts.has(ext)
          ? "no-cache, no-store, must-revalidate"
          : "public, max-age=300",
      });
      fs.createReadStream(safePath).pipe(res);
    } catch {
      sendJson(res, 404, { error: "Not found" });
    }
  }

  async function handleRequest(req, res) {
    setCorsHeaders(req, res);
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    const url = new URL(req.url || "/", "http://localhost");
    const pathname = url.pathname;

    try {
      if ((pathname === "/healthz" || pathname === "/api/v1/health") && req.method === "GET") {
        sendJson(res, 200, { ok: true, rulesVersion: LADDER_RULES_VERSION, seasonId: SEASON_ID });
        return;
      }

      if (pathname === "/api/v1/ladder/board" && req.method === "GET") {
        const view = url.searchParams.get("view") === "overview" ? "overview" : "tier";
        const pantheon = url.searchParams.get("pantheon") || "all";
        const reqTier = Math.max(1, Math.min(500, Math.round(Number(url.searchParams.get("tier")) || 1)));
        const meta = await rebuildSnapshots(false);
        const now = nowFn();

        let entries = [];
        let activeTier = reqTier;
        if (view === "overview") {
          entries =
            pantheon === "all"
              ? meta.overview?.all || []
              : meta.overview?.byPantheon?.[pantheon] || [];
        } else {
          let tierSnap = memTiers.get(reqTier);
          if (!tierSnap) {
            tierSnap = await store.getSnapshot(`${SEASON_ID}_tier_${reqTier}`);
            if (tierSnap) memTiers.set(reqTier, tierSnap);
          }
          entries =
            !tierSnap
              ? []
              : pantheon === "all"
              ? tierSnap.all || []
              : tierSnap.byPantheon?.[pantheon] || [];
        }

        sendJson(res, 200, {
          ok: true,
          seasonId: SEASON_ID,
          view,
          tier: activeTier,
          pantheon,
          availableTiers: meta.availableTiers || [],
          totalEntries: meta.totalEntries || 0,
          generatedAtMs: meta.generatedAtMs,
          nextRefreshAtMs: meta.nextRefreshAtMs,
          refreshIntervalMs,
          serverNowMs: now,
          entries: entries.map((e, idx) => ({ ...e, rank: idx + 1 })),
        });
        return;
      }

      if (pathname.startsWith("/api/v1/ladder/entry/") && req.method === "GET") {
        const submissionId = decodeURIComponent(pathname.slice("/api/v1/ladder/entry/".length)).trim();
        if (!submissionId || submissionId.length > 128) {
          sendJson(res, 400, { ok: false, error: "無效的紀錄編號" });
          return;
        }
        const sub = await store.getSubmission(submissionId);
        if (!sub || sub.status === "rejected") {
          sendJson(res, 404, { ok: false, error: "找不到該筆公開通關紀錄" });
          return;
        }
        const user = await resolveAuth(req, false);
        const canSeeReviewMeta = Boolean(user && (user.uid === sub.accountUid || isAdminUser(user)));
        if (sub.status === "pending_review" && !canSeeReviewMeta) {
          sendJson(res, 404, { ok: false, error: "該紀錄尚在複審中" });
          return;
        }
        sendJson(res, 200, {
          ok: true,
          entry: {
            ...toPublicEntry(sub),
            topDamageSources: Array.isArray(sub.topDamageSources) ? sub.topDamageSources : [],
            buildSnapshot: sub.buildSnapshot || null,
            softFlags: canSeeReviewMeta ? sub.softFlags || [] : [],
            validationMetrics: canSeeReviewMeta ? sub.validationMetrics || null : null,
            isMine: Boolean(user && user.uid === sub.accountUid),
          },
        });
        return;
      }

      if (pathname === "/api/v1/ladder/me" && req.method === "GET") {
        const user = await resolveAuth(req, true);
        const profile = await store.getProfile(user.uid);
        const displayName = profile?.displayName || sanitizeDisplayName(user.name, "降神挑戰者");
        const mySubs = await store.listSubmissionsByUser(user.uid, 50);
        sendJson(res, 200, {
          ok: true,
          uid: user.uid,
          ownerTag: makeOwnerTag(user.uid),
          displayName,
          isAdmin: isAdminUser(user),
          mySubmissions: mySubs.map((s) => ({
            ...toPublicEntry(s),
            softFlags: s.softFlags || [],
            hardErrors: s.hardErrors || [],
          })),
        });
        return;
      }

      if (pathname === "/api/v1/ladder/profile" && req.method === "POST") {
        const user = await resolveAuth(req, true);
        if (!checkRateLimit(`prof:${user.uid}`, 10, 60_000)) {
          sendJson(res, 429, { ok: false, error: "更新暱稱過於頻繁，請稍候再試" });
          return;
        }
        const body = await readJsonBody(req);
        const displayName = sanitizeDisplayName(body.displayName, "");
        if (!displayName) {
          sendJson(res, 400, { ok: false, error: "暱稱長度需為 1 至 24 個字元" });
          return;
        }
        await store.setProfile(user.uid, {
          uid: user.uid,
          displayName,
          updatedAt: nowFn(),
        });
        sendJson(res, 200, { ok: true, displayName });
        return;
      }

      if (pathname === "/api/v1/ladder/submit" && req.method === "POST") {
        const user = await resolveAuth(req, true);
        if (!checkRateLimit(`sub:${user.uid}`, 20, 60_000)) {
          sendJson(res, 429, { ok: false, error: "上傳請求過於頻繁，請稍候再試" });
          return;
        }
        const body = await readJsonBody(req);
        const submissionId = makeSubmissionId(user.uid, body?.runId || "");

        // 冪等重送保護
        const existing = await store.getSubmission(submissionId);
        if (existing) {
          const meta = await rebuildSnapshots(false);
          sendJson(res, 200, {
            ok: true,
            duplicate: true,
            submissionId,
            status: existing.status,
            softFlags: existing.softFlags || [],
            nextRefreshAtMs: meta.nextRefreshAtMs,
          });
          return;
        }

        const check = validateLadderSubmission(body, data);
        if (check.verdict === "rejected") {
          sendJson(res, 422, {
            ok: false,
            verdict: "rejected",
            hardErrors: check.hardErrors,
            error: check.hardErrors[0] || "異常檢查未通過",
          });
          return;
        }

        const profile = await store.getProfile(user.uid);
        const displayName = sanitizeDisplayName(
          profile?.displayName || body.displayName || user.name,
          "降神挑戰者"
        );
        const now = nowFn();
        const snap = body.buildSnapshot;
        const record = {
          submissionId,
          runId: String(body.runId),
          seasonId: SEASON_ID,
          rulesVersion: LADDER_RULES_VERSION,
          accountUid: user.uid,
          ownerTag: makeOwnerTag(user.uid),
          charTag: makeCharTag(user.uid, String(snap.charId || "default").slice(0, 128)),
          displayName,
          charId: String(snap.charId || "default").slice(0, 128),
          charName: sanitizeDisplayName(snap.charName, "無名導體"),
          pantheonId: String(snap.pantheonId),
          bloodlineId: String(snap.bloodlineId),
          fearTier: Math.round(Number(body.fearTier)),
          clearTimeMs: Math.round(Number(body.clearTimeMs)),
          elapsedSec: Number(body.elapsedSec),
          activeWallMs: Math.round(Number(body.activeWallMs) || 0),
          pausedDurationMs: Math.round(Number(body.pausedDurationMs) || 0),
          level: Math.round(Number(snap.level) || 1),
          kills: Math.round(Number(body.kills) || 0),
          damageDealt: Math.round(Number(body.damageDealt) || 0),
          maxSingleHit: Math.round(Number(body.maxSingleHit) || 0),
          avgDps: Math.round(Number(body.avgDps) || 0),
          peakDps: Math.round(Number(body.peakDps) || 0),
          topDamageSources: Array.isArray(body.topDamageSources) ? body.topDamageSources.slice(0, 12) : [],
          bossKills: Array.isArray(body.bossKills) ? body.bossKills.slice(0, 24) : [],
          buildSnapshot: snap,
          status: check.verdict === "pending_review" ? "pending_review" : "approved",
          softFlags: check.softFlags,
          hardErrors: [],
          validationMetrics: check.metrics,
          reportCount: 0,
          achievedAtMs: now,
        };

        await store.setSubmission(submissionId, record);
        let updatedBest = false;
        if (record.status === "approved") {
          updatedBest = await upsertBestIfBetter(record);
        }
        const meta = await rebuildSnapshots(false);
        sendJson(res, 200, {
          ok: true,
          submissionId,
          status: record.status,
          updatedBest,
          softFlags: record.softFlags,
          nextRefreshAtMs: meta.nextRefreshAtMs,
          message:
            record.status === "pending_review"
              ? "已送入管理員複審佇列，暫不計入正式名次。"
              : "已登錄雲端，將於下次 5 分鐘結算更新名次。",
        });
        return;
      }

      if (pathname === "/api/v1/ladder/report" && req.method === "POST") {
        const user = await resolveAuth(req, true);
        if (!checkRateLimit(`rep:${user.uid}`, 15, 60_000)) {
          sendJson(res, 429, { ok: false, error: "檢舉操作過於頻繁，請稍候再試" });
          return;
        }
        const body = await readJsonBody(req);
        const submissionId = String(body?.submissionId || "").trim();
        const reasonCode = String(body?.reasonCode || "").trim();
        const detail = String(body?.detail || "").trim().slice(0, 240);

        if (!submissionId || !VALID_REPORT_REASONS.has(reasonCode)) {
          sendJson(res, 400, { ok: false, error: "請選擇有效的檢舉原因" });
          return;
        }
        const sub = await store.getSubmission(submissionId);
        if (!sub || sub.status === "rejected") {
          sendJson(res, 404, { ok: false, error: "找不到可檢舉的目標紀錄" });
          return;
        }
        if (sub.accountUid === user.uid) {
          sendJson(res, 400, { ok: false, error: "不能檢舉自己的通關紀錄" });
          return;
        }
        const reportId = makeReportDocId(submissionId, user.uid);
        const dup = await store.getReport(reportId);
        if (dup) {
          sendJson(res, 409, { ok: false, error: "你已經檢舉過此筆紀錄，請靜候管理員審核" });
          return;
        }

        const profile = await store.getProfile(user.uid);
        const reporterName = sanitizeDisplayName(profile?.displayName || user.name, "挑戰者");
        const reportDoc = {
          reportId,
          submissionId,
          targetDisplayName: sub.displayName,
          targetCharName: sub.charName,
          targetFearTier: sub.fearTier,
          targetClearTimeMs: sub.clearTimeMs,
          reporterUid: user.uid,
          reporterName,
          reasonCode,
          reasonLabel: REPORT_REASON_LABELS[reasonCode] || reasonCode,
          detail,
          status: "open",
          createdAtMs: nowFn(),
        };
        await store.setReport(reportId, reportDoc);

        sub.reportCount = (Number(sub.reportCount) || 0) + 1;
        await store.setSubmission(submissionId, sub);
        const bestId = makeBestDocId(sub.seasonId, sub.fearTier, sub.accountUid, sub.charId);
        const best = await store.getBest(bestId);
        if (best && best.submissionId === submissionId) {
          best.reportCount = sub.reportCount;
          await store.setBest(bestId, best);
        }

        sendJson(res, 200, {
          ok: true,
          reportId,
          reportCount: sub.reportCount,
          message: "已收到你的檢舉，管理員將進行查核。",
        });
        return;
      }

      if (pathname === "/api/v1/ladder/admin/queue" && req.method === "GET") {
        const user = await resolveAuth(req, true);
        if (!isAdminUser(user)) {
          sendJson(res, 403, { ok: false, error: "僅限管理員存取審核佇列" });
          return;
        }
        const pending = await store.listPendingSubmissions(100);
        const openReports = await store.listOpenReports(100);
        sendJson(res, 200, {
          ok: true,
          pendingSubmissions: pending.map((s) => ({
            ...toPublicEntry(s),
            softFlags: s.softFlags || [],
            validationMetrics: s.validationMetrics || null,
            topDamageSources: s.topDamageSources || [],
          })),
          openReports: openReports.map((r) => ({
            reportId: r.reportId,
            submissionId: r.submissionId,
            targetDisplayName: r.targetDisplayName,
            targetCharName: r.targetCharName,
            targetFearTier: r.targetFearTier,
            targetClearTimeMs: r.targetClearTimeMs,
            reporterName: r.reporterName,
            reasonCode: r.reasonCode,
            reasonLabel: r.reasonLabel,
            detail: r.detail,
            status: r.status,
            createdAtMs: r.createdAtMs,
          })),
        });
        return;
      }

      if (pathname === "/api/v1/ladder/admin/review" && req.method === "POST") {
        const user = await resolveAuth(req, true);
        if (!isAdminUser(user)) {
          sendJson(res, 403, { ok: false, error: "僅限管理員執行審核" });
          return;
        }
        const body = await readJsonBody(req);
        const action = String(body?.action || "");
        const now = nowFn();

        if (action === "dismiss_report") {
          const reportId = String(body?.reportId || "");
          const rep = await store.getReport(reportId);
          if (!rep) {
            sendJson(res, 404, { ok: false, error: "找不到該筆檢舉" });
            return;
          }
          rep.status = "dismissed";
          rep.reviewedAtMs = now;
          await store.setReport(reportId, rep);
          sendJson(res, 200, { ok: true, action: "dismiss_report", reportId });
          return;
        }

        const submissionId = String(body?.submissionId || "");
        const sub = await store.getSubmission(submissionId);
        if (!sub) {
          sendJson(res, 404, { ok: false, error: "找不到該筆通關紀錄" });
          return;
        }

        if (action === "approve") {
          sub.status = "approved";
          sub.reviewedAtMs = now;
          await store.setSubmission(submissionId, sub);
          await upsertBestIfBetter(sub);
          const reps = await store.listReportsForSubmission(submissionId);
          for (const r of reps) {
            if (r.status === "open") {
              r.status = "dismissed";
              r.reviewedAtMs = now;
              await store.setReport(r.reportId, r);
            }
          }
          await rebuildSnapshots(true);
          sendJson(res, 200, { ok: true, action: "approve", submissionId });
          return;
        }

        if (action === "reject") {
          sub.status = "rejected";
          sub.reviewedAtMs = now;
          await store.setSubmission(submissionId, sub);

          const reps = await store.listReportsForSubmission(submissionId);
          for (const r of reps) {
            if (r.status === "open") {
              r.status = "actioned";
              r.reviewedAtMs = now;
              await store.setReport(r.reportId, r);
            }
          }

          // 若該筆為該角色當層最佳，移除或回退至次佳合法通關紀錄
          const bestId = makeBestDocId(sub.seasonId, sub.fearTier, sub.accountUid, sub.charId);
          const curBest = await store.getBest(bestId);
          let fallbackRestored = false;
          if (curBest && curBest.submissionId === submissionId) {
            const alts = await store.listApprovedSubmissionsForCharTier(
              sub.seasonId,
              sub.fearTier,
              sub.accountUid,
              sub.charId
            );
            const nextBest = alts.find((a) => a.submissionId !== submissionId);
            if (nextBest) {
              await store.setBest(bestId, {
                ...toPublicEntry(nextBest),
                docId: bestId,
                seasonId: nextBest.seasonId,
                accountUid: nextBest.accountUid,
                charId: nextBest.charId,
                charTag: nextBest.charTag || makeCharTag(nextBest.accountUid, nextBest.charId),
              });
              fallbackRestored = true;
            } else {
              await store.deleteBest(bestId);
            }
          }
          await rebuildSnapshots(true);
          sendJson(res, 200, { ok: true, action: "reject", submissionId, fallbackRestored });
          return;
        }

        sendJson(res, 400, { ok: false, error: "不支援的審核動作" });
        return;
      }

      if (pathname.startsWith("/api/")) {
        sendJson(res, 404, { ok: false, error: "API route not found" });
        return;
      }

      await handleStatic(req, res, pathname);
    } catch (err) {
      const code = Number(err?.statusCode) || 500;
      if (code >= 500) console.error("[ladder-api]", err);
      sendJson(res, code, { ok: false, error: code >= 500 ? "伺服器發生暫時錯誤，請稍後再試" : err.message });
    }
  }

  return {
    server: http.createServer((req, res) => {
      handleRequest(req, res);
    }),
    handleRequest,
    rebuildSnapshots,
    store,
  };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const { initializeApp } = await import("firebase-admin/app");
  const { getAuth } = await import("firebase-admin/auth");
  const { getFirestore } = await import("firebase-admin/firestore");

  let databaseId = process.env.FIRESTORE_DATABASE_ID || "mvs-ladder-db";
  let projectId = process.env.GOOGLE_CLOUD_PROJECT || process.env.GCLOUD_PROJECT || undefined;
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(DEFAULT_ROOT_DIR, "firebase-applet-config.json"), "utf8"));
    if (cfg.firestoreDatabaseId && !process.env.FIRESTORE_DATABASE_ID) databaseId = cfg.firestoreDatabaseId;
    if (cfg.projectId && !projectId) projectId = cfg.projectId;
  } catch {
    // 忽略缺少本地設定檔的情況
  }

  const fbApp = initializeApp(projectId ? { projectId } : undefined);
  const auth = getAuth(fbApp);
  const db = getFirestore(fbApp, databaseId);
  const data = loadNodeGameData(DEFAULT_ROOT_DIR);

  const { server } = createLadderServer({
    data,
    store: createFirestoreStore(db),
    authVerifier: (token) => auth.verifyIdToken(token),
    rootDir: DEFAULT_ROOT_DIR,
  });

  const port = Number(process.env.PORT) || 8080;
  server.listen(port, "0.0.0.0", () => {
    console.log(`Mythic Vessel Survivors ladder API listening on 0.0.0.0:${port} (db=${databaseId})`);
  });
}
