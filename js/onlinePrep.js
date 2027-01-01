/**
 * 線上天梯與拍賣場 Phase 0 零依賴前置地基（v2.0）：
 * - 無外部匯入，避免與 charms.js / runes.js / loot.js / state.js 產生循環依賴
 * - 11 欄裝備身分與血統資訊（maxTrades 預設 null，對齊自由市場決策）
 * - RunTelemetry、BuildSnapshot、FinalizeSummary 輕量結算採集
 * - 正式版隱藏內建掛機開關（isDevBotUnlocked）
 * - Level 1 離線存檔防篡改校驗簽章（雙 32-bit FNV-1a）
 */

export const RULES_VERSION = "2.0.0-p0";
export const ITEM_SCHEMA_VERSION = 2;

export const VALID_MODES = Object.freeze(["offline", "season_trade", "season_ssf", "eternal"]);
export const VALID_ORIGINS = Object.freeze(["drop", "forge", "gamble", "quest", "trade", "starter"]);

export function generateItemUid(prefix = "itm") {
  const cleanPrefix = String(prefix || "itm").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 12) || "itm";
  const ts = Date.now().toString(36);
  let rand = "";
  try {
    if (typeof globalThis !== "undefined" && typeof globalThis.crypto?.randomUUID === "function") {
      rand = globalThis.crypto.randomUUID().replace(/-/g, "").slice(0, 12);
    }
  } catch {
    rand = "";
  }
  if (!rand) {
    rand = `${Math.random().toString(16).slice(2, 8)}${Math.random().toString(16).slice(2, 8)}`.slice(0, 12);
  }
  return `uid_${cleanPrefix}_${ts}_${rand}`;
}

export function buildItemLineage(raw = {}, fallbackId = null) {
  const src = raw && typeof raw === "object" ? raw : {};
  const itemUid =
    typeof src.itemUid === "string" && src.itemUid.trim()
      ? src.itemUid.trim()
      : typeof fallbackId === "string" && fallbackId.trim()
      ? fallbackId.trim()
      : generateItemUid("itm");
  const seasonId = typeof src.seasonId === "string" && src.seasonId.trim() ? src.seasonId.trim() : "offline";
  const mode = VALID_MODES.includes(src.mode) ? src.mode : "offline";
  const origin = VALID_ORIGINS.includes(src.origin) ? src.origin : "drop";
  const originRunId = typeof src.originRunId === "string" && src.originRunId.trim() ? src.originRunId.trim() : null;
  const tradeCount = Number.isFinite(Number(src.tradeCount)) ? Math.max(0, Math.round(Number(src.tradeCount))) : 0;
  const rawMaxTrades = src.maxTrades;
  const maxTrades =
    rawMaxTrades === null || rawMaxTrades === undefined || rawMaxTrades === ""
      ? null
      : Number.isFinite(Number(rawMaxTrades)) && Number(rawMaxTrades) >= 1
      ? Math.round(Number(rawMaxTrades))
      : null;
  const boundAccountId =
    typeof src.boundAccountId === "string" && src.boundAccountId.trim() ? src.boundAccountId.trim() : null;
  const escrowListingId =
    typeof src.escrowListingId === "string" && src.escrowListingId.trim() ? src.escrowListingId.trim() : null;
  const schemaVersion = Number.isFinite(Number(src.schemaVersion))
    ? Math.max(1, Math.round(Number(src.schemaVersion)))
    : ITEM_SCHEMA_VERSION;
  const version = Number.isFinite(Number(src.version)) ? Math.max(1, Math.round(Number(src.version))) : 1;

  return {
    itemUid,
    seasonId,
    mode,
    origin,
    originRunId,
    tradeCount,
    maxTrades,
    boundAccountId,
    escrowListingId,
    schemaVersion,
    version,
  };
}

export function bumpItemVersion(item, nextOrigin = null) {
  if (!item || typeof item !== "object") return item;
  if (typeof item.itemUid !== "string" || !item.itemUid.trim()) {
    item.itemUid = typeof item.id === "string" && item.id.trim() ? item.id.trim() : generateItemUid("itm");
  }
  const curVer = Number.isFinite(Number(item.version)) ? Math.max(1, Math.round(Number(item.version))) : 1;
  item.version = curVer + 1;
  if (nextOrigin && VALID_ORIGINS.includes(nextOrigin)) {
    item.origin = nextOrigin;
  }
  if (!Number.isFinite(Number(item.schemaVersion))) {
    item.schemaVersion = ITEM_SCHEMA_VERSION;
  }
  if (item.seasonId === undefined) item.seasonId = "offline";
  if (item.mode === undefined) item.mode = "offline";
  if (item.tradeCount === undefined) item.tradeCount = 0;
  if (item.maxTrades === undefined) item.maxTrades = null;
  if (item.boundAccountId === undefined) item.boundAccountId = null;
  if (item.escrowListingId === undefined) item.escrowListingId = null;
  return item;
}

export function isDevBotUnlocked(envOverride = null) {
  if (typeof envOverride === "boolean") return envOverride;
  if (typeof window === "undefined" || typeof document === "undefined") {
    return true;
  }
  // 依玩家決策：瀏覽器正式遊玩直接關閉掛機功能
  return false;
}

function summarizeEquippedItem(item) {
  if (!item) return null;
  const compactAffix = (a) =>
    a && typeof a === "object"
      ? {
          stat: a.stat || "",
          value: Number.isFinite(Number(a.value)) ? Number(a.value) : 0,
          tier: a.tier ?? null,
          label: a.label || "",
        }
      : null;
  return {
    id: item.id || null,
    itemUid: item.itemUid || item.id || null,
    name: item.name || "",
    baseId: item.baseId || null,
    baseName: item.baseName || "",
    baseTier: item.baseTier || "normal",
    tierLabel: item.tierLabel || "",
    slot: item.slot || null,
    rarity: item.rarity || "normal",
    ilvl: Math.max(1, Math.round(Number(item.ilvl) || 1)),
    reqLevel: Math.max(1, Math.round(Number(item.reqLevel) || 1)),
    reqStr: Math.max(0, Math.round(Number(item.reqStr) || 0)),
    reqDex: Math.max(0, Math.round(Number(item.reqDex) || 0)),
    reqFth: Math.max(0, Math.round(Number(item.reqFth) || 0)),
    ...(item.slot === "weapon"
      ? {
          weaponClass: item.weaponClass || "blade",
          hitBehavior: item.hitBehavior || "cleave",
          minDmg: Math.max(1, Math.round(Number(item.minDmg) || 10)),
          maxDmg: Math.max(2, Math.round(Number(item.maxDmg) || 16)),
          attackSpeed: Number(item.attackSpeed) || 1.25,
          reach: Math.round(Number(item.reach) || 108),
          cleaveArc: Math.round(Number(item.cleaveArc) || 120),
        }
      : {}),
    mythicId: item.mythicId || null,
    mythicTier: item.mythicTier || null,
    perfectionPct: item.perfectionPct ?? null,
    setId: item.setId || null,
    setPieceId: item.setPieceId || null,
    setName: item.setName || null,
    runewordId: item.runewordId || null,
    runewordMode: item.runewordMode || null,
    craftedStyle: item.craftedStyle || null,
    pantheon: item.pantheon || null,
    superior: Boolean(item.superior),
    superiorPct: Number.isFinite(Number(item.superiorPct)) ? Number(item.superiorPct) : 0,
    ethereal: Boolean(item.ethereal),
    corrupted: Boolean(item.corrupted),
    identified: item.identified !== false,
    sockets: Math.max(0, Math.round(Number(item.sockets) || 0)),
    maxSockets: Math.max(0, Math.round(Number(item.maxSockets) || 0)),
    socketedRunes: Array.isArray(item.socketedRunes)
      ? item.socketedRunes.map((r) => (typeof r === "string" ? r : r?.id || r?.runeId || null)).filter(Boolean)
      : [],
    implicit: compactAffix(item.implicit),
    affixes: Array.isArray(item.affixes) ? item.affixes.map(compactAffix).filter(Boolean) : [],
    corruption: compactAffix(item.corruption),
    powerScore: Math.round(Number(item.powerScore) || 0),
  };
}

function summarizeCharmBox(charmBox) {
  if (!Array.isArray(charmBox)) return [];
  const compactAffix = (a) =>
    a && typeof a === "object"
      ? {
          stat: a.stat || "",
          value: Number.isFinite(Number(a.value)) ? Number(a.value) : 0,
          label: a.label || "",
        }
      : null;
  const out = [];
  for (const entry of charmBox) {
    const c = entry?.charm;
    if (!c) continue;
    out.push({
      x: Math.round(Number(entry.x) || 0),
      y: Math.round(Number(entry.y) || 0),
      w: Math.max(1, Math.round(Number(entry.w ?? c.w) || 1)),
      h: Math.max(1, Math.round(Number(entry.h ?? c.h) || 1)),
      charm: {
        id: c.id || null,
        name: c.name || "",
        rarity: c.rarity || "magic",
        sizeKey: c.sizeKey || "small",
        identified: c.identified !== false,
        isSunder: Boolean(c.isSunder),
        sunderElement: c.sunderElement || null,
        sunderTier: c.sunderTier ?? null,
        affixes: Array.isArray(c.affixes) ? c.affixes.map(compactAffix).filter(Boolean) : [],
      },
    });
  }
  return out;
}

export function createBuildSnapshot(char, run, data, persistent = null) {
  const equipped = {};
  const slotDefs = data?.vessels?.equipmentSlots || [];
  if (slotDefs.length > 0) {
    for (const s of slotDefs) {
      equipped[s.id] = summarizeEquippedItem(char?.equipped?.[s.id] || null);
    }
  } else {
    for (const [k, v] of Object.entries(char?.equipped || {})) {
      equipped[k] = summarizeEquippedItem(v);
    }
  }
  const sunderElements = [];
  for (const entry of char?.charmBox || []) {
    const c = entry?.charm;
    if (c && c.identified !== false && c.isSunder && c.sunderElement && !sunderElements.includes(c.sunderElement)) {
      sunderElements.push(c.sunderElement);
    }
  }
  const hs = run?.heroStats || {};
  return {
    charId: char?.id || null,
    charName: char?.name || "",
    bloodlineId: char?.bloodlineId || null,
    pantheonId: char?.pantheonId || null,
    level: Math.max(1, Math.round(Number(char?.level) || 1)),
    attributes: char?.attributes
      ? {
          str: Math.max(0, Math.round(Number(char.attributes.str) || 0)),
          dex: Math.max(0, Math.round(Number(char.attributes.dex) || 0)),
          vit: Math.max(0, Math.round(Number(char.attributes.vit) || 0)),
          fth: Math.max(0, Math.round(Number(char.attributes.fth) || 0)),
        }
      : { str: 0, dex: 0, vit: 0, fth: 0 },
    rulesVersion: run?.rulesVersion || RULES_VERSION,
    equipped,
    activeSkillIds: Array.isArray(char?.activeSkillIds) ? [...char.activeSkillIds] : [],
    treeRanks: char?.treeRanks && typeof char.treeRanks === "object" ? { ...char.treeRanks } : {},
    charmCount: Array.isArray(char?.charmBox) ? char.charmBox.length : 0,
    charmBox: summarizeCharmBox(char?.charmBox),
    sunderElements,
    altarRanks:
      persistent?.shared?.altarRanks && typeof persistent.shared.altarRanks === "object"
        ? { ...persistent.shared.altarRanks }
        : {},
    claimedQuestIds: Array.isArray(char?.claimedQuestIds) ? [...char.claimedQuestIds] : [],
    unlockedDifficulties: Array.isArray(char?.unlockedDifficulties) ? [...char.unlockedDifficulties] : ["mortal"],
    fearHighestClearedTier: Math.max(0, Math.round(Number(char?.fearRealm?.highestClearedTier) || 0)),
    mercModelId: char?.merc?.modelId || null,
    heroStats: {
      maxHp: Math.round(hs.maxHp || 0),
      armor: Math.round(hs.armor || 0),
      damagePct: Number((hs.damagePct || 0).toFixed(3)),
      critChance: Number((hs.critChance || 0).toFixed(3)),
      moveSpeed: Math.round(hs.moveSpeed || 0),
      magicFind: Number((hs.magicFind || 0).toFixed(3)),
    },
  };
}

export function createRunTelemetry(run) {
  return {
    runId: run?.runId || generateItemUid("run"),
    rulesVersion: run?.rulesVersion || RULES_VERSION,
    startedAtMs: Date.now(),
    finishedAtMs: null,
    stageId: run?.stageId || null,
    difficultyId: run?.difficultyId || "mortal",
    mode: run?.mode || "campaign",
    fearTier: Number(run?.fearTier) || 0,
    botUsed: false,
    waveMarks: [],
    bossKills: [],
    peakDps: 0,
    _dpsWindowDmg: 0,
    _dpsWindowTimer: 0,
    dropTriggers: {
      equipment: 0,
      mythic: 0,
      set: 0,
      rune: 0,
      charm: 0,
    },
  };
}

export function recordRunDamage(run, amount) {
  const t = run?.telemetry;
  const dmg = Number(amount);
  if (!t || !Number.isFinite(dmg) || dmg <= 0) return;
  t._dpsWindowDmg += dmg;
}

export function sampleRunTelemetryDps(run, dt) {
  const t = run?.telemetry;
  const step = Number(dt);
  if (!t || !Number.isFinite(step) || step <= 0) return;
  t._dpsWindowTimer += step;
  if (t._dpsWindowTimer >= 1.0) {
    const windowDps = t._dpsWindowDmg / Math.max(0.001, t._dpsWindowTimer);
    if (windowDps > t.peakDps) {
      t.peakDps = Math.round(windowDps);
    }
    t._dpsWindowDmg = 0;
    t._dpsWindowTimer = 0;
  }
}

export function recordWaveMark(run, waveNum) {
  const t = run?.telemetry;
  if (!t) return;
  const num = Math.max(1, Math.round(Number(waveNum) || 1));
  if (t.waveMarks.length < 32) {
    t.waveMarks.push({ wave: num, elapsedSec: Number((run.elapsed || 0).toFixed(2)) });
  }
}

export function recordBossKill(run, enemy) {
  const t = run?.telemetry;
  if (!t || !enemy) return;
  if (t.bossKills.length < 24) {
    t.bossKills.push({
      id: enemy.templateId || enemy.id || "boss",
      name: enemy.name || "",
      tier: enemy.bossTier || (enemy.isMiniBoss ? "miniboss" : enemy.isSubBoss ? "subboss" : "final"),
      elapsedSec: Number((run.elapsed || 0).toFixed(2)),
    });
  }
}

export function recordDropTrigger(run, drop) {
  const t = run?.telemetry;
  if (!t || !drop) return;
  const dt = t.dropTriggers;
  if (drop.type === "equipment") {
    dt.equipment += 1;
    if (drop.item?.rarity === "mythic") dt.mythic += 1;
    else if (drop.item?.rarity === "set") dt.set += 1;
  } else if (drop.type === "rune") {
    dt.rune += Math.max(1, Math.round(Number(drop.amount) || 1));
  } else if (drop.type === "charm") {
    dt.charm += 1;
  }
}

export function finalizeRunSummary(run, outcome = "CLEARED", char = null, persistent = null) {
  const t = run?.telemetry || createRunTelemetry(run);
  const now = Date.now();
  t.finishedAtMs = now;
  if (t._dpsWindowTimer > 0.05 && t._dpsWindowDmg > 0) {
    const tailDps = t._dpsWindowDmg / t._dpsWindowTimer;
    if (tailDps > t.peakDps) t.peakDps = Math.round(tailDps);
  }
  const elapsedSec = Number((run?.elapsed || 0).toFixed(2));
  const clearTimeMs = Math.max(0, Math.round((run?.elapsed || 0) * 1000));
  const totalDmg = Math.round(run?.damageDealt || 0);
  const avgDps = elapsedSec > 0.1 ? Math.round(totalDmg / elapsedSec) : totalDmg;
  const normalizedOutcome = outcome === "FAILED" ? "FAILED" : "CLEARED";

  const pausedDurationMs = Math.max(0, Math.round(Number(run?.pausedDurationMs) || 0));
  const startedAtMs = Number(t.startedAtMs) || now;
  const activeWallMs = Math.max(0, Math.round(now - startedAtMs - pausedDurationMs));
  const maxSingleHit = Math.max(0, Math.round(Number(run?.maxSingleHit) || 0));
  const tamperDetected = Boolean(persistent?.tamperDetected || persistent?.integrityStatus === "tampered");

  const topDamageSources = Object.values(run?.damageBySource || {})
    .filter((e) => e && Number(e.damage) > 0)
    .sort((a, b) => (Number(b.damage) || 0) - (Number(a.damage) || 0))
    .slice(0, 12)
    .map((e) => ({
      key: String(e.key || "other_proc"),
      name: String(e.name || "神系觸發／特效"),
      kind: String(e.kind || "proc"),
      color: String(e.color || "#94a3b8"),
      damage: Math.round(Number(e.damage) || 0),
      hits: Math.max(0, Math.round(Number(e.hits) || 0)),
      crits: Math.max(0, Math.round(Number(e.crits) || 0)),
    }));

  return {
    runId: run?.runId || t.runId,
    rulesVersion: run?.rulesVersion || t.rulesVersion || RULES_VERSION,
    outcome: normalizedOutcome,
    startedAtMs,
    finishedAtMs: now,
    pausedDurationMs,
    activeWallMs,
    clearTimeMs,
    elapsedSec,
    stageId: run?.stageId || t.stageId,
    difficultyId: run?.difficultyId || t.difficultyId || "mortal",
    mode: run?.mode || t.mode || "campaign",
    fearTier: Number(run?.fearTier) || 0,
    botUsed: Boolean(t.botUsed),
    tamperDetected,
    kills: Math.round(run?.kills || 0),
    elitesKilled: Math.round(run?.elitesKilled || 0),
    miniBossesKilled: Math.round(run?.miniBossesKilled || 0),
    damageDealt: totalDmg,
    maxSingleHit,
    peakDps: Math.round(t.peakDps || 0),
    avgDps,
    topDamageSources,
    waveMarks: t.waveMarks.slice(0, 32),
    bossKills: t.bossKills.slice(0, 24),
    dropTriggers: { ...t.dropTriggers },
    buildSnapshot: run?.buildSnapshot || (char ? createBuildSnapshot(char, run, null, persistent) : null),
  };
}

function canonicalStringify(value) {
  if (value === null || value === undefined) return "null";
  const t = typeof value;
  if (t === "number") return Number.isFinite(value) ? String(value) : "null";
  if (t === "boolean") return value ? "true" : "false";
  if (t === "string") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalStringify(v)).join(",")}]`;
  }
  if (t === "object") {
    const keys = Object.keys(value)
      .filter((k) => value[k] !== undefined)
      .sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalStringify(value[k])}`).join(",")}}`;
  }
  return "null";
}

function extractIntegrityPayload(persistent) {
  if (!persistent || typeof persistent !== "object") return {};
  const rawChars = Array.isArray(persistent.characters) ? persistent.characters : [];
  const characters = rawChars.map((c) => {
    if (!c || typeof c !== "object") return null;
    const fr = c.fearRealm && typeof c.fearRealm === "object" ? c.fearRealm : {};
    const merc = c.merc && typeof c.merc === "object" ? c.merc : {};
    return {
      id: c.id ?? null,
      level: c.level ?? 1,
      xp: c.xp ?? 0,
      freeRespecs: c.freeRespecs ?? 0,
      socketPunches: c.socketPunches ?? 0,
      claimedQuestIds: Array.isArray(c.claimedQuestIds) ? c.claimedQuestIds : [],
      unlockedDifficulties: Array.isArray(c.unlockedDifficulties) ? c.unlockedDifficulties : [],
      clearedStageIds: Array.isArray(c.clearedStageIds) ? c.clearedStageIds : [],
      unlockedStageIds: Array.isArray(c.unlockedStageIds) ? c.unlockedStageIds : [],
      difficultyProgress: c.difficultyProgress || {},
      fearRealm: {
        unlocked: Boolean(fr.unlocked),
        highestClearedTier: fr.highestClearedTier ?? 0,
      },
      treeRanks: c.treeRanks || {},
      activeSkillIds: Array.isArray(c.activeSkillIds) ? c.activeSkillIds : [],
      equipped: c.equipped || {},
      bag: Array.isArray(c.bag) ? c.bag : [],
      charmBox: Array.isArray(c.charmBox) ? c.charmBox : [],
      merc: {
        modelId: merc.modelId ?? null,
        dead: Boolean(merc.dead),
        equipped: merc.equipped || {},
      },
    };
  });
  const s = persistent.shared && typeof persistent.shared === "object" ? persistent.shared : {};
  return {
    characters,
    shared: {
      currencies: s.currencies || {},
      stash: Array.isArray(s.stash) ? s.stash : [],
      runes: s.runes || {},
      charmBag: Array.isArray(s.charmBag) ? s.charmBag : [],
      altarRanks: s.altarRanks || {},
    },
  };
}

function fnv1a32(str, seed) {
  let h = seed >>> 0;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

export function computeSaveIntegrity(persistent) {
  const canonical = canonicalStringify(extractIntegrityPayload(persistent));
  const h1 = fnv1a32(`mvs-s1|${canonical}`, 0x811c9dc5);
  const h2 = fnv1a32(`mvs-s2|${canonical}|${canonical.length}`, 0x9e3779b9);
  return `mvs2:${h1}${h2}`;
}

export function verifySaveIntegrity(payload, storedIntegrity) {
  if (typeof storedIntegrity !== "string" || !storedIntegrity.trim()) {
    return "legacy_unsigned";
  }
  const expected = computeSaveIntegrity(payload);
  return storedIntegrity.trim() === expected ? "verified" : "tampered";
}
