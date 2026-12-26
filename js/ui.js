/**
 * UI 與 HUD 控制器（v2.0 Phase 1）：
 * - 多角色名冊與 8 大文明血脈創建畫面（首期開放極北霜裔/玄洲道裔，其餘 6 族預覽鎖定）
 * - 城鎮永久 3 分支 × 3 層神格樹（模式 1：升級給點、協同加成、金幣洗點、裝備突破基礎上限 8）
 * - 10 格紙娃娃（含雙指環）＋ 共享倉庫切換 ＋ 未鑑定物品遮罩與免費一鍵神諭鑑定
 * - 硬派純顏色過濾器（白/灰[孔裝/虛質]/藍/黃 + 鎖定高階保障）
 * - 支援 fullscreenElement 切換與 localStorage 記憶座標的可拖曳浮動掛機按鈕
 */

import { runFilterOnBag, salvageItemIntoPersistent } from "./filter.js";
import { formatStatValue, getStatLabel, isGrayBaseItem, isHighTierItem, isSlotCompatible } from "./loot.js";
import {
  autoEquipBestFromBag,
  canInvestDivinityNode,
  computeHeroStats,
  computeItemComparison,
  findCompatibleEquipSlot,
  getActiveCharacter,
  getAltarTotalSpent,
  getAltarUpgradeCost,
  getCharXpToNext,
  getDivinityRespecCost,
  getEffectiveSkillParams,
  getInvestedPointsTotal,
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
  passive: "被動",
  heal: "祝福",
};

function getPatternLabel(skill) {
  if (!skill) return "";
  if (skill.nodeType === "passive" || skill.pattern === "passive") return "被動";
  if (skill.pattern === "orbit") return PATTERN_LABELS[`orbit_${skill.orbitLayer}`] || "環繞";
  return PATTERN_LABELS[skill.pattern] || skill.pattern || "";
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
  let selectedNewBloodlineId = appState.data.maps.activeBloodlines[0]?.id || "frostborn";
  let newCharNameDraft = "";

  function getChar() {
    return getActiveCharacter(appState.persistent);
  }

  function getShared() {
    return appState.persistent.shared;
  }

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

  function showMythicBanner(item, kind = "mythic") {
    if (!mythicBanner || !item) return;
    if (mythicTimer) clearTimeout(mythicTimer);
    const isSet = kind === "set" || item.rarity === "set";
    mythicBanner.classList.toggle("set-banner", isSet);
    const isUnid = item.identified === false;
    const dispName = isUnid ? `未鑑定${item.baseName}` : item.name;
    const iconHtml = itemIconHtml(item, "mb-icon");
    mythicBanner.innerHTML = `
      ${iconHtml}
      <div class="mb-text">
        <span class="mb-kicker">${isSet ? "SET PIECE ACQUIRED" : "MYTHIC RELIC ACQUIRED"}</span>
        <strong>${isSet ? "套裝降臨" : "神話降臨"}：${escapeHtml(dispName)}</strong>
      </div>
    `;
    mythicBanner.hidden = false;
    mythicBanner.classList.add("show");
    const ms = appState.data.vessels.ui?.mythicBannerMs || 4200;
    mythicTimer = setTimeout(() => {
      mythicBanner.classList.remove("show");
      setTimeout(() => {
        mythicBanner.hidden = true;
      }, 320);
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
    const on = Boolean(getShared().bot?.enabled);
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

  function getItemDisplaySprite(item) {
    if (!item) return null;
    if (item.identified === false) {
      return appState.data.maps.bases.get(item.baseId)?.sprite || item.sprite || null;
    }
    return item.sprite || appState.data.maps.bases.get(item.baseId)?.sprite || null;
  }

  function getItemDisplayName(item) {
    if (!item) return "";
    if (item.identified === false) {
      return `未鑑定 ${item.baseName}`;
    }
    return item.name;
  }

  function getItemRarityColor(item) {
    if (!item) return "#cbd5e1";
    if (isGrayBaseItem(item)) return "#9ca3af";
    return appState.data.treasure.rarities[item.rarity]?.color || "#cbd5e1";
  }

  function itemIconHtml(item, sizeClass = "") {
    const sprite = getItemDisplaySprite(item);
    const unidCls = item?.identified === false ? "is-unid-ico" : "";
    if (sprite) {
      return `<img class="item-png ${sizeClass} ${unidCls}" src="${escapeHtml(sprite)}" alt="${escapeHtml(getItemDisplayName(item))}" loading="lazy">`;
    }
    return `<span class="item-glyph ${sizeClass} ${unidCls}">${escapeHtml(item?.icon || "◈")}</span>`;
  }

  function socketPipsHtml(sockets) {
    const count = Math.max(0, Math.min(6, Number(sockets) || 0));
    if (count <= 0) return "";
    return `<span class="socket-pips" title="${count} 鑲孔">${'<i class="soc-dot"></i>'.repeat(count)}</span>`;
  }

  function formatCurrenciesHtml(currencyMap) {
    return appState.data.forgeRules.currencies
      .map(
        (c) =>
          `<span class="currency-pill" style="--cc:${c.color}" title="${escapeHtml(c.name)}">${escapeHtml(c.shortName)} <strong>${currencyMap[c.id] || 0}</strong></span>`
      )
      .join("");
  }

  function renderItemStatsHtml(item) {
    const data = appState.data;
    if (item.identified === false) {
      return `
        <div class="unid-panel">
          <div class="unid-title">？？？ 未鑑定裝備</div>
          <div class="muted-sm">詞條與神力隱藏中。點擊下方「鑑定此裝備」或回城一鍵「神諭鑑定」揭曉！</div>
        </div>
      `;
    }
    const lines = [];
    if (item.implicit) {
      const ethTag = item.ethereal ? ` <span class="eth-inline">虛質×1.5</span>` : "";
      lines.push(
        `<div class="stat-implicit">固有：${escapeHtml(getStatLabel(item.implicit.stat, data))} ${escapeHtml(formatStatValue(item.implicit.stat, item.implicit.value, data))}${ethTag}</div>`
      );
    }
    if ((item.sockets || 0) > 0) {
      const cubeNote = item.ethereal && item.canSocketCube === false ? "（虛質不可常規打孔）" : "";
      lines.push(`<div class="stat-socket">鑲孔：${item.sockets} / ${item.maxSockets || item.sockets}${cubeNote}</div>`);
    } else if (item.ethereal) {
      lines.push(`<div class="stat-socket eth-inline">虛質裝備：固有強化 1.5 倍、無耐久耗損、不可常規打孔</div>`);
    }

    for (const af of item.affixes || []) {
      const tag = af.pantheonTag
        ? ` <span class="pantheon-mini">${escapeHtml(data.maps.pantheons.get(af.pantheonTag)?.shortName || af.pantheonTag)}</span>`
        : "";
      let tierBadge = "";
      if (af.kind === "mythic") tierBadge = `<span class="tier-tag tier-m">暗</span>`;
      else if (af.kind === "set") tierBadge = `<span class="tier-tag tier-s">套</span>`;
      else if (af.tier === 0) tierBadge = `<span class="tier-tag tier-m0">頂</span>`;
      else if (af.tier > 0) tierBadge = `<span class="tier-tag">T${af.tier}</span>`;
      lines.push(
        `<div class="stat-affix">${tierBadge}${escapeHtml(getStatLabel(af.stat, data))} ${escapeHtml(formatStatValue(af.stat, af.value, data))}${tag}</div>`
      );
    }
    if (item.corruption) {
      lines.push(
        `<div class="stat-corrupt">侵蝕：${escapeHtml(getStatLabel(item.corruption.stat, data))} ${escapeHtml(formatStatValue(item.corruption.stat, item.corruption.value, data))}</div>`
      );
    }
    if (item.uniqueEffect?.label) {
      lines.push(`<div class="stat-unique">★ ${escapeHtml(item.uniqueEffect.label)}</div>`);
    }
    if (item.setId) {
      const setDef = data.maps.equipmentSets.get(item.setId);
      if (setDef) {
        const char = getChar();
        const equippedPieceIds = new Set(
          Object.values(char?.equipped || {})
            .filter((eq) => eq && eq.identified !== false && eq.setId === setDef.id)
            .map((eq) => eq.setPieceId)
        );
        const tiersHtml = (setDef.tierBonuses || [])
          .map(
            (tb) =>
              `<div class="${equippedPieceIds.size >= tb.pieces ? "set-tier-on" : "set-tier-off"}">${equippedPieceIds.size >= tb.pieces ? "●" : "○"} ${escapeHtml(tb.label)}：${escapeHtml(tb.description)}</div>`
          )
          .join("");
        lines.push(`
          <div class="stat-set-box">
            <div class="stat-set-title">${escapeHtml(setDef.name)}（${equippedPieceIds.size}/${setDef.pieces.length}）</div>
            ${tiersHtml}
          </div>
        `);
      }
    }
    if (item.flavor) {
      lines.push(`<div class="stat-flavor">「${escapeHtml(item.flavor)}」</div>`);
    }
    return lines.join("");
  }

  function renderTitleView() {
    const data = appState.data;
    const persistent = appState.persistent;
    const activeChar = getChar();
    const maxSlots = data.vessels.characterProgression?.maxCharacterSlots ?? 8;
    const canDelete = persistent.characters.length > 1;

    const rosterHtml = persistent.characters
      .map((c) => {
        const bl = data.maps.bloodlines.get(c.bloodlineId);
        const pDef = data.maps.pantheons.get(c.pantheonId);
        const isActive = activeChar?.id === c.id;
        const isPendingDel = appState.pendingDeleteCharId === c.id;
        return `
          <div class="roster-card ${isActive ? "active" : ""}" style="--bc:${bl?.haloColor || pDef?.color || "#d9a441"}">
            <button class="roster-select" data-action="switch-char" data-char-id="${escapeHtml(c.id)}">
              <div class="roster-avatar">
                <img src="${escapeHtml(bl?.sprite || data.vessels.protagonist.sprite || "")}" alt="${escapeHtml(c.name)}">
              </div>
              <div class="roster-info">
                <div class="roster-name-row">
                  <strong>${escapeHtml(c.name)}</strong>
                  <span class="lv-pill-sm">Lv.${c.level}</span>
                </div>
                <div class="roster-meta">
                  <span style="color:${pDef?.color || "#cbd5e1"}">${escapeHtml(pDef?.icon || "")} ${escapeHtml(bl?.name || c.bloodlineId)}</span>
                  ${c.unspentPoints > 0 ? `<span class="pts-dot">+${c.unspentPoints}點</span>` : ""}
                </div>
              </div>
            </button>
            <button class="btn-icon-del ${isPendingDel ? "confirm" : ""}"
              data-action="delete-char" data-char-id="${escapeHtml(c.id)}"
              ${canDelete ? "" : "disabled"}
              title="${canDelete ? (isPendingDel ? "再次點擊確認刪除" : "刪除角色") : "至少需保留 1 名角色"}">
              ${isPendingDel ? "確認?" : "✕"}
            </button>
          </div>
        `;
      })
      .join("");

    let createPanelHtml = "";
    if (appState.createCharOpen) {
      const bloodlineCards = data.vessels.bloodlines
        .map((bl) => {
          const pDef = data.maps.pantheons.get(bl.pantheonId);
          const isSel = selectedNewBloodlineId === bl.id && bl.enabled;
          if (!bl.enabled) {
            return `
              <div class="bl-card locked" style="--bc:${bl.haloColor || "#64748b"}">
                <div class="bl-head">
                  <span>${escapeHtml(pDef?.icon || "◈")} ${escapeHtml(bl.name)}</span>
                  <span class="tag-reserved">預留</span>
                </div>
                <div class="bl-sub">${escapeHtml(pDef?.name || "")} · ${escapeHtml(pDef?.archetype || "")}</div>
                <div class="bl-desc">${escapeHtml(bl.description)}</div>
              </div>
            `;
          }
          return `
            <button class="bl-card ${isSel ? "selected" : ""}" style="--bc:${bl.haloColor || "#38bdf8"}"
              data-action="pick-bloodline" data-bloodline-id="${escapeHtml(bl.id)}">
              <div class="bl-head">
                <strong>${escapeHtml(pDef?.icon || "◈")} ${escapeHtml(bl.name)}</strong>
                <span class="bl-active-tag">開放</span>
              </div>
              <div class="bl-sub" style="color:${pDef?.color || "#e2e8f0"}">${escapeHtml(pDef?.name || "")} · ${escapeHtml(pDef?.archetype || "")}</div>
              <div class="bl-desc">${escapeHtml(bl.description)}</div>
            </button>
          `;
        })
        .join("");

      const selBl = data.maps.bloodlines.get(selectedNewBloodlineId);
      createPanelHtml = `
        <div class="create-char-panel bevel-sub">
          <div class="section-title-row">
            <span>選擇文明血脈（八大神系）</span>
            <button class="btn btn-sm btn-ghost" data-action="toggle-create-char">收起</button>
          </div>
          <div class="bl-grid">${bloodlineCards}</div>
          <div class="create-char-foot">
            <input id="new-char-name" class="char-name-input" type="text" maxlength="14"
              placeholder="輸入角色名稱（留空預設 ${escapeHtml(selBl?.name || "")}・行者）"
              value="${escapeHtml(newCharNameDraft)}">
            <button class="btn btn-primary" data-action="create-char-submit">建立 ${escapeHtml(selBl?.name || "")} 角色</button>
          </div>
        </div>
      `;
    }

    const activeBl = activeChar ? data.maps.bloodlines.get(activeChar.bloodlineId) : null;
    const activeP = activeChar ? data.maps.pantheons.get(activeChar.pantheonId) : null;

    titleOverlay.innerHTML = `
      <div class="title-card bevel-panel v2-title">
        <div class="eyebrow">MYTHIC VESSEL SURVIVORS · v2.0</div>
        <h1>凡人降神倖存者</h1>
        <p class="subtitle">八大文明血脈與專屬三分支神格樹、10 格紙娃娃、未鑑定開獎、硬派純色過濾與跨角色共享倉庫。</p>

        <div class="roster-section">
          <div class="section-title-row">
            <span>降神名冊（${persistent.characters.length} / ${maxSlots}）</span>
            <button class="btn btn-sm ${appState.createCharOpen ? "btn-ghost" : "btn-secondary"}"
              data-action="toggle-create-char" ${persistent.characters.length >= maxSlots && !appState.createCharOpen ? "disabled" : ""}>
              ${appState.createCharOpen ? "✕ 取消建立" : "＋ 建立新角色"}
            </button>
          </div>
          <div class="roster-grid">${rosterHtml}</div>
          ${createPanelHtml}
        </div>

        <div class="title-actions">
          <button class="btn btn-primary btn-lg" data-action="start-run">
            ⚔ 以「${escapeHtml(activeChar?.name || "")}」出擊
          </button>
          <button class="btn btn-secondary btn-lg" data-action="open-town">
            🏛 城鎮 / 神格樹
          </button>
        </div>
        <div class="active-char-caption">
          當前：<span style="color:${activeP?.color || "#fde68a"}">${escapeHtml(activeBl?.name || "")}（${escapeHtml(activeP?.name || "")}）</span>
          · Lv.${activeChar?.level || 1}
          · 共享金幣 ◎ ${getShared().currencies.gold || 0}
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
    const shared = getShared();
    const char = getChar();
    if (!char) return;

    const bl = data.maps.bloodlines.get(char.bloodlineId);
    const pDef = data.maps.pantheons.get(char.pantheonId);
    const stats = computeHeroStats(persistent, null, data);
    const unlockedSet = new Set(char.unlockedStageIds);
    const clearedSet = new Set(char.clearedStageIds);
    const charXpNext = getCharXpToNext(char.level, data);
    const charXpPct = Math.max(0, Math.min(100, ((char.xp || 0) / Math.max(1, charXpNext)) * 100));
    const bagCap = data.vessels.characterProgression?.characterBagCapacity ?? data.vessels.progression.bagCapacity;
    const unidBagCount = char.bag.filter((i) => i && i.identified === false).length;
    const unidStashCount = shared.stash.filter((i) => i && i.identified === false).length;
    const totalUnid = unidBagCount + unidStashCount;

    const realmCards = data.realms.realms
      .map((realm) => {
        const rpDef = data.maps.pantheons.get(realm.pantheon);
        if (!realm.enabled) {
          return `
            <div class="realm-card reserved">
              <div class="realm-head">
                <span style="color:${rpDef?.color || "#94a3b8"}">${escapeHtml(rpDef?.icon || "✦")} ${escapeHtml(realm.name.replace("（預留）", ""))}</span>
                <span class="tag-reserved">預留神界</span>
              </div>
              <p class="muted-sm">${escapeHtml(rpDef?.description || "後續版本開放")}</p>
            </div>
          `;
        }
        const stageButtons = realm.stages
          .map((st) => {
            const isUnlocked = unlockedSet.has(st.id);
            const isCleared = clearedSet.has(st.id);
            const isSelected = char.selectedStageId === st.id;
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
          <div class="realm-card" style="--rc:${rpDef?.color || "#38bdf8"}">
            <div class="realm-head">
              <span>${escapeHtml(rpDef?.icon || "")} ${escapeHtml(realm.name)}</span>
              <span class="pantheon-mini">${escapeHtml(rpDef?.shortName || "")}</span>
            </div>
            <div class="stage-grid">${stageButtons}</div>
          </div>
        `;
      })
      .join("");

    const selectedStage = data.maps.stages.get(char.selectedStageId) || data.maps.stageOrder[0];

    townOverlay.innerHTML = `
      <div class="town-shell bevel-panel">
        <header class="town-header">
          <div class="town-hero-mini">
            <img class="town-portrait" style="border-color:${bl?.haloColor || "#d9a441"}" src="${escapeHtml(bl?.sprite || data.vessels.protagonist.sprite || "")}" alt="${escapeHtml(char.name)}">
            <div>
              <h2>
                ${escapeHtml(char.name)}
                <span class="town-bl-tag" style="color:${pDef?.color || "#fde68a"}">${escapeHtml(bl?.name || "")} · ${escapeHtml(pDef?.shortName || "")}</span>
              </h2>
              <div class="town-xp-row">
                <span class="lv-pill-sm">角色 Lv.${char.level}</span>
                <div class="town-xp-track"><div class="town-xp-fill" style="width:${charXpPct}%"></div></div>
                <span class="muted-sm">${char.xp || 0} / ${charXpNext}</span>
                ${
                  char.unspentPoints > 0
                    ? `<button class="pts-glow-btn" data-action="open-drawer" data-tab="tree">+${char.unspentPoints} 神格點</button>`
                    : ""
                }
              </div>
              <div class="muted-sm">
                HP ${stats.maxHp} · 護甲 ${stats.armor} · 傷害 ${formatStatValue("damagePct", stats.damagePct, data)} · 暴擊 ${formatStatValue("critChance", stats.critChance, data)} · 汲血 ${formatStatValue("lifeLeechPct", stats.lifeLeechPct, data)} · 擊回 ${Math.round(stats.lifeOnKill)} · MF ${formatStatValue("magicFind", stats.magicFind, data)}
              </div>
            </div>
          </div>
          <div class="currency-bar">${formatCurrenciesHtml(shared.currencies)}</div>
        </header>
        <div class="town-toolbar">
          <button class="btn btn-primary" data-action="start-run">⚔ 出擊：${escapeHtml(selectedStage?.name || "")}</button>
          <button class="btn btn-secondary" data-action="open-drawer" data-tab="tree">
            神格樹${char.unspentPoints > 0 ? ` <span class="badge-dot">+${char.unspentPoints}</span>` : ""}
          </button>
          <button class="btn btn-secondary" data-action="open-drawer" data-tab="gear">
            10格裝備/倉庫 (${char.bag.length}/${bagCap}｜倉${shared.stash.length})${totalUnid > 0 ? ` <span class="badge-unid">?${totalUnid}</span>` : ""}
          </button>
          <button class="btn btn-secondary" data-action="open-drawer" data-tab="forge">重鑄</button>
          <button class="btn btn-secondary" data-action="open-drawer" data-tab="altar">共享祭壇</button>
          <button class="btn btn-secondary" data-action="open-drawer" data-tab="filter">過濾/音效</button>
          <button class="btn btn-ghost" data-action="open-save-modal">存檔</button>
          <button class="btn btn-ghost" data-action="toggle-fullscreen">⛶ 全螢幕</button>
          <button class="btn btn-ghost" data-action="back-title">切換角色</button>
        </div>
        <div class="realm-grid">${realmCards}</div>
      </div>
    `;
    updateFullscreenButtons();
  }

  function renderHud() {
    const run = appState.run;
    const char = getChar();
    if (!run || !char) return;
    const hpPct = Math.max(0, Math.min(100, (run.player.hp / Math.max(1, run.heroStats.maxHp)) * 100));
    const xpPct = Math.max(0, Math.min(100, (run.xp / Math.max(1, run.xpToNext)) * 100));
    const remSec = Math.max(0, Math.ceil(run.stage.durationSeconds - run.elapsed));
    const boss = run.bossIdRef ? run.enemies.find((e) => e.id === run.bossIdRef) : null;

    const skillTiles = run.skills
      .map((s) => {
        const def = appState.data.maps.skills.get(s.id);
        if (!def) return "";
        const params = getEffectiveSkillParams(def, s.level, run.heroStats, appState.data, char.treeRanks);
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

    const setBadges = (run.heroStats.activeEquipmentSets || [])
      .filter((st) => st.unlockedTiers.length > 0)
      .map((st) => `<span class="res-pill set-pill" style="--rc:${st.color}">${escapeHtml(st.name.slice(0, 2))}${st.count}</span>`)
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
            <span class="lv-badge">局L${run.level}</span>
            <span class="lv-badge lv-char">角Lv.${char.level}</span>
            ${char.unspentPoints > 0 ? `<span class="pts-dot-hud">+${char.unspentPoints}點</span>` : ""}
            <div class="bar-track hp-track"><div class="bar-fill hp-fill" style="width:${hpPct}%"></div><span class="bar-text">${Math.round(run.player.hp)} / ${run.heroStats.maxHp}</span></div>
          </div>
          <div class="hud-mini-stats">
            <span>☠ ${run.kills}</span>
            <span class="gold-txt">◎ +${run.goldEarned}</span>
            ${run.unidentifiedFound > 0 ? `<span class="unid-hud">?${run.unidentifiedFound}</span>` : ""}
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
          <div class="skill-pill-row">${skillTiles}${resBadges}${setBadges}</div>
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
        const tag =
          c.type === "new" ? "新神力" :
          c.type === "upgrade" ? `Lv.${c.currentLevel} → ${c.nextLevel}` :
          "同系祝福";
        return `
          <button class="level-card" data-action="pick-levelup" data-index="${idx}" style="--lc:${c.color}">
            <div class="level-card-head">
              ${art}
              <span class="lvl-tag">${tag}</span>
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
        <h2>降神升級 局L${run.level}</h2>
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
          <div>擊殺 / 精英<strong>${run.kills} / ${run.elitesKilled}</strong></div>
          <div>角色經驗<strong>+${run.charXpEarned || 0}${run.charLevelsGained > 0 ? ` (↑${run.charLevelsGained})` : ""}</strong></div>
          <div>未鑑定獲得<strong>${run.unidentifiedFound || 0}</strong></div>
          <div>保留 / 拆解<strong>${run.itemsKept} / ${run.itemsSalvaged}</strong></div>
          <div>綠套裝掉落<strong class="set-txt">${run.setsFound || 0}</strong></div>
          <div>暗金神話<strong class="mythic-txt">${run.mythicsFound || 0}</strong></div>
        </div>
        <div class="currency-bar center">${formatCurrenciesHtml(run.currenciesEarned)}</div>
        <div class="modal-actions">
          ${nextStage ? `<button class="btn btn-primary" data-action="next-stage">下一關：${escapeHtml(nextStage.name)}</button>` : ""}
          <button class="btn btn-secondary" data-action="restart-stage">再刷此關</button>
          <button class="btn btn-ghost" data-action="go-town">回城鑑定/配點</button>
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
          <div>角色經驗<strong>+${run.charXpEarned || 0}${run.charLevelsGained > 0 ? ` (↑${run.charLevelsGained})` : ""}</strong></div>
          <div>保留 / 拆解<strong>${run.itemsKept} / ${run.itemsSalvaged}</strong></div>
          <div>未鑑定獲得<strong>${run.unidentifiedFound || 0}</strong></div>
          <div>綠裝 / 神話<strong>${run.setsFound || 0} / ${run.mythicsFound || 0}</strong></div>
        </div>
        <div class="modal-actions">
          <button class="btn btn-primary" data-action="restart-stage">立即重開</button>
          <button class="btn btn-secondary" data-action="go-town">回城鑑定/配點</button>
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
    if (appState.drawerTab === "tree" || appState.drawerTab === "skills") renderTreeTab();
    else if (appState.drawerTab === "gear") renderGearTab();
    else if (appState.drawerTab === "filter") renderFilterTab();
    else if (appState.drawerTab === "forge") renderForgeTab();
    else if (appState.drawerTab === "altar") renderAltarTab();
  }

  function renderTreeTab() {
    const data = appState.data;
    const persistent = appState.persistent;
    const shared = getShared();
    const char = getChar();
    if (!char) return;
    const pDef = data.maps.pantheons.get(char.pantheonId);
    const stats = computeHeroStats(persistent, appState.run, data);
    const gearSkillBonus = Math.max(0, stats.skillLevelsByPantheon[char.pantheonId] || 0);
    const invested = getInvestedPointsTotal(char);
    const respecCost = getDivinityRespecCost(char, data);
    const canRespec = invested > 0 && (shared.currencies.gold || 0) >= respecCost;
    const branches = data.maps.branchesByPantheon.get(char.pantheonId) || [];
    const pantheonNodes = data.maps.treeNodesByPantheon.get(char.pantheonId) || [];

    const branchCardsHtml = branches
      .map((br) => {
        const nodes = pantheonNodes
          .filter((n) => n.branchId === br.id)
          .sort((a, b) => (a.tier || 1) - (b.tier || 1));

        const nodeHtml = nodes
          .map((n) => {
            const baseRank = Math.max(0, Math.round(Number(char.treeRanks?.[n.id]) || 0));
            const maxRank = n.maxBaseRank ?? data.vessels.characterProgression?.maxNodeBaseRank ?? 8;
            const check = canInvestDivinityNode(char, n.id, data);
            const effRank = baseRank > 0 ? baseRank + gearSkillBonus : 0;
            const art = n.sprite
              ? `<img class="skill-card-png" src="${escapeHtml(n.sprite)}" alt="">`
              : `<span class="skill-card-ico">${escapeHtml(n.icon)}</span>`;

            let extraLines = "";
            if (n.synergyFrom?.nodeId) {
              const srcDef = data.maps.skills.get(n.synergyFrom.nodeId);
              const srcRank = Math.max(0, Number(char.treeRanks?.[n.synergyFrom.nodeId]) || 0);
              const pct = Math.round((n.synergyFrom.dmgPctPerRank || 0) * 100);
              extraLines += `<div class="tree-syn">協同：「${escapeHtml(srcDef?.name || "")}」每級 +${pct}%（目前 +${srcRank * pct}%）</div>`;
            }
            if (n.nodeType === "passive") {
              const bonusParts = [];
              for (const [k, v] of Object.entries(n.passiveBonuses || {})) {
                if (k === "pantheonDamageBonus" && v && typeof v === "object") {
                  for (const [pId, pctVal] of Object.entries(v)) {
                    const pName = data.maps.pantheons.get(pId)?.shortName || pId;
                    bonusParts.push(`${pName}傷害 +${Math.round(pctVal * 100)}%/級`);
                  }
                } else {
                  bonusParts.push(`${getStatLabel(k, data)} ${formatStatValue(k, v, data)}/級`);
                }
              }
              if (n.branchDmgPctPerRank) {
                bonusParts.push(`本支傷害 +${Math.round(n.branchDmgPctPerRank * 100)}%/級`);
              }
              extraLines += `<div class="tree-syn">效果：${escapeHtml(bonusParts.join("、"))}</div>`;
            }

            const rankDisplay =
              baseRank > 0 && gearSkillBonus > 0
                ? `Lv.${baseRank}/${maxRank} <span class="gear-plus-lvl">+${gearSkillBonus}</span>`
                : `Lv.${baseRank}/${maxRank}`;

            const prereqHint = !check.ok && baseRank < maxRank ? `<div class="tree-lock-note">${escapeHtml(check.reason)}</div>` : "";
            return `
              <div class="tree-node tier-${n.tier} ${baseRank > 0 ? "invested" : ""} ${n.nodeType === "passive" ? "is-passive" : ""}" style="--nc:${n.color || br.color}">
                <div class="tree-node-top">
                  <div class="title-with-ico">
                    ${art}
                    <div>
                      <strong>${escapeHtml(n.name)}</strong>
                      <div class="tree-node-meta">T${n.tier} · ${escapeHtml(getPatternLabel(n))} · 需 Lv.${n.reqCharLevel || 1}</div>
                    </div>
                  </div>
                  <div class="tree-node-ctrl">
                    <span class="tree-rank">${rankDisplay}</span>
                    <button class="btn btn-sm ${check.ok ? "btn-primary" : "btn-ghost"}"
                      data-action="invest-node" data-node-id="${escapeHtml(n.id)}" ${check.ok ? "" : "disabled"}>
                      +1
                    </button>
                  </div>
                </div>
                <p class="muted-sm">${escapeHtml(n.description)}</p>
                ${extraLines}
                ${effRank > maxRank ? `<div class="tree-break-cap">突破上限！目前有效 Lv.${effRank}</div>` : ""}
                ${prereqHint}
              </div>
            `;
          })
          .join(`<div class="tree-connector">↓</div>`);

        return `
          <div class="branch-card bevel-sub" style="--bc:${br.color}">
            <div class="branch-head">
              <strong>${escapeHtml(br.icon)} ${escapeHtml(br.name)}</strong>
              <span class="mini-tag" style="color:${br.color}">${escapeHtml(br.shortName)}</span>
            </div>
            <div class="muted-sm branch-desc">${escapeHtml(br.description)}</div>
            <div class="tree-stack">${nodeHtml}</div>
          </div>
        `;
      })
      .join("");

    const resonanceCards = stats.activeResonances
      .filter((r) => r.pantheon === char.pantheonId || r.stacks > 0)
      .map(
        (r) => `
          <div class="info-card" style="--ic:${r.color}">
            <div class="card-head"><strong>${escapeHtml(r.name)}</strong><span class="mini-tag">目前 ${r.stacks} 層</span></div>
            <div class="muted-sm">${escapeHtml(r.stackRule)}</div>
            <div class="res-list">${r.tiers.map((t) => `<div class="${r.stacks >= t.stacks ? "res-on" : "res-off"}">${r.stacks >= t.stacks ? "●" : "○"} ${escapeHtml(t.label)}：${escapeHtml(t.description)}</div>`).join("")}</div>
          </div>
        `
      )
      .join("");

    const lockedPantheons = data.pantheons.pantheons
      .filter((p) => !p.enabled)
      .map(
        (p) => `
          <div class="info-card reserved">
            <div class="card-head">
              <strong style="color:${p.color}">${escapeHtml(p.icon)} ${escapeHtml(p.name)}（${escapeHtml(p.bloodlineName)}）</strong>
              <span class="tag-reserved">預留</span>
            </div>
            <div class="muted-sm">${escapeHtml(p.archetype)} — ${escapeHtml(p.description)}</div>
          </div>
        `
      )
      .join("");

    drawerBody.innerHTML = `
      <div class="currency-bar">${formatCurrenciesHtml(shared.currencies)}</div>
      <div class="tree-summary bevel-sub">
        <div>
          <strong style="color:${pDef?.color || "#fde68a"}">${escapeHtml(pDef?.icon || "")} ${escapeHtml(pDef?.name || "")}神格樹</strong>
          <div class="muted-sm">角色 Lv.${char.level} · 已投 ${invested} 點 · 裝備技能加成 +${gearSkillBonus}（可突破基礎上限 8）</div>
        </div>
        <div class="tree-summary-right">
          <div class="pts-pill ${char.unspentPoints > 0 ? "glow" : ""}">可用：<strong>${char.unspentPoints}</strong> 點</div>
          <button class="btn btn-sm btn-danger-ghost" data-action="respec-tree" ${canRespec ? "" : "disabled"}>
            洗點 ◎ ${respecCost}
          </button>
        </div>
      </div>
      <div class="branch-list">${branchCardsHtml}</div>
      <div class="section-title">神系共鳴</div>
      <div class="card-list">${resonanceCards}</div>
      <div class="section-title">其餘六大神系（後續開放）</div>
      <div class="card-list">${lockedPantheons}</div>
    `;
  }

  function findAnyItem(itemId) {
    if (!itemId) return null;
    const char = getChar();
    const shared = getShared();
    if (char) {
      for (const [slot, eq] of Object.entries(char.equipped || {})) {
        if (eq && eq.id === itemId) return { item: eq, location: "equipped", slot };
      }
      const bagItem = char.bag.find((i) => i && i.id === itemId);
      if (bagItem) return { item: bagItem, location: "bag", slot: bagItem.slot };
    }
    const stashItem = (shared?.stash || []).find((i) => i && i.id === itemId);
    if (stashItem) return { item: stashItem, location: "stash", slot: stashItem.slot };
    return null;
  }

  function renderGearTab() {
    const data = appState.data;
    const persistent = appState.persistent;
    const shared = getShared();
    const char = getChar();
    if (!char) return;
    const bl = data.maps.bloodlines.get(char.bloodlineId);
    const stats = computeHeroStats(persistent, appState.run, data);

    const activeList = appState.inventoryMode === "stash" ? shared.stash : char.bag;
    const bagCap = data.vessels.characterProgression?.characterBagCapacity ?? data.vessels.progression.bagCapacity;
    const stashCap = data.vessels.characterProgression?.sharedStashCapacity ?? 60;
    const unidInCurrent = activeList.filter((i) => i && i.identified === false).length;

    if (!appState.selectedGearItemId || !findAnyItem(appState.selectedGearItemId)) {
      appState.selectedGearItemId = activeList[0]?.id || char.bag[0]?.id || Object.values(char.equipped).find(Boolean)?.id || null;
    }
    const inspected = findAnyItem(appState.selectedGearItemId);

    const leftSlots = data.vessels.equipmentSlots.filter((s) => s.side === "left");
    const rightSlots = data.vessels.equipmentSlots.filter((s) => s.side === "right");

    const buildSlotCell = (slotDef) => {
      const item = char.equipped[slotDef.id];
      if (!item) {
        return `<button class="pd-slot empty" type="button" disabled title="${escapeHtml(slotDef.name)}"><span class="pd-slot-lbl">${escapeHtml(slotDef.name)}</span></button>`;
      }
      const rc = getItemRarityColor(item);
      const isSel = appState.selectedGearItemId === item.id;
      const cls = [
        "pd-slot",
        "filled",
        isSel ? "sel" : "",
        item.ethereal ? "is-ethereal" : "",
      ].filter(Boolean).join(" ");
      return `
        <button class="${cls}" style="--rc:${rc}" data-action="inspect-item" data-item-id="${escapeHtml(item.id)}" title="${escapeHtml(getItemDisplayName(item))}">
          ${itemIconHtml(item, "pd-png")}
          ${socketPipsHtml(item.sockets)}
          <span class="pd-ilvl">${item.ilvl}</span>
          ${item.corrupted ? `<span class="pd-lock">🔒</span>` : ""}
        </button>
      `;
    };

    const activeSetsMini = (stats.activeEquipmentSets || [])
      .filter((st) => st.unlockedTiers.length > 0)
      .map((st) => `<span class="pd-set-badge">${escapeHtml(st.name)} (${st.count})</span>`)
      .join("");

    const paperDollHtml = `
      <div class="paper-doll pd-10 bevel-sub">
        <div class="pd-col">${leftSlots.map(buildSlotCell).join("")}</div>
        <div class="pd-center">
          <img class="pd-portrait" style="filter:drop-shadow(0 0 12px ${bl?.haloColor || "#eab308"}66)" src="${escapeHtml(bl?.sprite || data.vessels.protagonist.sprite || "")}" alt="${escapeHtml(char.name)}">
          <div class="pd-char-sub">${escapeHtml(bl?.name || "")} · Lv.${char.level}</div>
          <div class="pd-stats-mini">
            <span>HP <b>${stats.maxHp}</b></span>
            <span>護甲 <b>${stats.armor}</b></span>
            <span>傷害 <b>${formatStatValue("damagePct", stats.damagePct, data)}</b></span>
            <span>暴擊 <b>${formatStatValue("critChance", stats.critChance, data)}</b></span>
            <span>CDR <b>${formatStatValue("cooldownReduction", stats.cooldownReduction, data)}</b></span>
            <span>MF <b>${formatStatValue("magicFind", stats.magicFind, data)}</b></span>
            <span>汲血 <b>${formatStatValue("lifeLeechPct", stats.lifeLeechPct, data)}</b></span>
            <span>擊回 <b>${Math.round(stats.lifeOnKill)}</b></span>
            ${stats.allSkillLevel > 0 ? `<span class="all-sk-mini">全技 <b>+${stats.allSkillLevel}</b></span>` : ""}
          </div>
          ${activeSetsMini ? `<div class="pd-set-strip">${activeSetsMini}</div>` : ""}
        </div>
        <div class="pd-col">${rightSlots.map(buildSlotCell).join("")}</div>
      </div>
    `;

    let inspectHtml = "";
    if (inspected) {
      const { item, location, slot } = inspected;
      const isUnid = item.identified === false;
      const equipped = location === "equipped";
      const inStash = location === "stash";
      const rc = getItemRarityColor(item);
      const rbg = data.treasure.rarities[item.rarity]?.bg || "rgba(15,23,42,0.85)";
      const rarLabel = isGrayBaseItem(item) ? "灰底材" : data.treasure.rarities[item.rarity]?.label || item.rarity;
      const slotName = data.maps.slots.get(slot)?.name || (item.slot === "ring" ? "指環" : item.slot);
      const isRing = item.slot === "ring";

      let diffHtml = "";
      if (!equipped && !isUnid) {
        const cmpSlot = findCompatibleEquipSlot(char.equipped, item.slot, data);
        const currentInSlot = cmpSlot ? char.equipped[cmpSlot] : null;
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
        const cmpLabel = isRing ? (cmpSlot === "ring2" ? "右環" : "左環") : data.maps.slots.get(cmpSlot)?.name || "";
        diffHtml = `
          <div class="compare-box">
            <div class="compare-head">與「${escapeHtml(cmpLabel)}：${escapeHtml(currentInSlot ? currentInSlot.name : "空欄位")}」比較：<strong class="${pCls}">${pSym} 戰力</strong></div>
            ${lines ? `<div class="compare-grid">${lines}</div>` : ""}
          </div>
        `;
      }

      let actionButtons = "";
      if (equipped) {
        actionButtons += `<button class="btn btn-sm btn-secondary" data-action="unequip-item" data-slot="${escapeHtml(slot)}">卸下</button>`;
        actionButtons += `<button class="btn btn-sm btn-ghost" data-action="forge-pick" data-item-id="${escapeHtml(item.id)}" ${isUnid ? "disabled" : ""}>重鑄</button>`;
      } else {
        if (isUnid) {
          actionButtons += `<button class="btn btn-sm btn-primary" data-action="identify-item" data-item-id="${escapeHtml(item.id)}">✦ 鑑定此裝備</button>`;
        } else if (!inStash) {
          if (isRing) {
            actionButtons += `<button class="btn btn-sm btn-primary" data-action="equip-item" data-item-id="${escapeHtml(item.id)}" data-target-slot="ring1">穿左環</button>`;
            actionButtons += `<button class="btn btn-sm btn-primary" data-action="equip-item" data-item-id="${escapeHtml(item.id)}" data-target-slot="ring2">穿右環</button>`;
          } else {
            actionButtons += `<button class="btn btn-sm btn-primary" data-action="equip-item" data-item-id="${escapeHtml(item.id)}">穿戴</button>`;
          }
        }
        if (inStash) {
          actionButtons += `<button class="btn btn-sm btn-secondary" data-action="move-to-bag" data-item-id="${escapeHtml(item.id)}">取回背包</button>`;
        } else {
          actionButtons += `<button class="btn btn-sm btn-secondary" data-action="move-to-stash" data-item-id="${escapeHtml(item.id)}">存入共享倉</button>`;
          actionButtons += `<button class="btn btn-sm btn-ghost" data-action="forge-pick" data-item-id="${escapeHtml(item.id)}" ${isUnid ? "disabled" : ""}>重鑄</button>`;
        }
        actionButtons += `<button class="btn btn-sm btn-danger-ghost" data-action="salvage-item" data-item-id="${escapeHtml(item.id)}" data-location="${escapeHtml(location)}">拆解</button>`;
      }

      inspectHtml = `
        <div class="item-card inspect-card ${item.ethereal ? "is-ethereal" : ""} ${isUnid ? "is-unid-card" : ""}" style="--rc:${rc}; --rbg:${rbg}">
          <div class="inspect-top">
            <div class="inspect-icon-frame" style="--rc:${rc}">${itemIconHtml(item, "inspect-png")}</div>
            <div class="inspect-meta">
              <div class="item-head">
                <strong style="color:${rc}">${escapeHtml(getItemDisplayName(item))} ${item.corrupted ? "🔒" : ""}</strong>
                <span class="rarity-tag" style="color:${rc}">${escapeHtml(rarLabel)}</span>
              </div>
              <div class="muted-sm">
                <span class="tier-pill">${escapeHtml(item.tierLabel || "凡品")}</span>
                ${item.ethereal ? `<span class="eth-pill">虛質</span>` : ""}
                ${(item.sockets || 0) > 0 ? `<span class="soc-pill">${item.sockets}孔</span>` : ""}
                ${escapeHtml(slotName)} · iLvl ${item.ilvl} · 需 Lv.${item.reqLevel || 1} · 戰力 <b>${isUnid ? "？" : item.powerScore}</b>${equipped ? " · 已穿戴" : inStash ? " · 共享倉" : ""}
              </div>
            </div>
          </div>
          ${renderItemStatsHtml(item)}
          ${diffHtml}
          <div class="item-actions">${actionButtons}</div>
        </div>
      `;
    }

    const gridHtml =
      activeList.length === 0
        ? `<div class="muted-sm">${appState.inventoryMode === "stash" ? "共享倉庫目前為空。可將角色裝備存入此處跨分身通用。" : "背包目前為空。出擊擊殺魔物或哥布林即可獲取戰利品。"}</div>`
        : `<div class="bag-grid">${activeList
            .map((item) => {
              const rc = getItemRarityColor(item);
              const isUnid = item.identified === false;
              let isUpgrade = false;
              if (!isUnid && appState.inventoryMode === "bag") {
                const slots = data.vessels.equipmentSlots.filter((s) => isSlotCompatible(item.slot, s.id));
                isUpgrade = slots.some((s) => (item.powerScore || 0) > (char.equipped[s.id]?.powerScore ?? -1));
              }
              const isSel = appState.selectedGearItemId === item.id;
              const cls = [
                "bag-cell",
                isSel ? "sel" : "",
                isUnid ? "is-unid" : "",
                item.ethereal ? "is-ethereal" : "",
              ].filter(Boolean).join(" ");
              return `
                <button class="${cls}" style="--rc:${rc}" data-action="inspect-item" data-item-id="${escapeHtml(item.id)}" title="${escapeHtml(getItemDisplayName(item))}">
                  ${itemIconHtml(item, "bag-png")}
                  ${socketPipsHtml(item.sockets)}
                  <span class="bag-pwr">${isUnid ? "？" : item.powerScore}</span>
                  ${isUnid ? `<span class="bag-unid-badge">?</span>` : isUpgrade ? `<span class="bag-up">▲</span>` : ""}
                  ${item.corrupted ? `<span class="bag-lock">🔒</span>` : ""}
                </button>
              `;
            })
            .join("")}</div>`;

    drawerBody.innerHTML = `
      <div class="currency-bar">${formatCurrenciesHtml(shared.currencies)}</div>
      ${paperDollHtml}
      ${inspectHtml}
      <div class="inv-toggle-bar">
        <button class="inv-tab ${appState.inventoryMode === "bag" ? "active" : ""}" data-action="switch-inv-mode" data-mode="bag">
          角色背包 (${char.bag.length}/${bagCap})
        </button>
        <button class="inv-tab ${appState.inventoryMode === "stash" ? "active" : ""}" data-action="switch-inv-mode" data-mode="stash">
          共享倉庫 (${shared.stash.length}/${stashCap})
        </button>
      </div>
      <div class="inv-action-row">
        <button class="btn btn-sm ${unidInCurrent > 0 ? "btn-primary" : "btn-ghost"}" data-action="identify-all" ${unidInCurrent > 0 ? "" : "disabled"}>
          ✦ 神諭鑑定 (${unidInCurrent})
        </button>
        ${
          appState.inventoryMode === "bag"
            ? `<button class="btn btn-sm btn-secondary" data-action="auto-equip-best">一鍵最佳</button>
               <button class="btn btn-sm btn-secondary" data-action="run-bag-filter">清理</button>`
            : `<span class="muted-sm">所有分身皆可存取</span>`
        }
      </div>
      ${gridHtml}
    `;
  }

  function renderFilterTab() {
    const data = appState.data;
    const shared = getShared();
    const f = shared.filter;
    const b = shared.bot;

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

      <div class="section-title">硬派純顏色過濾器（帳號共享）</div>
      <div class="info-card">
        <div class="toggle-list">
          <label class="toggle-row"><input type="checkbox" data-filter-key="autoSalvageWhite" ${f.autoSalvageWhite ? "checked" : ""}> <span style="color:#cbd5e1">白底凡品</span> 自動拆解</label>
          <label class="toggle-row"><input type="checkbox" data-filter-key="autoSalvageGray" ${f.autoSalvageGray ? "checked" : ""}> <span style="color:#9ca3af">灰底（有孔 / 虛質底材）</span> 自動拆解</label>
          <label class="toggle-row"><input type="checkbox" data-filter-key="autoSalvageMagic" ${f.autoSalvageMagic ? "checked" : ""}> <span style="color:#60a5fa">秘法藍裝</span> 自動拆解</label>
          <label class="toggle-row"><input type="checkbox" data-filter-key="autoSalvageRare" ${f.autoSalvageRare ? "checked" : ""}> <span style="color:#facc15">珍稀黃裝</span> 自動拆解</label>
        </div>
        <div class="locked-protection-box">
          🔒 <strong>高階保障（永久鎖定開啟）</strong>
          <div class="muted-sm">綠套裝（神系套裝）、暗金神話、鍛造手工橙裝永不自動拆解。</div>
        </div>
        <p class="filter-philosophy muted-sm">
          設計原則：本過濾器<strong>不提供詞綴或神系技能白名單過濾</strong>，以保留回城「神諭鑑定」後親手掃貨挑極品藍裝／黃裝的開獎樂趣。
        </p>
        <button class="btn btn-sm btn-primary" style="margin-top:8px" data-action="run-bag-filter">立即依顏色規則清理角色背包</button>
      </div>

      <div class="section-title">原生掛機設定（帳號共享）</div>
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
    const shared = getShared();
    const char = getChar();
    if (!char) return;

    const allItems = [];
    for (const [slot, item] of Object.entries(char.equipped || {})) {
      if (item) allItems.push({ item, tag: `穿戴:${data.maps.slots.get(slot)?.name || slot}` });
    }
    for (const item of char.bag) allItems.push({ item, tag: "背包" });

    if (!appState.selectedForgeItemId || !forge.findItem(persistent, appState.selectedForgeItemId)) {
      appState.selectedForgeItemId = allItems[0]?.item.id || null;
      forge.cancelPending();
    }

    const selected = appState.selectedForgeItemId ? forge.findItem(persistent, appState.selectedForgeItemId)?.item : null;
    const pending = forge.getPending(performance.now());

    const pickerHtml =
      allItems.length === 0
        ? `<div class="muted-sm">目前角色身上與背包無可重鑄裝備（倉庫裝備需先取回背包）。</div>`
        : `<div class="forge-picker">${allItems
            .map(({ item, tag }) => {
              const rc = getItemRarityColor(item);
              const isSel = item.id === appState.selectedForgeItemId;
              const isUnid = item.identified === false;
              return `
                <button class="picker-chip ${isSel ? "selected" : ""} ${isUnid ? "is-unid" : ""}" style="--rc:${rc}" data-action="forge-select" data-item-id="${escapeHtml(item.id)}">
                  <span class="picker-top">${itemIconHtml(item, "mini-png")}<span style="color:${rc}">${escapeHtml(getItemDisplayName(item))}</span></span>
                  <small>${escapeHtml(tag)} · iLvl ${item.ilvl}${item.ethereal ? " · 虛質" : ""}${item.corrupted ? " 🔒" : ""}${isUnid ? " · 未鑑定" : ""}</small>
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
          const have = shared.currencies[cid] || 0;
          return `<span class="${have >= need ? "cost-ok" : "cost-bad"}">${escapeHtml(c?.shortName || cid)} ${have}/${need}</span>`;
        })
        .join(" ");
      const oddsHtml =
        mode === "hellforge"
          ? `<div class="odds-row">${recipe.outcomes.map((o) => `<span>${escapeHtml(o.label)} ${o.weight}%</span>`).join(" · ")}</div>`
          : "";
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
      <div class="currency-bar">${formatCurrenciesHtml(shared.currencies)}</div>
      <div class="section-title">選擇目標裝備（目前角色）</div>
      ${pickerHtml}
      ${
        selected
          ? `<div class="item-card inspect-card ${selected.ethereal ? "is-ethereal" : ""}" style="--rc:${getItemRarityColor(selected)}; --rbg:${data.treasure.rarities[selected.rarity].bg}">
              <div class="inspect-top">
                <div class="inspect-icon-frame" style="--rc:${getItemRarityColor(selected)}">${itemIconHtml(selected, "inspect-png")}</div>
                <div class="inspect-meta">
                  <div class="item-head"><strong style="color:${getItemRarityColor(selected)}">${escapeHtml(getItemDisplayName(selected))} ${selected.corrupted ? "🔒" : ""}</strong><span>戰力 ${selected.identified === false ? "？" : selected.powerScore}</span></div>
                  <div class="muted-sm">iLvl ${selected.ilvl} · ${escapeHtml(selected.tierLabel || "凡品")} · ${escapeHtml(data.treasure.rarities[selected.rarity].label)}</div>
                </div>
              </div>
              ${renderItemStatsHtml(selected)}
              ${selected.identified === false ? `<div class="item-actions"><button class="btn btn-sm btn-primary" data-action="identify-item" data-item-id="${escapeHtml(selected.id)}">✦ 鑑定此裝備</button></div>` : ""}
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
    const shared = getShared();
    const gold = shared.currencies.gold || 0;
    const totalSpent = getAltarTotalSpent(persistent, data);

    const cards = (data.vessels.altarUpgrades || [])
      .map((up) => {
        const rank = Math.min(up.maxRank, Math.max(0, Number(shared.altarRanks?.[up.id]) || 0));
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
        <span>共享神格祭壇（帳號共通）</span>
        <button class="btn btn-sm btn-danger-ghost" data-action="altar-reset" ${totalSpent > 0 ? "" : "disabled"}>免費洗點 (+${totalSpent})</button>
      </div>
      <div class="currency-bar">${formatCurrenciesHtml(shared.currencies)}</div>
      <div class="muted-sm" style="margin-bottom:8px">使用帳號共享金幣永久強化所有文明血脈分身的基礎屬性，隨時可 100% 全額退還重配。</div>
      <div class="card-list">${cards}</div>
    `;
  }

  function openSaveModal() {
    const jsonText = exportSaveJson(appState.persistent);
    saveModal.innerHTML = `
      <div class="modal-card bevel-panel wide">
        <div class="section-title-row">
          <h2>存檔匯出 / 匯入 (v2.0)</h2>
          <button class="btn btn-sm btn-ghost" data-action="close-save-modal">✕ 關閉</button>
        </div>
        <p class="muted-sm">支援 v1.0 舊版存檔自動無痛遷移至 v2.0（原角色轉為極北霜裔分身、舊背包轉入共享倉庫並標記已鑑定）。</p>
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
      const botOn = Boolean(getShared().bot?.enabled);
      if (appState.state === "PLAYING") renderHud();
      if (appState.state === "LEVEL_UP" && botOn) renderLevelUp();
      if (appState.state === "STAGE_CLEAR" && botOn) renderStageClear();
      if (appState.state === "GAME_OVER" && botOn) renderGameOver();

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
      } else if (action === "toggle-create-char") {
        appState.createCharOpen = !appState.createCharOpen;
        appState.pendingDeleteCharId = null;
        renderTitleView();
      } else if (action === "pick-bloodline") {
        selectedNewBloodlineId = btn.dataset.bloodlineId;
        renderTitleView();
      } else if (action === "create-char-submit") {
        const nameInput = document.getElementById("new-char-name");
        const nm = nameInput ? nameInput.value : newCharNameDraft;
        const res = handlers.onCreateCharacter?.(selectedNewBloodlineId, nm);
        if (res?.ok) {
          newCharNameDraft = "";
          showToast(res.message, "mythic");
          renderAll(true);
        } else {
          showToast(res?.message || "建立角色失敗。", "warn");
        }
      } else if (action === "switch-char") {
        const res = handlers.onSwitchCharacter?.(btn.dataset.charId);
        if (res?.ok) {
          showToast(res.message, "info");
          renderAll(true);
        }
      } else if (action === "delete-char") {
        const cid = btn.dataset.charId;
        if (appState.pendingDeleteCharId !== cid) {
          appState.pendingDeleteCharId = cid;
          showToast("再次點擊確認刪除此角色（共享倉庫保留）。", "warn");
          renderTitleView();
          return;
        }
        const res = handlers.onDeleteCharacter?.(cid);
        if (res?.ok) {
          showToast(res.message, "warn");
          renderAll(true);
        } else {
          showToast(res?.message || "刪除失敗。", "warn");
        }
      } else if (action === "select-stage") {
        const char = getChar();
        if (char) {
          char.selectedStageId = btn.dataset.stageId;
          handlers.onSave?.();
          renderTownView();
        }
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
        if (appState.drawerTab === "skills") appState.drawerTab = "tree";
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
      } else if (action === "invest-node") {
        const res = handlers.onInvestNode?.(btn.dataset.nodeId);
        if (res?.ok) {
          showToast(res.message, "info");
          if (appState.state === "TOWN") renderTownView();
          renderTreeTab();
        } else {
          showToast(res?.message || "無法配置神格點。", "warn");
        }
      } else if (action === "respec-tree") {
        const res = handlers.onRespecTree?.();
        if (res?.ok) {
          showToast(res.message, "warn");
          if (appState.state === "TOWN") renderTownView();
          renderTreeTab();
        } else {
          showToast(res?.message || "洗點失敗。", "warn");
        }
      } else if (action === "switch-inv-mode") {
        appState.inventoryMode = btn.dataset.mode === "stash" ? "stash" : "bag";
        renderGearTab();
      } else if (action === "inspect-item") {
        appState.selectedGearItemId = btn.dataset.itemId;
        renderGearTab();
      } else if (action === "identify-item") {
        const found = findAnyItem(btn.dataset.itemId);
        if (found?.item && handlers.onIdentifyItem?.(found.item)) {
          showToast(`神諭鑑定完成：「${found.item.name}」！`, isHighTierItem(found.item) ? "mythic" : "info");
          if (appState.state === "TOWN") renderTownView();
          renderDrawer();
        }
      } else if (action === "identify-all") {
        const res = handlers.onIdentifyAll?.();
        if (res?.count > 0) {
          showToast(`神諭鑑定完成，共揭曉 ${res.count} 件裝備！`, "mythic");
          if (appState.state === "TOWN") renderTownView();
          renderGearTab();
        } else {
          showToast("目前沒有未鑑定裝備。", "info");
        }
      } else if (action === "equip-item") {
        const char = getChar();
        if (!char) return;
        const idx = char.bag.findIndex((i) => i.id === btn.dataset.itemId);
        if (idx === -1) return;
        const candidate = char.bag[idx];
        if (candidate.identified === false) {
          showToast("請先執行「神諭鑑定」後再穿戴。", "warn");
          return;
        }
        const requestedSlot = btn.dataset.targetSlot;
        const targetSlot =
          requestedSlot && isSlotCompatible(candidate.slot, requestedSlot)
            ? requestedSlot
            : findCompatibleEquipSlot(char.equipped, candidate.slot, appState.data);
        if (!targetSlot) {
          showToast("找不到相容的裝備槽位。", "warn");
          return;
        }
        char.bag.splice(idx, 1);
        const prev = char.equipped[targetSlot];
        char.equipped[targetSlot] = candidate;
        if (prev) char.bag.unshift(prev);
        appState.selectedGearItemId = candidate.id;
        handlers.onStatsChanged?.();
        showToast(`已穿戴「${candidate.name}」。`, "info");
        if (appState.state === "TOWN") renderTownView();
        renderGearTab();
      } else if (action === "unequip-item") {
        const char = getChar();
        if (!char) return;
        const slot = btn.dataset.slot;
        const prev = char.equipped[slot];
        if (prev) {
          char.equipped[slot] = null;
          char.bag.unshift(prev);
          appState.selectedGearItemId = prev.id;
          handlers.onStatsChanged?.();
          if (appState.state === "TOWN") renderTownView();
          renderGearTab();
        }
      } else if (action === "move-to-stash") {
        const res = handlers.onMoveToStash?.(btn.dataset.itemId);
        if (res?.ok) {
          showToast(res.message, "info");
          if (appState.state === "TOWN") renderTownView();
          renderGearTab();
        } else {
          showToast(res?.message || "存入倉庫失敗。", "warn");
        }
      } else if (action === "move-to-bag") {
        const res = handlers.onMoveToBag?.(btn.dataset.itemId);
        if (res?.ok) {
          showToast(res.message, "info");
          if (appState.state === "TOWN") renderTownView();
          renderGearTab();
        } else {
          showToast(res?.message || "取回背包失敗。", "warn");
        }
      } else if (action === "auto-equip-best") {
        const res = autoEquipBestFromBag(appState.persistent, appState.data);
        if (res.changedCount > 0) {
          handlers.onStatsChanged?.();
          showToast(`已自動換上 ${res.changedCount} 件已鑑定最強裝備！`, "info");
          if (appState.state === "TOWN") renderTownView();
        } else {
          showToast("目前穿戴皆已為背包已鑑定最強裝備。", "info");
        }
        renderGearTab();
      } else if (action === "salvage-item") {
        const loc = btn.dataset.location || "bag";
        const list = loc === "stash" ? getShared().stash : getChar()?.bag;
        if (!list) return;
        const idx = list.findIndex((i) => i.id === btn.dataset.itemId);
        if (idx !== -1) {
          const item = list.splice(idx, 1)[0];
          salvageItemIntoPersistent(appState.persistent, item, appState.data);
          handlers.onSave?.();
          showToast(`已拆解「${getItemDisplayName(item)}」。`, "info");
          if (appState.state === "TOWN") renderTownView();
          renderGearTab();
        }
      } else if (action === "run-bag-filter") {
        const res = runFilterOnBag(appState.persistent, appState.data);
        handlers.onSave?.();
        showToast(`已依顏色規則拆解 ${res.salvagedCount} 件，保留 ${res.keptCount} 件。`, "info");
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
            if (res.outcomeId === "mythic_ascension") showMythicBanner(res.afterItem, "mythic");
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
          showToast(res.migratedFromV1 ? "已匯入並自動升級舊版存檔！" : "存檔匯入成功！", "info");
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
      const shared = getShared();
      if (target.dataset.filterKey) {
        if (target.dataset.filterKey === "protectHighTier") return;
        shared.filter[target.dataset.filterKey] = target.checked;
        handlers.onSave?.();
      } else if (target.dataset.botKey) {
        shared.bot[target.dataset.botKey] = target.checked;
        handlers.onSave?.();
      } else if (target.dataset.botSelect) {
        shared.bot[target.dataset.botSelect] = target.value;
        handlers.onSave?.();
      } else if (target.id === "save-file-input" && target.files?.[0]) {
        const reader = new FileReader();
        reader.onload = () => {
          const res = handlers.onImportSave?.(String(reader.result || ""));
          if (res?.ok) {
            closeSaveModal();
            showToast(res.migratedFromV1 ? "已匯入並自動升級舊版檔案！" : "檔案匯入成功！", "info");
            renderAll(true);
          } else showToast(res?.error || "檔案匯入失敗。", "warn");
        };
        reader.readAsText(target.files[0]);
      }
    });

    appRoot.addEventListener("input", (ev) => {
      const target = ev.target;
      if (target.id === "new-char-name") {
        newCharNameDraft = target.value;
      } else if (target.dataset.botRange === "potionHpThreshold") {
        getShared().bot.potionHpThreshold = Number(target.value) / 100;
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
