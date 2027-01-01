/**
 * 掉落與裝備生成系統（v2.0）：
 * - 6 層品質（白/灰底材、秘法藍、珍稀黃、鍛造手工橙、神系套裝綠、暗金神話）
 * - 三階底材（凡品/靈品/聖品）、虛質（無耐久，固有數值 x1.5 且不可常規打孔）、原生鑲孔
 * - 藍裝獨享 magicOnly 頂尖單詞綴（如 +3 單神系技能 / +38% 神力傷害 / +48% MF）
 * - 未鑑定掉落機制（藍/黃/綠/暗金預設 unidentified，回城一鍵神諭鑑定揭曉）
 */

import { createCharmDrop } from "./charms.js";
import { buildItemLineage, generateItemUid } from "./onlinePrep.js";
import { getRuneSocketBonus, rollRuneDrop } from "./runes.js";

let uidCounter = 0;

export function generateUid(prefix = "itm") {
  uidCounter += 1;
  return `${prefix}_${Date.now().toString(36)}_${uidCounter.toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

export function randomFloat(min, max, rng = Math.random) {
  return min + (max - min) * rng();
}

export function randomInt(min, max, rng = Math.random) {
  const lo = Math.ceil(Math.min(min, max));
  const hi = Math.floor(Math.max(min, max));
  return lo + Math.floor(rng() * (hi - lo + 1));
}

export function weightedPick(list, weightFn = (x) => x.weight, rng = Math.random) {
  let total = 0;
  for (const item of list) {
    const w = Math.max(0, Number(weightFn(item)) || 0);
    total += w;
  }
  if (total <= 0) return null;
  let roll = rng() * total;
  for (const item of list) {
    const w = Math.max(0, Number(weightFn(item)) || 0);
    if (w <= 0) continue;
    roll -= w;
    if (roll <= 0) return item;
  }
  return list[list.length - 1] || null;
}

export function isSlotCompatible(itemSlot, equipSlotId) {
  if (!itemSlot || !equipSlotId) return false;
  if (itemSlot === equipSlotId) return true;
  if (itemSlot === "ring" && (equipSlotId === "ring1" || equipSlotId === "ring2")) return true;
  return false;
}

export function isGrayBaseItem(item) {
  return Boolean(item && item.rarity === "normal" && ((item.sockets || 0) > 0 || item.ethereal || item.superior));
}

export function isRunecraftItem(item) {
  return Boolean(
    item &&
      (item.rarity === "runecraft" ||
        item.rarity === "runeword" ||
        item.rarity === "crafted")
  );
}

export function getRunecraftKind(item) {
  if (!item) return null;
  if (item.runecraftKind === "word" || Boolean(item.runewordId) || item.rarity === "runeword") {
    return "word";
  }
  if (item.runecraftKind === "craft" || Boolean(item.craftedStyle) || item.rarity === "crafted") {
    return "craft";
  }
  return item.rarity === "runecraft" ? "craft" : null;
}

export function isHighTierItem(item) {
  return Boolean(
    item &&
      (item.rarity === "set" ||
        item.rarity === "mythic" ||
        isRunecraftItem(item))
  );
}

export function getSocketedRuneBonuses(item, data) {
  if (!item || !Array.isArray(item.socketedRunes) || item.socketedRunes.length === 0) return [];
  const bonuses = [];
  for (const rid of item.socketedRunes) {
    const b = getRuneSocketBonus(rid, item.slot, data);
    if (b) bonuses.push(b);
  }
  return bonuses;
}

export function identifyItem(item) {
  if (!item || item.identified) return false;
  item.identified = true;
  return true;
}

export function getStatMeta(statKey, data) {
  return data.affixes.statLabels[statKey] || { label: statKey, format: "flat", powerWeight: 1 };
}

export function getStatLabel(statKey, data) {
  return getStatMeta(statKey, data).label;
}

export function formatStatValue(statKey, value, data) {
  const meta = getStatMeta(statKey, data);
  const num = Number(value) || 0;
  if (meta.format === "pct") {
    return `${num >= 0 ? "+" : ""}${(num * 100).toFixed(Math.abs(num % 0.01) < 0.0005 ? 0 : 1)}%`;
  }
  if (meta.format === "int") {
    return `${num >= 0 ? "+" : ""}${Math.round(num)}`;
  }
  const rounded = Math.abs(num - Math.round(num)) < 0.05 ? Math.round(num) : Number(num.toFixed(1));
  return `${rounded >= 0 ? "+" : ""}${rounded}`;
}

export function cloneItem(item) {
  if (!item) return null;
  return JSON.parse(JSON.stringify(item));
}

function roundStatValue(statKey, rawValue, data) {
  const meta = getStatMeta(statKey, data);
  if (meta.format === "int") return Math.round(rawValue);
  if (meta.format === "pct") return Number(rawValue.toFixed(3));
  return Number(rawValue.toFixed(1));
}

export function resolveItemRequirements(base, overrideDef = null, ethereal = false) {
  const rawStr = Math.max(0, Math.round(Number(overrideDef?.reqStr ?? base?.reqStr ?? 0) || 0));
  const rawDex = Math.max(0, Math.round(Number(overrideDef?.reqDex ?? base?.reqDex ?? 0) || 0));
  const rawFth = Math.max(0, Math.round(Number(overrideDef?.reqFth ?? base?.reqFth ?? 0) || 0));
  const ethScale = ethereal ? 0.85 : 1.0;
  return {
    reqStr: Math.floor(rawStr * ethScale),
    reqDex: Math.floor(rawDex * ethScale),
    reqFth: Math.floor(rawFth * ethScale),
  };
}

export function resolveItemWeaponStats(base, overrideDef = null, ilvl = 1, ilvlScale = 1.0, etherealMult = 1.0, superiorPct = 0, affixes = null) {
  if (!base || base.slot !== "weapon") return null;
  let flatBonus = 0;
  if (Array.isArray(affixes)) {
    for (const af of affixes) {
      if (af?.stat === "weaponFlatDmg" && Number.isFinite(Number(af.value))) {
        flatBonus += Number(af.value);
      }
    }
  }
  const hasOverrideDmg =
    overrideDef &&
    Number.isFinite(Number(overrideDef.minDmg)) &&
    Number.isFinite(Number(overrideDef.maxDmg));
  let minDmg = 0;
  let maxDmg = 0;
  if (hasOverrideDmg) {
    minDmg = Math.max(1, Math.round(Number(overrideDef.minDmg) * etherealMult + flatBonus));
    maxDmg = Math.max(minDmg + 1, Math.round(Number(overrideDef.maxDmg) * etherealMult + flatBonus));
  } else {
    const baseMin = Math.max(1, Number(base.minDmg) || 8);
    const baseMax = Math.max(baseMin + 1, Number(base.maxDmg) || 14);
    const lvFactor = 1 + Math.max(0, (Number(ilvl) || 1) - (Number(base.minIlvl) || 1)) * 0.012;
    const scale = lvFactor * Math.min(1.28, Number(ilvlScale) || 1.0) * (Number(etherealMult) || 1.0) * (1 + Math.max(0, Number(superiorPct) || 0));
    minDmg = Math.max(1, Math.round(baseMin * scale + flatBonus));
    maxDmg = Math.max(minDmg + 1, Math.round(baseMax * scale + flatBonus));
  }
  const attackSpeed = Number((Number(overrideDef?.attackSpeed ?? base.attackSpeed) || 1.25).toFixed(2));
  const reach = Math.max(60, Math.round(Number(overrideDef?.reach ?? base.reach) || 108));
  const cleaveArc = Math.max(16, Math.round(Number(overrideDef?.cleaveArc ?? base.cleaveArc) || 120));
  const weaponClass = String(overrideDef?.weaponClass ?? base.weaponClass ?? "blade");
  const hitBehavior = String(overrideDef?.hitBehavior ?? base.hitBehavior ?? "cleave");
  return { weaponClass, hitBehavior, minDmg, maxDmg, attackSpeed, reach, cleaveArc };
}

export function computeItemPower(item, data) {
  if (!item) return 0;
  let score = 0;
  const add = (stat, val) => {
    const meta = getStatMeta(stat, data);
    score += (Number(val) || 0) * (meta.powerWeight ?? 1);
  };
  if (item.implicit) add(item.implicit.stat, item.implicit.value);
  for (const af of item.affixes || []) add(af.stat, af.value);
  for (const rb of getSocketedRuneBonuses(item, data)) add(rb.stat, rb.value);
  if (item.corruption) add(item.corruption.stat, item.corruption.value);
  if (item.slot === "weapon" && Number.isFinite(Number(item.minDmg)) && Number.isFinite(Number(item.maxDmg))) {
    const avg = (Number(item.minDmg) + Number(item.maxDmg)) * 0.5;
    const aspd = Number(item.attackSpeed) || 1.2;
    score += avg * aspd * 0.35;
  }
  if (item.sockets > 0 && item.rarity === "normal") score += item.sockets * 6;
  if (item.uniqueEffect) {
    if (item.uniqueEffect.burstEchoChance) score += item.uniqueEffect.burstEchoChance * 120;
    if (item.uniqueEffect.extraOrbitCount) score += item.uniqueEffect.extraOrbitCount * 80;
    if (item.uniqueEffect.orbitSpeedBonus) score += item.uniqueEffect.orbitSpeedBonus * 90;
    if (item.uniqueEffect.pantheonDamageBonus) {
      for (const v of Object.values(item.uniqueEffect.pantheonDamageBonus)) {
        score += v * 140;
      }
    }
  }
  return Math.max(0, Math.round(score));
}

function getSocketCapForIlvl(base, ilvl, data) {
  const baseMax = Math.max(0, Math.round(base.maxSockets || 0));
  if (baseMax <= 0) return 0;
  const caps = data.treasure.ilvlSocketCaps || [{ maxIlvl: 999, cap: baseMax }];
  let ilvlCap = baseMax;
  for (const rule of caps) {
    if (ilvl <= rule.maxIlvl) {
      ilvlCap = rule.cap;
      break;
    }
  }
  return Math.max(0, Math.min(baseMax, ilvlCap));
}

export function rollBaseSockets(base, ilvl, ethereal, data, rng = Math.random) {
  const maxSock = getSocketCapForIlvl(base, ilvl, data);
  if (maxSock <= 0) return 0;
  const cfg = data.treasure.socketDropConfig || { normalSocketChance: 0.35, etherealSocketChance: 0.45 };
  const chance = ethereal ? cfg.etherealSocketChance : cfg.normalSocketChance;
  if (rng() >= chance) return 0;
  return randomInt(1, maxSock, rng);
}

export function rollImplicit(base, ilvl, ilvlScale, etherealMult, data, rng = Math.random, superiorPct = 0) {
  const imp = base.implicit;
  const raw = randomFloat(imp.min, imp.max, rng) + (imp.perIlvl || 0) * Math.max(0, ilvl - 1);
  const supMult = 1 + Math.max(0, Number(superiorPct) || 0);
  return {
    stat: imp.stat,
    value: roundStatValue(imp.stat, raw * ilvlScale * etherealMult * supMult, data),
  };
}

function pickAffixFromPool(pool, slot, effectiveIlvl, usedGroups, rarity, rng) {
  const eligible = pool.filter(
    (af) =>
      af.enabled !== false &&
      af.weight > 0 &&
      af.minIlvl <= effectiveIlvl &&
      af.slots.includes(slot) &&
      !usedGroups.has(af.group) &&
      (!af.magicOnly || rarity === "magic")
  );
  if (eligible.length === 0) return null;
  return weightedPick(eligible, (a) => a.weight, rng);
}

function buildAffixInstance(def, kind, ilvlScale, data, rng, rollFloorRatio = 0) {
  const lo = rollFloorRatio > 0 ? def.min + (def.max - def.min) * Math.min(0.99, rollFloorRatio) : def.min;
  const raw = randomFloat(lo, def.max, rng) * ilvlScale;
  const inst = {
    id: def.id,
    name: def.name,
    kind,
    tier: def.tier,
    group: def.group,
    stat: def.stat,
    value: roundStatValue(def.stat, raw, data),
  };
  if (def.pantheonTag) inst.pantheonTag = def.pantheonTag;
  if (def.magicOnly) inst.magicOnly = true;
  return inst;
}

export function createItemFromBase(baseId, ilvl, rarity, data, options = {}) {
  const rng = options.rng || Math.random;
  const base = data.maps.bases.get(baseId);
  if (!base) {
    throw new Error(`找不到裝備底材：${baseId}`);
  }
  const safeIlvl = Math.max(1, Math.round(ilvl || 1));
  const rarityDef = data.treasure.rarities[rarity] || data.treasure.rarities.normal;
  const ilvlScale = rarityDef.ilvlScale ?? 1.0;

  const ethCfg = data.treasure.etherealConfig || { dropChance: 0.055, implicitMultiplier: 1.5, reqLevelReduction: 3, canSocketCube: false };
  const ethereal =
    options.ethereal !== undefined
      ? Boolean(options.ethereal)
      : rarity !== "crafted" && options.allowEthereal !== false && rng() < ethCfg.dropChance;
  const etherealMult = ethereal ? ethCfg.implicitMultiplier : 1.0;
  const reqLevel = Math.max(1, (base.reqLevel || 1) - (ethereal ? ethCfg.reqLevelReduction || 0 : 0));

  const supCfg = data.treasure.superiorConfig || { minBonusPct: 0.05, maxBonusPct: 0.15, label: "超強" };
  const superior = rarityDef.id === "normal" && Boolean(options.superior);
  const superiorPct = superior
    ? options.superiorPct !== undefined
      ? Math.max(0, Math.min(supCfg.maxBonusPct ?? 0.15, Number(options.superiorPct) || 0))
      : Math.round(randomFloat(supCfg.minBonusPct ?? 0.05, supCfg.maxBonusPct ?? 0.15, rng) * 100) / 100
    : 0;

  const maxSockets = Math.max(0, Math.round(base.maxSockets || 0));
  let sockets = 0;
  if (options.sockets !== undefined) {
    sockets = Math.max(0, Math.min(maxSockets, Math.round(options.sockets)));
  } else if (rarityDef.id === "normal") {
    sockets = rollBaseSockets(base, safeIlvl, ethereal, data, rng);
  }
  const canSocketCube = options.canSocketCube !== undefined ? Boolean(options.canSocketCube) : rarityDef.id === "normal" && !ethereal && sockets === 0 && maxSockets > 0;

  const failCfg = data.treasure.failedUniqueConfig || { minAffixes: 4, maxAffixes: 6, rollFloorRatio: 0.7, tagLabel: "凝輝失敗品" };
  const failedUnique = rarityDef.id === "rare" && Boolean(options.failedUnique);
  const rollFloorRatio = failedUnique ? (failCfg.rollFloorRatio ?? 0.7) : (options.rollFloorRatio || 0);

  const minAffixes = failedUnique ? (failCfg.minAffixes ?? 4) : (options.minAffixCount ?? rarityDef.affixMin);
  const maxAffixes = failedUnique
    ? Math.max(minAffixes, failCfg.maxAffixes ?? 6)
    : Math.max(minAffixes, options.maxAffixCount ?? rarityDef.affixMax);
  const affixTarget = maxAffixes <= 0 ? 0 : randomInt(minAffixes, maxAffixes, rng);

  const effectiveIlvl = safeIlvl + (options.tierFloorBonus || 0);
  const usedGroups = new Set();
  const affixes = [];
  let prefixCount = 0;
  let suffixCount = 0;
  const maxPrefix = rarityDef.maxPrefix ?? (rarity === "magic" ? 1 : 3);
  const maxSuffix = rarityDef.maxSuffix ?? (rarity === "magic" ? 1 : 3);

  for (let i = 0; i < affixTarget; i++) {
    const canPre = prefixCount < maxPrefix;
    const canSuf = suffixCount < maxSuffix;
    if (!canPre && !canSuf) break;
    let tryPrefixFirst = rng() < 0.5;
    if (canPre && !canSuf) tryPrefixFirst = true;
    if (!canPre && canSuf) tryPrefixFirst = false;

    const firstKind = tryPrefixFirst ? "prefix" : "suffix";
    const secondKind = tryPrefixFirst ? "suffix" : "prefix";

    let picked = null;
    let chosenKind = firstKind;

    const firstPool = firstKind === "prefix" ? data.affixes.prefixes : data.affixes.suffixes;
    picked = pickAffixFromPool(firstPool, base.slot, effectiveIlvl, usedGroups, rarityDef.id, rng);

    if (!picked && ((secondKind === "prefix" && canPre) || (secondKind === "suffix" && canSuf))) {
      const secondPool = secondKind === "prefix" ? data.affixes.prefixes : data.affixes.suffixes;
      picked = pickAffixFromPool(secondPool, base.slot, effectiveIlvl, usedGroups, rarityDef.id, rng);
      chosenKind = secondKind;
    }

    if (!picked) break;
    usedGroups.add(picked.group);
    if (chosenKind === "prefix") prefixCount += 1;
    else suffixCount += 1;
    affixes.push(buildAffixInstance(picked, chosenKind, 1, data, rng, rollFloorRatio));
  }

  let name = base.name;
  if (superior) {
    name = `${supCfg.label || "超強"}・${base.name}`;
  } else if (rarityDef.id === "magic") {
    const pre = affixes.find((a) => a.kind === "prefix");
    const suf = affixes.find((a) => a.kind === "suffix");
    name = `${pre ? pre.name + "之" : ""}${base.name}${suf ? "・" + suf.name : ""}`;
  } else if (rarityDef.id === "rare") {
    const tp = data.affixes.rareTitlePrefixes;
    const ts = data.affixes.rareTitleSuffixes;
    const pName = tp[randomInt(0, tp.length - 1, rng)];
    const sName = ts[randomInt(0, ts.length - 1, rng)];
    name = `${pName}${sName}`;
  }

  const identified = options.identified !== undefined ? Boolean(options.identified) : !rarityDef.needsIdentify;

  const id = options.preserveId || generateUid("itm");
  const item = {
    id,
    ...buildItemLineage(
      {
        ...(options.lineage || {}),
        origin: options.origin || options.lineage?.origin || "drop",
        originRunId: options.originRunId ?? options.lineage?.originRunId ?? null,
      },
      id
    ),
    baseId: base.id,
    baseName: base.name,
    baseTier: base.baseTier || "normal",
    tierLabel: base.tierLabel || "凡品",
    name,
    slot: base.slot,
    icon: base.icon,
    sprite: base.sprite || null,
    rarity: rarityDef.id,
    ilvl: safeIlvl,
    reqLevel,
    ...resolveItemRequirements(base, null, ethereal),
    ...(resolveItemWeaponStats(base, null, safeIlvl, ilvlScale, etherealMult, superiorPct, affixes) || {}),
    ethereal,
    superior,
    superiorPct,
    failedUnique,
    sockets,
    maxSockets,
    canSocketCube,
    identified,
    implicit: rollImplicit(base, safeIlvl, ilvlScale, etherealMult, data, rng, superiorPct),
    affixes,
    corrupted: false,
    corruption: null,
    mythicId: null,
    setId: null,
    setPieceId: null,
    setName: null,
    socketedRunes: [],
    runewordId: null,
    runewordMode: null,
    craftedStyle: null,
    pantheon: null,
    uniqueEffect: null,
    flavor: failedUnique ? `✦ ${failCfg.tagLabel || "凝輝失敗品"}（暗金檢定降級・高數值珍稀）` : null,
  };
  item.powerScore = computeItemPower(item, data);
  return item;
}

export function createSetItem(pieceId, ilvl, data, options = {}) {
  const rng = options.rng || Math.random;
  const piece = data.maps.setPiecesById.get(pieceId);
  if (!piece) throw new Error(`找不到套裝部位：${pieceId}`);
  const base = data.maps.bases.get(piece.baseId);
  if (!base) throw new Error(`套裝部位 ${pieceId} 參照不存在底材：${piece.baseId}`);

  const safeIlvl = Math.max(piece.minIlvl || 1, Math.round(ilvl || 1));
  const rarityDef = data.treasure.rarities.set;
  const ilvlScale = rarityDef?.ilvlScale ?? 1.16;
  const ethCfg = data.treasure.etherealConfig || { dropChance: 0.055, implicitMultiplier: 1.5, reqLevelReduction: 3 };
  const ethereal =
    options.ethereal !== undefined
      ? Boolean(options.ethereal)
      : options.allowEthereal !== false && rng() < ethCfg.dropChance;
  const etherealMult = ethereal ? ethCfg.implicitMultiplier : 1.0;

  const id = options.preserveId || generateUid("set");
  const item = {
    id,
    ...buildItemLineage(
      {
        ...(options.lineage || {}),
        origin: options.origin || options.lineage?.origin || "drop",
        originRunId: options.originRunId ?? options.lineage?.originRunId ?? null,
      },
      id
    ),
    baseId: base.id,
    baseName: base.name,
    baseTier: base.baseTier || "normal",
    tierLabel: base.tierLabel || "凡品",
    name: piece.name,
    slot: piece.slot || base.slot,
    icon: base.icon,
    sprite: piece.sprite || base.sprite || null,
    rarity: "set",
    ilvl: safeIlvl,
    reqLevel: Math.max(1, (base.reqLevel || 1) - (ethereal ? ethCfg.reqLevelReduction || 0 : 0)),
    ethereal,
    sockets: 0,
    maxSockets: base.maxSockets || 0,
    canSocketCube: false,
    identified: options.identified !== undefined ? Boolean(options.identified) : !rarityDef?.needsIdentify,
    implicit: rollImplicit(base, safeIlvl, ilvlScale, etherealMult, data, rng),
    affixes: (piece.fixedAffixes || []).map((af) => ({
      ...af,
      kind: "set",
      group: af.stat,
    })),
    corrupted: false,
    corruption: null,
    mythicId: null,
    setId: piece.setId,
    setPieceId: piece.id,
    setName: piece.setName,
    socketedRunes: [],
    runewordId: null,
    runewordMode: null,
    craftedStyle: null,
    pantheon: piece.pantheon || null,
    uniqueEffect: null,
    flavor: piece.flavor || "",
  };
  item.powerScore = computeItemPower(item, data);
  return item;
}

export function computeMythicPerfection(affixes) {
  let sumRatio = 0;
  let varCount = 0;
  let allMax = true;
  for (const af of affixes || []) {
    if (Number.isFinite(af.rollMin) && Number.isFinite(af.rollMax) && af.rollMax > af.rollMin) {
      const ratio = Math.max(0, Math.min(1, (af.value - af.rollMin) / (af.rollMax - af.rollMin)));
      sumRatio += ratio;
      varCount += 1;
      if (af.value < af.rollMax - 1e-6) allMax = false;
    }
  }
  return {
    perfectionPct: varCount > 0 ? Math.round((sumRatio / varCount) * 100) : null,
    isPerfectRoll: varCount > 0 && allMax,
  };
}

export const LEGACY_MYTHIC_ID_MAP = Object.freeze({
  // Normal (14) — exact same-slot mapping
  mythic_n_frost_fang: "mythic_r_damascus_blade", // weapon
  mythic_n_dawn_lamp: "mythic_r_alexandria_lamp", // offhand
  mythic_n_wanderer_hood: "mythic_r_silkroad_hood", // helm
  mythic_n_ironbark_coat: "mythic_r_gopher_armor", // armor
  mythic_n_ember_grips: "mythic_greek_midas_gloves", // gloves
  mythic_n_blood_grips: "mythic_r_sumer_gauntlets", // gloves
  mythic_n_gale_wrap: "mythic_goe_baghdad_battery", // belt
  mythic_n_gold_sash: "mythic_r_phoenician_sash", // belt
  mythic_n_swift_sandals: "mythic_greek_hermes_sandals", // boots
  mythic_n_fortune_boots: "mythic_r_nazca_boots", // boots
  mythic_n_oak_charm: "mythic_egypt_khepri_scarab", // amulet
  mythic_n_spark_pendant: "mythic_east_heshi_bi", // amulet
  mythic_n_leech_band: "mythic_ind_cintamani", // ring
  mythic_n_frost_loop: "mythic_norse_draupnir", // ring
  // Exceptional pantheon (16) — exact same-slot mapping
  mythic_valhalla_heart: "mythic_norse_tyr_blade", // weapon
  mythic_bifrost_amulet: "mythic_norse_brisingamen", // amulet
  mythic_kunlun_mirror: "mythic_east_kunlun_mirror", // offhand
  mythic_taiji_belt: "mythic_east_huntianling", // belt
  mythic_apollo_starbow: "mythic_greek_apollo_starbow", // weapon
  mythic_athena_aegis: "mythic_greek_pandora_box", // offhand
  mythic_duat_sundisk: "mythic_egypt_ankh_key", // offhand
  mythic_khepri_scepter: "mythic_egypt_tut_dagger", // weapon
  mythic_michael_codex: "mythic_ang_menorah", // offhand
  mythic_seraph_harp: "mythic_ang_aaron_rod", // weapon
  mythic_hyakki_scroll: "mythic_jp_himiko_mirror", // offhand
  mythic_amenomurakumo_katana: "mythic_jp_ame_no_habakiri", // weapon
  mythic_garuda_bracers: "mythic_ind_garuda_bracers", // gloves
  mythic_vishnu_chakra: "mythic_tc87_sudarshana", // weapon
  mythic_void_astrolabe_robe: "mythic_goe_stolas_robe", // armor
  mythic_solomon_72_crown: "mythic_goe_bael_crown", // helm
  // Exceptional neutral (10) — exact same-slot mapping
  mythic_x_serpent_scale: "mythic_r_atlantis_scale", // armor
  mythic_x_soul_visage: "mythic_r_crystal_skull", // helm
  mythic_x_voyager_boots: "mythic_r_avalon_boots", // boots
  mythic_x_warden_plate: "mythic_ind_delhi_armor", // armor
  mythic_x_titan_gauntlets: "mythic_r_sumer_gauntlets", // gloves
  mythic_x_star_sovereign_ring: "mythic_r_babylon_garden_ring", // ring
  mythic_x_prism_amulet: "mythic_r_phaistos_disc", // amulet
  mythic_x_emerald_crown: "mythic_norse_mimir_crown", // helm
  mythic_x_silk_chrono_sash: "mythic_r_stonehenge_belt", // belt
  mythic_x_reaper_halberd: "mythic_r_rhongomyniad", // weapon
  // Elite pantheon (8) — exact same-slot mapping
  mythic_odin_eye_ring: "mythic_norse_draupnir", // ring
  mythic_nuwa_scroll_helm: "mythic_east_nuwa_crown", // helm
  mythic_moirai_greaves: "mythic_norse_vidar_boots", // boots
  mythic_thoth_crown: "mythic_egypt_rosetta_crown", // helm
  mythic_saint_cube_belt: "mythic_ang_ophanim_belt", // belt
  mythic_tsukuyomi_mask: "mythic_tc87_amaterasu_crown", // helm
  mythic_sumeru_mala: "mythic_ind_sumeru_mala", // amulet
  mythic_philosopher_ring: "mythic_tc87_philosopher_stone", // ring
  // Elite neutral (8) — exact same-slot mapping
  mythic_e_skybreaker_edge: "mythic_goe_asmodeus_staff", // weapon
  mythic_e_eclipse_astrolabe: "mythic_r_voynich_manuscript", // offhand
  mythic_e_storm_claws: "mythic_r_corinthian_claws", // gloves
  mythic_e_radiant_diadem: "mythic_ang_deadsea_crown", // helm
  mythic_e_celestial_greaves: "mythic_r_avalon_boots", // boots
  mythic_e_valkyrie_aegis: "mythic_norse_bifrost_aegis", // armor
  mythic_e_colossus_girdle: "mythic_r_excalibur_scabbard", // belt
  mythic_e_sentinel_core_blade: "mythic_r_thule_resonance_blade", // weapon
  // TC87 (4) — exact same-slot mapping
  mythic_tc87_dual_crown: "mythic_tc87_eldorado_crown", // helm
  mythic_tc87_eternal_aegis: "mythic_tc87_atlantis_orichalcum", // armor
  mythic_tc87_verdict_scepter: "mythic_tc87_sudarshana", // weapon
  mythic_tc87_pantheon_nexus: "mythic_tc87_philosopher_stone", // ring
});

export const LEGACY_RUNEWORD_ID_MAP = Object.freeze({
  rw_frost_oath: "rw_norse_ulfberht",
  rw_cloud_seal: "rw_east_ganjiang",
  rw_dawn_spark: "rw_ang_gabriel_horn",
  rw_star_whisper: "rw_greek_archimedes",
  rw_thunder_song: "rw_norse_hermod",
  rw_taiji_shroud: "rw_east_armillary",
  rw_shinto_scroll: "rw_jp_hyakki_haori",
  rw_lotus_ward: "rw_ind_padma_robe",
  rw_ragnarok_aegis: "rw_norse_gleipnir",
  rw_kunlun_dominion: "rw_east_fantian_robe",
  rw_duat_judgment: "rw_egypt_osiris_armor",
  rw_seraph_bulwark: "rw_ang_cherub_bulwark",
  rw_olympus_tempest: "rw_greek_poseidon_trident",
  rw_goetia_sovereign: "rw_goe_72_sovereign",
  rw_bifrost_apex: "rw_norse_gungnir",
  rw_xuanzhou_immortal: "rw_east_zhuxian",
});

export function resolveMythicId(id, data) {
  if (!id || typeof id !== "string") return id;
  if (data?.maps?.mythics?.has(id)) return id;
  const mapped = LEGACY_MYTHIC_ID_MAP[id];
  if (mapped && data?.maps?.mythics?.has(mapped)) return mapped;
  return id;
}

export function resolveRunewordId(id, data) {
  if (!id || typeof id !== "string") return id;
  if (data?.maps?.runewords?.has(id)) return id;
  const mapped = LEGACY_RUNEWORD_ID_MAP[id];
  if (mapped && data?.maps?.runewords?.has(mapped)) return mapped;
  return id;
}

export function createMythicItem(mythicId, ilvl, data, options = {}) {
  const rng = options.rng || Math.random;
  const resolvedId = resolveMythicId(mythicId, data);
  const mythic = data.maps.mythics.get(resolvedId);
  if (!mythic) throw new Error(`找不到神話裝備：${mythicId}`);
  const base = data.maps.bases.get(mythic.baseId);
  if (!base) throw new Error(`神話裝備 ${resolvedId} 參照不存在底材：${mythic.baseId}`);

  const safeIlvl = Math.max(mythic.minIlvl || 1, Math.round(ilvl || 1));
  const rarityDef = data.treasure.rarities.mythic;
  const ilvlScale = rarityDef?.ilvlScale ?? 1.22;
  const ethCfg = data.treasure.etherealConfig || { dropChance: 0.055, implicitMultiplier: 1.5, reqLevelReduction: 3 };
  const ethChance = mythic.etherealChance ?? ethCfg.dropChance;
  const ethereal =
    options.ethereal !== undefined
      ? Boolean(options.ethereal)
      : options.allowEthereal !== false && rng() < ethChance;
  const etherealMult = ethereal ? ethCfg.implicitMultiplier : 1.0;

  const innateSockets = Math.min(base.maxSockets || 0, Math.max(0, Math.round(mythic.innateSockets || 0)));
  const sockets =
    options.sockets !== undefined
      ? Math.max(0, Math.min(base.maxSockets || 0, Math.round(options.sockets)))
      : innateSockets;

  const rolledAffixes = (mythic.fixedAffixes || []).map((af) => {
    const hasRange = Number.isFinite(af.min) && Number.isFinite(af.max);
    let val = af.value;
    if (hasRange) {
      const rawVal = options.rollMid ? (af.min + af.max) / 2 : randomFloat(af.min, af.max, rng);
      val = roundStatValue(af.stat, rawVal, data);
      val = Math.max(af.min, Math.min(af.max, val));
    }
    const inst = {
      ...af,
      value: val,
      kind: "mythic",
      group: af.stat,
    };
    if (hasRange) {
      inst.rollMin = af.min;
      inst.rollMax = af.max;
    }
    return inst;
  });
  const { perfectionPct, isPerfectRoll } = computeMythicPerfection(rolledAffixes);

  const id = options.preserveId || generateUid("myt");
  const item = {
    id,
    ...buildItemLineage(
      {
        ...(options.lineage || {}),
        origin: options.origin || options.lineage?.origin || "drop",
        originRunId: options.originRunId ?? options.lineage?.originRunId ?? null,
      },
      id
    ),
    baseId: base.id,
    baseName: base.name,
    baseTier: base.baseTier || "normal",
    tierLabel: base.tierLabel || "凡品",
    mythicTier: mythic.mythicTier || "exceptional",
    mythicTierLabel: mythic.mythicTierLabel || "靈品暗金",
    name: mythic.name,
    slot: mythic.slot,
    icon: base.icon,
    sprite: mythic.sprite || base.sprite || null,
    rarity: "mythic",
    ilvl: safeIlvl,
    reqLevel: Math.max(1, (base.reqLevel || 1) - (ethereal ? ethCfg.reqLevelReduction || 0 : 0)),
    ...resolveItemRequirements(base, mythic, ethereal),
    ...(resolveItemWeaponStats(base, mythic, safeIlvl, ilvlScale, etherealMult, 0, rolledAffixes) || {}),
    ethereal,
    sockets,
    maxSockets: base.maxSockets || 0,
    canSocketCube: false,
    identified: options.identified !== undefined ? Boolean(options.identified) : !rarityDef?.needsIdentify,
    implicit: rollImplicit(base, safeIlvl, ilvlScale, etherealMult, data, rng),
    affixes: rolledAffixes,
    perfectionPct,
    isPerfectRoll,
    corrupted: false,
    corruption: null,
    mythicId: mythic.id,
    setId: null,
    setPieceId: null,
    setName: null,
    socketedRunes: [],
    runewordId: null,
    runewordMode: null,
    craftedStyle: null,
    pantheon: mythic.pantheon,
    uniqueEffect: JSON.parse(JSON.stringify(mythic.uniqueEffect)),
    flavor: mythic.flavor || "",
  };
  item.powerScore = computeItemPower(item, data);
  return item;
}

export function getD2rMfMultiplier(mfFrac, rarity, data = null) {
  const mfPct = Math.max(0, (Number(mfFrac) || 0) * 100);
  if (mfPct <= 0) return 1;
  const f = data?.treasure?.magicFindFormula || {};
  let cap = 0;
  if (rarity === "magic") cap = f.magicCap ?? 0;
  else if (rarity === "rare") cap = f.rareCap ?? 600;
  else if (rarity === "set") cap = f.setCap ?? 500;
  else if (rarity === "mythic") cap = f.mythicCap ?? 250;
  else return 1;
  if (!cap || cap <= 0) {
    return 1 + mfPct / 100;
  }
  return 1 + Math.floor((mfPct * cap) / (mfPct + cap)) / 100;
}

export function getD2rMfSummary(mfFrac, data = null) {
  const mfPct = Math.max(0, (Number(mfFrac) || 0) * 100);
  return {
    rawPct: Math.round(mfPct),
    magic: getD2rMfMultiplier(mfFrac, "magic", data),
    rare: getD2rMfMultiplier(mfFrac, "rare", data),
    set: getD2rMfMultiplier(mfFrac, "set", data),
    mythic: getD2rMfMultiplier(mfFrac, "mythic", data),
  };
}

function getEffectiveMf(mfPct, factor, formula) {
  const mf = Math.max(0, (Number(mfPct) || 0) * 100) * factor;
  if (mf <= 0) return 1;
  const bonus = (mf * (formula.multiplier || 250)) / (mf + (formula.offset || 250));
  return 1 + bonus / 100;
}

function rollRarity(rarityWeights, magicFind, data, rng) {
  const formula = data.treasure.magicFindFormula || {};
  const weighted = [];
  for (const [rarity, baseWeight] of Object.entries(rarityWeights)) {
    const w = Math.max(0, Number(baseWeight) || 0);
    if (w <= 0) continue;
    let mult = 1;
    if (rarity === "mythic") mult = getD2rMfMultiplier(magicFind, "mythic", data);
    else if (rarity === "set") mult = getD2rMfMultiplier(magicFind, "set", data);
    else if (rarity === "rare") mult = getD2rMfMultiplier(magicFind, "rare", data);
    else if (rarity === "magic") mult = getD2rMfMultiplier(magicFind, "magic", data);
    weighted.push({ rarity, weight: w * mult });
  }
  const picked = weightedPick(weighted, (x) => x.weight, rng);
  return picked ? picked.rarity : "normal";
}

export function rollWaterfallQuality(qualityProbs, magicFind, data, rng = Math.random, context = {}) {
  const q = qualityProbs || {};
  const qCfg = data?.treasure?.questDropConfig || {};
  const questDrop = Boolean(context?.isQuestDrop);
  const qMultU = questDrop ? (qCfg.mythicMult ?? 3.0) : 1.0;
  const qMultS = questDrop ? (qCfg.setMult ?? 2.4) : 1.0;
  const qMultR = questDrop ? (qCfg.rareMult ?? 2.0) : 1.0;

  // Step 1: Mythic (Unique)
  const pU = Math.min(0.65, Math.max(0, q.mythic || 0) * qMultU * getD2rMfMultiplier(magicFind, "mythic", data));
  if (rng() < pU) return "mythic";

  // Step 2: Set
  const pS = Math.min(0.75, Math.max(0, q.set || 0) * qMultS * getD2rMfMultiplier(magicFind, "set", data));
  if (rng() < pS) return "set";

  // Step 3: Rare
  const pR = Math.min(0.85, Math.max(0, q.rare || 0) * qMultR * getD2rMfMultiplier(magicFind, "rare", data));
  if (rng() < pR) return "rare";

  // Step 4: Quest drops & bosses omit white/superior trash
  if (questDrop || q.noNormal) return "magic";

  // Step 5: Magic
  const pM = Math.min(0.92, Math.max(0, q.magic || 0) * getD2rMfMultiplier(magicFind, "magic", data));
  if (rng() < pM) return "magic";

  // Step 6: Superior White Base (5%–15% implicit boost, protected by gray filter)
  const pSup = q.superior ?? data?.treasure?.superiorConfig?.dropChance ?? 0.15;
  if (rng() < pSup) return "superior";

  // Step 7: Normal White Base
  return "normal";
}

function pickEligibleBase(ilvl, data, rng) {
  const eligibleBases = data.bases.bases.filter((b) => (b.minIlvl || 1) <= ilvl);
  const pool = eligibleBases.length > 0 ? eligibleBases : data.bases.bases;
  return (
    weightedPick(
      pool,
      (b) => {
        const dw = Number.isFinite(Number(b.dropWeight)) ? Number(b.dropWeight) : 1.0;
        if (ilvl >= 55) return dw * (b.baseTier === "elite" ? 2.2 : b.baseTier === "exceptional" ? 1.3 : 0.7);
        if (ilvl >= 25) return dw * (b.baseTier === "exceptional" ? 2.0 : 1.0);
        return dw;
      },
      rng
    ) || data.bases.bases[0]
  );
}

export function createEquipmentDrop(ilvl, qualitySpec, magicFind, data, rng = Math.random, context = {}) {
  const isWaterfall = Boolean(
    qualitySpec &&
      !Array.isArray(qualitySpec) &&
      (qualitySpec.isWaterfall ||
        (qualitySpec.mythic !== undefined && Number(qualitySpec.mythic) < 1) ||
        qualitySpec.superior !== undefined ||
        qualitySpec.noNormal !== undefined)
  );
  const quality = isWaterfall
    ? rollWaterfallQuality(qualitySpec, magicFind, data, rng, context)
    : rollRarity(qualitySpec || {}, magicFind, data, rng);

  const targetPantheon = context?.pantheonId || null;
  const diffId = context?.difficultyId || "mortal";
  const mode = context?.mode || "campaign";
  const fearTier = Number(context?.fearTier) || 0;
  const dropOrigin = context?.origin || "drop";
  const dropRunId = context?.runId || null;
  const pantheonBias = data?.treasure?.magicFindFormula?.pantheonBiasMult ?? 1.35;
  const allowCampaignTc87 = mode === "campaign" && diffId === "judgment" && Boolean(context?.allowCampaignTc87);

  const chosenBase = pickEligibleBase(ilvl, data, rng);

  if (quality === "mythic") {
    const pool = data.maps.activeMythics.filter((m) => {
      if ((m.minIlvl || 1) > ilvl) return false;
      if (m.mythicTier === "tc87") {
        if (mode === "fear") return fearTier >= (m.minFearTier || 2);
        if (allowCampaignTc87) return (m.minIlvl || 79) <= ilvl;
        return false;
      }
      return true;
    });
    const candidates = pool.length > 0 ? pool : isWaterfall ? [] : data.maps.activeMythics.filter((m) => m.mythicTier !== "tc87");
    if (candidates.length === 0) {
      // D2R Failed Unique: downgrade to high-roll 4-6 affix rare tagged 凝輝失敗品
      return createItemFromBase(chosenBase.id, ilvl, "rare", data, {
        rng,
        failedUnique: true,
        origin: dropOrigin,
        originRunId: dropRunId,
      });
    }
    const chosen = weightedPick(
      candidates,
      (m) => {
        let w = m.weight || 40;
        const mTier = m.mythicTier || "exceptional";
        if (mTier === "exceptional" && (diffId === "eclipse" || diffId === "judgment" || mode === "fear")) {
          w *= 1.5;
        } else if (mTier === "elite") {
          if (mode === "fear") w *= 2.6;
          else if (diffId === "judgment") w *= 2.4;
        } else if (mTier === "tc87") {
          if (mode === "fear") w *= 1.0 + Math.min(1.5, Math.max(0, fearTier - 2) * 0.15);
          else w *= 0.25;
        }
        if (targetPantheon && m.pantheon === targetPantheon) w *= pantheonBias;
        return w;
      },
      rng
    );
    if (chosen) {
      return createMythicItem(chosen.id, ilvl, data, { rng, identified: false, origin: dropOrigin, originRunId: dropRunId });
    }
    return createItemFromBase(chosenBase.id, ilvl, "rare", data, {
      rng,
      failedUnique: true,
      origin: dropOrigin,
      originRunId: dropRunId,
    });
  }

  if (quality === "set") {
    const pool = data.maps.activeSetPieces.filter((p) => (p.minIlvl || 1) <= ilvl);
    const candidates = pool.length > 0 ? pool : isWaterfall ? [] : data.maps.activeSetPieces;
    if (candidates.length === 0) {
      return createItemFromBase(chosenBase.id, ilvl, "magic", data, {
        rng,
        origin: dropOrigin,
        originRunId: dropRunId,
      });
    }
    const chosen = weightedPick(
      candidates,
      (p) => {
        const baseW = p.weight || 50;
        if (!targetPantheon) return baseW;
        if (p.pantheon === targetPantheon) return baseW * pantheonBias;
        if (!p.pantheon) return baseW * 1.15;
        return baseW;
      },
      rng
    );
    if (chosen) {
      return createSetItem(chosen.id, ilvl, data, { rng, identified: false, origin: dropOrigin, originRunId: dropRunId });
    }
  }

  if (quality === "superior") {
    return createItemFromBase(chosenBase.id, ilvl, "normal", data, {
      rng,
      superior: true,
      origin: dropOrigin,
      originRunId: dropRunId,
    });
  }

  const finalRarity = quality === "mythic" || quality === "set" ? "rare" : quality;
  return createItemFromBase(chosenBase.id, ilvl, finalRarity, data, { rng, origin: dropOrigin, originRunId: dropRunId });
}

export function rollTreasureClass(tcId, context, data, depth = 0) {
  if (depth > 4) return [];
  const tc = data.treasure.treasureClasses[tcId];
  if (!tc) return [];

  const rng = context.rng || Math.random;
  const ilvl = Math.max(1, Math.round(context.ilvl || 1));
  const magicFind = Number(context.magicFind || 0);
  const qCfg = data.treasure.questDropConfig || {};
  const isQuestDrop = Boolean(context.isQuestDrop && tc.supportsQuestDrop);
  const drops = [];

  const pool = isQuestDrop && qCfg.stripGoldAndPotions !== false
    ? tc.entries.filter((e) => e.type !== "gold" && e.type !== "potion")
    : [...tc.entries];
  if (tc.noDropWeight > 0) {
    pool.push({ type: "nodrop", weight: tc.noDropWeight });
  }
  const totalPicks = (tc.picks || 1) + (isQuestDrop ? (qCfg.bonusPicks ?? 1) : 0);

  for (let i = 0; i < totalPicks; i++) {
    const entry = weightedPick(pool, (e) => e.weight, rng);
    if (!entry || entry.type === "nodrop") continue;

    if (entry.type === "tc") {
      drops.push(...rollTreasureClass(entry.tcId, context, data, depth + 1));
    } else if (entry.type === "gold") {
      drops.push({ type: "gold", amount: randomInt(entry.min, entry.max, rng) });
    } else if (entry.type === "currency") {
      drops.push({
        type: "currency",
        currencyId: entry.currencyId,
        amount: randomInt(entry.min, entry.max, rng),
      });
    } else if (entry.type === "potion") {
      drops.push({ type: "potion", charges: entry.charges || 1 });
    } else if (entry.type === "equipment") {
      const itemIlvl = Math.max(1, ilvl + (entry.ilvlOffset || 0));
      const spec = entry.qualityProbs || entry.rarityWeights || {};
      const item = createEquipmentDrop(itemIlvl, spec, magicFind, data, rng, context);
      drops.push({ type: "equipment", item });
    } else if (entry.type === "rune") {
      // Strict D2R rule: MF NEVER affects rune drops
      const itemIlvl = Math.max(1, ilvl + (entry.ilvlOffset || 0));
      const runeId = rollRuneDrop(itemIlvl, data, rng, context);
      if (runeId) {
        const tier = data.maps.runes?.get(runeId)?.tier || 1;
        drops.push({ type: "rune", runeId, tier, amount: 1 });
      }
    } else if (entry.type === "charm") {
      const itemIlvl = Math.max(1, ilvl + (entry.ilvlOffset || 0));
      const charm = createCharmDrop(itemIlvl, data, {
        rng,
        magicFind,
        identified: false,
        origin: context.origin || "drop",
        originRunId: context.runId || null,
      });
      if (charm) {
        drops.push({ type: "charm", charm });
      }
    }
  }
  return drops;
}

export function createCraftedItemFromMagic(magicItem, styleDef, data, rng = Math.random, runeDef = null) {
  const base = data.maps.bases.get(magicItem.baseId);
  if (!base || !styleDef) {
    throw new Error("無效的工藝秘鑄參數。");
  }
  const safeIlvl = Math.max(1, Math.round(magicItem.ilvl || 1));
  const rarityDef = data.treasure.rarities.runecraft || data.treasure.rarities.crafted;
  const ilvlScale = rarityDef?.ilvlScale ?? 1.18;
  const ethCfg = data.treasure.etherealConfig || { reqLevelReduction: 3 };
  const ethereal = Boolean(magicItem.ethereal);
  const etherealMult = ethereal ? ethCfg.implicitMultiplier || 1.5 : 1.0;

  const craftRuneTier = Math.max(1, Math.min(4, Math.round(Number(runeDef?.tier) || 1)));
  const craftRuneId = runeDef?.id || null;
  const tierCfg = data.forgeRules?.craftRuneTiers?.[String(craftRuneTier)] || {
    affixMult: 1.0,
    randomMin: 2,
    randomMax: 3,
    tierFloorBonus: 0,
    pantheonBonus: false,
  };
  const affixMult = Number(tierCfg.affixMult) || 1.0;

  const usedGroups = new Set();
  const affixes = [];
  for (const fx of styleDef.fixedAffixes || []) {
    const val = roundStatValue(fx.stat, randomFloat(fx.min, fx.max, rng) * affixMult, data);
    affixes.push({
      id: fx.id,
      name: fx.name,
      kind: "crafted",
      tier: 0,
      group: `crafted_${fx.stat}`,
      stat: fx.stat,
      value: val,
    });
    usedGroups.add(fx.stat);
  }

  const randomCount = randomInt(tierCfg.randomMin ?? 2, tierCfg.randomMax ?? 3, rng);
  const effIlvl = safeIlvl + 2 + (tierCfg.tierFloorBonus || 0);
  for (let i = 0; i < randomCount; i++) {
    const pool = i % 2 === 0 ? data.affixes.prefixes : data.affixes.suffixes;
    const picked = pickAffixFromPool(pool, base.slot, effIlvl, usedGroups, "rare", rng);
    if (!picked) continue;
    usedGroups.add(picked.group);
    affixes.push(buildAffixInstance(picked, i % 2 === 0 ? "prefix" : "suffix", 1, data, rng));
  }

  if (tierCfg.pantheonBonus && runeDef?.pantheon) {
    const pDef = data.maps?.pantheons?.get(runeDef.pantheon);
    const skStat = pDef?.skillLevelStat;
    if (skStat && data.affixes?.statLabels?.[skStat]) {
      affixes.push({
        id: "crf_t4_pantheon",
        name: "太初神鑄",
        kind: "crafted_t4",
        tier: 0,
        group: `crf_t4_${skStat}`,
        stat: skStat,
        value: tierCfg.pantheonSkillBonus ?? 1,
        pantheonTag: runeDef.pantheon,
      });
    } else {
      affixes.push({
        id: "crf_t4_pantheon",
        name: "太初神鑄",
        kind: "crafted_t4",
        tier: 0,
        group: "crf_t4_dmg",
        stat: "damagePct",
        value: tierCfg.fallbackDamagePct ?? 0.14,
        pantheonTag: runeDef.pantheon,
      });
    }
  }

  const item = {
    id: magicItem.id,
    ...buildItemLineage(
      {
        itemUid: magicItem.itemUid || magicItem.id,
        seasonId: magicItem.seasonId || "offline",
        mode: magicItem.mode || "offline",
        origin: "forge",
        originRunId: magicItem.originRunId ?? null,
        tradeCount: magicItem.tradeCount || 0,
        maxTrades: magicItem.maxTrades ?? null,
        boundAccountId: magicItem.boundAccountId ?? null,
        escrowListingId: magicItem.escrowListingId ?? null,
        schemaVersion: magicItem.schemaVersion || 2,
        version: Math.max(1, Math.round(Number(magicItem.version) || 1)) + 1,
      },
      magicItem.id
    ),
    baseId: base.id,
    baseName: base.name,
    baseTier: base.baseTier || "normal",
    tierLabel: base.tierLabel || "凡品",
    name: `${styleDef.shortName}・${base.name}`,
    slot: base.slot,
    icon: base.icon,
    sprite: base.sprite || null,
    rarity: "runecraft",
    runecraftKind: "craft",
    ilvl: safeIlvl,
    reqLevel: Math.max(1, (base.reqLevel || 1) - (ethereal ? ethCfg.reqLevelReduction || 0 : 0)),
    ...resolveItemRequirements(base, null, ethereal),
    ...(resolveItemWeaponStats(base, null, safeIlvl, ilvlScale, etherealMult, 0, affixes) || {}),
    ethereal,
    superior: false,
    superiorPct: 0,
    failedUnique: false,
    sockets: magicItem.sockets || 0,
    maxSockets: base.maxSockets || 0,
    canSocketCube: false,
    identified: true,
    implicit: rollImplicit(base, safeIlvl, ilvlScale, etherealMult, data, rng),
    affixes,
    corrupted: false,
    corruption: null,
    mythicId: null,
    setId: null,
    setPieceId: null,
    setName: null,
    socketedRunes: [],
    runewordId: null,
    runewordMode: null,
    craftedStyle: styleDef.id,
    craftRuneId,
    craftRuneTier,
    pantheon: runeDef?.pantheon || null,
    uniqueEffect: null,
    flavor: styleDef.description || "",
  };
  item.powerScore = computeItemPower(item, data);
  return item;
}

export function calculateSalvageYield(item, data) {
  const table = data.forgeRules.salvageYields[item.rarity] || data.forgeRules.salvageYields.normal;
  const result = {};
  for (const [currencyId, spec] of Object.entries(table)) {
    const amount = Math.round((spec.base || 0) + (item.ilvl || 1) * (spec.perIlvl || 0));
    if (amount > 0) {
      result[currencyId] = amount;
    }
  }
  return result;
}

export function calculateSellValue(item, data = null) {
  if (!item) return 0;
  const ilvl = Math.max(1, Number(item.ilvl) || 1);
  const rar =
    item.rarity === "crafted" || item.rarity === "runeword"
      ? "runecraft"
      : item.rarity || "normal";
  const baseTable = {
    normal: { base: 12, perIlvl: 1.8 },
    magic: { base: 30, perIlvl: 3.6 },
    rare: { base: 65, perIlvl: 6.5 },
    set: { base: 160, perIlvl: 12 },
    runecraft: { base: 220, perIlvl: 15 },
    mythic: { base: 320, perIlvl: 20 },
  };
  const spec = baseTable[rar] || baseTable.normal;
  let total = spec.base + ilvl * spec.perIlvl;

  const baseTier = item.baseTier || data?.maps?.bases?.get(item.baseId)?.baseTier || "normal";
  const baseTierMult = baseTier === "elite" ? 2.2 : baseTier === "exceptional" ? 1.5 : 1.0;
  total *= baseTierMult;

  if (rar === "mythic") {
    const mTier = item.mythicTier || "exceptional";
    const mMult = mTier === "tc87" ? 2.6 : mTier === "elite" ? 1.8 : mTier === "exceptional" ? 1.3 : 1.0;
    total *= mMult;
  }

  const qualityBonus =
    1 +
    (item.superior ? 0.25 : 0) +
    (item.ethereal ? 0.15 : 0) +
    Math.min(6, Math.max(0, Number(item.sockets) || 0)) * 0.12;
  total *= qualityBonus;

  if (item.identified === false) {
    total *= 0.75;
  }
  return Math.max(5, Math.round(total));
}

const statBoundsCache = new WeakMap();

function getStatUpperBounds(data) {
  if (data && typeof data === "object" && statBoundsCache.has(data)) {
    return statBoundsCache.get(data);
  }
  const bounds = new Map();
  const expand = (stat, lo, hi) => {
    if (typeof stat !== "string" || !stat) return;
    const nLo = Number(lo);
    const nHi = Number(hi);
    if (!Number.isFinite(nLo) && !Number.isFinite(nHi)) return;
    const vLo = Number.isFinite(nLo) ? nLo : nHi;
    const vHi = Number.isFinite(nHi) ? nHi : nLo;
    const minV = Math.min(vLo, vHi);
    const maxV = Math.max(vLo, vHi);
    const cur = bounds.get(stat);
    if (!cur) bounds.set(stat, { min: minV, max: maxV });
    else {
      cur.min = Math.min(cur.min, minV);
      cur.max = Math.max(cur.max, maxV);
    }
  };
  const scanAffixList = (list) => {
    for (const af of list || []) {
      if (!af) continue;
      if (Number.isFinite(Number(af.min)) || Number.isFinite(Number(af.max))) {
        expand(af.stat, af.min ?? af.max, af.max ?? af.min);
      } else if (Number.isFinite(Number(af.value))) {
        expand(af.stat, af.value, af.value);
      }
    }
  };
  scanAffixList(data?.affixes?.prefixes);
  scanAffixList(data?.affixes?.suffixes);
  for (const m of data?.mythics?.mythics || []) scanAffixList(m?.fixedAffixes);
  for (const s of data?.sets?.equipmentSets || []) {
    for (const p of s?.pieces || []) scanAffixList(p?.fixedAffixes);
  }
  for (const st of data?.forgeRules?.craftStyles || []) scanAffixList(st?.fixedAffixes);
  for (const rw of data?.runewords?.runewords || []) scanAffixList(rw?.affixes);
  const tr = data?.runewords?.triggerRules;
  if (tr?.b1PantheonGuarantee) {
    const skBonus = tr.b1PantheonGuarantee.skillLevelBonus ?? 1;
    for (const p of data?.pantheons?.pantheons || []) {
      if (p?.skillLevelStat) expand(p.skillLevelStat, 0, skBonus);
    }
    expand("damagePct", 0, tr.b1PantheonGuarantee.fallbackDamagePct ?? 0.14);
  }
  scanAffixList(tr?.b2BonusAffixes);

  if (data && typeof data === "object") {
    statBoundsCache.set(data, bounds);
  }
  return bounds;
}

function clampWithTolerance(stat, value, minV, maxV, data) {
  const meta = getStatMeta(stat, data);
  const pad = meta.format === "int" ? 0.5 : meta.format === "pct" ? 0.002 : 0.2;
  const lo = Math.min(minV, maxV);
  const hi = Math.max(minV, maxV);
  const clamped = Math.max(lo - pad, Math.min(hi + pad, value));
  return roundStatValue(stat, clamped, data);
}

const RARITY_AFFIX_CAPS = Object.freeze({
  normal: 0,
  magic: 2,
  rare: 6,
  crafted: 8,
  set: 12,
  mythic: 12,
  runeword: 12,
  runecraft: 12,
});

export function sanitizeItem(rawItem, data) {
  if (!rawItem || typeof rawItem !== "object") return null;
  const resolvedMythicId = rawItem.mythicId ? resolveMythicId(rawItem.mythicId, data) : null;
  const migratedMythic = Boolean(
    resolvedMythicId && resolvedMythicId !== rawItem.mythicId && data.maps.mythics?.has(resolvedMythicId)
  );
  const resolvedRunewordId = rawItem.runewordId ? resolveRunewordId(rawItem.runewordId, data) : null;
  const migratedRuneword = Boolean(
    resolvedRunewordId && resolvedRunewordId !== rawItem.runewordId && data.maps.runewords?.has(resolvedRunewordId)
  );

  let base = data.maps.bases.get(rawItem.baseId);
  if (resolvedMythicId && data.maps.mythics?.has(resolvedMythicId)) {
    const newMDef = data.maps.mythics.get(resolvedMythicId);
    const newBase = newMDef ? data.maps.bases.get(newMDef.baseId) : null;
    if (newBase) base = newBase;
  }
  if (!base) return null;
  const rawRarity = rawItem.rarity;
  const isLegacyRunecraft = rawRarity === "crafted" || rawRarity === "runeword";
  const validRarity = isLegacyRunecraft
    ? "runecraft"
    : data.treasure.rarities[rawRarity]
    ? rawRarity
    : "normal";
  let runecraftKind = null;
  if (validRarity === "runecraft") {
    if (rawItem.runecraftKind === "word" || rawItem.runecraftKind === "craft") {
      runecraftKind = rawItem.runecraftKind;
    } else if (rawItem.runewordId || rawRarity === "runeword") {
      runecraftKind = "word";
    } else {
      runecraftKind = "craft";
    }
  }
  let craftRuneId = null;
  let craftRuneTier = null;
  if (runecraftKind === "craft") {
    craftRuneId =
      typeof rawItem.craftRuneId === "string" && data.maps.runes?.has(rawItem.craftRuneId)
        ? rawItem.craftRuneId
        : null;
    const inferredTier = craftRuneId ? data.maps.runes.get(craftRuneId)?.tier : null;
    craftRuneTier = Number.isFinite(Number(rawItem.craftRuneTier))
      ? Math.max(1, Math.min(4, Math.round(Number(rawItem.craftRuneTier))))
      : inferredTier || 1;
  }
  const craftTierMult =
    runecraftKind === "craft"
      ? data.forgeRules?.craftRuneTiers?.[String(craftRuneTier || 1)]?.affixMult ?? 1.0
      : 1.0;
  const safeIlvl = Math.max(1, Math.min(999, Math.round(Number(rawItem.ilvl) || 1)));
  const ethereal = Boolean(rawItem.ethereal);
  const ethCfg = data.treasure.etherealConfig || { implicitMultiplier: 1.5, reqLevelReduction: 3 };
  const ethMult = ethereal ? ethCfg.implicitMultiplier || 1.5 : 1.0;

  let mythicDef = null;
  let setDef = null;
  let rwDef = null;
  let mythicId = null;
  let mythicTier = null;
  let mythicTierLabel = null;
  let perfectionPct = null;
  let isPerfectRoll = false;
  let pantheon = typeof rawItem.pantheon === "string" ? rawItem.pantheon : null;
  let uniqueEffect = null;
  let setId = null;
  let setPieceId = null;
  let setName = null;
  let runewordId = null;
  let runewordMode = rawItem.runewordMode === "B1" || rawItem.runewordMode === "B2" ? rawItem.runewordMode : null;
  let craftedStyle = typeof rawItem.craftedStyle === "string" ? rawItem.craftedStyle : null;
  let flavor = rawItem.flavor ? String(rawItem.flavor) : null;
  let sprite = base.sprite || null;
  let innateSockets = 0;
  let name = typeof rawItem.name === "string" && rawItem.name ? rawItem.name : base.name;

  if (resolvedMythicId && data.maps.mythics.has(resolvedMythicId)) {
    mythicDef = data.maps.mythics.get(resolvedMythicId);
    mythicId = mythicDef.id;
    mythicTier = mythicDef.mythicTier || "exceptional";
    mythicTierLabel = mythicDef.mythicTierLabel || "靈品暗金";
    innateSockets = Math.min(base.maxSockets || 0, Math.max(0, Math.round(mythicDef.innateSockets || 0)));
    name = mythicDef.name;
    pantheon = mythicDef.pantheon;
    uniqueEffect = JSON.parse(JSON.stringify(mythicDef.uniqueEffect));
    flavor = mythicDef.flavor || flavor;
    sprite = mythicDef.sprite || sprite;
  }

  if (rawItem.setPieceId && data.maps.setPiecesById.has(rawItem.setPieceId)) {
    setDef = data.maps.setPiecesById.get(rawItem.setPieceId);
    setId = setDef.setId;
    setPieceId = setDef.id;
    setName = setDef.setName;
    name = setDef.name;
    pantheon = setDef.pantheon || null;
    flavor = setDef.flavor || flavor;
    sprite = setDef.sprite || sprite;
  }

  if (resolvedRunewordId && data.maps.runewords?.has(resolvedRunewordId)) {
    rwDef = data.maps.runewords.get(resolvedRunewordId);
    runewordId = rwDef.id;
    name = rwDef.name;
    if (migratedRuneword) {
      pantheon = rwDef.themePantheon && rwDef.themePantheon !== "relic" ? rwDef.themePantheon : null;
    }
    if (rwDef.uniqueEffect) {
      uniqueEffect = JSON.parse(JSON.stringify(rwDef.uniqueEffect));
    }
    flavor = rwDef.flavor || flavor;
  }

  const statBounds = getStatUpperBounds(data);
  const craftStyleDef = craftedStyle ? data.maps.craftStyles?.get(craftedStyle) : null;
  const maxAffixLen = rwDef ? 12 : (RARITY_AFFIX_CAPS[validRarity] ?? 6);
  let rawAffixList = Array.isArray(rawItem.affixes) ? rawItem.affixes : [];
  if (migratedMythic && mythicDef) {
    rawAffixList = (mythicDef.fixedAffixes || []).map((af) => {
      const prevMatch = rawAffixList.find((x) => x && x.stat === af.stat && Number.isFinite(Number(x.value)));
      const rawVal = prevMatch ? Number(prevMatch.value) : Number(af.value);
      const val =
        Number.isFinite(af.min) && Number.isFinite(af.max)
          ? clampWithTolerance(af.stat, rawVal, af.min, af.max, data)
          : rawVal;
      return {
        ...af,
        value: val,
        kind: "mythic",
        group: af.stat,
        ...(Number.isFinite(af.min) && Number.isFinite(af.max) ? { rollMin: af.min, rollMax: af.max } : {}),
      };
    });
  } else if (migratedRuneword && rwDef) {
    const rwBonusAffixes = rawAffixList.filter(
      (x) => x && (x.id === "rw_b1_guarantee" || x.id === "rw_b1_fallback" || String(x.id || "").startsWith("b2_"))
    );
    const mappedCore = (rwDef.affixes || []).map((af) => {
      const prevMatch = rawAffixList.find((x) => x && x.stat === af.stat && Number.isFinite(Number(x.value)));
      const mid = (af.min + af.max) / 2;
      const rawVal = prevMatch ? Number(prevMatch.value) : mid;
      return {
        id: af.id,
        name: af.name,
        kind: "runeword",
        tier: 0,
        group: af.stat,
        stat: af.stat,
        value: clampWithTolerance(af.stat, rawVal, af.min, af.max, data),
      };
    });
    rawAffixList = [...mappedCore, ...rwBonusAffixes];
  }
  const cleanAffixes = rawAffixList
        .filter((af) => af && typeof af.stat === "string" && Number.isFinite(Number(af.value)))
        .slice(0, maxAffixLen)
        .map((af) => {
          const clean = {
            id: String(af.id || af.stat),
            name: String(af.name || getStatLabel(af.stat, data)),
            kind: String(af.kind || "prefix"),
            tier: Number.isFinite(Number(af.tier)) ? Number(af.tier) : 3,
            group: String(af.group || af.stat),
            stat: af.stat,
            value: Number(af.value),
            ...(af.pantheonTag ? { pantheonTag: String(af.pantheonTag) } : {}),
            ...(af.magicOnly ? { magicOnly: true } : {}),
            ...(Number.isFinite(Number(af.rollMin)) ? { rollMin: Number(af.rollMin) } : {}),
            ...(Number.isFinite(Number(af.rollMax)) ? { rollMax: Number(af.rollMax) } : {}),
          };

          // 依官方資料表進行 Level 1 詞綴數值防呆夾制
          const mAf = mythicDef
            ? (mythicDef.fixedAffixes || []).find((x) => x.id === clean.id) ||
              (mythicDef.fixedAffixes || []).find((x) => x.stat === clean.stat)
            : null;
          const sAf = setDef
            ? (setDef.fixedAffixes || []).find((x) => x.id === clean.id) ||
              (setDef.fixedAffixes || []).find((x) => x.stat === clean.stat)
            : null;
          const isSpecialRwBonus =
            clean.id === "rw_b1_guarantee" ||
            clean.id === "rw_b1_fallback" ||
            clean.id === "crf_t4_pantheon" ||
            clean.id.startsWith("b2_");
          const rAf = rwDef && !isSpecialRwBonus
            ? (rwDef.affixes || []).find((x) => x.id === clean.id) ||
              (rwDef.affixes || []).find((x) => x.stat === clean.stat)
            : null;
          const cAf = craftStyleDef
            ? (craftStyleDef.fixedAffixes || []).find((x) => x.id === clean.id)
            : null;
          const stdAf = data.maps.affixesById?.get(clean.id) || null;

          if (mAf) {
            if (Number.isFinite(mAf.min) && Number.isFinite(mAf.max)) {
              clean.value = clampWithTolerance(clean.stat, clean.value, mAf.min, mAf.max, data);
              clean.rollMin = mAf.min;
              clean.rollMax = mAf.max;
            } else if (Number.isFinite(mAf.value)) {
              clean.value = mAf.value;
            }
          } else if (sAf) {
            if (Number.isFinite(sAf.min) && Number.isFinite(sAf.max)) {
              clean.value = clampWithTolerance(clean.stat, clean.value, sAf.min, sAf.max, data);
            } else if (Number.isFinite(sAf.value)) {
              clean.value = sAf.value;
            }
          } else if (rAf) {
            if (Number.isFinite(rAf.min) && Number.isFinite(rAf.max)) {
              clean.value = clampWithTolerance(clean.stat, clean.value, rAf.min, rAf.max, data);
            } else if (Number.isFinite(rAf.value)) {
              clean.value = rAf.value;
            }
          } else if (cAf && Number.isFinite(cAf.min) && Number.isFinite(cAf.max)) {
            clean.value = clampWithTolerance(clean.stat, clean.value, cAf.min * craftTierMult, cAf.max * craftTierMult, data);
          } else if (stdAf && Number.isFinite(stdAf.min) && Number.isFinite(stdAf.max)) {
            clean.value = clampWithTolerance(clean.stat, clean.value, stdAf.min, stdAf.max, data);
          } else if (clean.id === "rw_b1_guarantee") {
            const cap = data.runewords?.triggerRules?.b1PantheonGuarantee?.skillLevelBonus ?? 1;
            clean.value = clampWithTolerance(clean.stat, clean.value, 0, cap, data);
          } else if (clean.id === "rw_b1_fallback") {
            const cap = data.runewords?.triggerRules?.b1PantheonGuarantee?.fallbackDamagePct ?? 0.14;
            clean.value = clampWithTolerance(clean.stat, clean.value, 0, cap, data);
          } else if (clean.id === "crf_t4_pantheon") {
            const t4Cfg = data.forgeRules?.craftRuneTiers?.["4"] || {};
            const cap =
              clean.stat === "damagePct"
                ? t4Cfg.fallbackDamagePct ?? 0.14
                : t4Cfg.pantheonSkillBonus ?? 1;
            clean.value = clampWithTolerance(clean.stat, clean.value, 0, cap, data);
          } else if (statBounds.has(clean.stat)) {
            const b = statBounds.get(clean.stat);
            clean.value = clampWithTolerance(clean.stat, clean.value, Math.min(0, b.min), b.max * 1.05, data);
          } else if (data.affixes?.statLabels?.[clean.stat]) {
            clean.value = clampWithTolerance(clean.stat, clean.value, 0, 1000, data);
          } else {
            return null;
          }
          return clean;
        })
        .filter(Boolean);

  if (mythicDef) {
    const perf = computeMythicPerfection(cleanAffixes);
    perfectionPct = perf.perfectionPct;
    isPerfectRoll = perf.isPerfectRoll;
  }

  const supMaxBonus = data?.treasure?.superiorConfig?.maxBonusPct ?? 0.15;
  const superior = validRarity === "normal" && Boolean(rawItem.superior);
  const superiorPct = superior
    ? Math.max(0, Math.min(supMaxBonus, Number(rawItem.superiorPct) || 0))
    : 0;
  const failedUnique = validRarity === "rare" && Boolean(rawItem.failedUnique);

  let maxRarityScale = 1.25;
  for (const r of Object.values(data.treasure?.rarities || {})) {
    if (Number.isFinite(r?.ilvlScale)) maxRarityScale = Math.max(maxRarityScale, r.ilvlScale);
  }
  const supMult = 1 + superiorPct;
  const impMaxRaw = (base.implicit.max + (base.implicit.perIlvl || 0) * Math.max(0, safeIlvl - 1)) * maxRarityScale * ethMult * supMult * 1.08;
  const impMinRaw = base.implicit.min < 0 ? base.implicit.min * maxRarityScale * ethMult * supMult * 1.08 : 0;
  const rawImpVal =
    rawItem.implicit && typeof rawItem.implicit.stat === "string" && Number.isFinite(Number(rawItem.implicit.value))
      ? Number(rawItem.implicit.value)
      : Number(base.implicit.min);
  const impStat =
    rawItem.implicit && typeof rawItem.implicit.stat === "string" && rawItem.implicit.stat === base.implicit.stat
      ? rawItem.implicit.stat
      : base.implicit.stat;
  const implicit = {
    stat: impStat,
    value: clampWithTolerance(impStat, rawImpVal, impMinRaw, impMaxRaw, data),
  };

  let corruption = null;
  if (
    rawItem.corruption &&
    typeof rawItem.corruption.stat === "string" &&
    Number.isFinite(Number(rawItem.corruption.value))
  ) {
    const corList = data.affixes?.hellforgeCorruptions || [];
    const exactCor = corList.find((c) => c.id === rawItem.corruption.id);
    const sameStatCors = corList.filter((c) => c.stat === rawItem.corruption.stat);
    if (exactCor && Number.isFinite(exactCor.min) && Number.isFinite(exactCor.max)) {
      corruption = {
        id: String(exactCor.id),
        label: String(rawItem.corruption.label || exactCor.label || "神火侵蝕"),
        stat: exactCor.stat,
        value: clampWithTolerance(exactCor.stat, Number(rawItem.corruption.value), exactCor.min, exactCor.max, data),
      };
    } else if (sameStatCors.length > 0) {
      const cMin = Math.min(...sameStatCors.map((c) => Number(c.min)));
      const cMax = Math.max(...sameStatCors.map((c) => Number(c.max)));
      corruption = {
        id: String(rawItem.corruption.id || "cor"),
        label: String(rawItem.corruption.label || "神火侵蝕"),
        stat: rawItem.corruption.stat,
        value: clampWithTolerance(rawItem.corruption.stat, Number(rawItem.corruption.value), cMin, cMax, data),
      };
    }
  }

  const maxSockets = Math.max(0, Math.round(base.maxSockets || 0));
  const sockets = Math.max(innateSockets, Math.min(maxSockets, Math.round(Number(rawItem.sockets) || 0)));
  const socketedRunes = Array.isArray(rawItem.socketedRunes)
    ? rawItem.socketedRunes.filter((rid) => typeof rid === "string" && data.maps.runes?.has(rid)).slice(0, sockets)
    : [];
  const canSocketCube =
    typeof rawItem.canSocketCube === "boolean"
      ? rawItem.canSocketCube
      : validRarity === "normal" && !ethereal && sockets === 0 && maxSockets > 0;
  // 舊存檔沒有 identified 欄位時預設視為已鑑定，避免升級後突然不能穿
  const identified = typeof rawItem.identified === "boolean" ? rawItem.identified : true;
  const reqLevel = Number.isFinite(Number(rawItem.reqLevel))
    ? Math.max(1, Math.round(Number(rawItem.reqLevel)))
    : Math.max(1, (base.reqLevel || 1) - (ethereal ? ethCfg.reqLevelReduction || 0 : 0));

  const rarityScaleForWep = data.treasure?.rarities?.[validRarity]?.ilvlScale ?? 1.0;
  const reqs = resolveItemRequirements(base, mythicDef || setDef || null, ethereal);
  const wepStats = resolveItemWeaponStats(
    base,
    mythicDef || setDef || null,
    safeIlvl,
    rarityScaleForWep,
    ethMult,
    superiorPct,
    cleanAffixes
  );

  const id = typeof rawItem.id === "string" && rawItem.id ? rawItem.id : generateUid("itm");
  const item = {
    id,
    ...buildItemLineage(rawItem, id),
    baseId: base.id,
    baseName: base.name,
    baseTier: base.baseTier || "normal",
    tierLabel: base.tierLabel || "凡品",
    ...(mythicTier ? { mythicTier, mythicTierLabel, perfectionPct, isPerfectRoll } : {}),
    name,
    slot: base.slot,
    icon: base.icon,
    sprite,
    rarity: validRarity,
    ilvl: safeIlvl,
    reqLevel,
    ...reqs,
    ...(wepStats || {}),
    ethereal,
    superior,
    superiorPct,
    failedUnique,
    sockets,
    maxSockets,
    socketedRunes,
    canSocketCube,
    identified,
    implicit,
    affixes: cleanAffixes,
    corrupted: Boolean(rawItem.corrupted),
    corruption,
    mythicId,
    setId,
    setPieceId,
    setName,
    runewordId,
    runewordMode,
    craftedStyle,
    runecraftKind,
    craftRuneId,
    craftRuneTier,
    pantheon,
    uniqueEffect,
    flavor,
  };
  item.powerScore = computeItemPower(item, data);
  return item;
}

export const INVENTORY_SORT_MODES = Object.freeze(["rarity", "slot", "power"]);

const DEFAULT_SLOT_ORDER = [
  "weapon",
  "offhand",
  "helm",
  "armor",
  "gloves",
  "boots",
  "belt",
  "amulet",
  "ring",
  "ring1",
  "ring2",
];

export function getItemQualityRank(item) {
  if (!item) return -1;
  if (item.rarity === "mythic") {
    const tier = item.mythicTier || "exceptional";
    if (tier === "tc87") return 10;
    if (tier === "elite") return 9;
    if (tier === "normal") return 7;
    return 8; // exceptional or default
  }
  if (isRunecraftItem(item)) return 6;
  if (item.rarity === "set") return 5;
  if (item.rarity === "rare") return 3;
  if (item.rarity === "magic") return 2;
  if (item.rarity === "normal") {
    return isGrayBaseItem(item) ? 1 : 0;
  }
  return 0;
}

export function getItemSlotOrder(slot, data = null) {
  const norm = slot === "ring1" || slot === "ring2" ? "ring" : slot;
  const slots = data?.vessels?.equipmentSlots;
  if (Array.isArray(slots) && slots.length > 0) {
    const idx = slots.findIndex((s) => s.id === norm || (norm === "ring" && s.id === "ring1"));
    if (idx !== -1) return idx;
  }
  const fbIdx = DEFAULT_SLOT_ORDER.indexOf(norm);
  return fbIdx !== -1 ? fbIdx : 99;
}

export function sortInventoryItems(items, mode = "rarity", data = null) {
  if (!Array.isArray(items)) return items;
  for (let i = items.length - 1; i >= 0; i--) {
    if (!items[i]) items.splice(i, 1);
  }
  const safeMode = INVENTORY_SORT_MODES.includes(mode) ? mode : "rarity";

  const tieBreak = (a, b) => {
    const ilvlDiff = (b.ilvl || 0) - (a.ilvl || 0);
    if (ilvlDiff !== 0) return ilvlDiff;
    const slotDiff = getItemSlotOrder(a.slot, data) - getItemSlotOrder(b.slot, data);
    if (slotDiff !== 0) return slotDiff;
    const nameDiff = String(a.name || a.baseName || "").localeCompare(String(b.name || b.baseName || ""));
    if (nameDiff !== 0) return nameDiff;
    return String(a.id || "").localeCompare(String(b.id || ""));
  };

  items.sort((a, b) => {
    const unidA = a.identified === false ? 0 : 1;
    const unidB = b.identified === false ? 0 : 1;
    const qDiff = getItemQualityRank(b) - getItemQualityRank(a);
    const pDiff = (b.powerScore || 0) - (a.powerScore || 0);

    if (safeMode === "slot") {
      const sDiff = getItemSlotOrder(a.slot, data) - getItemSlotOrder(b.slot, data);
      if (sDiff !== 0) return sDiff;
      if (qDiff !== 0) return qDiff;
      if (unidA !== unidB) return unidA - unidB;
      if (pDiff !== 0) return pDiff;
      return tieBreak(a, b);
    }

    if (safeMode === "power") {
      if (unidA !== unidB) return unidA - unidB;
      if (pDiff !== 0) return pDiff;
      if (qDiff !== 0) return qDiff;
      return tieBreak(a, b);
    }

    // Default: "rarity"
    if (qDiff !== 0) return qDiff;
    if (isRunecraftItem(a) && isRunecraftItem(b)) {
      const kDiff = (getRunecraftKind(a) === "word" ? 0 : 1) - (getRunecraftKind(b) === "word" ? 0 : 1);
      if (kDiff !== 0) return kDiff;
    }
    if (unidA !== unidB) return unidA - unidB;
    if (pDiff !== 0) return pDiff;
    return tieBreak(a, b);
  });

  return items;
}

