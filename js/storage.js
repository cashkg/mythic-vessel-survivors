/**
 * 存檔與設定持久化（v2.0）：
 * - localStorage 自動存讀檔（mvs_save_v2）
 * - 自動無痛遷移 v1.0 存檔（mvs_save_v1 -> mvs_save_v2）
 * - JSON 匯出與匯入（相容 v1 / v2 格式，含欄位檢核與失效參照消毒）
 * - 浮動掛機按鈕正規化座標記憶
 */

import { canPlaceCharmInBox, sanitizeCharm } from "./charms.js";
import { backfillCodexFromState, ensureCodex } from "./codex.js";
import { INVENTORY_SORT_MODES, isSlotCompatible, resolveMythicId, resolveRunewordId, sanitizeItem, sortInventoryItems } from "./loot.js";
import { sanitizeMercState } from "./mercenary.js";
import { getCharacterBonusSkillPoints } from "./quests.js";
import { computeSaveIntegrity, verifySaveIntegrity } from "./onlinePrep.js";
import {
  ATTRIBUTE_KEYS,
  BASE_ATTRIBUTES,
  STAT_POINTS_PER_LEVEL,
  createEmptyEquipped,
  createInitialPersistentState,
  createInitialSharedState,
  sortAllInventories,
} from "./state.js";

export const SAVE_KEY = "mvs_save_v2";
export const LEGACY_SAVE_KEY = "mvs_save_v1";
export const FAB_KEY = "mvs_fab_v1";

function getSafeStorage(storageObj) {
  if (storageObj) return storageObj;
  try {
    return typeof globalThis !== "undefined" && globalThis.localStorage ? globalThis.localStorage : null;
  } catch {
    return null;
  }
}

function sanitizeColorFilter(rawFilter, data) {
  const defaults = data.treasure.defaultFilter;
  const f = rawFilter && typeof rawFilter === "object" ? rawFilter : {};
  const autoSalvageSet = typeof f.autoSalvageSet === "boolean" ? f.autoSalvageSet : Boolean(defaults.autoSalvageSet);
  const autoSalvageMythicLow =
    typeof f.autoSalvageMythicLow === "boolean" ? f.autoSalvageMythicLow : Boolean(defaults.autoSalvageMythicLow);
  const autoSalvageMythicHigh =
    typeof f.autoSalvageMythicHigh === "boolean" ? f.autoSalvageMythicHigh : Boolean(defaults.autoSalvageMythicHigh);
  const autoSalvageCrafted =
    typeof f.autoSalvageCrafted === "boolean" ? f.autoSalvageCrafted : Boolean(defaults.autoSalvageCrafted);
  const autoSalvageRuneword =
    typeof f.autoSalvageRuneword === "boolean" ? f.autoSalvageRuneword : Boolean(defaults.autoSalvageRuneword);
  const autoSalvageRunecraft =
    typeof f.autoSalvageRunecraft === "boolean"
      ? f.autoSalvageRunecraft
      : Boolean(autoSalvageCrafted || autoSalvageRuneword || defaults.autoSalvageRunecraft);
  return {
    filterAction: f.filterAction === "skip" ? "skip" : "salvage",
    autoSalvageWhite:
      typeof f.autoSalvageWhite === "boolean"
        ? f.autoSalvageWhite
        : typeof f.autoSalvageNormal === "boolean"
        ? f.autoSalvageNormal
        : defaults.autoSalvageWhite,
    autoSalvageGray: typeof f.autoSalvageGray === "boolean" ? f.autoSalvageGray : defaults.autoSalvageGray,
    autoSalvageMagic: typeof f.autoSalvageMagic === "boolean" ? f.autoSalvageMagic : defaults.autoSalvageMagic,
    autoSalvageRare:
      typeof f.autoSalvageRare === "boolean"
        ? f.autoSalvageRare
        : typeof f.autoSalvageUnmatchedRare === "boolean"
        ? f.autoSalvageUnmatchedRare
        : defaults.autoSalvageRare,
    autoSalvageSet,
    autoSalvageMythicLow,
    autoSalvageMythicHigh,
    autoSalvageRunecraft,
    autoSalvageCrafted,
    autoSalvageRuneword,
    // 相容舊版檢查：未開啟任何高階過濾開關時為 true，一旦開放過濾即轉為 false
    protectHighTier: !(
      autoSalvageSet ||
      autoSalvageMythicLow ||
      autoSalvageMythicHigh ||
      autoSalvageRunecraft ||
      autoSalvageCrafted ||
      autoSalvageRuneword
    ),
  };
}

function sanitizeBot(rawBot, data) {
  const defaults = data.vessels.botDefaults;
  const b = rawBot && typeof rawBot === "object" ? rawBot : {};
  const validPantheons = new Set(data.maps.activePantheons.map((p) => p.id));
  return {
    ...defaults,
    enabled: typeof b.enabled === "boolean" ? b.enabled : defaults.enabled,
    potionHpThreshold: Number.isFinite(Number(b.potionHpThreshold))
      ? Math.min(0.95, Math.max(0.1, Number(b.potionHpThreshold)))
      : defaults.potionHpThreshold,
    autoAdvanceEnabled: typeof b.autoAdvanceEnabled === "boolean" ? b.autoAdvanceEnabled : defaults.autoAdvanceEnabled,
    repeatCurrentStage: typeof b.repeatCurrentStage === "boolean" ? b.repeatCurrentStage : defaults.repeatCurrentStage,
    autoRepairMerc: typeof b.autoRepairMerc === "boolean" ? b.autoRepairMerc : defaults.autoRepairMerc ?? true,
    preferredPantheon: validPantheons.has(b.preferredPantheon) ? b.preferredPantheon : defaults.preferredPantheon,
  };
}

function sanitizeAudio(rawAudio, data) {
  const defaults = data.vessels.audioDefaults || { muted: false, volume: 0.45 };
  const a = rawAudio && typeof rawAudio === "object" ? rawAudio : {};
  return {
    muted: typeof a.muted === "boolean" ? a.muted : Boolean(defaults.muted),
    volume: Number.isFinite(Number(a.volume)) ? Math.min(1, Math.max(0, Number(a.volume))) : Number(defaults.volume ?? 0.45),
  };
}

function sanitizeVfx(rawVfx, data) {
  const fallback = data.vessels.vfxDefaults?.quality || "standard";
  const allowed = new Set(["high", "standard", "low"]);
  const allowedDmg = new Set(["off", "crit", "all"]);
  const v = rawVfx && typeof rawVfx === "object" ? rawVfx : {};
  return {
    quality: allowed.has(v.quality) ? v.quality : fallback,
    damageNumbers: allowedDmg.has(v.damageNumbers) ? v.damageNumbers : "off",
    autoScale: typeof v.autoScale === "boolean" ? v.autoScale : true,
  };
}

function sanitizeShared(rawShared, data, usedIds) {
  const base = createInitialSharedState(data);
  if (!rawShared || typeof rawShared !== "object") return base;

  const currencies = { ...base.currencies };
  if (rawShared.currencies && typeof rawShared.currencies === "object") {
    for (const c of data.forgeRules.currencies) {
      if (Number.isFinite(Number(rawShared.currencies[c.id]))) {
        const cap = c.id === "gold" ? 999_999_999 : 9_999_999;
        currencies[c.id] = Math.min(cap, Math.max(0, Math.round(Number(rawShared.currencies[c.id]))));
      }
    }
  }

  const stashCap = data.vessels.characterProgression?.sharedStashCapacity ?? 400;
  const stash = [];
  if (Array.isArray(rawShared.stash)) {
    for (const rawItem of rawShared.stash) {
      if (stash.length >= stashCap) break;
      const cleaned = sanitizeItem(rawItem, data);
      if (cleaned && !usedIds.has(cleaned.id) && !usedIds.has(cleaned.itemUid)) {
        stash.push(cleaned);
        usedIds.add(cleaned.id);
        usedIds.add(cleaned.itemUid);
      }
    }
  }

  // 若為 Phase 1 舊存檔（未含 runes / charmBag），自動補發初始體驗符文與咒符
  const runes = {};
  if (rawShared.runes && typeof rawShared.runes === "object") {
    for (const [rid, amt] of Object.entries(rawShared.runes)) {
      if (data.maps.runes?.has(rid) && Number.isFinite(Number(amt)) && Number(amt) > 0) {
        runes[rid] = Math.min(999_999, Math.round(Number(amt)));
      }
    }
  } else {
    Object.assign(runes, base.runes);
  }

  const charmBag = [];
  if (Array.isArray(rawShared.charmBag)) {
    for (const rawCharm of rawShared.charmBag) {
      const cleaned = sanitizeCharm(rawCharm, data);
      if (cleaned && !usedIds.has(cleaned.id) && !usedIds.has(cleaned.itemUid)) {
        charmBag.push(cleaned);
        usedIds.add(cleaned.id);
        usedIds.add(cleaned.itemUid);
      }
    }
  } else {
    for (const starter of base.charmBag) {
      if (!usedIds.has(starter.id) && !usedIds.has(starter.itemUid)) {
        charmBag.push(starter);
        usedIds.add(starter.id);
        if (starter.itemUid) usedIds.add(starter.itemUid);
      }
    }
  }

  const rawCodex = ensureCodex({ codex: rawShared.codex ? JSON.parse(JSON.stringify(rawShared.codex)) : undefined });
  const codex = {
    runes: [...new Set(rawCodex.runes.filter((id) => data.maps.runes?.has(id)))],
    runewords: [
      ...new Set(
        rawCodex.runewords
          .map((id) => resolveRunewordId(id, data))
          .filter((id) => data.maps.runewords?.has(id))
      ),
    ],
    setPieces: [...new Set(rawCodex.setPieces.filter((id) => data.maps.setPiecesById?.has(id)))],
    mythics: [
      ...new Set(
        rawCodex.mythics
          .map((id) => resolveMythicId(id, data))
          .filter((id) => data.maps.mythics?.has(id))
      ),
    ],
    bosses: [...new Set(rawCodex.bosses.filter((id) => data.maps.enemies?.get(id)?.ai === "boss"))],
  };

  const altarRanks = {};
  const rawAltar = rawShared.altarRanks && typeof rawShared.altarRanks === "object" ? rawShared.altarRanks : {};
  for (const up of data.vessels.altarUpgrades || []) {
    const r = Number(rawAltar[up.id]);
    if (Number.isFinite(r) && r > 0) {
      altarRanks[up.id] = Math.min(up.maxRank, Math.round(r));
    }
  }

  const recentRunSummaries = Array.isArray(rawShared.recentRunSummaries)
    ? rawShared.recentRunSummaries
        .filter((s) => s && typeof s === "object" && typeof s.runId === "string")
        .slice(0, 10)
        .map((s) => ({
          runId: String(s.runId).slice(0, 64),
          rulesVersion: String(s.rulesVersion || "2.0.0-p0").slice(0, 32),
          outcome: s.outcome === "FAILED" ? "FAILED" : "CLEARED",
          startedAtMs: Number.isFinite(Number(s.startedAtMs)) ? Math.round(Number(s.startedAtMs)) : 0,
          finishedAtMs: Number.isFinite(Number(s.finishedAtMs)) ? Math.round(Number(s.finishedAtMs)) : 0,
          clearTimeMs: Number.isFinite(Number(s.clearTimeMs)) ? Math.max(0, Math.round(Number(s.clearTimeMs))) : 0,
          elapsedSec: Number.isFinite(Number(s.elapsedSec)) ? Math.max(0, Number(s.elapsedSec)) : 0,
          stageId: typeof s.stageId === "string" ? s.stageId : null,
          difficultyId: typeof s.difficultyId === "string" ? s.difficultyId : "mortal",
          mode: typeof s.mode === "string" ? s.mode : "campaign",
          fearTier: Number.isFinite(Number(s.fearTier)) ? Math.max(0, Math.round(Number(s.fearTier))) : 0,
          botUsed: Boolean(s.botUsed),
          kills: Math.max(0, Math.round(Number(s.kills) || 0)),
          elitesKilled: Math.max(0, Math.round(Number(s.elitesKilled) || 0)),
          miniBossesKilled: Math.max(0, Math.round(Number(s.miniBossesKilled) || 0)),
          damageDealt: Math.max(0, Math.round(Number(s.damageDealt) || 0)),
          peakDps: Math.max(0, Math.round(Number(s.peakDps) || 0)),
          avgDps: Math.max(0, Math.round(Number(s.avgDps) || 0)),
          waveMarks: Array.isArray(s.waveMarks) ? s.waveMarks.slice(0, 32) : [],
          bossKills: Array.isArray(s.bossKills) ? s.bossKills.slice(0, 24) : [],
          dropTriggers: s.dropTriggers && typeof s.dropTriggers === "object" ? { ...s.dropTriggers } : {},
          buildSnapshot: s.buildSnapshot && typeof s.buildSnapshot === "object" ? s.buildSnapshot : null,
        }))
    : [];

  const stats = { ...base.stats };
  if (rawShared.stats && typeof rawShared.stats === "object") {
    for (const k of Object.keys(stats)) {
      if (Number.isFinite(Number(rawShared.stats[k]))) {
        stats[k] = Math.max(0, Math.round(Number(rawShared.stats[k])));
      }
    }
  }

  const inventorySortMode = INVENTORY_SORT_MODES.includes(rawShared.inventorySortMode)
    ? rawShared.inventorySortMode
    : "rarity";
  sortInventoryItems(stash, inventorySortMode, data);

  const moveControlMode = rawShared.moveControlMode === "joystick" ? "joystick" : "mouse_follow";

  return {
    currencies,
    stash,
    inventorySortMode,
    moveControlMode,
    runes,
    charmBag,
    codex,
    altarRanks,
    recentRunSummaries,
    filter: sanitizeColorFilter(rawShared.filter, data),
    bot: sanitizeBot(rawShared.bot, data),
    audio: sanitizeAudio(rawShared.audio, data),
    vfx: sanitizeVfx(rawShared.vfx, data),
    stats,
  };
}

function sanitizeCharacter(rawChar, data, usedIds) {
  if (!rawChar || typeof rawChar !== "object") return null;
  const fallbackBl = data.maps.activeBloodlines[0];
  const bl = data.maps.bloodlines.get(rawChar.bloodlineId);
  const chosenBl = bl && bl.enabled ? bl : fallbackBl;
  if (!chosenBl) return null;
  const pantheon = data.maps.pantheons.get(chosenBl.pantheonId);
  if (!pantheon) return null;

  const validStageIds = new Set(data.maps.stageOrder.map((s) => s.id));
  const firstId = data.maps.stageOrder[0]?.id || null;
  const unlockedStageIds = Array.isArray(rawChar.unlockedStageIds)
    ? [...new Set(rawChar.unlockedStageIds.filter((id) => validStageIds.has(id)))]
    : [];
  if (firstId && !unlockedStageIds.includes(firstId)) unlockedStageIds.unshift(firstId);

  const clearedStageIds = Array.isArray(rawChar.clearedStageIds)
    ? [...new Set(rawChar.clearedStageIds.filter((id) => validStageIds.has(id)))]
    : [];

  const selectedStageId = validStageIds.has(rawChar.selectedStageId) ? rawChar.selectedStageId : firstId;

  const equipped = createEmptyEquipped(data);
  if (rawChar.equipped && typeof rawChar.equipped === "object") {
    for (const slotDef of data.vessels.equipmentSlots) {
      const cleaned = sanitizeItem(rawChar.equipped[slotDef.id], data);
      if (cleaned && isSlotCompatible(cleaned.slot, slotDef.id) && !usedIds.has(cleaned.id) && !usedIds.has(cleaned.itemUid)) {
        equipped[slotDef.id] = cleaned;
        usedIds.add(cleaned.id);
        usedIds.add(cleaned.itemUid);
      }
    }
  }

  const bagCap = data.vessels.characterProgression?.characterBagCapacity ?? 100;
  const bag = [];
  if (Array.isArray(rawChar.bag)) {
    for (const rawItem of rawChar.bag) {
      if (bag.length >= bagCap) break;
      const cleaned = sanitizeItem(rawItem, data);
      if (cleaned && !usedIds.has(cleaned.id) && !usedIds.has(cleaned.itemUid)) {
        bag.push(cleaned);
        usedIds.add(cleaned.id);
        usedIds.add(cleaned.itemUid);
      }
    }
  }

  const maxLvl = data.vessels.characterProgression?.maxCharacterLevel ?? 99;
  const level = Math.max(1, Math.min(maxLvl, Math.round(Number(rawChar.level) || 1)));
  const xp = Math.max(0, Math.round(Number(rawChar.xp) || 0));

  const validQuestIds = data.maps?.questsById || new Map();
  const claimedQuestIds = Array.isArray(rawChar.claimedQuestIds)
    ? [...new Set(rawChar.claimedQuestIds.filter((qid) => validQuestIds.has(qid)))]
    : [];
  const freeRespecs = Math.min(99, Math.max(0, Math.round(Number(rawChar.freeRespecs) || 0)));
  const socketPunches = Math.min(99, Math.max(0, Math.round(Number(rawChar.socketPunches) || 0)));
  const bonusSkillPoints = getCharacterBonusSkillPoints({ claimedQuestIds }, data);
  const totalSkillPoints = level + bonusSkillPoints;

  // 消毒神格樹並處理舊版技能樹（Phase 4B）免費自動洗點遷移
  const allowedNodeIds = new Set(
    (data.maps.treeNodesByPantheon.get(pantheon.id) || []).filter((n) => n.enabled).map((n) => n.id)
  );
  const treeRanks = {};
  let invested = 0;
  let hasLegacyRemovedKey = false;
  if (rawChar.treeRanks && typeof rawChar.treeRanks === "object") {
    for (const [nodeId, val] of Object.entries(rawChar.treeRanks)) {
      const rawRank = Math.round(Number(val) || 0);
      if (rawRank <= 0) continue;
      if (!allowedNodeIds.has(nodeId)) {
        hasLegacyRemovedKey = true;
        continue;
      }
      const nodeDef = data.maps.skills.get(nodeId);
      const maxBase = nodeDef?.maxBaseRank ?? data.vessels.characterProgression?.maxNodeBaseRank ?? 20;
      const rank = Math.max(0, Math.min(maxBase, rawRank));
      if (rank > 0) {
        const room = Math.max(0, totalSkillPoints - invested);
        const clamped = Math.min(rank, room);
        if (clamped > 0) {
          treeRanks[nodeId] = clamped;
          invested += clamped;
        }
      }
    }
  }

  let migratedTree = false;
  if (hasLegacyRemovedKey) {
    // 免費自動洗點：清空殘餘無效點數，改投入該神系新 starterSkillId 1 點並全額退還剩餘點數
    for (const k of Object.keys(treeRanks)) delete treeRanks[k];
    invested = 0;
    const starterId = pantheon.starterSkillId;
    if (starterId && allowedNodeIds.has(starterId)) {
      treeRanks[starterId] = 1;
      invested = 1;
    }
    migratedTree = true;
  }
  const unspentPoints = Math.max(0, totalSkillPoints - invested);

  const maxSlots = data?.vessels?.protagonist?.activeSkillSlotTiers?.judgmentOrFearUnlocked ?? 10;
  const activeSkillIds = [];
  if (!migratedTree && Array.isArray(rawChar.activeSkillIds)) {
    for (const sid of rawChar.activeSkillIds) {
      const nodeDef = data.maps.skills.get(sid);
      if (
        nodeDef &&
        nodeDef.enabled &&
        nodeDef.nodeType !== "passive" &&
        nodeDef.pantheon === pantheon.id &&
        (treeRanks[sid] || 0) >= 1 &&
        !activeSkillIds.includes(sid)
      ) {
        activeSkillIds.push(sid);
      }
      if (activeSkillIds.length >= maxSlots) break;
    }
  }
  if (activeSkillIds.length === 0) {
    if (pantheon.starterSkillId && (treeRanks[pantheon.starterSkillId] || 0) >= 1) {
      activeSkillIds.push(pantheon.starterSkillId);
    } else {
      for (const [sid, r] of Object.entries(treeRanks)) {
        const nd = data.maps.skills.get(sid);
        if (r >= 1 && nd && nd.nodeType !== "passive" && activeSkillIds.length < maxSlots) {
          activeSkillIds.push(sid);
          break;
        }
      }
    }
  }

  const charmBox = [];
  if (Array.isArray(rawChar.charmBox)) {
    for (const rawEntry of rawChar.charmBox) {
      const cleaned = sanitizeCharm(rawEntry?.charm, data);
      const gx = Number(rawEntry?.x);
      const gy = Number(rawEntry?.y);
      if (
        cleaned &&
        cleaned.identified !== false &&
        !usedIds.has(cleaned.id) &&
        Number.isInteger(gx) &&
        Number.isInteger(gy) &&
        canPlaceCharmInBox(charmBox, cleaned, gx, gy, data)
      ) {
        charmBox.push({ x: gx, y: gy, charm: cleaned });
        usedIds.add(cleaned.id);
      }
    }
  }

  const diffIds = (data.maps.difficultyOrder || []).map((d) => d.id);
  const validDiffSet = new Set(diffIds.length > 0 ? diffIds : ["mortal"]);
  const defaultDiff = diffIds[0] || "mortal";

  const unlockedDifficulties = Array.isArray(rawChar.unlockedDifficulties)
    ? [...new Set(rawChar.unlockedDifficulties.filter((id) => validDiffSet.has(id)))]
    : [];
  if (!unlockedDifficulties.includes(defaultDiff)) unlockedDifficulties.unshift(defaultDiff);

  const selectedDifficultyId =
    validDiffSet.has(rawChar.selectedDifficultyId) && unlockedDifficulties.includes(rawChar.selectedDifficultyId)
      ? rawChar.selectedDifficultyId
      : defaultDiff;

  const difficultyProgress = {};
  const rawDp = rawChar.difficultyProgress && typeof rawChar.difficultyProgress === "object" ? rawChar.difficultyProgress : {};
  for (const dId of validDiffSet) {
    const src = rawDp[dId];
    const uList = Array.isArray(src?.unlockedStageIds)
      ? [...new Set(src.unlockedStageIds.filter((id) => validStageIds.has(id)))]
      : dId === defaultDiff
      ? [...unlockedStageIds]
      : [];
    if (firstId && !uList.includes(firstId)) uList.unshift(firstId);
    const cList = Array.isArray(src?.clearedStageIds)
      ? [...new Set(src.clearedStageIds.filter((id) => validStageIds.has(id)))]
      : dId === defaultDiff
      ? [...clearedStageIds]
      : [];
    difficultyProgress[dId] = { unlockedStageIds: uList, clearedStageIds: cList };
  }

  // 若舊存檔已通關，仍保留同步的 unlockedStageIds / clearedStageIds
  const activeProg = difficultyProgress[selectedDifficultyId] || difficultyProgress[defaultDiff];

  const rawFear = rawChar.fearRealm && typeof rawChar.fearRealm === "object" ? rawChar.fearRealm : {};
  const highestClearedTier = Math.max(0, Math.round(Number(rawFear.highestClearedTier) || 0));
  const maxPossibleUnlocked = highestClearedTier === 0 ? 1 : highestClearedTier + 2;
  const defaultUnlocked = Math.max(1, highestClearedTier + 1);
  const unlockedTier =
    rawFear.unlockedTier !== undefined &&
    rawFear.unlockedTier !== null &&
    Number.isFinite(Number(rawFear.unlockedTier))
      ? Math.max(1, Math.min(maxPossibleUnlocked, Math.round(Number(rawFear.unlockedTier))))
      : defaultUnlocked;
  const fearRealm = {
    unlocked: Boolean(rawFear.unlocked),
    highestClearedTier,
    unlockedTier,
    selectedTier: Math.max(1, Math.min(unlockedTier, Math.round(Number(rawFear.selectedTier) || 1))),
    autoPushNext: typeof rawFear.autoPushNext === "boolean" ? rawFear.autoPushNext : true,
  };

  const merc = sanitizeMercState(rawChar.merc, data, usedIds);

  const totalStatBudget = Math.max(STAT_POINTS_PER_LEVEL, level * STAT_POINTS_PER_LEVEL);
  const rawAttrs = rawChar.attributes && typeof rawChar.attributes === "object" ? rawChar.attributes : {};
  const attributes = { str: 0, dex: 0, vit: 0, fth: 0 };
  let spentStats = 0;
  for (const k of ATTRIBUTE_KEYS) {
    const val = Math.max(0, Math.round(Number(rawAttrs[k]) || 0));
    attributes[k] = val;
    spentStats += val;
  }
  if (spentStats > totalStatBudget) {
    for (const k of ATTRIBUTE_KEYS) attributes[k] = 0;
    spentStats = 0;
  }
  const unspentStatPoints = Math.max(0, totalStatBudget - spentStats);

  const sanitizedChar = {
    id: typeof rawChar.id === "string" && rawChar.id ? rawChar.id : `chr_mig_${Math.random().toString(36).slice(2, 8)}`,
    name: String(rawChar.name || `${chosenBl.name}・行者`).trim().slice(0, 14) || `${chosenBl.name}・行者`,
    bloodlineId: chosenBl.id,
    pantheonId: pantheon.id,
    level,
    xp,
    unspentPoints,
    unspentStatPoints,
    attributes,
    str: BASE_ATTRIBUTES.str + attributes.str,
    dex: BASE_ATTRIBUTES.dex + attributes.dex,
    vit: BASE_ATTRIBUTES.vit + attributes.vit,
    fth: BASE_ATTRIBUTES.fth + attributes.fth,
    treeRanks,
    activeSkillIds,
    selectedStageId,
    selectedDifficultyId,
    unlockedDifficulties,
    difficultyProgress,
    unlockedStageIds: [...activeProg.unlockedStageIds],
    clearedStageIds: [...activeProg.clearedStageIds],
    fearRealm,
    merc,
    claimedQuestIds,
    freeRespecs,
    socketPunches,
    equipped,
    bag,
    charmBox,
    createdAt: Number(rawChar.createdAt) || Date.now(),
  };
  if (migratedTree) sanitizedChar._migratedTree = true;
  return sanitizedChar;
}

export function migrateV1ToV2(rawV1, data) {
  const usedIds = new Set();
  const v1 = rawV1 && typeof rawV1 === "object" ? (rawV1.format === "mythic-vessel-survivors-save" && rawV1.data ? rawV1.data : rawV1) : {};

  // 將舊版角色轉為 1 號極北霜裔角色
  const oldEquipped = v1.equipped && typeof v1.equipped === "object" ? v1.equipped : {};
  const mappedEquipped = createEmptyEquipped(data);
  for (const [slotKey, rawItem] of Object.entries(oldEquipped)) {
    if (!rawItem) continue;
    const targetSlot = slotKey === "ring" ? "ring1" : slotKey;
    if (!(targetSlot in mappedEquipped)) continue;
    const cleaned = sanitizeItem({ ...rawItem, identified: true }, data);
    if (cleaned && isSlotCompatible(cleaned.slot, targetSlot) && !usedIds.has(cleaned.id)) {
      mappedEquipped[targetSlot] = cleaned;
      usedIds.add(cleaned.id);
    }
  }

  // 將舊版背包裝備全數搬入共享倉庫（標記為已鑑定以免進度受損）
  const migratedStash = [];
  if (Array.isArray(v1.bag)) {
    for (const rawItem of v1.bag) {
      const cleaned = sanitizeItem({ ...rawItem, identified: true }, data);
      if (cleaned && !usedIds.has(cleaned.id)) {
        migratedStash.push(cleaned);
        usedIds.add(cleaned.id);
      }
    }
  }

  const runsCleared = Math.max(0, Math.round(Number(v1.stats?.runsCleared) || 0));
  const totalKills = Math.max(0, Math.round(Number(v1.stats?.totalKills) || 0));
  const maxLvl = data.vessels.characterProgression?.maxCharacterLevel ?? 99;
  const derivedLevel = Math.max(1, Math.min(maxLvl, 1 + Math.floor(runsCleared * 1.5 + totalKills / 120)));

  const starterId = data.maps.pantheons.get("norse")?.starterSkillId || "norse_a1";
  const treeRanks = { [starterId]: 1 };
  const char = sanitizeCharacter(
    {
      id: "chr_v1_migrated",
      name: "極北霜裔・傳承",
      bloodlineId: "frostborn",
      pantheonId: "norse",
      level: derivedLevel,
      xp: 0,
      treeRanks,
      selectedStageId: v1.selectedStageId,
      unlockedStageIds: v1.unlockedStageIds,
      clearedStageIds: v1.clearedStageIds,
      equipped: mappedEquipped,
      bag: [],
    },
    data,
    new Set() // mappedEquipped 已先驗過，避免被重複濾掉
  );
  // 確保 shared.stash 不與角色身上 ID 撞號
  const charIds = new Set();
  for (const eq of Object.values(char.equipped)) if (eq) charIds.add(eq.id);
  const safeStash = migratedStash.filter((it) => !charIds.has(it.id));

  const shared = sanitizeShared(
    {
      currencies: v1.currencies,
      stash: safeStash,
      altarRanks: v1.altarRanks,
      filter: v1.filter,
      bot: v1.bot,
      audio: v1.audio,
      stats: v1.stats,
    },
    data,
    charIds
  );

  const migrated = {
    version: 2,
    migratedFromV1: true,
    activeCharacterId: char.id,
    characters: [char],
    shared,
    updatedAt: Date.now(),
  };
  backfillCodexFromState(migrated);
  return migrated;
}

export function sanitizePersistentState(raw, data) {
  if (!raw || typeof raw !== "object") return createInitialPersistentState(data);

  // 自動偵測並遷移 v1 存檔
  if (raw.version !== 2 && !Array.isArray(raw.characters)) {
    return migrateV1ToV2(raw, data);
  }

  const usedIds = new Set();
  const maxSlots = data.vessels.characterProgression?.maxCharacterSlots ?? 8;
  const characters = [];
  let migratedTreeV2 = false;
  if (Array.isArray(raw.characters)) {
    for (const rawChar of raw.characters) {
      if (characters.length >= maxSlots) break;
      const cleaned = sanitizeCharacter(rawChar, data, usedIds);
      if (cleaned) {
        if (cleaned._migratedTree) {
          migratedTreeV2 = true;
          delete cleaned._migratedTree;
        }
        characters.push(cleaned);
      }
    }
  }

  if (characters.length === 0) {
    return createInitialPersistentState(data);
  }

  const activeCharacterId = characters.some((c) => c.id === raw.activeCharacterId)
    ? raw.activeCharacterId
    : characters[0].id;

  const shared = sanitizeShared(raw.shared, data, usedIds);

  const result = {
    version: 2,
    activeCharacterId,
    characters,
    shared,
    updatedAt: Date.now(),
  };
  if (migratedTreeV2) result.migratedTreeV2 = true;
  backfillCodexFromState(result);
  sortAllInventories(result, data);
  return result;
}

export function saveGame(persistent, storageObj) {
  const store = getSafeStorage(storageObj);
  if (!store || !persistent) return false;
  try {
    persistent.updatedAt = Date.now();
    const cleanPayload = { ...persistent };
    delete cleanPayload.integrityStatus;
    delete cleanPayload.tamperDetected;
    const integrity = computeSaveIntegrity(cleanPayload);
    persistent.integrity = integrity;
    cleanPayload.integrity = integrity;
    store.setItem(SAVE_KEY, JSON.stringify(cleanPayload));
    return true;
  } catch {
    return false;
  }
}

export function loadGame(data, storageObj) {
  const store = getSafeStorage(storageObj);
  if (!store) return createInitialPersistentState(data);
  try {
    const rawV2Text = store.getItem(SAVE_KEY);
    if (rawV2Text) {
      const parsed = JSON.parse(rawV2Text);
      const integrityStatus = verifySaveIntegrity(parsed, parsed?.integrity);
      const sanitized = sanitizePersistentState(parsed, data);
      sanitized.integrityStatus = integrityStatus;
      sanitized.integrity = computeSaveIntegrity(sanitized);
      if (integrityStatus === "tampered") {
        sanitized.tamperDetected = true;
      }
      return sanitized;
    }
    const rawV1Text = store.getItem(LEGACY_SAVE_KEY);
    if (rawV1Text) {
      const migrated = migrateV1ToV2(JSON.parse(rawV1Text), data);
      migrated.integrity = computeSaveIntegrity(migrated);
      migrated.integrityStatus = "legacy_unsigned";
      store.setItem(SAVE_KEY, JSON.stringify(migrated));
      return migrated;
    }
    return createInitialPersistentState(data);
  } catch {
    return createInitialPersistentState(data);
  }
}

export function clearSave(storageObj) {
  const store = getSafeStorage(storageObj);
  if (!store) return false;
  try {
    store.removeItem(SAVE_KEY);
    store.removeItem(LEGACY_SAVE_KEY);
    return true;
  } catch {
    return false;
  }
}

export function exportSaveJson(persistent) {
  const cleanPayload = { ...persistent };
  delete cleanPayload.integrityStatus;
  delete cleanPayload.tamperDetected;
  const integrity = computeSaveIntegrity(cleanPayload);
  cleanPayload.integrity = integrity;
  return JSON.stringify(
    {
      format: "mythic-vessel-survivors-save",
      version: 2,
      exportedAt: new Date().toISOString(),
      integrity,
      data: cleanPayload,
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
  a.download = `mythic-vessel-save-v2-${new Date().toISOString().slice(0, 10)}.json`;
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
  const hasEnvelope = parsed.format === "mythic-vessel-survivors-save" && parsed.data;
  const payload = hasEnvelope ? parsed.data : parsed;
  const looksV2 = Array.isArray(payload.characters) && payload.shared;
  const looksV1 = Boolean(payload.currencies || payload.equipped || payload.bag);
  if (!payload || typeof payload !== "object" || (!looksV2 && !looksV1)) {
    return { ok: false, error: "無法識別存檔欄位（缺少 characters/shared 或舊版欄位）。" };
  }
  const storedIntegrity =
    typeof parsed.integrity === "string" && parsed.integrity.trim()
      ? parsed.integrity
      : typeof payload.integrity === "string" && payload.integrity.trim()
      ? payload.integrity
      : null;
  const integrityStatus = looksV2 ? verifySaveIntegrity(payload, storedIntegrity) : "legacy_unsigned";
  const sanitized = sanitizePersistentState(payload, data);
  sanitized.integrityStatus = integrityStatus;
  sanitized.integrity = computeSaveIntegrity(sanitized);
  return {
    ok: true,
    persistent: sanitized,
    migratedFromV1: !looksV2,
    integrityStatus,
    tamperDetected: integrityStatus === "tampered",
  };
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
