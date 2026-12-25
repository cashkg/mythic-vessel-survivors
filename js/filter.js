/**
 * 戰利品過濾器：
 * - 神話裝依設定永久保留（即使背包滿也不丟棄）。
 * - 藍裝（以及白裝）支援自動拆解為材料。
 * - 黃裝依「詞條白名單」與「神系技能白名單」判定保留或拆解。
 */

import { calculateSalvageYield } from "./loot.js";

export function evaluateItemFilter(item, filterConfig, data) {
  const cfg = filterConfig || data.treasure.defaultFilter;
  if (!item) return { action: "salvage", reason: "無效物品", matchedAffixes: [], matchedPantheons: [] };

  if (item.rarity === "mythic") {
    if (cfg.alwaysKeepMythic !== false) {
      return { action: "keep", reason: "神話裝保留", matchedAffixes: [], matchedPantheons: item.pantheon ? [item.pantheon] : [] };
    }
  }

  if (item.rarity === "normal") {
    return cfg.autoSalvageNormal
      ? { action: "salvage", reason: "白裝自動拆解", matchedAffixes: [], matchedPantheons: [] }
      : { action: "keep", reason: "保留白裝", matchedAffixes: [], matchedPantheons: [] };
  }

  if (item.rarity === "magic") {
    return cfg.autoSalvageMagic
      ? { action: "salvage", reason: "藍裝自動拆解", matchedAffixes: [], matchedPantheons: [] }
      : { action: "keep", reason: "保留藍裝", matchedAffixes: [], matchedPantheons: [] };
  }

  if (item.rarity === "rare") {
    const affixWhitelist = new Set(cfg.rareAffixWhitelist || []);
    const pantheonWhitelist = new Set(cfg.rarePantheonSkillWhitelist || []);
    const minMatches = Math.max(0, Number(cfg.rareMinMatches ?? 1));

    const matchedAffixes = [];
    const matchedPantheons = [];

    for (const af of item.affixes || []) {
      const statMeta = data.affixes.statLabels[af.stat];
      const pantheonTag = af.pantheonTag || statMeta?.pantheonTag || null;
      if (pantheonTag && pantheonWhitelist.has(pantheonTag)) {
        matchedPantheons.push(pantheonTag);
      }
      if (affixWhitelist.has(af.stat)) {
        matchedAffixes.push(af.stat);
      }
    }

    if (matchedPantheons.length > 0) {
      return {
        action: "keep",
        reason: `命中神系技能白名單 (${[...new Set(matchedPantheons)].join("/")})`,
        matchedAffixes,
        matchedPantheons,
      };
    }

    if (minMatches === 0 || matchedAffixes.length >= minMatches) {
      return {
        action: "keep",
        reason: `命中黃裝詞條 ${matchedAffixes.length} 條`,
        matchedAffixes,
        matchedPantheons,
      };
    }

    if (cfg.autoSalvageUnmatchedRare) {
      return {
        action: "salvage",
        reason: `未符合黃裝白名單（${matchedAffixes.length}/${minMatches}）`,
        matchedAffixes,
        matchedPantheons,
      };
    }

    return {
      action: "keep",
      reason: "黃裝自動拆解已關閉",
      matchedAffixes,
      matchedPantheons,
    };
  }

  return { action: "keep", reason: "保留", matchedAffixes: [], matchedPantheons: [] };
}

export function grantCurrency(persistent, currencyId, amount) {
  const val = Math.max(0, Math.round(Number(amount) || 0));
  if (val <= 0) return;
  persistent.currencies[currencyId] = (persistent.currencies[currencyId] || 0) + val;
}

export function salvageItemIntoPersistent(persistent, item, data) {
  const yieldMap = calculateSalvageYield(item, data);
  for (const [currencyId, amount] of Object.entries(yieldMap)) {
    grantCurrency(persistent, currencyId, amount);
  }
  persistent.stats.itemsSalvaged = (persistent.stats.itemsSalvaged || 0) + 1;
  return yieldMap;
}

export function applyLootToInventory(persistent, item, data) {
  if (item.rarity === "mythic") {
    persistent.stats.mythicsFound = (persistent.stats.mythicsFound || 0) + 1;
  }

  const verdict = evaluateItemFilter(item, persistent.filter, data);
  const bagCapacity = data.progression?.bagCapacity ?? data.vessels.progression.bagCapacity;

  if (verdict.action === "salvage") {
    const yields = salvageItemIntoPersistent(persistent, item, data);
    return { action: "salvaged", item, reason: verdict.reason, yields };
  }

  if (persistent.bag.length >= bagCapacity && item.rarity !== "mythic") {
    const yields = salvageItemIntoPersistent(persistent, item, data);
    return { action: "salvaged", item, reason: "背包已滿，自動拆解", yields };
  }

  persistent.bag.unshift(item);
  persistent.stats.itemsKept = (persistent.stats.itemsKept || 0) + 1;
  return { action: "kept", item, reason: verdict.reason, yields: null };
}

export function runFilterOnBag(persistent, data) {
  const kept = [];
  let salvagedCount = 0;
  const totalYields = {};

  for (const item of persistent.bag) {
    const verdict = evaluateItemFilter(item, persistent.filter, data);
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

  persistent.bag = kept;
  return { salvagedCount, keptCount: kept.length, totalYields };
}
