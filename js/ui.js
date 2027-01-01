/**
 * UI 與 HUD 控制器（v2.0 Phase 2）：
 * - 多角色名冊與 8 大文明血脈創建畫面（首期開放極北霜裔/玄洲道裔，其餘 6 族預覽鎖定）
 * - 城鎮永久 3 分支 × 3 層神格樹、10 格紙娃娃＋共享倉庫＋未鑑定遮罩與免費一鍵鑑定
 * - 4×4 獨立咒符匣（6 種形狀、不可旋轉、共享咒符袋）
 * - 32 枚原創符文（3 合 1 升階＋跨系轉換）與 B1×B2 隨機混合符文之語工作台
 * - 完整 8 配方重鑄方塊、神諭手冊（圖鑑／實戰檔位表）、純顏色過濾器與浮動掛機按鈕
 */

import { canPlaceCharmInBox, collectActiveCharmStats, collectActiveSunderMap } from "./charms.js";
import { computeBreakpointsReport, getCodexProgress, recordCodexDiscovery } from "./codex.js";
import { isBatchSellCandidate, runFilterOnBag, salvageItemIntoPersistent } from "./filter.js";
import { getZoneLabel } from "./iso.js";
import { calculateSellValue, formatStatValue, getD2rMfSummary, getRunecraftKind, getSocketedRuneBonuses, getStatLabel, isGrayBaseItem, isHighTierItem, isRunecraftItem, isSlotCompatible, sortInventoryItems } from "./loot.js";
import {
  MERC_SLOTS,
  collectMercAuraBonuses,
  computeMercStats,
  getMercModel,
  getMercRepairCost,
} from "./mercenary.js";
import { getCoreHudDescriptor } from "./pantheonCore.js";
import {
  getCharacterQuestBonuses,
  getClaimableQuests,
  isQuestClaimed,
  isQuestCompleted,
} from "./quests.js";
import {
  canConvertRune,
  canSocketRuneIntoItem,
  canUpgradeRune,
  getNextTierRune,
  getRuneCount,
  getTotalRuneCount,
  previewNextSocket,
} from "./runes.js";
import {
  ATTRIBUTE_KEYS,
  BASE_ATTRIBUTES,
  allocateCharacterStats,
  autoEquipBestFromBag,
  canInvestDivinityNode,
  checkItemRequirements,
  computeEffectiveDefenseSummary,
  computeHeroStats,
  computeItemComparison,
  estimateHeroDpsSummary,
  findCompatibleEquipSlot,
  getActiveCharacter,
  getAllocatedStatPointsTotal,
  getAltarTotalSpent,
  getAltarUpgradeCost,
  getCharDifficultyProgress,
  getCharXpToNext,
  getDifficultyDef,
  getDivinityRespecCost,
  getEffectiveSkillParams,
  getEquippedActiveSkillIds,
  getFearMaxUnlockedTier,
  getInvestedPointsTotal,
  getMaxActiveSkillSlots,
  getNextStageId,
  getStatRespecCost,
  recommendCharacterStats,
  resetAltarRanks,
  respecCharacterStats,
  upgradeAltarRank,
} from "./state.js";
import { downloadSaveJson, exportSaveJson, loadFabPosition, saveFabPosition } from "./storage.js";

const bossPreviewTimers = new Map();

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
  projectile: "彈道",
  domain: "領域",
  minion: "召喚",
  dash_strike: "突進斬",
  tether: "連線",
  buff: "狀態/變身",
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
  const liveReportPanel = document.getElementById("live-report-panel");
  const pauseOverlay = document.getElementById("pause-overlay");
  const statsModalOverlay = document.getElementById("stats-modal-overlay");
  const ladderModalOverlay = document.getElementById("ladder-modal-overlay");
  let ladderEditNickOpen = false;
  let ladderNickDraft = "";
  let ladderReportReason = "suspicious_time";
  let ladderReportDetail = "";
  let ladderAutoRefreshLock = 0;
  let lastLadderTickAt = 0;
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

  let lastToastText = "";
  let lastToastAt = 0;
  let lastRenderedDrawerTab = null;

  function showToast(message, tone = "info") {
    const nowMs = Date.now();
    const msgStr = String(message ?? "");
    if (msgStr === lastToastText && nowMs - lastToastAt < 1200) return;
    lastToastText = msgStr;
    lastToastAt = nowMs;
    while (toastContainer.children.length >= 2) {
      toastContainer.firstElementChild?.remove();
    }
    const el = document.createElement("div");
    el.className = `toast toast-${tone}`;
    el.textContent = msgStr;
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
    const isSunder = kind === "sunder" || Boolean(item.isSunder);
    const isRune = !isSunder && kind === "rune";
    const isCraftBanner = !isSunder && !isRune && (kind === "craft" || (kind === "runecraft" && getRunecraftKind(item) === "craft"));
    const isRuneword =
      !isSunder &&
      !isRune &&
      !isCraftBanner &&
      (kind === "runeword" || kind === "runecraft" || isRunecraftItem(item));
    const isRunecraftBanner = isRuneword || isCraftBanner;
    const isTc87 = !isSunder && !isRune && !isRunecraftBanner && (kind === "tc87" || item.mythicTier === "tc87");
    const isSet = !isSunder && !isRune && !isRunecraftBanner && !isTc87 && (kind === "set" || item.rarity === "set");
    mythicBanner.classList.toggle("set-banner", isSet);
    mythicBanner.classList.toggle("rw-banner", isRunecraftBanner);
    mythicBanner.classList.toggle("rune-banner", isRune);
    mythicBanner.classList.toggle("tc87-banner", isTc87);
    mythicBanner.classList.toggle("sunder-banner", isSunder);
    const isUnid = item.identified === false;
    const dispName = isSunder
      ? isUnid
        ? "未鑑定破免咒符"
        : item.name
      : isUnid
      ? `未鑑定${item.baseName}`
      : item.name;
    const kicker = isSunder
      ? "SUNDER CHARM ACQUIRED"
      : isTc87
      ? "TC87 ANCIENT MYTHIC"
      : isRune
      ? "HIGH RUNE ACQUIRED"
      : isCraftBanner
      ? "RUNECRAFT FORGED"
      : isRuneword
      ? "RUNECRAFT WORD FORMED"
      : isSet
      ? "SET PIECE ACQUIRED"
      : "MYTHIC RELIC ACQUIRED";
    const prefix = isSunder
      ? "破免咒符降臨"
      : isTc87
      ? "太古菁英降臨"
      : isRune
      ? "高階符文"
      : isCraftBanner
      ? "符文秘鑄・工藝"
      : isRuneword
      ? "符文秘鑄・神語"
      : isSet
      ? "套裝降臨"
      : "神話降臨";
    const iconHtml = isRune || isSunder
      ? `<span class="mb-glyph">${escapeHtml(item.icon || (isSunder ? "❖" : "◈"))}</span>`
      : itemIconHtml(item, "mb-icon");
    mythicBanner.innerHTML = `
      ${iconHtml}
      <div class="mb-text">
        <span class="mb-kicker">${kicker}</span>
        <strong>${prefix}：${escapeHtml(dispName)}</strong>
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
    if (!botFab) return;
    if (!appState.devBotAllowed) {
      botFab.hidden = true;
      botFab.style.display = "none";
      botFab.setAttribute("aria-pressed", "false");
      return;
    }
    botFab.hidden = false;
    botFab.style.display = "";
    const on = Boolean(getShared().bot?.enabled);
    botFab.classList.toggle("active", on);
    botFab.setAttribute("aria-pressed", String(on));
    botFab.querySelector(".fab-state").textContent = on ? "ON" : "OFF";
  }

  function initDraggableFab() {
    if (!botFab || !appState.devBotAllowed) {
      if (botFab) {
        botFab.hidden = true;
        botFab.style.display = "none";
      }
      const onFullscreenChange = () => {
        appState.fullscreenActive = Boolean(document.fullscreenElement || document.webkitFullscreenElement);
        updateFullscreenButtons();
      };
      document.addEventListener("fullscreenchange", onFullscreenChange);
      document.addEventListener("webkitfullscreenchange", onFullscreenChange);
      return;
    }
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
    if (item.rarity === "mythic" && item.mythicTier === "tc87") return "#e879f9";
    return appState.data.treasure.rarities[item.rarity]?.color || "#cbd5e1";
  }

  function getItemCardClasses(item, extra = []) {
    const out = [...extra];
    if (!item) return out.filter(Boolean).join(" ");
    out.push(`rarity-${item.rarity || "normal"}`);
    if (item.rarity === "mythic") {
      out.push("is-mythic", `mythic-tier-${item.mythicTier || "exceptional"}`);
    }
    if (item.ethereal) out.push("is-ethereal");
    return out.filter(Boolean).join(" ");
  }

  function mythicCellBadgeHtml(item) {
    if (!item) return "";
    if (isRunecraftItem(item)) {
      return getRunecraftKind(item) === "word"
        ? `<span class="mythic-cell-tag tier-rc-word">神語</span>`
        : `<span class="mythic-cell-tag tier-rc-craft">工藝</span>`;
    }
    if (item.rarity !== "mythic") return "";
    const tier = item.mythicTier || "exceptional";
    if (tier === "tc87") return `<span class="mythic-cell-tag tier-tc87">✦太古</span>`;
    if (tier === "elite") return `<span class="mythic-cell-tag tier-elite">★菁</span>`;
    return `<span class="mythic-cell-tag tier-mythic">★暗</span>`;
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
    if (item.slot === "weapon" && Number.isFinite(Number(item.minDmg)) && Number.isFinite(Number(item.maxDmg))) {
      const behaviorLabels = {
        cleave: "揮砍扇形",
        thrust: "長距突刺穿透",
        slam: "重擊震地",
        ranged_proj: "遠程貫穿",
        arcane_bolt: "追蹤秘法爆",
      };
      const bLbl = behaviorLabels[item.hitBehavior] || "揮砍";
      lines.push(
        `<div class="weapon-phys-box"><span>⚔ 基傷 <b>${item.minDmg}–${item.maxDmg}</b></span><span>攻速 <b>${Number(item.attackSpeed || 1.25).toFixed(2)}/s</b></span><span>距離 <b>${item.reach || 108}</b>（${escapeHtml(bLbl)}）</span></div>`
      );
    }
    if ((item.reqStr || 0) > 0 || (item.reqDex || 0) > 0 || (item.reqFth || 0) > 0) {
      const charNow = getChar();
      const stNow = charNow ? computeHeroStats(appState.persistent, appState.run, data) : null;
      const reqTags = [];
      for (const [key, lbl] of [["str", "力"], ["dex", "敏"], ["fth", "信"]]) {
        const reqVal = Math.max(0, Math.round(Number(item[`req${key[0].toUpperCase()}${key.slice(1)}`]) || 0));
        if (reqVal <= 0) continue;
        const haveVal = Math.floor(Number(stNow?.[key] ?? BASE_ATTRIBUTES[key]) || BASE_ATTRIBUTES[key]);
        const unmet = haveVal < reqVal;
        reqTags.push(`<span class="${unmet ? "req-unmet-pill" : "req-ok-pill"}">${lbl} ${reqVal}${unmet ? `(缺${reqVal - haveVal})` : ""}</span>`);
      }
      if (reqTags.length > 0) {
        lines.push(`<div class="item-req-row">需求：${reqTags.join(" ")}</div>`);
      }
    }
    if (item.rarity === "mythic") {
      const mTier = item.mythicTier || "exceptional";
      const mTierLabel = item.mythicTierLabel || "靈品暗金";
      const perfBadge = item.isPerfectRoll
        ? `<span class="perfect-roll-badge">★ 完美 Roll</span>`
        : Number.isFinite(item.perfectionPct)
        ? `<span class="roll-perf-pill">完美度 ${item.perfectionPct}%</span>`
        : "";
      lines.push(
        `<div class="mythic-tier-row"><span class="mythic-tier-badge tier-${escapeHtml(mTier)}">${escapeHtml(mTierLabel)}</span>${perfBadge}</div>`
      );
    }
    if (isRunecraftItem(item)) {
      const rcKind = getRunecraftKind(item);
      if (rcKind === "word" && item.runewordMode) {
        const mLabel = item.runewordMode === "B1" ? "B1 純系神諭" : "B2 異系共鳴";
        lines.push(`<div class="stat-implicit"><span class="rw-mode-badge ${item.runewordMode === "B2" ? "b2" : ""}">${mLabel}</span>符文秘鑄・神語</div>`);
      } else if (rcKind === "craft" && item.craftedStyle) {
        const stDef = data.maps.craftStyles?.get(item.craftedStyle);
        if (stDef) {
          const tierTxt = item.craftRuneTier ? `（T${item.craftRuneTier} 符文獻祭）` : "";
          lines.push(`<div class="stat-implicit"><span class="craft-badge">${escapeHtml(stDef.name)}</span>符文秘鑄・工藝${tierTxt}</div>`);
        }
      }
    }
    if (item.implicit) {
      const ethTag = item.ethereal ? ` <span class="eth-inline">虛質×1.5</span>` : "";
      const supTag = item.superior && (item.superiorPct || 0) > 0 ? ` <span class="soc-pill">超強 +${Math.round(item.superiorPct * 100)}%</span>` : "";
      lines.push(
        `<div class="stat-implicit">固有：${escapeHtml(getStatLabel(item.implicit.stat, data))} ${escapeHtml(formatStatValue(item.implicit.stat, item.implicit.value, data))}${ethTag}${supTag}</div>`
      );
    }
    if (item.failedUnique) {
      lines.push(`<div class="stat-socket" style="color:#fde68a">✦ 凝輝失敗品（暗金檢定降級・前 30% 高數值珍稀）</div>`);
    }
    if ((item.sockets || 0) > 0) {
      const filled = Array.isArray(item.socketedRunes) ? item.socketedRunes.length : 0;
      const cubeNote = item.ethereal && item.canSocketCube === false ? "（虛質不可常規打孔）" : "";
      lines.push(`<div class="stat-socket">鑲孔：${filled} / ${item.sockets}（上限 ${item.maxSockets || item.sockets}）${cubeNote}</div>`);
    } else if (item.ethereal) {
      lines.push(`<div class="stat-socket eth-inline">虛質裝備：固有強化 1.5 倍、無耐久耗損、不可常規打孔</div>`);
    }

    const runeBonuses = getSocketedRuneBonuses(item, data);
    for (const rb of runeBonuses) {
      lines.push(
        `<div class="stat-rune-line"><span class="rune-glyph-pill" style="color:${rb.color}">${escapeHtml(rb.glyph)}</span>${escapeHtml(rb.shortName)}：${escapeHtml(getStatLabel(rb.stat, data))} ${escapeHtml(formatStatValue(rb.stat, rb.value, data))}</div>`
      );
    }

    for (const af of item.affixes || []) {
      const tag = af.pantheonTag
        ? ` <span class="pantheon-mini">${escapeHtml(data.maps.pantheons.get(af.pantheonTag)?.shortName || af.pantheonTag)}</span>`
        : "";
      let tierBadge = "";
      if (af.kind === "mythic") tierBadge = `<span class="tier-tag tier-m">暗</span>`;
      else if (af.kind === "set") tierBadge = `<span class="tier-tag tier-s">套</span>`;
      else if (af.kind === "runeword_b1") tierBadge = `<span class="tier-tag tier-rw">B1</span>`;
      else if (af.kind === "runeword_b2") tierBadge = `<span class="tier-tag tier-rw">B2</span>`;
      else if (af.kind === "runeword") tierBadge = `<span class="tier-tag tier-rw">語</span>`;
      else if (af.kind === "crafted_t4") tierBadge = `<span class="tier-tag tier-t4">太</span>`;
      else if (af.kind === "crafted") tierBadge = `<span class="tier-tag tier-c">鍛</span>`;
      else if (af.tier === 0) tierBadge = `<span class="tier-tag tier-m0">頂</span>`;
      else if (af.tier > 0) tierBadge = `<span class="tier-tag">T${af.tier}</span>`;
      const rangeHint =
        Number.isFinite(af.rollMin) && Number.isFinite(af.rollMax) && af.rollMax > af.rollMin
          ? `<span class="roll-range-hint">[${escapeHtml(formatStatValue(af.stat, af.rollMin, data))} ~ ${escapeHtml(formatStatValue(af.stat, af.rollMax, data))}]</span>`
          : "";
      lines.push(
        `<div class="stat-affix">${tierBadge}${escapeHtml(getStatLabel(af.stat, data))} ${escapeHtml(formatStatValue(af.stat, af.value, data))}${rangeHint}${tag}</div>`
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
                  ${(c.unspentPoints || 0) > 0 || (c.unspentStatPoints || 0) > 0
                    ? `<span class="pts-dot">${(c.unspentPoints || 0) > 0 ? `+${c.unspentPoints}技` : ""}${(c.unspentPoints || 0) > 0 && (c.unspentStatPoints || 0) > 0 ? " " : ""}${(c.unspentStatPoints || 0) > 0 ? `+${c.unspentStatPoints}素` : ""}</span>`
                    : ""}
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
              <div class="bl-pills">
                ${bl.microTalent ? `<span class="bl-pill" title="${escapeHtml(bl.microTalent.description)}">✦ ${escapeHtml(bl.microTalent.name)}</span>` : ""}
                ${pDef?.coreSystem ? `<span class="bl-pill core" style="color:${pDef.coreSystem.color || pDef.color}">◆ ${escapeHtml(pDef.coreSystem.shortName || pDef.coreSystem.name)}</span>` : ""}
              </div>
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
    const diff = getDifficultyDef(char.selectedDifficultyId || "mortal", data);
    const diffProg = getCharDifficultyProgress(char, diff.id, data);
    const unlockedSet = new Set(diffProg.unlockedStageIds);
    const clearedSet = new Set(diffProg.clearedStageIds);
    const unlockedDiffs = new Set(char.unlockedDifficulties || ["mortal"]);
    const totalStages = data.maps.stageOrder.length;
    const charXpNext = getCharXpToNext(char.level, data);
    const charXpPct = Math.max(0, Math.min(100, ((char.xp || 0) / Math.max(1, charXpNext)) * 100));
    const bagCap = data.vessels.characterProgression?.characterBagCapacity ?? data.vessels.progression.bagCapacity;
    const stashCap = data.vessels.characterProgression?.sharedStashCapacity ?? 400;
    const unidBagCount = char.bag.filter((i) => i && i.identified === false).length;
    const unidStashCount = shared.stash.filter((i) => i && i.identified === false).length;
    const totalUnid = unidBagCount + unidStashCount;
    const charmBoxCount = (char.charmBox || []).length;
    const unidCharmCount = (shared.charmBag || []).filter((c) => c && c.identified === false).length;
    const totalRunes = getTotalRuneCount(persistent);
    const mercModel = getMercModel(char, data);
    const mercDead = Boolean(char.merc?.dead);
    const frCfg = data.realms.fearRealm || {};
    const fear = char.fearRealm || { unlocked: false, highestClearedTier: 0, selectedTier: 1, autoPushNext: true };
    const isFearMode = appState.townMode === "fear";
    const totalAllUnid = totalUnid + unidCharmCount;
    const claimableQuestsCount = getClaimableQuests(char, data).length;
    const campAssets = data.vessels?.campAssets || {};
    const campFloor = campAssets.floor || "./assets/tiles/floor_midgard_entrance.png";

    const diffButtons = (data.maps.difficultyOrder || [])
      .map((d) => {
        const isUnlocked = unlockedDiffs.has(d.id);
        const prog = getCharDifficultyProgress(char, d.id, data);
        const isActive = !isFearMode && diff.id === d.id;
        return `
          <button class="diff-btn ${isActive ? "active" : ""} ${isUnlocked ? "" : "locked"}"
            style="--dc:${d.color}"
            data-action="select-difficulty" data-diff-id="${escapeHtml(d.id)}"
            ${isUnlocked ? "" : "disabled"}>
            <span class="diff-btn-title">${isUnlocked ? "" : "🔒 "}${escapeHtml(d.name)}</span>
            <span class="diff-btn-meta">${isUnlocked ? `${prog.clearedStageIds.length} / ${totalStages} 通關` : "破前一難度第8章"}</span>
          </button>
        `;
      })
      .join("");

    const fearBtn = `
      <button class="diff-btn fear-btn ${isFearMode ? "active" : ""} ${fear.unlocked ? "" : "locked"}"
        data-action="open-fear-panel">
        <span class="diff-btn-title">${fear.unlocked ? "🔥 " : "🔒 "}恐懼領域</span>
        <span class="diff-btn-meta">${fear.unlocked ? `最高 T${fear.highestClearedTier || 0}` : "破神譴第8章"}</span>
      </button>
    `;

    let mainAreaHtml = "";
    if (isFearMode) {
      const allAffixesHtml = (frCfg.affixes || [])
        .map(
          (af) =>
            `<span class="fear-affix-pill" style="--ac:${af.color}" title="${escapeHtml(af.description || "")}">${escapeHtml(af.label)}：${escapeHtml(af.description || "")}</span>`
        )
        .join("");

      if (!fear.unlocked) {
        mainAreaHtml = `
          <div class="fear-panel locked">
            <div class="fear-panel-head">
              <h3>🔒 恐懼領域（尚未解鎖）</h3>
              <span class="tag-reserved">無上限終局模式</span>
            </div>
            <p class="muted-sm" style="margin:0">
              通關「<strong>神譴</strong>」難度第 8 章《星淵王座》即可正式開啟無上限恐懼領域。每層固定 <strong>8 波清怪＋8 尊隨機小 Boss＋第 9 波隨機大 Boss</strong>，並疊加 1～2 條恐懼詞綴。
            </p>
            <div class="section-title" style="margin:4px 0 0">恐懼詞綴預覽（6 種）</div>
            <div class="fear-affix-grid">${allAffixesHtml}</div>
          </div>
        `;
      } else {
        const highest = fear.highestClearedTier || 0;
        const maxSel = getFearMaxUnlockedTier(char);
        const selTier = Math.max(1, Math.min(maxSel, fear.selectedTier || 1));
        const tierIlvl = (frCfg.baseIlvl || 76) + (selTier - 1) * (frCfg.ilvlPerTier || 3);
        const hpMult = Math.pow(frCfg.hpGrowthPerTier || 1.22, selTier - 1);
        const dmgMult = Math.pow(frCfg.dmgGrowthPerTier || 1.12, selTier - 1);
        const mfPct = Math.round(((frCfg.mfBonusBase || 1.0) + (selTier - 1) * (frCfg.mfBonusPerTier || 0.08)) * 100);
        const xpMult = (frCfg.xpMultBase || 5.5) + (selTier - 1) * (frCfg.xpMultPerTier || 0.25);
        const goldMult = (frCfg.goldMultBase || 4.5) + (selTier - 1) * (frCfg.goldMultPerTier || 0.2);
        const affixCount = selTier >= 5 ? 2 : 1;

        const quickSet = new Set([1]);
        for (const t of [5, 10, 15, 20, 30, 50]) {
          if (t <= maxSel) quickSet.add(t);
        }
        if (highest >= 1 && highest <= maxSel) quickSet.add(highest);
        quickSet.add(maxSel);
        const quickChips = [...quickSet]
          .sort((a, b) => a - b)
          .map(
            (t) =>
              `<button class="fear-chip ${t === selTier ? "active" : ""}" data-action="fear-tier-set" data-tier="${t}">${t === maxSel && t > highest ? `衝層 T${t}` : `T${t}`}</button>`
          )
          .join("");

        mainAreaHtml = `
          <div class="fear-panel">
            <div class="fear-panel-head">
              <h3>🔥 恐懼領域指揮台（歷史最高 T${highest} · 可挑戰上限 T${maxSel}）</h3>
              <span class="diff-penalty-tag">護甲壓制 -${Math.round((frCfg.armorReductionPenalty ?? 0.3) * 100)}% · 汲血實效 ${Math.round((frCfg.leechEfficiency ?? 0.42) * 100)}%</span>
            </div>
            <div class="muted-sm" style="margin:2px 0 4px">晉級規則：<strong>≤3分 +2層</strong> · <strong>≤5分 +1層</strong> · <strong>＞5分 +0層（照常領獎）</strong> · <strong>最高層陣亡 -1層</strong>（歷史最高紀錄永保留）</div>
            <div class="fear-tier-controls">
              <button class="btn btn-sm btn-ghost" data-action="fear-tier-step" data-delta="-10">-10</button>
              <button class="btn btn-sm btn-ghost" data-action="fear-tier-step" data-delta="-1">-1</button>
              <input class="fear-tier-input" type="number" min="1" max="${maxSel}" value="${selTier}" data-fear-tier-input aria-label="選擇恐懼領域層數">
              <button class="btn btn-sm btn-ghost" data-action="fear-tier-step" data-delta="1">+1</button>
              <button class="btn btn-sm btn-ghost" data-action="fear-tier-step" data-delta="10">+10</button>
              <span class="muted-sm">可選範圍：T1 ～ T${maxSel}</span>
            </div>
            <div class="fear-quick-row">${quickChips}</div>
            <label class="toggle-row" style="font-size:0.8rem">
              <input type="checkbox" data-fear-autopush ${fear.autoPushNext ? "checked" : ""}>
              通關自動往下一層衝刺（取消則鎖定目前層數反覆刷寶）
            </label>
            <div class="fear-scale-grid">
              <div><span>掉落物等</span><strong>iLvl ${tierIlvl}</strong></div>
              <div><span>怪物血量倍率</span><strong>×${hpMult >= 100 ? hpMult.toFixed(0) : hpMult.toFixed(2)}</strong></div>
              <div><span>怪物傷害倍率</span><strong>×${dmgMult >= 100 ? dmgMult.toFixed(0) : dmgMult.toFixed(2)}</strong></div>
              <div><span>恐懼詞綴數</span><strong>${affixCount} 條（隨機）</strong></div>
              <div><span>尋寶率加成</span><strong>+${mfPct}% MF</strong></div>
              <div><span>角色經驗倍率</span><strong>×${xpMult.toFixed(2)}</strong></div>
              <div><span>金幣掉落倍率</span><strong>×${goldMult.toFixed(2)}</strong></div>
              <div><span>精英詞綴數</span><strong>${frCfg.eliteAffixCount || 3} 詞綴</strong></div>
            </div>
            <div class="section-title" style="margin:2px 0 0">隨機詞綴池（6 種）</div>
            <div class="fear-affix-grid">${allAffixesHtml}</div>
          </div>
        `;
      }
    } else {
      const realmCards = data.realms.realms
        .map((realm, idx) => {
          const rpDef = data.maps.pantheons.get(realm.pantheon);
          const chNum = realm.chapter || idx + 1;
          const stageButtons = (realm.stages || [])
            .map((st) => {
              const isUnlocked = unlockedSet.has(st.id);
              const isCleared = clearedSet.has(st.id);
              const isSelected = char.selectedStageId === st.id;
              const adjIlvl = st.ilvl + (diff.ilvlOffset || 0);
              const bossName = data.maps.enemies.get(st.bossId)?.name || "";
              const waveCount = Array.isArray(st.waves) ? st.waves.length : 4;
              const endTag = st.finalBossTier === "subboss" ? "副王" : "大Boss";
              return `
                <button class="stage-chip ${isSelected ? "selected" : ""} ${isCleared ? "cleared" : ""}"
                  data-action="select-stage" data-stage-id="${escapeHtml(st.id)}" ${isUnlocked ? "" : "disabled"}>
                  <span class="stage-name">${escapeHtml(st.name)} ${isCleared ? "✓" : ""}</span>
                  <span class="stage-meta">iLvl ${adjIlvl} · ${waveCount}波＋${endTag}${bossName ? ` · ${escapeHtml(bossName)}` : ""}${isUnlocked ? "" : " · 未解鎖"}</span>
                </button>
              `;
            })
            .join("");
          return `
            <div class="realm-card" style="--rc:${rpDef?.color || "#38bdf8"}">
              <div class="realm-head">
                <span><span class="chapter-badge">第 ${chNum} 章</span>${escapeHtml(rpDef?.icon || "")} ${escapeHtml(realm.name)}</span>
                <span class="pantheon-mini">${escapeHtml(rpDef?.shortName || "")}</span>
              </div>
              <div class="stage-grid">${stageButtons}</div>
            </div>
          `;
        })
        .join("");

      const diffMetaBanner = `
        <div class="diff-meta-banner" style="--dc:${diff.color}">
          <strong>【${escapeHtml(diff.name)}】</strong>
          <span>${escapeHtml(diff.description || "")}</span>
          <span class="diff-bonus-tag">精英 ${diff.eliteAffixCount || 1} 詞綴</span>
          <span class="diff-bonus-tag">iLvl +${diff.ilvlOffset || 0}</span>
          <span class="diff-bonus-tag">MF +${Math.round((diff.mfBonus || 0) * 100)}%</span>
          ${(diff.armorReductionPenalty || 0) > 0 ? `<span class="diff-penalty-tag">護甲壓制 -${Math.round(diff.armorReductionPenalty * 100)}%</span>` : ""}
          ${(diff.leechEfficiency ?? 1) < 1 ? `<span class="diff-penalty-tag">汲血實效 ${Math.round(diff.leechEfficiency * 100)}%</span>` : ""}
        </div>
      `;
      mainAreaHtml = `${diffMetaBanner}<div class="realm-grid">${realmCards}</div>`;
    }

    const selectedStage = data.maps.stages.get(char.selectedStageId) || data.maps.stageOrder[0];
    const fearSelTier = Math.max(1, Math.min(getFearMaxUnlockedTier(char), fear.selectedTier || 1));
    const destLabel = isFearMode
      ? fear.unlocked
        ? `恐懼領域 T${fearSelTier}`
        : "恐懼領域（未解鎖）"
      : `${diff.shortName}・${selectedStage?.name || ""}`;

    const primaryCtaHtml = isFearMode
      ? fear.unlocked
        ? `<button class="btn btn-primary camp-launch-btn" data-action="start-fear-run">🔥 出擊：恐懼領域 第 ${fearSelTier} 層</button>`
        : `<button class="btn btn-primary camp-launch-btn" disabled>🔒 尚未解鎖恐懼領域</button>`
      : `<button class="btn btn-primary camp-launch-btn" data-action="start-run">⚔ 出擊：${escapeHtml(destLabel)}</button>`;

    const sageSub =
      totalAllUnid > 0
        ? "✦ 點擊一鍵全鑑定"
        : claimableQuestsCount > 0
        ? "📜 點擊領取任務獎勵"
        : "神諭手冊・任務";
    const sageBadge =
      totalAllUnid > 0 && claimableQuestsCount > 0
        ? `<span class="camp-badge badge-unid">?${totalAllUnid}·📜${claimableQuestsCount}</span>`
        : totalAllUnid > 0
        ? `<span class="camp-badge badge-unid">?${totalAllUnid}</span>`
        : claimableQuestsCount > 0
        ? `<span class="camp-badge badge-dot">${claimableQuestsCount}</span>`
        : "";

    const waypointModalHtml = appState.waypointOpen
      ? `
        <div class="waypoint-backdrop" role="dialog" aria-modal="true" aria-label="界域傳送陣選關視窗" data-action="close-waypoint-backdrop">
          <div class="waypoint-modal bevel-panel">
            <header class="waypoint-head">
              <div>
                <h3>🌀 界域傳送陣</h3>
                <div class="muted-sm">選擇難度、八大神域章節或恐懼領域後立即啟程</div>
              </div>
              <button type="button" class="btn btn-sm btn-ghost" data-action="close-waypoint">✕ 返回營地</button>
            </header>
            <div class="waypoint-body">
              <div class="diff-bar" role="tablist" aria-label="難度與恐懼領域選擇">
                ${diffButtons}
                ${fearBtn}
              </div>
              ${mainAreaHtml}
            </div>
            <footer class="waypoint-foot">
              <div class="waypoint-dest muted-sm">目前目的地：<strong style="color:${diff.color}">${escapeHtml(destLabel)}</strong></div>
              <div class="waypoint-foot-actions">
                <button type="button" class="btn btn-sm btn-secondary" data-action="close-waypoint">返回營地</button>
                ${primaryCtaHtml}
              </div>
            </footer>
          </div>
        </div>
      `
      : "";

    townOverlay.innerHTML = `
      <div class="town-shell camp-shell bevel-panel">
        <header class="camp-topbar">
          <div class="town-hero-mini">
            <img class="town-portrait" style="border-color:${bl?.haloColor || "#f59e0b"}" src="${escapeHtml(bl?.sprite || data.vessels.protagonist.sprite || "")}" alt="${escapeHtml(char.name)}">
            <div class="camp-hero-info">
              <h2>
                ${escapeHtml(char.name)}
                <span class="town-bl-tag" style="color:${pDef?.color || "#fde68a"}">${escapeHtml(bl?.name || "")} · ${escapeHtml(pDef?.shortName || "")}</span>
              </h2>
              <div class="town-xp-row">
                <span class="lv-pill-sm">Lv.${char.level}</span>
                <div class="town-xp-track"><div class="town-xp-fill" style="width:${charXpPct}%"></div></div>
                <span class="muted-sm">${char.xp || 0}/${charXpNext}</span>
                ${
                  char.unspentPoints > 0
                    ? `<button class="pts-glow-btn" data-action="open-drawer" data-tab="tree">+${char.unspentPoints} 神格點</button>`
                    : ""
                }
              </div>
              <div class="camp-hero-stats muted-sm">
                HP ${stats.maxHp} · 護甲 ${stats.armor} · 傷害 ${formatStatValue("damagePct", stats.damagePct, data)} · 暴擊 ${formatStatValue("critChance", stats.critChance, data)} · MF ${formatStatValue("magicFind", stats.magicFind, data)}
              </div>
            </div>
          </div>
          <div class="camp-topbar-right">
            <div class="currency-bar">${formatCurrenciesHtml(shared.currencies)}</div>
            <div class="camp-util-btns">
              <button type="button" class="btn btn-sm btn-ghost" data-action="open-drawer" data-tab="filter" title="掉落過濾與音效設定">⚙ 過濾/音效</button>
              <button type="button" class="btn btn-sm btn-ghost" data-action="open-save-modal">💾 存檔</button>
              <button type="button" class="btn btn-sm btn-ghost" data-action="toggle-fullscreen">⛶ 全螢幕</button>
              <button type="button" class="btn btn-sm btn-ghost" data-action="back-title">👥 角色</button>
            </div>
          </div>
        </header>

        <section class="camp-scene" aria-label="降神營地互動場景" style="--camp-floor:url('${escapeHtml(campFloor)}')">
          <div class="camp-vignette"></div>
          <div class="camp-hearth-glow"></div>
          <div class="camp-embers" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i></div>
          <img class="camp-decor decor-pine-tl" src="./assets/props/prop_midgard_pine.png" alt="" aria-hidden="true">
          <img class="camp-decor decor-pine-tr" src="./assets/props/prop_midgard_pine.png" alt="" aria-hidden="true">
          <img class="camp-decor decor-brazier-bl" src="./assets/props/prop_midgard_brazier.png" alt="" aria-hidden="true">
          <img class="camp-decor decor-brazier-br" src="./assets/props/prop_midgard_brazier.png" alt="" aria-hidden="true">

          <div class="camp-center-hearth" aria-hidden="true">
            <img class="camp-campfire-img" src="${escapeHtml(campAssets.campfire || "")}" alt="">
            <img class="camp-hero-sprite" style="filter:drop-shadow(0 0 10px ${bl?.haloColor || "#38bdf8"}99)" src="${escapeHtml(bl?.sprite || data.vessels.protagonist.sprite || "")}" alt="">
          </div>

          <button type="button" class="camp-station st-waypoint" data-action="open-waypoint">
            <span class="st-halo halo-cyan"></span>
            <img class="st-img" src="${escapeHtml(campAssets.waypoint || "")}" alt="">
            <span class="camp-plate">
              <strong>🌀 界域傳送陣</strong>
              <small>${escapeHtml(destLabel)}</small>
            </span>
          </button>

          <button type="button" class="camp-station st-altar" data-action="open-drawer" data-tab="tree">
            <span class="st-halo halo-gold"></span>
            <img class="st-img" src="${escapeHtml(campAssets.altar || "./assets/sprites/shrine_altar.png")}" alt="">
            <span class="camp-plate">
              <strong>✨ 神格石碑</strong>
              <small>神格樹・共享祭壇</small>
            </span>
            ${char.unspentPoints > 0 ? `<span class="camp-badge badge-dot">+${char.unspentPoints}</span>` : ""}
          </button>

          <button type="button" class="camp-station st-sage ${totalAllUnid > 0 || claimableQuestsCount > 0 ? "is-alert" : ""}" data-action="camp-sage-interact">
            <span class="st-halo halo-amber"></span>
            <img class="st-img" src="${escapeHtml(campAssets.sage || "")}" alt="">
            <span class="camp-plate">
              <strong>📜 神諭賢者</strong>
              <small>${escapeHtml(sageSub)}</small>
            </span>
            ${sageBadge}
          </button>

          <button type="button" class="camp-station st-forge" data-action="open-drawer" data-tab="forge">
            <span class="st-halo halo-orange"></span>
            <img class="st-img" src="${escapeHtml(campAssets.anvil || "")}" alt="">
            <span class="camp-plate">
              <strong>⚒ 神鑄鐵砧</strong>
              <small>重鑄方塊・秘鑄 (${totalRunes})</small>
            </span>
          </button>

          <button type="button" class="camp-station st-stash ${totalUnid > 0 ? "is-alert" : ""}" data-action="open-drawer" data-tab="gear">
            <span class="st-halo halo-gold"></span>
            <img class="st-img" src="${escapeHtml(campAssets.stash || "")}" alt="">
            <span class="camp-plate">
              <strong>📦 共享寶箱</strong>
              <small>背${char.bag.length}/${bagCap} · 倉${shared.stash.length}/${stashCap}</small>
            </span>
            ${totalUnid > 0 ? `<span class="camp-badge badge-unid">?${totalUnid}</span>` : ""}
          </button>

          <button type="button" class="camp-station st-merc ${mercDead ? "is-danger" : ""}" data-action="open-drawer" data-tab="merc">
            <span class="st-halo halo-cyan"></span>
            <img class="st-img" src="${escapeHtml(mercModel?.sprite || "./assets/sprites/merc_aegis.png")}" alt="">
            <span class="camp-plate">
              <strong>🛡 傭兵營帳</strong>
              <small>${escapeHtml(mercModel?.shortName || "盾衛")}</small>
            </span>
            ${mercDead ? `<span class="camp-badge badge-danger">破損</span>` : ""}
          </button>
        </section>

        <footer class="camp-dock">
          <div class="camp-dock-primary">
            ${primaryCtaHtml}
            <button type="button" class="btn btn-secondary" data-action="open-waypoint">🌀 傳送選關</button>
            <button type="button" class="btn ${totalAllUnid > 0 ? "btn-identify-glow" : "btn-ghost"}" data-action="camp-identify-everything">
              ✦ 全鑑定 (${totalAllUnid})
            </button>
            <button type="button" class="btn btn-ladder-cta" data-action="open-ladder">🏆 天梯榜</button>
          </div>
        </footer>
      </div>
      ${waypointModalHtml}
    `;
    updateFullscreenButtons();
  }

  function qPct(v) {
    return Math.round(Math.max(0, Math.min(100, v)) * 2) / 2;
  }

  function renderHud() {
    const run = appState.run;
    const char = getChar();
    if (!run || !char) return;
    const hpPct = qPct((run.player.hp / Math.max(1, run.heroStats.maxHp)) * 100);
    const xpPct = qPct((run.xp / Math.max(1, run.xpToNext)) * 100);
    const elapsedSec = Math.max(0, Math.floor(run.elapsed || 0));
    const clockStr = `${String(Math.floor(elapsedSec / 60)).padStart(2, "0")}:${String(elapsedSec % 60).padStart(2, "0")}`;
    const wave = run.wave || { phase: "WAVE_COMBAT", currentWave: 1, totalWaves: 4, waveMobQuota: 24, waveSpawned: 0 };
    const boss = run.bossIdRef ? run.enemies.find((e) => e.id === run.bossIdRef) : null;
    const diff = getDifficultyDef(run.difficultyId || char.selectedDifficultyId || "mortal", appState.data);
    const maxSlots = run.maxSkillSlots || getMaxActiveSkillSlots(char, appState.data);

    const skillTiles = run.skills
      .map((s) => {
        const def = appState.data.maps.skills.get(s.id);
        if (!def) return "";
        const params = getEffectiveSkillParams(def, s.level, run.heroStats, appState.data, char.treeRanks);
        let cdPct = 0;
        if (def.pattern !== "orbit" && def.pattern !== "passive" && !s.channelActive && params.cooldown > 0 && s.cooldownTimer > 0) {
          cdPct = qPct((s.cooldownTimer / params.cooldown) * 100);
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

    const diffBadge =
      run.mode === "fear"
        ? `<span class="hud-diff-pill fear">恐懼 T${run.fearTier}</span>${(run.fearAffixes || [])
            .map((af) => `<span class="hud-fear-affix" style="--ac:${af.color}">${escapeHtml(af.label)}</span>`)
            .join("")}`
        : `<span class="hud-diff-pill" style="--dc:${diff.color}">${escapeHtml(diff.name)}</span>`;

    const curseBadge =
      run.player.curseTimer > 0
        ? `<span class="hud-curse-pill">破甲 ${Math.ceil(run.player.curseTimer)}s</span>`
        : "";

    let mercPillHtml = "";
    if (run.merc?.alive) {
      const mPct = qPct((run.merc.hp / Math.max(1, run.merc.maxHp)) * 100);
      const mShort = run.merc.model?.shortName || "傭兵";
      mercPillHtml = `
        <button class="hud-merc-pill" data-action="open-drawer" data-tab="merc" title="檢視機械傭兵">
          <span>⚙ ${escapeHtml(mShort)}</span>
          <span class="hud-merc-track"><span class="hud-merc-fill" style="width:${mPct}%"></span></span>
        </button>
      `;
    } else if (char.merc?.dead) {
      mercPillHtml = `<button class="hud-merc-pill dead" data-action="open-drawer" data-tab="merc" title="回城修復傭兵">⚙ 傭兵破損</button>`;
    }

    const resBadges = run.heroStats.activeResonances
      .filter((r) => r.stacks >= 2)
      .map((r) => `<span class="res-pill" style="--rc:${r.color}">${escapeHtml(r.name.slice(0, 2))}${r.stacks}</span>`)
      .join("");

    const setBadges = (run.heroStats.activeEquipmentSets || [])
      .filter((st) => st.unlockedTiers.length > 0)
      .map((st) => `<span class="res-pill set-pill" style="--rc:${st.color}">${escapeHtml(st.name.slice(0, 2))}${st.count}</span>`)
      .join("");

    let centerHtml = "";
    const zoneLabelTxt = getZoneLabel(run.stage, run.currentZoneKey || "entrance");
    const zonePillHtml = `<span class="hud-zone-pill">🧭 ${escapeHtml(run.stage.compassLabel || "正北")}・${escapeHtml(zoneLabelTxt)}</span>`;
    let fearPaceHtml = "";
    if (run.mode === "fear") {
      const el = Math.max(0, Number(run.elapsed) || 0);
      if (el <= 180) {
        const rem = Math.ceil(180 - el);
        fearPaceHtml = `<span class="fear-pace-pill pace-gold">⚡ 跳+2剩 ${String(Math.floor(rem / 60)).padStart(2, "0")}:${String(rem % 60).padStart(2, "0")}</span>`;
      } else if (el <= 300) {
        const rem = Math.ceil(300 - el);
        fearPaceHtml = `<span class="fear-pace-pill pace-up">▲ 升+1剩 ${String(Math.floor(rem / 60)).padStart(2, "0")}:${String(rem % 60).padStart(2, "0")}</span>`;
      } else {
        fearPaceHtml = `<span class="fear-pace-pill pace-hold">⏱ 保級 +0</span>`;
      }
    }
    if (boss) {
      const tierCls = boss.isMiniBoss ? "tier-miniboss" : boss.isSubBoss ? "tier-subboss" : "tier-final";
      const tierText = boss.isMiniBoss ? "小 Boss" : boss.isSubBoss ? "關底副王" : "關底大 Boss";
      const waveTag = boss.isMiniBoss ? `波 ${wave.currentWave}/${wave.totalWaves}` : "關底";
      const shieldPct = boss.maxShield > 0 ? qPct((boss.shield / boss.maxShield) * 100) : 0;
      const bossHpPct = qPct((boss.hp / Math.max(1, boss.maxHp)) * 100);
      centerHtml = `
        <div class="boss-bar-wrap">
          <div class="boss-head-row">
            <span class="boss-tier-badge ${tierCls}">${tierText}</span>
            <span class="boss-wave-tag">${waveTag}</span>
            <span class="boss-label">${escapeHtml(boss.name)}</span>
            ${zonePillHtml}
            ${fearPaceHtml}
          </div>
          <div class="bar-track boss-track">
            <div class="bar-fill boss-fill" style="width:${bossHpPct}%"></div>
            ${shieldPct > 0 ? `<div class="boss-shield-fill" style="width:${shieldPct}%"></div>` : ""}
            <span class="bar-text">${Math.max(0, Math.round(boss.hp))} / ${boss.maxHp}${boss.shield > 0 ? ` (+${Math.round(boss.shield)}盾)` : ""}</span>
          </div>
        </div>
      `;
    } else if (wave.phase === "WAVE_BREATHER") {
      const nextMsg = wave.currentWave < wave.totalWaves
        ? `準備迎戰第 ${wave.currentWave + 1} 波…`
        : "關底首領即將降臨…";
      centerHtml = `<div class="wave-breather-pill">${zonePillHtml} 第 ${wave.currentWave}/${wave.totalWaves} 波清空！${nextMsg} <span class="stage-clock">${clockStr}</span> ${fearPaceHtml}</div>`;
    } else {
      const remMobs = Math.max(0, (wave.waveMobQuota - wave.waveSpawned) + run.enemies.length);
      centerHtml = `
        <div class="stage-timer">
          <div class="stage-timer-wave">
            ${zonePillHtml}
            <span>${escapeHtml(run.stage.name)}</span>
            <strong>第 ${wave.currentWave}/${wave.totalWaves} 波 · 剩餘 ${remMobs} 怪</strong>
            <span class="stage-clock">${clockStr}</span>
            ${fearPaceHtml}
          </div>
        </div>
      `;
    }

    const potCdPct = run.potion.cooldownTimer > 0 ? qPct((run.potion.cooldownTimer / appState.data.vessels.potion.cooldownSeconds) * 100) : 0;

    if (!hudOverlay.dataset.mounted) {
      hudOverlay.innerHTML = `
        <div class="xp-edge-track"><div class="xp-edge-fill" id="hud-xp-fill"></div></div>
        <div class="hud-top">
          <div class="hud-left" id="hud-left-slot"></div>
          <div class="hud-center" id="hud-center-slot"></div>
          <div class="hud-right">
            <button type="button" class="hud-action-btn" id="hud-report-btn" data-action="toggle-live-report" title="即時戰報 (Tab)">📊 <span>戰報</span></button>
            <button type="button" class="hud-action-btn" id="hud-gear-btn" data-action="open-drawer" data-tab="gear" title="裝備與背包（自動暫停）">☰ <span>裝備</span></button>
            <button type="button" class="hud-action-btn" id="hud-pause-btn" data-action="toggle-pause" title="暫停選單 (Esc)">⏸ <span>暫停</span></button>
          </div>
        </div>
        <div class="immunity-stall-slot" id="hud-stall-slot"></div>
        <div class="hud-bottom">
          <div class="hud-skills">
            <div class="hud-core-slot" id="hud-core-slot"></div>
            <div class="skill-pill-row" id="hud-skills-slot"></div>
          </div>
          <button class="potion-orb" id="hud-potion-btn" data-action="drink-potion" title="喝水 (Q / Space)">
            <span class="orb-liquid" id="hud-potion-liquid"></span>
            <span class="orb-cd" id="hud-potion-cd"></span>
            <span class="orb-count" id="hud-potion-count">0</span>
            <span class="orb-label">藥水</span>
          </button>
        </div>
      `;
      hudOverlay.dataset.mounted = "1";
    }

    const xpFillEl = document.getElementById("hud-xp-fill");
    if (xpFillEl) xpFillEl.style.width = `${xpPct}%`;

    const shieldVal = Math.max(0, Math.round(run.player.shield || 0));
    const shieldPct = shieldVal > 0 ? qPct((shieldVal / Math.max(1, run.heroStats.maxHp)) * 100) : 0;
    const leftSlot = document.getElementById("hud-left-slot");
    const nextLeft = `
      <div class="hp-pill-row">
        <span class="lv-badge">局L${run.level}</span>
        <span class="lv-badge lv-char">角Lv.${char.level}</span>
        ${char.unspentPoints > 0 ? `<span class="pts-dot-hud">+${char.unspentPoints}點</span>` : ""}
        <div class="bar-track hp-track">
          <div class="bar-fill hp-fill" style="width:${hpPct}%"></div>
          ${shieldPct > 0 ? `<div class="hp-shield-fill" style="width:${shieldPct}%"></div>` : ""}
          <span class="bar-text">${Math.round(run.player.hp)} / ${run.heroStats.maxHp}${shieldVal > 0 ? ` (+${shieldVal}盾)` : ""}</span>
        </div>
      </div>
      <div class="hud-mini-stats">
        ${diffBadge}
        <span>☠ ${run.kills}</span>
        <span class="gold-txt">◎ +${run.goldEarned}</span>
        ${run.unidentifiedFound > 0 ? `<span class="unid-hud">?${run.unidentifiedFound}</span>` : ""}
        ${mercPillHtml}
        ${curseBadge}
        ${buffPills}
      </div>
    `;
    if (leftSlot && leftSlot.dataset.lastHtml !== nextLeft) {
      leftSlot.innerHTML = nextLeft;
      leftSlot.dataset.lastHtml = nextLeft;
    }

    const centerSlot = document.getElementById("hud-center-slot");
    if (centerSlot && centerSlot.dataset.lastHtml !== centerHtml) {
      centerSlot.innerHTML = centerHtml;
      centerSlot.dataset.lastHtml = centerHtml;
    }

    const stallSlot = document.getElementById("hud-stall-slot");
    let stallHtml = "";
    if (run.wave?.immunityStallActive) {
      const els = Array.isArray(run.wave.immunityStallElements) ? run.wave.immunityStallElements : [];
      const elLabels = els
        .map((el) => appState.data.maps.damageElements?.get(el)?.shortLabel || el)
        .join("、");
      stallHtml = `
        <div class="immunity-stall-banner" role="status">
          <span>⚠ 遭遇${elLabels ? `「${escapeHtml(elLabels)}」` : ""}屬性免疫停滯！建議搭配破免咒符或雙屬性技能</span>
          <button class="btn btn-sm btn-secondary" data-action="go-town">撤回城鎮調裝</button>
        </div>
      `;
    }
    if (stallSlot && stallSlot.dataset.lastHtml !== stallHtml) {
      stallSlot.innerHTML = stallHtml;
      stallSlot.dataset.lastHtml = stallHtml;
    }

    const muteBtn = document.getElementById("hud-mute-btn");
    if (muteBtn) muteBtn.textContent = audio.isMuted() ? "🔇" : "🔊";

    const fsBtn = document.getElementById("hud-fs-btn");
    if (fsBtn) fsBtn.textContent = document.fullscreenElement || document.webkitFullscreenElement ? "⤫" : "⛶";

    const coreSlot = document.getElementById("hud-core-slot");
    const coreDesc = getCoreHudDescriptor(run, appState.data);
    if (coreSlot && coreDesc) {
      const pipsHtml = coreDesc.maxPips > 0
        ? `<span class="hud-core-pips">${Array.from({ length: coreDesc.maxPips }, (_, idx) => `<span class="hud-core-pip ${idx < coreDesc.pips ? "on" : ""}"></span>`).join("")}</span>`
        : "";
      const nextCore = `
        <div class="hud-core-bar ${coreDesc.active ? "active" : ""} ${coreDesc.lowHpLock ? "low-lock" : ""}" style="--cc:${coreDesc.color}">
          <span class="hud-core-label">${escapeHtml(coreDesc.label)}</span>
          <div class="hud-core-track"><div class="hud-core-fill" style="width:${qPct(coreDesc.pct)}%"></div></div>
          ${pipsHtml}
          <span class="hud-core-status">${escapeHtml(coreDesc.statusText)}</span>
        </div>
      `;
      if (coreSlot.dataset.lastHtml !== nextCore) {
        coreSlot.innerHTML = nextCore;
        coreSlot.dataset.lastHtml = nextCore;
      }
    }

    const skillsSlot = document.getElementById("hud-skills-slot");
    const nextSkills = `<span class="hud-slot-cap" title="出戰主動技能欄上限（凡塵6 / 蝕月8 / 神譴10）">主動 ${run.skills.length}/${maxSlots}</span>${skillTiles}${resBadges}${setBadges}`;
    if (skillsSlot && skillsSlot.dataset.lastHtml !== nextSkills) {
      skillsSlot.innerHTML = nextSkills;
      skillsSlot.dataset.lastHtml = nextSkills;
    }

    const potBtn = document.getElementById("hud-potion-btn");
    if (potBtn) {
      potBtn.classList.toggle("empty", run.potion.charges <= 0);
      potBtn.disabled = run.potion.charges <= 0 || run.potion.cooldownTimer > 0;
    }
    const potLiq = document.getElementById("hud-potion-liquid");
    if (potLiq) potLiq.style.height = `${(run.potion.charges / run.potion.maxCharges) * 100}%`;
    const potCd = document.getElementById("hud-potion-cd");
    if (potCd) {
      potCd.style.height = `${potCdPct}%`;
      potCd.style.display = potCdPct > 0 ? "block" : "none";
    }
    const potCnt = document.getElementById("hud-potion-count");
    if (potCnt) potCnt.textContent = String(run.potion.charges);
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

  function formatMmSs(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
  }

  function formatMsClock(ms) {
    const safe = Math.max(0, Number(ms) || 0);
    const totalSec = Math.floor(safe / 1000);
    const tenths = Math.floor((safe % 1000) / 100);
    return `${formatMmSs(totalSec)}.${tenths}`;
  }

  function formatWallTime(tsMs) {
    if (!tsMs) return "--:--:--";
    try {
      const d = new Date(Number(tsMs));
      return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}`;
    } catch {
      return "--:--:--";
    }
  }

  function getLadderCountdownLabel(nextRefreshAtMs) {
    if (!nextRefreshAtMs) return "05:00";
    const remSec = Math.max(0, Math.ceil((Number(nextRefreshAtMs) - Date.now()) / 1000));
    return formatMmSs(remSec);
  }

  function renderLadderClearStatusHtml(run) {
    if (!run || run.mode !== "fear") return "";
    const up = run.ladderUploadResult;
    const ls = handlers.getLadderState?.() || {};
    let body = "";
    if (!up) {
      body = `<div class="muted-sm">正在準備異常檢查…</div>`;
    } else if (up.status === "rejected") {
      const errs = (up.hardErrors || []).map((e) => `<li>${escapeHtml(e)}</li>`).join("");
      body = `
        <div class="lclear-head lclear-bad">🚫 異常檢查未通過（不可上傳天梯）</div>
        <ul class="lclear-err-list">${errs}</ul>
      `;
    } else if (up.status === "uploading") {
      body = `<div class="lclear-head lclear-info">⏳ 異常檢查通過！正在上傳雲端複驗…</div>`;
    } else if (up.status === "approved") {
      const rem = getLadderCountdownLabel(up.nextRefreshAtMs || ls.lastMeta?.nextRefreshAtMs);
      body = `
        <div class="lclear-head lclear-ok">✅ 已通過前後端雙重驗證並登錄雲端</div>
        <div class="muted-sm">將於下次 5 分鐘結算更新正式名次（倒數 ${rem}）</div>
      `;
    } else if (up.status === "pending_review") {
      const flags = (up.softFlags || []).map((f) => `<span class="lclear-flag">${escapeHtml(f)}</span>`).join("");
      body = `
        <div class="lclear-head lclear-warn">⏳ 成績已送入管理員複審佇列（暫不計入正式名次）</div>
        ${flags ? `<div class="lclear-flags">${flags}</div>` : ""}
      `;
    } else if (up.status === "queued") {
      body = `<div class="lclear-head lclear-info">📡 目前離線，已暫存待傳佇列，連網後將自動補傳。</div>`;
    } else if (up.status === "guest_pending") {
      const flagNote = up.verdict === "pending_review" ? "（高 DPS 邊界，上傳後將由管理員複審）" : "";
      body = `
        <div class="lclear-head lclear-ok">✅ 本場離線挑戰已通過異常預檢！${flagNote}</div>
        <div class="lclear-actions">
          <button type="button" class="btn btn-sm btn-primary" data-action="ladder-upload-guest">🔐 登入 Google 並上傳本場成績</button>
        </div>
      `;
    }
    return `
      <div class="ladder-clear-box">
        ${body}
        <div class="lclear-footer">
          <button type="button" class="btn btn-sm btn-ghost" data-action="open-ladder" data-tier="${run.fearTier}">🏆 開啟天梯榜 (T${run.fearTier})</button>
        </div>
      </div>
    `;
  }

  function renderLadderSnapshotSubHtml(entry, ls) {
    if (!entry) return "";
    const snap = entry.buildSnapshot || {};
    const data = appState.data;
    const pan = data.maps.pantheons.get(entry.pantheonId);
    const equipped = snap.equipped || {};
    const slotList = (data.vessels.equipmentSlots || []).map((s) => {
      const it = equipped[s.id];
      if (!it) return `<div class="lsnap-slot empty"><span>${escapeHtml(s.name)}</span><em>空</em></div>`;
      const rc = data.treasure.rarities[it.rarity === "crafted" || it.rarity === "runeword" ? "runecraft" : it.rarity]?.color || "#e2e8f0";
      const badges = [
        it.ethereal ? "虛質" : "",
        it.corrupted ? "🔒" : "",
        (it.sockets || 0) > 0 ? `${it.sockets}孔` : "",
      ].filter(Boolean).join(" ");
      const affStr = (it.affixes || []).slice(0, 3).map((a) => `${a.label || a.stat}`).filter(Boolean).join(" / ");
      return `
        <div class="lsnap-slot" style="--rc:${rc}">
          <div class="lsnap-slot-head">
            <span class="muted-sm">${escapeHtml(s.name)}</span>
            <strong style="color:${rc}">${escapeHtml(it.name || it.baseName || it.baseId)}</strong>
          </div>
          <div class="lsnap-slot-meta">${badges ? `${badges} · ` : ""}iLvl ${it.ilvl || 1}${affStr ? ` · ${escapeHtml(affStr)}` : ""}</div>
        </div>
      `;
    }).join("");

    const skillSrc = (snap.finalSkills && snap.finalSkills.length > 0)
      ? snap.finalSkills.map((fs) => {
          const sd = data.maps.skills.get(fs.id);
          return `<span class="lsnap-chip" style="--cc:${escapeHtml(sd?.color || "#38bdf8")}">${escapeHtml(sd?.name || fs.id)} Lv.${(fs.level || 1) + (fs.runBonusLevel || 0)}</span>`;
        }).join("")
      : (snap.activeSkillIds || []).map((id) => {
          const sd = data.maps.skills.get(id);
          return `<span class="lsnap-chip" style="--cc:${escapeHtml(sd?.color || "#38bdf8")}">${escapeHtml(sd?.name || id)} Lv.${snap.treeRanks?.[id] || 1}</span>`;
        }).join("");

    const sunderHtml = (snap.sunderElements || []).length > 0
      ? (snap.sunderElements || []).map((el) => `<span class="sunder-chip">${escapeHtml(data.maps.damageElements?.get(el)?.shortLabel || el)} 破免</span>`).join("")
      : `<span class="muted-sm">無破免咒符</span>`;

    const sources = (entry.topDamageSources || []).slice(0, 5);
    const totalSrc = sources.reduce((s, e) => s + (Number(e.damage) || 0), 0) || 1;
    const barsHtml = sources.map((src) => {
      const pct = ((Number(src.damage) || 0) / totalSrc) * 100;
      return `
        <div class="report-bar-row">
          <div class="report-bar-meta">
            <span>${escapeHtml(src.name)}</span>
            <span class="muted-sm">${Math.round(src.damage || 0).toLocaleString()} (${pct.toFixed(1)}%)</span>
          </div>
          <div class="report-bar-track"><div class="report-bar-fill" style="width:${Math.max(2, pct).toFixed(1)}%;background:${escapeHtml(src.color || "#facc15")}"></div></div>
        </div>
      `;
    }).join("");

    const isMine = entry.isMine || (ls.ownerTag && entry.ownerTag === ls.ownerTag);
    const flagsHtml = (entry.softFlags || []).length > 0
      ? `<div class="lclear-flags" style="margin-bottom:8px">${entry.softFlags.map((f) => `<span class="lclear-flag">${escapeHtml(f)}</span>`).join("")}</div>`
      : "";

    return `
      <div class="ladder-submodal-backdrop" data-action="ladder-close-snapshot-bg">
        <div class="ladder-submodal bevel-panel" role="dialog" aria-modal="true" aria-label="通關配裝與戰報快照">
          <div class="modal-head-row">
            <div>
              <div class="eyebrow">BUILD SNAPSHOT · T${entry.fearTier} · ${escapeHtml(pan?.shortName || entry.pantheonId)}</div>
              <h3>${escapeHtml(entry.displayName)} — ${escapeHtml(entry.charName)}（Lv.${entry.level}）</h3>
            </div>
            <button type="button" class="btn btn-sm btn-ghost" data-action="ladder-close-snapshot">✕ 返回</button>
          </div>
          ${flagsHtml}
          <div class="summary-grid" style="margin:8px 0 12px">
            <div>恐懼層數<strong>T${entry.fearTier}</strong></div>
            <div>通關時間<strong>${formatMsClock(entry.clearTimeMs)}</strong></div>
            <div>場均 DPS<strong>${Math.round(entry.avgDps || 0).toLocaleString()}</strong></div>
            <div>峰值 DPS<strong>${Math.round(entry.peakDps || 0).toLocaleString()}</strong></div>
            <div>單發最高傷<strong>${Math.round(entry.maxSingleHit || 0).toLocaleString()}</strong></div>
            <div>總擊殺<strong>${Math.round(entry.kills || 0).toLocaleString()}</strong></div>
          </div>
          <div class="stats-sub-title">主動技能與破免咒符</div>
          <div class="lsnap-chip-row">${skillSrc || `<span class="muted-sm">無資料</span>`}</div>
          <div class="sunder-strip" style="margin-top:6px">${sunderHtml}</div>
          <div class="stats-sub-title" style="margin-top:10px">前 5 傷害來源佔比</div>
          <div class="report-bars">${barsHtml || `<div class="muted-sm">無傷害紀錄</div>`}</div>
          <div class="stats-sub-title" style="margin-top:10px">10 格通關凍結配裝</div>
          <div class="ladder-snapshot-grid">${slotList}</div>
          <div class="modal-actions" style="margin-top:12px">
            ${
              !isMine && entry.status === "approved"
                ? `<button type="button" class="btn btn-sm btn-report" data-action="ladder-open-report" data-sub-id="${escapeHtml(entry.submissionId)}" data-dname="${escapeHtml(entry.displayName)}" data-cname="${escapeHtml(entry.charName)}" data-tier="${entry.fearTier}" data-ms="${entry.clearTimeMs}">🚩 檢舉此紀錄</button>`
                : ""
            }
            <button type="button" class="btn btn-sm btn-secondary" data-action="ladder-close-snapshot">關閉快照</button>
          </div>
        </div>
      </div>
    `;
  }

  function renderLadderReportSubHtml(target, ls) {
    if (!target) return "";
    const reasons = [
      { id: "suspicious_time", label: "通關時間異常" },
      { id: "suspicious_dps", label: "傷害／DPS 異常" },
      { id: "illegal_gear", label: "裝備或技能異常" },
      { id: "other", label: "其他原因" },
    ];
    return `
      <div class="ladder-submodal-backdrop" data-action="ladder-close-report-bg">
        <div class="ladder-submodal ladder-report-box bevel-panel" role="dialog" aria-modal="true" aria-label="檢舉天梯紀錄">
          <div class="modal-head-row">
            <div>
              <div class="eyebrow danger">REPORT ENTRY</div>
              <h3>🚩 檢舉可疑紀錄</h3>
            </div>
            <button type="button" class="btn btn-sm btn-ghost" data-action="ladder-close-report">✕</button>
          </div>
          <div class="muted-sm" style="margin:6px 0 10px">
            目標：<strong>${escapeHtml(target.displayName)}</strong> / ${escapeHtml(target.charName)} · T${target.fearTier} · ${formatMsClock(target.clearTimeMs)}
          </div>
          ${
            !ls.signedIn
              ? `<div class="lclear-head lclear-warn" style="margin-bottom:10px">請先登入 Google 帳號以防止惡意洗檢舉。</div>
                 <div class="modal-actions">
                   <button type="button" class="btn btn-primary" data-action="ladder-signin">🔐 Google 登入</button>
                   <button type="button" class="btn btn-ghost" data-action="ladder-close-report">取消</button>
                 </div>`
              : `<div class="ladder-report-reasons">
                   ${reasons
                     .map(
                       (r) => `<button type="button" class="sort-pill ${ladderReportReason === r.id ? "active" : ""}" data-action="ladder-pick-reason" data-reason="${r.id}">${r.label}</button>`
                     )
                     .join("")}
                 </div>
                 <textarea id="ladder-report-detail" class="ladder-report-textarea" maxlength="240" placeholder="補充說明（選填，最多 240 字，例如：傷害與裝備明顯不符）">${escapeHtml(ladderReportDetail)}</textarea>
                 <div class="modal-actions" style="margin-top:10px">
                   <button type="button" class="btn btn-report-submit" data-action="ladder-submit-report" data-sub-id="${escapeHtml(target.submissionId)}">送出檢舉</button>
                   <button type="button" class="btn btn-ghost" data-action="ladder-close-report">取消</button>
                 </div>`
          }
        </div>
      </div>
    `;
  }

  function renderLadderModal() {
    if (!ladderModalOverlay) return;
    const open = Boolean(appState.ladderModalOpen);
    ladderModalOverlay.classList.toggle("active", open);
    if (!open) return;

    const ls = handlers.getLadderState?.() || {};
    const boardState = ls.board || {};
    const boardData = boardState.data || {};
    const meta = boardData.generatedAtMs ? boardData : ls.lastMeta || {};
    const data = appState.data;
    const view = appState.ladderView || "tier";
    const curTier = Math.max(1, Math.round(Number(appState.ladderTier) || 1));
    const curPan = appState.ladderPantheon || "all";

    const availableTiers = Array.isArray(meta.availableTiers) && meta.availableTiers.length > 0
      ? meta.availableTiers
      : [1];
    const pendingTotal = (ls.adminQueue?.pendingSubmissions?.length || 0) + (ls.adminQueue?.openReports?.length || 0);

    const authHtml = ls.signedIn
      ? `<div class="ladder-auth-bar">
           <span class="ladder-user-pill">🟢 ${escapeHtml(ls.displayName || "挑戰者")}${ls.isAdmin ? ` <em class="admin-tag">管理員</em>` : ""}</span>
           ${
             ladderEditNickOpen
               ? `<input id="ladder-nick-input" class="inv-search-input ladder-nick-input" type="text" maxlength="24" value="${escapeHtml(ladderNickDraft)}" placeholder="1–24 字暱稱">
                  <button type="button" class="btn btn-sm btn-primary" data-action="ladder-save-nick">儲存</button>
                  <button type="button" class="btn btn-sm btn-ghost" data-action="ladder-toggle-nick">取消</button>`
               : `<button type="button" class="btn btn-sm btn-ghost" data-action="ladder-toggle-nick">✎ 改暱稱</button>`
           }
           <button type="button" class="btn btn-sm btn-ghost" data-action="ladder-signout">登出</button>
         </div>`
      : `<div class="ladder-auth-bar">
           <span class="muted-sm">免登入看榜；上傳與檢舉需登入</span>
           <button type="button" class="btn btn-sm btn-primary" data-action="ladder-signin">🔐 Google 登入</button>
           ${
             ls.authFallbackUrl
               ? `<a class="btn btn-sm btn-secondary" href="${escapeHtml(ls.authFallbackUrl)}" target="_blank" rel="noopener noreferrer">在新分頁開啟登入</a>`
               : ""
           }
         </div>`;

    const tabsHtml = `
      <div class="ladder-tabs" role="tablist">
        <button type="button" class="sort-pill ${view === "tier" ? "active" : ""}" data-action="ladder-set-view" data-view="tier">⚡ 各層競速榜</button>
        <button type="button" class="sort-pill ${view === "overview" ? "active" : ""}" data-action="ladder-set-view" data-view="overview">👑 最高層總覽</button>
        ${ls.signedIn ? `<button type="button" class="sort-pill ${view === "mine" ? "active" : ""}" data-action="ladder-set-view" data-view="mine">📋 我的紀錄 (${ls.mySubmissions?.length || 0})</button>` : ""}
        ${ls.isAdmin ? `<button type="button" class="sort-pill ${view === "admin" ? "active" : ""}" data-action="ladder-set-view" data-view="admin">🛡 待審核 (${pendingTotal})</button>` : ""}
      </div>
    `;

    let bodyHtml = "";
    if (view === "tier" || view === "overview") {
      const tierBarHtml = view === "tier"
        ? `<div class="ladder-tier-bar">
             <span class="muted-sm">層數：</span>
             ${availableTiers.slice(0, 12).map((t) => `<button type="button" class="sort-pill ${curTier === t ? "active" : ""}" data-action="ladder-set-tier" data-tier="${t}">T${t}</button>`).join("")}
             <span class="ladder-tier-jump">
               <input id="ladder-tier-input" type="number" min="1" max="500" value="${curTier}" aria-label="指定恐懼層數">
               <button type="button" class="btn btn-sm btn-ghost" data-action="ladder-jump-tier">前往</button>
             </span>
           </div>`
        : "";

      const panBarHtml = `
        <div class="ladder-pan-bar">
          <button type="button" class="sort-pill ${curPan === "all" ? "active" : ""}" data-action="ladder-set-pantheon" data-pantheon="all">全神系</button>
          ${(data.pantheons?.pantheons || [])
            .map(
              (p) => `<button type="button" class="sort-pill ${curPan === p.id ? "active" : ""}" data-action="ladder-set-pantheon" data-pantheon="${p.id}" style="--pc:${escapeHtml(p.color || "#94a3b8")}">${escapeHtml(p.shortName || p.name)}</button>`
            )
            .join("")}
        </div>
      `;

      const entries = Array.isArray(boardData.entries) ? boardData.entries : [];
      let rowsHtml = "";
      if (boardState.loading && entries.length === 0) {
        rowsHtml = `<div class="ladder-empty">正在讀取雲端天梯快照…</div>`;
      } else if (boardState.error && entries.length === 0) {
        rowsHtml = `<div class="ladder-empty danger">${escapeHtml(boardState.error)}</div>`;
      } else if (entries.length === 0) {
        rowsHtml = `<div class="ladder-empty">目前此分類尚無通關紀錄。前往恐懼領域 T${curTier} 挑戰，搶下首筆紀錄！</div>`;
      } else {
        rowsHtml = `
          <div class="ladder-table-wrap">
            <table class="ladder-table">
              <thead>
                <tr>
                  <th>名次</th>
                  <th>玩家 / 角色</th>
                  <th>神系</th>
                  ${view === "overview" ? `<th>層數</th>` : ""}
                  <th>通關時間</th>
                  <th>等級</th>
                  <th>場均 / 峰值 DPS</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                ${entries
                  .map((e) => {
                    const medal = e.rank === 1 ? "🥇" : e.rank === 2 ? "🥈" : e.rank === 3 ? "🥉" : `#${e.rank}`;
                    const pDef = data.maps.pantheons.get(e.pantheonId);
                    const isMine = Boolean(ls.ownerTag && e.ownerTag === ls.ownerTag);
                    return `
                      <tr class="${isMine ? "is-mine" : ""}">
                        <td class="lt-rank">${medal}</td>
                        <td class="lt-name">
                          <strong>${escapeHtml(e.displayName)}</strong>${isMine ? ` <span class="mine-tag">我</span>` : ""}
                          <div class="muted-sm">${escapeHtml(e.charName)}</div>
                        </td>
                        <td><span class="pan-pill" style="color:${escapeHtml(pDef?.color || "#cbd5e1")}">${escapeHtml(pDef?.shortName || e.pantheonId)}</span></td>
                        ${view === "overview" ? `<td class="lt-tier">T${e.fearTier}</td>` : ""}
                        <td class="lt-time">${formatMsClock(e.clearTimeMs)}</td>
                        <td>Lv.${e.level}</td>
                        <td class="lt-dps">${Math.round(e.avgDps || 0).toLocaleString()} / ${Math.round(e.peakDps || 0).toLocaleString()}</td>
                        <td class="lt-ops">
                          <button type="button" class="btn btn-sm btn-ghost" data-action="ladder-inspect-entry" data-sub-id="${escapeHtml(e.submissionId)}">🔍 配裝</button>
                          <button type="button" class="btn btn-sm btn-report" data-action="ladder-open-report" data-sub-id="${escapeHtml(e.submissionId)}" data-dname="${escapeHtml(e.displayName)}" data-cname="${escapeHtml(e.charName)}" data-tier="${e.fearTier}" data-ms="${e.clearTimeMs}" ${isMine ? `disabled title="無法檢舉自己的紀錄"` : `title="檢舉此筆紀錄"`}>🚩 檢舉</button>
                        </td>
                      </tr>
                    `;
                  })
                  .join("")}
              </tbody>
            </table>
          </div>
        `;
      }
      bodyHtml = `${tierBarHtml}${panBarHtml}${rowsHtml}`;
    } else if (view === "mine") {
      const pendingCnt = ls.pendingCount || 0;
      const queueBar = pendingCnt > 0
        ? `<div class="ladder-queue-bar">
             <span>📡 本機尚有 <strong>${pendingCnt}</strong> 筆待補傳成績</span>
             <button type="button" class="btn btn-sm btn-primary" data-action="ladder-flush-queue">立即補傳</button>
           </div>`
        : "";
      const mine = ls.mySubmissions || [];
      bodyHtml = `${queueBar}${
        mine.length === 0
          ? `<div class="ladder-empty">你尚未有已上傳的恐懼領域天梯紀錄。</div>`
          : `<div class="ladder-table-wrap"><table class="ladder-table">
               <thead><tr><th>狀態</th><th>角色</th><th>層數</th><th>耗時</th><th>場均 DPS</th><th>快照</th></tr></thead>
               <tbody>${mine
                 .map((m) => {
                   const stLbl =
                     m.status === "approved"
                       ? `<span class="st-ok">✅ 正式上榜</span>`
                       : m.status === "pending_review"
                       ? `<span class="st-warn">⏳ 複審中</span>`
                       : `<span class="st-bad">🚫 已駁回</span>`;
                   return `<tr>
                     <td>${stLbl}</td>
                     <td>${escapeHtml(m.charName)}</td>
                     <td>T${m.fearTier}</td>
                     <td>${formatMsClock(m.clearTimeMs)}</td>
                     <td>${Math.round(m.avgDps || 0).toLocaleString()}</td>
                     <td><button type="button" class="btn btn-sm btn-ghost" data-action="ladder-inspect-entry" data-sub-id="${escapeHtml(m.submissionId)}">🔍 配裝</button></td>
                   </tr>`;
                 })
                 .join("")}</tbody>
             </table></div>`
      }`;
    } else if (view === "admin" && ls.isAdmin) {
      const aTab = appState.ladderAdminTab || "pending";
      const pList = ls.adminQueue?.pendingSubmissions || [];
      const rList = ls.adminQueue?.openReports || [];
      const subTabs = `
        <div class="ladder-tier-bar">
          <button type="button" class="sort-pill ${aTab === "pending" ? "active" : ""}" data-action="ladder-admin-tab" data-tab="pending">系統軟標記 (${pList.length})</button>
          <button type="button" class="sort-pill ${aTab === "reports" ? "active" : ""}" data-action="ladder-admin-tab" data-tab="reports">玩家檢舉 (${rList.length})</button>
        </div>
      `;
      let adminItems = "";
      if (aTab === "pending") {
        adminItems = pList.length === 0
          ? `<div class="ladder-empty">目前無待審核的軟標記紀錄。</div>`
          : pList.map((s) => `
              <div class="ladder-admin-card">
                <div class="lac-head">
                  <strong>${escapeHtml(s.displayName)} / ${escapeHtml(s.charName)}</strong>
                  <span>T${s.fearTier} · ${formatMsClock(s.clearTimeMs)} · 場均 ${Math.round(s.avgDps || 0).toLocaleString()} / 峰 ${Math.round(s.peakDps || 0).toLocaleString()}</span>
                </div>
                <div class="lclear-flags">${(s.softFlags || []).map((f) => `<span class="lclear-flag">${escapeHtml(f)}</span>`).join("")}</div>
                <div class="lac-actions">
                  <button type="button" class="btn btn-sm btn-ghost" data-action="ladder-inspect-entry" data-sub-id="${escapeHtml(s.submissionId)}">🔍 配裝</button>
                  <button type="button" class="btn btn-sm btn-primary" data-action="ladder-admin-review" data-review-action="approve" data-sub-id="${escapeHtml(s.submissionId)}">✅ 核准上榜</button>
                  <button type="button" class="btn btn-sm btn-danger-ghost" data-action="ladder-admin-review" data-review-action="reject" data-sub-id="${escapeHtml(s.submissionId)}">❌ 駁回</button>
                </div>
              </div>
            `).join("");
      } else {
        adminItems = rList.length === 0
          ? `<div class="ladder-empty">目前無待處理的玩家檢舉。</div>`
          : rList.map((r) => `
              <div class="ladder-admin-card">
                <div class="lac-head">
                  <strong>檢舉：${escapeHtml(r.targetDisplayName)} / ${escapeHtml(r.targetCharName)} (T${r.targetFearTier} · ${formatMsClock(r.targetClearTimeMs)})</strong>
                  <span class="st-warn">${escapeHtml(r.reasonLabel || r.reasonCode)}</span>
                </div>
                <div class="muted-sm">檢舉人：${escapeHtml(r.reporterName || "挑戰者")}${r.detail ? ` · 說明：「${escapeHtml(r.detail)}」` : ""}</div>
                <div class="lac-actions">
                  <button type="button" class="btn btn-sm btn-ghost" data-action="ladder-inspect-entry" data-sub-id="${escapeHtml(r.submissionId)}">🔍 配裝</button>
                  <button type="button" class="btn btn-sm btn-danger-ghost" data-action="ladder-admin-review" data-review-action="reject" data-sub-id="${escapeHtml(r.submissionId)}">❌ 駁回並下榜</button>
                  <button type="button" class="btn btn-sm btn-secondary" data-action="ladder-admin-review" data-review-action="dismiss_report" data-report-id="${escapeHtml(r.reportId)}">忽略檢舉</button>
                </div>
              </div>
            `).join("");
      }
      bodyHtml = `${subTabs}<div class="ladder-admin-list">${adminItems}</div>`;
    }

    ladderModalOverlay.innerHTML = `
      <div class="modal-card bevel-panel ladder-modal">
        <div class="ladder-header">
          <div>
            <div class="eyebrow">FEAR REALM LEADERBOARD · 常駐天梯榜</div>
            <h2>🏆 恐懼領域天梯排行榜</h2>
          </div>
          <div class="ladder-header-right">
            <span class="ladder-countdown-pill">上次更新 ${formatWallTime(meta.generatedAtMs)} · 下次更新倒數 <strong id="ladder-countdown-text">${getLadderCountdownLabel(meta.nextRefreshAtMs)}</strong></span>
            <button type="button" class="btn btn-sm btn-ghost" data-action="ladder-refresh" title="同步雲端最新快照">↻ 刷新</button>
            <button type="button" class="btn btn-sm btn-ghost" data-action="close-ladder">✕ 關閉</button>
          </div>
        </div>
        ${authHtml}
        ${tabsHtml}
        <div class="ladder-body">${bodyHtml}</div>
        ${renderLadderSnapshotSubHtml(appState.ladderSnapshotEntry, ls)}
        ${renderLadderReportSubHtml(appState.ladderReportTarget, ls)}
      </div>
    `;
  }

  function getSortedDamageSources(run) {
    const entries = Object.values(run?.damageBySource || {}).filter((e) => e && e.damage > 0);
    entries.sort((a, b) => b.damage - a.damage);
    const total = entries.reduce((sum, e) => sum + e.damage, 0);
    return { entries, total };
  }

  function renderBattleReportHtml(run, { isGameOver = false } = {}) {
    const { entries, total } = getSortedDamageSources(run);
    const elapsed = Math.max(1, Number(run?.elapsed) || 1);
    const avgDps = Math.round((run?.damageDealt || total || 0) / elapsed);
    const peakDps = Math.round(Math.max(avgDps, Number(run?.telemetry?.peakDps) || 0, Number(run?.liveDps) || 0));

    let killerHtml = "";
    if (isGameOver && run?.killerInfo) {
      const k = run.killerInfo;
      const hitsHtml = (k.recentHits || [])
        .map(
          (h) =>
            `<span class="killer-hit-pill">${h.ts.toFixed(1)}s ${escapeHtml(h.sourceName)} -${h.hpDmg}${h.shieldAbsorbed > 0 ? `(盾${h.shieldAbsorbed})` : ""}</span>`
        )
        .join("");
      killerHtml = `
        <div class="killer-box">
          <div class="killer-head">
            <span>💀 致命來源：<strong>${escapeHtml(k.name)}</strong>（${escapeHtml(k.tier)}）</span>
            <span class="killer-dmg">致命傷 -${k.hpDmg}${k.totalDmg > k.hpDmg ? `（總傷 ${k.totalDmg}）` : ""}</span>
          </div>
          ${hitsHtml ? `<div class="killer-timeline">${hitsHtml}</div>` : ""}
        </div>
      `;
    }

    let barsHtml = "";
    if (entries.length > 0) {
      barsHtml = `
        <div class="report-block">
          <div class="report-head">
            <span>傷害來源佔比</span>
            <span class="muted-sm">總傷 ${Math.round(total).toLocaleString()} · 均 DPS ${avgDps.toLocaleString()} · 峰 DPS ${peakDps.toLocaleString()}</span>
          </div>
          <div class="report-bars">
            ${entries
              .slice(0, 8)
              .map((e) => {
                const pct = total > 0 ? (e.damage / total) * 100 : 0;
                const critPct = e.hits > 0 ? Math.round((e.crits / e.hits) * 100) : 0;
                return `
                  <div class="report-bar-row">
                    <div class="report-bar-meta">
                      <span>${escapeHtml(e.name)}</span>
                      <span class="muted-sm">${e.damage.toLocaleString()} (${pct.toFixed(1)}%)${critPct > 0 ? ` · 暴${critPct}%` : ""}</span>
                    </div>
                    <div class="report-bar-track"><div class="report-bar-fill" style="width:${Math.max(2, pct).toFixed(1)}%;background:${escapeHtml(e.color || "#facc15")}"></div></div>
                  </div>
                `;
              })
              .join("")}
          </div>
        </div>
      `;
    }

    const drops = Array.isArray(run?.notableDrops) ? run.notableDrops : [];
    let dropsHtml = "";
    if (drops.length > 0) {
      dropsHtml = `
        <div class="report-block">
          <div class="report-head"><span>本場重點戰利品（${drops.length}）</span></div>
          <div class="notable-drops-strip">
            ${drops
              .slice(0, 14)
              .map((d) => {
                const col =
                  d.rarity === "mythic"
                    ? "#f59e0b"
                    : d.rarity === "set"
                    ? "#22c55e"
                    : d.rarity === "runecraft"
                    ? "#38bdf8"
                    : "#93c5fd";
                return `<span class="notable-pill" style="--rc:${col}">${escapeHtml(d.name)}</span>`;
              })
              .join("")}
          </div>
        </div>
      `;
    }

    return `${killerHtml}${barsHtml}${dropsHtml}`;
  }

  function renderLiveReportPanel() {
    if (!liveReportPanel) return;
    const run = appState.run;
    const open = Boolean(appState.liveReportOpen && run && (appState.state === "PLAYING" || appState.state === "PAUSED"));
    liveReportPanel.classList.toggle("open", open);
    if (!open) return;

    const elapsed = Math.max(0.1, Number(run.elapsed) || 0.1);
    const { entries, total } = getSortedDamageSources(run);
    const avgDps = Math.round((run.damageDealt || total || 0) / Math.max(1, elapsed));
    const liveDps = Math.round(Number(run.liveDps) || avgDps);
    const peakDps = Math.round(Math.max(liveDps, avgDps, Number(run.telemetry?.peakDps) || 0));

    let fearHtml = "";
    if (run.mode === "fear") {
      if (elapsed <= 180) {
        fearHtml = `<div class="lr-fear pace-gold">⚡ 距 3 分鐘跳 +2 層：<strong>${formatMmSs(Math.ceil(180 - elapsed))}</strong></div>`;
      } else if (elapsed <= 300) {
        fearHtml = `<div class="lr-fear pace-up">▲ 距 5 分鐘升 +1 層：<strong>${formatMmSs(Math.ceil(300 - elapsed))}</strong></div>`;
      } else {
        fearHtml = `<div class="lr-fear pace-hold">⏱ 已逾 5 分鐘（保級 +0，照常領獎）</div>`;
      }
    }

    const topBars = entries
      .slice(0, 5)
      .map((e) => {
        const pct = total > 0 ? (e.damage / total) * 100 : 0;
        return `
          <div class="lr-row">
            <div class="lr-row-meta"><span>${escapeHtml(e.name)}</span><span>${pct.toFixed(0)}%</span></div>
            <div class="report-bar-track"><div class="report-bar-fill" style="width:${Math.max(2, pct).toFixed(1)}%;background:${escapeHtml(e.color || "#facc15")}"></div></div>
          </div>
        `;
      })
      .join("");

    const latestDrops = (run.notableDrops || [])
      .slice(0, 3)
      .map((d) => `<div class="lr-drop">· ${escapeHtml(d.name)}</div>`)
      .join("");

    liveReportPanel.innerHTML = `
      <div class="lr-head">
        <strong>📊 即時戰報 (Tab)</strong>
        <button type="button" class="lr-close" data-action="toggle-live-report" aria-label="關閉即時戰報">✕</button>
      </div>
      ${fearHtml}
      <div class="lr-dps-grid">
        <div><span>即時 DPS</span><strong>${liveDps.toLocaleString()}</strong></div>
        <div><span>峰值 DPS</span><strong>${peakDps.toLocaleString()}</strong></div>
        <div><span>平均 DPS</span><strong>${avgDps.toLocaleString()}</strong></div>
      </div>
      <div class="lr-sec-title">前 5 傷害來源</div>
      ${topBars || `<div class="muted-sm">尚無傷害紀錄</div>`}
      <div class="lr-loot-meta">暗金 <b>${run.mythicsFound || 0}</b> · 綠裝 <b>${run.setsFound || 0}</b> · 符文 <b>${run.runesFound || 0}</b> · 咒符 <b>${run.charmsFound || 0}</b></div>
      ${latestDrops ? `<div class="lr-drops">${latestDrops}</div>` : ""}
    `;
  }

  function renderPauseOverlay() {
    if (!pauseOverlay) return;
    const isPaused = appState.state === "PAUSED" && !appState._autoPausedByDrawer && !appState.drawerOpen;
    pauseOverlay.classList.toggle("active", isPaused);
    if (!isPaused || !appState.run) return;
    const run = appState.run;
    const shared = getShared();
    const curQ = shared.vfx?.quality || "standard";
    const curDmgNum = shared.vfx?.damageNumbers || "off";
    const curAutoScale = shared.vfx?.autoScale !== false;
    const isFs = Boolean(document.fullscreenElement || document.webkitFullscreenElement);
    const curMove = shared.moveControlMode === "joystick" ? "joystick" : "mouse_follow";
    const titleLabel =
      run.mode === "fear"
        ? `恐懼領域 第 ${run.fearTier} 層`
        : `[${run.stage.difficultyName || "凡塵"}] ${run.stage.name}`;

    pauseOverlay.innerHTML = `
      <div class="modal-card bevel-panel pause-modal">
        <div class="eyebrow">PAUSED · 戰鬥暫停</div>
        <h2>${escapeHtml(titleLabel)}</h2>
        <div class="muted-sm" style="margin-bottom:10px">戰鬥與計時器已凍結 · 已耗時 <strong>${formatMmSs(run.elapsed)}</strong> · 擊殺 <strong>${run.kills}</strong></div>

        <div class="pause-setting-group">
          <div class="field-row">
            <span>畫面模式</span>
            <button type="button" class="btn btn-sm btn-secondary" data-action="toggle-fullscreen">${isFs ? "⤫ 退出全螢幕" : "⛶ 全螢幕"}</button>
          </div>
          <div class="field-row">
            <span>操控模式（滑鼠）</span>
            <div class="btn-group">
              <button type="button" class="btn btn-sm ${curMove === "mouse_follow" ? "btn-primary" : "btn-ghost"}" data-action="set-move-mode" data-mode="mouse_follow">🖱 滑鼠按住跟隨</button>
              <button type="button" class="btn btn-sm ${curMove === "joystick" ? "btn-primary" : "btn-ghost"}" data-action="set-move-mode" data-mode="joystick">🕹 拖曳虛擬搖桿</button>
            </div>
          </div>
          <div class="field-row">
            <span>音效開關</span>
            <button type="button" class="btn btn-sm ${audio.isMuted() ? "btn-ghost" : "btn-primary"}" data-action="toggle-mute">${audio.isMuted() ? "🔇 已靜音" : "🔊 開啟中"}</button>
          </div>
          <label class="field-row">主音量：<strong>${Math.round(audio.getVolume() * 100)}%</strong>
            <input type="range" min="0" max="100" step="5" value="${Math.round(audio.getVolume() * 100)}" data-audio-range="volume">
          </label>
          <div class="field-row">
            <span>視覺特效強度</span>
            <div class="btn-group">
              ${[
                { id: "low", label: "精簡" },
                { id: "standard", label: "標準" },
                { id: "high", label: "華麗" },
              ]
                .map((opt) => `<button type="button" class="btn btn-sm ${curQ === opt.id ? "btn-primary" : "btn-ghost"}" data-action="set-vfx-quality" data-quality="${opt.id}">${opt.label}</button>`)
                .join("")}
            </div>
          </div>
          <div class="field-row">
            <span>傷害跳字顯示</span>
            <div class="btn-group">
              ${[
                { id: "off", label: "關閉（最流暢）" },
                { id: "crit", label: "僅暴擊" },
                { id: "all", label: "全部顯示" },
              ]
                .map((opt) => `<button type="button" class="btn btn-sm ${curDmgNum === opt.id ? "btn-primary" : "btn-ghost"}" data-action="set-damage-numbers" data-mode="${opt.id}">${opt.label}</button>`)
                .join("")}
            </div>
          </div>
          <div class="field-row">
            <span>低幀率自動降特效</span>
            <button type="button" class="btn btn-sm ${curAutoScale ? "btn-primary" : "btn-ghost"}" data-action="toggle-vfx-autoscale">${curAutoScale ? "✓ 自動保護中" : "已關閉"}</button>
          </div>
        </div>

        <div class="pause-actions">
          <button type="button" class="btn btn-secondary" data-action="open-stats-modal">📊 檢視完整機體屬性</button>
          <button type="button" class="btn btn-primary" data-action="resume-run">▶ 繼續戰鬥 (Esc)</button>
          <button type="button" class="btn btn-secondary" data-action="restart-stage">↻ 重新開始本關</button>
          ${
            appState.pendingRetreatConfirm
              ? `<button type="button" class="btn btn-danger btn-confirm-pulse" data-action="confirm-retreat-town">⚠ 確認結束本局回城</button>
                 <button type="button" class="btn btn-secondary" data-action="cancel-retreat-town">取消</button>`
              : `<button type="button" class="btn btn-ghost" data-action="request-retreat-town">⌂ 撤退回城</button>`
          }
        </div>
        ${run.mode === "fear" ? `<div class="muted-sm" style="margin-top:8px;text-align:center">提醒：主動撤退回城不會扣除恐懼領域層數；僅在最高層實際陣亡時降 1 層。</div>` : ""}
      </div>
    `;
  }

  function renderStatsModal() {
    if (!statsModalOverlay) return;
    const open = Boolean(appState.statsModalOpen);
    statsModalOverlay.classList.toggle("active", open);
    if (!open) return;
    const data = appState.data;
    const persistent = appState.persistent;
    const char = getChar();
    if (!char) return;
    const stats = computeHeroStats(persistent, appState.run, data);
    const def = computeEffectiveDefenseSummary(persistent, appState.run, data);
    const dps = estimateHeroDpsSummary(persistent, appState.run, data);
    const mf = getD2rMfSummary(stats.magicFind, data);

    const skillRows = dps.skills
      .map(
        (s) =>
          `<div class="stat-kv"><span><i class="stat-dot" style="background:${escapeHtml(s.color)}"></i>${escapeHtml(s.name)} (Lv.${s.effectiveLevel})</span><strong>${s.estDps.toLocaleString()} DPS</strong></div>`
      )
      .join("");

    const sunderEntries = Object.entries(def.sunderByElement || {});
    const sunderHtml =
      sunderEntries.length > 0
        ? sunderEntries
            .map(([el, info]) => {
              const elMeta = data.maps.damageElements?.get(el);
              return `<span class="sunder-chip">${escapeHtml(elMeta?.shortLabel || el)} 破免(敵抗 ${Math.round((info.enemyResistAfter ?? 0.85) * 100)}%)</span>`;
            })
            .join("")
        : `<span class="muted-sm">無生效破免咒符</span>`;

    const pantheonRows = (data.pantheons?.pantheons || [])
      .map((p) => {
        const lvl = stats.skillLevelsByPantheon?.[p.id] || 0;
        const dmgB = stats.pantheonDamageBonus?.[p.id] || 0;
        const stack = stats.pantheonStacks?.[p.id] || 0;
        if (lvl === 0 && dmgB === 0 && stack === 0) return "";
        return `<div class="stat-kv"><span style="color:${escapeHtml(p.color || "#e2e8f0")}">${escapeHtml(p.shortName || p.name)}</span><strong>${lvl > 0 ? `+${lvl}級 ` : ""}${dmgB > 0 ? `+${Math.round(dmgB * 100)}%傷 ` : ""}${stack > 0 ? `(${stack}疊)` : ""}</strong></div>`;
      })
      .filter(Boolean)
      .join("");

    const setsHtml = (stats.activeEquipmentSets || [])
      .map((st) => `<div class="stat-kv"><span>${escapeHtml(st.name)}</span><strong>${st.count}/${st.totalPieces} 件</strong></div>`)
      .join("");

    statsModalOverlay.innerHTML = `
      <div class="modal-card bevel-panel stats-modal">
        <div class="modal-head-row">
          <div>
            <div class="eyebrow">CHARACTER SHEET · 實戰檢定基準：${escapeHtml(def.diffLabel)}</div>
            <h2>${escapeHtml(char.name)}（Lv.${char.level}）完整機體屬性</h2>
          </div>
          <button type="button" class="btn btn-sm btn-ghost" data-action="close-stats-modal">✕ 關閉</button>
        </div>

        <div class="stats-section-grid">
          <div class="stats-card">
            <h3>⚔ 攻擊與估算 DPS</h3>
            <div class="stat-kv stat-highlight"><span>總估算理論 DPS</span><strong>${dps.totalEstimatedDps.toLocaleString()}</strong></div>
            <div class="stat-kv"><span>神力傷害加成</span><strong>${escapeHtml(formatStatValue("damagePct", stats.damagePct, data))}</strong></div>
            <div class="stat-kv"><span>攻擊／引導速度</span><strong>${escapeHtml(formatStatValue("attackSpeedPct", stats.attackSpeedPct, data))}</strong></div>
            <div class="stat-kv"><span>暴擊率 / 暴擊傷害</span><strong>${escapeHtml(formatStatValue("critChance", stats.critChance, data))} / ${Math.round((stats.critDamage || 1.6) * 100)}%</strong></div>
            <div class="stat-kv"><span>冷卻縮減 (CDR)</span><strong>${escapeHtml(formatStatValue("cooldownReduction", stats.cooldownReduction, data))}</strong></div>
            <div class="stat-kv"><span>範圍加成</span><strong>${escapeHtml(formatStatValue("areaPct", stats.areaPct, data))}</strong></div>
            <div class="stat-kv"><span>精英／首領增傷</span><strong>+${Math.round((stats.bossDamagePct || 0) * 100)}%</strong></div>
            <div class="stat-kv"><span>爆發迴響機率</span><strong>${Math.round((stats.burstEchoChance || 0) * 100)}%</strong></div>
            ${skillRows ? `<div class="stats-sub-title">出戰主動技（含神系等級加成）</div>${skillRows}` : ""}
          </div>

          <div class="stats-card">
            <h3>🛡 防禦與難度實戰</h3>
            <div class="stat-kv stat-highlight"><span>最大生命</span><strong>${def.maxHp.toLocaleString()}</strong></div>
            <div class="stat-kv"><span>護甲值（原始減傷）</span><strong>${def.armor}（${(def.rawArmorMit * 100).toFixed(1)}%）</strong></div>
            <div class="stat-kv"><span>難度護甲壓制</span><strong>-${(def.rawArmorPenalty * 100).toFixed(0)}%（抗壓 ${(def.armorPenaltyResist * 100).toFixed(0)}%）</strong></div>
            <div class="stat-kv stat-accent"><span>實戰護甲減傷</span><strong>${(def.effectiveArmorMit * 100).toFixed(1)}%</strong></div>
            <div class="stat-kv"><span>額外百分比減傷</span><strong>${(def.damageReductionPct * 100).toFixed(1)}%</strong></div>
            <div class="stat-kv"><span>基礎汲血 / 實效係數</span><strong>${(def.rawLeechPct * 100).toFixed(1)}% × ${Math.round(def.leechEfficiency * 100)}%</strong></div>
            <div class="stat-kv stat-accent"><span>實戰汲血比例</span><strong>${(def.effectiveLeechPct * 100).toFixed(2)}%</strong></div>
            <div class="stat-kv"><span>擊殺回復 / 每秒回復</span><strong>${def.lifeOnKill} / ${def.hpRegen}</strong></div>
            <div class="stat-kv"><span>移動速度</span><strong>${def.moveSpeed}</strong></div>
            <div class="stat-kv"><span>異常抗性</span><strong>${def.statusImmune ? "完全免疫" : `${Math.round(def.statusResist * 100)}%`}</strong></div>
            ${def.playerDamageTakenPct > 0 ? `<div class="stat-kv stat-danger"><span>破免承傷代價</span><strong>+${Math.round(def.playerDamageTakenPct * 100)}%</strong></div>` : ""}
            <div class="stats-sub-title">破免狀態</div>
            <div class="sunder-strip">${sunderHtml}</div>
          </div>

          <div class="stats-card">
            <h3>✨ 神系技能與套裝共鳴</h3>
            <div class="stat-kv"><span>全神系技能等級</span><strong>+${stats.allSkillLevel || 0}</strong></div>
            ${pantheonRows || `<div class="muted-sm">尚無額外神系加成</div>`}
            ${setsHtml ? `<div class="stats-sub-title">穿戴套裝</div>${setsHtml}` : ""}
          </div>

          <div class="stats-card">
            <h3>💎 尋寶（D2R MF 四曲線）與收益</h3>
            <div class="stat-kv stat-highlight"><span>面板尋寶率 (MF)</span><strong>${mf.rawPct}%</strong></div>
            <div class="stat-kv"><span>藍裝實際倍率</span><strong>×${mf.magic.toFixed(2)}</strong></div>
            <div class="stat-kv"><span>黃裝實際倍率</span><strong>×${mf.rare.toFixed(2)}</strong></div>
            <div class="stat-kv"><span>綠裝套裝倍率</span><strong>×${mf.set.toFixed(2)}</strong></div>
            <div class="stat-kv"><span>暗金神話倍率</span><strong>×${mf.mythic.toFixed(2)}</strong></div>
            <div class="stat-kv"><span>金幣掉落加成</span><strong>+${Math.round((stats.goldGainPct || 0) * 100)}%</strong></div>
            <div class="stat-kv"><span>角色經驗加成</span><strong>+${Math.round((stats.xpGainPct || 0) * 100)}%</strong></div>
            <div class="muted-sm" style="margin-top:6px">註：符文與多孔底材掉率依 D2R 規則不受 MF 影響。</div>
          </div>
        </div>
      </div>
    `;
  }

  function renderStageClear() {
    const run = appState.run;
    const char = getChar();
    if (!run) return;
    const isFear = run.mode === "fear";
    const nextId = isFear ? null : getNextStageId(run.stageId, appState.data);
    const nextStage = nextId ? appState.data.maps.stages.get(nextId) : null;
    const countdown = bot.getCountdownInfo(appState);
    const titleLabel = isFear
      ? `恐懼領域 第 ${run.fearTier} 層`
      : `[${run.stage.difficultyName || "凡塵"}] ${run.stage.name}`;
    const mercStatus = run.merc?.alive ? "運作中" : "已損毀（回城修復）";
    const unlocks = run.clearUnlocks || {};
    const unlockedDiffName = unlocks.unlockedDifficultyId
      ? appState.data.maps.difficulties?.get(unlocks.unlockedDifficultyId)?.name || unlocks.unlockedDifficultyId
      : null;

    let unlockBanner = "";
    if (isFear && unlocks.fearTierDelta !== null && unlocks.fearTierDelta !== undefined) {
      const clearSecStr = formatMmSs(run.elapsed);
      if (unlocks.fearTierDelta >= 2) {
        unlockBanner += `<div class="unlock-banner">⚡ 3 分鐘內速通（${clearSecStr}）！恐懼層數直跳 <strong>+${unlocks.fearTierDelta} 層</strong>（解鎖至 T${unlocks.fearUnlockedTier}）！</div>`;
      } else if (unlocks.fearTierDelta === 1) {
        unlockBanner += `<div class="unlock-banner">▲ 5 分鐘內通關（${clearSecStr}）！恐懼層數晉級 <strong>+1 層</strong>（解鎖至 T${unlocks.fearUnlockedTier}）</div>`;
      } else {
        unlockBanner += `<div class="unlock-banner muted-banner">⏱ 耗時 ${clearSecStr}（逾 5 分鐘）：本場全額領取戰利品與經驗，層數維持不晉級（+0）。</div>`;
      }
    }
    if (unlockedDiffName) {
      unlockBanner += `<div class="unlock-banner">🎉 解鎖全新難度：「${escapeHtml(unlockedDiffName)}」！</div>`;
    }
    if (unlocks.unlockedFearRealm) {
      unlockBanner += `<div class="unlock-banner">🔥 已擊穿神譴第 8 章！無上限「恐懼領域」正式開啟！</div>`;
    }
    if (unlocks.unlockedActiveSlots) {
      unlockBanner += `<div class="unlock-banner">⚡ 主動技能欄擴充至 ${unlocks.unlockedActiveSlots} 格！</div>`;
    }

    const w = run.wave || { currentWave: 1, totalWaves: 4 };
    const waveSummaryStr = `${Math.min(w.currentWave, w.totalWaves)}/${w.totalWaves} 波 · ${run.miniBossesKilled || 0} 小王`;

    let nextBtnHtml = "";
    if (isFear) {
      const nextTier = unlocks.nextFearTier || char?.fearRealm?.selectedTier || run.fearTier;
      const autoPush = Boolean(char?.fearRealm?.autoPushNext);
      const lbl = !autoPush
        ? `鎖定續刷：T${nextTier}`
        : unlocks.fearTierDelta >= 2
        ? `⚡ 跳層挑戰：T${nextTier}`
        : unlocks.fearTierDelta === 1
        ? `挑戰下一層：T${nextTier}`
        : `續刷本層：T${nextTier}`;
      nextBtnHtml = `<button class="btn btn-primary" data-action="next-stage">${lbl}</button>`;
    } else if (nextStage) {
      nextBtnHtml = `<button class="btn btn-primary" data-action="next-stage">下一關：${escapeHtml(nextStage.name)}</button>`;
    } else if (unlockedDiffName) {
      nextBtnHtml = `<button class="btn btn-primary" data-action="next-stage">前往新難度：${escapeHtml(unlockedDiffName)}</button>`;
    }

    const xpSum = run.clearXpSummary;
    const xpBreakdownHtml =
      xpSum && xpSum.totalBonusXp > 0
        ? `
          <div class="clear-xp-breakdown">
            <span>局內基礎 <strong>+${xpSum.baseRunXp}</strong></span>
            <span>通關獎勵 <strong>+${xpSum.clearBonusXp}</strong> (+25%)</span>
            ${xpSum.firstClearBonusXp > 0 ? `<span>首通加成 <strong>+${xpSum.firstClearBonusXp}</strong> (+60%)</span>` : ""}
            ${xpSum.fearBreakthroughBonusXp > 0 ? `<span>恐懼破層 <strong>+${xpSum.fearBreakthroughBonusXp}</strong> (+40%)</span>` : ""}
          </div>
        `
        : "";
    const claimableCount = char ? getClaimableQuests(char, appState.data).length : 0;
    const questCalloutHtml =
      claimableCount > 0
        ? `
          <div class="clear-quest-callout">
            <span>📜 已達成 ${claimableCount} 項主線／難度任務！</span>
            <button class="btn btn-sm btn-primary" data-action="open-quests">📜 立即領取 ${claimableCount} 項任務獎勵</button>
          </div>
        `
        : "";

    stageClearOverlay.innerHTML = `
      <div class="modal-card bevel-panel wide-report">
        <div class="eyebrow">${isFear ? "FEAR TIER CLEARED" : "STAGE CLEAR"}</div>
        <h2>通關成功：${escapeHtml(titleLabel)}（${formatMmSs(run.elapsed)}）</h2>
        ${unlockBanner}
        ${questCalloutHtml}
        ${countdown ? `<div class="bot-countdown">${escapeHtml(countdown.label)}：<strong>${(countdown.remainingMs / 1000).toFixed(1)}s</strong></div>` : ""}
        ${xpBreakdownHtml}
        <div class="summary-grid">
          <div>波次 / 小王<strong>${waveSummaryStr}</strong></div>
          <div>擊殺 / 精英<strong>${run.kills} / ${run.elitesKilled}</strong></div>
          <div>角色經驗<strong>+${run.charXpEarned || 0}${run.charLevelsGained > 0 ? ` (↑${run.charLevelsGained})` : ""}</strong></div>
          <div>未鑑定獲得<strong>${run.unidentifiedFound || 0}</strong></div>
          <div>保留 / 拆解<strong>${run.itemsKept} / ${run.itemsSalvaged}</strong></div>
          <div>符文 / 咒符<strong>${run.runesFound || 0} / ${run.charmsFound || 0}</strong></div>
          <div>機械傭兵<strong>${mercStatus}</strong></div>
          <div>綠套裝掉落<strong class="set-txt">${run.setsFound || 0}</strong></div>
          <div>暗金神話<strong class="mythic-txt">${run.mythicsFound || 0}</strong></div>
        </div>
        ${renderLadderClearStatusHtml(run)}
        ${renderBattleReportHtml(run, { isGameOver: false })}
        <div class="currency-bar center">${formatCurrenciesHtml(run.currenciesEarned)}</div>
        <div class="modal-actions">
          ${nextBtnHtml}
          <button class="btn btn-secondary" data-action="restart-stage">${isFear ? `再刷第 ${run.fearTier} 層` : "再刷此關"}</button>
          <button class="btn btn-ghost" data-action="go-town">回城鑑定/配點</button>
        </div>
      </div>
    `;
  }

  function renderGameOver() {
    const run = appState.run;
    if (!run) return;
    const isFear = run.mode === "fear";
    const countdown = bot.getCountdownInfo(appState);
    const titleLabel = isFear
      ? `恐懼領域 第 ${run.fearTier} 層`
      : `[${run.stage.difficultyName || "凡塵"}] ${run.stage.name}`;
    const mercStatus = run.merc?.alive ? "運作中" : "已損毀（回城修復）";
    const w = run.wave || { currentWave: 1, totalWaves: 4 };
    const waveSummaryStr = `${Math.min(w.currentWave, w.totalWaves)}/${w.totalWaves} 波 · ${run.miniBossesKilled || 0} 小王`;
    const dp = run.fearDeathPenalty;
    const penaltyBanner = dp?.dropped
      ? `<div class="unlock-banner danger-banner">⚠ 於當前最高層 T${dp.attemptTier} 陣亡：可挑戰上限由 T${dp.prevUnlocked} 降至 <strong>T${dp.nextUnlocked}</strong>（歷史最高通關 T${dp.highestClearedTier} 永久保留）</div>`
      : "";
    gameOverOverlay.innerHTML = `
      <div class="modal-card bevel-panel danger-border wide-report">
        <div class="eyebrow danger">GAME OVER</div>
        <h2>導體力竭：${escapeHtml(titleLabel)}</h2>
        ${penaltyBanner}
        ${countdown ? `<div class="bot-countdown">${escapeHtml(countdown.label)}：<strong>${(countdown.remainingMs / 1000).toFixed(1)}s</strong></div>` : ""}
        <div class="summary-grid">
          <div>存活時間<strong>${formatMmSs(run.elapsed)}</strong></div>
          <div>波次 / 小王<strong>${waveSummaryStr}</strong></div>
          <div>擊殺數<strong>${run.kills}</strong></div>
          <div>角色經驗<strong>+${run.charXpEarned || 0}${run.charLevelsGained > 0 ? ` (↑${run.charLevelsGained})` : ""}</strong></div>
          <div>保留 / 拆解<strong>${run.itemsKept} / ${run.itemsSalvaged}</strong></div>
          <div>符文 / 咒符<strong>${run.runesFound || 0} / ${run.charmsFound || 0}</strong></div>
          <div>機械傭兵<strong>${mercStatus}</strong></div>
          <div>未鑑定獲得<strong>${run.unidentifiedFound || 0}</strong></div>
          <div>綠裝 / 神話<strong>${run.setsFound || 0} / ${run.mythicsFound || 0}</strong></div>
        </div>
        ${renderBattleReportHtml(run, { isGameOver: true })}
        <div class="modal-actions">
          <button class="btn btn-primary" data-action="restart-stage">立即重開</button>
          <button class="btn btn-secondary" data-action="go-town">回城鑑定/配點</button>
        </div>
      </div>
    `;
  }

  function renderDrawer() {
    drawerPanel.classList.toggle("open", appState.drawerOpen);
    const closeBtn = document.getElementById("drawer-close-btn");
    if (closeBtn) {
      closeBtn.textContent = appState._autoPausedByDrawer && appState.state === "PAUSED" ? "▶ 返回戰鬥" : "✕ 關閉";
    }
    const isGear = appState.drawerTab === "gear";
    drawerBody.classList.toggle("is-gear-tab", isGear);
    drawerPanel.classList.toggle("is-wide-tab", isGear);
    if (!appState.drawerOpen) {
      lastRenderedDrawerTab = null;
      return;
    }
    let activeTabBtn = null;
    drawerPanel.querySelectorAll(".tab-btn").forEach((btn) => {
      const isActive = btn.dataset.tab === appState.drawerTab;
      btn.classList.toggle("active", isActive);
      if (isActive) activeTabBtn = btn;
    });
    if (activeTabBtn && lastRenderedDrawerTab !== appState.drawerTab) {
      lastRenderedDrawerTab = appState.drawerTab;
      activeTabBtn.scrollIntoView?.({ block: "nearest", inline: "center" });
    }
    if (appState.drawerTab === "tree" || appState.drawerTab === "skills") renderTreeTab();
    else if (appState.drawerTab === "gear") renderGearTab();
    else if (appState.drawerTab === "merc") renderMercTab();
    else if (appState.drawerTab === "charms") renderCharmsTab();
    else if (appState.drawerTab === "runes") renderRunesTab();
    else if (appState.drawerTab === "forge") renderForgeTab();
    else if (appState.drawerTab === "altar") renderAltarTab();
    else if (appState.drawerTab === "codex") renderCodexTab();
    else if (appState.drawerTab === "filter") renderFilterTab();
  }

  function renderMercTab() {
    const data = appState.data;
    const shared = getShared();
    const char = getChar();
    if (!char) return;
    const models = data.mercenaries?.models || [];
    const activeModel = getMercModel(char, data);
    const mStats = computeMercStats(char, data);
    const aura = collectMercAuraBonuses(char, appState.run, data);
    const repairCost = getMercRepairCost(char, data);
    const dead = Boolean(char.merc?.dead);
    const gold = shared.currencies?.gold || 0;
    const autoRepair = shared.bot?.autoRepairMerc !== false;
    const sharePct = Math.round((aura.runewordShareRatio ?? data.mercenaries?.runewordAuraShareRatio ?? 0.5) * 100);

    const slotLabels = { weapon: "武器", armor: "法衣", helm: "頭冠" };

    const modelCards = models
      .map((m) => {
        const isSelected = m.id === activeModel?.id;
        return `
          <div class="merc-model-card ${isSelected ? "active" : ""}" style="--mc:${m.color || "#38bdf8"}">
            <img class="merc-portrait" src="${escapeHtml(m.sprite || "")}" alt="${escapeHtml(m.name)}">
            <div class="merc-model-name">${escapeHtml(m.name)}</div>
            <div class="merc-model-role">${escapeHtml(m.role || "")}</div>
            <div class="muted-sm" style="font-size:0.62rem;line-height:1.25">${escapeHtml(m.aura?.name || "")}</div>
            <button class="btn btn-sm ${isSelected ? "btn-primary" : "btn-ghost"}" style="width:100%;margin-top:auto"
              data-action="switch-merc-model" data-model-id="${escapeHtml(m.id)}" ${isSelected ? "disabled" : ""}>
              ${isSelected ? "部署中" : "切換型號"}
            </button>
          </div>
        `;
      })
      .join("");

    const bonusEntries = Object.entries(aura.bonuses || {})
      .filter(([, v]) => Number(v) > 0)
      .map(([k, v]) => `${getStatLabel(k, data)} ${formatStatValue(k, v, data)}`);

    const auraBoxHtml = aura.active
      ? `
        <div class="merc-aura-box">
          <div><strong>✦ 啟用中光環：${escapeHtml(aura.modelAuraName)}</strong></div>
          <div class="muted-sm">${escapeHtml(aura.modelAuraDesc)}</div>
          ${bonusEntries.length > 0 ? `<div class="stat-line" style="color:#bae6fd;margin-top:3px">總計提供導體：${escapeHtml(bonusEntries.join(" · "))}</div>` : ""}
          ${
            aura.runewordNames.length > 0
              ? `<div class="stat-unique" style="margin-top:3px">★ 符文秘鑄靈氣共享（${sharePct}%）：${escapeHtml(aura.runewordNames.join("、"))}</div>`
              : `<div class="muted-sm" style="margin-top:3px">給傭兵穿戴「符文秘鑄（神語／工藝）」可自動共享 ${sharePct}% 屬性與特化效果！</div>`
          }
        </div>
      `
      : `
        <div class="merc-aura-box inactive">
          <strong>⚠ 機體已損毀</strong> — 所有傭兵光環與符文秘鑄靈氣共享暫停中，請花費金幣修復後重新出擊！
        </div>
      `;

    const slotsHtml = MERC_SLOTS.map((slot) => {
      const item = char.merc?.equipped?.[slot];
      const sName = data.maps.slots.get(slot)?.name || slotLabels[slot] || slot;
      if (!item) {
        return `
          <div class="info-card">
            <div class="card-head">
              <strong>${escapeHtml(sName)}槽位</strong>
              <span class="mini-tag">空槽</span>
            </div>
            <div class="merc-slot-empty">尚未裝備（支援虛質 ×1.5 與符文秘鑄 ${sharePct}% 靈氣共享）</div>
          </div>
        `;
      }
      const rColor = getItemRarityColor(item);
      return `
        <div class="${getItemCardClasses(item, ["item-card"])}" style="--ic:${rColor}; --rc:${rColor}">
          <div class="item-head">
            <strong style="color:${rColor}">${escapeHtml(item.name)}</strong>
            <button class="btn btn-sm btn-ghost" data-action="unequip-merc" data-slot="${escapeHtml(slot)}">卸下</button>
          </div>
          <div class="muted-sm">${escapeHtml(sName)} · iLvl ${item.ilvl}${item.ethereal ? " · 虛質×1.5" : ""}</div>
          ${renderItemStatsHtml(item)}
        </div>
      `;
    }).join("");

    const compatibleBag = (char.bag || []).filter(
      (it) => it && it.identified !== false && MERC_SLOTS.includes(it.slot)
    );
    const bagHtml =
      compatibleBag.length === 0
        ? `<div class="info-card muted-sm">背包中目前沒有已鑑定的「武器／法衣／頭冠」可供傭兵穿戴。</div>`
        : compatibleBag
            .map((item) => {
              const rColor = getItemRarityColor(item);
              const sName = data.maps.slots.get(item.slot)?.name || slotLabels[item.slot] || item.slot;
              return `
                <div class="${getItemCardClasses(item, ["item-card"])}" style="--ic:${rColor}; --rc:${rColor}">
                  <div class="item-head">
                    <strong style="color:${rColor}">${escapeHtml(item.name)}</strong>
                    <button class="btn btn-sm btn-primary" data-action="equip-merc" data-item-id="${escapeHtml(item.id)}">給傭兵穿戴</button>
                  </div>
                  <div class="muted-sm">${escapeHtml(sName)} · iLvl ${item.ilvl}${item.ethereal ? " · 虛質×1.5" : ""}${isRunecraftItem(item) ? " · ★可共享靈氣" : ""}</div>
                  ${renderItemStatsHtml(item)}
                </div>
              `;
            })
            .join("");

    drawerBody.innerHTML = `
      <div class="section-title">選擇機械傭兵型號（切換保留裝備）</div>
      <div class="merc-model-grid">${modelCards}</div>

      <div class="section-title">機體狀態與光環總覽</div>
      <div class="info-card">
        <div class="merc-status-bar">
          <div>
            <strong>${escapeHtml(activeModel?.name || "機械傭兵")}</strong>
            <span class="lv-pill-sm">Lv.${char.level}</span>
            ${dead ? `<span class="badge-danger">已損毀</span>` : `<span class="mini-tag" style="color:#4ade80">運作中</span>`}
          </div>
          <button class="btn btn-sm ${dead ? "btn-primary" : "btn-ghost"}" data-action="repair-merc" ${!dead || gold < repairCost ? "disabled" : ""}>
            修復機體（${repairCost} 金）
          </button>
        </div>
        <div class="muted-sm">${escapeHtml(activeModel?.description || "")}</div>
        ${
          appState.devBotAllowed
            ? `<label class="toggle-row" style="margin-top:6px;font-size:0.78rem">
          <input type="checkbox" data-bot-key="autoRepairMerc" ${autoRepair ? "checked" : ""}>
          掛機開局自動花金幣修復破損傭兵（目前金幣 ${gold}）
        </label>`
            : ""
        }
        <div class="merc-stats-grid">
          <div><span>生命</span><strong>${mStats.maxHp}</strong></div>
          <div><span>護甲</span><strong>${mStats.armor}</strong></div>
          <div><span>攻擊傷害</span><strong>${mStats.damage}</strong></div>
          <div><span>攻擊間隔</span><strong>${mStats.attackCooldown.toFixed(2)}s</strong></div>
          <div><span>虛質裝備</span><strong>${mStats.etherealCount} 件</strong></div>
          <div><span>符文秘鑄</span><strong>${mStats.runewordCount} 件</strong></div>
        </div>
        ${auraBoxHtml}
      </div>

      <div class="section-title">傭兵裝備槽（嚴格限定 3 格：武器／法衣／頭冠）</div>
      <div class="merc-slot-grid">${slotsHtml}</div>

      <div class="section-title">背包可用裝備（已鑑定）</div>
      <div class="card-list">${bagHtml}</div>
    `;
  }

  function renderTreeTab() {
    const data = appState.data;
    const persistent = appState.persistent;
    const shared = getShared();
    const char = getChar();
    if (!char) return;
    const pDef = data.maps.pantheons.get(char.pantheonId);
    const blDef = data.maps.bloodlines.get(char.bloodlineId);
    const stats = computeHeroStats(persistent, appState.run, data);
    const gearSkillBonus = Math.max(0, stats.skillLevelsByPantheon[char.pantheonId] || 0);
    const invested = getInvestedPointsTotal(char);
    const respecCost = getDivinityRespecCost(char, data);
    const freeRespecs = Math.max(0, Math.round(Number(char.freeRespecs) || 0));
    const canRespec = invested > 0 && (freeRespecs > 0 || (shared.currencies.gold || 0) >= respecCost);
    const branches = data.maps.branchesByPantheon.get(char.pantheonId) || [];
    const pantheonNodes = data.maps.treeNodesByPantheon.get(char.pantheonId) || [];
    const maxActiveSlots = getMaxActiveSkillSlots(char, data);
    const equippedIds = getEquippedActiveSkillIds(char, data);
    const equippedSet = new Set(equippedIds);
    const maxNodeCap = data.vessels.characterProgression?.maxNodeBaseRank ?? 20;

    // 城鎮出戰主動欄（Loadout Bar）
    const loadoutChips = equippedIds
      .map((sid) => {
        const sd = data.maps.skills.get(sid);
        if (!sd) return "";
        const r = Math.max(1, Number(char.treeRanks?.[sid]) || 1);
        return `
          <span class="loadout-chip" style="--sc:${sd.color || pDef?.color || "#38bdf8"}">
            <span>${escapeHtml(sd.icon || "✦")} ${escapeHtml(sd.name)}</span>
            <small>Lv.${r}</small>
            <button class="loadout-chip-rm" data-action="toggle-active-skill" data-skill-id="${escapeHtml(sid)}" title="移出出戰欄位">✕</button>
          </span>
        `;
      })
      .join("");
    const emptyPips = Array.from({ length: Math.max(0, maxActiveSlots - equippedIds.length) }, () => `<span class="loadout-empty-pip" title="空位（可由城鎮上陣或局內顯聖補齊）"></span>`).join("");

    // 三分系切換頁籤
    const selIdx = Math.max(0, Math.min(Math.max(0, branches.length - 1), Number(appState.selectedTreeBranchIdx) || 0));
    appState.selectedTreeBranchIdx = selIdx;
    const branchTabsHtml = branches
      .map((br, idx) => {
        const brNodes = pantheonNodes.filter((n) => n.branchId === br.id);
        const brPts = brNodes.reduce((sum, n) => sum + Math.max(0, Math.round(Number(char.treeRanks?.[n.id]) || 0)), 0);
        return `
          <button class="tree-branch-tab ${idx === selIdx ? "active" : ""}" style="--bc:${br.color}"
            data-action="select-tree-branch" data-branch-idx="${idx}">
            <span>${escapeHtml(br.icon)} ${escapeHtml(br.shortName || br.name)}</span>
            <small>${escapeHtml(br.name)}（${brPts}點）</small>
          </button>
        `;
      })
      .join("");

    const activeBranch = branches[selIdx] || branches[0];
    const renderNodeCard = (n, br) => {
      const baseRank = Math.max(0, Math.round(Number(char.treeRanks?.[n.id]) || 0));
      const maxRank = n.maxBaseRank ?? maxNodeCap;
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
        if (bonusParts.length > 0) {
          extraLines += `<div class="tree-syn">效果：${escapeHtml(bonusParts.join("、"))}</div>`;
        }
      }

      const rankDisplay =
        baseRank > 0 && gearSkillBonus > 0
          ? `Lv.${baseRank}/${maxRank} <span class="gear-plus-lvl">+${gearSkillBonus}</span>`
          : `Lv.${baseRank}/${maxRank}`;

      const reqParts = [`需 Lv.${n.reqCharLevel || 1}`];
      if (n.reqNodeId) {
        const rName = data.maps.skills.get(n.reqNodeId)?.name || n.reqNodeId;
        reqParts.push(`前置：${rName} Lv.${n.reqNodeRank || 1}`);
      }
      const isEquipped = equippedSet.has(n.id);
      const equipBtn =
        baseRank >= 1 && n.nodeType !== "passive"
          ? `<button class="btn-equip-skill ${isEquipped ? "equipped" : ""}" data-action="toggle-active-skill" data-skill-id="${escapeHtml(n.id)}">${isEquipped ? "✓ 出戰中" : "上陣"}</button>`
          : "";

      const prereqHint = !check.ok && baseRank < maxRank ? `<div class="tree-lock-note">${escapeHtml(check.reason)}</div>` : "";
      return `
        <div class="tree-node tier-${n.tier} ${baseRank > 0 ? "invested" : ""} ${n.nodeType === "passive" ? "is-passive" : ""}" style="--nc:${n.color || br.color}">
          <div class="tree-node-top">
            <div class="title-with-ico">
              ${art}
              <div>
                <strong>${escapeHtml(n.name)}</strong>
                <div class="tree-node-meta">T${n.tier} · ${escapeHtml(getPatternLabel(n))} · ${escapeHtml(reqParts.join(" · "))}</div>
              </div>
            </div>
            <div class="tree-node-ctrl">
              <span class="tree-rank">${rankDisplay}</span>
              ${equipBtn}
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
    };

    const tierLevels = [
      { tier: 1, req: 1, single: false },
      { tier: 2, req: 6, single: false },
      { tier: 3, req: 12, single: false },
      { tier: 4, req: 18, single: false },
      { tier: 5, req: 24, single: true },
      { tier: 6, req: 30, single: true },
    ];
    let branchLadderHtml = "";
    if (activeBranch) {
      const brNodes = pantheonNodes.filter((n) => n.branchId === activeBranch.id);
      const rows = tierLevels
        .map((tl) => {
          const items = brNodes.filter((n) => (n.tier || 1) === tl.tier).sort((a, b) => (a.col || 0) - (b.col || 0));
          if (items.length === 0) return "";
          return `
            <div class="tree-tier-head">第 ${tl.tier} 階（需求角色 Lv.${tl.req}）</div>
            <div class="tree-tier-row ${items.length === 1 ? "single" : ""}">
              ${items.map((n) => renderNodeCard(n, activeBranch)).join("")}
            </div>
          `;
        })
        .join("");
      branchLadderHtml = `
        <div class="branch-card bevel-sub" style="--bc:${activeBranch.color}">
          <div class="branch-head">
            <strong>${escapeHtml(activeBranch.icon)} ${escapeHtml(activeBranch.name)}</strong>
            <span class="mini-tag" style="color:${activeBranch.color}">${escapeHtml(activeBranch.shortName)}</span>
          </div>
          <div class="muted-sm branch-desc">${escapeHtml(activeBranch.description)}</div>
          <div class="tree-ladder">${rows}</div>
        </div>
      `;
    }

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

    if (!appState.statDraft || typeof appState.statDraft !== "object") {
      appState.statDraft = { str: 0, dex: 0, vit: 0, fth: 0 };
    }
    const statDraft = appState.statDraft;
    const draftSum = ATTRIBUTE_KEYS.reduce((s, k) => s + Math.max(0, Math.round(Number(statDraft[k]) || 0)), 0);
    const availStatPts = Math.max(0, Math.round(Number(char.unspentStatPoints) || 0));
    const remStatPts = Math.max(0, availStatPts - draftSum);
    const allocatedStatTotal = getAllocatedStatPointsTotal(char);
    const statRespecCost = getStatRespecCost(char);
    const canStatRespec = allocatedStatTotal > 0 && (shared.currencies.gold || 0) >= statRespecCost;
    const attrMeta = [
      { key: "str", label: "力量 STR", eff: (v) => `武器傷 +${((v - 10) * 0.9).toFixed(1)}%` },
      { key: "dex", label: "敏捷 DEX", eff: (v) => `攻速 +${((v - 10) * 0.35).toFixed(1)}% · 閃避 +${Math.min(28, (v - 10) * 0.12).toFixed(1)}%` },
      { key: "vit", label: "體能 VIT", eff: (v) => `生命 +${Math.round((v - 10) * 6.5)} · 回血 +${((v - 10) * 0.08).toFixed(1)}/s` },
      { key: "fth", label: "信仰 FTH", eff: (v) => `技能傷 +${((v - 10) * 0.8).toFixed(1)}% · 蓄能 +${((v - 10) * 0.5).toFixed(1)}%` },
    ];
    const attrRowsHtml = attrMeta
      .map((m) => {
        const dVal = Math.max(0, Math.round(Number(statDraft[m.key]) || 0));
        const curTot = Math.max(BASE_ATTRIBUTES[m.key], Math.round(Number(stats[m.key]) || BASE_ATTRIBUTES[m.key]));
        const previewTot = curTot + dVal;
        return `
          <div class="attr-row">
            <div class="attr-info">
              <strong>${m.label}</strong>
              <span class="attr-val">${curTot}${dVal > 0 ? ` <b class="attr-draft">+${dVal} → ${previewTot}</b>` : ""}</span>
              <div class="attr-eff muted-sm">${m.eff(previewTot)}</div>
            </div>
            <div class="attr-btns">
              <button type="button" class="btn btn-sm btn-ghost" data-action="stat-draft-sub" data-stat="${m.key}" ${dVal > 0 ? "" : "disabled"}>−1</button>
              <button type="button" class="btn btn-sm btn-secondary" data-action="stat-draft-add" data-stat="${m.key}" data-amount="1" ${remStatPts >= 1 ? "" : "disabled"}>+1</button>
              <button type="button" class="btn btn-sm btn-secondary" data-action="stat-draft-add" data-stat="${m.key}" data-amount="5" ${remStatPts >= 1 ? "" : "disabled"}>+5</button>
            </div>
          </div>
        `;
      })
      .join("");
    const attrPanelHtml = `
      <div class="attr-panel-card bevel-sub">
        <div class="attr-head">
          <div>
            <strong>角色四維素質</strong>
            <div class="muted-sm">每升 1 級 +5 點（防禦、暴擊、冷卻由裝備／技能／咒符提供）</div>
          </div>
          <div class="pts-pill ${remStatPts > 0 ? "glow" : ""}">可用：<strong>${remStatPts}</strong> 點</div>
        </div>
        <div class="attr-grid">${attrRowsHtml}</div>
        <div class="attr-actions">
          ${draftSum > 0
            ? `<button type="button" class="btn btn-sm btn-primary" data-action="stat-draft-commit">✓ 確認配點 (${draftSum})</button>
               <button type="button" class="btn btn-sm btn-ghost" data-action="stat-draft-reset">↺ 取消微調</button>`
            : `<button type="button" class="btn btn-sm btn-secondary" data-action="stat-recommend" ${availStatPts > 0 ? "" : "disabled"}>⚡ 一鍵推薦配點</button>`
          }
          <button type="button" class="btn btn-sm ${appState.pendingStatRespecConfirm ? "btn-danger" : "btn-danger-ghost"}" data-action="stat-respec" ${canStatRespec ? "" : "disabled"}>
            ${appState.pendingStatRespecConfirm ? `⚠ 確認洗素質 ◎${statRespecCost}` : `🔄 洗素質點 ◎${statRespecCost}`}
          </button>
        </div>
      </div>
    `;

    drawerBody.innerHTML = `
      <div class="currency-bar">${formatCurrenciesHtml(shared.currencies)}</div>
      ${attrPanelHtml}
      <div class="tree-summary bevel-sub">
        <div>
          <strong style="color:${pDef?.color || "#fde68a"}">${escapeHtml(pDef?.icon || "")} ${escapeHtml(pDef?.name || "")}神格樹</strong>
          <div class="muted-sm">角色 Lv.${char.level} · 已投 ${invested} 點 · 裝備技能加成 +${gearSkillBonus}（可突破基礎上限 ${maxNodeCap}）</div>
        </div>
        <div class="tree-summary-right">
          <div class="pts-pill ${char.unspentPoints > 0 ? "glow" : ""}">可用：<strong>${char.unspentPoints}</strong> 點</div>
          <button class="btn btn-sm btn-danger-ghost" data-action="respec-tree" ${canRespec ? "" : "disabled"}>
            ${freeRespecs > 0 ? `免費洗點 (剩 ${freeRespecs} 張)` : `洗點 ◎ ${respecCost}`}
          </button>
        </div>
      </div>
      <div class="loadout-bar">
        <div class="loadout-bar-head">
          <strong>出戰主動欄（${equippedIds.length} / ${maxActiveSlots} 格）</strong>
          <span class="muted-sm">凡塵6 / 蝕月8 / 神譴10 · 被動自動常駐</span>
        </div>
        <div class="loadout-chips">${loadoutChips}${emptyPips}</div>
      </div>
      <div class="core-info-card" style="--cc:${pDef?.coreSystem?.color || pDef?.color || "#38bdf8"}">
        <div class="core-info-row">
          <strong style="color:${pDef?.coreSystem?.color || "#38bdf8"}">◆ ${escapeHtml(pDef?.coreSystem?.name || "核心系統")}</strong>
          <span class="bl-pill">✦ ${escapeHtml(blDef?.microTalent?.name || "")}</span>
        </div>
        <div class="muted-sm">${escapeHtml(pDef?.coreSystem?.description || "")}</div>
        ${blDef?.microTalent ? `<div class="muted-sm">血脈微天賦：${escapeHtml(blDef.microTalent.description)}</div>` : ""}
      </div>
      <div class="tree-branch-tabs">${branchTabsHtml}</div>
      <div class="branch-list">${branchLadderHtml}</div>
      <div class="section-title">神系共鳴</div>
      <div class="card-list">${resonanceCards}</div>
      ${lockedPantheons ? `<div class="section-title">未開放神系</div><div class="card-list">${lockedPantheons}</div>` : ""}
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

  function matchesInvFilter(item, data) {
    if (!item) return false;
    const slotFilter = appState.invSlotFilter || "all";
    if (slotFilter !== "all" && !isSlotCompatible(item.slot, slotFilter)) return false;

    const qFilter = appState.invQualityFilter || "all";
    if (qFilter === "mythic" && item.rarity !== "mythic") return false;
    else if (qFilter === "runecraft" && !isRunecraftItem(item)) return false;
    else if (qFilter === "set" && item.rarity !== "set") return false;
    else if (qFilter === "rare" && item.rarity !== "rare") return false;
    else if (qFilter === "magic" && item.rarity !== "magic") return false;
    else if (qFilter === "gray_base" && !isGrayBaseItem(item)) return false;
    else if (qFilter === "unidentified" && item.identified !== false) return false;
    else if (qFilter === "corrupted" && !item.corrupted) return false;

    const kw = String(appState.invSearch || "").trim().toLowerCase();
    if (kw) {
      const afText = (item.affixes || []).map((a) => `${a.name || ""} ${getStatLabel(a.stat, data)}`).join(" ");
      const hay = `${item.name || ""} ${item.baseName || ""} ${item.setName || ""} ${item.tierLabel || ""} ${item.flavor || ""} ${afText}`.toLowerCase();
      if (!hay.includes(kw)) return false;
    }
    return true;
  }

  function hasActiveInvFilter() {
    return Boolean(
      String(appState.invSearch || "").trim() ||
        (appState.invSlotFilter && appState.invSlotFilter !== "all") ||
        (appState.invQualityFilter && appState.invQualityFilter !== "all")
    );
  }

  function buildInvGridPayload() {
    const data = appState.data;
    const shared = getShared();
    const char = getChar();
    const activeList = appState.inventoryMode === "stash" ? shared.stash : char.bag;
    const curSortMode = shared.inventorySortMode || "rarity";
    sortInventoryItems(activeList, curSortMode, data);
    const stashCap = data.vessels.characterProgression?.sharedStashCapacity ?? 400;
    const STASH_PAGE_SIZE = 100;
    const stashPageCount = Math.max(1, Math.ceil(stashCap / STASH_PAGE_SIZE));
    const curStashPage = Math.max(0, Math.min(stashPageCount - 1, Math.round(Number(appState.stashPage) || 0)));
    appState.stashPage = curStashPage;

    const filterOn = hasActiveInvFilter();
    const matchedList = filterOn ? activeList.filter((it) => matchesInvFilter(it, data)) : activeList;
    const displayList =
      appState.inventoryMode === "stash" && !filterOn
        ? matchedList.slice(curStashPage * STASH_PAGE_SIZE, (curStashPage + 1) * STASH_PAGE_SIZE)
        : matchedList;

    const countLabel = filterOn
      ? appState.inventoryMode === "stash"
        ? `跨全部倉頁命中 ${matchedList.length} / ${activeList.length} 件`
        : `符合條件 ${matchedList.length} / ${activeList.length} 件`
      : appState.inventoryMode === "stash"
      ? `第 ${curStashPage + 1}/${stashPageCount} 倉頁 · 顯示 ${displayList.length} / ${activeList.length} 件`
      : `顯示 ${displayList.length} 件`;

    let stashPageBarHtml = "";
    if (appState.inventoryMode === "stash" && stashPageCount > 1 && !filterOn) {
      stashPageBarHtml = `<div class="stash-page-bar" role="tablist" aria-label="共享倉庫分頁">${Array.from(
        { length: stashPageCount },
        (_, p) => {
          const cnt = activeList.slice(p * STASH_PAGE_SIZE, (p + 1) * STASH_PAGE_SIZE).length;
          return `<button class="stash-page-btn ${p === curStashPage ? "active" : ""}" data-action="switch-stash-page" data-page="${p}">倉頁 ${p + 1} (${cnt}/${STASH_PAGE_SIZE})</button>`;
        }
      ).join("")}</div>`;
    }

    const emptyMsg = filterOn
      ? "沒有符合搜尋或篩選條件的裝備。"
      : appState.inventoryMode === "stash"
      ? activeList.length > 0
        ? `第 ${curStashPage + 1} 倉頁目前為空（共享倉庫共有 ${activeList.length}/${stashCap} 件裝備，可切換其他倉頁檢視）。`
        : "共享倉庫目前為空。可將角色裝備存入此處跨分身通用。"
      : "背包目前為空。出擊擊殺魔物或哥布林即可獲取戰利品。";

    const gridHtml =
      displayList.length === 0
        ? `<div class="muted-sm">${emptyMsg}</div>`
        : `<div class="bag-grid">${displayList
            .map((item) => {
              const rc = getItemRarityColor(item);
              const isUnid = item.identified === false;
              let isUpgrade = false;
              if (!isUnid && appState.inventoryMode === "bag") {
                const slots = data.vessels.equipmentSlots.filter((s) => isSlotCompatible(item.slot, s.id));
                isUpgrade = slots.some((s) => (item.powerScore || 0) > (char.equipped[s.id]?.powerScore ?? -1));
              }
              const isSel = appState.selectedGearItemId === item.id;
              const cls = getItemCardClasses(item, ["bag-cell", isSel ? "sel" : "", isUnid ? "is-unid" : ""]);
              return `
                <button class="${cls}" style="--rc:${rc}" data-action="inspect-item" data-item-id="${escapeHtml(item.id)}" title="${escapeHtml(getItemDisplayName(item))}">
                  ${itemIconHtml(item, "bag-png")}
                  ${mythicCellBadgeHtml(item)}
                  ${socketPipsHtml(item.sockets)}
                  <span class="bag-pwr">${isUnid ? "？" : item.powerScore}</span>
                  ${isUnid ? `<span class="bag-unid-badge">?</span>` : isUpgrade ? `<span class="bag-up">▲</span>` : ""}
                  ${item.corrupted ? `<span class="bag-lock">🔒</span>` : ""}
                </button>
              `;
            })
            .join("")}</div>`;

    return { countLabel, html: `${stashPageBarHtml}${gridHtml}`, displayList, activeList };
  }

  function updateInvGridOnly() {
    const wrap = document.getElementById("inv-grid-wrap");
    const countEl = document.getElementById("inv-count-label");
    if (!wrap || !getChar()) return;
    const payload = buildInvGridPayload();
    if (countEl) countEl.textContent = payload.countLabel;
    wrap.innerHTML = payload.html;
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
    const curSortMode = shared.inventorySortMode || "rarity";
    sortInventoryItems(activeList, curSortMode, data);
    const bagCap = data.vessels.characterProgression?.characterBagCapacity ?? data.vessels.progression.bagCapacity;
    const stashCap = data.vessels.characterProgression?.sharedStashCapacity ?? 400;
    const STASH_PAGE_SIZE = 100;
    const stashPageCount = Math.max(1, Math.ceil(stashCap / STASH_PAGE_SIZE));
    const unidInCurrent = activeList.filter((i) => i && i.identified === false).length;
    const sellCandidatesCount = char.bag.filter((i) => isBatchSellCandidate(i)).length;

    const invPayload = buildInvGridPayload();
    if (!appState.selectedGearItemId || !findAnyItem(appState.selectedGearItemId)) {
      appState.selectedGearItemId = invPayload.displayList[0]?.id || activeList[0]?.id || char.bag[0]?.id || Object.values(char.equipped).find(Boolean)?.id || null;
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
      const isUnmet = (stats.disabledEquipSlots || []).includes(slotDef.id);
      const cls = getItemCardClasses(item, ["pd-slot", "filled", isSel ? "sel" : "", isUnmet ? "is-req-unmet" : ""]);
      return `
        <button class="${cls}" style="--rc:${rc}" data-action="inspect-item" data-item-id="${escapeHtml(item.id)}" title="${escapeHtml(getItemDisplayName(item))}${isUnmet ? "（素質未達標，暫時停效）" : ""}">
          ${itemIconHtml(item, "pd-png")}
          ${mythicCellBadgeHtml(item)}
          ${socketPipsHtml(item.sockets)}
          <span class="pd-ilvl">${item.ilvl}</span>
          ${isUnmet ? `<span class="pd-unmet-tag">停效</span>` : ""}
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
          ${(() => {
            const mf = getD2rMfSummary(stats.magicFind, data);
            return `<div class="muted-sm" style="margin-top:4px;font-size:11px;line-height:1.35">MF ${mf.rawPct}% 實效：藍 ×${mf.magic.toFixed(2)} · 黃 ×${mf.rare.toFixed(2)} · 綠 ×${mf.set.toFixed(2)} · 暗金 ×${mf.mythic.toFixed(2)}</div>`;
          })()}
          <button type="button" class="btn btn-sm btn-secondary" style="margin-top:6px" data-action="open-stats-modal">📊 詳細機體</button>
          ${activeSetsMini ? `<div class="pd-set-strip">${activeSetsMini}</div>` : ""}
        </div>
        <div class="pd-col">${rightSlots.map(buildSlotCell).join("")}</div>
      </div>
    `;

    const buildCardHeaderMeta = (it, slotKey, badgeText = "") => {
      const isUn = it.identified === false;
      const rc = getItemRarityColor(it);
      const rarLabel = isGrayBaseItem(it) ? "灰底材" : data.treasure.rarities[it.rarity]?.label || it.rarity;
      const slotLabel = data.maps.slots.get(slotKey)?.name || (it.slot === "ring" ? "指環" : it.slot);
      return `
        <div class="inspect-top">
          <div class="${getItemCardClasses(it, ["inspect-icon-frame"])}" style="--rc:${rc}">${itemIconHtml(it, "inspect-png")}${mythicCellBadgeHtml(it)}</div>
          <div class="inspect-meta">
            <div class="item-head">
              <strong style="color:${rc}">${escapeHtml(getItemDisplayName(it))} ${it.corrupted ? "🔒" : ""}</strong>
              <span class="rarity-tag" style="color:${rc}">${escapeHtml(badgeText || rarLabel)}</span>
            </div>
            <div class="muted-sm">
              <span class="tier-pill">${escapeHtml(it.tierLabel || "凡品")}</span>
              ${it.ethereal ? `<span class="eth-pill">虛質</span>` : ""}
              ${it.superior ? `<span class="soc-pill">超強+${Math.round((it.superiorPct || 0) * 100)}%</span>` : ""}
              ${(it.sockets || 0) > 0 ? `<span class="soc-pill">${it.sockets}孔</span>` : ""}
              ${escapeHtml(slotLabel)} · iLvl ${it.ilvl} · 需 Lv.${it.reqLevel || 1} · 戰力 <b>${isUn ? "？" : it.powerScore}</b>
            </div>
          </div>
        </div>
      `;
    };

    const inspectHtml = buildGearInspectHtml(char, data, buildCardHeaderMeta);

    const sortBarHtml = `
      <div class="inv-sort-bar" role="group" aria-label="自動排序模式">
        <span class="muted-sm">自動排序：</span>
        ${[
          { id: "rarity", label: "品質優先" },
          { id: "slot", label: "部位優先" },
          { id: "power", label: "戰力優先" },
        ]
          .map(
            (opt) =>
              `<button type="button" class="sort-pill ${curSortMode === opt.id ? "active" : ""}" data-action="set-sort-mode" data-sort-mode="${opt.id}">${opt.label}</button>`
          )
          .join("")}
        <span id="inv-count-label" class="muted-sm" style="margin-left:auto">${escapeHtml(invPayload.countLabel)}</span>
      </div>
    `;

    const slotOptions = [
      `<option value="all" ${(appState.invSlotFilter || "all") === "all" ? "selected" : ""}>全部部位</option>`,
      ...(data.vessels.equipmentSlots || [])
        .filter((s) => s.id !== "ring2")
        .map((s) => {
          const val = s.id === "ring1" ? "ring" : s.id;
          const lbl = s.id === "ring1" ? "指環" : s.name;
          return `<option value="${escapeHtml(val)}" ${appState.invSlotFilter === val ? "selected" : ""}>${escapeHtml(lbl)}</option>`;
        }),
    ].join("");

    const qualityChips = [
      { id: "all", label: "全部" },
      { id: "mythic", label: "暗金" },
      { id: "runecraft", label: "符文秘鑄" },
      { id: "set", label: "綠裝" },
      { id: "rare", label: "黃裝" },
      { id: "magic", label: "藍裝" },
      { id: "gray_base", label: "多孔/虛質" },
      { id: "unidentified", label: "未鑑定" },
      { id: "corrupted", label: "已侵蝕" },
    ]
      .map(
        (c) =>
          `<button type="button" class="sort-pill ${(appState.invQualityFilter || "all") === c.id ? "active" : ""}" data-action="set-inv-quality" data-quality="${c.id}">${c.label}</button>`
      )
      .join("");

    const filterBarHtml = `
      <div class="inv-filter-bar">
        <div class="inv-search-row">
          <input id="inv-search-input" class="inv-search-input" type="search" value="${escapeHtml(appState.invSearch || "")}" placeholder="搜尋裝備名／底材／套裝／詞綴…" aria-label="搜尋背包與倉庫裝備">
          <select class="inv-slot-select" data-inv-slot-select aria-label="篩選部位">${slotOptions}</select>
          ${hasActiveInvFilter() ? `<button type="button" class="btn btn-sm btn-ghost" data-action="clear-inv-filters">清除</button>` : ""}
        </div>
        <div class="inv-chip-row">${qualityChips}</div>
      </div>
    `;

    const prevRightScroll = drawerBody.querySelector(".gear-right-pane")?.scrollTop || 0;
    const prevLeftScroll = drawerBody.querySelector(".gear-left-pane")?.scrollTop || 0;
    const prevBodyScroll = drawerBody.scrollTop || 0;

    drawerBody.innerHTML = `
      <div class="gear-workspace">
        <div class="gear-left-pane">
          <div class="currency-bar">${formatCurrenciesHtml(shared.currencies)}</div>
          <button type="button" class="pd-collapse-toggle" id="pd-collapse-btn" data-action="toggle-paperdoll">
            <span>👤 身上穿戴裝備 (10格)</span>
            <span id="pd-collapse-arrow">${appState.gearPaperDollCollapsed ? "▼ 展開" : "▲ 收合"}</span>
          </button>
          <div id="gear-paperdoll-wrap" class="pd-collapse-body ${appState.gearPaperDollCollapsed ? "is-collapsed" : ""}">${paperDollHtml}</div>
          <div id="gear-inspect-slot">${inspectHtml}</div>
        </div>
        <div class="gear-right-pane">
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
                   <button class="btn btn-sm btn-sell-gold" data-action="batch-sell-bag" ${sellCandidatesCount > 0 ? "" : "disabled"} title="僅出售已鑑定、未鎖定、非多孔/虛質之白/藍/黃裝">💰 賣白/藍/黃 (${sellCandidatesCount})</button>
                   <button class="btn btn-sm btn-secondary" data-action="run-bag-filter">清理</button>`
                : `<span class="muted-sm">所有分身皆可存取 · ${stashPageCount} 倉頁（搜尋篩選會跨全倉）</span>`
            }
          </div>
          ${filterBarHtml}
          ${sortBarHtml}
          <div id="inv-grid-wrap">${invPayload.html}</div>
        </div>
      </div>
    `;
    const nextRightPane = drawerBody.querySelector(".gear-right-pane");
    const nextLeftPane = drawerBody.querySelector(".gear-left-pane");
    if (nextRightPane && prevRightScroll > 0) nextRightPane.scrollTop = prevRightScroll;
    if (nextLeftPane && prevLeftScroll > 0) nextLeftPane.scrollTop = prevLeftScroll;
    if (prevBodyScroll > 0) drawerBody.scrollTop = prevBodyScroll;
  }

  function buildGearInspectHtml(char, data, renderHeaderFn = null) {
    const inspected = findAnyItem(appState.selectedGearItemId);
    if (!inspected) return "";
    const { item, location, slot } = inspected;
    const isUnid = item.identified === false;
    const equipped = location === "equipped";
    const inStash = location === "stash";
    const rc = getItemRarityColor(item);
    const rbg = data.treasure.rarities[item.rarity]?.bg || "rgba(15,23,42,0.85)";
    const isRing = item.slot === "ring";
    const sellVal = calculateSellValue(item, data);
    const needSellConfirm = item.rarity === "mythic" || item.rarity === "set" || isRunecraftItem(item);
    const isConfirmingSell = appState.pendingSellConfirmId === item.id;

    const headerMeta = renderHeaderFn || ((it, slotKey, badgeText = "") => {
      const isUn = it.identified === false;
      const itRc = getItemRarityColor(it);
      const rarLabel = isGrayBaseItem(it) ? "灰底材" : data.treasure.rarities[it.rarity]?.label || it.rarity;
      const slotLabel = data.maps.slots.get(slotKey)?.name || (it.slot === "ring" ? "指環" : it.slot);
      return `
        <div class="inspect-top">
          <div class="${getItemCardClasses(it, ["inspect-icon-frame"])}" style="--rc:${itRc}">${itemIconHtml(it, "inspect-png")}${mythicCellBadgeHtml(it)}</div>
          <div class="inspect-meta">
            <div class="item-head">
              <strong style="color:${itRc}">${escapeHtml(getItemDisplayName(it))} ${it.corrupted ? "🔒" : ""}</strong>
              <span class="rarity-tag" style="color:${itRc}">${escapeHtml(badgeText || rarLabel)}</span>
            </div>
            <div class="muted-sm">
              <span class="tier-pill">${escapeHtml(it.tierLabel || "凡品")}</span>
              ${it.ethereal ? `<span class="eth-pill">虛質</span>` : ""}
              ${it.superior ? `<span class="soc-pill">超強+${Math.round((it.superiorPct || 0) * 100)}%</span>` : ""}
              ${(it.sockets || 0) > 0 ? `<span class="soc-pill">${it.sockets}孔</span>` : ""}
              ${escapeHtml(slotLabel)} · iLvl ${it.ilvl} · 需 Lv.${it.reqLevel || 1} · 戰力 <b>${isUn ? "？" : it.powerScore}</b>
            </div>
          </div>
        </div>
      `;
    });

    let diffHtml = "";
    let cmpSlot = null;
    let currentInSlot = null;
    if (!equipped && !isUnid) {
      cmpSlot = isRing
        ? (appState.compareRingSlot === "ring2" ? "ring2" : "ring1")
        : findCompatibleEquipSlot(char.equipped, item.slot, data);
      currentInSlot = cmpSlot ? char.equipped[cmpSlot] : null;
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
      const ringToggleHtml = isRing
        ? `<span class="ring-cmp-toggle">
             <button type="button" class="sort-pill ${cmpSlot === "ring1" ? "active" : ""}" data-action="set-compare-ring" data-slot="ring1">比較左環</button>
             <button type="button" class="sort-pill ${cmpSlot === "ring2" ? "active" : ""}" data-action="set-compare-ring" data-slot="ring2">比較右環</button>
           </span>`
        : "";
      diffHtml = `
        <div class="compare-box">
          <div class="compare-head">
            <span>與「${escapeHtml(cmpLabel)}：${escapeHtml(currentInSlot ? currentInSlot.name : "空欄位")}」比較：<strong class="${pCls}">${pSym} 戰力</strong></span>
            ${ringToggleHtml}
          </div>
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
        actionButtons += `<button class="btn btn-sm btn-primary" data-action="identify-item" data-item-id="${escapeHtml(item.id)}">✦ 鑑定</button>`;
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
      actionButtons += `<button class="btn btn-sm btn-sell-gold" data-action="sell-item" data-item-id="${escapeHtml(item.id)}" data-location="${escapeHtml(location)}" data-confirm-req="${needSellConfirm ? "1" : "0"}">${isConfirmingSell ? `確認出售 (+◎${sellVal})` : `💰 出售 (+◎${sellVal})`}</button>`;
      actionButtons += `<button class="btn btn-sm btn-danger-ghost" data-action="salvage-item" data-item-id="${escapeHtml(item.id)}" data-location="${escapeHtml(location)}">拆解</button>`;
    }

    const curInspectStats = equipped ? computeHeroStats(appState.persistent, appState.run, data) : null;
    const isEqPaused = Boolean(equipped && slot && curInspectStats?.disabledEquipSlots?.includes(slot));
    const pausedBannerHtml = isEqPaused
      ? `<div class="req-disabled-banner">⚠ 素質或等級未達需求，此裝備效果暫時停用（不強行脫裝，補齊素質即恢復）。</div>`
      : "";
    const selectedCardHtml = `
      <div class="${getItemCardClasses(item, ["item-card", "inspect-card", isUnid ? "is-unid-card" : "", isEqPaused ? "is-req-unmet" : ""])}" style="--rc:${rc}; --rbg:${rbg}">
        ${headerMeta(item, slot)}
        ${pausedBannerHtml}
        ${renderItemStatsHtml(item)}
        <div class="item-actions">${actionButtons}</div>
      </div>
    `;

    if (!equipped && !isUnid && cmpSlot) {
      const eqCardHtml = currentInSlot
        ? `<div class="${getItemCardClasses(currentInSlot, ["item-card", "inspect-card", "equipped-compare-card"])}" style="--rc:${getItemRarityColor(currentInSlot)}; --rbg:${data.treasure.rarities[currentInSlot.rarity]?.bg || "rgba(15,23,42,0.85)"}">
             ${headerMeta(currentInSlot, cmpSlot, "已穿戴")}
             ${renderItemStatsHtml(currentInSlot)}
           </div>`
        : `<div class="item-card inspect-card equipped-compare-card empty-compare-card">
             <div class="muted-sm">目前「${escapeHtml(data.maps.slots.get(cmpSlot)?.name || cmpSlot)}」欄位為空，穿戴後可直接獲得此裝備完整屬性。</div>
           </div>`;
      return `<div class="dual-compare-wrap">${diffHtml}<div class="dual-compare-grid">${selectedCardHtml}${eqCardHtml}</div></div>`;
    }
    return selectedCardHtml;
  }

  function updateGearInspectOnly() {
    const inspectSlot = document.getElementById("gear-inspect-slot");
    const char = getChar();
    if (!inspectSlot || !char || appState.drawerTab !== "gear") return false;
    drawerBody.querySelectorAll('[data-action="inspect-item"]').forEach((el) => {
      el.classList.toggle("sel", el.dataset.itemId === appState.selectedGearItemId);
    });
    inspectSlot.innerHTML = buildGearInspectHtml(char, appState.data);
    return true;
  }

  function renderFilterTab() {
    const data = appState.data;
    const shared = getShared();
    const f = shared.filter;
    const b = shared.bot;
    const isSkip = f.filterAction === "skip";
    const activeActionLabel = isSkip ? "略過不撿" : "自動拆解";
    const renderFilterRow = (key, labelHtml, extraHint = "", warnHigh = false) => {
      const checked = Boolean(f[key]);
      const pillCls = checked ? (isSkip ? "skip" : "salvage") : "keep";
      const pillTxt = checked ? activeActionLabel : "保留撿取";
      const warnTag = warnHigh && checked ? `<span class="filter-warn-pill">⚠ 含太古</span>` : "";
      return `
        <label class="toggle-row filter-row-ext">
          <span class="filter-row-main">
            <input type="checkbox" data-filter-key="${key}" ${checked ? "checked" : ""}>
            <span>${labelHtml}${extraHint ? ` <small class="muted-sm">${extraHint}</small>` : ""}</span>
          </span>
          <span class="filter-row-tags">${warnTag}<span class="filter-status-pill ${pillCls}">${pillTxt}</span></span>
        </label>
      `;
    };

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

      <div class="section-title">視覺特效強度（帳號共享）</div>
      <div class="info-card">
        <div class="muted-sm" style="margin-bottom:6px">控制攻擊軌跡、八神系幾何殘影與打擊火花密度；人多時會自動節流保持敵方紅圈清晰。</div>
        <div class="vfx-quality-bar">
          ${[
            { id: "high", label: "華麗" },
            { id: "standard", label: "標準" },
            { id: "low", label: "精簡" },
          ]
            .map((opt) => {
              const curQ = shared.vfx?.quality || "standard";
              return `<button type="button" class="btn btn-sm ${curQ === opt.id ? "btn-primary" : "btn-ghost"}" data-action="set-vfx-quality" data-quality="${opt.id}" aria-pressed="${curQ === opt.id ? "true" : "false"}">${opt.label}</button>`;
            })
            .join("")}
        </div>
        <div class="field-row" style="margin-top:8px">
          <span>傷害跳字顯示</span>
          <div class="vfx-quality-bar">
            ${[
              { id: "off", label: "關閉（最流暢）" },
              { id: "crit", label: "僅暴擊" },
              { id: "all", label: "全部顯示" },
            ]
              .map((opt) => {
                const curD = shared.vfx?.damageNumbers || "off";
                return `<button type="button" class="btn btn-sm ${curD === opt.id ? "btn-primary" : "btn-ghost"}" data-action="set-damage-numbers" data-mode="${opt.id}" aria-pressed="${curD === opt.id ? "true" : "false"}">${opt.label}</button>`;
              })
              .join("")}
          </div>
        </div>
        <div class="field-row" style="margin-top:6px">
          <span>低幀率自動降特效</span>
          <button type="button" class="btn btn-sm ${shared.vfx?.autoScale !== false ? "btn-primary" : "btn-ghost"}" data-action="toggle-vfx-autoscale">${shared.vfx?.autoScale !== false ? "✓ 自動保護中" : "已關閉"}</button>
        </div>
      </div>

      <div class="section-title">操控模式（桌機滑鼠・帳號共享）</div>
      <div class="info-card">
        <div class="muted-sm" style="margin-bottom:6px">WASD／方向鍵始終可用，手機觸控維持浮動搖桿；桌機可選擇按住左鍵朝游標移動。</div>
        <div class="vfx-quality-bar">
          ${[
            { id: "mouse_follow", label: "🖱 滑鼠按住跟隨" },
            { id: "joystick", label: "🕹 拖曳虛擬搖桿" },
          ]
            .map((opt) => {
              const curM = shared.moveControlMode === "joystick" ? "joystick" : "mouse_follow";
              return `<button type="button" class="btn btn-sm ${curM === opt.id ? "btn-primary" : "btn-ghost"}" data-action="set-move-mode" data-mode="${opt.id}" aria-pressed="${curM === opt.id ? "true" : "false"}">${opt.label}</button>`;
            })
            .join("")}
        </div>
      </div>

      <div class="section-title">裝備顏色過濾器（已開放綠裝以上・帳號共享）</div>
      <div class="info-card">
        <div class="muted-sm" style="margin-bottom:6px">被勾選的品質，拾取或掉落時要如何處理：</div>
        <div class="filter-action-bar" role="group" aria-label="過濾處理模式">
          <button type="button" class="btn btn-sm ${!isSkip ? "btn-primary" : "btn-ghost"}" data-action="set-filter-action" data-filter-action="salvage" aria-pressed="${!isSkip ? "true" : "false"}">⚒ 自動拆解換材料</button>
          <button type="button" class="btn btn-sm ${isSkip ? "btn-primary" : "btn-ghost"}" data-action="set-filter-action" data-filter-action="skip" aria-pressed="${isSkip ? "true" : "false"}">🚫 地上不撿取略過</button>
        </div>
        <div class="muted-sm" style="margin:6px 0 8px">
          ${
            isSkip
              ? "地上掉落符合勾選條件時：關閉光柱與方向箭頭、不磁吸也不撿取（數秒後淡出）。"
              : "撿取符合勾選條件時：自動拆解為通貨材料，不佔用背包空間。"
          }
        </div>
        <div class="toggle-list">
          ${renderFilterRow("autoSalvageWhite", `<span style="color:#cbd5e1">白底凡品</span>`)}
          ${renderFilterRow("autoSalvageGray", `<span style="color:#9ca3af">灰底（有孔 / 虛質 / 超強底材）</span>`)}
          ${renderFilterRow("autoSalvageMagic", `<span style="color:#60a5fa">秘法藍裝</span>`)}
          ${renderFilterRow("autoSalvageRare", `<span style="color:#facc15">珍稀黃裝</span>`)}
        </div>
        <div class="high-tier-filter-box">
          <div class="high-tier-head">✨ 高階裝備自由過濾（預設全保留）</div>
          <div class="toggle-list" style="margin-bottom:0">
            ${renderFilterRow("autoSalvageSet", `<span style="color:#4ade80">神系套裝（綠裝）</span>`)}
            ${renderFilterRow("autoSalvageMythicLow", `<span style="color:#fbbf24">凡品／靈品暗金</span>`, "(後期刷圖可濾)")}
            ${renderFilterRow("autoSalvageMythicHigh", `<span style="color:#e879f9">菁英／太古暗金（含 TC87）</span>`, "", true)}
            ${renderFilterRow("autoSalvageRunecraft", `<span style="color:#fb923c">符文秘鑄（神語 / 工藝）</span>`)}
          </div>
        </div>
        <p class="filter-philosophy muted-sm">
          設計原則：本過濾器<strong>不提供詞綴或神系技能白名單過濾</strong>，以保留回城「神諭鑑定」後親手掃貨挑極品藍裝／黃裝與暗金完美度 Roll 的樂趣。
        </p>
        <div class="item-actions">
          <button type="button" class="btn btn-sm btn-primary" data-action="run-bag-filter">立即依勾選項目拆解清理背包</button>
          <button type="button" class="btn btn-sm btn-ghost" data-action="reset-filter-defaults">恢復預設（高階全保留）</button>
        </div>
      </div>

      ${
        appState.devBotAllowed
          ? `<div class="section-title">原生掛機設定（帳號共享）</div>
      <div class="info-card">
        <label class="field-row">自動喝水血量門檻：<strong>${Math.round(b.potionHpThreshold * 100)}%</strong>
          <input type="range" min="15" max="90" step="5" value="${Math.round(b.potionHpThreshold * 100)}" data-bot-range="potionHpThreshold">
        </label>
        <label class="toggle-row"><input type="checkbox" data-bot-key="autoAdvanceEnabled" ${b.autoAdvanceEnabled ? "checked" : ""}> 通關自動接關 / 死亡自動重開</label>
        <label class="toggle-row"><input type="checkbox" data-bot-key="autoRepairMerc" ${b.autoRepairMerc !== false ? "checked" : ""}> 掛機開局自動花金幣修復破損傭兵</label>
        <label class="field-row">升級選技偏好神系：
          <select data-bot-select="preferredPantheon">
            ${data.maps.activePantheons.map((p) => `<option value="${escapeHtml(p.id)}" ${b.preferredPantheon === p.id ? "selected" : ""}>${escapeHtml(p.name)}</option>`).join("")}
          </select>
        </label>
      </div>`
          : ""
      }
    `;
  }

  function charmShapeMiniHtml(charm) {
    const w = Math.max(1, charm.w || 1);
    const h = Math.max(1, charm.h || 1);
    const cells = "<i></i>".repeat(w * h);
    return `<span class="shape-mini" style="grid-template-columns:repeat(${w},6px);--cc:${charm.color || "#60a5fa"}">${cells}</span>`;
  }

  function renderCharmsTab() {
    const data = appState.data;
    const shared = getShared();
    const char = getChar();
    if (!char) return;
    if (!Array.isArray(char.charmBox)) char.charmBox = [];
    if (!Array.isArray(shared.charmBag)) shared.charmBag = [];

    const cap = data.charms?.charmBagCapacity ?? 40;
    const gw = data.charms?.gridWidth ?? 4;
    const gh = data.charms?.gridHeight ?? 4;

    const findCharmEntry = (cid) => {
      if (!cid) return null;
      const placed = char.charmBox.find((e) => e?.charm?.id === cid);
      if (placed) return { charm: placed.charm, location: "box", x: placed.x, y: placed.y };
      const bagged = shared.charmBag.find((c) => c && c.id === cid);
      if (bagged) return { charm: bagged, location: "bag" };
      return null;
    };

    if (!appState.selectedCharmId || !findCharmEntry(appState.selectedCharmId)) {
      appState.selectedCharmId = shared.charmBag[0]?.id || char.charmBox[0]?.charm?.id || null;
    }
    const selEntry = findCharmEntry(appState.selectedCharmId);
    const selCharm = selEntry?.charm || null;
    const canAimPlace = Boolean(selCharm && selCharm.identified !== false);
    const ignoreId = selEntry?.location === "box" ? selCharm.id : null;

    const bgCellsHtml = [];
    for (let gy = 0; gy < gh; gy++) {
      for (let gx = 0; gx < gw; gx++) {
        const isLegal = canAimPlace && canPlaceCharmInBox(char.charmBox, selCharm, gx, gy, data, ignoreId);
        bgCellsHtml.push(`
          <button type="button" class="charm-cell-bg ${isLegal ? "legal-anchor" : ""}"
            style="grid-column:${gx + 1};grid-row:${gy + 1}"
            ${isLegal ? `data-action="place-charm-at" data-gx="${gx}" data-gy="${gy}"` : "disabled"}
            title="${isLegal ? `放置/移動至此格 (${gx + 1},${gy + 1})` : `(${gx + 1},${gy + 1})`}">
            ${isLegal ? "＋" : `${gx + 1},${gy + 1}`}
          </button>
        `);
      }
    }

    const placedHtml = char.charmBox
      .map((entry) => {
        const ch = entry.charm;
        if (!ch) return "";
        const isSel = selCharm?.id === ch.id;
        const sunderCls = ch.isSunder ? "sunder-charm-card" : "";
        return `
          <button type="button" class="charm-placed ${sunderCls} ${isSel ? "sel" : ""}"
            style="grid-column:${entry.x + 1} / span ${ch.w};grid-row:${entry.y + 1} / span ${ch.h};--cc:${ch.color || "#60a5fa"}"
            data-action="select-charm" data-charm-id="${escapeHtml(ch.id)}"
            title="${escapeHtml(ch.name)} (${ch.w}×${ch.h})">
            <span class="charm-placed-ico">${escapeHtml(ch.icon || "◆")}</span>
            ${ch.isSunder ? `<span class="sunder-tier-tag">T${ch.sunderTier || 1}</span>` : ""}
            <span class="charm-placed-lbl">${escapeHtml(ch.name)}</span>
            <span class="charm-placed-dim">${ch.w}×${ch.h}</span>
          </button>
        `;
      })
      .join("");

    const activeStats = collectActiveCharmStats(char);
    const activeSunderMap = collectActiveSunderMap(char, data);
    const activeStatPills = Object.entries(activeStats).map(
      ([stat, val]) => `<span>${escapeHtml(getStatLabel(stat, data))} <strong>${escapeHtml(formatStatValue(stat, val, data))}</strong></span>`
    );
    const activeSunderPills = Object.entries(activeSunderMap?.byElement || {}).map(([el, entry]) => {
      const sDef = data.maps.sunderCharmsByElement?.get(el);
      const trans = sDef?.tagTransition || `${el}破免`;
      return `<span style="color:#e9d5ff">❖ ${escapeHtml(trans)} <strong>(T${entry.tier || 1})</strong></span>`;
    });
    const activeTotalsHtml =
      activeStatPills.length === 0 && activeSunderPills.length === 0
        ? `<span class="muted-sm">尚未放入任何生效咒符。</span>`
        : [...activeSunderPills, ...activeStatPills].join("");

    const unidCharmCount = shared.charmBag.filter((c) => c && c.identified === false).length;

    const inspectorHtml = selCharm
      ? (() => {
          const isUnid = selCharm.identified === false;
          const shapeDef = data.maps.charmShapes?.get(selCharm.shapeId);
          const isSunder = Boolean(selCharm.isSunder);
          const meta = selCharm.sunderMeta || {};
          const curSunderTier = Math.max(1, Math.round(Number(selCharm.sunderTier) || 1));
          const bodyStatsHtml = isUnid
            ? `<div class="stat-unid-mask">✦ 尚未鑑定，無法放入咒符匣${isSunder ? "或升階" : "或重洗"}。</div>`
            : isSunder
            ? `
              <div class="stat-line" style="color:#f3e8ff"><strong>${escapeHtml(selCharm.tagTransition || "免疫 → 破免")}</strong> · <span class="sunder-tier-tag">T${curSunderTier} ${escapeHtml(selCharm.sunderTierPrefix || "")}</span></div>
              <div class="stat-line">敵人殘餘抗性：<strong>${Math.round((meta.enemyResistAfter ?? 0.85) * 100)}%</strong></div>
              ${meta.sunderBonusDmgPct > 0 ? `<div class="stat-line" style="color:#fde68a">對破免目標增傷：<strong>+${Math.round(meta.sunderBonusDmgPct * 100)}%</strong></div>` : ""}
              ${meta.elementPenetration > 0 ? `<div class="stat-line" style="color:#bae6fd">對應屬性穿透：<strong>+${Math.round(meta.elementPenetration * 100)}%</strong></div>` : ""}
              <div class="stat-line" style="color:${curSunderTier >= 3 ? "#86efac" : "#fca5a5"}">代價：${escapeHtml(meta.selfPenaltyText || "")}</div>
            `
            : (selCharm.affixes || [])
                .map((af) => `<div class="stat-line">${escapeHtml(getStatLabel(af.stat, data))} <strong>${escapeHtml(formatStatValue(af.stat, af.value, data))}</strong></div>`)
                .join("");
          return `
            <div class="info-card ${isSunder ? "sunder-charm-card" : ""}" style="border-color:${selCharm.color || "#60a5fa"};margin-bottom:9px">
              <div class="card-head">
                <strong style="color:${isUnid ? "#f8fafc" : selCharm.color || "#60a5fa"}">${escapeHtml(selCharm.icon || "◆")} ${escapeHtml(isUnid ? `未鑑定${isSunder ? "破免咒符" : shapeDef?.name || "咒符"}` : selCharm.name)}</strong>
                <span class="mini-tag">${charmShapeMiniHtml(selCharm)} ${selCharm.w}×${selCharm.h} · ${selEntry.location === "box" ? "生效中" : "咒符袋"}</span>
              </div>
              <div class="muted-sm">iLvl ${selCharm.ilvl} · 戰力 ${isUnid ? "？" : selCharm.powerScore} · 不可旋轉${isSunder ? " · 破免咒符（需置入 4×4 匣生效）" : ""}</div>
              ${bodyStatsHtml}
              <div class="item-actions" style="margin-top:6px">
                ${isUnid ? `<button class="btn btn-sm btn-primary" data-action="identify-charm" data-charm-id="${escapeHtml(selCharm.id)}">✦ 鑑定咒符</button>` : ""}
                ${
                  selEntry.location === "box"
                    ? `<button class="btn btn-sm btn-secondary" data-action="remove-charm" data-charm-id="${escapeHtml(selCharm.id)}">移回咒符袋</button>`
                    : isUnid
                      ? ""
                      : isSunder
                        ? curSunderTier < 3
                          ? `<button class="btn btn-sm btn-primary" data-action="charm-to-forge" data-charm-id="${escapeHtml(selCharm.id)}" data-is-sunder="1">前往升階</button>`
                          : `<span class="mini-tag" style="color:#fde68a">★ 已達最高階 T3</span>`
                        : `<button class="btn btn-sm btn-secondary" data-action="charm-to-forge" data-charm-id="${escapeHtml(selCharm.id)}">前往重洗</button>`
                }
                ${
                  isSunder
                    ? `<span class="mini-tag" style="color:#86efac">🔒 受高階保障保護</span>`
                    : selEntry.location === "bag"
                    ? `<button class="btn btn-sm btn-danger" data-action="salvage-charm" data-charm-id="${escapeHtml(selCharm.id)}">拆解</button>`
                    : ""
                }
              </div>
            </div>
          `;
        })()
      : "";

    const bagCardsHtml =
      shared.charmBag.length === 0
        ? `<div class="muted-sm">共享咒符袋目前為空（擊殺怪物／精英／哥布林有機會掉落）。</div>`
        : `<div class="charm-bag-grid">${shared.charmBag
            .map((ch) => {
              const isUnid = ch.identified === false;
              const isSel = selCharm?.id === ch.id;
              const shapeDef = data.maps.charmShapes?.get(ch.shapeId);
              const sunderCls = ch.isSunder ? "sunder-charm-card" : "";
              return `
                <button type="button" class="charm-bag-card ${sunderCls} ${isSel ? "sel" : ""}"
                  style="--cc:${isUnid ? "#94a3b8" : ch.color || "#60a5fa"}"
                  data-action="select-charm" data-charm-id="${escapeHtml(ch.id)}">
                  <div class="charm-card-top">
                    <span>${charmShapeMiniHtml(ch)} ${ch.w}×${ch.h}</span>
                    <span>${ch.isSunder ? `<span class="sunder-tier-tag">T${ch.sunderTier || 1}</span>` : isUnid ? "？" : `i${ch.ilvl}`}</span>
                  </div>
                  <div class="charm-card-name" style="color:${isUnid ? "#f8fafc" : ch.color || "#60a5fa"}">${escapeHtml(isUnid ? `未鑑定${ch.isSunder ? "破免咒符" : shapeDef?.name || "咒符"}` : ch.name)}</div>
                </button>
              `;
            })
            .join("")}</div>`;

    drawerBody.innerHTML = `
      <div class="charm-box-wrap info-card">
        <div class="card-head">
          <strong>4×4 獨立咒符匣（角色專屬）</strong>
          <span class="mini-tag">已放 ${char.charmBox.length} 件 · 不可旋轉</span>
        </div>
        <div class="muted-sm">點擊下方咒符袋或匣內咒符後，再點綠色「＋」錨點格即可放置／移動；橫直形狀皆無法旋轉。</div>
        <div class="charm-grid-4x4">${bgCellsHtml.join("")}${placedHtml}</div>
        <div class="charm-totals">${activeTotalsHtml}</div>
      </div>
      ${inspectorHtml}
      <div class="section-title" style="display:flex;justify-content:space-between;align-items:center">
        <span>共享咒符袋 (${shared.charmBag.length}/${cap})</span>
        ${unidCharmCount > 0 ? `<button class="btn btn-sm btn-primary" data-action="identify-all-charms">✦ 神諭鑑定咒符 (${unidCharmCount})</button>` : ""}
      </div>
      ${bagCardsHtml}
    `;
  }

  function renderRunesTab() {
    const data = appState.data;
    const persistent = appState.persistent;
    const shared = getShared();
    const char = getChar();
    if (!char) return;

    const sub = appState.runecraftSubTab === "craft" ? "craft" : "word";
    const allRunes = data.runes?.runes || [];
    const ownedRunes = allRunes.filter((r) => getRuneCount(persistent, r.id) > 0);
    if (!appState.selectedRuneId || !data.maps.runes?.has(appState.selectedRuneId)) {
      appState.selectedRuneId = ownedRunes[0]?.id || allRunes[0]?.id || null;
    }
    const selRune = appState.selectedRuneId ? data.maps.runes.get(appState.selectedRuneId) : null;
    const selOwned = selRune ? getRuneCount(persistent, selRune.id) : 0;

    const renderCostRow = (costs) => {
      const entries = Object.entries(costs || {});
      if (entries.length === 0) return "";
      const costText = entries
        .map(([cid, need]) => {
          const c = data.maps.currencies.get(cid);
          const have = shared.currencies[cid] || 0;
          return `<span class="${have >= need ? "cost-ok" : "cost-bad"}">${escapeHtml(c?.shortName || cid)} ${have}/${need}</span>`;
        })
        .join(" ");
      return `<div class="cost-row">消耗：${costText}</div>`;
    };

    const allCharItems = [];
    for (const [slot, eq] of Object.entries(char.equipped || {})) {
      if (eq) allCharItems.push({ item: eq, tag: `穿戴:${data.maps.slots.get(slot)?.name || slot}` });
    }
    for (const it of char.bag || []) {
      if (it) allCharItems.push({ item: it, tag: "背包" });
    }

    const pending = forge.getPending(performance.now());
    const runecraftResultIds = new Set(["socket_base", "socket_punch", "clear_sockets", "craft_orange"]);
    const resultBanner =
      lastForgeResult && runecraftResultIds.has(lastForgeResult.outcomeId)
        ? `<div class="forge-result ${lastForgeResult.outcomeId === "craft_orange" ? "mythic" : "ok"}"><strong>${escapeHtml(lastForgeResult.outcomeLabel)}</strong>：${escapeHtml(lastForgeResult.message)}</div>`
        : "";

    const subBarHtml = `
      <div class="currency-bar">${formatCurrenciesHtml(shared.currencies)}</div>
      <div class="runecraft-sub-bar" role="tablist" aria-label="符文秘鑄雙軌">
        <button type="button" class="btn btn-sm ${sub === "word" ? "btn-primary" : "btn-ghost"}" data-action="switch-runecraft-sub" data-sub="word" role="tab" aria-selected="${sub === "word" ? "true" : "false"}">⚔ 神語秘鑄（有孔底材）</button>
        <button type="button" class="btn btn-sm ${sub === "craft" ? "btn-primary" : "btn-ghost"}" data-action="switch-runecraft-sub" data-sub="craft" role="tab" aria-selected="${sub === "craft" ? "true" : "false"}">⚒ 工藝秘鑄（藍裝＋符文）</button>
      </div>
      ${resultBanner}
    `;

    let benchHtml = "";
    if (sub === "word") {
      // 篩選目前角色身上與背包中「有孔、非已完成神語、未鎖定且已鑑定」裝備（允許已打 1 孔的工藝秘鑄鑲單符文）
      const socketBases = allCharItems.filter(
        ({ item }) =>
          getRunecraftKind(item) !== "word" &&
          !item.corrupted &&
          (item.sockets || 0) > 0 &&
          item.identified !== false
      );
      if (!appState.selectedSocketItemId || !socketBases.some((e) => e.item.id === appState.selectedSocketItemId)) {
        appState.selectedSocketItemId = socketBases[0]?.item.id || null;
      }
      const selBase = socketBases.find((e) => e.item.id === appState.selectedSocketItemId)?.item || null;
      const preview = selBase && selRune ? previewNextSocket(selBase, selRune.id, data) : null;
      const socketCheck =
        selBase && selRune
          ? canSocketRuneIntoItem(persistent, selBase, selRune.id, data)
          : { ok: false, reason: "請先準備有孔裝備並選擇符文。" };

      let previewClass = "rw-preview-box";
      let previewText =
        "選擇有孔裝備與符文，可即時預覽下一次鑲嵌效果（白／灰底可觸發 B1／B2 神語秘鑄；工藝與其他非白底有孔裝備保留原詞條並追加單枚符文屬性）。";
      if (preview?.canPreview) {
        if (preview.nonRunewordMode) {
          previewText = `✦ 非白底有孔裝備：鑲入後保留原本品質與詞條，僅追加單枚符文屬性（不觸發神語秘鑄），剩餘 ${preview.remainingAfter} 空孔。`;
        } else if (preview.willComplete && preview.evalRes) {
          if (preview.evalRes.matched) {
            previewClass += preview.evalRes.mode === "B1" ? " hit-b1" : " hit-b2";
            previewText = `✨ ${preview.evalRes.reason}`;
          } else {
            previewText = preview.evalRes.reason;
          }
        } else {
          previewText = `鑲入後剩餘 ${preview.remainingAfter} 個空孔，填滿時判定 B1（純系神諭）／B2（異系共鳴）。`;
        }
      } else if (preview?.reason) {
        previewText = preview.reason;
      }

      const socketStripHtml = selBase
        ? `<div class="socket-strip">${Array.from({ length: selBase.sockets }, (_, idx) => {
            const rid = selBase.socketedRunes?.[idx];
            const rDef = rid ? data.maps.runes.get(rid) : null;
            if (rDef) {
              return `<div class="socket-box filled" style="--rc:${rDef.color}"><span class="s-glyph">${escapeHtml(rDef.glyph)}</span><span class="s-name">${escapeHtml(rDef.shortName)} T${rDef.tier}</span></div>`;
            }
            return `<div class="socket-box">空孔</div>`;
          }).join("")}</div>`
        : "";

      // 底材開孔與清孔快捷區
      const punches = Math.max(0, Math.round(Number(char.socketPunches) || 0));
      const prepCandidates = allCharItems.filter(({ item }) => {
        if (item.identified === false || item.corrupted) return false;
        const base = data.maps.bases.get(item.baseId);
        const maxSoc = base?.maxSockets || 0;
        const hasRunes = Array.isArray(item.socketedRunes) && item.socketedRunes.length > 0;
        const isWord = getRunecraftKind(item) === "word";
        const canRandomSocket = item.rarity === "normal" && !item.ethereal && (item.sockets || 0) === 0 && maxSoc > 0;
        const canPunch = !isWord && (item.sockets || 0) === 0 && maxSoc > 0 && punches > 0;
        return canRandomSocket || canPunch || hasRunes || isWord;
      });
      if (!appState.selectedRunecraftPrepItemId || !prepCandidates.some((e) => e.item.id === appState.selectedRunecraftPrepItemId)) {
        appState.selectedRunecraftPrepItemId = prepCandidates[0]?.item.id || null;
      }
      const prepItem = prepCandidates.find((e) => e.item.id === appState.selectedRunecraftPrepItemId)?.item || null;

      const buildPrepActionCard = (mode, extraNote = "") => {
        const recipe = data.forgeRules.recipes[mode];
        if (!recipe) return "";
        const check = prepItem
          ? forge.canForge(persistent, prepItem.id, mode, data)
          : { ok: false, reason: "請先選擇裝備" };
        const isPendingThis = pending && prepItem && pending.itemId === prepItem.id && pending.mode === mode;
        const headerTag =
          mode === "socket_punch"
            ? `<span class="mini-tag" style="color:#e9d5ff">剩餘 ${punches} 次</span>`
            : `<span class="mini-tag">確認窗 ${Math.round(recipe.confirmWindowMs / 1000)}s</span>`;
        return `
          <div class="runecraft-prep-card">
            <div class="card-head"><strong>${escapeHtml(recipe.shortName)}</strong>${headerTag}</div>
            ${extraNote ? `<div class="muted-sm">${escapeHtml(extraNote)}</div>` : ""}
            ${renderCostRow(recipe.costs)}
            ${!check.ok ? `<div class="warn-text" style="font-size:0.7rem">${escapeHtml(check.reason)}</div>` : ""}
            <button type="button" class="btn btn-sm ${isPendingThis ? "btn-confirm-pulse" : "btn-secondary"}"
              data-action="forge-execute" data-mode="${mode}" data-item-id="${escapeHtml(prepItem?.id || "")}" ${!check.ok || forge.isBusy() ? "disabled" : ""}>
              ${isPendingThis ? `再點確認 (${(pending.remainingMs / 1000).toFixed(1)}s)` : escapeHtml(recipe.shortName)}
            </button>
          </div>
        `;
      };

      benchHtml = `
        <div class="rune-bench info-card">
          <div class="card-head">
            <strong>符文秘鑄・神語工作台（B1×B2）</strong>
            <span class="mini-tag">總符文 ${getTotalRuneCount(persistent)}</span>
          </div>
          <div class="muted-sm">B1 純系神諭：同神系嚴格遞增（2:[1,2] 3:[1,2,3] 4:[1,2,3,4] 6:含T1–T4遞增），100% 鎖定鑄出該神系神話名器並保底技能 +1。B2 異系共鳴：跨神系非遞減達階級總和（2:3 3:5 4:8 6:14），55% 鑄出世界傳說古物專屬神語／45% 八神系混池，附帶跨系稀有詞條。</div>
          ${
            socketBases.length === 0
              ? `<div class="warn-text" style="margin-top:6px">目前角色沒有已鑑定且未鎖定的有孔裝備。可於掉落撿取灰底裝備，或使用下方「底材開孔與清孔快捷區」。</div>`
              : `<div class="forge-picker" style="margin-top:6px">${socketBases
                  .map(({ item, tag }) => {
                    const isSel = item.id === selBase?.id;
                    const used = (item.socketedRunes || []).length;
                    const rc = getItemRarityColor(item);
                    return `
                      <button type="button" class="${getItemCardClasses(item, ["picker-chip", isSel ? "selected" : ""])}" style="--rc:${rc}" data-action="select-socket-item" data-item-id="${escapeHtml(item.id)}">
                        <span class="picker-top">${itemIconHtml(item, "mini-png")}<span style="color:${rc}">${escapeHtml(getItemDisplayName(item))}</span></span>
                        <small>${escapeHtml(tag)} · ${used}/${item.sockets}孔${item.ethereal ? " · 虛質" : ""}${getRunecraftKind(item) === "craft" ? " · 工藝" : ""}</small>
                      </button>
                    `;
                  })
                  .join("")}</div>`
          }
          ${socketStripHtml}
          <div class="${previewClass}">${escapeHtml(previewText)}</div>
          <div class="item-actions">
            <button class="btn btn-sm btn-primary" data-action="socket-rune" ${!socketCheck.ok ? "disabled" : ""}>
              鑲入所選符文${selRune ? `「${escapeHtml(selRune.glyph)} ${escapeHtml(selRune.shortName)}」` : ""}
            </button>
            <button class="btn btn-sm btn-ghost" data-action="switch-tab" data-tab="codex">查看符文之語池</button>
          </div>
          ${!socketCheck.ok && selBase ? `<div class="warn-text" style="margin-top:4px">${escapeHtml(socketCheck.reason)}</div>` : ""}
        </div>

        <div class="info-card" style="margin-bottom:9px">
          <div class="card-head">
            <strong>底材開孔與清孔快捷區</strong>
            <span class="mini-tag" style="color:#e9d5ff">滿孔鑿 ${punches} 次</span>
          </div>
          ${
            prepCandidates.length === 0
              ? `<div class="muted-sm">目前角色無待開孔白底／可打孔裝備或已鑲符文裝備。</div>`
              : `<div class="forge-picker" style="margin-top:4px">${prepCandidates
                  .map(({ item, tag }) => {
                    const isSel = item.id === prepItem?.id;
                    const rc = getItemRarityColor(item);
                    const used = (item.socketedRunes || []).length;
                    return `
                      <button type="button" class="${getItemCardClasses(item, ["picker-chip", isSel ? "selected" : ""])}" style="--rc:${rc}" data-action="runecraft-select-prep" data-item-id="${escapeHtml(item.id)}">
                        <span class="picker-top">${itemIconHtml(item, "mini-png")}<span style="color:${rc}">${escapeHtml(getItemDisplayName(item))}</span></span>
                        <small>${escapeHtml(tag)} · ${used}/${item.sockets || 0}孔${item.ethereal ? " · 虛質" : ""}${getRunecraftKind(item) === "word" ? " · 神語" : ""}</small>
                      </button>
                    `;
                  })
                  .join("")}</div>`
          }
          <div class="runecraft-prep-grid">
            ${buildPrepActionCard("socket_base", "白底非虛質隨機開孔")}
            ${buildPrepActionCard("socket_punch", "白／灰滿孔；非白底 1 孔（含虛質與工藝）")}
            ${buildPrepActionCard("clear_sockets", "神語還原空孔灰底；工藝與其他品質僅清符文、完整保留詞條")}
          </div>
        </div>
      `;
    } else {
      // 軌道二：工藝秘鑄（藍裝＋符文 T1–T4 縮放）
      const zeroSocketSlots = new Set(["gloves", "belt", "boots", "amulet", "ring", "ring1", "ring2"]);
      const magicCandidates = allCharItems
        .filter(({ item }) => item.rarity === "magic" && !item.corrupted && item.identified !== false)
        .sort((a, b) => {
          const za = zeroSocketSlots.has(a.item.slot) ? 0 : 1;
          const zb = zeroSocketSlots.has(b.item.slot) ? 0 : 1;
          if (za !== zb) return za - zb;
          return (b.item.ilvl || 0) - (a.item.ilvl || 0);
        });
      if (!appState.selectedCraftItemId || !magicCandidates.some((e) => e.item.id === appState.selectedCraftItemId)) {
        appState.selectedCraftItemId = magicCandidates[0]?.item.id || null;
      }
      const selCraftItem = magicCandidates.find((e) => e.item.id === appState.selectedCraftItemId)?.item || null;

      if (!appState.selectedCraftStyle || !data.maps.craftStyles?.has(appState.selectedCraftStyle)) {
        appState.selectedCraftStyle = data.forgeRules.craftStyles?.[0]?.id || "blood";
      }
      if (!appState.selectedCraftRuneId || getRuneCount(persistent, appState.selectedCraftRuneId) < 1) {
        appState.selectedCraftRuneId = ownedRunes[0]?.id || "";
      }
      const selCraftStyleDef = data.maps.craftStyles?.get(appState.selectedCraftStyle);
      const selCraftRune = appState.selectedCraftRuneId ? data.maps.runes.get(appState.selectedCraftRuneId) : null;
      const craftTier = selCraftRune?.tier || 1;
      const tierCfg = data.forgeRules?.craftRuneTiers?.[String(craftTier)] || {
        label: "T1 符文基準",
        affixMult: 1.0,
        randomMin: 2,
        randomMax: 3,
        tierFloorBonus: 0,
        pantheonBonus: false,
      };
      const mult = tierCfg.affixMult ?? 1.0;
      const craftRecipe = data.forgeRules.recipes.craft_orange;
      const craftCheck = selCraftItem
        ? forge.canForge(persistent, selCraftItem.id, "craft_orange", data, {
            craftStyle: appState.selectedCraftStyle,
            runeId: appState.selectedCraftRuneId,
          })
        : { ok: false, reason: "請先準備已鑑定的秘法藍裝。" };
      const isPendingCraft =
        pending && selCraftItem && pending.itemId === selCraftItem.id && pending.mode === "craft_orange";

      const scaledAffixPreviewHtml = (selCraftStyleDef?.fixedAffixes || [])
        .map((fx) => {
          const lo = formatStatValue(fx.stat, fx.min * mult, data);
          const hi = formatStatValue(fx.stat, fx.max * mult, data);
          return `<div>• ${escapeHtml(getStatLabel(fx.stat, data))} <strong>${escapeHtml(lo)} ~ ${escapeHtml(hi)}</strong></div>`;
        })
        .join("");
      const selCraftPantheon = selCraftRune?.pantheon ? data.maps.pantheons?.get(selCraftRune.pantheon) : null;
      const t4BonusHtml = tierCfg.pantheonBonus
        ? `<div class="craft-tier-t4-bonus">✦ 太初神鑄加贈：${
            selCraftPantheon?.skillLevelStat && data.affixes?.statLabels?.[selCraftPantheon.skillLevelStat]
              ? `${escapeHtml(getStatLabel(selCraftPantheon.skillLevelStat, data))} +${tierCfg.pantheonSkillBonus ?? 1}`
              : `全傷害 +${Math.round((tierCfg.fallbackDamagePct ?? 0.14) * 100)}%`
          }</div>`
        : "";

      benchHtml = `
        <div class="rune-bench info-card" style="border-color:rgba(251,146,60,0.55)">
          <div class="card-head">
            <strong>符文秘鑄・工藝工作台（藍裝＋符文 T1–T4 縮放）</strong>
            <span class="mini-tag">確認窗 ${Math.round((craftRecipe?.confirmWindowMs || 4000) / 1000)}s</span>
          </div>
          <div class="muted-sm">推薦用於 0 孔部位（手套／腰帶／靴子／項鍊／戒指），也可對其他部位藍裝鍛造。獻祭愈高階符文，固定詞條數值與物等地板愈強；獻祭 T4 太初符文額外必出神系技能詞條！</div>
          ${
            magicCandidates.length === 0
              ? `<div class="warn-text" style="margin-top:6px">目前角色身上與背包沒有已鑑定且未鎖定的秘法藍裝。</div>`
              : `<div class="forge-picker" style="margin-top:6px">${magicCandidates
                  .map(({ item, tag }) => {
                    const isSel = item.id === selCraftItem?.id;
                    const rc = getItemRarityColor(item);
                    const isRec = zeroSocketSlots.has(item.slot);
                    return `
                      <button type="button" class="${getItemCardClasses(item, ["picker-chip", isSel ? "selected" : ""])}" style="--rc:${rc}" data-action="runecraft-select-craft" data-item-id="${escapeHtml(item.id)}">
                        <span class="picker-top">${itemIconHtml(item, "mini-png")}<span style="color:${rc}">${escapeHtml(getItemDisplayName(item))}</span>${isRec ? `<span class="slot-rec-tag">無孔推薦</span>` : ""}</span>
                        <small>${escapeHtml(tag)} · iLvl ${item.ilvl} · ${escapeHtml(data.maps.slots.get(item.slot)?.name || item.slot)}</small>
                      </button>
                    `;
                  })
                  .join("")}</div>`
          }
          ${
            selCraftItem
              ? `<div class="${getItemCardClasses(selCraftItem, ["item-card", "inspect-card"])}" style="--rc:${getItemRarityColor(selCraftItem)}; --rbg:${data.treasure.rarities[selCraftItem.rarity]?.bg || "rgba(30,58,138,0.2)"};margin:6px 0">
                  <div class="item-head"><strong style="color:${getItemRarityColor(selCraftItem)}">${escapeHtml(getItemDisplayName(selCraftItem))}</strong><span>iLvl ${selCraftItem.ilvl} · 戰力 ${selCraftItem.powerScore}</span></div>
                  ${renderItemStatsHtml(selCraftItem)}
                </div>`
              : ""
          }
          <div class="craft-style-row" style="margin-top:6px">
            ${(data.forgeRules.craftStyles || [])
              .map(
                (cs) => `
                  <button type="button" class="btn btn-sm ${appState.selectedCraftStyle === cs.id ? "btn-primary" : "btn-ghost"}"
                    data-action="pick-craft-style" data-style-id="${escapeHtml(cs.id)}" title="${escapeHtml(cs.description)}">
                    ${escapeHtml(cs.shortName)}工藝
                  </button>
                `
              )
              .join("")}
          </div>
          <div class="muted-sm" style="margin-bottom:4px">${escapeHtml(selCraftStyleDef?.description || "")}</div>
          <select class="craft-rune-select" data-craft-rune-select>
            ${
              ownedRunes.length === 0
                ? `<option value="">（無可用符文）</option>`
                : ownedRunes
                    .map((r) => {
                      const pShort = data.maps.pantheons?.get(r.pantheon)?.shortName || r.pantheon || "";
                      return `<option value="${escapeHtml(r.id)}" ${appState.selectedCraftRuneId === r.id ? "selected" : ""}>獻祭：${escapeHtml(r.glyph)} ${escapeHtml(r.name)}（${escapeHtml(pShort)}・T${r.tier}・×${getRuneCount(persistent, r.id)}）</option>`;
                    })
                    .join("")
            }
          </select>
          <div class="craft-tier-preview ${tierCfg.pantheonBonus ? "is-t4" : ""}">
            <div><strong>${escapeHtml(tierCfg.label || `T${craftTier} 符文`)}</strong>：固定詞條 <strong>×${mult.toFixed(2)}</strong> · 隨機詞條 <strong>${tierCfg.randomMin ?? 2}–${tierCfg.randomMax ?? 3} 條</strong> · 物等地板 <strong>+${tierCfg.tierFloorBonus || 0}</strong></div>
            ${scaledAffixPreviewHtml}
            ${t4BonusHtml}
          </div>
          ${renderCostRow(craftRecipe?.costs)}
          ${!craftCheck.ok ? `<div class="warn-text">${escapeHtml(craftCheck.reason)}</div>` : ""}
          <button type="button" class="btn ${isPendingCraft ? "btn-confirm-pulse" : "btn-primary"}"
            data-action="forge-execute" data-mode="craft_orange" data-item-id="${escapeHtml(selCraftItem?.id || "")}" ${!craftCheck.ok || forge.isBusy() ? "disabled" : ""}>
            ${isPendingCraft ? `再次點擊確認 工藝秘鑄 (${(pending.remainingMs / 1000).toFixed(1)}s)` : "執行工藝秘鑄"}
          </button>
        </div>
      `;
    }

    const upgCheck = selRune ? canUpgradeRune(persistent, selRune.id, data) : { ok: false };
    const nextRune = selRune ? getNextTierRune(selRune, data) : null;
    const convCheck = selRune ? canConvertRune(persistent, selRune.id, data) : { ok: false };
    const convCfg = data.runes?.upgradeConfig?.convertCost || { runeCount: 2, essence: 6, gold: 40 };

    const selInspectorHtml = selRune
      ? `
        <div class="info-card" style="border-color:${selRune.color};margin-bottom:9px">
          <div class="card-head">
            <strong style="color:${selRune.color}">${escapeHtml(selRune.glyph)} ${escapeHtml(selRune.name)}（T${selRune.tier} ${escapeHtml(selRune.tierLabel || "")}）</strong>
            <span class="mini-tag">庫存 ×${selOwned}</span>
          </div>
          <div class="rune-effects-grid">
            ${["weapon", "armor", "helm", "offhand"]
              .map((sl) => {
                const eff = selRune.socketEffects?.[sl];
                const slotName = data.maps.slots.get(sl)?.name || sl;
                return `<div><span class="muted-sm">${escapeHtml(slotName)}：</span><strong>${eff ? `${escapeHtml(getStatLabel(eff.stat, data))} ${escapeHtml(formatStatValue(eff.stat, eff.value, data))}` : "—"}</strong></div>`;
              })
              .join("")}
          </div>
          <div class="item-actions" style="margin-top:6px">
            <button class="btn btn-sm btn-primary" data-action="upgrade-rune" data-rune-id="${escapeHtml(selRune.id)}" ${!upgCheck.ok ? "disabled" : ""}>
              3 合 1 升階${nextRune ? ` → ${escapeHtml(nextRune.glyph)}${escapeHtml(nextRune.shortName)}` : "（最高階）"}
            </button>
            <button class="btn btn-sm btn-secondary" data-action="convert-rune" data-rune-id="${escapeHtml(selRune.id)}" ${!convCheck.ok ? "disabled" : ""}>
              跨系轉換（${convCfg.runeCount}枚＋精${convCfg.essence}＋金${convCfg.gold}）
            </button>
          </div>
          ${!upgCheck.ok && upgCheck.reason ? `<div class="muted-sm" style="margin-top:3px">升階：${escapeHtml(upgCheck.reason)}</div>` : ""}
          ${!convCheck.ok && convCheck.reason ? `<div class="muted-sm">轉換：${escapeHtml(convCheck.reason)}</div>` : ""}
        </div>
      `
      : "";

    const groupsHtml = (data.pantheons?.pantheons || [])
      .map((p) => {
        const list = data.maps.runesByPantheon?.get(p.id) || [];
        if (list.length === 0) return "";
        const totalInGroup = list.reduce((acc, r) => acc + getRuneCount(persistent, r.id), 0);
        return `
          <div class="rune-group" style="--pc:${p.color || "#94a3b8"}">
            <div class="rune-group-head">
              <span style="color:${p.color || "#e2e8f0"}">${escapeHtml(p.icon || "")} ${escapeHtml(p.name)}</span>
              <span class="muted-sm">持有 ${totalInGroup}</span>
            </div>
            <div class="rune-row-4">
              ${list
                .map((r) => {
                  const cnt = getRuneCount(persistent, r.id);
                  const isSel = selRune?.id === r.id;
                  return `
                    <button type="button" class="rune-chip ${cnt === 0 ? "empty" : ""} ${isSel ? "sel" : ""}"
                      style="--rc:${r.color}" data-action="select-rune" data-rune-id="${escapeHtml(r.id)}">
                      <span class="rune-chip-glyph">${escapeHtml(r.glyph)}</span>
                      <span class="rune-chip-name">${escapeHtml(r.shortName)}</span>
                      <span class="rune-chip-cnt">T${r.tier} ×${cnt}</span>
                    </button>
                  `;
                })
                .join("")}
            </div>
          </div>
        `;
      })
      .join("");

    drawerBody.innerHTML = `
      ${subBarHtml}
      ${benchHtml}
      ${selInspectorHtml}
      <div class="section-title">32 枚原創符文（帳號共享符文袋）</div>
      <div class="rune-pantheon-list">${groupsHtml}</div>
    `;
  }

  function renderCodexTab() {
    const data = appState.data;
    const persistent = appState.persistent;
    const char = getChar();
    const sub = appState.codexSubTab || "runewords";
    const pFilter = appState.codexPantheonFilter || "all";
    const prog = getCodexProgress(persistent, data);
    const claimableList = char ? getClaimableQuests(char, data) : [];

    const subBar = `
      <div class="codex-subtabs">
        <button class="btn btn-sm ${sub === "quests" ? "btn-primary" : "btn-ghost"}" data-action="switch-codex-sub" data-sub="quests">主線任務${claimableList.length > 0 ? ` (${claimableList.length})` : ""}</button>
        <button class="btn btn-sm ${sub === "runewords" ? "btn-primary" : "btn-ghost"}" data-action="switch-codex-sub" data-sub="runewords">符文與符文之語</button>
        <button class="btn btn-sm ${sub === "sets" ? "btn-primary" : "btn-ghost"}" data-action="switch-codex-sub" data-sub="sets">套裝與神話</button>
        <button class="btn btn-sm ${sub === "bosses" ? "btn-primary" : "btn-ghost"}" data-action="switch-codex-sub" data-sub="bosses">首領名冊</button>
        <button class="btn btn-sm ${sub === "breakpoints" ? "btn-primary" : "btn-ghost"}" data-action="switch-codex-sub" data-sub="breakpoints">實戰檔位表</button>
      </div>
    `;

    let bodyHtml = "";
    if (sub === "quests") {
      const allQuests = data.maps.quests || [];
      const diffFilter = appState.questDiffFilter || "all";
      const filteredQuests = [...allQuests]
        .sort((a, b) => (a.order || 0) - (b.order || 0))
        .filter((q) => {
          if (diffFilter === "all") return true;
          if (diffFilter === "fear") return q.condition?.type === "fear_tier";
          return q.difficultyId === diffFilter;
        });
      const qBonuses = char ? getCharacterQuestBonuses(char, data) : {};
      const bonusEntries = Object.entries(qBonuses)
        .filter(([, v]) => Number(v) !== 0)
        .map(([k, v]) => `<span class="bl-pill">${escapeHtml(getStatLabel(k, data))} ${escapeHtml(formatStatValue(k, v, data))}</span>`);
      const claimedCount = allQuests.filter((q) => isQuestClaimed(char, q.id)).length;
      const diffFilterChips = [
        { id: "all", label: `全部 (${allQuests.length})` },
        { id: "mortal", label: "凡塵" },
        { id: "eclipse", label: "蝕月" },
        { id: "judgment", label: "神譴" },
        { id: "fear", label: "恐懼" },
      ]
        .map(
          (opt) =>
            `<button class="codex-filter-chip ${diffFilter === opt.id ? "active" : ""}" data-action="filter-quest-diff" data-diff="${opt.id}">${opt.label}</button>`
        )
        .join("");

      const questCardsHtml = filteredQuests
        .map((q) => {
          const completed = isQuestCompleted(char, q, data);
          const claimed = isQuestClaimed(char, q.id);
          const claimable = completed && !claimed;
          const statusCls = claimed ? "claimed" : claimable ? "claimable" : "pending";
          const statusTxt = claimed ? "已領取" : claimable ? "可領取" : "進行中";
          return `
            <div class="info-card quest-card ${statusCls}">
              <div class="card-head">
                <strong>${escapeHtml(q.title)}・${escapeHtml(q.name)}</strong>
                <span class="quest-status-pill ${statusCls}">${statusTxt}</span>
              </div>
              <div class="muted-sm">${escapeHtml(q.description || "")}</div>
              <div class="quest-foot-row">
                <span class="stat-line" style="color:${claimed ? "#86efac" : "#fde68a"}">獎勵：${escapeHtml(q.rewardSummary || "")}</span>
                ${
                  claimable
                    ? `<button class="btn btn-sm btn-primary quest-claim-btn" data-action="claim-quest" data-quest-id="${escapeHtml(q.id)}">領取獎勵</button>`
                    : ""
                }
              </div>
            </div>
          `;
        })
        .join("");

      bodyHtml = `
        <div class="info-card quest-summary-card">
          <div class="card-head">
            <strong>角色永久主線／難度任務（${claimedCount} / ${allQuests.length}）</strong>
            <button class="btn btn-sm btn-primary" data-action="claim-all-quests" ${claimableList.length === 0 ? "disabled" : ""}>一鍵領取全部 (${claimableList.length})</button>
          </div>
          <div class="muted-sm">此角色累計獲得永久獎勵（獨立計算，舊存檔已通關章節可直接領取）：</div>
          <div class="quest-bonus-pills">
            ${bonusEntries.join("")}
            <span class="bl-pill" style="color:#fde68a">免費洗點券 ${char?.freeRespecs || 0}</span>
            <span class="bl-pill" style="color:#c084fc">神鑄滿孔鑿 ${char?.socketPunches || 0}</span>
          </div>
        </div>
        <div class="codex-filter-bar">${diffFilterChips}</div>
        <div class="card-list">${questCardsHtml || `<div class="muted-sm">此篩選下無任務。</div>`}</div>
      `;
    } else if (sub === "runewords") {
      const allRws = data.runewords?.runewords || [];
      const rwFilter = appState.codexRwFilter || "all";
      const relicCount = allRws.filter((rw) => rw.themePantheon === "relic").length;
      const rwFilterChips = [
        `<button class="codex-filter-chip ${rwFilter === "all" ? "active" : ""}" data-action="filter-codex-rw" data-rw-filter="all">全部 (${allRws.length})</button>`,
        ...(data.maps.activePantheons || []).map((p) => {
          const cnt = allRws.filter((rw) => rw.themePantheon === p.id).length;
          return `<button class="codex-filter-chip ${rwFilter === p.id ? "active" : ""}" style="--fc:${p.color || "#38bdf8"}" data-action="filter-codex-rw" data-rw-filter="${escapeHtml(p.id)}">${escapeHtml(p.icon || "")} ${escapeHtml(p.shortName || p.name)} (${cnt})</button>`;
        }),
        `<button class="codex-filter-chip ${rwFilter === "relic" ? "active" : ""}" style="--fc:#fde68a" data-action="filter-codex-rw" data-rw-filter="relic">🏛 傳說古物 (${relicCount})</button>`,
      ].join("");

      const filteredRws = allRws.filter((rw) => {
        if (rwFilter === "all") return true;
        return rw.themePantheon === rwFilter;
      });
      const rwCards = filteredRws
        .map((rw) => {
          const found = prog.runewords.ids.has(rw.id);
          const slotNames = (rw.slots || []).map((sl) => data.maps.slots.get(sl)?.name || sl).join("/");
          const isRelic = rw.themePantheon === "relic";
          const pDef = !isRelic && rw.themePantheon ? data.maps.pantheons.get(rw.themePantheon) : null;
          const themeTag = isRelic ? "🏛 傳說古物" : pDef?.shortName || "";
          const themeColor = isRelic ? "#fde68a" : pDef?.color || "#cbd5e1";
          const affText = (rw.affixes || [])
            .map((a) => `${getStatLabel(a.stat, data)} ${formatStatValue(a.stat, a.min, data)}~${formatStatValue(a.stat, a.max, data)}`)
            .join(" · ");
          return `
            <div class="info-card codex-card ${found ? "" : "undiscovered"}" style="border-color:${found ? "#e2b857" : isRelic ? "rgba(253,230,138,0.42)" : "rgba(148,163,184,0.28)"}">
              <div class="card-head">
                <strong style="color:${found ? "#fde68a" : "#cbd5e1"}">${found ? "✦ " : "？ "}${escapeHtml(rw.name)}</strong>
                <span class="mini-tag" style="color:${themeColor}">${escapeHtml(themeTag)} · ${rw.sockets} 孔</span>
              </div>
              <div class="muted-sm">適用：${escapeHtml(slotNames)} · 階級門檻 ${rw.minTierSum || 0} · ${escapeHtml(rw.flavor || "")}</div>
              <div class="stat-line">${escapeHtml(affText)}</div>
              ${rw.uniqueEffect?.label ? `<div class="stat-unique">★ ${escapeHtml(rw.uniqueEffect.label)}</div>` : ""}
            </div>
          `;
        })
        .join("");

      const runeCatalog = (data.pantheons?.pantheons || [])
        .map((p) => {
          const list = data.maps.runesByPantheon?.get(p.id) || [];
          if (list.length === 0) return "";
          return `
            <div class="rune-group" style="--pc:${p.color || "#94a3b8"}">
              <div class="rune-group-head"><span style="color:${p.color}">${escapeHtml(p.icon || "")} ${escapeHtml(p.name)}</span></div>
              <div class="rune-row-4">
                ${list
                  .map((r) => {
                    const found = prog.runes.ids.has(r.id);
                    return `
                      <div class="rune-chip ${found ? "" : "empty"}" style="--rc:${r.color};cursor:default">
                        <span class="rune-chip-glyph">${escapeHtml(r.glyph)}</span>
                        <span class="rune-chip-name">${escapeHtml(r.shortName)}</span>
                        <span class="rune-chip-cnt">${found ? "已錄" : "未得"}</span>
                      </div>
                    `;
                  })
                  .join("")}
              </div>
            </div>
          `;
        })
        .join("");

      bodyHtml = `
        <div class="codex-bar-row">
          <div class="bp-head"><span>符文收錄進度</span><strong>${prog.runes.found} / ${prog.runes.total}</strong></div>
          <div class="bp-track"><div class="bp-fill" style="width:${(prog.runes.found / Math.max(1, prog.runes.total)) * 100}%"></div></div>
          <div class="bp-head"><span>符文秘鑄・神語收錄進度</span><strong>${prog.runewords.found} / ${prog.runewords.total}</strong></div>
          <div class="bp-track"><div class="bp-fill" style="width:${(prog.runewords.found / Math.max(1, prog.runewords.total)) * 100}%"></div></div>
        </div>
        <div class="info-card" style="margin-bottom:8px">
          <strong>B1／B2 符文秘鑄・神語觸發法則</strong>
          <div class="muted-sm">・B1 純系神諭：同神系嚴格遞增（2:[1,2]、3:[1,2,3]、4:[1,2,3,4]、6:含 T1–T4 遞增），100% 鎖定鑄出該神系專屬神語並保底技能 +1。</div>
          <div class="muted-sm">・B2 異系共鳴：2 種以上神系非遞減，階級總和達標（2孔≥3、3孔≥5、4孔≥8、6孔≥14），55% 鑄出世界傳說古物專屬神語／45% 八神系混池，並加贈跨系稀有詞條。</div>
        </div>
        <div class="section-title">${allRws.length} 件神話與傳說古物神語（符文之語）</div>
        <div class="codex-filter-bar">${rwFilterChips}</div>
        <div class="card-list">${rwCards || `<div class="muted-sm">此篩選下無神語。</div>`}</div>
        <div class="section-title" style="margin-top:10px">32 枚神系符文圖鑑</div>
        <div class="rune-pantheon-list">${runeCatalog}</div>
      `;
    } else if (sub === "sets") {
      const filterChips = [
        `<button class="codex-filter-chip ${pFilter === "all" ? "active" : ""}" data-action="filter-codex-pantheon" data-pantheon="all">全部</button>`,
        ...(data.maps.activePantheons || []).map(
          (p) =>
            `<button class="codex-filter-chip ${pFilter === p.id ? "active" : ""}" style="--fc:${p.color || "#38bdf8"}" data-action="filter-codex-pantheon" data-pantheon="${escapeHtml(p.id)}">${escapeHtml(p.icon || "")} ${escapeHtml(p.shortName || p.name)}</button>`
        ),
        `<button class="codex-filter-chip ${pFilter === "generic" ? "active" : ""}" style="--fc:#4ade80" data-action="filter-codex-pantheon" data-pantheon="generic">🏛 傳說古物／通用</button>`,
      ].join("");

      const allSets = [...(data.maps.equipmentSets?.values() || [])].filter((s) => s.enabled);
      const filteredSets = allSets.filter((s) => {
        if (pFilter === "all") return true;
        if (pFilter === "generic") return !s.pantheon;
        return s.pantheon === pFilter;
      });
      const setCards = filteredSets
        .map((eqSet) => {
          const pDef = eqSet.pantheon ? data.maps.pantheons.get(eqSet.pantheon) : null;
          const badgeText = !eqSet.pantheon
            ? `通用 ${eqSet.pieces.length} 件`
            : `${pDef?.shortName || ""}・${eqSet.tier === "endgame" ? "高等 4 件" : "初等 2 件"}`;
          const piecesHtml = (eqSet.pieces || [])
            .map((pc) => {
              const found = prog.setPieces.ids.has(pc.id);
              const slName = data.maps.slots.get(pc.slot)?.name || (pc.slot === "ring" ? "指環" : pc.slot);
              return `<div class="stat-line" style="color:${found ? "#4ade80" : "#94a3b8"}">${found ? "✓ " : "？ "}${escapeHtml(pc.name)}（${escapeHtml(slName)}）</div>`;
            })
            .join("");
          const bonusHtml = (eqSet.tierBonuses || [])
            .map((b) => `<div class="stat-unique">${escapeHtml(b.label)}：${escapeHtml(b.description || "")}</div>`)
            .join("");
          return `
            <div class="info-card" style="border-color:${pDef?.color ? `${pDef.color}66` : "rgba(74,222,128,0.45)"}">
              <div class="card-head">
                <strong style="color:#4ade80">${escapeHtml(eqSet.name)}</strong>
                <span class="mini-tag" style="color:${pDef?.color || "#4ade80"}">${escapeHtml(badgeText)}</span>
              </div>
              <div class="muted-sm">${escapeHtml(eqSet.description || "")}</div>
              ${piecesHtml}
              ${bonusHtml}
            </div>
          `;
        })
        .join("");

      const allMythics = data.maps.activeMythics || [];
      const mTierFilter = appState.codexMythicTierFilter || "all";
      const tierCounts = { normal: 0, exceptional: 0, elite: 0, tc87: 0 };
      for (const m of allMythics) {
        const t = m.mythicTier || "exceptional";
        tierCounts[t] = (tierCounts[t] || 0) + 1;
      }
      const mythicTierChips = [
        { id: "all", label: `全部 (${allMythics.length})`, color: "#fde68a" },
        { id: "normal", label: `凡品 (${tierCounts.normal})`, color: "#cbd5e1" },
        { id: "exceptional", label: `靈品 (${tierCounts.exceptional})`, color: "#fbbf24" },
        { id: "elite", label: `菁英聖品 (${tierCounts.elite})`, color: "#fb923c" },
        { id: "tc87", label: `太古菁英 (${tierCounts.tc87})`, color: "#e879f9" },
      ]
        .map(
          (opt) =>
            `<button class="codex-filter-chip ${mTierFilter === opt.id ? "active" : ""}" style="--fc:${opt.color}" data-action="filter-codex-mythic-tier" data-tier="${opt.id}">${opt.label}</button>`
        )
        .join("");

      const filteredMythics = allMythics.filter((m) => {
        if (pFilter === "generic") {
          if (m.pantheon) return false;
        } else if (pFilter !== "all" && m.pantheon !== pFilter) {
          return false;
        }
        if (mTierFilter !== "all" && (m.mythicTier || "exceptional") !== mTierFilter) return false;
        return true;
      });
      const mythicCards = filteredMythics
        .map((m) => {
          const found = prog.mythics.ids.has(m.id);
          const pDef = m.pantheon ? data.maps.pantheons.get(m.pantheon) : null;
          const slName = data.maps.slots.get(m.slot)?.name || (m.slot === "ring" ? "指環" : m.slot);
          const mTier = m.mythicTier || "exceptional";
          const mTierLabel = m.mythicTierLabel || "靈品暗金";
          const afSummary = (m.fixedAffixes || [])
            .map((af) => {
              const label = getStatLabel(af.stat, data);
              if (Number.isFinite(af.min) && Number.isFinite(af.max) && af.max > af.min) {
                return `${label} ${formatStatValue(af.stat, af.min, data)}~${formatStatValue(af.stat, af.max, data)}`;
              }
              return `${label} ${formatStatValue(af.stat, af.value, data)}`;
            })
            .join(" · ");
          const reqNote = `iLvl ${m.minIlvl || 1}${m.minFearTier ? ` · 恐懼 T${m.minFearTier}+ 限定` : ""}`;
          return `
            <div class="info-card codex-card ${found ? "" : "undiscovered"}" style="border-color:${mTier === "tc87" ? "#e879f9" : found ? "#d97706" : "rgba(148,163,184,0.28)"}">
              <div class="card-head">
                <strong style="color:${mTier === "tc87" ? "#fef08a" : found ? "#fbbf24" : "#cbd5e1"}">${found ? "★ " : "？ "}${escapeHtml(m.name)}</strong>
                <span class="mini-tag" style="color:${pDef?.color || "#fbbf24"}">${escapeHtml(pDef?.shortName || "🏛 傳說古物")} · ${escapeHtml(slName)}</span>
              </div>
              <div class="mythic-tier-row">
                <span class="mythic-tier-badge tier-${escapeHtml(mTier)}">${escapeHtml(mTierLabel)}</span>
                <span class="muted-sm">${escapeHtml(reqNote)}${m.innateSockets ? ` · 天生 ${m.innateSockets} 孔` : ""}</span>
              </div>
              ${m.branchName ? `<div class="muted-sm">對應分支：${escapeHtml(m.branchName)}</div>` : ""}
              <div class="stat-line">${escapeHtml(afSummary)}</div>
              ${m.uniqueEffect?.label ? `<div class="stat-unique">◆ ${escapeHtml(m.uniqueEffect.label)}</div>` : ""}
            </div>
          `;
        })
        .join("");

      bodyHtml = `
        <div class="codex-bar-row">
          <div class="bp-head"><span>綠套裝部件收錄（共 ${allSets.length} 套）</span><strong>${prog.setPieces.found} / ${prog.setPieces.total}</strong></div>
          <div class="bp-track"><div class="bp-fill" style="width:${(prog.setPieces.found / Math.max(1, prog.setPieces.total)) * 100}%"></div></div>
          <div class="bp-head"><span>暗金神話收錄（${allMythics.length} 件 · 四階體系）</span><strong>${prog.mythics.found} / ${prog.mythics.total}</strong></div>
          <div class="bp-track"><div class="bp-fill" style="width:${(prog.mythics.found / Math.max(1, prog.mythics.total)) * 100}%"></div></div>
        </div>
        <div class="codex-filter-bar">${filterChips}</div>
        <div class="section-title">綠套裝（顯示 ${filteredSets.length} 套）</div>
        <div class="card-list">${setCards || `<div class="muted-sm">此篩選下無套裝。</div>`}</div>
        <div class="section-title" style="margin-top:10px">暗金神話裝備（顯示 ${filteredMythics.length} 件）</div>
        <div class="codex-filter-bar">${mythicTierChips}</div>
        <div class="card-list">${mythicCards || `<div class="muted-sm">此篩選下無暗金神話裝備。</div>`}</div>
      `;
    } else if (sub === "bosses") {
      const catalog = data.maps.bossCatalogByRealm || [];
      const bossFilter = appState.codexBossFilter || "main";
      let miniDef = 0;
      let subDef = 0;
      let finalDef = 0;
      for (const id of prog.bosses.ids) {
        const tier = data.maps.enemies.get(id)?.bossTier;
        if (tier === "miniboss") miniDef += 1;
        else if (tier === "subboss") subDef += 1;
        else if (tier === "final") finalDef += 1;
      }
      const miniTot = (data.maps.miniBossIds || []).length || 64;
      const subTot = (data.maps.subBossIds || []).length || 8;
      const finalTot = (data.maps.finalBossIds || []).length || 8;
      const mainTot = subTot + finalTot;

      const bossFilterOpts = [
        { id: "main", label: `主線首領 (${mainTot})`, color: "#f59e0b" },
        { id: "all", label: `全部首領 (${miniTot + mainTot})`, color: "#38bdf8" },
        { id: "miniboss", label: `波次小首領 (${miniTot})`, color: "#cbd5e1" },
      ];
      const bossFilterBar = bossFilterOpts
        .map(
          (opt) =>
            `<button type="button" class="codex-filter-chip ${bossFilter === opt.id ? "active" : ""}" style="--fc:${opt.color}" data-action="filter-codex-boss" data-filter="${opt.id}">${opt.label}</button>`
        )
        .join("");

      const artStatusLabels = {
        animated: "動態精靈",
        pixel_static: "靜態定妝",
        legacy_remake: "舊版・待重製",
        placeholder: "佔位・待繪製",
      };

      const chaptersHtml = catalog
        .map((ch, idx) => {
          const chFound = ch.bosses.filter((b) => prog.bosses.ids.has(b.id)).length;
          const visible = ch.bosses.filter((b) => {
            if (bossFilter === "main") return b.bossTier === "subboss" || b.bossTier === "final";
            if (bossFilter === "miniboss") return b.bossTier === "miniboss";
            return true;
          });
          if (visible.length === 0) return "";

          const mainBosses = visible.filter((b) => b.bossTier === "subboss" || b.bossTier === "final");
          const miniBosses = visible.filter((b) => b.bossTier === "miniboss");

          const epicCardsHtml = mainBosses
            .map((b) => {
              const found = prog.bosses.ids.has(b.id);
              const tierLabel = b.bossTier === "final" ? "大 Boss" : "副王";
              const posLabel = `${b.stageName}・關底`;
              const lore = b.lore || {};
              const artStatus = lore.artStatus || (b.spriteAnims ? "animated" : b.hasDedicatedArt ? "pixel_static" : "placeholder");
              const artLabel = artStatusLabels[artStatus] || "待補圖";

              let portraitInner = "";
              let atkBtnHtml = "";
              const idleClip = b.spriteAnims?.idle;
              const atkClip = b.spriteAnims?.attack;
              if (idleClip?.sheet) {
                const idleDur = ((idleClip.frames || 4) / (idleClip.fps || 5.5)).toFixed(3);
                const atkDur = atkClip?.sheet ? ((atkClip.frames || 4) / (atkClip.fps || 7.5)).toFixed(3) : idleDur;
                const atkMs = Math.round(Number(atkDur) * 1000);
                portraitInner = `
                  <button type="button" class="boss-portrait-stage" style="--bc:${escapeHtml(ch.color)}" data-action="preview-boss-attack" data-boss-id="${escapeHtml(b.id)}" title="點擊試播攻擊動作">
                    <div class="boss-anim-sprite" data-boss-id="${escapeHtml(b.id)}" data-idle="${escapeHtml(idleClip.sheet)}" data-attack="${escapeHtml(atkClip?.sheet || idleClip.sheet)}" data-idle-dur="${idleDur}s" data-atk-dur="${atkDur}s" data-atk-ms="${atkMs}" style="background-image:url('${escapeHtml(idleClip.sheet)}');animation-duration:${idleDur}s"></div>
                  </button>
                `;
                if (atkClip?.sheet) {
                  atkBtnHtml = `<button type="button" class="btn btn-sm btn-ghost boss-atk-btn" data-action="preview-boss-attack" data-boss-id="${escapeHtml(b.id)}">⚔ 試播攻擊</button>`;
                }
              } else if (b.hasDedicatedArt && b.sprite) {
                portraitInner = `
                  <div class="boss-portrait-stage" style="--bc:${escapeHtml(ch.color)}">
                    <img class="boss-static-sprite" src="${escapeHtml(b.sprite)}" alt="${escapeHtml(b.name)}" loading="lazy" />
                  </div>
                `;
              } else {
                portraitInner = `
                  <div class="boss-portrait-stage" style="--bc:${escapeHtml(ch.color)}">
                    <div class="boss-placeholder-wrap">
                      ${b.sprite ? `<img class="boss-static-sprite is-placeholder" src="${escapeHtml(b.sprite)}" alt="${escapeHtml(b.name)}" loading="lazy" />` : ""}
                      <span class="boss-placeholder-tag">待繪製</span>
                    </div>
                  </div>
                `;
              }

              const altChips = Array.isArray(lore.altForms) && lore.altForms.length > 0
                ? `<div class="boss-alt-list">${lore.altForms.map((af) => `<span class="boss-alt-chip">異相備案：${escapeHtml(af)}</span>`).join("")}</div>`
                : "";

              return `
                <div class="boss-epic-card ${found ? "defeated" : ""}">
                  <div class="boss-portrait-col">
                    ${portraitInner}
                    ${atkBtnHtml}
                  </div>
                  <div class="boss-epic-body">
                    <div class="boss-epic-badges">
                      <span class="boss-tier-badge tier-${escapeHtml(b.bossTier)}">${tierLabel}</span>
                      <span class="boss-art-badge status-${escapeHtml(artStatus)}">${escapeHtml(artLabel)}</span>
                      <span class="boss-entry-pos">${escapeHtml(posLabel)}</span>
                    </div>
                    <strong class="boss-entry-name">${found ? "✓ " : ""}${escapeHtml(b.name)}</strong>
                    <div class="boss-lore-block">
                      ${lore.source ? `<div class="boss-lore-line"><strong>出處：</strong>${escapeHtml(lore.source)}</div>` : ""}
                      ${lore.canonicalForm ? `<div class="boss-lore-line"><strong>型態：</strong>${escapeHtml(lore.canonicalForm)}</div>` : b.desc ? `<div class="boss-lore-line">${escapeHtml(b.desc)}</div>` : ""}
                    </div>
                    ${altChips}
                  </div>
                </div>
              `;
            })
            .join("");

          const miniRowsHtml = miniBosses
            .map((b) => {
              const found = prog.bosses.ids.has(b.id);
              const posLabel = b.waveNum ? `${b.stageName}・波${b.waveNum}` : `${b.stageName}・關底`;
              return `
                <div class="boss-entry-row ${found ? "defeated" : ""}">
                  <div class="boss-entry-top">
                    <span class="boss-tier-badge tier-${escapeHtml(b.bossTier)}">小 Boss</span>
                    <strong class="boss-entry-name">${found ? "✓ " : ""}${escapeHtml(b.name)}</strong>
                    <span class="boss-entry-pos">${escapeHtml(posLabel)}</span>
                  </div>
                  ${b.desc ? `<div class="muted-sm boss-entry-desc">${escapeHtml(b.desc)}</div>` : ""}
                </div>
              `;
            })
            .join("");

          return `
            <div class="info-card boss-chapter-card" style="border-color:${ch.color}66">
              <div class="card-head">
                <strong style="color:${ch.color}">第 ${idx + 1} 章・${escapeHtml(ch.realmName)}</strong>
                <span class="mini-tag">已討伐 ${chFound} / ${ch.bosses.length}</span>
              </div>
              ${epicCardsHtml ? `<div class="boss-epic-list">${epicCardsHtml}</div>` : ""}
              ${miniRowsHtml ? `<div class="boss-entry-list">${miniRowsHtml}</div>` : ""}
            </div>
          `;
        })
        .join("");

      bodyHtml = `
        <div class="codex-bar-row">
          <div class="bp-head"><span>八十尊首領討伐總進度</span><strong>${prog.bosses.found} / ${prog.bosses.total}</strong></div>
          <div class="bp-track"><div class="bp-fill" style="width:${(prog.bosses.found / Math.max(1, prog.bosses.total)) * 100}%"></div></div>
          <div class="boss-tier-summary">
            <span>小 Boss <b>${miniDef}/${miniTot}</b></span>
            <span>副王 <b>${subDef}/${subTot}</b></span>
            <span>關底大 Boss <b>${finalDef}/${finalTot}</b></span>
          </div>
        </div>
        <div class="codex-filter-bar">${bossFilterBar}</div>
        <div class="card-list">${chaptersHtml}</div>
      `;
    } else {
      const char = getChar();
      let activeDiff = null;
      if (appState.run?.mode === "fear" || (!appState.run && appState.townMode === "fear")) {
        const fr = data.realms.fearRealm || {};
        const t = appState.run?.fearTier || char?.fearRealm?.selectedTier || 1;
        activeDiff = {
          name: `恐懼領域 T${t}`,
          armorReductionPenalty: fr.armorReductionPenalty ?? 0.3,
          leechEfficiency: fr.leechEfficiency ?? 0.42,
          mfBonus: (fr.mfBonusBase || 1.0) + (t - 1) * (fr.mfBonusPerTier || 0.08),
        };
      } else {
        activeDiff = getDifficultyDef(appState.run?.difficultyId || char?.selectedDifficultyId || "mortal", data);
      }
      const heroStats = computeHeroStats(persistent, appState.run, data);
      const report = computeBreakpointsReport(heroStats, data, activeDiff);
      const bpRows = report.rows
        .map((row) => {
          const nextTxt =
            row.bp && row.bp.next !== null
              ? `下一檔位 ${(row.bp.next * row.scale).toFixed(0)}${row.unit}（還差 ${(row.bp.gap * row.scale).toFixed(1)}${row.unit}）`
              : "已達上限／平滑遞減";
          return `
            <div class="info-card bp-card">
              <div class="bp-head"><span>${escapeHtml(row.label)}</span><strong>${escapeHtml(row.currentText)}</strong></div>
              <div class="bp-track"><div class="bp-fill" style="width:${row.pct.toFixed(1)}%"></div></div>
              <div class="bp-meta"><span>${escapeHtml(row.effectText)}</span><span class="bp-next">${escapeHtml(nextTxt)}</span></div>
            </div>
          `;
        })
        .join("");

      const mf = report.mfSummary;
      bodyHtml = `
        <div class="section-title">角色實戰檔位與收益監控 <span class="mini-tag">基準：${escapeHtml(report.difficultyLabel || activeDiff?.name || "凡塵")}</span></div>
        ${bpRows}
        <div class="info-card">
          <div class="card-head"><strong>尋寶率 (MF) 四曲線實算（D2R 制度）</strong><span class="mini-tag">面板 ${mf.rawPct}%</span></div>
          <div class="mf-grid">
            <div><span>藍裝（線性）</span><strong>×${mf.magic.toFixed(2)}</strong></div>
            <div><span>黃裝（C=600）</span><strong>×${mf.rare.toFixed(2)}</strong></div>
            <div><span>綠套裝（C=500）</span><strong>×${mf.set.toFixed(2)}</strong></div>
            <div><span>暗金神話（C=250）</span><strong>×${mf.mythic.toFixed(2)}</strong></div>
          </div>
          <div class="muted-sm" style="margin-top:6px;font-size:11px">※ 嚴格暗黑鐵則：符文、通貨、金幣、孔數與虛質完全不受 MF 影響</div>
        </div>
      `;
    }

    drawerBody.innerHTML = `${subBar}${bodyHtml}`;
  }

  function renderForgeTab() {
    const data = appState.data;
    const persistent = appState.persistent;
    const shared = getShared();
    const char = getChar();
    if (!char) return;
    if (!Array.isArray(shared.charmBag)) shared.charmBag = [];

    const allItems = [];
    for (const [slot, item] of Object.entries(char.equipped || {})) {
      if (item) allItems.push({ item, tag: `穿戴:${data.maps.slots.get(slot)?.name || slot}` });
    }
    for (const item of char.bag) allItems.push({ item, tag: "背包" });

    if (!appState.selectedForgeItemId || !forge.findItem(persistent, appState.selectedForgeItemId)) {
      appState.selectedForgeItemId = allItems[0]?.item.id || null;
      forge.cancelPending();
    }
    const normalBagCharms = shared.charmBag.filter((c) => c && !c.isSunder);
    const sunderBagCharms = shared.charmBag.filter((c) => c && c.isSunder);

    if (!appState.selectedForgeCharmId || !normalBagCharms.some((c) => c.id === appState.selectedForgeCharmId)) {
      appState.selectedForgeCharmId = normalBagCharms[0]?.id || null;
    }
    if (!appState.selectedSunderCharmId || !sunderBagCharms.some((c) => c.id === appState.selectedSunderCharmId)) {
      appState.selectedSunderCharmId =
        sunderBagCharms.find((c) => (c.sunderTier || 1) < 3)?.id || sunderBagCharms[0]?.id || null;
    }

    const ownedRunes = (data.runes?.runes || []).filter((r) => getRuneCount(persistent, r.id) > 0);
    if (!appState.selectedCraftStyle || !data.maps.craftStyles?.has(appState.selectedCraftStyle)) {
      appState.selectedCraftStyle = data.forgeRules.craftStyles?.[0]?.id || "blood";
    }
    if (!appState.selectedCraftRuneId || getRuneCount(persistent, appState.selectedCraftRuneId) < 1) {
      appState.selectedCraftRuneId = ownedRunes[0]?.id || "";
    }

    const selected = appState.selectedForgeItemId ? forge.findItem(persistent, appState.selectedForgeItemId)?.item : null;
    const selectedCharm = appState.selectedForgeCharmId ? forge.findCharm(persistent, appState.selectedForgeCharmId)?.charm : null;
    const selectedSunder = appState.selectedSunderCharmId ? forge.findCharm(persistent, appState.selectedSunderCharmId)?.charm : null;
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
                <button class="${getItemCardClasses(item, ["picker-chip", isSel ? "selected" : "", isUnid ? "is-unid" : ""])}" style="--rc:${rc}" data-action="forge-select" data-item-id="${escapeHtml(item.id)}">
                  <span class="picker-top">${itemIconHtml(item, "mini-png")}<span style="color:${rc}">${escapeHtml(getItemDisplayName(item))}</span></span>
                  <small>${escapeHtml(tag)} · iLvl ${item.ilvl}${item.sockets ? ` · ${item.sockets}孔` : ""}${item.ethereal ? " · 虛質" : ""}${item.corrupted ? " 🔒" : ""}${isUnid ? " · 未鑑定" : ""}</small>
                </button>
              `;
            })
            .join("")}</div>`;

    const renderCostRow = (costs) => {
      const entries = Object.entries(costs || {});
      if (entries.length === 0) return "";
      const costText = entries
        .map(([cid, need]) => {
          const c = data.maps.currencies.get(cid);
          const have = shared.currencies[cid] || 0;
          return `<span class="${have >= need ? "cost-ok" : "cost-bad"}">${escapeHtml(c?.shortName || cid)} ${have}/${need}</span>`;
        })
        .join(" ");
      return `<div class="cost-row">消耗：${costText}</div>`;
    };

    const buildRecipeCard = (mode) => {
      const recipe = data.forgeRules.recipes[mode];
      if (!recipe) return "";

      if (mode === "rune_upgrade") {
        return `
          <div class="info-card">
            <div class="card-head"><strong>${escapeHtml(recipe.name)}</strong><span class="mini-tag">總符文 ${getTotalRuneCount(persistent)}</span></div>
            <p class="muted-sm">${escapeHtml(recipe.description)}</p>
            <button class="btn btn-secondary btn-sm" data-action="switch-tab" data-tab="runes">前往符文分頁合成／跨系轉換</button>
          </div>
        `;
      }

      if (mode === "reroll_charm") {
        const charmPicker =
          normalBagCharms.length === 0
            ? `<div class="muted-sm">共享咒符袋中無一般咒符（匣內咒符請先移出；破免咒符請使用「破免板升階」）。</div>`
            : `<div class="forge-picker" style="margin:6px 0">${normalBagCharms
                .map((ch) => {
                  const isSel = ch.id === selectedCharm?.id;
                  const isUnid = ch.identified === false;
                  return `
                    <button type="button" class="picker-chip ${isSel ? "selected" : ""}" style="--rc:${isUnid ? "#94a3b8" : ch.color || "#60a5fa"}" data-action="forge-select-charm" data-charm-id="${escapeHtml(ch.id)}">
                      <span class="picker-top">${charmShapeMiniHtml(ch)} <span>${escapeHtml(isUnid ? "未鑑定咒符" : ch.name)}</span></span>
                      <small>${ch.w}×${ch.h} · iLvl ${ch.ilvl}${isUnid ? " · 未鑑定" : ""}</small>
                    </button>
                  `;
                })
                .join("")}</div>`;
        const check = selectedCharm ? forge.canForge(persistent, selectedCharm.id, mode, data) : { ok: false, reason: "請先選擇一般咒符" };
        const isPendingThis = pending && selectedCharm && pending.itemId === selectedCharm.id && pending.mode === mode;
        return `
          <div class="info-card">
            <div class="card-head"><strong>${escapeHtml(recipe.name)}</strong><span class="mini-tag">確認窗 ${Math.round(recipe.confirmWindowMs / 1000)}s</span></div>
            <p class="muted-sm">${escapeHtml(recipe.description)}</p>
            ${charmPicker}
            ${renderCostRow(recipe.costs)}
            ${!check.ok ? `<div class="warn-text">${escapeHtml(check.reason)}</div>` : ""}
            <button class="btn ${isPendingThis ? "btn-confirm-pulse" : "btn-primary"}"
              data-action="forge-execute" data-mode="${mode}" ${!check.ok || forge.isBusy() ? "disabled" : ""}>
              ${isPendingThis ? `再次點擊確認 ${escapeHtml(recipe.shortName)} (${(pending.remainingMs / 1000).toFixed(1)}s)` : `執行 ${escapeHtml(recipe.shortName)}`}
            </button>
          </div>
        `;
      }

      if (mode === "upgrade_sunder") {
        const curTier = Math.max(1, Math.round(Number(selectedSunder?.sunderTier) || 1));
        const nextTier = Math.min(3, curTier + 1);
        const nextTierDef = data.charms?.sunderCharms?.tiers?.[String(nextTier)];
        const upgCost = nextTierDef?.upgradeCost;
        const reqRuneTier = upgCost?.runeTier || 3;
        const tierRunes = ownedRunes.filter((r) => (r.tier || 1) === reqRuneTier);
        if (!tierRunes.some((r) => r.id === appState.selectedSunderRuneId)) {
          appState.selectedSunderRuneId = tierRunes[0]?.id || "";
        }
        const sunderPicker =
          sunderBagCharms.length === 0
            ? `<div class="muted-sm">共享咒符袋中無破免咒符（匣內請先移出；蝕月 8-2 任務或蝕月第 6 章起精英/首領掉落）。</div>`
            : `<div class="forge-picker" style="margin:6px 0">${sunderBagCharms
                .map((ch) => {
                  const isSel = ch.id === selectedSunder?.id;
                  const isUnid = ch.identified === false;
                  return `
                    <button type="button" class="picker-chip sunder-charm-card ${isSel ? "selected" : ""}" style="--rc:${isUnid ? "#94a3b8" : ch.color || "#c084fc"}" data-action="forge-select-sunder" data-charm-id="${escapeHtml(ch.id)}">
                      <span class="picker-top">${charmShapeMiniHtml(ch)} <span>${escapeHtml(isUnid ? "未鑑定破免咒符" : ch.name)}</span></span>
                      <small>T${ch.sunderTier || 1} · 1×3${isUnid ? " · 未鑑定" : ""}</small>
                    </button>
                  `;
                })
                .join("")}</div>`;
        const previewUpgradeHtml =
          selectedSunder && curTier < 3 && nextTierDef
            ? `<div class="muted-sm" style="margin:4px 0;color:#e9d5ff">
                升階預覽：T${curTier} → <strong>T${nextTier} ${escapeHtml(nextTierDef.prefix || "")}</strong>（殘餘抗性 ${Math.round((nextTierDef.enemyResistAfter ?? 0.7) * 100)}%${nextTierDef.sunderBonusDmgPct > 0 ? ` · 增傷 +${Math.round(nextTierDef.sunderBonusDmgPct * 100)}%` : ""}${nextTierDef.elementPenetration > 0 ? ` · 穿透 +${Math.round(nextTierDef.elementPenetration * 100)}%` : ""}${nextTier === 3 ? " · 零懲罰" : ""}）
              </div>`
            : "";
        const runeSelectHtml =
          selectedSunder && curTier < 3
            ? `<select class="craft-rune-select" data-sunder-rune-select>
                ${
                  tierRunes.length === 0
                    ? `<option value="">（尚無可用的 T${reqRuneTier} 符文）</option>`
                    : tierRunes
                        .map(
                          (r) =>
                            `<option value="${escapeHtml(r.id)}" ${appState.selectedSunderRuneId === r.id ? "selected" : ""}>獻祭：${escapeHtml(r.glyph)} ${escapeHtml(r.name)} (T${r.tier} ×${getRuneCount(persistent, r.id)})</option>`
                        )
                        .join("")
                }
              </select>`
            : "";
        const check = selectedSunder
          ? forge.canForge(persistent, selectedSunder.id, mode, data, { runeId: appState.selectedSunderRuneId || "" })
          : { ok: false, reason: "請先選擇破免咒符" };
        const isPendingThis = pending && selectedSunder && pending.itemId === selectedSunder.id && pending.mode === mode;
        return `
          <div class="info-card sunder-charm-card">
            <div class="card-head"><strong>${escapeHtml(recipe.name)}</strong><span class="mini-tag">確認窗 ${Math.round(recipe.confirmWindowMs / 1000)}s</span></div>
            <p class="muted-sm">${escapeHtml(recipe.description)}</p>
            ${sunderPicker}
            ${previewUpgradeHtml}
            ${runeSelectHtml}
            ${selectedSunder && curTier < 3 && upgCost?.currencies ? renderCostRow(upgCost.currencies) : ""}
            ${!check.ok ? `<div class="warn-text">${escapeHtml(check.reason)}</div>` : ""}
            <button class="btn ${isPendingThis ? "btn-confirm-pulse" : "btn-primary"}"
              data-action="forge-execute" data-mode="${mode}" ${!check.ok || forge.isBusy() ? "disabled" : ""}>
              ${isPendingThis ? `再次點擊確認 ${escapeHtml(recipe.shortName)} (${(pending.remainingMs / 1000).toFixed(1)}s)` : `執行 ${escapeHtml(recipe.shortName)}`}
            </button>
          </div>
        `;
      }

      if (mode === "socket_punch") {
        const punches = Math.max(0, Math.round(Number(char.socketPunches) || 0));
        const check = selected ? forge.canForge(persistent, selected.id, mode, data) : { ok: false, reason: "請先選擇裝備" };
        const isPendingThis = pending && selected && pending.itemId === selected.id && pending.mode === mode;
        const targetPreview = selected
          ? selected.rarity === "normal"
            ? `目標預覽：白／灰底材 → 滿孔（${data.maps.bases.get(selected.baseId)?.maxSockets || 1} 孔，支援虛質）`
            : `目標預覽：${data.treasure.rarities[selected.rarity]?.label || selected.rarity} → 1 孔（保留詞條與虛質）`
          : "";
        return `
          <div class="info-card" style="border-color:rgba(192,132,252,0.55)">
            <div class="card-head"><strong>${escapeHtml(recipe.name)}</strong><span class="mini-tag" style="color:#e9d5ff">剩餘 ${punches} 次</span></div>
            <p class="muted-sm">${escapeHtml(recipe.description)}</p>
            ${targetPreview ? `<div class="muted-sm" style="color:#fde68a;margin-bottom:4px">${escapeHtml(targetPreview)}</div>` : ""}
            ${!check.ok ? `<div class="warn-text">${escapeHtml(check.reason)}</div>` : ""}
            <button class="btn ${isPendingThis ? "btn-confirm-pulse" : "btn-primary"}"
              data-action="forge-execute" data-mode="${mode}" ${!check.ok || forge.isBusy() ? "disabled" : ""}>
              ${isPendingThis ? `再次點擊確認 ${escapeHtml(recipe.shortName)} (${(pending.remainingMs / 1000).toFixed(1)}s)` : `執行 ${escapeHtml(recipe.shortName)}`}
            </button>
          </div>
        `;
      }

      const extra =
        mode === "craft_orange"
          ? { craftStyle: appState.selectedCraftStyle, runeId: appState.selectedCraftRuneId }
          : {};
      const check = selected ? forge.canForge(persistent, selected.id, mode, data, extra) : { ok: false, reason: "請先選擇裝備" };
      const isPendingThis = pending && selected && pending.itemId === selected.id && pending.mode === mode;
      const oddsHtml =
        mode === "hellforge"
          ? `<div class="odds-row">${recipe.outcomes.map((o) => `<span>${escapeHtml(o.label)} ${o.weight}%</span>`).join(" · ")}</div>`
          : "";
      const craftExtraHtml =
        mode === "craft_orange"
          ? `
            <div class="craft-style-row">
              ${(data.forgeRules.craftStyles || [])
                .map(
                  (cs) => `
                    <button type="button" class="btn btn-sm ${appState.selectedCraftStyle === cs.id ? "btn-primary" : "btn-ghost"}"
                      data-action="pick-craft-style" data-style-id="${escapeHtml(cs.id)}" title="${escapeHtml(cs.description)}">
                      ${escapeHtml(cs.shortName)}工藝
                    </button>
                  `
                )
                .join("")}
            </div>
            <div class="muted-sm" style="margin-bottom:4px">${escapeHtml(data.maps.craftStyles?.get(appState.selectedCraftStyle)?.description || "")}</div>
            <select class="craft-rune-select" data-craft-rune-select>
              ${
                ownedRunes.length === 0
                  ? `<option value="">（無可用符文）</option>`
                  : ownedRunes
                      .map(
                        (r) =>
                          `<option value="${escapeHtml(r.id)}" ${appState.selectedCraftRuneId === r.id ? "selected" : ""}>獻祭：${escapeHtml(r.glyph)} ${escapeHtml(r.name)} (T${r.tier} ×${getRuneCount(persistent, r.id)})</option>`
                      )
                      .join("")
              }
            </select>
          `
          : "";
      return `
        <div class="info-card ${mode === "hellforge" ? "hellforge-card" : ""}">
          <div class="card-head"><strong>${escapeHtml(recipe.name)}</strong><span class="mini-tag">確認窗 ${Math.round(recipe.confirmWindowMs / 1000)}s</span></div>
          <p class="muted-sm">${escapeHtml(recipe.description)}</p>
          ${oddsHtml}
          ${craftExtraHtml}
          ${renderCostRow(recipe.costs)}
          ${!check.ok ? `<div class="warn-text">${escapeHtml(check.reason)}</div>` : ""}
          <button class="btn ${isPendingThis ? "btn-confirm-pulse" : mode === "hellforge" ? "btn-danger" : "btn-primary"}"
            data-action="forge-execute" data-mode="${mode}" ${!check.ok || forge.isBusy() ? "disabled" : ""}>
            ${isPendingThis ? `再次點擊確認 ${escapeHtml(recipe.shortName)} (${(pending.remainingMs / 1000).toFixed(1)}s)` : `執行 ${escapeHtml(recipe.shortName)}`}
          </button>
        </div>
      `;
    };

    const resultTone =
      lastForgeResult?.outcomeId === "fracture_brick"
        ? "bad"
        : lastForgeResult?.outcomeId === "mythic_ascension" || lastForgeResult?.outcomeId === "craft_orange"
          ? "mythic"
          : "ok";
    const forgeResultIds = new Set(["clean_reroll", "hellforge", "fracture_brick", "mythic_ascension", "upgrade_base", "reroll_charm", "upgrade_sunder"]);
    const resultBanner =
      lastForgeResult && (forgeResultIds.has(lastForgeResult.outcomeId) || !["socket_base", "socket_punch", "clear_sockets", "craft_orange"].includes(lastForgeResult.outcomeId))
        ? `<div class="forge-result ${resultTone}"><strong>${escapeHtml(lastForgeResult.outcomeLabel)}</strong>：${escapeHtml(lastForgeResult.message)}</div>`
        : "";

    const runecraftLinkCard = `
      <div class="info-card" style="border-color:rgba(251,146,60,0.45)">
        <div class="card-head"><strong>符文秘鑄系統已整合</strong><span class="mini-tag">總符文 ${getTotalRuneCount(persistent)}</span></div>
        <p class="muted-sm">底材開孔／清孔、神語秘鑄、藍裝工藝秘鑄（T1–T4 縮放）與 32 符文升階轉換，皆已整合至「符文秘鑄」分頁。</p>
        <div class="item-actions">
          <button type="button" class="btn btn-secondary btn-sm" data-action="switch-runecraft-sub" data-sub="word" data-open-tab="runes">前往神語秘鑄</button>
          <button type="button" class="btn btn-secondary btn-sm" data-action="switch-runecraft-sub" data-sub="craft" data-open-tab="runes">前往工藝秘鑄</button>
        </div>
      </div>
    `;

    drawerBody.innerHTML = `
      <div class="currency-bar">${formatCurrenciesHtml(shared.currencies)}</div>
      <div class="section-title">選擇目標裝備（目前角色 · 重鑄方塊 5 配方）</div>
      ${pickerHtml}
      ${
        selected
          ? `<div class="${getItemCardClasses(selected, ["item-card", "inspect-card"])}" style="--rc:${getItemRarityColor(selected)}; --rbg:${data.treasure.rarities[selected.rarity].bg}">
              <div class="inspect-top">
                <div class="${getItemCardClasses(selected, ["inspect-icon-frame"])}" style="--rc:${getItemRarityColor(selected)}">${itemIconHtml(selected, "inspect-png")}${mythicCellBadgeHtml(selected)}</div>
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
      <div class="card-list">
        ${buildRecipeCard("clean")}
        ${buildRecipeCard("hellforge")}
        ${buildRecipeCard("upgrade_base")}
        ${buildRecipeCard("reroll_charm")}
        ${buildRecipeCard("upgrade_sunder")}
        ${runecraftLinkCard}
      </div>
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
    hudOverlay.classList.toggle("active", st === "PLAYING" || st === "PAUSED");
    levelUpOverlay.classList.toggle("active", st === "LEVEL_UP");
    stageClearOverlay.classList.toggle("active", st === "STAGE_CLEAR");
    gameOverOverlay.classList.toggle("active", st === "GAME_OVER");
    townOverlay.classList.toggle("active", st === "TOWN");
    updateFabVisual();

    if (st === "TITLE") renderTitleView();
    if (st === "TOWN") renderTownView();
    if (st === "PLAYING" || st === "PAUSED") renderHud();
    if (st === "LEVEL_UP") renderLevelUp();
    if (st === "STAGE_CLEAR") renderStageClear();
    if (st === "GAME_OVER") renderGameOver();
    renderPauseOverlay();
    renderLiveReportPanel();
    renderStatsModal();
    renderLadderModal();
    if (force || appState.drawerOpen) renderDrawer();
  }

  function tick(now) {
    const interval = appState.data.vessels.ui?.hudUpdateIntervalMs || 100;
    if (now - lastHudSyncAt >= interval) {
      lastHudSyncAt = now;
      const botOn = Boolean(getShared().bot?.enabled);
      if (appState.state === "PLAYING") {
        renderHud();
        if (appState.liveReportOpen) renderLiveReportPanel();
      }
      if (appState.state === "LEVEL_UP" && botOn) renderLevelUp();
      if (appState.state === "STAGE_CLEAR" && botOn) renderStageClear();
      if (appState.state === "GAME_OVER" && botOn) renderGameOver();

      if (appState.ladderModalOpen && now - lastLadderTickAt >= 1000) {
        lastLadderTickAt = now;
        const ls = handlers.getLadderState?.();
        const nextMs = Number(ls?.board?.data?.nextRefreshAtMs || ls?.lastMeta?.nextRefreshAtMs || 0);
        const cdEl = document.getElementById("ladder-countdown-text");
        if (cdEl && nextMs > 0) {
          const remSec = Math.max(0, Math.ceil((nextMs - Date.now()) / 1000));
          cdEl.textContent = formatMmSs(remSec);
          if (remSec === 0 && Date.now() - ladderAutoRefreshLock > 5000) {
            ladderAutoRefreshLock = Date.now();
            handlers.onLadderRefreshBoard?.(false);
          }
        }
      }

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
        appState.waypointOpen = false;
        handlers.onStartRun?.();
      } else if (action === "open-town" || action === "go-town") {
        appState.drawerOpen = false;
        appState.waypointOpen = false;
        handlers.onGoTown?.();
      } else if (action === "back-title") {
        appState.drawerOpen = false;
        appState.waypointOpen = false;
        handlers.onBackTitle?.();
      } else if (action === "open-waypoint") {
        appState.waypointOpen = true;
        renderTownView();
      } else if (action === "close-waypoint") {
        appState.waypointOpen = false;
        renderTownView();
      } else if (action === "close-waypoint-backdrop") {
        if (ev.target !== btn) return;
        appState.waypointOpen = false;
        renderTownView();
      } else if (action === "camp-identify-everything") {
        const res = handlers.onIdentifyEverything?.();
        if (res?.totalCount > 0) {
          const parts = [];
          if (res.gearCount > 0) parts.push(`${res.gearCount} 件裝備`);
          if (res.charmCount > 0) parts.push(`${res.charmCount} 枚咒符`);
          showToast(`神諭賢者一鍵鑑定完成：揭曉 ${parts.join("、")}！`, "mythic");
        } else {
          showToast("所有裝備與咒符皆已鑑定完畢。", "info");
        }
        if (appState.state === "TOWN") renderTownView();
        if (appState.drawerOpen) renderDrawer();
      } else if (action === "camp-sage-interact") {
        const char = getChar();
        const shared = getShared();
        const unidCount =
          (char?.bag || []).filter((i) => i && i.identified === false).length +
          (shared?.stash || []).filter((i) => i && i.identified === false).length +
          (shared?.charmBag || []).filter((c) => c && c.identified === false).length;
        if (unidCount > 0) {
          const res = handlers.onIdentifyEverything?.();
          if (res?.totalCount > 0) {
            const parts = [];
            if (res.gearCount > 0) parts.push(`${res.gearCount} 件裝備`);
            if (res.charmCount > 0) parts.push(`${res.charmCount} 枚咒符`);
            showToast(`神諭賢者一鍵鑑定完成：揭曉 ${parts.join("、")}！`, "mythic");
          }
          if (appState.state === "TOWN") renderTownView();
          if (appState.drawerOpen) renderDrawer();
        } else {
          appState.waypointOpen = false;
          appState.drawerTab = "codex";
          appState.codexSubTab = "quests";
          appState.drawerOpen = true;
          renderDrawer();
        }
      } else if (action === "set-sort-mode") {
        const mode = btn.dataset.sortMode;
        const labels = { rarity: "品質優先", slot: "部位優先", power: "戰力優先" };
        handlers.onSetInventorySortMode?.(mode);
        showToast(`背包與倉庫已切換為「${labels[mode] || mode}」自動排序。`, "info");
        renderGearTab();
      } else if (action === "set-filter-action") {
        const shared = getShared();
        shared.filter.filterAction = btn.dataset.filterAction === "skip" ? "skip" : "salvage";
        handlers.onSave?.();
        renderFilterTab();
      } else if (action === "reset-filter-defaults") {
        const shared = getShared();
        shared.filter = JSON.parse(JSON.stringify(appState.data.treasure.defaultFilter));
        handlers.onSave?.();
        showToast("過濾規則已恢復預設（高階裝備全保留）。", "info");
        renderFilterTab();
      } else if (action === "toggle-fullscreen") {
        toggleFullscreen();
        if (appState.state === "PAUSED") setTimeout(() => renderPauseOverlay(), 80);
      } else if (action === "enter-landscape-fs") {
        const req = appRoot.requestFullscreen || appRoot.webkitRequestFullscreen;
        if (typeof req === "function") {
          Promise.resolve(req.call(appRoot))
            .then(() => screen.orientation?.lock?.("landscape")?.catch(() => {}))
            .catch(() => showToast("請旋轉裝置至橫向以獲得最佳視野。", "info"));
        } else {
          showToast("請旋轉裝置至橫向以獲得最佳視野。", "info");
        }
        document.getElementById("portrait-hint")?.classList.add("dismissed");
      } else if (action === "dismiss-portrait-hint") {
        document.getElementById("portrait-hint")?.classList.add("dismissed");
      } else if (action === "toggle-mute") {
        handlers.onToggleMute?.();
        if (appState.state === "PAUSED") renderPauseOverlay();
      } else if (action === "set-vfx-quality") {
        handlers.onSetVfxQuality?.(btn.dataset.quality);
        if (appState.drawerOpen && appState.drawerTab === "filter") renderFilterTab();
        if (appState.state === "PAUSED") renderPauseOverlay();
      } else if (action === "set-damage-numbers") {
        handlers.onSetDamageNumbers?.(btn.dataset.mode);
        if (appState.drawerOpen && appState.drawerTab === "filter") renderFilterTab();
        if (appState.state === "PAUSED") renderPauseOverlay();
      } else if (action === "toggle-vfx-autoscale") {
        const curAuto = getShared().vfx?.autoScale !== false;
        handlers.onSetVfxAutoScale?.(!curAuto);
        if (appState.drawerOpen && appState.drawerTab === "filter") renderFilterTab();
        if (appState.state === "PAUSED") renderPauseOverlay();
      } else if (action === "request-retreat-town") {
        appState.pendingRetreatConfirm = true;
        renderPauseOverlay();
      } else if (action === "cancel-retreat-town") {
        appState.pendingRetreatConfirm = false;
        renderPauseOverlay();
      } else if (action === "confirm-retreat-town") {
        appState.pendingRetreatConfirm = false;
        appState.drawerOpen = false;
        appState.waypointOpen = false;
        handlers.onGoTown?.();
      } else if (action === "toggle-paperdoll") {
        appState.gearPaperDollCollapsed = !appState.gearPaperDollCollapsed;
        const wrap = document.getElementById("gear-paperdoll-wrap");
        const arrow = document.getElementById("pd-collapse-arrow");
        if (wrap) wrap.classList.toggle("is-collapsed", Boolean(appState.gearPaperDollCollapsed));
        if (arrow) arrow.textContent = appState.gearPaperDollCollapsed ? "▼ 展開" : "▲ 收合";
      } else if (action === "set-move-mode") {
        handlers.onSetMoveControlMode?.(btn.dataset.mode);
        if (appState.drawerOpen && appState.drawerTab === "filter") renderFilterTab();
        if (appState.state === "PAUSED") renderPauseOverlay();
      } else if (action === "toggle-pause") {
        handlers.onTogglePause?.();
      } else if (action === "resume-run") {
        handlers.onResumeRun?.();
      } else if (action === "toggle-live-report") {
        handlers.onToggleLiveReport?.();
      } else if (action === "open-stats-modal") {
        handlers.onOpenStatsModal?.();
      } else if (action === "close-stats-modal") {
        handlers.onCloseStatsModal?.();
      } else if (action === "open-ladder") {
        const tierArg = btn.dataset.tier ? Number(btn.dataset.tier) : undefined;
        handlers.onOpenLadder?.({ tier: tierArg });
      } else if (action === "close-ladder") {
        ladderEditNickOpen = false;
        handlers.onCloseLadder?.();
      } else if (action === "ladder-set-view") {
        handlers.onLadderSetView?.(btn.dataset.view);
      } else if (action === "ladder-set-tier") {
        handlers.onLadderSetTier?.(Number(btn.dataset.tier));
      } else if (action === "ladder-jump-tier") {
        const inp = document.getElementById("ladder-tier-input");
        handlers.onLadderSetTier?.(Number(inp?.value || appState.ladderTier || 1));
      } else if (action === "ladder-set-pantheon") {
        handlers.onLadderSetPantheon?.(btn.dataset.pantheon);
      } else if (action === "ladder-refresh") {
        handlers.onLadderRefreshBoard?.(true);
      } else if (action === "ladder-signin") {
        handlers.onLadderSignIn?.();
      } else if (action === "ladder-signout") {
        ladderEditNickOpen = false;
        handlers.onLadderSignOut?.();
      } else if (action === "ladder-toggle-nick") {
        ladderEditNickOpen = !ladderEditNickOpen;
        if (ladderEditNickOpen) {
          ladderNickDraft = handlers.getLadderState?.()?.displayName || "";
        }
        renderLadderModal();
      } else if (action === "ladder-save-nick") {
        const inp = document.getElementById("ladder-nick-input");
        const val = (inp ? inp.value : ladderNickDraft).trim();
        handlers.onLadderSaveDisplayName?.(val).then((res) => {
          if (res?.ok) ladderEditNickOpen = false;
          renderLadderModal();
        });
      } else if (action === "ladder-upload-guest") {
        handlers.onLadderUploadGuestRun?.();
      } else if (action === "ladder-flush-queue") {
        handlers.onLadderFlushQueue?.();
      } else if (action === "ladder-inspect-entry") {
        handlers.onLadderInspectEntry?.(btn.dataset.subId);
      } else if (action === "ladder-close-snapshot" || (action === "ladder-close-snapshot-bg" && ev.target === btn)) {
        appState.ladderSnapshotEntry = null;
        renderLadderModal();
      } else if (action === "ladder-open-report") {
        ladderReportReason = "suspicious_time";
        ladderReportDetail = "";
        handlers.onLadderOpenReport?.({
          submissionId: btn.dataset.subId,
          displayName: btn.dataset.dname,
          charName: btn.dataset.cname,
          fearTier: Number(btn.dataset.tier) || 1,
          clearTimeMs: Number(btn.dataset.ms) || 0,
        });
      } else if (action === "ladder-close-report" || (action === "ladder-close-report-bg" && ev.target === btn)) {
        appState.ladderReportTarget = null;
        renderLadderModal();
      } else if (action === "ladder-pick-reason") {
        ladderReportReason = btn.dataset.reason || "suspicious_time";
        renderLadderModal();
      } else if (action === "ladder-submit-report") {
        const ta = document.getElementById("ladder-report-detail");
        const detail = (ta ? ta.value : ladderReportDetail).trim();
        handlers.onLadderSubmitReport?.({
          submissionId: btn.dataset.subId,
          reasonCode: ladderReportReason,
          detail,
        });
      } else if (action === "ladder-admin-tab") {
        appState.ladderAdminTab = btn.dataset.tab === "reports" ? "reports" : "pending";
        renderLadderModal();
      } else if (action === "ladder-admin-review") {
        handlers.onLadderAdminReview?.({
          action: btn.dataset.reviewAction,
          submissionId: btn.dataset.subId,
          reportId: btn.dataset.reportId,
        });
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
      } else if (action === "select-difficulty") {
        const res = handlers.onSelectDifficulty?.(btn.dataset.diffId);
        if (res?.ok === false) showToast(res.message || "尚未解鎖此難度。", "warn");
        renderTownView();
      } else if (action === "open-fear-panel") {
        handlers.onSetTownMode?.("fear");
        renderTownView();
      } else if (action === "fear-tier-step") {
        const char = getChar();
        if (char?.fearRealm) {
          const next = (char.fearRealm.selectedTier || 1) + Number(btn.dataset.delta || 0);
          handlers.onSetFearTier?.(next);
          renderTownView();
        }
      } else if (action === "fear-tier-set") {
        handlers.onSetFearTier?.(Number(btn.dataset.tier || 1));
        renderTownView();
      } else if (action === "start-fear-run") {
        const char = getChar();
        if (!char?.fearRealm?.unlocked) {
          showToast("尚未解鎖恐懼領域，請先通關「神譴」難度第 8 章。", "warn");
          return;
        }
        appState.drawerOpen = false;
        appState.waypointOpen = false;
        handlers.onStartFearRun?.(char.fearRealm.selectedTier || 1);
      } else if (action === "switch-merc-model") {
        const res = handlers.onSwitchMercModel?.(btn.dataset.modelId);
        if (res?.ok) {
          showToast(res.message, "info");
          if (appState.state === "TOWN") renderTownView();
          else if (appState.state === "PLAYING") renderHud();
        } else {
          showToast(res?.message || "切換機械傭兵失敗。", "warn");
        }
        renderMercTab();
      } else if (action === "repair-merc") {
        const res = handlers.onRepairMerc?.();
        if (res?.ok) {
          showToast(res.message, "mythic");
          if (appState.state === "TOWN") renderTownView();
          else if (appState.state === "PLAYING") renderHud();
        } else {
          showToast(res?.message || "修復失敗。", "warn");
        }
        renderMercTab();
      } else if (action === "equip-merc") {
        const res = handlers.onEquipMerc?.(btn.dataset.itemId);
        if (res?.ok) {
          showToast(res.message, "info");
          if (appState.state === "TOWN") renderTownView();
          else if (appState.state === "PLAYING") renderHud();
        } else {
          showToast(res?.message || "傭兵裝備失敗。", "warn");
        }
        renderMercTab();
      } else if (action === "unequip-merc") {
        const res = handlers.onUnequipMerc?.(btn.dataset.slot);
        if (res?.ok) {
          showToast(res.message, "info");
          if (appState.state === "TOWN") renderTownView();
          else if (appState.state === "PLAYING") renderHud();
        } else {
          showToast(res?.message || "卸下失敗。", "warn");
        }
        renderMercTab();
      } else if (action === "drink-potion") {
        handlers.onDrinkPotion?.();
      } else if (action === "pick-levelup") {
        handlers.onSelectLevelUp?.(Number(btn.dataset.index));
      } else if (action === "next-stage") {
        handlers.onNextStage?.();
      } else if (action === "restart-stage") {
        handlers.onRestartStage?.();
      } else if (action === "open-drawer") {
        appState.waypointOpen = false;
        appState.drawerTab = btn.dataset.tab || appState.drawerTab;
        if (appState.drawerTab === "skills") appState.drawerTab = "tree";
        appState.drawerOpen = true;
        if (appState.state === "PLAYING") {
          handlers.onEnsurePausedForDrawer?.();
        }
        renderPauseOverlay();
        renderDrawer();
      } else if (action === "open-quests") {
        if (appState.state === "STAGE_CLEAR" || appState.state === "GAME_OVER" || appState.state === "PLAYING") {
          handlers.onGoTown?.();
        }
        appState.waypointOpen = false;
        appState.drawerTab = "codex";
        appState.codexSubTab = "quests";
        appState.drawerOpen = true;
        renderDrawer();
      } else if (action === "close-drawer") {
        appState.drawerOpen = false;
        forge.cancelPending();
        if (!handlers.onCloseDrawerResumeIfAuto?.()) {
          renderPauseOverlay();
          renderDrawer();
        }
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
      } else if (action === "stat-draft-add") {
        const char = getChar();
        if (!char) return;
        const k = btn.dataset.stat;
        const amt = Math.max(1, Math.round(Number(btn.dataset.amount) || 1));
        if (!ATTRIBUTE_KEYS.includes(k)) return;
        if (!appState.statDraft) appState.statDraft = { str: 0, dex: 0, vit: 0, fth: 0 };
        const used = ATTRIBUTE_KEYS.reduce((s, key) => s + Math.max(0, Number(appState.statDraft[key]) || 0), 0);
        const rem = Math.max(0, Math.round(Number(char.unspentStatPoints) || 0) - used);
        const take = Math.min(amt, rem);
        if (take > 0) {
          appState.statDraft[k] = (appState.statDraft[k] || 0) + take;
          appState.pendingStatRespecConfirm = false;
          renderTreeTab();
        }
      } else if (action === "stat-draft-sub") {
        const k = btn.dataset.stat;
        if (!ATTRIBUTE_KEYS.includes(k) || !appState.statDraft) return;
        appState.statDraft[k] = Math.max(0, (appState.statDraft[k] || 0) - 1);
        renderTreeTab();
      } else if (action === "stat-draft-reset") {
        appState.statDraft = { str: 0, dex: 0, vit: 0, fth: 0 };
        appState.pendingStatRespecConfirm = false;
        renderTreeTab();
      } else if (action === "stat-draft-commit") {
        const res = allocateCharacterStats(appState.persistent, appState.statDraft);
        if (res?.ok) {
          appState.statDraft = { str: 0, dex: 0, vit: 0, fth: 0 };
          appState.pendingStatRespecConfirm = false;
          handlers.onStatsChanged?.();
          showToast(res.message, "info");
          if (appState.state === "TOWN") renderTownView();
          renderTreeTab();
        } else {
          showToast(res?.message || "配點失敗。", "warn");
        }
      } else if (action === "stat-recommend") {
        const rec = recommendCharacterStats(appState.persistent, appState.data);
        const total = ATTRIBUTE_KEYS.reduce((s, k) => s + (rec[k] || 0), 0);
        if (total <= 0) {
          showToast("目前沒有可分配的素質點數。", "info");
          return;
        }
        appState.statDraft = rec;
        appState.pendingStatRespecConfirm = false;
        showToast(`已填入推薦配點（共 ${total} 點），請確認後按下「確認配點」。`, "info");
        renderTreeTab();
      } else if (action === "stat-respec") {
        if (!appState.pendingStatRespecConfirm) {
          appState.pendingStatRespecConfirm = true;
          showToast("再次點擊「確認洗素質」以花費金幣重置四維素質點。", "warn");
          renderTreeTab();
          return;
        }
        appState.pendingStatRespecConfirm = false;
        const res = respecCharacterStats(appState.persistent);
        if (res?.ok) {
          appState.statDraft = { str: 0, dex: 0, vit: 0, fth: 0 };
          handlers.onStatsChanged?.();
          showToast(res.message, "warn");
          if (appState.state === "TOWN") renderTownView();
          renderTreeTab();
        } else {
          showToast(res?.message || "洗素質失敗。", "warn");
        }
      } else if (action === "select-tree-branch") {
        appState.selectedTreeBranchIdx = Math.max(0, Math.min(2, Number(btn.dataset.branchIdx) || 0));
        renderTreeTab();
      } else if (action === "toggle-active-skill") {
        const res = handlers.onToggleActiveSkill?.(btn.dataset.skillId);
        if (res?.ok) {
          showToast(res.message, "info");
          if (appState.state === "TOWN") renderTownView();
          renderTreeTab();
        } else {
          showToast(res?.message || "無法調整出戰主動技。", "warn");
        }
      } else if (action === "switch-inv-mode") {
        appState.inventoryMode = btn.dataset.mode === "stash" ? "stash" : "bag";
        renderGearTab();
      } else if (action === "switch-stash-page") {
        appState.stashPage = Math.max(0, Math.round(Number(btn.dataset.page) || 0));
        renderGearTab();
      } else if (action === "inspect-item") {
        appState.selectedGearItemId = btn.dataset.itemId;
        appState.pendingSellConfirmId = null;
        if (!updateGearInspectOnly()) renderGearTab();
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
        const curStats = computeHeroStats(appState.persistent, appState.run, appState.data);
        const reqCheck = checkItemRequirements(char, candidate, curStats);
        if (!reqCheck.ok) {
          const missTxt = reqCheck.missing.map((m) => `${m.label} ${m.need}（目前 ${m.have}）`).join("、");
          showToast(`無法穿戴「${candidate.name}」：需要 ${missTxt}`, "warn");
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
        sortInventoryItems(char.bag, getShared().inventorySortMode || "rarity", appState.data);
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
          sortInventoryItems(char.bag, getShared().inventorySortMode || "rarity", appState.data);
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
          sortInventoryItems(list, getShared().inventorySortMode || "rarity", appState.data);
          appState.pendingSellConfirmId = null;
          handlers.onSave?.();
          showToast(`已拆解「${getItemDisplayName(item)}」。`, "info");
          if (appState.state === "TOWN") renderTownView();
          renderGearTab();
        }
      } else if (action === "sell-item") {
        const itemId = btn.dataset.itemId;
        const loc = btn.dataset.location || "bag";
        const needConfirm = btn.dataset.confirmReq === "1";
        if (needConfirm && appState.pendingSellConfirmId !== itemId) {
          appState.pendingSellConfirmId = itemId;
          showToast("高階裝備！再按一次「確認出售」即可賣出換金幣。", "warn");
          renderGearTab();
          return;
        }
        const res = handlers.onSellItem?.(itemId, loc);
        appState.pendingSellConfirmId = null;
        if (res?.ok) {
          audio?.playShrine?.();
          showToast(`💰 已出售「${getItemDisplayName(res.item)}」，獲得 +◎${res.gold} 金幣！`, "info");
          if (appState.state === "TOWN") renderTownView();
          renderGearTab();
        }
      } else if (action === "batch-sell-bag") {
        const res = handlers.onBatchSellBag?.();
        appState.pendingSellConfirmId = null;
        if (res && res.soldCount > 0) {
          showToast(`💰 已出售 ${res.soldCount} 件白/藍/黃裝，獲得 +◎${res.totalGold} 金幣（已保護高階／多孔／未鑑定裝）。`, "info");
          if (appState.state === "TOWN") renderTownView();
        } else {
          showToast("背包中無可一鍵出售的已鑑定白/藍/黃裝。", "info");
        }
        renderGearTab();
      } else if (action === "set-compare-ring") {
        appState.compareRingSlot = btn.dataset.slot === "ring2" ? "ring2" : "ring1";
        if (!updateGearInspectOnly()) renderGearTab();
      } else if (action === "set-inv-quality") {
        appState.invQualityFilter = btn.dataset.quality || "all";
        renderGearTab();
      } else if (action === "clear-inv-filters") {
        appState.invSearch = "";
        appState.invSlotFilter = "all";
        appState.invQualityFilter = "all";
        renderGearTab();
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
      } else if (action === "forge-select-charm") {
        appState.selectedForgeCharmId = btn.dataset.charmId;
        forge.cancelPending();
        lastForgeResult = null;
        renderForgeTab();
      } else if (action === "forge-select-sunder") {
        appState.selectedSunderCharmId = btn.dataset.charmId;
        forge.cancelPending();
        lastForgeResult = null;
        renderForgeTab();
      } else if (action === "switch-runecraft-sub") {
        appState.runecraftSubTab = btn.dataset.sub === "craft" ? "craft" : "word";
        forge.cancelPending();
        lastForgeResult = null;
        if (btn.dataset.openTab === "runes") {
          appState.drawerTab = "runes";
          renderDrawer();
        } else {
          renderRunesTab();
        }
      } else if (action === "runecraft-select-prep") {
        appState.selectedRunecraftPrepItemId = btn.dataset.itemId;
        forge.cancelPending();
        lastForgeResult = null;
        renderRunesTab();
      } else if (action === "runecraft-select-craft") {
        appState.selectedCraftItemId = btn.dataset.itemId;
        forge.cancelPending();
        lastForgeResult = null;
        renderRunesTab();
      } else if (action === "pick-craft-style") {
        appState.selectedCraftStyle = btn.dataset.styleId || "blood";
        forge.cancelPending();
        if (appState.drawerTab === "runes") renderRunesTab();
        else renderForgeTab();
      } else if (action === "forge-execute") {
        const mode = btn.dataset.mode;
        const targetId =
          mode === "reroll_charm"
            ? appState.selectedForgeCharmId
            : mode === "upgrade_sunder"
            ? appState.selectedSunderCharmId
            : btn.dataset.itemId || appState.selectedForgeItemId;
        const hooks =
          mode === "craft_orange"
            ? {
                extra: {
                  craftStyle: appState.selectedCraftStyle || "blood",
                  runeId: appState.selectedCraftRuneId || "",
                },
              }
            : mode === "upgrade_sunder"
            ? {
                extra: {
                  runeId: appState.selectedSunderRuneId || "",
                },
              }
            : {};
        try {
          const res = forge.requestOrConfirm(appState.persistent, targetId, mode, appState.data, performance.now(), hooks);
          if (res.status === "CONFIRM_REQUIRED") {
            showToast(res.message, "warn");
          } else if (res.status === "SUCCESS") {
            lastForgeResult = res;
            audio?.playForge(res.outcomeId);
            if (res.outcomeId === "mythic_ascension") {
              if (res.afterItem?.mythicId) {
                recordCodexDiscovery(appState.persistent, "mythics", res.afterItem.mythicId);
              }
              showMythicBanner(res.afterItem, res.afterItem?.mythicTier === "tc87" ? "tc87" : "mythic");
            } else if (res.outcomeId === "craft_orange" && (res.afterItem?.craftRuneTier || 1) >= 4) {
              showMythicBanner(res.afterItem, "craft");
            } else if (res.outcomeId === "upgrade_sunder" && res.afterItem?.sunderTier >= 3) {
              showMythicBanner(res.afterItem, "sunder");
            }
            showToast(
              res.message,
              res.outcomeId === "mythic_ascension" || res.outcomeId === "upgrade_sunder" || res.outcomeId === "craft_orange"
                ? "mythic"
                : "info"
            );
            handlers.onStatsChanged?.();
            if (appState.state === "TOWN") renderTownView();
          } else {
            showToast(res.message, "warn");
          }
        } catch (err) {
          showToast(`重鑄發生錯誤：${err.message}`, "warn");
        }
        if (appState.drawerTab === "runes") renderRunesTab();
        else renderForgeTab();
      } else if (action === "select-charm") {
        appState.selectedCharmId = btn.dataset.charmId;
        renderCharmsTab();
      } else if (action === "place-charm-at") {
        const gx = Number(btn.dataset.gx);
        const gy = Number(btn.dataset.gy);
        const res = handlers.onPlaceCharm?.(appState.selectedCharmId, gx, gy);
        if (res?.ok) {
          showToast(res.message, "info");
          if (appState.state === "TOWN") renderTownView();
        } else {
          showToast(res?.message || "無法放置咒符。", "warn");
        }
        renderCharmsTab();
      } else if (action === "remove-charm") {
        const res = handlers.onRemoveCharm?.(btn.dataset.charmId);
        if (res?.ok) {
          showToast(res.message, "info");
          if (appState.state === "TOWN") renderTownView();
        } else {
          showToast(res?.message || "移出咒符失敗。", "warn");
        }
        renderCharmsTab();
      } else if (action === "identify-charm") {
        const cid = btn.dataset.charmId;
        const bagCharm = (getShared().charmBag || []).find((c) => c && c.id === cid);
        if (bagCharm && handlers.onIdentifyCharm?.(bagCharm)) {
          showToast(`神諭鑑定完成：「${bagCharm.name}」！`, bagCharm.rarity === "rare" ? "mythic" : "info");
          if (appState.state === "TOWN") renderTownView();
          renderCharmsTab();
        }
      } else if (action === "identify-all-charms") {
        const res = handlers.onIdentifyAllCharms?.();
        if (res?.count > 0) {
          showToast(`已鑑定 ${res.count} 枚咒符！`, "mythic");
          if (appState.state === "TOWN") renderTownView();
        } else {
          showToast("目前沒有未鑑定咒符。", "info");
        }
        renderCharmsTab();
      } else if (action === "salvage-charm") {
        const res = handlers.onSalvageCharm?.(btn.dataset.charmId);
        if (res?.ok) {
          showToast(res.message, "info");
          if (appState.selectedCharmId === btn.dataset.charmId) appState.selectedCharmId = null;
          if (appState.state === "TOWN") renderTownView();
        } else {
          showToast(res?.message || "拆解咒符失敗。", "warn");
        }
        renderCharmsTab();
      } else if (action === "charm-to-forge") {
        if (btn.dataset.isSunder === "1") {
          appState.selectedSunderCharmId = btn.dataset.charmId;
        } else {
          appState.selectedForgeCharmId = btn.dataset.charmId;
        }
        appState.drawerTab = "forge";
        forge.cancelPending();
        lastForgeResult = null;
        renderDrawer();
      } else if (action === "select-rune") {
        appState.selectedRuneId = btn.dataset.runeId;
        renderRunesTab();
      } else if (action === "upgrade-rune") {
        const res = handlers.onUpgradeRune?.(btn.dataset.runeId || appState.selectedRuneId);
        if (res?.ok) {
          showToast(res.message, "mythic");
          if (res.resultRune?.id) appState.selectedRuneId = res.resultRune.id;
          if (appState.state === "TOWN") renderTownView();
        } else {
          showToast(res?.message || "符文升階失敗。", "warn");
        }
        renderRunesTab();
      } else if (action === "convert-rune") {
        const res = handlers.onConvertRune?.(btn.dataset.runeId || appState.selectedRuneId);
        if (res?.ok) {
          showToast(res.message, "mythic");
          if (res.resultRune?.id) appState.selectedRuneId = res.resultRune.id;
          if (appState.state === "TOWN") renderTownView();
        } else {
          showToast(res?.message || "跨系轉換失敗。", "warn");
        }
        renderRunesTab();
      } else if (action === "select-socket-item") {
        appState.selectedSocketItemId = btn.dataset.itemId;
        renderRunesTab();
      } else if (action === "socket-rune") {
        const found = findAnyItem(appState.selectedSocketItemId);
        if (!found?.item || found.location === "stash") {
          showToast("請先選擇角色身上或背包中的有孔裝備。", "warn");
          return;
        }
        const res = handlers.onSocketRune?.(found.item, appState.selectedRuneId);
        if (res?.ok) {
          showToast(res.message, res.runewordFormed ? "mythic" : "info");
          if (appState.state === "TOWN") renderTownView();
        } else {
          showToast(res?.message || "鑲嵌失敗。", "warn");
        }
        renderRunesTab();
      } else if (action === "switch-codex-sub") {
        appState.codexSubTab = btn.dataset.sub || "runewords";
        renderCodexTab();
      } else if (action === "filter-codex-pantheon") {
        appState.codexPantheonFilter = btn.dataset.pantheon || "all";
        renderCodexTab();
      } else if (action === "filter-codex-rw") {
        appState.codexRwFilter = btn.dataset.rwFilter || "all";
        renderCodexTab();
      } else if (action === "filter-codex-mythic-tier") {
        appState.codexMythicTierFilter = btn.dataset.tier || "all";
        renderCodexTab();
      } else if (action === "filter-quest-diff") {
        appState.questDiffFilter = btn.dataset.diff || "all";
        renderCodexTab();
      } else if (action === "filter-codex-boss") {
        appState.codexBossFilter = btn.dataset.filter || "main";
        renderCodexTab();
      } else if (action === "preview-boss-attack") {
        const card = btn.closest(".boss-epic-card");
        const spriteEl = card?.querySelector(".boss-anim-sprite");
        if (spriteEl) {
          const bossId = spriteEl.dataset.bossId || "";
          const idleUrl = spriteEl.dataset.idle || "";
          const atkUrl = spriteEl.dataset.attack || idleUrl;
          const idleDur = spriteEl.dataset.idleDur || "0.727s";
          const atkDur = spriteEl.dataset.atkDur || "0.533s";
          const atkMs = Math.max(200, Number(spriteEl.dataset.atkMs) || 533);
          const atkBtn = card.querySelector(".boss-atk-btn");

          const prevTimer = bossPreviewTimers.get(bossId);
          if (prevTimer) clearTimeout(prevTimer);

          spriteEl.style.backgroundImage = `url('${atkUrl}')`;
          spriteEl.style.animation = "none";
          void spriteEl.offsetWidth;
          spriteEl.style.animation = "";
          spriteEl.style.animationDuration = atkDur;
          spriteEl.classList.add("is-attacking");
          if (atkBtn) {
            atkBtn.classList.add("is-playing");
            atkBtn.textContent = "播放中…";
          }

          const timerId = setTimeout(() => {
            bossPreviewTimers.delete(bossId);
            if (!spriteEl.isConnected) return;
            spriteEl.style.backgroundImage = `url('${idleUrl}')`;
            spriteEl.classList.remove("is-attacking");
            spriteEl.style.animation = "none";
            void spriteEl.offsetWidth;
            spriteEl.style.animation = "";
            spriteEl.style.animationDuration = idleDur;
            if (atkBtn && atkBtn.isConnected) {
              atkBtn.classList.remove("is-playing");
              atkBtn.textContent = "⚔ 試播攻擊";
            }
          }, atkMs + 40);
          bossPreviewTimers.set(bossId, timerId);
        }
      } else if (action === "claim-quest") {
        const res = handlers.onClaimQuest?.(btn.dataset.questId);
        if (res?.ok) {
          showToast(res.message, "mythic");
          if (appState.state === "TOWN") renderTownView();
        } else {
          showToast(res?.message || "領取獎勵失敗。", "warn");
        }
        renderCodexTab();
      } else if (action === "claim-all-quests") {
        const res = handlers.onClaimAllQuests?.();
        if (res?.ok) {
          showToast(res.message, "mythic");
          if (appState.state === "TOWN") renderTownView();
        } else {
          showToast(res?.message || "目前沒有可領取的任務獎勵。", "info");
        }
        renderCodexTab();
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
        const key = target.dataset.filterKey;
        if (key === "protectHighTier") return;
        shared.filter[key] = target.checked;
        if (key === "autoSalvageRunecraft") {
          shared.filter.autoSalvageCrafted = target.checked;
          shared.filter.autoSalvageRuneword = target.checked;
        }
        shared.filter.protectHighTier = !(
          shared.filter.autoSalvageSet ||
          shared.filter.autoSalvageMythicLow ||
          shared.filter.autoSalvageMythicHigh ||
          shared.filter.autoSalvageRunecraft ||
          shared.filter.autoSalvageCrafted ||
          shared.filter.autoSalvageRuneword
        );
        handlers.onSave?.();
        renderFilterTab();
      } else if (target.dataset.botKey) {
        shared.bot[target.dataset.botKey] = target.checked;
        handlers.onSave?.();
      } else if (target.dataset.botSelect) {
        shared.bot[target.dataset.botSelect] = target.value;
        handlers.onSave?.();
      } else if (target.dataset.craftRuneSelect !== undefined) {
        appState.selectedCraftRuneId = target.value;
        forge.cancelPending();
        if (appState.drawerTab === "runes") renderRunesTab();
        else renderForgeTab();
      } else if (target.dataset.sunderRuneSelect !== undefined) {
        appState.selectedSunderRuneId = target.value;
        forge.cancelPending();
        renderForgeTab();
      } else if (target.dataset.invSlotSelect !== undefined) {
        appState.invSlotFilter = target.value || "all";
        renderGearTab();
      } else if (target.dataset.fearTierInput !== undefined) {
        handlers.onSetFearTier?.(Number(target.value));
        renderTownView();
      } else if (target.dataset.fearAutopush !== undefined) {
        handlers.onToggleFearAutoPush?.(target.checked);
        renderTownView();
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
      } else if (target.id === "ladder-nick-input") {
        ladderNickDraft = target.value;
      } else if (target.id === "ladder-report-detail") {
        ladderReportDetail = target.value;
      } else if (target.id === "inv-search-input") {
        appState.invSearch = target.value;
        updateInvGridOnly();
      } else if (target.dataset.botRange === "potionHpThreshold") {
        getShared().bot.potionHpThreshold = Number(target.value) / 100;
        handlers.onSave?.();
        renderFilterTab();
      } else if (target.dataset.audioRange === "volume") {
        handlers.onSetVolume?.(Number(target.value) / 100);
        const labelStrong = target.parentElement?.querySelector("strong");
        if (labelStrong) labelStrong.textContent = `${target.value}%`;
        if (appState.state === "PAUSED") {
          const pauseLabel = pauseOverlay?.querySelector("[data-audio-range='volume']")?.parentElement?.querySelector("strong");
          if (pauseLabel) pauseLabel.textContent = `${target.value}%`;
        }
      }
    });

    document.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape" && appState.waypointOpen) {
        appState.waypointOpen = false;
        renderTownView();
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
