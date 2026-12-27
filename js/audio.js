/**
 * Web Audio 程序化暗黑奇幻音效引擎（零外部音檔依賴）：
 * - 內建各音效節流（55ms–120ms），避免大怪潮時爆音。
 * - 首次使用者互動自動解鎖 AudioContext，支援靜音與音量調整。
 */

export function createAudioEngine(initialPrefs = {}) {
  let ctx = null;
  let masterGain = null;
  let noiseBuffer = null;
  let muted = Boolean(initialPrefs.muted);
  let volume = Number.isFinite(Number(initialPrefs.volume)) ? Math.min(1, Math.max(0, Number(initialPrefs.volume))) : 0.45;
  const lastPlayed = new Map();

  function ensureContext() {
    if (typeof window === "undefined") return null;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!ctx) {
      ctx = new AudioCtx();
      masterGain = ctx.createGain();
      masterGain.gain.value = muted ? 0 : volume;
      masterGain.connect(ctx.destination);
      // Reusable white noise buffer
      const len = ctx.sampleRate * 0.4;
      noiseBuffer = ctx.createBuffer(1, len, ctx.sampleRate);
      const ch = noiseBuffer.getChannelData(0);
      for (let i = 0; i < len; i++) ch[i] = Math.random() * 2 - 1;
    }
    return ctx;
  }

  function unlock() {
    const c = ensureContext();
    if (c && c.state === "suspended") {
      c.resume().catch(() => {});
    }
  }

  function setMuted(next) {
    muted = Boolean(next);
    if (masterGain && ctx) {
      masterGain.gain.setTargetAtTime(muted ? 0 : volume, ctx.currentTime, 0.015);
    }
  }

  function setVolume(next) {
    volume = Math.min(1, Math.max(0, Number(next) || 0));
    if (masterGain && ctx && !muted) {
      masterGain.gain.setTargetAtTime(volume, ctx.currentTime, 0.015);
    }
  }

  function canPlay(key, minMs = 60) {
    if (muted || volume <= 0.001) return false;
    const c = ensureContext();
    if (!c || c.state !== "running") return false;
    const now = performance.now();
    const prev = lastPlayed.get(key) || 0;
    if (now - prev < minMs) return false;
    lastPlayed.set(key, now);
    return true;
  }

  function tone(freq, endFreq, dur, type = "triangle", gainVal = 0.2, delay = 0) {
    if (!ctx || !masterGain) return;
    const t0 = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(40, freq), t0);
    if (endFreq && endFreq !== freq) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(40, endFreq), t0 + dur);
    }
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(gainVal, t0 + Math.min(0.012, dur * 0.25));
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g);
    g.connect(masterGain);
    osc.start(t0);
    osc.stop(t0 + dur + 0.02);
  }

  function noiseBurst(dur, filterFreq, gainVal = 0.14, delay = 0) {
    if (!ctx || !masterGain || !noiseBuffer) return;
    const t0 = ctx.currentTime + delay;
    const src = ctx.createBufferSource();
    src.buffer = noiseBuffer;
    const filt = ctx.createBiquadFilter();
    filt.type = "bandpass";
    filt.frequency.setValueAtTime(filterFreq, t0);
    filt.Q.value = 1.4;
    const g = ctx.createGain();
    g.gain.setValueAtTime(gainVal, t0);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    src.connect(filt);
    filt.connect(g);
    g.connect(masterGain);
    src.start(t0);
    src.stop(t0 + dur + 0.02);
  }

  function playHit(isCrit = false) {
    if (!canPlay(isCrit ? "crit" : "hit", isCrit ? 75 : 65)) return;
    if (isCrit) {
      tone(520, 980, 0.09, "sawtooth", 0.16);
      tone(240, 95, 0.11, "triangle", 0.22);
    } else {
      tone(190 + Math.random() * 60, 82, 0.06, "triangle", 0.11);
    }
  }

  function playBurst(kind = "lightning") {
    if (!canPlay("burst", 120)) return;
    if (kind === "fire") {
      noiseBurst(0.28, 420, 0.22);
      tone(160, 58, 0.24, "sawtooth", 0.18);
    } else {
      noiseBurst(0.22, 1600, 0.18);
      tone(420, 95, 0.22, "sawtooth", 0.18);
      tone(880, 260, 0.14, "sine", 0.12, 0.04);
    }
  }

  function playChannelTick() {
    if (!canPlay("channel", 110)) return;
    tone(620 + Math.random() * 140, 440, 0.055, "sine", 0.08);
  }

  function playPlayerHurt() {
    if (!canPlay("hurt", 140)) return;
    tone(145, 58, 0.16, "sawtooth", 0.24);
    noiseBurst(0.11, 320, 0.14);
  }

  function playPotion() {
    if (!canPlay("potion", 150)) return;
    tone(360, 720, 0.16, "sine", 0.18);
    tone(540, 960, 0.18, "triangle", 0.14, 0.08);
  }

  function playXp() {
    if (!canPlay("xp", 95)) return;
    tone(760 + Math.random() * 180, 1120, 0.06, "sine", 0.065);
  }

  function playLevelUp() {
    if (!canPlay("levelup", 250)) return;
    const notes = [392, 493.88, 587.33, 783.99];
    notes.forEach((f, i) => tone(f, f * 1.01, 0.28, "triangle", 0.18, i * 0.07));
  }

  function playLootDrop(rarity = "normal") {
    const key = rarity === "mythic" ? "loot_mythic" : rarity === "set" ? "loot_set" : "loot";
    if (!canPlay(key, rarity === "mythic" || rarity === "set" ? 180 : 100)) return;
    if (rarity === "mythic") {
      // Iconic heroic dark-gold chime
      tone(523.25, 523.25, 0.55, "triangle", 0.26, 0);
      tone(659.25, 659.25, 0.55, "triangle", 0.24, 0.08);
      tone(783.99, 783.99, 0.65, "sine", 0.26, 0.16);
      tone(1046.5, 1046.5, 0.85, "sine", 0.28, 0.24);
      noiseBurst(0.32, 2400, 0.08, 0.2);
    } else if (rarity === "set") {
      // Distinct emerald set chime
      tone(440, 440, 0.42, "triangle", 0.22, 0);
      tone(554.37, 554.37, 0.46, "triangle", 0.22, 0.08);
      tone(659.25, 659.25, 0.56, "sine", 0.24, 0.16);
      tone(880, 880, 0.7, "sine", 0.24, 0.24);
    } else if (rarity === "rare") {
      tone(680, 680, 0.16, "triangle", 0.16, 0);
      tone(960, 960, 0.22, "sine", 0.14, 0.06);
    } else if (rarity === "magic") {
      tone(560, 720, 0.11, "sine", 0.1);
    }
  }

  function playIdentify() {
    if (!canPlay("identify", 120)) return;
    tone(784, 1175, 0.14, "sine", 0.15, 0);
    tone(1046.5, 1568, 0.22, "triangle", 0.14, 0.06);
  }

  function playForge(outcome = "clean") {
    if (!canPlay("forge", 120)) return;
    if (outcome === "mythic_ascension") {
      playLootDrop("mythic");
      return;
    }
    if (outcome === "fracture_brick") {
      noiseBurst(0.28, 280, 0.26);
      tone(150, 52, 0.32, "sawtooth", 0.25);
      return;
    }
    // Anvil strike
    tone(1280, 420, 0.18, "triangle", 0.24, 0);
    tone(2120, 1420, 0.12, "sine", 0.12, 0);
    noiseBurst(0.08, 2200, 0.12, 0);
  }

  function playShrine() {
    if (!canPlay("shrine", 180)) return;
    tone(440, 880, 0.32, "triangle", 0.2, 0);
    tone(660, 990, 0.36, "sine", 0.16, 0.08);
  }

  function playGoblin() {
    if (!canPlay("goblin", 200)) return;
    tone(720, 980, 0.09, "square", 0.08, 0);
    tone(980, 760, 0.09, "square", 0.08, 0.09);
    tone(880, 1280, 0.11, "triangle", 0.1, 0.18);
  }

  function playBossSpawn() {
    if (!canPlay("boss", 280)) return;
    tone(98, 72, 0.65, "sawtooth", 0.26, 0);
    tone(147, 110, 0.65, "triangle", 0.22, 0.05);
    noiseBurst(0.45, 220, 0.16, 0);
  }

  function playStageClear() {
    if (!canPlay("clear", 300)) return;
    [392, 523.25, 659.25, 783.99, 1046.5].forEach((f, i) => tone(f, f, 0.38, "triangle", 0.2, i * 0.08));
  }

  function playGameOver() {
    if (!canPlay("gameover", 300)) return;
    [293.66, 261.63, 220, 164.81].forEach((f, i) => tone(f, f * 0.96, 0.34, "sawtooth", 0.14, i * 0.11));
  }

  function playRuneDrop(tier = 1) {
    if (!canPlay(tier >= 3 ? "rune_high" : "rune", tier >= 3 ? 180 : 110)) return;
    if (tier >= 4) {
      tone(587.33, 587.33, 0.55, "triangle", 0.25, 0);
      tone(880, 880, 0.65, "sine", 0.24, 0.08);
      tone(1174.66, 1174.66, 0.8, "sine", 0.26, 0.16);
      noiseBurst(0.28, 3000, 0.08, 0.16);
    } else if (tier >= 3) {
      tone(523.25, 523.25, 0.4, "triangle", 0.22, 0);
      tone(783.99, 783.99, 0.5, "sine", 0.2, 0.08);
    } else {
      tone(660, 880, 0.16, "triangle", 0.15, 0);
    }
  }

  function playRuneword() {
    if (!canPlay("runeword", 260)) return;
    [392, 493.88, 587.33, 783.99, 987.77, 1174.66].forEach((f, i) =>
      tone(f, f, 0.68, i % 2 === 0 ? "triangle" : "sine", 0.22, i * 0.07)
    );
    noiseBurst(0.38, 2600, 0.1, 0.2);
  }

  function playCharmPlace() {
    if (!canPlay("charm", 80)) return;
    tone(320, 480, 0.08, "triangle", 0.14, 0);
    tone(640, 520, 0.06, "sine", 0.09, 0.03);
  }

  function playMercRepair() {
    if (!canPlay("merc_repair", 140)) return;
    tone(420, 740, 0.14, "triangle", 0.16, 0);
    tone(840, 1240, 0.2, "sine", 0.14, 0.08);
    noiseBurst(0.08, 2000, 0.08, 0.02);
  }

  function playMercDown() {
    if (!canPlay("merc_down", 240)) return;
    noiseBurst(0.24, 420, 0.2, 0);
    tone(240, 78, 0.34, "sawtooth", 0.18, 0.02);
    tone(180, 62, 0.28, "triangle", 0.14, 0.12);
  }

  return {
    unlock,
    setMuted,
    setVolume,
    isMuted: () => muted,
    getVolume: () => volume,
    playHit,
    playBurst,
    playChannelTick,
    playPlayerHurt,
    playPotion,
    playXp,
    playLevelUp,
    playLootDrop,
    playIdentify,
    playForge,
    playShrine,
    playGoblin,
    playBossSpawn,
    playStageClear,
    playGameOver,
    playRuneDrop,
    playRuneword,
    playCharmPlace,
    playMercRepair,
    playMercDown,
  };
}
