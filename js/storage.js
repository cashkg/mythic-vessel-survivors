/**
 * 存檔與設定持久化：
 * - localStorage 自動存讀檔
 * - JSON 匯出與匯入（含欄位檢核與失效參照消毒）
 * - 浮動掛機按鈕正規化座標記憶
 */

import { sanitizeItem } from "./loot.js";
import { createInitialPersistentState } from "./state.js";

export const SAVE_KEY = "mvs_save_v1";
export const FAB_KEY = "mvs_fab_v1";

function getSafeStorage(storageObj) {
  if (storageObj) return storageObj;
  try {
    return typeof globalThis !== "undefined" && globalThis.localStorage ? globalThis.localStorage : null;
  } catch {
    return null;
  }
}

export function sanitizePersistentState(raw, data) {
  const base = createInitialPersistentState(data);
  if (!raw || typeof raw !== "object") return base;

  const validStageIds = new Set(data.maps.stageOrder.map((s) => s.id));
  const unlocked = Array.isArray(raw.unlockedStageIds)
    ? [...new Set(raw.unlockedStageIds.filter((id) => validStageIds.has(id)))]
    : [];
  const firstId = data.maps.stageOrder[0]?.id;
  if (firstId && !unlocked.includes(firstId)) unlocked.unshift(firstId);

  const cleared = Array.isArray(raw.clearedStageIds)
    ? [...new Set(raw.clearedStageIds.filter((id) => validStageIds.has(id)))]
    : [];

  const selectedStageId = validStageIds.has(raw.selectedStageId) ? raw.selectedStageId : firstId;

  const currencies = { ...base.currencies };
  if (raw.currencies && typeof raw.currencies === "object") {
    for (const c of data.forgeRules.currencies) {
      if (Number.isFinite(Number(raw.currencies[c.id]))) {
        currencies[c.id] = Math.max(0, Math.round(Number(raw.currencies[c.id])));
      }
    }
  }

  const equipped = {};
  for (const slot of data.vessels.equipmentSlots) {
    equipped[slot.id] = null;
  }
  const usedIds = new Set();
  if (raw.equipped && typeof raw.equipped === "object") {
    for (const slot of data.vessels.equipmentSlots) {
      const cleaned = sanitizeItem(raw.equipped[slot.id], data);
      if (cleaned && cleaned.slot === slot.id && !usedIds.has(cleaned.id)) {
        equipped[slot.id] = cleaned;
        usedIds.add(cleaned.id);
      }
    }
  }

  const bag = [];
  if (Array.isArray(raw.bag)) {
    for (const rawItem of raw.bag) {
      const cleaned = sanitizeItem(rawItem, data);
      if (cleaned && !usedIds.has(cleaned.id)) {
        bag.push(cleaned);
        usedIds.add(cleaned.id);
      }
    }
  }

  const filterDefaults = data.treasure.defaultFilter;
  const rawFilter = raw.filter && typeof raw.filter === "object" ? raw.filter : {};
  const validFilterStats = new Set(Object.keys(data.affixes.statLabels));
  const validPantheons = new Set(data.maps.activePantheons.map((p) => p.id));

  const filter = {
    autoSalvageNormal: typeof rawFilter.autoSalvageNormal === "boolean" ? rawFilter.autoSalvageNormal : filterDefaults.autoSalvageNormal,
    autoSalvageMagic: typeof rawFilter.autoSalvageMagic === "boolean" ? rawFilter.autoSalvageMagic : filterDefaults.autoSalvageMagic,
    autoSalvageUnmatchedRare:
      typeof rawFilter.autoSalvageUnmatchedRare === "boolean"
        ? rawFilter.autoSalvageUnmatchedRare
        : filterDefaults.autoSalvageUnmatchedRare,
    alwaysKeepMythic: typeof rawFilter.alwaysKeepMythic === "boolean" ? rawFilter.alwaysKeepMythic : filterDefaults.alwaysKeepMythic,
    rareMinMatches: Number.isFinite(Number(rawFilter.rareMinMatches))
      ? Math.max(0, Math.min(4, Math.round(Number(rawFilter.rareMinMatches))))
      : filterDefaults.rareMinMatches,
    rareAffixWhitelist: Array.isArray(rawFilter.rareAffixWhitelist)
      ? [...new Set(rawFilter.rareAffixWhitelist.filter((s) => validFilterStats.has(s)))]
      : [...filterDefaults.rareAffixWhitelist],
    rarePantheonSkillWhitelist: Array.isArray(rawFilter.rarePantheonSkillWhitelist)
      ? [...new Set(rawFilter.rarePantheonSkillWhitelist.filter((p) => validPantheons.has(p)))]
      : [...filterDefaults.rarePantheonSkillWhitelist],
  };

  const botDefaults = data.vessels.botDefaults;
  const rawBot = raw.bot && typeof raw.bot === "object" ? raw.bot : {};
  const bot = {
    ...botDefaults,
    enabled: typeof rawBot.enabled === "boolean" ? rawBot.enabled : botDefaults.enabled,
    potionHpThreshold: Number.isFinite(Number(rawBot.potionHpThreshold))
      ? Math.min(0.95, Math.max(0.1, Number(rawBot.potionHpThreshold)))
      : botDefaults.potionHpThreshold,
    autoAdvanceEnabled: typeof rawBot.autoAdvanceEnabled === "boolean" ? rawBot.autoAdvanceEnabled : botDefaults.autoAdvanceEnabled,
    repeatCurrentStage: typeof rawBot.repeatCurrentStage === "boolean" ? rawBot.repeatCurrentStage : botDefaults.repeatCurrentStage,
    preferredPantheon: validPantheons.has(rawBot.preferredPantheon) ? rawBot.preferredPantheon : botDefaults.preferredPantheon,
  };

  const validSkills = new Set(data.maps.activeSkills.map((s) => s.id));
  const loadoutSkills = Array.isArray(raw.loadoutSkills)
    ? [...new Set(raw.loadoutSkills.filter((id) => validSkills.has(id)))].slice(0, data.vessels.protagonist.maxSkillSlots)
    : [];
  if (loadoutSkills.length === 0) {
    loadoutSkills.push(...data.vessels.protagonist.startingSkillIds);
  }

  const stats = { ...base.stats };
  if (raw.stats && typeof raw.stats === "object") {
    for (const k of Object.keys(stats)) {
      if (Number.isFinite(Number(raw.stats[k]))) {
        stats[k] = Math.max(0, Math.round(Number(raw.stats[k])));
      }
    }
  }

  const altarRanks = {};
  const rawAltar = raw.altarRanks && typeof raw.altarRanks === "object" ? raw.altarRanks : {};
  for (const up of data.vessels.altarUpgrades || []) {
    const r = Number(rawAltar[up.id]);
    if (Number.isFinite(r) && r > 0) {
      altarRanks[up.id] = Math.min(up.maxRank, Math.round(r));
    }
  }

  const audioDefaults = data.vessels.audioDefaults || { muted: false, volume: 0.45 };
  const rawAudio = raw.audio && typeof raw.audio === "object" ? raw.audio : {};
  const audio = {
    muted: typeof rawAudio.muted === "boolean" ? rawAudio.muted : Boolean(audioDefaults.muted),
    volume: Number.isFinite(Number(rawAudio.volume))
      ? Math.min(1, Math.max(0, Number(rawAudio.volume)))
      : Number(audioDefaults.volume ?? 0.45),
  };

  return {
    version: 1,
    protagonistId: data.vessels.protagonist.id,
    selectedStageId,
    unlockedStageIds: unlocked,
    clearedStageIds: cleared,
    currencies,
    equipped,
    bag,
    filter,
    bot,
    loadoutSkills,
    altarRanks,
    audio,
    stats,
    updatedAt: Date.now(),
  };
}

export function saveGame(persistent, storageObj) {
  const store = getSafeStorage(storageObj);
  if (!store || !persistent) return false;
  try {
    persistent.updatedAt = Date.now();
    store.setItem(SAVE_KEY, JSON.stringify(persistent));
    return true;
  } catch {
    return false;
  }
}

export function loadGame(data, storageObj) {
  const store = getSafeStorage(storageObj);
  if (!store) return createInitialPersistentState(data);
  try {
    const rawText = store.getItem(SAVE_KEY);
    if (!rawText) return createInitialPersistentState(data);
    const parsed = JSON.parse(rawText);
    return sanitizePersistentState(parsed, data);
  } catch {
    return createInitialPersistentState(data);
  }
}

export function clearSave(storageObj) {
  const store = getSafeStorage(storageObj);
  if (!store) return false;
  try {
    store.removeItem(SAVE_KEY);
    return true;
  } catch {
    return false;
  }
}

export function exportSaveJson(persistent) {
  return JSON.stringify(
    {
      format: "mythic-vessel-survivors-save",
      exportedAt: new Date().toISOString(),
      data: persistent,
    },
    null,
    2
  );
}

export function downloadSaveJson(persistent) {
  const text = exportSaveJson(persistent);
  const blob = new Blob([text], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `mythic-vessel-save-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function importSaveJson(rawText, data) {
  if (typeof rawText !== "string" || !rawText.trim()) {
    return { ok: false, error: "存檔內容不可為空。" };
  }
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    return { ok: false, error: `JSON 格式錯誤：${err.message}` };
  }
  if (!parsed || typeof parsed !== "object") {
    return { ok: false, error: "存檔必須為 JSON 物件。" };
  }
  const payload = parsed.format === "mythic-vessel-survivors-save" && parsed.data ? parsed.data : parsed;
  if (!payload || typeof payload !== "object" || (!payload.currencies && !payload.equipped && !payload.bag)) {
    return { ok: false, error: "無法識別存檔欄位（缺少 currencies / equipped / bag）。" };
  }
  const sanitized = sanitizePersistentState(payload, data);
  return { ok: true, persistent: sanitized };
}

export function saveFabPosition(pos, storageObj) {
  const store = getSafeStorage(storageObj);
  if (!store || !pos) return false;
  try {
    const clean = {
      xPct: Math.min(0.98, Math.max(0.02, Number(pos.xPct) || 0.9)),
      yPct: Math.min(0.98, Math.max(0.02, Number(pos.yPct) || 0.72)),
    };
    store.setItem(FAB_KEY, JSON.stringify(clean));
    return true;
  } catch {
    return false;
  }
}

export function loadFabPosition(data, storageObj) {
  const fallback = data.vessels.ui?.defaultFabPosition || { xPct: 0.9, yPct: 0.72 };
  const store = getSafeStorage(storageObj);
  if (!store) return { ...fallback };
  try {
    const raw = store.getItem(FAB_KEY);
    if (!raw) return { ...fallback };
    const parsed = JSON.parse(raw);
    if (!Number.isFinite(Number(parsed?.xPct)) || !Number.isFinite(Number(parsed?.yPct))) {
      return { ...fallback };
    }
    return {
      xPct: Math.min(0.98, Math.max(0.02, Number(parsed.xPct))),
      yPct: Math.min(0.98, Math.max(0.02, Number(parsed.yPct))),
    };
  } catch {
    return { ...fallback };
  }
}
