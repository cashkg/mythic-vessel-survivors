/**
 * Canvas 戰鬥與繪圖引擎（v1.0）：
 * - AI/精靈貼圖渲染（主角、怪物、首領、寶藏哥布林、神龕祭壇、環繞神兵）、無縫石磚地板與環境雪/餘燼。
 * - 打擊感：螢幕微震、地面焦痕/霜紋貼花、武器殘影軌跡、Web Audio 音效聯動。
 * - 精英詞綴（疾速、奧術護盾、寒冰環、嗜血、召雷）與場地事件（4 種神龕增益、逃跑寶藏哥布林）。
 * - 響應式鏡頭縮放（手機拉遠視野）與畫面外方向指示標（首領 / 哥布林 / 神龕 / 神話掉落）。
 */

import { createSunderCharm } from "./charms.js";
import { evaluateItemFilter } from "./filter.js";
import {
  applyIsoGroundTransform,
  computeZoneProgress,
  generateRealmProps,
  getAdvanceVector,
  getArenaSize,
  screenInputToWorld,
  worldDirToIsoAngle,
  worldFacingToIsoFlipX,
  worldToIsoOffset,
  worldToIsoScreen,
  worldVelToIsoFlipX,
} from "./iso.js";
import { generateUid, getRunecraftKind, isRunecraftItem, randomFloat, randomInt, rollTreasureClass, weightedPick } from "./loot.js";
import { recordBossKill, recordRunDamage, recordWaveMark, sampleRunTelemetryDps } from "./onlinePrep.js";
import { addCoreGauge, getTreePassiveSum, getTreePassiveValue, grantHeroShield, hasTreePassiveFlag, onCoreEvent, setIndianStance, updatePantheonCore } from "./pantheonCore.js";
import { rollRuneDrop } from "./runes.js";
import { applyLevelUpChoice, buildLevelUpChoices, computeHeroStats, getActiveCharacter, getEffectiveSkillParams, grantCharacterXp } from "./state.js";

import {
  computeActorTransform,
  drawBossBeamImpact,
  drawBossImpact,
  drawBossProjectile,
  drawBossTelegraph,
  drawEnemyStatusOverlays,
  drawGoldenLotusAura,
  drawMultiOrbitWeapon,
  drawPantheonBurst,
  drawPantheonChannelBeam,
  drawPantheonCoreAura,
  drawPantheonDashLane,
  drawPantheonDomainDetail,
  drawPantheonTether,
  drawStylizedAlly,
  drawStylizedProjectile,
  drawStylizedSkyBolt,
  getVfxProfile,
  inferProjectileShape,
  pushAfterimage,
  pushHitSpark,
  pushSlashArc,
  renderAfterimages,
  renderHitSparks,
  renderSlashArcs,
  resolveBossVfxTheme,
  triggerActorAnim,
  updateActorAnim,
  updateAfterimages,
  updateHitSparks,
  updateSlashArcs,
} from "./vfx.js";

const WUXING_TO_ELEMENT = { gold: "physical", wood: "lightning", water: "cold", fire: "fire", earth: "holy" };
const ALCHEMY_TO_ELEMENT = { sulfur: "fire", mercury: "cold", salt: "physical" };
const SHIKI_TO_ELEMENT = { yuki: "cold", kitsune: "fire", fox: "fire", oni: "physical", tengu: "lightning", komainu: "holy" };
const DAMAGE_ELEMENT_KEYS = ["physical", "lightning", "cold", "fire", "holy", "shadow"];

function resolveDamageElement(skillDef, options = {}, fallback = "physical") {
  if (options?.element) return options.element;
  if (options?.alchemyElement && ALCHEMY_TO_ELEMENT[options.alchemyElement]) return ALCHEMY_TO_ELEMENT[options.alchemyElement];
  if (options?.wuxingElement && WUXING_TO_ELEMENT[options.wuxingElement]) return WUXING_TO_ELEMENT[options.wuxingElement];
  if (skillDef?.element) {
    const el = skillDef.element;
    if (el === "dynamic_wuxing") return WUXING_TO_ELEMENT[skillDef.base?.wuxingElement || options?.wuxingElement] || "fire";
    if (el === "dynamic_alchemy") return ALCHEMY_TO_ELEMENT[skillDef.base?.alchemyElement || options?.alchemyElement] || "fire";
    if (el === "dynamic_shikigami") {
      const ut = String(skillDef.base?.unitType || "");
      for (const [k, v] of Object.entries(SHIKI_TO_ELEMENT)) {
        if (ut.includes(k)) return v;
      }
      return "physical";
    }
    return el;
  }
  return fallback;
}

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
  const se = run.heroStats?.specialEffects || {};
  const needsShield = (se.potionShieldRestorePct || 0) > 0 && (run.player.shield || 0) < run.heroStats.maxHp * 0.45 * (1 + (se.maxShieldBonusPct || 0));
  if (run.player.hp >= run.heroStats.maxHp && !needsShield) return false;

  const healBonusMult = 1 + (se.potionHealBonusPct || 0);
  const heal = Math.round((run.heroStats.maxHp * pCfg.healPct + pCfg.flatHeal) * healBonusMult);
  run.player.hp = Math.min(run.heroStats.maxHp, run.player.hp + heal);
  if ((se.potionShieldRestorePct || 0) > 0) {
    grantHeroShield(run, run.heroStats.maxHp * se.potionShieldRestorePct, null, 0.9);
  }
  if (run.merc?.alive && run.merc.hp < run.merc.maxHp) {
    const splashPct = appState.data.mercenaries?.potionSplashHealPct ?? 0.45;
    const mHeal = Math.round(run.merc.maxHp * splashPct * healBonusMult);
    run.merc.hp = Math.min(run.merc.maxHp, run.merc.hp + mHeal);
    pushFloatingText(run, run.merc.x, run.merc.y - 26, `+${mHeal}`, "#7dd3fc", false, appState.data);
  }
  run.potion.charges -= 1;
  const cdMult = Math.max(0.35, 1 - (se.potionCdReduction || 0));
  run.potion.cooldownTimer = pCfg.cooldownSeconds * cdMult;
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
    floatY: -18,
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
    this.moveControlMode = "mouse_follow";
    this.mouseMove = {
      active: false,
      pointerId: null,
      clientX: 0,
      clientY: 0,
    };

    this._onPotionHotkey = null;
    this._onTogglePause = null;
    this._onToggleLiveReport = null;
    this._boundKeyDown = this._handleKeyDown.bind(this);
    this._boundKeyUp = this._handleKeyUp.bind(this);
    this._boundPointerDown = this._handlePointerDown.bind(this);
    this._boundPointerMove = this._handlePointerMove.bind(this);
    this._boundPointerUp = this._handlePointerUp.bind(this);
    this._boundResize = this.resize.bind(this);
    this._boundBlur = () => this.clearInputs();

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

  setMoveControlMode(mode) {
    this.moveControlMode = mode === "joystick" ? "joystick" : "mouse_follow";
    if (this.moveControlMode !== "mouse_follow") {
      this.mouseMove.active = false;
      this.mouseMove.pointerId = null;
    }
  }

  clearInputs() {
    this.keys.clear();
    this.joystick.active = false;
    this.joystick.pointerId = null;
    this.joystick.dx = 0;
    this.joystick.dy = 0;
    this.mouseMove.active = false;
    this.mouseMove.pointerId = null;
  }

  attachInputs() {
    window.addEventListener("resize", this._boundResize);
    window.addEventListener("keydown", this._boundKeyDown, { passive: false });
    window.addEventListener("keyup", this._boundKeyUp);
    window.addEventListener("blur", this._boundBlur);
    this.canvas.addEventListener("pointerdown", this._boundPointerDown);
    window.addEventListener("pointermove", this._boundPointerMove);
    window.addEventListener("pointerup", this._boundPointerUp);
    window.addEventListener("pointercancel", this._boundPointerUp);
  }

  destroy() {
    window.removeEventListener("resize", this._boundResize);
    window.removeEventListener("keydown", this._boundKeyDown);
    window.removeEventListener("keyup", this._boundKeyUp);
    window.removeEventListener("blur", this._boundBlur);
    this.canvas.removeEventListener("pointerdown", this._boundPointerDown);
    window.removeEventListener("pointermove", this._boundPointerMove);
    window.removeEventListener("pointerup", this._boundPointerUp);
    window.removeEventListener("pointercancel", this._boundPointerUp);
  }

  resize() {
    const rect = this.canvas.parentElement?.getBoundingClientRect();
    this.width = Math.max(320, Math.round(rect?.width || window.innerWidth));
    this.height = Math.max(240, Math.round(rect?.height || window.innerHeight));
    const isMobile =
      this.width <= 960 ||
      this.height <= 540 ||
      Boolean(globalThis.matchMedia?.("(pointer: coarse)")?.matches);
    this.dpr = Math.min(isMobile ? 1.25 : 2, window.devicePixelRatio || 1);
    this.canvas.width = Math.round(this.width * this.dpr);
    this.canvas.height = Math.round(this.height * this.dpr);
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this._canvasRect = this.canvas.getBoundingClientRect?.() || rect || null;
    this._vignetteCache = null;

    const cam = this.data.vessels.camera || {};
    const baseH = cam.referenceHeight || 800;
    const minS = cam.minHeightScale ?? 0.46;
    const maxS = cam.maxHeightScale ?? 1.15;
    const hScale = clamp(this.height / baseH, minS, maxS);
    const wScale = this.width < 600 ? clamp(this.width / 600, 0.56, 1) : 1;
    this.zoom = Number(((cam.desktopZoom ?? 0.9) * Math.min(hScale, wScale)).toFixed(4));
  }

  _handleKeyDown(ev) {
    this.audio?.unlock();
    const code = ev.code;
    if (code === "Escape" && typeof this._onTogglePause === "function") {
      ev.preventDefault();
      this._onTogglePause();
      return;
    }
    const tag = ev.target?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    if (code === "Tab" && typeof this._onToggleLiveReport === "function") {
      if (this._onToggleLiveReport(ev)) {
        ev.preventDefault();
        return;
      }
    }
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
    if (ev.pointerType === "mouse" && ev.button !== 0) return;
    if (ev.pointerType === "mouse" && this.moveControlMode === "mouse_follow") {
      this._canvasRect = this.canvas?.getBoundingClientRect?.() || this._canvasRect;
      this.mouseMove.active = true;
      this.mouseMove.pointerId = ev.pointerId;
      this.mouseMove.clientX = ev.clientX;
      this.mouseMove.clientY = ev.clientY;
      this.joystick.active = false;
      this.joystick.pointerId = null;
      return;
    }
    if (this.joystick.active) return;
    this.joystick.active = true;
    this.joystick.pointerId = ev.pointerId;
    this.joystick.originX = ev.clientX;
    this.joystick.originY = ev.clientY;
    this.joystick.dx = 0;
    this.joystick.dy = 0;
  }

  _handlePointerMove(ev) {
    if (this.mouseMove.active && ev.pointerId === this.mouseMove.pointerId) {
      this.mouseMove.clientX = ev.clientX;
      this.mouseMove.clientY = ev.clientY;
      return;
    }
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
    if (this.mouseMove.active && ev.pointerId === this.mouseMove.pointerId) {
      this.mouseMove.active = false;
      this.mouseMove.pointerId = null;
    }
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

    if (x === 0 && y === 0 && this.mouseMove.active) {
      const rect = this._canvasRect;
      const cx = rect ? rect.left + rect.width * 0.5 : this.width * 0.5;
      const cy = rect ? rect.top + rect.height * 0.5 : this.height * 0.5;
      const dx = this.mouseMove.clientX - cx;
      const dy = this.mouseMove.clientY - cy;
      const dist = Math.hypot(dx, dy);
      if (dist > 16) {
        x = dx / dist;
        y = dy / dist;
      }
    }

    if (this.joystick.active) {
      const jLen = Math.hypot(this.joystick.dx, this.joystick.dy);
      if (jLen > 6) {
        x += this.joystick.dx / this.joystick.maxRadius;
        y += this.joystick.dy / this.joystick.maxRadius;
      }
    }

    const len = Math.hypot(x, y);
    if (len <= 0.01) return { x: 0, y: 0, active: false };
    const worldVec = screenInputToWorld(x / Math.max(1, len), y / Math.max(1, len));
    return { x: worldVec.x, y: worldVec.y, active: true };
  }

  addShake(run, amount, quality = null) {
    if (!run) return;
    const mult = quality === "low" ? 0.45 : quality === "high" ? 1.2 : 1.0;
    const maxShake = this.data.vessels.camera?.maxShake ?? 14;
    run.shakeMag = Math.min(maxShake, Math.max(run.shakeMag || 0, amount * mult));
  }

  addHitstop(run, duration, quality = "standard") {
    if (!run || quality === "low") return;
    if ((run.hitstopCooldown || 0) > 0) return;
    const dur = clamp(duration, 0, 0.065);
    if (dur <= 0) return;
    run.hitstopTimer = Math.max(run.hitstopTimer || 0, dur);
    run.hitstopCooldown = 0.28;
  }

  _pushText(run, x, y, text, color = "#fde047", isCrit = false) {
    if (!run || !this.data) return;
    pushFloatingText(run, x, y, text, color, isCrit, this.data);
  }

  _updateAutoVfxScale(appState, dt) {
    const vfxCfg = appState?.persistent?.shared?.vfx;
    if (vfxCfg?.autoScale === false) {
      appState._effectiveVfxQuality = null;
      this._emaDt = 0;
      this._lowFpsHold = 0;
      this._highFpsHold = 0;
      return;
    }
    if (!(dt > 0 && dt < 0.25)) return;
    this._emaDt = this._emaDt ? this._emaDt * 0.92 + dt * 0.08 : dt;
    const order = ["high", "standard", "low"];
    const cfgQ = order.includes(vfxCfg?.quality) ? vfxCfg.quality : "standard";
    const cfgIdx = order.indexOf(cfgQ);
    const curQ = order.includes(appState._effectiveVfxQuality) ? appState._effectiveVfxQuality : cfgQ;
    const curIdx = order.indexOf(curQ);

    if (this._emaDt > 0.024) {
      this._highFpsHold = 0;
      this._lowFpsHold = (this._lowFpsHold || 0) + dt;
      if (this._lowFpsHold >= 1.1) {
        this._lowFpsHold = 0;
        if (curIdx < order.length - 1) {
          appState._effectiveVfxQuality = order[curIdx + 1];
        }
      }
    } else if (this._emaDt < 0.0178) {
      this._lowFpsHold = 0;
      this._highFpsHold = (this._highFpsHold || 0) + dt;
      if (this._highFpsHold >= 4.0) {
        this._highFpsHold = 0;
        if (curIdx > cfgIdx) {
          const nextIdx = curIdx - 1;
          appState._effectiveVfxQuality = nextIdx <= cfgIdx ? null : order[nextIdx];
        }
      }
    } else {
      this._lowFpsHold = 0;
      this._highFpsHold = 0;
    }
  }

  update(appState, rawDt, botMove, callbacks = {}) {
    const rules = appState.data.vessels.combatRules;
    const dt = Math.min(rules.maxFrameDt, Math.max(0, rawDt));
    this.ambientTime += dt;

    // 依八大神域類型更新螢幕空間環境粒子物理（雪／餘燼／雷／砂／灰／櫻／硫／星淵）
    const stageRef = appState.run?.stage || appState.data.maps.stages.get(getActiveCharacter(appState.persistent)?.selectedStageId) || appState.data.maps.stageOrder[0];
    const ambType = stageRef?.theme?.ambientType || "snow";
    for (const m of this.ambientMotes) {
      if (ambType === "ember") {
        m.y -= m.speed * 1.15 * dt;
        m.x += (m.drift * 0.8 + Math.sin(this.ambientTime * 2.1 + m.phase) * 0.018) * dt;
      } else if (ambType === "sulfur") {
        m.y -= m.speed * 0.65 * dt;
        m.x += Math.sin(this.ambientTime * 1.4 + m.phase) * 0.016 * dt;
      } else if (ambType === "void") {
        m.y -= m.speed * 0.42 * dt;
        m.x += (m.drift * 0.5 + Math.cos(this.ambientTime * 1.1 + m.phase) * 0.012) * dt;
      } else if (ambType === "sand") {
        m.x += (m.speed * 2.25 + 0.06) * dt;
        m.y += (m.speed * 0.28 + Math.sin(this.ambientTime * 2.4 + m.phase) * 0.01) * dt;
      } else if (ambType === "lightning") {
        m.x += (m.speed * 1.55 + 0.04) * dt;
        m.y += (m.speed * 2.35 + 0.05) * dt;
      } else if (ambType === "petal") {
        m.y += m.speed * 0.82 * dt;
        m.x += (m.drift * 1.1 + Math.sin(this.ambientTime * 1.9 + m.phase) * 0.032) * dt;
      } else if (ambType === "ash") {
        m.y += m.speed * 0.58 * dt;
        m.x += (m.drift * 0.9 + Math.sin(this.ambientTime * 1.5 + m.phase) * 0.022) * dt;
      } else {
        m.y += m.speed * dt;
        m.x += (m.drift + Math.sin(this.ambientTime * 1.3 + m.phase) * 0.012) * dt;
      }
      if (m.y > 1.05) m.y = -0.05;
      if (m.y < -0.05) m.y = 1.05;
      if (m.x > 1.05) m.x = -0.05;
      if (m.x < -0.05) m.x = 1.05;
    }

    if (appState.state !== "PLAYING" || !appState.run) {
      return;
    }

    const run = appState.run;
    const player = run.player;

    // 螢幕震動與頓幀冷卻持續衰減（頓幀凍結主模擬但維持微震與畫面更新）
    if (run.shakeMag > 0) {
      const decay = appState.data.vessels.camera?.shakeDecay ?? 28;
      run.shakeMag = Math.max(0, run.shakeMag - decay * dt);
    }
    if (run.hitstopCooldown > 0) {
      run.hitstopCooldown = Math.max(0, run.hitstopCooldown - dt);
    }
    if (run.hitstopTimer > 0) {
      run.hitstopTimer = Math.max(0, run.hitstopTimer - dt);
      return;
    }

    run.elapsed += dt;
    this._updateAutoVfxScale(appState, dt);

    // 神龕增益計時 & 寒冰減速計時
    sampleRunTelemetryDps(run, dt);
    if (run.telemetry) {
      if (run.telemetry._dpsWindowTimer > 0.15) {
        run.liveDps = Math.round(run.telemetry._dpsWindowDmg / run.telemetry._dpsWindowTimer);
      } else if (run.elapsed > 0.25) {
        run.liveDps = Math.round((run.damageDealt || 0) / run.elapsed);
      }
    }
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
    if (run.timeSlowTimer > 0) {
      run.timeSlowTimer = Math.max(0, run.timeSlowTimer - dt);
      if (run.timeSlowTimer === 0) run.timeSlowPct = 0;
    }

    // 八大神系核心機制與八族血脈微天賦更新
    if (updatePantheonCore(this, appState, dt, callbacks)) {
      buffsChanged = true;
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
          x: clamp(player.x + Math.cos(offsetAng) * offsetDist, 48, (run.arenaWidth || rules.arenaWidth) - 48),
          y: clamp(player.y + Math.sin(offsetAng) * offsetDist, 48, (run.arenaHeight || rules.arenaHeight) - 48),
          radius: 78,
          timer: 0.95,
          duration: 0.95,
          damage: 55 * (run.stage.dmgScale || 1),
          color: tempestAffix.color || "#facc15",
        });
      }
    }

    const heroStats = run.heroStats;
    const se = heroStats.specialEffects || {};

    // 生命回復與冷卻（含晨曦提燈 & 蒼穹永恆神甲）
    let passiveRegen = heroStats.hpRegen || 0;
    if ((se.lowHpRegenPct || 0) > 0 && player.hp < heroStats.maxHp * 0.5) {
      passiveRegen += heroStats.maxHp * se.lowHpRegenPct;
    }
    if ((se.eternalHpRegenPct || 0) > 0) {
      passiveRegen += heroStats.maxHp * se.eternalHpRegenPct;
    }
    if (passiveRegen > 0 && player.hp < heroStats.maxHp) {
      player.hp = Math.min(heroStats.maxHp, player.hp + passiveRegen * dt);
    }
    if (player.invulnTimer > 0) player.invulnTimer = Math.max(0, player.invulnTimer - dt);
    if (player.contactCooldown > 0) player.contactCooldown = Math.max(0, player.contactCooldown - dt);
    if (player.valkyrieFatalCd > 0) player.valkyrieFatalCd = Math.max(0, player.valkyrieFatalCd - dt);
    if (player.celestialHasteTimer > 0) {
      player.celestialHasteTimer = Math.max(0, player.celestialHasteTimer - dt);
      if (player.celestialHasteTimer === 0) run.heroStats = computeHeroStats(appState.persistent, run, appState.data);
    }
    if (run.potion.cooldownTimer > 0) run.potion.cooldownTimer = Math.max(0, run.potion.cooldownTimer - dt);

    // 移動（手動優先於掛機）
    const manual = this.getManualMoveVector();
    const move = manual.active ? manual : botMove || { x: 0, y: 0 };
    player.vx = move.x * heroStats.moveSpeed;
    player.vy = move.y * heroStats.moveSpeed;
    player.x = clamp(player.x + player.vx * dt, 36, (run.arenaWidth || rules.arenaWidth) - 36);
    player.y = clamp(player.y + player.vy * dt, 36, (run.arenaHeight || rules.arenaHeight) - 36);
    const zoneProg = computeZoneProgress(
      player.x,
      player.y,
      run.arenaWidth || rules.arenaWidth,
      run.arenaHeight || rules.arenaHeight,
      getAdvanceVector(run.stage)
    );
    run.currentZoneKey = zoneProg.zoneKey;
    const spd = Math.hypot(move.x, move.y);
    if (spd > 0.1) {
      player.facing = Math.atan2(move.y, move.x);
      player.walkPhase += dt * 11;
      if (se.voyagerMovingShield) {
        player.voyagerShieldHold = 2.0;
        grantHeroShield(run, heroStats.maxHp * 0.025 * dt, null, 0.25);
      }
    } else if (player.voyagerShieldHold > 0) {
      player.voyagerShieldHold = Math.max(0, player.voyagerShieldHold - dt);
    }

    // 暗金週期特效：星火吊墜、冰環護戒、穹光聖環
    if ((se.sparkPendantInterval || 0) > 0) {
      player.sparkPendantTimer = (player.sparkPendantTimer ?? se.sparkPendantInterval) - dt;
      if (player.sparkPendantTimer <= 0) {
        player.sparkPendantTimer = se.sparkPendantInterval;
        const nearby = run.enemies.filter((e) => e && e.hp > 0 && Math.hypot(e.x - player.x, e.y - player.y) <= 260).slice(0, 3);
        const sparkDmg = Math.max(18, 28 * (1 + (heroStats.damagePct || 0)));
        for (const e of nearby) {
          run.effects.push({ type: "bolt", x: e.x, y: e.y, radius: 36, color: "#38bdf8", secondaryColor: "#fef08a", life: 0.24, maxLife: 0.24 });
          this._dealDamage(appState, e, sparkDmg, heroStats.critChance, player.x, player.y, 40, "#38bdf8", callbacks, {
            element: "lightning", skipCoreEvent: true, skipProc: true,
            sourceKey: "spark_pendant", sourceLabel: "星火吊墜雷擊",
          });
        }
      }
    }
    if ((se.frostLoopInterval || 0) > 0) {
      player.frostLoopTimer = (player.frostLoopTimer ?? se.frostLoopInterval) - dt;
      if (player.frostLoopTimer <= 0) {
        player.frostLoopTimer = se.frostLoopInterval;
        const ringR = 145;
        run.effects.push({ type: "burst_ring", x: player.x, y: player.y, radius: ringR, color: "#67e8f9", secondaryColor: "#e0f2fe", life: 0.36, maxLife: 0.36 });
        const frostDmg = Math.max(10, 16 * (1 + (heroStats.damagePct || 0)));
        for (let i = run.enemies.length - 1; i >= 0; i--) {
          const e = run.enemies[i];
          if (!e || e.hp <= 0) continue;
          if (Math.hypot(e.x - player.x, e.y - player.y) <= ringR + e.radius) {
            this._dealDamage(appState, e, frostDmg, heroStats.critChance, player.x, player.y, 50, "#67e8f9", callbacks, {
              element: "cold", slowPct: 0.35, slowDuration: 2.8, skipCoreEvent: true, skipProc: true,
              sourceKey: "frost_loop", sourceLabel: "冰環護戒霜爆",
            });
          }
        }
      }
    }
    if ((se.radiantArmorShredAura || 0) > 0) {
      player.radiantAuraTimer = (player.radiantAuraTimer ?? 0.8) - dt;
      if (player.radiantAuraTimer <= 0) {
        player.radiantAuraTimer = 1.0;
        const auraR = 230;
        for (const e of run.enemies) {
          if (!e || e.hp <= 0) continue;
          if (Math.hypot(e.x - player.x, e.y - player.y) <= auraR + e.radius) {
            e.armorShredPct = Math.max(e.armorShredPct || 0, se.radiantArmorShredAura);
            e.armorShredTimer = Math.max(e.armorShredTimer || 0, run.elapsed + 2.5);
          }
        }
      }
    }

    // 生怪、首領與世界事件（神龕 / 寶藏哥布林）
    this._updateSpawner(run, dt, appState.data, callbacks);
    this._updateWorldEvents(appState, dt, callbacks);

    // 技能增益、延遲寒潮與完整 9 大多模態戰鬥引擎
    this._updateSkillBuffs(appState, dt, callbacks);
    this._updateDelayedBursts(appState, dt, callbacks);
    this._updateWeaponAttack(appState, dt, callbacks);
    this._updateSkills(appState, dt, callbacks);
    this._updateEchoQueue(appState, dt, callbacks);
    this._updatePlayerProjectiles(appState, dt, callbacks);
    this._updateDomains(appState, dt, callbacks);
    this._updateAllies(appState, dt, callbacks);
    this._updateTethers(appState, dt, callbacks);
    this._updateInkMarks(appState, dt, callbacks);
    this._updateElixirs(appState, dt, callbacks);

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
    updateActorAnim(run.player.anim, dt);
    updateActorAnim(run.merc?.anim, dt);
    updateAfterimages(run, dt);
    updateSlashArcs(run, dt);
    updateHitSparks(run, dt);

    // 檢查升級
    if (run.pendingLevelUps > 0 && appState.state === "PLAYING") {
      run.pendingLevelUps -= 1;
      run.levelUpChoices = buildLevelUpChoices(run, appState.data, Math.random, appState.persistent);
      this.audio?.playLevelUp();
      callbacks.onLevelUp?.();
      return;
    }

    // 檢查死亡（天使不滅聖約免死）
    if (player.hp <= 0 && appState.state === "PLAYING") {
      const saveCheck = onCoreEvent(this, appState, "fatal_check", {}, callbacks);
      if (!saveCheck?.saved) {
        player.hp = 0;
        this.audio?.playGameOver();
        callbacks.onGameOver?.();
        return;
      }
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
        const x = clamp(player.x + Math.cos(ang) * dist, 110, (run.arenaWidth || rules.arenaWidth) - 110);
        const y = clamp(player.y + Math.sin(ang) * dist, 110, (run.arenaHeight || rules.arenaHeight) - 110);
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
        const gbMult = Math.max(0.4, 1 - (run.heroStats?.specialEffects?.goblinIntervalReduction || 0));
        run.goblinTimer = (gbCfg.spawnInterval || 34) * gbMult;
        const ang = randomFloat(0, Math.PI * 2);
        const dist = 330;
        const x = clamp(player.x + Math.cos(ang) * dist, 100, (run.arenaWidth || rules.arenaWidth) - 100);
        const y = clamp(player.y + Math.sin(ang) * dist, 100, (run.arenaHeight || rules.arenaHeight) - 100);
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
      if (!e || e.hp <= 0) continue;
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
        wave.immunityStallActive = false;
        wave.immunityStallElements = [];
        if (run.enemies.length >= stage.maxActiveEnemies) return;
        run.spawnTimer -= dt;
        if (run.spawnTimer <= 0) {
          const baseStart = waveCfg.spawnIntervalStart ?? stage.spawnIntervalStart ?? 0.12;
          const baseEnd = waveCfg.spawnIntervalEnd ?? stage.spawnIntervalEnd ?? 0.08;
          const waveFrac = wave.totalWaves > 1 ? (wave.currentWave - 1) / (wave.totalWaves - 1) : 0;
          const interval = baseStart + (baseEnd - baseStart) * waveFrac;
          run.spawnTimer = Math.max(0.06, interval);
          const batchMin = waveCfg.spawnBatchMin ?? 3;
          const batchMax = waveCfg.spawnBatchMax ?? 5;
          const batchSize = randomInt(batchMin, batchMax);
          let room = Math.min(batchSize, wave.waveMobQuota - wave.waveSpawned, stage.maxActiveEnemies - run.enemies.length);
          while (room > 0) {
            const picked = weightedPick(stage.enemyPool, (e) => e.weight);
            if (!picked) break;
            const isElite = Math.random() < stage.eliteChance;
            if (isElite && room >= 2 && Math.random() < (stage.eliteSquadChance || 0)) {
              const squadSize = Math.min(room, waveCfg.eliteSquadSize || 3);
              const rules = data.vessels.combatRules;
              const ang = randomFloat(0, Math.PI * 2);
              const dist = randomFloat(320, 440);
              const cx = clamp(run.player.x + Math.cos(ang) * dist, 72, (run.arenaWidth || rules.arenaWidth) - 72);
              const cy = clamp(run.player.y + Math.sin(ang) * dist, 72, (run.arenaHeight || rules.arenaHeight) - 72);
              const sharedImm = (stage.immuneChance || 0) > 0 && Math.random() < stage.immuneChance
                ? DAMAGE_ELEMENT_KEYS[randomInt(0, DAMAGE_ELEMENT_KEYS.length - 1)]
                : null;
              for (let s = 0; s < squadSize; s++) {
                const sa = (Math.PI * 2 * s) / squadSize + randomFloat(-0.2, 0.2);
                const sx = clamp(cx + Math.cos(sa) * 36, 48, (run.arenaWidth || rules.arenaWidth) - 48);
                const sy = clamp(cy + Math.sin(sa) * 36, 48, (run.arenaHeight || rules.arenaHeight) - 48);
                const spawned = this._spawnEnemy(picked.id, run, data, true, false, { x: sx, y: sy }, {
                  isWaveMob: true, isEscort: false, immuneElementOverride: sharedImm, forceNoImmune: sharedImm === null,
                });
                if (spawned) {
                  wave.waveSpawned += 1;
                  room -= 1;
                } else {
                  room -= 1;
                }
              }
            } else {
              const spawned = this._spawnEnemy(picked.id, run, data, isElite, false, null, { isWaveMob: true, isEscort: false });
              if (spawned) wave.waveSpawned += 1;
              room -= 1;
            }
          }
        }
      } else if (run.enemies.length > 0) {
        // 防卡波提醒：若只剩免疫精英且 15s 無有效傷害，顯示非阻塞提醒
        const allImmune = run.enemies.every((e) => Boolean(e.immuneElement));
        const stallThreshold = waveCfg.immunityStallSeconds ?? 15;
        if (allImmune && (run.elapsed - (wave.lastEffectiveDamageTs || 0)) >= stallThreshold) {
          wave.immunityStallActive = true;
          wave.immunityStallElements = [...new Set(run.enemies.map((e) => e.immuneElement))];
        } else {
          wave.immunityStallActive = false;
          wave.immunityStallElements = [];
        }
      } else if (run.enemies.length === 0) {
        wave.immunityStallActive = false;
        wave.immunityStallElements = [];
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
          recordWaveMark(run, wave.currentWave);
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
      x = clamp(posOverride.x, 48, (run.arenaWidth || rules.arenaWidth) - 48);
      y = clamp(posOverride.y, 48, (run.arenaHeight || rules.arenaHeight) - 48);
    } else {
      const ang = randomFloat(0, Math.PI * 2);
      const spawnDist = isBoss ? 340 : randomFloat(320, 460);
      x = clamp(run.player.x + Math.cos(ang) * spawnDist, 48, (run.arenaWidth || rules.arenaWidth) - 48);
      y = clamp(run.player.y + Math.sin(ang) * spawnDist, 48, (run.arenaHeight || rules.arenaHeight) - 48);
    }

    const waveCfg = data.realms.waveConfig || {};
    const isNormalMob = !isElite && !isBoss;
    const hordeHpMult = isNormalMob ? (waveCfg.hordeMobHpMult ?? 0.65) : 1.0;
    const xpMultLocal = isNormalMob ? (waveCfg.hordeMobXpMult ?? 0.15) : 1.0;
    const dropMultLocal = isNormalMob ? (waveCfg.hordeMobDropMult ?? 0.22) : 1.0;

    const hpMult = stageScale * waveScale * (isElite ? eliteCfg.hpMultiplier : 1) * hordeHpMult;
    const dmgMult = dmgScale * (isElite ? eliteCfg.damageMultiplier : 1);
    let spdMult = spdScale * (isElite ? eliteCfg.speedMultiplier : 1);
    const radMult = isElite ? eliteCfg.radiusMultiplier : 1;
    const xpMult = xpScale * (isElite ? eliteCfg.xpMultiplier : 1);

    let immuneElement = null;
    if (isElite && !isBoss) {
      if (opts.immuneElementOverride) {
        immuneElement = opts.immuneElementOverride;
      } else if (!opts.forceNoImmune && (run.stage.immuneChance || 0) > 0 && Math.random() < run.stage.immuneChance) {
        immuneElement = DAMAGE_ELEMENT_KEYS[randomInt(0, DAMAGE_ELEMENT_KEYS.length - 1)];
      }
    }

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
    const immMeta = immuneElement ? data.maps?.damageElements?.get(immuneElement) : null;
    const affixLabel = affixes.length > 0 ? `[${affixes.map((a) => a.label).join("・")}${immMeta ? `・${immMeta.immuneLabel}` : ""}] ` : "精英・";

    const resolvedTcId = isMiniBoss
      ? (run.stage.miniBossTcId || `tc_miniboss_t${run.stage.tier || 1}`)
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
      spriteAnims: tpl.spriteAnims || null,
      animState: "idle",
      animTime: randomFloat(0, 0.4),
      tintColor: tpl.tintColor || null,
      x,
      y,
      vx: 0,
      vy: 0,
      kx: 0,
      ky: 0,
      hp: Math.max(1, Math.round(tpl.hp * hpMult)),
      maxHp: Math.max(1, Math.round(tpl.hp * hpMult)),
      shield,
      maxShield,
      affix,
      affixes,
      affixTimers: {},
      affixTimer: affix?.cooldown ? affix.cooldown * 0.65 : 3.5,
      damage: Math.round(tpl.damage * dmgMult),
      speed: tpl.speed * spdMult,
      radius: tpl.radius * radMult,
      xp: Math.max(1, Math.round(tpl.xp * xpMult)),
      xpMultLocal,
      dropMultLocal,
      immuneElement,
      lastImmuneTextTs: -99,
      weakenedPct: 0,
      weakenedTimer: 0,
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
      signatureTimer: tpl.bossTier === "final" ? 5.2 : 999,
      signatureBurstQueue: [],
      tpl,
    };
    run.enemies.push(enemy);
    return enemy;
  }

  _pushSkillBuff(run, buff) {
    if (!run) return;
    if (!Array.isArray(run.skillBuffs)) run.skillBuffs = [];
    const idx = run.skillBuffs.findIndex((b) => b.id === buff.id);
    if (idx !== -1) run.skillBuffs[idx] = { ...run.skillBuffs[idx], ...buff };
    else run.skillBuffs.push({ ...buff });
  }

  _updateSkillBuffs(appState, dt, callbacks) {
    const run = appState.run;
    const player = run?.player;
    if (!run || !player) return;
    if (player.scarabCounterCd > 0) player.scarabCounterCd = Math.max(0, player.scarabCounterCd - dt);
    if (player.frostShatterCd > 0) player.frostShatterCd = Math.max(0, player.frostShatterCd - dt);
    if (player.critHealIcd > 0) player.critHealIcd = Math.max(0, player.critHealIcd - dt);

    if (Array.isArray(run.skillBuffs) && run.skillBuffs.length > 0) {
      for (let i = run.skillBuffs.length - 1; i >= 0; i--) {
        const bf = run.skillBuffs[i];
        bf.timer -= dt;
        if (bf.pulseEvery > 0) {
          bf._pulseTimer = (bf._pulseTimer ?? bf.pulseEvery) - dt;
          if (bf._pulseTimer <= 0) {
            bf._pulseTimer = bf.pulseEvery;
            const pDmg = (bf.pulseDmg || 68) * (1 + (run.heroStats?.damagePct || 0));
            const pRad = bf.pulseRadius || 230;
            const colors = ["#fde047", "#e2e8f0", "#f97316"];
            const col = colors[(bf._pulseIdx = ((bf._pulseIdx || 0) + 1) % 3)];
            run.effects.push({ type: "burst_ring", x: player.x, y: player.y, radius: pRad, color: col, secondaryColor: "#2dd4bf", pantheon: "indian", life: 0.4, maxLife: 0.4 });
            for (let j = run.enemies.length - 1; j >= 0; j--) {
              const e = run.enemies[j];
              if (!e || e.hp <= 0) continue;
              if (Math.hypot(e.x - player.x, e.y - player.y) <= pRad + e.radius) {
                this._dealDamage(appState, e, pDmg, run.heroStats.critChance + 0.12, player.x, player.y, 110, col, callbacks, {
                  skillId: bf.skillId || bf.id,
                  sourceKey: "stance_pulse", sourceLabel: "神系姿態脈衝",
                  skipCoreEvent: true,
                });
              }
            }
          }
        }
        if (bf.timer <= 0) run.skillBuffs.splice(i, 1);
      }
    }

    const auraParts = [];
    for (const dm of run.domains || []) {
      if ((dm.allyArmor > 0 || dm.allyRegen > 0 || dm.allyDamageRed > 0) && Math.hypot(player.x - dm.x, player.y - dm.y) <= dm.radius) {
        auraParts.push(dm.skillId || dm.id);
      }
    }
    const buffSig = `${(run.skillBuffs || []).map((b) => b.id).sort().join(",")}|${auraParts.sort().join(",")}`;
    if (buffSig !== run._lastBuffAuraSig) {
      run._lastBuffAuraSig = buffSig;
      run.heroStats = computeHeroStats(appState.persistent, run, appState.data);
    }
  }

  _updateDelayedBursts(appState, dt, callbacks) {
    const run = appState.run;
    if (!run?.delayedBursts?.length) return;
    const player = run.player;
    for (let i = run.delayedBursts.length - 1; i >= 0; i--) {
      const db = run.delayedBursts[i];
      db.delay -= dt;
      if (db.delay <= 0) {
        run.delayedBursts.splice(i, 1);
        const cx = db.x ?? player.x;
        const cy = db.y ?? player.y;
        const r = db.radius || 220;
        run.effects.push({
          type: "burst_ring",
          x: cx,
          y: cy,
          radius: r,
          color: db.color || "#7dd3fc",
          secondaryColor: db.secondaryColor || "#ffffff",
          pantheon: db.pantheon || "norse",
          life: 0.44,
          maxLife: 0.44,
        });
        for (let j = run.enemies.length - 1; j >= 0; j--) {
          const e = run.enemies[j];
          if (!e || e.hp <= 0) continue;
          if (Math.hypot(e.x - cx, e.y - cy) <= r + e.radius) {
            this._dealDamage(appState, e, db.damage || 60, db.critChance || 0.15, cx, cy, db.knockback || 130, db.color || "#7dd3fc", callbacks, {
              skillId: db.skillId || null,
              sourceKey: "delayed_burst", sourceLabel: "神系延遲爆破",
              element: db.element || "cold",
              freezeDuration: db.freezeDuration || 0,
              slowPct: db.slowPct || 0,
              slowDuration: 2.0,
            });
          }
        }
      }
    }
  }

  _spawnBonusRavenRune(run, enemy, data) {
    const dropCap = data?.vessels?.combatRules?.dropCap ?? 90;
    if (!run?.worldDrops || run.worldDrops.length >= dropCap) return;
    const runeId = rollRuneDrop(run.stage?.ilvl || 1, data);
    if (!runeId) return;
    const rDef = data.maps?.runes?.get(runeId);
    run.worldDrops.push({
      id: generateUid("drp"),
      x: enemy.x + randomFloat(-18, 18),
      y: enemy.y + randomFloat(-18, 18),
      life: 60,
      bob: randomFloat(0, Math.PI * 2),
      type: "rune",
      runeId,
      tier: rDef?.tier || 1,
      amount: 1,
    });
  }

  _findDensestEnemyCenter(run, radius = 160) {
    if (!run?.enemies?.length) return null;
    let best = null;
    let bestScore = -1;
    const rSq = radius * radius;
    const sample = run.enemies.slice(0, 48);
    for (const cand of sample) {
      if (!cand || cand.hp <= 0) continue;
      let score = 0;
      for (const other of run.enemies) {
        if (!other || other.hp <= 0) continue;
        if (distSq(cand.x, cand.y, other.x, other.y) <= rSq) {
          score += other.isBoss ? 4 : other.isElite ? 3 : 1;
        }
      }
      if (score > bestScore) {
        bestScore = score;
        best = cand;
      }
    }
    return best ? { x: best.x, y: best.y } : null;
  }

  _updateWeaponAttack(appState, dt, callbacks) {
    const run = appState.run;
    const player = run?.player;
    const wep = run?.heroStats?.weapon;
    if (!player || !wep) return;
    player.weaponTimer = (player.weaponTimer || 0) - dt;
    if (player.weaponTimer > 0) return;

    const searchR = Math.max(96, (wep.reach || 108) * 1.12);
    let target = this._findPriorityEnemy(run, searchR);
    if (!target && Array.isArray(run.goblins) && run.goblins.length > 0) {
      let bestD = searchR * searchR;
      for (const gb of run.goblins) {
        const dSq = distSq(player.x, player.y, gb.x, gb.y);
        if (dSq <= bestD) { bestD = dSq; target = gb; }
      }
    }
    if (!target) return;

    player.weaponTimer = Math.max(0.22, wep.attackInterval || 0.75);
    const aimAngle = Math.atan2(target.y - player.y, target.x - player.x);
    player.facing = aimAngle;
    const rawWepDmg = randomFloat(wep.effectiveMinDmg || 6, wep.effectiveMaxDmg || 12);
    const vfxProfile = getVfxProfile(appState, run);
    const pDef = appState.data.maps.pantheons.get(run.pantheonId);
    const wepColor = pDef?.color || "#38bdf8";
    const wepSec = pDef?.accentColor || "#fde68a";
    const critChance = run.heroStats?.critChance || 0.1;
    const wepMeta = {
      sourceKey: "weapon_attack",
      sourceLabel: `武器・${wep.name || "武器"}`,
      sourceKind: "weapon",
      isWeaponAttack: true,
      pantheon: run.pantheonId,
    };
    triggerActorAnim(player, "cast");

    const hitTargets = [];
    const behavior = wep.hitBehavior || "cleave";
    const reach = wep.reach || 108;
    const arcRad = ((wep.cleaveArc || 120) * Math.PI) / 180;
    const normalizeAng = (a) => {
      let d = a;
      while (d > Math.PI) d -= Math.PI * 2;
      while (d < -Math.PI) d += Math.PI * 2;
      return d;
    };

    if (behavior === "ranged_proj") {
      const shape = wep.name?.includes("輪") ? "chakram" : "arrow";
      const spd = shape === "chakram" ? 560 : 680;
      run.playerProjectiles.push({
        id: generateUid("wp"),
        x: player.x + Math.cos(aimAngle) * 18,
        y: player.y + Math.sin(aimAngle) * 18,
        vx: Math.cos(aimAngle) * spd,
        vy: Math.sin(aimAngle) * spd,
        speed: spd,
        radius: shape === "chakram" ? 13 : 10,
        life: Math.min(1.8, (reach + 120) / spd),
        damage: rawWepDmg,
        critChance,
        pierce: 2,
        bounces: 0,
        knockback: 45,
        hitSet: new Set(),
        color: wepColor,
        secondaryColor: wepSec,
        pantheon: run.pantheonId,
        shape,
        ...wepMeta,
      });
      pushSlashArc(run, player.x, player.y, aimAngle, 46, wepColor, wepSec, run.pantheonId, vfxProfile, {
        trailStyle: "cleave",
        cleaveArcDeg: 70,
        duration: 0.14,
      });
      hitTargets.push(target);
    } else if (behavior === "arcane_bolt") {
      const spd = 500;
      run.playerProjectiles.push({
        id: generateUid("wa"),
        x: player.x + Math.cos(aimAngle) * 16,
        y: player.y + Math.sin(aimAngle) * 16,
        vx: Math.cos(aimAngle) * spd,
        vy: Math.sin(aimAngle) * spd,
        speed: spd,
        radius: 11,
        life: Math.min(2.0, (reach + 140) / spd),
        damage: rawWepDmg * 1.05,
        critChance,
        homing: true,
        pierce: 0,
        bounces: 0,
        splashRadius: 58,
        splashRatio: 0.55,
        knockback: 35,
        hitSet: new Set(),
        color: wepColor,
        secondaryColor: "#ffffff",
        pantheon: run.pantheonId,
        shape: "orb",
        ...wepMeta,
      });
      hitTargets.push(target);
    } else if (behavior === "thrust") {
      const ex = player.x + Math.cos(aimAngle) * reach;
      const ey = player.y + Math.sin(aimAngle) * reach;
      pushSlashArc(run, player.x, player.y, aimAngle, reach, wepColor, "#ffffff", run.pantheonId, vfxProfile, {
        trailStyle: "thrust",
        duration: 0.2,
      });
      for (let i = run.enemies.length - 1; i >= 0; i--) {
        const e = run.enemies[i];
        if (!e || e.hp <= 0) continue;
        const r = 26 + e.radius;
        if (distToSegmentSq(e.x, e.y, player.x, player.y, ex, ey) <= r * r) {
          hitTargets.push(e);
          this._dealDamage(appState, e, rawWepDmg * 1.12, critChance, player.x, player.y, 70, wepColor, callbacks, {
            ...wepMeta,
            armorShred: 0.15,
          });
        }
      }
      for (let g = run.goblins.length - 1; g >= 0; g--) {
        const gb = run.goblins[g];
        const r = 26 + gb.radius;
        if (distToSegmentSq(gb.x, gb.y, player.x, player.y, ex, ey) <= r * r) {
          this._dealDamage(appState, gb, rawWepDmg * 1.12, critChance, player.x, player.y, 50, "#facc15", callbacks, wepMeta);
        }
      }
    } else if (behavior === "slam") {
      const cx = player.x + Math.cos(aimAngle) * reach * 0.52;
      const cy = player.y + Math.sin(aimAngle) * reach * 0.52;
      const blastR = reach * 0.62;
      pushSlashArc(run, player.x, player.y, aimAngle, reach, wepColor, wepSec, run.pantheonId, vfxProfile, {
        trailStyle: "slam",
        duration: 0.26,
      });
      pushDecal(run, cx, cy, blastR * 0.55, "rgba(250, 204, 21, 0.16)", "frost", appState.data);
      for (let i = run.enemies.length - 1; i >= 0; i--) {
        const e = run.enemies[i];
        if (!e || e.hp <= 0) continue;
        if (distSq(e.x, e.y, cx, cy) <= (blastR + e.radius) * (blastR + e.radius)) {
          hitTargets.push(e);
          this._dealDamage(appState, e, rawWepDmg * 1.15, critChance, cx, cy, 130, wepColor, callbacks, {
            ...wepMeta,
            slowPct: 0.4,
            slowDuration: 0.45,
          });
        }
      }
      for (let g = run.goblins.length - 1; g >= 0; g--) {
        const gb = run.goblins[g];
        if (distSq(gb.x, gb.y, cx, cy) <= (blastR + gb.radius) * (blastR + gb.radius)) {
          this._dealDamage(appState, gb, rawWepDmg * 1.15, critChance, cx, cy, 90, "#facc15", callbacks, wepMeta);
        }
      }
    } else {
      // cleave (blade / barehand)
      pushSlashArc(run, player.x, player.y, aimAngle, reach, wepColor, wepSec, run.pantheonId, vfxProfile, {
        trailStyle: "cleave",
        cleaveArcDeg: wep.cleaveArc || 120,
        duration: 0.2,
      });
      for (let i = run.enemies.length - 1; i >= 0; i--) {
        const e = run.enemies[i];
        if (!e || e.hp <= 0) continue;
        const maxD = reach + e.radius;
        if (distSq(player.x, player.y, e.x, e.y) <= maxD * maxD) {
          const ang = Math.atan2(e.y - player.y, e.x - player.x);
          if (Math.abs(normalizeAng(ang - aimAngle)) <= arcRad * 0.52) {
            hitTargets.push(e);
            this._dealDamage(appState, e, rawWepDmg, critChance, player.x, player.y, 75, wepColor, callbacks, wepMeta);
          }
        }
      }
      for (let g = run.goblins.length - 1; g >= 0; g--) {
        const gb = run.goblins[g];
        const maxD = reach + gb.radius;
        if (distSq(player.x, player.y, gb.x, gb.y) <= maxD * maxD) {
          const ang = Math.atan2(gb.y - player.y, gb.x - player.x);
          if (Math.abs(normalizeAng(ang - aimAngle)) <= arcRad * 0.52) {
            this._dealDamage(appState, gb, rawWepDmg, critChance, player.x, player.y, 55, "#facc15", callbacks, wepMeta);
          }
        }
      }
    }

    onCoreEvent(this, appState, "weapon_attack", {
      weapon: wep,
      angle: aimAngle,
      target,
      hitTargets,
      isMelee: behavior !== "ranged_proj" && behavior !== "arcane_bolt",
    }, callbacks);
  }

  _updateSkills(appState, dt, callbacks) {
    const run = appState.run;
    const data = appState.data;
    const player = run.player;
    const heroStats = run.heroStats;
    const activeChar = getActiveCharacter(appState.persistent);
    const treeRanks = activeChar?.treeRanks || null;

    for (const skillState of run.skills) {
      const def = data.maps.skills.get(skillState.id);
      if (!def) continue;
      const params = getEffectiveSkillParams(def, skillState.level, heroStats, data, treeRanks);

      // 印度聖獸法相強化（stanceBoost：garuda / elephant / lion / all_three）
      if (params.stanceBoost && run.core?.id === "seven_chakras") {
        const st = run.core.stance;
        if (st === params.stanceBoost || st === "all_three") {
          if (params.stanceBoost === "garuda") {
            params.damage = (params.damage || 0) * 1.30;
            params.critChance = Math.min(0.95, (params.critChance || 0) + 0.30);
          } else if (params.stanceBoost === "elephant") {
            params.radius = (params.radius || 140) * 1.35;
          } else if (params.stanceBoost === "lion") {
            params.cooldown = Math.max(0.35, (params.cooldown || 2.0) * 0.72);
            params.damage = (params.damage || 0) * 1.20;
          }
        }
      }

      if (def.pattern === "orbit") {
        skillState.angle += params.angularSpeed * dt;
        const trailMax = def.trailLength || 6;
        if (!skillState.trails) skillState.trails = [];

        // smartFaceBullets biases orbit angle slightly toward incoming projectiles
        let baseAngle = skillState.angle;
        if (params.smartFaceBullets && run.enemyProjectiles.length > 0) {
          let nearestEp = null;
          let minD = Infinity;
          for (const ep of run.enemyProjectiles) {
            const d = distSq(player.x, player.y, ep.x, ep.y);
            if (d < minD) { minD = d; nearestEp = ep; }
          }
          if (nearestEp && minD < 260 * 260) {
            baseAngle = Math.atan2(nearestEp.y - player.y, nearestEp.x - player.x);
          }
        }

        const rings = params.dualWheel ? 2 : 1;
        const totalNodes = params.count * rings;
        for (let rIdx = 0; rIdx < rings; rIdx++) {
          for (let i = 0; i < params.count; i++) {
            const tIdx = rIdx * params.count + i;
            const ang = rIdx === 0
              ? baseAngle + (Math.PI * 2 * i) / params.count
              : -baseAngle * 1.15 + (Math.PI * 2 * i) / params.count;
            const rx = rIdx === 1
              ? params.orbitRadius * 0.72
              : (params.elliptical || params.dualWheel ? params.orbitRadius * 1.18 : params.orbitRadius);
            const ry = rIdx === 1
              ? params.orbitRadius * 1.18
              : (params.elliptical || params.dualWheel ? params.orbitRadius * 0.72 : params.orbitRadius);
            const ox = player.x + Math.cos(ang) * rx;
            const oy = player.y + Math.sin(ang) * ry;
            const hitR = params.hitRadius;

            if (!skillState.trails[tIdx]) skillState.trails[tIdx] = [];
            skillState.trails[tIdx].push({ x: ox, y: oy });
            if (skillState.trails[tIdx].length > trailMax) skillState.trails[tIdx].shift();

            const multiVar = params.multiWeapons ? (i % 3) : -1;
            const critAddBase = multiVar === 0 ? 0.08 : 0;
            const kbMult = multiVar === 1 ? 1.25 : 1.0;
            const sbMult = multiVar === 2 ? Math.max(1.35, params.shieldBreakMult || 1) : (params.shieldBreakMult || 1);

            if (params.absorbProjectiles || params.reflectProjectiles) {
              const absBonus = def.id === "eastern_c3" && run.heroStats?.specialEffects?.diamondRingDoubleCap ? 30 : 14;
              const absR = hitR + absBonus;
              for (let p = run.enemyProjectiles.length - 1; p >= 0; p--) {
                const ep = run.enemyProjectiles[p];
                if (distSq(ox, oy, ep.x, ep.y) <= (absR + ep.radius) * (absR + ep.radius)) {
                  run.enemyProjectiles.splice(p, 1);
                  onCoreEvent(this, appState, "projectile_absorbed", {}, callbacks);
                  if (params.reflectProjectiles) {
                    const refAmp = def.id === "eastern_c3" && run.heroStats?.specialEffects?.diamondRingDoubleCap ? 1.5 : 1.0;
                    run.playerProjectiles.push({
                      id: generateUid("ref"),
                      skillId: def.id,
                      x: ep.x,
                      y: ep.y,
                      vx: -ep.vx * 1.3,
                      vy: -ep.vy * 1.3,
                      speed: Math.hypot(ep.vx, ep.vy) * 1.3,
                      radius: 10,
                      life: 1.4,
                      damage: params.damage * 1.25 * refAmp,
                      critChance: params.critChance,
                      pierce: 1,
                      bounces: 0,
                      hitSet: new Set(),
                      color: def.secondaryColor || "#ffffff",
                      secondaryColor: def.color,
                    });
                  }
                }
              }
            }

            // angelic_c4 幾何折射：光輪偶爾折射護盾給機械傭兵或自身
            if (def.pantheon === "angelic" && run.core && run.core.mercReflectIcd <= 0) {
              const refAmt = getTreePassiveSum(activeChar, data, "mercShieldReflect", heroStats);
              if (refAmt > 0) {
                run.core.mercReflectIcd = 1.5;
                if (run.merc?.alive) {
                  run.merc.shield = Math.min(run.merc.maxHp * 0.65, (run.merc.shield || 0) + refAmt);
                } else {
                  grantHeroShield(run, refAmt, callbacks, 0.85);
                }
              }
            }

            for (let j = run.enemies.length - 1; j >= 0; j--) {
              const enemy = run.enemies[j];
              if (!enemy || enemy.hp <= 0) continue;
              const minD = hitR + enemy.radius;
              if (distSq(ox, oy, enemy.x, enemy.y) <= minD * minD) {
                const lastHit = skillState.hitTimestamps.get(enemy.id) ?? -99;
                if (run.elapsed - lastHit >= params.hitCooldown) {
                  skillState.hitTimestamps.set(enemy.id, run.elapsed);
                  const critAdd = (params.critVsBlight && enemy.blightTimer > run.elapsed ? params.critVsBlight : 0) + critAddBase;
                  this._dealDamage(appState, enemy, params.damage, params.critChance + critAdd, ox, oy, (params.knockback || 0) * kbMult, def.color, callbacks, {
                    skillId: def.id,
                    element: resolveDamageElement(def, params),
                    shieldBreakMult: sbMult,
                    slowPct: params.slowPct,
                    slowDuration: params.slowDuration,
                    freezeDuration: params.freezeDuration,
                    burnDamagePerTick: params.burnDamagePerTick,
                    burnDuration: params.burnDuration,
                  });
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
                  this._dealDamage(appState, gb, params.damage, params.critChance + critAddBase, ox, oy, 60, "#facc15", callbacks, {
                    skillId: def.id,
                    element: resolveDamageElement(def, params),
                  });
                }
              }
            }
          }
        }
        skillState.trails.length = totalNodes;
        if (skillState.hitTimestamps.size > 90) {
          for (const [eid, ts] of skillState.hitTimestamps) {
            if (run.elapsed - ts > params.hitCooldown * 3) skillState.hitTimestamps.delete(eid);
          }
        }
      } else if (def.pattern === "burst") {
        skillState.cooldownTimer -= dt;
        if (skillState.cooldownTimer <= 0) {
          skillState.cooldownTimer = params.cooldown;
          skillState.castCount = (skillState.castCount || 0) + 1;
          this._applyChronoCdr(run, def.id);
          const amp = this._consumeNextCastAmp(run);
          const pMod = { ...params, damage: params.damage * amp, castCount: skillState.castCount };
          onCoreEvent(this, appState, "skill_cast", { coreCharge: params.coreCharge || 0, wuxingElement: params.wuxingElement }, callbacks);
          this._triggerBurst(appState, def, pMod, false, callbacks);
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
            const isTwin = Boolean(
              params.twinBeams ||
              (params.twinOnAscend && run.core?.id === "tribulation" && run.core.activeTimer > 0 && !run.core.safetyShieldActive)
            );
            const angles = isTwin ? [skillState.channelTargetAngle - 0.16, skillState.channelTargetAngle + 0.16] : [skillState.channelTargetAngle];
            let tickDmg = params.damagePerTick;
            if (params.consumeKarma && run.core?.karmaPool > 0) {
              tickDmg += run.core.karmaPool * 0.15;
              run.core.karmaPool = Math.max(0, run.core.karmaPool * 0.85);
            }
            for (const ang of angles) {
              const endX = player.x + Math.cos(ang) * params.range;
              const endY = player.y + Math.sin(ang) * params.range;
              for (let j = run.enemies.length - 1; j >= 0; j--) {
                const enemy = run.enemies[j];
                if (!enemy || enemy.hp <= 0) continue;
                const hitR = params.width * 0.5 + enemy.radius;
                if (distToSegmentSq(enemy.x, enemy.y, player.x, player.y, endX, endY) <= hitR * hitR) {
                  this._dealDamage(appState, enemy, tickDmg, params.critChance, player.x, player.y, params.knockback, def.color, callbacks, {
                    skillId: def.id,
                    element: resolveDamageElement(def, params),
                    shieldBreakMult: params.shieldBreakMult,
                    vulnerablePct: params.vulnerablePct,
                    leechPct: params.leechPct || 0,
                  });
                }
              }
              for (let g = run.goblins.length - 1; g >= 0; g--) {
                const gb = run.goblins[g];
                const hitR = params.width * 0.5 + gb.radius;
                if (distToSegmentSq(gb.x, gb.y, player.x, player.y, endX, endY) <= hitR * hitR) {
                  this._dealDamage(appState, gb, tickDmg, params.critChance, player.x, player.y, 15, "#facc15", callbacks, {
                    skillId: def.id,
                    element: resolveDamageElement(def, params),
                    leechPct: params.leechPct || 0,
                  });
                }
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
            triggerActorAnim(player.anim, "cast", skillState.channelTargetAngle, def.color, 0.24);
            onCoreEvent(this, appState, "skill_cast", { coreCharge: params.coreCharge || 0, wuxingElement: params.wuxingElement }, callbacks);
          }
        }
      } else if (def.pattern === "projectile") {
        skillState.cooldownTimer -= dt;
        if (skillState.cooldownTimer <= 0) {
          skillState.cooldownTimer = params.cooldown;
          this._applyChronoCdr(run, def.id);
          const amp = this._consumeNextCastAmp(run);
          onCoreEvent(this, appState, "skill_cast", { coreCharge: params.coreCharge || 0, wuxingElement: params.wuxingElement }, callbacks);
          this._triggerProjectile(appState, def, amp > 1 ? { ...params, damage: params.damage * amp } : params, callbacks);
        }
      } else if (def.pattern === "domain") {
        skillState.cooldownTimer -= dt;
        if (skillState.cooldownTimer <= 0) {
          skillState.cooldownTimer = params.cooldown;
          this._applyChronoCdr(run, def.id);
          const amp = this._consumeNextCastAmp(run);
          onCoreEvent(this, appState, "skill_cast", { coreCharge: params.coreCharge || 0, wuxingElement: params.wuxingElement }, callbacks);
          this._triggerDomain(appState, def, amp > 1 ? { ...params, damage: params.damage * amp } : params, callbacks);
        }
      } else if (def.pattern === "minion") {
        skillState.cooldownTimer -= dt;
        const aliveCount = run.allies.filter((a) => a.alive && a.skillId === def.id).length;
        if (skillState.cooldownTimer <= 0 || aliveCount === 0) {
          if (aliveCount < (params.count || 1)) {
            skillState.cooldownTimer = params.cooldown;
            this._applyChronoCdr(run, def.id);
            onCoreEvent(this, appState, "skill_cast", { coreCharge: params.coreCharge || 0 }, callbacks);
            this._triggerMinion(appState, def, params, callbacks);
          } else {
            skillState.cooldownTimer = 1.0;
          }
        }
      } else if (def.pattern === "dash_strike") {
        skillState.cooldownTimer -= dt;
        if (skillState.cooldownTimer <= 0) {
          skillState.cooldownTimer = params.cooldown;
          this._applyChronoCdr(run, def.id);
          const amp = this._consumeNextCastAmp(run);
          onCoreEvent(this, appState, "skill_cast", { coreCharge: params.coreCharge || 0, wuxingElement: params.wuxingElement }, callbacks);
          this._triggerDashStrike(appState, def, amp > 1 ? { ...params, damage: params.damage * amp } : params, callbacks);
        }
      } else if (def.pattern === "tether") {
        skillState.cooldownTimer -= dt;
        if (skillState.cooldownTimer <= 0) {
          skillState.cooldownTimer = params.cooldown;
          this._applyChronoCdr(run, def.id);
          onCoreEvent(this, appState, "skill_cast", { coreCharge: params.coreCharge || 0 }, callbacks);
          this._triggerTether(appState, def, params, callbacks);
        }
      } else if (def.pattern === "buff") {
        skillState.cooldownTimer -= dt;
        if (skillState.cooldownTimer <= 0) {
          skillState.cooldownTimer = params.cooldown;
          this._applyChronoCdr(run, def.id);
          onCoreEvent(this, appState, "skill_cast", { coreCharge: params.coreCharge || 0, wuxingElement: params.wuxingElement }, callbacks);
          this._triggerBuff(appState, def, params, callbacks);
        }
      }
    }
  }

  _consumeNextCastAmp(run) {
    if (run.core?.nextCastAmp) {
      run.core.nextCastAmp = false;
      return 1.15;
    }
    return 1;
  }

  _triggerProjectile(appState, def, params, callbacks) {
    const run = appState.run;
    const player = run.player;
    const count = Math.max(1, params.count || 1);
    const target = params.prioritizeBoss
      ? run.enemies.find((e) => e.isBoss) || this._findPriorityEnemy(run, 680)
      : this._findPriorityEnemy(run, 640);
    const baseAng = target ? Math.atan2(target.y - player.y, target.x - player.x) : player.facing || 0;
    triggerActorAnim(player.anim, "shoot", baseAng, def.color, 0.2);
    const projShape = inferProjectileShape(def.id, params);
    const spread = count > 1 ? Math.min(1.8, (params.arcCone ? 0.65 : 0.24 * (count - 1))) : 0;

    if (run.playerProjectiles.length > 90) {
      run.playerProjectiles.splice(0, run.playerProjectiles.length - 90);
    }

    for (let i = 0; i < count; i++) {
      const ang = count === 1 ? baseAng : baseAng - spread / 2 + (spread * i) / (count - 1);
      const speed = params.speed || 500;
      run.playerProjectiles.push({
        id: generateUid("pp"),
        skillId: def.id,
        pantheon: def.pantheon,
        shape: projShape,
        element: resolveDamageElement(def, params),
        x: player.x + Math.cos(ang) * 14,
        y: player.y + Math.sin(ang) * 14,
        vx: Math.cos(ang) * speed,
        vy: Math.sin(ang) * speed,
        speed,
        radius: params.radius || 12,
        life: params.life || 2.2,
        maxLife: params.life || 2.2,
        damage: params.damage,
        critChance: params.critChance,
        pierce: params.pierce || 0,
        bounces: params.bounces || 0,
        boomerang: Boolean(params.boomerang),
        returning: false,
        homing: Boolean(params.homing),
        prioritizeBoss: Boolean(params.prioritizeBoss),
        splitCount: params.splitCount || 0,
        wallBounce: Boolean(params.wallBounce),
        rollGrow: Boolean(params.rollGrow),
        passThroughStargateBuff: Boolean(params.passThroughStargateBuff),
        stargateBuffed: false,
        attachTether: Boolean(params.attachTether),
        delayDetonate: params.delayDetonate || 0,
        knockback: params.knockback || 35,
        shieldBreakMult: params.shieldBreakMult || 1,
        armorShred: params.armorShred || 0,
        burnDamagePerTick: params.burnDamagePerTick || 0,
        burnDuration: params.burnDuration || 0,
        freezeDuration: params.freezeDuration || 0,
        bleedDmg: params.bleedDmg || 0,
        sinAdd: params.sinAdd || 0,
        alchemyElement: params.alchemyElement || null,
        wuxingElement: params.wuxingElement || null,
        hitSet: new Set(),
        color: def.color,
        secondaryColor: def.secondaryColor || "#ffffff",
        sprite: def.sprite || null,
      });
    }
    if (params.summonValkyries > 0) {
      for (let v = 0; v < params.summonValkyries; v++) {
        const va = baseAng + (v === 0 ? -0.42 : 0.42);
        const sx = player.x - Math.cos(va) * 140;
        const sy = player.y - Math.sin(va) * 140;
        const ex = player.x + Math.cos(va) * 460;
        const ey = player.y + Math.sin(va) * 460;
        run.effects.push({
          type: "dash_lane",
          x1: sx, y1: sy, x2: ex, y2: ey,
          width: 68,
          color: "#fde047",
          secondaryColor: "#e0f2fe",
          pantheon: "norse",
          ramTag: "valkyrie",
          life: 0.5,
          maxLife: 0.5,
        });
        for (let j = run.enemies.length - 1; j >= 0; j--) {
          const e = run.enemies[j];
          if (!e || e.hp <= 0) continue;
          if (distToSegmentSq(e.x, e.y, sx, sy, ex, ey) <= (38 + e.radius) * (38 + e.radius)) {
            this._dealDamage(appState, e, params.damage * 0.75, params.critChance, player.x, player.y, 160, "#fde047", callbacks, {
              skillId: def.id, element: "holy", skipCoreEvent: true,
            });
          }
        }
      }
    }
    if (params.doubleRavenLoot) {
      this._pushSkillBuff(run, { id: "norse_double_raven", timer: 10.0, doubleRavenLoot: true });
    }
    if (params.fillLaurel && run.core?.id === "laurel_streak") {
      const fillAmt = run.heroStats?.specialEffects?.apolloFillLaurel ? 100 : params.fillLaurel * 20;
      addCoreGauge(this, appState, fillAmt, callbacks);
    }
  }

  _triggerDomain(appState, def, params, callbacks) {
    const run = appState.run;
    const data = appState.data;
    const rules = data.vessels.combatRules;
    const player = run.player;
    const activeChar = getActiveCharacter(appState.persistent);
    triggerActorAnim(player.anim, "cast", player.facing || 0, def.color, 0.24);
    const se = run.heroStats?.specialEffects || {};

    // 天使律法敕令：未點「天平雙敕」(dualEdictUnlock) 且無額外律令槽時，替換不同類型的舊敕令
    if (params.edictType && !hasTreePassiveFlag(activeChar, data, "dualEdictUnlock") && !(se.extraEdictSlots > 0)) {
      for (let idx = run.domains.length - 1; idx >= 0; idx--) {
        const ex = run.domains[idx];
        if (ex.edictType && ex.edictType !== params.edictType) {
          run.domains.splice(idx, 1);
        }
      }
    }

    const sameCount = run.domains.filter((d) => d.skillId === def.id).length;
    const maxCap = (params.maxCount || 2) + (def.id === "goetia_b1" ? (se.sigilExtraCount || 0) : 0);
    if (sameCount >= maxCap) {
      const oldestIdx = run.domains.findIndex((d) => d.skillId === def.id);
      if (oldestIdx !== -1) run.domains.splice(oldestIdx, 1);
    }
    const baseSpawn = params.spawnCount || (params.stargate ? Math.min(2, maxCap - run.domains.filter((d) => d.skillId === def.id).length) : 1);
    const spawnTotal = baseSpawn + (def.id === "goetia_b1" ? (se.sigilExtraCount || 0) : 0);
    const countToSpawn = Math.max(1, spawnTotal);

    for (let i = 0; i < countToSpawn; i++) {
      let tx = player.x;
      let ty = player.y;
      const dense = params.trackDensity ? this._findDensestEnemyCenter(run, 160) : null;
      const target = params.trackBoss ? run.enemies.find((e) => e.isBoss) || this._findPriorityEnemy(run, 480) : this._findPriorityEnemy(run, 380);
      if (params.stargate && countToSpawn >= 2) {
        const ang = (player.facing || 0) + (i === 0 ? 0.5 : Math.PI - 0.5);
        tx = clamp(player.x + Math.cos(ang) * 145, 72, (run.arenaWidth || rules.arenaWidth) - 72);
        ty = clamp(player.y + Math.sin(ang) * 145, 72, (run.arenaHeight || rules.arenaHeight) - 72);
      } else if (dense && i === 0) {
        tx = clamp(dense.x, 72, (run.arenaWidth || rules.arenaWidth) - 72);
        ty = clamp(dense.y, 72, (run.arenaHeight || rules.arenaHeight) - 72);
      } else if (params.spawnCount >= 4 && countToSpawn >= 4) {
        const ang = (Math.PI * 2 * i) / countToSpawn;
        tx = clamp(player.x + Math.cos(ang) * 210, 72, (run.arenaWidth || rules.arenaWidth) - 72);
        ty = clamp(player.y + Math.sin(ang) * 210, 72, (run.arenaHeight || rules.arenaHeight) - 72);
      } else if (target && !params.edictType && !params.hourglassVisual && !params.bannerTag) {
        tx = clamp(target.x + randomFloat(-24, 24), 72, (run.arenaWidth || rules.arenaWidth) - 72);
        ty = clamp(target.y + randomFloat(-24, 24), 72, (run.arenaHeight || rules.arenaHeight) - 72);
      } else if (i > 0) {
        const ang = (Math.PI * 2 * i) / countToSpawn;
        tx = clamp(player.x + Math.cos(ang) * 130, 72, (run.arenaWidth || rules.arenaWidth) - 72);
        ty = clamp(player.y + Math.sin(ang) * 130, 72, (run.arenaHeight || rules.arenaHeight) - 72);
      }
      run.domains.push({
        id: generateUid("dom"),
        skillId: def.id,
        pantheon: def.pantheon,
        element: resolveDamageElement(def, params),
        x: tx,
        y: ty,
        radius: params.radius || 140,
        life: params.duration || 5.0,
        maxLife: params.duration || 5.0,
        tickInterval: params.tickInterval || 0.55,
        tickTimer: 0.08,
        damage: params.damage || 22,
        critChance: params.critChance,
        color: def.color,
        secondaryColor: def.secondaryColor || "#ffffff",
        pullStrength: params.pullStrength || 0,
        slowPct: params.slowPct || 0,
        blockProjectiles: Boolean(params.blockProjectiles),
        absorbProjectiles: Boolean(params.absorbProjectiles),
        pylonArc: Boolean(params.pylonArc),
        stargate: Boolean(params.stargate),
        radialShotCount: params.radialShotCount || 0,
        radialInterval: params.radialInterval || 1.1,
        radialTimer: 0.4,
        spawnElixirs: Boolean(params.spawnElixirs),
        elixirTimer: 2.2,
        edictType: params.edictType || null,
        timeSlowPct: params.timeSlowPct || 0,
        healPct: params.healPct || 0,
        shieldGainPct: params.shieldGainPct || 0,
        healMerc: params.healMerc || 0,
        armorShred: params.armorShred || 0,
        vulnerablePct: params.vulnerablePct || 0,
        antiHeal: Boolean(params.antiHeal),
        sealAffixDuration: params.sealAffixDuration || 0,
        freezeDuration: params.freezeDuration || 0,
        burnDamagePerTick: params.burnDamagePerTick || 0,
        burnDuration: params.burnDuration || 0,
        poisonDot: Boolean(params.poisonDot),
        blightMark: Boolean(params.blightMark),
        sinAdd: params.sinAdd || 0,
        alchemyElement: params.alchemyElement || null,
        applyAllAlchemy: Boolean(params.applyAllAlchemy),
        applyAllWuxing: Boolean(params.applyAllWuxing),
        convertToGold: Boolean(params.convertToGold),
        duatWardZone: Boolean(params.duatWardZone),
        trackBoss: Boolean(params.trackBoss),
        trackDensity: Boolean(params.trackDensity),
        allyArmor: params.allyArmor || 0,
        allyRegen: params.allyRegen || 0,
        thunderAura: params.thunderAura || 0,
        leechPct: params.leechPct || 0,
        allyDamageRed: params.allyDamageRed || 0,
        wetMark: Boolean(params.wetMark),
        allyAspd: params.allyAspd || 0,
        reduceEnemyProj: Boolean(params.reduceEnemyProj),
        sinDoubleMark: Boolean(params.sinDoubleMark),
        bonusVsHighTier: params.bonusVsHighTier || 0,
        safeShieldOnLowHp: params.safeShieldOnLowHp || 0,
        sigilDetonate: Boolean(params.sigilDetonate),
        finalBoomDmg: params.sigilDetonate ? (params.damage || 30) * 1.65 : 0,
        blackHoleVisual: Boolean(params.blackHoleVisual),
        pyramidTag: Boolean(params.pyramidTag),
        mandalaVisual: Boolean(params.mandalaVisual),
        boltVisual: Boolean(params.boltVisual),
        bannerTag: params.bannerTag || null,
        danluTag: Boolean(params.danluTag),
        obeliskTag: Boolean(params.obeliskTag),
        pillarVisual: Boolean(params.pillarVisual),
        sephiraVisual: Boolean(params.sephiraVisual),
        latticeVisual: Boolean(params.latticeVisual),
        cubeVisual: Boolean(params.cubeVisual),
        higanbanaVisual: Boolean(params.higanbanaVisual),
        toriiVisual: Boolean(params.toriiVisual),
        multiArmsVisual: params.multiArmsVisual || 0,
        crimsonCircleVisual: Boolean(params.crimsonCircleVisual),
      });
    }
    if (params.safeShieldOnLowHp && player.hp / Math.max(1, run.heroStats.maxHp) < params.safeShieldOnLowHp) {
      grantHeroShield(run, run.heroStats.maxHp * (params.shieldGainPct || 0.24), callbacks, 0.9);
      this._pushText(run, player.x, player.y - 44, "希望光盾（安全鎖）", "#f5d0fe", true);
    }
    if (params.luckyMfBonus > 0) {
      this._pushSkillBuff(run, {
        id: "greek_pandora_mf",
        timer: Math.max(8, params.duration || 6),
        luckyMfBonus: params.luckyMfBonus,
      });
    }
    if (params.tidalSweep) {
      const sweepR = Math.max(280, (params.radius || 165) * 2.0);
      run.effects.push({
        type: "burst_ring",
        x: player.x,
        y: player.y,
        radius: sweepR,
        color: "#38bdf8",
        secondaryColor: "#e0f2fe",
        pantheon: "greek",
        life: 0.55,
        maxLife: 0.55,
      });
      for (let j = run.enemies.length - 1; j >= 0; j--) {
        const e = run.enemies[j];
        if (!e || e.hp <= 0) continue;
        if (Math.hypot(e.x - player.x, e.y - player.y) <= sweepR + e.radius) {
          this._dealDamage(appState, e, (params.damage || 60) * 1.15, params.critChance, player.x, player.y, -120, "#38bdf8", callbacks, {
            skillId: def.id, element: "cold", wetMark: true,
          });
        }
      }
    }
    if (params.spawnSunBalls > 0) {
      for (let sb = 0; sb < params.spawnSunBalls; sb++) {
        const ang = (player.facing || 0) + (sb === 0 ? -0.35 : 0.35);
        run.playerProjectiles.push({
          id: generateUid("sunb"),
          skillId: def.id,
          pantheon: "egyptian",
          shape: "sun_orb",
          element: "fire",
          x: player.x + Math.cos(ang) * 32,
          y: player.y + Math.sin(ang) * 32,
          vx: Math.cos(ang) * 320,
          vy: Math.sin(ang) * 320,
          speed: 320,
          radius: 26,
          life: 4.0,
          maxLife: 4.0,
          damage: (params.damage || 80) * 1.1,
          critChance: params.critChance,
          pierce: 99,
          bounces: 0,
          rollGrow: true,
          wallBounce: true,
          hitSet: new Set(),
          color: "#f59e0b",
          secondaryColor: "#fef08a",
        });
      }
    }
    if (params.timeSlowPct > 0) {
      run.timeSlowTimer = Math.max(run.timeSlowTimer || 0, params.duration || 2.2);
      run.timeSlowPct = Math.max(run.timeSlowPct || 0, params.timeSlowPct);
    }
    if (params.bolts > 0) {
      this._strikeRandomBolts(appState, params.bolts, params.boltRadius || 70, params.radius || 260, params.damage * 0.9, params.critChance, def.color, callbacks, { skillId: def.id });
    }
  }

  _triggerMinion(appState, def, params, callbacks) {
    const run = appState.run;
    const player = run.player;
    triggerActorAnim(player.anim, "cast", player.facing || 0, def.color, 0.24);
    const existing = run.allies.filter((a) => a.alive && a.skillId === def.id);
    const needed = Math.max(0, (params.count || 1) - existing.length);
    for (let i = 0; i < needed; i++) {
      const ang = randomFloat(0, Math.PI * 2);
      run.allies.push({
        id: generateUid("ally"),
        skillId: def.id,
        pantheon: def.pantheon,
        unitType: params.unitType || "summon",
        unitName: params.unitName || def.name,
        attackType: params.attackType || "melee",
        x: player.x + Math.cos(ang) * 46,
        y: player.y + Math.sin(ang) * 46,
        vx: 0,
        vy: 0,
        hp: params.hp || 120,
        maxHp: params.hp || 120,
        damage: params.damage || 18,
        critChance: params.critChance,
        speed: params.speed || 175,
        radius: params.radius || 15,
        attackCooldown: params.attackCooldown || 0.72,
        attackTimer: 0.25,
        attackRange: params.attackRange || (params.attackType === "ranged" ? 260 : 52),
        life: params.duration >= 900 ? 9999 : (params.duration || 20),
        shieldPulse: params.allyShieldPulse || 0,
        shieldPulseTimer: 2.5,
        redirectTruePct: params.redirectTruePct || 0,
        sinAdd: params.sinAdd || 0,
        shieldBreakMult: params.shieldBreakMult || 1,
        slowPct: params.slowPct || 0,
        pierce: params.pierce || 0,
        slamAoe: params.slamAoe || 0,
        tanky: Boolean(params.tanky),
        damageReduction: params.tanky ? 0.30 : 0,
        color: def.color,
        secondaryColor: def.secondaryColor || "#ffffff",
        alive: true,
        hitFlash: 0,
      });
    }
    if (needed > 0) {
      this._pushText(run, player.x, player.y - 36, `召喚 ${def.name}`, def.secondaryColor || def.color, false);
    }
  }

  _triggerDashStrike(appState, def, params, callbacks) {
    const run = appState.run;
    const player = run.player;
    const vfxProfile = getVfxProfile(appState, run);
    const target = this._findPriorityEnemy(run, 540);
    let baseAng = target ? Math.atan2(target.y - player.y, target.x - player.x) : player.facing || 0;
    const isClock = Boolean(params.clockSweep);
    if (isClock) {
      run.zodiacClockAngle = ((run.zodiacClockAngle || 0) + Math.PI * 0.45) % (Math.PI * 2);
      baseAng = run.zodiacClockAngle;
    }
    const lanes = isClock ? 2 : (params.lanes || 1);
    const len = params.length || 340;
    const width = params.width || 48;

    triggerActorAnim(player.anim, "dash", baseAng, def.color, 0.28);
    this.addShake(run, 5.5);
    if (params.clearEnemyProjectiles) run.enemyProjectiles.length = 0;
    pushSlashArc(run, player.x, player.y, baseAng, Math.min(96, width * 1.4), def.color, def.secondaryColor, def.pantheon, vfxProfile);

    let extendedThunder = false;
    for (let i = 0; i < lanes; i++) {
      const ang = isClock
        ? baseAng + i * Math.PI
        : lanes === 1
          ? baseAng
          : baseAng - 0.36 + (0.72 * i) / (lanes - 1);
      const sx = isClock ? player.x : player.x - Math.cos(ang) * 40;
      const sy = isClock ? player.y : player.y - Math.sin(ang) * 40;
      const ex = player.x + Math.cos(ang) * len;
      const ey = player.y + Math.sin(ang) * len;
      const heroSprite = appState.data.vessels.protagonist.sprite;
      for (const frac of [0.12, 0.36, 0.62]) {
        pushAfterimage(run, sx + (ex - sx) * frac, sy + (ey - sy) * frac, ang, def.color, heroSprite, vfxProfile);
      }
      run.effects.push({
        type: "dash_lane",
        x1: sx,
        y1: sy,
        x2: ex,
        y2: ey,
        width,
        color: def.color,
        secondaryColor: def.secondaryColor || "#ffffff",
        pantheon: def.pantheon,
        ramTag: params.ramTag || null,
        scrollVisual: Boolean(params.scrollVisual),
        clockSweep: isClock,
        life: 0.42,
        maxLife: 0.42,
      });
      if (params.inkDelayBurst > 0) {
        run.inkMarks.push({
          skillId: def.id,
          x1: sx, y1: sy, x2: ex, y2: ey, width: width * 1.15,
          timer: params.inkDelayBurst, damage: params.damage * 1.05,
          critChance: params.critChance + 0.08, color: def.color,
        });
      }
      for (let j = run.enemies.length - 1; j >= 0; j--) {
        const enemy = run.enemies[j];
        if (!enemy || enemy.hp <= 0) continue;
        const hitR = width * 0.5 + enemy.radius;
        if (distToSegmentSq(enemy.x, enemy.y, sx, sy, ex, ey) <= hitR * hitR) {
          if (params.extendThunder > 0 && !extendedThunder && (enemy.isElite || enemy.isBoss) && run.core?.id === "thunder_charge" && run.core.activeTimer > 0) {
            extendedThunder = true;
            run.core.activeTimer += params.extendThunder;
            run.core.activeDuration = Math.max(run.core.activeDuration || 6, run.core.activeTimer);
          }
          this._dealDamage(appState, enemy, params.damage, params.critChance, player.x, player.y, params.knockback, def.color, callbacks, {
            skillId: def.id,
            element: resolveDamageElement(def, params),
            shieldBreakMult: params.shieldBreakMult,
            armorShred: params.armorShred,
            vulnerablePct: params.vulnerablePct,
            slowPct: params.slowPct,
            slowDuration: params.slowDuration || 2.0,
            burnDamagePerTick: params.burnDamagePerTick,
            burnDuration: params.burnDuration,
            alchemyElement: params.alchemyElement,
            blightMark: params.blightMark,
            critHealPct: params.critHealPct || 0,
          });
        }
      }
    }
    if (isClock) {
      const clockR = len * 0.65;
      for (let j = run.enemies.length - 1; j >= 0; j--) {
        const enemy = run.enemies[j];
        if (!enemy || enemy.hp <= 0) continue;
        if (Math.hypot(enemy.x - player.x, enemy.y - player.y) <= clockR + enemy.radius) {
          enemy.vulnerablePct = Math.max(enemy.vulnerablePct || 0, params.vulnerablePct || 0.16);
          enemy.vulnerableTimer = Math.max(enemy.vulnerableTimer || 0, run.elapsed + 4.0);
        }
      }
    }
    if (params.higanbanaBurst) {
      for (const frac of [0.35, 0.72]) {
        const hx = clamp(player.x + Math.cos(baseAng) * len * frac, 72, (run.arenaWidth || 1600) - 72);
        const hy = clamp(player.y + Math.sin(baseAng) * len * frac, 72, (run.arenaHeight || 1600) - 72);
        run.domains.push({
          id: generateUid("hgb"),
          skillId: def.id,
          pantheon: "japanese",
          element: "shadow",
          x: hx, y: hy,
          radius: 135,
          life: 4.0,
          maxLife: 4.0,
          tickInterval: 0.55,
          tickTimer: 0.1,
          damage: params.damage * 0.28,
          critChance: params.critChance,
          color: "#f43f5e",
          secondaryColor: "#fecdd3",
          slowPct: 0.35,
          leechPct: 0.10,
          blightMark: true,
          higanbanaVisual: true,
        });
      }
    }
    if (params.spawnProjectiles > 0) {
      const subShape = inferProjectileShape(def.id, params);
      for (let i = 0; i < params.spawnProjectiles; i++) {
        const a = (Math.PI * 2 * i) / params.spawnProjectiles;
        run.playerProjectiles.push({
          id: generateUid("dp"),
          skillId: def.id,
          pantheon: def.pantheon,
          shape: subShape,
          x: player.x, y: player.y,
          vx: Math.cos(a) * 480, vy: Math.sin(a) * 480, speed: 480, radius: 10, life: 1.2,
          damage: params.damage * 0.55, critChance: params.critChance, pierce: 1, bounces: 0,
          hitSet: new Set(), color: def.color, secondaryColor: def.secondaryColor || "#ffffff",
        });
      }
    }
    if (params.spawnSoldiers > 0) {
      for (let i = 0; i < params.spawnSoldiers; i++) {
        const a = (Math.PI * 2 * i) / params.spawnSoldiers;
        run.allies.push({
          id: generateUid("tro"),
          skillId: def.id,
          pantheon: def.pantheon,
          unitType: "trojan_soldier",
          unitName: "木馬伏兵",
          attackType: "melee",
          x: player.x + Math.cos(a) * 42, y: player.y + Math.sin(a) * 42,
          vx: 0, vy: 0, hp: 140, maxHp: 140, damage: params.damage * 0.48,
          critChance: params.critChance, speed: 190, radius: 13,
          attackCooldown: 0.65, attackTimer: 0.2, attackRange: 48, life: 8.5,
          color: def.color, secondaryColor: def.secondaryColor || "#fff", alive: true, hitFlash: 0,
        });
      }
    }
    if (params.bolts > 0) {
      this._strikeRandomBolts(appState, params.bolts, params.boltRadius || 64, 300, params.damage * 0.65, params.critChance, def.color, callbacks, { skillId: def.id });
    }
  }

  _triggerTether(appState, def, params, callbacks) {
    const run = appState.run;
    const player = run.player;
    triggerActorAnim(player.anim, "cast", player.facing || 0, def.color, 0.24);
    if (params.symbiotic) {
      // 天使共生光束：優先連向存活傭兵，單人無傭兵則自動連向光翼虛影
      const existIdx = run.tethers.findIndex((t) => t.symbiotic);
      if (existIdx !== -1) run.tethers.splice(existIdx, 1);
      run.tethers.push({
        id: generateUid("tth"),
        skillId: def.id,
        pantheon: def.pantheon,
        symbiotic: true,
        life: Math.min(20, params.duration || 12),
        tickInterval: params.tickInterval || 0.25,
        tickTimer: 0.1,
        damage: params.damage,
        width: params.width || 18,
        critChance: params.critChance,
        color: def.color,
        secondaryColor: def.secondaryColor || "#ffffff",
      });
      return;
    }

    const candidates = [...run.enemies]
      .filter((e) => Math.hypot(e.x - player.x, e.y - player.y) <= (params.range || 280) + 120)
      .sort((a, b) => (b.isBoss ? 10 : 0) + (b.isElite ? 3 : 0) - ((a.isBoss ? 10 : 0) + (a.isElite ? 3 : 0)));
    const maxLinks = Math.min(params.maxLinks || 3, candidates.length);
    if (maxLinks < 1) return;
    const pickedIds = candidates.slice(0, maxLinks).map((e) => e.id);
    for (const eid of pickedIds) {
      const e = run.enemies.find((x) => x.id === eid);
      if (e) e.tetheredUntil = Math.max(e.tetheredUntil || 0, run.elapsed + (params.duration || 6.5));
    }
    run.tethers.push({
      id: generateUid("tth"),
      skillId: def.id,
      pantheon: def.pantheon,
      symbiotic: false,
      enemyIds: pickedIds,
      sharePct: params.sharePct || 0.45,
      life: params.duration || 6.5,
      tickInterval: params.tickInterval || 0.35,
      tickTimer: 0.12,
      damage: params.damage * 0.45,
      critChance: params.critChance,
      slowPct: params.slowPct || 0,
      freezeDuration: params.freezeDuration || 0,
      pullStrength: params.pullStrength || 0,
      shieldBreakMult: params.shieldBreakMult || 1,
      shackleBoss: Boolean(params.shackleBoss),
      color: def.color,
      secondaryColor: def.secondaryColor || "#f5d0fe",
    });
  }

  _triggerBuff(appState, def, params, callbacks) {
    const run = appState.run;
    const player = run.player;
    triggerActorAnim(player.anim, "cast", player.facing || 0, def.color, 0.24);
    const char = getActiveCharacter(appState.persistent);
    const maxHp = Math.max(1, run.heroStats.maxHp);
    const buffDur = params.duration || 6.0;

    if (params.stance) {
      setIndianStance(run, params.stance, char, appState.data, this, appState, callbacks);
    }
    if (params.shieldGainPct > 0) grantHeroShield(run, maxHp * params.shieldGainPct, callbacks, 0.9);
    if (params.healPct > 0) player.hp = Math.min(maxHp, player.hp + maxHp * params.healPct);
    if (params.healAllies > 0) {
      for (const al of run.allies) {
        if (al.alive) al.hp = Math.min(al.maxHp, al.hp + al.maxHp * params.healAllies);
      }
    }
    if (params.healMerc > 0 && run.merc?.alive) {
      run.merc.hp = Math.min(run.merc.maxHp, run.merc.hp + run.merc.maxHp * params.healMerc);
    }
    if (params.cleanse) {
      player.slowTimer = 0;
      player.slowPct = 0;
      player.curseTimer = 0;
    }
    if (params.clearEnemyProjectiles) run.enemyProjectiles.length = 0;
    if (params.triggerThunderAvatar && run.core?.id === "thunder_charge") {
      run.core.activeTimer = Math.max(run.core.activeTimer, params.triggerThunderAvatar);
      run.core.activeLabel = "雷神附體";
    }
    if (params.triggerAscend && run.core?.id === "tribulation") {
      if (player.hp / maxHp < 0.45 && params.safeShieldOnLowHp) {
        grantHeroShield(run, maxHp * 0.42, callbacks, 0.9);
      } else {
        run.core.activeTimer = Math.max(run.core.activeTimer, params.triggerAscend);
        run.core.activeLabel = "大羅金仙";
      }
    }
    if (params.triggerAragami && run.core?.id === "hyakki_spirit") {
      run.core.activeTimer = Math.max(run.core.activeTimer, params.triggerAragami);
      run.core.activeLabel = run.allies.some((a) => a.alive) ? "荒神合體" : "百鬼憑依自身";
    }
    if (params.triggerSamadhi && run.core?.id === "seven_chakras") {
      run.core.samadhiTimer = Math.max(run.core.samadhiTimer, params.triggerSamadhi);
      run.core.activeTimer = Math.max(run.core.activeTimer, params.triggerSamadhi);
      run.core.activeLabel = "千瓣蓮花三摩地";
    }

    // 註冊持續型技能增益（護盾反碎、聖甲蟲反咬、戰令狂化、天使戰歌、金翼賦能、神器同調、千瓣金蓮、萬相脈衝）
    const hasBuffPayload =
      params.frostShatterOnBreak ||
      params.armorBonus ||
      params.scarabCounterCount ||
      params.allyFrenzyPct ||
      params.allyDamageRed ||
      params.sinMult ||
      params.critChanceBonus ||
      params.critDamageBonus ||
      params.moveSpeedBonus ||
      params.buffMerc ||
      params.ascendMerc ||
      params.attackSpeedBonus ||
      params.damageBonus ||
      params.lotusVisual ||
      params.pulseEvery;
    if (hasBuffPayload) {
      this._pushSkillBuff(run, {
        id: `sb_${def.id}`,
        skillId: def.id,
        timer: buffDur,
        frostShatterOnBreak: Boolean(params.frostShatterOnBreak),
        armorBonus: params.armorBonus || 0,
        scarabCounterCount: params.scarabCounterCount || 0,
        allyFrenzyPct: params.allyFrenzyPct || 0,
        allyDamageRed: params.allyDamageRed || 0,
        sinMult: params.sinMult || 1,
        critChanceBonus: params.critChanceBonus || 0,
        critDamageBonus: params.critDamageBonus || 0,
        moveSpeedBonus: params.moveSpeedBonus || 0,
        buffMerc: Boolean(params.buffMerc),
        ascendMerc: Boolean(params.ascendMerc),
        attackSpeedBonus: params.attackSpeedBonus || 0,
        damageBonus: params.damageBonus || 0,
        lotusVisual: Boolean(params.lotusVisual),
        pulseEvery: params.pulseEvery || 0,
        pulseDmg: (params.damage || 68) * 0.6,
        pulseRadius: params.radius || 240,
        _pulseTimer: params.pulseEvery || 0,
      });
      if (params.ascendMerc && !run.merc?.alive) {
        grantHeroShield(run, maxHp * 0.22, callbacks, 0.9);
        this._pushText(run, player.x, player.y - 44, "金翼自持!", "#fef08a", true);
      }
    }
    if (params.stance || hasBuffPayload) {
      run.heroStats = computeHeroStats(appState.persistent, run, appState.data);
    }

    if (params.refillArmy) {
      const treeRanks = char?.treeRanks || null;
      for (const sk of run.skills || []) {
        const sDef = appState.data.maps.skills.get(sk.id);
        if (sDef?.pattern === "minion") {
          const sp = getEffectiveSkillParams(sDef, sk.level, run.heroStats, appState.data, treeRanks);
          this._triggerMinion(appState, sDef, sp, callbacks);
        }
      }
      for (const al of run.allies || []) {
        if (al.alive) {
          al.hp = al.maxHp;
          al.ascendedScale = 1.28;
        }
      }
    }

    if (params.triggerBanner) {
      run.domains.push({
        id: generateUid("bnr"),
        skillId: "norse_b4",
        pantheon: "norse",
        element: "cold",
        x: player.x,
        y: player.y,
        radius: 175,
        life: Math.max(6.0, buffDur),
        maxLife: Math.max(6.0, buffDur),
        tickInterval: 0.8,
        tickTimer: 0.1,
        damage: Math.max(18, (params.damage || 40) * 0.35),
        critChance: params.critChance,
        color: "#38bdf8",
        secondaryColor: "#e0f2fe",
        allyArmor: 28,
        allyRegen: 6,
        thunderAura: 0.25,
        bannerTag: "frost",
      });
    }

    if (params.frostWaves > 1) {
      if (!Array.isArray(run.delayedBursts)) run.delayedBursts = [];
      for (let k = 1; k < params.frostWaves; k++) {
        run.delayedBursts.push({
          skillId: def.id,
          delay: 0.55 * k,
          radius: params.radius || 280,
          damage: (params.damage || 90) * 0.72,
          critChance: params.critChance,
          freezeDuration: params.freezeDuration || 2.0,
          slowPct: 0.45,
          color: def.color,
          secondaryColor: def.secondaryColor || "#e0f2fe",
          pantheon: def.pantheon,
          element: "cold",
        });
      }
    }

    if (params.damage > 0) {
      const r = params.radius || 180;
      run.effects.push({ type: "burst_ring", x: player.x, y: player.y, radius: r, color: def.color, secondaryColor: def.secondaryColor || "#ffffff", pantheon: def.pantheon, life: 0.45, maxLife: 0.45 });
      for (let i = run.enemies.length - 1; i >= 0; i--) {
        const e = run.enemies[i];
        if (!e || e.hp <= 0) continue;
        if (Math.hypot(e.x - player.x, e.y - player.y) <= r + e.radius) {
          this._dealDamage(appState, e, params.damage, params.critChance, player.x, player.y, 110, def.color, callbacks, {
            skillId: def.id,
            element: resolveDamageElement(def, params),
            freezeDuration: params.freezeDuration,
          });
        }
      }
    }
    if (params.bolts > 0) {
      this._strikeRandomBolts(appState, params.bolts, params.boltRadius || 80, params.radius || 320, params.damage * 0.85, params.critChance, def.color, callbacks, { skillId: def.id });
    }
  }

  _strikeRandomBolts(appState, count, boltRadius, scanRadius, dmg, critChance, color, callbacks, sourceMeta = {}) {
    const run = appState.run;
    const player = run.player;
    const cands = run.enemies.filter((e) => Math.hypot(e.x - player.x, e.y - player.y) <= scanRadius * 1.35);
    for (let i = 0; i < count; i++) {
      const picked = cands.length > 0 ? cands[randomInt(0, cands.length - 1)] : null;
      const tx = picked ? picked.x : player.x + randomFloat(-scanRadius * 0.7, scanRadius * 0.7);
      const ty = picked ? picked.y : player.y + randomFloat(-scanRadius * 0.7, scanRadius * 0.7);
      run.effects.push({ type: "bolt", x: tx, y: ty, radius: boltRadius, color, secondaryColor: "#ffffff", life: 0.34, maxLife: 0.34 });
      for (let j = run.enemies.length - 1; j >= 0; j--) {
        const e = run.enemies[j];
        if (!e || e.hp <= 0) continue;
        if (Math.hypot(e.x - tx, e.y - ty) <= boltRadius + e.radius) {
          this._dealDamage(appState, e, dmg, critChance, tx, ty, 60, color, callbacks, sourceMeta);
        }
      }
    }
  }

  _updatePlayerProjectiles(appState, dt, callbacks) {
    const run = appState.run;
    const rules = appState.data.vessels.combatRules;
    const player = run.player;
    for (let i = run.playerProjectiles.length - 1; i >= 0; i--) {
      const pr = run.playerProjectiles[i];
      pr.life -= dt;
      if (pr.life <= 0) {
        run.playerProjectiles.splice(i, 1);
        continue;
      }
      if (pr.rollGrow) {
        const sunCap = 68 * (1 + (run.heroStats?.specialEffects?.sunBallBoostPct || 0));
        pr.radius = Math.min(sunCap, pr.radius + 14 * dt);
      }

      if (pr.boomerang && !pr.returning && pr.life < (pr.maxLife || 2.2) * 0.45) {
        pr.returning = true;
        pr.hitSet.clear();
      }
      if (pr.returning) {
        const dx = player.x - pr.x;
        const dy = player.y - pr.y;
        const d = Math.hypot(dx, dy) || 1;
        pr.vx = (dx / d) * pr.speed * 1.15;
        pr.vy = (dy / d) * pr.speed * 1.15;
        if (d < 26) {
          run.playerProjectiles.splice(i, 1);
          continue;
        }
      } else if (pr.homing) {
        let best = null;
        let bestD = Infinity;
        for (const e of run.enemies) {
          if (pr.hitSet.has(e.id)) continue;
          const d = distSq(pr.x, pr.y, e.x, e.y) * (pr.prioritizeBoss && e.isBoss ? 0.2 : 1);
          if (d < bestD) { bestD = d; best = e; }
        }
        if (best) {
          const dx = best.x - pr.x;
          const dy = best.y - pr.y;
          const d = Math.hypot(dx, dy) || 1;
          pr.vx += ((dx / d) * pr.speed - pr.vx) * Math.min(1, dt * 7);
          pr.vy += ((dy / d) * pr.speed - pr.vy) * Math.min(1, dt * 7);
        }
      }

      pr.x += pr.vx * dt;
      pr.y += pr.vy * dt;

      if (pr.wallBounce) {
        if (pr.x < 24 || pr.x > (run.arenaWidth || rules.arenaWidth) - 24) { pr.vx *= -1; pr.x = clamp(pr.x, 24, (run.arenaWidth || rules.arenaWidth) - 24); }
        if (pr.y < 24 || pr.y > (run.arenaHeight || rules.arenaHeight) - 24) { pr.vy *= -1; pr.y = clamp(pr.y, 24, (run.arenaHeight || rules.arenaHeight) - 24); }
      }

      // Check Goetia stargate amplification (+ goetia_a3 stargateAmpPct passive)!
      const activeCharPr = getActiveCharacter(appState.persistent);
      const sgAmp = activeCharPr ? getTreePassiveSum(activeCharPr, appState.data, "stargateAmpPct", run.heroStats) : 0;
      const sgEligible = pr.passThroughStargateBuff || (sgAmp > 0 && pr.pantheon === "goetia");
      if (sgEligible && !pr.stargateBuffed && run.domains.length > 0) {
        for (const dm of run.domains) {
          if (dm.stargate && Math.hypot(pr.x - dm.x, pr.y - dm.y) <= dm.radius) {
            pr.stargateBuffed = true;
            pr.damage *= 1.45 + sgAmp;
            pr.radius *= sgAmp > 0 ? 1.30 : 1.25;
            if (run.heroStats?.specialEffects?.stargateExtraSplit > 0) {
              pr.splitCount = (pr.splitCount || 0) + run.heroStats.specialEffects.stargateExtraSplit;
            }
            break;
          }
        }
      }

      let consumed = false;
      for (let j = run.enemies.length - 1; j >= 0; j--) {
        const e = run.enemies[j];
        if (!e || e.hp <= 0) continue;
        if (pr.hitSet.has(e.id)) continue;
        const hitR = pr.radius + e.radius;
        if (distSq(pr.x, pr.y, e.x, e.y) <= hitR * hitR) {
          pr.hitSet.add(e.id);
          this._dealDamage(appState, e, pr.damage, pr.critChance, pr.x, pr.y, pr.knockback || 35, pr.color, callbacks, {
            skillId: pr.skillId,
            sourceKey: pr.sourceKey,
            sourceLabel: pr.sourceLabel,
            sourceKind: pr.sourceKind,
            isWeaponAttack: Boolean(pr.isWeaponAttack),
            skipCoreEvent: pr.sourceKind === "core",
            element: pr.element || null,
            shieldBreakMult: pr.shieldBreakMult,
            armorShred: pr.armorShred,
            weakenedPct: pr.weakenedPct,
            burnDamagePerTick: pr.burnDamagePerTick,
            burnDuration: pr.burnDuration,
            freezeDuration: pr.freezeDuration,
            bleedDmg: pr.bleedDmg,
            sinAdd: pr.sinAdd,
            alchemyElement: pr.alchemyElement,
            wuxingElement: pr.wuxingElement,
          });
          if (pr.splashRadius > 0) {
            const spR = pr.splashRadius;
            const spDmg = pr.damage * (pr.splashRatio || 0.55);
            run.effects.push({ type: "burst_ring", x: e.x, y: e.y, radius: spR, color: pr.color || "#38bdf8", secondaryColor: "#ffffff", pantheon: pr.pantheon, life: 0.24, maxLife: 0.24 });
            for (let s = run.enemies.length - 1; s >= 0; s--) {
              const se = run.enemies[s];
              if (!se || se.hp <= 0 || se.id === e.id) continue;
              if (distSq(e.x, e.y, se.x, se.y) <= (spR + se.radius) * (spR + se.radius)) {
                this._dealDamage(appState, se, spDmg, pr.critChance, e.x, e.y, 25, pr.color, callbacks, {
                  skillId: pr.skillId,
                  sourceKey: pr.sourceKey,
                  sourceLabel: pr.sourceLabel,
                  sourceKind: pr.sourceKind,
                  skipCoreEvent: true,
                });
              }
            }
          }
          if (pr.attachTether && e.hp > 0) {
            e.tetheredUntil = Math.max(e.tetheredUntil || 0, run.elapsed + 4.5);
          }
          if (pr.splitCount > 0 && !pr.didSplit) {
            pr.didSplit = true;
            for (let k = 0; k < pr.splitCount; k++) {
              const a = Math.atan2(pr.vy, pr.vx) + (k - (pr.splitCount - 1) / 2) * 0.45;
              run.playerProjectiles.push({
                ...pr, id: generateUid("ps"), vx: Math.cos(a) * pr.speed, vy: Math.sin(a) * pr.speed,
                damage: pr.damage * 0.55, splitCount: 0, didSplit: true, life: 0.75, hitSet: new Set([e.id]),
              });
            }
          }
          if (pr.bounces > 0) {
            pr.bounces -= 1;
            const next = run.enemies.find((x) => !pr.hitSet.has(x.id) && Math.hypot(x.x - pr.x, x.y - pr.y) < 340);
            if (next) {
              const dx = next.x - pr.x;
              const dy = next.y - pr.y;
              const d = Math.hypot(dx, dy) || 1;
              pr.vx = (dx / d) * pr.speed;
              pr.vy = (dy / d) * pr.speed;
            }
          } else if (pr.pierce > 0) {
            pr.pierce -= 1;
          } else if (!pr.boomerang) {
            consumed = true;
            break;
          }
        }
      }
      if (!consumed) {
        for (let g = run.goblins.length - 1; g >= 0; g--) {
          const gb = run.goblins[g];
          if (pr.hitSet.has(gb.id)) continue;
          const hitR = pr.radius + gb.radius;
          if (distSq(pr.x, pr.y, gb.x, gb.y) <= hitR * hitR) {
            pr.hitSet.add(gb.id);
            this._dealDamage(appState, gb, pr.damage, pr.critChance, pr.x, pr.y, 40, "#facc15", callbacks, {
              skillId: pr.skillId,
              sourceKey: pr.sourceKey,
              sourceLabel: pr.sourceLabel,
              sourceKind: pr.sourceKind,
            });
            if (pr.pierce <= 0 && !pr.boomerang) { consumed = true; break; }
          }
        }
      }
      if (consumed) run.playerProjectiles.splice(i, 1);
    }
  }

  _updateDomains(appState, dt, callbacks) {
    const run = appState.run;
    const player = run.player;
    const activeChar = getActiveCharacter(appState.persistent);
    for (let i = run.domains.length - 1; i >= 0; i--) {
      const dm = run.domains[i];
      dm.life -= dt;
      if (dm.trackBoss) {
        const b = run.enemies.find((e) => e.isBoss);
        if (b) { dm.x = b.x; dm.y = b.y; }
      } else if (dm.trackDensity) {
        const dense = this._findDensestEnemyCenter(run, 160);
        if (dense) {
          const ddx = dense.x - dm.x;
          const ddy = dense.y - dm.y;
          const dd = Math.hypot(ddx, ddy);
          if (dd > 12) {
            dm.x += (ddx / dd) * Math.min(dd, 65 * dt);
            dm.y += (ddy / dd) * Math.min(dd, 65 * dt);
          }
        }
      }
      if (dm.life <= 0) {
        if (dm.finalBoomDmg > 0) {
          run.effects.push({ type: "burst_ring", x: dm.x, y: dm.y, radius: dm.radius * 1.15, color: dm.color, secondaryColor: dm.secondaryColor, pantheon: dm.pantheon, life: 0.45, maxLife: 0.45 });
          for (let j = run.enemies.length - 1; j >= 0; j--) {
            const e = run.enemies[j];
            if (!e || e.hp <= 0) continue;
            if (Math.hypot(e.x - dm.x, e.y - dm.y) <= dm.radius * 1.15 + e.radius) {
              this._dealDamage(appState, e, dm.finalBoomDmg, dm.critChance, dm.x, dm.y, 120, dm.color, callbacks, {
                skillId: dm.skillId, element: dm.element || null,
              });
            }
          }
        }
        run.domains.splice(i, 1);
        continue;
      }

      if (dm.blockProjectiles || dm.absorbProjectiles) {
        for (let p = run.enemyProjectiles.length - 1; p >= 0; p--) {
          const ep = run.enemyProjectiles[p];
          if (Math.hypot(ep.x - dm.x, ep.y - dm.y) <= dm.radius + ep.radius) {
            run.enemyProjectiles.splice(p, 1);
            if (dm.absorbProjectiles) onCoreEvent(this, appState, "projectile_absorbed", {}, callbacks);
          }
        }
      }

      // Stargate radial shots
      if (dm.radialShotCount > 0) {
        dm.radialTimer -= dt;
        if (dm.radialTimer <= 0) {
          dm.radialTimer = dm.radialInterval || 1.1;
          const target = this._findPriorityEnemy(run, 520);
          const baseA = target ? Math.atan2(target.y - dm.y, target.x - dm.x) : randomFloat(0, Math.PI * 2);
          for (let s = 0; s < dm.radialShotCount; s++) {
            const a = baseA + (Math.PI * 2 * s) / dm.radialShotCount;
            run.playerProjectiles.push({
              id: generateUid("sg"),
              skillId: dm.skillId,
              pantheon: dm.pantheon,
              shape: dm.stargate ? "alch_drop" : undefined,
              x: dm.x, y: dm.y, vx: Math.cos(a) * 440, vy: Math.sin(a) * 440, speed: 440,
              radius: 10, life: 1.4, damage: dm.damage * 0.9, critChance: dm.critChance,
              pierce: 1, bounces: 0, hitSet: new Set(), color: dm.color, secondaryColor: dm.secondaryColor,
            });
          }
        }
      }

      // Danlu elixirs
      if (dm.spawnElixirs) {
        dm.elixirTimer -= dt;
        const se = run.heroStats?.specialEffects || {};
        const cap = se.danluDoubleElixir ? 10 : 6;
        if (dm.elixirTimer <= 0 && run.elixirs.length < cap) {
          dm.elixirTimer = 2.6;
          const count = se.danluDoubleElixir ? 2 : 1;
          for (let c = 0; c < count; c++) {
            run.elixirs.push({
              x: dm.x + randomFloat(-dm.radius * 0.6, dm.radius * 0.6),
              y: dm.y + randomFloat(-dm.radius * 0.6, dm.radius * 0.6),
              life: 10.0,
              healPct: 0.16,
              shieldPct: 0.14,
            });
          }
          if (se.danluGuaranteeShieldElixir) {
            run.elixirs.push({
              x: dm.x + randomFloat(-dm.radius * 0.55, dm.radius * 0.55),
              y: dm.y + randomFloat(-dm.radius * 0.55, dm.radius * 0.55),
              life: 10.0,
              healPct: 0.08,
              shieldPct: 0.28,
            });
          }
        }
      }

      // Pull enemies toward center smoothly
      if (dm.pullStrength > 0) {
        for (const e of run.enemies) {
          if (e.isBoss) continue;
          const dx = dm.x - e.x;
          const dy = dm.y - e.y;
          const d = Math.hypot(dx, dy);
          if (d > 14 && d <= dm.radius) {
            e.x += (dx / d) * dm.pullStrength * dt;
            e.y += (dy / d) * dm.pullStrength * dt;
          }
        }
      }

      dm.tickTimer -= dt;
      if (dm.tickTimer <= 0) {
        const thunderFast = dm.boltVisual && run.core?.id === "thunder_charge" && run.core.activeTimer > 0 ? 0.75 : 1.0;
        dm.tickTimer = (dm.tickInterval || 0.55) * thunderFast;
        if (dm.boltVisual) {
          run.effects.push({ type: "bolt", x: dm.x, y: dm.y, radius: dm.radius * 0.72, color: dm.color, secondaryColor: "#e0f2fe", life: 0.28, maxLife: 0.28 });
        }
        if (dm.healPct > 0 && Math.hypot(player.x - dm.x, player.y - dm.y) <= dm.radius) {
          player.hp = Math.min(run.heroStats.maxHp, player.hp + run.heroStats.maxHp * dm.healPct);
        }
        if (dm.shieldGainPct > 0 && Math.hypot(player.x - dm.x, player.y - dm.y) <= dm.radius) {
          grantHeroShield(run, run.heroStats.maxHp * dm.shieldGainPct, callbacks, 0.85);
        }
        if (dm.healMerc > 0 && run.merc?.alive) {
          run.merc.hp = Math.min(run.merc.maxHp, run.merc.hp + run.merc.maxHp * dm.healMerc);
        }
        const dblGold = Boolean(run.heroStats?.specialEffects?.goldConvertDouble);
        for (let j = run.enemies.length - 1; j >= 0; j--) {
          const e = run.enemies[j];
          if (!e || e.hp <= 0) continue;
          if (Math.hypot(e.x - dm.x, e.y - dm.y) <= dm.radius + e.radius) {
            if (dm.edictType) {
              e.edictTimer = run.elapsed + 0.9;
              e.edictType = dm.edictType;
              if (!e.edictMap) e.edictMap = {};
              e.edictMap[dm.edictType] = run.elapsed + 0.9;
            }
            if (dm.sinDoubleMark) {
              e.sinDoubleUntil = run.elapsed + 1.5;
            }
            const wasLowHp = dm.convertToGold && !e.isBoss && e.hp / Math.max(1, e.maxHp) < (dblGold ? 0.35 : 0.25);
            this._dealDamage(appState, e, dm.damage, dm.critChance, dm.x, dm.y, 12, dm.color, callbacks, {
              skillId: dm.skillId,
              element: dm.element || null,
              slowPct: dm.slowPct, slowDuration: 1.0,
              armorShred: dm.armorShred, vulnerablePct: dm.vulnerablePct,
              antiHeal: dm.antiHeal, sealAffixDuration: dm.sealAffixDuration,
              freezeDuration: dm.freezeDuration,
              burnDamagePerTick: dm.burnDamagePerTick, burnDuration: dm.burnDuration,
              poisonDot: dm.poisonDot,
              blightMark: dm.blightMark, sinAdd: dm.sinAdd,
              leechPct: dm.leechPct || 0,
              wetMark: dm.wetMark,
              bonusVsHighTier: dm.bonusVsHighTier || 0,
              alchemyElement: dm.applyAllAlchemy ? ["sulfur", "mercury", "salt"][Math.floor(run.elapsed * 2) % 3] : dm.alchemyElement,
            });
            if (wasLowHp && e.hp <= 0) {
              const amt = dblGold ? 30 : 15;
              appState.persistent.shared.currencies.gold = (appState.persistent.shared.currencies.gold || 0) + amt;
              run.goldEarned = (run.goldEarned || 0) + amt;
            }
          }
        }
      }
    }

    // Pylon arc lightning between pairs of same-skill pylonArc domains
    if (run.domains.length >= 2) {
      const pylonGroups = new Map();
      for (const dm of run.domains) {
        if (!dm.pylonArc) continue;
        if (!pylonGroups.has(dm.skillId)) pylonGroups.set(dm.skillId, []);
        pylonGroups.get(dm.skillId).push(dm);
      }
      for (const list of pylonGroups.values()) {
        if (list.length < 2) continue;
        for (let a = 0; a < list.length - 1; a++) {
          const d1 = list[a];
          const d2 = list[a + 1];
          d1._arcTimer = (d1._arcTimer ?? 0.5) - dt;
          if (d1._arcTimer <= 0) {
            d1._arcTimer = 0.65;
            for (let j = run.enemies.length - 1; j >= 0; j--) {
              const e = run.enemies[j];
              if (!e || e.hp <= 0) continue;
              if (distToSegmentSq(e.x, e.y, d1.x, d1.y, d2.x, d2.y) <= (24 + e.radius) * (24 + e.radius)) {
                this._dealDamage(appState, e, d1.damage * 0.85, d1.critChance, d1.x, d1.y, 18, d1.color, callbacks, {
                  skillId: d1.skillId || null,
                  sourceKey: "pylon_arc", sourceLabel: "雷塔連弧",
                  element: "lightning",
                  fromPylonArc: true,
                });
              }
            }
          }
        }
      }
    }

    // Goetia stargate warp (CD 2.5s when stepping onto a stargate under pressure)
    if (player.stargateWarpCd > 0) player.stargateWarpCd = Math.max(0, player.stargateWarpCd - dt);
    if ((player.stargateWarpCd || 0) <= 0) {
      const gates = run.domains.filter((d) => d.stargate);
      if (gates.length >= 2) {
        const curGate = gates.find((g) => Math.hypot(player.x - g.x, player.y - g.y) <= g.radius * 0.72);
        if (curGate) {
          const hpLow = player.hp / Math.max(1, run.heroStats.maxHp) < 0.55;
          let nearCount = 0;
          for (const e of run.enemies) {
            if (Math.hypot(e.x - player.x, e.y - player.y) <= 95) {
              nearCount += 1;
              if (nearCount >= 3) break;
            }
          }
          if (hpLow || nearCount >= 3) {
            const dest = gates.find((g) => g.id !== curGate.id);
            if (dest) {
              const ox = player.x;
              const oy = player.y;
              player.x = dest.x;
              player.y = dest.y;
              player.invulnTimer = Math.max(player.invulnTimer || 0, 0.45);
              player.stargateWarpCd = 2.5;
              if ((activeChar?.treeRanks?.goetia_a5 || 0) >= 1) {
                for (const [rx, ry] of [[ox, oy], [dest.x, dest.y]]) {
                  run.effects.push({ type: "burst_ring", x: rx, y: ry, radius: 130, color: "#c084fc", secondaryColor: "#e9d5ff", pantheon: "goetia", riftSlashVisual: true, life: 0.4, maxLife: 0.4 });
                }
              }
              this._pushText(run, dest.x, dest.y - 36, "星門折躍!", "#e9d5ff", true);
              addCoreGauge(this, appState, 8, callbacks);
            }
          }
        }
      }
    }
  }

  _updateAllies(appState, dt, callbacks) {
    const run = appState.run;
    const player = run.player;
    const data = appState.data;
    const activeChar = getActiveCharacter(appState.persistent);
    const shikiList = run.allies.filter((a) => a.alive && String(a.unitType || "").startsWith("shiki_"));
    const distinctShikiTypes = new Set(shikiList.map((a) => a.unitType)).size;
    const hasShikiCombo = hasTreePassiveFlag(activeChar, data, "shikiComboEnable");
    const shikiComboBonus = getTreePassiveSum(activeChar, data, "shikiComboDmgPct", run.heroStats);
    const ankhBoost = getTreePassiveSum(activeChar, data, "ankhRespawnBoost", run.heroStats);

    let frenzyBonus = 0;
    for (const bf of run.skillBuffs || []) {
      if (bf.timer > 0 && bf.allyFrenzyPct > 0) frenzyBonus += bf.allyFrenzyPct;
    }

    for (let i = run.allies.length - 1; i >= 0; i--) {
      const al = run.allies[i];
      if (!al.alive) {
        // egyptian_a8 安卡再生：埃及單位陣亡回血並大幅縮短補召冷卻
        if (al.pantheon === "egyptian" && ankhBoost > 0) {
          player.hp = Math.min(run.heroStats.maxHp, player.hp + run.heroStats.maxHp * 0.04);
          for (const sk of run.skills || []) {
            if (sk.id === al.skillId && sk.cooldownTimer > 0) {
              sk.cooldownTimer = Math.max(0, sk.cooldownTimer * Math.max(0.25, 1 - Math.min(0.75, ankhBoost)));
            }
          }
          run.effects.push({ type: "burst_ring", x: al.x, y: al.y, radius: 42, color: "#fde047", secondaryColor: "#fef08a", pantheon: "egyptian", life: 0.3, maxLife: 0.3 });
        }
        run.allies.splice(i, 1);
        continue;
      }
      al.life -= dt;
      if (al.life <= 0) { run.allies.splice(i, 1); continue; }
      if (al.hitFlash > 0) al.hitFlash = Math.max(0, al.hitFlash - dt);
      al.lungeX = (al.lungeX || 0) * Math.max(0, 1 - dt * 12);
      al.lungeY = (al.lungeY || 0) * Math.max(0, 1 - dt * 12);

      if (al.attackType === "voodoo") {
        // 丑時草人原地不動，定期將傷害以 200% 真傷導向附近精英/首領（可由神話/套裝放大）
        al.attackTimer -= dt;
        if (al.attackTimer <= 0) {
          al.attackTimer = 1.2;
          const tgt = run.enemies.find((e) => e.isBoss) || run.enemies.find((e) => e.isElite) || run.enemies[0];
          if (tgt) {
            const voodooMult = 1 + (run.heroStats?.specialEffects?.voodooTrueDmgBonus || 0);
            this._dealDamage(appState, tgt, 42 * voodooMult * (1 + (run.heroStats.damagePct || 0)), run.heroStats.critChance, al.x, al.y, 0, "#f43f5e", callbacks, {
              skillId: al.skillId || null,
              sourceKey: "voodoo_curse", sourceLabel: "式神／魔靈咒傷",
              trueDamage: true,
            });
          }
        }
        continue;
      }

      if (al.shieldPulse > 0) {
        al.shieldPulseTimer -= dt;
        if (al.shieldPulseTimer <= 0) {
          al.shieldPulseTimer = 3.2;
          grantHeroShield(run, al.shieldPulse, callbacks, 0.8);
        }
      }

      let tgt = null;
      let bestD = Infinity;
      for (const e of run.enemies) {
        const d = distSq(al.x, al.y, e.x, e.y) * (e.isBoss ? 0.5 : 1);
        if (d < bestD) { bestD = d; tgt = e; }
      }

      let obeliskAspd = 0;
      for (const dm of run.domains || []) {
        if (dm.allyAspd > 0 && Math.hypot(al.x - dm.x, al.y - dm.y) <= dm.radius) {
          obeliskAspd += dm.allyAspd;
        }
      }
      const effAtkRate = 1 + frenzyBonus + obeliskAspd;

      const dHero = Math.hypot(player.x - al.x, player.y - al.y);
      if (dHero > 420) {
        al.x = player.x + randomFloat(-40, 40);
        al.y = player.y + randomFloat(-40, 40);
      } else if (tgt) {
        const dx = tgt.x - al.x;
        const dy = tgt.y - al.y;
        const d = Math.hypot(dx, dy) || 1;
        if (d > al.attackRange * 0.85) {
          al.x += (dx / d) * al.speed * dt;
          al.y += (dy / d) * al.speed * dt;
        }
        al.attackTimer -= dt * effAtkRate;
        if (al.attackTimer <= 0 && d <= al.attackRange + tgt.radius + 14) {
          al.attackTimer = al.attackCooldown;
          const lungeAmt = al.attackType === "ranged" ? -4 : 10;
          al.lungeX = (dx / d) * lungeAmt;
          al.lungeY = (dy / d) * lungeAmt;
          if (al.attackType === "ranged") {
            run.playerProjectiles.push({
              id: generateUid("ap"), skillId: al.skillId, x: al.x, y: al.y,
              vx: (dx / d) * 440, vy: (dy / d) * 440, speed: 440, radius: 9, life: 1.2,
              damage: al.damage, critChance: al.critChance, pierce: al.pierce || 0, bounces: 0,
              hitSet: new Set(), color: al.color, secondaryColor: al.secondaryColor,
            });
          } else {
            this._dealDamage(appState, tgt, al.damage, al.critChance, al.x, al.y, 40, al.color, callbacks, {
              skillId: al.skillId,
              sourceKey: al.sourceKey,
              sourceLabel: al.sourceLabel,
              sourceKind: al.sourceKind,
              skipCoreEvent: Boolean(al.isConvertedRisen),
              fromMinion: true, sinAdd: al.sinAdd || 0, shieldBreakMult: al.shieldBreakMult || 1,
            });
          }
          // Dual-shikigami combo bonus (japanese_a8 shikiComboEnable / shikiComboDmgPct)!
          if (distinctShikiTypes >= 2 && (hasShikiCombo || run.core?.id === "hyakki_spirit") && run.core && run.core.shikiComboCd <= 0) {
            run.core.shikiComboCd = 3.2;
            const comboRad = hasShikiCombo ? 135 : 105;
            const comboDmg = al.damage * (1.45 + shikiComboBonus);
            run.effects.push({ type: "burst_ring", x: tgt.x, y: tgt.y, radius: comboRad, color: "#f43f5e", secondaryColor: "#fecdd3", pantheon: "japanese", life: 0.35, maxLife: 0.35 });
            if (hasShikiCombo) {
              this._pushText(run, tgt.x, tgt.y - 30, "式神連攜!", "#fecdd3", true);
            }
            for (let j = run.enemies.length - 1; j >= 0; j--) {
              const e = run.enemies[j];
              if (!e || e.hp <= 0) continue;
              if (Math.hypot(e.x - tgt.x, e.y - tgt.y) <= comboRad + e.radius) {
                this._dealDamage(appState, e, comboDmg, al.critChance + 0.1, tgt.x, tgt.y, 50, "#fecdd3", callbacks, {
                  skillId: al.skillId, skipCoreEvent: true,
                });
              }
            }
          }
        }
      } else if (dHero > 78) {
        al.x += ((player.x - al.x) / dHero) * al.speed * 0.8 * dt;
        al.y += ((player.y - al.y) / dHero) * al.speed * 0.8 * dt;
      }
    }
  }

  _updateTethers(appState, dt, callbacks) {
    const run = appState.run;
    const player = run.player;
    const activeChar = getActiveCharacter(appState.persistent);
    const b4Mult = 1 + getTreePassiveSum(activeChar, appState.data, "mercAuraBoostPct", run.heroStats) * 0.8;
    for (let i = run.tethers.length - 1; i >= 0; i--) {
      const th = run.tethers[i];
      th.life -= dt;
      if (th.life <= 0) { run.tethers.splice(i, 1); continue; }
      th.tickTimer -= dt;
      if (th.tickTimer > 0) continue;
      th.tickTimer = th.tickInterval || 0.32;
      if (th.symbiotic) {
        const companion = run.merc?.alive ? run.merc : run.core?.phantom?.active ? run.core.phantom : null;
        if (!companion) continue;
        const beamW = th.width || 18;
        for (let j = run.enemies.length - 1; j >= 0; j--) {
          const e = run.enemies[j];
          if (!e || e.hp <= 0) continue;
          if (distToSegmentSq(e.x, e.y, player.x, player.y, companion.x, companion.y) <= (beamW + e.radius) * (beamW + e.radius)) {
            this._dealDamage(appState, e, th.damage * b4Mult, th.critChance, player.x, player.y, 0, th.color, callbacks, {
              skillId: th.skillId,
              element: "holy",
            });
          }
        }
      } else {
        const alive = (th.enemyIds || []).map((id) => run.enemies.find((e) => e.id === id)).filter(Boolean);
        if (alive.length === 0) { run.tethers.splice(i, 1); continue; }
        for (const e of alive) {
          e.tetheredUntil = Math.max(e.tetheredUntil || 0, run.elapsed + 0.8);
          if (th.shackleBoss) e.shackledUntil = Math.max(e.shackledUntil || 0, run.elapsed + 1.0);
          this._dealDamage(appState, e, th.damage, th.critChance, player.x, player.y, 0, th.color, callbacks, {
            skillId: th.skillId,
            fromTether: true,
            slowPct: th.slowPct,
            freezeDuration: th.freezeDuration,
            shieldBreakMult: th.shieldBreakMult || 1,
          });
        }
      }
    }
  }

  _updateInkMarks(appState, dt, callbacks) {
    const run = appState.run;
    const inkMult = run.heroStats?.specialEffects?.inkDoubleBurst ? 2.0 : 1.0;
    for (let i = run.inkMarks.length - 1; i >= 0; i--) {
      const mk = run.inkMarks[i];
      mk.timer -= dt;
      if (mk.timer <= 0) {
        run.inkMarks.splice(i, 1);
        run.effects.push({ type: "dash_lane", x1: mk.x1, y1: mk.y1, x2: mk.x2, y2: mk.y2, width: mk.width, color: "#0f172a", secondaryColor: "#fb7185", pantheon: "japanese", life: 0.34, maxLife: 0.34 });
        for (let j = run.enemies.length - 1; j >= 0; j--) {
          const e = run.enemies[j];
          if (!e || e.hp <= 0) continue;
          const hr = mk.width * 0.5 + e.radius;
          if (distToSegmentSq(e.x, e.y, mk.x1, mk.y1, mk.x2, mk.y2) <= hr * hr) {
            this._dealDamage(appState, e, mk.damage * inkMult, mk.critChance, e.x, e.y, 65, "#fb7185", callbacks, {
              skillId: mk.skillId, element: "physical",
            });
          }
        }
      }
    }
  }

  _updateElixirs(appState, dt, callbacks) {
    const run = appState.run;
    const player = run.player;
    for (let i = run.elixirs.length - 1; i >= 0; i--) {
      const el = run.elixirs[i];
      el.life -= dt;
      if (el.life <= 0) { run.elixirs.splice(i, 1); continue; }
      if (Math.hypot(el.x - player.x, el.y - player.y) <= 44) {
        const maxHp = run.heroStats.maxHp;
        player.hp = Math.min(maxHp, player.hp + maxHp * el.healPct);
        grantHeroShield(run, maxHp * el.shieldPct, callbacks, 0.85);
        this._pushText(run, player.x, player.y - 34, "仙丹回元!", "#4ade80", false);
        run.elixirs.splice(i, 1);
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
    const vfxProfile = getVfxProfile(appState, run);
    const isFire = (params.petals || 0) > 0;
    const maxHp = Math.max(1, run.heroStats.maxHp);

    // greek_a5 銀月星墜 targetElite：鎖定精英／遠程／首領作為爆發中心
    let cx = player.x;
    let cy = player.y;
    if (params.targetElite) {
      const target =
        run.enemies.find((e) => e.isBoss && Math.hypot(e.x - player.x, e.y - player.y) <= 460) ||
        run.enemies.find((e) => (e.isElite || e.ai === "ranged") && Math.hypot(e.x - player.x, e.y - player.y) <= 460) ||
        this._findPriorityEnemy(run, 460);
      if (target) {
        cx = target.x;
        cy = target.y;
      }
    }

    // angelic_b1 晨鐘波 chimePulse & angelic_b5 七號角 trumpetCount
    let burstRad = params.radius || 180;
    let burstDmg = params.damage || 30;
    let weakenedPct = 0;
    let clearProj = Boolean(params.clearEnemyProjectiles);
    const castCount = params.castCount || 1;
    if (params.chimePulse > 0 && castCount % params.chimePulse === 0) {
      burstRad *= 1.5;
      burstDmg *= 1.35;
      weakenedPct = 0.25;
      this._pushText(run, cx, cy - 38, "重音鐘波!", "#fde047", false);
    }
    if (params.trumpetCount > 0) {
      const step = ((castCount - 1) % params.trumpetCount) + 1;
      const scale = 0.85 + 0.12 * step;
      burstRad *= Math.min(1.5, scale);
      burstDmg *= scale;
      clearProj = step === params.trumpetCount;
      if (clearProj) this._pushText(run, cx, cy - 42, "第七號角・碎彈!", "#fef08a", true);
    }
    // eastern_c7 番天印 echoOnAscend
    const inAscend = run.core?.id === "tribulation" && run.core.activeTimer > 0 && !run.core.safetyShieldActive;
    if (params.echoOnAscend && inAscend) {
      burstRad *= 1.3;
      if (!isEcho) {
        run.echoQueue.push({ delay: 0.45, skillId: def.id, level: params.effectiveLevel || 1 });
      }
    }
    // angelic_c6 幾何擴環 breathingRing（外擴後再補內縮回波）
    if (params.breathingRing && !isEcho) {
      run.echoQueue.push({ delay: 0.42, skillId: def.id, level: params.effectiveLevel || 1 });
    }
    // indian_c3 臍輪湧泉 moveSpeedBonus
    if (params.moveSpeedBonus > 0) {
      this._pushSkillBuff(run, {
        id: `sb_spd_${def.id}`,
        timer: 4.0,
        moveSpeedBonus: params.moveSpeedBonus,
      });
    }

    triggerActorAnim(player.anim, "slam", player.facing || 0, def.color, 0.26);
    if (burstRad <= 240) {
      pushSlashArc(run, cx, cy, player.facing || 0, Math.min(120, burstRad * 0.68), def.color, def.secondaryColor, def.pantheon, vfxProfile);
    }
    this.audio?.playBurst(isFire ? "fire" : "lightning");
    this.addShake(run, isEcho ? 4.5 : 7);
    pushDecal(run, cx, cy, burstRad * 0.55, isFire ? "rgba(249, 115, 22, 0.25)" : "rgba(56, 189, 248, 0.22)", isFire ? "scorch" : "frost", data);

    if (clearProj) {
      if (params.trumpetCount > 0) {
        for (let p = run.enemyProjectiles.length - 1; p >= 0; p--) {
          const ep = run.enemyProjectiles[p];
          if (Math.hypot(ep.x - cx, ep.y - cy) <= burstRad * 1.35 + ep.radius) {
            run.enemyProjectiles.splice(p, 1);
          }
        }
      } else {
        run.enemyProjectiles.length = 0;
      }
    }
    if (params.cleanse) {
      player.slowTimer = 0;
      player.slowPct = 0;
      player.curseTimer = 0;
    }
    if (params.healPct > 0) player.hp = Math.min(maxHp, player.hp + maxHp * params.healPct);
    if (params.healAllies > 0) {
      for (const al of run.allies || []) {
        if (al.alive) al.hp = Math.min(al.maxHp, al.hp + al.maxHp * params.healAllies);
      }
    }
    if (params.healMerc > 0 && run.merc?.alive) {
      run.merc.hp = Math.min(run.merc.maxHp, run.merc.hp + run.merc.maxHp * params.healMerc);
    }
    if (params.shieldGainPct > 0) grantHeroShield(run, maxHp * params.shieldGainPct, callbacks, 0.9);

    if (params.sewAllEnemies && run.enemies.length >= 2) {
      const ids = run.enemies.slice(0, 8).map((e) => e.id);
      for (const eid of ids) {
        const e = run.enemies.find((x) => x.id === eid);
        if (e) e.tetheredUntil = Math.max(e.tetheredUntil || 0, run.elapsed + 6.5);
      }
      run.tethers.push({
        id: generateUid("tth"),
        skillId: def.id,
        pantheon: def.pantheon,
        symbiotic: false,
        enemyIds: ids,
        sharePct: 0.55,
        life: 6.5,
        tickInterval: 0.35,
        tickTimer: 0.12,
        damage: burstDmg * 0.2,
        critChance: params.critChance,
        color: def.color,
        secondaryColor: def.secondaryColor || "#f5d0fe",
      });
    }

    const waveCount = params.tripleWave ? 3 : params.doubleWave ? 2 : 1;
    const sinMult = params.consumeSin && run.core?.id === "maat_scale" ? 1 + (run.core.gauge / 100) * 1.1 : 1;
    if (params.consumeSin && run.core?.id === "maat_scale") run.core.gauge = 0;

    run.effects.push({
      type: "burst_ring",
      x: cx,
      y: cy,
      radius: burstRad,
      color: def.color,
      secondaryColor: def.secondaryColor,
      pantheon: def.pantheon,
      petals: params.petals || 0,
      crossVisual: Boolean(params.crossVisual),
      breathingRing: Boolean(params.breathingRing),
      multiArmsVisual: params.multiArmsVisual || 0,
      riftSlashVisual: Boolean(params.riftSlashVisual),
      isEcho,
      life: 0.44,
      maxLife: 0.44,
    });
    spawnRingParticles(run, cx, cy, isEcho ? 12 : 22, def.secondaryColor || def.color, burstRad * 1.15, data);

    const dmgOpts = {
      skillId: def.id,
      element: resolveDamageElement(def, params),
      trueDamage: Boolean(params.trueDamage),
      shieldBreakMult: params.shieldBreakMult || 1,
      executePct: params.executePct || 0,
      armorShred: params.armorShred || 0,
      vulnerablePct: params.vulnerablePct || 0,
      slowPct: params.slowPct || 0,
      slowDuration: params.slowDuration || 1.6,
      freezeDuration: params.freezeDuration || 0,
      sealAffixDuration: params.sealAffixDuration || 0,
      burnDamagePerTick: params.burnDamagePerTick || 0,
      burnDuration: params.burnDuration || 0,
      sinAdd: params.sinAdd || 0,
      alchemyElement: params.alchemyElement || null,
      wuxingElement: params.wuxingElement || null,
      wetMark: Boolean(params.wetMark),
      petrifyBonus: params.petrifyBonus || 0,
      weakenedPct,
      skillId: def.id,
    };

    let totalBurstDmg = 0;
    let totalWuxingDetonated = 0;
    for (let w = 0; w < waveCount; w++) {
      const waveDmg = burstDmg * sinMult * (w === 0 ? 1 : 0.65);
      for (let j = run.enemies.length - 1; j >= 0; j--) {
        const enemy = run.enemies[j];
        if (!enemy || enemy.hp <= 0) continue;
        const maxD = burstRad + enemy.radius;
        if (distSq(cx, cy, enemy.x, enemy.y) <= maxD * maxD) {
          if (params.applyAllWuxing) {
            if (!enemy.wuxingMarks) enemy.wuxingMarks = {};
            const exp = run.elapsed + 8.0;
            for (const wx of ["gold", "wood", "water", "fire", "earth"]) {
              enemy.wuxingMarks[wx] = exp;
            }
          }
          let extraWuxingDmg = 0;
          if (params.detonateWuxing && enemy.wuxingMarks) {
            const activeWx = Object.values(enemy.wuxingMarks).filter((exp) => exp > run.elapsed).length;
            if (activeWx > 0) {
              enemy.wuxingMarks = {};
              extraWuxingDmg = burstDmg * (0.28 * activeWx);
              totalWuxingDetonated += activeWx;
            }
          }
          if (params.pullStrength > 0 && !enemy.isBoss) {
            const dx = cx - enemy.x;
            const dy = cy - enemy.y;
            const d = Math.hypot(dx, dy) || 1;
            if (d > 48) {
              enemy.x += (dx / d) * Math.min(d - 32, params.pullStrength * 0.45);
              enemy.y += (dy / d) * Math.min(d - 32, params.pullStrength * 0.45);
            }
          }
          const dblGold = Boolean(run.heroStats?.specialEffects?.goldConvertDouble);
          const goldThreshold = dblGold ? 0.35 : 0.25;
          const wasGoldTarget = params.convertToGold && !enemy.isBoss && enemy.hp / Math.max(1, enemy.maxHp) < goldThreshold;
          totalBurstDmg += this._dealDamage(appState, enemy, waveDmg + extraWuxingDmg, params.critChance, cx, cy, params.knockback, def.color, callbacks, dmgOpts) || 0;
          if (wasGoldTarget && enemy.hp <= 0) {
            const amt = dblGold ? 30 : 15;
            appState.persistent.shared.currencies.gold = (appState.persistent.shared.currencies.gold || 0) + amt;
            run.goldEarned = (run.goldEarned || 0) + amt;
          }
        }
      }
    }
    if (totalWuxingDetonated > 0) {
      addCoreGauge(this, appState, Math.min(35, totalWuxingDetonated * 2.5), callbacks);
      this._pushText(run, cx, cy - 48, `五行引爆 ×${totalWuxingDetonated}!`, "#fde047", true);
    }
    if (params.shieldFromDmg > 0 && totalBurstDmg > 0) {
      grantHeroShield(run, Math.min(maxHp * 0.35, totalBurstDmg * params.shieldFromDmg), callbacks, 0.9);
    }
    if (params.cutTethers && run.tethers.length > 0) {
      for (const th of run.tethers) {
        if (th.symbiotic) continue;
        for (const eid of th.enemyIds || []) {
          const e = run.enemies.find((x) => x.id === eid);
          if (e) this._dealDamage(appState, e, burstDmg * 0.75, params.critChance + 0.1, cx, cy, 40, "#f5d0fe", callbacks, { skillId: def.id, fromTether: true, executePct: params.executePct || 0 });
        }
      }
    }

    for (let g = run.goblins.length - 1; g >= 0; g--) {
      const gb = run.goblins[g];
      const maxD = burstRad + gb.radius;
      if (distSq(cx, cy, gb.x, gb.y) <= maxD * maxD) {
        this._dealDamage(appState, gb, burstDmg, params.critChance, cx, cy, 45, "#facc15", callbacks, { skillId: def.id });
      }
    }

    if (params.bolts > 0) {
      const rSq = burstRad * burstRad;
      const candidates = run.enemies.filter((e) => distSq(cx, cy, e.x, e.y) <= rSq * 2.2);
      for (let i = 0; i < params.bolts; i++) {
        let tx = cx + randomFloat(-burstRad, burstRad);
        let ty = cy + randomFloat(-burstRad, burstRad);
        if (candidates.length > 0) {
          const picked = candidates[randomInt(0, candidates.length - 1)];
          tx = picked.x;
          ty = picked.y;
        }
        run.effects.push({ type: "bolt", x: tx, y: ty, radius: params.boltRadius, color: def.color, secondaryColor: def.secondaryColor, pantheon: def.pantheon, life: 0.34, maxLife: 0.34 });
        pushDecal(run, tx, ty, params.boltRadius * 0.45, "rgba(125, 211, 252, 0.28)", "crack", data);
        for (let j = run.enemies.length - 1; j >= 0; j--) {
          const enemy = run.enemies[j];
          if (!enemy || enemy.hp <= 0) continue;
          const maxD = params.boltRadius + enemy.radius;
          if (distSq(tx, ty, enemy.x, enemy.y) <= maxD * maxD) {
            this._dealDamage(appState, enemy, burstDmg * 0.58, params.critChance, tx, ty, 65, def.secondaryColor || def.color, callbacks, { skillId: def.id, skipCoreEvent: true });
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

  _applyChronoCdr(run, currentSkillId) {
    const cdr = Number(run?.heroStats?.specialEffects?.chronoTriggerCdr) || 0;
    if (cdr <= 0 || Math.random() >= 0.25) return;
    for (const sk of run.skills || []) {
      if (sk.id !== currentSkillId && sk.cooldownTimer > 0) {
        sk.cooldownTimer = Math.max(0, sk.cooldownTimer - cdr);
      }
    }
  }

  _trySpawnSunderDrop(run, enemy, data) {
    const cfg = data.charms?.sunderCharms?.dropRates;
    if (!cfg || (!enemy.isElite && !enemy.isBoss)) return;
    let chance = 0;
    if (run.mode === "fear") {
      chance = enemy.isMiniBoss ? cfg.fearMiniBoss : enemy.isBoss ? cfg.fearBoss : cfg.fearElite;
    } else if (run.difficultyId === "judgment") {
      chance = enemy.isMiniBoss ? cfg.judgmentMiniBoss : enemy.isBoss ? cfg.judgmentBoss : cfg.judgmentElite;
    } else if (run.difficultyId === "eclipse") {
      const actNum = parseInt(String(run.stage?.chapter || run.stage?.act || 0), 10) ||
        (() => {
          const order = ["midgard", "kunlun", "olympus", "duat", "empyrean", "yomi", "naraka", "abyss"];
          const rId = String(run.stage?.realmId || "");
          return order.indexOf(rId) + 1;
        })();
      if (actNum >= (cfg.eclipseMinAct || 6)) {
        chance = enemy.isMiniBoss ? cfg.eclipseMiniBoss : enemy.isBoss ? cfg.eclipseBoss : cfg.eclipseElite;
      }
    }
    if (chance > 0 && Math.random() < chance) {
      const el = DAMAGE_ELEMENT_KEYS[randomInt(0, DAMAGE_ELEMENT_KEYS.length - 1)];
      const charm = createSunderCharm(el, 1, data, { identified: false, ilvl: run.stage.ilvl });
      if (charm) {
        this.audio?.playLootDrop("mythic");
        run.worldDrops.push({
          id: generateUid("drp"),
          x: enemy.x + randomFloat(-18, 18),
          y: enemy.y + randomFloat(-18, 18),
          life: 90,
          bob: randomFloat(0, Math.PI * 2),
          type: "charm",
          charm,
        });
      }
    }
  }

  _mergeXpGemsIfNeeded(run, data) {
    const threshold = data.realms?.waveConfig?.xpGemMergeThreshold ?? 60;
    if (run.xpGems.length <= threshold) return;
    const targetLen = Math.max(20, Math.floor(threshold * 0.65));
    const px = run.player.x;
    const py = run.player.y;
    // Sort so farthest gems are at the end and merged into clusters without losing any XP
    run.xpGems.sort((a, b) => distSq(a.x, a.y, px, py) - distSq(b.x, b.y, px, py));
    while (run.xpGems.length > targetLen) {
      const tail = run.xpGems.pop();
      const target = run.xpGems[run.xpGems.length - 1];
      target.value += tail.value;
      target.merged = true;
      target.radius = Math.min(12, Math.max(target.radius || 5, 7) + 0.5);
      target.color = "#fde047";
    }
  }

  _recordSourceDamage(run, data, amount, color, options = {}, isCrit = false) {
    if (!run || amount <= 0) return;
    if (!run.damageBySource) run.damageBySource = {};
    let key = "other_proc";
    let name = "神系觸發／特效";
    let kind = "proc";
    let srcColor = color || "#94a3b8";

    if (options.fromMerc) {
      key = "merc";
      name = run.merc?.model?.shortName ? `傭兵・${run.merc.model.shortName}` : "機械傭兵";
      kind = "merc";
      srcColor = "#38bdf8";
    } else if (options.skillId && data?.maps?.skills?.has(options.skillId)) {
      const sDef = data.maps.skills.get(options.skillId);
      key = sDef.id;
      name = sDef.name;
      kind = "skill";
      srcColor = sDef.color || color || "#facc15";
    } else if (options.sourceKey) {
      key = options.sourceKey;
      name = options.sourceLabel || options.sourceKey;
      kind = options.sourceKind || "proc";
      srcColor = color || "#f59e0b";
    }

    let entry = run.damageBySource[key];
    if (!entry) {
      entry = { key, name, kind, color: srcColor, damage: 0, hits: 0, crits: 0 };
      run.damageBySource[key] = entry;
    }
    entry.damage += Math.round(amount);
    entry.hits += 1;
    if (isCrit) entry.crits += 1;
  }

  _dealDamage(appState, target, rawDmg, critChance, srcX, srcY, knockback, color, callbacks, options = {}) {
    if (!target || target.hp <= 0) return 0;
    const run = appState.run;
    const data = appState.data;
    const fromMerc = Boolean(options.fromMerc);
    const heroSe = run.heroStats?.specialEffects || {};
    const mercSe = run.merc?.stats?.specialEffects || {};
    const skillDef = options.skillId ? data.maps?.skills?.get(options.skillId) : null;
    const dmgElement = options.trueDamage
      ? null
      : options.element || (fromMerc ? (run.merc?.stats?.element || "physical") : resolveDamageElement(skillDef, options, "physical"));

    // 單屬性 100% 免疫判定（真實傷害永遠無視；破免咒符將抗性壓至 85%/70%/50%）
    let sunderMeta = null;
    if (!options.trueDamage && target.immuneElement && dmgElement === target.immuneElement) {
      sunderMeta = run.heroStats?.sunderByElement?.[dmgElement] || null;
      if (!sunderMeta) {
        if ((run.elapsed - (target.lastImmuneTextTs ?? -99)) >= 0.45) {
          target.lastImmuneTextTs = run.elapsed;
          const elMeta = data.maps?.damageElements?.get(dmgElement);
          pushFloatingText(run, target.x, target.y - target.radius - 6, "免疫", elMeta?.color || "#cbd5e1", false, data);
        }
        return 0;
      }
    }

    let effCritChance = critChance;
    let critMult = fromMerc ? (run.merc?.stats?.critDamage || 1.6) : run.heroStats.critDamage;
    if (fromMerc && target.shackledUntil > run.elapsed) {
      effCritChance += 0.20;
      critMult += 0.50;
    }
    const isCrit = Math.random() < effCritChance;

    let dmgMult = 1;
    if (!fromMerc && (target.isElite || target.isBoss) && (run.heroStats.bossDamagePct || 0) > 0) {
      dmgMult += run.heroStats.bossDamagePct;
    } else if (fromMerc && (target.isElite || target.isBoss) && (run.merc?.stats?.bossDamagePct || 0) > 0) {
      dmgMult += run.merc.stats.bossDamagePct;
    }
    if ((target.isElite || target.isBoss) && (options.bonusVsHighTier || 0) > 0) {
      dmgMult += options.bonusVsHighTier;
    }
    if (target.wetUntil > run.elapsed && (dmgElement === "lightning" || options.fromPylonArc)) {
      dmgMult *= 1.35;
    }
    if (target.petrifyBonusUntil > run.elapsed && (target.petrifyBonus || 0) > 0) {
      dmgMult += target.petrifyBonus;
    }
    if (!fromMerc && (heroSe.frostFangBonusDmg || 0) > 0 && target.slowTimer > 0) {
      dmgMult += heroSe.frostFangBonusDmg;
    }
    if (target.vulnerableTimer > run.elapsed && (target.vulnerablePct || 0) > 0) {
      dmgMult += target.vulnerablePct;
    }
    if (!options.trueDamage && target.armorShredTimer > run.elapsed && (target.armorShredPct || 0) > 0) {
      dmgMult += target.armorShredPct * 0.5;
    }
    if (sunderMeta) {
      const shred = !options.trueDamage && target.armorShredTimer > run.elapsed ? (target.armorShredPct || 0) : 0;
      const effResist = Math.max(0, (sunderMeta.enemyResistAfter ?? 0.85) - (sunderMeta.elementPenetration || 0) - shred);
      dmgMult *= (1 - effResist) * (1 + (sunderMeta.sunderBonusDmgPct || 0));
    }

    const effExecute = Math.max(options.executePct || 0, fromMerc ? (mercSe.verdictExecutePct || 0) : (heroSe.verdictExecutePct || 0));
    if (effExecute > 0 && target.hp / Math.max(1, target.maxHp) <= effExecute) {
      dmgMult *= target.isBoss ? 1.35 : 5.0;
    }
    const baseMult = Math.max(0.1, rawDmg * dmgMult);
    const dmg = Math.max(1, Math.round(baseMult * (isCrit ? critMult : 1) * randomFloat(0.92, 1.08)));

    let rem = dmg;
    if (!options.trueDamage && target.shield > 0) {
      let shieldMult = options.shieldBreakMult || 1;
      const verdictSb = fromMerc ? (mercSe.verdictShieldBreak || 0) : (heroSe.verdictShieldBreak || 0);
      const skySb = (target.isBoss || target.isElite) ? (fromMerc ? (mercSe.skybreakerShieldBreak || 0) : (heroSe.skybreakerShieldBreak || 0)) : 0;
      shieldMult = Math.max(shieldMult, verdictSb || 1, skySb || 1);
      const vsShield = Math.round(rem * shieldMult);
      const absorbed = Math.min(target.shield, vsShield);
      target.shield -= absorbed;
      if (absorbed > 0 && run.wave) run.wave.lastEffectiveDamageTs = run.elapsed;
      rem = Math.max(0, Math.round((vsShield - absorbed) / Math.max(1, shieldMult)));
      if (rem === 0) {
        const dmgNumMode = appState?.persistent?.shared?.vfx?.damageNumbers || "off";
        if (dmgNumMode === "all") {
          pushFloatingText(run, target.x, target.y - target.radius - 4, `${vsShield}`, "#60a5fa", false, data);
          if (run.floatingTexts.length > 32) run.floatingTexts.shift();
        }
        target.hitFlash = 0.08;
        run.damageDealt += vsShield;
        run.maxSingleHit = Math.max(run.maxSingleHit || 0, Math.round(vsShield));
        recordRunDamage(run, vsShield);
        this._recordSourceDamage(run, data, vsShield, color, options, isCrit);
        this.audio?.playHit(false);
        return vsShield;
      }
    }

    const dealt = Math.min(rem, Math.max(0, target.hp));
    target.hp -= rem;
    if (dealt > 0 && run.wave) run.wave.lastEffectiveDamageTs = run.elapsed;
    target.hitFlash = 0.11;
    target.hitSquash = isCrit ? 1.0 : 0.65;
    run.damageDealt += dmg;
    const effDealt = dealt > 0 ? dealt : dmg;
    run.maxSingleHit = Math.max(run.maxSingleHit || 0, Math.round(effDealt));
    recordRunDamage(run, effDealt);
    this._recordSourceDamage(run, data, effDealt, color, options, isCrit);
    const hitAngle = Math.atan2(target.y - srcY, target.x - srcX);
    pushHitSpark(
      run,
      target.x,
      target.y,
      hitAngle,
      options.trueDamage ? "#fef08a" : color || "#f8fafc",
      isCrit,
      options.pantheon || run.pantheonId || null,
      getVfxProfile(appState, run)
    );

    // 狀態與減益施加
    if (target.hp > 0) {
      if (options.burnDamagePerTick > 0) {
        target.burnTimer = Math.max(target.burnTimer || 0, options.burnDuration || 2.5);
        target.burnDmg = Math.max(target.burnDmg || 0, options.burnDamagePerTick);
      }
      if (options.bleedDmg > 0) {
        target.burnTimer = Math.max(target.burnTimer || 0, 2.5);
        target.burnDmg = Math.max(target.burnDmg || 0, options.bleedDmg);
      }
      if (options.poisonDot) {
        target.burnTimer = Math.max(target.burnTimer || 0, 3.0);
        target.burnDmg = Math.max(target.burnDmg || 0, Math.max(8, Math.round(rawDmg * 0.25)));
      }
      if (options.wuxingElement) {
        if (!target.wuxingMarks) target.wuxingMarks = {};
        target.wuxingMarks[options.wuxingElement] = run.elapsed + 8.0;
      }
      if (options.wetMark) {
        target.wetUntil = Math.max(target.wetUntil || 0, run.elapsed + 4.5);
      }
      if (options.petrifyBonus > 0) {
        target.petrifyBonus = Math.max(target.petrifyBonus || 0, options.petrifyBonus);
        target.petrifyBonusUntil = Math.max(target.petrifyBonusUntil || 0, run.elapsed + 3.0);
      }
      if (options.weakenedPct > 0) {
        target.weakenedPct = Math.max(target.weakenedPct || 0, options.weakenedPct);
        target.weakenedTimer = Math.max(target.weakenedTimer || 0, run.elapsed + 3.5);
      }
      if (!fromMerc && (heroSe.emberCritBurn || 0) > 0 && isCrit && Math.random() < heroSe.emberCritBurn) {
        target.burnTimer = Math.max(target.burnTimer || 0, 2.5);
        target.burnDmg = Math.max(target.burnDmg || 0, Math.max(6, Math.round(dmg * 0.22)));
      }
      if (options.slowPct > 0) {
        target.slowPct = Math.max(target.slowPct || 0, options.slowPct);
        target.slowTimer = Math.max(target.slowTimer || 0, options.slowDuration || 1.6);
      }
      if (!fromMerc && (heroSe.frostFangSlow || 0) > 0) {
        target.slowPct = Math.max(target.slowPct || 0, heroSe.frostFangSlow);
        target.slowTimer = Math.max(target.slowTimer || 0, 1.8);
      }
      if (options.freezeDuration > 0 && !target.isBoss) {
        target.freezeTimer = Math.max(target.freezeTimer || 0, options.freezeDuration);
      }
      if (options.armorShred > 0) {
        target.armorShredPct = Math.max(target.armorShredPct || 0, options.armorShred);
        target.armorShredTimer = Math.max(target.armorShredTimer || 0, run.elapsed + 4.0);
      }
      if (!fromMerc && isCrit && (heroSe.titanCritShred || 0) > 0) {
        target.armorShredPct = Math.max(target.armorShredPct || 0, heroSe.titanCritShred);
        target.armorShredTimer = Math.max(target.armorShredTimer || 0, run.elapsed + 4.0);
      }
      if (!fromMerc && (target.isBoss || target.isElite) && (heroSe.skybreakerArmorShred || 0) > 0) {
        target.armorShredPct = Math.max(target.armorShredPct || 0, heroSe.skybreakerArmorShred);
        target.armorShredTimer = Math.max(target.armorShredTimer || 0, run.elapsed + 4.0);
      }
      if (options.vulnerablePct > 0) {
        target.vulnerablePct = Math.max(target.vulnerablePct || 0, options.vulnerablePct);
        target.vulnerableTimer = Math.max(target.vulnerableTimer || 0, run.elapsed + 4.0);
      }
      if (fromMerc) {
        if ((mercSe.reaperVulnerablePct || 0) > 0) {
          target.vulnerablePct = Math.max(target.vulnerablePct || 0, mercSe.reaperVulnerablePct);
          target.vulnerableTimer = Math.max(target.vulnerableTimer || 0, run.elapsed + 4.0);
        }
        if ((mercSe.reaperArmorShred || 0) > 0) {
          target.armorShredPct = Math.max(target.armorShredPct || 0, mercSe.reaperArmorShred);
          target.armorShredTimer = Math.max(target.armorShredTimer || 0, run.elapsed + 4.0);
        }
        if ((mercSe.soulVisageDmgWeaken || 0) > 0) {
          target.weakenedPct = Math.max(target.weakenedPct || 0, mercSe.soulVisageDmgWeaken);
          target.weakenedTimer = Math.max(target.weakenedTimer || 0, run.elapsed + 4.0);
        }
        if ((target.isBoss || target.isElite) && (mercSe.skybreakerArmorShred || 0) > 0) {
          target.armorShredPct = Math.max(target.armorShredPct || 0, mercSe.skybreakerArmorShred);
          target.armorShredTimer = Math.max(target.armorShredTimer || 0, run.elapsed + 4.0);
        }
      } else if ((heroSe.soulVisageDmgWeaken || 0) > 0) {
        target.weakenedPct = Math.max(target.weakenedPct || 0, heroSe.soulVisageDmgWeaken);
        target.weakenedTimer = Math.max(target.weakenedTimer || 0, run.elapsed + 4.0);
      }
      if (options.antiHeal) {
        target.antiHealUntil = Math.max(target.antiHealUntil || 0, run.elapsed + 4.5);
      }
      if (options.sealAffixDuration > 0) {
        target.affixSealedUntil = Math.max(target.affixSealedUntil || 0, run.elapsed + options.sealAffixDuration);
      }
      if (options.blightMark) {
        target.blightTimer = Math.max(target.blightTimer || 0, run.elapsed + 4.5);
      }
    }

    const leechEff = run.leechEfficiency ?? 1.0;
    if (fromMerc) {
      const m = run.merc;
      if (dealt > 0 && m?.alive && (m.stats?.lifeLeechPct || 0) > 0 && m.hp < m.maxHp) {
        m.hp = Math.min(m.maxHp, m.hp + dealt * m.stats.lifeLeechPct * leechEff);
      }
    } else if (dealt > 0 && (run.heroStats.lifeLeechPct > 0 || (options.leechPct || 0) > 0) && run.player.hp > 0 && run.player.hp < run.heroStats.maxHp) {
      const lowHpBonus = (heroSe.lowHpLeechBonus || 0) > 0 && run.player.hp < run.heroStats.maxHp * 0.45 ? 1 + heroSe.lowHpLeechBonus : 1;
      const totLeech = (run.heroStats.lifeLeechPct || 0) + (options.leechPct || 0);
      const leech = dealt * totLeech * leechEff * lowHpBonus;
      run.player.hp = Math.min(run.heroStats.maxHp, run.player.hp + leech);
    }
    if (!fromMerc && isCrit && (options.critHealPct || 0) > 0 && run.player.hp > 0 && (run.player.critHealIcd || 0) <= 0) {
      run.player.critHealIcd = 0.12;
      run.player.hp = Math.min(run.heroStats.maxHp, run.player.hp + run.heroStats.maxHp * options.critHealPct);
    }
    this.audio?.playHit(isCrit);
    if (isCrit && !fromMerc) {
      const vfxQ = getVfxProfile(appState, run).quality;
      this.addShake(run, target.isBoss ? 3.4 : 2.8, vfxQ);
      if (target.isBoss) this.addHitstop(run, 0.024, vfxQ);
    }

    const kbMult = !fromMerc && isCrit && (heroSe.titanCritShred || 0) > 0 ? 1.65 : 1;
    if (knockback > 0 && !target.isBoss) {
      const dx = target.x - srcX;
      const dy = target.y - srcY;
      const len = Math.hypot(dx, dy) || 1;
      target.kx += (dx / len) * knockback * kbMult;
      target.ky += (dy / len) * knockback * kbMult;
    }

    const dmgNumMode = appState?.persistent?.shared?.vfx?.damageNumbers || "off";
    if (dmgNumMode === "all" || (dmgNumMode === "crit" && (isCrit || options.trueDamage))) {
      pushFloatingText(run, target.x, target.y - target.radius, isCrit ? `${dmg}!` : `${dmg}`, options.trueDamage ? "#fef08a" : isCrit ? "#fde047" : color || "#f8fafc", isCrit, data);
      if (run.floatingTexts.length > 32) run.floatingTexts.shift();
    }

    // 雷霆裂爪：暴擊觸發迷你連鎖電弧（skipProc 防護避免無窮遞迴）
    if (!fromMerc && !options.skipProc && isCrit && (heroSe.stormClawChain || 0) > 0) {
      const maxJump = Math.round(heroSe.stormClawChain);
      const chainTargets = run.enemies
        .filter((e) => e && e.id !== target.id && e.hp > 0 && distSq(e.x, e.y, target.x, target.y) <= 170 * 170)
        .slice(0, maxJump);
      for (const ct of chainTargets) {
        run.effects.push({ type: "bolt", x: ct.x, y: ct.y, radius: 28, color: "#38bdf8", secondaryColor: "#fef08a", life: 0.18, maxLife: 0.18 });
        this._dealDamage(appState, ct, Math.max(8, dmg * 0.45), 0, target.x, target.y, 20, "#38bdf8", callbacks, {
          element: "lightning", skipCoreEvent: true, skipProc: true,
          sourceKey: "chain_proc", sourceLabel: "神裝連鎖電弧",
        });
      }
    }

    // 觸發八大神系核心事件
    if (!options.skipCoreEvent) {
      onCoreEvent(this, appState, "enemy_hit", {
        enemy: target,
        isCrit,
        fromMerc: Boolean(options.fromMerc),
        isWeaponAttack: Boolean(options.isWeaponAttack),
        fromMinion: Boolean(options.fromMinion),
        sinAdd: options.sinAdd || 0,
        alchemyElement: options.alchemyElement || null,
        skipCoreEvent: false,
      }, callbacks);
    }

    // 希臘命運金絲傷害共享傳導（嚴格加上 fromTether 與 skipCoreEvent 防護避免無窮遞迴）
    if (!options.fromTether && !options.skipCoreEvent && target.tetheredUntil > run.elapsed && run.tethers.length > 0) {
      const sharedIds = new Set();
      let sharePct = 0.45;
      for (const th of run.tethers) {
        if (th.symbiotic || !th.enemyIds?.includes(target.id)) continue;
        sharePct = Math.max(sharePct, th.sharePct || 0.45);
        for (const eid of th.enemyIds) {
          if (eid !== target.id) sharedIds.add(eid);
        }
      }
      if (sharedIds.size > 0) {
        const shareDmg = Math.max(1, Math.round(dmg * sharePct));
        for (const eid of sharedIds) {
          const linked = run.enemies.find((e) => e.id === eid && e.hp > 0);
          if (linked) {
            this._dealDamage(appState, linked, shareDmg, 0, target.x, target.y, 0, "#f5d0fe", callbacks, {
              element: dmgElement || "shadow",
              fromTether: true,
              skipCoreEvent: true,
              skipProc: true,
              sourceKey: "fate_share", sourceLabel: "命運金絲共鳴",
            });
          }
        }
      }
    }

    if (target.hp <= 0) {
      if (target.isGoblin) this._killGoblin(appState, target, callbacks);
      else this._killEnemy(appState, target, callbacks);
    }
    return dmg;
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
    const gbActNum = run.stage.actNum || (() => {
      const order = ["midgard", "kunlun", "olympus", "duat", "empyrean", "yomi", "naraka", "abyss"];
      return order.indexOf(String(run.stage?.realmId || "")) + 1;
    })();
    const drops = rollTreasureClass(gb.tcId, {
      ilvl: Math.min(99, (run.stage.ilvl || 1) + 2),
      magicFind: effMf,
      pantheonId: run.pantheonId,
      difficultyId: run.difficultyId,
      mode: run.mode,
      fearTier: run.fearTier,
      runId: run.runId,
      actNum: gbActNum,
      monsterRank: "goblin",
      allowCampaignTc87: run.mode === "campaign" && run.difficultyId === "judgment" && gbActNum >= 7,
    }, data);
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

    onCoreEvent(this, appState, "enemy_killed", { enemy }, callbacks);

    const activeChar = getActiveCharacter(appState.persistent);
    const xpGainMult = 1 + (run.heroStats?.xpGainPct || 0);
    if (activeChar && (enemy.isBoss || enemy.isElite)) {
      const bonusMult = enemy.isMiniBoss ? 0.95 : enemy.isBoss ? 1.5 : 0.35;
      const charXpBonus = Math.max(1, Math.round(enemy.xp * bonusMult * xpGainMult));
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
      const vfxQ = getVfxProfile(appState, run).quality;
      this.addShake(run, enemy.isMiniBoss ? 10 : 13, vfxQ);
      this.addHitstop(run, enemy.isMiniBoss ? 0.038 : 0.06, vfxQ);
      pushDecal(run, enemy.x, enemy.y, enemy.isMiniBoss ? 68 : 85, "rgba(250, 204, 21, 0.25)", "crack", data);
    }

    const gemXp = Math.max(1, Math.round(enemy.xp * (enemy.xpMultLocal ?? 1)));
    run.xpGems.push({
      x: enemy.x,
      y: enemy.y,
      value: gemXp,
      color: enemy.isBoss ? "#f59e0b" : enemy.isElite ? "#facc15" : "#38bdf8",
      radius: enemy.isBoss ? 9 : enemy.isElite ? 7 : 5,
    });
    this._mergeXpGemsIfNeeded(run, data);

    const effMf = (run.heroStats.magicFind || 0) + (run.mfBonus || 0);
    const waveCfg = data.realms.waveConfig || {};
    const actNum = run.stage.actNum || (() => {
      const order = ["midgard", "kunlun", "olympus", "duat", "empyrean", "yomi", "naraka", "abyss"];
      return order.indexOf(String(run.stage?.realmId || "")) + 1;
    })();
    const monsterRank = enemy.isBoss ? "boss" : enemy.isMiniBoss ? "miniboss" : enemy.isElite ? "elite" : "trash";
    const mlvlOffset = enemy.isBoss ? 4 : enemy.isMiniBoss ? 3 : enemy.isElite ? 2 : 0;
    const mlvl = Math.min(99, (run.stage.ilvl || 1) + mlvlOffset);
    const dropCtx = {
      ilvl: mlvl,
      magicFind: effMf,
      pantheonId: run.pantheonId,
      difficultyId: run.difficultyId,
      mode: run.mode,
      fearTier: run.fearTier,
      runId: run.runId,
      actNum,
      monsterRank,
      allowCampaignTc87: run.mode === "campaign" && run.difficultyId === "judgment" && actNum >= 7 && monsterRank !== "trash",
      isQuestDrop: Boolean(enemy.isBoss && run.isQuestDrop),
    };
    const drops = [];
    if (enemy.isMiniBoss) {
      const rolls = waveCfg.miniBossLootRolls ?? 1;
      for (let r = 0; r < rolls; r++) {
        drops.push(...rollTreasureClass(enemy.tcId, dropCtx, data));
      }
      const tier = run.stage.tier || 1;
      drops.push({ type: "gold", amount: randomInt(25 * tier, 50 * tier) });
    } else if (enemy.isBoss || enemy.isElite || Math.random() < (enemy.dropMultLocal ?? 1)) {
      drops.push(...rollTreasureClass(enemy.tcId, dropCtx, data));
    }
    this._trySpawnSunderDrop(run, enemy, data);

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
      recordBossKill(run, enemy);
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
      recordBossKill(run, enemy);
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

    const heroSe = run.heroStats?.specialEffects || {};
    let adjRaw = rawDmg;
    const blockRes = onCoreEvent(this, appState, "before_player_hurt", { rawDmg, sourceEnemy }, {});
    if (blockRes?.blocked) {
      player.invulnTimer = Math.max(player.invulnTimer, 0.22);
      return;
    }
    if (Number.isFinite(blockRes?.damageMult)) {
      adjRaw *= blockRes.damageMult;
    } else if (
      (run.heroStats?.dodgeChance || 0) > 0 &&
      Math.random() < run.heroStats.dodgeChance * (sourceEnemy?.isBoss ? 0.5 : 1)
    ) {
      player.invulnTimer = Math.max(player.invulnTimer, 0.2);
      this._pushText(run, player.x, player.y - 36, "閃避", "#a7f3d0", false);
      return;
    }
    if (sourceEnemy?.weakenedTimer > run.elapsed && (sourceEnemy.weakenedPct || 0) > 0) {
      adjRaw *= Math.max(0.25, 1 - sourceEnemy.weakenedPct);
    }
    const rules = data.vessels.combatRules;
    const armor = run.heroStats.armor;
    const rawMit = Math.min(rules.maxArmorReduction, armor / (armor + rules.armorConstant));
    const effPenalty = Math.max(0, (run.armorReductionPenalty || 0) - (run.heroStats.armorPenaltyResist || 0));
    const effectiveMit = Math.max(0, rawMit - effPenalty);
    let dmg = Math.max(1, Math.round(adjRaw * (1 - effectiveMit)));

    // 百分比減傷
    const dr = Math.min(0.75, Math.max(0, run.heroStats.damageReductionPct || 0));
    if (dr > 0) dmg = Math.max(1, Math.round(dmg * (1 - dr)));
    // 堅壁光甲：承受精英／首領撞擊傷害 -15%
    const wardenDr = Math.max(heroSe.wardenBossDr || 0, run.merc?.alive ? (run.merc.stats?.specialEffects?.wardenBossDr || 0) : 0);
    if (wardenDr > 0 && sourceEnemy && (sourceEnemy.isElite || sourceEnemy.isBoss)) {
      dmg = Math.max(1, Math.round(dmg * (1 - wardenDr)));
    }
    // 物理破免板自身承傷代價
    if ((run.heroStats.playerDamageTakenPct || 0) > 0) {
      dmg = Math.max(1, Math.round(dmg * (1 + run.heroStats.playerDamageTakenPct)));
    }

    // 日本式神分攤傷害（japanese_a4）
    const activeChar = getActiveCharacter(appState.persistent);
    if (activeChar?.pantheonId === "japanese" && run.allies?.length > 0) {
      const shikiUnits = run.allies.filter((a) => a.alive && String(a.unitType || "").startsWith("shiki_"));
      const perUnit = getTreePassiveValue(activeChar, data, "shikiDamageSharePerUnit", 0);
      if (perUnit > 0 && shikiUnits.length > 0) {
        const shareMax = getTreePassiveValue(activeChar, data, "shikiDamageShareMax", 0.18);
        const rank = activeChar.treeRanks?.japanese_a4 || 1;
        const shareRatio = Math.min(shareMax, perUnit * rank * shikiUnits.length);
        const redirected = Math.round(dmg * shareRatio);
        if (redirected > 0) {
          dmg = Math.max(1, dmg - redirected);
          const each = Math.max(1, Math.round(redirected / shikiUnits.length));
          for (const su of shikiUnits) {
            su.hp -= each;
            su.hitFlash = 0.12;
            if (su.hp <= 0) su.alive = false;
          }
        }
      }
    }

    // 護盾優先吸收
    let hpDmg = dmg;
    const prevShield = player.shield || 0;
    if (prevShield > 0) {
      const absorbed = Math.min(prevShield, hpDmg);
      player.shield -= absorbed;
      hpDmg -= absorbed;
      if (absorbed > 0) {
        pushFloatingText(run, player.x, player.y - 40, `盾-${absorbed}`, "#60a5fa", false, data);
      }
      // norse_b5 永冬冰盾 frostShatterOnBreak：破盾瞬間向外迸射冰刺炸傷敵群
      if (player.shield <= 0 && (player.frostShatterCd || 0) <= 0 && run.skillBuffs?.some((b) => b.timer > 0 && b.frostShatterOnBreak)) {
        player.frostShatterCd = 1.5;
        const shR = 175;
        const shDmg = Math.max(46, Math.round(run.heroStats.maxHp * 0.14));
        run.effects.push({ type: "burst_ring", x: player.x, y: player.y, radius: shR, color: "#7dd3fc", secondaryColor: "#e0f2fe", pantheon: "norse", life: 0.42, maxLife: 0.42 });
        pushFloatingText(run, player.x, player.y - 54, "永冬破盾爆刺!", "#bae6fd", true, data);
        for (let i = run.enemies.length - 1; i >= 0; i--) {
          const e = run.enemies[i];
          if (!e || e.hp <= 0) continue;
          if (Math.hypot(e.x - player.x, e.y - player.y) <= shR + e.radius) {
            this._dealDamage(appState, e, shDmg, run.heroStats.critChance, player.x, player.y, 130, "#7dd3fc", {}, {
              element: "cold", slowPct: 0.45, slowDuration: 2.2, skipCoreEvent: true, skipProc: true,
              sourceKey: "frost_shatter", sourceLabel: "永冬破盾爆刺",
            });
          }
        }
      }
    }

    // 天穹御神鎧：受致命傷時每 90s 保留 1 HP 並轉化 30% 最大生命護盾緩衝
    if (hpDmg >= player.hp && (heroSe.valkyrieFatalShield || 0) > 0 && (player.valkyrieFatalCd || 0) <= 0) {
      player.hp = 1;
      player.valkyrieFatalCd = 90;
      grantHeroShield(run, run.heroStats.maxHp * heroSe.valkyrieFatalShield, null, 0.9);
      player.invulnTimer = Math.max(1.2, data.vessels.protagonist.invulnSeconds);
      pushFloatingText(run, player.x, player.y - 54, "天穹護命！", "#fde047", true, data);
      spawnRingParticles(run, player.x, player.y, 24, "#fde047", 170, data);
      return;
    }

    const srcName = sourceEnemy?.name || (sourceEnemy?.isProjectile ? "敵方彈幕" : "魔物攻擊");
    const srcTier = sourceEnemy?.isBoss
      ? sourceEnemy.isMiniBoss
        ? "小首領"
        : sourceEnemy.isSubBoss
        ? "關底副王"
        : "關底大首領"
      : sourceEnemy?.isElite
      ? "精英魔物"
      : "魔物";
    if (!Array.isArray(run.recentDamageTaken)) run.recentDamageTaken = [];
    run.recentDamageTaken.push({
      ts: Number((run.elapsed || 0).toFixed(2)),
      sourceName: srcName,
      sourceTier: srcTier,
      hpDmg: Math.max(0, Math.round(hpDmg)),
      shieldAbsorbed: Math.max(0, Math.round(dmg - hpDmg)),
      totalDmg: Math.max(0, Math.round(dmg)),
    });
    const cutoff = (run.elapsed || 0) - 6.0;
    while (run.recentDamageTaken.length > 12 || (run.recentDamageTaken.length > 0 && run.recentDamageTaken[0].ts < cutoff)) {
      run.recentDamageTaken.shift();
    }

    player.hp -= hpDmg;
    if (player.hp <= 0) {
      run.killerInfo = {
        name: srcName,
        tier: srcTier,
        hpDmg: Math.max(0, Math.round(hpDmg)),
        totalDmg: Math.max(0, Math.round(dmg)),
        elapsed: Number((run.elapsed || 0).toFixed(2)),
        recentHits: run.recentDamageTaken.filter((h) => (run.elapsed || 0) - h.ts <= 3.5).slice(-6),
      };
    }
    player.invulnTimer = data.vessels.protagonist.invulnSeconds;
    if (player.anim) player.anim.hitSquash = hpDmg > 0 ? 0.9 : 0.55;
    this.audio?.playPlayerHurt();
    this.addShake(run, hpDmg > 0 ? 6.5 : 3.0);
    if (hpDmg > 0) {
      pushFloatingText(run, player.x, player.y - 28, `-${hpDmg}`, "#fb7185", false, data);
      spawnRingParticles(run, player.x, player.y, 12, "#fb7185", 95, data);
    }

    // egyptian_b2 金紗護壁 scarabCounterCount：受擊時飛出吸血聖甲蟲反咬敵人
    if ((player.scarabCounterCd || 0) <= 0) {
      let scCount = 0;
      for (const bf of run.skillBuffs || []) {
        if (bf.timer > 0 && bf.scarabCounterCount > 0) scCount = Math.max(scCount, bf.scarabCounterCount);
      }
      if (scCount > 0) {
        player.scarabCounterCd = 1.2;
        const baseAng = sourceEnemy ? Math.atan2(sourceEnemy.y - player.y, sourceEnemy.x - player.x) : player.facing || 0;
        for (let k = 0; k < scCount; k++) {
          const a = baseAng + (k - (scCount - 1) * 0.5) * 0.55;
          run.playerProjectiles.push({
            id: generateUid("scb"),
            skillId: "egyptian_b2",
            pantheon: "egyptian",
            shape: "wisp",
            element: "physical",
            x: player.x,
            y: player.y,
            vx: Math.cos(a) * 440,
            vy: Math.sin(a) * 440,
            speed: 440,
            radius: 10,
            life: 1.8,
            maxLife: 1.8,
            damage: Math.max(24, Math.round((run.heroStats.armor || 10) * 1.4 + 28)),
            critChance: run.heroStats.critChance,
            homing: true,
            pierce: 0,
            bounces: 0,
            leechPct: 0.15,
            hitSet: new Set(),
            color: "#eab308",
            secondaryColor: "#fef08a",
          });
        }
      }
    }

    // 鐵皮戰袍：受擊反震周圍敵人並微幅擊退
    if (heroSe.ironbarkThorns) {
      const thornR = 135;
      const thornDmg = Math.max(10, Math.round(adjRaw * 0.45 + (armor || 0) * 0.6));
      for (let i = run.enemies.length - 1; i >= 0; i--) {
        const e = run.enemies[i];
        if (!e || e.hp <= 0) continue;
        if (Math.hypot(e.x - player.x, e.y - player.y) <= thornR + e.radius) {
          this._dealDamage(appState, e, thornDmg, 0, player.x, player.y, 110, "#94a3b8", {}, {
            element: "physical", skipCoreEvent: true, skipProc: true,
            sourceKey: "thorns", sourceLabel: "反傷震波",
          });
        }
      }
    }

    // 多詞綴嗜血精英或吸血首領回復（禁癒律法阻斷）
    const antiHealed = sourceEnemy?.antiHealUntil > run.elapsed;
    const affixes = Array.isArray(sourceEnemy?.affixes) && sourceEnemy.affixes.length > 0
      ? sourceEnemy.affixes
      : sourceEnemy?.affix ? [sourceEnemy.affix] : [];
    const vamp = affixes.find((a) => a.id === "vampiric" && a.lifestealPct);
    const bossLeech = sourceEnemy?.isBoss && sourceEnemy.tpl?.lifestealPct ? sourceEnemy.tpl.lifestealPct : 0;
    const totalLeech = (vamp?.lifestealPct || 0) || bossLeech;
    if (!antiHealed && totalLeech > 0 && sourceEnemy?.hp > 0) {
      const heal = Math.round(sourceEnemy.maxHp * totalLeech * (sourceEnemy.isBoss ? 0.35 : 1));
      sourceEnemy.hp = Math.min(sourceEnemy.maxHp, sourceEnemy.hp + heal);
      pushFloatingText(run, sourceEnemy.x, sourceEnemy.y - sourceEnemy.radius - 10, `+${heal}`, "#fb7185", false, data);
    } else if (antiHealed && sourceEnemy?.edictTimer > run.elapsed) {
      onCoreEvent(this, appState, "edict_violation", { enemy: sourceEnemy }, {});
    }

    // 寒冰環減速 / 詛咒破甲（三摩地與永恆神甲免疫，狀態抗性縮短；星步神履受擊清減速加速）
    let statsDirty = false;
    if ((heroSe.celestialPostHitHaste || 0) > 0) {
      player.slowTimer = 0;
      player.slowPct = 0;
      player.celestialHasteTimer = heroSe.celestialPostHitHaste;
      statsDirty = true;
    } else if (!run.heroStats.statusImmune) {
      const resMult = Math.max(0.15, 1 - Math.min(0.85, Math.max(-0.36, run.heroStats.statusResist || 0)));
      if (slowInfo && slowInfo.slowPct > 0) {
        player.slowPct = slowInfo.slowPct;
        player.slowTimer = slowInfo.slowDuration * resMult;
        statsDirty = true;
      }
      if (curseInfo && curseInfo.duration > 0) {
        player.curseTimer = Math.max(player.curseTimer || 0, curseInfo.duration * resMult);
        pushFloatingText(run, player.x, player.y - 46, "破甲詛咒", "#c084fc", false, data);
        statsDirty = true;
      }
    }
    if (statsDirty) {
      run.heroStats = computeHeroStats(appState.persistent, run, data);
    }

    onCoreEvent(this, appState, "player_hurt", { dmg: hpDmg, sourceEnemy }, {});
  }

  _damageMerc(appState, rawDmg, callbacks, sourceEnemy = null) {
    const run = appState.run;
    const m = run.merc;
    if (!m || !m.alive || m.invulnTimer > 0) return;
    const data = appState.data;
    const rules = data.vessels.combatRules;
    let adjRaw = rawDmg;
    if (sourceEnemy?.weakenedTimer > run.elapsed && (sourceEnemy.weakenedPct || 0) > 0) {
      adjRaw *= Math.max(0.25, 1 - sourceEnemy.weakenedPct);
    }
    let extraArmor = 0;
    let extraDr = 0;
    for (const dm of run.domains || []) {
      if (Math.hypot(m.x - dm.x, m.y - dm.y) <= dm.radius) {
        if (dm.allyArmor > 0) extraArmor += dm.allyArmor;
        if (dm.allyDamageRed > 0) extraDr += dm.allyDamageRed;
      }
    }
    let mercAscended = false;
    for (const bf of run.skillBuffs || []) {
      if (bf.timer <= 0) continue;
      if (bf.allyDamageRed > 0) extraDr += bf.allyDamageRed;
      if (bf.ascendMerc) mercAscended = true;
    }
    const armor = (m.stats?.armor || 0) + extraArmor;
    const rawMit = Math.min(rules.maxArmorReduction, armor / (armor + rules.armorConstant));
    const effPenalty = Math.max(0, (run.armorReductionPenalty || 0) - (run.heroStats.armorPenaltyResist || 0));
    const effectiveMit = Math.max(0, rawMit - effPenalty);
    const heroMercDr = Math.min(0.75, Math.max(0, run.heroStats.mercDamageReductionPct || 0));
    const selfDr = Math.min(0.75, Math.max(0, (m.stats?.damageReductionPct || 0) + extraDr));
    const wardenDr = Math.max(run.heroStats.specialEffects?.wardenBossDr || 0, m.stats?.specialEffects?.wardenBossDr || 0);
    let dmg = Math.max(1, Math.round(adjRaw * (1 - effectiveMit) * (1 - heroMercDr) * (1 - selfDr)));
    if (wardenDr > 0 && sourceEnemy && (sourceEnemy.isElite || sourceEnemy.isBoss)) {
      dmg = Math.max(1, Math.round(dmg * (1 - wardenDr)));
    }

    if ((m.shield || 0) > 0) {
      const ab = Math.min(m.shield, dmg);
      m.shield -= ab;
      dmg -= ab;
    }
    if (dmg > 0) m.hp -= dmg;
    m.invulnTimer = 0.42;
    m.hitFlash = 0.14;
    if (dmg > 0) pushFloatingText(run, m.x, m.y - 28, `-${dmg}`, "#94a3b8", false, data);

    if (m.hp <= 0) {
      if (mercAscended) {
        m.hp = 1;
        pushFloatingText(run, m.x, m.y - 42, "金翼不倒!", "#fef08a", true, data);
        return;
      }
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

    let domRegen = 0;
    let domAspd = 0;
    for (const dm of run.domains || []) {
      if (Math.hypot(m.x - dm.x, m.y - dm.y) <= dm.radius) {
        if (dm.allyRegen > 0) domRegen += dm.allyRegen;
        if (dm.allyAspd > 0) domAspd += dm.allyAspd;
      }
    }
    let mercCritAdd = 0;
    let mercCritDmgAdd = 0;
    let mercSpdAdd = 0;
    let mercDmgMult = 1.0;
    let mercAspdMult = 1.0 + domAspd;
    let mercAscended = false;
    for (const bf of run.skillBuffs || []) {
      if (bf.timer <= 0) continue;
      if (bf.allyFrenzyPct > 0) mercAspdMult += bf.allyFrenzyPct;
      if (bf.buffMerc) {
        mercCritAdd += bf.critChanceBonus || 0;
        mercCritDmgAdd += bf.critDamageBonus || 0;
        mercSpdAdd += bf.moveSpeedBonus || 0;
      }
      if (bf.ascendMerc) {
        mercAscended = true;
        mercDmgMult *= 2.0;
        mercAspdMult *= 1.5;
      }
    }
    m.ascended = mercAscended;

    if (m.invulnTimer > 0) m.invulnTimer = Math.max(0, m.invulnTimer - dt);
    if (m.hitFlash > 0) m.hitFlash = Math.max(0, m.hitFlash - dt);
    const totalRegen = (mStats.hpRegen || 0) + domRegen;
    if (totalRegen > 0 && m.hp < m.maxHp) {
      m.hp = Math.min(m.maxHp, m.hp + totalRegen * dt);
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

    m.vx = moveX * (mStats.moveSpeed + mercSpdAdd);
    m.vy = moveY * (mStats.moveSpeed + mercSpdAdd);
    m.x = clamp(m.x + m.vx * dt, 40, (run.arenaWidth || rules.arenaWidth) - 40);
    m.y = clamp(m.y + m.vy * dt, 40, (run.arenaHeight || rules.arenaHeight) - 40);
    if (Math.hypot(moveX, moveY) > 0.1) {
      m.facing = Math.atan2(moveY, moveX);
      m.walkPhase += dt * 9.5;
    }

    // 攻擊循環
    m.attackTimer -= dt * mercAspdMult;
    if (target && m.attackTimer <= 0) {
      const dx = target.x - m.x;
      const dy = target.y - m.y;
      const d = Math.hypot(dx, dy) || 1;
      if (d <= mStats.attackRange + (target.radius || 14)) {
        m.attackTimer = mStats.attackCooldown;
        m.facing = Math.atan2(dy, dx);
        const effMercDmg = mStats.damage * mercDmgMult;
        const effMercCrit = mStats.critChance + mercCritAdd;
        const prevCd = mStats.critDamage;
        if (mercCritDmgAdd > 0) mStats.critDamage = prevCd + mercCritDmgAdd;
        if (model?.attackType === "melee_cleave") {
          const aoeR = mStats.aoeRadius || 88;
          triggerActorAnim(m.anim, "slash", m.facing, mercAscended ? "#fde047" : model.color || "#38bdf8", 0.22);
          pushSlashArc(run, m.x, m.y, m.facing, Math.min(82, aoeR * 0.85), mercAscended ? "#fde047" : model.color || "#38bdf8", "#e0f2fe", run.pantheonId || "norse", getVfxProfile(appState, run));
          run.effects.push({
            type: "burst_ring",
            x: m.x,
            y: m.y,
            radius: aoeR,
            color: mercAscended ? "#fde047" : model.color || "#38bdf8",
            secondaryColor: "#e0f2fe",
            pantheon: run.pantheonId || "norse",
            petals: 0,
            isEcho: true,
            life: 0.22,
            maxLife: 0.22,
          });
          for (let j = run.enemies.length - 1; j >= 0; j--) {
            const e = run.enemies[j];
            if (!e || e.hp <= 0) continue;
            if (distSq(m.x, m.y, e.x, e.y) <= (aoeR + e.radius) * (aoeR + e.radius)) {
              this._dealDamage(appState, e, effMercDmg, effMercCrit, m.x, m.y, 120, "#7dd3fc", callbacks, { fromMerc: true });
            }
          }
          for (let j = run.goblins.length - 1; j >= 0; j--) {
            const gb = run.goblins[j];
            if (distSq(m.x, m.y, gb.x, gb.y) <= (aoeR + gb.radius) * (aoeR + gb.radius)) {
              this._dealDamage(appState, gb, effMercDmg, effMercCrit, m.x, m.y, 80, "#7dd3fc", callbacks, { fromMerc: true });
            }
          }
        } else {
          triggerActorAnim(m.anim, "shoot", m.facing, mercAscended ? "#fde047" : model?.color || "#f59e0b", 0.18);
          const spd = mStats.projectileSpeed || 420;
          const isOrb = model?.attackType === "arcane_orb";
          run.mercProjectiles.push({
            x: m.x,
            y: m.y,
            vx: (dx / d) * spd,
            vy: (dy / d) * spd,
            damage: effMercDmg,
            critChance: effMercCrit,
            radius: isOrb ? 9 : 5.5,
            aoeRadius: isOrb ? mStats.aoeRadius || 74 : 0,
            color: mercAscended ? "#fde047" : model?.color || "#f59e0b",
            life: 1.8,
          });
        }
        if (mercCritDmgAdd > 0) mStats.critDamage = prevCd;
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
            if (!e || e.hp <= 0) continue;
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
      if (gb.x > (run.arenaWidth || rules.arenaWidth) - 180) fx -= 0.9;
      if (gb.y < 180) fy += 0.9;
      if (gb.y > (run.arenaHeight || rules.arenaHeight) - 180) fy -= 0.9;
      const fLen = Math.hypot(fx, fy) || 1;
      gb.vx = (fx / fLen) * gb.speed;
      gb.vy = (fy / fLen) * gb.speed;
      gb.x = clamp(gb.x + (gb.vx + gb.kx) * dt, gb.radius + 20, (run.arenaWidth || rules.arenaWidth) - gb.radius - 20);
      gb.y = clamp(gb.y + (gb.vy + gb.ky) * dt, gb.radius + 20, (run.arenaHeight || rules.arenaHeight) - gb.radius - 20);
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
    const activeCharEn = getActiveCharacter(appState.persistent);
    const burnMult = 1 + (activeCharEn ? getTreePassiveSum(activeCharEn, data, "burnDmgPct", run.heroStats) : 0);

    for (let i = run.enemies.length - 1; i >= 0; i--) {
      const e = run.enemies[i];
      if (!e || e.hp <= 0) continue;
      if (e.hitFlash > 0) e.hitFlash = Math.max(0, e.hitFlash - dt);
      if (e.hitSquash > 0) e.hitSquash = Math.max(0, e.hitSquash - dt * 6.5);
      if (e.castWindupTimer > 0) e.castWindupTimer = Math.max(0, e.castWindupTimer - dt);
      e.windupGlow = Boolean(e.isBoss && (e.chargeState === "windup" || e.castWindupTimer > 0));
      e.walkPhase += dt * (e.isBoss ? 5.5 : 8.5);
      if (e.spriteAnims) {
        e.animTime = (e.animTime || 0) + dt;
        if (e.animState === "attack") {
          const atkClip = e.spriteAnims.attack;
          const atkDur = atkClip && atkClip.fps > 0 ? (atkClip.frames || 1) / atkClip.fps : 0.5;
          if (e.animTime >= atkDur) {
            e.animState = "idle";
            e.animTime = 0;
          }
        }
      }

      if (e.burnTimer > 0) {
        e.burnTimer -= dt;
        e.burnTickTimer -= dt;
        if (e.burnTickTimer <= 0) {
          e.burnTickTimer = rules.burnTickInterval;
          this._dealDamage(appState, e, e.burnDmg * burnMult, 0, e.x, e.y, 0, "#fb923c", callbacks, {
            element: "fire", skipCoreEvent: true, skipProc: true,
            sourceKey: "burn_dot", sourceLabel: "灼燒／流血持續傷",
          });
          if (e.hp <= 0) continue;
        }
      }

      if (e.slowTimer > 0) {
        e.slowTimer = Math.max(0, e.slowTimer - dt);
        if (e.slowTimer === 0) e.slowPct = 0;
      }
      if (e.freezeTimer > 0) {
        e.freezeTimer = Math.max(0, e.freezeTimer - dt);
        e.vx = 0;
        e.vy = 0;
        continue;
      }

      const dx = player.x - e.x;
      const dy = player.y - e.y;
      const d = Math.hypot(dx, dy) || 1;
      const nx = dx / d;
      const ny = dy / d;

      // 多詞綴精英主動技能（寒冰環 / 召雷，封印詞綴時跳過）
      if (e.isElite && !(e.affixSealedUntil > run.elapsed)) {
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
              this._damageMerc(appState, e.damage, callbacks, e);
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
              if (e.spriteAnims?.attack) {
                e.animState = "attack";
                e.animTime = 0;
              }
            }
          }
        }

        e.slamTimer -= dt;
        if (e.slamTimer <= 0) {
          e.slamTimer = e.tpl.slamCooldown;
          e.castWindupTimer = Math.max(e.castWindupTimer || 0, Math.min(0.65, e.tpl.slamWindup || 0.55));
          if (e.spriteAnims?.attack) {
            e.animState = "attack";
            e.animTime = 0;
          }
          const bossTheme = resolveBossVfxTheme(e.templateId, run.stage?.pantheon);
          const cntSlam = e.tpl.multiSlamCount || 1;
          for (let s = 0; s < cntSlam; s++) {
            const ox = s === 0 ? 0 : randomFloat(-110, 110);
            const oy = s === 0 ? 0 : randomFloat(-110, 110);
            const tg = {
              x: clamp(player.x + ox, 60, (run.arenaWidth || rules.arenaWidth) - 60),
              y: clamp(player.y + oy, 60, (run.arenaHeight || rules.arenaHeight) - 60),
              radius: e.tpl.slamRadius,
              timer: e.tpl.slamWindup + s * 0.16,
              duration: e.tpl.slamWindup + s * 0.16,
              damage: e.tpl.slamDamage * (run.stage.dmgScale || run.stage.enemyScale || 1),
              color: e.outlineColor || bossTheme.primary,
              bossTheme,
              bossId: e.templateId,
              sourceName: e.name,
              isBoss: true,
              isSubBoss: Boolean(e.isSubBoss),
              isMiniBoss: Boolean(e.isMiniBoss),
              isBossSlam: true,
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
          e.castWindupTimer = Math.max(e.castWindupTimer || 0, 0.36);
          if (e.spriteAnims?.attack) {
            e.animState = "attack";
            e.animTime = 0;
          }
          const bossTheme = resolveBossVfxTheme(e.templateId, run.stage?.pantheon);
          const cnt = e.tpl.novaCount || 10;
          e.novaSpin = (e.novaSpin || 0) + (e.tpl.spiralNova ? 0.34 : 0);
          const baseAng = Math.atan2(ny, nx) + e.novaSpin;
          const projMeta = {
            bossTheme,
            projShape: bossTheme.projShape,
            secondaryColor: bossTheme.secondary,
            sourceName: e.name,
            isBoss: true,
            isSubBoss: Boolean(e.isSubBoss),
            isMiniBoss: Boolean(e.isMiniBoss),
          };
          for (let k = 0; k < cnt; k++) {
            const ang = baseAng + (Math.PI * 2 * k) / cnt;
            this._spawnEnemyProjectile(run, e.x, e.y, Math.cos(ang), Math.sin(ang), e.tpl.projectileSpeed, e.damage * 0.85, e.tpl.projectileRadius, e.tpl.projectileColor || bossTheme.primary, data, projMeta);
          }
        }
        // 8 隻關底大首領專屬招牌技與多波連發佇列
        if (Array.isArray(e.signatureBurstQueue) && e.signatureBurstQueue.length > 0) {
          for (let qIdx = e.signatureBurstQueue.length - 1; qIdx >= 0; qIdx--) {
            const bItem = e.signatureBurstQueue[qIdx];
            bItem.delay -= dt;
            if (bItem.delay <= 0) {
              e.signatureBurstQueue.splice(qIdx, 1);
              bItem.fire();
            }
          }
        }
        if (e.bossTier === "final") {
          e.signatureTimer = (e.signatureTimer ?? 5.2) - dt;
          if (e.signatureTimer <= 0) {
            this._triggerBossSignatureSkill(appState, e, player, nx, ny, data);
          }
        }
        if (e.tpl.vortexCooldown) {
          e.vortexTimer = (e.vortexTimer ?? e.tpl.vortexCooldown * 0.75) - dt;
          if (e.vortexTimer <= 0) {
            e.vortexTimer = e.tpl.vortexCooldown;
            e.castWindupTimer = Math.max(e.castWindupTimer || 0, 0.45);
            if (e.spriteAnims?.attack) {
              e.animState = "attack";
              e.animTime = 0;
            }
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
              player.x = clamp(player.x - nx * pull, 36, (run.arenaWidth || rules.arenaWidth) - 36);
              player.y = clamp(player.y - ny * pull, 36, (run.arenaHeight || rules.arenaHeight) - 36);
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

      // 減速與星鑰時光沙漏（範圍 320px 內減緩 70%）
      let spdMult = e.slowTimer > 0 ? Math.max(0.25, 1 - (e.slowPct || 0)) : 1;
      if (run.timeSlowTimer > 0 && d <= 320) {
        spdMult *= Math.max(0.2, 1 - (run.timeSlowPct || 0.7));
      }
      const effDt = dt * spdMult;

      // 天界律法違規偵測（禁行 halt = 移動中；禁武 disarm = 衝鋒或攻擊中；支援雙敕 edictMap）
      if (e.edictTimer > run.elapsed && (!e._edictIcd || run.elapsed >= e._edictIcd)) {
        const moveSpd = Math.hypot(e.vx, e.vy);
        const haltActive = e.edictType === "halt" || e.edictType === "all_three" || (e.edictMap?.halt > run.elapsed);
        const disarmActive = e.edictType === "disarm" || e.edictType === "all_three" || (e.edictMap?.disarm > run.elapsed);
        const violatedHalt = haltActive && moveSpd > 25;
        const violatedDisarm = disarmActive && (e.chargeState === "charging" || (e.fireTimer !== undefined && e.fireTimer < 0.08));
        if (violatedHalt || violatedDisarm) {
          e._edictIcd = run.elapsed + 1.1;
          onCoreEvent(this, appState, "edict_violation", { enemy: e }, callbacks);
        }
      }

      e.x = clamp(e.x + (e.vx + e.kx) * effDt, e.radius + 10, (run.arenaWidth || rules.arenaWidth) - e.radius - 10);
      e.y = clamp(e.y + (e.vy + e.ky) * effDt, e.radius + 10, (run.arenaHeight || rules.arenaHeight) - e.radius - 10);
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
          this._damageMerc(appState, e.damage * 0.85, callbacks, e);
        }
      }
    }
  }

  _triggerBossSignatureSkill(appState, e, player, nx, ny, data) {
    const run = appState.run;
    const rules = data.vessels.combatRules;
    const aW = run.arenaWidth || rules.arenaWidth;
    const aH = run.arenaHeight || rules.arenaHeight;
    const theme = resolveBossVfxTheme(e.templateId, run.stage?.pantheon);
    const dmgScale = run.stage.dmgScale || run.stage.enemyScale || 1;
    const sigDmg = (e.tpl.slamDamage || e.damage || 30) * 0.85 * dmgScale;
    const baseProjDmg = e.damage * 0.82;
    const baseAng = Math.atan2(ny, nx);
    e.signatureTimer = e.templateId === "boss_goetia_paimon" ? 7.4 : 7.8;
    e.castWindupTimer = Math.max(e.castWindupTimer || 0, 0.55);
    if (e.spriteAnims?.attack) {
      e.animState = "attack";
      e.animTime = 0;
    }
    this._pushText(run, e.x, e.y - e.radius - 26, `✦ ${theme.sigLabel}`, theme.primary, true);
    const baseMeta = {
      bossTheme: theme,
      bossId: e.templateId,
      sourceName: e.name,
      isBoss: true,
      isSubBoss: false,
      isMiniBoss: false,
    };
    const projMeta = { ...baseMeta, projShape: theme.projShape, secondaryColor: theme.secondary };

    const pushLine = (x1, y1, x2, y2, width, duration, extra = {}) => {
      run.telegraphs.push({
        shape: "line",
        x1: clamp(x1, 20, aW - 20),
        y1: clamp(y1, 20, aH - 20),
        x2: clamp(x2, 20, aW - 20),
        y2: clamp(y2, 20, aH - 20),
        width,
        timer: duration,
        duration,
        damage: sigDmg,
        color: theme.primary,
        isBossSlam: true,
        ...baseMeta,
        ...extra,
      });
    };

    if (e.templateId === "boss_ymir_echo") {
      // 冰河十字裂隙：4 道正交冰裂光帶
      for (const ang of [0, Math.PI * 0.5, Math.PI, Math.PI * 1.5]) {
        pushLine(e.x, e.y, e.x + Math.cos(ang) * 400, e.y + Math.sin(ang) * 400, 44, 1.1, { slowPct: 0.35, slowDuration: 2.2 });
      }
    } else if (e.templateId === "boss_xingtian_avatar") {
      // 雙斧迴旋扇波：2 波各 7 把戰斧扇射
      const fireFan = (offsetAng) => {
        for (let k = -3; k <= 3; k++) {
          const a = baseAng + offsetAng + k * 0.28;
          this._spawnEnemyProjectile(run, e.x, e.y, Math.cos(a), Math.sin(a), (e.tpl.projectileSpeed || 220) * 1.08, baseProjDmg, 11, theme.primary, data, projMeta);
        }
      };
      fireFan(0);
      e.signatureBurstQueue.push({ delay: 0.38, fire: () => fireFan(0.14) });
    } else if (e.templateId === "boss_typhon_storm") {
      // 三連雷蛇追蹤落雷：3 枚連環預警雷陣
      for (let k = 0; k < 3; k++) {
        const lead = k * 42;
        run.telegraphs.push({
          x: clamp(player.x + nx * lead + randomFloat(-22, 22), 60, aW - 60),
          y: clamp(player.y + ny * lead + randomFloat(-22, 22), 60, aH - 60),
          radius: 86,
          timer: 0.88 + k * 0.3,
          duration: 0.88 + k * 0.3,
          damage: sigDmg,
          color: theme.primary,
          isBossSlam: true,
          triggerBolt: true,
          ...baseMeta,
        });
      }
    } else if (e.templateId === "boss_apep_serpent") {
      // 蝕日三岔烈陽射線
      for (const deg of [-28, 0, 28]) {
        const ang = baseAng + (deg * Math.PI) / 180;
        pushLine(e.x, e.y, e.x + Math.cos(ang) * 440, e.y + Math.sin(ang) * 440, 42, 1.05);
      }
    } else if (e.templateId === "boss_cinder_seraph") {
      // 焦羽米字聖火陣：貫穿首領的四向交叉火帶
      for (const deg of [0, 45, 90, 135]) {
        const ang = (deg * Math.PI) / 180;
        pushLine(e.x - Math.cos(ang) * 360, e.y - Math.sin(ang) * 360, e.x + Math.cos(ang) * 360, e.y + Math.sin(ang) * 360, 40, 1.15);
      }
    } else if (e.templateId === "boss_orochi_hydra") {
      // 八首螺旋血火彈：3 波旋轉鬼火
      for (let w = 0; w < 3; w++) {
        const fireWave = () => {
          const rot = baseAng + w * 0.39;
          for (let k = 0; k < 8; k++) {
            const a = rot + (Math.PI * 2 * k) / 8;
            this._spawnEnemyProjectile(run, e.x, e.y, Math.cos(a), Math.sin(a), (e.tpl.projectileSpeed || 225) * 1.05, baseProjDmg, 10, theme.primary, data, projMeta);
          }
        };
        if (w === 0) fireWave();
        else e.signatureBurstQueue.push({ delay: w * 0.26, fire: fireWave });
      }
    } else if (e.templateId === "boss_asura_ravana") {
      // 十首雙重逆轉法輪
      const spd = e.tpl.projectileSpeed || 215;
      for (let k = 0; k < 10; k++) {
        const a = baseAng + (Math.PI * 2 * k) / 10;
        this._spawnEnemyProjectile(run, e.x, e.y, Math.cos(a), Math.sin(a), spd * 1.02, baseProjDmg, 10, theme.primary, data, { ...projMeta, angularVel: 0.55 });
        this._spawnEnemyProjectile(run, e.x, e.y, Math.cos(a + 0.16), Math.sin(a + 0.16), spd * 0.78, baseProjDmg, 9, theme.secondary, data, { ...projMeta, angularVel: -0.55 });
      }
    } else if (e.templateId === "boss_goetia_paimon") {
      // 星淵雙門交叉裂隙 + 6 枚星淵虛空彈
      for (const deg of [45, 135]) {
        const ang = (deg * Math.PI) / 180;
        pushLine(player.x - Math.cos(ang) * 220, player.y - Math.sin(ang) * 220, player.x + Math.cos(ang) * 220, player.y + Math.sin(ang) * 220, 42, 1.1);
      }
      for (let k = 0; k < 6; k++) {
        const a = baseAng + (Math.PI * 2 * k) / 6;
        this._spawnEnemyProjectile(run, e.x, e.y, Math.cos(a), Math.sin(a), (e.tpl.projectileSpeed || 235) * 1.05, baseProjDmg, 10, theme.primary, data, projMeta);
      }
    }
  }

  _spawnEnemyProjectile(run, x, y, dirX, dirY, speed, damage, radius, color, data, meta = null) {
    const cap = data.vessels.combatRules.enemyProjectileCap;
    if (run.enemyProjectiles.length >= cap) run.enemyProjectiles.shift();
    const proj = { x, y, vx: dirX * speed, vy: dirY * speed, damage, radius: radius || 6, color: color || "#fb7185", life: 3.6 };
    if (meta) {
      proj.fromBoss = Boolean(meta.isBoss);
      proj.isBoss = Boolean(meta.isBoss);
      proj.isSubBoss = Boolean(meta.isSubBoss);
      proj.isMiniBoss = Boolean(meta.isMiniBoss);
      proj.sourceName = meta.sourceName || "";
      proj.bossTheme = meta.bossTheme || null;
      proj.projShape = meta.projShape || null;
      proj.secondaryColor = meta.secondaryColor || "#ffffff";
      proj.angularVel = meta.angularVel || 0;
    }
    run.enemyProjectiles.push(proj);
  }

  _updateProjectiles(appState, dt, callbacks = {}) {
    const run = appState.run;
    const data = appState.data;
    const player = run.player;
    const merc = run.merc?.alive ? run.merc : null;
    const hitR = data.vessels.protagonist.hitboxRadius;
    const sandDomains = (run.domains || []).filter((dm) => dm.reduceEnemyProj);
    for (let i = run.enemyProjectiles.length - 1; i >= 0; i--) {
      const p = run.enemyProjectiles[i];
      let spdScale = 1.0;
      if (sandDomains.length > 0 && !p._sandChecked) {
        for (const dm of sandDomains) {
          if (Math.hypot(p.x - dm.x, p.y - dm.y) <= dm.radius) {
            p._sandChecked = true;
            if (!p.fromBoss && Math.random() < 0.35) {
              run.enemyProjectiles.splice(i, 1);
              spdScale = -1;
              break;
            }
            p.damage *= 0.65;
            p._sandSlow = true;
            break;
          }
        }
        if (spdScale < 0) continue;
      }
      if (p._sandSlow) spdScale = 0.55;
      if (p.angularVel) {
        const rot = p.angularVel * dt * spdScale;
        const c = Math.cos(rot);
        const s = Math.sin(rot);
        const nvx = p.vx * c - p.vy * s;
        const nvy = p.vx * s + p.vy * c;
        p.vx = nvx;
        p.vy = nvy;
      }
      p.x += p.vx * dt * spdScale;
      p.y += p.vy * dt * spdScale;
      p.life -= dt;
      if (p.life <= 0) {
        run.enemyProjectiles.splice(i, 1);
        continue;
      }
      const d = p.radius + hitR;
      if (distSq(p.x, p.y, player.x, player.y) <= d * d) {
        this._damagePlayer(appState, p.damage, {
          name: p.sourceName || "敵方彈幕",
          isBoss: Boolean(p.isBoss),
          isSubBoss: Boolean(p.isSubBoss),
          isMiniBoss: Boolean(p.isMiniBoss),
          isProjectile: true,
        });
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
        const vfxQ = getVfxProfile(appState, run).quality;
        const srcInfo = tg.sourceName
          ? { name: tg.sourceName, isBoss: Boolean(tg.isBoss), isSubBoss: Boolean(tg.isSubBoss), isMiniBoss: Boolean(tg.isMiniBoss) }
          : null;
        if (tg.shape === "line") {
          this.addShake(run, 8.5, vfxQ);
          this.addHitstop(run, 0.032, vfxQ);
          run.effects.push({
            type: "boss_beam_impact",
            x1: tg.x1, y1: tg.y1, x2: tg.x2, y2: tg.y2,
            width: tg.width || 42,
            color: tg.color,
            secondaryColor: tg.bossTheme?.secondary || "#ffffff",
            life: 0.34, maxLife: 0.34,
          });
          const hitR = (tg.width || 42) * 0.5 + appState.data.vessels.protagonist.hitboxRadius;
          if (distToSegmentSq(player.x, player.y, tg.x1, tg.y1, tg.x2, tg.y2) <= hitR * hitR) {
            this._damagePlayer(
              appState,
              tg.damage,
              srcInfo,
              tg.slowPct ? { slowPct: tg.slowPct, slowDuration: tg.slowDuration || 2 } : null,
              tg.curseDuration ? { duration: tg.curseDuration } : null
            );
          }
          if (merc && distToSegmentSq(merc.x, merc.y, tg.x1, tg.y1, tg.x2, tg.y2) <= ((tg.width || 42) * 0.5 + 18) ** 2) {
            this._damageMerc(appState, tg.damage * 0.8, callbacks);
          }
        } else {
          this.addShake(run, tg.isBossSlam ? 9.0 : tg.radius > 100 ? 7.5 : 4.5, vfxQ);
          if (tg.isBossSlam || tg.radius >= 120) this.addHitstop(run, 0.036, vfxQ);
          spawnRingParticles(run, tg.x, tg.y, 18, tg.color, tg.radius * 1.4, appState.data);
          pushDecal(run, tg.x, tg.y, tg.radius * 0.65, tg.curseDuration ? "rgba(192, 132, 252, 0.25)" : tg.slowPct ? "rgba(103, 232, 249, 0.25)" : "rgba(244, 63, 94, 0.24)", "frost", appState.data);
          if (tg.bossTheme) {
            run.effects.push({ type: "boss_impact", x: tg.x, y: tg.y, radius: tg.radius, color: tg.color, bossTheme: tg.bossTheme, life: 0.36, maxLife: 0.36 });
          } else {
            run.effects.push({ type: "burst_ring", x: tg.x, y: tg.y, radius: tg.radius, color: tg.color, secondaryColor: "#fb7185", petals: 0, isEcho: false, life: 0.28, maxLife: 0.28 });
          }
          if (tg.triggerBolt) {
            run.effects.push({ type: "bolt", x: tg.x, y: tg.y, radius: tg.radius * 0.85, color: tg.color, secondaryColor: "#ffffff", seed: tg.x + tg.y, life: 0.38, maxLife: 0.38 });
          }
          const maxD = tg.radius + appState.data.vessels.protagonist.hitboxRadius;
          if (distSq(tg.x, tg.y, player.x, player.y) <= maxD * maxD) {
            this._damagePlayer(
              appState,
              tg.damage,
              srcInfo,
              tg.slowPct ? { slowPct: tg.slowPct, slowDuration: tg.slowDuration || 2 } : null,
              tg.curseDuration ? { duration: tg.curseDuration } : null
            );
          }
          if (merc && distSq(tg.x, tg.y, merc.x, merc.y) <= (tg.radius + 18) * (tg.radius + 18)) {
            this._damageMerc(appState, tg.damage * 0.8, callbacks);
          }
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
          const xpMult = 1 + (run.heroStats?.xpGainPct || 0);
          const charGain = Math.max(1, Math.round(gem.value * 0.85 * xpMult));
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
    const filterCfg = appState.persistent?.shared?.filter;
    for (let i = run.worldDrops.length - 1; i >= 0; i--) {
      const drop = run.worldDrops[i];
      drop.life -= dt;
      drop.bob += dt * 4;
      if (drop.life <= 0) {
        run.worldDrops.splice(i, 1);
        continue;
      }
      if (drop.type === "equipment" && drop.item) {
        const verdict = evaluateItemFilter(drop.item, filterCfg, data);
        drop._filteredSkip = verdict.action === "skip";
        if (drop._filteredSkip) {
          if (drop.life > 6) drop.life = 6;
          continue;
        }
      }
      const dSq = distSq(drop.x, drop.y, player.x, player.y);
      if (dSq <= pickupR * pickupR * 1.45) {
        const d = Math.sqrt(dSq) || 1;
        drop.x += ((player.x - drop.x) / d) * rules.xpGemMagnetSpeed * 0.72 * dt;
        drop.y += ((player.y - drop.y) / d) * rules.xpGemMagnetSpeed * 0.72 * dt;
      }
      if (dSq <= lootR * lootR) {
        onCoreEvent(this, appState, "pickup", { kind: drop.type }, callbacks);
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
      if (ft.floatY === undefined) ft.floatY = 0;
      ft.floatY += ft.vy * dt;
      ft.vy *= Math.exp(-3.5 * dt);
      ft.life -= dt;
      if (ft.life <= 0) run.floatingTexts.splice(i, 1);
    }
    for (let i = run.decals.length - 1; i >= 0; i--) {
      run.decals[i].life -= dt;
      if (run.decals[i].life <= 0) run.decals.splice(i, 1);
    }
  }

  _getPreviewProps(stage, data) {
    if (!this._previewPropsCache) this._previewPropsCache = new Map();
    const key = stage?.realmId || stage?.id || "default";
    if (!this._previewPropsCache.has(key)) {
      this._previewPropsCache.set(key, generateRealmProps(stage, data));
    }
    return this._previewPropsCache.get(key);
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

    const { width: arenaW, height: arenaH } = getArenaSize(run || stage, data);
    const camX = run ? run.player.x : arenaW * 0.5;
    const camY = run ? run.player.y : arenaH * 0.5 + 36;
    const shakeX = run && run.shakeMag > 0 ? randomFloat(-run.shakeMag, run.shakeMag) : 0;
    const shakeY = run && run.shakeMag > 0 ? randomFloat(-run.shakeMag, run.shakeMag) : 0;
    const yScale = data.vessels.camera?.isoYScale ?? 0.5;
    const vfxProfile = run ? getVfxProfile(appState, run) : null;

    ctx.fillStyle = theme.bgColor;
    ctx.fillRect(0, 0, w, h);

    // ── Pass 1：45° 2:1 等角地面層（三區間地磚、羅盤大道、牆體、法陣與嚴格圖層紀律） ──
    ctx.save();
    ctx.translate(w * 0.5 + shakeX, h * 0.5 + shakeY);
    ctx.scale(z, z);
    applyIsoGroundTransform(ctx, camX, camY, yScale);
    ctx.imageSmoothingEnabled = false;

    const viewW = w / z;
    const viewH = h / z;
    this._renderArena(ctx, camX, camY, viewW, viewH, arenaW, arenaH, theme, stage, run);

    if (run) {
      this._renderDecals(ctx, run);
      this._renderDomains(ctx, run, vfxProfile);
      this._renderOrbitGuides(ctx, run, data);
      this._renderEffectsUnder(ctx, run, vfxProfile);
      this._renderInkMarks(ctx, run);
      this._renderTethers(ctx, run, vfxProfile);
      // 嚴格圖層紀律：敵方預警紅圈必繪於玩家地面技能／領域／墨痕之上
      this._renderTelegraphs(ctx, run, vfxProfile);
      this._renderEnemyGroundTelegraphs(ctx, run);
    } else {
      this._renderOrbitPreviewGround(ctx, arenaW * 0.5, arenaH * 0.5, data);
    }
    ctx.restore();

    // ── Pass 2：Y-Sort 直立等角看板實體層（depth = wx + wy，含遮蔽淡出 alpha=0.42） ──
    const isoProject = {
      point: (wx, wy, liftY = 0) => {
        const off = worldToIsoOffset(wx, wy, camX, camY, yScale);
        return { x: off.x, y: off.y + liftY };
      },
      angle: (rad) => worldDirToIsoAngle(Math.cos(rad), Math.sin(rad), yScale),
      velAngle: (vx, vy) => worldDirToIsoAngle(vx, vy, yScale),
      flipFacing: (rad) => worldFacingToIsoFlipX(rad),
      flipVel: (vx, vy) => worldVelToIsoFlipX(vx, vy),
    };

    const cullMarginX = viewW * 0.65 + 260;
    const cullMarginY = viewH * 0.72 + 300;
    const isVisibleIso = (off) =>
      Math.abs(off.x) <= cullMarginX && Math.abs(off.y) <= cullMarginY;

    ctx.save();
    ctx.translate(w * 0.5 + shakeX, h * 0.5 + shakeY);
    ctx.scale(z, z);
    ctx.imageSmoothingEnabled = false;

    const propsList = run?.realmProps || this._getPreviewProps(stage, data);

    if (run) {
      const heroDepth = run.player.x + run.player.y;
      const heroIso = worldToIsoOffset(run.player.x, run.player.y, camX, camY, yScale);
      if (!this._ySortBuf) this._ySortBuf = [];
      const buf = this._ySortBuf;
      let count = 0;
      const pushSort = (kind, depth, entity, offX, offY) => {
        let slot = buf[count];
        if (!slot) {
          slot = { kind, depth, entity, offX, offY };
          buf[count] = slot;
        } else {
          slot.kind = kind;
          slot.depth = depth;
          slot.entity = entity;
          slot.offX = offX;
          slot.offY = offY;
        }
        count += 1;
      };

      for (const prop of propsList) {
        const off = worldToIsoOffset(prop.x, prop.y, camX, camY, yScale);
        if (!isVisibleIso(off)) continue;
        pushSort(0, prop.x + prop.y, prop, off.x, off.y);
      }
      for (const sh of run.shrines) {
        const off = worldToIsoOffset(sh.x, sh.y, camX, camY, yScale);
        if (!isVisibleIso(off)) continue;
        pushSort(1, sh.x + sh.y, sh, off.x, off.y);
      }
      for (const el of run.elixirs || []) {
        const off = worldToIsoOffset(el.x, el.y, camX, camY, yScale);
        if (!isVisibleIso(off)) continue;
        pushSort(2, el.x + el.y, el, off.x, off.y);
      }
      for (const gem of run.xpGems) {
        const off = worldToIsoOffset(gem.x, gem.y, camX, camY, yScale);
        if (!isVisibleIso(off)) continue;
        pushSort(3, gem.x + gem.y, gem, off.x, off.y);
      }
      for (const d of run.worldDrops) {
        const off = worldToIsoOffset(d.x, d.y, camX, camY, yScale);
        if (!isVisibleIso(off)) continue;
        pushSort(4, d.x + d.y, d, off.x, off.y);
      }
      for (const gb of run.goblins) {
        const off = worldToIsoOffset(gb.x, gb.y, camX, camY, yScale);
        if (!isVisibleIso(off)) continue;
        pushSort(5, gb.x + gb.y, gb, off.x, off.y);
      }
      for (const e of run.enemies) {
        const off = worldToIsoOffset(e.x, e.y, camX, camY, yScale);
        if (!isVisibleIso(off)) continue;
        pushSort(6, e.x + e.y, e, off.x, off.y);
      }
      for (const al of run.allies || []) {
        if (!al.alive) continue;
        const off = worldToIsoOffset(al.x, al.y, camX, camY, yScale);
        if (!isVisibleIso(off)) continue;
        pushSort(7, al.x + al.y, al, off.x, off.y);
      }
      if (run.merc?.alive) {
        const mOff = worldToIsoOffset(run.merc.x, run.merc.y, camX, camY, yScale);
        pushSort(8, run.merc.x + run.merc.y, run.merc, mOff.x, mOff.y);
      }
      pushSort(9, heroDepth, run.player, heroIso.x, heroIso.y);

      if (buf.length > count) buf.length = count;
      buf.sort((a, b) => a.depth - b.depth);
      const offReuse = this._yOffReuse || (this._yOffReuse = { x: 0, y: 0 });
      for (let i = 0; i < count; i++) {
        const it = buf[i];
        offReuse.x = it.offX;
        offReuse.y = it.offY;
        switch (it.kind) {
          case 0: this._renderSingleProp(ctx, it.entity, offReuse, heroIso, heroDepth); break;
          case 1: this._renderSingleShrine(ctx, it.entity, offReuse, data); break;
          case 2: this._renderSingleElixir(ctx, it.entity, offReuse); break;
          case 3: this._renderSingleXpGem(ctx, it.entity, offReuse); break;
          case 4: this._renderSingleDrop(ctx, it.entity, offReuse, data); break;
          case 5: this._renderSingleGoblin(ctx, it.entity, offReuse); break;
          case 6: this._renderSingleEnemy(ctx, it.entity, offReuse, run, vfxProfile); break;
          case 7: drawStylizedAlly(ctx, it.entity, this.ambientTime, vfxProfile, isoProject); break;
          case 8: this._renderSingleMerc(ctx, it.entity, offReuse); break;
          case 9:
            renderAfterimages(ctx, run, this.assets, vfxProfile, isoProject);
            this._renderProtagonist(ctx, heroIso.x, heroIso.y, run.player.facing, run.player.invulnTimer > 0, run.player.walkPhase, run.player.slowTimer > 0, data, haloColor, run.player.anim, vfxProfile);
            break;
        }
      }

      // ── Pass 3：上層戰鬥 VFX、雷柱、光束、彈幕與直立跳字 ──
      this._renderSkyBolts(ctx, run, isoProject, vfxProfile);
      this._renderActiveSkills(ctx, run, data, "channel", treeRanks, vfxProfile, isoProject);
      this._renderCoreVisuals(ctx, run, isoProject, vfxProfile);
      renderSlashArcs(ctx, run, vfxProfile, isoProject);
      this._renderActiveSkills(ctx, run, data, "orbit", treeRanks, vfxProfile, isoProject);
      this._renderPlayerProjectiles(ctx, run, vfxProfile, isoProject);
      // 嚴格圖層紀律：敵方彈幕必繪於玩家投射物之上
      this._renderProjectiles(ctx, run, isoProject, vfxProfile);
      renderHitSparks(ctx, run, vfxProfile, isoProject);
      this._renderParticles(ctx, run, isoProject);
      this._renderFloatingTexts(ctx, run, isoProject);
    } else {
      const pCx = arenaW * 0.5;
      const pCy = arenaH * 0.5;
      const heroDepth = pCx + pCy;
      const heroIso = worldToIsoOffset(pCx, pCy, camX, camY, yScale);
      const drawables = [];
      for (const prop of propsList) {
        const off = worldToIsoOffset(prop.x, prop.y, camX, camY, yScale);
        if (!isVisibleIso(off)) continue;
        drawables.push({
          depth: prop.x + prop.y,
          draw: () => this._renderSingleProp(ctx, prop, off, heroIso, heroDepth),
        });
      }
      drawables.push({
        depth: heroDepth,
        draw: () => this._renderAmbientPreview(ctx, pCx, pCy, data, haloColor, isoProject),
      });
      drawables.sort((a, b) => a.depth - b.depth);
      for (const item of drawables) item.draw();
    }

    // ── Pass 4：HD-2D 動態暖冷光暈與火盆閃爍 ──
    this._renderHd2dLights(ctx, propsList, run, camX, camY, yScale, isVisibleIso, theme, vfxProfile);
    ctx.restore();

    // 螢幕空間環境氛圍強化（第 4 波與終戰首領極光／寒嵐脈動）
    const isIntenseWave = Boolean(
      run && (run.bossIdRef || (run.wave && run.wave.currentWave >= (run.wave.totalWaves || 4)))
    );
    if (isIntenseWave) {
      const pulse = 0.08 + Math.sin(this.ambientTime * 2.1) * 0.03;
      const aurora = ctx.createLinearGradient(0, 0, w, h * 0.65);
      aurora.addColorStop(0, `${theme.lightColor || "#38bdf8"}${Math.round(pulse * 255).toString(16).padStart(2, "0")}`);
      aurora.addColorStop(0.5, "rgba(129, 140, 248, 0.04)");
      aurora.addColorStop(1, "rgba(0, 0, 0, 0)");
      ctx.fillStyle = aurora;
      ctx.fillRect(0, 0, w, h);
    }

    // 螢幕空間環境飄雪 / 餘燼 / 雷光 / 黃砂 / 灰燼 / 緋霧 / 硫火 / 星淵
    this._renderAmbientMotes(ctx, w, h, theme.ambientType, isIntenseWave, vfxProfile?.quality || "standard");

    // 四周暗角（快取漸層避免每幀配置）
    if (
      !this._vignetteCache ||
      this._vignetteCache.w !== w ||
      this._vignetteCache.h !== h ||
      this._vignetteCache.color !== theme.vignetteColor
    ) {
      const grad = ctx.createRadialGradient(w * 0.5, h * 0.5, Math.min(w, h) * 0.25, w * 0.5, h * 0.5, Math.max(w, h) * 0.78);
      grad.addColorStop(0, "rgba(0,0,0,0)");
      grad.addColorStop(1, theme.vignetteColor);
      this._vignetteCache = { w, h, color: theme.vignetteColor, grad };
    }
    ctx.fillStyle = this._vignetteCache.grad;
    ctx.fillRect(0, 0, w, h);

    // 畫面外方向標記（首領 / 哥布林 / 神龕 / 神話裝，依等角投影轉換）
    if (run) {
      this._renderEdgeMarkers(ctx, w, h, camX, camY, z, yScale, run, data);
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

    // 暗黑式滑鼠按住移動指標（使用快取邊界避免強制排版）
    if (appState.state === "PLAYING" && this.mouseMove.active) {
      const rect = this._canvasRect;
      const mx = rect ? this.mouseMove.clientX - rect.left : this.mouseMove.clientX;
      const my = rect ? this.mouseMove.clientY - rect.top : this.mouseMove.clientY;
      const dx = mx - w * 0.5;
      const dy = my - h * 0.5;
      const dist = Math.hypot(dx, dy);
      if (dist > 16) {
        const ang = Math.atan2(dy, dx);
        ctx.save();
        ctx.strokeStyle = "rgba(250, 204, 21, 0.55)";
        ctx.fillStyle = "rgba(250, 204, 21, 0.16)";
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(mx, my, 11, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(mx + Math.cos(ang) * 14, my + Math.sin(ang) * 14);
        ctx.lineTo(mx + Math.cos(ang) * 21, my + Math.sin(ang) * 21);
        ctx.stroke();
        ctx.restore();
      }
    }
  }

  _renderArena(ctx, camX, camY, viewW, viewH, arenaW, arenaH, theme, stage, run) {
    const { x: ax, y: ay } = getAdvanceVector(stage);
    const vx = -ay;
    const vy = ax;
    const cx = arenaW * 0.5;
    const cy = arenaH * 0.5;
    const halfSpan = (Math.abs(ax) * arenaW + Math.abs(ay) * arenaH) * 0.5;
    const halfLat = (Math.abs(vx) * arenaW + Math.abs(vy) * arenaH) * 0.5;

    const pt = (t, lat) => {
      const s = (t - 0.5) * 2 * halfSpan;
      return { x: cx + ax * s + vx * lat, y: cy + ay * s + vy * lat };
    };

    // 外圍深淵基座與外擴立體牆體（背牆較高、前緣為低矮石檻避免遮擋戰鬥）
    const backH = 92;
    const frontH = 34;
    const wallTop = theme.wallTopColor || "#1b2b42";
    const wallSide = theme.wallSideColor || "#0c1626";
    const wallAccent = theme.wallAccentColor || "#38bdf8";

    ctx.fillStyle = wallSide;
    ctx.fillRect(-backH, -backH, arenaW + backH + frontH, arenaH + backH + frontH);

    // 北／西兩側高牆面
    ctx.fillStyle = wallTop;
    ctx.fillRect(-backH, -backH, arenaW + backH + frontH, backH);
    ctx.fillRect(-backH, -backH, backH, arenaH + backH + frontH);

    // 內牆邊緣陰影溝紋
    ctx.strokeStyle = wallAccent;
    ctx.globalAlpha = 0.45;
    ctx.lineWidth = 4;
    ctx.strokeRect(-2, -2, arenaW + 4, arenaH + 4);
    ctx.globalAlpha = 1;

    // 裁切至場地內部繪製三區間無縫等角地磚
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, arenaW, arenaH);
    ctx.clip();

    const basePat = theme.floorTile && this.assets ? this.assets.getPattern(ctx, theme.floorTile) : null;
    const zoneDefs = [
      { key: "entrance", t0: -0.05, t1: 0.34, tint: "rgba(186, 230, 253, 0.06)" },
      { key: "altar", t0: 0.34, t1: 0.66, tint: "rgba(56, 189, 248, 0.03)" },
      { key: "throne", t0: 0.66, t1: 1.05, tint: "rgba(2, 6, 23, 0.16)" },
    ];
    const spanPad = halfLat * 1.45;

    const halfWorldSpan = (viewW * 0.5 + viewH) * 0.85 + 220;
    const fx0 = Math.max(0, Math.floor(camX - halfWorldSpan));
    const fy0 = Math.max(0, Math.floor(camY - halfWorldSpan));
    const fw = Math.max(0, Math.min(arenaW, Math.ceil(camX + halfWorldSpan)) - fx0);
    const fh = Math.max(0, Math.min(arenaH, Math.ceil(camY + halfWorldSpan)) - fy0);

    for (const zd of zoneDefs) {
      const p0 = pt(zd.t0, -spanPad);
      const p1 = pt(zd.t1, -spanPad);
      const p2 = pt(zd.t1, spanPad);
      const p3 = pt(zd.t0, spanPad);
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.lineTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.lineTo(p3.x, p3.y);
      ctx.closePath();
      ctx.clip();

      const zPath = theme.zoneFloors?.[zd.key];
      const zPat = zPath && this.assets ? this.assets.getPattern(ctx, zPath) : null;
      if (zPat) {
        ctx.fillStyle = zPat;
        ctx.fillRect(fx0, fy0, fw, fh);
      } else if (basePat) {
        ctx.fillStyle = basePat;
        ctx.fillRect(fx0, fy0, fw, fh);
        ctx.fillStyle = zd.tint;
        ctx.fillRect(fx0, fy0, fw, fh);
      } else {
        ctx.fillStyle = theme.bgColor;
        ctx.fillRect(fx0, fy0, fw, fh);
        ctx.fillStyle = zd.tint;
        ctx.fillRect(fx0, fy0, fw, fh);
      }
      ctx.restore();
    }

    // 淡雅等角石磚格線
    const step = 128;
    ctx.strokeStyle = theme.gridColor;
    ctx.lineWidth = 1;
    ctx.globalAlpha = 0.45;
    ctx.beginPath();
    for (let x = step; x < arenaW; x += step) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, arenaH);
    }
    for (let y = step; y < arenaH; y += step) {
      ctx.moveTo(0, y);
      ctx.lineTo(arenaW, y);
    }
    ctx.stroke();
    ctx.globalAlpha = 1;

    // 羅盤推進石道（羽化漸層帶）與柔和區間門檻（t = 0.34 / 0.66）
    const r0 = pt(0.08, -148);
    const r1 = pt(0.88, -148);
    const r2 = pt(0.88, 148);
    const r3 = pt(0.08, 148);
    const roadG0 = pt(0.5, -148);
    const roadG1 = pt(0.5, 148);
    const roadGrad = ctx.createLinearGradient(roadG0.x, roadG0.y, roadG1.x, roadG1.y);
    roadGrad.addColorStop(0, "rgba(8, 14, 24, 0)");
    roadGrad.addColorStop(0.28, "rgba(8, 14, 24, 0.15)");
    roadGrad.addColorStop(0.72, "rgba(8, 14, 24, 0.15)");
    roadGrad.addColorStop(1, "rgba(8, 14, 24, 0)");
    ctx.fillStyle = roadGrad;
    ctx.beginPath();
    ctx.moveTo(r0.x, r0.y);
    ctx.lineTo(r1.x, r1.y);
    ctx.lineTo(r2.x, r2.y);
    ctx.lineTo(r3.x, r3.y);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = wallAccent;
    ctx.globalAlpha = 0.08;
    ctx.lineWidth = 2;
    ctx.setLineDash([16, 18]);
    ctx.beginPath();
    ctx.moveTo(r0.x, r0.y);
    ctx.lineTo(r1.x, r1.y);
    ctx.moveTo(r3.x, r3.y);
    ctx.lineTo(r2.x, r2.y);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;

    for (const boundT of [0.34, 0.66]) {
      const z0 = pt(boundT - 0.032, -spanPad);
      const z1 = pt(boundT + 0.032, -spanPad);
      const z2 = pt(boundT + 0.032, spanPad);
      const z3 = pt(boundT - 0.032, spanPad);
      const zg0 = pt(boundT - 0.032, 0);
      const zg1 = pt(boundT + 0.032, 0);
      const seamGrad = ctx.createLinearGradient(zg0.x, zg0.y, zg1.x, zg1.y);
      seamGrad.addColorStop(0, "rgba(2, 6, 23, 0)");
      seamGrad.addColorStop(0.5, "rgba(2, 6, 23, 0.15)");
      seamGrad.addColorStop(1, "rgba(2, 6, 23, 0)");
      ctx.fillStyle = seamGrad;
      ctx.beginPath();
      ctx.moveTo(z0.x, z0.y);
      ctx.lineTo(z1.x, z1.y);
      ctx.lineTo(z2.x, z2.y);
      ctx.lineTo(z3.x, z3.y);
      ctx.closePath();
      ctx.fill();

      const b0 = pt(boundT, -spanPad);
      const b1 = pt(boundT, spanPad);
      ctx.strokeStyle = boundT === 0.66 ? wallAccent : theme.runeColor;
      ctx.globalAlpha = 0.14;
      ctx.lineWidth = 1.6;
      ctx.setLineDash([14, 22]);
      ctx.beginPath();
      ctx.moveTo(b0.x, b0.y);
      ctx.lineTo(b1.x, b1.y);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;

    // 地面引導微光箭頭（沿 advanceVector 指向祭壇 → 王座）
    const activePulse = (this.ambientTime * 0.9) % 1;
    for (let i = 0; i < 6; i++) {
      const ct = 0.16 + i * 0.125;
      const cp = pt(ct, 0);
      const distWave = Math.abs(((i / 6) - activePulse + 1) % 1 - 0.5);
      ctx.save();
      ctx.translate(cp.x, cp.y);
      ctx.rotate(Math.atan2(ay, ax));
      ctx.strokeStyle = wallAccent;
      ctx.globalAlpha = 0.16 + (0.5 - distWave) * 0.46;
      ctx.lineWidth = 4;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.beginPath();
      ctx.moveTo(-16, -24);
      ctx.lineTo(14, 0);
      ctx.lineTo(-16, 24);
      ctx.stroke();
      ctx.restore();
    }

    // 中央祭壇大型符文陣（真 2:1 等角透視圓環）
    ctx.save();
    ctx.strokeStyle = theme.runeColor;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(cx, cy, 186, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = wallAccent;
    ctx.globalAlpha = 0.35;
    ctx.lineWidth = 2.5;
    ctx.setLineDash([14, 10]);
    ctx.beginPath();
    ctx.arc(cx, cy, 298, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.globalAlpha = 0.22;
    ctx.lineWidth = 2;
    for (let k = 0; k < 8; k++) {
      const a = (Math.PI * 2 * k) / 8 + this.ambientTime * 0.04;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * 186, cy + Math.sin(a) * 186);
      ctx.lineTo(cx + Math.cos(a) * 298, cy + Math.sin(a) * 298);
      ctx.stroke();
    }
    ctx.restore();

    // 王座區深處光環基底
    const thrP = pt(0.86, 0);
    ctx.save();
    ctx.strokeStyle = wallAccent;
    ctx.globalAlpha = 0.32;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(thrP.x, thrP.y, 165, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    ctx.restore(); // end clip

    // 場地內部邊界發光石檻
    ctx.strokeStyle = run?.bossIdRef ? "rgba(244, 63, 94, 0.65)" : "rgba(234, 179, 8, 0.38)";
    ctx.lineWidth = 6;
    ctx.strokeRect(8, 8, arenaW - 16, arenaH - 16);
  }

  _renderSingleProp(ctx, prop, off, heroIso, heroDepth) {
    const img = prop.sprite ? this.assets?.get(prop.sprite) : null;
    const propDepth = prop.x + prop.y;
    const occluding =
      propDepth > heroDepth + 6 &&
      Math.abs(off.x - heroIso.x) < (prop.occludeW + 26) &&
      heroIso.y > off.y - prop.drawH * 0.92 &&
      heroIso.y < off.y + 18;

    ctx.save();
    ctx.translate(off.x, off.y);
    if (occluding) ctx.globalAlpha = 0.42;

    // 柔和地面接觸陰影
    ctx.fillStyle = "rgba(0, 0, 0, 0.44)";
    ctx.beginPath();
    ctx.ellipse(0, 2, prop.drawW * 0.34, prop.drawW * 0.14, 0, 0, Math.PI * 2);
    ctx.fill();

    if (img) {
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(img, -prop.drawW * 0.5, -prop.drawH + 10, prop.drawW, prop.drawH);
    } else {
      // 第 2–8 章尚未繪製專屬貼圖時，呈現高質感程序化等角建築剪影
      this._drawProceduralProp(ctx, prop);
    }
    ctx.restore();
  }

  _drawProceduralProp(ctx, prop) {
    const ac = prop.accentColor || "#38bdf8";
    if (prop.kind === "brazier") {
      ctx.fillStyle = "#1e293b";
      ctx.strokeStyle = "#475569";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(-14, 0);
      ctx.lineTo(-10, -28);
      ctx.lineTo(10, -28);
      ctx.lineTo(14, 0);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.ellipse(0, -30, 18, 9, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      const flick = Math.sin(this.ambientTime * 11 + prop.phase) * 3;
      ctx.fillStyle = prop.glowColor || "#fb923c";
      ctx.beginPath();
      ctx.moveTo(-10, -30);
      ctx.quadraticCurveTo(0, -56 + flick, 10, -30);
      ctx.closePath();
      ctx.fill();
    } else if (prop.kind === "runestone") {
      ctx.fillStyle = "#1f2937";
      ctx.strokeStyle = "#475569";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(-18, 2);
      ctx.lineTo(-22, -72);
      ctx.lineTo(0, -96);
      ctx.lineTo(20, -68);
      ctx.lineTo(18, 2);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.strokeStyle = ac;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(0, -76);
      ctx.lineTo(0, -18);
      ctx.moveTo(-9, -56);
      ctx.lineTo(9, -42);
      ctx.stroke();
    } else if (prop.kind === "pine") {
      ctx.fillStyle = "#29201b";
      ctx.fillRect(-7, -36, 14, 38);
      ctx.fillStyle = "#111e26";
      ctx.strokeStyle = "#263a47";
      ctx.lineWidth = 2;
      for (let i = 0; i < 3; i++) {
        const y = -32 - i * 32;
        const hw = 42 - i * 9;
        ctx.beginPath();
        ctx.moveTo(-hw, y);
        ctx.lineTo(0, y - 50);
        ctx.lineTo(hw, y);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }
    } else if (prop.kind === "throne") {
      ctx.fillStyle = "#171f2e";
      ctx.strokeStyle = ac;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(-56, 6);
      ctx.lineTo(-42, -138);
      ctx.lineTo(0, -168);
      ctx.lineTo(42, -138);
      ctx.lineTo(56, 6);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "#0f172a";
      ctx.fillRect(-38, -42, 76, 46);
    }
  }

  _getGlowSprite(color) {
    if (!color) return null;
    if (!this._glowSpriteCache) this._glowSpriteCache = new Map();
    if (this._glowSpriteCache.has(color)) return this._glowSpriteCache.get(color);
    try {
      if (typeof document === "undefined" || typeof document.createElement !== "function") {
        this._glowSpriteCache.set(color, null);
        return null;
      }
      const c = document.createElement("canvas");
      c.width = 64;
      c.height = 64;
      const gctx = c.getContext?.("2d");
      if (!gctx) {
        this._glowSpriteCache.set(color, null);
        return null;
      }
      const g = gctx.createRadialGradient(32, 32, 1, 32, 32, 32);
      g.addColorStop(0, color);
      g.addColorStop(1, "rgba(0,0,0,0)");
      gctx.fillStyle = g;
      gctx.fillRect(0, 0, 64, 64);
      this._glowSpriteCache.set(color, c);
      return c;
    } catch {
      this._glowSpriteCache.set(color, null);
      return null;
    }
  }

  _renderHd2dLights(ctx, propsList, run, camX, camY, yScale, isVisibleIso, theme, vfxProfile = null) {
    ctx.save();
    ctx.globalCompositeOperation = "lighter";

    const drawGlow = (x, y, radius, color, alpha) => {
      if (!color || radius <= 0 || alpha <= 0.005) return;
      const sprite = this._getGlowSprite(color);
      ctx.globalAlpha = alpha;
      if (sprite) {
        ctx.drawImage(sprite, x - radius, y - radius, radius * 2, radius * 2);
      } else {
        ctx.fillStyle = color;
        ctx.globalAlpha = alpha * 0.45;
        ctx.beginPath();
        ctx.arc(x, y, radius * 0.72, 0, Math.PI * 2);
        ctx.fill();
      }
    };

    if (vfxProfile?.quality !== "low") {
      for (const prop of propsList) {
        if (!prop.glowColor || !prop.glowRadius) continue;
        const off = worldToIsoOffset(prop.x, prop.y, camX, camY, yScale);
        if (!isVisibleIso(off)) continue;
        const pulse = 1 + Math.sin(this.ambientTime * (prop.flickerSpeed || 2.5) + prop.phase) * 0.11;
        const baseA = prop.kind === "brazier" ? 0.24 : prop.kind === "throne" ? 0.22 : 0.15;
        drawGlow(off.x, off.y + (prop.glowOffsetY || -44), prop.glowRadius * pulse, prop.glowColor, baseA);
      }
    }

    if (run) {
      const pOff = worldToIsoOffset(run.player.x, run.player.y, camX, camY, yScale);
      drawGlow(pOff.x, pOff.y - 34, 128, theme.lightColor || "#38bdf8", 0.1);
      for (const sh of run.shrines) {
        if (sh.used) continue;
        const sOff = worldToIsoOffset(sh.x, sh.y, camX, camY, yScale);
        if (!isVisibleIso(sOff)) continue;
        drawGlow(sOff.x, sOff.y - 28, 96, sh.color, 0.2);
      }
    }
    ctx.restore();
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

  _renderAmbientMotes(ctx, w, h, ambientType, intense = false, quality = "standard") {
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
    const isLow = quality === "low";
    const isHigh = quality === "high";
    const total = this.ambientMotes.length;
    const step = isLow ? 2 : 1;
    const t = this.ambientTime || 0;

    ctx.save();
    for (let i = 0; i < total; i += step) {
      const m = this.ambientMotes[i];
      const px = m.x * w;
      const py = m.y * h;
      const sz = m.size * (intense ? 1.25 : 1);
      const baseAlpha = Math.min(0.92, m.alpha * (intense ? 1.35 : 1) * (isLow ? 0.68 : 1));
      ctx.globalAlpha = baseAlpha;
      ctx.fillStyle = fillCol;

      if (isLow) {
        ctx.beginPath();
        ctx.arc(px, py, sz, 0, Math.PI * 2);
        ctx.fill();
        continue;
      }

      if (ambientType === "petal") {
        // 黃泉緋櫻：隨風搖曳旋轉的花瓣
        const ang = Math.sin(t * 1.8 + m.phase) * 0.85 + m.phase;
        ctx.save();
        ctx.translate(px, py);
        ctx.rotate(ang);
        ctx.fillStyle = i % 3 === 0 ? "#fb7185" : "#fda4af";
        ctx.beginPath();
        ctx.ellipse(0, 0, sz * 1.9, sz * 0.92, 0, 0, Math.PI * 2);
        ctx.fill();
        if (isHigh) {
          ctx.fillStyle = "#ffe4e6";
          ctx.globalAlpha = baseAlpha * 0.55;
          ctx.beginPath();
          ctx.ellipse(sz * 0.35, -sz * 0.2, sz * 0.7, sz * 0.3, 0, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      } else if (ambientType === "ember") {
        // 崑崙赤符：上竄餘燼火星與微曳火尾
        const flicker = 0.72 + Math.sin(t * 9.5 + m.phase) * 0.28;
        ctx.globalAlpha = Math.min(0.95, baseAlpha * flicker);
        if (isHigh) {
          ctx.fillStyle = "rgba(249, 115, 22, 0.35)";
          ctx.beginPath();
          ctx.arc(px, py, sz * 2.2, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.strokeStyle = i % 2 === 0 ? "#fb923c" : "#facc15";
        ctx.lineWidth = Math.max(1.2, sz * 0.7);
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(px, py + sz * 2.4);
        ctx.lineTo(px + m.drift * 16, py - sz * 1.2);
        ctx.stroke();
        ctx.fillStyle = "#fef08a";
        ctx.beginPath();
        ctx.arc(px + m.drift * 16, py - sz * 1.2, sz * 0.65, 0, Math.PI * 2);
        ctx.fill();
      } else if (ambientType === "sand") {
        // 埃及冥砂：橫掃長尾風沙粒
        ctx.strokeStyle = i % 3 === 0 ? "#fde68a" : "#d97706";
        ctx.lineWidth = Math.max(1, sz * 0.55);
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(px - sz * 4.2, py - sz * 0.55);
        ctx.lineTo(px + sz * 2.4, py + sz * 0.35);
        ctx.stroke();
      } else if (ambientType === "lightning") {
        // 希臘雷霆：斜掠紫白風雨絲與微閃雷星
        const spark = Math.sin(t * 14 + m.phase) > 0.92;
        ctx.strokeStyle = spark ? "#fef08a" : "#c4b5fd";
        ctx.globalAlpha = spark ? 0.95 : baseAlpha * 0.78;
        ctx.lineWidth = spark ? 1.8 : 1.1;
        ctx.beginPath();
        ctx.moveTo(px - sz * 1.8, py - sz * 3.0);
        ctx.lineTo(px + sz * 1.2, py + sz * 2.2);
        ctx.stroke();
        if (isHigh && spark) {
          ctx.fillStyle = "#ffffff";
          ctx.beginPath();
          ctx.arc(px + sz * 1.2, py + sz * 2.2, sz * 1.1, 0, Math.PI * 2);
          ctx.fill();
        }
      } else if (ambientType === "ash") {
        // 聖穹焦灼：緩落翻轉的灰炭薄片
        const tilt = Math.sin(t * 1.6 + m.phase) * 1.1 + m.phase;
        ctx.save();
        ctx.translate(px, py);
        ctx.rotate(tilt);
        ctx.fillStyle = i % 3 === 0 ? "#fb923c" : "#94a3b8";
        ctx.fillRect(-sz * 1.2, -sz * 0.6, sz * 2.4, sz * 1.2);
        ctx.restore();
      } else if (ambientType === "sulfur") {
        // 天竺輪迴：緩升脈動的幽青磷火／煙霧泡
        const pulse = 0.8 + Math.sin(t * 2.5 + m.phase) * 0.22;
        ctx.globalAlpha = baseAlpha * 0.48 * pulse;
        ctx.fillStyle = "#14b8a6";
        ctx.beginPath();
        ctx.arc(px, py, sz * (isHigh ? 2.6 : 2.1), 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = baseAlpha * 0.9;
        ctx.fillStyle = "#99f6e4";
        ctx.beginPath();
        ctx.arc(px, py, sz * 0.72, 0, Math.PI * 2);
        ctx.fill();
      } else if (ambientType === "void") {
        // 星淵魔鑰：旋轉紫晶星芒菱粒
        const rot = t * 0.9 + m.phase;
        ctx.save();
        ctx.translate(px, py);
        ctx.rotate(rot);
        ctx.fillStyle = i % 2 === 0 ? "#e879f9" : "#a855f7";
        ctx.beginPath();
        ctx.moveTo(0, -sz * 1.65);
        ctx.lineTo(sz * 1.15, 0);
        ctx.lineTo(0, sz * 1.65);
        ctx.lineTo(-sz * 1.15, 0);
        ctx.closePath();
        ctx.fill();
        if (isHigh && i % 2 === 0) {
          ctx.fillStyle = "#fae8ff";
          ctx.beginPath();
          ctx.arc(0, 0, sz * 0.45, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      } else {
        // 北歐霜雪：清脆鑽石霜晶與雪點
        ctx.fillStyle = i % 2 === 0 ? "#e0f2fe" : "#bae6fd";
        ctx.beginPath();
        ctx.arc(px, py, sz, 0, Math.PI * 2);
        ctx.fill();
        if (isHigh && i % 3 === 0) {
          ctx.strokeStyle = "#f0f9ff";
          ctx.lineWidth = 0.9;
          ctx.beginPath();
          ctx.moveTo(px - sz * 1.9, py);
          ctx.lineTo(px + sz * 1.9, py);
          ctx.moveTo(px, py - sz * 1.9);
          ctx.lineTo(px, py + sz * 1.9);
          ctx.stroke();
        }
      }
    }
    ctx.restore();
  }

  _renderOrbitPreviewGround(ctx, cx, cy, data) {
    const radii = data.vessels.combatRules.orbitLayerRadii;
    ctx.save();
    for (const [layer, r] of Object.entries(radii)) {
      ctx.strokeStyle = layer === "inner" ? "rgba(16,185,129,0.34)" : layer === "mid" ? "rgba(56,189,248,0.3)" : "rgba(245,158,11,0.28)";
      ctx.setLineDash([7, 9]);
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  _renderAmbientPreview(ctx, cx, cy, data, haloColor = "rgba(234, 179, 8, 0.65)", isoProject = null) {
    const radii = data.vessels.combatRules.orbitLayerRadii;
    const t = this.ambientTime;
    const pHero = isoProject ? isoProject.point(cx, cy, 0) : { x: cx, y: cy };
    this._renderProtagonist(ctx, pHero.x, pHero.y, t * 0.25, false, t * 4, false, data, haloColor);

    const innerDef = data.maps.skills.get("eastern_b3") || data.maps.skills.get("norse_b3");
    const midDef = data.maps.skills.get("norse_b1") || data.maps.skills.get("angelic_c1");
    const outerDef = data.maps.skills.get("eastern_a3") || data.maps.skills.get("japanese_c6");
    const drawOrb = (def, a, r, rad) => {
      const wx = cx + Math.cos(a) * r;
      const wy = cy + Math.sin(a) * r;
      const pt = isoProject ? isoProject.point(wx, wy, -26) : { x: wx, y: wy };
      this._drawOrbitGlyph(ctx, def, pt.x, pt.y, a, rad);
    };
    if (innerDef) {
      for (let i = 0; i < 3; i++) drawOrb(innerDef, -t * 1.45 + (Math.PI * 2 * i) / 3, radii.inner, 20);
    }
    if (midDef) {
      for (let i = 0; i < 2; i++) drawOrb(midDef, t * 1.05 + (Math.PI * 2 * i) / 2, radii.mid, 23);
    }
    if (outerDef) {
      for (let i = 0; i < 4; i++) drawOrb(outerDef, t * 0.72 + (Math.PI * 2 * i) / 4, radii.outer, 25);
    }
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
    ctx.lineWidth = 1.6;
    for (const layer of layersPresent) {
      const r = (radii[layer] || radii.mid) * areaMult;
      ctx.strokeStyle = layer === "inner" ? "rgba(16,185,129,0.28)" : layer === "mid" ? "rgba(56,189,248,0.24)" : "rgba(245,158,11,0.22)";
      ctx.beginPath();
      ctx.arc(run.player.x, run.player.y, r, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  _renderProtagonist(ctx, sx, sy, facing, invuln, walkPhase, slowed, data, haloColor = "rgba(234, 179, 8, 0.65)", anim = null, vfxProfile = null) {
    const img = this.assets?.get(data.vessels.protagonist.sprite);
    const tf = computeActorTransform(anim, facing, walkPhase);
    ctx.save();
    ctx.translate(sx, sy);

    // 地面等角陰影與導體光環（6 頭身 94×94 世界像素，於 0.9 縮放下佔螢幕 84.6px）
    ctx.fillStyle = "rgba(0, 0, 0, 0.52)";
    ctx.beginPath();
    ctx.ellipse(0, 4, 24, 11, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = slowed ? "#67e8f9" : haloColor;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.ellipse(0, 4, 30, 14, 0, 0, Math.PI * 2);
    ctx.stroke();

    if (tf.castGlow > 0 && (vfxProfile?.showCastRing ?? true)) {
      ctx.save();
      ctx.strokeStyle = anim?.color || haloColor;
      ctx.globalAlpha = tf.castGlow * 0.72 * (vfxProfile?.alphaScale ?? 0.88);
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.ellipse(0, 4, 32 + tf.castGlow * 14, 15 + tf.castGlow * 6, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    if (invuln && Math.floor(this.ambientTime * 20) % 2 === 0) ctx.globalAlpha = 0.55;

    const flipX = worldFacingToIsoFlipX(facing);
    ctx.translate(tf.offsetX, tf.offsetY);
    ctx.rotate(tf.tiltRad);

    if (img) {
      ctx.imageSmoothingEnabled = false;
      ctx.scale(flipX * tf.scaleX, tf.scaleY);
      ctx.drawImage(img, -47, -80, 94, 94);
    } else {
      ctx.scale(tf.scaleX, tf.scaleY);
      ctx.fillStyle = data.vessels.protagonist.visual.cloakColor;
      ctx.beginPath();
      ctx.moveTo(0, -68);
      ctx.lineTo(18, -4);
      ctx.lineTo(-18, -4);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = data.vessels.protagonist.visual.accentColor;
      ctx.beginPath();
      ctx.arc(0, -62, 10, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  _renderSingleShrine(ctx, sh, off, data) {
    const shSprite = data.realms.worldEvents?.shrines?.sprite;
    const img = this.assets?.get(shSprite);
    ctx.save();
    ctx.translate(off.x, off.y);
    ctx.globalAlpha = sh.used ? Math.max(0, sh.fade) : 1;

    const pulse = 1 + Math.sin(this.ambientTime * 4) * 0.1;
    ctx.strokeStyle = sh.color;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.ellipse(0, 4, 38 * pulse, 18 * pulse, 0, 0, Math.PI * 2);
    ctx.stroke();

    if (img) {
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(img, -42, -74, 84, 84);
    } else {
      ctx.fillStyle = sh.color;
      ctx.beginPath();
      ctx.arc(0, -24, 18, 0, Math.PI * 2);
      ctx.fill();
    }
    if (!sh.used) {
      ctx.font = "bold 12px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.fillStyle = "#020617";
      ctx.fillText(sh.shortLabel, 1, -78);
      ctx.fillStyle = sh.color;
      ctx.fillText(sh.shortLabel, 0, -79);
    }
    ctx.restore();
  }

  _renderSingleGoblin(ctx, gb, off) {
    const img = this.assets?.get(gb.sprite);
    ctx.save();
    ctx.translate(off.x, off.y);

    ctx.fillStyle = "rgba(0,0,0,0.45)";
    ctx.beginPath();
    ctx.ellipse(0, 4, 22, 10, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = "#facc15";
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.ellipse(0, 4, 26, 12, 0, 0, Math.PI * 2);
    ctx.stroke();

    const flipX = worldVelToIsoFlipX(gb.vx, gb.vy);
    const bob = Math.abs(Math.sin(this.ambientTime * 14)) * 5;
    if (img) {
      ctx.save();
      ctx.imageSmoothingEnabled = false;
      ctx.scale(flipX, 1);
      ctx.drawImage(img, -36, -62 - bob, 72, 72);
      ctx.restore();
    } else {
      ctx.fillStyle = "#facc15";
      ctx.beginPath();
      ctx.arc(0, -24, gb.radius, 0, Math.PI * 2);
      ctx.fill();
    }
    if (gb.hitFlash > 0) {
      ctx.fillStyle = "rgba(255, 255, 255, 0.44)";
      ctx.beginPath();
      ctx.ellipse(0, -26 - bob, 20, 26, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    const bw = 48;
    ctx.fillStyle = "rgba(2, 6, 23, 0.85)";
    ctx.fillRect(-bw * 0.5, -72, bw, 5);
    ctx.fillStyle = "#facc15";
    ctx.fillRect(-bw * 0.5, -72, bw * clamp(gb.hp / gb.maxHp, 0, 1), 5);
    ctx.font = "bold 11px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.fillStyle = "#fde047";
    ctx.fillText(`寶藏 ${Math.ceil(gb.escapeTimer)}s`, 0, -77);
    ctx.restore();
  }

  _renderActiveSkills(ctx, run, data, onlyPattern = null, treeRanks = null, vfxProfile = null, isoProject = null) {
    const player = run.player;
    const aScale = vfxProfile?.alphaScale ?? 0.88;
    for (const s of run.skills) {
      const def = data.maps.skills.get(s.id);
      if (!def) continue;
      if (onlyPattern && def.pattern !== onlyPattern) continue;
      const params = getEffectiveSkillParams(def, s.level, run.heroStats, data, treeRanks);

      if (def.pattern === "orbit") {
        if (s.trails) {
          for (const tr of s.trails) {
            if (!tr || tr.length < 2) continue;
            ctx.save();
            ctx.strokeStyle = def.color;
            ctx.lineCap = "round";
            for (let k = 1; k < tr.length; k++) {
              const t = k / tr.length;
              const p0 = isoProject ? isoProject.point(tr[k - 1].x, tr[k - 1].y, -26) : tr[k - 1];
              const p1 = isoProject ? isoProject.point(tr[k].x, tr[k].y, -26) : tr[k];
              ctx.globalAlpha = t * 0.42 * aScale;
              ctx.lineWidth = 2 + t * 5.5;
              ctx.beginPath();
              ctx.moveTo(p0.x, p0.y);
              ctx.lineTo(p1.x, p1.y);
              ctx.stroke();
            }
            ctx.restore();
          }
        }
        const rings = params.dualWheel ? 2 : 1;
        for (let rIdx = 0; rIdx < rings; rIdx++) {
          for (let i = 0; i < params.count; i++) {
            const ang = rIdx === 0
              ? s.angle + (Math.PI * 2 * i) / params.count
              : -s.angle * 1.15 + (Math.PI * 2 * i) / params.count;
            const rx = rIdx === 1
              ? params.orbitRadius * 0.72
              : (params.elliptical || params.dualWheel ? params.orbitRadius * 1.18 : params.orbitRadius);
            const ry = rIdx === 1
              ? params.orbitRadius * 1.18
              : (params.elliptical || params.dualWheel ? params.orbitRadius * 0.72 : params.orbitRadius);
            const ox = player.x + Math.cos(ang) * rx;
            const oy = player.y + Math.sin(ang) * ry;
            const pt = isoProject ? isoProject.point(ox, oy, -26) : { x: ox, y: oy };
            this._drawOrbitGlyph(ctx, def, pt.x, pt.y, ang, params.hitRadius, vfxProfile, params.multiWeapons ? (i % 3) : -1);
          }
        }
      } else if (def.pattern === "channel" && s.channelActive) {
        const isTwin = Boolean(
          params.twinBeams ||
          (params.twinOnAscend && run.core?.id === "tribulation" && run.core.activeTimer > 0 && !run.core.safetyShieldActive)
        );
        const angles = isTwin ? [s.channelTargetAngle - 0.16, s.channelTargetAngle + 0.16] : [s.channelTargetAngle];
        for (const ang of angles) {
          const endX = player.x + Math.cos(ang) * params.range;
          const endY = player.y + Math.sin(ang) * params.range;
          const p0 = isoProject ? isoProject.point(player.x, player.y, -28) : { x: player.x, y: player.y };
          const p1 = isoProject ? isoProject.point(endX, endY, -28) : { x: endX, y: endY };
          const iAng = isoProject ? isoProject.angle(ang) : ang;
          drawPantheonChannelBeam(ctx, p0.x, p0.y, p1.x, p1.y, params.width, iAng, def, this.ambientTime, vfxProfile);
        }
      }
    }
  }

  _drawOrbitGlyph(ctx, def, x, y, ang, radius, vfxProfile = null, multiVariant = -1) {
    const img = this.assets?.get(def.sprite);
    ctx.save();
    ctx.translate(x, y);
    if (vfxProfile?.quality !== "low") {
      ctx.save();
      ctx.globalAlpha = 0.24;
      ctx.fillStyle = def.color;
      ctx.beginPath();
      ctx.arc(0, 0, radius * 1.18, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    const sz = radius * 2.15;
    if (multiVariant >= 0) {
      drawMultiOrbitWeapon(ctx, multiVariant, radius * 1.15, def.color, def.secondaryColor, ang * 2.2);
    } else if (img) {
      ctx.imageSmoothingEnabled = false;
      if (def.orbitLayer === "outer") ctx.rotate(ang + Math.PI * 0.5);
      else if (def.orbitLayer === "mid") ctx.rotate(ang * 2.5);
      else ctx.rotate(ang * 1.8);
      ctx.drawImage(img, -sz * 0.5, -sz * 0.5, sz, sz);
    } else {
      ctx.fillStyle = def.color;
      ctx.beginPath();
      ctx.arc(0, 0, radius * 0.72, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  _renderEffectsUnder(ctx, run, vfxProfile = null) {
    const aScale = vfxProfile?.alphaScale ?? 0.88;
    for (const ef of run.effects) {
      const t = 1 - ef.life / ef.maxLife;
      ctx.save();
      if (ef.type === "burst_ring") {
        drawPantheonBurst(ctx, ef, t, vfxProfile);
      } else if (ef.type === "bolt") {
        // 地面衝擊圈繪於等角地面層，垂直落雷本體於 Pass 3 直立繪製
        ctx.globalAlpha = (1 - t) * aScale;
        ctx.strokeStyle = ef.color;
        ctx.lineWidth = 3.2;
        ctx.beginPath();
        ctx.arc(ef.x, ef.y, ef.radius * (0.4 + 0.6 * t), 0, Math.PI * 2);
        ctx.stroke();
      } else if (ef.type === "dash_lane") {
        drawPantheonDashLane(ctx, ef, t, vfxProfile);
      } else if (ef.type === "boss_impact") {
        drawBossImpact(ctx, ef, t, vfxProfile);
      } else if (ef.type === "boss_beam_impact") {
        drawBossBeamImpact(ctx, ef, t, vfxProfile);
      }
      ctx.restore();
    }
  }

  _renderSkyBolts(ctx, run, isoProject, vfxProfile = null) {
    for (const ef of run.effects) {
      if (ef.type !== "bolt") continue;
      const t = 1 - ef.life / ef.maxLife;
      const p = isoProject.point(ef.x, ef.y, 0);
      drawStylizedSkyBolt(ctx, p, ef, t, vfxProfile);
    }
  }

  _renderDomains(ctx, run, vfxProfile = null) {
    if (!run.domains?.length) return;
    const aScale = vfxProfile?.alphaScale ?? 0.88;
    const pylonGroups = new Map();
    for (const dm of run.domains) {
      const alpha = Math.min(1, dm.life / Math.max(0.4, Math.min(1.0, dm.maxLife * 0.3)));
      ctx.save();
      ctx.globalAlpha = 0.2 * alpha * aScale;
      ctx.fillStyle = dm.blackHoleVisual ? "#0f0720" : dm.color || "#38bdf8";
      ctx.beginPath();
      ctx.arc(dm.x, dm.y, dm.radius, 0, Math.PI * 2);
      ctx.fill();

      ctx.globalAlpha = 0.68 * alpha * aScale;
      ctx.strokeStyle = dm.secondaryColor || dm.color || "#38bdf8";
      ctx.lineWidth = dm.stargate || dm.blackHoleVisual ? 3.2 : 2.3;
      ctx.setLineDash(dm.edictType ? [10, 6] : dm.stargate ? [6, 4] : []);
      ctx.beginPath();
      ctx.arc(dm.x, dm.y, dm.radius, 0, Math.PI * 2);
      ctx.stroke();

      drawPantheonDomainDetail(ctx, dm, alpha, this.ambientTime, vfxProfile);
      ctx.restore();

      if (dm.pylonArc) {
        if (!pylonGroups.has(dm.skillId)) pylonGroups.set(dm.skillId, []);
        pylonGroups.get(dm.skillId).push(dm);
      }
    }
    for (const list of pylonGroups.values()) {
      if (list.length < 2) continue;
      ctx.save();
      ctx.strokeStyle = list[0].secondaryColor || list[0].color || "#a78bfa";
      ctx.lineWidth = 3;
      ctx.globalAlpha = 0.62 * aScale;
      for (let i = 0; i < list.length - 1; i++) {
        ctx.beginPath();
        ctx.moveTo(list[i].x, list[i].y);
        ctx.lineTo(list[i + 1].x, list[i + 1].y);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  _renderInkMarks(ctx, run) {
    if (!run.inkMarks?.length) return;
    for (const mk of run.inkMarks) {
      ctx.save();
      ctx.globalAlpha = 0.62;
      ctx.strokeStyle = "#0f172a";
      ctx.lineWidth = mk.width * 0.55;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(mk.x1, mk.y1);
      ctx.lineTo(mk.x2, mk.y2);
      ctx.stroke();
      ctx.strokeStyle = "#fb7185";
      ctx.lineWidth = 2.5;
      ctx.setLineDash([8, 6]);
      ctx.beginPath();
      ctx.moveTo(mk.x1, mk.y1);
      ctx.lineTo(mk.x2, mk.y2);
      ctx.stroke();
      ctx.restore();
    }
  }

  _renderSingleElixir(ctx, el, off) {
    const bob = Math.sin(this.ambientTime * 4 + el.x) * 3;
    ctx.save();
    ctx.fillStyle = "rgba(74, 222, 128, 0.25)";
    ctx.beginPath();
    ctx.arc(off.x, off.y - 12 + bob, 14, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#4ade80";
    ctx.strokeStyle = "#fef08a";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(off.x, off.y - 12 + bob, 7.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  _renderTethers(ctx, run, vfxProfile = null) {
    if (!run.tethers?.length) return;
    for (const th of run.tethers) {
      drawPantheonTether(ctx, th, run, this.ambientTime, vfxProfile);
    }
  }

  _renderPlayerProjectiles(ctx, run, vfxProfile = null, isoProject = null) {
    if (!run.playerProjectiles?.length) return;
    for (const pr of run.playerProjectiles) {
      drawStylizedProjectile(ctx, pr, this.assets, this.ambientTime, vfxProfile, isoProject);
    }
  }

  _renderCoreVisuals(ctx, run, isoProject, vfxProfile = null) {
    const p = isoProject.point(run.player.x, run.player.y, -32);
    const core = run.core;
    ctx.save();

    if (run.skillBuffs?.some((b) => b.timer > 0 && b.lotusVisual)) {
      const groundP = isoProject.point(run.player.x, run.player.y, 0);
      drawGoldenLotusAura(ctx, groundP.x, groundP.y, 56, this.ambientTime, null);
    }

    if ((run.player.shield || 0) > 0) {
      const shPct = Math.min(1, run.player.shield / Math.max(1, run.player.maxShield || run.heroStats.maxHp * 0.45));
      ctx.strokeStyle = core?.safetyShieldActive ? "rgba(250, 204, 21, 0.85)" : "rgba(96, 165, 250, 0.78)";
      ctx.lineWidth = 3.2;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 40, -Math.PI * 0.5, -Math.PI * 0.5 + Math.PI * 2 * shPct);
      ctx.stroke();
    }

    if (core && (core.activeTimer > 0 || core.samadhiTimer > 0)) {
      drawPantheonCoreAura(ctx, p, core, this.ambientTime, vfxProfile);
    }

    if (core?.phantom?.active) {
      const ph = isoProject.point(core.phantom.x, core.phantom.y, -28);
      ctx.globalAlpha = 0.85;
      ctx.fillStyle = "#fef08a";
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(ph.x, ph.y, 12, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.globalAlpha = 0.35;
      ctx.beginPath();
      ctx.arc(ph.x, ph.y, 20 + Math.sin(this.ambientTime * 6) * 3, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  _renderTelegraphs(ctx, run, vfxProfile = null) {
    for (const tg of run.telegraphs) {
      const p = clamp(1 - tg.timer / Math.max(0.01, tg.duration), 0, 1);
      if (tg.bossTheme || tg.shape === "line") {
        drawBossTelegraph(ctx, tg, p, this.ambientTime, vfxProfile);
        continue;
      }
      const isFlash = p > 0.72;
      const flashPulse = isFlash ? Math.sin(this.ambientTime * 42) * 0.5 + 0.5 : 0;
      ctx.save();
      ctx.fillStyle = tg.slowPct
        ? `rgba(103, 232, 249, ${isFlash ? 0.24 : 0.16})`
        : `rgba(244, 63, 94, ${isFlash ? 0.28 : 0.18})`;
      ctx.strokeStyle = isFlash && flashPulse > 0.45
        ? "#fef9c3"
        : (tg.color || "rgba(244, 63, 94, 0.9)");
      ctx.lineWidth = isFlash ? (tg.isBossSlam ? 4.4 : 3.4) : 2.6;
      ctx.beginPath();
      ctx.arc(tg.x, tg.y, tg.radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = tg.slowPct ? "rgba(103, 232, 249, 0.28)" : "rgba(244, 63, 94, 0.34)";
      ctx.beginPath();
      ctx.arc(tg.x, tg.y, tg.radius * p, 0, Math.PI * 2);
      ctx.fill();
      if (tg.isBossSlam || isFlash) {
        ctx.strokeStyle = isFlash ? "#fff7ed" : (tg.color || "#fb923c");
        ctx.globalAlpha = isFlash ? 0.85 : 0.45;
        ctx.lineWidth = isFlash ? 2.6 : 1.6;
        ctx.beginPath();
        ctx.arc(tg.x, tg.y, tg.radius * p, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  _renderEnemyGroundTelegraphs(ctx, run) {
    for (const e of run.enemies) {
      if (e.chargeState === "windup") {
        ctx.save();
        ctx.strokeStyle = "rgba(244, 63, 94, 0.88)";
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.moveTo(e.x, e.y);
        ctx.lineTo(e.x + e.chargeDirX * 145, e.y + e.chargeDirY * 145);
        ctx.stroke();
        ctx.restore();
      } else if (e.ai === "exploder" && e.explodeState === "windup") {
        const expR = e.tpl?.explodeRadius || 84;
        const pct = 1 - Math.max(0, e.explodeTimer) / Math.max(0.1, e.tpl?.explodeWindup || 0.65);
        ctx.save();
        ctx.fillStyle = "rgba(249, 115, 22, 0.18)";
        ctx.strokeStyle = "#fb923c";
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.arc(e.x, e.y, expR, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = "rgba(251, 146, 60, 0.36)";
        ctx.beginPath();
        ctx.arc(e.x, e.y, expR * pct, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }
  }

  _renderSingleEnemy(ctx, e, off, run, vfxProfile = null) {
    const img = this.assets?.get(e.sprite);
    ctx.save();
    ctx.translate(off.x, off.y);

    // 校準 6 頭身暗黑 2 比例（小怪 58-76px / 精英 92-108px / 小王 142-164px / 副王 188-208px / 大王 212-234px）
    const drawSize = e.isMiniBoss
      ? clamp(e.radius * 4.8, 142, 164)
      : e.isSubBoss
      ? clamp(e.radius * 5.2, 188, 208)
      : e.isBoss
      ? clamp(e.radius * 5.4, 212, 234)
      : e.isElite
      ? clamp(e.radius * 4.6, 92, 108)
      : clamp(e.radius * 4.4, 58, 76);
    const footShadowR = drawSize * 0.28;

    // 地面陰影
    ctx.fillStyle = "rgba(0, 0, 0, 0.48)";
    ctx.beginPath();
    ctx.ellipse(0, 3, footShadowR, footShadowR * 0.44, 0, 0, Math.PI * 2);
    ctx.fill();

    // 精英、首領雙環光環
    if (e.isBoss) {
      const tierColor = e.isMiniBoss ? "#fbbf24" : e.isSubBoss ? "#fb923c" : (e.outlineColor || "#e879f9");
      const pulse = 1 + Math.sin(this.ambientTime * 4.2 + e.walkPhase) * 0.08;
      ctx.strokeStyle = tierColor;
      ctx.lineWidth = e.isMiniBoss ? 2.8 : 3.6;
      ctx.globalAlpha = 0.85;
      ctx.beginPath();
      ctx.ellipse(0, 3, footShadowR * 1.42 * pulse, footShadowR * 0.62 * pulse, 0, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = e.outlineColor || tierColor;
      ctx.lineWidth = 1.8;
      ctx.globalAlpha = 0.58;
      ctx.setLineDash([7, 5]);
      ctx.beginPath();
      ctx.ellipse(0, 3, footShadowR * 1.66, footShadowR * 0.72, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
    } else if (e.isElite || e.tintColor) {
      ctx.strokeStyle = e.isElite ? e.outlineColor : e.tintColor;
      ctx.lineWidth = e.isElite ? 2.2 : 1.5;
      ctx.globalAlpha = e.isElite ? 0.84 : 0.42;
      ctx.beginPath();
      ctx.ellipse(0, 3, footShadowR * 1.32, footShadowR * 0.58, 0, 0, Math.PI * 2);
      ctx.stroke();
      if (e.isElite) {
        ctx.globalAlpha = 0.48;
        ctx.setLineDash([5, 4]);
        ctx.beginPath();
        ctx.ellipse(0, 3, footShadowR * 1.58, footShadowR * 0.68, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      ctx.globalAlpha = 1;
    }

    const flipX = worldVelToIsoFlipX(e.vx, e.vy);
    const activeClip = e.spriteAnims
      ? ((e.animState === "attack" && e.spriteAnims.attack) ? e.spriteAnims.attack : e.spriteAnims.idle)
      : null;
    const animSheet = activeClip?.sheet ? this.assets?.get(activeClip.sheet) : null;
    const bob = animSheet
      ? (e.animState === "attack" ? 0 : Math.sin(e.walkPhase || 0) * 1.4)
      : Math.sin(e.walkPhase || 0) * (e.isBoss ? 3.2 : 2);
    const sq = clamp(e.hitSquash || 0, 0, 1);
    const sx = 1 + 0.18 * sq;
    const sy = 1 - 0.15 * sq;
    const jx = e.windupGlow ? Math.sin(this.ambientTime * 55) * 3.2 : 0;
    const jy = e.windupGlow ? Math.cos(this.ambientTime * 48) * 1.6 : 0;
    const spriteTopY = -drawSize * 0.86 + bob;

    const isDedicatedSprite = Boolean(
      animSheet || (e.sprite && e.templateId && e.sprite.endsWith(`/${e.templateId}.png`))
    );
    const drawImg = (!isDedicatedSprite && e.tintColor && this.assets?.getTinted)
      ? (this.assets.getTinted(e.sprite, e.tintColor) || img)
      : img;

    ctx.save();
    ctx.translate(jx, jy);
    if (animSheet || drawImg) {
      ctx.imageSmoothingEnabled = false;
      ctx.scale(flipX * sx, sy);
      if (animSheet && activeClip) {
        const fw = e.spriteAnims.frameWidth || 224;
        const fh = e.spriteAnims.frameHeight || 224;
        const totalFrames = Math.max(1, activeClip.frames || 1);
        const fps = activeClip.fps || 6;
        const rawIdx = Math.floor((e.animTime || 0) * fps);
        const frameIdx = activeClip.loop === false
          ? Math.min(totalFrames - 1, Math.max(0, rawIdx))
          : ((rawIdx % totalFrames) + totalFrames) % totalFrames;
        ctx.drawImage(animSheet, frameIdx * fw, 0, fw, fh, -drawSize * 0.5, spriteTopY, drawSize, drawSize);
      } else {
        ctx.drawImage(drawImg, -drawSize * 0.5, spriteTopY, drawSize, drawSize);
      }
      if (e.hitFlash > 0) {
        ctx.fillStyle = "rgba(255, 255, 255, 0.42)";
        ctx.beginPath();
        ctx.ellipse(0, spriteTopY + drawSize * 0.52, drawSize * 0.28, drawSize * 0.36, 0, 0, Math.PI * 2);
        ctx.fill();
      } else if (e.windupGlow || (e.ai === "exploder" && e.explodeState === "windup")) {
        ctx.fillStyle = "rgba(251, 146, 60, 0.34)";
        ctx.beginPath();
        ctx.ellipse(0, spriteTopY + drawSize * 0.52, drawSize * 0.3, drawSize * 0.38, 0, 0, Math.PI * 2);
        ctx.fill();
      }
    } else {
      ctx.scale(sx, sy);
      ctx.fillStyle = e.hitFlash > 0 ? "#ffffff" : e.color;
      ctx.strokeStyle = e.outlineColor;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(0, -e.radius, e.radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();

    // 首領階層王冠徽記與護盾弧
    if (e.isBoss) {
      if (e.shield > 0 && e.maxShield > 0) {
        ctx.strokeStyle = "rgba(96, 165, 250, 0.78)";
        ctx.lineWidth = 3.2;
        ctx.beginPath();
        ctx.arc(0, spriteTopY + drawSize * 0.45, drawSize * 0.46, 0, Math.PI * 2);
        ctx.stroke();
      }
      const cy = spriteTopY - 4;
      const crownCol = e.isMiniBoss ? "#fbbf24" : e.isSubBoss ? "#fb923c" : "#fde047";
      ctx.fillStyle = crownCol;
      ctx.strokeStyle = "#020617";
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      if (e.isMiniBoss) {
        ctx.moveTo(-11, cy + 4);
        ctx.lineTo(-12, cy - 6);
        ctx.lineTo(-5, cy - 1);
        ctx.lineTo(0, cy - 9);
        ctx.lineTo(5, cy - 1);
        ctx.lineTo(12, cy - 6);
        ctx.lineTo(11, cy + 4);
      } else if (e.isSubBoss) {
        ctx.moveTo(-14, cy + 4);
        ctx.lineTo(-17, cy - 11);
        ctx.lineTo(-8, cy - 2);
        ctx.lineTo(0, cy - 12);
        ctx.lineTo(8, cy - 2);
        ctx.lineTo(17, cy - 11);
        ctx.lineTo(14, cy + 4);
      } else {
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

    drawEnemyStatusOverlays(ctx, e, run, spriteTopY, drawSize, this.ambientTime, vfxProfile);

    // 血條 + 奧術護盾條 + 多詞綴精英標籤 + 免疫徽章
    if ((e.hp < e.maxHp || e.shield > 0 || e.isElite) && !e.isBoss) {
      const bw = Math.max(36, drawSize * 0.62);
      const topY = spriteTopY - 8;
      const affixList = Array.isArray(e.affixes) && e.affixes.length > 0 ? e.affixes : e.affix ? [e.affix] : [];
      if (e.isElite && (affixList.length > 0 || e.immuneElement)) {
        const parts = affixList.map((a) => a.label);
        if (e.immuneElement) {
          const isBroken = Boolean(run.heroStats?.sunderByElement?.[e.immuneElement]);
          const elMeta = this.data?.maps?.damageElements?.get(e.immuneElement);
          const immTxt = isBroken ? "破免" : (elMeta?.immuneLabel || "免疫");
          const immColor = isBroken ? "#e879f9" : (elMeta?.color || "#e2e8f0");
          const baseTxt = parts.join("・");
          ctx.font = "bold 10px system-ui, sans-serif";
          ctx.textAlign = "center";
          ctx.fillStyle = "#020617";
          ctx.fillText(baseTxt, 1, topY - 4);
          ctx.fillStyle = affixList[0]?.color || "#facc15";
          ctx.fillText(baseTxt, 0, topY - 5);
          const badgeY = topY - 17;
          ctx.fillStyle = isBroken ? "rgba(88, 28, 135, 0.92)" : "rgba(15, 23, 42, 0.92)";
          ctx.fillRect(-15, badgeY - 9, 30, 11);
          ctx.strokeStyle = immColor;
          ctx.lineWidth = 1;
          ctx.strokeRect(-15, badgeY - 9, 30, 11);
          ctx.fillStyle = immColor;
          ctx.fillText(immTxt, 0, badgeY);
        } else {
          const labelTxt = parts.join("・");
          ctx.font = "bold 10px system-ui, sans-serif";
          ctx.textAlign = "center";
          ctx.fillStyle = "#020617";
          ctx.fillText(labelTxt, 1, topY - 4);
          ctx.fillStyle = affixList[0].color || "#facc15";
          ctx.fillText(labelTxt, 0, topY - 5);
        }
      }
      ctx.fillStyle = "rgba(2, 6, 23, 0.85)";
      ctx.fillRect(-bw * 0.5, topY, bw, 4.5);
      ctx.fillStyle = e.isElite ? "#facc15" : "#f43f5e";
      ctx.fillRect(-bw * 0.5, topY, bw * clamp(e.hp / e.maxHp, 0, 1), 4.5);
      if (e.shield > 0 && e.maxShield > 0) {
        ctx.fillStyle = "#60a5fa";
        ctx.fillRect(-bw * 0.5, topY - 3, bw * clamp(e.shield / e.maxShield, 0, 1), 2.5);
      }
    }
    ctx.restore();
  }

  _renderSingleXpGem(ctx, gem, off) {
    const gr = gem.radius;
    ctx.save();
    ctx.globalAlpha = 0.28;
    ctx.fillStyle = gem.color;
    ctx.beginPath();
    ctx.moveTo(off.x, off.y - 6 - gr * 1.45);
    ctx.lineTo(off.x + gr * 1.15, off.y - 6);
    ctx.lineTo(off.x, off.y - 6 + gr * 1.45);
    ctx.lineTo(off.x - gr * 1.15, off.y - 6);
    ctx.closePath();
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.beginPath();
    ctx.moveTo(off.x, off.y - 6 - gr);
    ctx.lineTo(off.x + gr * 0.78, off.y - 6);
    ctx.lineTo(off.x, off.y - 6 + gr);
    ctx.lineTo(off.x - gr * 0.78, off.y - 6);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  _renderSingleDrop(ctx, d, off, data) {
    const bobY = Math.sin(d.bob) * 3;
    let color = "#cbd5e1";
    let pillarHeight = 0;
    if (d.type === "gold") color = "#fbbf24";
    else if (d.type === "potion") color = "#4ade80";
    else if (d.type === "currency") {
      color = data.maps.currencies.get(d.currencyId)?.color || "#38bdf8";
      pillarHeight = 38;
    } else if (d.type === "rune") {
      const rDef = data.maps.runes?.get(d.runeId);
      color = rDef?.color || "#fbbf24";
      pillarHeight = (rDef?.tier || 1) >= 4 ? 148 : (rDef?.tier || 1) >= 3 ? 112 : 76;
    } else if (d.type === "charm") {
      color = d.charm?.color || "#818cf8";
      pillarHeight = d.charm?.isSunder ? 168 : 74;
    } else if (d.type === "equipment") {
      color = d.item.mythicTier === "tc87" ? "#e879f9" : (data.treasure.rarities[d.item.rarity]?.color || "#cbd5e1");
      pillarHeight = d._filteredSkip
        ? 0
        : d.item.mythicTier === "tc87" ? 196 :
          d.item.rarity === "mythic" ? 156 :
          isRunecraftItem(d.item) ? (getRunecraftKind(d.item) === "word" ? 142 : 116) :
          d.item.rarity === "set" ? 124 :
          d.item.rarity === "rare" ? 86 :
          d.item.rarity === "magic" ? 48 : 24;
    }

    if (pillarHeight > 0) {
      const isTc87 = d.type === "equipment" && d.item?.mythicTier === "tc87";
      const isSunder = d.type === "charm" && d.charm?.isSunder;
      const g = ctx.createLinearGradient(off.x, off.y, off.x, off.y - pillarHeight);
      if (isTc87) {
        g.addColorStop(0, "#fbbf24");
        g.addColorStop(0.55, "#c084fc");
        g.addColorStop(1, "rgba(0,0,0,0)");
      } else if (isSunder) {
        g.addColorStop(0, "#c084fc");
        g.addColorStop(0.6, "#fbbf24");
        g.addColorStop(1, "rgba(0,0,0,0)");
      } else {
        g.addColorStop(0, color);
        g.addColorStop(1, "rgba(0,0,0,0)");
      }
      ctx.save();
      const isM = isTc87 || isSunder || (d.type === "equipment" && (d.item.rarity === "mythic" || isRunecraftItem(d.item)));
      const isS = (d.type === "equipment" && d.item.rarity === "set") || (d.type === "rune" && (d.tier || 1) >= 3);
      ctx.globalAlpha = isTc87 || isSunder ? 0.96 : isM ? 0.9 : isS ? 0.8 : 0.54;
      ctx.fillStyle = g;
      const pw = isTc87 ? 16 : isSunder ? 14 : isM ? 12 : isS ? 9 : 6;
      ctx.fillRect(off.x - pw * 0.5, off.y - pillarHeight, pw, pillarHeight);
      ctx.restore();
    }

    ctx.save();
    if (d.type === "equipment" && d._filteredSkip) ctx.globalAlpha = 0.24;
    ctx.fillStyle = color;
    ctx.beginPath();
    if (d.type === "rune") {
      ctx.moveTo(off.x, off.y - 4 + bobY - 8);
      ctx.lineTo(off.x + 7, off.y - 4 + bobY);
      ctx.lineTo(off.x, off.y - 4 + bobY + 8);
      ctx.lineTo(off.x - 7, off.y - 4 + bobY);
      ctx.closePath();
    } else {
      ctx.arc(off.x, off.y - 4 + bobY, d.type === "equipment" || d.type === "charm" ? 7 : 4.8, 0, Math.PI * 2);
    }
    ctx.fill();
    ctx.restore();
  }

  _renderEdgeMarkers(ctx, w, h, camX, camY, z, yScale, run, data) {
    const pad = 28;
    const drawMarker = (tx, ty, color, label) => {
      const sp = worldToIsoScreen(tx, ty, camX, camY, w, h, z, yScale);
      const sx = sp.x;
      const sy = sp.y;
      if (sx > 18 && sx < w - 18 && sy > 18 && sy < h - 18) return;
      const ang = Math.atan2(sy - h * 0.5, sx - w * 0.5);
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
      if (d._filteredSkip) continue;
      if (d.type === "equipment" && d.item?.mythicTier === "tc87") {
        drawMarker(d.x, d.y, "#e879f9", "太古");
      } else if (d.type === "charm" && d.charm?.isSunder) {
        drawMarker(d.x, d.y, "#c084fc", "破免");
      } else if (d.type === "equipment" && d.item?.rarity === "mythic") {
        drawMarker(d.x, d.y, data.treasure.rarities.mythic.color, "神話");
      } else if (d.type === "equipment" && d.item?.rarity === "set") {
        drawMarker(d.x, d.y, data.treasure.rarities.set?.color || "#4ade80", "套裝");
      } else if (d.type === "rune" && (d.tier || 1) >= 3) {
        const rDef = data.maps.runes?.get(d.runeId);
        drawMarker(d.x, d.y, rDef?.color || "#fbbf24", "符文");
      }
    }
  }

  _renderSingleMerc(ctx, m, off) {
    const img = this.assets?.get(m.model?.sprite);
    const col = m.model?.color || "#38bdf8";
    ctx.save();
    ctx.translate(off.x, off.y);

    // 地面陰影與光環（78×78 世界像素 ≈ 0.83× 主角）
    ctx.fillStyle = "rgba(0, 0, 0, 0.44)";
    ctx.beginPath();
    ctx.ellipse(0, 4, 20, 9, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = col;
    ctx.lineWidth = 1.8;
    ctx.globalAlpha = 0.72 + Math.sin(this.ambientTime * 4) * 0.16;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.ellipse(0, 4, 26, 12, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;

    const tf = computeActorTransform(m.anim, m.facing, m.walkPhase);
    const flipX = worldFacingToIsoFlipX(m.facing);
    ctx.save();
    ctx.translate(tf.offsetX, tf.offsetY);
    if (m.ascended) {
      ctx.save();
      ctx.strokeStyle = "#fde047";
      ctx.fillStyle = "rgba(254, 240, 138, 0.32)";
      ctx.lineWidth = 2.4;
      for (const side of [-1, 1]) {
        ctx.beginPath();
        ctx.moveTo(0, -34);
        ctx.quadraticCurveTo(side * 34, -64, side * 44, -36);
        ctx.quadraticCurveTo(side * 24, -28, 0, -24);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }
      ctx.restore();
      ctx.scale(1.18, 1.18);
    }
    ctx.rotate(tf.tiltRad);
    if (img) {
      ctx.save();
      ctx.imageSmoothingEnabled = false;
      ctx.scale(flipX * tf.scaleX, tf.scaleY);
      ctx.drawImage(img, -39, -68, 78, 78);
      ctx.restore();
    } else {
      ctx.scale(tf.scaleX, tf.scaleY);
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(0, -34, 15, 0, Math.PI * 2);
      ctx.fill();
    }
    if (m.hitFlash > 0) {
      ctx.fillStyle = "rgba(255, 255, 255, 0.42)";
      ctx.beginPath();
      ctx.ellipse(0, -32, 22, 28, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    const bw = 42;
    const topY = m.ascended ? -84 : -74;
    ctx.fillStyle = "rgba(2, 6, 23, 0.85)";
    ctx.fillRect(-bw * 0.5, topY, bw, 4.5);
    ctx.fillStyle = m.ascended ? "#fde047" : col;
    ctx.fillRect(-bw * 0.5, topY, bw * clamp(m.hp / Math.max(1, m.maxHp), 0, 1), 4.5);
    if ((m.shield || 0) > 0) {
      ctx.fillStyle = "#60a5fa";
      ctx.fillRect(-bw * 0.5, topY - 4, bw * clamp(m.shield / Math.max(1, m.maxHp * 0.65), 0, 1), 3);
    }
    ctx.restore();
  }

  _renderProjectiles(ctx, run, isoProject, vfxProfile = null) {
    const showHalo = vfxProfile?.quality !== "low";
    for (const p of run.enemyProjectiles) {
      const pt = isoProject.point(p.x, p.y, -20);
      if (p.projShape) {
        drawBossProjectile(ctx, pt, p, this.ambientTime, vfxProfile);
        continue;
      }
      ctx.save();
      if (showHalo) {
        ctx.globalAlpha = 0.28;
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, p.radius * 1.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1;
      }
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, p.radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.restore();
    }
    for (const mp of run.mercProjectiles || []) {
      const pt = isoProject.point(mp.x, mp.y, -22);
      ctx.save();
      if (showHalo) {
        ctx.globalAlpha = 0.28;
        ctx.fillStyle = mp.color;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, mp.radius * 1.55, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1;
      }
      ctx.fillStyle = mp.color;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, mp.radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#fef9c3";
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, Math.max(2, mp.radius * 0.45), 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  _renderParticles(ctx, run, isoProject) {
    for (const p of run.particles) {
      const pt = isoProject.point(p.x, p.y, -18);
      ctx.save();
      ctx.globalAlpha = Math.max(0, p.life / p.maxLife);
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, p.size, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  _renderFloatingTexts(ctx, run, isoProject) {
    ctx.save();
    ctx.textAlign = "center";
    for (const ft of run.floatingTexts) {
      const pt = isoProject.point(ft.x, ft.y, (ft.floatY ?? 0) - 42);
      ctx.globalAlpha = Math.max(0, ft.life / ft.maxLife);
      ctx.font = ft.isCrit ? "900 17px system-ui, sans-serif" : "bold 13px system-ui, sans-serif";
      ctx.fillStyle = "#020617";
      ctx.fillText(ft.text, pt.x + 1.2, pt.y + 1.2);
      ctx.fillStyle = ft.color;
      ctx.fillText(ft.text, pt.x, pt.y);
    }
    ctx.restore();
  }
}

export { applyLevelUpChoice };
