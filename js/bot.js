/**
 * 原生掛機控制器（v2.0）：不覆寫 requestAnimationFrame / performance.now / Date.now
 * - 讀取 appState.persistent.shared.bot
 * - 自動走位（避開敵人、彈幕、紅圈與精英預警，兼顧神龕啟動、追擊寶藏哥布林與拾取）
 * - 依血量門檻自動喝水、同系升級自動選技、通關自動接關、死亡自動重開
 */

import { getAdvanceVector, getArenaSize, zoneTargetWorldPoint } from "./iso.js";
import { getActiveCharacter } from "./state.js";

function getBotConfig(appState) {
  return appState.persistent?.shared?.bot || appState.data.vessels.botDefaults;
}

export function createBotController() {
  let pickTimerMs = 0;
  let advanceTimerMs = 0;
  let restartTimerMs = 0;
  let lastState = null;

  function resetTimers() {
    pickTimerMs = 0;
    advanceTimerMs = 0;
    restartTimerMs = 0;
  }

  function computeMovement(appState) {
    const run = appState.run;
    if (!run) return { x: 0, y: 0 };
    const cfg = getBotConfig(appState);
    const rules = appState.data.vessels.combatRules;
    const player = run.player;

    let fx = 0;
    let fy = 0;

    let nearestEnemy = null;
    let nearestDist = Infinity;
    let priorityBoss = null;
    for (const e of run.enemies) {
      if (run.bossIdRef && e.id === run.bossIdRef) priorityBoss = e;
      const dx = player.x - e.x;
      const dy = player.y - e.y;
      const d = Math.hypot(dx, dy) || 1;
      if (d < nearestDist) {
        nearestDist = d;
        nearestEnemy = { e, dx, dy, d };
      }
      if (d < cfg.dangerRadius) {
        const urgency = (cfg.dangerRadius - d) / cfg.dangerRadius;
        const boost = d < cfg.kiteMinDistance ? 1.8 : 1.0;
        const bossMult = e.isBoss ? 1.45 : 1.0;
        fx += (dx / d) * urgency * boost * bossMult * cfg.repulsionWeight;
        fy += (dy / d) * urgency * boost * bossMult * cfg.repulsionWeight;
      }
    }

    if (nearestEnemy && nearestDist < cfg.dangerRadius * 1.45) {
      const tx = -nearestEnemy.dy / nearestEnemy.d;
      const ty = nearestEnemy.dx / nearestEnemy.d;
      fx += tx * cfg.kiteOrbitWeight;
      fy += ty * cfg.kiteOrbitWeight;
    }

    for (const p of run.enemyProjectiles) {
      const dx = player.x - p.x;
      const dy = player.y - p.y;
      const d = Math.hypot(dx, dy) || 1;
      if (d < cfg.projectileAvoidRadius) {
        const urgency = (cfg.projectileAvoidRadius - d) / cfg.projectileAvoidRadius;
        fx += (dx / d) * urgency * cfg.repulsionWeight * 1.3;
        fy += (dy / d) * urgency * cfg.repulsionWeight * 1.3;
      }
    }

    let insideDangerTelegraph = false;
    for (const tg of run.telegraphs) {
      const safeR = tg.radius + cfg.telegraphAvoidMargin;
      const dx = player.x - tg.x;
      const dy = player.y - tg.y;
      const d = Math.hypot(dx, dy) || 1;
      if (d < safeR) {
        insideDangerTelegraph = true;
        const urgency = 1.7 + (safeR - d) / Math.max(1, safeR);
        fx += (dx / d) * urgency * cfg.repulsionWeight * 1.9;
        fy += (dy / d) * urgency * cfg.repulsionWeight * 1.9;
      }
    }

    if (!insideDangerTelegraph && nearestEnemy && nearestDist > cfg.dangerRadius * 1.05) {
      const targetEnemy = priorityBoss || nearestEnemy.e;
      const tdx = targetEnemy.x - player.x;
      const tdy = targetEnemy.y - player.y;
      const td = Math.hypot(tdx, tdy) || 1;
      const cleaningUp = run.wave && run.wave.waveSpawned >= run.wave.waveMobQuota;
      const pullWeight = cleaningUp ? 1.55 : 1.15;
      if (td > cfg.dangerRadius * 0.9) {
        fx += (tdx / td) * pullWeight;
        fy += (tdy / td) * pullWeight;
      }
    }

    const eventSeek = cfg.eventSeekRadius ?? 540;
    const eventSeekSq = eventSeek * eventSeek;
    const hpRatio = player.hp / Math.max(1, run.heroStats?.maxHp || 1);

    // 優先撿取仙丹（HP < 80%）與遇險折躍至星門（HP < 55% 且遭包圍）
    if (hpRatio < 0.8 && run.elixirs?.length > 0) {
      let bestEl = null;
      let bestElDist = 420;
      for (const el of run.elixirs) {
        const d = Math.hypot(el.x - player.x, el.y - player.y);
        if (d < bestElDist) { bestElDist = d; bestEl = el; }
      }
      if (bestEl && bestElDist > 12) {
        fx += ((bestEl.x - player.x) / bestElDist) * 2.1;
        fy += ((bestEl.y - player.y) / bestElDist) * 2.1;
      }
    }
    if (hpRatio < 0.55 && run.domains?.length >= 2) {
      const gates = run.domains.filter((dm) => dm.stargate);
      if (gates.length >= 2) {
        const nearEnemies = run.enemies.filter((e) => Math.hypot(e.x - player.x, e.y - player.y) < 120).length;
        if (nearEnemies >= 3) {
          const g = gates[0];
          const gd = Math.hypot(g.x - player.x, g.y - player.y) || 1;
          fx += ((g.x - player.x) / gd) * 2.4;
          fy += ((g.y - player.y) / gd) * 2.4;
        }
      }
    }

    if (!insideDangerTelegraph && (!nearestEnemy || nearestDist > cfg.kiteMinDistance * 0.72)) {
      let bestEvent = null;
      let bestEvScore = -Infinity;
      for (const sh of run.shrines || []) {
        if (sh.used) continue;
        const dx = sh.x - player.x;
        const dy = sh.y - player.y;
        const dSq = dx * dx + dy * dy;
        if (dSq > eventSeekSq || dSq < 10) continue;
        const d = Math.sqrt(dSq);
        const sc = ((cfg.shrineWeight ?? 1.65) * 180) / (d + 50);
        if (sc > bestEvScore) {
          bestEvScore = sc;
          bestEvent = { dx, dy, d, w: cfg.shrineWeight ?? 1.65 };
        }
      }
      for (const gb of run.goblins || []) {
        const dx = gb.x - player.x;
        const dy = gb.y - player.y;
        const dSq = dx * dx + dy * dy;
        if (dSq > eventSeekSq || dSq < 16) continue;
        const d = Math.sqrt(dSq);
        const sc = ((cfg.goblinWeight ?? 1.35) * 155) / (d + 60);
        if (sc > bestEvScore) {
          bestEvScore = sc;
          bestEvent = { dx, dy, d, w: cfg.goblinWeight ?? 1.35 };
        }
      }
      if (bestEvent) {
        fx += (bestEvent.dx / bestEvent.d) * bestEvent.w;
        fy += (bestEvent.dy / bestEvent.d) * bestEvent.w;
      }
    }

    let bestTarget = null;
    let bestTargetScore = -Infinity;
    const seekSq = cfg.lootSeekRadius * cfg.lootSeekRadius;
    const inspectTarget = (tx, ty, basePriority) => {
      const dx = tx - player.x;
      const dy = ty - player.y;
      const dSq = dx * dx + dy * dy;
      if (dSq > seekSq || dSq < 16) return;
      const d = Math.sqrt(dSq);
      const score = basePriority / (d + 40);
      if (score > bestTargetScore) {
        bestTargetScore = score;
        bestTarget = { dx, dy, d };
      }
    };
    for (const drop of run.worldDrops) {
      let priority = 2.2;
      if (drop.type === "equipment") {
        const r = drop.item?.rarity;
        priority = r === "mythic" ? 10 : (r === "runecraft" || r === "runeword" || r === "crafted") ? 9.8 : r === "set" ? 8.5 : r === "rare" ? 6 : 3.2;
      } else if (drop.type === "rune") {
        priority = (drop.tier || 1) >= 3 ? 9.5 : 7.2;
      } else if (drop.type === "charm") {
        priority = 6.8;
      } else if (drop.type === "currency") {
        priority = 4.5;
      }
      inspectTarget(drop.x, drop.y, priority);
    }
    for (const gem of run.xpGems) {
      inspectTarget(gem.x, gem.y, 1.8);
    }
    if (bestTarget && (!nearestEnemy || nearestDist > cfg.kiteMinDistance * 0.85)) {
      fx += (bestTarget.dx / bestTarget.d) * cfg.lootWeight;
      fy += (bestTarget.dy / bestTarget.d) * cfg.lootWeight;
    }

    const { width: arenaW, height: arenaH } = getArenaSize(run, appState.data);
    const margin = cfg.boundaryMargin;
    if (player.x < margin) fx += ((margin - player.x) / margin) * cfg.centerWeight * 3;
    if (player.x > arenaW - margin) fx -= ((player.x - (arenaW - margin)) / margin) * cfg.centerWeight * 3;
    if (player.y < margin) fy += ((margin - player.y) / margin) * cfg.centerWeight * 3;
    if (player.y > arenaH - margin) fy -= ((player.y - (arenaH - margin)) / margin) * cfg.centerWeight * 3;

    // 柔和的三區間羅盤推進偏置（波次間歇或周圍無怪時自然從入口 → 祭壇 → 王座前進）
    const noCloseThreat = !nearestEnemy || nearestDist > 320;
    const isBreather = run.wave?.phase === "WAVE_BREATHER";
    if (!insideDangerTelegraph && !bestTarget && (isBreather || noCloseThreat)) {
      const curWave = run.wave?.currentWave || 1;
      const totWaves = Math.max(1, run.wave?.totalWaves || 4);
      const tTarget = run.bossIdRef
        ? 0.78
        : curWave <= 1
        ? 0.28
        : curWave >= totWaves
        ? 0.74
        : 0.50;
      const targetPt = zoneTargetWorldPoint(arenaW, arenaH, getAdvanceVector(run.stage), tTarget, 0);
      const tx = targetPt.x - player.x;
      const ty = targetPt.y - player.y;
      const td = Math.hypot(tx, ty);
      if (td > 90) {
        const biasW = isBreather ? 0.65 : 0.42;
        fx += (tx / td) * biasW;
        fy += (ty / td) * biasW;
      }
    }

    const len = Math.hypot(fx, fy);
    if (len < 0.05) {
      const targetPt = zoneTargetWorldPoint(arenaW, arenaH, getAdvanceVector(run.stage), 0.5, 0);
      const cx = targetPt.x - player.x;
      const cy = targetPt.y - player.y;
      const cLen = Math.hypot(cx, cy) || 1;
      return { x: (cx / cLen) * 0.35, y: (cy / cLen) * 0.35 };
    }
    return { x: fx / len, y: fy / len };
  }

  function chooseLevelUpIndex(appState, choices) {
    if (!Array.isArray(choices) || choices.length === 0) return -1;
    const run = appState.run;
    const char = getActiveCharacter(appState.persistent);
    const treeRanks = char?.treeRanks || {};
    const ownedPatterns = new Set();
    if (run) {
      for (const s of run.skills) {
        const def = appState.data.maps.skills.get(s.id);
        if (def) ownedPatterns.add(`${def.pattern}:${def.orbitLayer || ""}`);
      }
    }

    const patternWeights = {
      orbit: 1.4,
      projectile: 1.35,
      domain: 1.25,
      minion: 1.3,
      dash_strike: 1.2,
      tether: 1.15,
      burst: 1.2,
      channel: 1.1,
      buff: 1.0,
    };

    let bestIdx = 0;
    let bestScore = -Infinity;

    for (let i = 0; i < choices.length; i++) {
      const c = choices[i];
      let score = 0;
      if (c.type === "boon_heal") {
        score = run && run.player.hp / Math.max(1, run.heroStats.maxHp) < 0.55 ? 10 : 1.5;
      } else if (c.type === "boon_pantheon_dmg") {
        score = 3.8;
      } else if (c.type === "boon_haste") {
        score = 3.4;
      } else {
        if (c.type === "new") score += 4.2;
        score += patternWeights[c.pattern] || 1.0;
        const pKey = `${c.pattern}:${c.orbitLayer || ""}`;
        if (!ownedPatterns.has(pKey)) score += 2.2;
        score += (treeRanks[c.skillId] || 0) * 0.55;
        score += (c.currentLevel || 0) * 0.35;
      }
      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }
    return bestIdx;
  }

  function update(appState, rawDt, actions = {}) {
    const dtMs = Math.max(0, Math.min(100, rawDt * 1000));
    if (appState?.devBotAllowed === false) {
      resetTimers();
      return { x: 0, y: 0 };
    }
    const botCfg = getBotConfig(appState);

    if (appState.state !== lastState) {
      resetTimers();
      lastState = appState.state;
    }

    if (!botCfg.enabled) {
      resetTimers();
      return { x: 0, y: 0 };
    }

    if (appState.state === "PLAYING" && appState.run) {
      const hpRatio = appState.run.player.hp / Math.max(1, appState.run.heroStats.maxHp);
      if (hpRatio <= botCfg.potionHpThreshold) {
        actions.drinkPotion?.();
      }
      return computeMovement(appState);
    }

    if (appState.state === "LEVEL_UP" && appState.run) {
      pickTimerMs += dtMs;
      if (pickTimerMs >= botCfg.autoPickDelayMs) {
        pickTimerMs = 0;
        const idx = chooseLevelUpIndex(appState, appState.run.levelUpChoices);
        if (idx >= 0) actions.selectLevelUp?.(idx);
      }
      return { x: 0, y: 0 };
    }

    if (appState.state === "STAGE_CLEAR" && botCfg.autoAdvanceEnabled) {
      advanceTimerMs += dtMs;
      if (advanceTimerMs >= botCfg.autoAdvanceDelayMs) {
        advanceTimerMs = 0;
        actions.autoNextStage?.();
      }
      return { x: 0, y: 0 };
    }

    if (appState.state === "GAME_OVER" && botCfg.autoAdvanceEnabled) {
      restartTimerMs += dtMs;
      if (restartTimerMs >= botCfg.autoRestartDelayMs) {
        restartTimerMs = 0;
        actions.restartCurrentStage?.();
      }
      return { x: 0, y: 0 };
    }

    return { x: 0, y: 0 };
  }

  function getCountdownInfo(appState) {
    if (appState?.devBotAllowed === false) return null;
    const botCfg = getBotConfig(appState);
    if (!botCfg.enabled) return null;
    if (appState.state === "LEVEL_UP") {
      return {
        label: "掛機自動選技",
        remainingMs: Math.max(0, botCfg.autoPickDelayMs - pickTimerMs),
        totalMs: botCfg.autoPickDelayMs,
      };
    }
    if (appState.state === "STAGE_CLEAR" && botCfg.autoAdvanceEnabled) {
      return {
        label: "掛機自動接關",
        remainingMs: Math.max(0, botCfg.autoAdvanceDelayMs - advanceTimerMs),
        totalMs: botCfg.autoAdvanceDelayMs,
      };
    }
    if (appState.state === "GAME_OVER" && botCfg.autoAdvanceEnabled) {
      return {
        label: "掛機自動重開",
        remainingMs: Math.max(0, botCfg.autoRestartDelayMs - restartTimerMs),
        totalMs: botCfg.autoRestartDelayMs,
      };
    }
    return null;
  }

  return {
    resetTimers,
    computeMovement,
    chooseLevelUpIndex,
    update,
    getCountdownInfo,
  };
}
