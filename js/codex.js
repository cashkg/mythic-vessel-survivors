/**
 * 神諭手冊（圖鑑收藏追蹤）與實戰檔位表（Breakpoints）計算器（v2.0 Phase 2）。
 */

export function ensureCodex(shared) {
  if (!shared.codex || typeof shared.codex !== "object") {
    shared.codex = { runes: [], runewords: [], setPieces: [], mythics: [], bosses: [] };
  }
  for (const k of ["runes", "runewords", "setPieces", "mythics", "bosses"]) {
    if (!Array.isArray(shared.codex[k])) shared.codex[k] = [];
  }
  return shared.codex;
}

export function recordCodexDiscovery(persistent, kind, id) {
  if (!persistent || !id) return false;
  const shared = persistent.shared || persistent;
  const codex = ensureCodex(shared);
  if (!Array.isArray(codex[kind])) return false;
  if (codex[kind].includes(id)) return false;
  codex[kind].push(id);
  return true;
}

export function backfillCodexFromState(persistent) {
  if (!persistent) return;
  const shared = persistent.shared || persistent;
  const codex = ensureCodex(shared);

  const checkItem = (item) => {
    if (!item || item.identified === false) return;
    if (item.runewordId && !codex.runewords.includes(item.runewordId)) codex.runewords.push(item.runewordId);
    if (item.setPieceId && !codex.setPieces.includes(item.setPieceId)) codex.setPieces.push(item.setPieceId);
    if (item.mythicId && !codex.mythics.includes(item.mythicId)) codex.mythics.push(item.mythicId);
    for (const rid of item.socketedRunes || []) {
      if (rid && !codex.runes.includes(rid)) codex.runes.push(rid);
    }
  };

  for (const [rid, count] of Object.entries(shared.runes || {})) {
    if (count > 0 && !codex.runes.includes(rid)) codex.runes.push(rid);
  }
  for (const item of shared.stash || []) checkItem(item);
  for (const ch of persistent.characters || []) {
    for (const item of Object.values(ch.equipped || {})) checkItem(item);
    for (const item of Object.values(ch.merc?.equipped || {})) checkItem(item);
    for (const item of ch.bag || []) checkItem(item);
  }
}

export function getCodexProgress(persistent, data) {
  const codex = ensureCodex(persistent?.shared || persistent);
  return {
    runes: { found: codex.runes.length, total: data.runes?.runes?.length || 0, ids: new Set(codex.runes) },
    runewords: { found: codex.runewords.length, total: data.runewords?.runewords?.length || 0, ids: new Set(codex.runewords) },
    setPieces: { found: codex.setPieces.length, total: data.maps?.activeSetPieces?.length || 0, ids: new Set(codex.setPieces) },
    mythics: { found: codex.mythics.length, total: data.maps?.activeMythics?.length || 0, ids: new Set(codex.mythics) },
    bosses: { found: codex.bosses.length, total: data.maps?.bossIds?.length || 80, ids: new Set(codex.bosses) },
  };
}

function nextBreakpoint(current, tiers) {
  for (const t of tiers) {
    if (current + 0.0001 < t) return { next: t, gap: t - current };
  }
  return { next: null, gap: 0 };
}

export function computeBreakpointsReport(heroStats, data, difficulty = null) {
  const rules = data.vessels.combatRules;
  const mfFormula = data.treasure.magicFindFormula;
  const mfBonus = Math.max(0, Number(difficulty?.mfBonus) || 0);
  const mfPct = Math.max(0, ((heroStats.magicFind || 0) + mfBonus) * 100);
  const mfMult = (factor) => {
    const eff = mfPct * factor;
    if (eff <= 0) return 1;
    return 1 + (eff * mfFormula.multiplier) / (eff + mfFormula.offset) / 100;
  };

  const cdr = heroStats.cooldownReduction || 0;
  const aspd = Math.max(0, heroStats.attackSpeedPct || 0);
  const crit = heroStats.critChance || 0;
  const leech = heroStats.lifeLeechPct || 0;
  const armor = heroStats.armor || 0;
  const rawArmorRed = Math.min(rules.maxArmorReduction, armor / (armor + rules.armorConstant));
  const armorPenalty = Math.max(0, Number(difficulty?.armorReductionPenalty) || 0);
  const armorPenaltyResist = Math.max(0, Number(heroStats.armorPenaltyResist) || 0);
  const effPenalty = Math.max(0, armorPenalty - armorPenaltyResist);
  const effArmorRed = Math.max(0, rawArmorRed - effPenalty);
  const leechEff = difficulty?.leechEfficiency !== undefined ? Number(difficulty.leechEfficiency) : 1.0;
  const effLeech = leech * leechEff;
  const diffLabel = difficulty?.name || "凡塵";

  const aspdTiers = [0.15, 0.35, 0.6, 0.9, 1.35];
  const cdrTiers = [0.15, 0.25, 0.35, 0.45, rules.maxCooldownReduction];
  const critTiers = [0.25, 0.4, 0.55, 0.7, rules.maxCritChance];
  const leechTiers = [0.03, 0.06, 0.1, 0.15, 0.25];

  const orbitInterval = Math.max(rules.minSkillCooldown, rules.orbitHitCooldownBase / (1 + aspd));
  const channelInterval = Math.max(0.08, 0.18 / (1 + aspd));

  return {
    difficultyLabel: diffLabel,
    rows: [
      {
        label: "引導／攻速加成",
        currentText: `+${(aspd * 100).toFixed(1)}%`,
        effectText: `環繞間隔 ${orbitInterval.toFixed(2)}s · 引導頻率 ${(1 / channelInterval).toFixed(1)} 次/s`,
        pct: Math.min(100, (aspd / 1.35) * 100),
        bp: nextBreakpoint(aspd, aspdTiers),
        unit: "%",
        scale: 100,
      },
      {
        label: "冷卻縮減 (CDR)",
        currentText: `${(cdr * 100).toFixed(1)}% / ${(rules.maxCooldownReduction * 100).toFixed(0)}%`,
        effectText: `實際冷卻倍率 ×${(1 - cdr).toFixed(2)}`,
        pct: Math.min(100, (cdr / rules.maxCooldownReduction) * 100),
        bp: nextBreakpoint(cdr, cdrTiers),
        unit: "%",
        scale: 100,
      },
      {
        label: "暴擊率",
        currentText: `${(crit * 100).toFixed(1)}% / ${(rules.maxCritChance * 100).toFixed(0)}%`,
        effectText: `暴擊傷害倍率 ×${(heroStats.critDamage || 1.75).toFixed(2)}`,
        pct: Math.min(100, (crit / rules.maxCritChance) * 100),
        bp: nextBreakpoint(crit, critTiers),
        unit: "%",
        scale: 100,
      },
      {
        label: `擊中汲血（${diffLabel} 實效）`,
        currentText: `${(effLeech * 100).toFixed(1)}%（面板 ${(leech * 100).toFixed(1)}%）`,
        effectText: `${diffLabel} 效率 ${(leechEff * 100).toFixed(0)}% · 擊殺回血 +${(heroStats.lifeOnKill || 0).toFixed(1)}`,
        pct: Math.min(100, (effLeech / 0.25) * 100),
        bp: nextBreakpoint(leech, leechTiers),
        unit: "%",
        scale: 100,
      },
      {
        label: `護甲減傷（${diffLabel} 實效）`,
        currentText: `${(effArmorRed * 100).toFixed(1)}%（原始 ${(rawArmorRed * 100).toFixed(1)}%）`,
        effectText: `護甲 ${Math.round(armor)}${
          armorPenalty > 0
            ? ` · 壓制 -${(effPenalty * 100).toFixed(0)}%${armorPenaltyResist > 0 ? `（已抵消 ${(Math.min(armorPenalty, armorPenaltyResist) * 100).toFixed(0)}%）` : ""}`
            : " · 無壓制"
        }`,
        pct: Math.min(100, (effArmorRed / rules.maxArmorReduction) * 100),
        bp: { next: null, gap: 0 },
        unit: "%",
        scale: 100,
      },
    ],
    mfSummary: {
      rawPct: Math.round(mfPct),
      magic: mfMult(mfFormula.magicFactor),
      rare: mfMult(mfFormula.rareFactor),
      set: mfMult(mfFormula.setFactor ?? 0.78),
      mythic: mfMult(mfFormula.mythicFactor),
    },
  };
}
