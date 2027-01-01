/**
 * 共用離線挑戰天梯異常檢查模組（前端預檢 ＋ Cloud Run 後端權威複驗）
 * - 純 JS、零瀏覽器/Node 專屬依賴
 * - 雙軌判定：
 *   1. 硬拒絕（hardErrors → "rejected"）：違法裝備/詞綴、超點、跨神系/未知技能、
 *      使用掛機（botUsed）、存檔篡改（tamperDetected）、跳波低總傷、變速齒輪（牆鐘偏差）
 *   2. 軟標記（softFlags → "pending_review"）：結構與流程合法，但觸及極端 DPS／單發傷／極速邊界
 */

import { getCharacterBonusSkillPoints } from "./quests.js";
import { computeHeroStats, estimateHeroDpsSummary, getMaxActiveSkillSlots } from "./state.js";

export const LADDER_RULES_VERSION = "2.1.0";

const validStatBoundsCache = new WeakMap();
const charmBoundsCache = new WeakMap();

const SWARM_AOE_MULT = Object.freeze({
  burst: 18,
  domain: 20,
  orbit: 10,
  channel: 12,
  projectile: 8,
  dash_strike: 12,
  tether: 6,
  minion: 4,
  buff: 12,
});

function expandBound(bounds, stat, lo, hi) {
  if (typeof stat !== "string" || !stat) return;
  const nLo = Number(lo);
  const nHi = Number(hi);
  if (!Number.isFinite(nLo) && !Number.isFinite(nHi)) return;
  const vLo = Number.isFinite(nLo) ? nLo : nHi;
  const vHi = Number.isFinite(nHi) ? nHi : nLo;
  const minV = Math.min(vLo, vHi);
  const maxV = Math.max(vLo, vHi);
  const cur = bounds.get(stat);
  if (!cur) bounds.set(stat, { min: minV, max: maxV });
  else {
    cur.min = Math.min(cur.min, minV);
    cur.max = Math.max(cur.max, maxV);
  }
}

function getItemStatBounds(data) {
  if (data && typeof data === "object" && validStatBoundsCache.has(data)) {
    return validStatBoundsCache.get(data);
  }
  const bounds = new Map();
  const scan = (list) => {
    for (const af of list || []) {
      if (!af) continue;
      if (Number.isFinite(Number(af.min)) || Number.isFinite(Number(af.max))) {
        expandBound(bounds, af.stat, af.min ?? af.max, af.max ?? af.min);
      } else if (Number.isFinite(Number(af.value))) {
        expandBound(bounds, af.stat, af.value, af.value);
      }
    }
  };
  scan(data?.affixes?.prefixes);
  scan(data?.affixes?.suffixes);
  scan(data?.affixes?.hellforgeCorruptions);
  for (const base of data?.bases?.bases || []) {
    if (base?.implicit) {
      expandBound(bounds, base.implicit.stat, base.implicit.min ?? base.implicit.value, base.implicit.max ?? base.implicit.value);
    }
  }
  for (const m of data?.mythics?.mythics || []) scan(m?.fixedAffixes);
  for (const s of data?.sets?.equipmentSets || []) {
    for (const p of s?.pieces || []) scan(p?.fixedAffixes);
  }
  for (const st of data?.forgeRules?.craftStyles || []) scan(st?.fixedAffixes);
  for (const rw of data?.runewords?.runewords || []) scan(rw?.affixes);
  const tr = data?.runewords?.triggerRules;
  if (tr?.b1PantheonGuarantee) {
    const skBonus = tr.b1PantheonGuarantee.skillLevelBonus ?? 1;
    for (const p of data?.pantheons?.pantheons || []) {
      if (p?.skillLevelStat) expandBound(bounds, p.skillLevelStat, 0, skBonus);
    }
    expandBound(bounds, "damagePct", 0, tr.b1PantheonGuarantee.fallbackDamagePct ?? 0.14);
  }
  scan(tr?.b2BonusAffixes);
  // 預留超強 / 虛質 / 神火淬鍊波動倍率之基礎邊界
  for (const r of data?.runes?.runes || []) {
    if (r?.slotEffects) {
      for (const eff of Object.values(r.slotEffects)) {
        if (eff?.stat) expandBound(bounds, eff.stat, eff.value, eff.value);
      }
    }
  }
  if (data && typeof data === "object") validStatBoundsCache.set(data, bounds);
  return bounds;
}

function getCharmStatBounds(data) {
  if (data && typeof data === "object" && charmBoundsCache.has(data)) {
    return charmBoundsCache.get(data);
  }
  const bounds = new Map();
  const scan = (list) => {
    for (const af of list || []) {
      if (!af) continue;
      if (Number.isFinite(Number(af.min)) || Number.isFinite(Number(af.max))) {
        expandBound(bounds, af.stat, af.min ?? af.max, af.max ?? af.min);
      } else if (Number.isFinite(Number(af.value))) {
        expandBound(bounds, af.stat, af.value, af.value);
      }
    }
  };
  scan(data?.charms?.prefixes);
  scan(data?.charms?.suffixes);
  for (const sc of data?.charms?.starterCharms || []) scan(sc?.affixes);
  if (data && typeof data === "object") charmBoundsCache.set(data, bounds);
  return bounds;
}

function isStatWithinBounds(stat, value, bounds, maxMult = 1.08, padExtra = 0) {
  const num = Number(value);
  if (!Number.isFinite(num)) return false;
  const b = bounds.get(stat);
  if (!b) return false;
  const lo = b.min >= 0 ? Math.min(0, b.min) : b.min * maxMult - Math.abs(padExtra || 0.05);
  const hi = b.max >= 0 ? b.max * maxMult + (b.max <= 1 ? 0.05 : 2) + padExtra : b.max;
  return num >= lo - 0.05 && num <= hi + 0.05;
}

function isSlotCompatible(itemSlot, targetSlot) {
  if (itemSlot === targetSlot) return true;
  if (itemSlot === "ring" && (targetSlot === "ring1" || targetSlot === "ring2")) return true;
  return false;
}

export function buildLadderSubmissionPayload(persistent, char, run, data) {
  if (!run || !char) return null;
  const summary = run.summary || {};
  const snapshot = summary.buildSnapshot || run.buildSnapshot || {};
  const finalSkills = Array.isArray(run.skills)
    ? run.skills
        .filter((s) => s && s.id)
        .map((s) => ({
          id: s.id,
          level: Math.max(1, Math.round(Number(s.level) || 1)),
          runBonusLevel: Math.max(0, Math.round(Number(s.runBonusLevel) || 0)),
        }))
    : [];

  return {
    rulesVersion: LADDER_RULES_VERSION,
    runId: String(summary.runId || run.runId || ""),
    outcome: String(summary.outcome || "CLEARED"),
    mode: String(summary.mode || run.mode || "fear"),
    fearTier: Math.round(Number(summary.fearTier || run.fearTier || 0)),
    stageId: String(summary.stageId || run.stageId || ""),
    elapsedSec: Number(summary.elapsedSec ?? run.elapsed ?? 0),
    clearTimeMs: Math.round(Number(summary.clearTimeMs ?? Math.round((run.elapsed || 0) * 1000))),
    activeWallMs: Math.round(Number(summary.activeWallMs || 0)),
    pausedDurationMs: Math.round(Number(summary.pausedDurationMs || run.pausedDurationMs || 0)),
    startedAtMs: Math.round(Number(summary.startedAtMs || Date.now())),
    finishedAtMs: Math.round(Number(summary.finishedAtMs || Date.now())),
    botUsed: Boolean(summary.botUsed || run.telemetry?.botUsed),
    tamperDetected: Boolean(summary.tamperDetected || persistent?.tamperDetected || persistent?.integrityStatus === "tampered"),
    kills: Math.round(Number(summary.kills ?? run.kills ?? 0)),
    elitesKilled: Math.round(Number(summary.elitesKilled ?? run.elitesKilled ?? 0)),
    miniBossesKilled: Math.round(Number(summary.miniBossesKilled ?? run.miniBossesKilled ?? 0)),
    damageDealt: Math.round(Number(summary.damageDealt ?? run.damageDealt ?? 0)),
    maxSingleHit: Math.round(Number(summary.maxSingleHit ?? run.maxSingleHit ?? 0)),
    avgDps: Math.round(Number(summary.avgDps || 0)),
    peakDps: Math.round(Number(summary.peakDps || 0)),
    topDamageSources: Array.isArray(summary.topDamageSources) ? summary.topDamageSources.slice(0, 12) : [],
    waveMarks: Array.isArray(summary.waveMarks) ? summary.waveMarks.slice(0, 32) : [],
    bossKills: Array.isArray(summary.bossKills) ? summary.bossKills.slice(0, 24) : [],
    dropTriggers: summary.dropTriggers && typeof summary.dropTriggers === "object" ? { ...summary.dropTriggers } : {},
    buildSnapshot: {
      ...snapshot,
      charId: snapshot.charId || char.id || "char_unknown",
      charName: String(snapshot.charName || char.name || "無名導體").slice(0, 40),
      pantheonId: snapshot.pantheonId || char.pantheonId || "norse",
      bloodlineId: snapshot.bloodlineId || char.bloodlineId || "frostborn",
      level: Math.max(1, Math.round(Number(snapshot.level || char.level || 1))),
      finalSkills,
    },
  };
}

export function validateLadderSubmission(submission, data) {
  const hardErrors = [];
  const softFlags = [];
  const reject = (msg) => hardErrors.push(msg);
  const flag = (msg) => softFlags.push(msg);

  if (!submission || typeof submission !== "object") {
    return { verdict: "rejected", hardErrors: ["提交資料格式無效"], softFlags: [], metrics: null };
  }
  const snap = submission.buildSnapshot;
  if (!snap || typeof snap !== "object") {
    return { verdict: "rejected", hardErrors: ["缺少通關配裝快照"], softFlags: [], metrics: null };
  }

  // 1. 基本資格與模式
  if (submission.mode !== "fear") reject("僅限恐懼領域模式可登上天梯");
  if (submission.outcome !== "CLEARED") reject("僅限通關紀錄可上傳天梯");
  const fearTier = Number(submission.fearTier);
  if (!Number.isInteger(fearTier) || fearTier < 1 || fearTier > 500) reject("恐懼層數超出合法範圍 (T1–T500)");
  if (typeof submission.runId !== "string" || submission.runId.trim().length < 4 || submission.runId.length > 128) {
    reject("缺少有效場次識別碼 (runId)");
  }

  // 2. 掛機與存檔篡改硬擋
  if (submission.botUsed === true) reject("偵測到使用開發者掛機，無法參與天梯");
  if (submission.tamperDetected === true) reject("離線存檔完整性校驗未通過（疑似外部修改）");

  // 3. 角色、神系、血脈、等級
  const pantheonId = String(snap.pantheonId || "");
  const bloodlineId = String(snap.bloodlineId || "");
  if (!data?.maps?.pantheons?.has(pantheonId)) reject(`未知神系：${pantheonId}`);
  if (!data?.maps?.bloodlines?.has(bloodlineId)) reject(`未知血脈：${bloodlineId}`);

  const maxCharLv = data?.vessels?.characterProgression?.maxCharacterLevel ?? 99;
  const level = Number(snap.level);
  if (!Number.isInteger(level) || level < 1 || level > maxCharLv) {
    reject(`角色等級異常：${snap.level}`);
  }

  // 4. 任務與神格點數檢查
  const claimedQuestIds = Array.isArray(snap.claimedQuestIds) ? snap.claimedQuestIds : [];
  const validClaimedQuests = claimedQuestIds.filter((qid) => data?.maps?.questsById?.has(qid));
  const safeLevel = Number.isInteger(level) ? level : 1;
  const maxStatBudget = Math.max(5, safeLevel * 5);
  const rawAttrs = snap.attributes && typeof snap.attributes === "object" ? snap.attributes : null;
  const cleanAttrs = { str: 0, dex: 0, vit: 0, fth: 0 };
  if (rawAttrs) {
    let spentAttrs = 0;
    for (const k of ["str", "dex", "vit", "fth"]) {
      const val = Number(rawAttrs[k] ?? 0);
      if (!Number.isInteger(val) || val < 0 || val > maxStatBudget) {
        reject(`角色素質點異常：${k}=${rawAttrs[k]}`);
      } else {
        cleanAttrs[k] = val;
        spentAttrs += val;
      }
    }
    if (spentAttrs > maxStatBudget) {
      reject(`角色素質點數超點 (${spentAttrs}/${maxStatBudget})`);
    }
  }
  const syntheticChar = {
    id: snap.charId || "syn",
    name: snap.charName || "",
    pantheonId,
    bloodlineId,
    level: safeLevel,
    attributes: cleanAttrs,
    unspentStatPoints: Math.max(0, maxStatBudget - (cleanAttrs.str + cleanAttrs.dex + cleanAttrs.vit + cleanAttrs.fth)),
    claimedQuestIds: validClaimedQuests,
    unlockedDifficulties: Array.isArray(snap.unlockedDifficulties) ? snap.unlockedDifficulties : ["mortal"],
    fearRealm: { unlocked: true, highestClearedTier: Math.max(0, Number(snap.fearHighestClearedTier) || 0) },
    treeRanks: snap.treeRanks && typeof snap.treeRanks === "object" ? snap.treeRanks : {},
    activeSkillIds: Array.isArray(snap.activeSkillIds) ? snap.activeSkillIds : [],
    equipped: {},
    charmBox: [],
    merc: { modelId: snap.mercModelId || null, dead: false, equipped: {} },
  };

  // 5. 祭壇等級檢查
  const cleanAltarRanks = {};
  if (snap.altarRanks && typeof snap.altarRanks === "object") {
    const upMap = new Map((data?.vessels?.altarUpgrades || []).map((u) => [u.id, u]));
    for (const [aid, rawRank] of Object.entries(snap.altarRanks)) {
      const up = upMap.get(aid);
      if (!up) {
        reject(`未知祭壇強化項目：${aid}`);
        continue;
      }
      const r = Number(rawRank);
      if (!Number.isInteger(r) || r < 0 || r > (up.maxRank || 20)) {
        reject(`祭壇強化等級異常：${aid}=${rawRank}`);
        continue;
      }
      cleanAltarRanks[aid] = r;
    }
  }

  // 6. 技能樹與主動技能欄檢查
  const maxBaseRank = data?.vessels?.characterProgression?.maxNodeBaseRank ?? 20;
  let totalSpentPoints = 0;
  for (const [sid, rawRank] of Object.entries(syntheticChar.treeRanks)) {
    const sDef = data?.maps?.skills?.get(sid);
    if (!sDef) {
      reject(`技能樹包含未知技能：${sid}`);
      continue;
    }
    if (sDef.pantheon !== pantheonId) {
      reject(`技能樹包含跨神系技能：${sid}`);
      continue;
    }
    const r = Number(rawRank);
    const cap = sDef.maxBaseRank || sDef.maxRank || maxBaseRank;
    if (!Number.isInteger(r) || r < 0 || r > cap) {
      reject(`技能等級超出上限：${sDef.name || sid} (${rawRank}/${cap})`);
      continue;
    }
    totalSpentPoints += r;
  }
  const bonusPts = getCharacterBonusSkillPoints(syntheticChar, data);
  const maxAllowedPoints = Math.max(1, (syntheticChar.level || 1) + bonusPts);
  if (totalSpentPoints > maxAllowedPoints) {
    reject(`神格點數超點 (${totalSpentPoints}/${maxAllowedPoints})`);
  }

  const maxSlots = getMaxActiveSkillSlots(syntheticChar, data);
  const activeSeen = new Set();
  for (const sid of syntheticChar.activeSkillIds) {
    if (activeSeen.has(sid)) {
      reject(`主動技能列重複：${sid}`);
      continue;
    }
    activeSeen.add(sid);
    const sDef = data?.maps?.skills?.get(sid);
    if (!sDef || sDef.pantheon !== pantheonId) {
      reject(`主動技能不合法：${sid}`);
    }
  }
  if (syntheticChar.activeSkillIds.length > maxSlots) {
    reject(`主動技能數量超過欄位上限 (${syntheticChar.activeSkillIds.length}/${maxSlots})`);
  }

  // 7. 局內最終技能（供 DPS 估值與來源核對）
  const maxInRunBonus = data?.vessels?.characterProgression?.maxInRunBonusLevel ?? 6;
  const finalSkillIds = new Set();
  const finalSkills = Array.isArray(snap.finalSkills) ? snap.finalSkills : [];
  for (const fs of finalSkills) {
    const sDef = fs?.id ? data?.maps?.skills?.get(fs.id) : null;
    if (!sDef) {
      reject(`結算技能不存在：${fs?.id}`);
      continue;
    }
    if (sDef.pantheon !== pantheonId) {
      reject(`結算技能跨神系異常：${sDef.name || fs.id}`);
      continue;
    }
    const rBonus = Number(fs.runBonusLevel || 0);
    if (!Number.isFinite(rBonus) || rBonus < 0 || rBonus > maxInRunBonus + 1) {
      reject(`局內技能加成異常：${sDef.name || fs.id} (+${rBonus})`);
      continue;
    }
    finalSkillIds.add(fs.id);
  }

  // 8. 10 格裝備與詞綴上限檢查
  const itemBounds = getItemStatBounds(data);
  const rawEq = snap.equipped && typeof snap.equipped === "object" ? snap.equipped : {};
  for (const [slotKey, item] of Object.entries(rawEq)) {
    if (!item) continue;
    if (!data?.maps?.slots?.has(slotKey)) {
      reject(`未知裝備欄位：${slotKey}`);
      continue;
    }
    const base = data?.maps?.bases?.get(item.baseId);
    if (!base) {
      reject(`裝備底材無效：${item.baseId}`);
      continue;
    }
    if (!isSlotCompatible(base.slot, slotKey)) {
      reject(`裝備部位不符：${item.name || item.baseId} → ${slotKey}`);
      continue;
    }
    const ilvl = Number(item.ilvl);
    if (!Number.isFinite(ilvl) || ilvl < 1 || ilvl > 120) {
      reject(`裝備 iLvl 異常：${item.name || item.baseId} (${item.ilvl})`);
    }
    const reqLv = Number(item.reqLevel || 1);
    if (reqLv > (syntheticChar.level || 1) + 2) {
      reject(`穿戴超過角色等級需求裝備：${item.name || item.baseId} (需 Lv.${reqLv})`);
    }
    const validRarities = new Set(["normal", "magic", "rare", "set", "mythic", "runecraft", "crafted", "runeword"]);
    if (!validRarities.has(item.rarity)) {
      reject(`裝備品質無效：${item.rarity}`);
    }
    const sockets = Math.max(0, Math.round(Number(item.sockets) || 0));
    const maxSoc = Math.max(base.maxSockets || 0, Math.round(Number(item.maxSockets) || 0), 6);
    if (sockets > maxSoc) {
      reject(`裝備孔數超標：${item.name || item.baseId} (${sockets}/${maxSoc})`);
    }
    const sRunes = Array.isArray(item.socketedRunes) ? item.socketedRunes : [];
    if (sRunes.length > sockets) {
      reject(`鑲嵌符文超過孔數：${item.name || item.baseId}`);
    }
    for (const rid of sRunes) {
      if (!data?.maps?.runes?.has(rid)) {
        reject(`鑲嵌未知符文：${rid}`);
      }
    }
    if (item.mythicId && !data?.maps?.mythics?.has(item.mythicId)) {
      reject(`未知暗金神話 ID：${item.mythicId}`);
    }
    if (item.setPieceId && !data?.maps?.setPiecesById?.has(item.setPieceId)) {
      reject(`未知套裝部件 ID：${item.setPieceId}`);
    }
    if (item.runewordId && !data?.maps?.runewords?.has(item.runewordId)) {
      reject(`未知符文之語 ID：${item.runewordId}`);
    }

    // 詞綴數值上限檢查（預留超強/虛質/神火浮動寬容係數）
    const mult = 1.08 * (item.ethereal ? 1.55 : 1.0) * (item.superior ? 1.0 + Math.min(0.25, Number(item.superiorPct) || 0.15) : 1.0);
    const checkAffixList = [];
    if (item.implicit?.stat) checkAffixList.push({ src: "固有", ...item.implicit, mult });
    for (const af of item.affixes || []) {
      if (af?.stat) checkAffixList.push({ src: "詞綴", ...af, mult: 1.08 });
    }
    if (item.corruption?.stat) {
      checkAffixList.push({ src: "侵蝕", ...item.corruption, mult: 1.15 });
    }
    for (const af of checkAffixList) {
      if (!isStatWithinBounds(af.stat, af.value, itemBounds, af.mult, item.rarity === "runecraft" ? 0.04 : 0)) {
        reject(`裝備數值超標：${item.name || item.baseId} [${af.src} ${af.stat}=${af.value}]`);
      }
    }
    syntheticChar.equipped[slotKey] = item;
  }

  // 9. 咒符匣檢查（4x4 最多 16 格不重疊 + 合法詞綴）
  const charmBounds = getCharmStatBounds(data);
  const gridW = data?.charms?.gridWidth ?? 4;
  const gridH = data?.charms?.gridHeight ?? 4;
  const occupied = new Set();
  for (const entry of Array.isArray(snap.charmBox) ? snap.charmBox : []) {
    const c = entry?.charm;
    if (!c) continue;
    const x = Math.round(Number(entry.x) || 0);
    const y = Math.round(Number(entry.y) || 0);
    const w = Math.max(1, Math.round(Number(entry.w) || 1));
    const h = Math.max(1, Math.round(Number(entry.h) || 1));
    if (x < 0 || y < 0 || x + w > gridW || y + h > gridH) {
      reject(`咒符位置超出 ${gridW}×${gridH} 咒符匣`);
      continue;
    }
    for (let dx = 0; dx < w; dx++) {
      for (let dy = 0; dy < h; dy++) {
        const key = `${x + dx},${y + dy}`;
        if (occupied.has(key)) reject("咒符匣出現重疊異常");
        occupied.add(key);
      }
    }
    const shapeDef = (data?.charms?.shapes || []).find(
      (s) => (s.w === w && s.h === h) || (s.w === h && s.h === w)
    );
    const maxCharmScale = (shapeDef?.scale || 2.6) * (1 + 98 * 0.045) * 1.08;
    for (const af of c.affixes || []) {
      if (!af?.stat) continue;
      if (!isStatWithinBounds(af.stat, af.value, charmBounds, maxCharmScale, 0.02)) {
        reject(`咒符詞綴數值超標：${c.name || "咒符"} [${af.stat}=${af.value}]`);
      }
    }
    syntheticChar.charmBox.push(entry);
  }

  // 10. 傷害來源檢查（禁出現未知或跨神系技能）
  for (const src of Array.isArray(submission.topDamageSources) ? submission.topDamageSources : []) {
    if (src?.kind !== "skill") continue;
    const sDef = data?.maps?.skills?.get(src.key);
    if (!sDef) {
      reject(`傷害來源出現未知技能：${src.key}`);
      continue;
    }
    if (sDef.pantheon !== pantheonId) {
      reject(`傷害來源出現跨神系技能：${sDef.name || src.key}`);
      continue;
    }
    const ownedInTree = (syntheticChar.treeRanks[src.key] || 0) >= 1;
    const ownedInRun = finalSkillIds.has(src.key);
    if (finalSkillIds.size > 0 && !ownedInTree && !ownedInRun) {
      reject(`傷害來源出現未解鎖技能：${sDef.name || src.key}`);
    }
  }

  // 11. 波次 / 擊殺 / 總傷下限（防跳波、秒殺）
  const kills = Math.round(Number(submission.kills) || 0);
  if (kills < 900) reject(`擊殺數低於恐懼領域通關下限 (${kills} < 900)`);
  const bossKills = Array.isArray(submission.bossKills) ? submission.bossKills : [];
  if (bossKills.length < 1) reject("缺少首領擊殺紀錄");

  const fr = data?.realms?.fearRealm || {};
  const jd = data?.maps?.difficulties?.get("judgment") || { hpMult: 6.5 };
  const waveCounts = Array.isArray(fr.waveCounts) && fr.waveCounts.length > 0 ? fr.waveCounts : [280, 290, 300, 300, 310, 310, 320, 330];
  const totalMobCount = waveCounts.reduce((s, n) => s + (Number(n) || 0), 0);
  const tExp = Math.max(0, (Number.isInteger(fearTier) ? fearTier : 1) - 1);
  const baseEnemyScale = (jd.hpMult || 6.5) * 1.42 * Math.pow(fr.hpGrowthPerTier || 1.22, tExp);
  const minExpectedHpPool = Math.round((totalMobCount * 42 * 0.65 + 1650) * baseEnemyScale);
  const damageDealt = Math.round(Number(submission.damageDealt) || 0);
  if (damageDealt < minExpectedHpPool * 0.5) {
    reject(`本場總傷害低於 T${fearTier} 怪物總血量下限`);
  }

  // 12. 牆鐘耗時比對（防變速齒輪）
  const elapsedSec = Number(submission.elapsedSec || 0);
  const activeWallMs = Number(submission.activeWallMs || 0);
  if (!Number.isFinite(elapsedSec) || elapsedSec < 12) {
    reject(`通關耗時過短異常 (${elapsedSec.toFixed(1)}s)`);
  } else if (activeWallMs > 0 && activeWallMs < elapsedSec * 1000 * 0.7) {
    reject(`實際經過時間與遊戲計時偏差過大（疑似變速）`);
  }

  // 13. 軟標記：理論 DPS 與極速邊界（僅在硬檢查全過時判斷）
  let swarmBaselineDps = 400;
  let estSingleTargetDps = 0;
  let maxExpectedSingleHit = 500;
  try {
    const syntheticPersistent = {
      characters: [syntheticChar],
      activeCharacterId: syntheticChar.id,
      shared: { altarRanks: cleanAltarRanks, currencies: {}, stash: [], runes: {}, charmBag: [] },
    };
    const syntheticRun = {
      mode: "fear",
      fearTier: Number.isInteger(fearTier) ? fearTier : 1,
      level: 15,
      pantheonId,
      shrineBuffs: [],
      domains: [],
      skillBuffs: [],
      skills:
        finalSkills.length > 0
          ? finalSkills.map((fs) => ({ id: fs.id, level: fs.level + fs.runBonusLevel }))
          : undefined,
      heroStats: null,
    };
    const heroStats = computeHeroStats(syntheticPersistent, syntheticRun, data);
    syntheticRun.heroStats = heroStats;
    const dpsEst = estimateHeroDpsSummary(syntheticPersistent, syntheticRun, data);
    estSingleTargetDps = dpsEst.totalEstimatedDps || 0;

    let weightedSum = 0;
    let bestHitBase = Math.max(80, Number(heroStats.weapon?.effectiveMaxDmg) || 0);
    const wepAvg = heroStats.weapon?.isBarehand ? 0 : (Number(heroStats.weapon?.avgDmg) || 0) * (1 + (heroStats.weaponDamagePct || 0));
    const dmgScale = 1 + (heroStats.damagePct || 0) + (heroStats.skillDamagePct || 0);
    for (const sk of dpsEst.skills || []) {
      const mult = SWARM_AOE_MULT[sk.pattern] || 10;
      weightedSum += (sk.estDps || 0) * mult;
      const sDef = data?.maps?.skills?.get(sk.id);
      const rawPerHit = Number(sDef?.base?.damage || 40) + Math.max(0, (sk.effectiveLevel || 1) - 1) * Number(sDef?.perLevel?.damage || 8) + wepAvg * 0.6;
      bestHitBase = Math.max(bestHitBase, rawPerHit * dmgScale);
    }
    swarmBaselineDps = Math.max(400, Math.round(weightedSum * 1.5), Math.round(estSingleTargetDps * 12));
    maxExpectedSingleHit = Math.max(
      800,
      Math.round(bestHitBase * Math.max(1.6, Number(heroStats.critDamage) || 1.6) * 3.0)
    );
  } catch {
    // 估值失敗時保守給高基準避免誤殺
    swarmBaselineDps = Math.max(50000, Number(submission.avgDps) || 50000);
    maxExpectedSingleHit = Math.max(50000, Number(submission.maxSingleHit) || 50000);
  }

  const avgDps = Math.max(0, Math.round(Number(submission.avgDps) || 0));
  const peakDps = Math.max(0, Math.round(Number(submission.peakDps) || 0));
  const maxSingleHit = Math.max(0, Math.round(Number(submission.maxSingleHit) || 0));

  if (hardErrors.length === 0) {
    if (avgDps > swarmBaselineDps * 6) {
      flag(`場均 DPS 超出理論寬容上限（>6×，${avgDps.toLocaleString()} / 基準 ${swarmBaselineDps.toLocaleString()}）`);
    }
    if (peakDps > swarmBaselineDps * 15) {
      flag(`峰值 DPS 超出理論寬容上限（>15×，${peakDps.toLocaleString()} / 基準 ${swarmBaselineDps.toLocaleString()}）`);
    }
    if (maxSingleHit > maxExpectedSingleHit * 4.5) {
      flag(`單發最高傷害觸及異常邊界（${maxSingleHit.toLocaleString()}）`);
    }
    if (elapsedSec < 30) {
      flag(`極速通關時間觸及異常邊界（${elapsedSec.toFixed(1)}s < 30s）`);
    }
  }

  const verdict = hardErrors.length > 0 ? "rejected" : softFlags.length > 0 ? "pending_review" : "approved";
  return {
    verdict,
    hardErrors,
    softFlags,
    metrics: {
      estSingleTargetDps,
      swarmBaselineDps,
      maxExpectedSingleHit,
      minExpectedHpPool,
      avgDps,
      peakDps,
      maxSingleHit,
      elapsedSec,
    },
  };
}
