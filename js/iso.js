/**
 * Phase 5.0：45° 2:1 真等角投影數學與八方位三區間場景佈局模組（純函式、零 DOM 依賴）
 * - 物理碰撞、技能範圍、AI 追蹤全部保留在標準世界平面 (wx, wy)。
 * - 僅渲染管線與手動方向鍵／搖桿反投影使用 45° 2:1 等角轉換，確保零判定偏差。
 */

export const ISO_COS = Math.SQRT1_2; // 0.7071067811865476
export const ISO_Y_SCALE = 0.5;

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

export function worldToIsoOffset(wx, wy, camX = 0, camY = 0, yScale = ISO_Y_SCALE) {
  const dx = wx - camX;
  const dy = wy - camY;
  return {
    x: (dx - dy) * ISO_COS,
    y: (dx + dy) * ISO_COS * yScale,
  };
}

export function worldToIsoScreen(wx, wy, camX, camY, viewW, viewH, zoom = 1, yScale = ISO_Y_SCALE) {
  const off = worldToIsoOffset(wx, wy, camX, camY, yScale);
  return {
    x: viewW * 0.5 + off.x * zoom,
    y: viewH * 0.5 + off.y * zoom,
  };
}

export function applyIsoGroundTransform(ctx, camX = 0, camY = 0, yScale = ISO_Y_SCALE) {
  // 先將世界向量旋轉 +45° 並壓扁 Y 至 2:1，再平移 (-camX, -camY)
  ctx.transform(ISO_COS, ISO_COS * yScale, -ISO_COS, ISO_COS * yScale, 0, 0);
  ctx.translate(-camX, -camY);
}

/**
 * 將螢幕座標系輸入（W/Up= -y, D/Right= +x）反投影 -45° 至世界座標系移動向量。
 * 按 W 必直直朝螢幕正上方前進，按 W+D 沿東北 2:1 走廊平行推進。
 */
export function screenInputToWorld(sx, sy) {
  const len = Math.hypot(sx, sy);
  if (len <= 0.0001) return { x: 0, y: 0 };
  const scale = len > 1 ? 1 / len : 1;
  const nx = sx * scale;
  const ny = sy * scale;
  return {
    x: (nx + ny) * ISO_COS,
    y: (ny - nx) * ISO_COS,
  };
}

export function worldDirToIsoAngle(dx, dy, yScale = ISO_Y_SCALE) {
  return Math.atan2((dx + dy) * yScale, dx - dy);
}

export function worldFacingToIsoFlipX(facing) {
  return Math.cos(facing) - Math.sin(facing) < -0.08 ? -1 : 1;
}

export function worldVelToIsoFlipX(vx, vy) {
  return vx - vy < -4 ? -1 : 1;
}

export function getArenaSize(stageOrRun, data = null) {
  const rules = data?.vessels?.combatRules;
  const width =
    Number(stageOrRun?.arenaWidth) ||
    Number(stageOrRun?.stage?.arenaWidth) ||
    Number(rules?.arenaWidth) ||
    2800;
  const height =
    Number(stageOrRun?.arenaHeight) ||
    Number(stageOrRun?.stage?.arenaHeight) ||
    Number(rules?.arenaHeight) ||
    2800;
  return { width, height };
}

export function getAdvanceVector(stage) {
  const av = stage?.advanceVector;
  const rx = Number.isFinite(av?.x) ? av.x : -ISO_COS;
  const ry = Number.isFinite(av?.y) ? av.y : -ISO_COS;
  const len = Math.hypot(rx, ry) || 1;
  return { x: rx / len, y: ry / len };
}

export function computeZoneProgress(wx, wy, arenaW, arenaH, advanceVector) {
  const rx = Number.isFinite(advanceVector?.x) ? advanceVector.x : -ISO_COS;
  const ry = Number.isFinite(advanceVector?.y) ? advanceVector.y : -ISO_COS;
  const len = Math.hypot(rx, ry) || 1;
  const ax = rx / len;
  const ay = ry / len;
  const halfSpan = Math.max(1, (Math.abs(ax) * arenaW + Math.abs(ay) * arenaH) * 0.5);
  const proj = (wx - arenaW * 0.5) * ax + (wy - arenaH * 0.5) * ay;
  const t = clamp(0.5 + proj / (2 * halfSpan), 0, 1);
  const zoneKey = t < 0.34 ? "entrance" : t <= 0.66 ? "altar" : "throne";
  return { t, zoneKey, halfSpan };
}

export function getZoneLabel(stage, zoneKey) {
  const fallback = {
    entrance: "入口長廊",
    altar: "祭壇廣場",
    throne: "王座聖域",
  };
  return stage?.zones?.[zoneKey] || fallback[zoneKey] || fallback.entrance;
}

export function getSpawnPointForStage(stage, data = null) {
  const { width: arenaW, height: arenaH } = getArenaSize(stage, data);
  const { x: ax, y: ay } = getAdvanceVector(stage);
  const halfSpan = (Math.abs(ax) * arenaW + Math.abs(ay) * arenaH) * 0.5;
  const offset = (0.24 - 0.5) * 2 * halfSpan;
  const x = clamp(arenaW * 0.5 + ax * offset, 260, arenaW - 260);
  const y = clamp(arenaH * 0.5 + ay * offset, 260, arenaH - 260);
  return { x, y, facing: Math.atan2(ay, ax) };
}

export function zoneTargetWorldPoint(arenaW, arenaH, advanceVector, tTarget = 0.5, lateral = 0) {
  const rx = Number.isFinite(advanceVector?.x) ? advanceVector.x : -ISO_COS;
  const ry = Number.isFinite(advanceVector?.y) ? advanceVector.y : -ISO_COS;
  const len = Math.hypot(rx, ry) || 1;
  const ax = rx / len;
  const ay = ry / len;
  const vx = -ay;
  const vy = ax;
  const halfSpan = (Math.abs(ax) * arenaW + Math.abs(ay) * arenaH) * 0.5;
  const s = (tTarget - 0.5) * 2 * halfSpan;
  return {
    x: clamp(arenaW * 0.5 + ax * s + vx * lateral, 200, arenaW - 200),
    y: clamp(arenaH * 0.5 + ay * s + vy * lateral, 200, arenaH - 200),
  };
}

/**
 * 確定性非阻擋三區間等角場景物件（可被角色走過、位於主角前方時自動半透明淡出 alpha=0.42）
 * - 第 1 區 入口長廊：兩側古松、暖光火盆與入口符文界碑
 * - 第 2 區 祭壇廣場：環繞中央祭壇 6 座寬距符文石柱與火盆（保留充足走位空間）
 * - 第 3 區 王座聖域：儀仗火盆／界碑與深處巨型王座主體
 */
export function generateRealmProps(stage, data = null) {
  const { width: arenaW, height: arenaH } = getArenaSize(stage, data);
  const { x: ax, y: ay } = getAdvanceVector(stage);
  const vx = -ay;
  const vy = ax;
  const halfSpan = (Math.abs(ax) * arenaW + Math.abs(ay) * arenaH) * 0.5;
  const halfLat = (Math.abs(vx) * arenaW + Math.abs(vy) * arenaH) * 0.5;
  const theme = stage?.theme || {};
  const sprites = theme.propSprites || {};
  const accentGlow = theme.lightColor || "#38bdf8";
  const brazierGlow = theme.brazierGlow || "#fb923c";

  const props = [];
  let seq = 0;

  const pushProp = (kind, t, lat, opts = {}) => {
    const s = (t - 0.5) * 2 * halfSpan;
    const rawX = arenaW * 0.5 + ax * s + vx * lat;
    const rawY = arenaH * 0.5 + ay * s + vy * lat;
    const margin = opts.margin ?? 150;
    const x = clamp(rawX, margin, arenaW - margin);
    const y = clamp(rawY, margin, arenaH - margin);
    // Avoid overlapping very tightly with another placed prop
    for (const ex of props) {
      if (Math.hypot(ex.x - x, ex.y - y) < 88) return;
    }

    let drawW = 104;
    let drawH = 104;
    let occludeW = 52;
    let glowColor = null;
    let glowRadius = 0;
    let glowOffsetY = -44;
    let flickerSpeed = 0;

    if (kind === "pine") {
      drawW = 132;
      drawH = 176;
      occludeW = 64;
    } else if (kind === "runestone") {
      drawW = 108;
      drawH = 118;
      occludeW = 46;
      glowColor = accentGlow;
      glowRadius = 118;
      glowOffsetY = -58;
      flickerSpeed = 2.4;
    } else if (kind === "brazier") {
      drawW = 78;
      drawH = 82;
      occludeW = 36;
      glowColor = brazierGlow;
      glowRadius = 148;
      glowOffsetY = -48;
      flickerSpeed = 7.5;
    } else if (kind === "throne") {
      drawW = 204;
      drawH = 204;
      occludeW = 92;
      glowColor = accentGlow;
      glowRadius = 210;
      glowOffsetY = -88;
      flickerSpeed = 2.0;
    }

    props.push({
      id: `prop_${seq++}`,
      kind,
      x: Math.round(x),
      y: Math.round(y),
      sprite: sprites[kind] || null,
      drawW,
      drawH,
      occludeW,
      glowColor,
      glowRadius,
      glowOffsetY,
      flickerSpeed,
      phase: (seq * 1.73) % (Math.PI * 2),
      accentColor: accentGlow,
    });
  };

  // Zone 1: Entrance Corridor (t ~ 0.14 .. 0.33)
  const flankPine = Math.min(430, halfLat * 0.42);
  const flankBrazier = Math.min(205, halfLat * 0.22);
  for (const t of [0.16, 0.25]) {
    pushProp("brazier", t, -flankBrazier);
    pushProp("brazier", t, flankBrazier);
    pushProp("pine", t + 0.02, -flankPine);
    pushProp("pine", t + 0.02, flankPine);
  }
  pushProp("runestone", 0.33, -Math.min(255, halfLat * 0.28));
  pushProp("runestone", 0.33, Math.min(255, halfLat * 0.28));

  // Zone 2: Altar Plaza Ring (6 spacious landmarks around center)
  const ringR = 355;
  for (let i = 0; i < 6; i++) {
    const ang = (Math.PI * 2 * i) / 6 + Math.PI / 6;
    const wx = arenaW * 0.5 + Math.cos(ang) * ringR;
    const wy = arenaH * 0.5 + Math.sin(ang) * ringR;
    const p = computeZoneProgress(wx, wy, arenaW, arenaH, { x: ax, y: ay });
    const lat = (wx - arenaW * 0.5) * vx + (wy - arenaH * 0.5) * vy;
    pushProp(i % 2 === 0 ? "runestone" : "brazier", p.t, lat);
  }
  // Outer framing pines on Altar Plaza corners
  pushProp("pine", 0.44, -Math.min(620, halfLat * 0.56));
  pushProp("pine", 0.44, Math.min(620, halfLat * 0.56));
  pushProp("pine", 0.56, -Math.min(620, halfLat * 0.56));
  pushProp("pine", 0.56, Math.min(620, halfLat * 0.56));

  // Zone 3: Throne Sanctum (t ~ 0.68 .. 0.86)
  pushProp("runestone", 0.67, -Math.min(265, halfLat * 0.28));
  pushProp("runestone", 0.67, Math.min(265, halfLat * 0.28));
  for (const t of [0.74, 0.81]) {
    pushProp("brazier", t, -Math.min(220, halfLat * 0.24));
    pushProp("brazier", t, Math.min(220, halfLat * 0.24));
  }
  pushProp("pine", 0.77, -Math.min(480, halfLat * 0.46));
  pushProp("pine", 0.77, Math.min(480, halfLat * 0.46));
  pushProp("throne", 0.86, 0, { margin: 220 });

  return props;
}
