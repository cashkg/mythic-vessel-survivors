/**
 * 主程式進入點（v1.0）：串接 assets / audio / dataLoader / state / combat / loot / filter / forge / bot / storage / ui。
 * 使用原生 requestAnimationFrame 迴圈，不覆寫 RAF 或 performance 時間戳。
 */

import { createAssetManager } from "./assets.js";
import { createAudioEngine } from "./audio.js";
import { createBotController } from "./bot.js";
import { CombatEngine, tryDrinkPotion } from "./combat.js";
import { loadGameData } from "./dataLoader.js";
import { applyLootToInventory, grantCurrency } from "./filter.js";
import { createForgeController } from "./forge.js";
import { rollTreasureClass } from "./loot.js";
import {
  GAME_STATES,
  applyLevelUpChoice,
  computeHeroStats,
  createAppState,
  createInitialPersistentState,
  createRunState,
  getNextStageId,
  transitionState,
} from "./state.js";
import { clearSave, importSaveJson, loadGame, saveGame } from "./storage.js";
import { createUIController } from "./ui.js";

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
  const audio = createAudioEngine(persistent.audio || data.vessels.audioDefaults);
  const appState = createAppState(persistent, data);
  appState.selectedGearItemId = null;

  // 非阻塞預載所有美術資源（大多數數百 KB 內秒完成）
  const preloadPromise = assets.preloadAll(data);

  const canvas = document.getElementById("game-canvas");
  const forge = createForgeController();
  const bot = createBotController();
  const combat = new CombatEngine(canvas, data, assets, audio);

  let ui;

  // 首次點擊或按鍵解鎖 Web Audio
  const unlockOnce = () => audio.unlock();
  window.addEventListener("pointerdown", unlockOnce, { passive: true });
  window.addEventListener("keydown", unlockOnce, { passive: true });

  function persist() {
    saveGame(appState.persistent);
  }

  function recordLootEvent(label, rarity = null) {
    if (!appState.run) return;
    const cap = data.vessels.ui?.maxLootLogEntries || 30;
    appState.run.recentLoot.unshift({ label, rarity, ts: appState.run.elapsed });
    if (appState.run.recentLoot.length > cap) appState.run.recentLoot.pop();
  }

  function handleLootPickup(drop) {
    const run = appState.run;
    if (!run) return;
    if (drop.type === "gold") {
      const bonusMult = 1 + (run.heroStats?.goldGainPct || 0);
      const amt = Math.max(1, Math.round(drop.amount * bonusMult));
      grantCurrency(appState.persistent, "gold", amt);
      run.goldEarned += amt;
      run.currenciesEarned.gold = (run.currenciesEarned.gold || 0) + amt;
    } else if (drop.type === "currency") {
      grantCurrency(appState.persistent, drop.currencyId, drop.amount);
      run.currenciesEarned[drop.currencyId] = (run.currenciesEarned[drop.currencyId] || 0) + drop.amount;
      const cName = data.maps.currencies.get(drop.currencyId)?.name || drop.currencyId;
      recordLootEvent(`+${drop.amount} ${cName}`);
    } else if (drop.type === "potion") {
      run.potion.charges = Math.min(run.potion.maxCharges, run.potion.charges + (drop.charges || 1));
      audio.playPotion();
      recordLootEvent("藥水補充 +1");
    } else if (drop.type === "equipment" && drop.item) {
      const outcome = applyLootToInventory(appState.persistent, drop.item, data);
      audio.playLootDrop(drop.item.rarity);
      if (outcome.action === "kept") {
        run.itemsKept += 1;
        if (drop.item.rarity === "mythic") {
          run.mythicsFound += 1;
          ui.showMythicBanner(drop.item);
        }
        recordLootEvent(`保留：${drop.item.name}`, drop.item.rarity);
      } else {
        run.itemsSalvaged += 1;
        for (const [cid, amt] of Object.entries(outcome.yields || {})) {
          run.currenciesEarned[cid] = (run.currenciesEarned[cid] || 0) + amt;
        }
        recordLootEvent(`拆解：${drop.item.name}`, drop.item.rarity);
      }
      persist();
    }
  }

  function startRun(stageId = appState.persistent.selectedStageId) {
    audio.unlock();
    const chosenId = data.maps.stages.has(stageId) ? stageId : data.maps.stageOrder[0].id;
    appState.persistent.selectedStageId = chosenId;
    appState.persistent.stats.runsStarted = (appState.persistent.stats.runsStarted || 0) + 1;
    appState.run = createRunState(appState.persistent, chosenId, data);
    bot.resetTimers();
    forge.cancelPending();
    transitionState(appState, GAME_STATES.PLAYING);
    persist();
    ui.renderAll(true);
  }

  function finishStageClear() {
    const run = appState.run;
    if (!run) return;
    if (!appState.persistent.clearedStageIds.includes(run.stageId)) {
      appState.persistent.clearedStageIds.push(run.stageId);
    }
    const nextId = getNextStageId(run.stageId, data);
    if (nextId && !appState.persistent.unlockedStageIds.includes(nextId)) {
      appState.persistent.unlockedStageIds.push(nextId);
    }
    appState.persistent.stats.runsCleared = (appState.persistent.stats.runsCleared || 0) + 1;

    const clearDrops = rollTreasureClass(run.stage.clearTcId, { ilvl: run.stage.ilvl, magicFind: run.heroStats.magicFind }, data);
    for (const drop of clearDrops) {
      handleLootPickup(drop);
    }

    transitionState(appState, GAME_STATES.STAGE_CLEAR);
    persist();
    ui.renderAll(true);
  }

  function finishGameOver() {
    transitionState(appState, GAME_STATES.GAME_OVER);
    persist();
    ui.renderAll(true);
  }

  function selectLevelUp(index) {
    const run = appState.run;
    if (!run || appState.state !== GAME_STATES.LEVEL_UP) return;
    const choice = run.levelUpChoices[index];
    if (!choice) return;
    applyLevelUpChoice(appState.persistent, run, choice, data);
    run.levelUpChoices = [];
    transitionState(appState, GAME_STATES.PLAYING);
    ui.renderAll(true);
  }

  function autoNextStage() {
    const run = appState.run;
    if (!run) return;
    const nextId = getNextStageId(run.stageId, data);
    if (nextId) startRun(nextId);
    else if (appState.persistent.bot.repeatCurrentStage) startRun(run.stageId);
    else {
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
    onStartRun: () => startRun(),
    onGoTown: () => {
      forge.cancelPending();
      transitionState(appState, GAME_STATES.TOWN);
      persist();
      ui.renderAll(true);
    },
    onBackTitle: () => {
      forge.cancelPending();
      appState.run = null;
      transitionState(appState, GAME_STATES.TITLE);
      ui.renderAll(true);
    },
    onDrinkPotion: () => {
      if (tryDrinkPotion(appState, audio)) ui.renderAll(false);
    },
    onSelectLevelUp: (idx) => selectLevelUp(idx),
    onNextStage: () => autoNextStage(),
    onRestartStage: () => startRun(appState.run?.stageId || appState.persistent.selectedStageId),
    onToggleBot: () => {
      audio.unlock();
      appState.persistent.bot.enabled = !appState.persistent.bot.enabled;
      bot.resetTimers();
      persist();
      ui.updateFabVisual();
      ui.showToast(appState.persistent.bot.enabled ? "原生掛機已開啟（手動輸入優先）" : "原生掛機已關閉", "info");
    },
    onToggleMute: () => {
      audio.unlock();
      const next = !audio.isMuted();
      audio.setMuted(next);
      appState.persistent.audio.muted = next;
      persist();
      ui.renderAll(false);
      ui.showToast(next ? "音效已靜音" : "音效已開啟", "info");
    },
    onSetVolume: (vol) => {
      audio.unlock();
      audio.setVolume(vol);
      appState.persistent.audio.volume = vol;
      persist();
    },
    onSave: () => persist(),
    onStatsChanged: () => recalculateStats(),
    onImportSave: (rawText) => {
      const res = importSaveJson(rawText, data);
      if (res.ok) {
        appState.persistent = res.persistent;
        audio.setMuted(appState.persistent.audio.muted);
        audio.setVolume(appState.persistent.audio.volume);
        forge.cancelPending();
        bot.resetTimers();
        persist();
        recalculateStats();
      }
      return res;
    },
    onResetSave: () => {
      clearSave();
      appState.persistent = createInitialPersistentState(data);
      appState.run = null;
      audio.setMuted(appState.persistent.audio.muted);
      audio.setVolume(appState.persistent.audio.volume);
      forge.cancelPending();
      bot.resetTimers();
      persist();
      transitionState(appState, GAME_STATES.TITLE);
    },
  };

  combat.setPotionCallback(() => {
    if (appState.state === GAME_STATES.PLAYING) handlers.onDrinkPotion();
  });

  ui = createUIController(appState, forge, bot, audio, handlers);
  await Promise.race([preloadPromise, new Promise((r) => setTimeout(r, 2500))]);
  ui.renderAll(true);

  const bootLoading = document.getElementById("boot-loading");
  if (bootLoading) bootLoading.remove();

  // 唯讀除錯檢視介面
  window.__MVS_DEBUG__ = {
    getState: () => appState.state,
    getAssets: () => assets.getSummary(),
    getRunSummary: () =>
      appState.run
        ? {
            stageId: appState.run.stageId,
            elapsed: appState.run.elapsed,
            kills: appState.run.kills,
            elitesKilled: appState.run.elitesKilled,
            goblinsKilled: appState.run.goblinsKilled,
            shrinesUsed: appState.run.shrinesUsed,
            hp: appState.run.player.hp,
            skills: appState.run.skills.length,
          }
        : null,
  };

  let lastTs = performance.now();
  function frame(ts) {
    const rawDt = (ts - lastTs) / 1000;
    lastTs = ts;
    const safeDt = Math.min(data.vessels.combatRules.maxFrameDt, Math.max(0, rawDt));

    const botMove = bot.update(appState, safeDt, {
      drinkPotion: () => tryDrinkPotion(appState, audio),
      selectLevelUp: (idx) => selectLevelUp(idx),
      autoNextStage: () => autoNextStage(),
      restartCurrentStage: () => startRun(appState.run?.stageId || appState.persistent.selectedStageId),
    });

    combat.update(appState, safeDt, botMove, {
      onLevelUp: () => {
        transitionState(appState, GAME_STATES.LEVEL_UP);
        ui.renderAll(true);
      },
      onStageClear: () => finishStageClear(),
      onGameOver: () => finishGameOver(),
      onLootPickup: (drop) => handleLootPickup(drop),
      onBossSpawn: (boss) => ui.showToast(`首領降臨：${boss.name}！`, "warn"),
      onBossDefeated: (boss) => ui.showToast(`擊敗首領：${boss.name}！`, "mythic"),
      onEventNotice: (msg, tone) => ui.showToast(msg, tone || "info"),
    });

    combat.render(appState);
    ui.tick(ts);
    requestAnimationFrame(frame);
  }

  requestAnimationFrame(frame);
}

bootstrap();
