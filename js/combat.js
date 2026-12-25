/**
 * Canvas 戰鬥與繪圖引擎：
 * - 繪製凡人導體（人類，無種族設定）與多層環繞神力（orbit inner/mid/outer、burst、channel）。
 * - 支援鍵盤（WASD / 方向鍵 / Q 或 Space 喝水）與觸控動態虛擬搖桿。
 * - 所有數值皆從 data/*.json 讀取，不在引擎內寫死遊戲數值。
 */

import { generateUid, randomFloat, randomInt, rollTreasureClass, weightedPick } from "./loot.js";
import { applyLevelUpChoice, buildLevelUpChoices, getEffectiveSkillParams } from "./state.js";

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function distSq(ax, ay, bx, by) {
  const dx = ax - bx;
  const dy = ay - by;
  return dx * dx + dy * dy;
}

function distToSegmentSq(px, py, ax, ay, bx, by) {
  const abx = bx - ax;
  const aby = by - ay;
  const lenSq = abx * abx + aby * aby;
  if (lenSq <= 0.0001) return distSq(px, py, ax, ay);
  const t = clamp(((px - ax) * abx + (py - ay) * aby) / lenSq, 0, 1);
  const cx = ax + t * abx;
  const cy = ay + t * aby;
  return distSq(px, py, cx, cy);
}

export function tryDrinkPotion(appState) {
  const run = appState.run;
  if (!run) return false;
  const pCfg = appState.data.vessels.potion;
  if (run.potion.charges <= 0 || run.potion.cooldownTimer > 0) return false;
  if (run.player.hp >= run.heroStats.maxHp) return false;

  const heal = Math.round(run.heroStats.maxHp * pCfg.healPct + pCfg.flatHeal);
  run.player.hp = Math.min(run.heroStats.maxHp, run.player.hp + heal);
  run.potion.charges -= 1;
  run.potion.cooldownTimer = pCfg.cooldownSeconds;
  pushFloatingText(run, run.player.x, run.player.y - 24, `+${heal}`, "#4ade80", false, appState.data);
  spawnRingParticles(run, run.player.x, run.player.y, 12, "#4ade80", 90, appState.data);
  return true;
}

function pushFloatingText(run, x, y, text, color, isCrit, data) {
  const cap = data.vessels.combatRules.floatingTextCap;
  if (run.floatingTexts.length >= cap) {
    run.floatingTexts.shift();
  }
  run.floatingTexts.push({
    x: x + randomFloat(-10, 10),
    y: y + randomFloat(-6, 6),
    vy: isCrit ? -68 : -48,
    text,
    color,
    isCrit,
    life: isCrit ? 0.85 : 0.65,
    maxLife: isCrit ? 0.85 : 0.65,
  });
}

function spawnRingParticles(run, x, y, count, color, speed, data) {
  const cap = data.vessels.combatRules.particleCap;
  for (let i = 0; i < count; i++) {
    if (run.particles.length >= cap) run.particles.shift();
    const ang = (Math.PI * 2 * i) / count + randomFloat(-0.2, 0.2);
    const spd = speed * randomFloat(0.45, 1.15);
    run.particles.push({
      x,
      y,
      vx: Math.cos(ang) * spd,
      vy: Math.sin(ang) * spd,
      size: randomFloat(2.5, 5.2),
      color,
      life: randomFloat(0.25, 0.55),
      maxLife: 0.55,
    });
  }
}

export class CombatEngine {
  constructor(canvas, data) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.data = data;
    this.width = 960;
    this.height = 540;
    this.dpr = 1;
    this.ambientTime = 0;

    this.keys = new Set();
    this.joystick = {
      active: false,
      pointerId: null,
      originX: 0,
      originY: 0,
      dx: 0,
      dy: 0,
      maxRadius: 56,
    };

    this._onPotionHotkey = null;
    this._boundKeyDown = this._handleKeyDown.bind(this);
    this._boundKeyUp = this._handleKeyUp.bind(this);
    this._boundPointerDown = this._handlePointerDown.bind(this);
    this._boundPointerMove = this._handlePointerMove.bind(this);
    this._boundPointerUp = this._handlePointerUp.bind(this);
    this._boundResize = this.resize.bind(this);

    this.resize();
    this.attachInputs();
  }

  setPotionCallback(fn) {
    this._onPotionHotkey = fn;
  }

  attachInputs() {
    window.addEventListener("resize", this._boundResize);
    window.addEventListener("keydown", this._boundKeyDown, { passive: false });
    window.addEventListener("keyup", this._boundKeyUp);
    this.canvas.addEventListener("pointerdown", this._boundPointerDown);
    window.addEventListener("pointermove", this._boundPointerMove);
    window.addEventListener("pointerup", this._boundPointerUp);
    window.addEventListener("pointercancel", this._boundPointerUp);
  }

  destroy() {
    window.removeEventListener("resize", this._boundResize);
    window.removeEventListener("keydown", this._boundKeyDown);
    window.removeEventListener("keyup", this._boundKeyUp);
    this.canvas.removeEventListener("pointerdown", this._boundPointerDown);
    window.removeEventListener("pointermove", this._boundPointerMove);
    window.removeEventListener("pointerup", this._boundPointerUp);
    window.removeEventListener("pointercancel", this._boundPointerUp);
  }

  resize() {
    const rect = this.canvas.parentElement?.getBoundingClientRect();
    this.width = Math.max(320, Math.round(rect?.width || window.innerWidth));
    this.height = Math.max(240, Math.round(rect?.height || window.innerHeight));
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.canvas.width = Math.round(this.width * this.dpr);
    this.canvas.height = Math.round(this.height * this.dpr);
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
  }

  _handleKeyDown(ev) {
    const tag = ev.target?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    const code = ev.code;
    if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Space"].includes(code)) {
      ev.preventDefault();
    }
    this.keys.add(code);
    if ((code === "KeyQ" || code === "Space") && typeof this._onPotionHotkey === "function") {
      this._onPotionHotkey();
    }
  }

  _handleKeyUp(ev) {
    this.keys.delete(ev.code);
  }

  _handlePointerDown(ev) {
    if (this.joystick.active) return;
    this.joystick.active = true;
    this.joystick.pointerId = ev.pointerId;
    this.joystick.originX = ev.clientX;
    this.joystick.originY = ev.clientY;
    this.joystick.dx = 0;
    this.joystick.dy = 0;
  }

  _handlePointerMove(ev) {
    if (!this.joystick.active || ev.pointerId !== this.joystick.pointerId) return;
    const rawX = ev.clientX - this.joystick.originX;
    const rawY = ev.clientY - this.joystick.originY;
    const len = Math.hypot(rawX, rawY);
    const maxR = this.joystick.maxRadius;
    if (len > maxR) {
      this.joystick.dx = (rawX / len) * maxR;
      this.joystick.dy = (rawY / len) * maxR;
    } else {
      this.joystick.dx = rawX;
      this.joystick.dy = rawY;
    }
  }

  _handlePointerUp(ev) {
    if (!this.joystick.active || ev.pointerId !== this.joystick.pointerId) return;
    this.joystick.active = false;
    this.joystick.pointerId = null;
    this.joystick.dx = 0;
    this.joystick.dy = 0;
  }

  getManualMoveVector() {
    let x = 0;
    let y = 0;
    if (this.keys.has("KeyW") || this.keys.has("ArrowUp")) y -= 1;
    if (this.keys.has("KeyS") || this.keys.has("ArrowDown")) y += 1;
    if (this.keys.has("KeyA") || this.keys.has("ArrowLeft")) x -= 1;
    if (this.keys.has("KeyD") || this.keys.has("ArrowRight")) x += 1;

    if (this.joystick.active) {
      const jLen = Math.hypot(this.joystick.dx, this.joystick.dy);
      if (jLen > 6) {
        x += this.joystick.dx / this.joystick.maxRadius;
        y += this.joystick.dy / this.joystick.maxRadius;
      }
    }

    const len = Math.hypot(x, y);
    if (len <= 0.01) return { x: 0, y: 0, active: false };
    return { x: x / Math.max(1, len), y: y / Math.max(1, len), active: true };
  }

  update(appState, rawDt, botMove, callbacks = {}) {
    const rules = appState.data.vessels.combatRules;
    const dt = Math.min(rules.maxFrameDt, Math.max(0, rawDt));
    this.ambientTime += dt;

    if (appState.state !== "PLAYING" || !appState.run) {
      return;
    }

    const run = appState.run;
    const heroStats = run.heroStats;
    const player = run.player;
    run.elapsed += dt;

    // 生命回復與冷卻
    if (heroStats.hpRegen > 0 && player.hp < heroStats.maxHp) {
      player.hp = Math.min(heroStats.maxHp, player.hp + heroStats.hpRegen * dt);
    }
    if (player.invulnTimer > 0) player.invulnTimer = Math.max(0, player.invulnTimer - dt);
    if (player.contactCooldown > 0) player.contactCooldown = Math.max(0, player.contactCooldown - dt);
    if (run.potion.cooldownTimer > 0) run.potion.cooldownTimer = Math.max(0, run.potion.cooldownTimer - dt);

    // 移動（手動優先於掛機）
    const manual = this.getManualMoveVector();
    const move = manual.active ? manual : botMove || { x: 0, y: 0 };
    player.vx = move.x * heroStats.moveSpeed;
    player.vy = move.y * heroStats.moveSpeed;
    player.x = clamp(player.x + player.vx * dt, 36, rules.arenaWidth - 36);
    player.y = clamp(player.y + player.vy * dt, 36, rules.arenaHeight - 36);
    if (Math.hypot(move.x, move.y) > 0.1) {
      player.facing = Math.atan2(move.y, move.x);
    }

    // 生怪與首領
    this._updateSpawner(run, dt, appState.data, callbacks);

    // 技能（orbit / burst / channel）
    this._updateSkills(appState, dt, callbacks);
    this._updateEchoQueue(appState, dt, callbacks);

    // 敵人 AI、燃燒、投射物與地面預警
    this._updateEnemies(appState, dt, callbacks);
    this._updateProjectiles(appState, dt, callbacks);
    this._updateTelegraphs(appState, dt, callbacks);

    // 經驗晶體與掉落光柱
    this._updateDrops(appState, dt, callbacks);

    // 特效與浮動文字
    this._updateVisualEffects(run, dt);

    // 檢查升級
    if (run.pendingLevelUps > 0 && appState.state === "PLAYING") {
      run.pendingLevelUps -= 1;
      run.levelUpChoices = buildLevelUpChoices(run, appState.data);
      callbacks.onLevelUp?.();
      return;
    }

    // 檢查死亡
    if (player.hp <= 0 && appState.state === "PLAYING") {
      player.hp = 0;
      callbacks.onGameOver?.();
      return;
    }

    // 檢查通關（擊敗首領）
    if (run.bossDefeated && appState.state === "PLAYING") {
      callbacks.onStageClear?.();
    }
  }

  _updateSpawner(run, dt, data, callbacks) {
    const stage = run.stage;
    const rules = data.vessels.combatRules;
    const progress = clamp(run.elapsed / Math.max(1, stage.durationSeconds), 0, 1);

    if (!run.bossSpawned && run.elapsed >= stage.durationSeconds) {
      run.bossSpawned = true;
      const boss = this._spawnEnemy(stage.bossId, run, data, false, true);
      if (boss) {
        run.bossIdRef = boss.id;
        callbacks.onBossSpawn?.(boss);
      }
    }

    if (run.enemies.length >= stage.maxActiveEnemies) return;

    run.spawnTimer -= dt;
    if (run.spawnTimer <= 0) {
      const interval =
        stage.spawnIntervalStart + (stage.spawnIntervalEnd - stage.spawnIntervalStart) * progress;
      run.spawnTimer = Math.max(0.22, interval);
      const count = run.bossSpawned ? 1 : progress > 0.65 ? 2 : 1;
      for (let i = 0; i < count; i++) {
        if (run.enemies.length >= stage.maxActiveEnemies) break;
        const picked = weightedPick(stage.enemyPool, (e) => e.weight);
        if (!picked) continue;
        const isElite = Math.random() < stage.eliteChance;
        this._spawnEnemy(picked.id, run, data, isElite, false);
      }
    }
    void rules;
  }

  _spawnEnemy(enemyId, run, data, isElite, isBoss) {
    const tpl = data.maps.enemies.get(enemyId);
    if (!tpl) return null;
    const rules = data.vessels.combatRules;
    const eliteCfg = data.realms.eliteConfig;
    const stageScale = run.stage.enemyScale || 1;
    const timeScale = 1 + (run.elapsed / Math.max(1, run.stage.durationSeconds)) * 0.45;
    const ang = randomFloat(0, Math.PI * 2);
    const spawnDist = isBoss ? 360 : randomFloat(390, 520);
    const x = clamp(run.player.x + Math.cos(ang) * spawnDist, 48, rules.arenaWidth - 48);
    const y = clamp(run.player.y + Math.sin(ang) * spawnDist, 48, rules.arenaHeight - 48);

    const hpMult = stageScale * timeScale * (isElite ? eliteCfg.hpMultiplier : 1);
    const dmgMult = stageScale * (isElite ? eliteCfg.damageMultiplier : 1);
    const spdMult = isElite ? eliteCfg.speedMultiplier : 1;
    const radMult = isElite ? eliteCfg.radiusMultiplier : 1;
    const xpMult = isElite ? eliteCfg.xpMultiplier : 1;

    const enemy = {
      id: generateUid(isBoss ? "boss" : "enm"),
      templateId: tpl.id,
      name: isElite ? `精英・${tpl.name}` : tpl.name,
      ai: tpl.ai,
      x,
      y,
      vx: 0,
      vy: 0,
      kx: 0,
      ky: 0,
      hp: Math.round(tpl.hp * hpMult),
      maxHp: Math.round(tpl.hp * hpMult),
      damage: Math.round(tpl.damage * dmgMult),
      speed: tpl.speed * spdMult,
      radius: tpl.radius * radMult,
      xp: Math.round(tpl.xp * xpMult),
      color: tpl.color,
      outlineColor: isElite ? eliteCfg.auraColor : tpl.outlineColor,
      isElite,
      isBoss,
      tcId: isBoss ? tpl.tcId : isElite ? run.stage.eliteTcId : tpl.tcId,
      hitFlash: 0,
      burnTimer: 0,
      burnTickTimer: 0,
      burnDmg: 0,
      fireTimer: tpl.fireCooldown ? randomFloat(0.6, tpl.fireCooldown) : 2.0,
      chargeState: "idle",
      chargeTimer: tpl.chargeCooldown ? randomFloat(1.0, tpl.chargeCooldown) : 3.0,
      chargeDirX: 0,
      chargeDirY: 0,
      slamTimer: tpl.slamCooldown ? tpl.slamCooldown * 0.7 : 3.5,
      novaTimer: tpl.novaCooldown ? tpl.novaCooldown * 0.85 : 5.0,
      tpl,
    };
    run.enemies.push(enemy);
    return enemy;
  }

  _updateSkills(appState, dt, callbacks) {
    const run = appState.run;
    const data = appState.data;
    const player = run.player;
    const heroStats = run.heroStats;

    for (const skillState of run.skills) {
      const def = data.maps.skills.get(skillState.id);
      if (!def) continue;
      const params = getEffectiveSkillParams(def, skillState.level, heroStats, data);

      if (def.pattern === "orbit") {
        skillState.angle += params.angularSpeed * dt;
        for (let i = 0; i < params.count; i++) {
          const ang = skillState.angle + (Math.PI * 2 * i) / params.count;
          const ox = player.x + Math.cos(ang) * params.orbitRadius;
          const oy = player.y + Math.sin(ang) * params.orbitRadius;
          const hitR = params.hitRadius;

          for (let j = run.enemies.length - 1; j >= 0; j--) {
            const enemy = run.enemies[j];
            const minD = hitR + enemy.radius;
            if (distSq(ox, oy, enemy.x, enemy.y) <= minD * minD) {
              const lastHit = skillState.hitTimestamps.get(enemy.id) ?? -99;
              if (run.elapsed - lastHit >= params.hitCooldown) {
                skillState.hitTimestamps.set(enemy.id, run.elapsed);
                this._dealDamage(appState, enemy, params.damage, params.critChance, ox, oy, params.knockback, def.color, callbacks);
              }
            }
          }
        }
        // 清理過期擊中紀錄
        if (skillState.hitTimestamps.size > 80) {
          for (const [eid, ts] of skillState.hitTimestamps) {
            if (run.elapsed - ts > params.hitCooldown * 3) skillState.hitTimestamps.delete(eid);
          }
        }
      } else if (def.pattern === "burst") {
        skillState.cooldownTimer -= dt;
        if (skillState.cooldownTimer <= 0) {
          skillState.cooldownTimer = params.cooldown;
          this._triggerBurst(appState, def, params, false, callbacks);
          if (heroStats.burstEchoChance > 0 && Math.random() < heroStats.burstEchoChance) {
            run.echoQueue.push({
              delay: data.vessels.combatRules.echoDelaySeconds,
              skillId: def.id,
              level: skillState.level,
            });
          }
        }
      } else if (def.pattern === "channel") {
        if (skillState.channelActive) {
          skillState.channelTimer -= dt;
          skillState.channelTickTimer -= dt;
          const target = this._findPriorityEnemy(run, params.range * 1.15);
          if (target) {
            skillState.channelTargetAngle = Math.atan2(target.y - player.y, target.x - player.x);
          } else {
            skillState.channelTargetAngle = player.facing;
          }

          if (skillState.channelTickTimer <= 0) {
            skillState.channelTickTimer = params.tickInterval;
            const endX = player.x + Math.cos(skillState.channelTargetAngle) * params.range;
            const endY = player.y + Math.sin(skillState.channelTargetAngle) * params.range;
            for (let j = run.enemies.length - 1; j >= 0; j--) {
              const enemy = run.enemies[j];
              const hitR = params.width * 0.5 + enemy.radius;
              if (distToSegmentSq(enemy.x, enemy.y, player.x, player.y, endX, endY) <= hitR * hitR) {
                this._dealDamage(appState, enemy, params.damagePerTick, params.critChance, player.x, player.y, params.knockback, def.color, callbacks);
              }
            }
          }

          if (skillState.channelTimer <= 0) {
            skillState.channelActive = false;
            skillState.cooldownTimer = params.cooldown;
          }
        } else {
          skillState.cooldownTimer -= dt;
          if (skillState.cooldownTimer <= 0) {
            const target = this._findPriorityEnemy(run, params.range * 1.25);
            skillState.channelActive = true;
            skillState.channelTimer = params.duration;
            skillState.channelTickTimer = 0;
            skillState.channelTargetAngle = target
              ? Math.atan2(target.y - player.y, target.x - player.x)
              : player.facing;
          }
        }
      }
    }
  }

  _updateEchoQueue(appState, dt, callbacks) {
    const run = appState.run;
    const data = appState.data;
    const echoMult = data.vessels.combatRules.echoDamageMultiplier;
    for (let i = run.echoQueue.length - 1; i >= 0; i--) {
      const entry = run.echoQueue[i];
      entry.delay -= dt;
      if (entry.delay <= 0) {
        run.echoQueue.splice(i, 1);
        const def = data.maps.skills.get(entry.skillId);
        if (!def) continue;
        const params = getEffectiveSkillParams(def, entry.level, run.heroStats, data);
        params.damage *= echoMult;
        this._triggerBurst(appState, def, params, true, callbacks);
      }
    }
  }

  _triggerBurst(appState, def, params, isEcho, callbacks) {
    const run = appState.run;
    const data = appState.data;
    const player = run.player;

    run.effects.push({
      type: "burst_ring",
      x: player.x,
      y: player.y,
      radius: params.radius,
      color: def.color,
      secondaryColor: def.secondaryColor,
      petals: params.petals || 0,
      isEcho,
      life: 0.42,
      maxLife: 0.42,
    });
    spawnRingParticles(run, player.x, player.y, isEcho ? 10 : 18, def.secondaryColor || def.color, params.radius * 1.1, data);

    const rSq = params.radius * params.radius;
    for (let j = run.enemies.length - 1; j >= 0; j--) {
      const enemy = run.enemies[j];
      const maxD = params.radius + enemy.radius;
      if (distSq(player.x, player.y, enemy.x, enemy.y) <= maxD * maxD) {
        this._dealDamage(appState, enemy, params.damage, params.critChance, player.x, player.y, params.knockback, def.color, callbacks);
        if (params.burnDamagePerTick > 0 && enemy.hp > 0) {
          enemy.burnTimer = params.burnDuration;
          enemy.burnDmg = Math.max(enemy.burnDmg, params.burnDamagePerTick);
        }
      }
    }

    if (params.bolts > 0) {
      const candidates = run.enemies.filter((e) => distSq(player.x, player.y, e.x, e.y) <= rSq * 2.2);
      for (let i = 0; i < params.bolts; i++) {
        let tx = player.x + randomFloat(-params.radius, params.radius);
        let ty = player.y + randomFloat(-params.radius, params.radius);
        if (candidates.length > 0) {
          const picked = candidates[randomInt(0, candidates.length - 1)];
          tx = picked.x;
          ty = picked.y;
        }
        run.effects.push({
          type: "bolt",
          x: tx,
          y: ty,
          radius: params.boltRadius,
          color: def.color,
          secondaryColor: def.secondaryColor,
          life: 0.34,
          maxLife: 0.34,
        });
        for (let j = run.enemies.length - 1; j >= 0; j--) {
          const enemy = run.enemies[j];
          const maxD = params.boltRadius + enemy.radius;
          if (distSq(tx, ty, enemy.x, enemy.y) <= maxD * maxD) {
            this._dealDamage(appState, enemy, params.damage * 0.58, params.critChance, tx, ty, 65, def.secondaryColor || def.color, callbacks);
          }
        }
      }
    }
  }

  _findPriorityEnemy(run, maxRange) {
    let best = null;
    let bestScore = Infinity;
    const maxSq = maxRange * maxRange;
    for (const enemy of run.enemies) {
      const dSq = distSq(run.player.x, run.player.y, enemy.x, enemy.y);
      if (dSq > maxSq) continue;
      const score = enemy.isBoss ? dSq * 0.2 : enemy.isElite ? dSq * 0.5 : dSq;
      if (score < bestScore) {
        bestScore = score;
        best = enemy;
      }
    }
    return best;
  }

  _dealDamage(appState, enemy, rawDmg, critChance, srcX, srcY, knockback, color, callbacks) {
    if (!enemy || enemy.hp <= 0) return;
    const run = appState.run;
    const data = appState.data;
    const isCrit = Math.random() < critChance;
    const dmg = Math.max(1, Math.round(rawDmg * (isCrit ? run.heroStats.critDamage : 1) * randomFloat(0.92, 1.08)));

    enemy.hp -= dmg;
    enemy.hitFlash = 0.1;
    run.damageDealt += dmg;

    if (knockback > 0 && !enemy.isBoss) {
      const dx = enemy.x - srcX;
      const dy = enemy.y - srcY;
      const len = Math.hypot(dx, dy) || 1;
      enemy.kx += (dx / len) * knockback;
      enemy.ky += (dy / len) * knockback;
    }

    pushFloatingText(run, enemy.x, enemy.y - enemy.radius, isCrit ? `${dmg}!` : `${dmg}`, isCrit ? "#fde047" : color || "#f8fafc", isCrit, data);

    if (enemy.hp <= 0) {
      this._killEnemy(appState, enemy, callbacks);
    }
  }

  _killEnemy(appState, enemy, callbacks) {
    const run = appState.run;
    const data = appState.data;
    const idx = run.enemies.indexOf(enemy);
    if (idx !== -1) run.enemies.splice(idx, 1);

    run.kills += 1;
    appState.persistent.stats.totalKills = (appState.persistent.stats.totalKills || 0) + 1;
    if (enemy.isElite) run.elitesKilled += 1;

    spawnRingParticles(run, enemy.x, enemy.y, enemy.isBoss ? 28 : enemy.isElite ? 16 : 8, enemy.outlineColor, enemy.isBoss ? 190 : 100, data);

    // 掉落經驗晶體
    run.xpGems.push({
      x: enemy.x,
      y: enemy.y,
      value: enemy.xp,
      color: enemy.isBoss ? "#f59e0b" : enemy.isElite ? "#facc15" : "#38bdf8",
      radius: enemy.isBoss ? 9 : enemy.isElite ? 7 : 5,
    });

    // 依 treasure.json 生成掉落
    const drops = rollTreasureClass(enemy.tcId, { ilvl: run.stage.ilvl, magicFind: run.heroStats.magicFind }, data);
    const dropCap = data.vessels.combatRules.dropCap;
    for (const drop of drops) {
      if (run.worldDrops.length >= dropCap && drop.type !== "equipment") continue;
      const offsetAng = randomFloat(0, Math.PI * 2);
      const offsetDist = randomFloat(8, enemy.isBoss ? 48 : 22);
      run.worldDrops.push({
        id: generateUid("drp"),
        x: enemy.x + Math.cos(offsetAng) * offsetDist,
        y: enemy.y + Math.sin(offsetAng) * offsetDist,
        life: 60,
        bob: randomFloat(0, Math.PI * 2),
        ...drop,
      });
    }

    if (enemy.isBoss) {
      run.bossDefeated = true;
      run.bossIdRef = null;
      callbacks.onBossDefeated?.(enemy);
    }
  }

  _damagePlayer(appState, rawDmg) {
    const run = appState.run;
    const data = appState.data;
    const player = run.player;
    if (player.invulnTimer > 0) return;

    const rules = data.vessels.combatRules;
    const armor = run.heroStats.armor;
    const mitigation = Math.min(rules.maxArmorReduction, armor / (armor + rules.armorConstant));
    const dmg = Math.max(1, Math.round(rawDmg * (1 - mitigation)));

    player.hp -= dmg;
    player.invulnTimer = data.vessels.protagonist.invulnSeconds;
    pushFloatingText(run, player.x, player.y - 26, `-${dmg}`, "#fb7185", false, data);
    spawnRingParticles(run, player.x, player.y, 10, "#fb7185", 85, data);
  }

  _updateEnemies(appState, dt, callbacks) {
    const run = appState.run;
    const data = appState.data;
    const rules = data.vessels.combatRules;
    const player = run.player;

    for (let i = run.enemies.length - 1; i >= 0; i--) {
      const e = run.enemies[i];
      if (e.hitFlash > 0) e.hitFlash = Math.max(0, e.hitFlash - dt);

      // 燃燒持續傷害
      if (e.burnTimer > 0) {
        e.burnTimer -= dt;
        e.burnTickTimer -= dt;
        if (e.burnTickTimer <= 0) {
          e.burnTickTimer = rules.burnTickInterval;
          this._dealDamage(appState, e, e.burnDmg, 0, e.x, e.y, 0, "#fb923c", callbacks);
          if (e.hp <= 0) continue;
        }
      }

      const dx = player.x - e.x;
      const dy = player.y - e.y;
      const d = Math.hypot(dx, dy) || 1;
      const nx = dx / d;
      const ny = dy / d;

      if (e.ai === "ranged") {
        const pref = e.tpl.preferredRange || 250;
        const moveFactor = d > pref + 30 ? 1 : d < pref - 45 ? -0.6 : 0.1;
        e.vx = nx * e.speed * moveFactor;
        e.vy = ny * e.speed * moveFactor;
        e.fireTimer -= dt;
        if (e.fireTimer <= 0 && d < pref * 1.9) {
          e.fireTimer = e.tpl.fireCooldown;
          this._spawnEnemyProjectile(run, e.x, e.y, nx, ny, e.tpl.projectileSpeed, e.damage, e.tpl.projectileRadius, e.tpl.projectileColor, data);
        }
      } else if (e.ai === "charger") {
        if (e.chargeState === "idle") {
          e.vx = nx * e.speed;
          e.vy = ny * e.speed;
          e.chargeTimer -= dt;
          if (e.chargeTimer <= 0 && d < (e.tpl.chargeTriggerRange || 260)) {
            e.chargeState = "windup";
            e.chargeTimer = e.tpl.chargeWindup;
            e.chargeDirX = nx;
            e.chargeDirY = ny;
          }
        } else if (e.chargeState === "windup") {
          e.vx = 0;
          e.vy = 0;
          e.chargeTimer -= dt;
          if (e.chargeTimer <= 0) {
            e.chargeState = "charging";
            e.chargeTimer = e.tpl.chargeDuration;
          }
        } else if (e.chargeState === "charging") {
          e.vx = e.chargeDirX * e.tpl.chargeSpeed;
          e.vy = e.chargeDirY * e.tpl.chargeSpeed;
          e.chargeTimer -= dt;
          if (e.chargeTimer <= 0) {
            e.chargeState = "idle";
            e.chargeTimer = e.tpl.chargeCooldown;
          }
        }
      } else if (e.ai === "boss") {
        e.vx = nx * e.speed;
        e.vy = ny * e.speed;
        e.slamTimer -= dt;
        if (e.slamTimer <= 0) {
          e.slamTimer = e.tpl.slamCooldown;
          run.telegraphs.push({
            x: player.x,
            y: player.y,
            radius: e.tpl.slamRadius,
            timer: e.tpl.slamWindup,
            duration: e.tpl.slamWindup,
            damage: e.tpl.slamDamage * (run.stage.enemyScale || 1),
            color: e.outlineColor,
          });
        }
        e.novaTimer -= dt;
        if (e.novaTimer <= 0) {
          e.novaTimer = e.tpl.novaCooldown;
          const cnt = e.tpl.novaCount || 10;
          const baseAng = Math.atan2(ny, nx);
          for (let k = 0; k < cnt; k++) {
            const ang = baseAng + (Math.PI * 2 * k) / cnt;
            this._spawnEnemyProjectile(
              run,
              e.x,
              e.y,
              Math.cos(ang),
              Math.sin(ang),
              e.tpl.projectileSpeed,
              e.damage * 0.85,
              e.tpl.projectileRadius,
              e.tpl.projectileColor,
              data
            );
          }
        }
      } else {
        e.vx = nx * e.speed;
        e.vy = ny * e.speed;
      }

      // 擊退衰減
      e.x = clamp(e.x + (e.vx + e.kx) * dt, e.radius + 10, rules.arenaWidth - e.radius - 10);
      e.y = clamp(e.y + (e.vy + e.ky) * dt, e.radius + 10, rules.arenaHeight - e.radius - 10);
      const decay = Math.exp(-8 * dt);
      e.kx *= decay;
      e.ky *= decay;

      // 接觸傷害
      const hitDist = e.radius + data.vessels.protagonist.hitboxRadius;
      if (distSq(e.x, e.y, player.x, player.y) <= hitDist * hitDist && player.contactCooldown <= 0) {
        player.contactCooldown = rules.contactDamageInterval;
        this._damagePlayer(appState, e.damage);
      }
    }
  }

  _spawnEnemyProjectile(run, x, y, dirX, dirY, speed, damage, radius, color, data) {
    const cap = data.vessels.combatRules.enemyProjectileCap;
    if (run.enemyProjectiles.length >= cap) run.enemyProjectiles.shift();
    run.enemyProjectiles.push({
      x,
      y,
      vx: dirX * speed,
      vy: dirY * speed,
      damage,
      radius: radius || 6,
      color: color || "#fb7185",
      life: 3.6,
    });
  }

  _updateProjectiles(appState, dt) {
    const run = appState.run;
    const data = appState.data;
    const player = run.player;
    const hitR = data.vessels.protagonist.hitboxRadius;

    for (let i = run.enemyProjectiles.length - 1; i >= 0; i--) {
      const p = run.enemyProjectiles[i];
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.life -= dt;
      if (p.life <= 0) {
        run.enemyProjectiles.splice(i, 1);
        continue;
      }
      const d = p.radius + hitR;
      if (distSq(p.x, p.y, player.x, player.y) <= d * d) {
        this._damagePlayer(appState, p.damage);
        run.enemyProjectiles.splice(i, 1);
      }
    }
  }

  _updateTelegraphs(appState, dt) {
    const run = appState.run;
    const player = run.player;
    for (let i = run.telegraphs.length - 1; i >= 0; i--) {
      const tg = run.telegraphs[i];
      tg.timer -= dt;
      if (tg.timer <= 0) {
        spawnRingParticles(run, tg.x, tg.y, 18, tg.color, tg.radius * 1.4, appState.data);
        run.effects.push({
          type: "burst_ring",
          x: tg.x,
          y: tg.y,
          radius: tg.radius,
          color: tg.color,
          secondaryColor: "#fb7185",
          petals: 0,
          isEcho: false,
          life: 0.28,
          maxLife: 0.28,
        });
        const maxD = tg.radius + appState.data.vessels.protagonist.hitboxRadius;
        if (distSq(tg.x, tg.y, player.x, player.y) <= maxD * maxD) {
          this._damagePlayer(appState, tg.damage);
        }
        run.telegraphs.splice(i, 1);
      }
    }
  }

  _updateDrops(appState, dt, callbacks) {
    const run = appState.run;
    const data = appState.data;
    const rules = data.vessels.combatRules;
    const player = run.player;
    const pickupR = run.heroStats.pickupRadius;

    // 經驗晶體
    for (let i = run.xpGems.length - 1; i >= 0; i--) {
      const gem = run.xpGems[i];
      const dSq = distSq(gem.x, gem.y, player.x, player.y);
      if (dSq <= pickupR * pickupR) {
        const d = Math.sqrt(dSq) || 1;
        gem.x += ((player.x - gem.x) / d) * rules.xpGemMagnetSpeed * dt;
        gem.y += ((player.y - gem.y) / d) * rules.xpGemMagnetSpeed * dt;
      }
      if (distSq(gem.x, gem.y, player.x, player.y) <= rules.xpGemPickupDistance * rules.xpGemPickupDistance) {
        run.xp += gem.value;
        run.xpGems.splice(i, 1);
        while (run.xp >= run.xpToNext) {
          run.xp -= run.xpToNext;
          run.level += 1;
          run.pendingLevelUps += 1;
          const p = data.vessels.progression;
          run.xpToNext = Math.round(p.baseXpToLevel * Math.pow(p.xpGrowthFactor, run.level - 1) + p.xpFlatIncrement * (run.level - 1));
          pushFloatingText(run, player.x, player.y - 36, `LV.${run.level}`, "#facc15", true, data);
        }
      }
    }

    // 戰利品掉落
    const lootR = rules.lootPickupDistance;
    for (let i = run.worldDrops.length - 1; i >= 0; i--) {
      const drop = run.worldDrops[i];
      drop.life -= dt;
      drop.bob += dt * 4;
      if (drop.life <= 0) {
        run.worldDrops.splice(i, 1);
        continue;
      }
      const dSq = distSq(drop.x, drop.y, player.x, player.y);
      if (dSq <= pickupR * pickupR * 1.45) {
        const d = Math.sqrt(dSq) || 1;
        drop.x += ((player.x - drop.x) / d) * rules.xpGemMagnetSpeed * 0.72 * dt;
        drop.y += ((player.y - drop.y) / d) * rules.xpGemMagnetSpeed * 0.72 * dt;
      }
      if (dSq <= lootR * lootR) {
        callbacks.onLootPickup?.(drop);
        run.worldDrops.splice(i, 1);
      }
    }
  }

  _updateVisualEffects(run, dt) {
    for (let i = run.effects.length - 1; i >= 0; i--) {
      run.effects[i].life -= dt;
      if (run.effects[i].life <= 0) run.effects.splice(i, 1);
    }
    for (let i = run.particles.length - 1; i >= 0; i--) {
      const p = run.particles[i];
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.life -= dt;
      if (p.life <= 0) run.particles.splice(i, 1);
    }
    for (let i = run.floatingTexts.length - 1; i >= 0; i--) {
      const ft = run.floatingTexts[i];
      ft.y += ft.vy * dt;
      ft.vy *= Math.exp(-3.5 * dt);
      ft.life -= dt;
      if (ft.life <= 0) run.floatingTexts.splice(i, 1);
    }
  }

  render(appState) {
    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;
    const data = appState.data;
    const run = appState.run;

    const stage = run?.stage || data.maps.stages.get(appState.persistent.selectedStageId) || data.maps.stageOrder[0];
    const theme = stage?.theme || {
      bgColor: "#0b1322",
      gridColor: "rgba(56, 189, 248, 0.1)",
      runeColor: "rgba(186, 230, 253, 0.15)",
      vignetteColor: "rgba(2, 6, 23, 0.65)",
    };

    const arenaW = data.vessels.combatRules.arenaWidth;
    const arenaH = data.vessels.combatRules.arenaHeight;
    const camX = run ? run.player.x : arenaW / 2;
    const camY = run ? run.player.y : arenaH / 2;

    // 背景
    ctx.fillStyle = theme.bgColor;
    ctx.fillRect(0, 0, w, h);

    ctx.save();
    ctx.translate(w / 2 - camX, h / 2 - camY);

    // 場地格線與符文圓環
    this._renderArena(ctx, camX, camY, w, h, arenaW, arenaH, theme);

    if (run) {
      this._renderTelegraphs(ctx, run);
      this._renderDrops(ctx, run, data);
      this._renderOrbitGuides(ctx, run, data);
      this._renderEffectsUnder(ctx, run);
      this._renderEnemies(ctx, run);
      this._renderProtagonist(ctx, run.player.x, run.player.y, run.player.facing, run.player.invulnTimer > 0, data);
      this._renderActiveSkills(ctx, run, data);
      this._renderProjectiles(ctx, run);
      this._renderParticles(ctx, run);
      this._renderFloatingTexts(ctx, run);
    } else {
      this._renderAmbientPreview(ctx, camX, camY, data);
    }

    ctx.restore();

    // 四周暗角
    const grad = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.25, w / 2, h / 2, Math.max(w, h) * 0.72);
    grad.addColorStop(0, "rgba(0,0,0,0)");
    grad.addColorStop(1, theme.vignetteColor);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    // 觸控搖桿顯示
    if (this.joystick.active) {
      ctx.save();
      ctx.strokeStyle = "rgba(255, 255, 255, 0.35)";
      ctx.fillStyle = "rgba(15, 23, 42, 0.35)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(this.joystick.originX, this.joystick.originY, this.joystick.maxRadius, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = "rgba(250, 204, 21, 0.75)";
      ctx.beginPath();
      ctx.arc(this.joystick.originX + this.joystick.dx, this.joystick.originY + this.joystick.dy, 18, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  _renderArena(ctx, camX, camY, w, h, arenaW, arenaH, theme) {
    const step = 96;
    const minX = Math.max(0, Math.floor((camX - w / 2) / step) * step);
    const maxX = Math.min(arenaW, Math.ceil((camX + w / 2) / step) * step);
    const minY = Math.max(0, Math.floor((camY - h / 2) / step) * step);
    const maxY = Math.min(arenaH, Math.ceil((camY + h / 2) / step) * step);

    ctx.strokeStyle = theme.gridColor;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = minX; x <= maxX; x += step) {
      ctx.moveTo(x, minY);
      ctx.lineTo(x, maxY);
    }
    for (let y = minY; y <= maxY; y += step) {
      ctx.moveTo(minX, y);
      ctx.lineTo(maxX, y);
    }
    ctx.stroke();

    // 場地中央祭壇紋章
    const cx = arenaW / 2;
    const cy = arenaH / 2;
    ctx.strokeStyle = theme.runeColor;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(cx, cy, 180, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy, 290, 0, Math.PI * 2);
    ctx.stroke();

    // 場地邊界
    ctx.strokeStyle = "rgba(250, 204, 21, 0.35)";
    ctx.lineWidth = 4;
    ctx.strokeRect(12, 12, arenaW - 24, arenaH - 24);
  }

  _renderAmbientPreview(ctx, cx, cy, data) {
    const radii = data.vessels.combatRules.orbitLayerRadii;
    const t = this.ambientTime;
    ctx.save();
    for (const [layer, r] of Object.entries(radii)) {
      ctx.strokeStyle = layer === "inner" ? "rgba(16,185,129,0.28)" : layer === "mid" ? "rgba(56,189,248,0.25)" : "rgba(245,158,11,0.22)";
      ctx.setLineDash([6, 8]);
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.restore();

    // 預覽三層環繞神力
    const innerDef = data.maps.skills.get("eastern_bagua_inner");
    const midDef = data.maps.skills.get("norse_mjolnir_orbit");
    const outerDef = data.maps.skills.get("eastern_feijian_outer");
    if (innerDef) {
      for (let i = 0; i < 3; i++) {
        const a = -t * 1.45 + (Math.PI * 2 * i) / 3;
        this._drawOrbitGlyph(ctx, innerDef, cx + Math.cos(a) * radii.inner, cy + Math.sin(a) * radii.inner, a, 16);
      }
    }
    if (midDef) {
      for (let i = 0; i < 2; i++) {
        const a = t * 1.05 + (Math.PI * 2 * i) / 2;
        this._drawOrbitGlyph(ctx, midDef, cx + Math.cos(a) * radii.mid, cy + Math.sin(a) * radii.mid, a, 18);
      }
    }
    if (outerDef) {
      for (let i = 0; i < 4; i++) {
        const a = t * 0.72 + (Math.PI * 2 * i) / 4;
        this._drawOrbitGlyph(ctx, outerDef, cx + Math.cos(a) * radii.outer, cy + Math.sin(a) * radii.outer, a, 20);
      }
    }
    this._renderProtagonist(ctx, cx, cy, t * 0.3, false, data);
  }

  _renderOrbitGuides(ctx, run, data) {
    const layersPresent = new Set();
    for (const s of run.skills) {
      const def = data.maps.skills.get(s.id);
      if (def?.pattern === "orbit" && def.orbitLayer) layersPresent.add(def.orbitLayer);
    }
    const radii = data.vessels.combatRules.orbitLayerRadii;
    const areaMult = 1 + run.heroStats.areaPct;
    ctx.save();
    ctx.setLineDash([5, 7]);
    ctx.lineWidth = 1;
    for (const layer of layersPresent) {
      const r = (radii[layer] || radii.mid) * areaMult;
      ctx.strokeStyle =
        layer === "inner"
          ? "rgba(16, 185, 129, 0.22)"
          : layer === "mid"
          ? "rgba(56, 189, 248, 0.2)"
          : "rgba(245, 158, 11, 0.18)";
      ctx.beginPath();
      ctx.arc(run.player.x, run.player.y, r, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  _renderProtagonist(ctx, x, y, facing, invuln, data) {
    const vis = data.vessels.protagonist.visual;
    ctx.save();
    ctx.translate(x, y);
    if (invuln && Math.floor(this.ambientTime * 20) % 2 === 0) {
      ctx.globalAlpha = 0.55;
    }

    // 地面光環
    ctx.fillStyle = "rgba(234, 179, 8, 0.14)";
    ctx.beginPath();
    ctx.arc(0, 4, vis.haloRadius, 0, Math.PI * 2);
    ctx.fill();

    // 導體神環
    ctx.strokeStyle = vis.accentColor;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(0, 0, vis.haloRadius - 5, 0, Math.PI * 2);
    ctx.stroke();

    // 披風剪影
    ctx.rotate(facing);
    ctx.fillStyle = vis.cloakColor;
    ctx.beginPath();
    ctx.moveTo(14, 0);
    ctx.lineTo(-14, -13);
    ctx.lineTo(-9, 0);
    ctx.lineTo(-14, 13);
    ctx.closePath();
    ctx.fill();

    // 人類導體軀幹與光核
    ctx.fillStyle = vis.bodyColor;
    ctx.beginPath();
    ctx.arc(0, 0, vis.coreRadius + 2, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = vis.accentColor;
    ctx.beginPath();
    ctx.arc(3, 0, 4.2, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
  }

  _renderActiveSkills(ctx, run, data) {
    const player = run.player;
    for (const s of run.skills) {
      const def = data.maps.skills.get(s.id);
      if (!def) continue;
      const params = getEffectiveSkillParams(def, s.level, run.heroStats, data);

      if (def.pattern === "orbit") {
        for (let i = 0; i < params.count; i++) {
          const ang = s.angle + (Math.PI * 2 * i) / params.count;
          const ox = player.x + Math.cos(ang) * params.orbitRadius;
          const oy = player.y + Math.sin(ang) * params.orbitRadius;
          this._drawOrbitGlyph(ctx, def, ox, oy, ang, params.hitRadius);
        }
      } else if (def.pattern === "channel" && s.channelActive) {
        const endX = player.x + Math.cos(s.channelTargetAngle) * params.range;
        const endY = player.y + Math.sin(s.channelTargetAngle) * params.range;
        ctx.save();
        ctx.lineCap = "round";
        ctx.strokeStyle = def.color;
        ctx.globalAlpha = 0.35;
        ctx.lineWidth = params.width * 1.4;
        ctx.beginPath();
        ctx.moveTo(player.x, player.y);
        ctx.lineTo(endX, endY);
        ctx.stroke();

        ctx.globalAlpha = 0.92;
        ctx.strokeStyle = def.secondaryColor || "#ffffff";
        ctx.lineWidth = Math.max(4, params.width * 0.42);
        ctx.beginPath();
        ctx.moveTo(player.x, player.y);
        ctx.lineTo(endX, endY);
        ctx.stroke();

        // 神槍尖端
        ctx.fillStyle = def.secondaryColor || "#ffffff";
        ctx.beginPath();
        ctx.arc(endX, endY, params.width * 0.55, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }
  }

  _drawOrbitGlyph(ctx, def, x, y, ang, radius) {
    ctx.save();
    ctx.translate(x, y);
    ctx.shadowColor = def.color;
    ctx.shadowBlur = 12;

    if (def.orbitLayer === "inner") {
      // 八卦玄玉鏡
      ctx.rotate(ang * 2);
      ctx.fillStyle = def.color;
      ctx.strokeStyle = def.secondaryColor || "#fef08a";
      ctx.lineWidth = 2;
      ctx.beginPath();
      for (let i = 0; i < 8; i++) {
        const a = (Math.PI * 2 * i) / 8;
        const px = Math.cos(a) * radius * 0.72;
        const py = Math.sin(a) * radius * 0.72;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "#0f172a";
      ctx.beginPath();
      ctx.arc(0, 0, radius * 0.25, 0, Math.PI * 2);
      ctx.fill();
    } else if (def.orbitLayer === "outer") {
      // 萬劍歸宗飛劍
      ctx.rotate(ang + Math.PI / 2);
      ctx.fillStyle = def.color;
      ctx.strokeStyle = def.secondaryColor || "#fef3c7";
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(radius * 0.95, 0);
      ctx.lineTo(-radius * 0.6, -radius * 0.28);
      ctx.lineTo(-radius * 0.35, 0);
      ctx.lineTo(-radius * 0.6, radius * 0.28);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    } else {
      // 妙爾尼爾雷神之鎚
      ctx.rotate(ang * 2.5);
      ctx.fillStyle = def.color;
      ctx.strokeStyle = def.secondaryColor || "#e0f2fe";
      ctx.lineWidth = 2;
      ctx.fillRect(-radius * 0.55, -radius * 0.42, radius * 1.1, radius * 0.62);
      ctx.strokeRect(-radius * 0.55, -radius * 0.42, radius * 1.1, radius * 0.62);
      ctx.fillStyle = "#e2e8f0";
      ctx.fillRect(-radius * 0.14, radius * 0.2, radius * 0.28, radius * 0.58);
    }
    ctx.restore();
  }

  _renderEffectsUnder(ctx, run) {
    for (const ef of run.effects) {
      const t = 1 - ef.life / ef.maxLife;
      ctx.save();
      if (ef.type === "burst_ring") {
        const curR = ef.radius * (0.28 + 0.72 * t);
        ctx.globalAlpha = (1 - t) * (ef.isEcho ? 0.55 : 0.85);
        ctx.strokeStyle = ef.color;
        ctx.lineWidth = ef.isEcho ? 4 : 7;
        ctx.beginPath();
        ctx.arc(ef.x, ef.y, curR, 0, Math.PI * 2);
        ctx.stroke();

        if (ef.petals > 0) {
          ctx.fillStyle = ef.secondaryColor || ef.color;
          for (let i = 0; i < ef.petals; i++) {
            const a = (Math.PI * 2 * i) / ef.petals + t * 1.1;
            const px = ef.x + Math.cos(a) * curR * 0.85;
            const py = ef.y + Math.sin(a) * curR * 0.85;
            ctx.beginPath();
            ctx.ellipse(px, py, 14, 7, a, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      } else if (ef.type === "bolt") {
        ctx.globalAlpha = 1 - t;
        ctx.strokeStyle = ef.secondaryColor || "#ffffff";
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.moveTo(ef.x + randomFloat(-12, 12), ef.y - 190);
        ctx.lineTo(ef.x + randomFloat(-18, 18), ef.y - 105);
        ctx.lineTo(ef.x + randomFloat(-12, 12), ef.y - 45);
        ctx.lineTo(ef.x, ef.y);
        ctx.stroke();
        ctx.strokeStyle = ef.color;
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.arc(ef.x, ef.y, ef.radius * (0.4 + 0.6 * t), 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  _renderTelegraphs(ctx, run) {
    for (const tg of run.telegraphs) {
      const p = 1 - tg.timer / tg.duration;
      ctx.save();
      ctx.fillStyle = "rgba(244, 63, 94, 0.14)";
      ctx.strokeStyle = "rgba(244, 63, 94, 0.8)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(tg.x, tg.y, tg.radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = "rgba(244, 63, 94, 0.25)";
      ctx.beginPath();
      ctx.arc(tg.x, tg.y, tg.radius * p, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  _renderEnemies(ctx, run) {
    for (const e of run.enemies) {
      ctx.save();
      ctx.translate(e.x, e.y);

      if (e.chargeState === "windup") {
        ctx.strokeStyle = "rgba(244, 63, 94, 0.7)";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(e.chargeDirX * 140, e.chargeDirY * 140);
        ctx.stroke();
      }

      if (e.isElite || e.isBoss) {
        ctx.strokeStyle = e.outlineColor;
        ctx.lineWidth = e.isBoss ? 4 : 2.5;
        ctx.globalAlpha = 0.65;
        ctx.beginPath();
        ctx.arc(0, 0, e.radius + 6, 0, Math.PI * 2);
        ctx.stroke();
        ctx.globalAlpha = 1;
      }

      ctx.fillStyle = e.hitFlash > 0 ? "#ffffff" : e.color;
      ctx.strokeStyle = e.outlineColor;
      ctx.lineWidth = e.isBoss ? 3 : 2;
      ctx.beginPath();
      if (e.isBoss) {
        for (let i = 0; i < 6; i++) {
          const a = (Math.PI * 2 * i) / 6 - Math.PI / 6;
          const px = Math.cos(a) * e.radius;
          const py = Math.sin(a) * e.radius;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
      } else {
        ctx.arc(0, 0, e.radius, 0, Math.PI * 2);
      }
      ctx.fill();
      ctx.stroke();

      if (e.burnTimer > 0) {
        ctx.strokeStyle = "#fb923c";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(0, 0, e.radius + 2, 0, Math.PI * 2);
        ctx.stroke();
      }

      if (e.hp < e.maxHp && !e.isBoss) {
        const bw = e.radius * 2;
        const pct = Math.max(0, e.hp / e.maxHp);
        ctx.fillStyle = "rgba(2, 6, 23, 0.78)";
        ctx.fillRect(-bw / 2, -e.radius - 10, bw, 4);
        ctx.fillStyle = e.isElite ? "#facc15" : "#f43f5e";
        ctx.fillRect(-bw / 2, -e.radius - 10, bw * pct, 4);
      }

      ctx.restore();
    }
  }

  _renderDrops(ctx, run, data) {
    // 經驗晶體
    for (const gem of run.xpGems) {
      ctx.fillStyle = gem.color;
      ctx.beginPath();
      ctx.moveTo(gem.x, gem.y - gem.radius);
      ctx.lineTo(gem.x + gem.radius * 0.78, gem.y);
      ctx.lineTo(gem.x, gem.y + gem.radius);
      ctx.lineTo(gem.x - gem.radius * 0.78, gem.y);
      ctx.closePath();
      ctx.fill();
    }

    // 暗黑風格戰利品光柱
    for (const d of run.worldDrops) {
      const bobY = Math.sin(d.bob) * 3;
      let color = "#cbd5e1";
      let pillarHeight = 0;
      if (d.type === "gold") color = "#fbbf24";
      else if (d.type === "potion") color = "#4ade80";
      else if (d.type === "currency") {
        color = data.maps.currencies.get(d.currencyId)?.color || "#38bdf8";
        pillarHeight = 26;
      } else if (d.type === "equipment") {
        color = data.treasure.rarities[d.item.rarity]?.color || "#cbd5e1";
        pillarHeight = d.item.rarity === "mythic" ? 96 : d.item.rarity === "rare" ? 64 : d.item.rarity === "magic" ? 38 : 18;
      }

      if (pillarHeight > 0) {
        const g = ctx.createLinearGradient(d.x, d.y, d.x, d.y - pillarHeight);
        g.addColorStop(0, color);
        g.addColorStop(1, "rgba(0,0,0,0)");
        ctx.save();
        ctx.globalAlpha = d.type === "equipment" && d.item.rarity === "mythic" ? 0.8 : 0.48;
        ctx.fillStyle = g;
        ctx.fillRect(d.x - 3, d.y - pillarHeight, 6, pillarHeight);
        ctx.restore();
      }

      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(d.x, d.y + bobY, d.type === "equipment" ? 6.5 : 4.8, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  _renderProjectiles(ctx, run) {
    for (const p of run.enemyProjectiles) {
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }
  }

  _renderParticles(ctx, run) {
    for (const p of run.particles) {
      ctx.save();
      ctx.globalAlpha = Math.max(0, p.life / p.maxLife);
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  _renderFloatingTexts(ctx, run) {
    ctx.save();
    ctx.textAlign = "center";
    for (const ft of run.floatingTexts) {
      ctx.globalAlpha = Math.max(0, ft.life / ft.maxLife);
      ctx.font = ft.isCrit ? "bold 16px system-ui, sans-serif" : "bold 13px system-ui, sans-serif";
      ctx.fillStyle = "#020617";
      ctx.fillText(ft.text, ft.x + 1, ft.y + 1);
      ctx.fillStyle = ft.color;
      ctx.fillText(ft.text, ft.x, ft.y);
    }
    ctx.restore();
  }
}

export { applyLevelUpChoice };
