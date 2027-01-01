/**
 * D2-MPQ 風格資料載入器（v2.0）：統一載入 data/*.json 並建立索引表。
 * 所有路徑皆使用相對路徑，確保 GitHub Pages 子路徑可正常運作。
 */

export const DATA_FILES = Object.freeze({
  vessels: "vessels.json",
  pantheons: "pantheons.json",
  skills: "skills.json",
  bases: "bases.json",
  affixes: "affixes.json",
  mythics: "mythics.json",
  sets: "sets.json",
  treasure: "treasure.json",
  forgeRules: "forge_rules.json",
  realms: "realms.json",
  runes: "runes.json",
  runewords: "runewords.json",
  charms: "charms.json",
  mercenaries: "mercenaries.json",
  quests: "quests.json",
});

const REQUIRED_KEYS = Object.freeze({
  vessels: ["protagonist", "equipmentSlots", "progression", "potion", "combatRules", "botDefaults"],
  pantheons: ["pantheons"],
  skills: ["skills"],
  bases: ["bases"],
  affixes: ["statLabels", "prefixes", "suffixes", "hellforgeCorruptions"],
  mythics: ["mythics"],
  sets: ["resonances"],
  treasure: ["rarities", "treasureClasses", "defaultFilter"],
  forgeRules: ["currencies", "salvageYields", "recipes"],
  realms: ["enemies", "eliteConfig", "realms", "difficulties", "fearRealm"],
  runes: ["runes", "upgradeConfig"],
  runewords: ["triggerRules", "runewords"],
  charms: ["gridWidth", "gridHeight", "shapes", "prefixes", "suffixes"],
  mercenaries: ["equipSlots", "models"],
  quests: ["quests"],
});

export function buildDataMaps(raw) {
  for (const [dataset, keys] of Object.entries(REQUIRED_KEYS)) {
    const table = raw[dataset];
    if (!table || typeof table !== "object") {
      throw new Error(`缺少必要資料表：${DATA_FILES[dataset]}`);
    }
    for (const key of keys) {
      if (!(key in table)) {
        throw new Error(`資料表 ${DATA_FILES[dataset]} 缺少必要欄位：${key}`);
      }
    }
  }

  const pantheons = new Map();
  const activePantheons = [];
  const branchesByPantheon = new Map();
  const branchesById = new Map();
  for (const p of raw.pantheons.pantheons) {
    pantheons.set(p.id, p);
    if (p.enabled) activePantheons.push(p);
    const list = Array.isArray(p.branches) ? p.branches : [];
    branchesByPantheon.set(p.id, list);
    for (const br of list) {
      branchesById.set(br.id, { ...br, pantheonId: p.id });
    }
  }

  const bloodlines = new Map();
  const activeBloodlines = [];
  for (const bl of raw.vessels.bloodlines || []) {
    bloodlines.set(bl.id, bl);
    if (bl.enabled) activeBloodlines.push(bl);
  }

  const skills = new Map();
  const activeSkills = [];
  const treeNodesByPantheon = new Map();
  for (const p of raw.pantheons.pantheons) {
    treeNodesByPantheon.set(p.id, []);
  }
  for (const s of raw.skills.skills) {
    skills.set(s.id, s);
    if (s.enabled && s.nodeType !== "passive") activeSkills.push(s);
    if (s.pantheon) {
      if (!treeNodesByPantheon.has(s.pantheon)) treeNodesByPantheon.set(s.pantheon, []);
      treeNodesByPantheon.get(s.pantheon).push(s);
    }
  }
  for (const list of treeNodesByPantheon.values()) {
    list.sort((a, b) => (a.tier || 1) - (b.tier || 1) || (a.col || 0) - (b.col || 0) || String(a.id).localeCompare(String(b.id)));
  }

  const bases = new Map();
  const basesBySlot = new Map();
  for (const b of raw.bases.bases) {
    bases.set(b.id, b);
    if (!basesBySlot.has(b.slot)) basesBySlot.set(b.slot, []);
    basesBySlot.get(b.slot).push(b);
  }

  const slots = new Map();
  for (const slot of raw.vessels.equipmentSlots) {
    slots.set(slot.id, slot);
  }

  const affixesById = new Map();
  for (const a of raw.affixes.prefixes) affixesById.set(a.id, { ...a, kind: "prefix" });
  for (const a of raw.affixes.suffixes) affixesById.set(a.id, { ...a, kind: "suffix" });

  const mythics = new Map();
  const activeMythics = [];
  for (const m of raw.mythics.mythics) {
    mythics.set(m.id, m);
    if (m.enabled) activeMythics.push(m);
  }

  const resonances = new Map();
  const activeResonances = [];
  for (const r of raw.sets.resonances) {
    resonances.set(r.id, r);
    if (r.enabled) activeResonances.push(r);
  }

  const equipmentSets = new Map();
  const setPiecesById = new Map();
  const activeSetPieces = [];
  for (const eqSet of raw.sets.equipmentSets || []) {
    equipmentSets.set(eqSet.id, eqSet);
    for (const piece of eqSet.pieces || []) {
      const enriched = {
        ...piece,
        setId: eqSet.id,
        setName: eqSet.name,
        pantheon: eqSet.pantheon || null,
        setEnabled: Boolean(eqSet.enabled),
      };
      setPiecesById.set(piece.id, enriched);
      if (eqSet.enabled) activeSetPieces.push(enriched);
    }
  }

  const currencies = new Map();
  for (const c of raw.forgeRules.currencies) {
    currencies.set(c.id, c);
  }

  const enemies = new Map();
  const miniBossIds = [];
  const subBossIds = [];
  const finalBossIds = [];
  for (const [id, e] of Object.entries(raw.realms.enemies)) {
    enemies.set(id, e);
    if (e.ai === "boss") {
      if (e.bossTier === "miniboss") miniBossIds.push(id);
      else if (e.bossTier === "subboss") subBossIds.push(id);
      else if (e.bossTier === "final") finalBossIds.push(id);
    }
  }

  const realms = new Map();
  const activeRealms = [];
  const stages = new Map();
  const stageOrder = [];
  const bossCatalogByRealm = [];
  for (const realm of raw.realms.realms) {
    realms.set(realm.id, realm);
    if (realm.enabled) {
      activeRealms.push(realm);
      const chapterBosses = [];
      for (const stage of realm.stages || []) {
        if (stage.bossId && !enemies.has(stage.bossId)) {
          throw new Error(`關卡 ${stage.id} 缺少對應首領定義：${stage.bossId}`);
        }
        if (Array.isArray(stage.waves)) {
          for (let wIdx = 0; wIdx < stage.waves.length; wIdx++) {
            const w = stage.waves[wIdx];
            if (w.miniBossId && !enemies.has(w.miniBossId)) {
              throw new Error(`關卡 ${stage.id} 波次缺少對應小首領定義：${w.miniBossId}`);
            }
            if (w.miniBossId && enemies.has(w.miniBossId)) {
              const mb = enemies.get(w.miniBossId);
              chapterBosses.push({
                id: w.miniBossId,
                name: mb.name,
                bossTier: mb.bossTier || "miniboss",
                stageId: stage.id,
                stageName: stage.name,
                waveNum: w.wave || wIdx + 1,
                desc: mb.description || mb.mechanicHint || "",
                color: mb.color || realm.color || "#fbbf24",
                sprite: mb.sprite || null,
                spriteAnims: mb.spriteAnims || null,
                tintColor: mb.tintColor || null,
                lore: mb.lore || null,
                hasDedicatedArt: Boolean(mb.spriteAnims || (mb.sprite && mb.sprite.endsWith(`/${mb.id}.png`))),
              });
            }
          }
        }
        if (stage.bossId && enemies.has(stage.bossId)) {
          const fb = enemies.get(stage.bossId);
          chapterBosses.push({
            id: stage.bossId,
            name: fb.name,
            bossTier: fb.bossTier || "final",
            stageId: stage.id,
            stageName: stage.name,
            waveNum: null,
            desc: fb.description || fb.mechanicHint || "",
            color: fb.color || realm.color || "#f59e0b",
            sprite: fb.sprite || null,
            spriteAnims: fb.spriteAnims || null,
            tintColor: fb.tintColor || null,
            lore: fb.lore || null,
            hasDedicatedArt: Boolean(fb.spriteAnims || (fb.sprite && fb.sprite.endsWith(`/${fb.id}.png`))),
          });
        }
        const enriched = {
          ...stage,
          realmId: realm.id,
          realmName: realm.name,
          pantheon: realm.pantheon,
          theme: realm.theme,
          compassDir: realm.compassDir || "N",
          compassLabel: realm.compassLabel || "正北",
          advanceVector: realm.advanceVector || { x: -0.7071, y: -0.7071 },
          arenaWidth: realm.arenaWidth || 2800,
          arenaHeight: realm.arenaHeight || 2800,
          zones: realm.zones || null,
        };
        stages.set(stage.id, enriched);
        stageOrder.push(enriched);
      }
      bossCatalogByRealm.push({
        realmId: realm.id,
        realmName: realm.name,
        pantheon: realm.pantheon,
        color: realm.color || "#f59e0b",
        bosses: chapterBosses,
      });
    }
  }
  const bossIds = [...miniBossIds, ...subBossIds, ...finalBossIds];

  const basesBySlotTier = new Map();
  const basesByArchetypeTier = new Map();
  for (const b of raw.bases.bases) {
    const tierKey = `${b.slot}:${b.baseTier || "normal"}`;
    if (!basesBySlotTier.has(tierKey)) {
      basesBySlotTier.set(tierKey, b);
    }
    const archKey = `${b.slot}:${b.weaponClass || "default"}:${b.baseTier || "normal"}`;
    basesByArchetypeTier.set(archKey, b);
  }

  const runes = new Map();
  const runesByPantheon = new Map();
  for (const r of raw.runes.runes || []) {
    runes.set(r.id, r);
    if (!runesByPantheon.has(r.pantheon)) runesByPantheon.set(r.pantheon, []);
    runesByPantheon.get(r.pantheon).push(r);
  }
  for (const list of runesByPantheon.values()) {
    list.sort((a, b) => (a.tier || 1) - (b.tier || 1));
  }

  const runewords = new Map();
  const runewordsBySockets = new Map();
  for (const rw of raw.runewords.runewords || []) {
    runewords.set(rw.id, rw);
    if (!runewordsBySockets.has(rw.sockets)) runewordsBySockets.set(rw.sockets, []);
    runewordsBySockets.get(rw.sockets).push(rw);
  }

  const charmShapes = new Map();
  for (const sh of raw.charms.shapes || []) {
    charmShapes.set(sh.id, sh);
  }

  const craftStyles = new Map();
  for (const cs of raw.forgeRules.craftStyles || []) {
    craftStyles.set(cs.id, cs);
  }

  const difficulties = new Map();
  const difficultyOrder = [];
  for (const diff of raw.realms.difficulties || []) {
    difficulties.set(diff.id, diff);
    difficultyOrder.push(diff);
  }

  const fearAffixes = new Map();
  for (const fa of raw.realms.fearRealm?.affixes || []) {
    fearAffixes.set(fa.id, fa);
  }

  const mercenaries = new Map();
  const mercenaryOrder = [];
  for (const m of raw.mercenaries?.models || []) {
    mercenaries.set(m.id, m);
    mercenaryOrder.push(m);
  }

  const quests = [...(raw.quests?.quests || [])].sort((a, b) => (a.order || 0) - (b.order || 0));
  const questsById = new Map();
  for (const q of quests) questsById.set(q.id, q);

  const mythicsByTier = new Map([
    ["normal", []],
    ["exceptional", []],
    ["elite", []],
    ["tc87", []],
  ]);
  for (const m of activeMythics) {
    const t = m.mythicTier || "exceptional";
    if (!mythicsByTier.has(t)) mythicsByTier.set(t, []);
    mythicsByTier.get(t).push(m);
  }

  const sunderCharmsByElement = new Map();
  for (const sc of raw.charms?.sunderCharms?.definitions || []) {
    sunderCharmsByElement.set(sc.element, sc);
  }

  const damageElements = new Map();
  for (const [elId, elDef] of Object.entries(raw.realms?.damageElements || {})) {
    damageElements.set(elId, elDef);
  }

  return {
    ...raw,
    maps: {
      pantheons,
      activePantheons,
      branchesByPantheon,
      branchesById,
      bloodlines,
      activeBloodlines,
      skills,
      activeSkills,
      treeNodesByPantheon,
      bases,
      basesBySlot,
      basesBySlotTier,
      basesByArchetypeTier,
      slots,
      affixesById,
      mythics,
      activeMythics,
      mythicsByTier,
      resonances,
      activeResonances,
      equipmentSets,
      setPiecesById,
      activeSetPieces,
      currencies,
      craftStyles,
      enemies,
      bossIds,
      bossCatalogByRealm,
      miniBossIds,
      subBossIds,
      finalBossIds,
      realms,
      activeRealms,
      stages,
      stageOrder,
      difficulties,
      difficultyOrder,
      fearAffixes,
      mercenaries,
      mercenaryOrder,
      runes,
      runesByPantheon,
      runewords,
      runewordsBySockets,
      charmShapes,
      sunderCharmsByElement,
      damageElements,
      quests,
      questsById,
    },
  };
}

export async function loadGameData(fetchFn = globalThis.fetch, baseUrl = "./data") {
  if (typeof fetchFn !== "function") {
    throw new Error("目前環境不支援 fetch，無法載入資料表。");
  }
  const normalizedBase = baseUrl.replace(/\/+$/, "");
  const entries = Object.entries(DATA_FILES);
  const isBrowser = typeof window !== "undefined" && typeof document !== "undefined";
  const cacheBust = isBrowser ? `?v=${Date.now()}` : "";

  const results = await Promise.all(
    entries.map(async ([key, filename]) => {
      const url = `${normalizedBase}/${filename}${cacheBust}`;
      let res;
      try {
        res = await fetchFn(url, { cache: "no-store" });
      } catch (err) {
        throw new Error(
          `無法載入 ${url}。若直接以 file:// 開啟，請改用本機靜態伺服器（如 python3 -m http.server）。原因：${err.message}`
        );
      }
      if (!res.ok) {
        throw new Error(`載入資料表失敗 (${res.status})：${url}`);
      }
      const json = await res.json();
      return [key, json];
    })
  );

  const raw = Object.fromEntries(results);
  return buildDataMaps(raw);
}
