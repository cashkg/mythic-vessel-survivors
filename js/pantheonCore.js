/**
 * 八大神系核心機制與八族血脈微天賦引擎（Phase 4B）：
 * - 雷神羊車蓄電槽 (norse / thunder_charge)
 * - 修為渡劫槽＋五行相生＋HP<45% 金光盾安全鎖 (eastern / tribulation)
 * - 英雄桂冠連擊槽＋受擊最多掉 1 階＋潘朵拉安全鎖 (greek / laurel_streak)
 * - 真理罪業天平＋真傷清算轉盾 (egyptian / maat_scale)
 * - 天界律法裁定＋光翼虛影回退＋不滅聖約免死 (angelic / heaven_edict)
 * - 百鬼靈能・荒神降靈／單人百鬼憑依自身＋雙式神合擊 (japanese / hyakki_spirit)
 * - 七脈輪逐層開竅＋聖獸三態殘留＋三摩地異常免疫 (indian / seven_chakras)
 * - 天體大合相星盤＋三原質煉金核爆＋微黑洞超新星 (goetia / conjunction)
 */

import { pushSlashArc, triggerActorAnim } from "./vfx.js";

function getActiveCharacter(persistent) {
  if (!persistent || !Array.isArray(persistent.characters) || persistent.characters.length === 0) return null;
  return persistent.characters.find((c) => c.id === persistent.activeCharacterId) || persistent.characters[0];
}

const CORE_DAMAGE_SOURCE = Object.freeze({
  norse: { sourceKey: "core_norse", sourceLabel: "神系奧義・雙羊雷車", sourceKind: "core" },
  eastern: { sourceKey: "core_eastern", sourceLabel: "神系奧義・五行相生爆", sourceKind: "core" },
  greek: { sourceKey: "core_greek", sourceLabel: "神系奧義・天命共鳴", sourceKind: "core" },
  egyptian: { sourceKey: "core_egyptian", sourceLabel: "神系奧義・烈陽審判", sourceKind: "core" },
  angelic: { sourceKey: "core_angelic", sourceLabel: "神系奧義・聖裁神罰", sourceKind: "core" },
  japanese: { sourceKey: "core_japanese", sourceLabel: "神系奧義・荒神居合", sourceKind: "core" },
  indian: { sourceKey: "core_indian", sourceLabel: "神系奧義・三界神相", sourceKind: "core" },
  goetia: { sourceKey: "core_goetia", sourceLabel: "神系奧義・星淵印爆", sourceKind: "core" },
});

function coreSrc(pantheonId) {
  return CORE_DAMAGE_SOURCE[pantheonId] || { sourceKey: "core_generic", sourceLabel: "神系奧義", sourceKind: "core" };
}

const WUXING_COLOR = {
  gold: "#f8fafc",
  wood: "#4ade80",
  water: "#38bdf8",
  fire: "#f97316",
  earth: "#d97706",
};

const STANCE_META = {
  garuda: { name: "金翅大鵬", color: "#fde047", moveSpeed: 42, attackSpeedPct: 0.16, critChance: 0.10, armor: 0, damagePct: 0.08, damageReductionPct: 0 },
  elephant: { name: "金剛白象", color: "#e2e8f0", moveSpeed: -8, attackSpeedPct: 0, critChance: 0, armor: 22, damagePct: 0.10, damageReductionPct: 0.12 },
  lion: { name: "吼天獅王", color: "#f97316", moveSpeed: 18, attackSpeedPct: 0.10, critChance: 0.12, armor: 6, damagePct: 0.22, damageReductionPct: 0 },
  all_three: { name: "三獸法相", color: "#2dd4bf", moveSpeed: 38, attackSpeedPct: 0.22, critChance: 0.14, armor: 20, damagePct: 0.30, damageReductionPct: 0.14 },
};

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

export function getTreePassiveSum(char, data, triggerKey, heroStats = null) {
  if (!char?.treeRanks) return 0;
  const bonusLvl = Math.max(0, heroStats?.skillLevelsByPantheon?.[char.pantheonId] || 0);
  let sum = 0;
  for (const node of data.maps.treeNodesByPantheon.get(char.pantheonId) || []) {
    if (node.nodeType !== "passive" || !node.passiveTriggers) continue;
    const baseRank = Math.max(0, Math.round(Number(char.treeRanks[node.id]) || 0));
    if (baseRank <= 0) continue;
    const val = node.passiveTriggers[triggerKey];
    if (typeof val === "number") {
      sum += val * (baseRank + bonusLvl);
    }
  }
  return sum;
}

export function hasTreePassiveFlag(char, data, triggerKey) {
  if (!char?.treeRanks) return false;
  for (const node of data.maps.treeNodesByPantheon.get(char.pantheonId) || []) {
    if (node.nodeType !== "passive" || !node.passiveTriggers) continue;
    if ((char.treeRanks[node.id] || 0) >= 1 && node.passiveTriggers[triggerKey]) return true;
  }
  return false;
}

export function getTreePassiveValue(char, data, triggerKey, fallback = 0) {
  if (!char?.treeRanks) return fallback;
  let best = fallback;
  for (const node of data.maps.treeNodesByPantheon.get(char.pantheonId) || []) {
    if (node.nodeType !== "passive" || !node.passiveTriggers) continue;
    if ((char.treeRanks[node.id] || 0) >= 1 && node.passiveTriggers[triggerKey] !== undefined) {
      best = node.passiveTriggers[triggerKey];
    }
  }
  return best;
}

export function initPantheonCore(run, char, data) {
  const pantheon = data.maps.pantheons.get(char?.pantheonId || run?.pantheonId);
  const bl = data.maps.bloodlines.get(char?.bloodlineId || run?.bloodlineId);
  const coreDef = pantheon?.coreSystem || { id: "thunder_charge", name: "神能", shortName: "神能", gaugeLabel: "神能", color: "#38bdf8" };
  return {
    id: coreDef.id,
    pantheonId: pantheon?.id || "norse",
    name: coreDef.name,
    shortName: coreDef.shortName,
    gaugeLabel: coreDef.gaugeLabel || coreDef.shortName,
    color: coreDef.color || pantheon?.color || "#38bdf8",
    microTalentId: bl?.microTalent?.id || null,
    microTalentName: bl?.microTalent?.name || "",
    gauge: 0,
    maxGauge: 100,
    tier: 0,
    activeTimer: 0,
    activeDuration: 0,
    activeLabel: "",
    safetyShieldActive: false,
    // Internal timers & mechanics
    decayDelay: 0,
    pulseTimer: 1.0,
    ravenTimer: 2.5,
    sealIcd: 0,
    frostRetaliateCd: 0,
    pandoraCd: 0,
    laurelPulseCd: 0,
    laurelDropImmunityTimer: 0,
    mercShieldTimer: 4.0,
    covenantCd: 0,
    shikiComboCd: 0,
    nextCastAmp: false,
    // Eastern / Greek / Indian / Angelic / Goetia specific states
    stance: null,
    retainedStance: null,
    retainedStanceTimer: 0,
    samadhiTimer: 0,
    karmaPool: 0,
    lastWuxing: null,
    lastWuxingTimer: 0,
    shieldAbsorbCount: 0,
    phantom: {
      active: false,
      x: run?.player?.x ? run.player.x + 48 : 800,
      y: run?.player?.y ? run.player.y - 26 : 800,
      angle: 0,
    },
    trailCooldown: 0,
    cleanseTimer: 3.0,
    edictViolationCounter: 0,
    mercReflectIcd: 0,
    scarabCounterCd: 0,
    frostShatterCd: 0,
    furyStacks: 0,
    furyDecayTimer: 0,
    qiRhythm: 0,
    lastActionKind: null,
    weaponSwingCounter: 0,
    aegisParryCd: 0,
    aegisBlockIcd: 0,
    zanshinCharge: 0,
    iaiReady: false,
    mudraCombo: 0,
    pactCount: 0,
    pactCycleIdx: 0,
    lastStatSig: "",
    coreTriggersCount: 0,
  };
}

function getCoreStatSig(core) {
  if (!core) return "";
  return [
    core.activeTimer > 0 ? 1 : 0,
    core.tier,
    core.furyStacks || 0,
    core.stance || "",
    core.retainedStanceTimer > 0 ? core.retainedStance : "",
    core.samadhiTimer > 0 ? 1 : 0,
    core.safetyShieldActive ? 1 : 0,
  ].join("|");
}

export function getCoreStatModifiers(run, char, data, heroStats = null) {
  const mods = {
    maxHp: 0,
    hpRegen: 0,
    moveSpeed: 0,
    armor: 0,
    pickupRadius: 0,
    damagePct: 0,
    critChance: 0,
    critDamage: 0,
    cooldownReduction: 0,
    areaPct: 0,
    magicFind: 0,
    attackSpeedPct: 0,
    statusResist: 0,
    minionHpPct: 0,
    minionDmgPct: 0,
    damageReductionPct: 0,
    statusImmune: false,
  };
  if (!char) return mods;

  const se = heroStats?.specialEffects || run?.heroStats?.specialEffects || {};

  // 1) Bloodline micro-talents
  const mtId = data.maps.bloodlines.get(char.bloodlineId)?.microTalent?.id;
  if (mtId === "mt_twin_ravens") {
    mods.magicFind += 0.12;
    mods.pickupRadius += 28;
  } else if (mtId === "mt_spirit_breath") {
    mods.hpRegen += 3.0;
    mods.cooldownReduction += 0.04;
  } else if (mtId === "mt_star_laurel") {
    mods.critChance += 0.04 + 0.02 * clamp(run?.core?.tier || 0, 0, 5);
    mods.critDamage += 0.06 * clamp(run?.core?.tier || 0, 0, 5);
  } else if (mtId === "mt_duat_ward") {
    mods.armor += 6;
    mods.minionHpPct += 0.12;
  } else if (mtId === "mt_oath_bond") {
    mods.damagePct += run?.merc?.alive ? 0.06 : 0.04;
  } else if (mtId === "mt_ascetic_zen") {
    mods.statusResist += 0.20;
  }

  // 埃及「冥河日盤護印」：每存活 1 隻埃及單位減傷 +2%（上限 +20%）
  if (se.egyptianMinionDrPerUnit > 0 && run?.allies?.length > 0) {
    let egyAlive = 0;
    for (const al of run.allies) {
      if (!al?.alive) continue;
      const sDef = data.maps.skills.get(al.skillId);
      if (sDef?.pantheon === "egyptian") egyAlive += 1;
    }
    if (egyAlive > 0) {
      mods.damageReductionPct += Math.min(0.20, egyAlive * se.egyptianMinionDrPerUnit);
    }
  }

  const core = run?.core;
  if (!core) return mods;

  // 2) Core active transformations & tiers
  if (core.id === "thunder_charge") {
    if (core.activeTimer > 0) {
      mods.damagePct += 0.28 + (se.thunderAvatarBonusDmg || 0);
      mods.attackSpeedPct += 0.22;
      mods.moveSpeed += 38;
    }
    if ((core.furyStacks || 0) > 0) {
      mods.attackSpeedPct += core.furyStacks * 0.025;
      mods.areaPct += core.furyStacks * 0.02;
    }
  } else if (core.id === "tribulation" && core.activeTimer > 0 && !core.safetyShieldActive) {
    mods.damagePct += 0.32;
    mods.cooldownReduction += 0.10;
    mods.moveSpeed += 26;
    mods.areaPct += 0.12;
  } else if (core.id === "laurel_streak") {
    const t = clamp(core.tier || 0, 0, 5);
    if (t > 0) {
      const aspdPer = (0.06 + getTreePassiveSum(char, data, "laurelAspdPerTier")) * (1 + (se.laurelAspdScale || 0));
      mods.attackSpeedPct += aspdPer * t;
      mods.moveSpeed += 8 * t;
      mods.areaPct += 0.04 * t;
      mods.damagePct += 0.05 * t;
    }
  } else if (core.id === "hyakki_spirit" && core.activeTimer > 0) {
    mods.damagePct += 0.35 + (se.aragamiDmgBonus || 0);
    mods.attackSpeedPct += 0.25;
    mods.moveSpeed += 30;
    mods.areaPct += 0.14;
  } else if (core.id === "seven_chakras") {
    const t = clamp(Math.max(core.tier || 0, se.chakraMinFloor || 0), 0, 7);
    if (t > 0) {
      const dmgPer = 0.03 + getTreePassiveSum(char, data, "chakraDmgPerTier");
      const armPer = 1.5 + getTreePassiveSum(char, data, "chakraArmorPerTier");
      mods.damagePct += dmgPer * t;
      mods.armor += armPer * t;
    }
    if (core.stance && STANCE_META[core.stance]) {
      const st = STANCE_META[core.stance];
      mods.moveSpeed += st.moveSpeed;
      mods.attackSpeedPct += st.attackSpeedPct;
      mods.critChance += st.critChance;
      mods.armor += st.armor;
      mods.damagePct += st.damagePct;
      mods.damageReductionPct += st.damageReductionPct;
    }
    if (core.retainedStanceTimer > 0 && core.retainedStance && STANCE_META[core.retainedStance]) {
      const baseFloor = Math.max(
        getTreePassiveValue(char, data, "retainStanceRatioBase", 0),
        se.stanceRetainFloor || 0
      );
      const rRatio = clamp(
        (baseFloor > 0 ? baseFloor : 0.25) + getTreePassiveSum(char, data, "retainStanceRatioPerRank"),
        0.15,
        0.70
      );
      const st = STANCE_META[core.retainedStance];
      mods.moveSpeed += st.moveSpeed * rRatio;
      mods.attackSpeedPct += st.attackSpeedPct * rRatio;
      mods.armor += st.armor * rRatio;
      mods.damagePct += st.damagePct * rRatio;
      mods.damageReductionPct += st.damageReductionPct * rRatio;
    }
    if (core.samadhiTimer > 0) {
      mods.statusImmune = true;
      mods.attackSpeedPct += 0.30;
      mods.areaPct += 0.22;
      mods.damagePct += 0.30;
    }
  } else if (core.id === "conjunction" && core.activeTimer > 0) {
    mods.damagePct += 0.26;
    mods.cooldownReduction += 0.08;
  }

  // Egyptian Duat ward zone damage reduction
  if (core.id === "maat_scale" && run?.domains?.length > 0 && mtId === "mt_duat_ward") {
    const px = run.player.x;
    const py = run.player.y;
    for (const dm of run.domains) {
      if (dm.duatWardZone && Math.hypot(px - dm.x, py - dm.y) <= dm.radius) {
        mods.damageReductionPct += 0.14;
        break;
      }
    }
  }

  return mods;
}

export function grantHeroShield(run, amount, callbacks = null, maxRatio = 0.85) {
  if (!run?.player || !run?.heroStats) return 0;
  const bonusCap = 1 + (run.heroStats.specialEffects?.maxShieldBonusPct || 0);
  const cap = Math.max(40, Math.round(run.heroStats.maxHp * maxRatio * bonusCap));
  const add = Math.max(1, Math.round(amount));
  const prev = run.player.shield || 0;
  run.player.shield = Math.min(cap, prev + add);
  run.player.maxShield = Math.max(run.player.maxShield || 0, run.player.shield, Math.round(run.heroStats.maxHp * 0.45 * bonusCap));
  return run.player.shield - prev;
}

export function addCoreGauge(engine, appState, amount, callbacks = {}) {
  const run = appState.run;
  const core = run?.core;
  if (!core || amount <= 0) return;
  const char = getActiveCharacter(appState.persistent);
  const data = appState.data;
  const se = run.heroStats?.specialEffects || {};
  let mult = 1 + (se[`${core.pantheonId}CoreChargePct`] || 0) + (se.coreChargeBonusPct || 0);

  if (core.id === "thunder_charge") {
    mult += getTreePassiveSum(char, data, "thunderChargeMult", run.heroStats);
    if (run.player && run.domains?.length > 0) {
      for (const dm of run.domains) {
        if (dm.thunderAura > 0 && Math.hypot(run.player.x - dm.x, run.player.y - dm.y) <= dm.radius) {
          mult += dm.thunderAura;
        }
      }
    }
  }
  if (core.id === "tribulation") mult += getTreePassiveSum(char, data, "spiritGainMult", run.heroStats);
  if (core.id === "maat_scale") {
    mult += se.scaleSpeedPct || 0;
    for (const bf of run.skillBuffs || []) {
      if (bf.timer > 0 && bf.sinMult > 1) mult *= bf.sinMult;
    }
  }
  if (core.id === "laurel_streak") {
    mult += getTreePassiveSum(char, data, "laurelGainMult", run.heroStats);
    if (core.microTalentId === "mt_star_laurel") mult += 0.18;
    core.decayDelay = 5.5;
  }
  if (core.id === "heaven_edict") mult += getTreePassiveSum(char, data, "verdictGainMult", run.heroStats);
  if (core.id === "hyakki_spirit") mult += getTreePassiveSum(char, data, "spiritGainMult", run.heroStats);
  if (core.id === "seven_chakras") {
    mult += getTreePassiveSum(char, data, "chakraGainMult", run.heroStats);
    if (core.microTalentId === "mt_ascetic_zen") mult += 0.15;
  }

  core.gauge = clamp(core.gauge + amount * mult, 0, core.maxGauge);

  if (core.id === "laurel_streak") {
    core.tier = Math.min(5, Math.floor(core.gauge / 20));
    if (core.tier >= 5 && core.laurelPulseCd <= 0 && run.player) {
      core.laurelPulseCd = 5.5;
      core.coreTriggersCount += 1;
      const px = run.player.x;
      const py = run.player.y;
      const maxHp = Math.max(1, run.heroStats?.maxHp || 100);
      const baseDmg = 55 * (1 + (run.heroStats?.damagePct || 0) + (run.heroStats?.pantheonDamageBonus?.[core.pantheonId] || 0));
      grantHeroShield(run, maxHp * 0.22, callbacks, 0.85);
      run.effects.push({ type: "burst_ring", x: px, y: py, radius: 220, color: "#fde68a", secondaryColor: "#a78bfa", pantheon: core.pantheonId, life: 0.48, maxLife: 0.48 });
      for (let i = run.enemies.length - 1; i >= 0; i--) {
        const e = run.enemies[i];
        if (!e || e.hp <= 0) continue;
        if (Math.hypot(e.x - px, e.y - py) <= 220 + e.radius) {
          engine._dealDamage(appState, e, baseDmg * 1.65, run.heroStats.critChance + 0.12, px, py, 140, "#fde68a", callbacks, { skipCoreEvent: true, ...coreSrc(core.pantheonId) });
        }
      }
      engine._pushText?.(run, px, py - 46, "Ω 桂冠滿階・英雄庇護！", "#fde68a", true);
      callbacks.onEventNotice?.("英雄桂冠滿階！迸發金光庇護並獲得護盾！", "info");
    }
    return;
  }
  if (core.id === "seven_chakras") {
    const floor = clamp(Math.round(se.chakraMinFloor || 0), 0, 7);
    if (floor > 0) {
      core.gauge = Math.max(core.gauge, floor * (100 / 7));
    }
    core.tier = Math.max(floor, Math.min(7, Math.floor(core.gauge / (100 / 7))));
    if (core.gauge >= 100 && core.samadhiTimer <= 0) {
      triggerCoreUltimate(engine, appState, callbacks);
    }
    return;
  }

  const threshold = core.id === "hyakki_spirit" && se.aragamiCostReduction > 0
    ? 100 * (1 - clamp(se.aragamiCostReduction, 0, 0.5))
    : 100;
  if (core.gauge >= threshold && core.activeTimer <= 0) {
    triggerCoreUltimate(engine, appState, callbacks);
  }
}

export function triggerCoreUltimate(engine, appState, callbacks = {}, forcedMode = null) {
  const run = appState.run;
  const data = appState.data;
  const core = run?.core;
  const char = getActiveCharacter(appState.persistent);
  if (!core || !run?.player) return;

  const se = run.heroStats?.specialEffects || {};
  const px = run.player.x;
  const py = run.player.y;
  const maxHp = Math.max(1, run.heroStats?.maxHp || 100);
  const hpRatio = run.player.hp / maxHp;
  const baseDmg = 55 * (1 + (run.heroStats?.damagePct || 0) + (run.heroStats?.pantheonDamageBonus?.[core.pantheonId] || 0));
  core.coreTriggersCount += 1;
  triggerActorAnim(run.player.anim, "slam", run.player.facing || 0, core.color, 0.28);

  if (core.id === "thunder_charge") {
    const dur = 6.0 + (se.thunderAvatarBonusSec || 0);
    core.gauge = 0;
    core.activeTimer = dur;
    core.activeDuration = dur;
    core.activeLabel = "雷神附體";
    core.pulseTimer = 0.65;
    engine?.addShake?.(run, 10);
    run.effects.push({ type: "burst_ring", x: px, y: py, radius: 240, color: "#38bdf8", secondaryColor: "#e0f2fe", pantheon: core.pantheonId, isCoreUnleash: true, life: 0.55, maxLife: 0.55 });
    // Dual-goat thunder chariot sweep lanes
    const ang = run.player.facing || 0;
    for (const off of [-0.22, 0.22]) {
      const a = ang + off;
      run.effects.push({
        type: "dash_lane",
        x1: px - Math.cos(a) * 160,
        y1: py - Math.sin(a) * 160,
        x2: px + Math.cos(a) * 420,
        y2: py + Math.sin(a) * 420,
        width: 58,
        color: "#38bdf8",
        secondaryColor: "#e0f2fe",
        pantheon: core.pantheonId,
        life: 0.45,
        maxLife: 0.45,
      });
    }
    for (let i = run.enemies.length - 1; i >= 0; i--) {
      const e = run.enemies[i];
      if (!e || e.hp <= 0) continue;
      if (Math.hypot(e.x - px, e.y - py) <= 320 + e.radius) {
        engine._dealDamage(appState, e, baseDmg * 2.1 * (1 + (se.thunderAvatarBonusDmg || 0)), run.heroStats.critChance + 0.12, px, py, 190, "#38bdf8", callbacks, coreSrc("norse"));
      }
    }
    engine._pushText?.(run, px, py - 48, "⚡ 雙羊雷車・雷神附體！", "#bae6fd", true);
    callbacks.onEventNotice?.(`雷荷滿槽！雙羊雷車橫掃並進入 ${dur.toFixed(0)}s 雷神附體！`, "info");
  } else if (core.id === "tribulation") {
    // 關鍵安全鎖：低於 45% 生命自動轉為護體金光盾，絕不炸死自己！
    if (hpRatio < 0.45 && forcedMode !== "ascend") {
      core.gauge = 40;
      core.safetyShieldActive = true;
      core.activeTimer = 5.0;
      core.activeDuration = 5.0;
      core.activeLabel = "護體金光盾";
      grantHeroShield(run, maxHp * 0.42, callbacks, 0.9);
      run.player.hp = Math.min(maxHp, run.player.hp + maxHp * 0.12);
      run.effects.push({ type: "burst_ring", x: px, y: py, radius: 170, color: "#facc15", secondaryColor: "#fef08a", pantheon: core.pantheonId, life: 0.5, maxLife: 0.5 });
      engine._pushText?.(run, px, py - 48, "☯ 護體金光盾（安全鎖）", "#fde047", true);
      callbacks.onEventNotice?.("氣血低於 45%，渡劫靈氣自動轉為護體金光盾！", "info");
      return;
    }
    core.safetyShieldActive = false;
    core.gauge = 0;
    const bonusDur = getTreePassiveSum(char, data, "ascendDurationBonus", run.heroStats) + (se.ascendBonusSec || 0);
    core.activeTimer = Math.max(core.activeTimer, 8.0 + bonusDur);
    core.activeDuration = 8.0 + bonusDur;
    core.activeLabel = "金丹升階";
    grantHeroShield(run, maxHp * 0.25, callbacks, 0.85);
    engine?.addShake?.(run, 10);
    // 9 道渡劫天雷
    const count = 9;
    for (let i = 0; i < count; i++) {
      const target = run.enemies[i % Math.max(1, run.enemies.length)];
      const tx = target ? target.x : px + Math.cos((Math.PI * 2 * i) / count) * 180;
      const ty = target ? target.y : py + Math.sin((Math.PI * 2 * i) / count) * 180;
      run.effects.push({ type: "bolt", x: tx, y: ty, radius: 85, color: "#f59e0b", secondaryColor: "#fef08a", pantheon: core.pantheonId, life: 0.4, maxLife: 0.4 });
      for (let j = run.enemies.length - 1; j >= 0; j--) {
        const e = run.enemies[j];
        if (!e || e.hp <= 0) continue;
        if (Math.hypot(e.x - tx, e.y - ty) <= 85 + e.radius) {
          engine._dealDamage(appState, e, baseDmg * 1.45, run.heroStats.critChance + 0.1, tx, ty, 80, "#fde68a", callbacks, coreSrc(core.pantheonId));
        }
      }
    }
    engine._pushText?.(run, px, py - 48, "☯ 九霄渡劫・金丹升階！", "#fde68a", true);
    callbacks.onEventNotice?.(`修為滿槽！渡劫天雷落定，飛升強化 ${core.activeDuration.toFixed(0)}s！`, "info");
  } else if (core.id === "maat_scale") {
    core.gauge = 0;
    const trueBonus = 1 + getTreePassiveSum(char, data, "scaleTrueDmgPct", run.heroStats) + (se.scaleTrueDmgBonus || 0);
    const shieldMult = Math.max(1, se.scaleShieldMult || 1);
    const shieldRatio = (0.28 + getTreePassiveSum(char, data, "scaleShieldRatio", run.heroStats) + (se.scaleShieldBonus || 0)) * shieldMult;
    const totalTrueDmg = baseDmg * 2.4 * trueBonus;
    engine?.addShake?.(run, 11);
    run.effects.push({ type: "burst_ring", x: px, y: py, radius: 460, color: "#eab308", secondaryColor: "#fef08a", pantheon: core.pantheonId, isCoreUnleash: true, life: 0.65, maxLife: 0.65 });
    for (let i = run.enemies.length - 1; i >= 0; i--) {
      const e = run.enemies[i];
      if (!e || e.hp <= 0) continue;
      if (Math.hypot(e.x - px, e.y - py) <= 460 + e.radius) {
        engine._dealDamage(appState, e, totalTrueDmg, run.heroStats.critChance + 0.15, px, py, 95, "#fef08a", callbacks, { trueDamage: true, ...coreSrc("egyptian") });
      }
    }
    grantHeroShield(run, maxHp * shieldRatio, callbacks, 0.95);
    for (const al of run.allies || []) {
      if (al.alive) al.hp = Math.min(al.maxHp, al.hp + al.maxHp * 0.45);
    }
    engine._pushText?.(run, px, py - 48, "⚖ 真理清算・護盾轉化！", "#fef08a", true);
    callbacks.onEventNotice?.("罪業天平傾覆！無視護甲真傷清算並轉化為護盾！", "info");
  } else if (core.id === "heaven_edict") {
    core.gauge = 0;
    engine?.addShake?.(run, 10);
    run.enemyProjectiles.length = 0;
    grantHeroShield(run, maxHp * 0.22, callbacks, 0.85);
    const bolts = 7;
    const thunderMult = 1 + (se.edictThunderDmgBonus || 0);
    for (let i = 0; i < bolts; i++) {
      const target = run.enemies[i % Math.max(1, run.enemies.length)];
      const tx = target ? target.x : px + Math.cos((Math.PI * 2 * i) / bolts) * 190;
      const ty = target ? target.y : py + Math.sin((Math.PI * 2 * i) / bolts) * 190;
      run.effects.push({ type: "bolt", x: tx, y: ty, radius: 92, color: "#fef08a", secondaryColor: "#ffffff", pantheon: core.pantheonId, life: 0.45, maxLife: 0.45 });
      for (let j = run.enemies.length - 1; j >= 0; j--) {
        const e = run.enemies[j];
        if (!e || e.hp <= 0) continue;
        if (Math.hypot(e.x - tx, e.y - ty) <= 92 + e.radius) {
          engine._dealDamage(appState, e, baseDmg * 1.9 * thunderMult, run.heroStats.critChance + 0.14, tx, ty, 120, "#fef08a", callbacks, { shieldBreakMult: 1.8, ...coreSrc("angelic") });
        }
      }
    }
    engine._pushText?.(run, px, py - 48, "✠ 大審判書卷！", "#ffffff", true);
    callbacks.onEventNotice?.("律法裁定滿槽！大審判書卷滌淨彈幕並降下七柱天罰！", "info");
  } else if (core.id === "hyakki_spirit") {
    core.gauge = 0;
    const dur = 10.0 + (se.aragamiBonusSec || 0);
    core.activeTimer = dur;
    core.activeDuration = dur;
    const hasShiki = (run.allies || []).some((a) => a.alive && String(a.unitType || "").startsWith("shiki_"));
    core.activeLabel = hasShiki ? "荒神合體" : "百鬼憑依自身";
    core.pulseTimer = 0.75;
    for (const al of run.allies || []) {
      if (al.alive) al.hp = al.maxHp;
    }
    grantHeroShield(run, maxHp * 0.28, callbacks, 0.85);
    engine?.addShake?.(run, 10);
    run.effects.push({ type: "burst_ring", x: px, y: py, radius: 320, color: "#f43f5e", secondaryColor: "#fecdd3", pantheon: core.pantheonId, isCoreUnleash: true, life: 0.55, maxLife: 0.55 });
    for (let i = run.enemies.length - 1; i >= 0; i--) {
      const e = run.enemies[i];
      if (!e || e.hp <= 0) continue;
      if (Math.hypot(e.x - px, e.y - py) <= 320 + e.radius) {
        engine._dealDamage(appState, e, baseDmg * 2.0 * (1 + (se.aragamiDmgBonus || 0)), run.heroStats.critChance + 0.14, px, py, 160, "#fb7185", callbacks, coreSrc("japanese"));
      }
    }
    engine._pushText?.(run, px, py - 48, `⛩ ${core.activeLabel}！`, "#fecdd3", true);
    callbacks.onEventNotice?.(`百鬼靈能滿槽！「${core.activeLabel}」降臨 ${dur.toFixed(0)}s！`, "info");
  } else if (core.id === "seven_chakras") {
    core.gauge = 0;
    core.tier = 7;
    const dur = 8.0;
    core.samadhiTimer = Math.max(core.samadhiTimer, dur);
    core.activeTimer = Math.max(core.activeTimer, dur);
    core.activeDuration = dur;
    core.activeLabel = "千瓣蓮花三摩地";
    core.pulseTimer = 0.9;
    run.player.slowTimer = 0;
    run.player.slowPct = 0;
    run.player.curseTimer = 0;
    run.player.hp = Math.min(maxHp, run.player.hp + maxHp * 0.25);
    grantHeroShield(run, maxHp * 0.35, callbacks, 0.9);
    run.enemyProjectiles.length = 0;
    engine?.addShake?.(run, 9);
    run.effects.push({ type: "burst_ring", x: px, y: py, radius: 380, color: "#2dd4bf", secondaryColor: "#99f6e4", pantheon: core.pantheonId, isCoreUnleash: true, life: 0.65, maxLife: 0.65 });
    for (let i = run.enemies.length - 1; i >= 0; i--) {
      const e = run.enemies[i];
      if (!e || e.hp <= 0) continue;
      if (Math.hypot(e.x - px, e.y - py) <= 380 + e.radius) {
        engine._dealDamage(appState, e, baseDmg * 1.9, run.heroStats.critChance + 0.15, px, py, 140, "#99f6e4", callbacks, coreSrc("indian"));
      }
    }
    engine._pushText?.(run, px, py - 48, "ॐ 千瓣蓮花・三摩地！", "#99f6e4", true);
    callbacks.onEventNotice?.("七脈輪全開！進入 8s 千瓣蓮花三摩地（免疫異常）！", "info");
  } else if (core.id === "conjunction") {
    core.gauge = 0;
    core.activeTimer = 5.0;
    core.activeDuration = 5.0;
    core.activeLabel = "天體大合相";
    const amp = 1 + getTreePassiveSum(char, data, "conjunctionDmgPct", run.heroStats);
    const bhRad = 260 * (1 + (se.conjunctionRadiusPct || 0));
    const target = engine?._findPriorityEnemy?.(run, 420);
    const bx = target ? target.x : px + Math.cos(run.player.facing || 0) * 140;
    const by = target ? target.y : py + Math.sin(run.player.facing || 0) * 140;
    run.domains.push({
      id: `bh_${Math.random().toString(36).slice(2, 7)}`,
      skillId: "core_conjunction",
      pantheon: core.pantheonId,
      x: bx,
      y: by,
      radius: bhRad,
      life: 2.6,
      maxLife: 2.6,
      tickInterval: 0.35,
      tickTimer: 0.1,
      damage: baseDmg * 0.95 * amp,
      critChance: run.heroStats.critChance + 0.12,
      pullStrength: 210,
      color: "#c084fc",
      secondaryColor: "#e9d5ff",
      blackHoleVisual: true,
      finalBoomDmg: baseDmg * 2.8 * amp * (1 + (se.alchemyTripleDmgBonus || 0) * 0.4),
    });
    engine?.addShake?.(run, 9);
    engine._pushText?.(run, px, py - 48, "✡ 天體大合相・微黑洞！", "#e9d5ff", true);
    callbacks.onEventNotice?.("星盤合相完成！召喚微黑洞牽引並引爆超新星！", "info");
  }
  if ((se.awakeningShieldRestorePct || 0) > 0) {
    grantHeroShield(run, maxHp * se.awakeningShieldRestorePct, callbacks, 0.9);
  }
}

export function setIndianStance(run, stanceId, char, data, engine = null, appState = null, callbacks = {}) {
  const core = run?.core;
  if (!core || core.id !== "seven_chakras") return;
  const se = run?.heroStats?.specialEffects || {};
  const changed = Boolean(core.stance && core.stance !== stanceId);
  if (changed && stanceId !== "all_three") {
    if (hasTreePassiveFlag(char, data, "retainStanceRatioBase") || se.stanceRetainFloor > 0) {
      core.retainedStance = core.stance;
      core.retainedStanceTimer = 6.0;
    }
  }
  core.stance = stanceId;
  if (changed && engine && appState && run.player) {
    const px = run.player.x;
    const py = run.player.y;
    const baseDmg = 55 * (1 + (run.heroStats?.damagePct || 0) + (run.heroStats?.pantheonDamageBonus?.indian || 0));
    const hasPulsePassive = hasTreePassiveFlag(char, data, "stancePulseDmgPct");
    if (hasPulsePassive || se.stancePulseGuaranteedCrit || core.stance) {
      const pulseAmp = 1 + getTreePassiveSum(char, data, "stancePulseDmgPct", run.heroStats);
      const pulseCrit = se.stancePulseGuaranteedCrit ? 1.0 : (run.heroStats.critChance + 0.10);
      const stColor = STANCE_META[stanceId]?.color || "#2dd4bf";
      run.effects.push({ type: "burst_ring", x: px, y: py, radius: 175, color: stColor, secondaryColor: "#fde047", pantheon: "indian", life: 0.35, maxLife: 0.35 });
      for (let i = run.enemies.length - 1; i >= 0; i--) {
        const e = run.enemies[i];
        if (!e || e.hp <= 0) continue;
        if (Math.hypot(e.x - px, e.y - py) <= 175 + e.radius) {
          engine._dealDamage(appState, e, baseDmg * 1.15 * pulseAmp, pulseCrit, px, py, 90, stColor, callbacks, { skipCoreEvent: true, ...coreSrc("indian") });
        }
      }
      if (hasPulsePassive) {
        addCoreGauge(engine, appState, 6, callbacks);
      }
    }
    if (se.stanceTriggerFourArms && engine._strikeRandomBolts) {
      const arms = 4 + (se.fourArmsExtraCount || 0);
      engine._strikeRandomBolts(appState, arms, 64, 290, baseDmg * 0.9, run.heroStats.critChance + 0.1, "#2dd4bf", callbacks);
      engine._pushText?.(run, px, py - 42, "千手四兵!", "#99f6e4", false);
    }
  }
}

export function updatePantheonCore(engine, appState, dt, callbacks = {}) {
  const run = appState.run;
  const data = appState.data;
  const core = run?.core;
  if (!core || !run?.player) return false;
  const char = getActiveCharacter(appState.persistent);
  const px = run.player.x;
  const py = run.player.y;
  const heroStats = run.heroStats;
  const moving = Math.hypot(run.player.vx || 0, run.player.vy || 0) > 16;

  // Timers
  const se = heroStats?.specialEffects || {};
  if (core.sealIcd > 0) core.sealIcd = Math.max(0, core.sealIcd - dt);
  if (core.frostRetaliateCd > 0) core.frostRetaliateCd = Math.max(0, core.frostRetaliateCd - dt);
  if (core.pandoraCd > 0) core.pandoraCd = Math.max(0, core.pandoraCd - dt);
  if (core.laurelPulseCd > 0) core.laurelPulseCd = Math.max(0, core.laurelPulseCd - dt);
  if (core.laurelDropImmunityTimer > 0) core.laurelDropImmunityTimer = Math.max(0, core.laurelDropImmunityTimer - dt);
  if (core.covenantCd > 0) core.covenantCd = Math.max(0, core.covenantCd - dt);
  if (core.shikiComboCd > 0) core.shikiComboCd = Math.max(0, core.shikiComboCd - dt);
  if (core.mercReflectIcd > 0) core.mercReflectIcd = Math.max(0, core.mercReflectIcd - dt);
  if (core.scarabCounterCd > 0) core.scarabCounterCd = Math.max(0, core.scarabCounterCd - dt);
  if (core.frostShatterCd > 0) core.frostShatterCd = Math.max(0, core.frostShatterCd - dt);
  if (core.retainedStanceTimer > 0) core.retainedStanceTimer = Math.max(0, core.retainedStanceTimer - dt);
  if (core.id === "seven_chakras" && se.chakraMinFloor > 0) {
    const floor = clamp(Math.round(se.chakraMinFloor), 0, 7);
    if (core.tier < floor) {
      core.tier = floor;
      core.gauge = Math.max(core.gauge, floor * (100 / 7));
    }
  }
  if (core.samadhiTimer > 0) {
    core.samadhiTimer = Math.max(0, core.samadhiTimer - dt);
    if (core.samadhiTimer === 0 && core.id === "seven_chakras") {
      const floor = clamp(Math.round(se.chakraMinFloor || 0), 0, 7);
      core.tier = Math.max(floor, Math.min(7, Math.floor(core.gauge / (100 / 7))));
    }
  }
  if (core.activeTimer > 0) {
    core.activeTimer = Math.max(0, core.activeTimer - dt);
    if (core.activeTimer === 0) {
      core.activeLabel = "";
      core.safetyShieldActive = false;
    }
  }

  // Angelic「熾羽聖詠金琴」每 4s 替傭兵回盾（單人無傭兵則轉給主角護盾）
  if (se.symbioticMercShieldInterval > 0) {
    core.mercShieldTimer -= dt;
    if (core.mercShieldTimer <= 0) {
      core.mercShieldTimer = se.symbioticMercShieldInterval;
      if (run.merc?.alive) {
        run.merc.hp = Math.min(run.merc.maxHp, run.merc.hp + run.merc.maxHp * 0.18);
        grantHeroShield(run, Math.max(1, heroStats?.maxHp || 100) * 0.08, callbacks, 0.9);
        run.effects.push({ type: "burst_ring", x: run.merc.x, y: run.merc.y, radius: 54, color: "#fef08a", secondaryColor: "#ffffff", pantheon: "angelic", life: 0.28, maxLife: 0.28 });
      } else {
        grantHeroShield(run, Math.max(1, heroStats?.maxHp || 100) * 0.12, callbacks, 0.9);
      }
    }
  }

  // Passive HP<45% safety shield check for Eastern & Greek Pandora
  const maxHp = Math.max(1, heroStats?.maxHp || 100);
  if (core.id === "tribulation" && core.gauge >= 80 && run.player.hp / maxHp < 0.45 && !core.safetyShieldActive) {
    triggerCoreUltimate(engine, appState, callbacks);
  }
  if (core.id === "laurel_streak" && core.pandoraCd <= 0 && run.player.hp / maxHp < 0.45) {
    const hasPandora = (char?.treeRanks?.greek_c9 || 0) >= 1;
    if (hasPandora) {
      core.pandoraCd = 32;
      grantHeroShield(run, maxHp * 0.36, callbacks, 0.9);
      run.effects.push({ type: "burst_ring", x: px, y: py, radius: 180, color: "#c084fc", secondaryColor: "#f5d0fe", pantheon: "greek", life: 0.5, maxLife: 0.5 });
      engine._pushText?.(run, px, py - 46, "🎁 潘朵拉安全護盾！", "#f5d0fe", true);
    }
  }

  // Moving / idle charging
  if (core.id === "thunder_charge" && moving) {
    addCoreGauge(engine, appState, 4.6 * dt, callbacks);
  } else if (core.id === "tribulation" && core.microTalentId === "mt_spirit_breath") {
    addCoreGauge(engine, appState, 2.2 * dt, callbacks);
  } else if (core.id === "laurel_streak") {
    if (core.decayDelay > 0) core.decayDelay = Math.max(0, core.decayDelay - dt);
    else if (core.gauge > 0) {
      const rate = core.microTalentId === "mt_star_laurel" ? 2.0 : 3.2;
      core.gauge = Math.max(0, core.gauge - rate * dt);
      core.tier = Math.min(5, Math.floor(core.gauge / 20));
    }
  }

  // Norse Ravens auto-bolt (thoughtRaven / memoryRaven)
  if (core.id === "thunder_charge") {
    const hasRavens = core.microTalentId === "mt_twin_ravens" || (char?.treeRanks?.norse_c3 || 0) >= 1 || (char?.treeRanks?.norse_c5 || 0) >= 1;
    if (hasRavens) {
      core.ravenTimer -= dt;
      if (core.ravenTimer <= 0) {
        const dblRaven = Boolean(run.skillBuffs?.some((b) => b.timer > 0 && b.doubleRavenLoot));
        core.ravenTimer = ((char?.treeRanks?.norse_c3 || 0) >= 1 ? 2.1 : 3.4) * (dblRaven ? 0.5 : 1);
        const target = engine?._findPriorityEnemy?.(run, 420);
        if (target) {
          const ravenDmg = (22 + (run.level - 1) * 4) * (1 + (heroStats.damagePct || 0) + getTreePassiveSum(char, data, "thoughtRavenDmgPct", heroStats));
          run.playerProjectiles.push({
            id: `rvn_${Math.random().toString(36).slice(2, 7)}`,
            x: px,
            y: py - 18,
            vx: (target.x - px) / (Math.hypot(target.x - px, target.y - py) || 1) * 520,
            vy: (target.y - py) / (Math.hypot(target.x - px, target.y - py) || 1) * 520,
            speed: 520,
            radius: 10,
            life: 1.4,
            damage: ravenDmg,
            critChance: heroStats.critChance + getTreePassiveSum(char, data, "thoughtRavenCrit", heroStats),
            homing: true,
            pierce: 0,
            bounces: 0,
            hitSet: new Set(),
            color: "#38bdf8",
            secondaryColor: "#e0f2fe",
            pantheon: "norse",
            shape: "raven",
            label: "渡鴉",
          });
        }
      }
    }
  }

  // Active aura pulses (Thunder avatar / Aragami / Samadhi)
  if (core.activeTimer > 0 && (core.id === "thunder_charge" || core.id === "hyakki_spirit" || core.samadhiTimer > 0)) {
    core.pulseTimer -= dt;
    if (core.pulseTimer <= 0) {
      core.pulseTimer = core.id === "thunder_charge" ? 0.85 : 1.05;
      const bonusAmp =
        core.id === "thunder_charge"
          ? 1 + (se.thunderAvatarBonusDmg || 0)
          : core.id === "hyakki_spirit"
            ? 1 + (se.aragamiDmgBonus || 0)
            : 1;
      const pulseDmg = 34 * bonusAmp * (1 + (heroStats.damagePct || 0) + (heroStats.pantheonDamageBonus?.[core.pantheonId] || 0));
      const color = core.id === "thunder_charge" ? "#38bdf8" : core.id === "hyakki_spirit" ? "#f43f5e" : "#2dd4bf";
      const radius = core.id === "thunder_charge" ? 185 : 225;
      run.effects.push({ type: "burst_ring", x: px, y: py, radius, color, secondaryColor: "#ffffff", pantheon: core.pantheonId, life: 0.36, maxLife: 0.36 });
      for (let i = run.enemies.length - 1; i >= 0; i--) {
        const e = run.enemies[i];
        if (!e || e.hp <= 0) continue;
        if (Math.hypot(e.x - px, e.y - py) <= radius + e.radius) {
          engine._dealDamage(appState, e, pulseDmg, heroStats.critChance + 0.08, px, py, 60, color, callbacks, coreSrc(core.pantheonId));
        }
      }
    }
  }

  // Angelic Lightwing Phantom solo fallback (when merc is dead)
  if (core.id === "heaven_edict" || core.pantheonId === "angelic") {
    const needPhantom = !run.merc?.alive;
    core.phantom.active = needPhantom;
    if (needPhantom) {
      core.phantom.angle += dt * 1.4;
      core.phantom.x = px + Math.cos(core.phantom.angle) * 58;
      core.phantom.y = py + Math.sin(core.phantom.angle) * 58;
    }
    // Periodic cleanse passive (angelic_b7)
    if (hasTreePassiveFlag(char, data, "beamCleanseInterval")) {
      core.cleanseTimer -= dt;
      if (core.cleanseTimer <= 0) {
        core.cleanseTimer = getTreePassiveValue(char, data, "beamCleanseInterval", 3.0);
        if (run.player.slowTimer > 0 || run.player.curseTimer > 0) {
          run.player.slowTimer = 0;
          run.player.slowPct = 0;
          run.player.curseTimer = 0;
          engine._pushText?.(run, px, py - 42, "淨化", "#fef08a", false);
        }
      }
    }
  }

  // Greek Hermes trail (clears small bullets while moving) & Apollo trail burn
  if (core.id === "laurel_streak" && moving) {
    core.trailCooldown -= dt;
    if (core.trailCooldown <= 0) {
      core.trailCooldown = 0.25;
      if (hasTreePassiveFlag(char, data, "clearSmallBulletsTrail")) {
        for (let i = run.enemyProjectiles.length - 1; i >= 0; i--) {
          const ep = run.enemyProjectiles[i];
          if (!ep.fromBoss && Math.hypot(ep.x - px, ep.y - py) <= 68) {
            run.enemyProjectiles.splice(i, 1);
          }
        }
      }
      const burn = getTreePassiveSum(char, data, "trailBurnDmg", heroStats);
      if (burn > 0) {
        for (const e of run.enemies) {
          if (Math.hypot(e.x - px, e.y - py) <= 66 + e.radius) {
            e.burnTimer = Math.max(e.burnTimer || 0, 2.0);
            e.burnDmg = Math.max(e.burnDmg || 0, burn);
          }
        }
      }
    }
  }

  // Wuxing combo timer
  if (core.lastWuxingTimer > 0) {
    core.lastWuxingTimer = Math.max(0, core.lastWuxingTimer - dt);
    if (core.lastWuxingTimer === 0) core.lastWuxing = null;
  }

  // Check if active core modifiers changed stats
  const sig = getCoreStatSig(core);
  if (sig !== core.lastStatSig) {
    core.lastStatSig = sig;
    return true;
  }
  return false;
}

export function onCoreEvent(engine, appState, eventName, payload = {}, callbacks = {}) {
  const run = appState.run;
  const data = appState.data;
  const core = run?.core;
  if (!core || !run?.player) return {};
  const char = getActiveCharacter(appState.persistent);
  const se = run.heroStats?.specialEffects || {};
  const px = run.player.x;
  const py = run.player.y;

  const fireEasternSpiritSwords = (aimAngle, wepAvg = 16) => {
    const baseAng = Number.isFinite(aimAngle) ? aimAngle : (run.player.facing || 0);
    const dmg = (46 + wepAvg * 0.9) * (1 + (run.heroStats?.damagePct || 0));
    for (const s of run.skills || []) {
      if (s.cooldownTimer > 0.1) s.cooldownTimer = Math.max(0, s.cooldownTimer - 0.3);
    }
    for (const off of [-0.16, 0, 0.16]) {
      const a = baseAng + off;
      run.playerProjectiles.push({
        id: `qis_${Math.random().toString(36).slice(2, 7)}`,
        x: px,
        y: py - 12,
        vx: Math.cos(a) * 580,
        vy: Math.sin(a) * 580,
        speed: 580,
        radius: 12,
        life: 1.3,
        damage: dmg,
        critChance: (run.heroStats?.critChance || 0.1) + 0.12,
        pierce: 3,
        bounces: 0,
        hitSet: new Set(),
        color: "#4ade80",
        secondaryColor: "#fde68a",
        pantheon: "eastern",
        shape: "sword",
        label: "御劍",
        ...coreSrc("eastern"),
      });
    }
    engine._pushText?.(run, px, py - 46, "氣韻御劍!", "#fde68a", false);
  };

  const detonateAngelicBrand = (enemy) => {
    if (!enemy || enemy.hp <= 0) return;
    enemy.holyBrand = 0;
    const maxHp = Math.max(1, run.heroStats?.maxHp || 100);
    const bDmg = 56 * (1 + (run.heroStats?.damagePct || 0));
    run.effects.push({ type: "burst_ring", x: enemy.x, y: enemy.y, radius: 130, color: "#fef08a", secondaryColor: "#ffffff", pantheon: "angelic", life: 0.34, maxLife: 0.34 });
    run.effects.push({ type: "bolt", x: enemy.x, y: enemy.y, radius: 48, color: "#fef08a", secondaryColor: "#ffffff", pantheon: "angelic", life: 0.25, maxLife: 0.25 });
    for (let i = run.enemies.length - 1; i >= 0; i--) {
      const e = run.enemies[i];
      if (!e || e.hp <= 0) continue;
      if (Math.hypot(e.x - enemy.x, e.y - enemy.y) <= 130 + e.radius) {
        engine._dealDamage(appState, e, bDmg, (run.heroStats?.critChance || 0.1) + 0.12, enemy.x, enemy.y, 40, "#fef08a", callbacks, { skipCoreEvent: true, ...coreSrc("angelic") });
      }
    }
    run.player.hp = Math.min(maxHp, run.player.hp + maxHp * 0.025);
    grantHeroShield(run, maxHp * 0.04, callbacks, 0.85);
    engine._pushText?.(run, enemy.x, enemy.y - 34, "聖印裁決!", "#fef08a", false);
  };

  if (eventName === "before_player_hurt") {
    if (core.id === "laurel_streak") {
      const launchRiposte = (count, weakenedPct = 0) => {
        const tgt = payload.sourceEnemy && Number.isFinite(payload.sourceEnemy.x)
          ? payload.sourceEnemy
          : engine?._findPriorityEnemy?.(run, 420);
        const baseAng = tgt ? Math.atan2(tgt.y - py, tgt.x - px) : (run.player.facing || 0);
        const dmg = 58 * (1 + (run.heroStats?.damagePct || 0));
        for (let k = 0; k < count; k++) {
          const a = baseAng + (k - (count - 1) / 2) * 0.24;
          run.playerProjectiles.push({
            id: `aeg_${Math.random().toString(36).slice(2, 7)}`,
            x: px,
            y: py - 10,
            vx: Math.cos(a) * 620,
            vy: Math.sin(a) * 620,
            speed: 620,
            radius: 12,
            life: 1.2,
            damage: dmg,
            critChance: (run.heroStats?.critChance || 0.1) + 0.15,
            pierce: 4,
            bounces: 0,
            hitSet: new Set(),
            color: "#c084fc",
            secondaryColor: "#fde047",
            pantheon: "greek",
            shape: "spear",
            weakenedPct,
            label: "破甲星槍",
            ...coreSrc("greek"),
          });
        }
      };
      if ((core.aegisParryCd || 0) <= 0) {
        core.aegisParryCd = 4.5;
        addCoreGauge(engine, appState, 6, callbacks);
        launchRiposte(3, 0.2);
        run.effects.push({ type: "burst_ring", x: px, y: py, radius: 115, color: "#fde047", secondaryColor: "#c084fc", pantheon: "greek", life: 0.3, maxLife: 0.3 });
        engine._pushText?.(run, px, py - 46, "🛡 完美格擋反擊!", "#fde047", true);
        return { blocked: true, damageMult: 0 };
      }
      if ((core.aegisBlockIcd || 0) <= 0 && Math.random() < 0.22 + (core.tier || 0) * 0.03) {
        core.aegisBlockIcd = 0.6;
        addCoreGauge(engine, appState, 4, callbacks);
        launchRiposte(2, 0.12);
        engine._pushText?.(run, px, py - 42, "🛡 格擋反擊!", "#e9d5ff", false);
        return { blocked: false, damageMult: 0.35 };
      }
    }
    return {};
  }

  if (eventName === "weapon_attack") {
    core.weaponSwingCounter = (core.weaponSwingCounter || 0) + 1;
    const wep = payload.weapon || run.heroStats?.weapon || {};
    const hitTargets = Array.isArray(payload.hitTargets) ? payload.hitTargets : [];
    const aimAngle = Number.isFinite(payload.angle) ? payload.angle : (run.player.facing || 0);
    const maxHp = Math.max(1, run.heroStats?.maxHp || 100);

    if (core.id === "thunder_charge") {
      if ((core.furyStacks || 0) >= 8) {
        core.furyStacks = 0;
        core.furyDecayTimer = 0;
        const ix = px + Math.cos(aimAngle) * 68;
        const iy = py + Math.sin(aimAngle) * 68;
        const slamDmg = (72 + (wep.effectiveMaxDmg || 24) * 1.45) * (1 + (run.heroStats?.damagePct || 0));
        run.effects.push({ type: "burst_ring", x: ix, y: iy, radius: 175, color: "#38bdf8", secondaryColor: "#fef08a", pantheon: "norse", life: 0.38, maxLife: 0.38 });
        run.effects.push({ type: "bolt", x: ix, y: iy, radius: 64, color: "#38bdf8", secondaryColor: "#ffffff", pantheon: "norse", life: 0.28, maxLife: 0.28 });
        for (let i = run.enemies.length - 1; i >= 0; i--) {
          const e = run.enemies[i];
          if (!e || e.hp <= 0) continue;
          if (Math.hypot(e.x - ix, e.y - iy) <= 175 + e.radius) {
            engine._dealDamage(appState, e, slamDmg, 1.0, ix, iy, 120, "#38bdf8", callbacks, { skipCoreEvent: true, element: "lightning", ...coreSrc("norse") });
          }
        }
        engine._pushText?.(run, ix, iy - 42, "⚡ 戰意雷裂斬!", "#bae6fd", true);
      } else if (hitTargets.length > 0 || !payload.isMelee) {
        core.furyStacks = Math.min(8, (core.furyStacks || 0) + 1);
        core.furyDecayTimer = 4.5;
      }
    } else if (core.id === "tribulation") {
      core.qiRhythm = (core.qiRhythm || 0) + (core.lastActionKind === "skill" ? 2 : 1);
      core.lastActionKind = "weapon";
      if (core.qiRhythm >= 4) {
        core.qiRhythm = 0;
        fireEasternSpiritSwords(aimAngle, wep.avgDmg || 16);
      }
    } else if (core.id === "laurel_streak") {
      core.aegisParryCd = Math.max(0, (core.aegisParryCd || 0) - 0.6);
    } else if (core.id === "maat_scale") {
      for (const e of hitTargets) {
        if (e) e.duatCurseUntil = Math.max(e.duatCurseUntil || 0, run.elapsed + 5.0);
      }
    } else if (core.id === "heaven_edict") {
      for (const e of hitTargets) {
        if (!e || e.hp <= 0) continue;
        e.holyBrand = (e.holyBrand || 0) + 1;
        if (e.holyBrand >= 3) {
          detonateAngelicBrand(e);
        }
      }
    } else if (core.id === "hyakki_spirit") {
      if (core.iaiReady || core.weaponSwingCounter % 5 === 0) {
        core.iaiReady = false;
        core.zanshinCharge = 0;
        const iaiR = Math.max(155, (wep.reach || 110) * 1.65);
        const iaiDmg = (64 + (wep.effectiveMaxDmg || 24) * 1.35) * (1 + (run.heroStats?.damagePct || 0));
        pushSlashArc(run, px, py, aimAngle, iaiR, "#0f172a", "#f43f5e", "japanese", null, { trailStyle: "iai", duration: 0.3 });
        for (let i = run.enemies.length - 1; i >= 0; i--) {
          const e = run.enemies[i];
          if (!e || e.hp <= 0) continue;
          if (Math.hypot(e.x - px, e.y - py) <= iaiR + e.radius) {
            engine._dealDamage(appState, e, iaiDmg, Math.min(1, (run.heroStats?.critChance || 0.1) + 0.35), px, py, 90, "#f43f5e", callbacks, { skipCoreEvent: true, ...coreSrc("japanese") });
          }
        }
        run.player.celestialHasteTimer = Math.max(run.player.celestialHasteTimer || 0, 0.85);
        engine._pushText?.(run, px, py - 48, "殘心次元拔刀!", "#fda4af", true);
      }
    } else if (core.id === "seven_chakras") {
      core.mudraCombo = (core.mudraCombo || 0) + 1;
      if (core.mudraCombo >= 3) {
        core.mudraCombo = 0;
        addCoreGauge(engine, appState, 5, callbacks);
        const st = core.stance || "garuda";
        const mDmg = 52 * (1 + (run.heroStats?.damagePct || 0));
        if (st === "elephant" || st === "all_three") {
          run.effects.push({ type: "burst_ring", x: px, y: py, radius: 150, color: "#e2e8f0", secondaryColor: "#2dd4bf", pantheon: "indian", life: 0.34, maxLife: 0.34 });
          for (let i = run.enemies.length - 1; i >= 0; i--) {
            const e = run.enemies[i];
            if (!e || e.hp <= 0) continue;
            if (Math.hypot(e.x - px, e.y - py) <= 150 + e.radius) {
              e.slowTimer = Math.max(e.slowTimer || 0, 1.6);
              e.slowPct = Math.max(e.slowPct || 0, 0.55);
              engine._dealDamage(appState, e, mDmg, run.heroStats?.critChance || 0.1, px, py, 110, "#e2e8f0", callbacks, { skipCoreEvent: true, ...coreSrc("indian") });
            }
          }
        }
        if (st === "lion" || st === "all_three") {
          run.effects.push({ type: "burst_ring", x: px + Math.cos(aimAngle) * 44, y: py + Math.sin(aimAngle) * 44, radius: 165, color: "#f97316", secondaryColor: "#fde047", pantheon: "indian", life: 0.32, maxLife: 0.32 });
          for (let i = run.enemies.length - 1; i >= 0; i--) {
            const e = run.enemies[i];
            if (!e || e.hp <= 0) continue;
            if (Math.hypot(e.x - px, e.y - py) <= 165 + e.radius) {
              engine._dealDamage(appState, e, mDmg * 1.15, run.heroStats?.critChance || 0.1, px, py, 80, "#f97316", callbacks, { skipCoreEvent: true, weakenedPct: 0.25, ...coreSrc("indian") });
            }
          }
        }
        if (st === "garuda" || st === "all_three" || !STANCE_META[st]) {
          for (const off of [-0.22, 0, 0.22]) {
            const a = aimAngle + off;
            run.playerProjectiles.push({
              id: `gar_${Math.random().toString(36).slice(2, 7)}`,
              x: px,
              y: py - 14,
              vx: Math.cos(a) * 600,
              vy: Math.sin(a) * 600,
              speed: 600,
              radius: 9,
              life: 1.2,
              damage: mDmg * 0.85,
              critChance: (run.heroStats?.critChance || 0.1) + 0.15,
              homing: true,
              pierce: 1,
              bounces: 0,
              hitSet: new Set(),
              color: "#fde047",
              secondaryColor: "#2dd4bf",
              pantheon: "indian",
              shape: "arrow",
              label: "大鵬金羽",
              ...coreSrc("indian"),
            });
          }
        }
        engine._pushText?.(run, px, py - 46, "脈輪聖獸印!", "#5eead4", false);
      }
    } else if (core.id === "conjunction") {
      const inDomain = (run.domains || []).some(
        (d) => d.pantheon === "goetia" && Math.hypot(d.x - px, d.y - py) <= (d.radius || 120) + 40
      );
      core.pactCount = (core.pactCount || 0) + (inDomain ? 2 : 1);
      if (core.pactCount >= 3) {
        core.pactCount = 0;
        const cost = maxHp * 0.02;
        if ((run.player.shield || 0) >= cost) {
          run.player.shield -= cost;
        } else if (run.player.hp / maxHp > 0.38) {
          run.player.hp = Math.max(maxHp * 0.35, run.player.hp - cost);
        }
        const cycle = ["sulfur", "mercury", "salt"];
        const pactDmg = 62 * (1 + (run.heroStats?.damagePct || 0));
        for (let b = 0; b < 2; b++) {
          const el = cycle[((core.pactCycleIdx || 0) + b) % 3];
          const a = aimAngle + (b === 0 ? -0.18 : 0.18);
          run.playerProjectiles.push({
            id: `pct_${Math.random().toString(36).slice(2, 7)}`,
            x: px,
            y: py - 12,
            vx: Math.cos(a) * 560,
            vy: Math.sin(a) * 560,
            speed: 560,
            radius: 12,
            life: 1.5,
            damage: pactDmg,
            critChance: (run.heroStats?.critChance || 0.1) + 0.1,
            homing: true,
            pierce: 1,
            bounces: 0,
            hitSet: new Set(),
            alchemyElement: el,
            color: el === "sulfur" ? "#f97316" : el === "mercury" ? "#c084fc" : "#e2e8f0",
            secondaryColor: "#fde047",
            pantheon: "goetia",
            shape: "orb",
            label: "真名契約彈",
            ...coreSrc("goetia"),
          });
        }
        core.pactCycleIdx = ((core.pactCycleIdx || 0) + 1) % 3;
        engine._pushText?.(run, px, py - 46, "真名雙重魔彈!", "#e879f9", false);
      }
    }
    return {};
  }

  if (eventName === "skill_cast") {
    if (core.id === "tribulation") {
      core.qiRhythm = (core.qiRhythm || 0) + (core.lastActionKind === "weapon" ? 2 : 1);
      core.lastActionKind = "skill";
      if (core.qiRhythm >= 4) {
        core.qiRhythm = 0;
        fireEasternSpiritSwords(run.player.facing || 0, run.heroStats?.weapon?.avgDmg || 16);
      }
    }
    if (core.microTalentId === "mt_mithril_sense" && Math.random() < 0.18) {
      core.nextCastAmp = true;
      const onCd = run.skills.filter((s) => s.cooldownTimer > 0.25);
      if (onCd.length > 0) {
        const picked = onCd[Math.floor(Math.random() * onCd.length)];
        picked.cooldownTimer = Math.max(0, picked.cooldownTimer - 0.4);
      }
    }
    if (payload.coreCharge > 0) {
      addCoreGauge(engine, appState, payload.coreCharge, callbacks);
    }
    if (core.id === "conjunction") {
      addCoreGauge(engine, appState, 4, callbacks);
    }
    if (payload.wuxingElement && core.id === "tribulation") {
      if (core.lastWuxing && core.lastWuxing !== payload.wuxingElement) {
        const bonus = getTreePassiveSum(char, data, "wuxingComboDmg", run.heroStats);
        const pct = (1 + getTreePassiveSum(char, data, "wuxingComboPct", run.heroStats)) * (1 + (se.wuxingComboDmgBonus || 0));
        const r = 135 * (1 + getTreePassiveSum(char, data, "wuxingRadiusPct", run.heroStats)) * (1 + (se.wuxingRadiusBonus || 0));
        const dmg = (42 + bonus) * pct * (1 + (run.heroStats.damagePct || 0));
        run.effects.push({ type: "burst_ring", x: px, y: py, radius: r, color: WUXING_COLOR[payload.wuxingElement] || "#fde68a", secondaryColor: "#fef08a", pantheon: "eastern", life: 0.4, maxLife: 0.4 });
        for (let i = run.enemies.length - 1; i >= 0; i--) {
          const e = run.enemies[i];
          if (!e || e.hp <= 0) continue;
          if (Math.hypot(e.x - px, e.y - py) <= r + e.radius) {
            engine._dealDamage(appState, e, dmg, run.heroStats.critChance + 0.08, px, py, 60, "#fde68a", callbacks, { skipCoreEvent: true, ...coreSrc("eastern") });
          }
        }
        // 太上封神 4 件：五行相生額外多傳染 2 敵
        if (se.wuxingSpreadExtra > 0) {
          const extraTargets = run.enemies
            .filter((e) => e && e.hp > 0 && Math.hypot(e.x - px, e.y - py) > r && Math.hypot(e.x - px, e.y - py) <= r + 240)
            .slice(0, se.wuxingSpreadExtra);
          for (const et of extraTargets) {
            run.effects.push({ type: "burst_ring", x: et.x, y: et.y, radius: 68, color: WUXING_COLOR[payload.wuxingElement] || "#fde68a", secondaryColor: "#fef08a", pantheon: "eastern", life: 0.3, maxLife: 0.3 });
            engine._dealDamage(appState, et, dmg * 0.85, run.heroStats.critChance + 0.08, px, py, 40, "#fde68a", callbacks, { skipCoreEvent: true, ...coreSrc("eastern") });
          }
        }
        engine._pushText?.(run, px, py - 44, "五行相生!", "#fde68a", false);
      }
      core.lastWuxing = payload.wuxingElement;
      core.lastWuxingTimer = 5.0;
    }
    return {};
  }

  if (eventName === "enemy_hit" && !payload.skipCoreEvent) {
    const enemy = payload.enemy;
    if (enemy && enemy.hp > 0 && core.id === "maat_scale") {
      enemy.duatCurseUntil = Math.max(enemy.duatCurseUntil || 0, run.elapsed + 4.5);
    }
    if (enemy && enemy.hp > 0 && core.id === "heaven_edict" && (payload.fromMerc || payload.fromMinion) && (enemy.holyBrand || 0) > 0) {
      detonateAngelicBrand(enemy);
    }
    if (core.id === "thunder_charge") addCoreGauge(engine, appState, 1.4, callbacks);
    else if (core.id === "tribulation") addCoreGauge(engine, appState, 1.2, callbacks);
    else if (core.id === "laurel_streak") addCoreGauge(engine, appState, 1.8, callbacks);
    else if (core.id === "hyakki_spirit") addCoreGauge(engine, appState, 1.6, callbacks);
    else if (core.id === "seven_chakras") addCoreGauge(engine, appState, 1.3, callbacks);
    else if (core.id === "conjunction") addCoreGauge(engine, appState, 1.0, callbacks);
    else if (core.id === "maat_scale" && (payload.sinAdd > 0 || (payload.fromMinion && hasTreePassiveFlag(char, data, "minionAddsSin")))) {
      let add = payload.sinAdd || getTreePassiveSum(char, data, "minionAddsSin", run.heroStats);
      if (enemy?.sinDoubleUntil > run.elapsed) add *= 2;
      addCoreGauge(engine, appState, add, callbacks);
    }

    // Japanese micro-talent: 秘裔結印 2.5s ICD
    if (core.microTalentId === "mt_secret_seal" && core.sealIcd <= 0 && enemy && enemy.hp > 0) {
      core.sealIcd = 2.5;
      addCoreGauge(engine, appState, 4, callbacks);
      engine._dealDamage(appState, enemy, 36 * (1 + (run.heroStats.damagePct || 0)), run.heroStats.critChance + 0.1, px, py, 30, "#fb7185", callbacks, { skipCoreEvent: true, ...coreSrc("japanese") });
      run.effects.push({ type: "burst_ring", x: enemy.x, y: enemy.y, radius: 52, color: "#fb7185", secondaryColor: "#fecdd3", pantheon: "japanese", life: 0.25, maxLife: 0.25 });
    }

    // Eastern crit shave cooldown
    if (payload.isCrit && hasTreePassiveFlag(char, data, "critShaveCd")) {
      const shave = getTreePassiveValue(char, data, "critShaveCd", 0.3);
      const onCd = run.skills.filter((s) => s.cooldownTimer > 0.2);
      if (onCd.length > 0) {
        onCd[0].cooldownTimer = Math.max(0, onCd[0].cooldownTimer - shave);
      }
    }

    // Goetia 3-prima alchemy reaction (sulfur / mercury / salt)
    if (enemy && enemy.hp > 0 && payload.alchemyElement) {
      if (!enemy.alchemyMarks) enemy.alchemyMarks = {};
      enemy.alchemyMarks[payload.alchemyElement] = run.elapsed + 6.0;
      const activeKeys = Object.entries(enemy.alchemyMarks)
        .filter(([, exp]) => exp > run.elapsed)
        .map(([k]) => k);
      if (activeKeys.length >= 2) {
        const isTriple = activeKeys.length >= 3;
        enemy.alchemyMarks = {};
        const rPct = 1 + getTreePassiveSum(char, data, "alchemyRadiusPct", run.heroStats);
        const dPct = (1 + getTreePassiveSum(char, data, "alchemyDmgPct", run.heroStats)) * (isTriple ? 1 + (se.alchemyTripleDmgBonus || 0) : 1);
        const rad = (isTriple ? 175 : 105) * rPct;
        const boomDmg = (isTriple ? 115 : 54) * dPct * (1 + (run.heroStats.damagePct || 0));
        run.effects.push({ type: "burst_ring", x: enemy.x, y: enemy.y, radius: rad, color: isTriple ? "#f43f5e" : "#c084fc", secondaryColor: "#fde047", pantheon: "goetia", life: 0.42, maxLife: 0.42 });
        engine._pushText?.(run, enemy.x, enemy.y - 26, isTriple ? "三原大煉成!" : "煉金反應!", "#fde047", isTriple);
        addCoreGauge(engine, appState, isTriple ? 14 : 6, callbacks);
        for (let i = run.enemies.length - 1; i >= 0; i--) {
          const e = run.enemies[i];
          if (!e || e.hp <= 0) continue;
          if (Math.hypot(e.x - enemy.x, e.y - enemy.y) <= rad + e.radius) {
            engine._dealDamage(appState, e, boomDmg, run.heroStats.critChance + 0.1, enemy.x, enemy.y, 70, "#fde047", callbacks, { skipCoreEvent: true, ...coreSrc("goetia") });
          }
        }
      }
    }

    // Greek fatePopOnHpStep (when enemy drops past 20% steps while tethered)
    if (enemy && enemy.hp > 0 && hasTreePassiveFlag(char, data, "fatePopOnHpStep")) {
      const ratio = enemy.hp / Math.max(1, enemy.maxHp);
      const step = Math.floor(ratio / 0.2);
      if (enemy._lastFateStep === undefined) enemy._lastFateStep = step;
      else if (step < enemy._lastFateStep && enemy.tetheredUntil > run.elapsed) {
        enemy._lastFateStep = step;
        const popDmg = getTreePassiveSum(char, data, "fatePopDmg", run.heroStats);
        if (popDmg > 0) {
          engine._dealDamage(appState, enemy, popDmg * (1 + (run.heroStats.damagePct || 0)), run.heroStats.critChance, px, py, 20, "#f5d0fe", callbacks, { skipCoreEvent: true, ...coreSrc(core.pantheonId) });
        }
      }
    }
    return {};
  }

  if (eventName === "enemy_killed" && payload.enemy) {
    const enemy = payload.enemy;
    if (core.id === "maat_scale") addCoreGauge(engine, appState, enemy.isBoss ? 25 : enemy.isElite ? 10 : 3.5, callbacks);
    if (core.id === "laurel_streak") addCoreGauge(engine, appState, enemy.isElite ? 8 : 3.2, callbacks);
    if (core.id === "hyakki_spirit") addCoreGauge(engine, appState, enemy.isElite ? 12 : 4.2, callbacks);
    if (core.id === "seven_chakras") addCoreGauge(engine, appState, enemy.isElite ? 10 : 2.8, callbacks);
    if (core.id === "thunder_charge") addCoreGauge(engine, appState, 2.2, callbacks);

    // 北歐記憶黑鴉銜寶（norse_c3 + norse_c10 doubleRavenLoot）
    const memChance = getTreePassiveSum(char, data, "memoryRavenTreasureChance", run.heroStats);
    const dblRaven = Boolean(run.skillBuffs?.some((b) => b.timer > 0 && b.doubleRavenLoot));
    if ((enemy.isElite || enemy.isBoss) && (memChance > 0 || dblRaven)) {
      const effChance = Math.min(0.95, (memChance > 0 ? memChance : 0.25) * (dblRaven ? 2 : 1));
      if (Math.random() < effChance) {
        const amt = (enemy.isBoss ? 50 : 20) * (dblRaven ? 2 : 1);
        appState.persistent.shared.currencies.gold = (appState.persistent.shared.currencies.gold || 0) + amt;
        run.goldEarned = (run.goldEarned || 0) + amt;
        engine._pushText?.(run, enemy.x, enemy.y - 34, `記憶鴉銜寶 +${amt}金`, "#bae6fd", false);
        if (Math.random() < (dblRaven ? 0.5 : 0.25)) {
          engine._spawnBonusRavenRune?.(run, enemy, data);
        }
      }
    }

    // 北歐雙鴉銜寶率（奧丁獨眼金戒 / 阿薩終戰 3pc）
    if (se.ravenLootBonus > 0 && (enemy.isElite || enemy.isBoss || Math.random() < 0.2) && Math.random() < se.ravenLootBonus) {
      const bonusGold = enemy.isBoss ? 40 : enemy.isElite ? 18 : 8;
      appState.persistent.shared.currencies.gold = (appState.persistent.shared.currencies.gold || 0) + bonusGold;
      run.goldEarned = (run.goldEarned || 0) + bonusGold;
      engine._pushText?.(run, enemy.x, enemy.y - 24, `雙鴉 +${bonusGold}金`, "#fde68a", false);
    }

    // Sakura death burst (japanese_b8)
    const sakura = getTreePassiveSum(char, data, "sakuraDeathBurst", run.heroStats);
    if (sakura > 0) {
      run.effects.push({ type: "burst_ring", x: enemy.x, y: enemy.y, radius: 95, color: "#fda4af", secondaryColor: "#fff1f2", pantheon: "japanese", life: 0.34, maxLife: 0.34 });
      for (let i = run.enemies.length - 1; i >= 0; i--) {
        const e = run.enemies[i];
        if (!e || e.hp <= 0) continue;
        if (Math.hypot(e.x - enemy.x, e.y - enemy.y) <= 95 + e.radius) {
          engine._dealDamage(appState, e, sakura * (1 + (run.heroStats.damagePct || 0)), run.heroStats.critChance, enemy.x, enemy.y, 40, "#fda4af", callbacks, { skipCoreEvent: true, ...coreSrc("japanese") });
        }
      }
    }
    // Blight death spread (japanese_c8)
    if (enemy.blightTimer > run.elapsed && hasTreePassiveFlag(char, data, "blightSpreadChance")) {
      const chance = Math.min(0.95, getTreePassiveSum(char, data, "blightSpreadChance", run.heroStats));
      if (Math.random() < chance) {
        for (const e of run.enemies) {
          if (Math.hypot(e.x - enemy.x, e.y - enemy.y) <= 130) {
            e.blightTimer = Math.max(e.blightTimer || 0, run.elapsed + 4.5);
            e.burnTimer = Math.max(e.burnTimer || 0, 3.0);
            e.burnDmg = Math.max(e.burnDmg || 0, enemy.burnDmg || 12);
          }
        }
      }
    }
    // Ankh death heal (egyptian_a8)
    if (core.id === "maat_scale" && hasTreePassiveFlag(char, data, "ankhHealPct")) {
      const healPct = getTreePassiveSum(char, data, "ankhHealPct", run.heroStats);
      if (healPct > 0) {
        run.player.hp = Math.min(run.heroStats.maxHp, run.player.hp + run.heroStats.maxHp * healPct * 0.15);
      }
    }
    // Egyptian: 亡骸召喚轉化（擊殺罪業／流沙敵人機率轉為冥兵；滿 4 隻引爆最舊轉盾）
    if (
      core.id === "maat_scale" &&
      (enemy.duatCurseUntil >= run.elapsed || enemy.isElite || enemy.isBoss) &&
      (enemy.isElite || enemy.isBoss || Math.random() < 0.5)
    ) {
      if (!Array.isArray(run.allies)) run.allies = [];
      const risen = run.allies.filter((a) => a && a.alive && a.isConvertedRisen);
      const maxHp = Math.max(1, run.heroStats?.maxHp || 100);
      if (risen.length >= 4) {
        const oldest = risen[0];
        oldest.alive = false;
        const nDmg = 82 * (1 + (run.heroStats?.damagePct || 0));
        run.effects.push({ type: "burst_ring", x: oldest.x, y: oldest.y, radius: 145, color: "#eab308", secondaryColor: "#fef08a", pantheon: "egyptian", life: 0.36, maxLife: 0.36 });
        for (let i = run.enemies.length - 1; i >= 0; i--) {
          const e = run.enemies[i];
          if (!e || e.hp <= 0) continue;
          if (Math.hypot(e.x - oldest.x, e.y - oldest.y) <= 145 + e.radius) {
            engine._dealDamage(appState, e, nDmg, run.heroStats?.critChance || 0.1, oldest.x, oldest.y, 75, "#eab308", callbacks, { skipCoreEvent: true, ...coreSrc("egyptian") });
          }
        }
        grantHeroShield(run, maxHp * 0.10, callbacks, 0.85);
        engine._pushText?.(run, oldest.x, oldest.y - 30, "冥兵獻祭轉盾!", "#fef08a", false);
      }
      run.allies.push({
        id: `rsn_${Math.random().toString(36).slice(2, 8)}`,
        skillId: null,
        isConvertedRisen: true,
        alive: true,
        x: enemy.x,
        y: enemy.y,
        hp: maxHp * 0.55,
        maxHp: maxHp * 0.55,
        damage: 26 * (1 + (run.heroStats?.damagePct || 0)) * (1 + (run.heroStats?.minionDmgPct || 0)),
        critChance: run.heroStats?.critChance || 0.1,
        speed: 205,
        radius: 14,
        attackCooldown: 0.65,
        attackTimer: 0.1,
        attackRange: 54,
        attackType: "melee",
        life: 14,
        maxLife: 14,
        color: "#eab308",
        secondaryColor: "#fef08a",
        pantheon: "egyptian",
        label: "冥兵",
        ...coreSrc("egyptian"),
      });
    }
    return {};
  }

  if (eventName === "player_hurt") {
    if (core.id === "thunder_charge") {
      core.furyStacks = Math.min(8, (core.furyStacks || 0) + 2);
      core.furyDecayTimer = 4.5;
    }
    // Greek laurel drops at most 1 tier on hit — 愛琴星穹共鳴 3 層可每 8s 免疫 1 次掉階！
    if (core.id === "laurel_streak" && core.tier > 0) {
      if (se.laurelDropImmunityCd > 0 && core.laurelDropImmunityTimer <= 0) {
        core.laurelDropImmunityTimer = se.laurelDropImmunityCd;
        engine._pushText?.(run, px, py - 46, "桂冠護持!", "#fde68a", false);
      } else {
        core.tier = Math.max(0, core.tier - 1);
        core.gauge = Math.max(core.tier * 20, core.gauge - 20);
      }
    }
    // Karma pool store (indian_c8)
    if (core.id === "seven_chakras" && hasTreePassiveFlag(char, data, "karmaStoreRatio") && payload.dmg > 0) {
      core.karmaPool = Math.min(run.heroStats.maxHp * 2.5, (core.karmaPool || 0) + payload.dmg * 0.5);
    }
    // Frost retaliate (norse / greek passive)
    if (core.frostRetaliateCd <= 0 && hasTreePassiveFlag(char, data, "frostRetaliateDmg")) {
      const baseCd = getTreePassiveValue(char, data, "frostRetaliateCd", 2.2);
      core.frostRetaliateCd = Math.max(0.5, baseCd * Math.max(0.35, 1 - (se.frostRetaliateCdReduction || 0)));
      const rad = getTreePassiveValue(char, data, "frostRetaliateRadius", 125);
      const dmg = getTreePassiveSum(char, data, "frostRetaliateDmg", run.heroStats) * (1 + (run.heroStats.damagePct || 0));
      run.effects.push({ type: "burst_ring", x: px, y: py, radius: rad, color: "#7dd3fc", secondaryColor: "#ffffff", pantheon: core.pantheonId, life: 0.35, maxLife: 0.35 });
      for (let i = run.enemies.length - 1; i >= 0; i--) {
        const e = run.enemies[i];
        if (!e || e.hp <= 0) continue;
        if (Math.hypot(e.x - px, e.y - py) <= rad + e.radius) {
          e.slowTimer = Math.max(e.slowTimer || 0, 1.8);
          e.slowPct = Math.max(e.slowPct || 0, 0.4);
          engine._dealDamage(appState, e, dmg, run.heroStats.critChance, px, py, 95, "#7dd3fc", callbacks, { skipCoreEvent: true, ...coreSrc(core.pantheonId) });
        }
      }
    }
    return {};
  }

  if (eventName === "projectile_absorbed") {
    if (core.id === "laurel_streak") {
      core.shieldAbsorbCount += 1;
      addCoreGauge(engine, appState, 3.5 + getTreePassiveSum(char, data, "shieldAbsorbLaurel"), callbacks);
      const reflectAmp = 1 + (se.shieldReflectBonus || 0);
      if (core.shieldAbsorbCount % 10 === 0 && (hasTreePassiveFlag(char, data, "shieldAbsorbBurstEvery") || se.shieldReflectBonus > 0)) {
        run.effects.push({ type: "burst_ring", x: px, y: py, radius: 195, color: "#bae6fd", secondaryColor: "#ffffff", pantheon: "greek", life: 0.4, maxLife: 0.4 });
        for (let i = run.enemies.length - 1; i >= 0; i--) {
          const e = run.enemies[i];
          if (!e || e.hp <= 0) continue;
          if (Math.hypot(e.x - px, e.y - py) <= 195 + e.radius) {
            engine._dealDamage(appState, e, 65 * reflectAmp * (1 + (run.heroStats.damagePct || 0)), run.heroStats.critChance, px, py, 140, "#bae6fd", callbacks, { skipCoreEvent: true, ...coreSrc("greek") });
          }
        }
      }
    }
    return {};
  }

  if (eventName === "pickup") {
    if (core.microTalentId === "mt_twin_ravens") {
      addCoreGauge(engine, appState, payload.kind === "equipment" || payload.kind === "rune" ? 12 : 4, callbacks);
    }
    if (payload.kind === "gold" && hasTreePassiveFlag(char, data, "goldShieldAmount")) {
      const shAmt = getTreePassiveSum(char, data, "goldShieldAmount", run.heroStats);
      if (shAmt > 0) grantHeroShield(run, shAmt, callbacks, 0.75);
    }
    return {};
  }

  if (eventName === "edict_violation") {
    const verdictGain = se.edictVerdictDouble ? 11.0 : 5.5;
    addCoreGauge(engine, appState, verdictGain, callbacks);
    const enemy = payload.enemy;
    if (enemy && enemy.hp > 0) {
      const thunderAmp = 1 + (se.edictThunderDmgBonus || 0);
      run.effects.push({ type: "bolt", x: enemy.x, y: enemy.y, radius: 42, color: "#fef08a", secondaryColor: "#ffffff", pantheon: "angelic", life: 0.25, maxLife: 0.25 });
      engine._dealDamage(appState, enemy, 26 * thunderAmp * (1 + (run.heroStats.damagePct || 0)), run.heroStats.critChance, enemy.x, enemy.y, 0, "#fef08a", callbacks, { skipCoreEvent: true, ...coreSrc("angelic") });
      // angelic_a8 熾焰罰柱：違規滿 5 次自動降下聖光罰柱
      if ((char?.treeRanks?.angelic_a8 || 0) >= 1) {
        core.edictViolationCounter = (core.edictViolationCounter || 0) + 1;
        if (core.edictViolationCounter >= 5) {
          core.edictViolationCounter = 0;
          run.domains.push({
            id: `pil_${Math.random().toString(36).slice(2, 7)}`,
            skillId: "angelic_a8",
            pantheon: "angelic",
            x: enemy.x,
            y: enemy.y,
            radius: 115,
            life: 1.6,
            maxLife: 1.6,
            tickInterval: 0.4,
            tickTimer: 0.05,
            damage: 64 * (1 + (run.heroStats?.damagePct || 0)),
            critChance: run.heroStats?.critChance || 0.1,
            color: "#fef08a",
            secondaryColor: "#ffffff",
            element: "holy",
            trackBoss: Boolean(enemy.isBoss),
            pillarVisual: true,
          });
          engine._pushText?.(run, enemy.x, enemy.y - 36, "熾焰罰柱!", "#fef08a", true);
        }
      }
    }
    return {};
  }

  if (eventName === "fatal_check") {
    // 天使不滅聖約免死
    if (hasTreePassiveFlag(char, data, "immortalCovenantCdBase") && core.covenantCd <= 0) {
      const baseCd = getTreePassiveValue(char, data, "immortalCovenantCdBase", 55);
      const perR = getTreePassiveSum(char, data, "immortalCovenantCdPerRank", run.heroStats);
      core.covenantCd = Math.max(25, baseCd - perR);
      run.player.hp = Math.round(run.heroStats.maxHp * 0.45);
      grantHeroShield(run, run.heroStats.maxHp * 0.45, callbacks, 0.9);
      run.player.invulnTimer = 2.0;
      run.enemyProjectiles.length = 0;
      run.effects.push({ type: "burst_ring", x: px, y: py, radius: 280, color: "#fef08a", secondaryColor: "#ffffff", pantheon: "angelic", isCoreUnleash: true, life: 0.65, maxLife: 0.65 });
      engine._pushText?.(run, px, py - 52, "✞ 不滅聖約・重返凡間！", "#fef08a", true);
      callbacks.onEventNotice?.("不滅聖約發動！抵擋致命傷害並恢復 45% 生命與護盾！", "mythic");
      return { saved: true };
    }
    return { saved: false };
  }

  return {};
}

export function getCoreHudDescriptor(run, data) {
  const core = run?.core;
  if (!core) return null;
  const pct = clamp(Math.round((core.gauge / Math.max(1, core.maxGauge)) * 100), 0, 100);
  let pips = 0;
  let maxPips = 0;
  if (core.id === "laurel_streak") {
    pips = core.tier || 0;
    maxPips = 5;
  } else if (core.id === "seven_chakras") {
    pips = core.tier || 0;
    maxPips = 7;
  }
  let statusText = `${pct}%`;
  if (core.safetyShieldActive) statusText = "安全鎖・金光盾";
  else if (core.activeTimer > 0) statusText = `${core.activeLabel || "覺醒"} ${core.activeTimer.toFixed(1)}s`;
  else if (core.id === "thunder_charge") statusText = `${pct}% · 戰意 ${core.furyStacks || 0}/8`;
  else if (core.id === "tribulation") statusText = `${pct}% · 氣韻 ${core.qiRhythm || 0}/4`;
  else if (core.id === "laurel_streak") {
    statusText = `桂冠 T${core.tier || 0}/5 · ${(core.aegisParryCd || 0) <= 0 ? "神盾就緒" : "格擋反擊"}`;
  } else if (core.id === "maat_scale") {
    const risenCnt = (run.allies || []).filter((a) => a && a.alive && a.isConvertedRisen).length;
    statusText = `${pct}% · 冥兵 ${risenCnt}/4`;
  } else if (core.id === "heaven_edict") statusText = `${pct}% · 聖印裁決`;
  else if (core.id === "hyakki_spirit") statusText = `${pct}% · ${core.iaiReady ? "居合就緒!" : "殘心蓄力"}`;
  else if (core.id === "seven_chakras") {
    const stName = core.stance && STANCE_META[core.stance] ? `・${STANCE_META[core.stance].name}` : "";
    statusText = `脈輪 ${core.tier || 0}/7${stName} · 印契 ${core.mudraCombo || 0}/3`;
  } else if (core.id === "conjunction") statusText = `${pct}% · 契約 ${core.pactCount || 0}/3`;
  const lowHpLock = (core.id === "tribulation" || core.id === "laurel_streak") && run.player && run.player.hp / Math.max(1, run.heroStats?.maxHp || 1) < 0.45;
  return {
    id: core.id,
    label: core.gaugeLabel || core.shortName,
    color: core.color || "#38bdf8",
    pct,
    pips,
    maxPips,
    active: core.activeTimer > 0,
    lowHpLock,
    statusText,
    microTalentName: core.microTalentName || "",
  };
}
