/**
 * 狀態機與角色數值彙算：
 * TITLE -> PLAYING -> LEVEL_UP -> STAGE_CLEAR / GAME_OVER -> TOWN
 * 主角固定為人類導體（無種族設定），所有數值皆從 JSON 資料表推算。
 */

import { createItemFromBase, createMythicItem, randomInt } from "./loot.js";

export const GAME_STATES = Object.freeze({
  TITLE: "TITLE",
  PLAYING: "PLAYING",
  LEVEL_UP: "LEVEL_UP",
  STAGE_CLEAR: "STAGE_CLEAR",
  GAME_OVER: "GAME_OVER",
  TOWN: "TOWN",
});

export const ALLOWED_TRANSITIONS = Object.freeze({
  [GAME_STATES.TITLE]: [GAME_STATES.PLAYING, GAME_STATES.TOWN],
  [GAME_STATES.PLAYING]: [GAME_STATES.LEVEL_UP, GAME_STATES.STAGE_CLEAR, GAME_STATES.GAME_OVER, GAME_STATES.TOWN],
  [GAME_STATES.LEVEL_UP]: [GAME_STATES.PLAYING, GAME_STATES.STAGE_CLEAR, GAME_STATES.GAME_OVER, GAME_STATES.TOWN],
  [GAME_STATES.STAGE_CLEAR]: [GAME_STATES.TOWN, GAME_STATES.PLAYING],
  [GAME_STATES.GAME_OVER]: [GAME_STATES.TOWN, GAME_STATES.PLAYING],
  [GAME_STATES.TOWN]: [GAME_STATES.PLAYING, GAME_STATES.TITLE],
});

export function createInitialPersistentState(data) {
  const firstStageId = data.maps.stageOrder[0]?.id || null;
  const equipped = {};
  for (const slot of data.vessels.equipmentSlots) {
    equipped[slot.id] = null;
  }

  const currencies = {};
  for (const c of data.forgeRules.currencies) {
    currencies[c.id] = Number(c.starter) || 0;
  }

  const bag = [];
  for (const spec of data.vessels.starterItems || []) {
    const item =
      spec.type === "mythic"
        ? createMythicItem(spec.mythicId, spec.ilvl || 1, data)
        : createItemFromBase(spec.baseId, spec.ilvl || 1, spec.rarity || "normal", data);
    if (spec.equip && !equipped[item.slot]) {
      equipped[item.slot] = item;
    } else {
      bag.push(item);
    }
  }

  return {
    version: 1,
    protagonistId: data.vessels.protagonist.id,
    selectedStageId: firstStageId,
    unlockedStageIds: firstStageId ? [firstStageId] : [],
    clearedStageIds: [],
    currencies,
    equipped,
    bag,
    filter: JSON.parse(JSON.stringify(data.treasure.defaultFilter)),
    bot: JSON.parse(JSON.stringify(data.vessels.botDefaults)),
    loadoutSkills: [...(data.vessels.protagonist.startingSkillIds || [])],
    altarRanks: {},
    audio: {
      muted: Boolean(data.vessels.audioDefaults?.muted),
      volume: Number(data.vessels.audioDefaults?.volume ?? 0.45),
    },
    stats: {
      runsStarted: 0,
      runsCleared: 0,
      totalKills: 0,
      itemsKept: 0,
      itemsSalvaged: 0,
      mythicsFound: 0,
      forgeCount: 0,
      hellforgeCount: 0,
    },
    updatedAt: Date.now(),
  };
}

export function getXpToNextLevel(level, data) {
  const p = data.vessels.progression;
  return Math.round(p.baseXpToLevel * Math.pow(p.xpGrowthFactor, Math.max(0, level - 1)) + p.xpFlatIncrement * (level - 1));
}

export function computePantheonStacks(equippedItems, activeSkills, data) {
  const stacks = {};
  for (const p of data.pantheons.pantheons) {
    stacks[p.id] = 0;
  }
  for (const skillEntry of activeSkills || []) {
    const sDef = data.maps.skills.get(skillEntry.id);
    if (sDef && sDef.pantheon) {
      stacks[sDef.pantheon] = (stacks[sDef.pantheon] || 0) + 1;
    }
  }
  for (const item of Object.values(equippedItems || {})) {
    if (item && item.rarity === "mythic" && item.pantheon) {
      stacks[item.pantheon] = (stacks[item.pantheon] || 0) + 1;
    }
  }
  return stacks;
}

export function computeHeroStats(persistent, run, data) {
  const vessel = data.vessels.protagonist;
  const base = vessel.baseStats;
  const perLvl = vessel.perLevelStats || {};
  const rules = data.vessels.combatRules;
  const level = run ? run.level : 1;

  const stats = {
    maxHp: base.maxHp + (perLvl.maxHp || 0) * (level - 1),
    hpRegen: base.hpRegen,
    moveSpeed: base.moveSpeed,
    armor: base.armor + (perLvl.armor || 0) * (level - 1),
    pickupRadius: base.pickupRadius,
    damagePct: base.damagePct + (perLvl.damagePct || 0) * (level - 1),
    critChance: base.critChance,
    critDamage: base.critDamage,
    cooldownReduction: base.cooldownReduction,
    areaPct: base.areaPct,
    magicFind: base.magicFind,
    attackSpeedPct: base.attackSpeedPct,
    goldGainPct: base.goldGainPct || 0,
    extraOrbitCount: 0,
    orbitSpeedBonus: 0,
    burstEchoChance: 0,
    pantheonDamageBonus: {},
    skillLevelsByPantheon: {},
    pantheonStacks: {},
    activeResonances: [],
  };

  for (const p of data.pantheons.pantheons) {
    stats.pantheonDamageBonus[p.id] = 0;
    stats.skillLevelsByPantheon[p.id] = 0;
  }

  const addStat = (statKey, value) => {
    const val = Number(value) || 0;
    if (statKey.endsWith("SkillLevel")) {
      const pId = statKey.replace("SkillLevel", "");
      stats.skillLevelsByPantheon[pId] = (stats.skillLevelsByPantheon[pId] || 0) + Math.round(val);
    } else if (statKey in stats) {
      stats[statKey] += val;
    }
  };

  // 神格祭壇永久強化
  for (const up of data.vessels.altarUpgrades || []) {
    const rank = Math.min(up.maxRank, Math.max(0, Math.round(Number(persistent.altarRanks?.[up.id]) || 0)));
    if (rank > 0) addStat(up.stat, up.perRank * rank);
  }

  for (const item of Object.values(persistent.equipped || {})) {
    if (!item) continue;
    if (item.implicit) addStat(item.implicit.stat, item.implicit.value);
    for (const af of item.affixes || []) addStat(af.stat, af.value);
    if (item.corruption) addStat(item.corruption.stat, item.corruption.value);
    if (item.uniqueEffect) {
      if (item.uniqueEffect.burstEchoChance) stats.burstEchoChance += item.uniqueEffect.burstEchoChance;
      if (item.uniqueEffect.extraOrbitCount) stats.extraOrbitCount += item.uniqueEffect.extraOrbitCount;
      if (item.uniqueEffect.orbitSpeedBonus) stats.orbitSpeedBonus += item.uniqueEffect.orbitSpeedBonus;
      if (item.uniqueEffect.pantheonDamageBonus) {
        for (const [pId, bonus] of Object.entries(item.uniqueEffect.pantheonDamageBonus)) {
          stats.pantheonDamageBonus[pId] = (stats.pantheonDamageBonus[pId] || 0) + bonus;
        }
      }
    }
  }

  // 局內神龕臨時增益
  if (run?.shrineBuffs) {
    for (const buff of run.shrineBuffs) {
      if (buff.remaining > 0 && buff.bonuses) {
        for (const [key, val] of Object.entries(buff.bonuses)) {
          addStat(key, val);
        }
      }
    }
  }

  const skillList = run
    ? run.skills
    : (persistent.loadoutSkills || vessel.startingSkillIds).map((id) => ({ id, level: 1 }));
  const stacks = computePantheonStacks(persistent.equipped, skillList, data);
  stats.pantheonStacks = stacks;

  for (const res of data.maps.activeResonances) {
    const stackCount = stacks[res.pantheon] || 0;
    const unlockedTiers = [];
    for (const tier of res.tiers || []) {
      if (stackCount >= tier.stacks) {
        unlockedTiers.push(tier);
        const bonuses = tier.bonuses || {};
        for (const [key, val] of Object.entries(bonuses)) {
          if (key === "pantheonDamageBonus") {
            for (const [pId, bonus] of Object.entries(val)) {
              stats.pantheonDamageBonus[pId] = (stats.pantheonDamageBonus[pId] || 0) + bonus;
            }
          } else {
            addStat(key, val);
          }
        }
      }
    }
    stats.activeResonances.push({
      id: res.id,
      name: res.name,
      pantheon: res.pantheon,
      color: res.color,
      stacks: stackCount,
      stackRule: res.stackRule,
      tiers: res.tiers,
      unlockedTiers,
    });
  }

  // 寒冰減速異常狀態
  if (run?.player?.slowTimer > 0 && run.player.slowPct > 0) {
    stats.moveSpeed *= Math.max(0.35, 1 - run.player.slowPct);
  }

  stats.maxHp = Math.max(1, Math.round(stats.maxHp));
  stats.armor = Math.max(0, Math.round(stats.armor));
  stats.moveSpeed = Math.max(80, stats.moveSpeed);
  stats.cooldownReduction = Math.min(rules.maxCooldownReduction, Math.max(0, stats.cooldownReduction));
  stats.critChance = Math.min(rules.maxCritChance, Math.max(0, stats.critChance));
  stats.burstEchoChance = Math.min(1, Math.max(0, stats.burstEchoChance));
  return stats;
}

export function getEffectiveSkillParams(skillDef, rawLevel, heroStats, data) {
  const rules = data.vessels.combatRules;
  const pantheonBonusLvl = heroStats.skillLevelsByPantheon[skillDef.pantheon] || 0;
  const level = Math.max(1, rawLevel + pantheonBonusLvl);
  const delta = level - 1;
  const b = skillDef.base;
  const p = skillDef.perLevel || {};
  const dmgMult = 1 + heroStats.damagePct + (heroStats.pantheonDamageBonus[skillDef.pantheon] || 0);
  const areaMult = 1 + heroStats.areaPct;
  const cdrMult = 1 - heroStats.cooldownReduction;
  const aspdMult = 1 + Math.max(0, heroStats.attackSpeedPct);
  const critChance = Math.min(rules.maxCritChance, heroStats.critChance + (b.critBonus || 0) + (p.critBonus || 0) * delta);

  if (skillDef.pattern === "orbit") {
    const baseLayerRadius = rules.orbitLayerRadii[skillDef.orbitLayer] || rules.orbitLayerRadii.mid;
    const rawCount = (b.count || 1) + (p.countEvery ? Math.floor(delta / p.countEvery) : 0) + heroStats.extraOrbitCount;
    const count = Math.min((p.maxCount || rawCount) + heroStats.extraOrbitCount, rawCount);
    const angularSpeed = (b.angularSpeed + (p.angularSpeed || 0) * delta) * (1 + heroStats.orbitSpeedBonus);
    return {
      effectiveLevel: level,
      damage: (b.damage + (p.damage || 0) * delta) * dmgMult,
      count,
      orbitRadius: baseLayerRadius * (b.radiusScale || 1) * areaMult,
      angularSpeed,
      hitRadius: (b.hitRadius + (p.hitRadius || 0) * delta) * (1 + heroStats.areaPct * 0.4),
      knockback: b.knockback + (p.knockback || 0) * delta,
      hitCooldown: Math.max(rules.minSkillCooldown, b.hitCooldown / aspdMult),
      critChance,
    };
  }

  if (skillDef.pattern === "burst") {
    const baseCd = Math.max(rules.minSkillCooldown, (b.cooldown + (p.cooldown || 0) * delta) * cdrMult);
    const countKey = b.bolts !== undefined ? "bolts" : "petals";
    const countVal = (b[countKey] || 0) + (p[countKey] || 0) * delta;
    return {
      effectiveLevel: level,
      damage: (b.damage + (p.damage || 0) * delta) * dmgMult,
      cooldown: baseCd,
      radius: (b.radius + (p.radius || 0) * delta) * areaMult,
      bolts: b.bolts !== undefined ? Math.min(p.maxBolts || countVal, countVal) : 0,
      boltRadius: (b.boltRadius || 48) * areaMult,
      petals: b.petals !== undefined ? countVal : 0,
      burnDamagePerTick: (b.burnDamagePerTick || 0) > 0 ? (b.burnDamagePerTick + (p.burnDamagePerTick || 0) * delta) * dmgMult : 0,
      burnDuration: b.burnDuration || 0,
      knockback: b.knockback || 0,
      critChance,
    };
  }

  if (skillDef.pattern === "channel") {
    return {
      effectiveLevel: level,
      damagePerTick: (b.damagePerTick + (p.damagePerTick || 0) * delta) * dmgMult,
      tickInterval: Math.max(0.08, b.tickInterval / aspdMult),
      range: (b.range + (p.range || 0) * delta) * areaMult,
      width: (b.width + (p.width || 0) * delta) * (1 + heroStats.areaPct * 0.35),
      duration: b.duration + (p.duration || 0) * delta,
      cooldown: Math.max(rules.minSkillCooldown, (b.cooldown + (p.cooldown || 0) * delta) * cdrMult),
      knockback: b.knockback || 0,
      critChance,
    };
  }

  return { effectiveLevel: level, critChance };
}

export function createRunState(persistent, stageId, data) {
  const stage = data.maps.stages.get(stageId) || data.maps.stageOrder[0];
  if (!stage) throw new Error("沒有任何可用關卡。");

  const arenaW = data.vessels.combatRules.arenaWidth;
  const arenaH = data.vessels.combatRules.arenaHeight;
  const startSkillIds = (persistent.loadoutSkills && persistent.loadoutSkills.length > 0
    ? persistent.loadoutSkills
    : data.vessels.protagonist.startingSkillIds
  ).filter((id) => data.maps.skills.get(id)?.enabled);

  const uniqueStartIds = [...new Set(startSkillIds)].slice(0, data.vessels.protagonist.maxSkillSlots);
  const skills = uniqueStartIds.map((id) => ({
    id,
    level: 1,
    angle: 0,
    cooldownTimer: 0.4,
    channelActive: false,
    channelTimer: 0,
    channelTickTimer: 0,
    channelTargetAngle: 0,
    hitTimestamps: new Map(),
    trails: [],
  }));

  const eventsCfg = data.realms.worldEvents || {};
  const run = {
    stageId: stage.id,
    stage,
    elapsed: 0,
    level: 1,
    xp: 0,
    xpToNext: getXpToNextLevel(1, data),
    player: {
      x: arenaW / 2,
      y: arenaH / 2,
      vx: 0,
      vy: 0,
      facing: 0,
      hp: 0,
      invulnTimer: 0,
      contactCooldown: 0,
      slowTimer: 0,
      slowPct: 0,
      walkPhase: 0,
    },
    potion: {
      charges: data.vessels.potion.startCharges,
      maxCharges: data.vessels.potion.maxCharges,
      cooldownTimer: 0,
    },
    skills,
    enemies: [],
    enemyProjectiles: [],
    telegraphs: [],
    effects: [],
    echoQueue: [],
    xpGems: [],
    worldDrops: [],
    particles: [],
    floatingTexts: [],
    decals: [],
    shrines: [],
    shrineBuffs: [],
    goblins: [],
    shrineTimer: eventsCfg.shrines?.initialDelay ?? 10,
    goblinTimer: eventsCfg.treasureGoblin?.initialDelay ?? 16,
    shakeMag: 0,
    spawnTimer: 0.25,
    bossSpawned: false,
    bossDefeated: false,
    bossIdRef: null,
    levelUpChoices: [],
    pendingLevelUps: 0,
    kills: 0,
    elitesKilled: 0,
    goblinsKilled: 0,
    shrinesUsed: 0,
    damageDealt: 0,
    goldEarned: 0,
    itemsKept: 0,
    itemsSalvaged: 0,
    mythicsFound: 0,
    currenciesEarned: {},
    recentLoot: [],
    heroStats: null,
  };

  run.heroStats = computeHeroStats(persistent, run, data);
  run.player.hp = run.heroStats.maxHp;
  return run;
}

export function buildLevelUpChoices(run, data, rng = Math.random) {
  const maxSkillLevel = data.vessels.progression.maxSkillLevel;
  const maxSlots = data.vessels.protagonist.maxSkillSlots;
  const choiceCount = data.vessels.progression.levelUpChoiceCount;

  const ownedMap = new Map(run.skills.map((s) => [s.id, s]));
  const candidates = [];

  for (const sDef of data.maps.activeSkills) {
    const owned = ownedMap.get(sDef.id);
    if (owned) {
      if (owned.level < maxSkillLevel) {
        candidates.push({
          type: "upgrade",
          skillId: sDef.id,
          name: sDef.name,
          pantheon: sDef.pantheon,
          pattern: sDef.pattern,
          orbitLayer: sDef.orbitLayer,
          currentLevel: owned.level,
          nextLevel: owned.level + 1,
          icon: sDef.icon,
          color: sDef.color,
          description: sDef.description,
        });
      }
    } else if (run.skills.length < maxSlots) {
      candidates.push({
        type: "new",
        skillId: sDef.id,
        name: sDef.name,
        pantheon: sDef.pantheon,
        pattern: sDef.pattern,
        orbitLayer: sDef.orbitLayer,
        currentLevel: 0,
        nextLevel: 1,
        icon: sDef.icon,
        color: sDef.color,
        description: sDef.description,
      });
    }
  }

  const picked = [];
  const pool = [...candidates];
  while (picked.length < choiceCount && pool.length > 0) {
    const idx = randomInt(0, pool.length - 1, rng);
    picked.push(pool.splice(idx, 1)[0]);
  }

  if (picked.length === 0) {
    picked.push({
      type: "boon_heal",
      skillId: null,
      name: "導體回氣",
      pantheon: null,
      pattern: "heal",
      currentLevel: 0,
      nextLevel: 0,
      icon: "✚",
      color: "#22c55e",
      description: "回復 50% 最大生命並補充 1 瓶藥水。",
    });
  }

  return picked;
}

export function applyLevelUpChoice(persistent, run, choice, data) {
  if (!choice) return false;
  if (choice.type === "boon_heal") {
    const heal = Math.round(run.heroStats.maxHp * 0.5);
    run.player.hp = Math.min(run.heroStats.maxHp, run.player.hp + heal);
    run.potion.charges = Math.min(run.potion.maxCharges, run.potion.charges + 1);
    return true;
  }

  const existing = run.skills.find((s) => s.id === choice.skillId);
  if (existing) {
    existing.level = Math.min(data.vessels.progression.maxSkillLevel, existing.level + 1);
  } else if (run.skills.length < data.vessels.protagonist.maxSkillSlots) {
    run.skills.push({
      id: choice.skillId,
      level: 1,
      angle: 0,
      cooldownTimer: 0.35,
      channelActive: false,
      channelTimer: 0,
      channelTickTimer: 0,
      channelTargetAngle: run.player.facing,
      hitTimestamps: new Map(),
    });
  }

  const prevMax = run.heroStats.maxHp;
  run.heroStats = computeHeroStats(persistent, run, data);
  const deltaHp = run.heroStats.maxHp - prevMax;
  if (deltaHp > 0) run.player.hp += deltaHp;
  return true;
}

export function getNextStageId(currentStageId, data) {
  const order = data.maps.stageOrder;
  const idx = order.findIndex((s) => s.id === currentStageId);
  if (idx === -1 || idx >= order.length - 1) return null;
  return order[idx + 1].id;
}

export function createAppState(persistent, data) {
  return {
    state: GAME_STATES.TITLE,
    stateEnteredAt: performance.now(),
    persistent,
    run: null,
    data,
    listeners: new Set(),
    lastError: null,
    fullscreenActive: false,
    drawerOpen: false,
    drawerTab: "skills",
    selectedForgeItemId: null,
  };
}

export function transitionState(appState, nextState, meta = {}) {
  const prev = appState.state;
  const allowed = ALLOWED_TRANSITIONS[prev] || [];
  if (prev !== nextState && !allowed.includes(nextState)) {
    throw new Error(`不合法的狀態轉換：${prev} -> ${nextState}`);
  }
  appState.state = nextState;
  appState.stateEnteredAt = typeof performance !== "undefined" ? performance.now() : Date.now();
  for (const listener of appState.listeners) {
    listener(nextState, prev, meta);
  }
  return nextState;
}

export function getAltarUpgradeCost(def, currentRank) {
  return Math.round(def.baseCost * Math.pow(def.costGrowth, Math.max(0, currentRank)));
}

export function getAltarTotalSpent(persistent, data) {
  let total = 0;
  for (const def of data.vessels.altarUpgrades || []) {
    const rank = Math.min(def.maxRank, Math.max(0, Math.round(Number(persistent.altarRanks?.[def.id]) || 0)));
    for (let r = 0; r < rank; r++) {
      total += getAltarUpgradeCost(def, r);
    }
  }
  return total;
}

export function upgradeAltarRank(persistent, upgradeId, data) {
  const def = (data.vessels.altarUpgrades || []).find((u) => u.id === upgradeId);
  if (!def) return { ok: false, message: "找不到祭壇強化項目。" };
  if (!persistent.altarRanks) persistent.altarRanks = {};
  const rank = Math.min(def.maxRank, Math.max(0, Math.round(Number(persistent.altarRanks[upgradeId]) || 0)));
  if (rank >= def.maxRank) return { ok: false, message: `「${def.name}」已達滿級。` };
  const cost = getAltarUpgradeCost(def, rank);
  const gold = persistent.currencies.gold || 0;
  if (gold < cost) return { ok: false, message: `金幣不足（需要 ${cost}，目前 ${gold}）。` };
  persistent.currencies.gold = gold - cost;
  persistent.altarRanks[upgradeId] = rank + 1;
  return { ok: true, def, rank: rank + 1, cost, message: `已強化「${def.name}」至 Lv.${rank + 1}！` };
}

export function resetAltarRanks(persistent, data) {
  const refund = getAltarTotalSpent(persistent, data);
  persistent.altarRanks = {};
  persistent.currencies.gold = (persistent.currencies.gold || 0) + refund;
  return { ok: true, refund, message: refund > 0 ? `已重置神格祭壇並全額退還金幣 ${refund}！` : "目前尚未投資任何祭壇點數。" };
}

export function collectItemStats(item) {
  const map = {};
  if (!item) return map;
  const add = (stat, val) => {
    map[stat] = (map[stat] || 0) + (Number(val) || 0);
  };
  if (item.implicit) add(item.implicit.stat, item.implicit.value);
  for (const af of item.affixes || []) add(af.stat, af.value);
  if (item.corruption) add(item.corruption.stat, item.corruption.value);
  return map;
}

export function computeItemComparison(candidateItem, equippedItem, data) {
  if (!candidateItem) return { powerDelta: 0, statDiffs: [] };
  const cPower = candidateItem.powerScore || 0;
  const ePower = equippedItem?.powerScore || 0;
  const cStats = collectItemStats(candidateItem);
  const eStats = collectItemStats(equippedItem);
  const keys = [...new Set([...Object.keys(cStats), ...Object.keys(eStats)])];
  const statDiffs = keys
    .map((stat) => {
      const candidateVal = cStats[stat] || 0;
      const equippedVal = eStats[stat] || 0;
      const delta = candidateVal - equippedVal;
      const meta = data.affixes.statLabels[stat] || { label: stat, format: "flat" };
      return { stat, label: meta.label, format: meta.format, candidateVal, equippedVal, delta };
    })
    .filter((entry) => Math.abs(entry.delta) > 0.0005)
    .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
  return { powerDelta: cPower - ePower, statDiffs };
}

export function autoEquipBestFromBag(persistent, data) {
  const swappedSlots = [];
  for (const slot of data.vessels.equipmentSlots) {
    let bestIdx = -1;
    let bestScore = persistent.equipped[slot.id]?.powerScore ?? -1;
    for (let i = 0; i < persistent.bag.length; i++) {
      const item = persistent.bag[i];
      if (item && item.slot === slot.id && (item.powerScore || 0) > bestScore) {
        bestScore = item.powerScore || 0;
        bestIdx = i;
      }
    }
    if (bestIdx !== -1) {
      const chosen = persistent.bag.splice(bestIdx, 1)[0];
      const prev = persistent.equipped[slot.id];
      persistent.equipped[slot.id] = chosen;
      if (prev) persistent.bag.push(prev);
      swappedSlots.push({ slot: slot.id, name: chosen.name });
    }
  }
  return { changedCount: swappedSlots.length, swappedSlots };
}

