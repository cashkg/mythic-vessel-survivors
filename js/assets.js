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

export function parseHexColor(hex) {
  if (typeof hex !== "string") return null;
  let s = hex.trim().replace(/^#/, "");
  if (s.length === 3) {
    s = s[0] + s[0] + s[1] + s[1] + s[2] + s[2];
  }
  if (!/^[0-9a-fA-F]{6}$/.test(s)) return null;
  return [
    parseInt(s.slice(0, 2), 16),
    parseInt(s.slice(2, 4), 16),
    parseInt(s.slice(4, 6), 16),
  ];
}

export function rgbToHsl(r, g, b) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) * 0.5;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  return [h / 6, s, l];
}

export function hslToRgb(h, s, l) {
  if (s <= 0) {
    const v = Math.round(Math.max(0, Math.min(1, l)) * 255);
    return [v, v, v];
  }
  const hue2rgb = (p, q, t) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [
    Math.round(hue2rgb(p, q, h + 1 / 3) * 255),
    Math.round(hue2rgb(p, q, h) * 255),
    Math.round(hue2rgb(p, q, h - 1 / 3) * 255),
  ];
}

export function recolorRgbaBuffer(rgbaBytes, hexColor) {
  const target = parseHexColor(hexColor);
  if (!target || !rgbaBytes) return rgbaBytes;
  const [th, ts, tl] = rgbToHsl(target[0], target[1], target[2]);
  const len = rgbaBytes.length;
  for (let i = 0; i < len; i += 4) {
    if (rgbaBytes[i + 3] === 0) continue;
    const [, s, l] = rgbToHsl(rgbaBytes[i], rgbaBytes[i + 1], rgbaBytes[i + 2]);
    if (l < 0.11) continue; // preserve near-black pixel outlines untouched
    let newS;
    let newL;
    if (l > 0.90) {
      newS = Math.min(ts * 0.35, 0.35);
      newL = l;
    } else {
      newS = s < 0.12
        ? Math.min(ts * 0.42, s + 0.22)
        : Math.min(0.92, Math.max(0.28, s * 0.55 + ts * 0.52));
      newL = Math.min(0.94, Math.max(0.10, l * 0.92 + tl * 0.08));
    }
    const [nr, ng, nb] = hslToRgb(th, newS, newL);
    rgbaBytes[i] = nr;
    rgbaBytes[i + 1] = ng;
    rgbaBytes[i + 2] = nb;
  }
  return rgbaBytes;
}

export function createAssetManager() {
  const cache = new Map(); // path -> { img, loaded, failed }
  const patterns = new WeakMap(); // img -> Map<ctx, CanvasPattern>
  const tintedCache = new Map(); // `${path}|${hexColor}` -> HTMLCanvasElement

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

  function getTinted(path, hexColor) {
    const img = get(path);
    if (!img || !hexColor || typeof document === "undefined") return img;
    const key = `${path}|${hexColor.toLowerCase()}`;
    if (tintedCache.has(key)) return tintedCache.get(key);
    try {
      const w = img.naturalWidth || img.width;
      const h = img.naturalHeight || img.height;
      if (!w || !h) return img;
      const off = document.createElement("canvas");
      off.width = w;
      off.height = h;
      const octx = off.getContext("2d", { willReadFrequently: true });
      if (!octx) return img;
      octx.imageSmoothingEnabled = false;
      octx.drawImage(img, 0, 0);
      const imgData = octx.getImageData(0, 0, w, h);
      recolorRgbaBuffer(imgData.data, hexColor);
      octx.putImageData(imgData, 0, 0);
      tintedCache.set(key, off);
      return off;
    } catch {
      return img;
    }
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
    getTinted,
    isReady,
    getPattern,
    getSummary,
  };
}
