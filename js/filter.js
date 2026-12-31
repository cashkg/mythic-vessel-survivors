/**
 * 硬派裝備顏色過濾器（v2.1）：
 * - 支援白底 / 灰底孔裝與虛質 / 藍裝 / 黃裝，並開放綠套裝、凡/靈品暗金、菁英/太古暗金、符文秘鑄（神語／工藝）自由開關（預設全保留）。
 * - 支援兩種過濾處理模式：自動拆解換材料（salvage）或地上不撿取略過（skip）。
 * - 絕不過濾詞綴，保留「回城一鍵鑑定＋親手掃貨挑極品」的開獎樂趣。
 */

import { calculateSalvageYield, calculateSellValue, getRunecraftKind, identifyItem, isGrayBaseItem, isHighTierItem, isRunecraftItem, sortInventoryItems } from "./loot.js";

function getSharedBucket(persistent) {
  return persistent?.shared || persistent;
}

function getActiveBagOwner(persistent) {
  if (Array.isArray(persistent?.characters) && persistent.characters.length > 0) {
    return persistent.characters.find((c) => c.id === persistent.activeCharacterId) || persistent.characters[0];
  }
  return persistent;
}

export function shouldFilterOutItem(item, filterConfig, data) {
  const cfg = filterConfig || data?.treasure?.defaultFilter || {};
  if (!item) return { filtered: true, reason: "無效物品" };

  if (item.rarity === "normal") {
    if (isGrayBaseItem(item)) {
      return cfg.autoSalvageGray
        ? { filtered: true, reason: "灰底（有孔/虛質）" }
        : { filtered: false, reason: "保留灰底材" };
    }
    return cfg.autoSalvageWhite
      ? { filtered: true, reason: "白底凡品" }
      : { filtered: false, reason: "保留白底材" };
  }

  if (item.rarity === "magic") {
    return cfg.autoSalvageMagic
      ? { filtered: true, reason: "秘法藍裝" }
      : { filtered: false, reason: "保留藍裝（待鑑定）" };
  }

  if (item.rarity === "rare") {
    return cfg.autoSalvageRare
      ? { filtered: true, reason: "珍稀黃裝" }
      : { filtered: false, reason: "保留黃裝（待鑑定）" };
  }

  if (item.rarity === "set") {
    return cfg.autoSalvageSet
      ? { filtered: true, reason: "神系套裝（綠裝）" }
      : { filtered: false, reason: "保留神系套裝" };
  }

  if (item.rarity === "mythic") {
    const tier = item.mythicTier || "exceptional";
    if (tier === "elite" || tier === "tc87") {
      return cfg.autoSalvageMythicHigh
        ? { filtered: true, reason: tier === "tc87" ? "太古暗金（TC87）" : "菁英暗金" }
        : { filtered: false, reason: "保留高階暗金" };
    }
    return cfg.autoSalvageMythicLow
      ? { filtered: true, reason: tier === "normal" ? "凡品暗金" : "靈品暗金" }
      : { filtered: false, reason: "保留暗金神話" };
  }

  if (isRunecraftItem(item)) {
    const kind = getRunecraftKind(item);
    const kindLabel = kind === "word" ? "符文秘鑄（神語）" : "符文秘鑄（工藝）";
    const blocked = Boolean(
      cfg.autoSalvageRunecraft ||
        (kind === "craft" && cfg.autoSalvageCrafted) ||
        (kind === "word" && cfg.autoSalvageRuneword)
    );
    return blocked
      ? { filtered: true, reason: kindLabel }
      : { filtered: false, reason: `保留${kindLabel}` };
  }

  return { filtered: false, reason: "保留" };
}

export function evaluateItemFilter(item, filterConfig, data) {
  const cfg = filterConfig || data?.treasure?.defaultFilter || {};
  const check = shouldFilterOutItem(item, cfg, data);
  if (!check.filtered) {
    return { action: "keep", reason: check.reason };
  }
  if (cfg.filterAction === "skip") {
    return { action: "skip", reason: `${check.reason}（地上不撿取略過）` };
  }
  return { action: "salvage", reason: `${check.reason}（自動拆解）` };
}

export function grantCurrency(persistent, currencyId, amount) {
  const val = Math.max(0, Math.round(Number(amount) || 0));
  if (val <= 0) return;
  const bucket = getSharedBucket(persistent);
  bucket.currencies[currencyId] = (bucket.currencies[currencyId] || 0) + val;
}

export function salvageItemIntoPersistent(persistent, item, data) {
  const bucket = getSharedBucket(persistent);
  const yieldMap = calculateSalvageYield(item, data);
  for (const [currencyId, amount] of Object.entries(yieldMap)) {
    grantCurrency(persistent, currencyId, amount);
  }
  bucket.stats.itemsSalvaged = (bucket.stats.itemsSalvaged || 0) + 1;
  return yieldMap;
}

export function sellItemIntoPersistent(persistent, item, data) {
  const bucket = getSharedBucket(persistent);
  const gold = calculateSellValue(item, data);
  grantCurrency(persistent, "gold", gold);
  bucket.stats.itemsSold = (bucket.stats.itemsSold || 0) + 1;
  bucket.stats.goldFromSales = (bucket.stats.goldFromSales || 0) + gold;
  return { gold };
}

export function isBatchSellCandidate(item) {
  return Boolean(
    item &&
      (item.rarity === "normal" || item.rarity === "magic" || item.rarity === "rare") &&
      item.identified !== false &&
      !item.corrupted &&
      !isGrayBaseItem(item)
  );
}

export function batchSellNormalMagicRareFromBag(persistent, data) {
  const bucket = getSharedBucket(persistent);
  const owner = getActiveBagOwner(persistent);
  const kept = [];
  let soldCount = 0;
  let totalGold = 0;

  for (const item of owner.bag) {
    if (isBatchSellCandidate(item)) {
      const res = sellItemIntoPersistent(persistent, item, data);
      soldCount += 1;
      totalGold += res.gold;
    } else {
      kept.push(item);
    }
  }

  owner.bag = kept;
  sortInventoryItems(owner.bag, bucket?.inventorySortMode || "rarity", data);
  return { soldCount, totalGold, keptCount: kept.length };
}

export function applyLootToInventory(persistent, item, data) {
  const bucket = getSharedBucket(persistent);
  const owner = getActiveBagOwner(persistent);
  const verdict = evaluateItemFilter(item, bucket.filter, data);

  if (verdict.action === "skip") {
    return { action: "skipped", item, reason: verdict.reason, yields: null };
  }

  if (item.rarity === "mythic") {
    bucket.stats.mythicsFound = (bucket.stats.mythicsFound || 0) + 1;
  }
  if (item.rarity === "set") {
    bucket.stats.setsFound = (bucket.stats.setsFound || 0) + 1;
  }

  const bagCapacity =
    data.vessels.characterProgression?.characterBagCapacity ??
    data.vessels.progression.bagCapacity;

  if (verdict.action === "salvage") {
    const yields = salvageItemIntoPersistent(persistent, item, data);
    return { action: "salvaged", item, reason: verdict.reason, yields };
  }

  if (owner.bag.length >= bagCapacity && !isHighTierItem(item)) {
    const yields = salvageItemIntoPersistent(persistent, item, data);
    return { action: "salvaged", item, reason: "背包已滿，自動拆解", yields };
  }

  owner.bag.unshift(item);
  sortInventoryItems(owner.bag, bucket?.inventorySortMode || "rarity", data);
  bucket.stats.itemsKept = (bucket.stats.itemsKept || 0) + 1;
  return { action: "kept", item, reason: verdict.reason, yields: null };
}

export function runFilterOnBag(persistent, data) {
  const bucket = getSharedBucket(persistent);
  const owner = getActiveBagOwner(persistent);
  const kept = [];
  let salvagedCount = 0;
  const totalYields = {};

  for (const item of owner.bag) {
    const check = shouldFilterOutItem(item, bucket.filter, data);
    if (check.filtered) {
      const y = salvageItemIntoPersistent(persistent, item, data);
      salvagedCount += 1;
      for (const [cid, amt] of Object.entries(y)) {
        totalYields[cid] = (totalYields[cid] || 0) + amt;
      }
    } else {
      kept.push(item);
    }
  }

  owner.bag = kept;
  sortInventoryItems(owner.bag, bucket?.inventorySortMode || "rarity", data);
  return { salvagedCount, keptCount: kept.length, totalYields };
}

export function identifyAllInList(items, persistent, data = null) {
  const bucket = getSharedBucket(persistent);
  let count = 0;
  const newlyIdentified = [];
  for (const item of items || []) {
    if (identifyItem(item)) {
      count += 1;
      newlyIdentified.push(item);
    }
  }
  if (count > 0) {
    if (bucket?.stats) {
      bucket.stats.itemsIdentified = (bucket.stats.itemsIdentified || 0) + count;
    }
    sortInventoryItems(items, bucket?.inventorySortMode || "rarity", data);
  }
  return { count, items: newlyIdentified };
}
