/**
 * 重鑄方塊系統（v2.0 Phase 2 — 完整 8 配方）：
 * 1. clean (淨化重鑄)
 * 2. hellforge (神火淬鍊)
 * 3. rune_upgrade (符文升階 — 由 runes.js 執行，於此處統一列示)
 * 4. socket_base (底材隨機打孔，嚴格阻擋虛質)
 * 5. clear_sockets (清空鑲孔，還原空孔灰底材並銷毀符文)
 * 6. upgrade_base (底材升階：凡品 -> 靈品 -> 聖品，保留詞條/套裝/暗金/符文/虛質)
 * 7. craft_orange (手工鍛造橙裝：藍裝 + 1 符文 + 通貨 -> 高階保障 crafted)
 * 8. reroll_charm (咒符重洗：重骰共享咒符袋內已鑑定咒符詞條，保留形狀與 iLvl)
 * 所有不可逆/高風險配方維持 5 秒二次確認窗與 try / finally 解鎖。
 */

import { rerollCharm, upgradeSunderCharm } from "./charms.js";
import {
  cloneItem,
  computeItemPower,
  createCraftedItemFromMagic,
  createItemFromBase,
  createMythicItem,
  isSlotCompatible,
  randomInt,
  resolveItemRequirements,
  resolveItemWeaponStats,
  rollImplicit,
  sortInventoryItems,
  weightedPick,
} from "./loot.js";
import { bumpItemVersion } from "./onlinePrep.js";
import { getRuneCount } from "./runes.js";
import { getActiveCharacter } from "./state.js";

function getIlvlSocketCap(ilvl, data) {
  for (const row of data.treasure.ilvlSocketCaps || []) {
    if (ilvl <= row.maxIlvl) return row.cap;
  }
  return 6;
}

export function createForgeController() {
  let busy = false;
  let pending = null; // { itemId, mode, extra, requestedAt, expiresAt }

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

  function findCharm(persistent, charmId) {
    const shared = getShared(persistent);
    const idx = (shared?.charmBag || []).findIndex((c) => c && c.id === charmId);
    if (idx === -1) return null;
    return { charm: shared.charmBag[idx], index: idx, shared };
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

  function canForge(persistent, targetId, mode, data, extra = {}) {
    const recipe = data.forgeRules.recipes[mode];
    if (!recipe) return { ok: false, reason: `未知鍛造模式：${mode}` };
    if (mode === "rune_upgrade") {
      return { ok: false, reason: "請前往「符文」分頁進行 3 合 1 升階或跨系轉換。" };
    }

    if (mode === "reroll_charm") {
      const locatedCharm = findCharm(persistent, targetId);
      if (!locatedCharm) return { ok: false, reason: "請先選擇共享咒符袋中的咒符（匣內咒符請先移出）。" };
      if (locatedCharm.charm.isSunder) {
        return { ok: false, reason: "破免咒符不參與一般咒符重洗，請使用「破免板升階」配方。" };
      }
      if (locatedCharm.charm.identified === false) {
        return { ok: false, reason: "請先鑑定此咒符再重洗。" };
      }
      const afford = canAfford(persistent, recipe.costs);
      if (!afford.ok) {
        const cName = data.maps.currencies.get(afford.missingCurrency)?.name || afford.missingCurrency;
        return { ok: false, reason: `材料不足：尚缺 ${cName} ×${afford.missingAmount}` };
      }
      return { ok: true, recipe, locatedCharm };
    }

    if (mode === "upgrade_sunder") {
      const locatedCharm = findCharm(persistent, targetId);
      if (!locatedCharm || !locatedCharm.charm.isSunder) {
        return { ok: false, reason: "請先選擇共享咒符袋中的破免咒符（匣內請先移出）。" };
      }
      if (locatedCharm.charm.identified === false) {
        return { ok: false, reason: "請先鑑定此破免咒符再升階。" };
      }
      const curTier = Math.max(1, Math.round(Number(locatedCharm.charm.sunderTier) || 1));
      if (curTier >= 3) {
        return { ok: false, reason: "此破免咒符已達最高階（T3 太古）。" };
      }
      const nextTierDef = data.charms?.sunderCharms?.tiers?.[String(curTier + 1)];
      const upgCost = nextTierDef?.upgradeCost;
      if (!upgCost) return { ok: false, reason: "找不到對應的升階成本設定。" };
      const runeId = extra?.runeId;
      const runeDef = runeId ? data.maps.runes?.get(runeId) : null;
      if (!runeDef || (runeDef.tier || 1) !== upgCost.runeTier) {
        return { ok: false, reason: `請先選擇 1 枚 T${upgCost.runeTier} 符文作為升階素材。` };
      }
      if (getRuneCount(persistent, runeId) < (upgCost.runeCount || 1)) {
        return { ok: false, reason: `符文「${runeDef.name}」庫存不足。` };
      }
      const afford = canAfford(persistent, upgCost.currencies);
      if (!afford.ok) {
        const cName = data.maps.currencies.get(afford.missingCurrency)?.name || afford.missingCurrency;
        return { ok: false, reason: `材料不足：尚缺 ${cName} ×${afford.missingAmount}` };
      }
      return { ok: true, recipe, locatedCharm, nextTierDef, upgCost };
    }

    const located = findItem(persistent, targetId);
    if (!located) return { ok: false, reason: "找不到目標裝備。" };
    const { item, owner } = located;
    if (item.identified === false) {
      return { ok: false, reason: "請先於背包執行「神諭鑑定」後再重鑄。" };
    }
    if (item.corrupted && !recipe.allowCorrupted) {
      return { ok: false, reason: "此裝備已被神火侵蝕或裂變鎖定，無法再重鑄。" };
    }
    if (Array.isArray(recipe.allowedRarities) && !recipe.allowedRarities.includes(item.rarity)) {
      const rarLabel = data.treasure.rarities[item.rarity]?.label || item.rarity;
      return { ok: false, reason: `${recipe.name} 無法用於「${rarLabel}」裝備。` };
    }

    if (mode === "clean" && Array.isArray(item.socketedRunes) && item.socketedRunes.length > 0) {
      return { ok: false, reason: "孔內仍有符文，請先使用「清空鑲孔」再淨化重鑄。" };
    }
    if (mode === "socket_base") {
      const base = data.maps.bases.get(item.baseId);
      if (item.ethereal) {
        return { ok: false, reason: "虛質裝備無法常規打孔（可使用任務「神鑄滿孔鑿」）。" };
      }
      if ((item.sockets || 0) > 0) {
        return { ok: false, reason: "此裝備已經有鑲孔了。" };
      }
      if (!base || (base.maxSockets || 0) <= 0) {
        return { ok: false, reason: "此裝備部位不支援鑲孔。" };
      }
    } else if (mode === "socket_punch") {
      const base = data.maps.bases.get(item.baseId);
      if (item.runecraftKind === "word" || Boolean(item.runewordId) || item.rarity === "runeword") {
        return { ok: false, reason: "已完成之符文秘鑄（神語）不可再打孔。" };
      }
      if ((owner?.socketPunches || 0) < 1) {
        return { ok: false, reason: "尚未擁有「神鑄滿孔鑿」（通關各難度第 3 章或恐懼 T1 任務取得）。" };
      }
      if ((item.sockets || 0) > 0) {
        return { ok: false, reason: "此裝備已有鑲孔。" };
      }
      if (!base || (base.maxSockets || 0) <= 0) {
        return { ok: false, reason: "此裝備部位不支援鑲孔。" };
      }
    } else if (mode === "clear_sockets") {
      const hasRunes = Array.isArray(item.socketedRunes) && item.socketedRunes.length > 0;
      const isWord = item.runecraftKind === "word" || Boolean(item.runewordId) || item.rarity === "runeword";
      if (!hasRunes && !isWord) {
        return { ok: false, reason: "此裝備孔內沒有可清除的符文或符文秘鑄（神語）。" };
      }
    } else if (mode === "upgrade_base") {
      const curTier = item.baseTier || "normal";
      const nextTier = curTier === "normal" ? "exceptional" : curTier === "exceptional" ? "elite" : null;
      if (!nextTier) {
        return { ok: false, reason: "此裝備底材已達最高階（聖品）。" };
      }
      const curBase = data.maps.bases?.get(item.baseId);
      const archClass = item.weaponClass || curBase?.weaponClass || "default";
      const nextBase =
        data.maps.basesByArchetypeTier?.get(`${item.slot}:${archClass}:${nextTier}`) ||
        data.maps.basesBySlotTier?.get(`${item.slot}:${nextTier}`);
      if (!nextBase) {
        return { ok: false, reason: "找不到可升階的對應底材。" };
      }
    } else if (mode === "craft_orange") {
      const styleId = extra?.craftStyle || "blood";
      if (!data.maps.craftStyles?.has(styleId)) {
        return { ok: false, reason: "請選擇有效的手工工藝路線。" };
      }
      const runeId = extra?.runeId;
      if (!runeId || !data.maps.runes?.has(runeId)) {
        return { ok: false, reason: "請先選擇 1 枚用來獻祭的符文。" };
      }
      if (getRuneCount(persistent, runeId) < 1) {
        return { ok: false, reason: `符文「${data.maps.runes.get(runeId)?.name || runeId}」庫存不足。` };
      }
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
      superior: Boolean(prev.superior),
      superiorPct: prev.superior ? Number(prev.superiorPct) || 0 : 0,
      sockets: prev.sockets || 0,
      canSocketCube: Boolean(prev.canSocketCube),
      identified: true,
      lineage: {
        itemUid: prev.itemUid || prev.id,
        seasonId: prev.seasonId || "offline",
        mode: prev.mode || "offline",
        origin: "forge",
        originRunId: prev.originRunId ?? null,
        tradeCount: prev.tradeCount || 0,
        maxTrades: prev.maxTrades ?? null,
        boundAccountId: prev.boundAccountId ?? null,
        escrowListingId: prev.escrowListingId ?? null,
        schemaVersion: prev.schemaVersion || 2,
        version: Math.max(1, Math.round(Number(prev.version) || 1)) + 1,
      },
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
      const activeMythics = data.maps.activeMythics.filter((m) => m.mythicTier !== "tc87");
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

  function executeSocketBase(located, data, rng) {
    const prev = located.item;
    const base = data.maps.bases.get(prev.baseId);
    const maxCap = Math.max(1, Math.min(base.maxSockets || 1, getIlvlSocketCap(prev.ilvl || 1, data)));
    const rolled = randomInt(1, maxCap, rng);
    const next = cloneItem(prev);
    next.sockets = rolled;
    next.maxSockets = base.maxSockets || rolled;
    next.socketedRunes = [];
    next.canSocketCube = false;
    next.powerScore = computeItemPower(next, data);
    return {
      outcomeId: "socket_base",
      outcomeLabel: "打孔成功",
      item: next,
      message: `已在「${next.name}」鑿開 ${rolled} 個鑲孔（上限 ${maxCap}）。`,
    };
  }

  function executeSocketPunch(located, data) {
    const prev = located.item;
    const owner = located.owner;
    const base = data.maps.bases.get(prev.baseId);
    const punchedSockets = prev.rarity === "normal" ? Math.max(1, base.maxSockets || 1) : 1;
    owner.socketPunches = Math.max(0, (owner.socketPunches || 0) - 1);
    const next = cloneItem(prev);
    next.sockets = punchedSockets;
    next.maxSockets = base.maxSockets || punchedSockets;
    next.socketedRunes = [];
    next.canSocketCube = false;
    next.powerScore = computeItemPower(next, data);
    return {
      outcomeId: "socket_punch",
      outcomeLabel: "神鑄開孔完成",
      item: next,
      message: `已消耗 1 次神鑄滿孔鑿！為「${next.name}」鑿開 ${punchedSockets} 個鑲孔（保留全部詞條與虛質）。`,
    };
  }

  function executeClearSockets(located, data) {
    const prev = located.item;
    const base = data.maps.bases.get(prev.baseId);
    const next = cloneItem(prev);
    const isWord = prev.runecraftKind === "word" || Boolean(prev.runewordId) || prev.rarity === "runeword";
    if (isWord || prev.rarity === "normal") {
      next.rarity = "normal";
      next.runecraftKind = null;
      next.craftRuneId = null;
      next.craftRuneTier = null;
      next.name = base ? base.name : prev.baseName;
      next.socketedRunes = [];
      next.runewordId = null;
      next.runewordMode = null;
      next.affixes = [];
      next.uniqueEffect = null;
      next.flavor = null;
      next.pantheon = null;
      next.identified = true;
      next.canSocketCube = false;
      next.powerScore = computeItemPower(next, data);
      return {
        outcomeId: "clear_sockets",
        outcomeLabel: "已清空鑲孔",
        item: next,
        message: `已清除所有符文／神語秘鑄，還原為 ${next.sockets} 孔灰底「${next.name}」。`,
      };
    }
    next.socketedRunes = [];
    next.powerScore = computeItemPower(next, data);
    return {
      outcomeId: "clear_sockets",
      outcomeLabel: "已清空鑲孔",
      item: next,
      message: `已清除「${next.name}」孔內符文，完整保留原有品質、詞條與 ${next.sockets} 個空孔。`,
    };
  }

  function executeUpgradeBase(located, data, rng) {
    const prev = located.item;
    const curTier = prev.baseTier || "normal";
    const nextTier = curTier === "normal" ? "exceptional" : "elite";
    const curBase = data.maps.bases.get(prev.baseId);
    const archClass = prev.weaponClass || curBase?.weaponClass || "default";
    const nextBase =
      data.maps.basesByArchetypeTier?.get(`${prev.slot}:${archClass}:${nextTier}`) ||
      data.maps.basesBySlotTier.get(`${prev.slot}:${nextTier}`);
    const next = cloneItem(prev);
    const rarityDef = data.treasure.rarities[next.rarity] || data.treasure.rarities.normal;
    const ethCfg = data.treasure.etherealConfig || { implicitMultiplier: 1.5, reqLevelReduction: 3 };
    const ethMult = next.ethereal ? ethCfg.implicitMultiplier || 1.5 : 1.0;

    next.baseId = nextBase.id;
    next.baseName = nextBase.name;
    next.baseTier = nextBase.baseTier;
    next.tierLabel = nextBase.tierLabel;
    next.maxSockets = nextBase.maxSockets || next.maxSockets || 0;
    next.reqLevel = Math.max(1, (nextBase.reqLevel || 1) - (next.ethereal ? ethCfg.reqLevelReduction || 0 : 0));
    const mythicDef = next.mythicId ? data.maps.mythics.get(next.mythicId) : null;
    const reqs = resolveItemRequirements(nextBase, next.mythicId ? mythicDef : null, next.ethereal);
    next.reqStr = reqs.reqStr;
    next.reqDex = reqs.reqDex;
    next.reqFth = reqs.reqFth;
    next.implicit = rollImplicit(nextBase, next.ilvl, rarityDef.ilvlScale ?? 1.0, ethMult, data, rng);
    if (next.slot === "weapon") {
      const wep = resolveItemWeaponStats(
        nextBase,
        null,
        next.ilvl,
        rarityDef.ilvlScale ?? 1.0,
        ethMult,
        next.superiorPct || 0,
        next.affixes
      );
      if (wep) Object.assign(next, wep);
    }
    if (!next.mythicId && !next.setPieceId) {
      next.sprite = nextBase.sprite || null;
    }
    if (next.rarity === "normal" && !next.corrupted) {
      next.name = nextBase.name;
    }
    next.powerScore = computeItemPower(next, data);
    return {
      outcomeId: "upgrade_base",
      outcomeLabel: "底材升階完成",
      item: next,
      message: `已將底材升階為「${nextBase.tierLabel}・${nextBase.name}」，詞條與虛質皆完整保留！`,
    };
  }

  function executeCraftOrange(persistent, located, extra, data, rng) {
    const shared = getShared(persistent);
    const styleDef = data.maps.craftStyles.get(extra.craftStyle || "blood");
    const runeDef = data.maps.runes.get(extra.runeId);
    shared.runes[extra.runeId] = Math.max(0, (shared.runes[extra.runeId] || 0) - 1);
    const crafted = createCraftedItemFromMagic(located.item, styleDef, data, rng, runeDef);
    const tier = crafted.craftRuneTier || runeDef.tier || 1;
    const tierCfg = data.forgeRules?.craftRuneTiers?.[String(tier)] || {};
    const multTxt = tierCfg.affixMult ? `×${tierCfg.affixMult.toFixed(2)}` : "";
    const t4Txt = tierCfg.pantheonBonus ? " ＋太初神鑄詞條" : "";
    return {
      outcomeId: "craft_orange",
      outcomeLabel: "工藝秘鑄完成",
      item: crafted,
      message: `獻祭「${runeDef.glyph} ${runeDef.name}」(T${tier}${multTxt ? ` ${multTxt}` : ""}${t4Txt}) 鑄成符文秘鑄「${crafted.name}」！`,
    };
  }

  function executeUpgradeSunder(persistent, locatedCharm, extra, upgCost, data) {
    const shared = getShared(persistent);
    const runeDef = data.maps.runes.get(extra.runeId);
    shared.runes[extra.runeId] = Math.max(0, (shared.runes[extra.runeId] || 0) - (upgCost.runeCount || 1));
    deductCosts(persistent, upgCost.currencies);
    upgradeSunderCharm(locatedCharm.charm, data);
    return {
      outcomeId: "upgrade_sunder",
      outcomeLabel: "破免板升階完成",
      message: `獻祭「${runeDef.glyph} ${runeDef.name}」，將破免板升階為「${locatedCharm.charm.name}」！`,
    };
  }

  function requestOrConfirm(persistent, targetId, mode, data, now = performance.now(), hooks = {}) {
    if (busy) {
      return { status: "BUSY", message: "鍛造爐正忙碌中，請稍候。" };
    }

    const extra = hooks.extra || {};
    const check = canForge(persistent, targetId, mode, data, extra);
    if (!check.ok) {
      if (pending && (pending.itemId === targetId || now > pending.expiresAt)) {
        pending = null;
      }
      return { status: "INVALID", message: check.reason };
    }

    const { recipe } = check;
    const isSamePending = pending && pending.itemId === targetId && pending.mode === mode;
    const isExpired = pending && now > pending.expiresAt;

    if (!isSamePending || isExpired) {
      pending = {
        itemId: targetId,
        mode,
        extra: { ...extra },
        requestedAt: now,
        expiresAt: now + (recipe.confirmWindowMs || 5000),
      };
      return {
        status: "CONFIRM_REQUIRED",
        expiredPrevious: Boolean(isSamePending && isExpired),
        itemId: targetId,
        mode,
        remainingMs: recipe.confirmWindowMs || 5000,
        expiresAt: pending.expiresAt,
        cost: mode === "upgrade_sunder" ? check.upgCost?.currencies || {} : recipe.costs,
        message:
          isSamePending && isExpired
            ? "確認時間已逾時，請再次點擊確認執行。"
            : `請於 ${(recipe.confirmWindowMs / 1000).toFixed(0)} 秒內再次點擊以確認「${recipe.name}」。`,
      };
    }

    const rng = hooks.rng || Math.random;
    const shared = getShared(persistent);
    const effectiveExtra = Object.keys(extra).length > 0 ? extra : pending.extra || {};
    busy = true;
    try {
      if (typeof hooks.beforeApply === "function") {
        hooks.beforeApply({ targetId, mode });
      }

      if (mode === "reroll_charm") {
        const { locatedCharm } = check;
        const beforeCharm = JSON.parse(JSON.stringify(locatedCharm.charm));
        deductCosts(persistent, recipe.costs);
        rerollCharm(locatedCharm.charm, data, rng);
        shared.stats.forgeCount = (shared.stats.forgeCount || 0) + 1;
        return {
          status: "SUCCESS",
          mode,
          outcomeId: "reroll_charm",
          outcomeLabel: "咒符重洗完成",
          beforeItem: beforeCharm,
          afterItem: JSON.parse(JSON.stringify(locatedCharm.charm)),
          relocatedToBag: false,
          message: `已重洗咒符為「${locatedCharm.charm.name}」！`,
        };
      }

      if (mode === "upgrade_sunder") {
        const { locatedCharm, upgCost } = check;
        const beforeCharm = JSON.parse(JSON.stringify(locatedCharm.charm));
        const res = executeUpgradeSunder(persistent, locatedCharm, effectiveExtra, upgCost, data);
        shared.stats.forgeCount = (shared.stats.forgeCount || 0) + 1;
        return {
          status: "SUCCESS",
          mode,
          outcomeId: res.outcomeId,
          outcomeLabel: res.outcomeLabel,
          beforeItem: beforeCharm,
          afterItem: JSON.parse(JSON.stringify(locatedCharm.charm)),
          relocatedToBag: false,
          message: res.message,
        };
      }

      const { located } = check;
      const beforeItem = cloneItem(located.item);
      deductCosts(persistent, recipe.costs);
      let res;
      if (mode === "hellforge") res = executeHellforge(located, recipe, data, rng);
      else if (mode === "socket_base") res = executeSocketBase(located, data, rng);
      else if (mode === "socket_punch") res = executeSocketPunch(located, data);
      else if (mode === "clear_sockets") res = executeClearSockets(located, data);
      else if (mode === "upgrade_base") res = executeUpgradeBase(located, data, rng);
      else if (mode === "craft_orange") res = executeCraftOrange(persistent, located, effectiveExtra, data, rng);
      else res = executeClean(located, recipe, data, rng);

      if (res?.item) {
        const prevVer = Math.max(1, Math.round(Number(beforeItem.version) || 1));
        res.item.itemUid = beforeItem.itemUid || beforeItem.id;
        res.item.seasonId = beforeItem.seasonId || "offline";
        res.item.mode = beforeItem.mode || "offline";
        res.item.origin = "forge";
        res.item.originRunId = beforeItem.originRunId ?? null;
        res.item.tradeCount = beforeItem.tradeCount || 0;
        res.item.maxTrades = beforeItem.maxTrades ?? null;
        res.item.boundAccountId = beforeItem.boundAccountId ?? null;
        res.item.escrowListingId = beforeItem.escrowListingId ?? null;
        res.item.schemaVersion = beforeItem.schemaVersion || 2;
        res.item.version = Math.max(prevVer + 1, Math.round(Number(res.item.version) || 1));
      }

      const { relocatedToBag } = replaceItemRef(located, res.item);
      sortInventoryItems(located.owner.bag, shared.inventorySortMode || "rarity", data);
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
    findCharm,
    canForge,
    getPending,
    cancelPending,
    isBusy,
    requestOrConfirm,
  };
}
