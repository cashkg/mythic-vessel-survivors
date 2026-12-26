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
import { applyLootToInventory, grantCurrency, identifyAllInList } from "./filter.js";
import { createForgeController } from "./forge.js";
import { computeItemPower, identifyItem, rollTreasureClass } from "./loot.js";
import { convertRuneCrossPantheon, getTotalRuneCount, grantRune, socketRuneIntoItem, upgradeRune } from "./runes.js";
import {
  GAME_STATES,
  addCharacter,
  applyLevelUpChoice,
  computeHeroStats,
  createAppState,
  createInitialPersistentState,
  createRunState,
  deleteCharacter,
  getActiveCharacter,
  getInvestedActiveSkillIds,
  getNextStageId,
  investDivinityNode,
  moveItemBagToStash,
  moveItemStashToBag,
  respecDivinityTree,
  switchCharacter,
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
  const migratedNotice = Boolean(persistent.migratedFromV1);
  if (migratedNotice) {
    delete persistent.migratedFromV1;
    saveGame(persistent);
  }

  const audio = createAudioEngine(persistent.shared.audio || data.vessels.audioDefaults);
  const appState = createAppState(persistent, data);

  const preloadPromise = assets.preloadAll(data);

  const canvas = document.getElementById("game-canvas");
  const forge = createForgeController();
  const bot = createBotController();
  const combat = new CombatEngine(canvas, data, assets, audio);

  let ui;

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
        persist();
      }
    } else if (drop.type === "charm" && drop.charm) {
      const shared = appState.persistent.shared;
      const cap = data.charms?.charmBagCapacity ?? 40;
      if (shared.charmBag.length >= cap) {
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
        audio.playLootDrop("magic");
        recordLootEvent(`咒符：${drop.charm.identified === false ? `未鑑定 ${drop.charm.w}×${drop.charm.h}` : drop.charm.name}`, drop.charm.rarity);
      }
      persist();
    } else if (drop.type === "equipment" && drop.item) {
      const outcome = applyLootToInventory(appState.persistent, drop.item, data);
      audio.playLootDrop(drop.item.rarity);
      if (outcome.action === "kept") {
        run.itemsKept += 1;
        if (drop.item.identified === false) run.unidentifiedFound += 1;
        if (drop.item.rarity === "mythic") {
          run.mythicsFound += 1;
          if (drop.item.identified !== false && drop.item.mythicId) recordCodexDiscovery(appState.persistent, "mythics", drop.item.mythicId);
          ui.showMythicBanner(drop.item, "mythic");
        } else if (drop.item.rarity === "set") {
          run.setsFound += 1;
          if (drop.item.identified !== false && drop.item.setPieceId) recordCodexDiscovery(appState.persistent, "setPieces", drop.item.setPieceId);
          ui.showMythicBanner(drop.item, "set");
        }
        const disp = drop.item.identified === false ? `未鑑定${drop.item.baseName}` : drop.item.name;
        recordLootEvent(`保留：${disp}`, drop.item.rarity);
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

  function startRun(stageId) {
    audio.unlock();
    const char = getActiveCharacter(appState.persistent);
    if (!char) return;
    if (getInvestedActiveSkillIds(char, data).length === 0) {
      appState.drawerTab = "tree";
      appState.drawerOpen = true;
      ui.showToast("請先在「神格樹」投入至少 1 點主動神明再出擊！", "warn");
      ui.renderAll(true);
      return;
    }
    const chosenId = data.maps.stages.has(stageId)
      ? stageId
      : data.maps.stages.has(char.selectedStageId)
      ? char.selectedStageId
      : data.maps.stageOrder[0].id;
    char.selectedStageId = chosenId;
    appState.persistent.shared.stats.runsStarted = (appState.persistent.shared.stats.runsStarted || 0) + 1;
    appState.run = createRunState(appState.persistent, chosenId, data);
    bot.resetTimers();
    forge.cancelPending();
    transitionState(appState, GAME_STATES.PLAYING);
    persist();
    ui.renderAll(true);
  }

  function finishStageClear() {
    const run = appState.run;
    const char = getActiveCharacter(appState.persistent);
    if (!run || !char) return;
    if (!char.clearedStageIds.includes(run.stageId)) {
      char.clearedStageIds.push(run.stageId);
    }
    const nextId = getNextStageId(run.stageId, data);
    if (nextId && !char.unlockedStageIds.includes(nextId)) {
      char.unlockedStageIds.push(nextId);
    }
    appState.persistent.shared.stats.runsCleared = (appState.persistent.shared.stats.runsCleared || 0) + 1;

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
    else if (appState.persistent.shared.bot.repeatCurrentStage) startRun(run.stageId);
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
      appState.pendingDeleteCharId = null;
      transitionState(appState, GAME_STATES.TITLE);
      ui.renderAll(true);
    },
    onDrinkPotion: () => {
      if (tryDrinkPotion(appState, audio)) ui.renderAll(false);
    },
    onSelectLevelUp: (idx) => selectLevelUp(idx),
    onNextStage: () => autoNextStage(),
    onRestartStage: () => startRun(appState.run?.stageId || getActiveCharacter(appState.persistent)?.selectedStageId),
    onToggleBot: () => {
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
    onCreateCharacter: (bloodlineId, customName) => {
      const res = addCharacter(appState.persistent, bloodlineId, customName, data);
      if (res.ok) {
        appState.run = null;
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
    onIdentifyItem: (item) => {
      if (identifyItem(item)) {
        appState.persistent.shared.stats.itemsIdentified =
          (appState.persistent.shared.stats.itemsIdentified || 0) + 1;
        if (item.mythicId) recordCodexDiscovery(appState.persistent, "mythics", item.mythicId);
        if (item.setPieceId) recordCodexDiscovery(appState.persistent, "setPieces", item.setPieceId);
        audio.playIdentify();
        persist();
        return true;
      }
      return false;
    },
    onIdentifyAll: () => {
      const char = getActiveCharacter(appState.persistent);
      const list = appState.inventoryMode === "stash" ? appState.persistent.shared.stash : char?.bag || [];
      const res = identifyAllInList(list, appState.persistent);
      if (res.count > 0) {
        for (const it of res.items || []) {
          if (it.mythicId) recordCodexDiscovery(appState.persistent, "mythics", it.mythicId);
          if (it.setPieceId) recordCodexDiscovery(appState.persistent, "setPieces", it.setPieceId);
        }
        audio.playIdentify();
        persist();
      }
      return res;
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
    onSave: () => persist(),
    onStatsChanged: () => recalculateStats(),
    onImportSave: (rawText) => {
      const res = importSaveJson(rawText, data);
      if (res.ok) {
        appState.persistent = res.persistent;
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
      }
      return res;
    },
    onResetSave: () => {
      clearSave();
      appState.persistent = createInitialPersistentState(data);
      appState.run = null;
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

  ui = createUIController(appState, forge, bot, audio, handlers);
  await Promise.race([preloadPromise, new Promise((r) => setTimeout(r, 2500))]);
  ui.renderAll(true);

  if (migratedNotice) {
    ui.showToast("已自動將舊版 v1.0 存檔無痛遷移至 v2.0 共享倉庫！", "mythic");
  }

  const bootLoading = document.getElementById("boot-loading");
  if (bootLoading) bootLoading.remove();

  // 唯讀除錯檢視介面
  window.__MVS_DEBUG__ = {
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
    getRunSummary: () =>
      appState.run
        ? {
            stageId: appState.run.stageId,
            pantheonId: appState.run.pantheonId,
            elapsed: appState.run.elapsed,
            kills: appState.run.kills,
            elitesKilled: appState.run.elitesKilled,
            goblinsKilled: appState.run.goblinsKilled,
            shrinesUsed: appState.run.shrinesUsed,
            hp: appState.run.player.hp,
            skills: appState.run.skills.length,
            runesFound: appState.run.runesFound || 0,
            charmsFound: appState.run.charmsFound || 0,
            unidentifiedFound: appState.run.unidentifiedFound,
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
      restartCurrentStage: () => startRun(appState.run?.stageId || getActiveCharacter(appState.persistent)?.selectedStageId),
    });

    combat.update(appState, safeDt, botMove, {
      onLevelUp: () => {
        transitionState(appState, GAME_STATES.LEVEL_UP);
        ui.renderAll(true);
      },
      onCharLevelUp: (res) => {
        audio.playLevelUp();
        ui.showToast(`神格等級提升至 Lv.${res.newLevel}！獲得 +${res.levelsGained} 神格點數！`, "mythic");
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
