/**
 * 主程式進入點（v2.0 Phase 1）：
 * 串接多角色分身、共享倉庫、城鎮三分支神格樹、10 格紙娃娃、未鑑定/神諭鑑定、硬派顏色過濾器與原生存檔遷移。
 * 使用原生 requestAnimationFrame 迴圈，不覆寫 RAF 或 performance 時間戳。
 */

import { createAssetManager } from "./assets.js";
import { createAudioEngine } from "./audio.js";
import { createBotController } from "./bot.js";
import { identifyAllCharms, identifyCharm, placeCharmInBox, removeCharmFromBox, salvageCharmFromBag } from "./charms.js";
import { recordCodexDiscovery } from "./codex.js";
import { CombatEngine, tryDrinkPotion } from "./combat.js";
import { loadGameData } from "./dataLoader.js";
import { applyLootToInventory, batchSellNormalMagicRareFromBag, grantCurrency, identifyAllInList, sellItemIntoPersistent } from "./filter.js";
import { createForgeController } from "./forge.js";
import { createLadderClient } from "./ladderClient.js";
import { buildLadderSubmissionPayload, validateLadderSubmission } from "./ladderValidator.js";
import { computeItemPower, identifyItem, rollTreasureClass } from "./loot.js";
import { equipItemToMerc, repairMercenary, switchMercModel, unequipItemFromMerc } from "./mercenary.js";
import { finalizeRunSummary, recordDropTrigger } from "./onlinePrep.js";
import { grantHeroShield } from "./pantheonCore.js";
import { claimQuestReward, getClaimableQuests } from "./quests.js";
import { convertRuneCrossPantheon, getTotalRuneCount, grantRune, socketRuneIntoItem, upgradeRune } from "./runes.js";
import {
  GAME_STATES,
  addCharacter,
  applyLevelUpChoice,
  applyRunClearXpBonus,
  computeHeroStats,
  createAppState,
  createInitialPersistentState,
  createRunState,
  deleteCharacter,
  getActiveCharacter,
  getCharDifficultyProgress,
  getCharXpToNext,
  getEquippedActiveSkillIds,
  getFearMaxUnlockedTier,
  getInvestedActiveSkillIds,
  getMaxActiveSkillSlots,
  getNextStageId,
  investDivinityNode,
  moveItemBagToStash,
  moveItemStashToBag,
  recordFearDeathPenalty,
  recordStageClearProgress,
  respecDivinityTree,
  sortAllInventories,
  switchCharacter,
  syncLegacyStageArrays,
  toggleActiveSkillLoadout,
  transitionState,
} from "./state.js";
import { clearSave, importSaveJson, loadGame, saveGame } from "./storage.js";
import { createUIController } from "./ui.js?v=20261231f";

function showBootError(message) {
  const el = document.getElementById("boot-error");
  if (!el) return;
  el.hidden = false;
  el.classList.add("active");
  el.innerHTML = `
    <div class="modal-card bevel-panel danger-border">
      <h2>資料載入失敗</h2>
      <p>${message}</p>
      <p class="muted-sm">本遊戲為資料驅動架構（需 fetch ./data/*.json），請以 HTTP 靜態伺服器開啟（例如：<code>python3 -m http.server 8080</code>）。</p>
    </div>
  `;
}

async function bootstrap() {
  let data;
  try {
    data = await loadGameData();
  } catch (err) {
    showBootError(err.message);
    return;
  }

  const assets = createAssetManager();
  const persistent = loadGame(data);
  const migratedNotice = Boolean(persistent.migratedFromV1);
  if (migratedNotice) {
    delete persistent.migratedFromV1;
    saveGame(persistent);
  }
  const migratedTreeNotice = Boolean(persistent.migratedTreeV2);
  if (migratedTreeNotice) {
    delete persistent.migratedTreeV2;
    saveGame(persistent);
  }
  const tamperNotice = Boolean(persistent.tamperDetected);
  if (tamperNotice) {
    delete persistent.tamperDetected;
  }

  const audio = createAudioEngine(persistent.shared.audio || data.vessels.audioDefaults);
  const appState = createAppState(persistent, data);
  const devBotAllowed = Boolean(appState.devBotAllowed);
  if (!devBotAllowed && appState.persistent.shared?.bot) {
    appState.persistent.shared.bot.enabled = false;
  }

  const preloadPromise = assets.preloadAll(data);

  const canvas = document.getElementById("game-canvas");
  const forge = createForgeController();
  const bot = createBotController();
  const combat = new CombatEngine(canvas, data, assets, audio);
  combat.setMoveControlMode(appState.persistent.shared.moveControlMode || "mouse_follow");

  let ui;

  const unlockOnce = () => audio.unlock();
  window.addEventListener("pointerdown", unlockOnce, { passive: true });
  window.addEventListener("keydown", unlockOnce, { passive: true });

  let saveDirty = false;
  let suppressPersistDepth = 0;

  function persist(forceNow = false) {
    if (!forceNow && (suppressPersistDepth > 0 || appState.state === GAME_STATES.PLAYING)) {
      saveDirty = true;
      return;
    }
    saveGame(appState.persistent);
    saveDirty = false;
  }

  function flushPersist() {
    if (saveDirty) persist(true);
  }

  window.addEventListener("pagehide", flushPersist);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushPersist();
  });

  function recordLootEvent(label, rarity = null) {
    if (!appState.run) return;
    const cap = data.vessels.ui?.maxLootLogEntries || 30;
    appState.run.recentLoot.unshift({ label, rarity, ts: appState.run.elapsed });
    if (appState.run.recentLoot.length > cap) appState.run.recentLoot.pop();
  }

  function recordNotableDrop(entry) {
    if (!appState.run) return;
    if (!Array.isArray(appState.run.notableDrops)) appState.run.notableDrops = [];
    appState.run.notableDrops.unshift(entry);
    if (appState.run.notableDrops.length > 40) appState.run.notableDrops.length = 40;
  }

  function handleLootPickup(drop) {
    const run = appState.run;
    if (!run) return;
    recordDropTrigger(run, drop);
    if (drop.type === "gold") {
      const bonusMult = (1 + (run.heroStats?.goldGainPct || 0)) * (run.goldMult || 1);
      const amt = Math.max(1, Math.round(drop.amount * bonusMult));
      grantCurrency(appState.persistent, "gold", amt);
      run.goldEarned += amt;
      run.currenciesEarned.gold = (run.currenciesEarned.gold || 0) + amt;
      const gShieldPct = run.heroStats?.specialEffects?.goldPickupShieldPct || 0;
      if (gShieldPct > 0) {
        grantHeroShield(run, Math.max(6, run.heroStats.maxHp * 0.04), null, gShieldPct);
      }
    } else if (drop.type === "currency") {
      grantCurrency(appState.persistent, drop.currencyId, drop.amount);
      run.currenciesEarned[drop.currencyId] = (run.currenciesEarned[drop.currencyId] || 0) + drop.amount;
      const cName = data.maps.currencies.get(drop.currencyId)?.name || drop.currencyId;
      recordLootEvent(`+${drop.amount} ${cName}`);
    } else if (drop.type === "potion") {
      run.potion.charges = Math.min(run.potion.maxCharges, run.potion.charges + (drop.charges || 1));
      audio.playPotion();
      recordLootEvent("藥水補充 +1");
    } else if (drop.type === "rune" && drop.runeId) {
      const runeDef = data.maps.runes?.get(drop.runeId);
      if (runeDef) {
        grantRune(appState.persistent, drop.runeId, drop.amount || 1);
        appState.persistent.shared.stats.runesFound = (appState.persistent.shared.stats.runesFound || 0) + (drop.amount || 1);
        recordCodexDiscovery(appState.persistent, "runes", drop.runeId);
        run.runesFound = (run.runesFound || 0) + (drop.amount || 1);
        audio.playRuneDrop(runeDef.tier);
        if (runeDef.tier >= 3) {
          ui.showMythicBanner({ name: `${runeDef.glyph} ${runeDef.name}`, icon: runeDef.glyph, rarity: "runeword", identified: true }, "rune");
        }
        recordLootEvent(`符文：${runeDef.glyph} ${runeDef.name}`, "runeword");
        recordNotableDrop({ kind: "rune", rarity: "runecraft", name: `${runeDef.glyph} ${runeDef.name}`, tier: runeDef.tier, ts: run.elapsed });
        persist();
      }
    } else if (drop.type === "charm" && drop.charm) {
      const shared = appState.persistent.shared;
      const cap = data.charms?.charmBagCapacity ?? 40;
      if (!drop.charm.isSunder && shared.charmBag.length >= cap) {
        const formula = data.forgeRules?.salvageYields?.charm || {};
        for (const [cid, spec] of Object.entries(formula)) {
          const amt = Math.max(0, Math.round((spec.base || 0) + (spec.perIlvl || 0) * Math.max(0, (drop.charm.ilvl || 1) - 1)));
          if (amt > 0) grantCurrency(appState.persistent, cid, amt);
        }
        shared.stats.itemsSalvaged = (shared.stats.itemsSalvaged || 0) + 1;
        recordLootEvent("咒符袋已滿，自動拆解咒符");
      } else {
        shared.charmBag.unshift(drop.charm);
        shared.stats.charmsFound = (shared.stats.charmsFound || 0) + 1;
        run.charmsFound = (run.charmsFound || 0) + 1;
        if (drop.charm.identified === false) run.unidentifiedFound = (run.unidentifiedFound || 0) + 1;
        if (drop.charm.isSunder) {
          audio.playLootDrop("mythic");
          ui.showMythicBanner(drop.charm, "sunder");
          recordLootEvent(`破免板：${drop.charm.identified === false ? `未鑑定 ${drop.charm.w}×${drop.charm.h} 破免` : drop.charm.name}`, "sunder");
          recordNotableDrop({ kind: "sunder", rarity: "mythic", name: drop.charm.identified === false ? "未鑑定破免咒符" : drop.charm.name, ts: run.elapsed });
        } else {
          audio.playLootDrop("magic");
          recordLootEvent(`咒符：${drop.charm.identified === false ? `未鑑定 ${drop.charm.w}×${drop.charm.h}` : drop.charm.name}`, drop.charm.rarity);
          recordNotableDrop({ kind: "charm", rarity: drop.charm.rarity || "magic", name: drop.charm.identified === false ? "未鑑定咒符" : drop.charm.name, ts: run.elapsed });
        }
      }
      persist();
    } else if (drop.type === "equipment" && drop.item) {
      const outcome = applyLootToInventory(appState.persistent, drop.item, data);
      if (outcome.action === "skipped") return;
      audio.playLootDrop(drop.item.rarity);
      if (outcome.action === "kept") {
        run.itemsKept += 1;
        if (drop.item.identified === false) run.unidentifiedFound += 1;
        if (drop.item.rarity === "mythic") {
          run.mythicsFound += 1;
          if (drop.item.identified !== false && drop.item.mythicId) recordCodexDiscovery(appState.persistent, "mythics", drop.item.mythicId);
          ui.showMythicBanner(drop.item, drop.item.mythicTier === "tc87" ? "tc87" : "mythic");
        } else if (drop.item.rarity === "set") {
          run.setsFound += 1;
          if (drop.item.identified !== false && drop.item.setPieceId) recordCodexDiscovery(appState.persistent, "setPieces", drop.item.setPieceId);
          ui.showMythicBanner(drop.item, "set");
        }
        const disp = drop.item.identified === false ? `未鑑定${drop.item.baseName}` : drop.item.name;
        recordLootEvent(`保留：${disp}`, drop.item.rarity);
        if (drop.item.rarity === "mythic" || drop.item.rarity === "set" || drop.item.rarity === "runecraft") {
          recordNotableDrop({ kind: "equipment", rarity: drop.item.rarity, mythicTier: drop.item.mythicTier || null, name: disp, ts: run.elapsed });
        }
      } else {
        run.itemsSalvaged += 1;
        for (const [cid, amt] of Object.entries(outcome.yields || {})) {
          run.currenciesEarned[cid] = (run.currenciesEarned[cid] || 0) + amt;
        }
        recordLootEvent(`拆解：${drop.item.baseName}`, drop.item.rarity);
      }
      persist();
    }
  }

  function startRun(stageId, options = {}) {
    audio.unlock();
    const char = getActiveCharacter(appState.persistent);
    if (!char) return;
    if (getEquippedActiveSkillIds(char, data).length === 0) {
      appState.drawerTab = "tree";
      appState.drawerOpen = true;
      ui.showToast("請先在「神格樹」配置至少 1 招出戰主動技再出擊！", "warn");
      ui.renderAll(true);
      return;
    }

    // 掛機開局自動修復破損傭兵
    const botCfg = appState.persistent.shared.bot;
    if (botCfg?.enabled && botCfg?.autoRepairMerc && char.merc?.dead) {
      const rep = repairMercenary(appState.persistent, char, data);
      if (rep.ok) {
        audio.playMercRepair();
        ui.showToast(`掛機自動修復機械傭兵（-${rep.cost} 金）！`, "info");
      } else {
        ui.showToast(rep.message, "warn");
      }
    }

    const isFear = options.mode === "fear";
    let chosenId = stageId;
    if (!isFear) {
      chosenId = data.maps.stages.has(stageId)
        ? stageId
        : data.maps.stages.has(char.selectedStageId)
        ? char.selectedStageId
        : data.maps.stageOrder[0].id;
      char.selectedStageId = chosenId;
    }

    appState.persistent.shared.stats.runsStarted = (appState.persistent.shared.stats.runsStarted || 0) + 1;
    appState.run = createRunState(appState.persistent, chosenId, data, {
      mode: isFear ? "fear" : "campaign",
      difficultyId: options.difficultyId || char.selectedDifficultyId || "mortal",
      fearTier: options.fearTier || char.fearRealm?.selectedTier || 1,
    });
    bot.resetTimers();
    forge.cancelPending();
    combat.clearInputs();
    appState.waypointOpen = false;
    appState.liveReportOpen = false;
    appState.statsModalOpen = false;
    appState._effectiveVfxQuality = null;
    appState._autoPausedByDrawer = false;
    appState.pendingRetreatConfirm = false;
    transitionState(appState, GAME_STATES.PLAYING);
    persist(true);
    ui.renderAll(true);
  }

  function markPauseStart(run) {
    if (run && !run._pauseStartedAtMs) run._pauseStartedAtMs = Date.now();
  }

  function markPauseEnd(run) {
    if (run && run._pauseStartedAtMs) {
      run.pausedDurationMs = (run.pausedDurationMs || 0) + Math.max(0, Date.now() - run._pauseStartedAtMs);
      run._pauseStartedAtMs = null;
    }
  }

  const ladderClient = createLadderClient(() => {
    if (ui && (appState.ladderModalOpen || appState.state === GAME_STATES.STAGE_CLEAR)) {
      ui.renderAll(false);
    }
  });
  let ladderBoardState = { loading: false, error: "", data: null };

  async function loadLadderBoard(force = false) {
    ladderBoardState = { ...ladderBoardState, loading: true, error: "" };
    if (ui && appState.ladderModalOpen) ui.renderAll(false);
    const res = await ladderClient.fetchBoard({
      view: appState.ladderView || "tier",
      tier: appState.ladderTier || 1,
      pantheon: appState.ladderPantheon || "all",
      force,
    });
    if (res.ok) {
      ladderBoardState = { loading: false, error: "", data: res.data };
    } else {
      ladderBoardState = { loading: false, error: res.error || "無法讀取排行榜", data: ladderBoardState.data };
    }
    if (ui && appState.ladderModalOpen) ui.renderAll(false);
    return res;
  }

  function pauseRun() {
    if (appState.state !== GAME_STATES.PLAYING) return;
    markPauseStart(appState.run);
    combat.clearInputs();
    appState.pendingRetreatConfirm = false;
    transitionState(appState, GAME_STATES.PAUSED);
    persist(true);
    ui.renderAll(true);
  }

  function resumeRun() {
    if (appState.state !== GAME_STATES.PAUSED) return;
    markPauseEnd(appState.run);
    appState.statsModalOpen = false;
    appState._autoPausedByDrawer = false;
    appState.pendingRetreatConfirm = false;
    transitionState(appState, GAME_STATES.PLAYING);
    ui.renderAll(true);
  }

  function finishStageClear() {
    const run = appState.run;
    const char = getActiveCharacter(appState.persistent);
    if (!run || !char) return;
    markPauseEnd(run);
    combat.clearInputs();
    appState.statsModalOpen = false;
    const progressRes = recordStageClearProgress(char, run, data);
    run.clearUnlocks = progressRes;
    run.clearXpSummary = applyRunClearXpBonus(char, run, progressRes, data);
    appState.persistent.shared.stats.runsCleared = (appState.persistent.shared.stats.runsCleared || 0) + 1;

    const effMf = (run.heroStats.magicFind || 0) + (run.mfBonus || 0);
    const isQuestDrop = Boolean(progressRes.isFirstClear || progressRes.isFearTierBreakthrough || run.isQuestDrop);
    const clearDrops = rollTreasureClass(run.stage.clearTcId, {
      ilvl: (run.stage.ilvl || 1) + 4,
      magicFind: effMf,
      pantheonId: run.pantheonId,
      difficultyId: run.difficultyId,
      mode: run.mode,
      fearTier: run.fearTier,
      runId: run.runId,
      actNum: run.stage.actNum || 0,
      monsterRank: "boss",
      allowCampaignTc87: run.mode === "campaign" && run.difficultyId === "judgment" && (run.stage.actNum || 0) >= 7,
      isQuestDrop,
    }, data);
    if (isQuestDrop) {
      ui.showToast("✦ 首殺任務掉落生效！大首領與通關寶箱已剔除雜物並大幅提升暗金／套裝機率！", "mythic");
    }
    suppressPersistDepth += 1;
    try {
      for (const drop of clearDrops) {
        handleLootPickup(drop);
      }
    } finally {
      suppressPersistDepth = Math.max(0, suppressPersistDepth - 1);
    }

    const summary = finalizeRunSummary(run, "CLEARED", char, appState.persistent);
    if (summary) {
      run.summary = summary;
      if (!Array.isArray(appState.persistent.shared.recentRunSummaries)) {
        appState.persistent.shared.recentRunSummaries = [];
      }
      appState.persistent.shared.recentRunSummaries.unshift(summary);
      if (appState.persistent.shared.recentRunSummaries.length > 10) {
        appState.persistent.shared.recentRunSummaries.length = 10;
      }
    }

    if (progressRes.unlockedDifficultyId) {
      const dName = data.maps.difficulties?.get(progressRes.unlockedDifficultyId)?.name || progressRes.unlockedDifficultyId;
      ui.showToast(`🎉 解鎖全新難度：「${dName}」！`, "mythic");
    }
    if (progressRes.unlockedFearRealm) {
      ui.showToast("🔥 已擊穿神譴第 8 章！無上限「恐懼領域」正式開啟！", "mythic");
    }
    if (progressRes.unlockedActiveSlots) {
      ui.showToast(`⚡ 主動技能欄擴充至 ${progressRes.unlockedActiveSlots} 格！`, "mythic");
    }
    const claimable = getClaimableQuests(char, data);
    if (claimable.length > 0) {
      ui.showToast(`📜 有 ${claimable.length} 項任務獎勵可回城領取！`, "mythic");
    }

    // 恐懼領域離線挑戰天梯預檢與上傳
    if (run.mode === "fear") {
      const payload = buildLadderSubmissionPayload(appState.persistent, char, run, data);
      const check = validateLadderSubmission(payload, data);
      run.ladderCheck = check;
      if (check.verdict === "rejected") {
        run.ladderUploadResult = { status: "rejected", hardErrors: check.hardErrors };
        appState.pendingGuestLadderSubmission = null;
      } else if (ladderClient.getState().signedIn) {
        appState.pendingGuestLadderSubmission = null;
        run.ladderUploadResult = { status: "uploading" };
        ladderClient.submitRun(payload).then((res) => {
          if (res.ok) {
            const st = res.data?.status || "approved";
            run.ladderUploadResult = {
              status: st,
              submissionId: res.data?.submissionId,
              nextRefreshAtMs: res.data?.nextRefreshAtMs,
              message: res.data?.message || "",
              softFlags: res.data?.softFlags || [],
            };
            ui.showToast(
              st === "pending_review"
                ? "⏳ 成績已送入管理員複審佇列，暫不計入正式名次。"
                : "🏆 成績已通過驗證並登錄雲端，將於下次 5 分鐘結算更新名次！",
              st === "pending_review" ? "warn" : "mythic"
            );
          } else if (res.status === 422) {
            run.ladderUploadResult = { status: "rejected", hardErrors: res.hardErrors || [res.error] };
            ui.showToast(`🚫 後端驗證未通過：${res.error}`, "warn");
          } else {
            run.ladderUploadResult = { status: "queued", message: "目前離線，已暫存本機待傳佇列，連網後將自動補傳。" };
            ui.showToast("📡 目前無法連線天梯伺服器，成績已暫存待傳佇列。", "info");
          }
          if (appState.state === GAME_STATES.STAGE_CLEAR) ui.renderAll(false);
        });
      } else {
        appState.pendingGuestLadderSubmission = payload;
        run.ladderUploadResult = { status: "guest_pending", verdict: check.verdict, softFlags: check.softFlags };
      }
    }

    appState._autoPausedByDrawer = false;
    appState.pendingRetreatConfirm = false;
    transitionState(appState, GAME_STATES.STAGE_CLEAR);
    persist(true);
    ui.renderAll(true);
  }

  function finishGameOver() {
    const run = appState.run;
    const char = getActiveCharacter(appState.persistent);
    markPauseEnd(run);
    combat.clearInputs();
    appState.statsModalOpen = false;
    appState._autoPausedByDrawer = false;
    appState.pendingRetreatConfirm = false;
    if (run) {
      run.fearDeathPenalty = recordFearDeathPenalty(char, run);
      if (run.fearDeathPenalty?.dropped) {
        ui.showToast(
          `⚠ 於最高層 T${run.fearTier} 陣亡，可挑戰上限降至 T${run.fearDeathPenalty.nextUnlocked}（歷史最高 T${run.fearDeathPenalty.highestClearedTier} 保留）`,
          "warn"
        );
      }
      const summary = finalizeRunSummary(run, "FAILED", char, appState.persistent);
      if (summary) {
        run.summary = summary;
        if (!Array.isArray(appState.persistent.shared.recentRunSummaries)) {
          appState.persistent.shared.recentRunSummaries = [];
        }
        appState.persistent.shared.recentRunSummaries.unshift(summary);
        if (appState.persistent.shared.recentRunSummaries.length > 10) {
          appState.persistent.shared.recentRunSummaries.length = 10;
        }
      }
    }
    transitionState(appState, GAME_STATES.GAME_OVER);
    persist(true);
    ui.renderAll(true);
  }

  function selectLevelUp(index) {
    const run = appState.run;
    if (!run || appState.state !== GAME_STATES.LEVEL_UP) return;
    const choice = run.levelUpChoices[index];
    if (!choice) return;
    applyLevelUpChoice(appState.persistent, run, choice, data);
    run.levelUpChoices = [];
    markPauseEnd(run);
    transitionState(appState, GAME_STATES.PLAYING);
    ui.renderAll(true);
  }

  function autoNextStage() {
    const run = appState.run;
    const char = getActiveCharacter(appState.persistent);
    if (!run || !char) return;
    if (run.mode === "fear") {
      const maxUnlocked = getFearMaxUnlockedTier(char);
      const nextTier = Math.max(
        1,
        Math.min(maxUnlocked, run.clearUnlocks?.nextFearTier || char.fearRealm?.selectedTier || run.fearTier)
      );
      startRun(null, { mode: "fear", fearTier: nextTier });
      return;
    }
    const nextId = getNextStageId(run.stageId, data);
    if (nextId) {
      startRun(nextId, { difficultyId: run.difficultyId });
    } else if (run.clearUnlocks?.unlockedDifficultyId) {
      char.selectedDifficultyId = run.clearUnlocks.unlockedDifficultyId;
      syncLegacyStageArrays(char, data);
      startRun(data.maps.stageOrder[0].id, { difficultyId: run.clearUnlocks.unlockedDifficultyId });
    } else if (appState.persistent.shared.bot.repeatCurrentStage) {
      startRun(run.stageId, { difficultyId: run.difficultyId });
    } else {
      transitionState(appState, GAME_STATES.TOWN);
      ui.renderAll(true);
    }
  }

  function recalculateStats() {
    if (appState.run) {
      const prevMax = appState.run.heroStats.maxHp;
      appState.run.heroStats = computeHeroStats(appState.persistent, appState.run, data);
      const delta = appState.run.heroStats.maxHp - prevMax;
      if (delta > 0) appState.run.player.hp += delta;
      appState.run.player.hp = Math.min(appState.run.player.hp, appState.run.heroStats.maxHp);
    }
    persist();
  }

  const handlers = {
    onStartRun: (stageId) => startRun(stageId),
    onStartFearRun: (tier) => {
      const char = getActiveCharacter(appState.persistent);
      if (!char?.fearRealm?.unlocked) {
        ui.showToast("尚未解鎖恐懼領域，請先通關「神譴」難度第 8 章。", "warn");
        return;
      }
      startRun(null, { mode: "fear", fearTier: tier });
    },
    onTogglePause: () => {
      appState._autoPausedByDrawer = false;
      if (appState.state === GAME_STATES.PLAYING) pauseRun();
      else if (appState.state === GAME_STATES.PAUSED) resumeRun();
    },
    onEnsurePausedForDrawer: () => {
      if (appState.state === GAME_STATES.PLAYING) {
        appState._autoPausedByDrawer = true;
        pauseRun();
      }
    },
    onCloseDrawerResumeIfAuto: () => {
      if (appState._autoPausedByDrawer && appState.state === GAME_STATES.PAUSED) {
        appState._autoPausedByDrawer = false;
        resumeRun();
        return true;
      }
      appState._autoPausedByDrawer = false;
      return false;
    },
    onResumeRun: () => resumeRun(),
    onToggleLiveReport: () => {
      if (appState.state === GAME_STATES.PLAYING || appState.state === GAME_STATES.PAUSED) {
        appState.liveReportOpen = !appState.liveReportOpen;
        ui.renderAll(false);
      }
    },
    onOpenStatsModal: () => {
      appState.statsModalOpen = true;
      ui.renderAll(false);
    },
    onCloseStatsModal: () => {
      appState.statsModalOpen = false;
      ui.renderAll(false);
    },
    getLadderState: () => ({
      ...ladderClient.getState(),
      board: ladderBoardState,
    }),
    onOpenLadder: async (opts = {}) => {
      if (opts.view) appState.ladderView = opts.view;
      if (opts.tier) appState.ladderTier = Math.max(1, Math.round(Number(opts.tier) || 1));
      appState.ladderModalOpen = true;
      appState.ladderSnapshotEntry = null;
      appState.ladderReportTarget = null;
      ui.renderAll(false);
      await ladderClient.init();
      await loadLadderBoard(Boolean(opts.force));
      if (ladderClient.getState().isAdmin) {
        await ladderClient.fetchAdminQueue().catch(() => {});
      }
      ui.renderAll(false);
    },
    onCloseLadder: () => {
      appState.ladderReportTarget = null;
      appState.ladderSnapshotEntry = null;
      appState.ladderModalOpen = false;
      ui.renderAll(false);
    },
    onLadderSetView: async (view) => {
      appState.ladderView = view;
      appState.ladderSnapshotEntry = null;
      appState.ladderReportTarget = null;
      ui.renderAll(false);
      if (view === "tier" || view === "overview") {
        await loadLadderBoard(false);
      } else if (view === "mine" && ladderClient.getState().signedIn) {
        await ladderClient.fetchMe().catch(() => {});
        ui.renderAll(false);
      } else if (view === "admin" && ladderClient.getState().isAdmin) {
        await ladderClient.fetchAdminQueue().catch(() => {});
        ui.renderAll(false);
      }
    },
    onLadderSetTier: async (tier) => {
      appState.ladderTier = Math.max(1, Math.min(500, Math.round(Number(tier) || 1)));
      appState.ladderView = "tier";
      await loadLadderBoard(false);
    },
    onLadderSetPantheon: async (pantheonId) => {
      appState.ladderPantheon = pantheonId || "all";
      await loadLadderBoard(false);
    },
    onLadderRefreshBoard: async (force = true) => {
      await loadLadderBoard(force);
      if (ladderClient.getState().isAdmin) {
        await ladderClient.fetchAdminQueue().catch(() => {});
      }
      ui.renderAll(false);
    },
    onLadderSignIn: async () => {
      const res = await ladderClient.signIn();
      if (!res.ok) {
        ui.showToast(res.error || "Google 登入未完成", "warn");
      } else {
        ui.showToast(`✅ 已登入 Google 天梯帳號（${ladderClient.getState().displayName || "挑戰者"}）`, "mythic");
        if (ladderClient.getState().isAdmin) {
          await ladderClient.fetchAdminQueue().catch(() => {});
        }
      }
      ui.renderAll(false);
      return res;
    },
    onLadderSignOut: async () => {
      await ladderClient.signOut();
      if (appState.ladderView === "mine" || appState.ladderView === "admin") {
        appState.ladderView = "tier";
      }
      ui.showToast("已登出天梯帳號。", "info");
      ui.renderAll(false);
    },
    onLadderSaveDisplayName: async (name) => {
      const res = await ladderClient.updateDisplayName(name);
      if (res.ok) {
        ui.showToast(`已更新天梯顯示暱稱：「${res.data.displayName}」`, "info");
        await loadLadderBoard(true);
      } else {
        ui.showToast(res.error || "更新暱稱失敗", "warn");
      }
      ui.renderAll(false);
      return res;
    },
    onLadderUploadGuestRun: async () => {
      const payload = appState.pendingGuestLadderSubmission;
      if (!payload) return { ok: false };
      if (!ladderClient.getState().signedIn) {
        const authRes = await ladderClient.signIn();
        if (!authRes.ok) {
          ui.showToast(authRes.error || "請先完成 Google 登入", "warn");
          ui.renderAll(false);
          return authRes;
        }
      }
      const res = await ladderClient.submitRun(payload);
      if (res.ok) {
        appState.pendingGuestLadderSubmission = null;
        if (appState.run) {
          appState.run.ladderUploadResult = {
            status: res.data?.status || "approved",
            submissionId: res.data?.submissionId,
            nextRefreshAtMs: res.data?.nextRefreshAtMs,
            message: res.data?.message || "",
            softFlags: res.data?.softFlags || [],
          };
        }
        ui.showToast(res.data?.message || "🏆 本場成績已登錄雲端！", "mythic");
      } else if (res.status === 422) {
        appState.pendingGuestLadderSubmission = null;
        if (appState.run) {
          appState.run.ladderUploadResult = { status: "rejected", hardErrors: res.hardErrors || [res.error] };
        }
        ui.showToast(`🚫 後端驗證未通過：${res.error}`, "warn");
      } else {
        ui.showToast(res.error || "上傳失敗，已保留於待傳佇列", "warn");
      }
      ui.renderAll(false);
      return res;
    },
    onLadderFlushQueue: async () => {
      const res = await ladderClient.flushPendingQueue();
      ui.showToast(
        res.uploaded > 0
          ? `✅ 已成功補傳 ${res.uploaded} 筆天梯紀錄！`
          : res.remaining > 0
          ? `仍有 ${res.remaining} 筆待傳紀錄（請稍後再試）`
          : "目前無待傳紀錄。",
        res.uploaded > 0 ? "mythic" : "info"
      );
      ui.renderAll(false);
    },
    onLadderInspectEntry: async (submissionId) => {
      if (!submissionId) {
        appState.ladderSnapshotEntry = null;
        ui.renderAll(false);
        return;
      }
      const res = await ladderClient.fetchEntryDetail(submissionId);
      if (res.ok && res.data?.entry) {
        appState.ladderSnapshotEntry = res.data.entry;
      } else {
        ui.showToast(res.error || "無法讀取該筆配裝快照", "warn");
      }
      ui.renderAll(false);
    },
    onLadderOpenReport: (target) => {
      if (!target) {
        appState.ladderReportTarget = null;
      } else {
        appState.ladderReportTarget = {
          submissionId: target.submissionId,
          displayName: target.displayName || "",
          charName: target.charName || "",
          fearTier: Number(target.fearTier) || 1,
          clearTimeMs: Number(target.clearTimeMs) || 0,
        };
      }
      ui.renderAll(false);
    },
    onLadderSubmitReport: async ({ submissionId, reasonCode, detail }) => {
      if (!ladderClient.getState().signedIn) {
        const authRes = await ladderClient.signIn();
        if (!authRes.ok) {
          ui.showToast(authRes.error || "請先登入 Google 以提交檢舉", "warn");
          ui.renderAll(false);
          return authRes;
        }
      }
      const res = await ladderClient.reportEntry({ submissionId, reasonCode, detail });
      if (res.ok) {
        appState.ladderReportTarget = null;
        ui.showToast("🚩 已送出檢舉，管理員將會儘速查核。", "info");
        await loadLadderBoard(true);
      } else {
        ui.showToast(res.error || "檢舉送出失敗", "warn");
      }
      ui.renderAll(false);
      return res;
    },
    onLadderAdminReview: async ({ action, submissionId, reportId }) => {
      const res = await ladderClient.adminReview({ action, submissionId, reportId });
      if (res.ok) {
        const msg =
          action === "approve"
            ? "✅ 已核准該紀錄正式上榜"
            : action === "reject"
            ? "❌ 已駁回並自榜單移除"
            : "已忽略該筆檢舉";
        ui.showToast(msg, "info");
        await loadLadderBoard(true);
      } else {
        ui.showToast(res.error || "審核操作失敗", "warn");
      }
      ui.renderAll(false);
      return res;
    },
    onSetMoveControlMode: (mode) => {
      const clean = mode === "joystick" ? "joystick" : "mouse_follow";
      appState.persistent.shared.moveControlMode = clean;
      combat.setMoveControlMode(clean);
      persist();
      ui.showToast(clean === "mouse_follow" ? "已切換為「滑鼠按住跟隨移動」" : "已切換為「拖曳虛擬搖桿移動」", "info");
    },
    onGoTown: () => {
      forge.cancelPending();
      combat.clearInputs();
      appState.liveReportOpen = false;
      appState.statsModalOpen = false;
      appState._autoPausedByDrawer = false;
      appState.pendingRetreatConfirm = false;
      transitionState(appState, GAME_STATES.TOWN);
      if (ladderClient.getState().signedIn && ladderClient.getPendingCount() > 0) {
        ladderClient.flushPendingQueue().catch(() => {});
      }
      persist(true);
      ui.renderAll(true);
    },
    onBackTitle: () => {
      forge.cancelPending();
      appState.run = null;
      appState.pendingDeleteCharId = null;
      appState._autoPausedByDrawer = false;
      appState.pendingRetreatConfirm = false;
      transitionState(appState, GAME_STATES.TITLE);
      persist(true);
      ui.renderAll(true);
    },
    onDrinkPotion: () => {
      if (tryDrinkPotion(appState, audio)) ui.renderAll(false);
    },
    onSelectLevelUp: (idx) => selectLevelUp(idx),
    onNextStage: () => autoNextStage(),
    onRestartStage: () => {
      const run = appState.run;
      if (run?.mode === "fear") startRun(null, { mode: "fear", fearTier: run.fearTier });
      else startRun(run?.stageId || getActiveCharacter(appState.persistent)?.selectedStageId, { difficultyId: run?.difficultyId });
    },
    onToggleBot: () => {
      if (!appState.devBotAllowed) return;
      audio.unlock();
      appState.persistent.shared.bot.enabled = !appState.persistent.shared.bot.enabled;
      bot.resetTimers();
      persist();
      ui.updateFabVisual();
      ui.showToast(appState.persistent.shared.bot.enabled ? "原生掛機已開啟（手動輸入優先）" : "原生掛機已關閉", "info");
    },
    onToggleMute: () => {
      audio.unlock();
      const next = !audio.isMuted();
      audio.setMuted(next);
      appState.persistent.shared.audio.muted = next;
      persist();
      ui.renderAll(false);
      ui.showToast(next ? "音效已靜音" : "音效已開啟", "info");
    },
    onSetVolume: (vol) => {
      audio.unlock();
      audio.setVolume(vol);
      appState.persistent.shared.audio.volume = vol;
      persist();
    },
    onSetVfxQuality: (quality) => {
      const allowed = ["high", "standard", "low"];
      const next = allowed.includes(quality) ? quality : "standard";
      if (!appState.persistent.shared.vfx) appState.persistent.shared.vfx = { quality: next, damageNumbers: "off", autoScale: true };
      else appState.persistent.shared.vfx.quality = next;
      appState._effectiveVfxQuality = null;
      persist();
      const label = next === "high" ? "華麗" : next === "low" ? "精簡" : "標準";
      ui.showToast(`視覺特效強度已設為「${label}」`, "info");
    },
    onSetDamageNumbers: (mode) => {
      const clean = ["off", "crit", "all"].includes(mode) ? mode : "off";
      if (!appState.persistent.shared.vfx) appState.persistent.shared.vfx = { quality: "standard", damageNumbers: clean, autoScale: true };
      else appState.persistent.shared.vfx.damageNumbers = clean;
      persist();
      const label = clean === "all" ? "全部顯示" : clean === "crit" ? "僅暴擊" : "關閉（最流暢）";
      ui.showToast(`怪物傷害跳字已設為「${label}」`, "info");
    },
    onSetVfxAutoScale: (enabled) => {
      const next = Boolean(enabled);
      if (!appState.persistent.shared.vfx) appState.persistent.shared.vfx = { quality: "standard", damageNumbers: "off", autoScale: next };
      else appState.persistent.shared.vfx.autoScale = next;
      if (!next) appState._effectiveVfxQuality = null;
      persist();
      ui.showToast(next ? "已開啟「低幀率自動降特效」" : "已關閉「低幀率自動降特效」", "info");
    },
    onCreateCharacter: (bloodlineId, customName) => {
      const res = addCharacter(appState.persistent, bloodlineId, customName, data);
      if (res.ok) {
        appState.run = null;
        appState.selectedTreeBranchIdx = 0;
        appState.selectedGearItemId = null;
        appState.selectedForgeItemId = null;
        appState.createCharOpen = false;
        persist();
      }
      return res;
    },
    onSwitchCharacter: (charId) => {
      const res = switchCharacter(appState.persistent, charId);
      if (res.ok) {
        appState.run = null;
        appState.selectedTreeBranchIdx = 0;
        appState.selectedGearItemId = null;
        appState.selectedForgeItemId = null;
        appState.pendingDeleteCharId = null;
        persist();
      }
      return res;
    },
    onDeleteCharacter: (charId) => {
      const res = deleteCharacter(appState.persistent, charId);
      if (res.ok) {
        appState.run = null;
        appState.selectedGearItemId = null;
        appState.selectedForgeItemId = null;
        appState.pendingDeleteCharId = null;
        persist();
      }
      return res;
    },
    onInvestNode: (nodeId) => {
      const res = investDivinityNode(appState.persistent, nodeId, data);
      if (res.ok) {
        audio.playShrine();
        recalculateStats();
      }
      return res;
    },
    onRespecTree: () => {
      const res = respecDivinityTree(appState.persistent, data);
      if (res.ok) {
        audio.playForge("clean");
        recalculateStats();
      }
      return res;
    },
    onToggleActiveSkill: (skillId) => {
      const res = toggleActiveSkillLoadout(appState.persistent, skillId, data);
      if (res.ok) {
        audio.playCharmPlace();
        recalculateStats();
        persist();
      }
      return res;
    },
    onIdentifyItem: (item) => {
      if (identifyItem(item)) {
        appState.persistent.shared.stats.itemsIdentified =
          (appState.persistent.shared.stats.itemsIdentified || 0) + 1;
        if (item.mythicId) recordCodexDiscovery(appState.persistent, "mythics", item.mythicId);
        if (item.setPieceId) recordCodexDiscovery(appState.persistent, "setPieces", item.setPieceId);
        sortAllInventories(appState.persistent, data);
        audio.playIdentify();
        persist();
        return true;
      }
      return false;
    },
    onIdentifyAll: () => {
      const char = getActiveCharacter(appState.persistent);
      const list = appState.inventoryMode === "stash" ? appState.persistent.shared.stash : char?.bag || [];
      const res = identifyAllInList(list, appState.persistent, data);
      if (res.count > 0) {
        for (const it of res.items || []) {
          if (it.mythicId) recordCodexDiscovery(appState.persistent, "mythics", it.mythicId);
          if (it.setPieceId) recordCodexDiscovery(appState.persistent, "setPieces", it.setPieceId);
        }
        sortAllInventories(appState.persistent, data);
        audio.playIdentify();
        persist();
      }
      return res;
    },
    onIdentifyEverything: () => {
      const char = getActiveCharacter(appState.persistent);
      const bagRes = identifyAllInList(char?.bag || [], appState.persistent, data);
      const stashRes = identifyAllInList(appState.persistent.shared.stash || [], appState.persistent, data);
      for (const it of [...(bagRes.items || []), ...(stashRes.items || [])]) {
        if (it.mythicId) recordCodexDiscovery(appState.persistent, "mythics", it.mythicId);
        if (it.setPieceId) recordCodexDiscovery(appState.persistent, "setPieces", it.setPieceId);
      }
      const charmRes = identifyAllCharms(appState.persistent);
      const gearCount = (bagRes.count || 0) + (stashRes.count || 0);
      const charmCount = charmRes.count || 0;
      const totalCount = gearCount + charmCount;
      if (totalCount > 0) {
        sortAllInventories(appState.persistent, data);
        audio.playIdentify();
        persist();
      }
      return { gearCount, charmCount, totalCount };
    },
    onSetInventorySortMode: (mode) => {
      const allowed = new Set(["rarity", "slot", "power"]);
      if (!allowed.has(mode)) return;
      appState.persistent.shared.inventorySortMode = mode;
      sortAllInventories(appState.persistent, data);
      persist();
    },
    onUpgradeRune: (runeId) => {
      const res = upgradeRune(appState.persistent, runeId, data);
      if (res.ok) {
        recordCodexDiscovery(appState.persistent, "runes", res.resultRune.id);
        audio.playRuneDrop(res.resultRune.tier);
        persist();
      }
      return res;
    },
    onConvertRune: (runeId) => {
      const res = convertRuneCrossPantheon(appState.persistent, runeId, data);
      if (res.ok) {
        recordCodexDiscovery(appState.persistent, "runes", res.resultRune.id);
        audio.playRuneDrop(res.resultRune.tier);
        persist();
      }
      return res;
    },
    onSocketRune: (item, runeId) => {
      const res = socketRuneIntoItem(appState.persistent, item, runeId, data, Math.random, computeItemPower);
      if (res.ok) {
        if (res.runewordFormed && res.runeword) {
          recordCodexDiscovery(appState.persistent, "runewords", res.runeword.id);
          appState.persistent.shared.stats.runewordsFormed =
            (appState.persistent.shared.stats.runewordsFormed || 0) + 1;
          audio.playRuneword();
          ui.showMythicBanner(item, "runeword");
        } else {
          audio.playCharmPlace();
        }
        sortAllInventories(appState.persistent, data);
        recalculateStats();
      }
      return res;
    },
    onPlaceCharm: (charmId, gx, gy) => {
      const char = getActiveCharacter(appState.persistent);
      const res = placeCharmInBox(appState.persistent, char, charmId, gx, gy, data);
      if (res.ok) {
        audio.playCharmPlace();
        recalculateStats();
      }
      return res;
    },
    onRemoveCharm: (charmId) => {
      const char = getActiveCharacter(appState.persistent);
      const res = removeCharmFromBox(appState.persistent, char, charmId, data);
      if (res.ok) {
        audio.playCharmPlace();
        recalculateStats();
      }
      return res;
    },
    onSalvageCharm: (charmId) => {
      const res = salvageCharmFromBag(appState.persistent, charmId, data, grantCurrency);
      if (res.ok) {
        audio.playForge("clean");
        persist();
      }
      return res;
    },
    onIdentifyCharm: (charm) => {
      if (identifyCharm(charm, appState.persistent)) {
        audio.playIdentify();
        persist();
        return true;
      }
      return false;
    },
    onIdentifyAllCharms: () => {
      const res = identifyAllCharms(appState.persistent);
      if (res.count > 0) {
        audio.playIdentify();
        persist();
      }
      return res;
    },
    onMoveToStash: (itemId) => {
      const res = moveItemBagToStash(appState.persistent, itemId, data);
      if (res.ok) persist();
      return res;
    },
    onMoveToBag: (itemId) => {
      const res = moveItemStashToBag(appState.persistent, itemId, data);
      if (res.ok) persist();
      return res;
    },
    onSelectDifficulty: (diffId) => {
      const char = getActiveCharacter(appState.persistent);
      if (!char) return { ok: false, message: "找不到角色。" };
      if (!(char.unlockedDifficulties || ["mortal"]).includes(diffId)) {
        return { ok: false, message: "尚未解鎖此難度，請先通關前一難度第 8 章。" };
      }
      char.selectedDifficultyId = diffId;
      syncLegacyStageArrays(char, data);
      const prog = getCharDifficultyProgress(char, diffId, data);
      if (!prog.unlockedStageIds.includes(char.selectedStageId)) {
        char.selectedStageId = prog.unlockedStageIds[0] || data.maps.stageOrder[0].id;
      }
      appState.townMode = "campaign";
      persist();
      return { ok: true };
    },
    onSetTownMode: (mode) => {
      appState.townMode = mode === "fear" ? "fear" : "campaign";
    },
    onSetFearTier: (tier) => {
      const char = getActiveCharacter(appState.persistent);
      if (!char?.fearRealm) return;
      const maxSel = getFearMaxUnlockedTier(char);
      char.fearRealm.selectedTier = Math.max(1, Math.min(maxSel, Math.round(Number(tier) || 1)));
      persist();
    },
    onToggleFearAutoPush: (enabled) => {
      const char = getActiveCharacter(appState.persistent);
      if (!char?.fearRealm) return;
      char.fearRealm.autoPushNext = Boolean(enabled);
      persist();
    },
    onSellItem: (itemId, location = "bag") => {
      const char = getActiveCharacter(appState.persistent);
      const list = location === "stash" ? appState.persistent.shared.stash : char?.bag;
      if (!list) return { ok: false, gold: 0 };
      const idx = list.findIndex((i) => i.id === itemId);
      if (idx === -1) return { ok: false, gold: 0 };
      const item = list.splice(idx, 1)[0];
      const res = sellItemIntoPersistent(appState.persistent, item, data);
      sortAllInventories(appState.persistent, data);
      persist();
      return { ok: true, item, gold: res.gold };
    },
    onBatchSellBag: () => {
      const res = batchSellNormalMagicRareFromBag(appState.persistent, data);
      if (res.soldCount > 0) {
        persist();
      }
      return res;
    },
    onSwitchMercModel: (modelId) => {
      const char = getActiveCharacter(appState.persistent);
      const res = switchMercModel(char, modelId, data);
      if (res.ok) {
        recalculateStats();
      }
      return res;
    },
    onRepairMerc: () => {
      const char = getActiveCharacter(appState.persistent);
      const res = repairMercenary(appState.persistent, char, data);
      if (res.ok) {
        audio.playMercRepair();
        recalculateStats();
      }
      return res;
    },
    onEquipMerc: (itemId) => {
      const char = getActiveCharacter(appState.persistent);
      const res = equipItemToMerc(appState.persistent, char, itemId, data);
      if (res.ok) {
        if (res.item?.runewordId) recordCodexDiscovery(appState.persistent, "runewords", res.item.runewordId);
        if (res.item?.mythicId) recordCodexDiscovery(appState.persistent, "mythics", res.item.mythicId);
        if (res.item?.setPieceId) recordCodexDiscovery(appState.persistent, "setPieces", res.item.setPieceId);
        audio.playCharmPlace();
        recalculateStats();
      }
      return res;
    },
    onUnequipMerc: (slot) => {
      const char = getActiveCharacter(appState.persistent);
      const res = unequipItemFromMerc(appState.persistent, char, slot, data);
      if (res.ok) {
        audio.playCharmPlace();
        recalculateStats();
      }
      return res;
    },
    onClaimQuest: (questId) => {
      const char = getActiveCharacter(appState.persistent);
      const res = claimQuestReward(appState.persistent, char, questId, data);
      if (res.ok) {
        audio.playRuneword();
        if (res.granted?.mythicItem) ui.showMythicBanner(res.granted.mythicItem, "mythic");
        else if (res.granted?.sunderCharm) ui.showMythicBanner(res.granted.sunderCharm, "sunder");
        recalculateStats();
      }
      return res;
    },
    onClaimAllQuests: () => {
      const char = getActiveCharacter(appState.persistent);
      const claimable = getClaimableQuests(char, data);
      if (claimable.length === 0) return { ok: false, count: 0, message: "目前沒有可領取的任務獎勵。" };
      let count = 0;
      for (const q of claimable) {
        const res = claimQuestReward(appState.persistent, char, q.id, data);
        if (res.ok) count += 1;
      }
      if (count > 0) {
        audio.playRuneword();
        recalculateStats();
      }
      return { ok: count > 0, count, message: `已一鍵領取 ${count} 項主線任務獎勵！` };
    },
    onSave: () => persist(),
    onStatsChanged: () => recalculateStats(),
    onImportSave: (rawText) => {
      const res = importSaveJson(rawText, data);
      if (res.ok) {
        appState.persistent = res.persistent;
        if (!appState.devBotAllowed && appState.persistent.shared?.bot) {
          appState.persistent.shared.bot.enabled = false;
        }
        audio.setMuted(appState.persistent.shared.audio.muted);
        audio.setVolume(appState.persistent.shared.audio.volume);
        appState.selectedGearItemId = null;
        appState.selectedForgeItemId = null;
        appState.selectedForgeCharmId = null;
        appState.selectedCharmId = null;
        appState.selectedSocketItemId = null;
        forge.cancelPending();
        bot.resetTimers();
        persist();
        recalculateStats();
        if (res.tamperDetected) {
          ui.showToast("⚠️ 偵測到存檔校驗不符，已執行數值合法性消毒並標記異常。", "warn");
        }
      }
      return res;
    },
    onResetSave: () => {
      clearSave();
      appState.persistent = createInitialPersistentState(data);
      appState.run = null;
      appState.townMode = "campaign";
      appState.selectedGearItemId = null;
      appState.selectedForgeItemId = null;
      appState.selectedForgeCharmId = null;
      appState.selectedCharmId = null;
      appState.selectedSocketItemId = null;
      audio.setMuted(appState.persistent.shared.audio.muted);
      audio.setVolume(appState.persistent.shared.audio.volume);
      forge.cancelPending();
      bot.resetTimers();
      persist();
      transitionState(appState, GAME_STATES.TITLE);
    },
  };

  combat.setPotionCallback(() => {
    if (appState.state === GAME_STATES.PLAYING) handlers.onDrinkPotion();
  });
  combat._onTogglePause = () => {
    if (appState.ladderReportTarget) {
      appState.ladderReportTarget = null;
      ui.renderAll(false);
    } else if (appState.ladderSnapshotEntry) {
      appState.ladderSnapshotEntry = null;
      ui.renderAll(false);
    } else if (appState.ladderModalOpen) {
      appState.ladderModalOpen = false;
      ui.renderAll(false);
    } else if (appState.statsModalOpen) {
      appState.statsModalOpen = false;
      ui.renderAll(false);
    } else if (appState.drawerOpen) {
      appState.drawerOpen = false;
      forge.cancelPending();
      if (!handlers.onCloseDrawerResumeIfAuto()) {
        ui.renderAll(false);
      }
    } else if (appState.waypointOpen) {
      appState.waypointOpen = false;
      ui.renderAll(false);
    } else if (appState.state === GAME_STATES.PLAYING) {
      pauseRun();
    } else if (appState.state === GAME_STATES.PAUSED) {
      appState.pendingRetreatConfirm = false;
      resumeRun();
    }
  };
  combat._onToggleLiveReport = () => {
    if (appState.state === GAME_STATES.PLAYING || appState.state === GAME_STATES.PAUSED) {
      appState.liveReportOpen = !appState.liveReportOpen;
      ui.renderAll(false);
      return true;
    }
    return false;
  };

  ui = createUIController(appState, forge, bot, audio, handlers);
  ladderClient.init().catch(() => {});
  await Promise.race([preloadPromise, new Promise((r) => setTimeout(r, 2500))]);
  ui.renderAll(true);

  if (migratedNotice) {
    ui.showToast("已自動將舊版 v1.0 存檔無痛遷移至 v2.0 共享倉庫！", "mythic");
  }
  if (migratedTreeNotice) {
    ui.showToast("神格樹已升級至八神系 240 招！已免費自動洗點並返還所有神格點數，請重新配置。", "mythic");
  }
  if (tamperNotice) {
    ui.showToast("⚠️ 偵測到存檔校驗不符，已執行數值合法性消毒並標記異常。", "warn");
  }

  const bootLoading = document.getElementById("boot-loading");
  if (bootLoading) bootLoading.remove();

  // 唯讀除錯檢視介面
  window.__MVS_DEBUG__ = {
    devBotAllowed: () => Boolean(appState.devBotAllowed),
    lastRunSummary: () => appState.run?.summary || appState.persistent.shared.recentRunSummaries?.[0] || null,
    getState: () => appState.state,
    getAssets: () => assets.getSummary(),
    getCharacterSummary: () => {
      const c = getActiveCharacter(appState.persistent);
      return c
        ? {
            id: c.id,
            name: c.name,
            bloodlineId: c.bloodlineId,
            pantheonId: c.pantheonId,
            level: c.level,
            unspentPoints: c.unspentPoints,
            bagCount: c.bag.length,
            charmBoxCount: (c.charmBox || []).length,
            equippedCount: Object.values(c.equipped).filter(Boolean).length,
          }
        : null;
    },
    getSharedSummary: () => ({
      characters: appState.persistent.characters.length,
      stashCount: appState.persistent.shared.stash.length,
      gold: appState.persistent.shared.currencies.gold,
      filter: { ...appState.persistent.shared.filter },
    }),
    getPhase2Summary: () => {
      const c = getActiveCharacter(appState.persistent);
      const codex = appState.persistent.shared.codex || {};
      return {
        totalRunesOwned: getTotalRuneCount(appState.persistent),
        distinctRunesOwned: Object.values(appState.persistent.shared.runes || {}).filter((n) => n > 0).length,
        charmBagCount: (appState.persistent.shared.charmBag || []).length,
        charmBoxCount: (c?.charmBox || []).length,
        codexRunes: (codex.runes || []).length,
        codexRunewords: (codex.runewords || []).length,
        codexSetPieces: (codex.setPieces || []).length,
        codexMythics: (codex.mythics || []).length,
      };
    },
    getPhase3Summary: () => {
      const c = getActiveCharacter(appState.persistent);
      return {
        stageCount: data.maps.stageOrder.length,
        realmCount: data.maps.activeRealms.length,
        selectedDifficultyId: c?.selectedDifficultyId || "mortal",
        unlockedDifficulties: [...(c?.unlockedDifficulties || ["mortal"])],
        fearRealm: c?.fearRealm ? { ...c.fearRealm } : null,
        merc: c?.merc
          ? {
              modelId: c.merc.modelId,
              dead: Boolean(c.merc.dead),
              equippedCount: Object.values(c.merc.equipped || {}).filter(Boolean).length,
            }
          : null,
        autoRepairMerc: Boolean(appState.persistent.shared.bot?.autoRepairMerc),
      };
    },
    getPhase4ASummary: () => {
      const c = getActiveCharacter(appState.persistent);
      return {
        miniBossCount: (data.maps.miniBossIds || []).length,
        subBossCount: (data.maps.subBossIds || []).length,
        finalBossCount: (data.maps.finalBossIds || []).length,
        totalBosses:
          (data.maps.miniBossIds || []).length +
          (data.maps.subBossIds || []).length +
          (data.maps.finalBossIds || []).length,
        maxActiveSkillSlots: c ? getMaxActiveSkillSlots(c, data) : 6,
      };
    },
    getPhase4BSummary: () => {
      const c = getActiveCharacter(appState.persistent);
      return {
        pantheonCount: data.maps.activePantheons.length,
        bloodlineCount: data.maps.activeBloodlines.length,
        branchCount: data.maps.branchesById.size,
        skillCount: data.maps.skills.size,
        maxNodeBaseRank: data.vessels.characterProgression?.maxNodeBaseRank ?? 20,
        activeLoadoutIds: c ? getEquippedActiveSkillIds(c, data) : [],
        coreId: appState.run?.core?.id || null,
        coreGauge: appState.run?.core?.gauge || 0,
        coreTier: appState.run?.core?.tier || 0,
        playerShield: appState.run?.player?.shield || 0,
      };
    },
    getPhase4CSummary: () => {
      const codex = appState.persistent.shared.codex || {};
      const stats = computeHeroStats(appState.persistent, appState.run, data);
      return {
        resonanceCount: (data.maps.activeResonances || []).length,
        equipmentSetCount: [...(data.maps.equipmentSets?.values() || [])].filter((s) => s.enabled).length,
        setPieceCount: (data.maps.activeSetPieces || []).length,
        mythicCount: (data.maps.activeMythics || []).length,
        reservedMythicCount: (data.mythics?.reservedMythics || []).length,
        bossCatalogCount: (data.maps.bossIds || []).length,
        codexBossesFound: (codex.bosses || []).length,
        codexSetPiecesFound: (codex.setPieces || []).length,
        codexMythicsFound: (codex.mythics || []).length,
        specialEffects: { ...(stats.specialEffects || {}) },
        bossDamagePct: stats.bossDamagePct || 0,
        armorPenaltyResist: stats.armorPenaltyResist || 0,
        mercDamageReductionPct: stats.mercDamageReductionPct || 0,
      };
    },
    getPhase4DSummary: () => ({
      vfxQuality: appState.persistent.shared.vfx?.quality || "standard",
      projectileShapesCount: 14,
      allyShapesCount: 14,
      activeHitSparks: appState.run?.hitSparks?.length || 0,
      activeAfterimages: appState.run?.afterimages?.length || 0,
      activeSlashArcs: appState.run?.slashArcs?.length || 0,
      playerAnim: appState.run?.player?.anim ? { ...appState.run.player.anim } : null,
    }),
    getPhase4ESummary: () => {
      const c = getActiveCharacter(appState.persistent);
      const stats = computeHeroStats(appState.persistent, appState.run, data);
      const byTier = { normal: 0, exceptional: 0, elite: 0, tc87: 0 };
      for (const m of data.maps.activeMythics || []) {
        const t = m.mythicTier || "exceptional";
        byTier[t] = (byTier[t] || 0) + 1;
      }
      const sunderBag = (appState.persistent.shared.charmBag || []).filter((ch) => ch?.isSunder).length;
      const sunderBox = (c?.charmBox || []).filter((e) => e?.charm?.isSunder).length;
      return {
        questTotal: (data.maps.quests || []).length,
        questsClaimed: (c?.claimedQuestIds || []).length,
        questsClaimable: c ? getClaimableQuests(c, data).length : 0,
        freeRespecs: c?.freeRespecs || 0,
        socketPunches: c?.socketPunches || 0,
        mythicCount: (data.maps.activeMythics || []).length,
        mythicByTier: byTier,
        forgeRecipeCount: Object.keys(data.forgeRules?.recipes || {}).length,
        sunderCharmsOwned: sunderBag + sunderBox,
        activeSunderByElement: { ...(stats.sunderByElement || {}) },
        waveMobQuotas: (data.maps.stageOrder[0]?.waves || []).map((w) => w.mobCount),
        fearWaveQuotas: [...(data.realms.fearRealm?.waveCounts || [])],
        xpToNextLv98: getCharXpToNext(98, data),
        xpToNextLv1: getCharXpToNext(1, data),
        clearXpSummary: appState.run?.clearXpSummary || null,
        immunityStallActive: Boolean(appState.run?.wave?.immunityStallActive),
      };
    },
    getPhase5Summary: () => {
      const run = appState.run;
      const activeChar = getActiveCharacter(appState.persistent);
      const stage = run?.stage || data.maps.stages.get(activeChar?.selectedStageId) || data.maps.stageOrder[0];
      const heroWorldPx = 94;
      const heroScreenPx = Number((heroWorldPx * combat.zoom).toFixed(1));
      const assetSum = assets.getSummary ? assets.getSummary() : { loaded: 0, total: 0, failed: 0 };
      return {
        projection: "iso_45_2to1",
        zoom: combat.zoom,
        viewport: { width: combat.width, height: combat.height },
        heroWorldPx,
        heroScreenPx,
        heroScreenHeightRatio: Number((heroScreenPx / Math.max(1, combat.height)).toFixed(4)),
        baseMoveSpeed: data.vessels.protagonist.baseStats.moveSpeed,
        compassDir: stage?.compassDir || "N",
        compassLabel: stage?.compassLabel || "正北",
        arenaSize: { width: run?.arenaWidth || stage?.arenaWidth || 2800, height: run?.arenaHeight || stage?.arenaHeight || 2800 },
        currentZoneKey: run?.currentZoneKey || "altar",
        propCount: run?.realmProps?.length || 0,
        midgardFenrirSprite: data.maps.enemies.get("subboss_fenrir")?.sprite || null,
        loadedAssetsCount: assetSum.loaded || 0,
        failedAssetsCount: assetSum.failed || 0,
      };
    },
    getRunSummary: () =>
      appState.run
        ? {
            mode: appState.run.mode,
            difficultyId: appState.run.difficultyId,
            fearTier: appState.run.fearTier,
            stageId: appState.run.stageId,
            pantheonId: appState.run.pantheonId,
            elapsed: appState.run.elapsed,
            kills: appState.run.kills,
            elitesKilled: appState.run.elitesKilled,
            miniBossesKilled: appState.run.miniBossesKilled || 0,
            goblinsKilled: appState.run.goblinsKilled,
            shrinesUsed: appState.run.shrinesUsed,
            hp: appState.run.player.hp,
            mercAlive: Boolean(appState.run.merc?.alive),
            mercHp: appState.run.merc?.hp ?? 0,
            skills: appState.run.skills.length,
            maxSkillSlots: appState.run.maxSkillSlots || 6,
            wave: appState.run.wave
              ? {
                  phase: appState.run.wave.phase,
                  currentWave: appState.run.wave.currentWave,
                  totalWaves: appState.run.wave.totalWaves,
                  waveMobQuota: appState.run.wave.waveMobQuota,
                  waveSpawned: appState.run.wave.waveSpawned,
                  waveDefeated: appState.run.wave.waveDefeated,
                  activeBossTier: appState.run.wave.activeBossTier,
                }
              : null,
            activeEnemies: appState.run.enemies.length,
            runesFound: appState.run.runesFound || 0,
            charmsFound: appState.run.charmsFound || 0,
            unidentifiedFound: appState.run.unidentifiedFound,
          }
        : null,
  };

  let staticCanvasKey = "";
  window.addEventListener("resize", () => {
    staticCanvasKey = "";
  });

  let lastTs = performance.now();
  function frame(ts) {
    const rawDt = (ts - lastTs) / 1000;
    lastTs = ts;
    const safeDt = Math.min(data.vessels.combatRules.maxFrameDt, Math.max(0, rawDt));

    const botActive =
      Boolean(appState.devBotAllowed) && Boolean(appState.persistent.shared?.bot?.enabled);
    if (
      botActive &&
      appState.state === GAME_STATES.PLAYING &&
      appState.run?.telemetry
    ) {
      appState.run.telemetry.botUsed = true;
    }
    const botMove =
      appState.devBotAllowed && appState.state !== GAME_STATES.PAUSED
        ? bot.update(appState, safeDt, {
            drinkPotion: () => tryDrinkPotion(appState, audio),
            selectLevelUp: (idx) => selectLevelUp(idx),
            autoNextStage: () => autoNextStage(),
            restartCurrentStage: () => {
              const r = appState.run;
              if (r?.mode === "fear") startRun(null, { mode: "fear", fearTier: r.fearTier });
              else startRun(r?.stageId || getActiveCharacter(appState.persistent)?.selectedStageId, { difficultyId: r?.difficultyId });
            },
          })
        : { x: 0, y: 0 };

    combat.update(appState, safeDt, botMove, {
      onLevelUp: () => {
        markPauseStart(appState.run);
        combat.clearInputs();
        transitionState(appState, GAME_STATES.LEVEL_UP);
        ui.renderAll(true);
      },
      onCharLevelUp: (res) => {
        audio.playLevelUp();
        ui.showToast(`神格等級提升至 Lv.${res.newLevel}！獲得 +${res.levelsGained} 神格點數！`, "mythic");
      },
      onMercDied: () => {
        audio.playMercDown();
        ui.showToast("機械傭兵過載損毀，光環失效！回城可花金幣修復。", "warn");
        persist();
      },
      onStageClear: () => finishStageClear(),
      onGameOver: () => finishGameOver(),
      onLootPickup: (drop) => handleLootPickup(drop),
      onWaveStart: (waveNum, totalWaves) => ui.showToast(`第 ${waveNum}/${totalWaves} 波怪物來襲！`, "info"),
      onMiniBossSpawn: (boss, waveNum, totalWaves) =>
        ui.showToast(`第 ${waveNum}/${totalWaves} 波小首領現身：${boss.name}！`, "warn"),
      onMiniBossDefeated: (boss) => {
        ui.showToast(`討伐小首領：${boss.name}！`, "mythic");
        if (recordCodexDiscovery(appState.persistent, "bosses", boss.templateId || boss.id)) {
          ui.showToast(`首領名冊新收錄：${boss.name}`, "info");
          persist();
        }
      },
      onBossSpawn: (boss) =>
        ui.showToast(`${boss.isSubBoss ? "關底副王降臨" : "關底大首領降臨"}：${boss.name}！`, "warn"),
      onBossDefeated: (boss) => {
        ui.showToast(`${boss.isSubBoss ? "擊敗副王" : "擊敗關底大首領"}：${boss.name}！`, "mythic");
        if (recordCodexDiscovery(appState.persistent, "bosses", boss.templateId || boss.id)) {
          ui.showToast(`首領名冊新收錄：${boss.name}`, "info");
          persist();
        }
      },
      onEventNotice: (msg, tone) => ui.showToast(msg, tone || "info"),
    });

    if (appState.state === GAME_STATES.TOWN) {
      staticCanvasKey = "";
    } else if (
      (appState.state === GAME_STATES.PLAYING &&
        !appState.drawerOpen &&
        !appState.statsModalOpen &&
        !appState.ladderModalOpen) ||
      appState.state === GAME_STATES.TITLE
    ) {
      staticCanvasKey = "";
      combat.render(appState);
    } else {
      const nextKey = `${appState.state}|${appState.run?.runId || ""}|${Math.round((appState.run?.elapsed || 0) * 10)}|${combat.width}x${combat.height}`;
      if (staticCanvasKey !== nextKey) {
        staticCanvasKey = nextKey;
        combat.render(appState);
      }
    }
    ui.tick(ts);
    requestAnimationFrame(frame);
  }

  requestAnimationFrame(frame);
}

bootstrap();
