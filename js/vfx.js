/**
 * Phase 4D：輕量程式化攻擊動作與八神系矢量特效骨架（純 Canvas 2D，0 新增圖片）
 * - 未來 Phase 5 換上紙娃娃與高精貼圖後，角色/武器圖層可直接沿用此動作狀態機與變形矩陣。
 */

export const VFX_QUALITIES = ["high", "standard", "low"];

export const PROJECTILE_SHAPES = [
  "hammer",
  "raven",
  "spear",
  "sword",
  "talisman",
  "ring",
  "whip",
  "arrow",
  "sun_orb",
  "feather",
  "magatama",
  "wisp",
  "trident",
  "alch_drop",
];

export const ALLY_UNIT_TYPES = [
  "scarab",
  "shabti",
  "falcon_guard",
  "jackal_guard",
  "sphinx_guard",
  "croc_god",
  "bronze_golem",
  "trojan_soldier",
  "shiki_fox",
  "shiki_komainu",
  "shiki_oni",
  "shiki_yuki",
  "shiki_tengu",
  "voodoo_doll",
];

const ANIM_PRIORITY = {
  hurt: 1,
  shoot: 2,
  cast: 2,
  slash: 3,
  slam: 3,
  dash: 4,
};

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function safeNum(v, fallback = 0) {
  return Number.isFinite(v) ? v : fallback;
}

export function getVfxProfile(appState, run = null) {
  const rawQ = appState?._effectiveVfxQuality || appState?.persistent?.shared?.vfx?.quality;
  const quality = VFX_QUALITIES.includes(rawQ) ? rawQ : "standard";
  const load = run
    ? (run.playerProjectiles?.length || 0) + (run.effects?.length || 0) + (run.domains?.length || 0) * 2
    : 0;
  const crowded = load > 28;
  const baseAlpha = quality === "high" ? 1.0 : quality === "low" ? 0.62 : 0.88;
  return {
    quality,
    crowded,
    load,
    alphaScale: crowded ? baseAlpha * 0.72 : baseAlpha,
    allowShadow: false,
    sparkCap: quality === "high" ? 56 : quality === "low" ? 12 : 32,
    afterimageCap: quality === "high" ? 16 : quality === "low" ? 4 : 10,
    trailScale: quality === "high" ? 1.0 : quality === "low" ? 0.45 : 0.78,
    showCastRing: quality !== "low",
  };
}

// ── Procedural Actor Animation State Machine ──
export function createActorAnim() {
  return { type: null, timer: 0, duration: 0.24, angle: 0, color: "#fde68a", hitSquash: 0 };
}

export function triggerActorAnim(anim, type, angle = 0, color = "#fde68a", duration = 0.22) {
  if (!anim || !type) return;
  const curPrio = anim.timer > 0 && anim.type ? ANIM_PRIORITY[anim.type] || 0 : 0;
  const nextPrio = ANIM_PRIORITY[type] || 1;
  if (anim.timer > anim.duration * 0.48 && nextPrio < curPrio) return;
  anim.type = type;
  anim.duration = Math.max(0.08, safeNum(duration, 0.22));
  anim.timer = anim.duration;
  anim.angle = safeNum(angle, 0);
  anim.color = color || "#fde68a";
}

export function updateActorAnim(anim, dt) {
  if (!anim) return;
  const safeDt = Math.max(0, safeNum(dt, 0));
  if (anim.timer > 0) {
    anim.timer = Math.max(0, anim.timer - safeDt);
    if (anim.timer === 0) anim.type = null;
  }
  if (anim.hitSquash > 0) {
    anim.hitSquash = Math.max(0, anim.hitSquash - safeDt * 6.5);
  }
}

export function computeActorTransform(anim, facing = 0, walkPhase = 0) {
  const safeFacing = safeNum(facing, 0);
  const safeWalk = safeNum(walkPhase, 0);
  const bobY = Math.sin(safeWalk) * 2.4;
  let offsetX = 0;
  let offsetY = bobY;
  let tiltRad = 0;
  let scaleX = 1;
  let scaleY = 1;
  let castGlow = 0;
  let swingProgress = 0;

  if (anim && anim.timer > 0 && anim.duration > 0) {
    const u = clamp(1 - anim.timer / anim.duration, 0, 1); // 0 -> 1
    const env = Math.sin(u * Math.PI); // smooth 0 -> 1 -> 0
    const dirX = Math.cos(safeNum(anim.angle, safeFacing));
    const dirY = Math.sin(safeNum(anim.angle, safeFacing));
    const sign = dirX >= 0 ? 1 : -1;

    if (anim.type === "slash") {
      swingProgress = u;
      offsetX += dirX * 5.5 * env;
      offsetY += dirY * 2.5 * env;
      tiltRad += (u - 0.35) * 0.26 * sign * (1 - u * 0.4);
      scaleX *= 1 + 0.08 * env;
      scaleY *= 1 - 0.06 * env;
    } else if (anim.type === "shoot") {
      offsetX -= dirX * 4.5 * env;
      offsetY -= dirY * 2.0 * env;
      tiltRad -= 0.08 * sign * env;
      scaleX *= 1 - 0.07 * env;
      scaleY *= 1 + 0.06 * env;
    } else if (anim.type === "cast") {
      offsetY -= 4.5 * env;
      scaleX *= 1 - 0.05 * env;
      scaleY *= 1 + 0.08 * env;
      castGlow = env;
    } else if (anim.type === "slam") {
      offsetY += (u < 0.38 ? -7 * (u / 0.38) : 4.5 * ((u - 0.38) / 0.62));
      scaleX *= u < 0.38 ? 0.94 : 1 + 0.14 * env;
      scaleY *= u < 0.38 ? 1.12 : 1 - 0.12 * env;
      castGlow = env * 0.95;
    } else if (anim.type === "dash") {
      offsetX += dirX * 8 * env;
      offsetY += dirY * 3 * env;
      tiltRad += 0.24 * sign * env;
      scaleX *= 1 + 0.18 * env;
      scaleY *= 1 - 0.14 * env;
      castGlow = env * 0.5;
    }
  }

  const sq = clamp(safeNum(anim?.hitSquash, 0), 0, 1);
  if (sq > 0) {
    scaleX *= 1 + 0.22 * sq;
    scaleY *= 1 - 0.18 * sq;
  }

  return {
    offsetX: safeNum(offsetX, 0),
    offsetY: safeNum(offsetY, 0),
    tiltRad: safeNum(tiltRad, 0),
    scaleX: clamp(safeNum(scaleX, 1), 0.72, 1.38),
    scaleY: clamp(safeNum(scaleY, 1), 0.72, 1.38),
    castGlow: clamp(safeNum(castGlow, 0), 0, 1),
    swingProgress: clamp(safeNum(swingProgress, 0), 0, 1),
  };
}

// ── Afterimages (Dash / Core Ultimates) ──
export function pushAfterimage(run, x, y, facing, color, sprite = null, profile = null) {
  if (!run?.afterimages) return;
  const cap = profile?.afterimageCap ?? 10;
  if (run.afterimages.length >= cap) run.afterimages.shift();
  run.afterimages.push({
    x: safeNum(x),
    y: safeNum(y),
    facing: safeNum(facing),
    color: color || "#38bdf8",
    sprite,
    life: 0.24,
    maxLife: 0.24,
  });
}

export function updateAfterimages(run, dt) {
  if (!run?.afterimages?.length) return;
  for (let i = run.afterimages.length - 1; i >= 0; i--) {
    run.afterimages[i].life -= dt;
    if (run.afterimages[i].life <= 0) run.afterimages.splice(i, 1);
  }
}

export function renderAfterimages(ctx, run, assets, profile, isoProject = null) {
  if (!run?.afterimages?.length) return;
  const aScale = profile?.alphaScale ?? 0.88;
  for (const af of run.afterimages) {
    const ratio = clamp(af.life / Math.max(0.01, af.maxLife), 0, 1);
    const img = af.sprite ? assets?.get?.(af.sprite) : null;
    ctx.save();
    if (isoProject) {
      const p = isoProject.point(af.x, af.y, 0);
      ctx.translate(p.x, p.y);
      ctx.imageSmoothingEnabled = false;
    } else {
      ctx.translate(af.x, af.y);
    }
    ctx.globalAlpha = ratio * 0.42 * aScale;
    const flipX = isoProject ? isoProject.flipFacing(af.facing) : (Math.cos(af.facing) < -0.15 ? -1 : 1);
    if (img) {
      ctx.fillStyle = af.color;
      ctx.globalAlpha = ratio * 0.22 * aScale;
      ctx.beginPath();
      ctx.ellipse(0, isoProject ? -34 : -4, isoProject ? 26 : 24, isoProject ? 42 : 30, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = ratio * 0.42 * aScale;
      ctx.scale(flipX, 1);
      if (isoProject) ctx.drawImage(img, -47, -80, 94, 94);
      else ctx.drawImage(img, -34, -44, 68, 68);
    } else {
      ctx.fillStyle = af.color;
      ctx.beginPath();
      ctx.arc(0, isoProject ? -32 : -10, 16 * ratio + 6, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }
}

// ── Directional Slash Arcs & Weapon Trails ──
export function pushSlashArc(run, x, y, angle, radius, color, secondaryColor, pantheon, profile = null, extra = null) {
  if (!run?.slashArcs) return;
  const cap = profile?.quality === "low" ? 6 : 18;
  if (run.slashArcs.length >= cap) run.slashArcs.shift();
  const maxLife = extra?.duration ? Math.max(0.12, safeNum(extra.duration, 0.22)) : 0.22;
  run.slashArcs.push({
    x: safeNum(x),
    y: safeNum(y),
    angle: safeNum(angle),
    radius: Math.max(24, safeNum(radius, 58)),
    color: color || "#38bdf8",
    secondaryColor: secondaryColor || "#ffffff",
    pantheon: pantheon || "norse",
    trailStyle: extra?.trailStyle || "cleave",
    cleaveArcDeg: extra?.cleaveArcDeg ? clamp(safeNum(extra.cleaveArcDeg, 110), 20, 300) : null,
    life: maxLife,
    maxLife,
  });
}

export function updateSlashArcs(run, dt) {
  if (!run?.slashArcs?.length) return;
  for (let i = run.slashArcs.length - 1; i >= 0; i--) {
    run.slashArcs[i].life -= dt;
    if (run.slashArcs[i].life <= 0) run.slashArcs.splice(i, 1);
  }
}

export function renderSlashArcs(ctx, run, profile, isoProject = null) {
  if (!run?.slashArcs?.length) return;
  const aScale = profile?.alphaScale ?? 0.88;
  for (const arc of run.slashArcs) {
    const t = clamp(1 - arc.life / Math.max(0.01, arc.maxLife), 0, 1);
    const baseAngle = isoProject ? isoProject.angle(arc.angle) : arc.angle;
    const style = arc.trailStyle || "cleave";

    ctx.save();
    if (isoProject) {
      const p = isoProject.point(arc.x, arc.y, -24);
      ctx.translate(p.x, p.y);
      ctx.scale(1, 0.72);
    } else {
      ctx.translate(arc.x, arc.y);
    }
    ctx.lineCap = "round";
    ctx.globalAlpha = (1 - t) * 0.88 * aScale;

    if (style === "thrust") {
      // 槍戟長距突刺光矛軌跡
      const len = arc.radius * (0.45 + 0.65 * Math.sin(Math.min(1, t * 1.45) * Math.PI * 0.5));
      const cos = Math.cos(baseAngle);
      const sin = Math.sin(baseAngle);
      const nx = -sin;
      const ny = cos;
      const halfW = Math.max(2, (1 - t) * 10);
      ctx.strokeStyle = arc.color;
      ctx.lineWidth = Math.max(3, 12 * (1 - t * 0.65));
      ctx.beginPath();
      ctx.moveTo(cos * 10, sin * 10);
      ctx.lineTo(cos * len, sin * len);
      ctx.stroke();
      ctx.fillStyle = arc.secondaryColor || "#ffffff";
      ctx.beginPath();
      ctx.moveTo(cos * (len + 18), sin * (len + 18));
      ctx.lineTo(cos * (len - 22) + nx * halfW, sin * (len - 22) + ny * halfW);
      ctx.lineTo(cos * (len - 22) - nx * halfW, sin * (len - 22) - ny * halfW);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
      continue;
    }

    if (style === "slam") {
      // 重鎚震地雙層衝擊圈 + 裂弧
      const impactDist = arc.radius * 0.52;
      const ix = Math.cos(baseAngle) * impactDist;
      const iy = Math.sin(baseAngle) * impactDist;
      const blastR = arc.radius * 0.62 * (0.35 + 0.72 * t);
      ctx.strokeStyle = arc.color;
      ctx.lineWidth = Math.max(2.5, 11 * (1 - t * 0.65));
      ctx.beginPath();
      ctx.arc(ix, iy, blastR, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = arc.secondaryColor || "#fde68a";
      ctx.lineWidth = Math.max(1.5, 4 * (1 - t * 0.5));
      ctx.beginPath();
      ctx.arc(ix, iy, blastR * 0.68, baseAngle - 1.4, baseAngle + 1.4);
      ctx.stroke();
      ctx.restore();
      continue;
    }

    if (style === "iai") {
      // 日本殘心居合：240° 水墨緋紅三重拔刀斬
      const iaiSweep = (240 * Math.PI) / 180;
      const iStart = baseAngle - iaiSweep * 0.5;
      const iEnd = iStart + iaiSweep * Math.min(1, 0.4 + t * 0.9);
      const ir = arc.radius * (0.9 + 0.18 * t);
      ctx.strokeStyle = "#0f172a";
      ctx.lineWidth = Math.max(6, 20 * (1 - t * 0.65));
      ctx.beginPath();
      ctx.arc(0, 0, ir, iStart, iEnd);
      ctx.stroke();
      ctx.strokeStyle = "#f43f5e";
      ctx.lineWidth = Math.max(3, 9 * (1 - t * 0.5));
      ctx.beginPath();
      ctx.arc(0, 0, ir * 0.95, iStart + 0.08, iEnd - 0.04);
      ctx.stroke();
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = Math.max(1.5, 4 * (1 - t * 0.45));
      ctx.beginPath();
      ctx.arc(0, 0, ir * 0.9, iStart + 0.18, iEnd - 0.08);
      ctx.stroke();
      ctx.restore();
      continue;
    }

    const sweep = arc.cleaveArcDeg ? (arc.cleaveArcDeg * Math.PI) / 180 : 1.65;
    const start = baseAngle - sweep * 0.55 + t * 0.22;
    const end = start + sweep * (0.62 + 0.38 * Math.sin(t * Math.PI));
    const r = arc.radius * (0.86 + 0.2 * t);

    if (arc.pantheon === "japanese") {
      // 水墨飛白雙刀弧
      ctx.strokeStyle = "#0f172a";
      ctx.lineWidth = Math.max(4, 14 * (1 - t * 0.6));
      ctx.beginPath();
      ctx.arc(0, 0, r, start, end);
      ctx.stroke();
      ctx.strokeStyle = "#fb7185";
      ctx.lineWidth = Math.max(1.5, 4.5 * (1 - t * 0.5));
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.94, start + 0.1, end - 0.05);
      ctx.stroke();
    } else if (arc.pantheon === "norse") {
      // 折線電弧揮斬
      ctx.strokeStyle = arc.color;
      ctx.lineWidth = Math.max(3, 9 * (1 - t * 0.5));
      ctx.beginPath();
      const segs = 7;
      for (let k = 0; k <= segs; k++) {
        const a = start + ((end - start) * k) / segs;
        const jit = k === 0 || k === segs ? 0 : (k % 2 === 0 ? 5 : -5) * (1 - t);
        const px = Math.cos(a) * (r + jit);
        const py = Math.sin(a) * (r + jit);
        if (k === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
      ctx.strokeStyle = "#e0f2fe";
      ctx.lineWidth = Math.max(1.2, 2.5 * (1 - t * 0.4));
      ctx.stroke();
    } else if (arc.pantheon === "angelic") {
      // 白金雙層光羽弧
      ctx.strokeStyle = "#fef08a";
      ctx.lineWidth = Math.max(2.5, 10 * (1 - t * 0.55));
      ctx.beginPath();
      ctx.arc(0, 0, r, start, end);
      ctx.stroke();
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = Math.max(1.2, 3.5 * (1 - t * 0.5));
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.84, start + 0.15, end - 0.1);
      ctx.stroke();
    } else {
      // 通用／東方／希臘／埃及／印度／星鑰銳弧
      ctx.strokeStyle = arc.color;
      ctx.lineWidth = Math.max(3, 10 * (1 - t * 0.55));
      ctx.beginPath();
      ctx.arc(0, 0, r, start, end);
      ctx.stroke();
      ctx.strokeStyle = arc.secondaryColor || "#ffffff";
      ctx.lineWidth = Math.max(1.5, 3.2 * (1 - t * 0.5));
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.96, start + 0.12, end - 0.08);
      ctx.stroke();
    }
    ctx.restore();
  }
}

// ── Directional Hit Sparks & Crit Slash Marks ──
export function pushHitSpark(run, x, y, angle, color, isCrit = false, pantheon = null, profile = null) {
  if (!run?.hitSparks) return;
  const cap = profile?.sparkCap ?? 32;
  if (run.hitSparks.length >= cap) {
    if (!isCrit) return;
    run.hitSparks.shift();
  }
  run.hitSparks.push({
    x: safeNum(x),
    y: safeNum(y),
    angle: safeNum(angle),
    color: isCrit ? "#fde047" : color || "#f8fafc",
    isCrit: Boolean(isCrit),
    pantheon,
    life: isCrit ? 0.22 : 0.14,
    maxLife: isCrit ? 0.22 : 0.14,
  });
}

export function updateHitSparks(run, dt) {
  if (!run?.hitSparks?.length) return;
  for (let i = run.hitSparks.length - 1; i >= 0; i--) {
    run.hitSparks[i].life -= dt;
    if (run.hitSparks[i].life <= 0) run.hitSparks.splice(i, 1);
  }
}

export function renderHitSparks(ctx, run, profile, isoProject = null) {
  if (!run?.hitSparks?.length) return;
  const aScale = profile?.alphaScale ?? 0.88;
  for (const sp of run.hitSparks) {
    const t = clamp(1 - sp.life / Math.max(0.01, sp.maxLife), 0, 1);
    const alpha = (1 - t) * aScale;
    ctx.save();
    if (isoProject) {
      const p = isoProject.point(sp.x, sp.y, -22);
      ctx.translate(p.x, p.y);
      ctx.rotate(isoProject.angle(sp.angle));
    } else {
      ctx.translate(sp.x, sp.y);
      ctx.rotate(sp.angle);
    }
    ctx.globalAlpha = alpha;
    ctx.lineCap = "round";

    if (sp.isCrit) {
      // 暴擊俐落斜向交叉斬痕
      const len = 12 + t * 18;
      ctx.strokeStyle = sp.pantheon === "japanese" ? "#0f172a" : sp.color;
      ctx.lineWidth = Math.max(1.5, 4.2 * (1 - t * 0.55));
      ctx.beginPath();
      ctx.moveTo(-len, -len * 0.42);
      ctx.lineTo(len, len * 0.42);
      ctx.moveTo(-len * 0.6, len * 0.58);
      ctx.lineTo(len * 0.6, -len * 0.58);
      ctx.stroke();
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 1.4;
      ctx.stroke();
    } else {
      // 方向性雙芒火花
      const d = 5 + t * 12;
      ctx.strokeStyle = sp.color;
      ctx.lineWidth = Math.max(1.2, 2.4 * (1 - t * 0.5));
      ctx.beginPath();
      ctx.moveTo(-d * 0.5, 0);
      ctx.lineTo(d, 0);
      ctx.moveTo(0, -d * 0.45);
      ctx.lineTo(d * 0.55, d * 0.45);
      ctx.stroke();
    }
    ctx.restore();
  }
}

// ── 33 Projectile Shapes Mapping ──
const SKILL_SHAPE_MAP = {
  norse_a1: "hammer",
  norse_a4: "hammer",
  norse_c7: "raven",
  norse_c9: "spear",
  norse_c10: "spear",
  eastern_a1: "sword",
  eastern_a2: "sword",
  eastern_a9: "sword",
  eastern_a10: "sword",
  eastern_b1: "talisman",
  eastern_b2: "talisman",
  eastern_b4: "talisman",
  eastern_b6: "talisman",
  eastern_c1: "ring",
  eastern_c5: "whip",
  greek_a1: "arrow",
  greek_a2: "arrow",
  greek_a3: "arrow",
  greek_a9: "arrow",
  greek_a10: "arrow",
  greek_b7: "spear",
  egyptian_b3: "sun_orb",
  egyptian_c1: "feather",
  angelic_b2: "feather",
  japanese_b3: "magatama",
  japanese_c7: "wisp",
  indian_a4: "feather",
  indian_b1: "ring",
  indian_b6: "trident",
  indian_b9: "ring",
  goetia_c1: "alch_drop",
  goetia_c2: "alch_drop",
  goetia_c8: "alch_drop",
};

export function inferProjectileShape(skillId, proj = null) {
  if (skillId && SKILL_SHAPE_MAP[skillId]) return SKILL_SHAPE_MAP[skillId];
  if (proj?.label === "渡鴉") return "raven";
  if (proj?.rollGrow) return "sun_orb";
  if (proj?.alchemyElement) return "alch_drop";
  if (proj?.wuxingElement) return "talisman";
  if (proj?.boomerang) return "hammer";
  return "bolt_orb";
}

export function drawStylizedProjectile(ctx, pr, assets, ambientTime = 0, profile = null, isoProject = null) {
  const r = Math.max(4, safeNum(pr.radius, 10));
  const pt = isoProject ? isoProject.point(pr.x, pr.y, -22) : { x: pr.x, y: pr.y };
  const ang = isoProject
    ? isoProject.velAngle(safeNum(pr.vx, 1), safeNum(pr.vy, 0))
    : Math.atan2(safeNum(pr.vy, 0), safeNum(pr.vx, 1));
  const shape = pr.shape || inferProjectileShape(pr.skillId, pr);
  const col = pr.color || "#38bdf8";
  const sec = pr.stargateBuffed ? "#fde047" : pr.secondaryColor || "#ffffff";
  const aScale = profile?.alphaScale ?? 0.88;
  const trailLen = r * 2.2 * (profile?.trailScale ?? 0.78);

  // Subtle directional tail (kept crisp & behind projectile)
  if (trailLen > 4) {
    ctx.save();
    ctx.globalAlpha = (pr.stargateBuffed ? 0.56 : 0.34) * aScale;
    ctx.strokeStyle = col;
    ctx.lineCap = "round";
    ctx.lineWidth = Math.max(2, r * (shape === "arrow" || shape === "spear" ? 0.48 : 0.72));
    ctx.beginPath();
    ctx.moveTo(pt.x, pt.y);
    ctx.lineTo(pt.x - Math.cos(ang) * trailLen, pt.y - Math.sin(ang) * trailLen);
    ctx.stroke();
    ctx.restore();
  }

  ctx.save();
  ctx.translate(pt.x, pt.y);
  ctx.globalAlpha = Math.min(1, aScale + 0.12);
  if (profile?.quality !== "low") {
    ctx.save();
    ctx.globalAlpha *= 0.24;
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.arc(0, 0, Math.max(4, r * 1.45), 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  const sprite = pr.sprite ? assets?.get?.(pr.sprite) : null;
  if (sprite) {
    ctx.imageSmoothingEnabled = false;
    ctx.rotate(ang + (pr.boomerang ? ambientTime * 14 : Math.PI * 0.25));
    const sz = r * 2.7;
    ctx.drawImage(sprite, -sz / 2, -sz / 2, sz, sz);
    if (pr.stargateBuffed) {
      ctx.strokeStyle = "#fde047";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(0, 0, r * 1.15, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
    return;
  }

  ctx.rotate(ang);
  ctx.fillStyle = col;
  ctx.strokeStyle = sec;
  ctx.lineWidth = pr.stargateBuffed ? 2.6 : 1.5;

  switch (shape) {
    case "hammer": {
      ctx.rotate(ambientTime * 13);
      ctx.fillStyle = "#475569";
      ctx.fillRect(-r * 0.22, -r * 0.9, r * 0.44, r * 1.5);
      ctx.fillStyle = col;
      ctx.fillRect(-r * 0.9, -r * 0.85, r * 1.8, r * 0.88);
      ctx.strokeRect(-r * 0.9, -r * 0.85, r * 1.8, r * 0.88);
      break;
    }
    case "raven": {
      ctx.beginPath();
      ctx.moveTo(r * 1.2, 0);
      ctx.lineTo(-r * 0.6, -r * 0.95);
      ctx.lineTo(-r * 0.25, 0);
      ctx.lineTo(-r * 0.6, r * 0.95);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      break;
    }
    case "spear": {
      ctx.strokeStyle = col;
      ctx.lineWidth = Math.max(2, r * 0.3);
      ctx.beginPath();
      ctx.moveTo(-r * 1.8, 0);
      ctx.lineTo(r * 0.6, 0);
      ctx.stroke();
      ctx.fillStyle = sec;
      ctx.beginPath();
      ctx.moveTo(r * 1.5, 0);
      ctx.lineTo(r * 0.25, -r * 0.55);
      ctx.lineTo(r * 0.45, 0);
      ctx.lineTo(r * 0.25, r * 0.55);
      ctx.closePath();
      ctx.fill();
      break;
    }
    case "sword": {
      ctx.beginPath();
      ctx.moveTo(r * 1.65, 0);
      ctx.lineTo(r * 0.2, -r * 0.42);
      ctx.lineTo(-r * 1.0, -r * 0.22);
      ctx.lineTo(-r * 1.2, 0);
      ctx.lineTo(-r * 1.0, r * 0.22);
      ctx.lineTo(r * 0.2, r * 0.42);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      // Guard
      ctx.fillStyle = sec;
      ctx.fillRect(-r * 0.72, -r * 0.62, r * 0.24, r * 1.24);
      break;
    }
    case "talisman": {
      ctx.fillRect(-r * 1.05, -r * 0.55, r * 2.1, r * 1.1);
      ctx.strokeRect(-r * 1.05, -r * 0.55, r * 2.1, r * 1.1);
      ctx.strokeStyle = "#dc2626";
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(-r * 0.55, 0);
      ctx.lineTo(r * 0.55, 0);
      ctx.moveTo(0, -r * 0.28);
      ctx.lineTo(0, r * 0.28);
      ctx.stroke();
      break;
    }
    case "ring": {
      ctx.rotate(ambientTime * 11);
      ctx.strokeStyle = col;
      ctx.lineWidth = Math.max(2.5, r * 0.42);
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.88, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = sec;
      ctx.lineWidth = 1.4;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.arc(0, 0, r * 1.12, 0, Math.PI * 2);
      ctx.stroke();
      break;
    }
    case "whip": {
      ctx.strokeStyle = col;
      ctx.lineWidth = Math.max(2.5, r * 0.42);
      ctx.beginPath();
      ctx.moveTo(-r * 1.4, Math.sin(ambientTime * 16) * 4);
      ctx.quadraticCurveTo(0, -r * 0.75, r * 1.45, 0);
      ctx.stroke();
      ctx.strokeStyle = sec;
      ctx.lineWidth = 1.4;
      ctx.stroke();
      break;
    }
    case "arrow": {
      ctx.strokeStyle = sec;
      ctx.lineWidth = Math.max(1.8, r * 0.24);
      ctx.beginPath();
      ctx.moveTo(-r * 1.45, 0);
      ctx.lineTo(r * 0.9, 0);
      ctx.stroke();
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.moveTo(r * 1.45, 0);
      ctx.lineTo(r * 0.45, -r * 0.52);
      ctx.lineTo(r * 0.65, 0);
      ctx.lineTo(r * 0.45, r * 0.52);
      ctx.closePath();
      ctx.fill();
      // Fletching
      ctx.beginPath();
      ctx.moveTo(-r * 1.1, 0);
      ctx.lineTo(-r * 1.55, -r * 0.42);
      ctx.moveTo(-r * 1.1, 0);
      ctx.lineTo(-r * 1.55, r * 0.42);
      ctx.stroke();
      break;
    }
    case "chakram": {
      ctx.rotate(ambientTime * 15);
      ctx.strokeStyle = col;
      ctx.lineWidth = Math.max(2.4, r * 0.36);
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.78, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = sec;
      for (let t = 0; t < 8; t++) {
        const a = (t * Math.PI) / 4;
        ctx.beginPath();
        ctx.moveTo(Math.cos(a - 0.16) * r * 0.78, Math.sin(a - 0.16) * r * 0.78);
        ctx.lineTo(Math.cos(a + 0.05) * r * 1.25, Math.sin(a + 0.05) * r * 1.25);
        ctx.lineTo(Math.cos(a + 0.22) * r * 0.78, Math.sin(a + 0.22) * r * 0.78);
        ctx.closePath();
        ctx.fill();
      }
      break;
    }
    case "sun_orb": {
      ctx.rotate(ambientTime * 3.2);
      const rays = 8;
      ctx.strokeStyle = sec;
      ctx.lineWidth = 1.8;
      for (let k = 0; k < rays; k++) {
        const a = (Math.PI * 2 * k) / rays;
        ctx.beginPath();
        ctx.moveTo(Math.cos(a) * r * 0.78, Math.sin(a) * r * 0.78);
        ctx.lineTo(Math.cos(a) * r * 1.18, Math.sin(a) * r * 1.18);
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.85, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      break;
    }
    case "feather": {
      ctx.beginPath();
      ctx.moveTo(r * 1.35, 0);
      ctx.quadraticCurveTo(0, -r * 0.68, -r * 1.25, 0);
      ctx.quadraticCurveTo(0, r * 0.68, r * 1.35, 0);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      break;
    }
    case "magatama": {
      ctx.rotate(ambientTime * 10);
      ctx.beginPath();
      ctx.arc(0, -r * 0.25, r * 0.58, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(r * 0.48, -r * 0.15);
      ctx.quadraticCurveTo(r * 0.7, r * 0.85, -r * 0.35, r * 0.88);
      ctx.quadraticCurveTo(r * 0.1, r * 0.3, -r * 0.25, r * 0.1);
      ctx.fill();
      break;
    }
    case "wisp": {
      ctx.beginPath();
      ctx.moveTo(r * 1.2, 0);
      ctx.quadraticCurveTo(0, -r * 0.82, -r * 0.75, -r * 0.42);
      ctx.lineTo(-r * 1.4, 0);
      ctx.lineTo(-r * 0.75, r * 0.42);
      ctx.quadraticCurveTo(0, r * 0.82, r * 1.2, 0);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      break;
    }
    case "trident": {
      ctx.strokeStyle = col;
      ctx.lineWidth = Math.max(2, r * 0.26);
      ctx.beginPath();
      ctx.moveTo(-r * 1.45, 0);
      ctx.lineTo(r * 1.25, 0);
      ctx.moveTo(r * 0.25, -r * 0.65);
      ctx.lineTo(r * 1.15, -r * 0.65);
      ctx.moveTo(r * 0.25, r * 0.65);
      ctx.lineTo(r * 1.15, r * 0.65);
      ctx.moveTo(r * 0.25, -r * 0.65);
      ctx.lineTo(r * 0.25, r * 0.65);
      ctx.stroke();
      break;
    }
    case "alch_drop": {
      ctx.beginPath();
      ctx.moveTo(r * 1.15, 0);
      ctx.quadraticCurveTo(0, -r * 0.9, -r * 0.95, 0);
      ctx.quadraticCurveTo(0, r * 0.9, r * 1.15, 0);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      break;
    }
    default: {
      // Sharp diamond bolt fallback instead of plain dot
      ctx.beginPath();
      ctx.moveTo(r * 1.25, 0);
      ctx.lineTo(0, -r * 0.68);
      ctx.lineTo(-r * 0.95, 0);
      ctx.lineTo(0, r * 0.68);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      break;
    }
  }
  ctx.restore();
}

// ── 14 Stylized Ally / Minion Silhouettes ──
export function drawStylizedAlly(ctx, al, ambientTime = 0, profile = null, isoProject = null) {
  const r = Math.max(8, safeNum(al.radius, 14));
  const lx = safeNum(al.lungeX, 0);
  const ly = safeNum(al.lungeY, 0);
  const bob = al.attackType === "voodoo" ? 0 : Math.sin(ambientTime * 7 + (al.x || 0) * 0.04) * 2.1;
  const col = al.hitFlash > 0 ? "#ffffff" : al.color || "#eab308";
  const sec = al.secondaryColor || "#fef08a";
  const aScale = profile?.alphaScale ?? 0.88;

  ctx.save();
  if (isoProject) {
    const p = isoProject.point(al.x + lx, al.y + ly, 0);
    ctx.translate(p.x, p.y);
  } else {
    ctx.translate(al.x + lx, al.y + ly);
  }
  ctx.globalAlpha = Math.min(1, aScale + 0.14);

  // Ground shadow
  ctx.fillStyle = "rgba(0,0,0,0.36)";
  ctx.beginPath();
  ctx.ellipse(0, isoProject ? 2 : r * 0.72, r * 0.95, r * 0.42, 0, 0, Math.PI * 2);
  ctx.fill();

  ctx.translate(0, bob + (isoProject ? -r * 0.95 : 0));
  if (al.ascendedScale > 1) {
    ctx.scale(al.ascendedScale, al.ascendedScale);
    ctx.save();
    ctx.strokeStyle = "#fde047";
    ctx.lineWidth = 2.4;
    ctx.globalAlpha = 0.72 * aScale;
    ctx.beginPath();
    ctx.arc(0, 0, r * 1.18, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }
  if (isoProject && Number.isFinite(al.vx) && Number.isFinite(al.vy)) {
    ctx.scale(isoProject.flipVel(al.vx, al.vy), 1);
  }
  ctx.fillStyle = col;
  ctx.strokeStyle = sec;
  ctx.lineWidth = 1.8;

  switch (al.unitType) {
    case "scarab": {
      ctx.beginPath();
      ctx.ellipse(0, 0, r * 0.86, r * 0.62, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, -r * 0.62);
      ctx.lineTo(0, r * 0.62);
      ctx.stroke();
      break;
    }
    case "shabti": {
      ctx.beginPath();
      ctx.moveTo(0, -r * 1.1);
      ctx.lineTo(r * 0.78, -r * 0.1);
      ctx.lineTo(r * 0.56, r * 0.88);
      ctx.lineTo(-r * 0.56, r * 0.88);
      ctx.lineTo(-r * 0.78, -r * 0.1);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      break;
    }
    case "falcon_guard": {
      ctx.beginPath();
      ctx.moveTo(0, -r * 1.05);
      ctx.lineTo(r * 0.98, -r * 0.35);
      ctx.lineTo(r * 0.48, r * 0.78);
      ctx.lineTo(-r * 0.48, r * 0.78);
      ctx.lineTo(-r * 0.98, -r * 0.35);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(r * 0.8, r * 0.7);
      ctx.lineTo(r * 0.8, -r * 1.2);
      ctx.stroke();
      break;
    }
    case "jackal_guard": {
      ctx.beginPath();
      ctx.moveTo(-r * 0.62, -r * 1.2);
      ctx.lineTo(-r * 0.18, -r * 0.45);
      ctx.lineTo(r * 0.18, -r * 0.45);
      ctx.lineTo(r * 0.62, -r * 1.2);
      ctx.lineTo(r * 0.72, r * 0.8);
      ctx.lineTo(-r * 0.72, r * 0.8);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      break;
    }
    case "sphinx_guard": {
      ctx.beginPath();
      ctx.moveTo(-r * 0.95, r * 0.7);
      ctx.lineTo(-r * 0.75, -r * 0.65);
      ctx.lineTo(0, -r * 1.05);
      ctx.lineTo(r * 0.75, -r * 0.65);
      ctx.lineTo(r * 0.95, r * 0.7);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      break;
    }
    case "croc_god": {
      ctx.beginPath();
      ctx.ellipse(0, 0, r * 1.15, r * 0.56, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(-r * 0.6, -r * 0.45);
      ctx.lineTo(-r * 0.2, -r * 0.78);
      ctx.lineTo(r * 0.25, -r * 0.42);
      ctx.stroke();
      break;
    }
    case "bronze_golem":
    case "trojan_soldier": {
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.92, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.strokeStyle = "#fde68a";
      ctx.beginPath();
      ctx.moveTo(0, -r * 0.6);
      ctx.lineTo(0, r * 0.6);
      ctx.moveTo(-r * 0.6, 0);
      ctx.lineTo(r * 0.6, 0);
      ctx.stroke();
      break;
    }
    case "shiki_fox": {
      ctx.beginPath();
      ctx.moveTo(-r * 0.72, -r * 1.08);
      ctx.lineTo(-r * 0.12, -r * 0.4);
      ctx.lineTo(r * 0.12, -r * 0.4);
      ctx.lineTo(r * 0.72, -r * 1.08);
      ctx.lineTo(r * 0.65, r * 0.25);
      ctx.lineTo(0, r * 0.88);
      ctx.lineTo(-r * 0.65, r * 0.25);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      break;
    }
    case "shiki_komainu": {
      ctx.fillRect(-r * 0.78, -r * 0.68, r * 1.56, r * 1.38);
      ctx.strokeRect(-r * 0.78, -r * 0.68, r * 1.56, r * 1.38);
      ctx.beginPath();
      ctx.arc(0, -r * 0.1, r * 0.4, 0, Math.PI * 2);
      ctx.stroke();
      break;
    }
    case "shiki_oni": {
      ctx.beginPath();
      ctx.moveTo(-r * 0.65, -r * 1.25);
      ctx.lineTo(-r * 0.3, -r * 0.52);
      ctx.lineTo(r * 0.3, -r * 0.52);
      ctx.lineTo(r * 0.65, -r * 1.25);
      ctx.lineTo(r * 0.88, 0);
      ctx.lineTo(r * 0.5, r * 0.88);
      ctx.lineTo(-r * 0.5, r * 0.88);
      ctx.lineTo(-r * 0.88, 0);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      break;
    }
    case "shiki_yuki": {
      ctx.beginPath();
      for (let k = 0; k < 6; k++) {
        const a = (Math.PI * 2 * k) / 6 + ambientTime * 1.2;
        const px = Math.cos(a) * r * 0.92;
        const py = Math.sin(a) * r * 0.92;
        if (k === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      break;
    }
    case "shiki_tengu": {
      ctx.beginPath();
      ctx.moveTo(0, -r * 0.88);
      ctx.lineTo(r * 1.25, -r * 0.18);
      ctx.lineTo(r * 0.55, r * 0.72);
      ctx.lineTo(0, r * 0.35);
      ctx.lineTo(-r * 0.55, r * 0.72);
      ctx.lineTo(-r * 1.25, -r * 0.18);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      break;
    }
    case "voodoo_doll": {
      // 丑時草人＋咒釘十字
      ctx.strokeStyle = "#fde68a";
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(0, -r * 0.9);
      ctx.lineTo(0, r * 0.85);
      ctx.moveTo(-r * 0.82, -r * 0.15);
      ctx.lineTo(r * 0.82, -r * 0.15);
      ctx.stroke();
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(0, -r * 0.55, r * 0.38, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "#f43f5e";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(-r * 0.45, -r * 0.5);
      ctx.lineTo(r * 0.45, r * 0.2);
      ctx.stroke();
      break;
    }
    default: {
      ctx.beginPath();
      ctx.moveTo(0, -r);
      ctx.lineTo(r * 0.85, 0);
      ctx.lineTo(0, r);
      ctx.lineTo(-r * 0.85, 0);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      break;
    }
  }

  // HP bar above ally
  const hpPct = clamp((al.hp || 0) / Math.max(1, al.maxHp || 1), 0, 1);
  ctx.fillStyle = "rgba(15, 23, 42, 0.72)";
  ctx.fillRect(-r, -r - 9, r * 2, 3.5);
  ctx.fillStyle = "#4ade80";
  ctx.fillRect(-r, -r - 9, r * 2 * hpPct, 3.5);
  ctx.restore();
}

// ── 8 Pantheon Geometric Signatures ──
export function drawPantheonBurst(ctx, ef, t, profile) {
  const curR = ef.breathingRing
    ? ef.radius * (0.35 + 0.65 * Math.sin(t * Math.PI))
    : ef.radius * (0.28 + 0.72 * t);
  const aScale = profile?.alphaScale ?? 0.88;
  ctx.globalAlpha = (1 - t) * (ef.isEcho ? 0.52 : 0.78) * aScale;
  ctx.strokeStyle = ef.color;
  ctx.lineWidth = ef.isEcho ? 3.5 : 6.5;
  ctx.beginPath();
  ctx.arc(ef.x, ef.y, curR, 0, Math.PI * 2);
  ctx.stroke();

  if (ef.breathingRing) {
    ctx.strokeStyle = ef.secondaryColor || "#fef08a";
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.arc(ef.x, ef.y, curR * 0.68, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(ef.x, ef.y, curR * 1.12, 0, Math.PI * 2);
    ctx.stroke();
  }
  if (ef.crossVisual) {
    ctx.save();
    ctx.lineCap = "round";
    ctx.strokeStyle = "#0f172a";
    ctx.lineWidth = Math.max(8, 22 * (1 - t * 0.55));
    for (const ang of [Math.PI * 0.25, -Math.PI * 0.25]) {
      ctx.beginPath();
      ctx.moveTo(ef.x - Math.cos(ang) * curR * 1.05, ef.y - Math.sin(ang) * curR * 1.05);
      ctx.lineTo(ef.x + Math.cos(ang) * curR * 1.05, ef.y + Math.sin(ang) * curR * 1.05);
      ctx.stroke();
    }
    ctx.strokeStyle = ef.secondaryColor || "#38bdf8";
    ctx.lineWidth = Math.max(3, 8 * (1 - t * 0.45));
    for (const ang of [Math.PI * 0.25, -Math.PI * 0.25]) {
      ctx.beginPath();
      ctx.moveTo(ef.x - Math.cos(ang) * curR * 1.05, ef.y - Math.sin(ang) * curR * 1.05);
      ctx.lineTo(ef.x + Math.cos(ang) * curR * 1.05, ef.y + Math.sin(ang) * curR * 1.05);
      ctx.stroke();
    }
    ctx.restore();
  }
  if (ef.riftSlashVisual) {
    ctx.save();
    ctx.lineCap = "round";
    ctx.strokeStyle = "#1e1b4b";
    ctx.lineWidth = Math.max(6, 16 * (1 - t * 0.5));
    ctx.beginPath();
    for (let k = -3; k <= 3; k++) {
      const rx = ef.x + k * curR * 0.30;
      const ry = ef.y + (k % 2 === 0 ? -1 : 1) * curR * 0.14 * (1 - t * 0.3);
      if (k === -3) ctx.moveTo(rx, ry);
      else ctx.lineTo(rx, ry);
    }
    ctx.stroke();
    ctx.strokeStyle = "#c084fc";
    ctx.lineWidth = Math.max(2, 5 * (1 - t * 0.4));
    ctx.stroke();
    ctx.restore();
  }
  if (ef.multiArmsVisual > 0) {
    const arms = Math.min(16, ef.multiArmsVisual);
    ctx.save();
    for (let k = 0; k < arms; k++) {
      const a = (Math.PI * 2 * k) / arms + t * 0.85;
      const x1 = ef.x + Math.cos(a) * curR * 0.26;
      const y1 = ef.y + Math.sin(a) * curR * 0.26;
      const x2 = ef.x + Math.cos(a) * curR * 0.92;
      const y2 = ef.y + Math.sin(a) * curR * 0.92;
      ctx.strokeStyle = "#f59e0b";
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
      ctx.fillStyle = ["#fde047", "#38bdf8", "#fb7185", "#2dd4bf"][k % 4];
      ctx.beginPath();
      ctx.arc(x2, y2, Math.max(4, 8 * (1 - t * 0.4)), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  const p = ef.pantheon || null;
  if (!p) return;
  ctx.strokeStyle = ef.secondaryColor || ef.color;
  ctx.lineWidth = 2;

  if (p === "norse") {
    // 六角冰晶紋
    ctx.beginPath();
    for (let k = 0; k < 6; k++) {
      const a = (Math.PI * 2 * k) / 6 + t * 0.4;
      ctx.moveTo(ef.x + Math.cos(a) * curR * 0.42, ef.y + Math.sin(a) * curR * 0.42);
      ctx.lineTo(ef.x + Math.cos(a) * curR * 0.96, ef.y + Math.sin(a) * curR * 0.96);
    }
    ctx.stroke();
  } else if (p === "eastern") {
    // 八卦細框
    ctx.beginPath();
    for (let k = 0; k <= 8; k++) {
      const a = (Math.PI * 2 * k) / 8 + t * 0.7;
      const px = ef.x + Math.cos(a) * curR * 0.76;
      const py = ef.y + Math.sin(a) * curR * 0.76;
      if (k === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();
  } else if (p === "greek") {
    // 八芒星芒
    ctx.beginPath();
    for (let k = 0; k <= 16; k++) {
      const a = (Math.PI * 2 * k) / 16 + t * 0.6;
      const rr = k % 2 === 0 ? curR * 0.95 : curR * 0.52;
      const px = ef.x + Math.cos(a) * rr;
      const py = ef.y + Math.sin(a) * rr;
      if (k === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();
  } else if (p === "egyptian") {
    // 十字日輪金紋
    ctx.beginPath();
    ctx.moveTo(ef.x - curR * 0.78, ef.y);
    ctx.lineTo(ef.x + curR * 0.78, ef.y);
    ctx.moveTo(ef.x, ef.y - curR * 0.78);
    ctx.lineTo(ef.x, ef.y + curR * 0.78);
    ctx.stroke();
  } else if (p === "angelic") {
    // 白金雙翼弧
    ctx.beginPath();
    ctx.arc(ef.x, ef.y, curR * 0.72, -0.9, 0.9);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(ef.x, ef.y, curR * 0.72, Math.PI - 0.9, Math.PI + 0.9);
    ctx.stroke();
  } else if (p === "japanese") {
    // 緋櫻微瓣
    const petals = ef.petals > 0 ? ef.petals : 6;
    ctx.fillStyle = ef.secondaryColor || "#fecdd3";
    for (let i = 0; i < petals; i++) {
      const a = (Math.PI * 2 * i) / petals + t * 1.2;
      ctx.beginPath();
      ctx.ellipse(ef.x + Math.cos(a) * curR * 0.8, ef.y + Math.sin(a) * curR * 0.8, 12, 5.5, a, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (p === "indian") {
    // 八瓣蓮花曼荼羅
    for (let i = 0; i < 8; i++) {
      const a = (Math.PI * 2 * i) / 8 + t * 0.5;
      ctx.beginPath();
      ctx.ellipse(ef.x + Math.cos(a) * curR * 0.56, ef.y + Math.sin(a) * curR * 0.56, curR * 0.34, curR * 0.14, a, 0, Math.PI * 2);
      ctx.stroke();
    }
  } else if (p === "goetia") {
    // 六芒雙三角星陣
    for (const off of [0, Math.PI]) {
      ctx.beginPath();
      for (let k = 0; k <= 3; k++) {
        const a = off + t * 0.9 + (Math.PI * 2 * k) / 3;
        const px = ef.x + Math.cos(a) * curR * 0.8;
        const py = ef.y + Math.sin(a) * curR * 0.8;
        if (k === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
    }
  }
  if (ef.isCoreUnleash) {
    ctx.globalAlpha = Math.max(0, (1 - t) * 0.9);
    ctx.strokeStyle = "#fef9c3";
    ctx.lineWidth = 4.2 * (1 - t) + 1.0;
    ctx.beginPath();
    ctx.arc(ef.x, ef.y, curR * 1.12, 0, Math.PI * 2);
    ctx.stroke();
  }
}

export function drawPantheonDomainDetail(ctx, dm, alpha, ambientTime, profile) {
  const spin = ambientTime * (dm.blackHoleVisual ? 2.4 : 0.9);
  const aScale = profile?.alphaScale ?? 0.88;
  ctx.setLineDash([]);
  ctx.globalAlpha = 0.5 * alpha * aScale;
  ctx.strokeStyle = dm.secondaryColor || dm.color || "#38bdf8";
  ctx.lineWidth = 1.6;

  if (dm.blackHoleVisual) {
    // 旋臂微黑洞吸積盤
    for (let arm = 0; arm < 3; arm++) {
      ctx.beginPath();
      const baseA = spin + (Math.PI * 2 * arm) / 3;
      for (let k = 0; k <= 10; k++) {
        const f = k / 10;
        const a = baseA + f * 2.1;
        const rr = dm.radius * (0.14 + f * 0.72);
        const px = dm.x + Math.cos(a) * rr;
        const py = dm.y + Math.sin(a) * rr;
        if (k === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
    }
    return;
  }

  if (dm.crimsonCircleVisual) {
    ctx.strokeStyle = "#f43f5e";
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.arc(dm.x, dm.y, dm.radius * 0.9, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(dm.x, dm.y, dm.radius * 0.68, 0, Math.PI * 2);
    ctx.stroke();
    for (const off of [0, Math.PI]) {
      ctx.beginPath();
      for (let k = 0; k <= 3; k++) {
        const a = spin + off + (Math.PI * 2 * k) / 3;
        const px = dm.x + Math.cos(a) * dm.radius * 0.68;
        const py = dm.y + Math.sin(a) * dm.radius * 0.68;
        if (k === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
    }
    ctx.fillStyle = "#fde047";
    for (let k = 0; k < 12; k++) {
      const a = spin * 0.5 + (Math.PI * 2 * k) / 12;
      ctx.beginPath();
      ctx.arc(dm.x + Math.cos(a) * dm.radius * 0.79, dm.y + Math.sin(a) * dm.radius * 0.79, 3, 0, Math.PI * 2);
      ctx.fill();
    }
    return;
  }

  if (dm.multiArmsVisual > 0) {
    const arms = Math.min(16, dm.multiArmsVisual);
    ctx.strokeStyle = "#f59e0b";
    ctx.lineWidth = 3;
    for (let k = 0; k < arms; k++) {
      const a = spin * 0.4 + (Math.PI * 2 * k) / arms;
      ctx.beginPath();
      ctx.moveTo(dm.x + Math.cos(a) * dm.radius * 0.3, dm.y + Math.sin(a) * dm.radius * 0.3);
      ctx.lineTo(dm.x + Math.cos(a) * dm.radius * 0.88, dm.y + Math.sin(a) * dm.radius * 0.88);
      ctx.stroke();
    }
    for (let rIdx = 0; rIdx < 3; rIdx++) {
      ctx.strokeStyle = ["#fde047", "#2dd4bf", "#fb7185"][rIdx];
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(dm.x, dm.y, dm.radius * (0.28 + rIdx * 0.24), 0, Math.PI * 2);
      ctx.stroke();
    }
    return;
  }

  if (dm.cubeVisual) {
    ctx.strokeStyle = "#fef08a";
    ctx.lineWidth = 2.2;
    const cr = dm.radius * 0.46;
    const front = [];
    const back = [];
    for (let k = 0; k < 4; k++) {
      const a = spin * 0.6 + (Math.PI * 2 * k) / 4 + Math.PI * 0.25;
      front.push([dm.x + Math.cos(a) * cr, dm.y + Math.sin(a) * cr * 0.72 - cr * 0.22]);
      back.push([dm.x + Math.cos(a + 0.35) * cr * 0.78, dm.y + Math.sin(a + 0.35) * cr * 0.56 + cr * 0.22]);
    }
    for (let k = 0; k < 4; k++) {
      const nk = (k + 1) % 4;
      ctx.beginPath();
      ctx.moveTo(front[k][0], front[k][1]);
      ctx.lineTo(front[nk][0], front[nk][1]);
      ctx.moveTo(back[k][0], back[k][1]);
      ctx.lineTo(back[nk][0], back[nk][1]);
      ctx.moveTo(front[k][0], front[k][1]);
      ctx.lineTo(back[k][0], back[k][1]);
      ctx.stroke();
    }
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 1.6;
    for (let k = 0; k < 6; k++) {
      const a = -spin * 0.4 + (Math.PI * 2 * k) / 6;
      ctx.beginPath();
      ctx.moveTo(dm.x, dm.y);
      ctx.lineTo(dm.x + Math.cos(a) * dm.radius * 0.92, dm.y + Math.sin(a) * dm.radius * 0.92);
      ctx.stroke();
    }
    return;
  }

  if (dm.latticeVisual) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(dm.x, dm.y, dm.radius * 0.95, 0, Math.PI * 2);
    ctx.clip();
    ctx.strokeStyle = "#fef9c3";
    ctx.lineWidth = 1.3;
    const step = Math.max(28, dm.radius * 0.24);
    for (let d = -dm.radius; d <= dm.radius; d += step) {
      ctx.beginPath();
      ctx.moveTo(dm.x + d, dm.y - dm.radius);
      ctx.lineTo(dm.x + d + dm.radius * 0.65, dm.y + dm.radius);
      ctx.moveTo(dm.x + d, dm.y - dm.radius);
      ctx.lineTo(dm.x + d - dm.radius * 0.65, dm.y + dm.radius);
      ctx.stroke();
    }
    ctx.restore();
    return;
  }

  if (dm.sephiraVisual) {
    const r = dm.radius * 0.68;
    const nodes = [
      [dm.x, dm.y - r * 0.9],
      [dm.x - r * 0.55, dm.y - r * 0.42],
      [dm.x + r * 0.55, dm.y - r * 0.42],
      [dm.x, dm.y],
      [dm.x - r * 0.55, dm.y + r * 0.42],
      [dm.x + r * 0.55, dm.y + r * 0.42],
      [dm.x, dm.y + r * 0.9],
    ];
    const edges = [[0,1],[0,2],[1,2],[1,3],[2,3],[1,4],[2,5],[3,4],[3,5],[4,5],[4,6],[5,6],[3,6]];
    ctx.strokeStyle = "#fef08a";
    ctx.lineWidth = 1.8;
    for (const [a, b] of edges) {
      ctx.beginPath();
      ctx.moveTo(nodes[a][0], nodes[a][1]);
      ctx.lineTo(nodes[b][0], nodes[b][1]);
      ctx.stroke();
    }
    ctx.fillStyle = "#ffffff";
    for (let k = 0; k < nodes.length; k++) {
      const pulse = 5 + Math.sin(ambientTime * 5 + k) * 1.8;
      ctx.beginPath();
      ctx.arc(nodes[k][0], nodes[k][1], pulse, 0, Math.PI * 2);
      ctx.fill();
    }
    return;
  }

  if (dm.pillarVisual) {
    ctx.strokeStyle = "#fef08a";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(dm.x, dm.y, dm.radius * 0.65, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = "rgba(254, 240, 138, 0.32)";
    ctx.fillRect(dm.x - dm.radius * 0.28, dm.y - dm.radius * 1.55, dm.radius * 0.56, dm.radius * 1.55);
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 2;
    for (let k = 0; k < 8; k++) {
      const a = spin + (Math.PI * 2 * k) / 8;
      ctx.beginPath();
      ctx.moveTo(dm.x, dm.y);
      ctx.lineTo(dm.x + Math.cos(a) * dm.radius * 0.85, dm.y + Math.sin(a) * dm.radius * 0.85);
      ctx.stroke();
    }
    return;
  }

  if (dm.toriiVisual) {
    const w = Math.min(82, dm.radius * 0.62);
    const h = w * 0.92;
    ctx.strokeStyle = "#ef4444";
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(dm.x - w * 0.72, dm.y - h * 0.52);
    ctx.lineTo(dm.x + w * 0.72, dm.y - h * 0.52);
    ctx.moveTo(dm.x - w * 0.58, dm.y - h * 0.30);
    ctx.lineTo(dm.x + w * 0.58, dm.y - h * 0.30);
    ctx.moveTo(dm.x - w * 0.42, dm.y - h * 0.50);
    ctx.lineTo(dm.x - w * 0.42, dm.y + h * 0.36);
    ctx.moveTo(dm.x + w * 0.42, dm.y - h * 0.50);
    ctx.lineTo(dm.x + w * 0.42, dm.y + h * 0.36);
    ctx.stroke();
    ctx.strokeStyle = "#fef08a";
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.moveTo(dm.x - w * 0.38, dm.y - h * 0.14);
    ctx.quadraticCurveTo(dm.x, dm.y - h * 0.02, dm.x + w * 0.38, dm.y - h * 0.14);
    ctx.stroke();
    return;
  }

  if (dm.higanbanaVisual) {
    for (let c = 0; c < 6; c++) {
      const ang = (Math.PI * 2 * c) / 6 + spin * 0.15;
      const cx = dm.x + Math.cos(ang) * dm.radius * 0.52;
      const cy = dm.y + Math.sin(ang) * dm.radius * 0.52;
      ctx.strokeStyle = "#fb7185";
      ctx.lineWidth = 1.5;
      for (let pIdx = 0; pIdx < 6; pIdx++) {
        const pa = (Math.PI * 2 * pIdx) / 6 + ambientTime * 0.6;
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(cx + Math.cos(pa) * 14, cy + Math.sin(pa) * 14);
        ctx.stroke();
      }
      ctx.fillStyle = "#e11d48";
      ctx.beginPath();
      ctx.arc(cx, cy, 4.2, 0, Math.PI * 2);
      ctx.fill();
    }
    return;
  }

  if (dm.obeliskTag) {
    ctx.fillStyle = "#eab308";
    ctx.strokeStyle = "#fef08a";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(dm.x, dm.y - 54);
    ctx.lineTo(dm.x + 13, dm.y - 38);
    ctx.lineTo(dm.x + 16, dm.y + 8);
    ctx.lineTo(dm.x - 16, dm.y + 8);
    ctx.lineTo(dm.x - 13, dm.y - 38);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(dm.x, dm.y - 58, 6 + Math.sin(ambientTime * 6) * 2, 0, Math.PI * 2);
    ctx.fillStyle = "#fef9c3";
    ctx.fill();
    return;
  }

  if (dm.danluTag) {
    ctx.fillStyle = "#78350f";
    ctx.strokeStyle = "#f59e0b";
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.arc(dm.x, dm.y - 8, 22, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.strokeStyle = "#4ade80";
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(dm.x, dm.y - 8, 30 + Math.sin(ambientTime * 5) * 4, 0, Math.PI * 2);
    ctx.stroke();
    return;
  }

  if (dm.bannerTag) {
    ctx.strokeStyle = "#cbd5e1";
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    ctx.moveTo(dm.x, dm.y + 12);
    ctx.lineTo(dm.x, dm.y - 52);
    ctx.stroke();
    ctx.fillStyle = "#38bdf8";
    ctx.strokeStyle = "#e0f2fe";
    ctx.lineWidth = 1.6;
    const wave = Math.sin(ambientTime * 6) * 5;
    ctx.beginPath();
    ctx.moveTo(dm.x, dm.y - 50);
    ctx.lineTo(dm.x + 30, dm.y - 42 + wave);
    ctx.lineTo(dm.x + 24, dm.y - 22 + wave);
    ctx.lineTo(dm.x, dm.y - 26);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    return;
  }

  if (dm.boltVisual) {
    ctx.fillStyle = "rgba(30, 41, 59, 0.55)";
    for (let c = -1; c <= 1; c++) {
      ctx.beginPath();
      ctx.arc(dm.x + c * 22, dm.y - 28 + Math.abs(c) * 5, 22, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.strokeStyle = "#bae6fd";
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(dm.x - 10, dm.y - 22);
    ctx.lineTo(dm.x + 8, dm.y - 8);
    ctx.lineTo(dm.x - 6, dm.y + 4);
    ctx.lineTo(dm.x + 4, dm.y + 16);
    ctx.stroke();
    return;
  }

  const p = dm.pantheon;
  if (dm.stargate || p === "goetia") {
    for (const off of [0, Math.PI]) {
      ctx.beginPath();
      for (let k = 0; k <= 3; k++) {
        const a = spin + off + (Math.PI * 2 * k) / 3;
        const px = dm.x + Math.cos(a) * dm.radius * 0.65;
        const py = dm.y + Math.sin(a) * dm.radius * 0.65;
        if (k === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
    }
  } else if (dm.edictType || p === "angelic") {
    const s = dm.radius * 0.58;
    ctx.strokeRect(dm.x - s, dm.y - s, s * 2, s * 2);
    ctx.beginPath();
    ctx.arc(dm.x, dm.y, dm.radius * 0.44, 0, Math.PI * 2);
    ctx.stroke();
  } else if (dm.mandalaVisual || p === "indian") {
    for (let k = 0; k < 6; k++) {
      const a = spin * 0.6 + (Math.PI * 2 * k) / 6;
      ctx.beginPath();
      ctx.ellipse(dm.x + Math.cos(a) * dm.radius * 0.46, dm.y + Math.sin(a) * dm.radius * 0.46, dm.radius * 0.3, dm.radius * 0.14, a, 0, Math.PI * 2);
      ctx.stroke();
    }
  } else if (dm.pyramidTag || p === "egyptian") {
    ctx.beginPath();
    for (let k = 0; k <= 3; k++) {
      const a = spin * 0.4 + (Math.PI * 2 * k) / 3;
      const px = dm.x + Math.cos(a) * dm.radius * 0.68;
      const py = dm.y + Math.sin(a) * dm.radius * 0.68;
      if (k === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();
  } else if (p === "eastern") {
    ctx.beginPath();
    for (let k = 0; k <= 8; k++) {
      const a = spin * 0.5 + (Math.PI * 2 * k) / 8;
      const px = dm.x + Math.cos(a) * dm.radius * 0.66;
      const py = dm.y + Math.sin(a) * dm.radius * 0.66;
      if (k === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();
  } else if (p === "japanese") {
    ctx.fillStyle = dm.color || "#f43f5e";
    for (let k = 0; k < 5; k++) {
      const a = spin * 0.5 + (Math.PI * 2 * k) / 5;
      ctx.beginPath();
      ctx.ellipse(dm.x + Math.cos(a) * dm.radius * 0.62, dm.y + Math.sin(a) * dm.radius * 0.62, 10, 4.5, a, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

export function drawPantheonDashLane(ctx, ef, t, profile) {
  const aScale = profile?.alphaScale ?? 0.88;
  const p = ef.pantheon || "norse";
  ctx.globalAlpha = (1 - t) * 0.82 * aScale;
  ctx.lineCap = "round";

  if (ef.clockSweep) {
    const r = Math.hypot(ef.x2 - ef.x1, ef.y2 - ef.y1) * 0.65;
    ctx.save();
    ctx.strokeStyle = "#fde047";
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.arc(ef.x1, ef.y1, r, 0, Math.PI * 2);
    ctx.stroke();
    for (let k = 0; k < 12; k++) {
      const a = (Math.PI * 2 * k) / 12;
      ctx.beginPath();
      ctx.moveTo(ef.x1 + Math.cos(a) * r * 0.88, ef.y1 + Math.sin(a) * r * 0.88);
      ctx.lineTo(ef.x1 + Math.cos(a) * r, ef.y1 + Math.sin(a) * r);
      ctx.stroke();
    }
    ctx.strokeStyle = ef.color || "#c084fc";
    ctx.lineWidth = Math.max(5, (ef.width || 42) * 0.35 * (1 - t * 0.4));
    ctx.beginPath();
    ctx.moveTo(ef.x1, ef.y1);
    ctx.lineTo(ef.x2, ef.y2);
    ctx.stroke();
    ctx.restore();
    return;
  }

  if (ef.scrollVisual) {
    const dx = ef.x2 - ef.x1;
    const dy = ef.y2 - ef.y1;
    const len = Math.hypot(dx, dy) || 1;
    const ang = Math.atan2(dy, dx);
    const w = ef.width || 72;
    ctx.save();
    ctx.translate(ef.x1, ef.y1);
    ctx.rotate(ang);
    ctx.fillStyle = "rgba(254, 243, 199, 0.24)";
    ctx.strokeStyle = "#d97706";
    ctx.lineWidth = 3;
    ctx.fillRect(0, -w * 0.5, len * Math.min(1, t * 1.6 + 0.25), w);
    ctx.strokeRect(0, -w * 0.5, len * Math.min(1, t * 1.6 + 0.25), w);
    // Gold scroll rollers
    ctx.fillStyle = "#f59e0b";
    ctx.fillRect(-6, -w * 0.58, 12, w * 1.16);
    const tipX = len * Math.min(1, t * 1.6 + 0.25);
    ctx.fillRect(tipX - 6, -w * 0.58, 12, w * 1.16);
    // Ink brush wave
    ctx.strokeStyle = "#0f172a";
    ctx.lineWidth = Math.max(6, w * 0.32 * (1 - t * 0.45));
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(tipX, 0);
    ctx.stroke();
    ctx.strokeStyle = "#fde047";
    ctx.lineWidth = 2.6;
    ctx.stroke();
    ctx.restore();
    return;
  }

  if (p === "japanese") {
    ctx.strokeStyle = "#0f172a";
    ctx.lineWidth = Math.max(5, (ef.width || 42) * 0.9 * (1 - t * 0.5));
    ctx.beginPath();
    ctx.moveTo(ef.x1, ef.y1);
    ctx.lineTo(ef.x2, ef.y2);
    ctx.stroke();
    ctx.strokeStyle = "#fb7185";
    ctx.lineWidth = Math.max(2, (ef.width || 42) * 0.25 * (1 - t * 0.4));
    ctx.stroke();
  } else if (p === "norse") {
    ctx.strokeStyle = ef.color || "#38bdf8";
    ctx.lineWidth = Math.max(4, (ef.width || 42) * 0.8 * (1 - t * 0.55));
    ctx.beginPath();
    ctx.moveTo(ef.x1, ef.y1);
    ctx.lineTo(ef.x2, ef.y2);
    ctx.stroke();
    ctx.strokeStyle = "#e0f2fe";
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    const segs = 8;
    const dx = ef.x2 - ef.x1;
    const dy = ef.y2 - ef.y1;
    const nx = -dy / (Math.hypot(dx, dy) || 1);
    const ny = dx / (Math.hypot(dx, dy) || 1);
    for (let k = 0; k <= segs; k++) {
      const f = k / segs;
      const jit = k === 0 || k === segs ? 0 : (k % 2 === 0 ? 11 : -11) * (1 - t);
      const px = ef.x1 + dx * f + nx * jit;
      const py = ef.y1 + dy * f + ny * jit;
      if (k === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();
  } else {
    ctx.strokeStyle = ef.color || "#38bdf8";
    ctx.lineWidth = Math.max(4, (ef.width || 42) * (1 - t * 0.55));
    ctx.beginPath();
    ctx.moveTo(ef.x1, ef.y1);
    ctx.lineTo(ef.x2, ef.y2);
    ctx.stroke();
    ctx.strokeStyle = ef.secondaryColor || "#ffffff";
    ctx.lineWidth = Math.max(2, (ef.width || 42) * 0.3 * (1 - t * 0.5));
    ctx.beginPath();
    ctx.moveTo(ef.x1, ef.y1);
    ctx.lineTo(ef.x2, ef.y2);
    ctx.stroke();
  }

  if (ef.ramTag) {
    const u = Math.min(1, t * 1.45);
    const rx = ef.x1 + (ef.x2 - ef.x1) * u;
    const ry = ef.y1 + (ef.y2 - ef.y1) * u;
    const ang = Math.atan2(ef.y2 - ef.y1, ef.x2 - ef.x1);
    const r = Math.max(16, (ef.width || 48) * 0.42);
    ctx.save();
    ctx.translate(rx, ry);
    ctx.rotate(ang);
    ctx.fillStyle = ef.color || "#fde047";
    ctx.strokeStyle = ef.secondaryColor || "#ffffff";
    ctx.lineWidth = 2.2;
    if (ef.ramTag === "goat") {
      // Twin-goat thunder chariot wedge + horns
      ctx.beginPath();
      ctx.moveTo(r * 1.25, 0);
      ctx.lineTo(-r * 0.9, -r * 0.8);
      ctx.lineTo(-r * 0.55, 0);
      ctx.lineTo(-r * 0.9, r * 0.8);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(r * 0.55, -r * 0.45);
      ctx.lineTo(r * 1.35, -r * 0.95);
      ctx.moveTo(r * 0.55, r * 0.45);
      ctx.lineTo(r * 1.35, r * 0.95);
      ctx.stroke();
    } else if (ef.ramTag === "valkyrie" || ef.ramTag === "pegasus") {
      // Swept-wing flying silhouette
      ctx.beginPath();
      ctx.moveTo(r * 1.2, 0);
      ctx.lineTo(-r * 0.4, -r * 1.25);
      ctx.lineTo(-r * 0.95, -r * 0.25);
      ctx.lineTo(-r * 0.95, r * 0.25);
      ctx.lineTo(-r * 0.4, r * 1.25);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    } else if (ef.ramTag === "trojan" || ef.ramTag === "sunbarge" || ef.ramTag === "sunchariot") {
      // Hull / chariot rectangular crest
      ctx.fillRect(-r * 1.0, -r * 0.65, r * 2.0, r * 1.3);
      ctx.strokeRect(-r * 1.0, -r * 0.65, r * 2.0, r * 1.3);
      ctx.beginPath();
      ctx.arc(r * 0.9, 0, r * 0.42, 0, Math.PI * 2);
      ctx.fill();
    } else if (ef.ramTag === "einherjar") {
      // Shield wall arc
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.95, -1.1, 1.1);
      ctx.stroke();
      ctx.fillRect(-r * 0.5, -r * 0.7, r * 0.65, r * 1.4);
    } else if (ef.ramTag === "monkey") {
      // Giant staff bar sweep
      ctx.fillRect(-r * 0.35, -r * 1.35, r * 0.7, r * 2.7);
      ctx.strokeRect(-r * 0.35, -r * 1.35, r * 0.7, r * 2.7);
    } else if (ef.ramTag === "bael") {
      // Triple-crown silhouette
      ctx.beginPath();
      ctx.moveTo(r * 1.1, 0);
      ctx.lineTo(0, -r * 1.0);
      ctx.lineTo(-r * 0.85, -r * 0.55);
      ctx.lineTo(-r * 0.5, 0);
      ctx.lineTo(-r * 0.85, r * 0.55);
      ctx.lineTo(0, r * 1.0);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    } else if (ef.ramTag === "wolf") {
      // Winged wolf flame chevron
      ctx.beginPath();
      ctx.moveTo(r * 1.3, 0);
      ctx.lineTo(-r * 0.3, -r * 0.95);
      ctx.lineTo(-r * 1.1, -r * 0.3);
      ctx.lineTo(-r * 0.55, 0);
      ctx.lineTo(-r * 1.1, r * 0.3);
      ctx.lineTo(-r * 0.3, r * 0.95);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    } else {
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.8, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }
}

export function drawPantheonChannelBeam(ctx, x1, y1, x2, y2, width, angle, def, ambientTime, profile) {
  const aScale = profile?.alphaScale ?? 0.88;
  ctx.save();
  ctx.lineCap = "round";
  ctx.strokeStyle = def.color;
  ctx.globalAlpha = 0.32 * aScale;
  ctx.lineWidth = width * 1.55;
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();

  ctx.globalAlpha = 0.9 * aScale;
  ctx.strokeStyle = def.secondaryColor || "#ffffff";
  ctx.lineWidth = Math.max(3.5, width * 0.42);
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();

  // Pantheon-tuned side wave instead of hardcoded Norse blue arc
  ctx.strokeStyle = def.pantheon === "japanese" ? "#fb7185" : def.color || "#38bdf8";
  ctx.lineWidth = 2;
  ctx.beginPath();
  const segs = 8;
  const nx = -Math.sin(angle);
  const ny = Math.cos(angle);
  const freq = def.pantheon === "norse" ? 24 : 10;
  for (let k = 0; k <= segs; k++) {
    const f = k / segs;
    const wave = k === 0 || k === segs ? 0 : Math.sin(f * Math.PI * 4 - ambientTime * freq) * 8;
    const px = x1 + (x2 - x1) * f + nx * wave;
    const py = y1 + (y2 - y1) * f + ny * wave;
    if (k === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.stroke();

  ctx.fillStyle = def.secondaryColor || "#ffffff";
  ctx.beginPath();
  ctx.arc(x2, y2, width * 0.52, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

export function drawPantheonTether(ctx, th, run, ambientTime, profile) {
  const aScale = profile?.alphaScale ?? 0.88;
  ctx.save();
  ctx.strokeStyle = th.color || "#c084fc";
  ctx.globalAlpha = 0.74 * aScale;

  if (th.symbiotic) {
    const comp = run.merc?.alive ? run.merc : run.core?.phantom?.active ? run.core.phantom : null;
    if (comp) {
      const dx = comp.x - run.player.x;
      const dy = comp.y - run.player.y;
      ctx.lineWidth = 4.5;
      ctx.beginPath();
      ctx.moveTo(run.player.x, run.player.y);
      ctx.lineTo(comp.x, comp.y);
      ctx.stroke();
      ctx.strokeStyle = "#fef9c3";
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(run.player.x, run.player.y);
      ctx.lineTo(comp.x, comp.y);
      ctx.stroke();
      // Traveling energy bead
      const f = (ambientTime * 1.8) % 1;
      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.arc(run.player.x + dx * f, run.player.y + dy * f, 4.2, 0, Math.PI * 2);
      ctx.fill();
    }
  } else {
    const alive = (th.enemyIds || []).map((id) => run.enemies.find((e) => e.id === id)).filter(Boolean);
    ctx.lineWidth = 2.6;
    for (let i = 0; i < alive.length - 1; i++) {
      const a = alive[i];
      const b = alive[i + 1];
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2 + Math.sin(ambientTime * 8 + i) * 10;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.quadraticCurveTo(mx, my, b.x, b.y);
      ctx.stroke();
    }
  }
  ctx.restore();
}

export function drawMultiOrbitWeapon(ctx, variant, r, color, secondaryColor, ang) {
  ctx.save();
  ctx.rotate(ang);
  ctx.strokeStyle = secondaryColor || "#fde047";
  ctx.fillStyle = color || "#2dd4bf";
  ctx.lineWidth = 2;
  if (variant === 0) {
    // 法輪 chakram
    ctx.lineWidth = Math.max(3, r * 0.35);
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.78, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = "#fde047";
    ctx.lineWidth = 1.6;
    for (let k = 0; k < 6; k++) {
      const a = (Math.PI * 2 * k) / 6;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * r * 0.55, Math.sin(a) * r * 0.55);
      ctx.lineTo(Math.cos(a) * r * 1.05, Math.sin(a) * r * 1.05);
      ctx.stroke();
    }
  } else if (variant === 1) {
    // 三叉戟 trident
    ctx.beginPath();
    ctx.moveTo(-r * 0.9, 0);
    ctx.lineTo(r * 1.05, 0);
    ctx.moveTo(r * 0.25, -r * 0.58);
    ctx.lineTo(r * 0.95, -r * 0.58);
    ctx.moveTo(r * 0.25, r * 0.58);
    ctx.lineTo(r * 0.95, r * 0.58);
    ctx.moveTo(r * 0.25, -r * 0.58);
    ctx.lineTo(r * 0.25, r * 0.58);
    ctx.stroke();
  } else {
    // 金剛杵 vajra
    ctx.beginPath();
    ctx.moveTo(-r * 0.95, 0);
    ctx.lineTo(r * 0.95, 0);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(-r * 0.95, 0);
    ctx.lineTo(-r * 0.45, -r * 0.45);
    ctx.lineTo(-r * 0.45, r * 0.45);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(r * 0.95, 0);
    ctx.lineTo(r * 0.45, -r * 0.45);
    ctx.lineTo(r * 0.45, r * 0.45);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

export function drawGoldenLotusAura(ctx, x, y, radius, ambientTime, profile = null) {
  const aScale = profile?.alphaScale ?? 0.88;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(1, 0.62);
  ctx.globalAlpha = 0.72 * aScale;
  const petals = 8;
  const pulse = 1 + Math.sin(ambientTime * 4) * 0.08;
  ctx.strokeStyle = "#fde047";
  ctx.fillStyle = "rgba(253, 224, 71, 0.22)";
  ctx.lineWidth = 2;
  for (let k = 0; k < petals; k++) {
    const a = (Math.PI * 2 * k) / petals + ambientTime * 0.55;
    ctx.beginPath();
    ctx.ellipse(
      Math.cos(a) * radius * 0.58 * pulse,
      Math.sin(a) * radius * 0.58 * pulse,
      radius * 0.34,
      radius * 0.16,
      a,
      0,
      Math.PI * 2
    );
    ctx.fill();
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.arc(0, 0, radius * 0.42 * pulse, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}

// === 程序化進階特效（零新圖片）：分岔閃電、怪物異常／破免標記、八神系奧義光環、16 首領專屬 VFX ===

export const BOSS_VFX_THEMES = Object.freeze({
  norse: { pantheon: "norse", primary: "#38bdf8", secondary: "#e0f2fe", projShape: "ice_shard", sigLabel: "冰河十字裂隙" },
  eastern: { pantheon: "eastern", primary: "#f59e0b", secondary: "#fef08a", projShape: "axe", sigLabel: "雙斧迴旋扇波" },
  greek: { pantheon: "greek", primary: "#c084fc", secondary: "#4ade80", projShape: "venom_orb", sigLabel: "三連雷蛇追蹤落雷" },
  egyptian: { pantheon: "egyptian", primary: "#facc15", secondary: "#fb923c", projShape: "sun_wheel", sigLabel: "蝕日三岔烈陽射線" },
  angelic: { pantheon: "angelic", primary: "#fb923c", secondary: "#fef08a", projShape: "cinder_feather", sigLabel: "焦羽米字聖火陣" },
  japanese: { pantheon: "japanese", primary: "#f43f5e", secondary: "#fda4af", projShape: "oni_flame", sigLabel: "八首螺旋血火彈" },
  indian: { pantheon: "indian", primary: "#2dd4bf", secondary: "#fde047", projShape: "chakram", sigLabel: "十首雙重逆轉法輪" },
  goetia: { pantheon: "goetia", primary: "#e879f9", secondary: "#a855f7", projShape: "star_void", sigLabel: "星淵雙門交叉裂隙" },
});

const BOSS_ID_TO_THEME = Object.freeze({
  boss_ymir_echo: "norse",
  subboss_fenrir: "norse",
  boss_xingtian_avatar: "eastern",
  subboss_taotie: "eastern",
  boss_typhon_storm: "greek",
  subboss_hydra: "greek",
  boss_apep_serpent: "egyptian",
  subboss_ammit: "egyptian",
  boss_cinder_seraph: "angelic",
  subboss_abaddon: "angelic",
  boss_orochi_hydra: "japanese",
  subboss_shuten: "japanese",
  boss_asura_ravana: "indian",
  subboss_rahu: "indian",
  boss_goetia_paimon: "goetia",
  subboss_bael: "goetia",
});

export function resolveBossVfxTheme(enemyOrId, fallbackPantheon = null) {
  const id = typeof enemyOrId === "string" ? enemyOrId : enemyOrId?.templateId || enemyOrId?.id || "";
  const key = BOSS_ID_TO_THEME[id] || (fallbackPantheon && BOSS_VFX_THEMES[fallbackPantheon] ? fallbackPantheon : "norse");
  return BOSS_VFX_THEMES[key] || BOSS_VFX_THEMES.norse;
}

function seededRand(seed) {
  const x = Math.sin(seed * 127.1 + 311.7) * 43758.5453123;
  return x - Math.floor(x);
}

function drawSafePolygon(ctx, cx, cy, sides, r, rot = 0) {
  ctx.beginPath();
  for (let i = 0; i < sides; i++) {
    const a = rot + (Math.PI * 2 * i) / sides;
    const x = cx + Math.cos(a) * r;
    const y = cy + Math.sin(a) * r;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

function drawSafeStar(ctx, cx, cy, points, outerR, innerR, rot = 0) {
  ctx.beginPath();
  for (let i = 0; i < points * 2; i++) {
    const a = rot + (Math.PI * i) / points;
    const r = i % 2 === 0 ? outerR : innerR;
    const x = cx + Math.cos(a) * r;
    const y = cy + Math.sin(a) * r;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

function drawSafeEllipse(ctx, cx, cy, rx, ry, rot = 0) {
  ctx.beginPath();
  if (typeof ctx.ellipse === "function") {
    ctx.ellipse(cx, cy, rx, ry, rot, 0, Math.PI * 2);
  } else {
    ctx.arc(cx, cy, Math.max(1, (rx + ry) * 0.5), 0, Math.PI * 2);
  }
}

export function drawStylizedSkyBolt(ctx, p, ef, t, vfxProfile = null) {
  const aScale = vfxProfile?.alphaScale ?? 0.88;
  const q = vfxProfile?.quality || "standard";
  const fade = Math.max(0, 1 - t);
  const baseSeed = Number(ef.seed) || (ef.x * 0.13 + ef.y * 0.07);
  const topY = p.y - 280;
  const segs = 7;
  const pts = [{ x: p.x + (seededRand(baseSeed) - 0.5) * 34, y: topY }];
  for (let i = 1; i < segs; i++) {
    const frac = i / segs;
    const jitter = (seededRand(baseSeed + i * 7.3) - 0.5) * (54 * (1 - frac * 0.4));
    pts.push({ x: p.x + jitter, y: topY + 280 * frac });
  }
  pts.push({ x: p.x, y: p.y });

  ctx.save();
  // 外層電暈
  ctx.globalAlpha = fade * 0.52 * aScale;
  ctx.strokeStyle = ef.color || "#38bdf8";
  ctx.lineWidth = 10 * (0.65 + fade * 0.5);
  ctx.beginPath();
  for (let i = 0; i < pts.length; i++) {
    if (i === 0) ctx.moveTo(pts[i].x, pts[i].y);
    else ctx.lineTo(pts[i].x, pts[i].y);
  }
  ctx.stroke();

  // 分岔副電弧（精簡畫質跳過以省效能）
  if (q !== "low") {
    ctx.globalAlpha = fade * 0.72 * aScale;
    ctx.strokeStyle = ef.color || "#38bdf8";
    ctx.lineWidth = 2.0;
    const branchIndices = q === "high" ? [2, 3, 4] : [2, 4];
    for (const bi of branchIndices) {
      const origin = pts[bi];
      if (!origin) continue;
      const side = seededRand(baseSeed + bi * 19.1) > 0.5 ? 1 : -1;
      const bLen = 28 + seededRand(baseSeed + bi * 3.7) * 36;
      const midX = origin.x + side * bLen * 0.55;
      const midY = origin.y + 22 + seededRand(baseSeed + bi * 11.2) * 18;
      const endX = midX + side * (bLen * 0.6);
      const endY = midY + 28 + seededRand(baseSeed + bi * 5.9) * 20;
      ctx.beginPath();
      ctx.moveTo(origin.x, origin.y);
      ctx.lineTo(midX, midY);
      ctx.lineTo(endX, endY);
      ctx.stroke();
    }
  }

  // 白熱主電芯
  ctx.globalAlpha = fade * aScale;
  ctx.strokeStyle = ef.secondaryColor || "#ffffff";
  ctx.lineWidth = 3.2 * (0.6 + fade * 0.6);
  ctx.beginPath();
  for (let i = 0; i < pts.length; i++) {
    if (i === 0) ctx.moveTo(pts[i].x, pts[i].y);
    else ctx.lineTo(pts[i].x, pts[i].y);
  }
  ctx.stroke();

  // 落點電離星芒
  const sparkR = (14 + t * 28) * (0.6 + fade * 0.5);
  ctx.globalAlpha = fade * 0.9 * aScale;
  ctx.fillStyle = ef.secondaryColor || "#ffffff";
  drawSafeStar(ctx, p.x, p.y, 4, sparkR, sparkR * 0.28, baseSeed + t * 2);
  ctx.fill();
  ctx.restore();
}

export function drawEnemyStatusOverlays(ctx, e, run, spriteTopY, drawSize, ambientTime, vfxProfile = null) {
  const midY = spriteTopY + drawSize * 0.52;
  const q = vfxProfile?.quality || "standard";

  // 緩速寒霜腳環
  if (e.slowTimer > 0 && !(e.freezeTimer > 0)) {
    ctx.save();
    ctx.strokeStyle = "rgba(103, 232, 249, 0.72)";
    ctx.lineWidth = 2.0;
    drawSafeEllipse(ctx, 0, spriteTopY + drawSize * 0.94, drawSize * 0.34, drawSize * 0.13);
    ctx.stroke();
    ctx.restore();
  }

  // 凍結冰晶稜柱外殼
  if (e.freezeTimer > 0) {
    ctx.save();
    ctx.fillStyle = "rgba(125, 211, 252, 0.30)";
    ctx.strokeStyle = "#e0f2fe";
    ctx.lineWidth = 1.9;
    drawSafePolygon(ctx, 0, midY, 6, drawSize * 0.42, Math.PI / 6);
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(-drawSize * 0.16, spriteTopY + drawSize * 0.2);
    ctx.lineTo(0, spriteTopY + drawSize * 0.08);
    ctx.lineTo(drawSize * 0.14, spriteTopY + drawSize * 0.26);
    ctx.stroke();
    ctx.restore();
  }

  // 灼燒三道跳動火舌
  if (e.burnTimer > 0) {
    ctx.save();
    const fl = q === "low" ? 2 : 3;
    for (let i = 0; i < fl; i++) {
      const fx = (i - (fl - 1) * 0.5) * drawSize * 0.18;
      const sway = Math.sin(ambientTime * 16 + i * 2.1 + (e.x || 0) * 0.05) * 3;
      const fh = drawSize * (0.24 + (i % 2) * 0.07);
      const baseY = spriteTopY + drawSize * 0.65;
      ctx.fillStyle = i % 2 === 0 ? "rgba(249, 115, 22, 0.85)" : "rgba(254, 240, 138, 0.9)";
      ctx.beginPath();
      ctx.moveTo(fx - 4, baseY);
      ctx.lineTo(fx + sway, baseY - fh);
      ctx.lineTo(fx + 4, baseY);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }

  // 破甲碎盾圖示
  if (e.armorShredTimer > (run?.elapsed || 0) && (e.armorShredPct || 0) > 0) {
    ctx.save();
    const sx = drawSize * 0.28;
    const sy = spriteTopY + drawSize * 0.24;
    ctx.fillStyle = "rgba(234, 88, 12, 0.88)";
    ctx.strokeStyle = "#fef3c7";
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(sx - 5, sy - 5);
    ctx.lineTo(sx + 5, sy - 5);
    ctx.lineTo(sx + 4, sy + 2);
    ctx.lineTo(sx, sy + 6);
    ctx.lineTo(sx - 4, sy + 2);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(sx - 2, sy - 4);
    ctx.lineTo(sx + 2, sy + 3);
    ctx.stroke();
    ctx.restore();
  }

  // 易傷菱形標記
  if (e.vulnerableTimer > (run?.elapsed || 0) && (e.vulnerablePct || 0) > 0) {
    ctx.save();
    const pulse = 1 + Math.sin(ambientTime * 11) * 0.14;
    ctx.strokeStyle = "#e879f9";
    ctx.lineWidth = 1.8;
    drawSafePolygon(ctx, 0, midY, 4, drawSize * 0.18 * pulse, 0);
    ctx.stroke();
    ctx.restore();
  }

  // 破免生效紫紅裂印
  if (e.immuneElement && run?.heroStats?.sunderByElement?.[e.immuneElement]) {
    ctx.save();
    const pulse = 0.72 + Math.sin(ambientTime * 9) * 0.28;
    ctx.globalAlpha = pulse;
    ctx.strokeStyle = "#e879f9";
    ctx.lineWidth = 1.8;
    drawSafePolygon(ctx, 0, midY, 6, drawSize * 0.48, ambientTime * 1.4);
    ctx.stroke();
    ctx.restore();
  }
}

export function drawPantheonCoreAura(ctx, p, core, ambientTime, vfxProfile = null) {
  if (!core) return;
  const q = vfxProfile?.quality || "standard";
  const pan = core.pantheonId || "norse";
  const pulse = 0.7 + Math.sin(ambientTime * 9) * 0.25;
  ctx.save();
  ctx.translate(p.x, p.y);
  ctx.globalAlpha = pulse * (vfxProfile?.alphaScale ?? 0.9);
  ctx.strokeStyle = core.color || "#38bdf8";
  ctx.lineWidth = 2.6;

  if (pan === "norse") {
    // 雙雷車雷輪＋放電鋸齒
    for (const r of [46, 56]) {
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.stroke();
    }
    const ticks = q === "low" ? 6 : 8;
    for (let i = 0; i < ticks; i++) {
      const a = ambientTime * 3.5 + (Math.PI * 2 * i) / ticks;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * 44, Math.sin(a) * 44);
      ctx.lineTo(Math.cos(a + 0.14) * 53, Math.sin(a + 0.14) * 53);
      ctx.lineTo(Math.cos(a) * 62, Math.sin(a) * 62);
      ctx.stroke();
    }
  } else if (pan === "eastern") {
    // 太極雙魚弧＋五行靈珠
    ctx.rotate(ambientTime * 1.8);
    ctx.strokeStyle = "#fde68a";
    ctx.beginPath();
    ctx.arc(0, 0, 52, 0, Math.PI);
    ctx.stroke();
    ctx.strokeStyle = "#38bdf8";
    ctx.beginPath();
    ctx.arc(0, 0, 52, Math.PI, Math.PI * 2);
    ctx.stroke();
    const wxCols = ["#f8fafc", "#4ade80", "#38bdf8", "#fb923c", "#facc15"];
    for (let i = 0; i < 5; i++) {
      const a = (Math.PI * 2 * i) / 5;
      ctx.fillStyle = wxCols[i];
      ctx.beginPath();
      ctx.arc(Math.cos(a) * 52, Math.sin(a) * 52, 4.2, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (pan === "greek") {
    // 奧林帕斯月桂雙弧與星軌
    ctx.strokeStyle = "#facc15";
    ctx.beginPath();
    ctx.arc(0, 0, 52, -Math.PI * 0.78 + ambientTime, Math.PI * 0.78 + ambientTime);
    ctx.stroke();
    ctx.strokeStyle = "#c084fc";
    ctx.beginPath();
    ctx.arc(0, 0, 42, ambientTime * -1.4, ambientTime * -1.4 + Math.PI * 1.3);
    ctx.stroke();
  } else if (pan === "egyptian") {
    // 十二芒烈陽日輪
    ctx.strokeStyle = "#facc15";
    ctx.beginPath();
    ctx.arc(0, 0, 44, 0, Math.PI * 2);
    ctx.stroke();
    const rays = q === "low" ? 8 : 12;
    for (let i = 0; i < rays; i++) {
      const a = ambientTime * 1.2 + (Math.PI * 2 * i) / rays;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * 44, Math.sin(a) * 44);
      ctx.lineTo(Math.cos(a) * 62, Math.sin(a) * 62);
      ctx.stroke();
    }
  } else if (pan === "angelic") {
    // 六翼聖光弧羽
    ctx.strokeStyle = "#fef08a";
    for (let i = 0; i < 6; i++) {
      const a = ambientTime * 0.9 + (Math.PI * 2 * i) / 6;
      ctx.beginPath();
      ctx.arc(Math.cos(a) * 28, Math.sin(a) * 28, 30, a - 0.5, a + 0.5);
      ctx.stroke();
    }
  } else if (pan === "japanese") {
    // 緋紅業火菱環
    ctx.strokeStyle = "#f43f5e";
    drawSafePolygon(ctx, 0, 0, 4, 54, ambientTime * 1.6);
    ctx.stroke();
    ctx.strokeStyle = "#fecdd3";
    drawSafePolygon(ctx, 0, 0, 4, 54, ambientTime * 1.6 + Math.PI / 4);
    ctx.stroke();
  } else if (pan === "indian") {
    // 雙層逆轉八瓣蓮輪
    ctx.strokeStyle = "#2dd4bf";
    drawSafeStar(ctx, 0, 0, 8, 58, 42, ambientTime * 1.4);
    ctx.stroke();
    ctx.strokeStyle = "#fde047";
    drawSafePolygon(ctx, 0, 0, 8, 40, -ambientTime * 1.9);
    ctx.stroke();
  } else {
    // 星淵七芒封印陣
    ctx.strokeStyle = "#e879f9";
    drawSafeStar(ctx, 0, 0, 7, 58, 34, ambientTime * 1.2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, 0, 58, 0, Math.PI * 2);
    ctx.stroke();
  }

  ctx.restore();
}

export function drawBossTelegraph(ctx, tg, p, ambientTime, vfxProfile = null) {
  const isFlash = p > 0.72;
  const flashPulse = isFlash ? Math.sin(ambientTime * 42) * 0.5 + 0.5 : 0;
  const theme = tg.bossTheme || BOSS_VFX_THEMES.norse;
  const col = isFlash && flashPulse > 0.45 ? "#fef9c3" : (tg.color || theme.primary);
  const q = vfxProfile?.quality || "standard";

  ctx.save();
  if (tg.shape === "line") {
    const dx = tg.x2 - tg.x1;
    const dy = tg.y2 - tg.y1;
    const len = Math.hypot(dx, dy) || 1;
    const ang = Math.atan2(dy, dx);
    const w = tg.width || 42;
    ctx.translate(tg.x1, tg.y1);
    ctx.rotate(ang);
    ctx.fillStyle = "rgba(15, 23, 42, 0.36)";
    ctx.fillRect(0, -w * 0.5, len, w);
    ctx.fillStyle = tg.slowPct ? `rgba(56, 189, 248, ${isFlash ? 0.38 : 0.24})` : `rgba(244, 63, 94, ${isFlash ? 0.42 : 0.24})`;
    const innerW = w * Math.max(0.08, p);
    ctx.fillRect(0, -innerW * 0.5, len, innerW);
    ctx.strokeStyle = col;
    ctx.lineWidth = isFlash ? 3.8 : 2.6;
    ctx.strokeRect(0, -w * 0.5, len, w);
    // 方向尖標提示
    if (q !== "low") {
      ctx.globalAlpha = 0.78;
      ctx.lineWidth = 2.0;
      const steps = Math.max(2, Math.floor(len / 95));
      for (let i = 1; i < steps; i++) {
        const cx = (len * i) / steps + ((ambientTime * 60) % 24) - 12;
        ctx.beginPath();
        ctx.moveTo(cx - 8, -w * 0.24);
        ctx.lineTo(cx + 8, 0);
        ctx.lineTo(cx - 8, w * 0.24);
        ctx.stroke();
      }
    }
    ctx.restore();
    return;
  }

  // 圓形首領專屬符文預警陣
  ctx.fillStyle = tg.slowPct
    ? `rgba(103, 232, 249, ${isFlash ? 0.24 : 0.14})`
    : `rgba(244, 63, 94, ${isFlash ? 0.26 : 0.14})`;
  ctx.strokeStyle = col;
  ctx.lineWidth = isFlash ? 4.4 : 2.8;
  ctx.beginPath();
  ctx.arc(tg.x, tg.y, tg.radius, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  // 內層充能實心圓
  ctx.fillStyle = tg.slowPct ? "rgba(103, 232, 249, 0.26)" : "rgba(244, 63, 94, 0.28)";
  ctx.beginPath();
  ctx.arc(tg.x, tg.y, tg.radius * p, 0, Math.PI * 2);
  ctx.fill();

  // 八大神界專屬符文陣紋
  ctx.translate(tg.x, tg.y);
  ctx.strokeStyle = isFlash ? "#fff7ed" : theme.primary;
  ctx.globalAlpha = isFlash ? 0.9 : 0.62;
  ctx.lineWidth = 1.9;
  const r = tg.radius * 0.78;
  const pan = theme.pantheon;
  if (pan === "norse") {
    drawSafePolygon(ctx, 0, 0, 6, r, ambientTime * 0.8);
    ctx.stroke();
    drawSafeStar(ctx, 0, 0, 6, r, r * 0.35, -ambientTime * 0.5);
    ctx.stroke();
  } else if (pan === "eastern") {
    drawSafePolygon(ctx, 0, 0, 8, r, ambientTime * 0.6);
    ctx.stroke();
    drawSafePolygon(ctx, 0, 0, 4, r * 0.65, -ambientTime * 0.8);
    ctx.stroke();
  } else if (pan === "greek") {
    drawSafePolygon(ctx, 0, 0, 3, r, ambientTime * 0.9);
    ctx.stroke();
    drawSafePolygon(ctx, 0, 0, 3, r, ambientTime * 0.9 + Math.PI);
    ctx.stroke();
  } else if (pan === "egyptian") {
    drawSafeStar(ctx, 0, 0, 10, r, r * 0.58, ambientTime * 0.5);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.32, 0, Math.PI * 2);
    ctx.stroke();
  } else if (pan === "angelic") {
    ctx.beginPath();
    ctx.moveTo(-r, 0); ctx.lineTo(r, 0);
    ctx.moveTo(0, -r); ctx.lineTo(0, r);
    ctx.stroke();
    drawSafePolygon(ctx, 0, 0, 4, r * 0.72, Math.PI / 4 + ambientTime * 0.4);
    ctx.stroke();
  } else if (pan === "japanese") {
    drawSafePolygon(ctx, 0, 0, 4, r, ambientTime * 0.7);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.48, 0, Math.PI * 2);
    ctx.stroke();
  } else if (pan === "indian") {
    drawSafeStar(ctx, 0, 0, 8, r, r * 0.45, ambientTime * 0.9);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.44, 0, Math.PI * 2);
    ctx.stroke();
  } else {
    drawSafeStar(ctx, 0, 0, 6, r, r * 0.42, -ambientTime * 0.7);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.62, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
}

export function drawBossImpact(ctx, ef, t, vfxProfile = null) {
  const theme = ef.bossTheme || BOSS_VFX_THEMES.norse;
  const fade = Math.max(0, 1 - t);
  const r = ef.radius * (0.42 + t * 0.66);
  const aScale = vfxProfile?.alphaScale ?? 0.9;
  const pan = theme.pantheon;

  ctx.save();
  ctx.translate(ef.x, ef.y);
  ctx.globalAlpha = fade * aScale;
  ctx.strokeStyle = ef.color || theme.primary;
  ctx.lineWidth = 5.2 * fade + 1.5;
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.stroke();

  ctx.strokeStyle = theme.secondary || "#ffffff";
  ctx.lineWidth = 2.6 * fade + 0.8;
  if (pan === "norse") {
    drawSafeStar(ctx, 0, 0, 8, r * 1.08, r * 0.5, t * 0.8);
    ctx.stroke();
  } else if (pan === "eastern") {
    for (let i = 0; i < 6; i++) {
      const a = (Math.PI * 2 * i) / 6 + 0.3;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * r * 0.25, Math.sin(a) * r * 0.25);
      ctx.lineTo(Math.cos(a) * r * 1.12, Math.sin(a) * r * 1.12);
      ctx.stroke();
    }
  } else if (pan === "egyptian") {
    ctx.fillStyle = "rgba(15, 23, 42, 0.55)";
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.45, 0, Math.PI * 2);
    ctx.fill();
    drawSafeStar(ctx, 0, 0, 12, r * 1.1, r * 0.62, t);
    ctx.stroke();
  } else if (pan === "angelic") {
    ctx.beginPath();
    ctx.moveTo(-r * 1.18, 0); ctx.lineTo(r * 1.18, 0);
    ctx.moveTo(0, -r * 1.18); ctx.lineTo(0, r * 1.18);
    ctx.stroke();
  } else if (pan === "japanese") {
    for (let i = 0; i < 8; i++) {
      const a = (Math.PI * 2 * i) / 8;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * r * 0.4, Math.sin(a) * r * 0.4);
      ctx.lineTo(Math.cos(a + 0.1) * r * 1.15, Math.sin(a + 0.1) * r * 1.15);
      ctx.stroke();
    }
  } else {
    drawSafeStar(ctx, 0, 0, 6, r * 1.05, r * 0.44, -t * 1.5);
    ctx.stroke();
  }
  ctx.restore();
}

export function drawBossBeamImpact(ctx, ef, t, vfxProfile = null) {
  const fade = Math.max(0, 1 - t);
  const dx = ef.x2 - ef.x1;
  const dy = ef.y2 - ef.y1;
  const len = Math.hypot(dx, dy) || 1;
  const ang = Math.atan2(dy, dx);
  const w = (ef.width || 42) * (0.45 + fade * 0.85);
  ctx.save();
  ctx.translate(ef.x1, ef.y1);
  ctx.rotate(ang);
  ctx.globalAlpha = fade * (vfxProfile?.alphaScale ?? 0.92);
  ctx.fillStyle = ef.color || "#fb923c";
  ctx.fillRect(0, -w * 0.5, len, w);
  ctx.fillStyle = ef.secondaryColor || "#ffffff";
  ctx.fillRect(0, -w * 0.2, len, w * 0.4);
  ctx.restore();
}

export function drawBossProjectile(ctx, pt, p, ambientTime, vfxProfile = null) {
  const ang = Math.atan2(p.vy || 0, p.vx || 1);
  const r = Math.max(6, Number(p.radius) || 8);
  const shape = p.projShape;
  const primary = p.color || "#fb7185";
  const secondary = p.secondaryColor || "#ffffff";

  ctx.save();
  ctx.translate(pt.x, pt.y);
  if (vfxProfile?.quality !== "low") {
    ctx.save();
    ctx.globalAlpha = 0.24;
    ctx.fillStyle = primary;
    ctx.beginPath();
    ctx.arc(0, 0, r * 1.55, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  if (shape === "ice_shard") {
    ctx.rotate(ang);
    ctx.fillStyle = primary;
    ctx.strokeStyle = secondary;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(r * 1.65, 0);
    ctx.lineTo(-r * 0.7, -r * 0.72);
    ctx.lineTo(-r * 1.25, 0);
    ctx.lineTo(-r * 0.7, r * 0.72);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  } else if (shape === "axe") {
    ctx.rotate(ambientTime * 11);
    ctx.fillStyle = primary;
    ctx.strokeStyle = secondary;
    ctx.lineWidth = 1.5;
    drawSafeStar(ctx, 0, 0, 4, r * 1.45, r * 0.45, 0);
    ctx.fill();
    ctx.stroke();
  } else if (shape === "venom_orb") {
    ctx.fillStyle = primary;
    ctx.strokeStyle = secondary;
    ctx.lineWidth = 2.0;
    ctx.beginPath();
    ctx.arc(0, 0, r * 1.05, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = secondary;
    ctx.beginPath();
    ctx.arc(-r * 0.28, -r * 0.25, r * 0.3, 0, Math.PI * 2);
    ctx.fill();
  } else if (shape === "sun_wheel") {
    ctx.rotate(ambientTime * 8);
    ctx.fillStyle = primary;
    ctx.strokeStyle = secondary;
    ctx.lineWidth = 1.5;
    drawSafeStar(ctx, 0, 0, 8, r * 1.38, r * 0.65, 0);
    ctx.fill();
    ctx.stroke();
  } else if (shape === "cinder_feather") {
    ctx.rotate(ang);
    ctx.fillStyle = primary;
    ctx.strokeStyle = secondary;
    ctx.lineWidth = 1.3;
    drawSafeEllipse(ctx, 0, 0, r * 1.65, r * 0.56);
    ctx.fill();
    ctx.stroke();
  } else if (shape === "oni_flame") {
    ctx.rotate(ang);
    ctx.fillStyle = primary;
    ctx.strokeStyle = secondary;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(r * 1.25, 0);
    ctx.lineTo(0, -r * 0.85);
    ctx.lineTo(-r * 1.4, -r * 0.3);
    ctx.lineTo(-r * 0.9, 0);
    ctx.lineTo(-r * 1.4, r * 0.3);
    ctx.lineTo(0, r * 0.85);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  } else if (shape === "chakram") {
    ctx.rotate(ambientTime * 14);
    ctx.strokeStyle = primary;
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.arc(0, 0, r * 1.15, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = secondary;
    ctx.lineWidth = 1.4;
    drawSafeStar(ctx, 0, 0, 6, r * 1.4, r * 0.85, 0);
    ctx.stroke();
  } else if (shape === "star_void") {
    ctx.rotate(-ambientTime * 9);
    ctx.fillStyle = "#1e1b4b";
    ctx.strokeStyle = primary;
    ctx.lineWidth = 1.8;
    drawSafeStar(ctx, 0, 0, 5, r * 1.42, r * 0.58, 0);
    ctx.fill();
    ctx.stroke();
  } else {
    ctx.fillStyle = primary;
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 1.2;
    ctx.stroke();
  }

  ctx.restore();
}
