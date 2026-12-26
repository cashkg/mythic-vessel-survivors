/**
 * 硬派顏色過濾器（v2.0）：
 * - 只過濾裝備品質顏色（白底 / 灰底孔裝與虛質 / 藍裝 / 黃裝），絕不過濾詞綴，
 *   保留「回城一鍵鑑定＋親手掃貨挑極品」的暗黑開獎樂趣。
 * - 高階保障鎖：綠套裝（set）、暗金神話（mythic）、鍛造手工（crafted）永不自動拆解。
 */

import { calculateSalvageYield, identifyItem, isGrayBaseItem, isHighTierItem } from "./loot.js";

function getSharedBucket(persistent) {
  return persistent?.shared || persistent;
}

function getActiveBagOwner(persistent) {
  if (Array.isArray(persistent?.characters) && persistent.characters.length > 0) {
    return persistent.characters.find((c) => c.id === persistent.activeCharacterId) || persistent.characters[0];
  }
  return persistent;
}

export function evaluateItemFilter(item, filterConfig, data) {
  const cfg = filterConfig || data.treasure.defaultFilter;
  if (!item) return { action: "salvage", reason: "無效物品" };

  if (isHighTierItem(item) && cfg.protectHighTier !== false) {
    const lbl = data.treasure.rarities[item.rarity]?.label || item.rarity;
    return { action: "keep", reason: `高階保障保留（${lbl}）` };
  }

  if (item.rarity === "normal") {
    if (isGrayBaseItem(item)) {
      return cfg.autoSalvageGray
        ? { action: "salvage", reason: "灰底（有孔/虛質）自動拆解" }
        : { action: "keep", reason: "保留灰底材" };
    }
    return cfg.autoSalvageWhite
      ? { action: "salvage", reason: "白底自動拆解" }
      : { action: "keep", reason: "保留白底材" };
  }

  if (item.rarity === "magic") {
    return cfg.autoSalvageMagic
      ? { action: "salvage", reason: "藍裝自動拆解" }
      : { action: "keep", reason: "保留藍裝（待鑑定）" };
  }

  if (item.rarity === "rare") {
    return cfg.autoSalvageRare
      ? { action: "salvage", reason: "黃裝自動拆解" }
      : { action: "keep", reason: "保留黃裝（待鑑定）" };
  }

  return { action: "keep", reason: "保留" };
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

export function applyLootToInventory(persistent, item, data) {
  const bucket = getSharedBucket(persistent);
  const owner = getActiveBagOwner(persistent);
  if (item.rarity === "mythic") {
    bucket.stats.mythicsFound = (bucket.stats.mythicsFound || 0) + 1;
  }
  if (item.rarity === "set") {
    bucket.stats.setsFound = (bucket.stats.setsFound || 0) + 1;
  }

  const verdict = evaluateItemFilter(item, bucket.filter, data);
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
    const verdict = evaluateItemFilter(item, bucket.filter, data);
    if (verdict.action === "salvage") {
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
  return { salvagedCount, keptCount: kept.length, totalYields };
}

export function identifyAllInList(items, persistent) {
  const bucket = getSharedBucket(persistent);
  let count = 0;
  const newlyIdentified = [];
  for (const item of items || []) {
    if (identifyItem(item)) {
      count += 1;
      newlyIdentified.push(item);
    }
  }
  if (count > 0 && bucket?.stats) {
    bucket.stats.itemsIdentified = (bucket.stats.itemsIdentified || 0) + count;
  }
  return { count, items: newlyIdentified };
}
