/**
 * 狀態機與多角色數值彙算（v2.0 Phase 1）：
 * - TITLE -> PLAYING -> LEVEL_UP -> STAGE_CLEAR / GAME_OVER -> TOWN
 * - 多角色分身（8 大文明血脈骨架，首期開放極北霜裔 / 玄洲道裔）＋ 共享倉庫與通貨
 * - 城鎮永久 3 分支 × 3 層神格樹（模式 1：升級給點＋協同加成＋金幣洗點）
 * - 10 格紙娃娃、裝備套裝（綠裝）2 件加成、全神系技能加成（可突破基礎上限 8）
 */

import { collectActiveCharmStats, collectActiveSunderMap, sanitizeCharm } from "./charms.js";
import { generateRealmProps, getArenaSize, getSpawnPointForStage } from "./iso.js";
import {
  createItemFromBase,
  createMythicItem,
  createSetItem,
  generateUid,
  getSocketedRuneBonuses,
  isRunecraftItem,
  isSlotCompatible,
  randomInt,
  sortInventoryItems,
} from "./loot.js";
import { collectMercAuraBonuses, computeMercStats, createDefaultMercState } from "./mercenary.js";
import { RULES_VERSION, createBuildSnapshot, createRunTelemetry, generateItemUid, isDevBotUnlocked } from "./onlinePrep.js";
import { getCoreStatModifiers, getTreePassiveSum, hasTreePassiveFlag, initPantheonCore } from "./pantheonCore.js";
import { getCharacterBonusSkillPoints, getCharacterQuestBonuses } from "./quests.js";

export const GAME_STATES = Object.freeze({
  TITLE: "TITLE",
  PLAYING: "PLAYING",
  PAUSED: "PAUSED",
  LEVEL_UP: "LEVEL_UP",
  STAGE_CLEAR: "STAGE_CLEAR",
  GAME_OVER: "GAME_OVER",
  TOWN: "TOWN",
});

export const ALLOWED_TRANSITIONS = Object.freeze({
  [GAME_STATES.TITLE]: [GAME_STATES.PLAYING, GAME_STATES.TOWN],
  [GAME_STATES.PLAYING]: [GAME_STATES.PAUSED, GAME_STATES.LEVEL_UP, GAME_STATES.STAGE_CLEAR, GAME_STATES.GAME_OVER, GAME_STATES.TOWN],
  [GAME_STATES.PAUSED]: [GAME_STATES.PLAYING, GAME_STATES.TOWN, GAME_STATES.TITLE],
  [GAME_STATES.LEVEL_UP]: [GAME_STATES.PLAYING, GAME_STATES.STAGE_CLEAR, GAME_STATES.GAME_OVER, GAME_STATES.TOWN],
  [GAME_STATES.STAGE_CLEAR]: [GAME_STATES.TOWN, GAME_STATES.PLAYING],
  [GAME_STATES.GAME_OVER]: [GAME_STATES.TOWN, GAME_STATES.PLAYING],
  [GAME_STATES.TOWN]: [GAME_STATES.PLAYING, GAME_STATES.TITLE],
});

export function createEmptyEquipped(data) {
  const equipped = {};
  for (const slot of data.vessels.equipmentSlots) {
    equipped[slot.id] = null;
  }
  return equipped;
}

export function findCompatibleEquipSlot(equipped, itemSlot, data) {
  if (!equipped || !itemSlot) return null;
  const matching = data.vessels.equipmentSlots.filter((s) => isSlotCompatible(itemSlot, s.id));
  if (matching.length === 0) return null;
  const empty = matching.find((s) => !equipped[s.id]);
  return empty ? empty.id : matching[0].id;
}

export const BASE_ATTRIBUTES = Object.freeze({ str: 10, dex: 10, vit: 10, fth: 10 });
export const STAT_POINTS_PER_LEVEL = 5;
export const ATTRIBUTE_KEYS = Object.freeze(["str", "dex", "vit", "fth"]);

export function getCharacterTotalStatPoints(char) {
  return Math.max(STAT_POINTS_PER_LEVEL, Math.round(Number(char?.level) || 1) * STAT_POINTS_PER_LEVEL);
}

export function createCharacter(bloodlineId, customName, data) {
  const bl = data.maps.bloodlines.get(bloodlineId);
  if (!bl || !bl.enabled) {
    throw new Error(`此血脈目前尚未開放：${bloodlineId}`);
  }
  const pantheon = data.maps.pantheons.get(bl.pantheonId);
  if (!pantheon || !pantheon.enabled) {
    throw new Error(`此神系目前尚未開放：${bl.pantheonId}`);
  }

  const firstStageId = data.maps.stageOrder[0]?.id || null;
  const equipped = createEmptyEquipped(data);
  const bag = [];

  for (const spec of bl.starterItems || data.vessels.starterItems || []) {
    const item =
      spec.type === "mythic"
        ? createMythicItem(spec.mythicId, spec.ilvl || 1, data, { identified: true, ethereal: false, origin: "starter" })
        : spec.type === "set"
        ? createSetItem(spec.pieceId, spec.ilvl || 1, data, { identified: true, ethereal: false, origin: "starter" })
        : createItemFromBase(spec.baseId, spec.ilvl || 1, spec.rarity || "normal", data, {
            identified: true,
            ethereal: false,
            sockets: 0,
            origin: "starter",
          });
    if (spec.equip) {
      const targetSlot = findCompatibleEquipSlot(equipped, item.slot, data);
      if (targetSlot && !equipped[targetSlot]) {
        equipped[targetSlot] = item;
        continue;
      }
    }
    bag.push(item);
  }
  sortInventoryItems(bag, "rarity", data);

  const starterSkillId = pantheon.starterSkillId;
  const treeRanks = {};
  const activeSkillIds = [];
  if (starterSkillId && data.maps.skills.has(starterSkillId)) {
    treeRanks[starterSkillId] = 1;
    activeSkillIds.push(starterSkillId);
  }

  const safeName = String(customName || "").trim().slice(0, 14) || `${bl.name}・行者`;
  const difficultyProgress = {};
  for (const d of data.maps.difficultyOrder || [{ id: "mortal" }]) {
    difficultyProgress[d.id] = {
      unlockedStageIds: firstStageId ? [firstStageId] : [],
      clearedStageIds: [],
    };
  }

  return {
    id: generateUid("chr"),
    name: safeName,
    bloodlineId: bl.id,
    pantheonId: pantheon.id,
    level: 1,
    xp: 0,
    unspentPoints: Object.keys(treeRanks).length > 0 ? 0 : 1,
    unspentStatPoints: STAT_POINTS_PER_LEVEL,
    attributes: { str: 0, dex: 0, vit: 0, fth: 0 },
    str: BASE_ATTRIBUTES.str,
    dex: BASE_ATTRIBUTES.dex,
    vit: BASE_ATTRIBUTES.vit,
    fth: BASE_ATTRIBUTES.fth,
    treeRanks,
    activeSkillIds,
    selectedStageId: firstStageId,
    selectedDifficultyId: data.maps.difficultyOrder?.[0]?.id || "mortal",
    unlockedDifficulties: [data.maps.difficultyOrder?.[0]?.id || "mortal"],
    difficultyProgress,
    unlockedStageIds: firstStageId ? [firstStageId] : [],
    clearedStageIds: [],
    fearRealm: {
      unlocked: false,
      highestClearedTier: 0,
      unlockedTier: 1,
      selectedTier: 1,
      autoPushNext: true,
    },
    merc: createDefaultMercState(data),
    claimedQuestIds: [],
    freeRespecs: 0,
    socketPunches: 0,
    equipped,
    bag,
    charmBox: [],
    createdAt: Date.now(),
  };
}

export function createInitialSharedState(data) {
  const currencies = {};
  for (const c of data.forgeRules.currencies) {
    currencies[c.id] = Number(c.starter) || 0;
  }
  const runes = {};
  for (const [rid, amt] of Object.entries(data.runes?.starterRunes || {})) {
    if (data.maps.runes?.has(rid) && Number(amt) > 0) {
      runes[rid] = Math.round(Number(amt));
    }
  }
  const charmBag = (data.charms?.starterCharms || [])
    .map((raw) => sanitizeCharm(raw, data))
    .filter(Boolean);

  return {
    currencies,
    stash: [],
    inventorySortMode: "rarity",
    moveControlMode: "mouse_follow",
    runes,
    charmBag,
    codex: {
      runes: Object.keys(runes),
      runewords: [],
      setPieces: [],
      mythics: [],
      bosses: [],
    },
    altarRanks: {},
    recentRunSummaries: [],
    filter: JSON.parse(JSON.stringify(data.treasure.defaultFilter)),
    bot: JSON.parse(JSON.stringify(data.vessels.botDefaults)),
    audio: {
      muted: Boolean(data.vessels.audioDefaults?.muted),
      volume: Number(data.vessels.audioDefaults?.volume ?? 0.45),
    },
    vfx: {
      quality: data.vessels.vfxDefaults?.quality || "standard",
      damageNumbers: "off",
      autoScale: true,
    },
    stats: {
      runsStarted: 0,
      runsCleared: 0,
      totalKills: 0,
      itemsKept: 0,
      itemsSalvaged: 0,
      itemsIdentified: 0,
      itemsSold: 0,
      goldFromSales: 0,
      setsFound: 0,
      mythicsFound: 0,
      runesFound: 0,
      runewordsFormed: 0,
      charmsFound: 0,
      forgeCount: 0,
      hellforgeCount: 0,
    },
  };
}

export function createInitialPersistentState(data) {
  const defaultBloodline = data.maps.activeBloodlines[0]?.id || "frostborn";
  const firstChar = createCharacter(defaultBloodline, `${data.maps.bloodlines.get(defaultBloodline)?.name || "霜裔"}・初號`, data);
  return {
    version: 2,
    activeCharacterId: firstChar.id,
    characters: [firstChar],
    shared: createInitialSharedState(data),
    updatedAt: Date.now(),
  };
}

export function getActiveCharacter(persistent) {
  if (!persistent || !Array.isArray(persistent.characters) || persistent.characters.length === 0) {
    return null;
  }
  return persistent.characters.find((c) => c.id === persistent.activeCharacterId) || persistent.characters[0];
}

export function addCharacter(persistent, bloodlineId, customName, data) {
  const maxSlots = data.vessels.characterProgression?.maxCharacterSlots ?? 8;
  if (persistent.characters.length >= maxSlots) {
    return { ok: false, message: `角色欄位已滿（上限 ${maxSlots} 名）。` };
  }
  const bl = data.maps.bloodlines.get(bloodlineId);
  if (!bl || !bl.enabled) {
    return { ok: false, message: "此血脈神系將於後續版本開放。" };
  }
  const char = createCharacter(bloodlineId, customName, data);
  persistent.characters.push(char);
  persistent.activeCharacterId = char.id;
  return { ok: true, character: char, message: `已建立「${char.name}」（${bl.name}）！` };
}

export function switchCharacter(persistent, charId) {
  const found = persistent.characters.find((c) => c.id === charId);
  if (!found) return { ok: false, message: "找不到指定角色。" };
  persistent.activeCharacterId = found.id;
  return { ok: true, character: found, message: `已切換至「${found.name}」。` };
}

export function deleteCharacter(persistent, charId) {
  if (persistent.characters.length <= 1) {
    return { ok: false, message: "至少需保留 1 名角色。" };
  }
  const idx = persistent.characters.findIndex((c) => c.id === charId);
  if (idx === -1) return { ok: false, message: "找不到指定角色。" };
  const [removed] = persistent.characters.splice(idx, 1);
  if (persistent.activeCharacterId === removed.id) {
    persistent.activeCharacterId = persistent.characters[0].id;
  }
  return { ok: true, removed, message: `已刪除角色「${removed.name}」。` };
}

export function sortAllInventories(persistent, data) {
  if (!persistent) return;
  const mode = persistent.shared?.inventorySortMode || "rarity";
  if (Array.isArray(persistent.shared?.stash)) {
    sortInventoryItems(persistent.shared.stash, mode, data);
  }
  if (Array.isArray(persistent.characters)) {
    for (const c of persistent.characters) {
      if (Array.isArray(c?.bag)) {
        sortInventoryItems(c.bag, mode, data);
      }
    }
  }
}

export function moveItemBagToStash(persistent, itemId, data) {
  const char = getActiveCharacter(persistent);
  if (!char) return { ok: false, message: "找不到目前角色。" };
  const stashCap = data.vessels.characterProgression?.sharedStashCapacity ?? 400;
  if (persistent.shared.stash.length >= stashCap) {
    return { ok: false, message: `共享倉庫已滿（上限 ${stashCap}）。` };
  }
  const idx = char.bag.findIndex((it) => it && it.id === itemId);
  if (idx === -1) return { ok: false, message: "背包中找不到該裝備。" };
  const [item] = char.bag.splice(idx, 1);
  persistent.shared.stash.unshift(item);
  sortInventoryItems(persistent.shared.stash, persistent.shared.inventorySortMode || "rarity", data);
  return { ok: true, item, message: `已將「${item.name}」存入共享倉庫。` };
}

export function moveItemStashToBag(persistent, itemId, data) {
  const char = getActiveCharacter(persistent);
  if (!char) return { ok: false, message: "找不到目前角色。" };
  const bagCap = data.vessels.characterProgression?.characterBagCapacity ?? data.vessels.progression.bagCapacity;
  if (char.bag.length >= bagCap) {
    return { ok: false, message: `角色背包已滿（上限 ${bagCap}）。` };
  }
  const idx = persistent.shared.stash.findIndex((it) => it && it.id === itemId);
  if (idx === -1) return { ok: false, message: "共享倉庫中找不到該裝備。" };
  const [item] = persistent.shared.stash.splice(idx, 1);
  char.bag.unshift(item);
  sortInventoryItems(char.bag, persistent.shared.inventorySortMode || "rarity", data);
  return { ok: true, item, message: `已將「${item.name}」取出至角色背包。` };
}

export function getXpToNextLevel(level, data) {
  const p = data.vessels.progression;
  return Math.round(p.baseXpToLevel * Math.pow(p.xpGrowthFactor, Math.max(0, level - 1)) + p.xpFlatIncrement * (level - 1));
}

export function getCharXpToNext(level, data) {
  const lv = Math.max(1, Math.min(99, Math.round(Number(level) || 1)));
  const stages = data?.vessels?.characterProgression?.xpCurve?.stages;
  if (Array.isArray(stages) && stages.length === 4) {
    if (lv <= stages[0].maxLevel) {
      const d = lv - 1;
      return Math.round(stages[0].base + stages[0].linear * d + stages[0].quad * d * d);
    }
    if (lv <= stages[1].maxLevel) {
      const d = lv - stages[0].maxLevel;
      return Math.round(stages[1].base + stages[1].linear * d + stages[1].quad * d * d);
    }
    if (lv <= stages[2].maxLevel) {
      const d = lv - stages[1].maxLevel;
      return Math.round(stages[2].base + stages[2].linear * d + stages[2].quad * d * d);
    }
    const d = lv - stages[2].maxLevel;
    return Math.round(stages[3].expBase * Math.pow(stages[3].expGrowth, d));
  }
  if (lv <= 30) {
    const d = lv - 1;
    return Math.round(70 + 36 * d + 5.0 * d * d);
  }
  if (lv <= 60) {
    const d = lv - 30;
    return Math.round(5350 + 320 * d + 12.0 * d * d);
  }
  if (lv <= 85) {
    const d = lv - 60;
    return Math.round(25750 + 1700 * d + 115.0 * d * d);
  }
  return Math.round(140000 * Math.pow(1.22, lv - 85));
}

export function applyRunClearXpBonus(char, run, progressRes, data) {
  const baseRunXp = Math.max(0, Math.round(Number(run?.charXpEarned) || 0));
  const cfg = data?.vessels?.characterProgression?.clearXpBonuses || {};
  const clearBonusXp = Math.round(baseRunXp * (cfg.stageClearPct ?? 0.25));
  const firstClearBonusXp = progressRes?.isFirstClear ? Math.round(baseRunXp * (cfg.firstClearPct ?? 0.6)) : 0;
  const fearBreakthroughBonusXp =
    run?.mode === "fear" && progressRes?.isFearTierBreakthrough
      ? Math.round(baseRunXp * (cfg.fearBreakthroughPct ?? 0.4))
      : 0;
  const totalBonusXp = clearBonusXp + firstClearBonusXp + fearBreakthroughBonusXp;
  const grantRes = totalBonusXp > 0 && char ? grantCharacterXp(char, totalBonusXp, data) : { leveledUp: false, levelsGained: 0, newLevel: char?.level || 1 };
  if (run && totalBonusXp > 0) {
    run.charXpEarned = baseRunXp + totalBonusXp;
    run.charLevelsGained = (run.charLevelsGained || 0) + (grantRes.levelsGained || 0);
  }
  return {
    baseRunXp,
    clearBonusXp,
    firstClearBonusXp,
    fearBreakthroughBonusXp,
    totalBonusXp,
    levelsGained: grantRes.levelsGained || 0,
    newLevel: grantRes.newLevel || char?.level || 1,
  };
}

export function grantCharacterXp(char, amount, data) {
  if (!char) return { leveledUp: false, levelsGained: 0, newLevel: 1 };
  const maxLvl = data.vessels.characterProgression?.maxCharacterLevel ?? 99;
  const gain = Math.max(0, Math.round(Number(amount) || 0));
  if (gain <= 0 || char.level >= maxLvl) {
    return { leveledUp: false, levelsGained: 0, newLevel: char.level };
  }
  char.xp = (char.xp || 0) + gain;
  let levelsGained = 0;
  let needed = getCharXpToNext(char.level, data);
  while (char.level < maxLvl && char.xp >= needed) {
    char.xp -= needed;
    char.level += 1;
    char.unspentPoints = (char.unspentPoints || 0) + 1;
    char.unspentStatPoints = (char.unspentStatPoints || 0) + STAT_POINTS_PER_LEVEL;
    levelsGained += 1;
    needed = getCharXpToNext(char.level, data);
  }
  if (char.level >= maxLvl) char.xp = 0;
  return { leveledUp: levelsGained > 0, levelsGained, newLevel: char.level };
}

export function getDivinityRespecCost(char, data) {
  if (!char) return 0;
  const perLvl = data.vessels.characterProgression?.respecCostPerLevel ?? 150;
  return Math.max(perLvl, (char.level || 1) * perLvl);
}

export function getInvestedPointsTotal(char) {
  if (!char || !char.treeRanks) return 0;
  let total = 0;
  for (const val of Object.values(char.treeRanks)) {
    total += Math.max(0, Math.round(Number(val) || 0));
  }
  return total;
}

export function canInvestDivinityNode(char, nodeId, data) {
  if (!char) return { ok: false, reason: "找不到目前角色。" };
  const node = data.maps.skills.get(nodeId);
  if (!node || !node.enabled) return { ok: false, reason: "神格節點不存在或尚未開放。" };
  if (node.pantheon !== char.pantheonId) {
    return { ok: false, reason: "只能配置角色所屬神系的神格節點。" };
  }
  const curRank = Math.max(0, Math.round(Number(char.treeRanks?.[nodeId]) || 0));
  const maxRank = node.maxBaseRank ?? data.vessels.characterProgression?.maxNodeBaseRank ?? 8;
  if (curRank >= maxRank) return { ok: false, reason: `已達基礎上限 Lv.${maxRank}（可透過裝備 +技能等級突破）。` };
  if ((char.unspentPoints || 0) < 1) return { ok: false, reason: "可用神格點數不足。" };
  if ((char.level || 1) < (node.reqCharLevel || 1)) {
    return { ok: false, reason: `需要角色等級 Lv.${node.reqCharLevel}。` };
  }
  if (node.reqNodeId) {
    const reqRank = Math.max(0, Math.round(Number(char.treeRanks?.[node.reqNodeId]) || 0));
    const needRank = node.reqNodeRank || 1;
    if (reqRank < needRank) {
      const reqName = data.maps.skills.get(node.reqNodeId)?.name || node.reqNodeId;
      return { ok: false, reason: `需先點出「${reqName}」Lv.${needRank}。` };
    }
  }
  return { ok: true, node, curRank, nextRank: curRank + 1 };
}

export function investDivinityNode(persistent, nodeId, data) {
  const char = getActiveCharacter(persistent);
  const check = canInvestDivinityNode(char, nodeId, data);
  if (!check.ok) return { ok: false, message: check.reason };
  if (!char.treeRanks) char.treeRanks = {};
  char.treeRanks[nodeId] = check.nextRank;
  char.unspentPoints = Math.max(0, (char.unspentPoints || 0) - 1);

  let autoEquipped = false;
  if (check.node.nodeType !== "passive" && check.nextRank === 1) {
    if (!Array.isArray(char.activeSkillIds)) {
      char.activeSkillIds = getEquippedActiveSkillIds(char, data);
    }
    const maxSlots = getMaxActiveSkillSlots(char, data);
    if (!char.activeSkillIds.includes(nodeId) && char.activeSkillIds.length < maxSlots) {
      char.activeSkillIds.push(nodeId);
      autoEquipped = true;
    }
  }
  return {
    ok: true,
    node: check.node,
    rank: check.nextRank,
    autoEquipped,
    message: autoEquipped
      ? `已點高「${check.node.name}」至 Lv.${check.nextRank}（已自動上陣）！`
      : `已點高「${check.node.name}」至 Lv.${check.nextRank}！`,
  };
}

export function respecDivinityTree(persistent, data) {
  const char = getActiveCharacter(persistent);
  if (!char) return { ok: false, message: "找不到目前角色。" };
  const invested = getInvestedPointsTotal(char);
  if (invested <= 0) return { ok: false, message: "目前尚未投入任何神格點數。" };
  const bonusPts = getCharacterBonusSkillPoints(char, data);
  const totalPoints = Math.max(1, (char.level || 1) + bonusPts);
  const hasFree = (char.freeRespecs || 0) > 0;
  const cost = hasFree ? 0 : getDivinityRespecCost(char, data);
  const gold = persistent.shared.currencies.gold || 0;
  if (!hasFree && gold < cost) {
    return { ok: false, message: `洗點金幣不足（需要 ${cost}，目前 ${gold}）。` };
  }
  if (hasFree) {
    char.freeRespecs = Math.max(0, (char.freeRespecs || 0) - 1);
  } else {
    persistent.shared.currencies.gold = gold - cost;
  }
  char.treeRanks = {};
  char.activeSkillIds = [];
  char.unspentPoints = totalPoints;
  return {
    ok: true,
    cost,
    usedFreeRespec: hasFree,
    refundedPoints: char.unspentPoints,
    message: hasFree
      ? `已使用 1 張免費洗點券重置神格樹，返還 ${char.unspentPoints} 點（剩餘 ${char.freeRespecs} 張）！`
      : `已花費金幣 ${cost} 重置神格樹，返還 ${char.unspentPoints} 點！`,
  };
}

export function ensureCharacterAttributes(char) {
  if (!char) return { str: 0, dex: 0, vit: 0, fth: 0 };
  if (!char.attributes || typeof char.attributes !== "object") {
    char.attributes = { str: 0, dex: 0, vit: 0, fth: 0 };
  }
  let spent = 0;
  for (const k of ATTRIBUTE_KEYS) {
    const v = Math.max(0, Math.round(Number(char.attributes[k]) || 0));
    char.attributes[k] = v;
    spent += v;
  }
  const budget = getCharacterTotalStatPoints(char);
  if (spent > budget) {
    for (const k of ATTRIBUTE_KEYS) char.attributes[k] = 0;
    spent = 0;
  }
  char.unspentStatPoints = Math.max(0, budget - spent);
  for (const k of ATTRIBUTE_KEYS) char[k] = BASE_ATTRIBUTES[k] + char.attributes[k];
  return char.attributes;
}

export function getAllocatedStatPointsTotal(char) {
  const attrs = char?.attributes || {};
  return ATTRIBUTE_KEYS.reduce((sum, k) => sum + Math.max(0, Math.round(Number(attrs[k]) || 0)), 0);
}

export function getStatRespecCost(char) {
  const lvl = Math.max(1, Math.round(Number(char?.level) || 1));
  return Math.max(120, Math.round(120 + (lvl - 1) * 55));
}

export function allocateCharacterStats(persistent, delta = {}) {
  const char = getActiveCharacter(persistent);
  if (!char) return { ok: false, message: "找不到目前角色。" };
  ensureCharacterAttributes(char);
  const clean = {};
  let totalReq = 0;
  for (const k of ATTRIBUTE_KEYS) {
    const d = Math.max(0, Math.round(Number(delta?.[k]) || 0));
    clean[k] = d;
    totalReq += d;
  }
  if (totalReq <= 0) return { ok: false, message: "尚未調整任何素質點數。" };
  if (totalReq > char.unspentStatPoints) {
    return { ok: false, message: `可用素質點數不足（需 ${totalReq}，剩餘 ${char.unspentStatPoints}）。` };
  }
  for (const k of ATTRIBUTE_KEYS) {
    char.attributes[k] += clean[k];
    char[k] = BASE_ATTRIBUTES[k] + char.attributes[k];
  }
  char.unspentStatPoints -= totalReq;
  return {
    ok: true,
    spent: totalReq,
    unspentStatPoints: char.unspentStatPoints,
    attributes: { ...char.attributes },
    message: `已分配 ${totalReq} 點素質，剩餘 ${char.unspentStatPoints} 點。`,
  };
}

export function respecCharacterStats(persistent) {
  const char = getActiveCharacter(persistent);
  if (!char) return { ok: false, message: "找不到目前角色。" };
  ensureCharacterAttributes(char);
  const invested = getAllocatedStatPointsTotal(char);
  if (invested <= 0) return { ok: false, message: "目前尚未投入任何素質點數。" };
  const cost = getStatRespecCost(char);
  const gold = persistent?.shared?.currencies?.gold || 0;
  if (gold < cost) {
    return { ok: false, message: `金幣不足（重置素質需 ◎ ${cost}，目前 ◎ ${gold}）。` };
  }
  persistent.shared.currencies.gold = gold - cost;
  for (const k of ATTRIBUTE_KEYS) {
    char.attributes[k] = 0;
    char[k] = BASE_ATTRIBUTES[k];
  }
  char.unspentStatPoints = getCharacterTotalStatPoints(char);
  return {
    ok: true,
    cost,
    refundedPoints: char.unspentStatPoints,
    message: `已花費金幣 ${cost} 重置素質點，返還 ${char.unspentStatPoints} 點！（未達需求之裝備將暫時停效，補點即恢復）`,
  };
}

export function checkItemRequirements(char, item, heroStats = null) {
  const missing = [];
  if (!item) return { ok: true, missing };
  const lv = Math.max(1, Number(char?.level) || 1);
  const reqLv = Math.max(1, Number(item.reqLevel) || 1);
  if (lv < reqLv) missing.push({ stat: "level", label: "等級", need: reqLv, have: lv });

  const attrs = ensureCharacterAttributes(char);
  const haveStr = Math.floor(Number(heroStats?.str ?? heroStats?.rawStr ?? (BASE_ATTRIBUTES.str + attrs.str)) || BASE_ATTRIBUTES.str);
  const haveDex = Math.floor(Number(heroStats?.dex ?? heroStats?.rawDex ?? (BASE_ATTRIBUTES.dex + attrs.dex)) || BASE_ATTRIBUTES.dex);
  const haveFth = Math.floor(Number(heroStats?.fth ?? heroStats?.rawFth ?? (BASE_ATTRIBUTES.fth + attrs.fth)) || BASE_ATTRIBUTES.fth);
  const reqStr = Math.max(0, Math.round(Number(item.reqStr) || 0));
  const reqDex = Math.max(0, Math.round(Number(item.reqDex) || 0));
  const reqFth = Math.max(0, Math.round(Number(item.reqFth) || 0));
  if (reqStr > 0 && haveStr < reqStr) missing.push({ stat: "str", label: "力量", need: reqStr, have: haveStr });
  if (reqDex > 0 && haveDex < reqDex) missing.push({ stat: "dex", label: "敏捷", need: reqDex, have: haveDex });
  if (reqFth > 0 && haveFth < reqFth) missing.push({ stat: "fth", label: "信仰", need: reqFth, have: haveFth });
  return { ok: missing.length === 0, missing };
}

export function recommendCharacterStats(persistent, data) {
  const char = getActiveCharacter(persistent);
  if (!char) return { str: 0, dex: 0, vit: 0, fth: 0 };
  ensureCharacterAttributes(char);
  let remaining = char.unspentStatPoints;
  const draft = { str: 0, dex: 0, vit: 0, fth: 0 };
  if (remaining <= 0) return draft;

  const baseStats = computeHeroStats(persistent, null, data);
  const cur = {
    str: Math.floor(baseStats.str || BASE_ATTRIBUTES.str),
    dex: Math.floor(baseStats.dex || BASE_ATTRIBUTES.dex),
    fth: Math.floor(baseStats.fth || BASE_ATTRIBUTES.fth),
  };

  // 先滿足已穿戴裝備（含暫停中）與背包最高等已鑑定裝備需求
  const candidates = [];
  for (const it of Object.values(char.equipped || {})) {
    if (it && it.identified !== false) candidates.push({ it, pri: 0 });
  }
  for (const it of char.bag || []) {
    if (it && it.identified !== false && (char.level || 1) >= (it.reqLevel || 1)) {
      candidates.push({ it, pri: 1 });
    }
  }
  candidates.sort((a, b) => a.pri - b.pri || (b.it.powerScore || 0) - (a.it.powerScore || 0));

  for (const { it } of candidates) {
    for (const k of ["str", "dex", "fth"]) {
      const req = Math.max(0, Math.round(Number(it[`req${k[0].toUpperCase()}${k.slice(1)}`]) || 0));
      const need = req - (cur[k] + draft[k]);
      if (need > 0 && remaining > 0) {
        const take = Math.min(need, remaining);
        draft[k] += take;
        remaining -= take;
      }
    }
    if (remaining <= 0) break;
  }

  // 剩餘點數依神系 / 武器主屬性 60% + 體能 40% 分配
  if (remaining > 0) {
    const primaryByPantheon = {
      norse: "str",
      eastern: "fth",
      greek: "dex",
      egyptian: "fth",
      angelic: "fth",
      japanese: "dex",
      indian: "fth",
      goetia: "fth",
    };
    const wepClass = char.equipped?.weapon?.weaponClass;
    let primary = primaryByPantheon[char.pantheonId] || "fth";
    if (wepClass === "hammer") primary = "str";
    else if (wepClass === "bow" || wepClass === "polearm") primary = "dex";
    const toVit = Math.floor(remaining * 0.4);
    draft[primary] += remaining - toVit;
    draft.vit += toVit;
  }
  return draft;
}

export function getInvestedActiveSkillIds(char, data) {
  if (!char) return [];
  const ids = [];
  for (const node of data.maps.treeNodesByPantheon.get(char.pantheonId) || []) {
    if (node.nodeType !== "passive" && node.enabled && (char.treeRanks?.[node.id] || 0) >= 1) {
      ids.push(node.id);
    }
  }
  return ids;
}

export function getEquippedActiveSkillIds(char, data) {
  if (!char) return [];
  const maxSlots = getMaxActiveSkillSlots(char, data);
  const invested = getInvestedActiveSkillIds(char, data);
  const investedSet = new Set(invested);
  if (Array.isArray(char.activeSkillIds) && char.activeSkillIds.length > 0) {
    const valid = [];
    for (const id of char.activeSkillIds) {
      if (investedSet.has(id) && !valid.includes(id)) valid.push(id);
      if (valid.length >= maxSlots) break;
    }
    if (valid.length > 0) return valid;
  }
  return invested.slice(0, maxSlots);
}

export function toggleActiveSkillLoadout(persistent, skillId, data) {
  const char = getActiveCharacter(persistent);
  if (!char) return { ok: false, message: "找不到目前角色。" };
  const node = data.maps.skills.get(skillId);
  if (!node || !node.enabled || node.nodeType === "passive") {
    return { ok: false, message: "只有主動神技可以配置出戰欄位。" };
  }
  if (node.pantheon !== char.pantheonId) {
    return { ok: false, message: "只能配置所屬神系的神技。" };
  }
  if ((char.treeRanks?.[skillId] || 0) < 1) {
    return { ok: false, message: "需先投資至少 1 點才能上陣。" };
  }
  const current = getEquippedActiveSkillIds(char, data);
  const maxSlots = getMaxActiveSkillSlots(char, data);
  const idx = current.indexOf(skillId);
  if (idx !== -1) {
    if (current.length <= 1) {
      return { ok: false, message: "至少需保留 1 招出戰主動技。" };
    }
    current.splice(idx, 1);
    char.activeSkillIds = current;
    return { ok: true, equipped: false, activeSkillIds: [...current], message: `已將「${node.name}」移出出戰欄位。` };
  }
  if (current.length >= maxSlots) {
    return { ok: false, message: `出戰主動欄已滿（上限 ${maxSlots} 格），請先卸下其他技能。` };
  }
  current.push(skillId);
  char.activeSkillIds = current;
  return { ok: true, equipped: true, activeSkillIds: [...current], message: `已將「${node.name}」排入出戰欄位（${current.length}/${maxSlots}）！` };
}

export function computePantheonStacks(equippedItems, activeSkills, data) {
  const stacks = {};
  for (const p of data.pantheons.pantheons) {
    stacks[p.id] = 0;
  }
  for (const skillEntry of activeSkills || []) {
    const sDef = data.maps.skills.get(skillEntry.id);
    if (sDef && sDef.pantheon) {
      stacks[sDef.pantheon] = (stacks[sDef.pantheon] || 0) + 1;
    }
  }
  for (const item of Object.values(equippedItems || {})) {
    if (
      item &&
      item.identified !== false &&
      (item.rarity === "mythic" || isRunecraftItem(item)) &&
      item.pantheon
    ) {
      stacks[item.pantheon] = (stacks[item.pantheon] || 0) + 1;
    }
  }
  return stacks;
}

function mergeSpecialEffects(target, src) {
  if (!src || typeof src !== "object") return;
  for (const [k, raw] of Object.entries(src)) {
    const val = Number(raw);
    if (!Number.isFinite(val)) continue;
    if (k === "laurelDropImmunityCd") {
      if (val > 0) target[k] = target[k] > 0 ? Math.min(target[k], val) : val;
    } else if (k === "chakraMinFloor" || k === "tetherShareFloor" || k === "stanceRetainFloor" || k === "scaleShieldMult") {
      target[k] = Math.max(target[k] || 0, val);
    } else {
      target[k] = (target[k] || 0) + val;
    }
  }
}

export function computeHeroStats(persistent, run, data) {
  const char = getActiveCharacter(persistent);
  const shared = persistent.shared;
  const vessel = data.vessels.protagonist;
  const bloodline = char ? data.maps.bloodlines.get(char.bloodlineId) : null;
  const base = vessel.baseStats;
  const perLvl = vessel.perLevelStats || {};
  const rules = data.vessels.combatRules;
  const charLevel = char?.level || 1;
  const runBonusLevel = run ? Math.max(0, run.level - 1) : 0;
  const totalScaleLevel = charLevel + runBonusLevel;

  const charAttrs = char ? ensureCharacterAttributes(char) : { str: 0, dex: 0, vit: 0, fth: 0 };
  const stats = {
    maxHp: base.maxHp + (perLvl.maxHp || 0) * (totalScaleLevel - 1),
    hpRegen: base.hpRegen,
    moveSpeed: base.moveSpeed,
    armor: base.armor + (perLvl.armor || 0) * (totalScaleLevel - 1),
    pickupRadius: base.pickupRadius,
    damagePct: base.damagePct + (perLvl.damagePct || 0) * (totalScaleLevel - 1),
    weaponDamagePct: 0,
    skillDamagePct: 0,
    coreChargeGainPct: 0,
    dodgeChance: 0,
    str: BASE_ATTRIBUTES.str + charAttrs.str,
    dex: BASE_ATTRIBUTES.dex + charAttrs.dex,
    vit: BASE_ATTRIBUTES.vit + charAttrs.vit,
    fth: BASE_ATTRIBUTES.fth + charAttrs.fth,
    rawStr: BASE_ATTRIBUTES.str + charAttrs.str,
    rawDex: BASE_ATTRIBUTES.dex + charAttrs.dex,
    rawVit: BASE_ATTRIBUTES.vit + charAttrs.vit,
    rawFth: BASE_ATTRIBUTES.fth + charAttrs.fth,
    critChance: base.critChance,
    critDamage: base.critDamage,
    cooldownReduction: base.cooldownReduction,
    areaPct: base.areaPct,
    magicFind: base.magicFind,
    attackSpeedPct: base.attackSpeedPct,
    goldGainPct: base.goldGainPct || 0,
    lifeLeechPct: base.lifeLeechPct || 0,
    lifeOnKill: base.lifeOnKill || 0,
    allSkillLevel: 0,
    extraOrbitCount: 0,
    orbitSpeedBonus: 0,
    burstEchoChance: 0,
    statusResist: 0,
    minionHpPct: 0,
    minionDmgPct: 0,
    damageReductionPct: 0,
    bossDamagePct: 0,
    armorPenaltyResist: 0,
    mercDamageReductionPct: 0,
    xpGainPct: 0,
    playerDamageTakenPct: 0,
    statusImmune: false,
    disabledEquipSlots: [],
    weapon: null,
    specialEffects: {},
    sunderByElement: {},
    activeSunderCharms: [],
    questBonuses: {},
    pantheonDamageBonus: {},
    branchDamageBonus: {},
    skillLevelsByPantheon: {},
    pantheonStacks: {},
    activeResonances: [],
    activeEquipmentSets: [],
  };

  for (const p of data.pantheons.pantheons) {
    stats.pantheonDamageBonus[p.id] = 0;
    stats.skillLevelsByPantheon[p.id] = 0;
  }

  const addStat = (statKey, value) => {
    const val = Number(value) || 0;
    if (statKey === "allSkillLevel") {
      stats.allSkillLevel += Math.round(val);
    } else if (statKey.endsWith("SkillLevel")) {
      const pId = statKey.replace("SkillLevel", "");
      stats.skillLevelsByPantheon[pId] = (stats.skillLevelsByPantheon[pId] || 0) + Math.round(val);
    } else if (statKey in stats && typeof stats[statKey] === "number") {
      stats[statKey] += val;
    }
  };

  // 血脈天生補正
  if (bloodline?.baseStatBonus) {
    for (const [k, v] of Object.entries(bloodline.baseStatBonus)) addStat(k, v);
  }

  // 主線與難度永久獎勵任務屬性加成
  const qBonuses = getCharacterQuestBonuses(char, data);
  stats.questBonuses = qBonuses;
  for (const [k, v] of Object.entries(qBonuses)) addStat(k, v);

  // 帳號共享神格祭壇永久強化
  for (const up of data.vessels.altarUpgrades || []) {
    const rank = Math.min(up.maxRank, Math.max(0, Math.round(Number(shared?.altarRanks?.[up.id]) || 0)));
    if (rank > 0) addStat(up.stat, up.perRank * rank);
  }

  // 4×4 獨立咒符匣屬性彙算
  const charmStats = collectActiveCharmStats(char);
  for (const [k, v] of Object.entries(charmStats)) addStat(k, v);

  // 破免咒符（同屬性僅取最高階 1 塊生效）
  const sunderInfo = collectActiveSunderMap(char, data);
  stats.sunderByElement = sunderInfo.byElement;
  stats.activeSunderCharms = sunderInfo.active;
  stats.playerDamageTakenPct += sunderInfo.penalties.playerDamageTakenPct;
  stats.statusResist += sunderInfo.penalties.statusResistDelta;
  stats.armor += sunderInfo.penalties.armorDelta;

  // 非裝備基礎屬性快照（供穿戴需求與固定點疊代）
  const nonGearAttrs = {
    str: stats.str,
    dex: stats.dex,
    vit: stats.vit,
    fth: stats.fth,
  };
  stats.rawStr = nonGearAttrs.str;
  stats.rawDex = nonGearAttrs.dex;
  stats.rawVit = nonGearAttrs.vit;
  stats.rawFth = nonGearAttrs.fth;

  // 10 格紙娃娃裝備固定點需求檢查（D2 風格：未達需求停效但不強脫）
  const equipped = char?.equipped || {};
  const activeSlotIds = new Set();
  for (let pass = 0; pass < 3; pass++) {
    const curAttrs = { ...nonGearAttrs };
    for (const [slotId, item] of Object.entries(equipped)) {
      if (!activeSlotIds.has(slotId) || !item || item.identified === false) continue;
      if (item.implicit && item.implicit.stat in curAttrs) curAttrs[item.implicit.stat] += Number(item.implicit.value) || 0;
      for (const af of item.affixes || []) {
        if (af?.stat in curAttrs) curAttrs[af.stat] += Number(af.value) || 0;
      }
      for (const rb of getSocketedRuneBonuses(item, data)) {
        if (rb?.stat in curAttrs) curAttrs[rb.stat] += Number(rb.value) || 0;
      }
      if (item.corruption && item.corruption.stat in curAttrs) curAttrs[item.corruption.stat] += Number(item.corruption.value) || 0;
    }
    let changed = false;
    for (const [slotId, item] of Object.entries(equipped)) {
      if (!item || item.identified === false) continue;
      const reqCheck = checkItemRequirements(char, item, {
        str: curAttrs.str,
        dex: curAttrs.dex,
        fth: curAttrs.fth,
      });
      if (reqCheck.ok && !activeSlotIds.has(slotId)) {
        activeSlotIds.add(slotId);
        changed = true;
      }
    }
    if (!changed) break;
  }

  const activeEquipped = {};
  const disabledEquipSlots = [];
  for (const [slotId, item] of Object.entries(equipped)) {
    if (!item || item.identified === false) continue;
    if (activeSlotIds.has(slotId)) {
      activeEquipped[slotId] = item;
    } else {
      disabledEquipSlots.push(slotId);
    }
  }
  stats.disabledEquipSlots = disabledEquipSlots;

  const setCounts = new Map();
  for (const item of Object.values(activeEquipped)) {
    if (!item || item.identified === false) continue;
    if (item.implicit) addStat(item.implicit.stat, item.implicit.value);
    for (const af of item.affixes || []) addStat(af.stat, af.value);
    for (const rb of getSocketedRuneBonuses(item, data)) addStat(rb.stat, rb.value);
    if (item.corruption) addStat(item.corruption.stat, item.corruption.value);
    if (item.setId && item.setPieceId) {
      if (!setCounts.has(item.setId)) setCounts.set(item.setId, new Set());
      setCounts.get(item.setId).add(item.setPieceId);
    }
    if (item.uniqueEffect) {
      if (item.uniqueEffect.burstEchoChance) stats.burstEchoChance += item.uniqueEffect.burstEchoChance;
      if (item.uniqueEffect.extraOrbitCount) stats.extraOrbitCount += item.uniqueEffect.extraOrbitCount;
      if (item.uniqueEffect.orbitSpeedBonus) stats.orbitSpeedBonus += item.uniqueEffect.orbitSpeedBonus;
      if (item.uniqueEffect.pantheonDamageBonus) {
        for (const [pId, bonus] of Object.entries(item.uniqueEffect.pantheonDamageBonus)) {
          stats.pantheonDamageBonus[pId] = (stats.pantheonDamageBonus[pId] || 0) + bonus;
        }
      }
      if (item.uniqueEffect.specialEffects) {
        mergeSpecialEffects(stats.specialEffects, item.uniqueEffect.specialEffects);
      }
    }
  }

  // 暗金特殊被動轉換
  if (stats.specialEffects.playerXpGainPct) {
    stats.xpGainPct += stats.specialEffects.playerXpGainPct;
  }
  if (stats.specialEffects.extraLifeOnKill) {
    stats.lifeOnKill += stats.specialEffects.extraLifeOnKill;
  }
  if (stats.specialEffects.immuneSlowAndCurse) {
    stats.statusImmune = true;
  }

  // 綠裝套裝件數加成
  for (const [setId, pieceSet] of setCounts.entries()) {
    const setDef = data.maps.equipmentSets.get(setId);
    if (!setDef) continue;
    const count = pieceSet.size;
    const unlockedTiers = [];
    for (const tier of setDef.tierBonuses || []) {
      if (count >= tier.pieces) {
        unlockedTiers.push(tier);
        for (const [k, v] of Object.entries(tier.bonuses || {})) {
          if (k === "pantheonDamageBonus") {
            for (const [pId, bonus] of Object.entries(v)) {
              stats.pantheonDamageBonus[pId] = (stats.pantheonDamageBonus[pId] || 0) + bonus;
            }
          } else {
            addStat(k, v);
          }
        }
        if (tier.specialEffects) {
          mergeSpecialEffects(stats.specialEffects, tier.specialEffects);
        }
      }
    }
    stats.activeEquipmentSets.push({
      id: setDef.id,
      name: setDef.name,
      pantheon: setDef.pantheon || null,
      tier: setDef.tier || "generic",
      color: setDef.color,
      count,
      totalPieces: setDef.pieces.length,
      tierBonuses: setDef.tierBonuses,
      unlockedTiers,
    });
  }

  // 局內神龕增益 & 同系臨時祝福
  if (run?.shrineBuffs) {
    for (const buff of run.shrineBuffs) {
      if (buff.remaining > 0 && buff.bonuses) {
        for (const [key, val] of Object.entries(buff.bonuses)) addStat(key, val);
      }
    }
  }
  if (run?.tempBonuses) {
    for (const [key, val] of Object.entries(run.tempBonuses)) {
      if (key === "pantheonDamageBonus" && val && typeof val === "object") {
        for (const [pId, bonus] of Object.entries(val)) {
          stats.pantheonDamageBonus[pId] = (stats.pantheonDamageBonus[pId] || 0) + bonus;
        }
      } else {
        addStat(key, val);
      }
    }
  }

  const skillList = run
    ? run.skills
    : getEquippedActiveSkillIds(char, data).map((id) => ({ id, level: char?.treeRanks?.[id] || 1 }));
  const stacks = computePantheonStacks(equipped, skillList, data);
  const nexusBonus = Math.round(stats.specialEffects.resonanceStackBonus || 0);
  if (nexusBonus > 0) {
    for (const pId of Object.keys(stacks)) {
      if (stacks[pId] > 0) stacks[pId] += nexusBonus;
    }
  }
  stats.pantheonStacks = stacks;

  for (const res of data.maps.activeResonances) {
    const stackCount = stacks[res.pantheon] || 0;
    const unlockedTiers = [];
    for (const tier of res.tiers || []) {
      if (stackCount >= tier.stacks) {
        unlockedTiers.push(tier);
        for (const [key, val] of Object.entries(tier.bonuses || {})) {
          if (key === "pantheonDamageBonus") {
            for (const [pId, bonus] of Object.entries(val)) {
              stats.pantheonDamageBonus[pId] = (stats.pantheonDamageBonus[pId] || 0) + bonus;
            }
          } else {
            addStat(key, val);
          }
        }
        if (tier.specialEffects) {
          mergeSpecialEffects(stats.specialEffects, tier.specialEffects);
        }
      }
    }
    stats.activeResonances.push({
      id: res.id,
      name: res.name,
      pantheon: res.pantheon,
      color: res.color,
      stacks: stackCount,
      stackRule: res.stackRule,
      tiers: res.tiers,
      unlockedTiers,
    });
  }

  // 把 allSkillLevel 套進每個神系
  if (stats.allSkillLevel !== 0) {
    for (const p of data.pantheons.pantheons) {
      stats.skillLevelsByPantheon[p.id] = (stats.skillLevelsByPantheon[p.id] || 0) + stats.allSkillLevel;
    }
  }

  // 城鎮神格樹 T3 被動節點（受裝備 +神系技能突破基礎上限！）
  if (char?.treeRanks) {
    const nodes = data.maps.treeNodesByPantheon.get(char.pantheonId) || [];
    for (const node of nodes) {
      if (node.nodeType !== "passive") continue;
      const baseRank = Math.max(0, Math.round(Number(char.treeRanks[node.id]) || 0));
      if (baseRank <= 0) continue;
      const effectiveRank = baseRank + Math.max(0, stats.skillLevelsByPantheon[node.pantheon] || 0);
      for (const [key, val] of Object.entries(node.passiveBonuses || {})) {
        if (key === "pantheonDamageBonus") {
          for (const [pId, bonus] of Object.entries(val)) {
            stats.pantheonDamageBonus[pId] = (stats.pantheonDamageBonus[pId] || 0) + bonus * effectiveRank;
          }
        } else {
          addStat(key, val * effectiveRank);
        }
      }
      if (node.boostBranchId && node.branchDmgPctPerRank) {
        stats.branchDamageBonus[node.boostBranchId] =
          (stats.branchDamageBonus[node.boostBranchId] || 0) + node.branchDmgPctPerRank * effectiveRank;
      }
    }
  }

  // 機械傭兵光環與符文之語靈氣共享（傭兵陣亡立即撤除，受曦光聖詠共鳴放大）
  const mercAura = collectMercAuraBonuses(char, run, data);
  stats.mercAura = mercAura;
  if (mercAura.active) {
    const shareMult =
      1 +
      (stats.specialEffects.mercAuraShareBonus || 0) +
      getTreePassiveSum(char, data, "mercAuraBoostPct", stats);
    for (const [k, v] of Object.entries(mercAura.bonuses || {})) {
      if (k === "allSkillLevel") {
        const rounded = Math.round(v);
        stats.allSkillLevel += rounded;
        for (const p of data.pantheons.pantheons) {
          stats.skillLevelsByPantheon[p.id] = (stats.skillLevelsByPantheon[p.id] || 0) + rounded;
        }
      } else {
        addStat(k, v * shareMult);
      }
    }
    for (const [pId, bonus] of Object.entries(mercAura.pantheonDamageBonus || {})) {
      stats.pantheonDamageBonus[pId] = (stats.pantheonDamageBonus[pId] || 0) + bonus * shareMult;
    }
    stats.extraOrbitCount += mercAura.special?.extraOrbitCount || 0;
    stats.orbitSpeedBonus += (mercAura.special?.orbitSpeedBonus || 0) * shareMult;
    stats.burstEchoChance += (mercAura.special?.burstEchoChance || 0) * shareMult;
  }

  // 主動領域光環（霜鐵戰旗護甲/回血、太極圖減傷）與技能增益 run.skillBuffs
  if (run?.player && run.domains?.length > 0) {
    const px = run.player.x;
    const py = run.player.y;
    for (const dm of run.domains) {
      if (Math.hypot(px - dm.x, py - dm.y) <= dm.radius) {
        if (dm.allyArmor > 0) stats.armor += dm.allyArmor;
        if (dm.allyRegen > 0) stats.hpRegen += dm.allyRegen;
        if (dm.allyDamageRed > 0) stats.damageReductionPct += dm.allyDamageRed;
      }
    }
  }
  if (run?.skillBuffs?.length > 0) {
    for (const bf of run.skillBuffs) {
      if (!bf || bf.timer <= 0) continue;
      if (bf.armorBonus) stats.armor += bf.armorBonus;
      if (bf.critChanceBonus) stats.critChance += bf.critChanceBonus;
      if (bf.critDamageBonus) stats.critDamage += bf.critDamageBonus;
      if (bf.moveSpeedBonus) stats.moveSpeed += bf.moveSpeedBonus;
      if (bf.attackSpeedBonus) stats.attackSpeedPct += bf.attackSpeedBonus;
      if (bf.damageBonus) stats.damagePct += bf.damageBonus;
      if (bf.allyDamageRed) stats.damageReductionPct += bf.allyDamageRed;
      if (bf.luckyMfBonus) stats.magicFind += bf.luckyMfBonus;
      if (bf.ascendMerc && !run.merc?.alive) {
        stats.damagePct += 0.25;
        stats.attackSpeedPct += 0.20;
      }
    }
  }

  // 八大神系核心機制與八族血脈微天賦補正（帶入 specialEffects 連動）
  const coreMods = getCoreStatModifiers(run, char, data, stats);
  for (const [k, v] of Object.entries(coreMods)) {
    if (k === "statusImmune") {
      if (v) stats.statusImmune = true;
    } else if (k in stats && typeof stats[k] === "number") {
      stats[k] += Number(v) || 0;
    }
  }

  // 寒冰減速與詛咒破甲異常狀態（三摩地與蒼穹永恆神甲免疫）
  if (!stats.statusImmune) {
    const resistMult = Math.max(0.15, 1 - Math.min(0.85, Math.max(-0.36, stats.statusResist || 0)));
    const slowDecay = 1 - Math.min(0.8, stats.specialEffects.slowResistancePct || 0);
    if (run?.player?.slowTimer > 0 && run.player.slowPct > 0) {
      stats.moveSpeed *= Math.max(0.35, 1 - run.player.slowPct * resistMult * slowDecay);
    }
    if (run?.player?.curseTimer > 0) {
      stats.armor *= 1 - 0.25 * resistMult;
    }
  }
  if (run?.player?.celestialHasteTimer > 0) {
    stats.moveSpeed *= 1.32;
  }

  // 四維素質衍生收益（依玩家拍板：防禦、暴擊、冷卻不歸素質管，純由裝備/技能/護符加成）
  stats.str = Math.max(0, Math.round(stats.str));
  stats.dex = Math.max(0, Math.round(stats.dex));
  stats.vit = Math.max(0, Math.round(stats.vit));
  stats.fth = Math.max(0, Math.round(stats.fth));
  const bonusStr = Math.max(0, stats.str - BASE_ATTRIBUTES.str);
  const bonusDex = Math.max(0, stats.dex - BASE_ATTRIBUTES.dex);
  const bonusVit = Math.max(0, stats.vit - BASE_ATTRIBUTES.vit);
  const bonusFth = Math.max(0, stats.fth - BASE_ATTRIBUTES.fth);
  stats.weaponDamagePct += bonusStr * 0.009;
  stats.attackSpeedPct += bonusDex * 0.0035;
  stats.dodgeChance = Math.min(0.28, Math.max(0, (stats.dodgeChance || 0) + bonusDex * 0.0012));
  stats.maxHp += bonusVit * 6.5;
  stats.hpRegen += bonusVit * 0.08;
  stats.skillDamagePct += bonusFth * 0.008;
  stats.coreChargeGainPct += bonusFth * 0.005;

  // 實體武器狀態（若未穿戴或未達需求停效則退回「拳勁導體」）
  const activeWep = activeEquipped.weapon || null;
  const isBarehand = !activeWep;
  const wMinBase = isBarehand ? 5 : Math.max(1, Number(activeWep.minDmg) || 10);
  const wMaxBase = isBarehand ? 9 : Math.max(wMinBase + 1, Number(activeWep.maxDmg) || 16);
  const wAtkSpd = isBarehand ? 1.15 : Math.max(0.5, Number(activeWep.attackSpeed) || 1.25);
  const wReach = isBarehand ? 92 : Math.max(64, Math.round(Number(activeWep.reach) || 108));
  const wArc = isBarehand ? 100 : Math.max(16, Math.round(Number(activeWep.cleaveArc) || 120));
  const wClass = isBarehand ? "barehand" : String(activeWep.weaponClass || "blade");
  const wBehavior = isBarehand ? "cleave" : String(activeWep.hitBehavior || "cleave");
  const wepDmgScale = 1 + (stats.weaponDamagePct || 0) + (stats.damagePct || 0);
  const effMin = Math.max(1, Math.round(wMinBase * wepDmgScale));
  const effMax = Math.max(effMin + 1, Math.round(wMaxBase * wepDmgScale));
  const effAspd = Math.max(0.45, Math.min(4.2, wAtkSpd * (1 + Math.max(0, stats.attackSpeedPct || 0))));
  stats.weapon = {
    isBarehand,
    itemId: activeWep?.id || null,
    name: isBarehand ? "拳勁導體" : activeWep.name,
    weaponClass: wClass,
    hitBehavior: wBehavior,
    minDmg: wMinBase,
    maxDmg: wMaxBase,
    avgDmg: (wMinBase + wMaxBase) * 0.5,
    effectiveMinDmg: effMin,
    effectiveMaxDmg: effMax,
    attackSpeed: wAtkSpd,
    effectiveAttackSpeed: Number(effAspd.toFixed(2)),
    attackInterval: Math.max(0.24, 1 / effAspd),
    reach: wReach,
    cleaveArc: wArc,
  };

  stats.maxHp = Math.max(1, Math.round(stats.maxHp));
  stats.armor = Math.max(0, Math.round(stats.armor));
  stats.moveSpeed = Math.max(80, stats.moveSpeed);
  stats.cooldownReduction = Math.min(rules.maxCooldownReduction, Math.max(0, stats.cooldownReduction));
  stats.critChance = Math.min(rules.maxCritChance, Math.max(0, stats.critChance));
  stats.burstEchoChance = Math.min(1, Math.max(0, stats.burstEchoChance));
  stats.lifeLeechPct = Math.min(0.25, Math.max(0, stats.lifeLeechPct));
  stats.statusResist = Math.min(0.85, Math.max(-0.36, stats.statusResist));
  stats.damageReductionPct = Math.min(0.75, Math.max(0, stats.damageReductionPct));
  stats.bossDamagePct = Math.max(0, stats.bossDamagePct);
  stats.armorPenaltyResist = Math.min(0.5, Math.max(0, stats.armorPenaltyResist));
  stats.mercDamageReductionPct = Math.min(0.75, Math.max(0, stats.mercDamageReductionPct));
  return stats;
}

export function getEffectiveSkillParams(skillDef, rawLevel, heroStats, data, treeRanks = null) {
  const rules = data.vessels.combatRules;
  const pantheonBonusLvl = heroStats.skillLevelsByPantheon[skillDef.pantheon] || 0;
  const level = Math.max(1, Math.round(rawLevel) + pantheonBonusLvl);
  const delta = level - 1;
  const b = skillDef.base || {};
  const p = skillDef.perLevel || {};

  let synergyBonus = 0;
  if (treeRanks && skillDef.synergyFrom?.nodeId) {
    const srcRank = Math.max(0, Math.round(Number(treeRanks[skillDef.synergyFrom.nodeId]) || 0));
    synergyBonus = srcRank * (skillDef.synergyFrom.dmgPctPerRank || 0);
  }
  const branchBonus = heroStats.branchDamageBonus?.[skillDef.branchId] || 0;
  const dmgMult =
    1 +
    heroStats.damagePct +
    (heroStats.skillDamagePct || 0) +
    (heroStats.pantheonDamageBonus[skillDef.pantheon] || 0) +
    synergyBonus +
    branchBonus;

  const WEAPON_COEFF_BY_PATTERN = {
    orbit: 0.22,
    channel: 0.18,
    domain: 0.25,
    tether: 0.24,
    minion: 0.28,
    projectile: 0.38,
    burst: 0.55,
    dash_strike: 0.60,
    buff: (b.damage || 0) > 0 ? 0.35 : 0,
  };
  const wepRawAvg = heroStats.weapon?.isBarehand ? 0 : (Number(heroStats.weapon?.avgDmg) || 0);
  const wepBaseDmg = wepRawAvg * (1 + (heroStats.weaponDamagePct || 0)) * (WEAPON_COEFF_BY_PATTERN[skillDef.pattern] || 0);

  const areaMult = 1 + heroStats.areaPct;
  const cdrMult = 1 - heroStats.cooldownReduction;
  const aspdMult = 1 + Math.max(0, heroStats.attackSpeedPct);
  const critChance = Math.min(rules.maxCritChance, heroStats.critChance + (b.critBonus || 0) + (p.critBonus || 0) * delta);
  const se = heroStats.specialEffects || {};

  if (skillDef.pattern === "orbit") {
    const baseLayerRadius = rules.orbitLayerRadii[skillDef.orbitLayer] || rules.orbitLayerRadii.mid;
    const extraEast = skillDef.pantheon === "eastern" ? (se.easternOrbitCountBonus || 0) : 0;
    const extraWheel = skillDef.id === "angelic_c1" ? (se.crossWheelExtraCount || 0) : 0;
    const extraTotal = heroStats.extraOrbitCount + extraEast + extraWheel;
    const rawCount = (b.count || 1) + (p.countEvery ? Math.floor(delta / p.countEvery) : 0) + extraTotal;
    const count = Math.min((p.maxCount || rawCount) + extraTotal, rawCount);
    const speedBonus = heroStats.orbitSpeedBonus + (skillDef.id === "eastern_a3" ? (se.wanjianSpeedPct || 0) : 0);
    const angularSpeed = (b.angularSpeed + (p.angularSpeed || 0) * delta) * (1 + speedBonus);
    const mirrorRadMult = skillDef.id === "eastern_b3" ? (1 + (se.baguaMirrorRadiusPct || 0)) : 1;
    return {
      ...b,
      effectiveLevel: level,
      synergyBonus,
      branchBonus,
      damage: (b.damage + (p.damage || 0) * delta + wepBaseDmg) * dmgMult,
      count,
      orbitRadius: baseLayerRadius * (b.radiusScale || 1) * areaMult * mirrorRadMult,
      angularSpeed,
      hitRadius: (b.hitRadius + (p.hitRadius || 0) * delta) * (1 + heroStats.areaPct * 0.4),
      knockback: (b.knockback || 0) + (p.knockback || 0) * delta,
      hitCooldown: Math.max(rules.minSkillCooldown, b.hitCooldown / aspdMult),
      burnDamagePerTick: (b.burnDamagePerTick || 0) > 0 ? (b.burnDamagePerTick + (p.burnDamagePerTick || 0) * delta) * dmgMult : 0,
      burnDuration: b.burnDuration || 0,
      critChance,
    };
  }

  if (skillDef.pattern === "burst") {
    const jiutianCdMult = skillDef.id === "eastern_b9" ? Math.max(0.5, 1 - (se.jiutianCdReduction || 0)) : 1;
    const baseCd = Math.max(rules.minSkillCooldown, (b.cooldown + (p.cooldown || 0) * delta) * cdrMult * jiutianCdMult);
    const countKey = b.bolts !== undefined ? "bolts" : "petals";
    const countVal = (b[countKey] || 0) + (p[countKey] || 0) * delta;
    const extraArms = skillDef.id === "indian_b3" ? (se.fourArmsExtraCount || 0) : 0;
    const executeBonus = skillDef.id === "greek_c8" ? (se.executeLineBonus || 0) : 0;
    return {
      ...b,
      effectiveLevel: level,
      synergyBonus,
      branchBonus,
      damage: (b.damage + (p.damage || 0) * delta + wepBaseDmg) * dmgMult,
      cooldown: baseCd,
      radius: (b.radius + (p.radius || 0) * delta) * areaMult,
      bolts: (b.bolts !== undefined ? Math.min(p.maxBolts || countVal, countVal) : 0) + extraArms,
      boltRadius: (b.boltRadius || 48) * areaMult,
      petals: b.petals !== undefined ? countVal : 0,
      executePct: (b.executePct || 0) + executeBonus,
      burnDamagePerTick: (b.burnDamagePerTick || 0) > 0 ? (b.burnDamagePerTick + (p.burnDamagePerTick || 0) * delta) * dmgMult : 0,
      burnDuration: b.burnDuration || 0,
      knockback: (b.knockback || 0) + (p.knockback || 0) * delta,
      critChance,
    };
  }

  if (skillDef.pattern === "channel") {
    const finalCrit = skillDef.id === "indian_c7" && se.thirdEyeGuaranteedCrit ? 1 : critChance;
    return {
      ...b,
      effectiveLevel: level,
      synergyBonus,
      branchBonus,
      damagePerTick: (b.damagePerTick + (p.damagePerTick || 0) * delta + wepBaseDmg) * dmgMult,
      tickInterval: Math.max(0.08, b.tickInterval / aspdMult),
      range: (b.range + (p.range || 0) * delta) * areaMult,
      width: (b.width + (p.width || 0) * delta) * (1 + heroStats.areaPct * 0.35),
      duration: b.duration + (p.duration || 0) * delta,
      cooldown: Math.max(rules.minSkillCooldown, (b.cooldown + (p.cooldown || 0) * delta) * cdrMult),
      knockback: b.knockback || 0,
      critChance: finalCrit,
    };
  }

  if (skillDef.pattern === "projectile") {
    const rawCount = (b.count || 1) + (p.countEvery ? Math.floor(delta / p.countEvery) : 0) + (skillDef.id === "norse_c9" ? (se.spearRainExtraCount || 0) : 0);
    const count = p.maxCount ? Math.min(p.maxCount + (skillDef.id === "norse_c9" ? (se.spearRainExtraCount || 0) : 0), rawCount) : rawCount;
    let extraHammerBounces = 0;
    if (skillDef.id === "norse_a1" && (treeRanks?.norse_a7 || 0) > 0) {
      const a7Def = data.maps.skills.get("norse_a7");
      const every = a7Def?.passiveTriggers?.extraHammerBounceEvery || 0;
      if (every > 0) {
        extraHammerBounces = Math.floor((Math.max(0, Math.round(Number(treeRanks.norse_a7) || 0)) + pantheonBonusLvl) / every);
      }
    }
    const bounces = (b.bounces || 0) + (p.bouncesEvery ? Math.floor(delta / p.bouncesEvery) : 0) + (skillDef.id === "norse_a1" ? (se.hammerExtraBounces || 0) + extraHammerBounces : 0);
    const pierce = (b.pierce || 0) + (p.pierceEvery ? Math.floor(delta / p.pierceEvery) : 0) + (skillDef.id === "greek_a1" ? (se.arrowExtraPierce || 0) : 0);
    const splitBonus =
      (skillDef.id === "eastern_a2" ? (se.swordExtraSplit || 0) : 0) +
      (skillDef.id === "goetia_c2" ? (se.mercuryExtraSplit || 0) : 0);
    const sunMult = skillDef.id === "egyptian_b3" ? (1 + (se.sunBallBoostPct || 0)) : 1;
    return {
      ...b,
      effectiveLevel: level,
      synergyBonus,
      branchBonus,
      damage: ((b.damage || 24) + (p.damage || 0) * delta + wepBaseDmg) * dmgMult,
      cooldown: Math.max(0.28, ((b.cooldown || 1.2) + (p.cooldown || 0) * delta) * cdrMult / Math.max(1, Math.min(1.6, aspdMult))),
      count,
      speed: (b.speed || 500) * sunMult,
      radius: (b.radius || 12) * (1 + heroStats.areaPct * 0.25) * sunMult,
      life: b.life || 2.2,
      pierce,
      bounces,
      splitCount: (b.splitCount || 0) + splitBonus,
      knockback: (b.knockback || 35) + (p.knockback || 0) * delta,
      burnDamagePerTick: (b.burnDamagePerTick || 0) > 0 ? (b.burnDamagePerTick + (p.burnDamagePerTick || 0) * delta) * dmgMult : 0,
      burnDuration: b.burnDuration || 0,
      critChance,
    };
  }

  if (skillDef.pattern === "domain") {
    let cdMult = cdrMult;
    if (skillDef.id === "eastern_c8" && se.shanheCdReduction) cdMult *= Math.max(0.5, 1 - se.shanheCdReduction);
    if ((skillDef.id === "goetia_a1" || skillDef.id === "goetia_a9") && se.stargateCdReduction) cdMult *= Math.max(0.5, 1 - se.stargateCdReduction);
    if (skillDef.id === "goetia_a4" && se.hourglassCdReduction) cdMult *= Math.max(0.5, 1 - se.hourglassCdReduction);
    let radMult = areaMult;
    if (skillDef.id === "norse_b4" && se.frostBannerRadiusPct) radMult *= 1 + se.frostBannerRadiusPct;
    if (skillDef.id === "japanese_c2" && se.higanbanaRadiusPct) radMult *= 1 + se.higanbanaRadiusPct;
    if (skillDef.id === "indian_b5" && se.mandalaExpandPct) radMult *= 1 + se.mandalaExpandPct;
    if ((skillDef.id === "goetia_a1" || skillDef.id === "goetia_a9") && se.stargateRadiusPct) radMult *= 1 + se.stargateRadiusPct;
    let maxCount = b.maxCount || 2;
    if (skillDef.id === "greek_b1" && se.pylonMaxBonus) maxCount += se.pylonMaxBonus;
    if (skillDef.id === "egyptian_b4" && se.obeliskMaxBonus) maxCount += se.obeliskMaxBonus;
    if ((skillDef.id === "angelic_a1" || skillDef.id === "angelic_a2" || b.edictType) && se.extraEdictSlots) {
      maxCount += se.extraEdictSlots;
    }
    if (b.edictType && (treeRanks?.angelic_a7 || 0) > 0) {
      const a7Def = data.maps.skills.get("angelic_a7");
      if (a7Def?.passiveTriggers?.dualEdictUnlock) maxCount += 1;
    }
    let bonusDomDur = 0;
    if (skillDef.pantheon === "egyptian" && (treeRanks?.egyptian_b6 || 0) > 0) {
      const b6Def = data.maps.skills.get("egyptian_b6");
      const perR = b6Def?.passiveTriggers?.domainDurationBonus || 0;
      if (perR > 0) {
        bonusDomDur = Math.min(12, perR * (Math.max(0, Math.round(Number(treeRanks.egyptian_b6) || 0)) + pantheonBonusLvl));
      }
    }
    return {
      ...b,
      effectiveLevel: level,
      synergyBonus,
      branchBonus,
      damage: ((b.damage || 24) + (p.damage || 0) * delta + wepBaseDmg) * dmgMult,
      cooldown: Math.max(0.8, ((b.cooldown || 4.0) + (p.cooldown || 0) * delta) * cdMult),
      radius: ((b.radius || 140) + (p.radius || 0) * delta) * radMult,
      duration: (b.duration || 5.0) + (p.duration || 0) * delta + bonusDomDur,
      tickInterval: Math.max(0.2, (b.tickInterval || 0.55) / Math.max(1, Math.min(1.5, aspdMult))),
      maxCount,
      burnDamagePerTick: (b.burnDamagePerTick || 0) > 0 ? (b.burnDamagePerTick + (p.burnDamagePerTick || 0) * delta) * dmgMult : 0,
      burnDuration: b.burnDuration || 0,
      critChance,
    };
  }

  if (skillDef.pattern === "minion") {
    const capBonus = skillDef.pantheon === "egyptian" ? (se.egyptianMinionCapBonus || 0) : 0;
    const rawCount = (b.count || 1) + (p.countEvery ? Math.floor(delta / p.countEvery) : 0) + capBonus;
    const count = p.maxCount ? Math.min(p.maxCount + capBonus, rawCount) : rawCount;
    const minionDmgMult = dmgMult * (1 + (heroStats.minionDmgPct || 0));
    const minionHpMult = (1 + (heroStats.minionHpPct || 0)) * (b.tanky ? 1.35 : 1);
    let ankhCdDiv = 1;
    if (skillDef.pantheon === "egyptian" && (treeRanks?.egyptian_a8 || 0) > 0) {
      const a8Def = data.maps.skills.get("egyptian_a8");
      const boost = a8Def?.passiveTriggers?.ankhRespawnBoost || 0;
      if (boost > 0) {
        ankhCdDiv = 1 + Math.min(1.5, boost * (Math.max(0, Math.round(Number(treeRanks.egyptian_a8) || 0)) + pantheonBonusLvl));
      }
    }
    return {
      ...b,
      effectiveLevel: level,
      synergyBonus,
      branchBonus,
      count,
      damage: ((b.damage || 18) + (p.damage || 0) * delta + wepBaseDmg) * minionDmgMult,
      hp: Math.round(((b.hp || 120) + (p.hp || 0) * delta) * minionHpMult),
      cooldown: Math.max(2.0, ((b.cooldown || 7.0) + (p.cooldown || 0) * delta) * cdrMult / ankhCdDiv),
      duration: b.duration || 999,
      speed: b.speed || 170,
      radius: b.radius || 15,
      attackCooldown: Math.max(0.32, (b.attackCooldown || 0.72) / Math.max(1, Math.min(1.5, aspdMult))),
      attackRange: b.attackRange || (b.attackType === "ranged" ? 260 : 52),
      critChance,
    };
  }

  if (skillDef.pattern === "dash_strike") {
    const inkW = skillDef.id === "japanese_b1" ? (1 + (se.inkWidthPct || 0)) : 1;
    const inkDelay =
      skillDef.id === "japanese_b1" && b.inkDelayBurst > 0
        ? b.inkDelayBurst * Math.max(0.35, 1 - (se.inkDelayReduction || 0))
        : b.inkDelayBurst || 0;
    return {
      ...b,
      effectiveLevel: level,
      synergyBonus,
      branchBonus,
      damage: ((b.damage || 40) + (p.damage || 0) * delta + wepBaseDmg) * dmgMult,
      cooldown: Math.max(0.6, ((b.cooldown || 2.8) + (p.cooldown || 0) * delta) * cdrMult),
      width: ((b.width || 48) + (p.width || 0) * delta) * (1 + heroStats.areaPct * 0.25) * inkW,
      length: ((b.length || 340) + (p.length || 0) * delta) * (1 + heroStats.areaPct * 0.2),
      lanes: b.lanes || 1,
      inkDelayBurst: inkDelay,
      knockback: b.knockback || 120,
      critChance,
    };
  }

  if (skillDef.pattern === "tether") {
    let extraTetherLinks = 0;
    let shareBonusTree = 0;
    if (!b.symbiotic && treeRanks) {
      if ((treeRanks.greek_c4 || 0) > 0) {
        const c4Def = data.maps.skills.get("greek_c4");
        const every = c4Def?.passiveTriggers?.extraTetherEvery || 0;
        if (every > 0) {
          extraTetherLinks = Math.floor((Math.max(0, Math.round(Number(treeRanks.greek_c4) || 0)) + pantheonBonusLvl) / every);
        }
      }
      if ((treeRanks.greek_c7 || 0) > 0) {
        const c7Def = data.maps.skills.get("greek_c7");
        const perR = c7Def?.passiveTriggers?.fateShareBonus || 0;
        if (perR > 0) {
          shareBonusTree = perR * (Math.max(0, Math.round(Number(treeRanks.greek_c7) || 0)) + pantheonBonusLvl);
        }
      }
    }
    const linkBonus = !b.symbiotic ? (se.tetherMaxBonus || 0) + extraTetherLinks : 0;
    const rawLinks = (b.maxLinks || 2) + (p.maxLinksEvery ? Math.floor(delta / p.maxLinksEvery) : 0) + linkBonus;
    const symDmg = b.symbiotic ? (1 + (se.symbioticDmgBonus || 0)) : 1;
    const symWidth = b.symbiotic ? (1 + (se.symbioticWidthPct || 0)) : 1;
    const shareBase = Math.min(0.75, (b.sharePct || 0.45) + (p.sharePct || 0) * delta + shareBonusTree);
    const sharePct = !b.symbiotic && se.tetherShareFloor ? Math.max(shareBase, se.tetherShareFloor) : shareBase;
    return {
      ...b,
      effectiveLevel: level,
      synergyBonus,
      branchBonus,
      damage: ((b.damage || 24) + (p.damage || 0) * delta + wepBaseDmg) * dmgMult * symDmg,
      cooldown: Math.max(0.6, ((b.cooldown || 2.4) + (p.cooldown || 0) * delta) * cdrMult),
      maxLinks: Math.min(12, rawLinks),
      range: ((b.range || 260) + (p.range || 0) * delta) * (1 + heroStats.areaPct * 0.2),
      width: 18 * symWidth,
      sharePct: Math.min(0.9, sharePct),
      duration: b.duration || 6.0,
      tickInterval: Math.max(0.18, b.tickInterval || 0.35),
      critChance,
    };
  }

  if (skillDef.pattern === "buff") {
    return {
      ...b,
      effectiveLevel: level,
      synergyBonus,
      branchBonus,
      cooldown: Math.max(1.5, ((b.cooldown || 8.0) + (p.cooldown || 0) * delta) * cdrMult),
      duration: (b.duration || 6.0) + (p.duration || 0) * delta,
      damage: (b.damage || 0) > 0 ? ((b.damage || 0) + (p.damage || 0) * delta + wepBaseDmg) * dmgMult : 0,
      radius: ((b.radius || 180) + (p.radius || 0) * delta) * areaMult,
      shieldGainPct: (b.shieldGainPct || 0) + (p.shieldGainPct || 0) * delta,
      critChance,
    };
  }

  return { ...b, effectiveLevel: level, synergyBonus, branchBonus, critChance };
}

export function computeEffectiveDefenseSummary(persistent, run, data) {
  const char = getActiveCharacter(persistent);
  const stats = run?.heroStats || computeHeroStats(persistent, run, data);
  const rules = data?.vessels?.combatRules || { maxArmorReduction: 0.75, armorConstant: 120 };
  const isFear = run ? run.mode === "fear" : false;
  const diffCfg = isFear
    ? data?.realms?.fearRealm || {}
    : getDifficultyDef(run?.difficultyId || char?.selectedDifficultyId || "mortal", data);
  const diffLabel = isFear
    ? `恐懼領域 T${run.fearTier || 1}`
    : diffCfg?.name || "凡塵";

  const armor = Math.max(0, Number(stats.armor) || 0);
  const rawArmorMit = Math.min(rules.maxArmorReduction ?? 0.75, armor / (armor + (rules.armorConstant || 120)));
  const rawPenalty = Math.max(0, Number(run?.armorReductionPenalty ?? diffCfg?.armorReductionPenalty ?? 0));
  const armorPenaltyResist = Math.max(0, Number(stats.armorPenaltyResist) || 0);
  const effPenalty = Math.max(0, rawPenalty - armorPenaltyResist);
  const effectiveArmorMit = Math.max(0, rawArmorMit - effPenalty);

  const rawLeechPct = Math.max(0, Number(stats.lifeLeechPct) || 0);
  const leechEfficiency = Math.max(0, Math.min(1, Number(run?.leechEfficiency ?? diffCfg?.leechEfficiency ?? 1)));
  const effectiveLeechPct = rawLeechPct * leechEfficiency;

  return {
    diffLabel,
    maxHp: Math.round(stats.maxHp || 1),
    armor: Math.round(armor),
    rawArmorMit,
    rawArmorPenalty: rawPenalty,
    armorPenaltyResist,
    effectiveArmorPenalty: effPenalty,
    effectiveArmorMit,
    damageReductionPct: Math.min(0.75, Math.max(0, Number(stats.damageReductionPct) || 0)),
    playerDamageTakenPct: Math.max(0, Number(stats.playerDamageTakenPct) || 0),
    rawLeechPct,
    leechEfficiency,
    effectiveLeechPct,
    lifeOnKill: Math.round(stats.lifeOnKill || 0),
    hpRegen: Number((stats.hpRegen || 0).toFixed(1)),
    moveSpeed: Math.round(stats.moveSpeed || 0),
    statusResist: Math.min(0.85, Math.max(-0.36, Number(stats.statusResist) || 0)),
    statusImmune: Boolean(stats.statusImmune),
    dodgeChance: Math.min(0.28, Math.max(0, Number(stats.dodgeChance) || 0)),
    sunderByElement: stats.sunderByElement || {},
  };
}

export function estimateHeroDpsSummary(persistent, run, data) {
  const char = getActiveCharacter(persistent);
  const stats = run?.heroStats || computeHeroStats(persistent, run, data);
  const critMultBase = Math.max(1, Number(stats.critDamage) || 1.6);
  const skillEntries = run?.skills?.length
    ? run.skills.map((s) => ({ id: s.id, level: s.level || 1 }))
    : getEquippedActiveSkillIds(char, data).map((id) => ({ id, level: char?.treeRanks?.[id] || 1 }));

  const skills = [];
  let totalEstimatedDps = 0;

  for (const entry of skillEntries) {
    const def = data?.maps?.skills?.get(entry.id);
    if (!def) continue;
    const p = getEffectiveSkillParams(def, entry.level || 1, stats, data, char?.treeRanks || null);
    const critChance = Math.max(0, Math.min(1, Number(p.critChance) || 0));
    const expCrit = 1 + critChance * (critMultBase - 1);
    const echoMult = 1 + Math.max(0, Math.min(1, Number(stats.burstEchoChance) || 0)) * 0.6;
    let estDps = 0;

    if (def.pattern === "orbit") {
      const cnt = Math.max(1, Number(p.count) || 1);
      const hitCd = Math.max(0.15, Number(p.hitCooldown) || 0.45);
      estDps = ((Number(p.damage) || 0) * expCrit * cnt) / Math.max(0.35, hitCd * 1.6);
    } else if (def.pattern === "burst") {
      const cd = Math.max(0.25, Number(p.cooldown) || 2.0);
      const hits = Math.max(1, Number(p.bolts) || Number(p.petals) || 1);
      estDps = ((Number(p.damage) || 0) * expCrit * Math.min(6, hits * 0.5 + 0.5) * echoMult) / cd;
    } else if (def.pattern === "channel") {
      const dur = Math.max(0.2, Number(p.duration) || 1.2);
      const cd = Math.max(0.2, Number(p.cooldown) || 2.0);
      const tick = Math.max(0.08, Number(p.tickInterval) || 0.2);
      const dmgPerCycle = (Number(p.damagePerTick) || Number(p.damage) || 0) * (dur / tick) * expCrit;
      estDps = dmgPerCycle / (dur + cd);
    } else if (def.pattern === "projectile") {
      const cd = Math.max(0.15, Number(p.cooldown) || 1.0);
      const cnt = Math.max(1, Number(p.count) || 1);
      estDps = ((Number(p.damage) || 0) * expCrit * Math.min(6, 0.75 + cnt * 0.35)) / cd;
    } else if (def.pattern === "domain") {
      const dur = Math.max(0.5, Number(p.duration) || 3.0);
      const cd = Math.max(dur * 0.5, Number(p.cooldown) || 4.0);
      const tick = Math.max(0.1, Number(p.tickInterval) || 0.45);
      const total = ((Number(p.damage) || 0) * (dur / tick) + (Number(p.finalBoomDmg) || 0)) * expCrit;
      estDps = total / cd;
    } else if (def.pattern === "minion") {
      const cnt = Math.max(1, Number(p.count) || 1);
      const atkCd = Math.max(0.25, Number(p.attackCooldown) || 1.0);
      estDps = ((Number(p.damage) || 0) * expCrit * cnt) / atkCd;
    } else if (def.pattern === "dash_strike") {
      const cd = Math.max(0.4, Number(p.cooldown) || 3.0);
      estDps = ((Number(p.damage) || 0) * expCrit * 1.5) / cd;
    } else if (def.pattern === "tether") {
      const tick = Math.max(0.15, Number(p.tickInterval) || 0.35);
      const links = Math.max(1, Number(p.maxLinks) || 2);
      estDps = ((Number(p.damage) || 0) * expCrit * Math.min(4, links * 0.65)) / tick;
    } else if (def.pattern === "buff") {
      const cd = Math.max(1.5, Number(p.cooldown) || 8.0);
      estDps = ((Number(p.damage) || 0) * expCrit) / cd;
    }

    const safeDps = Number.isFinite(estDps) ? Math.max(0, Math.round(estDps)) : 0;
    totalEstimatedDps += safeDps;
    skills.push({
      id: def.id,
      name: def.name,
      pattern: def.pattern,
      effectiveLevel: Math.max(1, Math.round(Number(p.effectiveLevel) || entry.level || 1)),
      estDps: safeDps,
      color: def.color || "#facc15",
    });
  }

  const wep = stats.weapon || null;
  const expWepCrit = 1 + Math.max(0, Math.min(1, Number(stats.critChance) || 0)) * (critMultBase - 1);
  const weaponDps = wep
    ? Math.max(0, Math.round(((Number(wep.effectiveMinDmg || 5) + Number(wep.effectiveMaxDmg || 9)) * 0.5) * expWepCrit * (Number(wep.effectiveAttackSpeed) || 1.15)))
    : 0;

  skills.sort((a, b) => b.estDps - a.estDps);
  return {
    weaponDps,
    totalEstimatedDps: Math.max(0, Math.round(totalEstimatedDps + weaponDps)),
    skills,
  };
}

export function getDifficultyDef(diffId, data) {
  return data.maps.difficulties?.get(diffId) || data.maps.difficultyOrder?.[0] || {
    id: "mortal", name: "凡塵", shortName: "凡", color: "#94a3b8",
    hpMult: 1, dmgMult: 1, speedMult: 1, ilvlOffset: 0,
    armorReductionPenalty: 0, leechEfficiency: 1, eliteAffixCount: 1, eliteChanceMult: 1, mfBonus: 0, xpMult: 1, goldMult: 1,
  };
}

export function getCharDifficultyProgress(char, diffId, data) {
  const firstId = data.maps.stageOrder[0]?.id || null;
  if (!char) return { unlockedStageIds: firstId ? [firstId] : [], clearedStageIds: [] };
  if (!char.difficultyProgress || typeof char.difficultyProgress !== "object") {
    char.difficultyProgress = {};
  }
  const key = data.maps.difficulties?.has(diffId) ? diffId : "mortal";
  if (!char.difficultyProgress[key]) {
    char.difficultyProgress[key] = {
      unlockedStageIds: firstId ? [firstId] : [],
      clearedStageIds: [],
    };
  }
  const prog = char.difficultyProgress[key];
  if (!Array.isArray(prog.unlockedStageIds)) prog.unlockedStageIds = firstId ? [firstId] : [];
  if (firstId && !prog.unlockedStageIds.includes(firstId)) prog.unlockedStageIds.unshift(firstId);
  if (!Array.isArray(prog.clearedStageIds)) prog.clearedStageIds = [];
  return prog;
}

export function syncLegacyStageArrays(char, data) {
  if (!char) return;
  const prog = getCharDifficultyProgress(char, char.selectedDifficultyId || "mortal", data);
  char.unlockedStageIds = [...prog.unlockedStageIds];
  char.clearedStageIds = [...prog.clearedStageIds];
}

export function buildEffectiveStageForDifficulty(stageId, diffId, data) {
  const baseStage = data.maps.stages.get(stageId) || data.maps.stageOrder[0];
  if (!baseStage) return null;
  const diff = getDifficultyDef(diffId, data);
  const realmOrder = ["midgard", "kunlun", "olympus", "duat", "empyrean", "yomi", "naraka", "abyss"];
  const actIdx = realmOrder.indexOf(String(baseStage.realmId || ""));
  const actNum = actIdx >= 0 ? actIdx + 1 : 1;
  const stageTier = baseStage.tier || 1;
  return {
    ...baseStage,
    mode: "campaign",
    difficultyId: diff.id,
    difficultyName: diff.name,
    actNum,
    miniBossTcId: baseStage.miniBossTcId || `tc_miniboss_t${stageTier}`,
    ilvl: Math.max(1, baseStage.ilvl + (diff.ilvlOffset || 0)),
    enemyScale: Number(((baseStage.enemyScale || 1) * (diff.hpMult || 1)).toFixed(3)),
    dmgScale: Number(((baseStage.enemyScale || 1) * (diff.dmgMult || 1)).toFixed(3)),
    speedScale: diff.speedMult || 1.0,
    maxActiveEnemies: diff.maxActiveEnemies || baseStage.maxActiveEnemies || 80,
    eliteChance: Math.min(0.45, diff.eliteChanceBase ?? ((baseStage.eliteChance || 0.05) * (diff.eliteChanceMult || 1))),
    eliteSquadChance: diff.eliteSquadChance ?? 0.06,
    immuneChance: diff.immuneChance ?? 0,
    eliteAffixCount: diff.eliteAffixCount || 1,
    armorReductionPenalty: diff.armorReductionPenalty || 0,
    leechEfficiency: diff.leechEfficiency ?? 1.0,
    mfBonus: diff.mfBonus || 0,
    xpMult: diff.xpMult || 1.0,
    goldMult: diff.goldMult || 1.0,
    fearTier: 0,
    fearAffixes: [],
  };
}

export function getMaxActiveSkillSlots(char, data) {
  const tiers = data?.vessels?.protagonist?.activeSkillSlotTiers;
  const fallback = data?.vessels?.protagonist?.maxSkillSlots ?? 6;
  if (!tiers) return fallback;
  if (char?.fearRealm?.unlocked || char?.unlockedDifficulties?.includes("judgment")) {
    return tiers.judgmentOrFearUnlocked ?? 10;
  }
  if (char?.unlockedDifficulties?.includes("eclipse")) {
    return tiers.eclipseUnlocked ?? 8;
  }
  return tiers.base ?? fallback;
}

export function createFearRunStage(tier, data, rng = Math.random, charLevel = 1) {
  const fr = data.realms.fearRealm;
  const safeTier = Math.max(1, Math.round(Number(tier) || 1));
  const realms = data.maps.activeRealms;
  const chosenRealm = realms[randomInt(0, realms.length - 1, rng)] || realms[0];
  const baseStage = chosenRealm.stages?.[chosenRealm.stages.length - 1] || data.maps.stageOrder[data.maps.stageOrder.length - 1];
  const finalBossPool = (data.maps.finalBossIds && data.maps.finalBossIds.length > 0)
    ? data.maps.finalBossIds
    : realms.map((r) => r.bossId || r.stages?.[0]?.bossId).filter((id) => id && data.maps.enemies.has(id));
  const chosenBossId = finalBossPool[randomInt(0, finalBossPool.length - 1, rng)] || baseStage.bossId;

  // 從全部 64 隻小首領池隨機不重複抽選 8 隻作為波次小王
  const mbPool = [...(data.maps.miniBossIds || [])];
  for (let i = mbPool.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = mbPool[i];
    mbPool[i] = mbPool[j];
    mbPool[j] = tmp;
  }
  const waveCounts = Array.isArray(fr.waveCounts) && fr.waveCounts.length > 0
    ? fr.waveCounts
    : [280, 290, 300, 300, 310, 310, 320, 330];
  const waves = waveCounts.map((mobCount, idx) => ({
    mobCount,
    miniBossId: mbPool.length > 0 ? mbPool[idx % mbPool.length] : null,
  }));

  const allAffixes = fr.affixes || [];
  const affixCount = safeTier >= 5 ? 2 : 1;
  const pool = [...allAffixes];
  const fearAffixes = [];
  for (let i = 0; i < affixCount && pool.length > 0; i++) {
    const idx = randomInt(0, pool.length - 1, rng);
    fearAffixes.push(pool.splice(idx, 1)[0]);
  }

  let hpAffixMult = 1;
  let dmgAffixMult = 1;
  let spdAffixMult = 1;
  let eliteShieldPct = 0;
  let mfAffixBonus = 0;
  let goldAffixMult = 1;
  for (const af of fearAffixes) {
    if (af.enemyHpMult) hpAffixMult *= af.enemyHpMult;
    if (af.enemyDmgMult) dmgAffixMult *= af.enemyDmgMult;
    if (af.enemySpeedMult) spdAffixMult *= af.enemySpeedMult;
    if (af.eliteShieldPct) eliteShieldPct += af.eliteShieldPct;
    if (af.mfBonus) mfAffixBonus += af.mfBonus;
    if (af.goldMult) goldAffixMult *= af.goldMult;
  }

  // 在神譴第 8 章基準上隨層數無上限遞增
  const jd = getDifficultyDef("judgment", data);
  const tExp = safeTier - 1;
  const enemyScale = Number(((jd.hpMult || 6.5) * 1.42 * Math.pow(fr.hpGrowthPerTier || 1.22, tExp) * hpAffixMult).toFixed(3));
  const dmgScale = Number(((jd.dmgMult || 2.95) * 1.42 * Math.pow(fr.dmgGrowthPerTier || 1.12, tExp) * dmgAffixMult).toFixed(3));
  const speedScale = Math.min(1.85, (1.16 + Math.min(fr.maxSpeedBonus || 0.35, tExp * (fr.speedBonusPerTier || 0.012))) * spdAffixMult);

  return {
    id: `fear_${safeTier}`,
    mode: "fear",
    name: `恐懼領域 T${safeTier}・${chosenRealm.name}`,
    realmId: chosenRealm.id,
    realmName: chosenRealm.name,
    pantheon: chosenRealm.pantheon,
    theme: chosenRealm.theme,
    compassDir: chosenRealm.compassDir || "N",
    compassLabel: chosenRealm.compassLabel || "正北",
    advanceVector: chosenRealm.advanceVector || { x: -0.7071, y: -0.7071 },
    arenaWidth: chosenRealm.arenaWidth || 2800,
    arenaHeight: chosenRealm.arenaHeight || 2800,
    zones: chosenRealm.zones || null,
    tier: 4,
    difficultyId: "fear",
    difficultyName: `恐懼 T${safeTier}`,
    fearTier: safeTier,
    fearAffixes,
    eliteShieldPct,
    durationSeconds: fr.durationSeconds || 90,
    waves,
    finalBossTier: "final",
    ilvl: Math.min(99, Math.max((fr.baseIlvl || 84) + safeTier * (fr.ilvlPerTier || 2), Math.max(1, Number(charLevel) || 1) + 2)),
    enemyScale,
    dmgScale,
    speedScale,
    spawnIntervalStart: 0.12,
    spawnIntervalEnd: 0.08,
    maxActiveEnemies: Math.min(110, fr.maxActiveEnemiesBase || 110),
    eliteChance: Math.min(0.45, (fr.eliteChanceBase || 0.22) + tExp * 0.008),
    eliteSquadChance: fr.eliteSquadChance ?? 0.4,
    immuneChance: fr.immuneChance ?? 0.9,
    eliteAffixCount: fr.eliteAffixCount || 3,
    eliteTcId: "tc_elite_t3",
    miniBossTcId: "tc_miniboss_t3",
    clearTcId: fr.clearTcId || "tc_fear_clear",
    bossTcId: fr.bossTcId || "tc_fear_boss",
    enemyPool: baseStage.enemyPool,
    bossId: chosenBossId,
    armorReductionPenalty: fr.armorReductionPenalty ?? 0.3,
    leechEfficiency: fr.leechEfficiency ?? 0.42,
    mfBonus: (fr.mfBonusBase || 1.0) + tExp * (fr.mfBonusPerTier || 0.08) + mfAffixBonus,
    xpMult: (fr.xpMultBase || 5.5) + tExp * (fr.xpMultPerTier || 0.25),
    goldMult: ((fr.goldMultBase || 4.5) + tExp * (fr.goldMultPerTier || 0.2)) * goldAffixMult,
  };
}

export function getFearMaxUnlockedTier(char) {
  const fr = char?.fearRealm;
  if (!fr) return 1;
  if (fr.unlockedTier !== undefined && fr.unlockedTier !== null && Number.isFinite(Number(fr.unlockedTier))) {
    return Math.max(1, Math.round(Number(fr.unlockedTier)));
  }
  return Math.max(1, Math.round(Number(fr.highestClearedTier) || 0) + 1);
}

export function recordFearDeathPenalty(char, run) {
  if (!char || !run || run.mode !== "fear" || !char.fearRealm) {
    return { dropped: false, attemptTier: 0, prevUnlocked: 1, nextUnlocked: 1, highestClearedTier: char?.fearRealm?.highestClearedTier || 0 };
  }
  const curUnlocked = getFearMaxUnlockedTier(char);
  const attemptTier = Math.max(1, Math.round(Number(run.fearTier) || 1));
  const highestClearedTier = Math.max(0, Math.round(Number(char.fearRealm.highestClearedTier) || 0));
  if (attemptTier >= curUnlocked && curUnlocked > 1) {
    const nextUnlocked = Math.max(1, curUnlocked - 1);
    char.fearRealm.unlockedTier = nextUnlocked;
    char.fearRealm.selectedTier = Math.max(1, Math.min(Number(char.fearRealm.selectedTier) || 1, nextUnlocked));
    return { dropped: true, attemptTier, prevUnlocked: curUnlocked, nextUnlocked, highestClearedTier };
  }
  char.fearRealm.unlockedTier = curUnlocked;
  return { dropped: false, attemptTier, prevUnlocked: curUnlocked, nextUnlocked: curUnlocked, highestClearedTier };
}

export function recordStageClearProgress(char, run, data) {
  const result = {
    unlockedStageId: null,
    unlockedDifficultyId: null,
    unlockedFearRealm: false,
    unlockedActiveSlots: null,
    nextFearTier: null,
    fearTierDelta: null,
    fearUnlockedTier: null,
    fearClearTimeSec: null,
    isFirstClear: false,
    isFearTierBreakthrough: false,
  };
  if (!char || !run) return result;
  const prevSlots = getMaxActiveSkillSlots(char, data);

  if (run.mode === "fear") {
    if (!char.fearRealm) {
      char.fearRealm = { unlocked: true, highestClearedTier: 0, unlockedTier: 1, selectedTier: 1, autoPushNext: true };
    }
    char.fearRealm.unlockedTier = getFearMaxUnlockedTier(char);
    const clearedTier = Math.max(1, Math.round(run.fearTier || 1));
    if (clearedTier > (char.fearRealm.highestClearedTier || 0)) {
      char.fearRealm.highestClearedTier = clearedTier;
      result.isFearTierBreakthrough = true;
    }

    const hasElapsed = run.elapsed !== undefined && run.elapsed !== null && Number.isFinite(Number(run.elapsed));
    const clearSec = hasElapsed ? Math.max(0, Number(run.elapsed)) : null;
    const tierDelta = !hasElapsed ? 1 : clearSec <= 180 ? 2 : clearSec <= 300 ? 1 : 0;

    if (tierDelta > 0) {
      char.fearRealm.unlockedTier = Math.max(char.fearRealm.unlockedTier, clearedTier + tierDelta);
    }
    const maxSel = char.fearRealm.unlockedTier;
    if (char.fearRealm.autoPushNext) {
      char.fearRealm.selectedTier = Math.min(maxSel, Math.max(clearedTier, clearedTier + tierDelta));
    } else {
      char.fearRealm.selectedTier = Math.min(maxSel, clearedTier);
    }
    result.nextFearTier = char.fearRealm.selectedTier;
    result.fearTierDelta = tierDelta;
    result.fearUnlockedTier = maxSel;
    result.fearClearTimeSec = clearSec;
    return result;
  }

  const diffId = run.difficultyId || char.selectedDifficultyId || "mortal";
  const prog = getCharDifficultyProgress(char, diffId, data);
  if (!prog.clearedStageIds.includes(run.stageId)) {
    prog.clearedStageIds.push(run.stageId);
    result.isFirstClear = true;
  }
  const nextId = getNextStageId(run.stageId, data);
  if (nextId && !prog.unlockedStageIds.includes(nextId)) {
    prog.unlockedStageIds.push(nextId);
    result.unlockedStageId = nextId;
  }

  // 檢查是否解鎖下一難度或恐懼領域
  if (!Array.isArray(char.unlockedDifficulties)) char.unlockedDifficulties = ["mortal"];
  for (const dDef of data.maps.difficultyOrder || []) {
    const req = dDef.unlockRequires;
    if (!req || char.unlockedDifficulties.includes(dDef.id)) continue;
    const reqProg = getCharDifficultyProgress(char, req.difficultyId, data);
    if (reqProg.clearedStageIds.includes(req.stageId)) {
      char.unlockedDifficulties.push(dDef.id);
      result.unlockedDifficultyId = dDef.id;
    }
  }
  const frReq = data.realms.fearRealm?.unlockRequires;
  if (frReq && !char.fearRealm?.unlocked) {
    const reqProg = getCharDifficultyProgress(char, frReq.difficultyId, data);
    if (reqProg.clearedStageIds.includes(frReq.stageId)) {
      if (!char.fearRealm) {
        char.fearRealm = { unlocked: true, highestClearedTier: 0, unlockedTier: 1, selectedTier: 1, autoPushNext: true };
      }
      char.fearRealm.unlocked = true;
      char.fearRealm.unlockedTier = getFearMaxUnlockedTier(char);
      result.unlockedFearRealm = true;
    }
  }

  const nextSlots = getMaxActiveSkillSlots(char, data);
  if (nextSlots > prevSlots) {
    result.unlockedActiveSlots = nextSlots;
  }

  syncLegacyStageArrays(char, data);
  return result;
}

export function createRunState(persistent, stageId, data, options = {}) {
  const char = getActiveCharacter(persistent);
  if (!char) throw new Error("沒有可用角色。");
  const isFear = options.mode === "fear";
  const resolvedDiffId = options.difficultyId || char.selectedDifficultyId || "mortal";
  const safeFearTier = Math.max(1, Math.round(Number(options.fearTier || char.fearRealm?.selectedTier || 1)));
  const stage = isFear
    ? createFearRunStage(safeFearTier, data, options.rng || Math.random, char.level || 1)
    : buildEffectiveStageForDifficulty(stageId, resolvedDiffId, data);
  if (!stage) throw new Error("沒有任何可用關卡。");
  const isQuestDrop = isFear
    ? safeFearTier > (char.fearRealm?.highestClearedTier || 0)
    : !getCharDifficultyProgress(char, resolvedDiffId, data).clearedStageIds.includes(stage.id);

  const { width: arenaW, height: arenaH } = getArenaSize(stage, data);
  const spawn = getSpawnPointForStage(stage, data);
  const realmProps = generateRealmProps(stage, data);
  const maxSkillSlots = getMaxActiveSkillSlots(char, data);
  const startSkillIds = getEquippedActiveSkillIds(char, data).slice(0, maxSkillSlots);

  const skills = startSkillIds.map((id) => {
    const treeRank = Math.max(1, Math.round(Number(char.treeRanks?.[id]) || 1));
    return {
      id,
      treeRank,
      runBonusLevel: 0,
      level: treeRank,
      angle: 0,
      cooldownTimer: 0.4,
      channelActive: false,
      channelTimer: 0,
      channelTickTimer: 0,
      channelTargetAngle: spawn.facing,
      hitTimestamps: new Map(),
      trails: [],
    };
  });

  const eventsCfg = data.realms.worldEvents || {};
  let mercEntity = null;
  if (char.merc && !char.merc.dead) {
    const mStats = computeMercStats(char, data);
    mercEntity = {
      alive: true,
      modelId: mStats.model?.id || char.merc.modelId,
      model: mStats.model,
      stats: mStats,
      x: Math.max(80, Math.min(arenaW - 80, spawn.x - 42)),
      y: Math.max(80, Math.min(arenaH - 80, spawn.y + 24)),
      vx: 0,
      vy: 0,
      facing: spawn.facing,
      hp: mStats.maxHp,
      maxHp: mStats.maxHp,
      invulnTimer: 0,
      attackTimer: 0.35,
      hitFlash: 0,
      walkPhase: 0,
    };
  }

  const waveCfg = data.realms.waveConfig || {};
  const stageWaves = Array.isArray(stage.waves) && stage.waves.length > 0
    ? stage.waves
    : [{ mobCount: 280, miniBossId: null }];

  const run = {
    runId: generateItemUid("run"),
    rulesVersion: RULES_VERSION,
    characterId: char.id,
    pantheonId: char.pantheonId,
    bloodlineId: char.bloodlineId,
    mode: stage.mode || "campaign",
    difficultyId: stage.difficultyId || "mortal",
    difficultyName: stage.difficultyName || "凡塵",
    fearTier: stage.fearTier || 0,
    isQuestDrop,
    fearAffixes: stage.fearAffixes || [],
    armorReductionPenalty: stage.armorReductionPenalty || 0,
    leechEfficiency: stage.leechEfficiency ?? 1.0,
    mfBonus: stage.mfBonus || 0,
    xpMult: stage.xpMult || 1.0,
    goldMult: stage.goldMult || 1.0,
    eliteAffixCount: stage.eliteAffixCount || 1,
    fearTempestTimer: 5.0,
    maxSkillSlots,
    stageId: stage.id,
    stage,
    arenaWidth: arenaW,
    arenaHeight: arenaH,
    realmProps,
    currentZoneKey: "entrance",
    elapsed: 0,
    level: 1,
    xp: 0,
    xpToNext: getXpToNextLevel(1, data),
    charXpEarned: 0,
    charLevelsGained: 0,
    clearXpSummary: null,
    unidentifiedFound: 0,
    tempBonuses: {},
    merc: mercEntity
      ? {
          ...mercEntity,
          anim: { type: null, timer: 0, duration: 0.22, angle: 0, color: "#38bdf8", hitSquash: 0 },
        }
      : null,
    mercProjectiles: [],
    player: {
      x: spawn.x,
      y: spawn.y,
      vx: 0,
      vy: 0,
      facing: spawn.facing,
      hp: 0,
      shield: 0,
      maxShield: 0,
      invulnTimer: 0,
      contactCooldown: 0,
      weaponTimer: 0,
      slowTimer: 0,
      slowPct: 0,
      curseTimer: 0,
      valkyrieFatalCd: 0,
      sparkPendantTimer: 3.0,
      frostLoopTimer: 4.0,
      voyagerShieldHold: 0,
      radiantAuraTimer: 0.6,
      celestialHasteTimer: 0,
      walkPhase: 0,
      anim: { type: null, timer: 0, duration: 0.24, angle: 0, color: "#fde68a", hitSquash: 0 },
    },
    potion: {
      charges: data.vessels.potion.startCharges,
      maxCharges: data.vessels.potion.maxCharges,
      cooldownTimer: 0,
    },
    skills,
    enemies: [],
    enemyProjectiles: [],
    playerProjectiles: [],
    domains: [],
    allies: [],
    tethers: [],
    inkMarks: [],
    elixirs: [],
    stargates: [],
    timeSlowTimer: 0,
    timeSlowPct: 0,
    core: null,
    telegraphs: [],
    effects: [],
    echoQueue: [],
    xpGems: [],
    worldDrops: [],
    particles: [],
    hitSparks: [],
    afterimages: [],
    slashArcs: [],
    floatingTexts: [],
    decals: [],
    shrines: [],
    shrineBuffs: [],
    skillBuffs: [],
    _lastBuffAuraSig: "|",
    delayedBursts: [],
    zodiacClockAngle: 0,
    goblins: [],
    shrineTimer: eventsCfg.shrines?.initialDelay ?? 10,
    goblinTimer: eventsCfg.treasureGoblin?.initialDelay ?? 16,
    shakeMag: 0,
    spawnTimer: 0.15,
    wave: {
      phase: "WAVE_COMBAT",
      currentWave: 1,
      totalWaves: stageWaves.length,
      waveMobQuota: stageWaves[0].mobCount || 280,
      waveSpawned: 0,
      waveDefeated: 0,
      breatherTimer: 0,
      escortTimer: waveCfg.miniBossEscortInterval ?? 10.0,
      activeBossId: null,
      activeBossTier: null,
      miniBossesDefeated: 0,
      totalMiniBosses: stageWaves.length,
      bossNamesDefeated: [],
      lastEffectiveDamageTs: 0,
      immunityStallActive: false,
      immunityStallElements: [],
    },
    bossSpawned: false,
    bossDefeated: false,
    bossIdRef: null,
    levelUpChoices: [],
    pendingLevelUps: 0,
    kills: 0,
    elitesKilled: 0,
    miniBossesKilled: 0,
    goblinsKilled: 0,
    shrinesUsed: 0,
    damageDealt: 0,
    maxSingleHit: 0,
    damageBySource: {},
    recentDamageTaken: [],
    killerInfo: null,
    notableDrops: [],
    liveDps: 0,
    pausedDurationMs: 0,
    _pauseStartedAtMs: null,
    fearDeathPenalty: null,
    ladderCheck: null,
    ladderUploadResult: null,
    goldEarned: 0,
    itemsKept: 0,
    itemsSalvaged: 0,
    setsFound: 0,
    mythicsFound: 0,
    runesFound: 0,
    charmsFound: 0,
    currenciesEarned: {},
    recentLoot: [],
    heroStats: null,
    buildSnapshot: null,
    telemetry: null,
    summary: null,
  };

  run.core = initPantheonCore(run, char, data);
  run.heroStats = computeHeroStats(persistent, run, data);
  run.player.hp = run.heroStats.maxHp;
  run.player.maxShield = Math.round(run.heroStats.maxHp * 0.45);
  run.buildSnapshot = createBuildSnapshot(char, run, data, persistent);
  run.telemetry = createRunTelemetry(run);
  return run;
}

export function buildLevelUpChoices(run, data, rng = Math.random, persistent = null) {
  const maxInRunBonus = data.vessels.characterProgression?.maxInRunBonusLevel ?? 6;
  const choiceCount = data.vessels.progression.levelUpChoiceCount;
  const pantheonId = run.pantheonId;
  const pDef = data.maps.pantheons.get(pantheonId);
  const char = persistent ? getActiveCharacter(persistent) : null;
  const maxSlots = run.maxSkillSlots || getMaxActiveSkillSlots(char, data);
  const treeRanks = char?.treeRanks || {};

  const ownedMap = new Map(run.skills.map((s) => [s.id, s]));
  const pantheonActiveNodes = (data.maps.treeNodesByPantheon.get(pantheonId) || []).filter(
    (n) => n.enabled && n.nodeType !== "passive"
  );
  const unlockedActiveCount = pantheonActiveNodes.filter((n) => (treeRanks[n.id] || 0) >= 1).length;
  const candidates = [];

  for (const sDef of pantheonActiveNodes) {
    const owned = ownedMap.get(sDef.id);
    if (owned) {
      if ((owned.runBonusLevel || 0) < maxInRunBonus) {
        candidates.push({
          type: "upgrade",
          skillId: sDef.id,
          name: sDef.name,
          pantheon: sDef.pantheon,
          pattern: sDef.pattern,
          orbitLayer: sDef.orbitLayer,
          currentLevel: owned.level,
          nextLevel: owned.level + 1,
          icon: sDef.icon,
          color: sDef.color,
          description: `本局神力疊層 +1（${sDef.description}）`,
        });
      }
    } else if (run.skills.length < maxSlots) {
      const isTreeUnlocked = (treeRanks[sDef.id] || 0) >= 1;
      const allowEpiphany = (sDef.reqCharLevel || 1) <= 6;
      if (isTreeUnlocked || allowEpiphany || !persistent) {
        const baseRank = Math.max(1, treeRanks[sDef.id] || 1);
        candidates.push({
          type: "new",
          skillId: sDef.id,
          name: sDef.name,
          pantheon: sDef.pantheon,
          pattern: sDef.pattern,
          orbitLayer: sDef.orbitLayer,
          currentLevel: 0,
          nextLevel: baseRank,
          icon: sDef.icon,
          color: sDef.color,
          epiphany: !isTreeUnlocked,
          description: isTreeUnlocked
            ? sDef.description
            : `【同系顯聖】臨時召喚入陣：${sDef.description}`,
        });
      }
    }
  }

  const picked = [];
  const pool = [...candidates];
  while (picked.length < choiceCount && pool.length > 0) {
    const idx = randomInt(0, pool.length - 1, rng);
    picked.push(pool.splice(idx, 1)[0]);
  }

  const blessPool = [
    {
      type: "boon_pantheon_dmg",
      skillId: null,
      name: `${pDef?.shortName || "神系"}威壓`,
      pantheon: pantheonId,
      pattern: "heal",
      currentLevel: 0,
      nextLevel: 0,
      icon: pDef?.icon || "✦",
      color: pDef?.color || "#38bdf8",
      description: `本局 ${pDef?.name || "同神系"} 技能傷害 +12%。`,
    },
    {
      type: "boon_haste",
      skillId: null,
      name: "神流疾馳",
      pantheon: pantheonId,
      pattern: "heal",
      currentLevel: 0,
      nextLevel: 0,
      icon: "⌛",
      color: "#fbbf24",
      description: "本局冷卻縮減 +6%、攻擊/引導速度 +8%。",
    },
    {
      type: "boon_heal",
      skillId: null,
      name: "導體回氣",
      pantheon: pantheonId,
      pattern: "heal",
      currentLevel: 0,
      nextLevel: 0,
      icon: "✚",
      color: "#22c55e",
      description: "回復 50% 最大生命並補充 1 瓶藥水。",
    },
  ];

  for (const boon of blessPool) {
    if (picked.length >= choiceCount) break;
    if (!picked.some((c) => c.type === boon.type)) picked.push(boon);
  }

  return picked;
}

export function applyLevelUpChoice(persistent, run, choice, data) {
  if (!choice) return false;
  if (choice.type === "boon_heal") {
    const heal = Math.round(run.heroStats.maxHp * 0.5);
    run.player.hp = Math.min(run.heroStats.maxHp, run.player.hp + heal);
    run.potion.charges = Math.min(run.potion.maxCharges, run.potion.charges + 1);
    return true;
  }
  if (choice.type === "boon_pantheon_dmg") {
    if (!run.tempBonuses) run.tempBonuses = {};
    if (!run.tempBonuses.pantheonDamageBonus) run.tempBonuses.pantheonDamageBonus = {};
    const pId = choice.pantheon || run.pantheonId;
    run.tempBonuses.pantheonDamageBonus[pId] = (run.tempBonuses.pantheonDamageBonus[pId] || 0) + 0.12;
    run.heroStats = computeHeroStats(persistent, run, data);
    return true;
  }
  if (choice.type === "boon_haste") {
    if (!run.tempBonuses) run.tempBonuses = {};
    run.tempBonuses.cooldownReduction = (run.tempBonuses.cooldownReduction || 0) + 0.06;
    run.tempBonuses.attackSpeedPct = (run.tempBonuses.attackSpeedPct || 0) + 0.08;
    run.heroStats = computeHeroStats(persistent, run, data);
    return true;
  }

  const maxInRunBonus = data.vessels.characterProgression?.maxInRunBonusLevel ?? 6;
  const char = getActiveCharacter(persistent);
  const maxSlots = run.maxSkillSlots || getMaxActiveSkillSlots(char, data);
  const existing = run.skills.find((s) => s.id === choice.skillId);
  if (existing) {
    existing.runBonusLevel = Math.min(maxInRunBonus, (existing.runBonusLevel || 0) + 1);
    existing.level = (existing.treeRank || 1) + existing.runBonusLevel;
  } else if (run.skills.length < maxSlots) {
    const treeRank = Math.max(1, Math.round(Number(char?.treeRanks?.[choice.skillId]) || 1));
    run.skills.push({
      id: choice.skillId,
      treeRank,
      runBonusLevel: 0,
      level: treeRank,
      angle: 0,
      cooldownTimer: 0.35,
      channelActive: false,
      channelTimer: 0,
      channelTickTimer: 0,
      channelTargetAngle: run.player.facing,
      hitTimestamps: new Map(),
      trails: [],
    });
  }

  const prevMax = run.heroStats.maxHp;
  run.heroStats = computeHeroStats(persistent, run, data);
  const deltaHp = run.heroStats.maxHp - prevMax;
  if (deltaHp > 0) run.player.hp += deltaHp;
  return true;
}

export function getNextStageId(currentStageId, data) {
  const order = data.maps.stageOrder;
  const idx = order.findIndex((s) => s.id === currentStageId);
  if (idx === -1 || idx >= order.length - 1) return null;
  return order[idx + 1].id;
}

export function createAppState(persistent, data, options = {}) {
  return {
    state: GAME_STATES.TITLE,
    stateEnteredAt: typeof performance !== "undefined" ? performance.now() : Date.now(),
    persistent,
    run: null,
    data,
    devBotAllowed: isDevBotUnlocked(options.devBotAllowed),
    listeners: new Set(),
    lastError: null,
    fullscreenActive: false,
    drawerOpen: false,
    drawerTab: "tree",
    selectedTreeBranchIdx: 0,
    townMode: "campaign",
    waypointOpen: false,
    inventoryMode: "bag",
    stashPage: 0,
    selectedGearItemId: null,
    selectedForgeItemId: null,
    selectedForgeCharmId: null,
    selectedRuneId: data.runes?.runes?.[0]?.id || null,
    selectedSocketItemId: null,
    selectedCharmId: null,
    selectedCraftStyle: "blood",
    selectedCraftRuneId: data.runes?.runes?.[0]?.id || null,
    codexSubTab: "runewords",
    createCharOpen: false,
    pendingDeleteCharId: null,
    invSearch: "",
    invSlotFilter: "all",
    invQualityFilter: "all",
    compareRingSlot: "ring1",
    liveReportOpen: false,
    statsModalOpen: false,
    pendingSellConfirmId: null,
    ladderModalOpen: false,
    ladderView: "tier",
    ladderTier: 1,
    ladderPantheon: "all",
    ladderSnapshotEntry: null,
    ladderReportTarget: null,
    ladderAdminTab: "pending",
    pendingGuestLadderSubmission: null,
    statDraft: { str: 0, dex: 0, vit: 0, fth: 0 },
    pendingStatRespecConfirm: false,
  };
}

export function transitionState(appState, nextState, meta = {}) {
  const prev = appState.state;
  const allowed = ALLOWED_TRANSITIONS[prev] || [];
  if (prev !== nextState && !allowed.includes(nextState)) {
    throw new Error(`不合法的狀態轉換：${prev} -> ${nextState}`);
  }
  appState.state = nextState;
  appState.stateEnteredAt = typeof performance !== "undefined" ? performance.now() : Date.now();
  for (const listener of appState.listeners) {
    listener(nextState, prev, meta);
  }
  return nextState;
}

export function getAltarUpgradeCost(def, currentRank) {
  return Math.round(def.baseCost * Math.pow(def.costGrowth, Math.max(0, currentRank)));
}

export function getAltarTotalSpent(persistent, data) {
  let total = 0;
  const altarRanks = persistent.shared?.altarRanks || {};
  for (const def of data.vessels.altarUpgrades || []) {
    const rank = Math.min(def.maxRank, Math.max(0, Math.round(Number(altarRanks[def.id]) || 0)));
    for (let r = 0; r < rank; r++) {
      total += getAltarUpgradeCost(def, r);
    }
  }
  return total;
}

export function upgradeAltarRank(persistent, upgradeId, data) {
  const def = (data.vessels.altarUpgrades || []).find((u) => u.id === upgradeId);
  if (!def) return { ok: false, message: "找不到祭壇強化項目。" };
  if (!persistent.shared.altarRanks) persistent.shared.altarRanks = {};
  const rank = Math.min(def.maxRank, Math.max(0, Math.round(Number(persistent.shared.altarRanks[upgradeId]) || 0)));
  if (rank >= def.maxRank) return { ok: false, message: `「${def.name}」已達滿級。` };
  const cost = getAltarUpgradeCost(def, rank);
  const gold = persistent.shared.currencies.gold || 0;
  if (gold < cost) return { ok: false, message: `金幣不足（需要 ${cost}，目前 ${gold}）。` };
  persistent.shared.currencies.gold = gold - cost;
  persistent.shared.altarRanks[upgradeId] = rank + 1;
  return { ok: true, def, rank: rank + 1, cost, message: `已強化「${def.name}」至 Lv.${rank + 1}！` };
}

export function resetAltarRanks(persistent, data) {
  const refund = getAltarTotalSpent(persistent, data);
  persistent.shared.altarRanks = {};
  persistent.shared.currencies.gold = (persistent.shared.currencies.gold || 0) + refund;
  return { ok: true, refund, message: refund > 0 ? `已重置神格祭壇並全額退還金幣 ${refund}！` : "目前尚未投資任何祭壇點數。" };
}

export function collectItemStats(item, data = null) {
  const map = {};
  if (!item || item.identified === false) return map;
  const add = (stat, val) => {
    map[stat] = (map[stat] || 0) + (Number(val) || 0);
  };
  if (item.implicit) add(item.implicit.stat, item.implicit.value);
  for (const af of item.affixes || []) add(af.stat, af.value);
  if (data) {
    for (const rb of getSocketedRuneBonuses(item, data)) add(rb.stat, rb.value);
  }
  if (item.corruption) add(item.corruption.stat, item.corruption.value);
  return map;
}

export function computeItemComparison(candidateItem, equippedItem, data) {
  if (!candidateItem || candidateItem.identified === false) return { powerDelta: 0, statDiffs: [] };
  const cPower = candidateItem.powerScore || 0;
  const ePower = equippedItem?.powerScore || 0;
  const cStats = collectItemStats(candidateItem, data);
  const eStats = collectItemStats(equippedItem, data);
  const keys = [...new Set([...Object.keys(cStats), ...Object.keys(eStats)])];
  const statDiffs = keys
    .map((stat) => {
      const candidateVal = cStats[stat] || 0;
      const equippedVal = eStats[stat] || 0;
      const delta = candidateVal - equippedVal;
      const meta = data.affixes.statLabels[stat] || { label: stat, format: "flat" };
      return { stat, label: meta.label, format: meta.format, candidateVal, equippedVal, delta };
    })
    .filter((entry) => Math.abs(entry.delta) > 0.0005)
    .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
  return { powerDelta: cPower - ePower, statDiffs };
}

export function autoEquipBestFromBag(persistent, data) {
  const char = getActiveCharacter(persistent);
  if (!char) return { changedCount: 0, swappedSlots: [] };
  const curStats = computeHeroStats(persistent, null, data);
  const swappedSlots = [];

  for (const slotDef of data.vessels.equipmentSlots) {
    let bestIdx = -1;
    let bestScore = char.equipped[slotDef.id]?.powerScore ?? -1;
    for (let i = 0; i < char.bag.length; i++) {
      const item = char.bag[i];
      if (!item || item.identified === false) continue;
      if (!isSlotCompatible(item.slot, slotDef.id)) continue;
      if (!checkItemRequirements(char, item, curStats).ok) continue;
      if ((item.powerScore || 0) > bestScore) {
        bestScore = item.powerScore || 0;
        bestIdx = i;
      }
    }
    if (bestIdx !== -1) {
      const chosen = char.bag.splice(bestIdx, 1)[0];
      const prev = char.equipped[slotDef.id];
      char.equipped[slotDef.id] = chosen;
      if (prev) char.bag.push(prev);
      swappedSlots.push({ slot: slotDef.id, name: chosen.name });
    }
  }
  if (swappedSlots.length > 0) {
    sortInventoryItems(char.bag, persistent?.shared?.inventorySortMode || "rarity", data);
  }
  return { changedCount: swappedSlots.length, swappedSlots };
}
