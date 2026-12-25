/**
 * 掉落與裝備生成系統：依 treasure.json / bases.json / affixes.json / mythics.json 生成裝備與通貨。
 * 支援 D2 風格遞迴 Treasure Class 與遞減尋寶率（MF）。
 */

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
    return `${num >= 0 ? "+" : ""}${(num * 100).toFixed(num % 0.01 === 0 ? 0 : 1)}%`;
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

export function computeItemPower(item, data) {
  if (!item) return 0;
  let score = 0;
  const add = (stat, val) => {
    const meta = getStatMeta(stat, data);
    score += (Number(val) || 0) * (meta.powerWeight ?? 1);
  };
  if (item.implicit) add(item.implicit.stat, item.implicit.value);
  for (const af of item.affixes || []) add(af.stat, af.value);
  if (item.corruption) add(item.corruption.stat, item.corruption.value);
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

function rollImplicit(base, ilvl, ilvlScale, data, rng) {
  const imp = base.implicit;
  const raw = randomFloat(imp.min, imp.max, rng) + (imp.perIlvl || 0) * Math.max(0, ilvl - 1);
  return {
    stat: imp.stat,
    value: roundStatValue(imp.stat, raw * ilvlScale, data),
  };
}

function pickAffixFromPool(pool, slot, effectiveIlvl, usedGroups, rng) {
  const eligible = pool.filter(
    (af) =>
      af.enabled !== false &&
      af.weight > 0 &&
      af.minIlvl <= effectiveIlvl &&
      af.slots.includes(slot) &&
      !usedGroups.has(af.group)
  );
  if (eligible.length === 0) return null;
  return weightedPick(eligible, (a) => a.weight, rng);
}

function buildAffixInstance(def, kind, ilvlScale, data, rng) {
  const raw = randomFloat(def.min, def.max, rng) * ilvlScale;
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

  const minAffixes = options.minAffixCount ?? rarityDef.affixMin;
  const maxAffixes = Math.max(minAffixes, options.maxAffixCount ?? rarityDef.affixMax);
  const affixTarget = maxAffixes <= 0 ? 0 : randomInt(minAffixes, maxAffixes, rng);

  const effectiveIlvl = safeIlvl + (options.tierFloorBonus || 0);
  const usedGroups = new Set();
  const affixes = [];
  let prefixCount = 0;
  let suffixCount = 0;
  const maxPerKind = rarity === "magic" ? 1 : 2;

  for (let i = 0; i < affixTarget; i++) {
    const canPre = prefixCount < maxPerKind;
    const canSuf = suffixCount < maxPerKind;
    let tryPrefixFirst = rng() < 0.5;
    if (canPre && !canSuf) tryPrefixFirst = true;
    if (!canPre && canSuf) tryPrefixFirst = false;

    const firstKind = tryPrefixFirst ? "prefix" : "suffix";
    const secondKind = tryPrefixFirst ? "suffix" : "prefix";

    let picked = null;
    let chosenKind = firstKind;

    const firstPool = firstKind === "prefix" ? data.affixes.prefixes : data.affixes.suffixes;
    picked = pickAffixFromPool(firstPool, base.slot, effectiveIlvl, usedGroups, rng);

    if (!picked && ((secondKind === "prefix" && canPre) || (secondKind === "suffix" && canSuf))) {
      const secondPool = secondKind === "prefix" ? data.affixes.prefixes : data.affixes.suffixes;
      picked = pickAffixFromPool(secondPool, base.slot, effectiveIlvl, usedGroups, rng);
      chosenKind = secondKind;
    }

    if (!picked) break;
    usedGroups.add(picked.group);
    if (chosenKind === "prefix") prefixCount += 1;
    else suffixCount += 1;
    affixes.push(buildAffixInstance(picked, chosenKind, 1, data, rng));
  }

  let name = base.name;
  if (rarity === "magic") {
    const pre = affixes.find((a) => a.kind === "prefix");
    const suf = affixes.find((a) => a.kind === "suffix");
    name = `${pre ? pre.name + "之" : ""}${base.name}${suf ? "・" + suf.name : ""}`;
  } else if (rarity === "rare") {
    const tp = data.affixes.rareTitlePrefixes;
    const ts = data.affixes.rareTitleSuffixes;
    const pName = tp[randomInt(0, tp.length - 1, rng)];
    const sName = ts[randomInt(0, ts.length - 1, rng)];
    name = `${pName}${sName}`;
  }

  const item = {
    id: options.preserveId || generateUid("itm"),
    baseId: base.id,
    baseName: base.name,
    name,
    slot: base.slot,
    icon: base.icon,
    sprite: base.sprite || null,
    rarity: rarityDef.id,
    ilvl: safeIlvl,
    implicit: rollImplicit(base, safeIlvl, ilvlScale, data, rng),
    affixes,
    corrupted: false,
    corruption: null,
    mythicId: null,
    pantheon: null,
    uniqueEffect: null,
    flavor: null,
  };
  item.powerScore = computeItemPower(item, data);
  return item;
}

export function createMythicItem(mythicId, ilvl, data, options = {}) {
  const rng = options.rng || Math.random;
  const mythic = data.maps.mythics.get(mythicId);
  if (!mythic) throw new Error(`找不到神話裝備：${mythicId}`);
  const base = data.maps.bases.get(mythic.baseId);
  if (!base) throw new Error(`神話裝備 ${mythicId} 參照不存在底材：${mythic.baseId}`);

  const safeIlvl = Math.max(mythic.minIlvl || 1, Math.round(ilvl || 1));
  const ilvlScale = data.treasure.rarities.mythic.ilvlScale ?? 1.2;

  const item = {
    id: options.preserveId || generateUid("myt"),
    baseId: base.id,
    baseName: base.name,
    name: mythic.name,
    slot: mythic.slot,
    icon: base.icon,
    sprite: mythic.sprite || base.sprite || null,
    rarity: "mythic",
    ilvl: safeIlvl,
    implicit: rollImplicit(base, safeIlvl, ilvlScale, data, rng),
    affixes: mythic.fixedAffixes.map((af) => ({
      ...af,
      kind: "mythic",
      group: af.stat,
    })),
    corrupted: false,
    corruption: null,
    mythicId: mythic.id,
    pantheon: mythic.pantheon,
    uniqueEffect: JSON.parse(JSON.stringify(mythic.uniqueEffect)),
    flavor: mythic.flavor || "",
  };
  item.powerScore = computeItemPower(item, data);
  return item;
}

function getEffectiveMf(mfPct, factor, formula) {
  const mf = Math.max(0, (Number(mfPct) || 0) * 100) * factor;
  if (mf <= 0) return 1;
  const bonus = (mf * formula.multiplier) / (mf + formula.offset);
  return 1 + bonus / 100;
}

function rollRarity(rarityWeights, magicFind, data, rng) {
  const formula = data.treasure.magicFindFormula;
  const weighted = [];
  for (const [rarity, baseWeight] of Object.entries(rarityWeights)) {
    const w = Math.max(0, Number(baseWeight) || 0);
    if (w <= 0) continue;
    let mult = 1;
    if (rarity === "mythic") mult = getEffectiveMf(magicFind, formula.mythicFactor, formula);
    else if (rarity === "rare") mult = getEffectiveMf(magicFind, formula.rareFactor, formula);
    else if (rarity === "magic") mult = getEffectiveMf(magicFind, formula.magicFactor, formula);
    weighted.push({ rarity, weight: w * mult });
  }
  const picked = weightedPick(weighted, (x) => x.weight, rng);
  return picked ? picked.rarity : "normal";
}

export function createEquipmentDrop(ilvl, rarityWeights, magicFind, data, rng = Math.random) {
  const rarity = rollRarity(rarityWeights, magicFind, data, rng);
  if (rarity === "mythic") {
    const pool = data.maps.activeMythics.filter((m) => m.minIlvl <= ilvl);
    const chosen = weightedPick(pool.length > 0 ? pool : data.maps.activeMythics, (m) => m.weight, rng);
    if (chosen) {
      return createMythicItem(chosen.id, ilvl, data, { rng });
    }
  }
  const bases = data.bases.bases.filter((b) => b.minIlvl <= ilvl);
  const chosenBase = bases[randomInt(0, bases.length - 1, rng)] || data.bases.bases[0];
  return createItemFromBase(chosenBase.id, ilvl, rarity === "mythic" ? "rare" : rarity, data, { rng });
}

export function rollTreasureClass(tcId, context, data, depth = 0) {
  if (depth > 4) return [];
  const tc = data.treasure.treasureClasses[tcId];
  if (!tc) return [];

  const rng = context.rng || Math.random;
  const ilvl = Math.max(1, Math.round(context.ilvl || 1));
  const magicFind = Number(context.magicFind || 0);
  const drops = [];

  const pool = [...tc.entries];
  if (tc.noDropWeight > 0) {
    pool.push({ type: "nodrop", weight: tc.noDropWeight });
  }

  for (let i = 0; i < (tc.picks || 1); i++) {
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
      const item = createEquipmentDrop(itemIlvl, entry.rarityWeights, magicFind, data, rng);
      drops.push({ type: "equipment", item });
    }
  }
  return drops;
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

export function sanitizeItem(rawItem, data) {
  if (!rawItem || typeof rawItem !== "object") return null;
  const base = data.maps.bases.get(rawItem.baseId);
  if (!base) return null;
  const validRarity = data.treasure.rarities[rawItem.rarity] ? rawItem.rarity : "normal";
  const safeIlvl = Math.max(1, Math.min(999, Math.round(Number(rawItem.ilvl) || 1)));

  const cleanAffixes = Array.isArray(rawItem.affixes)
    ? rawItem.affixes
        .filter((af) => af && typeof af.stat === "string" && Number.isFinite(Number(af.value)))
        .map((af) => ({
          id: String(af.id || af.stat),
          name: String(af.name || getStatLabel(af.stat, data)),
          kind: String(af.kind || "prefix"),
          tier: Number.isFinite(Number(af.tier)) ? Number(af.tier) : 3,
          group: String(af.group || af.stat),
          stat: af.stat,
          value: Number(af.value),
          ...(af.pantheonTag ? { pantheonTag: String(af.pantheonTag) } : {}),
        }))
    : [];

  const implicit =
    rawItem.implicit && typeof rawItem.implicit.stat === "string" && Number.isFinite(Number(rawItem.implicit.value))
      ? { stat: rawItem.implicit.stat, value: Number(rawItem.implicit.value) }
      : { stat: base.implicit.stat, value: base.implicit.min };

  const corruption =
    rawItem.corruption &&
    typeof rawItem.corruption.stat === "string" &&
    Number.isFinite(Number(rawItem.corruption.value))
      ? {
          id: String(rawItem.corruption.id || "cor"),
          label: String(rawItem.corruption.label || "獄火侵蝕"),
          stat: rawItem.corruption.stat,
          value: Number(rawItem.corruption.value),
        }
      : null;

  let mythicId = null;
  let pantheon = null;
  let uniqueEffect = null;
  let flavor = rawItem.flavor ? String(rawItem.flavor) : null;
  if (rawItem.mythicId && data.maps.mythics.has(rawItem.mythicId)) {
    const mDef = data.maps.mythics.get(rawItem.mythicId);
    mythicId = mDef.id;
    pantheon = mDef.pantheon;
    uniqueEffect = JSON.parse(JSON.stringify(mDef.uniqueEffect));
    flavor = mDef.flavor || flavor;
  }

  const item = {
    id: typeof rawItem.id === "string" && rawItem.id ? rawItem.id : generateUid("itm"),
    baseId: base.id,
    baseName: base.name,
    name: typeof rawItem.name === "string" && rawItem.name ? rawItem.name : base.name,
    slot: base.slot,
    icon: base.icon,
    sprite: (mythicId && data.maps.mythics.get(mythicId)?.sprite) || base.sprite || null,
    rarity: validRarity,
    ilvl: safeIlvl,
    implicit,
    affixes: cleanAffixes,
    corrupted: Boolean(rawItem.corrupted),
    corruption,
    mythicId,
    pantheon,
    uniqueEffect,
    flavor,
  };
  item.powerScore = computeItemPower(item, data);
  return item;
}
