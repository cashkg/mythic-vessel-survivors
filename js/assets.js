/**
 * 美術資源載入器：收集 JSON 資料表中的所有 sprite / floorTile 路徑並預載 PNG。
 * 若單張圖片尚未就緒或載入失敗，繪圖端可安全退回程序化向量備援。
 */

export function collectAssetPaths(data) {
  const paths = new Set();
  if (data.vessels?.protagonist?.sprite) paths.add(data.vessels.protagonist.sprite);
  for (const bl of data.vessels?.bloodlines || []) {
    if (bl.sprite) paths.add(bl.sprite);
  }
  for (const s of data.skills?.skills || []) {
    if (s.sprite) paths.add(s.sprite);
  }
  for (const b of data.bases?.bases || []) {
    if (b.sprite) paths.add(b.sprite);
  }
  for (const m of data.mythics?.mythics || []) {
    if (m.sprite) paths.add(m.sprite);
  }
  for (const e of Object.values(data.realms?.enemies || {})) {
    if (e.sprite) paths.add(e.sprite);
    if (e.spriteAnims) {
      for (const clip of Object.values(e.spriteAnims)) {
        if (clip && typeof clip === "object" && clip.sheet) {
          paths.add(clip.sheet);
        }
      }
    }
  }
  for (const r of data.realms?.realms || []) {
    if (r.theme?.floorTile) paths.add(r.theme.floorTile);
    if (r.theme?.zoneFloors) {
      for (const p of Object.values(r.theme.zoneFloors)) {
        if (p) paths.add(p);
      }
    }
    if (r.theme?.propSprites) {
      for (const p of Object.values(r.theme.propSprites)) {
        if (p) paths.add(p);
      }
    }
  }
  for (const m of data.mercenaries?.models || []) {
    if (m.sprite) paths.add(m.sprite);
  }
  if (data.realms?.worldEvents?.shrines?.sprite) paths.add(data.realms.worldEvents.shrines.sprite);
  if (data.realms?.worldEvents?.treasureGoblin?.sprite) paths.add(data.realms.worldEvents.treasureGoblin.sprite);
  if (data.vessels?.campAssets) {
    for (const p of Object.values(data.vessels.campAssets)) {
      if (p) paths.add(p);
    }
  }
  return [...paths];
}

export function createAssetManager() {
  const cache = new Map(); // path -> { img, loaded, failed }
  const patterns = new WeakMap(); // img -> Map<ctx, CanvasPattern>

  function loadOne(path) {
    if (cache.has(path)) return Promise.resolve(cache.get(path));
    const entry = { img: new Image(), loaded: false, failed: false };
    cache.set(path, entry);
    return new Promise((resolve) => {
      entry.img.onload = () => {
        entry.loaded = true;
        resolve(entry);
      };
      entry.img.onerror = () => {
        entry.failed = true;
        resolve(entry);
      };
      entry.img.src = path;
    });
  }

  async function preloadAll(data) {
    const paths = collectAssetPaths(data);
    await Promise.all(paths.map((p) => loadOne(p)));
    return getSummary();
  }

  function get(path) {
    if (!path) return null;
    const entry = cache.get(path);
    if (!entry || !entry.loaded || entry.failed) return null;
    return entry.img;
  }

  function isReady(path) {
    return Boolean(get(path));
  }

  function getPattern(ctx, path) {
    const img = get(path);
    if (!img) return null;
    let ctxMap = patterns.get(img);
    if (!ctxMap) {
      ctxMap = new WeakMap();
      patterns.set(img, ctxMap);
    }
    let pat = ctxMap.get(ctx);
    if (!pat) {
      pat = ctx.createPattern(img, "repeat");
      if (pat) ctxMap.set(ctx, pat);
    }
    return pat;
  }

  function getSummary() {
    let total = 0;
    let loaded = 0;
    let failed = 0;
    for (const entry of cache.values()) {
      total += 1;
      if (entry.loaded) loaded += 1;
      if (entry.failed) failed += 1;
    }
    return { total, loaded, failed };
  }

  return {
    preloadAll,
    get,
    isReady,
    getPattern,
    getSummary,
  };
}
