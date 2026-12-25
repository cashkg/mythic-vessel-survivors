/**
 * 原生掛機控制器（不覆寫 requestAnimationFrame / performance.now / Date.now）：
 * - 自動走位（避開敵人、彈幕、紅圈與精英預警，兼顧神龕啟動、追擊寶藏哥布林與拾取）
 * - 依血量門檻自動喝水
 * - 升級自動選技（考量偏好神系、共鳴層數、神力型態互補）
 * - 通關自動接關、死亡自動重開
 */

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
    const cfg = appState.persistent.bot;
    const rules = appState.data.vessels.combatRules;
    const player = run.player;

    let fx = 0;
    let fy = 0;

    // 1. 閃避敵人 + 切線風箏（讓環繞神力持續命中）
    let nearestEnemy = null;
    let nearestDist = Infinity;
    for (const e of run.enemies) {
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

    // 2. 閃避敵方投射物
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

    // 3. 閃避首領與精英紅圈/冰環/落雷預警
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

    // 4. 吸引神龕與寶藏哥布林（若非處於致命危險）
    const eventSeek = cfg.eventSeekRadius ?? 540;
    const eventSeekSq = eventSeek * eventSeek;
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
        const sc = (cfg.shrineWeight ?? 1.65) * 180 / (d + 50);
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
        const sc = (cfg.goblinWeight ?? 1.35) * 155 / (d + 60);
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

    // 5. 吸引安全距離內的掉落與經驗晶體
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
      const priority = drop.type === "equipment" ? (drop.item.rarity === "mythic" ? 9 : drop.item.rarity === "rare" ? 6 : 3) : drop.type === "currency" ? 4.5 : 2.2;
      inspectTarget(drop.x, drop.y, priority);
    }
    for (const gem of run.xpGems) {
      inspectTarget(gem.x, gem.y, 1.8);
    }
    if (bestTarget && (!nearestEnemy || nearestDist > cfg.kiteMinDistance * 0.85)) {
      fx += (bestTarget.dx / bestTarget.d) * cfg.lootWeight;
      fy += (bestTarget.dy / bestTarget.d) * cfg.lootWeight;
    }

    // 6. 場地邊界回拉
    const margin = cfg.boundaryMargin;
    if (player.x < margin) fx += ((margin - player.x) / margin) * cfg.centerWeight * 3;
    if (player.x > rules.arenaWidth - margin) fx -= ((player.x - (rules.arenaWidth - margin)) / margin) * cfg.centerWeight * 3;
    if (player.y < margin) fy += ((margin - player.y) / margin) * cfg.centerWeight * 3;
    if (player.y > rules.arenaHeight - margin) fy -= ((player.y - (rules.arenaHeight - margin)) / margin) * cfg.centerWeight * 3;

    const len = Math.hypot(fx, fy);
    if (len < 0.05) {
      const cx = rules.arenaWidth / 2 - player.x;
      const cy = rules.arenaHeight / 2 - player.y;
      const cLen = Math.hypot(cx, cy) || 1;
      return { x: (cx / cLen) * 0.35, y: (cy / cLen) * 0.35 };
    }
    return { x: fx / len, y: fy / len };
  }

  function chooseLevelUpIndex(appState, choices) {
    if (!Array.isArray(choices) || choices.length === 0) return -1;
    const cfg = appState.persistent.bot;
    const run = appState.run;
    const ownedPatterns = new Set();
    if (run) {
      for (const s of run.skills) {
        const def = appState.data.maps.skills.get(s.id);
        if (def) ownedPatterns.add(`${def.pattern}:${def.orbitLayer || ""}`);
      }
    }
    const stacks = run?.heroStats?.pantheonStacks || {};

    let bestIdx = 0;
    let bestScore = -Infinity;

    for (let i = 0; i < choices.length; i++) {
      const c = choices[i];
      let score = 0;
      if (c.type === "boon_heal") {
        score = run && run.player.hp / run.heroStats.maxHp < 0.55 ? 10 : 1;
      } else {
        if (c.pantheon === cfg.preferredPantheon) score += 4.5;
        if (c.type === "new") score += 3.2;
        if (c.pattern === "orbit") score += 1.6;
        const pKey = `${c.pattern}:${c.orbitLayer || ""}`;
        if (!ownedPatterns.has(pKey)) score += 2.2;
        const curStacks = stacks[c.pantheon] || 0;
        if (c.type === "new" && (curStacks === 1 || curStacks === 2)) {
          score += 3.0;
        }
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
    const botCfg = appState.persistent.bot;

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
    const botCfg = appState.persistent.bot;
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
