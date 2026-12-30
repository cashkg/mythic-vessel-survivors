/**
 * 32 符文與 B1×B2 隨機混合符文之語引擎（v2.0 Phase 2）：
 * - 無循環依賴（不匯入 loot.js / state.js）
 * - 8 神系 × 4 階 = 32 原創符文，共享符文袋堆疊存放
 * - 1A：同神系 3 合 1 升階 ＋ 2 枚同階符文跨神系轉換
 * - 2AB1：B1「純系神諭（嚴格遞增階級）」與 B2「異系共鳴（跨神系混鑲）」共存，
 *         兩者皆從對應孔數／部位的八神系混合符文之語池隨機開出 1 件。
 */

import { bumpItemVersion } from "./onlinePrep.js";

function localRandomInt(min, max, rng = Math.random) {
  const lo = Math.ceil(Math.min(min, max));
  const hi = Math.floor(Math.max(min, max));
  return lo + Math.floor(rng() * (hi - lo + 1));
}

function localRandomFloat(min, max, rng = Math.random) {
  return min + (max - min) * rng();
}

function localWeightedPick(list, weightFn = (x) => x.weight, rng = Math.random) {
  let total = 0;
  for (const item of list) {
    total += Math.max(0, Number(weightFn(item)) || 0);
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

function roundAffixValue(statKey, rawValue, data) {
  const meta = data.affixes?.statLabels?.[statKey];
  if (meta?.format === "int") return Math.round(rawValue);
  if (meta?.format === "pct") return Number(rawValue.toFixed(3));
  return Number(rawValue.toFixed(1));
}

function getSharedBucket(persistent) {
  return persistent?.shared || persistent;
}

function ensureRunePouch(persistent) {
  const bucket = getSharedBucket(persistent);
  if (!bucket.runes || typeof bucket.runes !== "object") bucket.runes = {};
  return bucket.runes;
}

export function getRuneCount(persistent, runeId) {
  const pouch = getSharedBucket(persistent)?.runes;
  if (!pouch || !runeId) return 0;
  return Math.max(0, Math.round(Number(pouch[runeId]) || 0));
}

export function getTotalRuneCount(persistent) {
  const pouch = getSharedBucket(persistent)?.runes;
  if (!pouch) return 0;
  let sum = 0;
  for (const v of Object.values(pouch)) {
    sum += Math.max(0, Math.round(Number(v) || 0));
  }
  return sum;
}

export function grantRune(persistent, runeId, amount = 1) {
  const val = Math.max(0, Math.round(Number(amount) || 0));
  if (val <= 0 || !runeId) return 0;
  const pouch = ensureRunePouch(persistent);
  pouch[runeId] = (pouch[runeId] || 0) + val;
  return pouch[runeId];
}

export function rollRuneDrop(ilvl, data, rng = Math.random, context = {}) {
  const list = data.runes?.runes || [];
  if (list.length === 0) return null;
  const safeIlvl = Math.max(1, Math.round(ilvl || 1));
  const mode = context?.mode || "";
  const actNum = Number(context?.actNum) || 0;
  const fearTier = Number(context?.fearTier) || 0;
  const eligible = list.filter((r) => {
    if ((r.minIlvl || 1) > safeIlvl) return false;
    if (r.tier >= 4 && mode === "campaign" && actNum > 0 && actNum < 7) return false;
    return true;
  });
  const pool = eligible.length > 0 ? eligible : list.filter((r) => r.tier === 1);
  const fearT4Mult = mode === "fear" ? 1 + Math.min(0.65, Math.max(0, fearTier - 1) * 0.07) : 1;
  const picked = localWeightedPick(
    pool,
    (r) => {
      const baseW = Number(r.weight) || 1;
      return r.tier >= 4 ? baseW * fearT4Mult : baseW;
    },
    rng
  );
  return picked ? picked.id : pool[0]?.id || null;
}

export function getRuneSocketBonus(runeId, slot, data) {
  const runeDef = data.maps?.runes?.get(runeId);
  if (!runeDef) return null;
  const eff = runeDef.socketEffects?.[slot] || runeDef.socketEffects?.armor;
  if (!eff) return null;
  return {
    runeId: runeDef.id,
    runeName: runeDef.name,
    shortName: runeDef.shortName,
    glyph: runeDef.glyph,
    tier: runeDef.tier,
    color: runeDef.color,
    pantheon: runeDef.pantheon,
    stat: eff.stat,
    value: eff.value,
  };
}

export function getNextTierRune(runeDef, data) {
  if (!runeDef) return null;
  const maxTier = data.runes?.upgradeConfig?.maxTier || 4;
  if (runeDef.tier >= maxTier) return null;
  const group = data.maps?.runesByPantheon?.get(runeDef.pantheon) || [];
  return group.find((r) => r.tier === runeDef.tier + 1) || null;
}

export function canUpgradeRune(persistent, runeId, data) {
  const runeDef = data.maps?.runes?.get(runeId);
  if (!runeDef) return { ok: false, reason: "找不到該符文。" };
  const ratio = data.runes?.upgradeConfig?.ratio || 3;
  const nextRune = getNextTierRune(runeDef, data);
  if (!nextRune) return { ok: false, reason: "已達最高階（T4 太初神印）。" };
  const owned = getRuneCount(persistent, runeId);
  if (owned < ratio) {
    return { ok: false, reason: `需要 ${ratio} 枚「${runeDef.name}」（目前 ${owned} 枚）。` };
  }
  return { ok: true, runeDef, nextRune, ratio, owned };
}

export function upgradeRune(persistent, runeId, data) {
  const check = canUpgradeRune(persistent, runeId, data);
  if (!check.ok) return { ok: false, message: check.reason };
  const pouch = ensureRunePouch(persistent);
  pouch[runeId] = Math.max(0, (pouch[runeId] || 0) - check.ratio);
  grantRune(persistent, check.nextRune.id, 1);
  return {
    ok: true,
    consumedRune: check.runeDef,
    resultRune: check.nextRune,
    message: `已合成 ${check.ratio} 枚「${check.runeDef.name}」→「${check.nextRune.glyph} ${check.nextRune.name}」！`,
  };
}

export function canConvertRune(persistent, runeId, data) {
  const runeDef = data.maps?.runes?.get(runeId);
  if (!runeDef) return { ok: false, reason: "找不到該符文。" };
  const cfg = data.runes?.upgradeConfig?.convertCost || { runeCount: 2, essence: 6, gold: 40 };
  const shared = getSharedBucket(persistent);
  const owned = getRuneCount(persistent, runeId);
  if (owned < cfg.runeCount) {
    return { ok: false, reason: `需要 ${cfg.runeCount} 枚「${runeDef.name}」（目前 ${owned}）。` };
  }
  if ((shared.currencies?.essence || 0) < cfg.essence) {
    return { ok: false, reason: `分解精華不足（需要 ${cfg.essence}）。` };
  }
  if ((shared.currencies?.gold || 0) < cfg.gold) {
    return { ok: false, reason: `金幣不足（需要 ${cfg.gold}）。` };
  }
  const pool = (data.runes?.runes || []).filter(
    (r) => r.tier === runeDef.tier && r.pantheon !== runeDef.pantheon
  );
  if (pool.length === 0) return { ok: false, reason: "沒有同階其他神系符文可供轉換。" };
  return { ok: true, runeDef, cfg, pool };
}

export function convertRuneCrossPantheon(persistent, runeId, data, rng = Math.random) {
  const check = canConvertRune(persistent, runeId, data);
  if (!check.ok) return { ok: false, message: check.reason };
  const pouch = ensureRunePouch(persistent);
  const shared = getSharedBucket(persistent);
  pouch[runeId] = Math.max(0, (pouch[runeId] || 0) - check.cfg.runeCount);
  shared.currencies.essence = Math.max(0, (shared.currencies.essence || 0) - check.cfg.essence);
  shared.currencies.gold = Math.max(0, (shared.currencies.gold || 0) - check.cfg.gold);
  const picked = check.pool[localRandomInt(0, check.pool.length - 1, rng)];
  grantRune(persistent, picked.id, 1);
  return {
    ok: true,
    consumedRune: check.runeDef,
    resultRune: picked,
    message: `跨系轉換完成：獲得「${picked.glyph} ${picked.name}」（T${picked.tier}）！`,
  };
}

export function evaluateRunewordSequence(slot, totalSockets, runeIds, data) {
  const rules = data.runewords?.triggerRules;
  if (!rules || !Array.isArray(runeIds)) {
    return { matched: false, mode: null, reason: "無效的符文序列。" };
  }
  if (!rules.validSocketCounts.includes(totalSockets)) {
    return { matched: false, mode: null, reason: `此孔數（${totalSockets} 孔）不支援符文之語。` };
  }
  if (runeIds.length !== totalSockets) {
    return { matched: false, mode: null, reason: `尚缺 ${totalSockets - runeIds.length} 枚符文。` };
  }

  const defs = runeIds.map((id) => data.maps?.runes?.get(id)).filter(Boolean);
  if (defs.length !== totalSockets) {
    return { matched: false, mode: null, reason: "序列內包含無效符文。" };
  }

  const tiers = defs.map((d) => d.tier);
  const pantheons = new Set(defs.map((d) => d.pantheon));
  const tierSum = tiers.reduce((acc, t) => acc + t, 0);
  const nonDecreasing = tiers.every((t, i) => i === 0 || t >= tiers[i - 1]);

  let mode = null;
  let b1Pantheon = null;

  // B1: 同神系嚴格遞進階級
  if (pantheons.size === 1) {
    const exactSeq = rules.b1ExactTierSequences?.[String(totalSockets)];
    if (Array.isArray(exactSeq)) {
      const isExact = exactSeq.length === tiers.length && exactSeq.every((v, i) => tiers[i] === v);
      if (isExact) {
        mode = "B1";
        b1Pantheon = defs[0].pantheon;
      }
    } else if (totalSockets === 6 && rules.b1SixSocketRule) {
      const r6 = rules.b1SixSocketRule;
      const tierSet = new Set(tiers);
      const hasAll = (r6.mustContainTiers || [1, 2, 3, 4]).every((t) => tierSet.has(t));
      if (
        nonDecreasing &&
        tiers[0] === (r6.mustStartTier ?? 1) &&
        tiers[tiers.length - 1] === (r6.mustEndTier ?? 4) &&
        hasAll
      ) {
        mode = "B1";
        b1Pantheon = defs[0].pantheon;
      }
    }
  }

  // B2: 異系共鳴（跨神系＋非遞減階級＋階級總和門檻）
  if (!mode && pantheons.size >= 2) {
    const minSum = rules.b2MinTierSumBySockets?.[String(totalSockets)] ?? 999;
    if (nonDecreasing && tierSum >= minSum) {
      mode = "B2";
    }
  }

  if (!mode) {
    return {
      matched: false,
      mode: null,
      pantheonId: pantheons.size === 1 ? defs[0].pantheon : null,
      tierSum,
      reason:
        pantheons.size === 1
          ? "同神系階級順序未符合 B1（純系神諭），僅保留單枚符文屬性。"
          : "跨神系組合未達 B2（遞增順序與階級總和門檻），僅保留單枚符文屬性。",
    };
  }

  const allRw = data.runewords?.runewords || [];
  const exactPool = allRw.filter(
    (rw) => rw.sockets === totalSockets && rw.slots.includes(slot) && (rw.minTierSum || 0) <= tierSum
  );
  const slotPool = allRw.filter((rw) => rw.sockets === totalSockets && rw.slots.includes(slot));
  const basePool = exactPool.length > 0 ? exactPool : slotPool;

  if (basePool.length === 0) {
    return { matched: false, mode: null, tierSum, reason: "找不到對應孔數與部位的符文之語。" };
  }

  let candidates = basePool;
  let relicCandidates = [];
  let pantheonCandidates = [];
  let reason = "";

  if (mode === "B1" && b1Pantheon) {
    const pDef = data.maps?.pantheons?.get(b1Pantheon);
    const pShort = pDef?.shortName || b1Pantheon;
    const locked = rules.b1LockPantheonPool !== false
      ? basePool.filter((rw) => rw.themePantheon === b1Pantheon)
      : [];
    candidates = locked.length > 0 ? locked : basePool;
    reason =
      candidates.length === 1
        ? `將觸發 B1「${pShort}純系神諭」→ 必鑄成【${candidates[0].name}】（保底${pShort}技能 +1）！`
        : `將觸發 B1「${pShort}純系神諭」！（${candidates.length} 件本系神話池隨機＋保底${pShort}技能 +1）`;
  } else {
    relicCandidates = basePool.filter((rw) => rw.themePantheon === "relic");
    pantheonCandidates = basePool.filter((rw) => rw.themePantheon !== "relic");
    const relicPct = Math.round((rules.b2RelicPoolChance ?? 0.55) * 100);
    if (relicCandidates.length > 0 && pantheonCandidates.length > 0) {
      reason = `將觸發 B2「異系共鳴」！（${relicPct}% 傳說古物池 [${relicCandidates.length} 件]／${100 - relicPct}% 八神系混池 [${pantheonCandidates.length} 件]＋跨神系稀有詞條）`;
    } else {
      reason = `將觸發 B2「異系共鳴」！（${basePool.length} 件混池隨機＋跨神系稀有詞條）`;
    }
  }

  return {
    matched: true,
    mode,
    pantheonId: b1Pantheon,
    tierSum,
    candidates,
    relicCandidates,
    pantheonCandidates,
    reason,
  };
}

function isCompletedRuneword(item) {
  return Boolean(item && (item.runecraftKind === "word" || item.runewordId || item.rarity === "runeword"));
}

export function previewNextSocket(item, nextRuneId, data) {
  if (!item || (item.sockets || 0) <= 0 || isCompletedRuneword(item)) {
    return { canPreview: false, reason: "請選擇尚有空孔的未完成裝備。" };
  }
  const current = Array.isArray(item.socketedRunes) ? item.socketedRunes : [];
  if (current.length >= item.sockets) {
    return { canPreview: false, reason: "鑲孔已全滿。" };
  }
  const nextSeq = nextRuneId ? [...current, nextRuneId] : [...current];
  const remainingAfter = item.sockets - nextSeq.length;
  if (item.rarity !== "normal") {
    return { canPreview: true, willComplete: false, nonRunewordMode: true, remainingAfter, sequence: nextSeq, evalRes: null };
  }
  if (remainingAfter === 0) {
    const evalRes = evaluateRunewordSequence(item.slot, item.sockets, nextSeq, data);
    return { canPreview: true, willComplete: true, remainingAfter: 0, sequence: nextSeq, evalRes };
  }
  return {
    canPreview: true,
    willComplete: false,
    remainingAfter,
    sequence: nextSeq,
    evalRes: null,
  };
}

export function canSocketRuneIntoItem(persistent, item, runeId, data) {
  if (!item) return { ok: false, reason: "請先選擇裝備底材。" };
  if (item.identified === false) return { ok: false, reason: "未鑑定裝備不可鑲嵌。" };
  if (item.corrupted) return { ok: false, reason: "已被神火鎖定的裝備不可鑲嵌。" };
  if (isCompletedRuneword(item)) {
    return { ok: false, reason: "已完成之符文秘鑄（神語）不可再鑲嵌。" };
  }
  if ((item.sockets || 0) <= 0) return { ok: false, reason: "此裝備沒有鑲孔。" };
  const current = Array.isArray(item.socketedRunes) ? item.socketedRunes : [];
  if (current.length >= item.sockets) return { ok: false, reason: "鑲孔已滿。" };
  const runeDef = data.maps?.runes?.get(runeId);
  if (!runeDef) return { ok: false, reason: "找不到指定符文。" };
  if (getRuneCount(persistent, runeId) < 1) {
    return { ok: false, reason: `符文「${runeDef.name}」庫存不足。` };
  }
  return { ok: true, runeDef };
}

export function socketRuneIntoItem(persistent, item, runeId, data, rng = Math.random, computePowerFn = null) {
  const check = canSocketRuneIntoItem(persistent, item, runeId, data);
  if (!check.ok) return { ok: false, message: check.reason };

  const pouch = ensureRunePouch(persistent);
  pouch[runeId] = Math.max(0, (pouch[runeId] || 0) - 1);
  if (!Array.isArray(item.socketedRunes)) item.socketedRunes = [];
  item.socketedRunes.push(runeId);

  let runewordFormed = null;
  let mode = null;

  if (item.rarity === "normal" && item.socketedRunes.length === item.sockets) {
    const evalRes = evaluateRunewordSequence(item.slot, item.sockets, item.socketedRunes, data);
    if (evalRes.matched) {
      const rules = data.runewords.triggerRules;
      let pickPool = evalRes.candidates;
      if (
        evalRes.mode === "B2" &&
        Array.isArray(evalRes.relicCandidates) &&
        evalRes.relicCandidates.length > 0 &&
        Array.isArray(evalRes.pantheonCandidates) &&
        evalRes.pantheonCandidates.length > 0
      ) {
        const relicChance = rules.b2RelicPoolChance ?? 0.55;
        pickPool = rng() < relicChance ? evalRes.relicCandidates : evalRes.pantheonCandidates;
      }
      const rw = localWeightedPick(pickPool, (x) => x.weight || 1, rng) || pickPool[0];
      const rolledAffixes = (rw.affixes || []).map((af) => ({
        id: af.id,
        name: af.name,
        kind: "runeword",
        tier: 0,
        group: af.stat,
        stat: af.stat,
        value: roundAffixValue(af.stat, localRandomFloat(af.min, af.max, rng), data),
      }));

      if (evalRes.mode === "B1" && evalRes.pantheonId) {
        const pDef = data.maps?.pantheons?.get(evalRes.pantheonId);
        const skStat = pDef?.skillLevelStat;
        if (skStat && data.affixes?.statLabels?.[skStat]) {
          rolledAffixes.push({
            id: "rw_b1_guarantee",
            name: "純系神諭",
            kind: "runeword_b1",
            tier: 0,
            group: `b1_${skStat}`,
            stat: skStat,
            value: rules.b1PantheonGuarantee?.skillLevelBonus ?? 1,
            pantheonTag: evalRes.pantheonId,
          });
        } else {
          rolledAffixes.push({
            id: "rw_b1_fallback",
            name: "純系神諭",
            kind: "runeword_b1",
            tier: 0,
            group: "b1_dmg",
            stat: "damagePct",
            value: rules.b1PantheonGuarantee?.fallbackDamagePct ?? 0.14,
          });
        }
      } else if (evalRes.mode === "B2" && Array.isArray(rules.b2BonusAffixes) && rules.b2BonusAffixes.length > 0) {
        const bonus = rules.b2BonusAffixes[localRandomInt(0, rules.b2BonusAffixes.length - 1, rng)];
        rolledAffixes.push({
          id: bonus.id,
          name: bonus.name,
          kind: "runeword_b2",
          tier: 0,
          group: `b2_${bonus.stat}`,
          stat: bonus.stat,
          value: bonus.value,
        });
      }

      item.rarity = "runecraft";
      item.runecraftKind = "word";
      item.runewordId = rw.id;
      item.runewordMode = evalRes.mode;
      item.name = rw.name;
      item.pantheon =
        evalRes.mode === "B1"
          ? evalRes.pantheonId
          : rw.themePantheon && rw.themePantheon !== "relic"
          ? rw.themePantheon
          : null;
      item.affixes = rolledAffixes;
      item.uniqueEffect = rw.uniqueEffect ? JSON.parse(JSON.stringify(rw.uniqueEffect)) : null;
      item.flavor = rw.flavor || "";
      item.identified = true;
      item.canSocketCube = false;

      runewordFormed = rw;
      mode = evalRes.mode;
    }
  }

  if (typeof computePowerFn === "function") {
    item.powerScore = computePowerFn(item, data);
  }
  bumpItemVersion(item, runewordFormed ? "forge" : null);

  if (runewordFormed) {
    return {
      ok: true,
      runewordFormed: true,
      runeword: runewordFormed,
      mode,
      message: `${mode === "B1" ? "B1 純系神諭" : "B2 異系共鳴"}降臨！鑄成符文秘鑄「${runewordFormed.name}」！`,
    };
  }
  return {
    ok: true,
    runewordFormed: false,
    runeDef: check.runeDef,
    message: `已鑲入「${check.runeDef.glyph} ${check.runeDef.name}」（${item.socketedRunes.length}/${item.sockets}）。`,
  };
}
