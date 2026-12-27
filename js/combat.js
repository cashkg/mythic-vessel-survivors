/**
 * Canvas 戰鬥與繪圖引擎（v1.0）：
 * - AI/精靈貼圖渲染（主角、怪物、首領、寶藏哥布林、神龕祭壇、環繞神兵）、無縫石磚地板與環境雪/餘燼。
 * - 打擊感：螢幕微震、地面焦痕/霜紋貼花、武器殘影軌跡、Web Audio 音效聯動。
 * - 精英詞綴（疾速、奧術護盾、寒冰環、嗜血、召雷）與場地事件（4 種神龕增益、逃跑寶藏哥布林）。
 * - 響應式鏡頭縮放（手機拉遠視野）與畫面外方向指示標（首領 / 哥布林 / 神龕 / 神話掉落）。
 */

import { generateUid, randomFloat, randomInt, rollTreasureClass, weightedPick } from "./loot.js";
import { applyLevelUpChoice, buildLevelUpChoices, computeHeroStats, getActiveCharacter, getEffectiveSkillParams, grantCharacterXp } from "./state.js";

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
  return distSq(px, py, ax + t * abx, ay + t * aby);
}

export function tryDrinkPotion(appState, audio = null) {
  const run = appState.run;
  if (!run) return false;
  const pCfg = appState.data.vessels.potion;
  if (run.potion.charges <= 0 || run.potion.cooldownTimer > 0) return false;
  if (run.player.hp >= run.heroStats.maxHp) return false;

  const heal = Math.round(run.heroStats.maxHp * pCfg.healPct + pCfg.flatHeal);
  run.player.hp = Math.min(run.heroStats.maxHp, run.player.hp + heal);
  if (run.merc?.alive && run.merc.hp < run.merc.maxHp) {
    const splashPct = appState.data.mercenaries?.potionSplashHealPct ?? 0.45;
    const mHeal = Math.round(run.merc.maxHp * splashPct);
    run.merc.hp = Math.min(run.merc.maxHp, run.merc.hp + mHeal);
    pushFloatingText(run, run.merc.x, run.merc.y - 26, `+${mHeal}`, "#7dd3fc", false, appState.data);
  }
  run.potion.charges -= 1;
  run.potion.cooldownTimer = pCfg.cooldownSeconds;
  pushFloatingText(run, run.player.x, run.player.y - 28, `+${heal}`, "#4ade80", false, appState.data);
  spawnRingParticles(run, run.player.x, run.player.y, 14, "#4ade80", 98, appState.data);
  audio?.playPotion();
  return true;
}

function pushFloatingText(run, x, y, text, color, isCrit, data) {
  const cap = data.vessels.combatRules.floatingTextCap;
  if (run.floatingTexts.length >= cap) run.floatingTexts.shift();
  run.floatingTexts.push({
    x: x + randomFloat(-10, 10),
    y: y + randomFloat(-6, 6),
    vy: isCrit ? -74 : -50,
    text,
    color,
    isCrit,
    life: isCrit ? 0.88 : 0.64,
    maxLife: isCrit ? 0.88 : 0.64,
  });
}

function spawnRingParticles(run, x, y, count, color, speed, data) {
  const cap = data.vessels.combatRules.particleCap;
  for (let i = 0; i < count; i++) {
    if (run.particles.length >= cap) run.particles.shift();
    const ang = (Math.PI * 2 * i) / count + randomFloat(-0.22, 0.22);
    const spd = speed * randomFloat(0.42, 1.18);
    run.particles.push({
      x,
      y,
      vx: Math.cos(ang) * spd,
      vy: Math.sin(ang) * spd,
      size: randomFloat(2.2, 5.2),
      color,
      life: randomFloat(0.24, 0.52),
      maxLife: 0.52,
    });
  }
}

function pushDecal(run, x, y, radius, color, kind, data) {
  const cap = data.vessels.combatRules.decalCap || 40;
  if (run.decals.length >= cap) run.decals.shift();
  run.decals.push({ x, y, radius, color, kind, life: 6.5, maxLife: 6.5 });
}

export class CombatEngine {
  constructor(canvas, data, assets = null, audio = null) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.data = data;
    this.assets = assets;
    this.audio = audio;
    this.width = 960;
    this.height = 540;
    this.dpr = 1;
    this.zoom = 1;
    this.ambientTime = 0;
    this.ambientMotes = [];
    this._initAmbientMotes();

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

  _initAmbientMotes() {
    const count = this.data.vessels.combatRules.ambientParticleCount || 36;
    this.ambientMotes = [];
    for (let i = 0; i < count; i++) {
      this.ambientMotes.push({
        x: Math.random(),
        y: Math.random(),
        size: randomFloat(1.4, 3.6),
        speed: randomFloat(0.03, 0.095),
        drift: randomFloat(-0.025, 0.025),
        alpha: randomFloat(0.22, 0.65),
        phase: randomFloat(0, Math.PI * 2),
      });
    }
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

    const cam = this.data.vessels.camera || { mobileWidthBreakpoint: 640, mobileMinZoom: 0.74, desktopZoom: 1.0 };
    if (this.width < cam.mobileWidthBreakpoint) {
      const t = clamp((this.width - 320) / Math.max(1, cam.mobileWidthBreakpoint - 320), 0, 1);
      this.zoom = cam.mobileMinZoom + (cam.desktopZoom - cam.mobileMinZoom) * t * 0.55;
    } else {
      this.zoom = cam.desktopZoom;
    }
  }

  _handleKeyDown(ev) {
    this.audio?.unlock();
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
    this.audio?.unlock();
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

  addShake(run, amount) {
    if (!run) return;
    const maxShake = this.data.vessels.camera?.maxShake ?? 14;
    run.shakeMag = Math.min(maxShake, Math.max(run.shakeMag || 0, amount));
  }

  update(appState, rawDt, botMove, callbacks = {}) {
    const rules = appState.data.vessels.combatRules;
    const dt = Math.min(rules.maxFrameDt, Math.max(0, rawDt));
    this.ambientTime += dt;

    // Update ambient snow / ember motes even on title screen
    const stageRef = appState.run?.stage || appState.data.maps.stages.get(getActiveCharacter(appState.persistent)?.selectedStageId) || appState.data.maps.stageOrder[0];
    const isEmber = stageRef?.theme?.ambientType === "ember";
    for (const m of this.ambientMotes) {
      m.y += (isEmber ? -m.speed * 1.1 : m.speed) * dt;
      m.x += (m.drift + Math.sin(this.ambientTime * 1.3 + m.phase) * 0.012) * dt;
      if (m.y > 1.04) m.y = -0.04;
      if (m.y < -0.04) m.y = 1.04;
      if (m.x > 1.04) m.x = -0.04;
      if (m.x < -0.04) m.x = 1.04;
    }

    if (appState.state !== "PLAYING" || !appState.run) {
      return;
    }

    const run = appState.run;
    const player = run.player;
    run.elapsed += dt;

    // 螢幕震動衰減
    if (run.shakeMag > 0) {
      const decay = appState.data.vessels.camera?.shakeDecay ?? 28;
      run.shakeMag = Math.max(0, run.shakeMag - decay * dt);
    }

    // 神龕增益計時 & 寒冰減速計時
    let buffsChanged = false;
    for (let i = run.shrineBuffs.length - 1; i >= 0; i--) {
      run.shrineBuffs[i].remaining -= dt;
      if (run.shrineBuffs[i].remaining <= 0) {
        run.shrineBuffs.splice(i, 1);
        buffsChanged = true;
      }
    }
    if (player.slowTimer > 0) {
      player.slowTimer = Math.max(0, player.slowTimer - dt);
      if (player.slowTimer === 0) {
        player.slowPct = 0;
        buffsChanged = true;
      }
    }
    if (player.curseTimer > 0) {
      player.curseTimer = Math.max(0, player.curseTimer - dt);
      if (player.curseTimer === 0) {
        buffsChanged = true;
      }
    }
    if (buffsChanged) {
      run.heroStats = computeHeroStats(appState.persistent, run, appState.data);
    }

    // 恐懼領域「雷劫」詞綴定時轟擊
    const tempestAffix = run.fearAffixes?.find((a) => a.id === "fear_tempest");
    if (tempestAffix) {
      run.fearTempestTimer = (run.fearTempestTimer ?? tempestAffix.tempestInterval ?? 5.0) - dt;
      if (run.fearTempestTimer <= 0) {
        run.fearTempestTimer = tempestAffix.tempestInterval ?? 5.0;
        const offsetAng = randomFloat(0, Math.PI * 2);
        const offsetDist = randomFloat(0, 62);
        run.telegraphs.push({
          x: clamp(player.x + Math.cos(offsetAng) * offsetDist, 48, rules.arenaWidth - 48),
          y: clamp(player.y + Math.sin(offsetAng) * offsetDist, 48, rules.arenaHeight - 48),
          radius: 78,
          timer: 0.95,
          duration: 0.95,
          damage: 55 * (run.stage.dmgScale || 1),
          color: tempestAffix.color || "#facc15",
        });
      }
    }

    const heroStats = run.heroStats;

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
    const spd = Math.hypot(move.x, move.y);
    if (spd > 0.1) {
      player.facing = Math.atan2(move.y, move.x);
      player.walkPhase += dt * 11;
    }

    // 生怪、首領與世界事件（神龕 / 寶藏哥布林）
    this._updateSpawner(run, dt, appState.data, callbacks);
    this._updateWorldEvents(appState, dt, callbacks);

    // 技能（orbit / burst / channel）
    this._updateSkills(appState, dt, callbacks);
    this._updateEchoQueue(appState, dt, callbacks);

    // 機械傭兵 AI 與投射物
    this._updateMercenary(appState, dt, callbacks);
    this._updateMercProjectiles(appState, dt, callbacks);

    // 敵人 AI、精英詞綴、哥布林、投射物與地面預警
    this._updateEnemies(appState, dt, callbacks);
    this._updateGoblins(appState, dt, callbacks);
    this._updateProjectiles(appState, dt, callbacks);
    this._updateTelegraphs(appState, dt, callbacks);

    // 經驗晶體與掉落光柱
    this._updateDrops(appState, dt, callbacks);

    // 特效、貼花與浮動文字
    this._updateVisualEffects(run, dt);

    // 檢查升級
    if (run.pendingLevelUps > 0 && appState.state === "PLAYING") {
      run.pendingLevelUps -= 1;
      run.levelUpChoices = buildLevelUpChoices(run, appState.data, Math.random, appState.persistent);
      this.audio?.playLevelUp();
      callbacks.onLevelUp?.();
      return;
    }

    // 檢查死亡
    if (player.hp <= 0 && appState.state === "PLAYING") {
      player.hp = 0;
      this.audio?.playGameOver();
      callbacks.onGameOver?.();
      return;
    }

    // 檢查通關（擊敗首領）
    if (run.bossDefeated && appState.state === "PLAYING") {
      this.audio?.playStageClear();
      callbacks.onStageClear?.();
    }
  }

  _updateWorldEvents(appState, dt, callbacks) {
    const run = appState.run;
    const data = appState.data;
    const eventsCfg = data.realms.worldEvents;
    if (!eventsCfg) return;
    const rules = data.vessels.combatRules;
    const player = run.player;

    // 1. 神龕祭壇
    const shCfg = eventsCfg.shrines;
    if (shCfg && shCfg.types?.length > 0) {
      run.shrineTimer -= dt;
      const activeShrines = run.shrines.filter((s) => !s.used);
      if (run.shrineTimer <= 0 && activeShrines.length < (shCfg.maxActive || 2)) {
        run.shrineTimer = shCfg.spawnInterval || 22;
        const tpl = shCfg.types[randomInt(0, shCfg.types.length - 1)];
        const ang = randomFloat(0, Math.PI * 2);
        const dist = randomFloat(240, 460);
        const x = clamp(player.x + Math.cos(ang) * dist, 110, rules.arenaWidth - 110);
        const y = clamp(player.y + Math.sin(ang) * dist, 110, rules.arenaHeight - 110);
        run.shrines.push({
          id: generateUid("sh"),
          typeId: tpl.id,
          label: tpl.label,
          shortLabel: tpl.shortLabel,
          color: tpl.color,
          duration: tpl.duration,
          instantHealPct: tpl.instantHealPct || 0,
          bonuses: tpl.bonuses || {},
          x,
          y,
          used: false,
          fade: 1,
        });
        callbacks.onEventNotice?.(`場地出現「${tpl.label}」！`, "info");
      }

      for (let i = run.shrines.length - 1; i >= 0; i--) {
        const sh = run.shrines[i];
        if (sh.used) {
          sh.fade -= dt * 1.4;
          if (sh.fade <= 0) run.shrines.splice(i, 1);
          continue;
        }
        const actR = shCfg.activateRadius || 48;
        if (distSq(player.x, player.y, sh.x, sh.y) <= actR * actR) {
          sh.used = true;
          run.shrinesUsed += 1;
          this.audio?.playShrine();
          this.addShake(run, 6);
          spawnRingParticles(run, sh.x, sh.y, 20, sh.color, 130, data);
          if (sh.instantHealPct > 0) {
            const heal = Math.round(run.heroStats.maxHp * sh.instantHealPct);
            player.hp = Math.min(run.heroStats.maxHp, player.hp + heal);
            pushFloatingText(run, player.x, player.y - 34, `+${heal}`, "#4ade80", true, data);
          }
          const existing = run.shrineBuffs.find((b) => b.typeId === sh.typeId);
          if (existing) existing.remaining = sh.duration;
          else run.shrineBuffs.push({ typeId: sh.typeId, shortLabel: sh.shortLabel, color: sh.color, remaining: sh.duration, duration: sh.duration, bonuses: sh.bonuses });
          run.heroStats = computeHeroStats(appState.persistent, run, data);
          callbacks.onEventNotice?.(`啟動${sh.label}（${sh.duration}s）！`, "mythic");
        }
      }
    }

    // 2. 寶藏哥布林
    const gbCfg = eventsCfg.treasureGoblin;
    if (gbCfg) {
      run.goblinTimer -= dt;
      if (run.goblinTimer <= 0 && run.goblins.length < (gbCfg.maxActive || 1)) {
        run.goblinTimer = gbCfg.spawnInterval || 34;
        const ang = randomFloat(0, Math.PI * 2);
        const dist = 330;
        const x = clamp(player.x + Math.cos(ang) * dist, 100, rules.arenaWidth - 100);
        const y = clamp(player.y + Math.sin(ang) * dist, 100, rules.arenaHeight - 100);
        const scale = run.stage.enemyScale || 1;
        run.goblins.push({
          id: generateUid("gob"),
          name: "寶藏哥布林",
          x,
          y,
          vx: 0,
          vy: 0,
          kx: 0,
          ky: 0,
          hp: Math.round(gbCfg.hpBase * scale),
          maxHp: Math.round(gbCfg.hpBase * scale),
          speed: gbCfg.speed,
          radius: gbCfg.radius,
          escapeTimer: gbCfg.escapeSeconds,
          maxEscape: gbCfg.escapeSeconds,
          trailTimer: gbCfg.trailGoldInterval,
          hitFlash: 0,
          sprite: gbCfg.sprite,
          tcId: gbCfg.tcId,
          isGoblin: true,
        });
        this.audio?.playGoblin();
        callbacks.onEventNotice?.("寶藏哥布林現身！趁牠逃走前擊殺！", "warn");
      }
    }
  }

  _dissolveEscorts(run, data) {
    for (let i = run.enemies.length - 1; i >= 0; i--) {
      const e = run.enemies[i];
      if (e.isEscort && !e.isBoss) {
        spawnRingParticles(run, e.x, e.y, 10, e.outlineColor || "#fbbf24", 75, data);
        run.enemies.splice(i, 1);
      }
    }
  }

  _updateSpawner(run, dt, data, callbacks) {
    const stage = run.stage;
    const wave = run.wave;
    if (!wave) return;
    const waveCfg = data.realms.waveConfig || {};
    const stageWaves = Array.isArray(stage.waves) && stage.waves.length > 0
      ? stage.waves
      : [{ mobCount: 24, miniBossId: null }];

    if (wave.phase === "CLEARED") return;

    if (wave.phase === "WAVE_COMBAT") {
      const waveDef = stageWaves[wave.currentWave - 1] || stageWaves[0];
      if (wave.waveSpawned < wave.waveMobQuota) {
        if (run.enemies.length >= stage.maxActiveEnemies) return;
        run.spawnTimer -= dt;
        if (run.spawnTimer <= 0) {
          const baseStart = stage.spawnIntervalStart || 0.58;
          const baseEnd = stage.spawnIntervalEnd || 0.4;
          const waveFrac = wave.totalWaves > 1 ? (wave.currentWave - 1) / (wave.totalWaves - 1) : 0;
          const interval = baseStart + (baseEnd - baseStart) * waveFrac;
          run.spawnTimer = Math.max(0.28, interval);
          const batchSize = run.mode === "fear" || wave.currentWave >= 3 ? 3 : 2;
          const room = Math.min(batchSize, wave.waveMobQuota - wave.waveSpawned, stage.maxActiveEnemies - run.enemies.length);
          for (let i = 0; i < room; i++) {
            const picked = weightedPick(stage.enemyPool, (e) => e.weight);
            if (!picked) continue;
            const isElite = Math.random() < stage.eliteChance;
            const spawned = this._spawnEnemy(picked.id, run, data, isElite, false, null, { isWaveMob: true, isEscort: false });
            if (spawned) wave.waveSpawned += 1;
          }
        }
      } else if (run.enemies.length === 0) {
        // 該波全部小怪消滅，刷新波次小首領
        if (waveDef?.miniBossId && data.maps.enemies.has(waveDef.miniBossId)) {
          const mb = this._spawnEnemy(waveDef.miniBossId, run, data, false, true, null, { bossTier: "miniboss" });
          if (mb) {
            wave.phase = "MINIBOSS";
            wave.activeBossId = mb.id;
            wave.activeBossTier = "miniboss";
            wave.escortTimer = waveCfg.miniBossEscortInterval ?? 10.0;
            run.bossIdRef = mb.id;
            this.audio?.playBossSpawn();
            this.addShake(run, 8);
            callbacks.onMiniBossSpawn?.(mb, wave.currentWave, wave.totalWaves);
          } else {
            wave.phase = "WAVE_BREATHER";
            wave.breatherTimer = 1.0;
          }
        } else {
          wave.phase = "WAVE_BREATHER";
          wave.breatherTimer = 1.0;
        }
      }
      return;
    }

    if (wave.phase === "MINIBOSS") {
      const activeBoss = run.enemies.find((e) => e.id === wave.activeBossId);
      if (!activeBoss) {
        // 防呆：若小王已離場則安全推進至喘息階段
        this._dissolveEscorts(run, data);
        wave.activeBossId = null;
        wave.activeBossTier = null;
        run.bossIdRef = null;
        wave.phase = "WAVE_BREATHER";
        wave.breatherTimer = waveCfg.breatherSeconds ?? 1.5;
        return;
      }
      wave.escortTimer -= dt;
      if (wave.escortTimer <= 0) {
        const interval = waveCfg.miniBossEscortInterval ?? 10.0;
        wave.escortTimer = interval;
        const maxEscorts = waveCfg.miniBossMaxEscorts ?? 8;
        const escortCount = waveCfg.miniBossEscortCount ?? 3;
        const activeEscorts = run.enemies.filter((e) => e.isEscort && !e.isBoss).length;
        const toSpawn = Math.min(escortCount, maxEscorts - activeEscorts, stage.maxActiveEnemies - run.enemies.length);
        for (let i = 0; i < toSpawn; i++) {
          const picked = weightedPick(stage.enemyPool, (e) => e.weight);
          if (!picked) continue;
          const ang = randomFloat(0, Math.PI * 2);
          const dist = randomFloat(65, 130);
          this._spawnEnemy(picked.id, run, data, false, false, { x: activeBoss.x + Math.cos(ang) * dist, y: activeBoss.y + Math.sin(ang) * dist }, { isWaveMob: false, isEscort: true });
        }
        if (toSpawn > 0) {
          pushFloatingText(run, activeBoss.x, activeBoss.y - activeBoss.radius - 18, "護衛增援！", "#fbbf24", true, data);
        }
      }
      return;
    }

    if (wave.phase === "WAVE_BREATHER") {
      wave.breatherTimer -= dt;
      if (wave.breatherTimer <= 0) {
        if (wave.currentWave < wave.totalWaves) {
          wave.currentWave += 1;
          const nextWave = stageWaves[wave.currentWave - 1] || stageWaves[stageWaves.length - 1];
          wave.waveMobQuota = nextWave.mobCount || 24;
          wave.waveSpawned = 0;
          wave.waveDefeated = 0;
          wave.phase = "WAVE_COMBAT";
          run.spawnTimer = 0.25;
          callbacks.onWaveStart?.(wave.currentWave, wave.totalWaves);
        } else {
          const bossTier = stage.finalBossTier || "final";
          const boss = this._spawnEnemy(stage.bossId, run, data, false, true, null, { bossTier });
          if (boss) {
            run.bossSpawned = true;
            run.bossIdRef = boss.id;
            wave.phase = "FINAL_BOSS";
            wave.activeBossId = boss.id;
            wave.activeBossTier = bossTier;
            wave.escortTimer = waveCfg.finalBossEscortInterval ?? 12.0;
            this.audio?.playBossSpawn();
            this.addShake(run, 11);
            callbacks.onBossSpawn?.(boss);
          } else {
            run.bossDefeated = true;
            wave.phase = "CLEARED";
          }
        }
      }
      return;
    }

    if (wave.phase === "FINAL_BOSS") {
      const activeBoss = run.enemies.find((e) => e.id === wave.activeBossId);
      if (!activeBoss && !run.bossDefeated) {
        this._dissolveEscorts(run, data);
        run.bossDefeated = true;
        run.bossIdRef = null;
        wave.activeBossId = null;
        wave.phase = "CLEARED";
        return;
      }
      if (!activeBoss) return;
      wave.escortTimer -= dt;
      if (wave.escortTimer <= 0) {
        const interval = waveCfg.finalBossEscortInterval ?? 12.0;
        wave.escortTimer = interval;
        const maxEscorts = waveCfg.finalBossMaxEscorts ?? 6;
        const escortCount = waveCfg.finalBossEscortCount ?? 3;
        const activeEscorts = run.enemies.filter((e) => e.isEscort && !e.isBoss).length;
        const toSpawn = Math.min(escortCount, maxEscorts - activeEscorts, stage.maxActiveEnemies - run.enemies.length);
        for (let i = 0; i < toSpawn; i++) {
          const picked = weightedPick(stage.enemyPool, (e) => e.weight);
          if (!picked) continue;
          const ang = randomFloat(0, Math.PI * 2);
          const dist = randomFloat(75, 145);
          this._spawnEnemy(picked.id, run, data, false, false, { x: activeBoss.x + Math.cos(ang) * dist, y: activeBoss.y + Math.sin(ang) * dist }, { isWaveMob: false, isEscort: true });
        }
      }
    }
  }

  _spawnEnemy(enemyId, run, data, isElite, isBoss, posOverride = null, opts = {}) {
    const tpl = data.maps.enemies.get(enemyId);
    if (!tpl) return null;
    const rules = data.vessels.combatRules;
    const eliteCfg = data.realms.eliteConfig;
    const stageScale = run.stage.enemyScale || 1;
    const dmgScale = run.stage.dmgScale || stageScale;
    const spdScale = run.stage.speedScale || 1;
    const xpScale = run.xpMult || 1;
    const waveProg = clamp(((run.wave?.currentWave || 1) - 1) / Math.max(1, run.wave?.totalWaves || 4), 0, 1);
    const waveScale = isBoss ? 1.0 : 1 + waveProg * 0.32;
    const resolvedBossTier = isBoss ? (opts.bossTier || tpl.bossTier || "final") : null;
    const isMiniBoss = isBoss && resolvedBossTier === "miniboss";
    const isSubBoss = isBoss && resolvedBossTier === "subboss";
    let x;
    let y;
    if (posOverride && typeof posOverride.x === "number" && typeof posOverride.y === "number") {
      x = clamp(posOverride.x, 48, rules.arenaWidth - 48);
      y = clamp(posOverride.y, 48, rules.arenaHeight - 48);
    } else {
      const ang = randomFloat(0, Math.PI * 2);
      const spawnDist = isBoss ? 340 : randomFloat(320, 460);
      x = clamp(run.player.x + Math.cos(ang) * spawnDist, 48, rules.arenaWidth - 48);
      y = clamp(run.player.y + Math.sin(ang) * spawnDist, 48, rules.arenaHeight - 48);
    }

    const hpMult = stageScale * waveScale * (isElite ? eliteCfg.hpMultiplier : 1);
    const dmgMult = dmgScale * (isElite ? eliteCfg.damageMultiplier : 1);
    let spdMult = spdScale * (isElite ? eliteCfg.speedMultiplier : 1);
    const radMult = isElite ? eliteCfg.radiusMultiplier : 1;
    const xpMult = xpScale * (isElite ? eliteCfg.xpMultiplier : 1);

    const affixes = [];
    let affix = null;
    let shieldPctTotal = isElite ? (run.stage.eliteShieldPct || 0) : 0;
    if (isBoss && tpl.shieldPct > 0) shieldPctTotal += tpl.shieldPct;
    if (isElite && Array.isArray(data.realms.eliteAffixes) && data.realms.eliteAffixes.length > 0) {
      const desired = Math.min(data.realms.eliteAffixes.length, Math.max(1, run.eliteAffixCount || 1));
      const pool = [...data.realms.eliteAffixes];
      for (let i = 0; i < desired && pool.length > 0; i++) {
        const picked = pool.splice(randomInt(0, pool.length - 1), 1)[0];
        affixes.push(picked);
        if (picked.id === "haste" && picked.speedMult) spdMult *= picked.speedMult;
        if (picked.id === "arcane_shield" && picked.shieldPct) shieldPctTotal += picked.shieldPct;
      }
      affix = affixes[0] || null;
    }
    const maxShield = shieldPctTotal > 0 ? Math.round(tpl.hp * hpMult * shieldPctTotal) : 0;
    const shield = maxShield;
    const affixLabel = affixes.length > 0 ? `[${affixes.map((a) => a.label).join("・")}] ` : "精英・";

    const resolvedTcId = isMiniBoss
      ? (run.stage.eliteTcId || tpl.tcId)
      : isBoss
      ? (run.stage.bossTcId || tpl.tcId)
      : isElite
      ? run.stage.eliteTcId
      : tpl.tcId;

    const enemy = {
      id: generateUid(isMiniBoss ? "mboss" : isBoss ? "boss" : "enm"),
      templateId: tpl.id,
      name: isElite ? `${affixLabel}${tpl.name}` : tpl.name,
      ai: tpl.ai,
      sprite: tpl.sprite || null,
      tintColor: tpl.tintColor || null,
      x,
      y,
      vx: 0,
      vy: 0,
      kx: 0,
      ky: 0,
      hp: Math.round(tpl.hp * hpMult),
      maxHp: Math.round(tpl.hp * hpMult),
      shield,
      maxShield,
      affix,
      affixes,
      affixTimers: {},
      affixTimer: affix?.cooldown ? affix.cooldown * 0.65 : 3.5,
      damage: Math.round(tpl.damage * dmgMult),
      speed: tpl.speed * spdMult,
      radius: tpl.radius * radMult,
      xp: Math.round(tpl.xp * xpMult),
      color: tpl.color,
      outlineColor: isElite ? (affix?.color || eliteCfg.auraColor) : (tpl.outlineColor || tpl.tintColor),
      isElite,
      isBoss,
      bossTier: resolvedBossTier,
      isMiniBoss,
      isSubBoss,
      isWaveMob: Boolean(opts.isWaveMob),
      isEscort: Boolean(opts.isEscort),
      tcId: resolvedTcId,
      hitFlash: 0,
      walkPhase: randomFloat(0, Math.PI * 2),
      burnTimer: 0,
      burnTickTimer: 0,
      burnDmg: 0,
      fireTimer: tpl.fireCooldown ? randomFloat(0.6, tpl.fireCooldown) : 2.0,
      chargeState: "idle",
      chargeTimer: tpl.chargeCooldown ? randomFloat(1.0, tpl.chargeCooldown) : 3.0,
      chargeDirX: 0,
      chargeDirY: 0,
      explodeState: "idle",
      explodeTimer: 0,
      slamTimer: tpl.slamCooldown ? tpl.slamCooldown * 0.7 : 3.5,
      novaTimer: tpl.novaCooldown ? tpl.novaCooldown * 0.85 : 5.0,
      vortexTimer: tpl.vortexCooldown ? tpl.vortexCooldown * 0.75 : 6.0,
      bossSummonTimer: tpl.summonCooldown ? tpl.summonCooldown * 0.8 : 7.5,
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

    const treeRanks = getActiveCharacter(appState.persistent)?.treeRanks || null;

    for (const skillState of run.skills) {
      const def = data.maps.skills.get(skillState.id);
      if (!def) continue;
      const params = getEffectiveSkillParams(def, skillState.level, heroStats, data, treeRanks);

      if (def.pattern === "orbit") {
        skillState.angle += params.angularSpeed * dt;
        const trailMax = def.trailLength || 6;
        if (!skillState.trails) skillState.trails = [];

        for (let i = 0; i < params.count; i++) {
          const ang = skillState.angle + (Math.PI * 2 * i) / params.count;
          const ox = player.x + Math.cos(ang) * params.orbitRadius;
          const oy = player.y + Math.sin(ang) * params.orbitRadius;
          const hitR = params.hitRadius;

          if (!skillState.trails[i]) skillState.trails[i] = [];
          skillState.trails[i].push({ x: ox, y: oy });
          if (skillState.trails[i].length > trailMax) skillState.trails[i].shift();

          for (let j = run.enemies.length - 1; j >= 0; j--) {
            const enemy = run.enemies[j];
            const minD = hitR + enemy.radius;
            if (distSq(ox, oy, enemy.x, enemy.y) <= minD * minD) {
              const lastHit = skillState.hitTimestamps.get(enemy.id) ?? -99;
              if (run.elapsed - lastHit >= params.hitCooldown) {
                skillState.hitTimestamps.set(enemy.id, run.elapsed);
                this._dealDamage(appState, enemy, params.damage, params.critChance, ox, oy, params.knockback, def.color, callbacks);
                if (params.burnDamagePerTick > 0 && enemy.hp > 0) {
                  enemy.burnTimer = params.burnDuration;
                  enemy.burnDmg = Math.max(enemy.burnDmg, params.burnDamagePerTick);
                }
              }
            }
          }
          for (let g = run.goblins.length - 1; g >= 0; g--) {
            const gb = run.goblins[g];
            const minD = hitR + gb.radius;
            if (distSq(ox, oy, gb.x, gb.y) <= minD * minD) {
              const lastHit = skillState.hitTimestamps.get(gb.id) ?? -99;
              if (run.elapsed - lastHit >= params.hitCooldown) {
                skillState.hitTimestamps.set(gb.id, run.elapsed);
                this._dealDamage(appState, gb, params.damage, params.critChance, ox, oy, 60, "#facc15", callbacks);
              }
            }
          }
        }
        skillState.trails.length = params.count;
        if (skillState.hitTimestamps.size > 90) {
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
            run.echoQueue.push({ delay: data.vessels.combatRules.echoDelaySeconds, skillId: def.id, level: skillState.level });
          }
        }
      } else if (def.pattern === "channel") {
        if (skillState.channelActive) {
          skillState.channelTimer -= dt;
          skillState.channelTickTimer -= dt;
          const target = this._findPriorityEnemy(run, params.range * 1.15);
          skillState.channelTargetAngle = target ? Math.atan2(target.y - player.y, target.x - player.x) : player.facing;

          if (skillState.channelTickTimer <= 0) {
            skillState.channelTickTimer = params.tickInterval;
            this.audio?.playChannelTick();
            const endX = player.x + Math.cos(skillState.channelTargetAngle) * params.range;
            const endY = player.y + Math.sin(skillState.channelTargetAngle) * params.range;
            for (let j = run.enemies.length - 1; j >= 0; j--) {
              const enemy = run.enemies[j];
              const hitR = params.width * 0.5 + enemy.radius;
              if (distToSegmentSq(enemy.x, enemy.y, player.x, player.y, endX, endY) <= hitR * hitR) {
                this._dealDamage(appState, enemy, params.damagePerTick, params.critChance, player.x, player.y, params.knockback, def.color, callbacks);
              }
            }
            for (let g = run.goblins.length - 1; g >= 0; g--) {
              const gb = run.goblins[g];
              const hitR = params.width * 0.5 + gb.radius;
              if (distToSegmentSq(gb.x, gb.y, player.x, player.y, endX, endY) <= hitR * hitR) {
                this._dealDamage(appState, gb, params.damagePerTick, params.critChance, player.x, player.y, 15, "#facc15", callbacks);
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
            skillState.channelTargetAngle = target ? Math.atan2(target.y - player.y, target.x - player.x) : player.facing;
          }
        }
      }
    }
  }

  _updateEchoQueue(appState, dt, callbacks) {
    const run = appState.run;
    const data = appState.data;
    const echoMult = data.vessels.combatRules.echoDamageMultiplier;
    const treeRanks = getActiveCharacter(appState.persistent)?.treeRanks || null;
    for (let i = run.echoQueue.length - 1; i >= 0; i--) {
      const entry = run.echoQueue[i];
      entry.delay -= dt;
      if (entry.delay <= 0) {
        run.echoQueue.splice(i, 1);
        const def = data.maps.skills.get(entry.skillId);
        if (!def) continue;
        const params = getEffectiveSkillParams(def, entry.level, run.heroStats, data, treeRanks);
        params.damage *= echoMult;
        this._triggerBurst(appState, def, params, true, callbacks);
      }
    }
  }

  _triggerBurst(appState, def, params, isEcho, callbacks) {
    const run = appState.run;
    const data = appState.data;
    const player = run.player;
    const isFire = (params.petals || 0) > 0;

    this.audio?.playBurst(isFire ? "fire" : "lightning");
    this.addShake(run, isEcho ? 4.5 : 7);
    pushDecal(run, player.x, player.y, params.radius * 0.55, isFire ? "rgba(249, 115, 22, 0.25)" : "rgba(56, 189, 248, 0.22)", isFire ? "scorch" : "frost", data);

    run.effects.push({
      type: "burst_ring",
      x: player.x,
      y: player.y,
      radius: params.radius,
      color: def.color,
      secondaryColor: def.secondaryColor,
      petals: params.petals || 0,
      isEcho,
      life: 0.44,
      maxLife: 0.44,
    });
    spawnRingParticles(run, player.x, player.y, isEcho ? 12 : 22, def.secondaryColor || def.color, params.radius * 1.15, data);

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
    for (let g = run.goblins.length - 1; g >= 0; g--) {
      const gb = run.goblins[g];
      const maxD = params.radius + gb.radius;
      if (distSq(player.x, player.y, gb.x, gb.y) <= maxD * maxD) {
        this._dealDamage(appState, gb, params.damage, params.critChance, player.x, player.y, 45, "#facc15", callbacks);
      }
    }

    if (params.bolts > 0) {
      const rSq = params.radius * params.radius;
      const candidates = run.enemies.filter((e) => distSq(player.x, player.y, e.x, e.y) <= rSq * 2.2);
      for (let i = 0; i < params.bolts; i++) {
        let tx = player.x + randomFloat(-params.radius, params.radius);
        let ty = player.y + randomFloat(-params.radius, params.radius);
        if (candidates.length > 0) {
          const picked = candidates[randomInt(0, candidates.length - 1)];
          tx = picked.x;
          ty = picked.y;
        }
        run.effects.push({ type: "bolt", x: tx, y: ty, radius: params.boltRadius, color: def.color, secondaryColor: def.secondaryColor, life: 0.34, maxLife: 0.34 });
        pushDecal(run, tx, ty, params.boltRadius * 0.45, "rgba(125, 211, 252, 0.28)", "crack", data);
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
    for (const gb of run.goblins) {
      const dSq = distSq(run.player.x, run.player.y, gb.x, gb.y);
      if (dSq <= maxSq && dSq * 0.28 < bestScore) {
        bestScore = dSq * 0.28;
        best = gb;
      }
    }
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

  _dealDamage(appState, target, rawDmg, critChance, srcX, srcY, knockback, color, callbacks, options = {}) {
    if (!target || target.hp <= 0) return;
    const run = appState.run;
    const data = appState.data;
    const fromMerc = Boolean(options.fromMerc);
    const critMult = fromMerc ? (run.merc?.stats?.critDamage || 1.6) : run.heroStats.critDamage;
    const isCrit = Math.random() < critChance;
    const dmg = Math.max(1, Math.round(rawDmg * (isCrit ? critMult : 1) * randomFloat(0.92, 1.08)));

    let rem = dmg;
    if (target.shield > 0) {
      const absorbed = Math.min(target.shield, rem);
      target.shield -= absorbed;
      rem -= absorbed;
      if (rem === 0) {
        pushFloatingText(run, target.x, target.y - target.radius - 4, `${dmg}`, "#60a5fa", false, data);
        target.hitFlash = 0.08;
        run.damageDealt += dmg;
        this.audio?.playHit(false);
        return;
      }
    }

    const dealt = Math.min(rem, Math.max(0, target.hp));
    target.hp -= rem;
    target.hitFlash = 0.11;
    run.damageDealt += dmg;
    const leechEff = run.leechEfficiency ?? 1.0;
    if (fromMerc) {
      const m = run.merc;
      if (dealt > 0 && m?.alive && (m.stats?.lifeLeechPct || 0) > 0 && m.hp < m.maxHp) {
        m.hp = Math.min(m.maxHp, m.hp + dealt * m.stats.lifeLeechPct * leechEff);
      }
    } else if (dealt > 0 && run.heroStats.lifeLeechPct > 0 && run.player.hp > 0 && run.player.hp < run.heroStats.maxHp) {
      const leech = dealt * run.heroStats.lifeLeechPct * leechEff;
      run.player.hp = Math.min(run.heroStats.maxHp, run.player.hp + leech);
    }
    this.audio?.playHit(isCrit);
    if (isCrit && !fromMerc) this.addShake(run, 2.8);

    if (knockback > 0 && !target.isBoss) {
      const dx = target.x - srcX;
      const dy = target.y - srcY;
      const len = Math.hypot(dx, dy) || 1;
      target.kx += (dx / len) * knockback;
      target.ky += (dy / len) * knockback;
    }

    pushFloatingText(run, target.x, target.y - target.radius, isCrit ? `${dmg}!` : `${dmg}`, isCrit ? "#fde047" : color || "#f8fafc", isCrit, data);

    if (target.hp <= 0) {
      if (target.isGoblin) this._killGoblin(appState, target, callbacks);
      else this._killEnemy(appState, target, callbacks);
    }
  }

  _killGoblin(appState, gb, callbacks) {
    const run = appState.run;
    const data = appState.data;
    const idx = run.goblins.indexOf(gb);
    if (idx !== -1) run.goblins.splice(idx, 1);
    run.goblinsKilled += 1;
    this.addShake(run, 8);
    spawnRingParticles(run, gb.x, gb.y, 28, "#facc15", 190, data);
    this.audio?.playLootDrop("mythic");
    callbacks.onEventNotice?.("擊殺寶藏哥布林！財寶噴發！", "mythic");

    const effMf = (run.heroStats.magicFind || 0) + (run.mfBonus || 0);
    const drops = rollTreasureClass(gb.tcId, { ilvl: run.stage.ilvl + 1, magicFind: effMf }, data);
    for (const drop of drops) {
      const ang = randomFloat(0, Math.PI * 2);
      const dist = randomFloat(14, 52);
      run.worldDrops.push({ id: generateUid("drp"), x: gb.x + Math.cos(ang) * dist, y: gb.y + Math.sin(ang) * dist, life: 70, bob: randomFloat(0, Math.PI * 2), ...drop });
    }
  }

  _killEnemy(appState, enemy, callbacks) {
    const run = appState.run;
    const data = appState.data;
    const idx = run.enemies.indexOf(enemy);
    if (idx !== -1) run.enemies.splice(idx, 1);

    run.kills += 1;
    appState.persistent.shared.stats.totalKills = (appState.persistent.shared.stats.totalKills || 0) + 1;
    if (enemy.isElite) run.elitesKilled += 1;
    if (enemy.isWaveMob && run.wave) run.wave.waveDefeated += 1;

    if (run.heroStats.lifeOnKill > 0 && run.player.hp > 0 && run.player.hp < run.heroStats.maxHp) {
      run.player.hp = Math.min(run.heroStats.maxHp, run.player.hp + run.heroStats.lifeOnKill);
    }

    const activeChar = getActiveCharacter(appState.persistent);
    if (activeChar && (enemy.isBoss || enemy.isElite)) {
      const bonusMult = enemy.isMiniBoss ? 0.95 : enemy.isBoss ? 1.5 : 0.35;
      const charXpBonus = Math.max(1, Math.round(enemy.xp * bonusMult));
      const res = grantCharacterXp(activeChar, charXpBonus, data);
      run.charXpEarned = (run.charXpEarned || 0) + charXpBonus;
      if (res.leveledUp) {
        run.charLevelsGained = (run.charLevelsGained || 0) + res.levelsGained;
        pushFloatingText(run, run.player.x, run.player.y - 54, `神格 LV.${res.newLevel} (+${res.levelsGained}點)`, "#fde047", true, data);
        callbacks.onCharLevelUp?.(res);
      }
    }

    spawnRingParticles(run, enemy.x, enemy.y, enemy.isBoss ? 34 : enemy.isElite ? 18 : 9, enemy.outlineColor, enemy.isBoss ? 220 : 110, data);
    if (enemy.isBoss) {
      this.addShake(run, enemy.isMiniBoss ? 10 : 13);
      pushDecal(run, enemy.x, enemy.y, enemy.isMiniBoss ? 68 : 85, "rgba(250, 204, 21, 0.25)", "crack", data);
    }

    run.xpGems.push({
      x: enemy.x,
      y: enemy.y,
      value: enemy.xp,
      color: enemy.isBoss ? "#f59e0b" : enemy.isElite ? "#facc15" : "#38bdf8",
      radius: enemy.isBoss ? 9 : enemy.isElite ? 7 : 5,
    });

    const effMf = (run.heroStats.magicFind || 0) + (run.mfBonus || 0);
    const waveCfg = data.realms.waveConfig || {};
    const drops = [];
    if (enemy.isMiniBoss) {
      const rolls = waveCfg.miniBossLootRolls ?? 2;
      for (let r = 0; r < rolls; r++) {
        drops.push(...rollTreasureClass(enemy.tcId, { ilvl: run.stage.ilvl + 1, magicFind: effMf }, data));
      }
      const tier = run.stage.tier || 1;
      drops.push({ type: "gold", amount: randomInt(25 * tier, 50 * tier) });
    } else {
      drops.push(...rollTreasureClass(enemy.tcId, { ilvl: run.stage.ilvl, magicFind: effMf }, data));
    }
    const dropCap = data.vessels.combatRules.dropCap;
    for (const drop of drops) {
      if (run.worldDrops.length >= dropCap && drop.type !== "equipment") continue;
      const offsetAng = randomFloat(0, Math.PI * 2);
      const offsetDist = randomFloat(8, enemy.isBoss ? 48 : 22);
      if (drop.type === "equipment" && (drop.item?.rarity === "mythic" || drop.item?.rarity === "set")) {
        this.audio?.playLootDrop(drop.item.rarity);
      } else if (drop.type === "rune" && (drop.tier || 1) >= 3) {
        this.audio?.playRuneDrop(drop.tier);
      }
      run.worldDrops.push({
        id: generateUid("drp"),
        x: enemy.x + Math.cos(offsetAng) * offsetDist,
        y: enemy.y + Math.sin(offsetAng) * offsetDist,
        life: 60,
        bob: randomFloat(0, Math.PI * 2),
        ...drop,
      });
    }

    if (enemy.isMiniBoss) {
      run.miniBossesKilled = (run.miniBossesKilled || 0) + 1;
      if (run.wave) {
        run.wave.miniBossesDefeated += 1;
        run.wave.bossNamesDefeated.push(enemy.name);
        run.wave.activeBossId = null;
        run.wave.activeBossTier = null;
        run.wave.phase = "WAVE_BREATHER";
        run.wave.breatherTimer = waveCfg.breatherSeconds ?? 1.5;
      }
      run.bossIdRef = null;
      this._dissolveEscorts(run, data);
      callbacks.onMiniBossDefeated?.(enemy, run.wave?.currentWave || 1, run.wave?.totalWaves || 4);
    } else if (enemy.isBoss) {
      this._dissolveEscorts(run, data);
      run.bossDefeated = true;
      run.bossIdRef = null;
      if (run.wave) {
        run.wave.bossNamesDefeated.push(enemy.name);
        run.wave.activeBossId = null;
        run.wave.phase = "CLEARED";
      }
      callbacks.onBossDefeated?.(enemy);
    }
  }

  _damagePlayer(appState, rawDmg, sourceEnemy = null, slowInfo = null, curseInfo = null) {
    const run = appState.run;
    const data = appState.data;
    const player = run.player;
    if (player.invulnTimer > 0) return;

    const rules = data.vessels.combatRules;
    const armor = run.heroStats.armor;
    const rawMit = Math.min(rules.maxArmorReduction, armor / (armor + rules.armorConstant));
    const effectiveMit = Math.max(0, rawMit - (run.armorReductionPenalty || 0));
    const dmg = Math.max(1, Math.round(rawDmg * (1 - effectiveMit)));

    player.hp -= dmg;
    player.invulnTimer = data.vessels.protagonist.invulnSeconds;
    this.audio?.playPlayerHurt();
    this.addShake(run, 6.5);
    pushFloatingText(run, player.x, player.y - 28, `-${dmg}`, "#fb7185", false, data);
    spawnRingParticles(run, player.x, player.y, 12, "#fb7185", 95, data);

    // 多詞綴嗜血精英或吸血首領回復
    const affixes = Array.isArray(sourceEnemy?.affixes) && sourceEnemy.affixes.length > 0
      ? sourceEnemy.affixes
      : sourceEnemy?.affix ? [sourceEnemy.affix] : [];
    const vamp = affixes.find((a) => a.id === "vampiric" && a.lifestealPct);
    const bossLeech = sourceEnemy?.isBoss && sourceEnemy.tpl?.lifestealPct ? sourceEnemy.tpl.lifestealPct : 0;
    const totalLeech = (vamp?.lifestealPct || 0) || bossLeech;
    if (totalLeech > 0 && sourceEnemy.hp > 0) {
      const heal = Math.round(sourceEnemy.maxHp * totalLeech * (sourceEnemy.isBoss ? 0.35 : 1));
      sourceEnemy.hp = Math.min(sourceEnemy.maxHp, sourceEnemy.hp + heal);
      pushFloatingText(run, sourceEnemy.x, sourceEnemy.y - sourceEnemy.radius - 10, `+${heal}`, "#fb7185", false, data);
    }

    // 寒冰環減速 / 詛咒破甲
    let statsDirty = false;
    if (slowInfo && slowInfo.slowPct > 0) {
      player.slowPct = slowInfo.slowPct;
      player.slowTimer = slowInfo.slowDuration;
      statsDirty = true;
    }
    if (curseInfo && curseInfo.duration > 0) {
      player.curseTimer = Math.max(player.curseTimer || 0, curseInfo.duration);
      pushFloatingText(run, player.x, player.y - 46, "破甲詛咒", "#c084fc", false, data);
      statsDirty = true;
    }
    if (statsDirty) {
      run.heroStats = computeHeroStats(appState.persistent, run, data);
    }
  }

  _damageMerc(appState, rawDmg, callbacks) {
    const run = appState.run;
    const m = run.merc;
    if (!m || !m.alive || m.invulnTimer > 0) return;
    const data = appState.data;
    const rules = data.vessels.combatRules;
    const armor = m.stats?.armor || 0;
    const rawMit = Math.min(rules.maxArmorReduction, armor / (armor + rules.armorConstant));
    const effectiveMit = Math.max(0, rawMit - (run.armorReductionPenalty || 0));
    const dmg = Math.max(1, Math.round(rawDmg * (1 - effectiveMit)));

    m.hp -= dmg;
    m.invulnTimer = 0.42;
    m.hitFlash = 0.14;
    pushFloatingText(run, m.x, m.y - 28, `-${dmg}`, "#94a3b8", false, data);

    if (m.hp <= 0) {
      m.hp = 0;
      m.alive = false;
      const activeChar = getActiveCharacter(appState.persistent);
      if (activeChar?.merc) activeChar.merc.dead = true;
      spawnRingParticles(run, m.x, m.y, 24, "#f97316", 150, data);
      pushFloatingText(run, m.x, m.y - 42, "傭兵過載損毀！", "#fb7185", true, data);
      // 立即撤除傭兵光環與符文之語靈氣共享
      run.heroStats = computeHeroStats(appState.persistent, run, data);
      run.player.hp = Math.min(run.player.hp, run.heroStats.maxHp);
      callbacks.onMercDied?.();
    }
  }

  _updateMercenary(appState, dt, callbacks) {
    const run = appState.run;
    const m = run.merc;
    if (!m || !m.alive) return;
    const data = appState.data;
    const rules = data.vessels.combatRules;
    const player = run.player;
    const model = m.model;
    const mStats = m.stats;

    if (m.invulnTimer > 0) m.invulnTimer = Math.max(0, m.invulnTimer - dt);
    if (m.hitFlash > 0) m.hitFlash = Math.max(0, m.hitFlash - dt);
    if ((mStats.hpRegen || 0) > 0 && m.hp < m.maxHp) {
      m.hp = Math.min(m.maxHp, m.hp + mStats.hpRegen * dt);
    }

    // 尋找射程內優先敵人（哥布林 / 首領 / 最近）
    let target = null;
    let bestScore = Infinity;
    const scanR = model?.attackType === "melee_cleave" ? 210 : mStats.attackRange + 90;
    const scanSq = scanR * scanR;
    for (const gb of run.goblins || []) {
      const dSq = distSq(m.x, m.y, gb.x, gb.y);
      if (dSq < scanSq && dSq * 0.4 < bestScore) {
        bestScore = dSq * 0.4;
        target = gb;
      }
    }
    for (const e of run.enemies) {
      const dSq = distSq(m.x, m.y, e.x, e.y);
      if (dSq > scanSq) continue;
      const sc = e.isBoss ? dSq * 0.45 : dSq;
      if (sc < bestScore) {
        bestScore = sc;
        target = e;
      }
    }

    // 移動：盾衛迎敵坦護，砲手／法機繞導體翼側掩護
    const distToPlayer = Math.hypot(player.x - m.x, player.y - m.y);
    let moveX = 0;
    let moveY = 0;
    if (distToPlayer > 360) {
      moveX = (player.x - m.x) / (distToPlayer || 1);
      moveY = (player.y - m.y) / (distToPlayer || 1);
    } else if (model?.attackType === "melee_cleave" && target) {
      const dx = target.x - m.x;
      const dy = target.y - m.y;
      const d = Math.hypot(dx, dy) || 1;
      if (d > 54) {
        moveX = dx / d;
        moveY = dy / d;
      }
    } else {
      const orbitAng = this.ambientTime * 0.8 + Math.PI * 0.85;
      const goalX = player.x + Math.cos(orbitAng) * 74;
      const goalY = player.y + Math.sin(orbitAng) * 74;
      const dx = goalX - m.x;
      const dy = goalY - m.y;
      const d = Math.hypot(dx, dy);
      if (d > 14) {
        moveX = dx / d;
        moveY = dy / d;
      }
    }

    m.vx = moveX * mStats.moveSpeed;
    m.vy = moveY * mStats.moveSpeed;
    m.x = clamp(m.x + m.vx * dt, 40, rules.arenaWidth - 40);
    m.y = clamp(m.y + m.vy * dt, 40, rules.arenaHeight - 40);
    if (Math.hypot(moveX, moveY) > 0.1) {
      m.facing = Math.atan2(moveY, moveX);
      m.walkPhase += dt * 9.5;
    }

    // 攻擊循環
    m.attackTimer -= dt;
    if (target && m.attackTimer <= 0) {
      const dx = target.x - m.x;
      const dy = target.y - m.y;
      const d = Math.hypot(dx, dy) || 1;
      if (d <= mStats.attackRange + (target.radius || 14)) {
        m.attackTimer = mStats.attackCooldown;
        m.facing = Math.atan2(dy, dx);
        if (model?.attackType === "melee_cleave") {
          const aoeR = mStats.aoeRadius || 88;
          run.effects.push({
            type: "burst_ring",
            x: m.x,
            y: m.y,
            radius: aoeR,
            color: model.color || "#38bdf8",
            secondaryColor: "#e0f2fe",
            petals: 0,
            isEcho: true,
            life: 0.22,
            maxLife: 0.22,
          });
          for (let j = run.enemies.length - 1; j >= 0; j--) {
            const e = run.enemies[j];
            if (distSq(m.x, m.y, e.x, e.y) <= (aoeR + e.radius) * (aoeR + e.radius)) {
              this._dealDamage(appState, e, mStats.damage, mStats.critChance, m.x, m.y, 120, "#7dd3fc", callbacks, { fromMerc: true });
            }
          }
          for (let j = run.goblins.length - 1; j >= 0; j--) {
            const gb = run.goblins[j];
            if (distSq(m.x, m.y, gb.x, gb.y) <= (aoeR + gb.radius) * (aoeR + gb.radius)) {
              this._dealDamage(appState, gb, mStats.damage, mStats.critChance, m.x, m.y, 80, "#7dd3fc", callbacks, { fromMerc: true });
            }
          }
        } else {
          const spd = mStats.projectileSpeed || 420;
          const isOrb = model?.attackType === "arcane_orb";
          run.mercProjectiles.push({
            x: m.x,
            y: m.y,
            vx: (dx / d) * spd,
            vy: (dy / d) * spd,
            damage: mStats.damage,
            critChance: mStats.critChance,
            radius: isOrb ? 9 : 5.5,
            aoeRadius: isOrb ? mStats.aoeRadius || 74 : 0,
            color: model?.color || "#f59e0b",
            life: 1.8,
          });
        }
      }
    }
  }

  _updateMercProjectiles(appState, dt, callbacks) {
    const run = appState.run;
    const list = run.mercProjectiles;
    if (!list || list.length === 0) return;

    for (let i = list.length - 1; i >= 0; i--) {
      const mp = list[i];
      mp.x += mp.vx * dt;
      mp.y += mp.vy * dt;
      mp.life -= dt;
      if (mp.life <= 0) {
        list.splice(i, 1);
        continue;
      }
      let hitTarget = null;
      for (const gb of run.goblins || []) {
        const r = mp.radius + gb.radius;
        if (distSq(mp.x, mp.y, gb.x, gb.y) <= r * r) {
          hitTarget = gb;
          break;
        }
      }
      if (!hitTarget) {
        for (const e of run.enemies) {
          const r = mp.radius + e.radius;
          if (distSq(mp.x, mp.y, e.x, e.y) <= r * r) {
            hitTarget = e;
            break;
          }
        }
      }
      if (hitTarget) {
        if (mp.aoeRadius > 0) {
          run.effects.push({
            type: "burst_ring",
            x: mp.x,
            y: mp.y,
            radius: mp.aoeRadius,
            color: mp.color,
            secondaryColor: "#e9d5ff",
            petals: 0,
            isEcho: true,
            life: 0.24,
            maxLife: 0.24,
          });
          for (let j = run.enemies.length - 1; j >= 0; j--) {
            const e = run.enemies[j];
            if (distSq(mp.x, mp.y, e.x, e.y) <= (mp.aoeRadius + e.radius) * (mp.aoeRadius + e.radius)) {
              this._dealDamage(appState, e, mp.damage, mp.critChance, mp.x, mp.y, 45, mp.color, callbacks, { fromMerc: true });
            }
          }
        } else {
          this._dealDamage(appState, hitTarget, mp.damage, mp.critChance, mp.x, mp.y, 65, mp.color, callbacks, { fromMerc: true });
        }
        list.splice(i, 1);
      }
    }
  }

  _updateGoblins(appState, dt, callbacks) {
    const run = appState.run;
    const data = appState.data;
    const rules = data.vessels.combatRules;
    const gbCfg = data.realms.worldEvents?.treasureGoblin;
    const player = run.player;

    for (let i = run.goblins.length - 1; i >= 0; i--) {
      const gb = run.goblins[i];
      if (gb.hitFlash > 0) gb.hitFlash = Math.max(0, gb.hitFlash - dt);
      gb.escapeTimer -= dt;
      if (gb.escapeTimer <= 0) {
        spawnRingParticles(run, gb.x, gb.y, 16, "#a855f7", 110, data);
        run.goblins.splice(i, 1);
        callbacks.onEventNotice?.("寶藏哥布林開啟傳送門逃脫了！", "warn");
        continue;
      }

      // 逃離玩家
      const dx = gb.x - player.x;
      const dy = gb.y - player.y;
      const d = Math.hypot(dx, dy) || 1;
      let fx = dx / d;
      let fy = dy / d;
      if (gb.x < 180) fx += 0.9;
      if (gb.x > rules.arenaWidth - 180) fx -= 0.9;
      if (gb.y < 180) fy += 0.9;
      if (gb.y > rules.arenaHeight - 180) fy -= 0.9;
      const fLen = Math.hypot(fx, fy) || 1;
      gb.vx = (fx / fLen) * gb.speed;
      gb.vy = (fy / fLen) * gb.speed;
      gb.x = clamp(gb.x + (gb.vx + gb.kx) * dt, gb.radius + 20, rules.arenaWidth - gb.radius - 20);
      gb.y = clamp(gb.y + (gb.vy + gb.ky) * dt, gb.radius + 20, rules.arenaHeight - gb.radius - 20);
      const decay = Math.exp(-8 * dt);
      gb.kx *= decay;
      gb.ky *= decay;

      // 沿途掉金幣
      gb.trailTimer -= dt;
      if (gb.trailTimer <= 0 && gbCfg) {
        gb.trailTimer = gbCfg.trailGoldInterval || 0.65;
        if (run.worldDrops.length < rules.dropCap) {
          run.worldDrops.push({
            id: generateUid("drp"),
            type: "gold",
            amount: randomInt(gbCfg.trailGoldMin || 6, gbCfg.trailGoldMax || 14),
            x: gb.x,
            y: gb.y,
            life: 32,
            bob: randomFloat(0, Math.PI * 2),
          });
        }
      }
    }
  }

  _updateEnemies(appState, dt, callbacks) {
    const run = appState.run;
    const data = appState.data;
    const rules = data.vessels.combatRules;
    const player = run.player;
    const merc = run.merc?.alive ? run.merc : null;

    for (let i = run.enemies.length - 1; i >= 0; i--) {
      const e = run.enemies[i];
      if (e.hitFlash > 0) e.hitFlash = Math.max(0, e.hitFlash - dt);
      e.walkPhase += dt * (e.isBoss ? 5.5 : 8.5);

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

      // 多詞綴精英主動技能（寒冰環 / 召雷）
      if (e.isElite) {
        const affixes = Array.isArray(e.affixes) ? e.affixes : e.affix ? [e.affix] : [];
        if (!e.affixTimers) e.affixTimers = {};
        for (const af of affixes) {
          if (af.id !== "frost_nova" && af.id !== "storm_caller") continue;
          if (e.affixTimers[af.id] === undefined) e.affixTimers[af.id] = af.cooldown * 0.65;
          e.affixTimers[af.id] -= dt;
          if (e.affixTimers[af.id] <= 0) {
            if (af.id === "frost_nova" && d < 280) {
              e.affixTimers[af.id] = af.cooldown;
              run.telegraphs.push({
                x: e.x,
                y: e.y,
                radius: af.radius,
                timer: af.windup,
                duration: af.windup,
                damage: e.damage * (af.damageMult || 1),
                color: af.color,
                slowPct: af.slowPct,
                slowDuration: af.slowDuration,
              });
            } else if (af.id === "storm_caller" && d < 420) {
              e.affixTimers[af.id] = af.cooldown;
              run.telegraphs.push({
                x: player.x,
                y: player.y,
                radius: af.radius,
                timer: af.windup,
                duration: af.windup,
                damage: e.damage * (af.damageMult || 1),
                color: af.color,
              });
            }
          }
        }
      }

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
      } else if (e.ai === "exploder") {
        const trigR = e.tpl.explodeTriggerRange || 74;
        const dMerc = merc ? Math.hypot(merc.x - e.x, merc.y - e.y) : Infinity;
        if (e.explodeState === "windup") {
          e.vx = 0;
          e.vy = 0;
          e.explodeTimer -= dt;
          if (e.explodeTimer <= 0) {
            const expR = e.tpl.explodeRadius || 84;
            spawnRingParticles(run, e.x, e.y, 18, "#fb923c", expR * 1.4, data);
            run.effects.push({ type: "burst_ring", x: e.x, y: e.y, radius: expR, color: "#f97316", secondaryColor: "#fef08a", petals: 0, isEcho: false, life: 0.28, maxLife: 0.28 });
            this.addShake(run, 5.5);
            const pMax = expR + data.vessels.protagonist.hitboxRadius;
            if (distSq(e.x, e.y, player.x, player.y) <= pMax * pMax) {
              this._damagePlayer(appState, e.damage, e);
            }
            if (merc && distSq(e.x, e.y, merc.x, merc.y) <= (expR + 18) * (expR + 18)) {
              this._damageMerc(appState, e.damage, callbacks);
            }
            if (e.isWaveMob && run.wave) run.wave.waveDefeated += 1;
            run.enemies.splice(i, 1);
            continue;
          }
        } else {
          e.vx = nx * e.speed;
          e.vy = ny * e.speed;
          if (d <= trigR || dMerc <= trigR) {
            e.explodeState = "windup";
            e.explodeTimer = e.tpl.explodeWindup || 0.65;
          }
        }
      } else if (e.ai === "summoner") {
        const pref = e.tpl.preferredRange || 295;
        const moveFactor = d > pref + 30 ? 1 : d < pref - 50 ? -0.65 : 0.05;
        e.vx = nx * e.speed * moveFactor;
        e.vy = ny * e.speed * moveFactor;
        e.summonTimer = (e.summonTimer ?? (e.tpl.summonCooldown || 5.2)) - dt;
        if (e.summonTimer <= 0 && d < 560) {
          e.summonTimer = e.tpl.summonCooldown || 5.2;
          const activeEscorts = run.enemies.filter((x) => x.isEscort && !x.isBoss).length;
          if (activeEscorts < 8 && run.enemies.length < run.stage.maxActiveEnemies && e.tpl.summonId) {
            const minion = this._spawnEnemy(
              e.tpl.summonId,
              run,
              data,
              false,
              false,
              { x: e.x + randomFloat(-36, 36), y: e.y + randomFloat(-36, 36) },
              { isWaveMob: false, isEscort: true }
            );
            if (minion) spawnRingParticles(run, minion.x, minion.y, 10, e.outlineColor, 72, data);
          }
        }
      } else if (e.ai === "curser") {
        const pref = e.tpl.preferredRange || 280;
        const moveFactor = d > pref + 30 ? 1 : d < pref - 45 ? -0.65 : 0.08;
        e.vx = nx * e.speed * moveFactor;
        e.vy = ny * e.speed * moveFactor;
        e.curseTimer = (e.curseTimer ?? (e.tpl.curseCooldown || 4.6) * 0.7) - dt;
        if (e.curseTimer <= 0 && d < 460) {
          e.curseTimer = e.tpl.curseCooldown || 4.6;
          run.telegraphs.push({
            x: player.x,
            y: player.y,
            radius: e.tpl.curseRadius || 84,
            timer: e.tpl.curseWindup || 0.9,
            duration: e.tpl.curseWindup || 0.9,
            damage: e.damage * 0.65,
            color: "#c084fc",
            curseDuration: e.tpl.curseDuration || 3.5,
          });
        }
      } else if (e.ai === "boss") {
        if (e.chargeState === "charging") {
          e.vx = e.chargeDirX * (e.tpl.dashSpeed || 400);
          e.vy = e.chargeDirY * (e.tpl.dashSpeed || 400);
          e.chargeTimer -= dt;
          if (e.chargeTimer <= 0) e.chargeState = "idle";
        } else if (e.chargeState === "windup") {
          e.vx = 0;
          e.vy = 0;
          e.chargeTimer -= dt;
          if (e.chargeTimer <= 0) {
            e.chargeState = "charging";
            e.chargeTimer = 0.48;
          }
        } else {
          e.vx = nx * e.speed;
          e.vy = ny * e.speed;
          if (e.tpl.dashCooldown) {
            e.dashTimer = (e.dashTimer ?? e.tpl.dashCooldown * 0.7) - dt;
            if (e.dashTimer <= 0 && d < 480) {
              e.dashTimer = e.tpl.dashCooldown;
              e.chargeState = "windup";
              e.chargeTimer = 0.62;
              e.chargeDirX = nx;
              e.chargeDirY = ny;
            }
          }
        }

        e.slamTimer -= dt;
        if (e.slamTimer <= 0) {
          e.slamTimer = e.tpl.slamCooldown;
          const cntSlam = e.tpl.multiSlamCount || 1;
          for (let s = 0; s < cntSlam; s++) {
            const ox = s === 0 ? 0 : randomFloat(-110, 110);
            const oy = s === 0 ? 0 : randomFloat(-110, 110);
            const tg = {
              x: clamp(player.x + ox, 60, rules.arenaWidth - 60),
              y: clamp(player.y + oy, 60, rules.arenaHeight - 60),
              radius: e.tpl.slamRadius,
              timer: e.tpl.slamWindup + s * 0.16,
              duration: e.tpl.slamWindup + s * 0.16,
              damage: e.tpl.slamDamage * (run.stage.dmgScale || run.stage.enemyScale || 1),
              color: e.outlineColor,
            };
            if (e.tpl.slamSlowPct > 0) {
              tg.slowPct = e.tpl.slamSlowPct;
              tg.slowDuration = e.tpl.slamSlowDuration || 2.2;
            }
            if (e.tpl.slamCurseDuration > 0) {
              tg.curseDuration = e.tpl.slamCurseDuration;
            }
            run.telegraphs.push(tg);
          }
        }
        e.novaTimer -= dt;
        if (e.novaTimer <= 0) {
          e.novaTimer = e.tpl.novaCooldown;
          const cnt = e.tpl.novaCount || 10;
          e.novaSpin = (e.novaSpin || 0) + (e.tpl.spiralNova ? 0.34 : 0);
          const baseAng = Math.atan2(ny, nx) + e.novaSpin;
          for (let k = 0; k < cnt; k++) {
            const ang = baseAng + (Math.PI * 2 * k) / cnt;
            this._spawnEnemyProjectile(run, e.x, e.y, Math.cos(ang), Math.sin(ang), e.tpl.projectileSpeed, e.damage * 0.85, e.tpl.projectileRadius, e.tpl.projectileColor, data);
          }
        }
        if (e.tpl.vortexCooldown) {
          e.vortexTimer = (e.vortexTimer ?? e.tpl.vortexCooldown * 0.75) - dt;
          if (e.vortexTimer <= 0) {
            e.vortexTimer = e.tpl.vortexCooldown;
            const vRad = e.tpl.vortexRadius || 260;
            const vStr = e.tpl.vortexStrength || 150;
            run.effects.push({
              type: "burst_ring",
              x: e.x,
              y: e.y,
              radius: vRad,
              color: e.outlineColor || "#a855f7",
              secondaryColor: e.tintColor || "#e9d5ff",
              petals: 0,
              isEcho: true,
              life: 0.42,
              maxLife: 0.42,
            });
            if (d > 40 && d <= vRad) {
              const pull = Math.min(vStr * dt * 6.5, 220 * dt);
              player.x = clamp(player.x - nx * pull, 36, rules.arenaWidth - 36);
              player.y = clamp(player.y - ny * pull, 36, rules.arenaHeight - 36);
            }
          }
        }
        if (e.tpl.summonMinionId && data.maps.enemies.has(e.tpl.summonMinionId)) {
          e.bossSummonTimer = (e.bossSummonTimer ?? e.tpl.summonCooldown ?? 8.5) - dt;
          if (e.bossSummonTimer <= 0) {
            e.bossSummonTimer = e.tpl.summonCooldown || 8.5;
            const activeEscorts = run.enemies.filter((x) => x.isEscort && !x.isBoss).length;
            const maxToSummon = Math.min(e.tpl.summonCount || 2, 8 - activeEscorts, run.stage.maxActiveEnemies - run.enemies.length);
            for (let s = 0; s < maxToSummon; s++) {
              const ang = randomFloat(0, Math.PI * 2);
              const minion = this._spawnEnemy(
                e.tpl.summonMinionId,
                run,
                data,
                false,
                false,
                { x: e.x + Math.cos(ang) * 56, y: e.y + Math.sin(ang) * 56 },
                { isWaveMob: false, isEscort: true }
              );
              if (minion) spawnRingParticles(run, minion.x, minion.y, 10, e.outlineColor, 72, data);
            }
          }
        }
      } else {
        e.vx = nx * e.speed;
        e.vy = ny * e.speed;
      }

      e.x = clamp(e.x + (e.vx + e.kx) * dt, e.radius + 10, rules.arenaWidth - e.radius - 10);
      e.y = clamp(e.y + (e.vy + e.ky) * dt, e.radius + 10, rules.arenaHeight - e.radius - 10);
      const decay = Math.exp(-8 * dt);
      e.kx *= decay;
      e.ky *= decay;

      const hitDist = e.radius + data.vessels.protagonist.hitboxRadius;
      if (distSq(e.x, e.y, player.x, player.y) <= hitDist * hitDist && player.contactCooldown <= 0) {
        player.contactCooldown = rules.contactDamageInterval;
        this._damagePlayer(appState, e.damage, e);
      }
      if (merc && merc.invulnTimer <= 0) {
        const mDist = e.radius + 18;
        if (distSq(e.x, e.y, merc.x, merc.y) <= mDist * mDist) {
          this._damageMerc(appState, e.damage * 0.85, callbacks);
        }
      }
    }
  }

  _spawnEnemyProjectile(run, x, y, dirX, dirY, speed, damage, radius, color, data) {
    const cap = data.vessels.combatRules.enemyProjectileCap;
    if (run.enemyProjectiles.length >= cap) run.enemyProjectiles.shift();
    run.enemyProjectiles.push({ x, y, vx: dirX * speed, vy: dirY * speed, damage, radius: radius || 6, color: color || "#fb7185", life: 3.6 });
  }

  _updateProjectiles(appState, dt, callbacks = {}) {
    const run = appState.run;
    const data = appState.data;
    const player = run.player;
    const merc = run.merc?.alive ? run.merc : null;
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
        continue;
      }
      if (merc && merc.invulnTimer <= 0 && distSq(p.x, p.y, merc.x, merc.y) <= (p.radius + 18) * (p.radius + 18)) {
        this._damageMerc(appState, p.damage * 0.85, callbacks);
        run.enemyProjectiles.splice(i, 1);
      }
    }
  }

  _updateTelegraphs(appState, dt, callbacks = {}) {
    const run = appState.run;
    const player = run.player;
    const merc = run.merc?.alive ? run.merc : null;
    for (let i = run.telegraphs.length - 1; i >= 0; i--) {
      const tg = run.telegraphs[i];
      tg.timer -= dt;
      if (tg.timer <= 0) {
        this.addShake(run, tg.radius > 100 ? 7.5 : 4.5);
        spawnRingParticles(run, tg.x, tg.y, 18, tg.color, tg.radius * 1.4, appState.data);
        pushDecal(run, tg.x, tg.y, tg.radius * 0.65, tg.curseDuration ? "rgba(192, 132, 252, 0.25)" : tg.slowPct ? "rgba(103, 232, 249, 0.25)" : "rgba(244, 63, 94, 0.24)", "frost", appState.data);
        run.effects.push({ type: "burst_ring", x: tg.x, y: tg.y, radius: tg.radius, color: tg.color, secondaryColor: "#fb7185", petals: 0, isEcho: false, life: 0.28, maxLife: 0.28 });
        const maxD = tg.radius + appState.data.vessels.protagonist.hitboxRadius;
        if (distSq(tg.x, tg.y, player.x, player.y) <= maxD * maxD) {
          this._damagePlayer(
            appState,
            tg.damage,
            null,
            tg.slowPct ? { slowPct: tg.slowPct, slowDuration: tg.slowDuration || 2 } : null,
            tg.curseDuration ? { duration: tg.curseDuration } : null
          );
        }
        if (merc && distSq(tg.x, tg.y, merc.x, merc.y) <= (tg.radius + 18) * (tg.radius + 18)) {
          this._damageMerc(appState, tg.damage * 0.8, callbacks);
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
        this.audio?.playXp();
        run.xpGems.splice(i, 1);
        const activeChar = getActiveCharacter(appState.persistent);
        if (activeChar) {
          const charGain = Math.max(1, Math.round(gem.value * 0.85));
          const res = grantCharacterXp(activeChar, charGain, data);
          run.charXpEarned = (run.charXpEarned || 0) + charGain;
          if (res.leveledUp) {
            run.charLevelsGained = (run.charLevelsGained || 0) + res.levelsGained;
            pushFloatingText(run, player.x, player.y - 54, `神格 LV.${res.newLevel} (+${res.levelsGained}點)`, "#fde047", true, data);
            callbacks.onCharLevelUp?.(res);
          }
        }
        while (run.xp >= run.xpToNext) {
          run.xp -= run.xpToNext;
          run.level += 1;
          run.pendingLevelUps += 1;
          const p = data.vessels.progression;
          run.xpToNext = Math.round(p.baseXpToLevel * Math.pow(p.xpGrowthFactor, run.level - 1) + p.xpFlatIncrement * (run.level - 1));
          pushFloatingText(run, player.x, player.y - 38, `LV.${run.level}`, "#facc15", true, data);
        }
      }
    }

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
    for (let i = run.decals.length - 1; i >= 0; i--) {
      run.decals[i].life -= dt;
      if (run.decals[i].life <= 0) run.decals.splice(i, 1);
    }
  }

  render(appState) {
    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;
    const data = appState.data;
    const run = appState.run;
    const z = this.zoom;

    const activeChar = getActiveCharacter(appState.persistent);
    const bloodline = activeChar ? data.maps.bloodlines.get(activeChar.bloodlineId) : null;
    const haloColor = bloodline?.haloColor || "rgba(234, 179, 8, 0.65)";
    const treeRanks = activeChar?.treeRanks || null;

    const stage = run?.stage || data.maps.stages.get(activeChar?.selectedStageId) || data.maps.stageOrder[0];
    const theme = stage?.theme || { bgColor: "#0b1322", gridColor: "rgba(56,189,248,0.08)", runeColor: "rgba(186,230,253,0.16)", vignetteColor: "rgba(2,6,23,0.7)" };

    const arenaW = data.vessels.combatRules.arenaWidth;
    const arenaH = data.vessels.combatRules.arenaHeight;
    const camX = run ? run.player.x : arenaW / 2;
    const camY = run ? run.player.y : arenaH / 2 + 120;
    const shakeX = run && run.shakeMag > 0 ? randomFloat(-run.shakeMag, run.shakeMag) : 0;
    const shakeY = run && run.shakeMag > 0 ? randomFloat(-run.shakeMag, run.shakeMag) : 0;

    ctx.fillStyle = theme.bgColor;
    ctx.fillRect(0, 0, w, h);

    ctx.save();
    ctx.translate(w / 2 + shakeX, h / 2 + shakeY);
    ctx.scale(z, z);
    ctx.translate(-camX, -camY);

    const viewW = w / z;
    const viewH = h / z;
    this._renderArena(ctx, camX, camY, viewW, viewH, arenaW, arenaH, theme);

    if (run) {
      this._renderDecals(ctx, run);
      this._renderTelegraphs(ctx, run);
      this._renderShrines(ctx, run, data);
      this._renderDrops(ctx, run, data);
      this._renderOrbitGuides(ctx, run, data);
      this._renderEffectsUnder(ctx, run);
      this._renderGoblins(ctx, run);
      this._renderEnemies(ctx, run);
      this._renderMercenary(ctx, run);
      this._renderActiveSkills(ctx, run, data, "channel", treeRanks);
      this._renderProtagonist(ctx, run.player.x, run.player.y, run.player.facing, run.player.invulnTimer > 0, run.player.walkPhase, run.player.slowTimer > 0, data, haloColor);
      this._renderActiveSkills(ctx, run, data, "orbit", treeRanks);
      this._renderProjectiles(ctx, run);
      this._renderParticles(ctx, run);
      this._renderFloatingTexts(ctx, run);
    } else {
      this._renderAmbientPreview(ctx, arenaW / 2, arenaH / 2 - 42, data, haloColor);
    }

    ctx.restore();

    // 螢幕空間環境飄雪 / 餘燼 / 雷光 / 黃砂 / 灰燼 / 緋霧 / 硫火 / 星淵
    this._renderAmbientMotes(ctx, w, h, theme.ambientType);

    // 四周暗角
    const grad = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.24, w / 2, h / 2, Math.max(w, h) * 0.74);
    grad.addColorStop(0, "rgba(0,0,0,0)");
    grad.addColorStop(1, theme.vignetteColor);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    // 畫面外方向標記（首領 / 哥布林 / 神龕 / 神話裝）
    if (run) {
      this._renderEdgeMarkers(ctx, w, h, camX, camY, z, run, data);
    }

    // 觸控虛擬搖桿
    if (this.joystick.active) {
      ctx.save();
      ctx.strokeStyle = "rgba(255, 255, 255, 0.38)";
      ctx.fillStyle = "rgba(15, 23, 42, 0.35)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(this.joystick.originX, this.joystick.originY, this.joystick.maxRadius, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = "rgba(250, 204, 21, 0.82)";
      ctx.beginPath();
      ctx.arc(this.joystick.originX + this.joystick.dx, this.joystick.originY + this.joystick.dy, 18, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  _renderArena(ctx, camX, camY, w, h, arenaW, arenaH, theme) {
    const minX = Math.max(0, Math.floor(camX - w / 2 - 32));
    const minY = Math.max(0, Math.floor(camY - h / 2 - 32));
    const maxX = Math.min(arenaW, Math.ceil(camX + w / 2 + 32));
    const maxY = Math.min(arenaH, Math.ceil(camY + h / 2 + 32));

    const pat = theme.floorTile && this.assets ? this.assets.getPattern(ctx, theme.floorTile) : null;
    if (pat) {
      ctx.save();
      ctx.globalAlpha = 0.24;
      ctx.fillStyle = pat;
      ctx.fillRect(camX - w / 2 - 48, camY - h / 2 - 48, w + 96, h + 96);
      ctx.restore();
      ctx.fillStyle = pat;
      ctx.fillRect(minX, minY, maxX - minX, maxY - minY);
    } else {
      const step = 96;
      const gx0 = Math.floor(minX / step) * step;
      const gy0 = Math.floor(minY / step) * step;
      ctx.strokeStyle = theme.gridColor;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = gx0; x <= maxX; x += step) { ctx.moveTo(x, minY); ctx.lineTo(x, maxY); }
      for (let y = gy0; y <= maxY; y += step) { ctx.moveTo(minX, y); ctx.lineTo(maxX, y); }
      ctx.stroke();
    }

    // 中央祭壇符文陣
    const cx = arenaW / 2;
    const cy = arenaH / 2;
    ctx.save();
    ctx.strokeStyle = theme.runeColor;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(cx, cy, 178, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([12, 10]);
    ctx.beginPath();
    ctx.arc(cx, cy, 290, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    // 場地邊界光壁
    ctx.strokeStyle = "rgba(234, 179, 8, 0.45)";
    ctx.lineWidth = 6;
    ctx.strokeRect(14, 14, arenaW - 28, arenaH - 28);
  }

  _renderDecals(ctx, run) {
    for (const d of run.decals) {
      ctx.save();
      ctx.globalAlpha = Math.max(0, d.life / d.maxLife) * 0.72;
      ctx.fillStyle = d.color;
      ctx.beginPath();
      ctx.arc(d.x, d.y, d.radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  _renderAmbientMotes(ctx, w, h, ambientType) {
    const colorMap = {
      snow: "#bae6fd",
      ember: "#fb923c",
      lightning: "#c4b5fd",
      sand: "#fcd34d",
      ash: "#fdba74",
      petal: "#fda4af",
      sulfur: "#5eead4",
      void: "#e879f9",
    };
    const fillCol = colorMap[ambientType] || "#bae6fd";
    ctx.save();
    for (const m of this.ambientMotes) {
      ctx.globalAlpha = m.alpha;
      ctx.fillStyle = fillCol;
      ctx.beginPath();
      ctx.arc(m.x * w, m.y * h, m.size, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  _renderAmbientPreview(ctx, cx, cy, data, haloColor = "rgba(234, 179, 8, 0.65)") {
    const radii = data.vessels.combatRules.orbitLayerRadii;
    const t = this.ambientTime;
    ctx.save();
    for (const [layer, r] of Object.entries(radii)) {
      ctx.strokeStyle = layer === "inner" ? "rgba(16,185,129,0.34)" : layer === "mid" ? "rgba(56,189,248,0.3)" : "rgba(245,158,11,0.28)";
      ctx.setLineDash([7, 9]);
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();

    const innerDef = data.maps.skills.get("eastern_bagua_inner");
    const midDef = data.maps.skills.get("norse_mjolnir_orbit");
    const outerDef = data.maps.skills.get("eastern_feijian_outer");
    if (innerDef) {
      for (let i = 0; i < 3; i++) {
        const a = -t * 1.45 + (Math.PI * 2 * i) / 3;
        this._drawOrbitGlyph(ctx, innerDef, cx + Math.cos(a) * radii.inner, cy + Math.sin(a) * radii.inner, a, 21);
      }
    }
    if (midDef) {
      for (let i = 0; i < 2; i++) {
        const a = t * 1.05 + (Math.PI * 2 * i) / 2;
        this._drawOrbitGlyph(ctx, midDef, cx + Math.cos(a) * radii.mid, cy + Math.sin(a) * radii.mid, a, 24);
      }
    }
    if (outerDef) {
      for (let i = 0; i < 4; i++) {
        const a = t * 0.72 + (Math.PI * 2 * i) / 4;
        this._drawOrbitGlyph(ctx, outerDef, cx + Math.cos(a) * radii.outer, cy + Math.sin(a) * radii.outer, a, 26);
      }
    }
    this._renderProtagonist(ctx, cx, cy, t * 0.25, false, t * 4, false, data, haloColor);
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
    ctx.lineWidth = 1.2;
    for (const layer of layersPresent) {
      const r = (radii[layer] || radii.mid) * areaMult;
      ctx.strokeStyle = layer === "inner" ? "rgba(16,185,129,0.28)" : layer === "mid" ? "rgba(56,189,248,0.24)" : "rgba(245,158,11,0.22)";
      ctx.beginPath();
      ctx.arc(run.player.x, run.player.y, r, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  _renderProtagonist(ctx, x, y, facing, invuln, walkPhase, slowed, data, haloColor = "rgba(234, 179, 8, 0.65)") {
    const img = this.assets?.get(data.vessels.protagonist.sprite);
    ctx.save();
    ctx.translate(x, y);

    // 地面陰影與導體光環
    ctx.fillStyle = "rgba(0, 0, 0, 0.48)";
    ctx.beginPath();
    ctx.ellipse(0, 20, 20, 9, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = slowed ? "#67e8f9" : haloColor;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.ellipse(0, 18, 24, 11, 0, 0, Math.PI * 2);
    ctx.stroke();

    if (invuln && Math.floor(this.ambientTime * 20) % 2 === 0) ctx.globalAlpha = 0.55;

    const bob = Math.sin(walkPhase || 0) * 2.6;
    const flipX = Math.cos(facing) < -0.15 ? -1 : 1;

    if (img) {
      ctx.scale(flipX, 1);
      ctx.drawImage(img, -34, -44 + bob, 68, 68);
    } else {
      ctx.rotate(facing);
      ctx.fillStyle = data.vessels.protagonist.visual.cloakColor;
      ctx.beginPath();
      ctx.moveTo(14, 0);
      ctx.lineTo(-14, -13);
      ctx.lineTo(-9, 0);
      ctx.lineTo(-14, 13);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = data.vessels.protagonist.visual.accentColor;
      ctx.beginPath();
      ctx.arc(0, 0, 9, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  _renderShrines(ctx, run, data) {
    const shSprite = data.realms.worldEvents?.shrines?.sprite;
    const img = this.assets?.get(shSprite);
    for (const sh of run.shrines) {
      ctx.save();
      ctx.translate(sh.x, sh.y);
      ctx.globalAlpha = sh.used ? Math.max(0, sh.fade) : 1;

      const pulse = 1 + Math.sin(this.ambientTime * 4) * 0.1;
      ctx.strokeStyle = sh.color;
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.ellipse(0, 16, 36 * pulse, 16 * pulse, 0, 0, Math.PI * 2);
      ctx.stroke();

      if (img) {
        ctx.drawImage(img, -34, -52, 68, 68);
      } else {
        ctx.fillStyle = sh.color;
        ctx.beginPath();
        ctx.arc(0, -10, 18, 0, Math.PI * 2);
        ctx.fill();
      }
      if (!sh.used) {
        ctx.font = "bold 12px system-ui, sans-serif";
        ctx.textAlign = "center";
        ctx.fillStyle = "#020617";
        ctx.fillText(sh.shortLabel, 1, -56);
        ctx.fillStyle = sh.color;
        ctx.fillText(sh.shortLabel, 0, -57);
      }
      ctx.restore();
    }
  }

  _renderGoblins(ctx, run) {
    for (const gb of run.goblins) {
      const img = this.assets?.get(gb.sprite);
      ctx.save();
      ctx.translate(gb.x, gb.y);

      // 金幣閃耀光環
      ctx.strokeStyle = "#facc15";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.ellipse(0, 16, 22, 10, 0, 0, Math.PI * 2);
      ctx.stroke();

      const flipX = gb.vx < -5 ? -1 : 1;
      const bob = Math.abs(Math.sin(this.ambientTime * 14)) * 4.5;
      if (gb.hitFlash > 0) ctx.filter = "brightness(2.2)";
      if (img) {
        ctx.scale(flipX, 1);
        ctx.drawImage(img, -30, -40 - bob, 60, 60);
      } else {
        ctx.fillStyle = "#facc15";
        ctx.beginPath();
        ctx.arc(0, 0, gb.radius, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.filter = "none";

      // 血條與逃跑倒數
      const bw = 46;
      ctx.fillStyle = "rgba(2, 6, 23, 0.85)";
      ctx.fillRect(-bw / 2, -46, bw, 5);
      ctx.fillStyle = "#facc15";
      ctx.fillRect(-bw / 2, -46, bw * clamp(gb.hp / gb.maxHp, 0, 1), 5);
      ctx.font = "bold 11px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.fillStyle = "#fde047";
      ctx.fillText(`寶藏 ${Math.ceil(gb.escapeTimer)}s`, 0, -51);
      ctx.restore();
    }
  }

  _renderActiveSkills(ctx, run, data, onlyPattern = null, treeRanks = null) {
    const player = run.player;
    for (const s of run.skills) {
      const def = data.maps.skills.get(s.id);
      if (!def) continue;
      if (onlyPattern && def.pattern !== onlyPattern) continue;
      const params = getEffectiveSkillParams(def, s.level, run.heroStats, data, treeRanks);

      if (def.pattern === "orbit") {
        // 殘影軌跡
        if (s.trails) {
          for (const tr of s.trails) {
            if (!tr || tr.length < 2) continue;
            ctx.save();
            ctx.strokeStyle = def.color;
            ctx.lineCap = "round";
            for (let k = 1; k < tr.length; k++) {
              const t = k / tr.length;
              ctx.globalAlpha = t * 0.42;
              ctx.lineWidth = 2 + t * 5.5;
              ctx.beginPath();
              ctx.moveTo(tr[k - 1].x, tr[k - 1].y);
              ctx.lineTo(tr[k].x, tr[k].y);
              ctx.stroke();
            }
            ctx.restore();
          }
        }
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
        ctx.globalAlpha = 0.36;
        ctx.lineWidth = params.width * 1.65;
        ctx.beginPath();
        ctx.moveTo(player.x, player.y);
        ctx.lineTo(endX, endY);
        ctx.stroke();

        ctx.globalAlpha = 0.96;
        ctx.strokeStyle = def.secondaryColor || "#ffffff";
        ctx.lineWidth = Math.max(4, params.width * 0.44);
        ctx.beginPath();
        ctx.moveTo(player.x, player.y);
        ctx.lineTo(endX, endY);
        ctx.stroke();

        // 側邊電弧
        ctx.strokeStyle = "#38bdf8";
        ctx.lineWidth = 2;
        ctx.beginPath();
        const segs = 7;
        for (let k = 0; k <= segs; k++) {
          const f = k / segs;
          const jitter = k === 0 || k === segs ? 0 : randomFloat(-10, 10);
          const px = player.x + (endX - player.x) * f - Math.sin(s.channelTargetAngle) * jitter;
          const py = player.y + (endY - player.y) * f + Math.cos(s.channelTargetAngle) * jitter;
          if (k === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.stroke();

        ctx.fillStyle = def.secondaryColor || "#ffffff";
        ctx.beginPath();
        ctx.arc(endX, endY, params.width * 0.58, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }
  }

  _drawOrbitGlyph(ctx, def, x, y, ang, radius) {
    const img = this.assets?.get(def.sprite);
    ctx.save();
    ctx.translate(x, y);
    ctx.shadowColor = def.color;
    ctx.shadowBlur = 12;

    const sz = radius * 2.15;
    if (img) {
      if (def.orbitLayer === "outer") ctx.rotate(ang + Math.PI / 2);
      else if (def.orbitLayer === "mid") ctx.rotate(ang * 2.5);
      else ctx.rotate(ang * 1.8);
      ctx.drawImage(img, -sz / 2, -sz / 2, sz, sz);
    } else {
      ctx.fillStyle = def.color;
      ctx.beginPath();
      ctx.arc(0, 0, radius * 0.72, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  _renderEffectsUnder(ctx, run) {
    for (const ef of run.effects) {
      const t = 1 - ef.life / ef.maxLife;
      ctx.save();
      if (ef.type === "burst_ring") {
        const curR = ef.radius * (0.28 + 0.72 * t);
        ctx.globalAlpha = (1 - t) * (ef.isEcho ? 0.58 : 0.88);
        ctx.strokeStyle = ef.color;
        ctx.lineWidth = ef.isEcho ? 4.5 : 8;
        ctx.beginPath();
        ctx.arc(ef.x, ef.y, curR, 0, Math.PI * 2);
        ctx.stroke();
        if (ef.petals > 0) {
          ctx.fillStyle = ef.secondaryColor || ef.color;
          for (let i = 0; i < ef.petals; i++) {
            const a = (Math.PI * 2 * i) / ef.petals + t * 1.25;
            const px = ef.x + Math.cos(a) * curR * 0.85;
            const py = ef.y + Math.sin(a) * curR * 0.85;
            ctx.beginPath();
            ctx.ellipse(px, py, 16, 7.5, a, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      } else if (ef.type === "bolt") {
        ctx.globalAlpha = 1 - t;
        ctx.strokeStyle = ef.secondaryColor || "#ffffff";
        ctx.lineWidth = 4.5;
        ctx.beginPath();
        ctx.moveTo(ef.x + randomFloat(-12, 12), ef.y - 210);
        ctx.lineTo(ef.x + randomFloat(-18, 18), ef.y - 115);
        ctx.lineTo(ef.x + randomFloat(-12, 12), ef.y - 48);
        ctx.lineTo(ef.x, ef.y);
        ctx.stroke();
        ctx.strokeStyle = ef.color;
        ctx.lineWidth = 2.8;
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
      ctx.fillStyle = tg.slowPct ? "rgba(103, 232, 249, 0.14)" : "rgba(244, 63, 94, 0.14)";
      ctx.strokeStyle = tg.color || "rgba(244, 63, 94, 0.85)";
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.arc(tg.x, tg.y, tg.radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = tg.slowPct ? "rgba(103, 232, 249, 0.25)" : "rgba(244, 63, 94, 0.28)";
      ctx.beginPath();
      ctx.arc(tg.x, tg.y, tg.radius * p, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  _renderEnemies(ctx, run) {
    for (const e of run.enemies) {
      const img = this.assets?.get(e.sprite);
      ctx.save();
      ctx.translate(e.x, e.y);

      if (e.chargeState === "windup") {
        ctx.strokeStyle = "rgba(244, 63, 94, 0.8)";
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(e.chargeDirX * 145, e.chargeDirY * 145);
        ctx.stroke();
      } else if (e.ai === "exploder" && e.explodeState === "windup") {
        const expR = e.tpl?.explodeRadius || 84;
        const pct = 1 - Math.max(0, e.explodeTimer) / Math.max(0.1, e.tpl?.explodeWindup || 0.65);
        ctx.fillStyle = "rgba(249, 115, 22, 0.16)";
        ctx.strokeStyle = "#fb923c";
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.arc(0, 0, expR, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = "rgba(251, 146, 60, 0.34)";
        ctx.beginPath();
        ctx.arc(0, 0, expR * pct, 0, Math.PI * 2);
        ctx.fill();
      }

      // 陰影
      ctx.fillStyle = "rgba(0, 0, 0, 0.44)";
      ctx.beginPath();
      ctx.ellipse(0, e.radius * 0.8, e.radius * 1.05, e.radius * 0.42, 0, 0, Math.PI * 2);
      ctx.fill();

      // 精英、首領雙環光環與柔和底色暈光
      if (e.isBoss) {
        const tierColor = e.isMiniBoss ? "#fbbf24" : e.isSubBoss ? "#fb923c" : (e.outlineColor || "#e879f9");
        const pulse = 1 + Math.sin(this.ambientTime * 4.2 + e.walkPhase) * 0.08;
        const grad = ctx.createRadialGradient(0, -e.radius * 0.1, e.radius * 0.2, 0, -e.radius * 0.1, e.radius * 1.9);
        grad.addColorStop(0, `${e.tintColor || tierColor}55`);
        grad.addColorStop(1, "rgba(0,0,0,0)");
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(0, -e.radius * 0.1, e.radius * 1.9, 0, Math.PI * 2);
        ctx.fill();

        ctx.strokeStyle = tierColor;
        ctx.lineWidth = e.isMiniBoss ? 2.8 : 3.6;
        ctx.globalAlpha = 0.85;
        ctx.beginPath();
        ctx.ellipse(0, e.radius * 0.68, e.radius * 1.32 * pulse, e.radius * 0.56 * pulse, 0, 0, Math.PI * 2);
        ctx.stroke();

        ctx.strokeStyle = e.outlineColor || tierColor;
        ctx.lineWidth = 1.8;
        ctx.globalAlpha = 0.58;
        ctx.setLineDash([7, 5]);
        ctx.beginPath();
        ctx.ellipse(0, e.radius * 0.68, e.radius * 1.56, e.radius * 0.66, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.globalAlpha = 1;
      } else if (e.isElite || e.tintColor) {
        ctx.strokeStyle = e.isElite ? e.outlineColor : e.tintColor;
        ctx.lineWidth = e.isElite ? 2.2 : 1.5;
        ctx.globalAlpha = e.isElite ? 0.78 : 0.42;
        ctx.beginPath();
        ctx.ellipse(0, e.radius * 0.68, e.radius * 1.28, e.radius * 0.54, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.globalAlpha = 1;
      }

      const flipX = e.vx < -4 ? -1 : 1;
      const bob = Math.sin(e.walkPhase || 0) * (e.isBoss ? 3 : 2);
      const drawSize = e.radius * (e.isBoss ? 3.05 : 3.25);

      if (img) {
        if (e.hitFlash > 0) ctx.filter = "brightness(2.4)";
        else if (e.ai === "exploder" && e.explodeState === "windup") ctx.filter = "brightness(1.8) saturate(1.8)";
        ctx.scale(flipX, 1);
        ctx.drawImage(img, -drawSize / 2, -drawSize * 0.58 + bob, drawSize, drawSize);
        ctx.scale(flipX, 1);
        ctx.filter = "none";
      } else {
        ctx.fillStyle = e.hitFlash > 0 ? "#ffffff" : e.color;
        ctx.strokeStyle = e.outlineColor;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(0, 0, e.radius, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }

      // 首領階層王冠徽記與護盾弧
      if (e.isBoss) {
        if (e.shield > 0 && e.maxShield > 0) {
          ctx.strokeStyle = "rgba(96, 165, 250, 0.78)";
          ctx.lineWidth = 3.2;
          ctx.beginPath();
          ctx.arc(0, -e.radius * 0.08, e.radius * 1.18, 0, Math.PI * 2);
          ctx.stroke();
        }
        const cy = -drawSize * 0.58 - 4 + bob;
        const crownCol = e.isMiniBoss ? "#fbbf24" : e.isSubBoss ? "#fb923c" : "#fde047";
        ctx.fillStyle = crownCol;
        ctx.strokeStyle = "#020617";
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        if (e.isMiniBoss) {
          // 3-spike crown for mini-boss
          ctx.moveTo(-11, cy + 4);
          ctx.lineTo(-12, cy - 6);
          ctx.lineTo(-5, cy - 1);
          ctx.lineTo(0, cy - 9);
          ctx.lineTo(5, cy - 1);
          ctx.lineTo(12, cy - 6);
          ctx.lineTo(11, cy + 4);
        } else if (e.isSubBoss) {
          // Horned crown for sub-boss
          ctx.moveTo(-14, cy + 4);
          ctx.lineTo(-17, cy - 11);
          ctx.lineTo(-8, cy - 2);
          ctx.lineTo(0, cy - 12);
          ctx.lineTo(8, cy - 2);
          ctx.lineTo(17, cy - 11);
          ctx.lineTo(14, cy + 4);
        } else {
          // 5-spike royal crown for final boss
          ctx.moveTo(-16, cy + 5);
          ctx.lineTo(-18, cy - 8);
          ctx.lineTo(-11, cy - 1);
          ctx.lineTo(-7, cy - 11);
          ctx.lineTo(-3, cy - 2);
          ctx.lineTo(0, cy - 15);
          ctx.lineTo(3, cy - 2);
          ctx.lineTo(7, cy - 11);
          ctx.lineTo(11, cy - 1);
          ctx.lineTo(18, cy - 8);
          ctx.lineTo(16, cy + 5);
        }
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }

      if (e.burnTimer > 0) {
        ctx.strokeStyle = "#fb923c";
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.arc(0, -e.radius * 0.1, e.radius * 0.95, 0, Math.PI * 2);
        ctx.stroke();
      }

      // 血條 + 奧術護盾條 + 多詞綴精英標籤
      if ((e.hp < e.maxHp || e.shield > 0 || e.isElite) && !e.isBoss) {
        const bw = Math.max(32, e.radius * 2.1);
        const topY = -drawSize * 0.58 - 6;
        const affixList = Array.isArray(e.affixes) && e.affixes.length > 0 ? e.affixes : e.affix ? [e.affix] : [];
        if (e.isElite && affixList.length > 0) {
          const labelTxt = affixList.map((a) => a.label).join("・");
          ctx.font = "bold 10px system-ui, sans-serif";
          ctx.textAlign = "center";
          ctx.fillStyle = "#020617";
          ctx.fillText(labelTxt, 1, topY - 4);
          ctx.fillStyle = affixList[0].color || "#facc15";
          ctx.fillText(labelTxt, 0, topY - 5);
        }
        ctx.fillStyle = "rgba(2, 6, 23, 0.85)";
        ctx.fillRect(-bw / 2, topY, bw, 4.5);
        ctx.fillStyle = e.isElite ? "#facc15" : "#f43f5e";
        ctx.fillRect(-bw / 2, topY, bw * clamp(e.hp / e.maxHp, 0, 1), 4.5);
        if (e.shield > 0 && e.maxShield > 0) {
          ctx.fillStyle = "#60a5fa";
          ctx.fillRect(-bw / 2, topY - 3, bw * clamp(e.shield / e.maxShield, 0, 1), 2.5);
        }
      }
      ctx.restore();
    }
  }

  _renderDrops(ctx, run, data) {
    for (const gem of run.xpGems) {
      ctx.save();
      ctx.shadowColor = gem.color;
      ctx.shadowBlur = 7;
      ctx.fillStyle = gem.color;
      ctx.beginPath();
      ctx.moveTo(gem.x, gem.y - gem.radius);
      ctx.lineTo(gem.x + gem.radius * 0.78, gem.y);
      ctx.lineTo(gem.x, gem.y + gem.radius);
      ctx.lineTo(gem.x - gem.radius * 0.78, gem.y);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    for (const d of run.worldDrops) {
      const bobY = Math.sin(d.bob) * 3;
      let color = "#cbd5e1";
      let pillarHeight = 0;
      if (d.type === "gold") color = "#fbbf24";
      else if (d.type === "potion") color = "#4ade80";
      else if (d.type === "currency") {
        color = data.maps.currencies.get(d.currencyId)?.color || "#38bdf8";
        pillarHeight = 30;
      } else if (d.type === "rune") {
        const rDef = data.maps.runes?.get(d.runeId);
        color = rDef?.color || "#fbbf24";
        pillarHeight = (rDef?.tier || 1) >= 4 ? 124 : (rDef?.tier || 1) >= 3 ? 96 : 64;
      } else if (d.type === "charm") {
        color = d.charm?.color || "#818cf8";
        pillarHeight = 62;
      } else if (d.type === "equipment") {
        color = data.treasure.rarities[d.item.rarity]?.color || "#cbd5e1";
        pillarHeight =
          d.item.rarity === "mythic" ? 130 :
          d.item.rarity === "runeword" ? 122 :
          d.item.rarity === "set" ? 108 :
          d.item.rarity === "crafted" ? 92 :
          d.item.rarity === "rare" ? 76 :
          d.item.rarity === "magic" ? 44 : 22;
      }

      if (pillarHeight > 0) {
        const g = ctx.createLinearGradient(d.x, d.y, d.x, d.y - pillarHeight);
        g.addColorStop(0, color);
        g.addColorStop(1, "rgba(0,0,0,0)");
        ctx.save();
        const isM = d.type === "equipment" && (d.item.rarity === "mythic" || d.item.rarity === "runeword");
        const isS = (d.type === "equipment" && d.item.rarity === "set") || (d.type === "rune" && (d.tier || 1) >= 3);
        ctx.globalAlpha = isM ? 0.9 : isS ? 0.8 : 0.54;
        ctx.fillStyle = g;
        const pw = isM ? 12 : isS ? 9 : 6;
        ctx.fillRect(d.x - pw / 2, d.y - pillarHeight, pw, pillarHeight);
        ctx.restore();
      }

      ctx.fillStyle = color;
      ctx.beginPath();
      if (d.type === "rune") {
        ctx.moveTo(d.x, d.y + bobY - 8);
        ctx.lineTo(d.x + 7, d.y + bobY);
        ctx.lineTo(d.x, d.y + bobY + 8);
        ctx.lineTo(d.x - 7, d.y + bobY);
        ctx.closePath();
      } else {
        ctx.arc(d.x, d.y + bobY, d.type === "equipment" || d.type === "charm" ? 7 : 4.8, 0, Math.PI * 2);
      }
      ctx.fill();
    }
  }

  _renderEdgeMarkers(ctx, w, h, camX, camY, z, run, data) {
    const pad = 28;
    const drawMarker = (tx, ty, color, label) => {
      const sx = (tx - camX) * z + w / 2;
      const sy = (ty - camY) * z + h / 2;
      if (sx > 18 && sx < w - 18 && sy > 18 && sy < h - 18) return;
      const ang = Math.atan2(sy - h / 2, sx - w / 2);
      const ex = clamp(sx, pad, w - pad);
      const ey = clamp(sy, pad + 38, h - pad - 48);
      ctx.save();
      ctx.translate(ex, ey);
      ctx.rotate(ang);
      ctx.fillStyle = color;
      ctx.strokeStyle = "#020617";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(10, 0);
      ctx.lineTo(-7, -7);
      ctx.lineTo(-4, 0);
      ctx.lineTo(-7, 7);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
      if (label) {
        ctx.save();
        ctx.font = "bold 10px system-ui, sans-serif";
        ctx.textAlign = "center";
        ctx.fillStyle = color;
        ctx.fillText(label, ex, ey + 17);
        ctx.restore();
      }
    };

    if (run.bossIdRef) {
      const b = run.enemies.find((e) => e.id === run.bossIdRef);
      if (b) {
        const bCol = b.isMiniBoss ? "#fbbf24" : b.isSubBoss ? "#fb923c" : "#fb7185";
        const bLbl = b.isMiniBoss ? "小王" : b.isSubBoss ? "副王" : "大王";
        drawMarker(b.x, b.y, bCol, bLbl);
      }
    }
    const wave = run.wave;
    const stragglerCap = data.realms.waveConfig?.stragglerArrowThreshold ?? 6;
    if (wave?.phase === "WAVE_COMBAT" && wave.waveSpawned >= wave.waveMobQuota && run.enemies.length > 0 && run.enemies.length <= stragglerCap) {
      for (const e of run.enemies) {
        drawMarker(e.x, e.y, "#f87171", "殘怪");
      }
    }
    for (const gb of run.goblins) drawMarker(gb.x, gb.y, "#facc15", "哥布林");
    for (const sh of run.shrines) {
      if (!sh.used) drawMarker(sh.x, sh.y, sh.color, sh.shortLabel);
    }
    for (const d of run.worldDrops) {
      if (d.type === "equipment" && d.item?.rarity === "mythic") {
        drawMarker(d.x, d.y, data.treasure.rarities.mythic.color, "神話");
      } else if (d.type === "equipment" && d.item?.rarity === "set") {
        drawMarker(d.x, d.y, data.treasure.rarities.set?.color || "#4ade80", "套裝");
      } else if (d.type === "rune" && (d.tier || 1) >= 3) {
        const rDef = data.maps.runes?.get(d.runeId);
        drawMarker(d.x, d.y, rDef?.color || "#fbbf24", "符文");
      }
    }
  }

  _renderMercenary(ctx, run) {
    const m = run.merc;
    if (!m || !m.alive) return;
    const img = this.assets?.get(m.model?.sprite);
    const col = m.model?.color || "#38bdf8";
    ctx.save();
    ctx.translate(m.x, m.y);

    // 陰影與光環圈
    ctx.fillStyle = "rgba(0, 0, 0, 0.42)";
    ctx.beginPath();
    ctx.ellipse(0, 18, 17, 7, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = col;
    ctx.lineWidth = 1.8;
    ctx.globalAlpha = 0.72 + Math.sin(this.ambientTime * 4) * 0.16;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.ellipse(0, 16, 22, 10, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;

    const bob = Math.sin(m.walkPhase || 0) * 2.2;
    const flipX = Math.cos(m.facing) < -0.15 ? -1 : 1;
    if (m.hitFlash > 0) ctx.filter = "brightness(2.2)";
    if (img) {
      ctx.scale(flipX, 1);
      ctx.drawImage(img, -28, -38 + bob, 56, 56);
      ctx.scale(flipX, 1);
    } else {
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(0, 0, 15, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.filter = "none";

    // 傭兵血條
    const bw = 38;
    const topY = -44;
    ctx.fillStyle = "rgba(2, 6, 23, 0.85)";
    ctx.fillRect(-bw / 2, topY, bw, 4.5);
    ctx.fillStyle = col;
    ctx.fillRect(-bw / 2, topY, bw * clamp(m.hp / Math.max(1, m.maxHp), 0, 1), 4.5);
    ctx.restore();
  }

  _renderProjectiles(ctx, run) {
    for (const p of run.enemyProjectiles) {
      ctx.save();
      ctx.shadowColor = p.color;
      ctx.shadowBlur = 8;
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.restore();
    }
    for (const mp of run.mercProjectiles || []) {
      ctx.save();
      ctx.shadowColor = mp.color;
      ctx.shadowBlur = 10;
      ctx.fillStyle = mp.color;
      ctx.beginPath();
      ctx.arc(mp.x, mp.y, mp.radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#fef9c3";
      ctx.beginPath();
      ctx.arc(mp.x, mp.y, Math.max(2, mp.radius * 0.45), 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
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
      ctx.font = ft.isCrit ? "900 17px system-ui, sans-serif" : "bold 13px system-ui, sans-serif";
      ctx.fillStyle = "#020617";
      ctx.fillText(ft.text, ft.x + 1.2, ft.y + 1.2);
      ctx.fillStyle = ft.color;
      ctx.fillText(ft.text, ft.x, ft.y);
    }
    ctx.restore();
  }
}

export { applyLevelUpChoice };
