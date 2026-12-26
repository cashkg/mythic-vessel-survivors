/**
 * 重鑄爐系統（v2.0）：clean / hellforge
 * - 支援 10 格紙娃娃（左右指環相容）與共享通貨/統計
 * - 阻擋未鑑定裝備（須先在背包執行神諭鑑定）
 * - 保留虛質 / 孔數 / canSocketCube 屬性，並於時間窗內二次確認 + try / finally 解鎖
 */

import { cloneItem, computeItemPower, createItemFromBase, createMythicItem, isSlotCompatible, randomInt, weightedPick } from "./loot.js";
import { getActiveCharacter } from "./state.js";

export function createForgeController() {
  let busy = false;
  let pending = null; // { itemId, mode, requestedAt, expiresAt }

  function getOwner(persistent) {
    return getActiveCharacter(persistent) || persistent;
  }

  function getShared(persistent) {
    return persistent?.shared || persistent;
  }

  function findItem(persistent, itemId) {
    const owner = getOwner(persistent);
    if (!owner || !itemId) return null;
    for (const [slot, eq] of Object.entries(owner.equipped || {})) {
      if (eq && eq.id === itemId) {
        return { item: eq, location: "equipped", slot, index: -1, owner };
      }
    }
    const idx = (owner.bag || []).findIndex((it) => it && it.id === itemId);
    if (idx !== -1) {
      return { item: owner.bag[idx], location: "bag", slot: owner.bag[idx].slot, index: idx, owner };
    }
    return null;
  }

  function replaceItemRef(located, nextItem) {
    const owner = located.owner;
    if (located.location === "equipped") {
      if (isSlotCompatible(nextItem.slot, located.slot)) {
        owner.equipped[located.slot] = nextItem;
        return { relocatedToBag: false };
      }
      owner.equipped[located.slot] = null;
      owner.bag.unshift(nextItem);
      return { relocatedToBag: true };
    }
    owner.bag[located.index] = nextItem;
    return { relocatedToBag: false };
  }

  function canAfford(persistent, costs) {
    const shared = getShared(persistent);
    for (const [cid, need] of Object.entries(costs || {})) {
      if ((shared.currencies[cid] || 0) < need) {
        return { ok: false, missingCurrency: cid, missingAmount: need - (shared.currencies[cid] || 0) };
      }
    }
    return { ok: true };
  }

  function deductCosts(persistent, costs) {
    const shared = getShared(persistent);
    for (const [cid, need] of Object.entries(costs || {})) {
      shared.currencies[cid] = Math.max(0, (shared.currencies[cid] || 0) - need);
    }
  }

  function canForge(persistent, itemId, mode, data) {
    const recipe = data.forgeRules.recipes[mode];
    if (!recipe) return { ok: false, reason: `未知鍛造模式：${mode}` };
    const located = findItem(persistent, itemId);
    if (!located) return { ok: false, reason: "找不到目標裝備。" };
    const { item } = located;
    if (item.identified === false) {
      return { ok: false, reason: "請先於背包執行「神諭鑑定」後再重鑄。" };
    }
    if (item.corrupted && !recipe.allowCorrupted) {
      return { ok: false, reason: "此裝備已被神火侵蝕或裂變鎖定，無法再重鑄。" };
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

  function preserveMetaOptions(prev) {
    return {
      preserveId: prev.id,
      ethereal: Boolean(prev.ethereal),
      sockets: prev.sockets || 0,
      canSocketCube: Boolean(prev.canSocketCube),
      identified: true,
    };
  }

  function executeClean(located, recipe, data, rng) {
    const prev = located.item;
    const nextRarity = recipe.promoteRarityMap?.[prev.rarity] || prev.rarity;
    const forged = createItemFromBase(prev.baseId, prev.ilvl, nextRarity, data, {
      rng,
      ...preserveMetaOptions(prev),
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
        const mythicItem = createMythicItem(chosen.id, prev.ilvl, data, {
          rng,
          preserveId: prev.id,
          ethereal: Boolean(prev.ethereal),
          identified: true,
        });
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
      next.identified = true;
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
      bricked.identified = true;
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
      ...preserveMetaOptions(prev),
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
    const shared = getShared(persistent);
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
      const { relocatedToBag } = replaceItemRef(located, res.item);
      shared.stats.forgeCount = (shared.stats.forgeCount || 0) + 1;
      if (mode === "hellforge") {
        shared.stats.hellforgeCount = (shared.stats.hellforgeCount || 0) + 1;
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
