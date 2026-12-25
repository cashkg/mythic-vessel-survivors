/**
 * UI 與 HUD 控制器（v1.0）：
 * - 極簡沉浸式行動優先 HUD（頂部超細 XP 條、精簡 HP/計時、底部冷卻技能圖示、暗黑血藥球、神話掉落儀式橫幅）
 * - 暗黑浮雕 5 大分頁：「神力 / 裝備（6 格紙娃娃 + ▲/▼ 數值對比 + 一鍵最佳配裝）/ 過濾（含音效）/ 重鑄 / 祭壇」
 * - 支援 fullscreenElement 切換與 localStorage 記憶座標的可拖曳浮動掛機按鈕
 */

import { runFilterOnBag, salvageItemIntoPersistent } from "./filter.js";
import { formatStatValue, getStatLabel } from "./loot.js";
import {
  autoEquipBestFromBag,
  computeHeroStats,
  computeItemComparison,
  getAltarTotalSpent,
  getAltarUpgradeCost,
  getEffectiveSkillParams,
  getNextStageId,
  resetAltarRanks,
  upgradeAltarRank,
} from "./state.js";
import { downloadSaveJson, exportSaveJson, loadFabPosition, saveFabPosition } from "./storage.js";

function escapeHtml(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

const PATTERN_LABELS = {
  orbit_inner: "內圈環繞",
  orbit_mid: "中圈環繞",
  orbit_outer: "外圈環繞",
  burst: "爆發",
  channel: "引導",
  heal: "回復",
};

function getPatternLabel(skill) {
  if (skill.pattern === "orbit") return PATTERN_LABELS[`orbit_${skill.orbitLayer}`] || "環繞";
  return PATTERN_LABELS[skill.pattern] || skill.pattern;
}

export function createUIController(appState, forge, bot, audio, handlers) {
  const appRoot = document.getElementById("app-root");
  const titleOverlay = document.getElementById("title-overlay");
  const hudOverlay = document.getElementById("hud-overlay");
  const mythicBanner = document.getElementById("mythic-banner");
  const levelUpOverlay = document.getElementById("levelup-overlay");
  const stageClearOverlay = document.getElementById("stageclear-overlay");
  const gameOverOverlay = document.getElementById("gameover-overlay");
  const townOverlay = document.getElementById("town-overlay");
  const drawerPanel = document.getElementById("management-drawer");
  const drawerBody = document.getElementById("drawer-body");
  const saveModal = document.getElementById("save-modal");
  const toastContainer = document.getElementById("toast-container");
  const botFab = document.getElementById("bot-fab");

  let lastHudSyncAt = 0;
  let lastForgeResult = null;
  let fabPos = loadFabPosition(appState.data);
  let lastForgePendingFlag = false;
  let mythicTimer = null;

  function showToast(message, tone = "info") {
    const el = document.createElement("div");
    el.className = `toast toast-${tone}`;
    el.textContent = message;
    toastContainer.appendChild(el);
    const ms = appState.data.vessels.ui?.toastDurationMs || 3200;
    setTimeout(() => {
      el.classList.add("toast-out");
      setTimeout(() => el.remove(), 260);
    }, ms);
  }

  function showMythicBanner(item) {
    if (!mythicBanner || !item) return;
    if (mythicTimer) clearTimeout(mythicTimer);
    const iconHtml = item.sprite ? `<img class="mb-icon" src="${escapeHtml(item.sprite)}" alt="">` : `<span class="mb-glyph">${escapeHtml(item.icon)}</span>`;
    mythicBanner.innerHTML = `
      ${iconHtml}
      <div class="mb-text">
        <span class="mb-kicker">MYTHIC RELIC ACQUIRED</span>
        <strong>神話降臨：${escapeHtml(item.name)}</strong>
      </div>
    `;
    mythicBanner.hidden = false;
    mythicBanner.classList.add("show");
    const ms = appState.data.vessels.ui?.mythicBannerMs || 4200;
    mythicTimer = setTimeout(() => {
      mythicBanner.classList.remove("show");
      setTimeout(() => { mythicBanner.hidden = true; }, 320);
    }, ms);
  }

  function getFabHost() {
    const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
    return fsEl || appRoot;
  }

  function applyFabPosition() {
    const host = getFabHost();
    if (!host || !botFab) return;
    if (botFab.parentElement !== host) host.appendChild(botFab);
    const hostRect = host.getBoundingClientRect();
    const hw = hostRect.width || window.innerWidth;
    const hh = hostRect.height || window.innerHeight;
    const fw = botFab.offsetWidth || 62;
    const fh = botFab.offsetHeight || 62;
    const margin = appState.data.vessels.ui?.fabMarginPx ?? 10;

    const x = Math.min(Math.max(margin, hw - fw - margin), Math.max(margin, fabPos.xPct * hw - fw / 2));
    const y = Math.min(Math.max(margin, hh - fh - margin), Math.max(margin, fabPos.yPct * hh - fh / 2));
    botFab.style.left = `${Math.round(x)}px`;
    botFab.style.top = `${Math.round(y)}px`;
  }

  function updateFabVisual() {
    const on = Boolean(appState.persistent.bot.enabled);
    botFab.classList.toggle("active", on);
    botFab.setAttribute("aria-pressed", String(on));
    botFab.querySelector(".fab-state").textContent = on ? "ON" : "OFF";
  }

  function initDraggableFab() {
    let dragging = false;
    let moved = false;
    let pointerId = null;
    let startClientX = 0;
    let startClientY = 0;
    let startLeft = 0;
    let startTop = 0;
    const threshold = appState.data.vessels.ui?.fabClickThresholdPx ?? 6;

    botFab.addEventListener("pointerdown", (ev) => {
      if (dragging) return;
      dragging = true;
      moved = false;
      pointerId = ev.pointerId;
      startClientX = ev.clientX;
      startClientY = ev.clientY;
      startLeft = parseFloat(botFab.style.left) || 0;
      startTop = parseFloat(botFab.style.top) || 0;
      botFab.setPointerCapture?.(ev.pointerId);
      ev.stopPropagation();
    });

    botFab.addEventListener("pointermove", (ev) => {
      if (!dragging || ev.pointerId !== pointerId) return;
      const dx = ev.clientX - startClientX;
      const dy = ev.clientY - startClientY;
      if (!moved && Math.hypot(dx, dy) >= threshold) moved = true;
      if (!moved) return;
      const host = getFabHost();
      const hostRect = host.getBoundingClientRect();
      const hw = hostRect.width || window.innerWidth;
      const hh = hostRect.height || window.innerHeight;
      const fw = botFab.offsetWidth || 62;
      const fh = botFab.offsetHeight || 62;
      const margin = appState.data.vessels.ui?.fabMarginPx ?? 10;
      const nextLeft = Math.min(hw - fw - margin, Math.max(margin, startLeft + dx));
      const nextTop = Math.min(hh - fh - margin, Math.max(margin, startTop + dy));
      botFab.style.left = `${Math.round(nextLeft)}px`;
      botFab.style.top = `${Math.round(nextTop)}px`;
      fabPos = { xPct: (nextLeft + fw / 2) / Math.max(1, hw), yPct: (nextTop + fh / 2) / Math.max(1, hh) };
      ev.stopPropagation();
    });

    const endDrag = (ev) => {
      if (!dragging || ev.pointerId !== pointerId) return;
      dragging = false;
      pointerId = null;
      if (moved) saveFabPosition(fabPos);
      else handlers.onToggleBot?.();
      ev.stopPropagation();
    };
    botFab.addEventListener("pointerup", endDrag);
    botFab.addEventListener("pointercancel", endDrag);

    const onFullscreenChange = () => {
      appState.fullscreenActive = Boolean(document.fullscreenElement || document.webkitFullscreenElement);
      applyFabPosition();
      updateFullscreenButtons();
    };
    document.addEventListener("fullscreenchange", onFullscreenChange);
    document.addEventListener("webkitfullscreenchange", onFullscreenChange);
    window.addEventListener("resize", () => applyFabPosition());
    applyFabPosition();
    updateFabVisual();
  }

  function toggleFullscreen() {
    const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
    if (fsEl) {
      (document.exitFullscreen || document.webkitExitFullscreen)?.call(document)?.catch(() => {});
    } else {
      const req = appRoot.requestFullscreen || appRoot.webkitRequestFullscreen;
      if (typeof req === "function") req.call(appRoot)?.catch(() => showToast("此裝置或視窗不支援全螢幕模式。", "warn"));
      else showToast("此瀏覽器不支援 Fullscreen API。", "warn");
    }
  }

  function updateFullscreenButtons() {
    const active = Boolean(document.fullscreenElement || document.webkitFullscreenElement);
    document.querySelectorAll("[data-action='toggle-fullscreen']").forEach((btn) => {
      if (btn.classList.contains("hud-ico-btn")) btn.textContent = active ? "⤫" : "⛶";
      else btn.textContent = active ? "⤫ 退出全螢幕" : "⛶ 全螢幕";
    });
  }

  function itemIconHtml(item, sizeClass = "") {
    if (item?.sprite) {
      return `<img class="item-png ${sizeClass}" src="${escapeHtml(item.sprite)}" alt="${escapeHtml(item.name)}" loading="lazy">`;
    }
    return `<span class="item-glyph ${sizeClass}">${escapeHtml(item?.icon || "◈")}</span>`;
  }

  function formatCurrenciesHtml(currencyMap) {
    return appState.data.forgeRules.currencies
      .map((c) => `<span class="currency-pill" style="--cc:${c.color}" title="${escapeHtml(c.name)}">${escapeHtml(c.shortName)} <strong>${currencyMap[c.id] || 0}</strong></span>`)
      .join("");
  }

  function renderItemStatsHtml(item) {
    const data = appState.data;
    const lines = [];
    if (item.implicit) {
      lines.push(`<div class="stat-implicit">固有：${escapeHtml(getStatLabel(item.implicit.stat, data))} ${escapeHtml(formatStatValue(item.implicit.stat, item.implicit.value, data))}</div>`);
    }
    for (const af of item.affixes || []) {
      const tag = af.pantheonTag ? ` <span class="pantheon-mini">${escapeHtml(data.maps.pantheons.get(af.pantheonTag)?.shortName || af.pantheonTag)}</span>` : "";
      const tier = af.tier > 0 ? `<span class="tier-tag">T${af.tier}</span>` : `<span class="tier-tag tier-m">M</span>`;
      lines.push(`<div class="stat-affix">${tier}${escapeHtml(getStatLabel(af.stat, data))} ${escapeHtml(formatStatValue(af.stat, af.value, data))}${tag}</div>`);
    }
    if (item.corruption) {
      lines.push(`<div class="stat-corrupt">侵蝕：${escapeHtml(getStatLabel(item.corruption.stat, data))} ${escapeHtml(formatStatValue(item.corruption.stat, item.corruption.value, data))}</div>`);
    }
    if (item.uniqueEffect?.label) {
      lines.push(`<div class="stat-unique">★ ${escapeHtml(item.uniqueEffect.label)}</div>`);
    }
    return lines.join("");
  }

  function renderTitleView() {
    const data = appState.data;
    const vessel = data.vessels.protagonist;
    const badges = data.pantheons.pantheons
      .map((p) =>
        p.enabled
          ? `<span class="pantheon-badge" style="--pc:${p.color}">${escapeHtml(p.icon)} ${escapeHtml(p.name)}</span>`
          : `<span class="pantheon-badge reserved">${escapeHtml(p.icon)} ${escapeHtml(p.name)}（預留）</span>`
      )
      .join("");
    titleOverlay.innerHTML = `
      <div class="title-card bevel-panel">
        <div class="eyebrow">MYTHIC VESSEL SURVIVORS · v1.0</div>
        <h1>凡人降神倖存者</h1>
        <p class="subtitle">固定人類導體（無種族設定），承載北歐與東方多層環繞神力，刷寶紙娃娃對比、神格祭壇、精英詞綴、神龕與寶藏哥布林。</p>
        <div class="badge-row">${badges}</div>
        <div class="title-actions">
          <button class="btn btn-primary btn-lg" data-action="start-run">⚔ 開始降神出擊</button>
          <button class="btn btn-secondary btn-lg" data-action="open-town">🏛 城鎮 / 祭壇</button>
        </div>
        <div class="title-sub-actions">
          <button class="btn btn-ghost" data-action="open-save-modal">存檔匯出/匯入</button>
          <button class="btn btn-ghost" data-action="toggle-mute">${audio.isMuted() ? "🔇 音效關" : "🔊 音效開"}</button>
          <button class="btn btn-ghost" data-action="toggle-fullscreen">⛶ 全螢幕</button>
        </div>
        <div class="controls-hint">WASD/方向鍵移動 · Q/Space 喝水｜手機拖曳畫面移動，右下懸浮鈕切換原生掛機</div>
      </div>
    `;
  }

  function renderTownView() {
    const data = appState.data;
    const persistent = appState.persistent;
    const stats = computeHeroStats(persistent, null, data);
    const unlockedSet = new Set(persistent.unlockedStageIds);
    const clearedSet = new Set(persistent.clearedStageIds);

    const realmCards = data.realms.realms
      .map((realm) => {
        const pDef = data.maps.pantheons.get(realm.pantheon);
        if (!realm.enabled) {
          return `
            <div class="realm-card reserved">
              <div class="realm-head">
                <span style="color:${pDef?.color || "#94a3b8"}">${escapeHtml(pDef?.icon || "✦")} ${escapeHtml(realm.name.replace("（預留）", ""))}</span>
                <span class="tag-reserved">預留神界</span>
              </div>
              <p class="muted-sm">${escapeHtml(pDef?.description || "後續版本開放")}</p>
            </div>
          `;
        }
        const stageButtons = realm.stages
          .map((st) => {
            const isUnlocked = unlockedSet.has(st.id);
            const isCleared = clearedSet.has(st.id);
            const isSelected = persistent.selectedStageId === st.id;
            return `
              <button class="stage-chip ${isSelected ? "selected" : ""} ${isCleared ? "cleared" : ""}"
                data-action="select-stage" data-stage-id="${escapeHtml(st.id)}" ${isUnlocked ? "" : "disabled"}>
                <span class="stage-name">${escapeHtml(st.name)} ${isCleared ? "✓" : ""}</span>
                <span class="stage-meta">iLvl ${st.ilvl} · ${st.durationSeconds}s${isUnlocked ? "" : " · 未解鎖"}</span>
              </button>
            `;
          })
          .join("");
        return `
          <div class="realm-card" style="--rc:${pDef?.color || "#38bdf8"}">
            <div class="realm-head">
              <span>${escapeHtml(pDef?.icon || "")} ${escapeHtml(realm.name)}</span>
              <span class="pantheon-mini">${escapeHtml(pDef?.shortName || "")}</span>
            </div>
            <div class="stage-grid">${stageButtons}</div>
          </div>
        `;
      })
      .join("");

    const selectedStage = data.maps.stages.get(persistent.selectedStageId) || data.maps.stageOrder[0];

    townOverlay.innerHTML = `
      <div class="town-shell bevel-panel">
        <header class="town-header">
          <div class="town-hero-mini">
            <img class="town-portrait" src="${escapeHtml(data.vessels.protagonist.sprite || "")}" alt="${escapeHtml(data.vessels.protagonist.name)}">
            <div>
              <h2>降神城鎮・${escapeHtml(data.vessels.protagonist.name)}</h2>
              <div class="muted-sm">HP ${stats.maxHp} · 護甲 ${stats.armor} · 傷害 ${formatStatValue("damagePct", stats.damagePct, data)} · 暴擊 ${formatStatValue("critChance", stats.critChance, data)} · MF ${formatStatValue("magicFind", stats.magicFind, data)}</div>
            </div>
          </div>
          <div class="currency-bar">${formatCurrenciesHtml(persistent.currencies)}</div>
        </header>
        <div class="town-toolbar">
          <button class="btn btn-primary" data-action="start-run">⚔ 出擊：${escapeHtml(selectedStage?.name || "")}</button>
          <button class="btn btn-secondary" data-action="open-drawer" data-tab="gear">紙娃娃裝備 (${persistent.bag.length})</button>
          <button class="btn btn-secondary" data-action="open-drawer" data-tab="altar">神格祭壇</button>
          <button class="btn btn-secondary" data-action="open-drawer" data-tab="skills">神力槽</button>
          <button class="btn btn-secondary" data-action="open-drawer" data-tab="forge">重鑄</button>
          <button class="btn btn-secondary" data-action="open-drawer" data-tab="filter">過濾/音效</button>
          <button class="btn btn-ghost" data-action="open-save-modal">存檔</button>
          <button class="btn btn-ghost" data-action="toggle-fullscreen">⛶ 全螢幕</button>
          <button class="btn btn-ghost" data-action="back-title">標題</button>
        </div>
        <div class="realm-grid">${realmCards}</div>
      </div>
    `;
    updateFullscreenButtons();
  }

  function renderHud() {
    const run = appState.run;
    if (!run) return;
    const hpPct = Math.max(0, Math.min(100, (run.player.hp / Math.max(1, run.heroStats.maxHp)) * 100));
    const xpPct = Math.max(0, Math.min(100, (run.xp / Math.max(1, run.xpToNext)) * 100));
    const remSec = Math.max(0, Math.ceil(run.stage.durationSeconds - run.elapsed));
    const boss = run.bossIdRef ? run.enemies.find((e) => e.id === run.bossIdRef) : null;

    const skillTiles = run.skills
      .map((s) => {
        const def = appState.data.maps.skills.get(s.id);
        if (!def) return "";
        const params = getEffectiveSkillParams(def, s.level, run.heroStats, appState.data);
        let cdPct = 0;
        if (def.pattern === "burst" && params.cooldown > 0) {
          cdPct = Math.max(0, Math.min(100, (s.cooldownTimer / params.cooldown) * 100));
        } else if (def.pattern === "channel" && !s.channelActive && params.cooldown > 0) {
          cdPct = Math.max(0, Math.min(100, (s.cooldownTimer / params.cooldown) * 100));
        }
        const art = def.sprite ? `<img class="sk-png" src="${escapeHtml(def.sprite)}" alt="">` : `<span class="sk-ico">${escapeHtml(def.icon)}</span>`;
        return `
          <div class="skill-hud-tile ${s.channelActive ? "channeling" : ""}" style="--sc:${def.color}" title="${escapeHtml(def.name)}">
            ${art}
            ${cdPct > 0 ? `<div class="sk-cd-sweep" style="height:${cdPct}%"></div>` : ""}
            <span class="sk-lvl">${params.effectiveLevel}</span>
          </div>
        `;
      })
      .join("");

    const buffPills = (run.shrineBuffs || [])
      .map((b) => `<span class="buff-pill" style="--bc:${b.color}">${escapeHtml(b.shortLabel)} ${Math.ceil(b.remaining)}s</span>`)
      .join("");

    const resBadges = run.heroStats.activeResonances
      .filter((r) => r.stacks >= 2)
      .map((r) => `<span class="res-pill" style="--rc:${r.color}">${escapeHtml(r.name.slice(0, 2))}${r.stacks}</span>`)
      .join("");

    const bossHtml = boss
      ? `
        <div class="boss-bar-wrap">
          <div class="boss-label">☠ ${escapeHtml(boss.name)}</div>
          <div class="bar-track boss-track"><div class="bar-fill boss-fill" style="width:${Math.max(0, (boss.hp / boss.maxHp) * 100)}%"></div><span class="bar-text">${Math.max(0, Math.round(boss.hp))} / ${boss.maxHp}</span></div>
        </div>
      `
      : `<div class="stage-timer">${escapeHtml(run.stage.name)} · <strong>${remSec}s</strong></div>`;

    const potCdPct = run.potion.cooldownTimer > 0 ? Math.min(100, (run.potion.cooldownTimer / appState.data.vessels.potion.cooldownSeconds) * 100) : 0;

    hudOverlay.innerHTML = `
      <div class="xp-edge-track"><div class="xp-edge-fill" style="width:${xpPct}%"></div></div>
      <div class="hud-top">
        <div class="hud-left">
          <div class="hp-pill-row">
            <span class="lv-badge">L${run.level}</span>
            <div class="bar-track hp-track"><div class="bar-fill hp-fill" style="width:${hpPct}%"></div><span class="bar-text">${Math.round(run.player.hp)} / ${run.heroStats.maxHp}</span></div>
          </div>
          <div class="hud-mini-stats">
            <span>☠ ${run.kills}</span>
            <span class="gold-txt">◎ +${run.goldEarned}</span>
            ${buffPills}
          </div>
        </div>
        <div class="hud-center">${bossHtml}</div>
        <div class="hud-right">
          <button class="hud-ico-btn" data-action="open-drawer" data-tab="gear" title="管理 / 裝備">☰</button>
          <button class="hud-ico-btn" data-action="toggle-mute" title="靜音切換">${audio.isMuted() ? "🔇" : "🔊"}</button>
          <button class="hud-ico-btn" data-action="toggle-fullscreen" title="全螢幕">${document.fullscreenElement || document.webkitFullscreenElement ? "⤫" : "⛶"}</button>
          <button class="hud-ico-btn" data-action="go-town" title="返回城鎮">⌂</button>
        </div>
      </div>
      <div class="hud-bottom">
        <div class="hud-skills">
          <div class="skill-pill-row">${skillTiles}${resBadges}</div>
        </div>
        <button class="potion-orb ${run.potion.charges <= 0 ? "empty" : ""}" data-action="drink-potion" ${run.potion.charges <= 0 || run.potion.cooldownTimer > 0 ? "disabled" : ""} title="喝水 (Q / Space)">
          <span class="orb-liquid" style="height:${(run.potion.charges / run.potion.maxCharges) * 100}%"></span>
          ${potCdPct > 0 ? `<span class="orb-cd" style="height:${potCdPct}%"></span>` : ""}
          <span class="orb-count">${run.potion.charges}</span>
          <span class="orb-label">藥水</span>
        </button>
      </div>
    `;
  }

  function renderLevelUp() {
    const run = appState.run;
    if (!run) return;
    const countdown = bot.getCountdownInfo(appState);
    const cards = run.levelUpChoices
      .map((c, idx) => {
        const pDef = c.pantheon ? appState.data.maps.pantheons.get(c.pantheon) : null;
        const sDef = c.skillId ? appState.data.maps.skills.get(c.skillId) : null;
        const art = sDef?.sprite ? `<img class="lvl-png" src="${escapeHtml(sDef.sprite)}" alt="">` : `<span class="lvl-ico">${escapeHtml(c.icon)}</span>`;
        return `
          <button class="level-card" data-action="pick-levelup" data-index="${idx}" style="--lc:${c.color}">
            <div class="level-card-head">
              ${art}
              <span class="lvl-tag">${c.type === "new" ? "新神力" : c.type === "upgrade" ? `Lv.${c.currentLevel} → ${c.nextLevel}` : "祝福"}</span>
            </div>
            <div class="level-card-title">${escapeHtml(c.name)}</div>
            <div class="level-card-meta">${pDef ? `<span style="color:${pDef.color}">${escapeHtml(pDef.shortName)}</span> · ` : ""}${escapeHtml(getPatternLabel(c))}</div>
            <p class="level-card-desc">${escapeHtml(c.description)}</p>
          </button>
        `;
      })
      .join("");

    levelUpOverlay.innerHTML = `
      <div class="modal-card bevel-panel wide">
        <h2>降神升級 LV.${run.level}</h2>
        ${countdown ? `<div class="bot-countdown">${escapeHtml(countdown.label)}：<strong>${(countdown.remainingMs / 1000).toFixed(1)}s</strong></div>` : ""}
        <div class="level-card-grid">${cards}</div>
      </div>
    `;
  }

  function renderStageClear() {
    const run = appState.run;
    if (!run) return;
    const nextId = getNextStageId(run.stageId, appState.data);
    const nextStage = nextId ? appState.data.maps.stages.get(nextId) : null;
    const countdown = bot.getCountdownInfo(appState);

    stageClearOverlay.innerHTML = `
      <div class="modal-card bevel-panel">
        <div class="eyebrow">STAGE CLEAR</div>
        <h2>通關成功：${escapeHtml(run.stage.name)}</h2>
        ${countdown ? `<div class="bot-countdown">${escapeHtml(countdown.label)}：<strong>${(countdown.remainingMs / 1000).toFixed(1)}s</strong></div>` : ""}
        <div class="summary-grid">
          <div>擊殺數<strong>${run.kills}</strong></div>
          <div>精英/哥布林<strong>${run.elitesKilled} / ${run.goblinsKilled}</strong></div>
          <div>神龕啟動<strong>${run.shrinesUsed}</strong></div>
          <div>保留裝備<strong>${run.itemsKept}</strong></div>
          <div>自動拆解<strong>${run.itemsSalvaged}</strong></div>
          <div>神話掉落<strong>${run.mythicsFound}</strong></div>
        </div>
        <div class="currency-bar center">${formatCurrenciesHtml(run.currenciesEarned)}</div>
        <div class="modal-actions">
          ${nextStage ? `<button class="btn btn-primary" data-action="next-stage">下一關：${escapeHtml(nextStage.name)}</button>` : ""}
          <button class="btn btn-secondary" data-action="restart-stage">再刷此關</button>
          <button class="btn btn-ghost" data-action="go-town">返回城鎮</button>
        </div>
      </div>
    `;
  }

  function renderGameOver() {
    const run = appState.run;
    if (!run) return;
    const countdown = bot.getCountdownInfo(appState);
    gameOverOverlay.innerHTML = `
      <div class="modal-card bevel-panel danger-border">
        <div class="eyebrow danger">GAME OVER</div>
        <h2>導體力竭：${escapeHtml(run.stage.name)}</h2>
        ${countdown ? `<div class="bot-countdown">${escapeHtml(countdown.label)}：<strong>${(countdown.remainingMs / 1000).toFixed(1)}s</strong></div>` : ""}
        <div class="summary-grid">
          <div>存活時間<strong>${Math.round(run.elapsed)}s</strong></div>
          <div>擊殺數<strong>${run.kills}</strong></div>
          <div>獲得金幣<strong>+${run.goldEarned}</strong></div>
          <div>保留裝備<strong>${run.itemsKept}</strong></div>
          <div>自動拆解<strong>${run.itemsSalvaged}</strong></div>
          <div>神話掉落<strong>${run.mythicsFound}</strong></div>
        </div>
        <div class="modal-actions">
          <button class="btn btn-primary" data-action="restart-stage">立即重開</button>
          <button class="btn btn-secondary" data-action="go-town">返回城鎮</button>
        </div>
      </div>
    `;
  }

  function renderDrawer() {
    drawerPanel.classList.toggle("open", appState.drawerOpen);
    if (!appState.drawerOpen) return;
    drawerPanel.querySelectorAll(".tab-btn").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.tab === appState.drawerTab);
    });
    if (appState.drawerTab === "skills") renderSkillsTab();
    else if (appState.drawerTab === "gear") renderGearTab();
    else if (appState.drawerTab === "filter") renderFilterTab();
    else if (appState.drawerTab === "forge") renderForgeTab();
    else if (appState.drawerTab === "altar") renderAltarTab();
  }

  function renderSkillsTab() {
    const data = appState.data;
    const persistent = appState.persistent;
    const run = appState.run;
    const stats = computeHeroStats(persistent, run, data);
    const activeSet = new Set(run ? run.skills.map((s) => s.id) : persistent.loadoutSkills);

    const skillCards = data.maps.activeSkills
      .map((s) => {
        const pDef = data.maps.pantheons.get(s.pantheon);
        const ownedInRun = run?.skills.find((sk) => sk.id === s.id);
        const isLoaded = activeSet.has(s.id);
        const params = getEffectiveSkillParams(s, ownedInRun ? ownedInRun.level : 1, stats, data);
        const metricText =
          s.pattern === "orbit"
            ? `傷害 ${Math.round(params.damage)} · 數量 ${params.count} · 半徑 ${Math.round(params.orbitRadius)}`
            : s.pattern === "burst"
            ? `傷害 ${Math.round(params.damage)} · 冷卻 ${params.cooldown.toFixed(2)}s · 半徑 ${Math.round(params.radius)}`
            : `每次 ${Math.round(params.damagePerTick)} · 距離 ${Math.round(params.range)} · 持續 ${params.duration.toFixed(1)}s`;
        const art = s.sprite ? `<img class="skill-card-png" src="${escapeHtml(s.sprite)}" alt="">` : `<span class="skill-card-ico">${escapeHtml(s.icon)}</span>`;
        return `
          <div class="info-card ${isLoaded ? "selected-border" : ""}" style="--ic:${s.color}">
            <div class="card-head">
              <strong class="title-with-ico">${art}${escapeHtml(s.name)}</strong>
              <span class="mini-tag" style="color:${pDef?.color}">${escapeHtml(pDef?.shortName)} · ${escapeHtml(getPatternLabel(s))}</span>
            </div>
            <p class="muted-sm">${escapeHtml(s.description)}</p>
            <div class="metric-line">${metricText}</div>
            ${
              !run
                ? `<button class="btn btn-sm ${isLoaded ? "btn-secondary" : "btn-ghost"}" data-action="toggle-loadout-skill" data-skill-id="${escapeHtml(s.id)}">${isLoaded ? "已放入起手槽（移除）" : "設為起手神力"}</button>`
                : `<div class="muted-sm">${ownedInRun ? `本場 Lv.${ownedInRun.level}（含加成 Lv.${params.effectiveLevel}）` : "尚未於本場獲得"}</div>`
            }
          </div>
        `;
      })
      .join("");

    const resonanceCards = stats.activeResonances
      .map((r) => `
        <div class="info-card" style="--ic:${r.color}">
          <div class="card-head"><strong>${escapeHtml(r.name)}</strong><span class="mini-tag">目前 ${r.stacks} 層</span></div>
          <div class="muted-sm">${escapeHtml(r.stackRule)}</div>
          <div class="res-list">${r.tiers.map((t) => `<div class="${r.stacks >= t.stacks ? "res-on" : "res-off"}">${r.stacks >= t.stacks ? "●" : "○"} ${escapeHtml(t.label)}：${escapeHtml(t.description)}</div>`).join("")}</div>
        </div>
      `)
      .join("");

    const reservedHtml = data.pantheons.pantheons
      .filter((p) => !p.enabled)
      .map((p) => `<div class="info-card reserved"><strong>${escapeHtml(p.icon)} ${escapeHtml(p.name)}（預留）</strong><div class="muted-sm">${escapeHtml(p.description)}</div></div>`)
      .join("");

    drawerBody.innerHTML = `
      <div class="section-title">神系共鳴</div>
      <div class="card-list">${resonanceCards}</div>
      <div class="section-title">首發神力槽（上限 ${data.vessels.protagonist.maxSkillSlots}）</div>
      <div class="card-list">${skillCards}</div>
      <div class="section-title">預留神系擴充欄位</div>
      <div class="card-list">${reservedHtml}</div>
    `;
  }

  function findAnyItem(itemId) {
    if (!itemId) return null;
    for (const [slot, eq] of Object.entries(appState.persistent.equipped)) {
      if (eq && eq.id === itemId) return { item: eq, equipped: true, slot };
    }
    const bagItem = appState.persistent.bag.find((i) => i && i.id === itemId);
    if (bagItem) return { item: bagItem, equipped: false, slot: bagItem.slot };
    return null;
  }

  function renderGearTab() {
    const data = appState.data;
    const persistent = appState.persistent;
    const stats = computeHeroStats(persistent, appState.run, data);

    // Ensure a valid selected item for inspection
    if (!appState.selectedGearItemId || !findAnyItem(appState.selectedGearItemId)) {
      appState.selectedGearItemId = persistent.bag[0]?.id || Object.values(persistent.equipped).find(Boolean)?.id || null;
    }
    const inspected = findAnyItem(appState.selectedGearItemId);

    const buildSlotCell = (slotId) => {
      const slotDef = data.maps.slots.get(slotId);
      const item = persistent.equipped[slotId];
      if (!item) {
        return `<button class="pd-slot empty" type="button" disabled title="${escapeHtml(slotDef.name)}"><span class="pd-slot-lbl">${escapeHtml(slotDef.name)}</span></button>`;
      }
      const rar = data.treasure.rarities[item.rarity];
      const isSel = appState.selectedGearItemId === item.id;
      return `
        <button class="pd-slot filled ${isSel ? "sel" : ""}" style="--rc:${rar.color}" data-action="inspect-item" data-item-id="${escapeHtml(item.id)}" title="${escapeHtml(item.name)}">
          ${itemIconHtml(item, "pd-png")}
          <span class="pd-ilvl">${item.ilvl}</span>
          ${item.corrupted ? `<span class="pd-lock">🔒</span>` : ""}
        </button>
      `;
    };

    const paperDollHtml = `
      <div class="paper-doll bevel-sub">
        <div class="pd-col">${buildSlotCell("helm")}${buildSlotCell("armor")}${buildSlotCell("boots")}</div>
        <div class="pd-center">
          <img class="pd-portrait" src="${escapeHtml(data.vessels.protagonist.sprite || "")}" alt="凡人導體">
          <div class="pd-stats-mini">
            <span>HP <b>${stats.maxHp}</b></span>
            <span>護甲 <b>${stats.armor}</b></span>
            <span>傷害 <b>${formatStatValue("damagePct", stats.damagePct, data)}</b></span>
            <span>暴擊 <b>${formatStatValue("critChance", stats.critChance, data)}</b></span>
            <span>CDR <b>${formatStatValue("cooldownReduction", stats.cooldownReduction, data)}</b></span>
            <span>MF <b>${formatStatValue("magicFind", stats.magicFind, data)}</b></span>
          </div>
        </div>
        <div class="pd-col">${buildSlotCell("weapon")}${buildSlotCell("offhand")}${buildSlotCell("ring")}</div>
      </div>
    `;

    let inspectHtml = "";
    if (inspected) {
      const { item, equipped } = inspected;
      const rar = data.treasure.rarities[item.rarity];
      const slotName = data.maps.slots.get(item.slot)?.name || item.slot;
      const currentInSlot = persistent.equipped[item.slot];
      let diffHtml = "";
      if (!equipped) {
        const cmp = computeItemComparison(item, currentInSlot, data);
        const pCls = cmp.powerDelta > 0 ? "diff-up" : cmp.powerDelta < 0 ? "diff-down" : "diff-eq";
        const pSym = cmp.powerDelta > 0 ? `▲ +${cmp.powerDelta}` : cmp.powerDelta < 0 ? `▼ ${cmp.powerDelta}` : "＝ 0";
        const lines = cmp.statDiffs
          .slice(0, 6)
          .map((d) => {
            const cls = d.delta > 0 ? "diff-up" : "diff-down";
            const sym = d.delta > 0 ? "▲" : "▼";
            return `<span class="${cls}">${sym} ${escapeHtml(d.label)} ${escapeHtml(formatStatValue(d.stat, d.delta, data))}</span>`;
          })
          .join("");
        diffHtml = `
          <div class="compare-box">
            <div class="compare-head">與穿戴中「${escapeHtml(currentInSlot ? currentInSlot.name : "空欄位")}」比較：<strong class="${pCls}">${pSym} 戰力</strong></div>
            ${lines ? `<div class="compare-grid">${lines}</div>` : ""}
          </div>
        `;
      }
      inspectHtml = `
        <div class="item-card inspect-card" style="--rc:${rar.color}; --rbg:${rar.bg}">
          <div class="inspect-top">
            <div class="inspect-icon-frame" style="--rc:${rar.color}">${itemIconHtml(item, "inspect-png")}</div>
            <div class="inspect-meta">
              <div class="item-head">
                <strong>${escapeHtml(item.name)} ${item.corrupted ? "🔒" : ""}</strong>
                <span class="rarity-tag" style="color:${rar.color}">${escapeHtml(rar.label)}</span>
              </div>
              <div class="muted-sm">${escapeHtml(slotName)} · iLvl ${item.ilvl} · 戰力 <b>${item.powerScore}</b>${equipped ? " · 已穿戴" : ""}</div>
            </div>
          </div>
          ${renderItemStatsHtml(item)}
          ${diffHtml}
          <div class="item-actions">
            ${
              equipped
                ? `<button class="btn btn-sm btn-secondary" data-action="unequip-item" data-slot="${escapeHtml(item.slot)}">卸下</button>`
                : `<button class="btn btn-sm btn-primary" data-action="equip-item" data-item-id="${escapeHtml(item.id)}">穿戴</button>`
            }
            <button class="btn btn-sm btn-ghost" data-action="forge-pick" data-item-id="${escapeHtml(item.id)}">重鑄</button>
            ${!equipped ? `<button class="btn btn-sm btn-danger-ghost" data-action="salvage-item" data-item-id="${escapeHtml(item.id)}">拆解</button>` : ""}
          </div>
        </div>
      `;
    }

    const bagGridHtml =
      persistent.bag.length === 0
        ? `<div class="muted-sm">背包目前為空。出擊擊殺魔物或哥布林即可獲取戰利品。</div>`
        : `<div class="bag-grid">${persistent.bag
            .map((item) => {
              const rar = data.treasure.rarities[item.rarity];
              const eqScore = persistent.equipped[item.slot]?.powerScore ?? -1;
              const isUpgrade = (item.powerScore || 0) > eqScore;
              const isSel = appState.selectedGearItemId === item.id;
              return `
                <button class="bag-cell ${isSel ? "sel" : ""}" style="--rc:${rar.color}" data-action="inspect-item" data-item-id="${escapeHtml(item.id)}" title="${escapeHtml(item.name)}">
                  ${itemIconHtml(item, "bag-png")}
                  <span class="bag-pwr">${item.powerScore}</span>
                  ${isUpgrade ? `<span class="bag-up">▲</span>` : ""}
                  ${item.corrupted ? `<span class="bag-lock">🔒</span>` : ""}
                </button>
              `;
            })
            .join("")}</div>`;

    drawerBody.innerHTML = `
      <div class="currency-bar">${formatCurrenciesHtml(persistent.currencies)}</div>
      ${paperDollHtml}
      ${inspectHtml}
      <div class="section-title-row">
        <span>背包（${persistent.bag.length} / ${data.vessels.progression.bagCapacity}）</span>
        <div class="btn-group-inline">
          <button class="btn btn-sm btn-primary" data-action="auto-equip-best">一鍵最佳</button>
          <button class="btn btn-sm btn-secondary" data-action="run-bag-filter">清理</button>
        </div>
      </div>
      ${bagGridHtml}
    `;
  }

  function renderFilterTab() {
    const data = appState.data;
    const f = appState.persistent.filter;
    const b = appState.persistent.bot;
    const affixChips = Object.entries(data.affixes.statLabels)
      .filter(([, meta]) => meta.filterable)
      .map(([stat, meta]) => `<button class="chip-toggle ${f.rareAffixWhitelist.includes(stat) ? "on" : ""}" data-action="toggle-filter-affix" data-stat="${escapeHtml(stat)}">${escapeHtml(meta.label)}</button>`)
      .join("");

    const pantheonChips = data.pantheons.pantheons
      .map((p) =>
        p.enabled
          ? `<button class="chip-toggle ${f.rarePantheonSkillWhitelist.includes(p.id) ? "on" : ""}" data-action="toggle-filter-pantheon" data-pantheon="${escapeHtml(p.id)}">${escapeHtml(p.icon)} ${escapeHtml(p.shortName)}技能</button>`
          : `<button class="chip-toggle reserved" disabled>${escapeHtml(p.shortName)}（預留）</button>`
      )
      .join("");

    drawerBody.innerHTML = `
      <div class="section-title">音效設定 (Web Audio)</div>
      <div class="info-card">
        <div class="field-row">
          <span>暗黑打擊與掉寶音效</span>
          <button class="btn btn-sm ${audio.isMuted() ? "btn-ghost" : "btn-primary"}" data-action="toggle-mute">${audio.isMuted() ? "🔇 已靜音" : "🔊 開啟中"}</button>
        </div>
        <label class="field-row">主音量：<strong>${Math.round(audio.getVolume() * 100)}%</strong>
          <input type="range" min="0" max="100" step="5" value="${Math.round(audio.getVolume() * 100)}" data-audio-range="volume">
        </label>
      </div>

      <div class="section-title">戰利品自動過濾規則</div>
      <div class="toggle-list">
        <label class="toggle-row"><input type="checkbox" data-filter-key="autoSalvageNormal" ${f.autoSalvageNormal ? "checked" : ""}> 白裝自動拆解</label>
        <label class="toggle-row"><input type="checkbox" data-filter-key="autoSalvageMagic" ${f.autoSalvageMagic ? "checked" : ""}> 藍裝自動拆解</label>
        <label class="toggle-row"><input type="checkbox" data-filter-key="autoSalvageUnmatchedRare" ${f.autoSalvageUnmatchedRare ? "checked" : ""}> 未命中白名單的黃裝自動拆解</label>
        <label class="toggle-row"><input type="checkbox" data-filter-key="alwaysKeepMythic" ${f.alwaysKeepMythic ? "checked" : ""}> 神話裝永久保留</label>
      </div>
      <div class="info-card">
        <label class="field-row">黃裝詞條至少命中數：<strong>${f.rareMinMatches}</strong>
          <input type="range" min="0" max="3" step="1" value="${f.rareMinMatches}" data-filter-range="rareMinMatches">
        </label>
        <div class="muted-sm">黃裝詞條白名單：</div>
        <div class="chip-group">${affixChips}</div>
        <div class="muted-sm" style="margin-top:8px">黃裝神系技能白名單：</div>
        <div class="chip-group">${pantheonChips}</div>
        <button class="btn btn-sm btn-primary" style="margin-top:10px" data-action="run-bag-filter">立即依規則清理背包</button>
      </div>

      <div class="section-title">原生掛機設定</div>
      <div class="info-card">
        <label class="field-row">自動喝水血量門檻：<strong>${Math.round(b.potionHpThreshold * 100)}%</strong>
          <input type="range" min="15" max="90" step="5" value="${Math.round(b.potionHpThreshold * 100)}" data-bot-range="potionHpThreshold">
        </label>
        <label class="toggle-row"><input type="checkbox" data-bot-key="autoAdvanceEnabled" ${b.autoAdvanceEnabled ? "checked" : ""}> 通關自動接關 / 死亡自動重開</label>
        <label class="field-row">升級選技偏好神系：
          <select data-bot-select="preferredPantheon">
            ${data.maps.activePantheons.map((p) => `<option value="${escapeHtml(p.id)}" ${b.preferredPantheon === p.id ? "selected" : ""}>${escapeHtml(p.name)}</option>`).join("")}
          </select>
        </label>
      </div>
    `;
  }

  function renderForgeTab() {
    const data = appState.data;
    const persistent = appState.persistent;
    const allItems = [];
    for (const [slot, item] of Object.entries(persistent.equipped)) {
      if (item) allItems.push({ item, tag: `穿戴:${data.maps.slots.get(slot)?.name || slot}` });
    }
    for (const item of persistent.bag) allItems.push({ item, tag: "背包" });

    if (!appState.selectedForgeItemId || !forge.findItem(persistent, appState.selectedForgeItemId)) {
      appState.selectedForgeItemId = allItems[0]?.item.id || null;
      forge.cancelPending();
    }

    const selected = appState.selectedForgeItemId ? forge.findItem(persistent, appState.selectedForgeItemId)?.item : null;
    const pending = forge.getPending(performance.now());

    const pickerHtml =
      allItems.length === 0
        ? `<div class="muted-sm">目前無可重鑄裝備。</div>`
        : `<div class="forge-picker">${allItems
            .map(({ item, tag }) => {
              const rar = data.treasure.rarities[item.rarity];
              const isSel = item.id === appState.selectedForgeItemId;
              return `
                <button class="picker-chip ${isSel ? "selected" : ""}" style="--rc:${rar.color}" data-action="forge-select" data-item-id="${escapeHtml(item.id)}">
                  <span class="picker-top">${itemIconHtml(item, "mini-png")}<span style="color:${rar.color}">${escapeHtml(item.name)}</span></span>
                  <small>${escapeHtml(tag)} · iLvl ${item.ilvl}${item.corrupted ? " 🔒" : ""}</small>
                </button>
              `;
            })
            .join("")}</div>`;

    const buildRecipeCard = (mode) => {
      const recipe = data.forgeRules.recipes[mode];
      const check = selected ? forge.canForge(persistent, selected.id, mode, data) : { ok: false, reason: "請先選擇裝備" };
      const isPendingThis = pending && selected && pending.itemId === selected.id && pending.mode === mode;
      const costText = Object.entries(recipe.costs)
        .map(([cid, need]) => {
          const c = data.maps.currencies.get(cid);
          const have = persistent.currencies[cid] || 0;
          return `<span class="${have >= need ? "cost-ok" : "cost-bad"}">${escapeHtml(c?.shortName || cid)} ${have}/${need}</span>`;
        })
        .join(" ");
      const oddsHtml = mode === "hellforge" ? `<div class="odds-row">${recipe.outcomes.map((o) => `<span>${escapeHtml(o.label)} ${o.weight}%</span>`).join(" · ")}</div>` : "";
      return `
        <div class="info-card ${mode === "hellforge" ? "hellforge-card" : ""}">
          <div class="card-head"><strong>${escapeHtml(recipe.name)}</strong><span class="mini-tag">確認窗 ${Math.round(recipe.confirmWindowMs / 1000)}s</span></div>
          <p class="muted-sm">${escapeHtml(recipe.description)}</p>
          ${oddsHtml}
          <div class="cost-row">消耗：${costText}</div>
          ${!check.ok ? `<div class="warn-text">${escapeHtml(check.reason)}</div>` : ""}
          <button class="btn ${isPendingThis ? "btn-confirm-pulse" : mode === "hellforge" ? "btn-danger" : "btn-primary"}"
            data-action="forge-execute" data-mode="${mode}" ${!check.ok || forge.isBusy() ? "disabled" : ""}>
            ${isPendingThis ? `再次點擊確認 ${escapeHtml(recipe.shortName)} (${(pending.remainingMs / 1000).toFixed(1)}s)` : `執行 ${escapeHtml(recipe.shortName)}`}
          </button>
        </div>
      `;
    };

    const resultBanner = lastForgeResult
      ? `<div class="forge-result ${lastForgeResult.outcomeId === "fracture_brick" ? "bad" : lastForgeResult.outcomeId === "mythic_ascension" ? "mythic" : "ok"}"><strong>${escapeHtml(lastForgeResult.outcomeLabel)}</strong>：${escapeHtml(lastForgeResult.message)}</div>`
      : "";

    drawerBody.innerHTML = `
      <div class="currency-bar">${formatCurrenciesHtml(persistent.currencies)}</div>
      <div class="section-title">選擇目標裝備</div>
      ${pickerHtml}
      ${
        selected
          ? `<div class="item-card inspect-card" style="--rc:${data.treasure.rarities[selected.rarity].color}; --rbg:${data.treasure.rarities[selected.rarity].bg}">
              <div class="inspect-top">
                <div class="inspect-icon-frame" style="--rc:${data.treasure.rarities[selected.rarity].color}">${itemIconHtml(selected, "inspect-png")}</div>
                <div class="inspect-meta">
                  <div class="item-head"><strong>${escapeHtml(selected.name)} ${selected.corrupted ? "🔒" : ""}</strong><span>戰力 ${selected.powerScore}</span></div>
                  <div class="muted-sm">iLvl ${selected.ilvl} · ${escapeHtml(data.treasure.rarities[selected.rarity].label)}</div>
                </div>
              </div>
              ${renderItemStatsHtml(selected)}
            </div>`
          : ""
      }
      ${resultBanner}
      <div class="card-list">${buildRecipeCard("clean")}${buildRecipeCard("hellforge")}</div>
    `;
  }

  function renderAltarTab() {
    const data = appState.data;
    const persistent = appState.persistent;
    const gold = persistent.currencies.gold || 0;
    const totalSpent = getAltarTotalSpent(persistent, data);

    const cards = (data.vessels.altarUpgrades || [])
      .map((up) => {
        const rank = Math.min(up.maxRank, Math.max(0, Number(persistent.altarRanks?.[up.id]) || 0));
        const isMax = rank >= up.maxRank;
        const cost = isMax ? 0 : getAltarUpgradeCost(up, rank);
        const canBuy = !isMax && gold >= cost;
        const curBonus = formatStatValue(up.stat, up.perRank * rank, data);
        const nextBonus = formatStatValue(up.stat, up.perRank * Math.min(up.maxRank, rank + 1), data);
        const pct = (rank / up.maxRank) * 100;
        return `
          <div class="info-card altar-card ${isMax ? "maxed" : ""}">
            <div class="card-head">
              <strong>${escapeHtml(up.icon)} ${escapeHtml(up.name)}</strong>
              <span class="mini-tag">Lv.${rank} / ${up.maxRank}</span>
            </div>
            <div class="muted-sm">${escapeHtml(up.description)}</div>
            <div class="altar-bar"><div class="altar-fill" style="width:${pct}%"></div></div>
            <div class="altar-foot">
              <span class="altar-val">${isMax ? `已滿級（${curBonus}）` : `${curBonus} → <b>${nextBonus}</b>`}</span>
              <button class="btn btn-sm ${canBuy ? "btn-primary" : "btn-ghost"}" data-action="altar-buy" data-upgrade-id="${escapeHtml(up.id)}" ${canBuy ? "" : "disabled"}>
                ${isMax ? "MAX" : `◎ ${cost}`}
              </button>
            </div>
          </div>
        `;
      })
      .join("");

    drawerBody.innerHTML = `
      <div class="section-title-row">
        <span>神格祭壇（永久強化）</span>
        <button class="btn btn-sm btn-danger-ghost" data-action="altar-reset" ${totalSpent > 0 ? "" : "disabled"}>免費洗點 (+${totalSpent})</button>
      </div>
      <div class="currency-bar">${formatCurrenciesHtml(persistent.currencies)}</div>
      <div class="muted-sm" style="margin-bottom:8px">使用金幣永久強化凡人導體的基礎屬性，跨場次與存檔保留，隨時可 100% 全額退還重配。</div>
      <div class="card-list">${cards}</div>
    `;
  }

  function openSaveModal() {
    const jsonText = exportSaveJson(appState.persistent);
    saveModal.innerHTML = `
      <div class="modal-card bevel-panel wide">
        <div class="section-title-row">
          <h2>存檔匯出 / 匯入 (localStorage)</h2>
          <button class="btn btn-sm btn-ghost" data-action="close-save-modal">✕ 關閉</button>
        </div>
        <p class="muted-sm">支援舊版 v0.1 存檔自動升級相容，匯入時會保留或補齊神格祭壇與音效設定。</p>
        <textarea id="save-json-area" class="save-textarea" spellcheck="false">${escapeHtml(jsonText)}</textarea>
        <div class="modal-actions">
          <button class="btn btn-primary" data-action="download-save">下載 .json</button>
          <button class="btn btn-secondary" data-action="copy-save">複製 JSON</button>
          <button class="btn btn-secondary" data-action="import-save-text">從文字匯入</button>
          <label class="btn btn-ghost file-btn">選擇檔案匯入<input id="save-file-input" type="file" accept="application/json,.json" hidden></label>
          <button class="btn btn-danger-ghost" data-action="reset-save">重置存檔</button>
        </div>
      </div>
    `;
    saveModal.classList.add("open");
  }

  function closeSaveModal() {
    saveModal.classList.remove("open");
  }

  function renderAll(force = false) {
    const st = appState.state;
    titleOverlay.classList.toggle("active", st === "TITLE");
    hudOverlay.classList.toggle("active", st === "PLAYING");
    levelUpOverlay.classList.toggle("active", st === "LEVEL_UP");
    stageClearOverlay.classList.toggle("active", st === "STAGE_CLEAR");
    gameOverOverlay.classList.toggle("active", st === "GAME_OVER");
    townOverlay.classList.toggle("active", st === "TOWN");
    updateFabVisual();

    if (st === "TITLE") renderTitleView();
    if (st === "TOWN") renderTownView();
    if (st === "PLAYING") renderHud();
    if (st === "LEVEL_UP") renderLevelUp();
    if (st === "STAGE_CLEAR") renderStageClear();
    if (st === "GAME_OVER") renderGameOver();
    if (force || appState.drawerOpen) renderDrawer();
  }

  function tick(now) {
    const interval = appState.data.vessels.ui?.hudUpdateIntervalMs || 100;
    if (now - lastHudSyncAt >= interval) {
      lastHudSyncAt = now;
      if (appState.state === "PLAYING") renderHud();
      if (appState.state === "LEVEL_UP" && appState.persistent.bot.enabled) renderLevelUp();
      if (appState.state === "STAGE_CLEAR" && appState.persistent.bot.enabled) renderStageClear();
      if (appState.state === "GAME_OVER" && appState.persistent.bot.enabled) renderGameOver();

      if (appState.drawerOpen && appState.drawerTab === "forge") {
        const pending = forge.getPending(now);
        if (pending || lastForgePendingFlag) {
          lastForgePendingFlag = Boolean(pending);
          renderForgeTab();
        }
      }
    }
  }

  function bindEvents() {
    appRoot.addEventListener("click", (ev) => {
      const btn = ev.target.closest("[data-action]");
      if (!btn) return;
      const action = btn.dataset.action;

      if (action === "start-run") {
        appState.drawerOpen = false;
        handlers.onStartRun?.();
      } else if (action === "open-town" || action === "go-town") {
        appState.drawerOpen = false;
        handlers.onGoTown?.();
      } else if (action === "back-title") {
        appState.drawerOpen = false;
        handlers.onBackTitle?.();
      } else if (action === "toggle-fullscreen") {
        toggleFullscreen();
      } else if (action === "toggle-mute") {
        handlers.onToggleMute?.();
      } else if (action === "select-stage") {
        appState.persistent.selectedStageId = btn.dataset.stageId;
        handlers.onSave?.();
        renderTownView();
      } else if (action === "drink-potion") {
        handlers.onDrinkPotion?.();
      } else if (action === "pick-levelup") {
        handlers.onSelectLevelUp?.(Number(btn.dataset.index));
      } else if (action === "next-stage") {
        handlers.onNextStage?.();
      } else if (action === "restart-stage") {
        handlers.onRestartStage?.();
      } else if (action === "open-drawer") {
        appState.drawerTab = btn.dataset.tab || appState.drawerTab;
        appState.drawerOpen = true;
        renderDrawer();
      } else if (action === "close-drawer") {
        appState.drawerOpen = false;
        forge.cancelPending();
        renderDrawer();
      } else if (action === "switch-tab") {
        appState.drawerTab = btn.dataset.tab;
        if (appState.drawerTab !== "forge") forge.cancelPending();
        renderDrawer();
      } else if (action === "toggle-loadout-skill") {
        const sid = btn.dataset.skillId;
        const list = appState.persistent.loadoutSkills;
        const idx = list.indexOf(sid);
        if (idx !== -1) {
          if (list.length <= 1) showToast("至少需保留 1 招起手神力。", "warn");
          else list.splice(idx, 1);
        } else if (list.length >= appState.data.vessels.protagonist.maxSkillSlots) {
          showToast("神力槽已滿。", "warn");
        } else {
          list.push(sid);
        }
        handlers.onSave?.();
        renderSkillsTab();
      } else if (action === "inspect-item") {
        appState.selectedGearItemId = btn.dataset.itemId;
        renderGearTab();
      } else if (action === "equip-item") {
        const idx = appState.persistent.bag.findIndex((i) => i.id === btn.dataset.itemId);
        if (idx !== -1) {
          const item = appState.persistent.bag.splice(idx, 1)[0];
          const prev = appState.persistent.equipped[item.slot];
          appState.persistent.equipped[item.slot] = item;
          if (prev) appState.persistent.bag.unshift(prev);
          appState.selectedGearItemId = item.id;
          handlers.onStatsChanged?.();
          showToast(`已穿戴「${item.name}」。`, "info");
          if (appState.state === "TOWN") renderTownView();
          renderGearTab();
        }
      } else if (action === "unequip-item") {
        const slot = btn.dataset.slot;
        const prev = appState.persistent.equipped[slot];
        if (prev) {
          appState.persistent.equipped[slot] = null;
          appState.persistent.bag.unshift(prev);
          appState.selectedGearItemId = prev.id;
          handlers.onStatsChanged?.();
          if (appState.state === "TOWN") renderTownView();
          renderGearTab();
        }
      } else if (action === "auto-equip-best") {
        const res = autoEquipBestFromBag(appState.persistent, appState.data);
        if (res.changedCount > 0) {
          handlers.onStatsChanged?.();
          showToast(`已自動換上 ${res.changedCount} 件較強裝備！`, "info");
          if (appState.state === "TOWN") renderTownView();
        } else {
          showToast("目前穿戴皆已為背包最強裝備。", "info");
        }
        renderGearTab();
      } else if (action === "salvage-item") {
        const idx = appState.persistent.bag.findIndex((i) => i.id === btn.dataset.itemId);
        if (idx !== -1) {
          const item = appState.persistent.bag.splice(idx, 1)[0];
          salvageItemIntoPersistent(appState.persistent, item, appState.data);
          handlers.onSave?.();
          showToast(`已拆解「${item.name}」。`, "info");
          if (appState.state === "TOWN") renderTownView();
          renderGearTab();
        }
      } else if (action === "run-bag-filter") {
        const res = runFilterOnBag(appState.persistent, appState.data);
        handlers.onSave?.();
        showToast(`已拆解 ${res.salvagedCount} 件，保留 ${res.keptCount} 件。`, "info");
        if (appState.state === "TOWN") renderTownView();
        renderDrawer();
      } else if (action === "forge-pick") {
        appState.selectedForgeItemId = btn.dataset.itemId;
        appState.drawerTab = "forge";
        forge.cancelPending();
        lastForgeResult = null;
        renderDrawer();
      } else if (action === "forge-select") {
        appState.selectedForgeItemId = btn.dataset.itemId;
        forge.cancelPending();
        lastForgeResult = null;
        renderForgeTab();
      } else if (action === "forge-execute") {
        const mode = btn.dataset.mode;
        try {
          const res = forge.requestOrConfirm(appState.persistent, appState.selectedForgeItemId, mode, appState.data, performance.now());
          if (res.status === "CONFIRM_REQUIRED") {
            showToast(res.message, "warn");
          } else if (res.status === "SUCCESS") {
            lastForgeResult = res;
            audio?.playForge(res.outcomeId);
            if (res.outcomeId === "mythic_ascension") showMythicBanner(res.afterItem);
            showToast(res.message, res.outcomeId === "mythic_ascension" ? "mythic" : "info");
            handlers.onStatsChanged?.();
            if (appState.state === "TOWN") renderTownView();
          } else {
            showToast(res.message, "warn");
          }
        } catch (err) {
          showToast(`重鑄發生錯誤：${err.message}`, "warn");
        }
        renderForgeTab();
      } else if (action === "altar-buy") {
        const res = upgradeAltarRank(appState.persistent, btn.dataset.upgradeId, appState.data);
        if (res.ok) {
          audio?.playShrine();
          handlers.onStatsChanged?.();
          showToast(res.message, "info");
          if (appState.state === "TOWN") renderTownView();
        } else {
          showToast(res.message, "warn");
        }
        renderAltarTab();
      } else if (action === "altar-reset") {
        const res = resetAltarRanks(appState.persistent, appState.data);
        handlers.onStatsChanged?.();
        showToast(res.message, "warn");
        if (appState.state === "TOWN") renderTownView();
        renderAltarTab();
      } else if (action === "toggle-filter-affix") {
        const stat = btn.dataset.stat;
        const arr = appState.persistent.filter.rareAffixWhitelist;
        const idx = arr.indexOf(stat);
        if (idx !== -1) arr.splice(idx, 1);
        else arr.push(stat);
        handlers.onSave?.();
        renderFilterTab();
      } else if (action === "toggle-filter-pantheon") {
        const pId = btn.dataset.pantheon;
        const arr = appState.persistent.filter.rarePantheonSkillWhitelist;
        const idx = arr.indexOf(pId);
        if (idx !== -1) arr.splice(idx, 1);
        else arr.push(pId);
        handlers.onSave?.();
        renderFilterTab();
      } else if (action === "open-save-modal") {
        openSaveModal();
      } else if (action === "close-save-modal") {
        closeSaveModal();
      } else if (action === "download-save") {
        downloadSaveJson(appState.persistent);
        showToast("已下載存檔 JSON。", "info");
      } else if (action === "copy-save") {
        const ta = document.getElementById("save-json-area");
        if (ta) {
          ta.select();
          navigator.clipboard?.writeText(ta.value).then(
            () => showToast("已複製 JSON 至剪貼簿。", "info"),
            () => showToast("已選取文字，請手動複製。", "warn")
          );
        }
      } else if (action === "import-save-text") {
        const ta = document.getElementById("save-json-area");
        const res = handlers.onImportSave?.(ta?.value || "");
        if (res?.ok) {
          closeSaveModal();
          showToast("存檔匯入成功！", "info");
          renderAll(true);
        } else showToast(res?.error || "匯入失敗。", "warn");
      } else if (action === "reset-save") {
        handlers.onResetSave?.();
        closeSaveModal();
        showToast("已重置存檔。", "warn");
        renderAll(true);
      }
    });

    appRoot.addEventListener("change", (ev) => {
      const target = ev.target;
      if (target.dataset.filterKey) {
        appState.persistent.filter[target.dataset.filterKey] = target.checked;
        handlers.onSave?.();
      } else if (target.dataset.botKey) {
        appState.persistent.bot[target.dataset.botKey] = target.checked;
        handlers.onSave?.();
      } else if (target.dataset.botSelect) {
        appState.persistent.bot[target.dataset.botSelect] = target.value;
        handlers.onSave?.();
      } else if (target.id === "save-file-input" && target.files?.[0]) {
        const reader = new FileReader();
        reader.onload = () => {
          const res = handlers.onImportSave?.(String(reader.result || ""));
          if (res?.ok) {
            closeSaveModal();
            showToast("檔案匯入成功！", "info");
            renderAll(true);
          } else showToast(res?.error || "檔案匯入失敗。", "warn");
        };
        reader.readAsText(target.files[0]);
      }
    });

    appRoot.addEventListener("input", (ev) => {
      const target = ev.target;
      if (target.dataset.filterRange) {
        appState.persistent.filter[target.dataset.filterRange] = Number(target.value);
        handlers.onSave?.();
        renderFilterTab();
      } else if (target.dataset.botRange === "potionHpThreshold") {
        appState.persistent.bot.potionHpThreshold = Number(target.value) / 100;
        handlers.onSave?.();
        renderFilterTab();
      } else if (target.dataset.audioRange === "volume") {
        handlers.onSetVolume?.(Number(target.value) / 100);
        const labelStrong = target.parentElement?.querySelector("strong");
        if (labelStrong) labelStrong.textContent = `${target.value}%`;
      }
    });
  }

  initDraggableFab();
  bindEvents();

  return {
    renderAll,
    tick,
    showToast,
    showMythicBanner,
    applyFabPosition,
    updateFabVisual,
  };
}
