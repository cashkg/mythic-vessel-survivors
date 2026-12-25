/**
 * 重鑄爐系統（clean / hellforge）：
 * - 必須於時間窗內（forge_rules.json 的 confirmWindowMs）對「同一件裝備 + 同一模式」二次確認。
 * - 實際執行區塊一律以 try / finally 鎖定與解鎖，確保任何異常皆不會死鎖 UI。
 */

import { cloneItem, computeItemPower, createItemFromBase, createMythicItem, randomInt, weightedPick } from "./loot.js";

export function createForgeController() {
  let busy = false;
  let pending = null; // { itemId, mode, requestedAt, expiresAt }

  function findItem(persistent, itemId) {
    if (!persistent || !itemId) return null;
    for (const [slot, eq] of Object.entries(persistent.equipped || {})) {
      if (eq && eq.id === itemId) {
        return { item: eq, location: "equipped", slot, index: -1 };
      }
    }
    const idx = (persistent.bag || []).findIndex((it) => it && it.id === itemId);
    if (idx !== -1) {
      return { item: persistent.bag[idx], location: "bag", slot: persistent.bag[idx].slot, index: idx };
    }
    return null;
  }

  function replaceItemRef(persistent, located, nextItem) {
    if (located.location === "equipped") {
      if (nextItem.slot === located.slot) {
        persistent.equipped[located.slot] = nextItem;
        return { relocatedToBag: false };
      }
      persistent.equipped[located.slot] = null;
      persistent.bag.unshift(nextItem);
      return { relocatedToBag: true };
    }
    persistent.bag[located.index] = nextItem;
    return { relocatedToBag: false };
  }

  function canAfford(persistent, costs) {
    for (const [cid, need] of Object.entries(costs || {})) {
      if ((persistent.currencies[cid] || 0) < need) {
        return { ok: false, missingCurrency: cid, missingAmount: need - (persistent.currencies[cid] || 0) };
      }
    }
    return { ok: true };
  }

  function deductCosts(persistent, costs) {
    for (const [cid, need] of Object.entries(costs || {})) {
      persistent.currencies[cid] = Math.max(0, (persistent.currencies[cid] || 0) - need);
    }
  }

  function canForge(persistent, itemId, mode, data) {
    const recipe = data.forgeRules.recipes[mode];
    if (!recipe) return { ok: false, reason: `未知鍛造模式：${mode}` };
    const located = findItem(persistent, itemId);
    if (!located) return { ok: false, reason: "找不到目標裝備。" };
    const { item } = located;
    if (item.corrupted && !recipe.allowCorrupted) {
      return { ok: false, reason: "此裝備已被獄火侵蝕或裂變鎖定，無法再重鑄。" };
    }
    if (!recipe.allowedRarities.includes(item.rarity)) {
      const rarLabel = data.treasure.rarities[item.rarity]?.label || item.rarity;
      return { ok: false, reason: `${recipe.name} 無法用於「${rarLabel}」裝備。` };
    }
    const afford = canAfford(persistent, recipe.costs);
    if (!afford.ok) {
      const cName = data.maps.currencies.get(afford.missingCurrency)?.name || afford.missingCurrency;
      return { ok: false, reason: `材料不足：尚缺 ${cName} ×${afford.missingAmount}` };
    }
    return { ok: true, recipe, located };
  }

  function getPending(now = performance.now()) {
    if (!pending) return null;
    if (now > pending.expiresAt) {
      pending = null;
      return null;
    }
    return {
      ...pending,
      remainingMs: Math.max(0, pending.expiresAt - now),
    };
  }

  function cancelPending() {
    pending = null;
  }

  function isBusy() {
    return busy;
  }

  function executeClean(located, recipe, data, rng) {
    const prev = located.item;
    const nextRarity = recipe.promoteRarityMap?.[prev.rarity] || prev.rarity;
    const forged = createItemFromBase(prev.baseId, prev.ilvl, nextRarity, data, {
      rng,
      preserveId: prev.id,
      minAffixCount: nextRarity === "rare" ? Math.max(recipe.minAffixCount || 2, 3) : recipe.minAffixCount,
      tierFloorBonus: recipe.tierFloorBonus || 0,
    });
    return {
      outcomeId: "clean_reroll",
      outcomeLabel: "淨化重鑄完成",
      item: forged,
      message: `已安全重擲「${prev.name}」為「${forged.name}」。`,
    };
  }

  function executeHellforge(located, recipe, data, rng) {
    const prev = located.item;
    const outcome = weightedPick(recipe.outcomes || [], (o) => o.weight, rng);
    if (!outcome) {
      throw new Error("forge_rules.json hellforge.outcomes 設定為空");
    }

    if (outcome.ascendToMythic) {
      const activeMythics = data.maps.activeMythics;
      const exactMatch = activeMythics.filter((m) => m.baseId === prev.baseId);
      const slotMatch = activeMythics.filter((m) => m.slot === prev.slot);
      const pool = exactMatch.length > 0 ? exactMatch : slotMatch.length > 0 ? slotMatch : activeMythics;
      const chosen = weightedPick(pool, (m) => m.weight || 1, rng);
      if (chosen) {
        const mythicItem = createMythicItem(chosen.id, prev.ilvl, data, { rng, preserveId: prev.id });
        return {
          outcomeId: outcome.id,
          outcomeLabel: outcome.label,
          item: mythicItem,
          message: outcome.message,
        };
      }
    }

    if (outcome.addCorruption) {
      const next = cloneItem(prev);
      const pool = data.affixes.hellforgeCorruptions || [];
      const corDef = pool[randomInt(0, pool.length - 1, rng)];
      if (corDef) {
        const statMeta = data.affixes.statLabels[corDef.stat];
        let val = corDef.min + (corDef.max - corDef.min) * rng();
        if (statMeta?.format === "int") val = Math.round(val);
        else if (statMeta?.format === "pct") val = Number(val.toFixed(3));
        else val = Number(val.toFixed(1));
        next.corruption = {
          id: corDef.id,
          label: corDef.label,
          stat: corDef.stat,
          value: val,
        };
      }
      next.corrupted = true;
      next.powerScore = computeItemPower(next, data);
      return {
        outcomeId: outcome.id,
        outcomeLabel: outcome.label,
        item: next,
        message: outcome.message,
      };
    }

    if (outcome.setCorrupted && outcome.targetRarity === "normal") {
      const base = data.maps.bases.get(prev.baseId);
      const bricked = cloneItem(prev);
      bricked.rarity = "normal";
      bricked.affixes = [];
      bricked.corrupted = true;
      bricked.corruption = null;
      bricked.name = `${outcome.brickLabel || "裂變殘骸"}・${base ? base.name : prev.baseName}`;
      bricked.powerScore = computeItemPower(bricked, data);
      return {
        outcomeId: outcome.id,
        outcomeLabel: outcome.label,
        item: bricked,
        message: outcome.message,
      };
    }

    const forged = createItemFromBase(prev.baseId, prev.ilvl, outcome.targetRarity || "rare", data, {
      rng,
      preserveId: prev.id,
      minAffixCount: outcome.minAffixCount,
      tierFloorBonus: outcome.tierFloorBonus || 0,
    });
    return {
      outcomeId: outcome.id,
      outcomeLabel: outcome.label,
      item: forged,
      message: outcome.message,
    };
  }

  function requestOrConfirm(persistent, itemId, mode, data, now = performance.now(), hooks = {}) {
    if (busy) {
      return { status: "BUSY", message: "鍛造爐正忙碌中，請稍候。" };
    }

    const check = canForge(persistent, itemId, mode, data);
    if (!check.ok) {
      if (pending && (pending.itemId === itemId || now > pending.expiresAt)) {
        pending = null;
      }
      return { status: "INVALID", message: check.reason };
    }

    const { recipe, located } = check;
    const isSamePending = pending && pending.itemId === itemId && pending.mode === mode;
    const isExpired = pending && now > pending.expiresAt;

    if (!isSamePending || isExpired) {
      pending = {
        itemId,
        mode,
        requestedAt: now,
        expiresAt: now + (recipe.confirmWindowMs || 5000),
      };
      return {
        status: "CONFIRM_REQUIRED",
        expiredPrevious: Boolean(isSamePending && isExpired),
        itemId,
        mode,
        remainingMs: recipe.confirmWindowMs || 5000,
        expiresAt: pending.expiresAt,
        cost: recipe.costs,
        message: isSamePending && isExpired
          ? "確認時間已逾時，請再次點擊確認執行。"
          : `請於 ${(recipe.confirmWindowMs / 1000).toFixed(0)} 秒內再次點擊以確認「${recipe.name}」。`,
      };
    }

    const rng = hooks.rng || Math.random;
    const beforeItem = cloneItem(located.item);
    busy = true;
    try {
      if (typeof hooks.beforeApply === "function") {
        hooks.beforeApply({ item: located.item, mode });
      }
      deductCosts(persistent, recipe.costs);
      const res =
        mode === "hellforge"
          ? executeHellforge(located, recipe, data, rng)
          : executeClean(located, recipe, data, rng);
      const { relocatedToBag } = replaceItemRef(persistent, located, res.item);
      persistent.stats.forgeCount = (persistent.stats.forgeCount || 0) + 1;
      if (mode === "hellforge") {
        persistent.stats.hellforgeCount = (persistent.stats.hellforgeCount || 0) + 1;
      }
      return {
        status: "SUCCESS",
        mode,
        outcomeId: res.outcomeId,
        outcomeLabel: res.outcomeLabel,
        beforeItem,
        afterItem: cloneItem(res.item),
        relocatedToBag,
        message: relocatedToBag
          ? `${res.message}（因部位變更已自動移至背包）`
          : res.message,
      };
    } finally {
      busy = false;
      pending = null;
    }
  }

  return {
    findItem,
    canForge,
    getPending,
    cancelPending,
    isBusy,
    requestOrConfirm,
  };
}
