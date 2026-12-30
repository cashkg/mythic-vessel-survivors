/**
 * 4×4 獨立咒符匣系統（v2.0 Phase 2）：
 * - 無循環依賴（不匯入 loot.js / state.js）
 * - 6 種形狀：1x1, 1x2, 2x1, 1x3, 3x1, 2x2（不可旋轉，橫直並存保留拼圖取捨）
 * - 放入角色的 4×4 咒符匣才生效（未鑑定咒符阻擋放入與重洗）
 */

import { buildItemLineage, bumpItemVersion } from "./onlinePrep.js";

let charmUid = 0;

function generateCharmUid() {
  charmUid += 1;
  return `chm_${Date.now().toString(36)}_${charmUid.toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

function localRandomFloat(min, max, rng = Math.random) {
  return min + (max - min) * rng();
}

function localRandomInt(min, max, rng = Math.random) {
  const lo = Math.ceil(Math.min(min, max));
  const hi = Math.floor(Math.max(min, max));
  return lo + Math.floor(rng() * (hi - lo + 1));
}

function localWeightedPick(list, weightFn = (x) => x.weight, rng = Math.random) {
  let total = 0;
  for (const item of list) total += Math.max(0, Number(weightFn(item)) || 0);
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

function roundStat(statKey, val, data) {
  const meta = data.affixes?.statLabels?.[statKey];
  if (meta?.format === "int") return Math.round(val);
  if (meta?.format === "pct") return Number(val.toFixed(3));
  return Number(val.toFixed(1));
}

function computeCharmPower(charm, data) {
  let score = 0;
  for (const af of charm?.affixes || []) {
    const meta = data.affixes?.statLabels?.[af.stat];
    score += (Number(af.value) || 0) * (meta?.powerWeight ?? 1);
  }
  return Math.max(0, Math.round(score));
}

function rollCharmAffixes(shape, ilvl, data, rng, magicFind = 0) {
  const safeIlvl = Math.max(1, Math.round(ilvl || 1));
  const mfPct = Math.max(0, (Number(magicFind) || 0) * 100);
  const mfCap = data?.treasure?.magicFindFormula?.charmRareCap ?? 600;
  const mfMult = mfPct > 0 ? 1 + Math.floor((mfPct * mfCap) / (mfPct + mfCap)) / 100 : 1;
  const baseRare = safeIlvl >= 55 ? 0.28 : safeIlvl >= 25 ? 0.20 : 0.12;
  const isRare = shape.id === "square_2x2" ? true : rng() < Math.min(0.75, baseRare * mfMult);
  const count = isRare ? localRandomInt(2, 3, rng) : localRandomInt(1, 2, rng);
  const scale = (shape.scale || 1.0) * (1 + Math.max(0, safeIlvl - 1) * 0.045);

  const prefixes = (data.charms?.prefixes || []).filter(
    (p) => (p.minIlvl || 1) <= safeIlvl && (!p.shapes || p.shapes.includes(shape.id))
  );
  const suffixes = (data.charms?.suffixes || []).filter(
    (s) => (s.minIlvl || 1) <= safeIlvl && (!s.shapes || s.shapes.includes(shape.id))
  );

  const usedGroups = new Set();
  const affixes = [];
  for (let i = 0; i < count; i++) {
    const pickPre = i % 2 === 0;
    const primary = pickPre ? prefixes : suffixes;
    const secondary = pickPre ? suffixes : prefixes;
    let pool = primary.filter((a) => !usedGroups.has(a.group));
    let kind = pickPre ? "prefix" : "suffix";
    if (pool.length === 0) {
      pool = secondary.filter((a) => !usedGroups.has(a.group));
      kind = pickPre ? "suffix" : "prefix";
    }
    if (pool.length === 0) break;
    const chosen = localWeightedPick(pool, (a) => a.weight || 1, rng);
    if (!chosen) break;
    usedGroups.add(chosen.group);
    const isInt = data.affixes?.statLabels?.[chosen.stat]?.format === "int";
    const val = isInt
      ? Math.round(localRandomFloat(chosen.min, chosen.max, rng))
      : roundStat(chosen.stat, localRandomFloat(chosen.min, chosen.max, rng) * scale, data);
    affixes.push({
      id: chosen.id,
      name: chosen.name,
      kind,
      group: chosen.group,
      stat: chosen.stat,
      value: val,
      ...(chosen.pantheonTag ? { pantheonTag: chosen.pantheonTag } : {}),
    });
  }

  const pre = affixes.find((a) => a.kind === "prefix");
  const suf = affixes.find((a) => a.kind === "suffix");
  const name = `${pre ? pre.name : ""}${shape.name}${suf ? "・" + suf.name : ""}`;
  return { rarity: isRare ? "rare" : "magic", affixes, name };
}

export function createCharmDrop(ilvl, data, options = {}) {
  const rng = options.rng || Math.random;
  const safeIlvl = Math.max(1, Math.round(ilvl || 1));
  const shapes = data.charms?.shapes || [];
  const eligible = shapes.filter((s) => (s.minIlvl || 1) <= safeIlvl);
  const shape = options.shapeId
    ? data.maps?.charmShapes?.get(options.shapeId) || eligible[0]
    : localWeightedPick(eligible.length > 0 ? eligible : shapes, (s) => s.weight || 1, rng);
  if (!shape) return null;

  const rolled = rollCharmAffixes(shape, safeIlvl, data, rng, options.magicFind || 0);
  const id = options.preserveId || generateCharmUid();
  const charm = {
    id,
    ...buildItemLineage(
      {
        ...(options.lineage || {}),
        origin: options.origin || options.lineage?.origin || "drop",
        originRunId: options.originRunId ?? options.lineage?.originRunId ?? null,
      },
      id
    ),
    name: rolled.name,
    shapeId: shape.id,
    w: shape.w,
    h: shape.h,
    ilvl: safeIlvl,
    rarity: rolled.rarity,
    icon: shape.icon || "◆",
    color: rolled.rarity === "rare" ? "#facc15" : shape.color || "#60a5fa",
    identified: options.identified !== undefined ? Boolean(options.identified) : false,
    affixes: rolled.affixes,
  };
  charm.powerScore = computeCharmPower(charm, data);
  return charm;
}

export function createSunderCharm(element, tier = 1, data, options = {}) {
  const cfg = data.charms?.sunderCharms;
  const def = data.maps?.sunderCharmsByElement?.get(element) || cfg?.definitions?.find((d) => d.element === element);
  if (!cfg || !def) return null;
  const safeTier = Math.max(1, Math.min(3, Math.round(Number(tier) || 1)));
  const tierDef = cfg.tiers?.[String(safeTier)] || cfg.tiers?.["1"];
  if (!tierDef) return null;
  const isPhys = element === "physical";
  const selfPenaltyText =
    safeTier === 3
      ? "無懲罰（零代價）"
      : isPhys
      ? `自身承傷 +${Math.round((tierDef.physicalTakenPenalty || 0) * 100)}%`
      : `狀態抗性 ${Math.round((tierDef.elementStatusResistPenalty || 0) * 100)}%、護甲 ${tierDef.elementArmorPenalty || 0}`;
  const defaultIlvl = safeTier === 3 ? 85 : safeTier === 2 ? 70 : 55;
  const id = options.preserveId || generateCharmUid();
  const charm = {
    id,
    ...buildItemLineage(
      {
        ...(options.lineage || {}),
        origin: options.origin || options.lineage?.origin || "drop",
        originRunId: options.originRunId ?? options.lineage?.originRunId ?? null,
      },
      id
    ),
    name: `${tierDef.prefix}・${def.name}`,
    baseName: def.name,
    shapeId: cfg.shapeId || "tall_1x3",
    w: 1,
    h: 3,
    ilvl: Math.max(1, Math.round(Number(options.ilvl) || defaultIlvl)),
    rarity: "sunder",
    isSunder: true,
    sunderElement: element,
    sunderTier: safeTier,
    sunderTierPrefix: tierDef.prefix,
    tagTransition: def.tagTransition || "免疫 → 破免",
    icon: def.icon || "❖",
    color: tierDef.color || def.color || "#c084fc",
    identified: options.identified !== undefined ? Boolean(options.identified) : false,
    affixes: [],
    sunderMeta: {
      enemyResistAfter: tierDef.enemyResistAfter ?? 0.85,
      sunderBonusDmgPct: tierDef.sunderBonusDmgPct ?? 0,
      elementPenetration: tierDef.elementPenetration ?? 0,
      physicalTakenPenalty: isPhys ? (tierDef.physicalTakenPenalty || 0) : 0,
      elementStatusResistPenalty: isPhys ? 0 : (tierDef.elementStatusResistPenalty || 0),
      elementArmorPenalty: isPhys ? 0 : (tierDef.elementArmorPenalty || 0),
      selfPenaltyText,
    },
  };
  charm.powerScore = 100 * safeTier + Math.round((tierDef.sunderBonusDmgPct || 0) * 200);
  return charm;
}

export function upgradeSunderCharm(charm, data) {
  if (!charm || !charm.isSunder) return null;
  const curTier = Math.max(1, Math.round(Number(charm.sunderTier) || 1));
  if (curTier >= 3) return null;
  const next = createSunderCharm(charm.sunderElement, curTier + 1, data, {
    preserveId: charm.id,
    identified: true,
    ilvl: Math.max(charm.ilvl || 55, curTier + 1 === 3 ? 85 : 70),
    lineage: {
      itemUid: charm.itemUid || charm.id,
      seasonId: charm.seasonId || "offline",
      mode: charm.mode || "offline",
      origin: charm.origin || "drop",
      originRunId: charm.originRunId ?? null,
      tradeCount: charm.tradeCount || 0,
      maxTrades: charm.maxTrades ?? null,
      boundAccountId: charm.boundAccountId ?? null,
      escrowListingId: charm.escrowListingId ?? null,
      schemaVersion: charm.schemaVersion || 2,
      version: Math.max(1, Math.round(Number(charm.version) || 1)),
    },
  });
  if (!next) return null;
  Object.assign(charm, next);
  bumpItemVersion(charm, "forge");
  return charm;
}

function clampCharmAffixValue(af, shape, ilvl, data) {
  const val = Number(af.value);
  if (!Number.isFinite(val)) return 0;
  const pools = [...(data.charms?.prefixes || []), ...(data.charms?.suffixes || [])];
  const exact = pools.find((p) => p.id === af.id);
  const scale = (shape?.scale || 1.0) * (1 + Math.max(0, ilvl - 1) * 0.045) * 1.05;
  const isInt = data.affixes?.statLabels?.[af.stat]?.format === "int";
  if (exact && Number.isFinite(Number(exact.max))) {
    const minV = Number.isFinite(Number(exact.min)) ? Number(exact.min) : 0;
    const maxV = isInt ? Number(exact.max) : Number(exact.max) * scale;
    const lo = Math.min(0, minV);
    return roundStat(af.stat, Math.max(lo, Math.min(maxV, val)), data);
  }
  const sameStat = pools.filter((p) => p.stat === af.stat && Number.isFinite(Number(p.max)));
  if (sameStat.length > 0) {
    const rawMax = Math.max(...sameStat.map((p) => Number(p.max)));
    const maxV = isInt ? rawMax : rawMax * scale;
    return roundStat(af.stat, Math.max(0, Math.min(maxV, val)), data);
  }
  return roundStat(af.stat, Math.max(0, val), data);
}

export function sanitizeCharm(raw, data) {
  if (!raw || typeof raw !== "object") return null;
  if (raw.isSunder && raw.sunderElement && data.maps?.sunderCharmsByElement?.has(raw.sunderElement)) {
    const id = typeof raw.id === "string" && raw.id ? raw.id : undefined;
    return createSunderCharm(raw.sunderElement, Math.max(1, Math.min(3, Math.round(Number(raw.sunderTier) || 1))), data, {
      preserveId: id,
      identified: typeof raw.identified === "boolean" ? raw.identified : true,
      ilvl: Math.max(1, Math.min(999, Math.round(Number(raw.ilvl) || 55))),
      lineage: raw,
    });
  }
  const shape = data.maps?.charmShapes?.get(raw.shapeId) || data.charms?.shapes?.[0];
  if (!shape) return null;
  const safeIlvl = Math.max(1, Math.min(999, Math.round(Number(raw.ilvl) || 1)));
  const affixes = Array.isArray(raw.affixes)
    ? raw.affixes
        .filter((a) => a && typeof a.stat === "string" && Number.isFinite(Number(a.value)))
        .slice(0, 4)
        .map((a) => ({
          id: String(a.id || a.stat),
          name: String(a.name || a.stat),
          kind: String(a.kind || "prefix"),
          group: String(a.group || a.stat),
          stat: a.stat,
          value: clampCharmAffixValue(a, shape, safeIlvl, data),
          ...(a.pantheonTag ? { pantheonTag: String(a.pantheonTag) } : {}),
        }))
    : [];
  const rarity = raw.rarity === "rare" ? "rare" : "magic";
  const id = typeof raw.id === "string" && raw.id ? raw.id : generateCharmUid();
  const charm = {
    id,
    ...buildItemLineage(raw, id),
    name: typeof raw.name === "string" && raw.name ? raw.name : shape.name,
    shapeId: shape.id,
    w: shape.w,
    h: shape.h,
    ilvl: safeIlvl,
    rarity,
    icon: shape.icon || "◆",
    color: rarity === "rare" ? "#facc15" : shape.color || "#60a5fa",
    identified: typeof raw.identified === "boolean" ? raw.identified : true,
    affixes,
  };
  charm.powerScore = computeCharmPower(charm, data);
  return charm;
}

export function canPlaceCharmInBox(charmBox, charm, gx, gy, data, ignoreCharmId = null) {
  const gw = data.charms?.gridWidth ?? 4;
  const gh = data.charms?.gridHeight ?? 4;
  if (!charm || !Number.isInteger(gx) || !Number.isInteger(gy)) return false;
  if (gx < 0 || gy < 0 || gx + charm.w > gw || gy + charm.h > gh) return false;

  for (const entry of charmBox || []) {
    if (!entry?.charm || entry.charm.id === ignoreCharmId) continue;
    const ex = entry.x;
    const ey = entry.y;
    const ew = entry.charm.w;
    const eh = entry.charm.h;
    const overlap = !(gx + charm.w <= ex || ex + ew <= gx || gy + charm.h <= ey || ey + eh <= gy);
    if (overlap) return false;
  }
  return true;
}

export function placeCharmInBox(persistent, char, charmId, gx, gy, data) {
  const shared = persistent?.shared || persistent;
  if (!char || !shared) return { ok: false, message: "角色或倉庫不存在。" };
  if (!Array.isArray(char.charmBox)) char.charmBox = [];
  if (!Array.isArray(shared.charmBag)) shared.charmBag = [];

  // 若已在咒符匣內，則執行移動
  const placedIdx = char.charmBox.findIndex((e) => e?.charm?.id === charmId);
  if (placedIdx !== -1) {
    const entry = char.charmBox[placedIdx];
    if (!canPlaceCharmInBox(char.charmBox, entry.charm, gx, gy, data, charmId)) {
      return { ok: false, message: "無法放置於此格（超出邊界或與其他咒符重疊；咒符不可旋轉）。" };
    }
    entry.x = gx;
    entry.y = gy;
    return { ok: true, charm: entry.charm, moved: true, message: `已移動「${entry.charm.name}」至 (${gx + 1}, ${gy + 1})。` };
  }

  const bagIdx = shared.charmBag.findIndex((c) => c && c.id === charmId);
  if (bagIdx === -1) return { ok: false, message: "找不到指定的咒符。" };
  const charm = shared.charmBag[bagIdx];
  if (charm.identified === false) {
    return { ok: false, message: "未鑑定咒符無法放入咒符匣，請先鑑定。" };
  }
  if (!canPlaceCharmInBox(char.charmBox, charm, gx, gy, data)) {
    return { ok: false, message: "無法放置於此格（空間不足或重疊；咒符不可旋轉）。" };
  }
  shared.charmBag.splice(bagIdx, 1);
  char.charmBox.push({ x: gx, y: gy, charm });
  return { ok: true, charm, moved: false, message: `已將「${charm.name}」鑲入 4×4 咒符匣！` };
}

export function removeCharmFromBox(persistent, char, charmId, data) {
  const shared = persistent?.shared || persistent;
  if (!char || !shared) return { ok: false, message: "角色或倉庫不存在。" };
  if (!Array.isArray(char.charmBox)) char.charmBox = [];
  if (!Array.isArray(shared.charmBag)) shared.charmBag = [];
  const cap = data.charms?.charmBagCapacity ?? 40;
  if (shared.charmBag.length >= cap) {
    return { ok: false, message: `共享咒符袋已滿（上限 ${cap}）。` };
  }
  const idx = char.charmBox.findIndex((e) => e?.charm?.id === charmId);
  if (idx === -1) return { ok: false, message: "咒符匣中找不到此咒符。" };
  const [entry] = char.charmBox.splice(idx, 1);
  shared.charmBag.unshift(entry.charm);
  return { ok: true, charm: entry.charm, message: `已將「${entry.charm.name}」移回共享咒符袋。` };
}

export function identifyCharm(charm, persistent) {
  if (!charm || charm.identified) return false;
  charm.identified = true;
  const shared = persistent?.shared || persistent;
  if (shared?.stats) shared.stats.itemsIdentified = (shared.stats.itemsIdentified || 0) + 1;
  return true;
}

export function identifyAllCharms(persistent) {
  const shared = persistent?.shared || persistent;
  let count = 0;
  for (const ch of shared?.charmBag || []) {
    if (identifyCharm(ch, persistent)) count += 1;
  }
  return { count };
}

export function rerollCharm(charm, data, rng = Math.random) {
  if (!charm || charm.isSunder) return null;
  const shape = data.maps?.charmShapes?.get(charm.shapeId);
  if (!shape) return null;
  const rolled = rollCharmAffixes(shape, charm.ilvl, data, rng);
  charm.name = rolled.name;
  charm.rarity = rolled.rarity;
  charm.color = rolled.rarity === "rare" ? "#facc15" : shape.color || "#60a5fa";
  charm.affixes = rolled.affixes;
  charm.identified = true;
  bumpItemVersion(charm, "forge");
  charm.powerScore = computeCharmPower(charm, data);
  return charm;
}

export function salvageCharmFromBag(persistent, charmId, data, grantCurrencyFn) {
  const shared = persistent?.shared || persistent;
  if (!Array.isArray(shared?.charmBag)) return { ok: false, message: "共享咒符袋不存在。" };
  const idx = shared.charmBag.findIndex((c) => c && c.id === charmId);
  if (idx === -1) return { ok: false, message: "找不到指定的咒符。" };
  if (shared.charmBag[idx].isSunder) {
    return { ok: false, message: "破免咒符受高階保障保護，不可拆解。" };
  }
  const [charm] = shared.charmBag.splice(idx, 1);
  const formula = data.forgeRules?.salvageYields?.charm || {};
  const yields = {};
  for (const [cid, spec] of Object.entries(formula)) {
    const amt = Math.max(0, Math.round((spec.base || 0) + (spec.perIlvl || 0) * Math.max(0, (charm.ilvl || 1) - 1)));
    if (amt > 0) {
      yields[cid] = amt;
      grantCurrencyFn?.(persistent, cid, amt);
    }
  }
  if (shared.stats) shared.stats.itemsSalvaged = (shared.stats.itemsSalvaged || 0) + 1;
  return { ok: true, charm, yields, message: `已拆解咒符「${charm.identified === false ? "未鑑定咒符" : charm.name}」。` };
}

export function collectActiveCharmStats(char) {
  const map = {};
  for (const entry of char?.charmBox || []) {
    const c = entry?.charm;
    if (!c || c.identified === false || c.isSunder) continue;
    for (const af of c.affixes || []) {
      map[af.stat] = (map[af.stat] || 0) + (Number(af.value) || 0);
    }
  }
  return map;
}

export function collectActiveSunderMap(char, data) {
  const byElement = {};
  const highestCharms = new Map();
  for (const entry of char?.charmBox || []) {
    const c = entry?.charm;
    if (!c || c.identified === false || !c.isSunder || !c.sunderElement) continue;
    const cur = highestCharms.get(c.sunderElement);
    if (!cur || (c.sunderTier || 1) > (cur.sunderTier || 1)) {
      highestCharms.set(c.sunderElement, c);
    }
  }
  let playerDamageTakenPct = 0;
  let statusResistDelta = 0;
  let armorDelta = 0;
  const active = [];
  for (const [el, c] of highestCharms.entries()) {
    const tier = Math.max(1, Math.min(3, Math.round(Number(c.sunderTier) || 1)));
    const tierDef = data?.charms?.sunderCharms?.tiers?.[String(tier)] || c.sunderMeta || {};
    const isPhys = el === "physical";
    const meta = {
      element: el,
      tier,
      enemyResistAfter: tierDef.enemyResistAfter ?? c.sunderMeta?.enemyResistAfter ?? 0.85,
      sunderBonusDmgPct: tierDef.sunderBonusDmgPct ?? c.sunderMeta?.sunderBonusDmgPct ?? 0,
      elementPenetration: tierDef.elementPenetration ?? c.sunderMeta?.elementPenetration ?? 0,
      charmId: c.id,
      charmName: c.name,
    };
    byElement[el] = meta;
    active.push(meta);
    if (isPhys) {
      playerDamageTakenPct += tierDef.physicalTakenPenalty ?? c.sunderMeta?.physicalTakenPenalty ?? 0;
    } else {
      statusResistDelta += tierDef.elementStatusResistPenalty ?? c.sunderMeta?.elementStatusResistPenalty ?? 0;
      armorDelta += tierDef.elementArmorPenalty ?? c.sunderMeta?.elementArmorPenalty ?? 0;
    }
  }
  return {
    byElement,
    active,
    penalties: { playerDamageTakenPct, statusResistDelta, armorDelta },
  };
}
