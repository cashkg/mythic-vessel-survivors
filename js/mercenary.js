/**
 * 機械傭兵系統（v2.0 Phase 3）：
 * - 無循環依賴（僅匯入 loot.js 的基礎消毒與符文查詢函式）
 * - 3 種可切換機械型號（重裝盾衛 / 脈衝砲手 / 星核法機）
 * - 嚴格限制 3 格裝備槽（weapon / armor / helm），支援虛質 1.5× 與符文秘鑄 50% 靈氣共享
 * - 經典陣亡退場機制：血量歸零則當局退場並立即撤除光環，回城以金幣修復（支援掛機開局自動修復）
 */

import { getSocketedRuneBonuses, isRunecraftItem, sanitizeItem, sortInventoryItems } from "./loot.js";

export const MERC_SLOTS = Object.freeze(["weapon", "armor", "helm"]);

export function createDefaultMercState(data) {
  const defaultModelId = data.mercenaries?.models?.[0]?.id || "merc_aegis";
  return {
    modelId: defaultModelId,
    dead: false,
    equipped: { weapon: null, armor: null, helm: null },
  };
}

export function sanitizeMercState(rawMerc, data, usedIds = new Set()) {
  const fallback = createDefaultMercState(data);
  if (!rawMerc || typeof rawMerc !== "object") return fallback;

  const modelId = data.maps.mercenaries?.has(rawMerc.modelId) ? rawMerc.modelId : fallback.modelId;
  const dead = Boolean(rawMerc.dead);
  const equipped = { weapon: null, armor: null, helm: null };

  if (rawMerc.equipped && typeof rawMerc.equipped === "object") {
    for (const slot of MERC_SLOTS) {
      const cleaned = sanitizeItem(rawMerc.equipped[slot], data);
      if (cleaned && cleaned.slot === slot && !usedIds.has(cleaned.id)) {
        equipped[slot] = cleaned;
        usedIds.add(cleaned.id);
      }
    }
  }
  return { modelId, dead, equipped };
}

export function getMercModel(char, data) {
  const mId = char?.merc?.modelId;
  return data.maps.mercenaries?.get(mId) || data.mercenaries?.models?.[0] || null;
}

export function getMercRepairCost(char, data) {
  const cfg = data.mercenaries || {};
  const base = cfg.repairCostBase ?? 60;
  const perLvl = cfg.repairCostPerLevel ?? 25;
  const lvl = Math.max(1, Math.round(char?.level || 1));
  return Math.round(base + (lvl - 1) * perLvl);
}

export function switchMercModel(char, modelId, data) {
  if (!char) return { ok: false, message: "找不到目前角色。" };
  const model = data.maps.mercenaries?.get(modelId);
  if (!model) return { ok: false, message: "無效的機械傭兵型號。" };
  if (!char.merc) char.merc = createDefaultMercState(data);
  if (char.merc.modelId === modelId) {
    return { ok: true, model, message: `目前已部署「${model.name}」。` };
  }
  char.merc.modelId = modelId;
  return { ok: true, model, message: `已切換機械傭兵為「${model.name}」（裝備完整保留）！` };
}

export function repairMercenary(persistent, char, data) {
  if (!char || !persistent?.shared) return { ok: false, message: "找不到角色或共享倉庫。" };
  if (!char.merc) char.merc = createDefaultMercState(data);
  if (!char.merc.dead) {
    return { ok: false, message: "機械傭兵目前運作正常，無需修復。" };
  }
  const cost = getMercRepairCost(char, data);
  const gold = persistent.shared.currencies?.gold || 0;
  if (gold < cost) {
    return { ok: false, cost, message: `金幣不足以修復傭兵（需要 ${cost}，目前 ${gold}）。` };
  }
  persistent.shared.currencies.gold = gold - cost;
  char.merc.dead = false;
  return { ok: true, cost, message: `已耗費 ${cost} 金幣修復機械傭兵，光環重新啟動！` };
}

export function equipItemToMerc(persistent, char, itemId, data) {
  if (!char || !itemId) return { ok: false, message: "找不到目標裝備。" };
  if (!char.merc) char.merc = createDefaultMercState(data);
  const idx = (char.bag || []).findIndex((it) => it && it.id === itemId);
  if (idx === -1) return { ok: false, message: "角色背包中找不到此裝備。" };
  const candidate = char.bag[idx];
  if (candidate.identified === false) {
    return { ok: false, message: "請先鑑定此裝備再交給傭兵穿戴。" };
  }
  if (!MERC_SLOTS.includes(candidate.slot)) {
    return { ok: false, message: "機械傭兵僅能穿戴「武器／法衣／頭冠」三種裝備。" };
  }
  const targetSlot = candidate.slot;
  char.bag.splice(idx, 1);
  const prev = char.merc.equipped[targetSlot];
  char.merc.equipped[targetSlot] = candidate;
  if (prev) char.bag.unshift(prev);
  sortInventoryItems(char.bag, persistent?.shared?.inventorySortMode || "rarity", data);
  return { ok: true, slot: targetSlot, item: candidate, previous: prev || null, message: `已為機械傭兵裝備「${candidate.name}」。` };
}

export function unequipItemFromMerc(persistent, char, slot, data) {
  if (!char || !MERC_SLOTS.includes(slot)) {
    return { ok: false, message: "無效的傭兵裝備槽位。" };
  }
  if (!char.merc?.equipped?.[slot]) {
    return { ok: false, message: "該槽位目前未穿戴裝備。" };
  }
  const bagCap = data.vessels.characterProgression?.characterBagCapacity ?? data.vessels.progression.bagCapacity;
  if ((char.bag || []).length >= bagCap) {
    return { ok: false, message: `角色背包已滿（上限 ${bagCap}）。` };
  }
  const prev = char.merc.equipped[slot];
  char.merc.equipped[slot] = null;
  char.bag.unshift(prev);
  sortInventoryItems(char.bag, persistent?.shared?.inventorySortMode || "rarity", data);
  return { ok: true, slot, item: prev, message: `已卸下傭兵裝備「${prev.name}」。` };
}

export function computeMercStats(char, data) {
  const model = getMercModel(char, data);
  const level = Math.max(1, Math.round(char?.level || 1));
  const lvlDelta = level - 1;

  const stats = {
    level,
    model,
    element: model?.element || "physical",
    maxHp: (model?.baseHp ?? 240) + lvlDelta * (model?.hpPerLevel ?? 30),
    hpRegen: 2.0 + lvlDelta * 0.25,
    armor: (model?.baseArmor ?? 20) + lvlDelta * (model?.armorPerLevel ?? 2.2),
    damage: (model?.baseDmg ?? 24) + lvlDelta * (model?.dmgPerLevel ?? 4.0),
    damagePct: 0,
    attackSpeedPct: 0,
    critChance: 0.08,
    critDamage: 1.6,
    lifeLeechPct: 0.02,
    damageReductionPct: 0,
    bossDamagePct: 0,
    moveSpeed: model?.moveSpeed ?? 220,
    attackRange: model?.attackRange ?? 120,
    attackCooldownBase: model?.attackCooldown ?? 1.0,
    projectileSpeed: model?.projectileSpeed ?? 0,
    aoeRadius: model?.aoeRadius ?? 0,
    runewordCount: 0,
    etherealCount: 0,
    specialEffects: {},
  };

  const add = (statKey, val) => {
    const v = Number(val) || 0;
    if (statKey === "maxHp") stats.maxHp += v;
    else if (statKey === "hpRegen") stats.hpRegen += v;
    else if (statKey === "armor") stats.armor += v;
    else if (statKey === "damagePct") stats.damagePct += v;
    else if (statKey === "attackSpeedPct") stats.attackSpeedPct += v;
    else if (statKey === "critChance") stats.critChance += v;
    else if (statKey === "critDamage") stats.critDamage += v;
    else if (statKey === "lifeLeechPct") stats.lifeLeechPct += v;
    else if (statKey === "damageReductionPct") stats.damageReductionPct += v;
    else if (statKey === "bossDamagePct") stats.bossDamagePct += v;
    else if (statKey === "moveSpeed") stats.moveSpeed += v * 0.5;
  };

  for (const slot of MERC_SLOTS) {
    const item = char?.merc?.equipped?.[slot];
    if (!item || item.identified === false) continue;
    if (item.ethereal) stats.etherealCount += 1;
    if (isRunecraftItem(item)) stats.runewordCount += 1;
    if (item.implicit) add(item.implicit.stat, item.implicit.value);
    for (const af of item.affixes || []) add(af.stat, af.value);
    for (const rb of getSocketedRuneBonuses(item, data)) add(rb.stat, rb.value);
    if (item.corruption) add(item.corruption.stat, item.corruption.value);
    if (item.uniqueEffect?.specialEffects) {
      for (const [k, raw] of Object.entries(item.uniqueEffect.specialEffects)) {
        const val = Number(raw);
        if (!Number.isFinite(val)) continue;
        if (k === "mercDamageReductionSelf") {
          stats.damageReductionPct += val;
        } else if (k === "mercRunewordSharePct" || k === "wardenBossDr" || k === "skybreakerShieldBreak" || k === "verdictShieldBreak" || k === "verdictExecutePct" || k === "reaperVulnerablePct" || k === "reaperArmorShred" || k === "soulVisageDmgWeaken") {
          stats.specialEffects[k] = Math.max(stats.specialEffects[k] || 0, val);
        } else {
          stats.specialEffects[k] = (stats.specialEffects[k] || 0) + val;
        }
      }
    }
  }

  stats.maxHp = Math.max(50, Math.round(stats.maxHp));
  stats.armor = Math.max(0, Math.round(stats.armor));
  stats.damage = Math.max(5, Math.round(stats.damage * (1 + Math.max(0, stats.damagePct))));
  stats.attackCooldown = Math.max(0.28, stats.attackCooldownBase / (1 + Math.max(0, stats.attackSpeedPct)));
  stats.critChance = Math.min(0.75, Math.max(0, stats.critChance));
  stats.lifeLeechPct = Math.min(0.25, Math.max(0, stats.lifeLeechPct));
  stats.damageReductionPct = Math.min(0.75, Math.max(0, stats.damageReductionPct));
  return stats;
}

export function collectMercAuraBonuses(char, run, data) {
  const model = getMercModel(char, data);
  const alive = run ? Boolean(run.merc && run.merc.alive) : Boolean(char?.merc && !char.merc.dead);
  const defaultRatio = data.mercenaries?.runewordAuraShareRatio ?? 0.5;
  let ratio = defaultRatio;
  for (const slot of MERC_SLOTS) {
    const it = char?.merc?.equipped?.[slot];
    const override = it?.identified !== false ? Number(it?.uniqueEffect?.specialEffects?.mercRunewordSharePct) : 0;
    if (override > ratio) ratio = override;
  }

  const result = {
    active: alive && Boolean(model),
    dead: Boolean(char?.merc?.dead),
    modelId: model?.id || null,
    modelName: model?.name || "",
    modelAuraName: model?.aura?.name || "",
    modelAuraDesc: model?.aura?.description || "",
    runewordShareRatio: ratio,
    runewordAuraCount: 0,
    runewordNames: [],
    bonuses: {},
    pantheonDamageBonus: {},
    special: {
      extraOrbitCount: 0,
      orbitSpeedBonus: 0,
      burstEchoChance: 0,
    },
  };

  if (!result.active || !model) return result;

  const level = Math.max(1, Math.round(char?.level || 1));
  const lvlDelta = level - 1;
  const addBonus = (k, v) => {
    const val = Number(v) || 0;
    if (val === 0) return;
    result.bonuses[k] = (result.bonuses[k] || 0) + val;
  };

  // 1. 機體內建靈氣（100% 套用給導體）
  if (model.aura) {
    for (const [k, v] of Object.entries(model.aura.base || {})) addBonus(k, v);
    for (const [k, v] of Object.entries(model.aura.perLevel || {})) addBonus(k, v * lvlDelta);
  }

  // 2. 傭兵穿戴符文秘鑄（神語／工藝皆適用）靈氣共享（預設 50%，裝備神機共振核刃提升至 75%）
  for (const slot of MERC_SLOTS) {
    const item = char?.merc?.equipped?.[slot];
    if (!item || item.identified === false || !isRunecraftItem(item)) continue;
    result.runewordAuraCount += 1;
    result.runewordNames.push(item.name);

    for (const af of item.affixes || []) {
      const stat = af.stat;
      const val = Number(af.value) || 0;
      if (val <= 0) continue;
      if (stat === "allSkillLevel") {
        addBonus("allSkillLevel", Math.max(1, Math.round(val * ratio)));
      } else if (stat.endsWith("SkillLevel")) {
        const sharedSkill = Math.floor(val * ratio);
        if (sharedSkill > 0) addBonus(stat, sharedSkill);
      } else {
        const meta = data.affixes?.statLabels?.[stat];
        const sharedVal =
          meta?.format === "int"
            ? Math.round(val * ratio)
            : meta?.format === "pct"
            ? Number((val * ratio).toFixed(3))
            : Number((val * ratio).toFixed(2));
        addBonus(stat, sharedVal);
      }
    }

    if (item.uniqueEffect) {
      if (item.uniqueEffect.burstEchoChance) {
        result.special.burstEchoChance += item.uniqueEffect.burstEchoChance * ratio;
      }
      if (item.uniqueEffect.orbitSpeedBonus) {
        result.special.orbitSpeedBonus += item.uniqueEffect.orbitSpeedBonus * ratio;
      }
      if (item.uniqueEffect.extraOrbitCount) {
        result.special.extraOrbitCount += Math.min(1, Math.max(0, Math.round(item.uniqueEffect.extraOrbitCount * ratio)));
      }
      if (item.uniqueEffect.pantheonDamageBonus) {
        for (const [pId, bonus] of Object.entries(item.uniqueEffect.pantheonDamageBonus)) {
          result.pantheonDamageBonus[pId] = (result.pantheonDamageBonus[pId] || 0) + bonus * ratio;
        }
      }
    }
  }

  return result;
}
