/**
 * 主線與難度永久獎勵任務系統（v2.0 Phase 4E）：
 * - 單一角色獨立計算（3 難度 × 8 章 = 24 項 ＋ 恐懼 T1 初通 = 25 項）
 * - 自動偵測舊存檔已通關章節並亮起「可領取」
 * - 領獎一次性發放：神格點數、免費洗點券、神鑄滿孔鑿、永久屬性、通貨、符文、暗金禮匣、破免板
 */

import { createSunderCharm } from "./charms.js";
import { recordCodexDiscovery } from "./codex.js";
import { createMythicItem, sortInventoryItems, weightedPick } from "./loot.js";
import { grantRune } from "./runes.js";

const PANTHEON_PRIMARY_ELEMENT = Object.freeze({
  norse: "lightning",
  eastern: "physical",
  greek: "fire",
  egyptian: "physical",
  angelic: "holy",
  japanese: "shadow",
  indian: "holy",
  goetia: "shadow",
});

export function isQuestCompleted(char, quest, data) {
  if (!char || !quest?.condition) return false;
  const cond = quest.condition;
  if (cond.type === "stage_clear") {
    const diffId = cond.difficultyId || "mortal";
    const progCleared = char.difficultyProgress?.[diffId]?.clearedStageIds || [];
    if (progCleared.includes(cond.stageId)) return true;
    // 舊存檔凡塵相容
    if (diffId === "mortal" && Array.isArray(char.clearedStageIds) && char.clearedStageIds.includes(cond.stageId)) {
      return true;
    }
    return false;
  }
  if (cond.type === "fear_tier") {
    return (char.fearRealm?.highestClearedTier || 0) >= (cond.minTier || 1);
  }
  return false;
}

export function isQuestClaimed(char, questId) {
  return Boolean(Array.isArray(char?.claimedQuestIds) && char.claimedQuestIds.includes(questId));
}

export function getClaimableQuests(char, data) {
  if (!char || !data?.maps?.quests) return [];
  return data.maps.quests.filter((q) => isQuestCompleted(char, q, data) && !isQuestClaimed(char, q.id));
}

export function getCharacterBonusSkillPoints(char, data) {
  if (!char || !Array.isArray(char.claimedQuestIds) || !data?.maps?.questsById) return 0;
  let total = 0;
  const seen = new Set();
  for (const qid of char.claimedQuestIds) {
    if (seen.has(qid)) continue;
    seen.add(qid);
    const q = data.maps.questsById.get(qid);
    if (q?.rewards?.skillPoints) total += Math.round(Number(q.rewards.skillPoints) || 0);
  }
  return total;
}

export function getCharacterQuestBonuses(char, data) {
  const bonuses = {};
  if (!char || !Array.isArray(char.claimedQuestIds) || !data?.maps?.questsById) return bonuses;
  const seen = new Set();
  for (const qid of char.claimedQuestIds) {
    if (seen.has(qid)) continue;
    seen.add(qid);
    const q = data.maps.questsById.get(qid);
    if (!q?.rewards?.stats) continue;
    for (const [k, v] of Object.entries(q.rewards.stats)) {
      bonuses[k] = (bonuses[k] || 0) + (Number(v) || 0);
    }
  }
  return bonuses;
}

function pickRandomRuneByTier(tier, pantheonId, data, rng) {
  const all = (data.runes?.runes || []).filter((r) => (r.tier || 1) === tier);
  if (all.length === 0) return null;
  if (pantheonId && rng() < 0.35) {
    const own = all.find((r) => r.pantheon === pantheonId);
    if (own) return own;
  }
  return all[Math.floor(rng() * all.length)] || all[0];
}

export function claimQuestReward(persistent, char, questId, data, rng = Math.random) {
  if (!persistent?.shared || !char) return { ok: false, message: "找不到角色或共享倉庫。" };
  const quest = data.maps?.questsById?.get(questId);
  if (!quest) return { ok: false, message: "找不到指定任務。" };
  if (!Array.isArray(char.claimedQuestIds)) char.claimedQuestIds = [];
  if (isQuestClaimed(char, questId)) return { ok: false, message: "此任務獎勵已領取。" };
  if (!isQuestCompleted(char, quest, data)) return { ok: false, message: "尚未達成此任務條件。" };

  char.claimedQuestIds.push(questId);
  const shared = persistent.shared;
  const r = quest.rewards || {};
  const granted = {
    skillPoints: 0,
    freeRespecs: 0,
    socketPunches: 0,
    stats: {},
    currencies: {},
    runes: [],
    mythicItem: null,
    sunderCharm: null,
  };

  if (r.skillPoints) {
    const pts = Math.round(Number(r.skillPoints) || 0);
    char.unspentPoints = (char.unspentPoints || 0) + pts;
    granted.skillPoints = pts;
  }
  if (r.freeRespecs) {
    const cnt = Math.round(Number(r.freeRespecs) || 0);
    char.freeRespecs = (char.freeRespecs || 0) + cnt;
    granted.freeRespecs = cnt;
  }
  if (r.socketPunches) {
    const cnt = Math.round(Number(r.socketPunches) || 0);
    char.socketPunches = (char.socketPunches || 0) + cnt;
    granted.socketPunches = cnt;
  }
  if (r.stats) {
    granted.stats = { ...r.stats };
  }
  if (r.currencies) {
    if (!shared.currencies) shared.currencies = {};
    for (const [cid, amt] of Object.entries(r.currencies)) {
      const add = Math.max(0, Math.round(Number(amt) || 0));
      if (add > 0) {
        shared.currencies[cid] = (shared.currencies[cid] || 0) + add;
        granted.currencies[cid] = add;
      }
    }
  }
  if (Array.isArray(r.runes)) {
    for (const spec of r.runes) {
      const count = Math.max(1, Math.round(Number(spec.count) || 1));
      for (let i = 0; i < count; i++) {
        const picked = pickRandomRuneByTier(spec.tier || 1, char.pantheonId, data, rng);
        if (picked) {
          grantRune(persistent, picked.id, 1);
          recordCodexDiscovery(persistent, "runes", picked.id);
          granted.runes.push(picked);
        }
      }
    }
  }
  if (r.mythicBox) {
    const allowedTiers = new Set(r.mythicBox.tiers || ["normal", "exceptional"]);
    const pool = (data.maps.activeMythics || []).filter((m) => allowedTiers.has(m.mythicTier));
    const chosen = weightedPick(
      pool.length > 0 ? pool : data.maps.activeMythics,
      (m) => {
        const w = m.weight || 30;
        return m.pantheon && m.pantheon === char.pantheonId ? w * 2.2 : w;
      },
      rng
    );
    if (chosen) {
      const item = createMythicItem(chosen.id, r.mythicBox.ilvl || chosen.minIlvl || 1, data, {
        rng,
        identified: true,
      });
      if (!Array.isArray(char.bag)) char.bag = [];
      const bagCap = data.vessels?.characterProgression?.characterBagCapacity ?? 100;
      if (char.bag.length < bagCap) {
        char.bag.unshift(item);
        sortInventoryItems(char.bag, shared.inventorySortMode || "rarity", data);
      } else {
        if (!Array.isArray(shared.stash)) shared.stash = [];
        shared.stash.unshift(item);
        sortInventoryItems(shared.stash, shared.inventorySortMode || "rarity", data);
      }
      recordCodexDiscovery(persistent, "mythics", chosen.id);
      if (shared.stats) shared.stats.mythicsFound = (shared.stats.mythicsFound || 0) + 1;
      granted.mythicItem = item;
    }
  }
  if (r.sunderCharmTier) {
    const defs = data.charms?.sunderCharms?.definitions || [];
    const elements = defs.map((d) => d.element);
    let chosenEl = elements[Math.floor(rng() * elements.length)] || "physical";
    const pref = PANTHEON_PRIMARY_ELEMENT[char.pantheonId];
    if (pref && elements.includes(pref) && rng() < 0.35) chosenEl = pref;
    const sc = createSunderCharm(chosenEl, r.sunderCharmTier, data, { identified: true });
    if (sc) {
      if (!Array.isArray(shared.charmBag)) shared.charmBag = [];
      shared.charmBag.unshift(sc);
      if (shared.stats) shared.stats.charmsFound = (shared.stats.charmsFound || 0) + 1;
      granted.sunderCharm = sc;
    }
  }

  return {
    ok: true,
    quest,
    granted,
    message: `已領取任務「${quest.name}」（${quest.title}）獎勵：${quest.rewardSummary}！`,
  };
}
