// 精密机械 + ASMR 分层合成音频引擎

export function createSound() {
  let ctx = null;
  let idleSuspendTimer = 0;
  let stopCurrent = () => {};
  let stopPreheat = () => {};
  let muted = localStorage.getItem("shredder-muted") === "1";

  // 静默一段时间后自动挂起 AudioContext，释放系统 CoreAudio 硬件音频流，后台待机零耗电。
  // 每个声音都会说“我还要响多久”（holdMs）。挂起时间只能往后推、不能往前拉：
  // 以前是“最后一个声音说了算”——碎第一张纸时计数器滚轮的“嗒”（只要 400ms）把挂起时间
  // 提前到了 0.4 秒后，第二张纸的碎纸声刚响就被整个掐掉。
  let suspendAt = 0;
  function scheduleSuspend(afterMs = 3000) {
    const at = performance.now() + afterMs;
    if (at <= suspendAt && idleSuspendTimer) return; // 已经有更晚的挂起时间
    suspendAt = at;
    clearTimeout(idleSuspendTimer);
    idleSuspendTimer = setTimeout(function fire() {
      const left = suspendAt - performance.now();
      if (left > 20) {
        idleSuspendTimer = setTimeout(fire, left);
        return;
      }
      idleSuspendTimer = 0;
      if (ctx && ctx.state === "running") ctx.suspend().catch(() => {});
    }, afterMs);
  }

  function ensureCtx(holdMs = 3000) {
    if (muted) return null;
    // 系统「减弱动态效果」只管画面，不管声音：以前开了它连声音也没有，碎纸机看起来像坏了
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!ctx) ctx = new AudioCtx();
    if (ctx.state === "suspended") ctx.resume().catch(() => {});
    scheduleSuspend(holdMs);
    return ctx;
  }

  // 白噪声：以前每个声音现场生成一段（几秒的噪声 = 十几万次 Math.random，在主线程上，正好和碎纸动画抢时间），
  // 现在按长度（向上取到 0.25 秒）缓存，每档两份轮着用，听不出重复
  const noiseCache = new WeakMap(); // AudioContext → Map(档位 → [buf, buf])
  let noiseFlip = 0;
  function makeNoiseBuffer(audio, seconds = 0.5) {
    const slot = Math.max(1, Math.ceil(Math.max(0.01, seconds) / 0.25));
    let byCtx = noiseCache.get(audio);
    if (!byCtx) {
      byCtx = new Map();
      noiseCache.set(audio, byCtx);
    }
    let pair = byCtx.get(slot);
    if (!pair) {
      const len = Math.floor(audio.sampleRate * slot * 0.25);
      pair = [0, 1].map(() => {
        const buf = audio.createBuffer(1, len, audio.sampleRate);
        const data = buf.getChannelData(0);
        for (let i = 0; i < len; i += 1) data[i] = Math.random() * 2 - 1;
        return buf;
      });
      byCtx.set(slot, pair);
    }
    noiseFlip ^= 1;
    return pair[noiseFlip];
  }

  // ---------- 音效包（src/packs/sounds/<id>/sounds.json，见 docs/SOUNDS.md） ----------
  // 每个声音是一个事件。包里可以给事件调音量（gain）、静音（mute），或者换成音频文件（file）。
  let pack = { master: 1, events: {} };
  let resolveUrl = (name) => name;
  const buffers = new Map(); // url → AudioBuffer | Promise | "bad"
  let outNode = null; // 当前事件的音量节点：合成音都接到这里
  let masterGain = null;

  function masterOut(audio) {
    if (!masterGain || masterGain.context !== audio) {
      masterGain = audio.createGain();
      masterGain.connect(audio.destination);
    }
    masterGain.gain.value = Math.max(0, Math.min(2, Number(pack.master ?? 1)));
    return masterGain;
  }

  function out(audio) {
    return outNode || masterOut(audio);
  }

  function specOf(event) {
    return (pack.events && pack.events[event]) || {};
  }

  function setPack(next, resolver) {
    pack = next && typeof next === "object" ? { master: 1, events: {}, ...next } : { master: 1, events: {} };
    resolveUrl = typeof resolver === "function" ? resolver : (name) => name;
    if (masterGain) masterGain.gain.value = Math.max(0, Math.min(2, Number(pack.master ?? 1)));
  }

  function pickFile(spec) {
    const f = spec.file;
    if (Array.isArray(f)) return f.length ? f[Math.floor(Math.random() * f.length)] : null;
    return f || null;
  }

  // 音频文件第一次用到时才解码；还没解码好的这一次先用合成音顶上
  function bufferFor(audio, name) {
    const url = resolveUrl(name);
    if (!url) return null;
    const b = buffers.get(url);
    if (b && typeof b === "object" && "getChannelData" in b) return b;
    if (!b) {
      buffers.set(
        url,
        fetch(url)
          .then((r) => r.arrayBuffer())
          .then((ab) => audio.decodeAudioData(ab))
          .then((buf) => buffers.set(url, buf))
          .catch((err) => {
            console.warn("[sound] 音频文件读不了：", name, err);
            buffers.set(url, "bad");
          }),
      );
    }
    return null;
  }

  // 播一个音频文件；duration > 0 时到点淡出（loop 的话循环到那时）。返回停止函数，没播成返回 null
  function playFile(audio, spec, { duration = 0, loop = false } = {}) {
    const name = pickFile(spec);
    if (!name) return null;
    const buf = bufferFor(audio, name);
    if (!buf) return null;
    const gainVal = Math.max(0.0001, Number(spec.gain ?? 1));
    const now = audio.currentTime;
    const src = audio.createBufferSource();
    src.buffer = buf;
    src.loop = !!(loop || spec.loop);
    const jitter = Number(spec.rateJitter || 0);
    src.playbackRate.value = Math.max(0.25, Number(spec.rate || 1) * (1 + (Math.random() - 0.5) * 2 * jitter));
    const g = audio.createGain();
    g.gain.value = gainVal;
    src.connect(g);
    g.connect(masterOut(audio));
    src.start(now);
    let stopped = false;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      try {
        const t = audio.currentTime;
        g.gain.cancelScheduledValues(t);
        g.gain.setTargetAtTime(0.0001, t, 0.05);
        src.stop(t + 0.25);
      } catch {
        /* ignore */
      }
    };
    if (duration > 0) {
      const end = now + duration;
      g.gain.setValueAtTime(gainVal, Math.max(now, end - 0.12));
      g.gain.exponentialRampToValueAtTime(0.0001, end + 0.1);
      try {
        src.stop(end + 0.15);
      } catch {
        /* ignore */
      }
    }
    return stop;
  }

  // 跑一个事件：静音 → 音频文件（只抽样一次） → 合成音（接在这个事件自己的音量节点上）
  function run(event, synth, fileOpts, onFileStop) {
    const spec = specOf(event);
    if (spec.mute || Number(spec.gain ?? 1) <= 0) return false;
    const audio = ensureCtx(fileOpts?.holdMs);
    if (!audio) return false;
    if (spec.file) {
      const stop = playFile(audio, spec, fileOpts);
      if (stop) {
        onFileStop?.(stop);
        return true;
      }
    }
    const g = audio.createGain();
    g.gain.value = Math.max(0, Number(spec.gain ?? 1));
    g.connect(masterOut(audio));
    outNode = g;
    try {
      synth();
    } finally {
      outNode = null;
    }
    return true;
  }

  function setMuted(next) {
    muted = next;
    localStorage.setItem("shredder-muted", next ? "1" : "0");
    if (muted) {
      stopCurrent();
      stopPreheat();
      if (ctx && ctx.state === "running") ctx.suspend().catch(() => {});
    }
  }

  // 1. 实体按键「咔哒」：按下 = 咔（金属簧片撞击 + 键体闷响），抬起 = 哒（轻脆回弹）
  let clickNoise = null;
  let crackleNoise = null;
  let lastPressAt = 0;

  function noiseFor(audio) {
    if (!clickNoise || clickNoise.sampleRate !== audio.sampleRate) clickNoise = makeNoiseBuffer(audio, 0.08);
    return clickNoise;
  }

  function crackleFor(audio) {
    if (!crackleNoise || crackleNoise.sampleRate !== audio.sampleRate) {
      const len = Math.floor(audio.sampleRate * 0.9);
      const buf = audio.createBuffer(1, len, audio.sampleRate);
      const ch = buf.getChannelData(0);
      for (let i = 0; i < len; i += 1) {
        ch[i] = Math.random() < 0.0032 ? (Math.random() * 2 - 1) * 0.95 : 0;
      }
      crackleNoise = buf;
    }
    return crackleNoise;
  }

  // 一次短促撞击：带通噪声瞬态 + 正弦闷响
  function strike(audio, at, { band, q, noiseGain, noiseLen, thumpFrom, thumpTo, thumpGain, thumpLen }) {
    const jitter = 1 + (Math.random() - 0.5) * 0.12; // 每次略有不同，避免机械重复感
    const src = audio.createBufferSource();
    src.buffer = noiseFor(audio);
    const bp = audio.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.value = band * jitter;
    bp.Q.value = q;
    const hp = audio.createBiquadFilter();
    hp.type = "highpass";
    hp.frequency.value = 900;
    const ng = audio.createGain();
    ng.gain.setValueAtTime(0.0001, at);
    ng.gain.linearRampToValueAtTime(noiseGain, at + 0.0012);
    ng.gain.exponentialRampToValueAtTime(0.0001, at + noiseLen);
    src.connect(bp);
    bp.connect(hp);
    hp.connect(ng);
    ng.connect(out(audio));
    src.start(at, Math.random() * 0.05);
    src.stop(at + noiseLen + 0.01);

    const osc = audio.createOscillator();
    osc.type = "sine";
    osc.frequency.setValueAtTime(thumpFrom * jitter, at);
    osc.frequency.exponentialRampToValueAtTime(thumpTo, at + thumpLen);
    const og = audio.createGain();
    og.gain.setValueAtTime(0.0001, at);
    og.gain.linearRampToValueAtTime(thumpGain, at + 0.002);
    og.gain.exponentialRampToValueAtTime(0.0001, at + thumpLen);
    osc.connect(og);
    og.connect(out(audio));
    osc.start(at);
    osc.stop(at + thumpLen + 0.01);
  }

  // 按下：咔
  function press() {
    const audio = ensureCtx();
    if (!audio) return;
    lastPressAt = performance.now();
    strike(audio, audio.currentTime, {
      band: 3300, q: 1.1, noiseGain: 0.24, noiseLen: 0.012,
      thumpFrom: 230, thumpTo: 120, thumpGain: 0.13, thumpLen: 0.034,
    });
  }

  // 抬起：哒（更轻、更高、更短）
  function release() {
    const audio = ensureCtx();
    if (!audio) return;
    strike(audio, audio.currentTime, {
      band: 5200, q: 1.4, noiseGain: 0.11, noiseLen: 0.007,
      thumpFrom: 360, thumpTo: 210, thumpGain: 0.05, thumpLen: 0.02,
    });
  }

  // 程序触发的完整咔哒（菜单、快捷操作等）；刚刚手动按过就不重复
  function click() {
    if (performance.now() - lastPressAt < 400) return;
    const audio = ensureCtx();
    if (!audio) return;
    const now = audio.currentTime;
    strike(audio, now, {
      band: 3300, q: 1.1, noiseGain: 0.22, noiseLen: 0.012,
      thumpFrom: 230, thumpTo: 120, thumpGain: 0.12, thumpLen: 0.034,
    });
    strike(audio, now + 0.07, {
      band: 5200, q: 1.4, noiseGain: 0.1, noiseLen: 0.007,
      thumpFrom: 360, thumpTo: 210, thumpGain: 0.045, thumpLen: 0.02,
    });
  }

  // 卡纸：电机憋停 + 刀齿啃纸打滑 + 硬卡住的“咚”，最后继电器断电“哒”
  function jam() {
    stopPreheat();
    const audio = ensureCtx(2600);
    if (!audio) return;
    const now = audio.currentTime;
    const stall = 0.46;

    const motor = audio.createOscillator();
    motor.type = "sawtooth";
    motor.frequency.setValueAtTime(96, now);
    motor.frequency.exponentialRampToValueAtTime(34, now + stall);
    const lp = audio.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.setValueAtTime(900, now);
    lp.frequency.exponentialRampToValueAtTime(220, now + stall);
    const mg = audio.createGain();
    mg.gain.setValueAtTime(0.0001, now);
    mg.gain.linearRampToValueAtTime(0.09, now + 0.03);
    mg.gain.setValueAtTime(0.09, now + stall - 0.05);
    mg.gain.exponentialRampToValueAtTime(0.0001, now + stall + 0.06);
    motor.connect(lp);
    lp.connect(mg);
    mg.connect(out(audio));
    motor.start(now);
    motor.stop(now + stall + 0.08);

    const grind = audio.createBufferSource();
    grind.buffer = makeNoiseBuffer(audio, stall + 0.1);
    const bp = audio.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.value = 520;
    bp.Q.value = 1.6;
    const ng = audio.createGain();
    ng.gain.setValueAtTime(0.0001, now);
    ng.gain.linearRampToValueAtTime(0.16, now + 0.02);
    ng.gain.exponentialRampToValueAtTime(0.0001, now + stall);
    const chatter = audio.createOscillator();
    chatter.type = "square";
    chatter.frequency.setValueAtTime(34, now);
    chatter.frequency.linearRampToValueAtTime(14, now + stall);
    const chatterDepth = audio.createGain();
    chatterDepth.gain.value = 0.09;
    chatter.connect(chatterDepth);
    chatterDepth.connect(ng.gain);
    grind.connect(bp);
    bp.connect(ng);
    ng.connect(out(audio));
    grind.start(now);
    grind.stop(now + stall + 0.1);
    chatter.start(now);
    chatter.stop(now + stall + 0.1);

    strike(audio, now + stall, {
      band: 1400, q: 0.9, noiseGain: 0.2, noiseLen: 0.03,
      thumpFrom: 140, thumpTo: 48, thumpGain: 0.22, thumpLen: 0.12,
    });
    strike(audio, now + stall + 0.2, {
      band: 5200, q: 1.4, noiseGain: 0.08, noiseLen: 0.006,
      thumpFrom: 380, thumpTo: 220, thumpGain: 0.04, thumpLen: 0.018,
    });
  }

  // 吸纸：一股由低到高、越来越急的吸气声
  function suck(duration = 1.1) {
    const audio = ensureCtx(2800);
    if (!audio) return;
    const now = audio.currentTime;
    // 吸尘器电机的低频轰鸣
    const hum = audio.createOscillator();
    hum.type = "sawtooth";
    hum.frequency.setValueAtTime(70, now);
    hum.frequency.exponentialRampToValueAtTime(150, now + duration * 0.8);
    const humLp = audio.createBiquadFilter();
    humLp.type = "lowpass";
    humLp.frequency.value = 420;
    const humG = audio.createGain();
    humG.gain.setValueAtTime(0.0001, now);
    humG.gain.exponentialRampToValueAtTime(0.035, now + 0.12);
    humG.gain.setValueAtTime(0.035, now + duration * 0.75);
    humG.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    hum.connect(humLp);
    humLp.connect(humG);
    humG.connect(out(audio));
    hum.start(now);
    hum.stop(now + duration + 0.05);
    const src = audio.createBufferSource();
    src.buffer = makeNoiseBuffer(audio, duration + 0.2);
    const bp = audio.createBiquadFilter();
    bp.type = "bandpass";
    bp.Q.value = 1.3;
    bp.frequency.setValueAtTime(320, now);
    bp.frequency.exponentialRampToValueAtTime(2400, now + duration);
    const g = audio.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.exponentialRampToValueAtTime(0.09, now + duration * 0.6);
    g.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    src.connect(bp);
    bp.connect(g);
    g.connect(out(audio));
    src.start(now);
    src.stop(now + duration + 0.1);
  }

  // 撤销：电机倒转 + 倒放的“嗖”（越来越响然后戛然而止）+ 几声倒吸的纸片声
  function rewind(duration = 1.1) {
    const audio = ensureCtx(duration * 1000 + 1500);
    if (!audio) return;
    const now = audio.currentTime;
    const motor = audio.createOscillator();
    motor.type = "sawtooth";
    motor.frequency.setValueAtTime(52, now);
    motor.frequency.exponentialRampToValueAtTime(118, now + duration * 0.7);
    motor.frequency.exponentialRampToValueAtTime(70, now + duration);
    const lp = audio.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 620;
    const mg = audio.createGain();
    mg.gain.setValueAtTime(0.0001, now);
    mg.gain.exponentialRampToValueAtTime(0.045, now + 0.08);
    mg.gain.setValueAtTime(0.045, now + duration * 0.85);
    mg.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    motor.connect(lp);
    lp.connect(mg);
    mg.connect(out(audio));
    motor.start(now);
    motor.stop(now + duration + 0.05);

    const src = audio.createBufferSource();
    src.buffer = makeNoiseBuffer(audio, duration + 0.1);
    const bp = audio.createBiquadFilter();
    bp.type = "bandpass";
    bp.Q.value = 1.1;
    bp.frequency.setValueAtTime(900, now);
    bp.frequency.exponentialRampToValueAtTime(3800, now + duration * 0.92);
    const ng = audio.createGain();
    ng.gain.setValueAtTime(0.0001, now);
    ng.gain.exponentialRampToValueAtTime(0.085, now + duration * 0.9);
    ng.gain.linearRampToValueAtTime(0.0001, now + duration * 0.95);
    src.connect(bp);
    bp.connect(ng);
    ng.connect(out(audio));
    src.start(now);
    src.stop(now + duration + 0.1);

    for (let i = 0; i < 5; i += 1) {
      strike(audio, now + duration * (0.25 + i * 0.13) + Math.random() * 0.04, {
        band: 4200, q: 1.6, noiseGain: 0.04, noiseLen: 0.012,
        thumpFrom: 600, thumpTo: 900, thumpGain: 0.015, thumpLen: 0.02,
      });
    }
  }

  // 机械计数器滚轮“嗒”：很轻很短，连续调用时 25ms 内只响一次
  let lastTick = 0;
  function tick() {
    const audio = ensureCtx(400);
    if (!audio) return;
    const now = audio.currentTime;
    if (now - lastTick < 0.025) return;
    lastTick = now;
    strike(audio, now, {
      band: 5200, q: 2.4, noiseGain: 0.016, noiseLen: 0.005,
      thumpFrom: 1900, thumpTo: 1500, thumpGain: 0.006, thumpLen: 0.01,
    });
  }

  // 卡通弹簧声：弹起放大是往上滑的“嘭~”，缩回去是往下滑的“啵”
  function boing(up = true) {
    const audio = ensureCtx(1400);
    if (!audio) return;
    const now = audio.currentTime;
    const osc = audio.createOscillator();
    osc.type = "sine";
    osc.frequency.setValueAtTime(up ? 170 : 460, now);
    osc.frequency.exponentialRampToValueAtTime(up ? 540 : 150, now + (up ? 0.2 : 0.16));
    const vib = audio.createOscillator();
    vib.frequency.value = up ? 21 : 26;
    const depth = audio.createGain();
    depth.gain.value = up ? 30 : 18;
    vib.connect(depth);
    depth.connect(osc.frequency);
    const g = audio.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(up ? 0.06 : 0.05, now + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, now + (up ? 0.34 : 0.24));
    osc.connect(g);
    g.connect(out(audio));
    osc.start(now);
    vib.start(now);
    osc.stop(now + 0.36);
    vib.stop(now + 0.36);
  }

  // 最后一大口：低低的“咕”
  function gulp() {
    const audio = ensureCtx(1600);
    if (!audio) return;
    const now = audio.currentTime;
    strike(audio, now, {
      band: 700, q: 0.9, noiseGain: 0.1, noiseLen: 0.04,
      thumpFrom: 190, thumpTo: 62, thumpGain: 0.2, thumpLen: 0.16,
    });
  }

  // 纸屑落进 Dock 废纸篓：一声闷闷的“噗”，接着一串纸屑陆续掉进桶里的沙沙声
  function trashLand(duration = 0.9) {
    const audio = ensureCtx(2600);
    if (!audio) return;
    const now = audio.currentTime;
    strike(audio, now, {
      band: 900, q: 0.8, noiseGain: 0.15, noiseLen: 0.05,
      thumpFrom: 120, thumpTo: 58, thumpGain: 0.15, thumpLen: 0.11,
    });
    const src = audio.createBufferSource();
    src.buffer = makeNoiseBuffer(audio, duration + 0.2);
    const bp = audio.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.value = 2600;
    bp.Q.value = 0.7;
    const g = audio.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(0.07, now + 0.06);
    g.gain.setValueAtTime(0.06, now + duration * 0.6);
    g.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    const grain = audio.createOscillator();
    grain.type = "square";
    grain.frequency.value = 23;
    const grainDepth = audio.createGain();
    grainDepth.gain.value = 0.03;
    grain.connect(grainDepth);
    grainDepth.connect(g.gain);
    src.connect(bp);
    bp.connect(g);
    g.connect(out(audio));
    src.start(now);
    src.stop(now + duration + 0.1);
    grain.start(now);
    grain.stop(now + duration + 0.1);
  }

  // 2. 纸张滑入碎纸口的轻脆“沙”摩擦声
  function slideIn() {
    const audio = ensureCtx();
    if (!audio) return;
    const now = audio.currentTime;
    const src = audio.createBufferSource();
    src.buffer = makeNoiseBuffer(audio, 0.14);
    const filter = audio.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.setValueAtTime(2400, now);
    filter.frequency.exponentialRampToValueAtTime(1200, now + 0.12);
    filter.Q.value = 1.6;
    const gain = audio.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.032, now + 0.025);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.13);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(out(audio));
    src.start(now);
  }

  // 3. 拖拽靠近碎纸口时的滚轴空转预热待命声
  function preheat(active) {
    if (!active) {
      stopPreheat();
      return;
    }
    const audio = ensureCtx(20000);
    if (!audio) return;
    stopPreheat();

    const now = audio.currentTime;
    const hum = audio.createOscillator();
    hum.type = "sawtooth";
    hum.frequency.setValueAtTime(34, now);
    hum.frequency.linearRampToValueAtTime(42, now + 0.18);

    const lp = audio.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 135;

    const gain = audio.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.018, now + 0.16);

    hum.connect(lp);
    lp.connect(gain);
    gain.connect(out(audio));
    hum.start(now);

    let done = false;
    stopPreheat = () => {
      if (done) return;
      done = true;
      try {
        const t = audio.currentTime;
        gain.gain.cancelScheduledValues(t);
        gain.gain.setTargetAtTime(0.0001, t, 0.04);
        hum.stop(t + 0.14);
      } catch {
        /* ignore */
      }
    };
  }

  // 5. 倒掉纸屑：机械活门弹开 + 整坨纸屑倾泻沙沙声
  function playDump() {
    const audio = ensureCtx();
    if (!audio) return;
    const now = audio.currentTime;

    // 活门卡扣弹开声
    const latch = audio.createOscillator();
    const latchGain = audio.createGain();
    latch.type = "triangle";
    latch.frequency.setValueAtTime(860, now);
    latch.frequency.exponentialRampToValueAtTime(220, now + 0.04);
    latchGain.gain.setValueAtTime(0.07, now);
    latchGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.045);
    latch.connect(latchGain);
    latchGain.connect(out(audio));
    latch.start(now);
    latch.stop(now + 0.05);

    // 整堆纸屑哗啦滑落
    const dur = 0.42;
    const src = audio.createBufferSource();
    src.buffer = makeNoiseBuffer(audio, dur);
    const filter = audio.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.setValueAtTime(1750, now + 0.02);
    filter.frequency.exponentialRampToValueAtTime(540, now + dur);
    filter.Q.value = 0.95;

    const gain = audio.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.068, now + 0.06);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(out(audio));
    src.start(now);
  }

  // 6. 碎纸 / 焚毁主音效（支持大文件吃力顿挫 + 满载闷响 + 继电器收尾）
  function play(ms, paper = {}, mode = "strip", { heavy = false, fillRatio = 0 } = {}) {
    stopCurrent();
    stopPreheat();
    const audio = ensureCtx(ms + 3000);
    if (!audio) return;

    const now = audio.currentTime;
    const duration = Math.max(0.38, ms / 1000);
    const tail = 0.22;

    if (mode === "burn") {
      // 焚毁模式：火焰起燃低鸣 + 噼啪火星爆裂 ASMR
      const fireNoise = audio.createBufferSource();
      fireNoise.buffer = makeNoiseBuffer(audio, 0.8);
      fireNoise.loop = true;

      const fireFilter = audio.createBiquadFilter();
      fireFilter.type = "bandpass";
      fireFilter.frequency.setValueAtTime(340, now);
      fireFilter.frequency.linearRampToValueAtTime(580, now + 0.14);
      fireFilter.frequency.linearRampToValueAtTime(260, now + duration);
      fireFilter.Q.value = 0.8;

      const fireGain = audio.createGain();
      fireGain.gain.setValueAtTime(0.0001, now);
      fireGain.gain.exponentialRampToValueAtTime(0.09, now + 0.08);
      fireGain.gain.setValueAtTime(0.075, now + Math.max(0.1, duration - 0.12));
      fireGain.gain.exponentialRampToValueAtTime(0.0001, now + duration + 0.15);

      fireNoise.connect(fireFilter);
      fireFilter.connect(fireGain);
      fireGain.connect(out(audio));
      fireNoise.start(now);

      // 随机噼啪火星爆裂点（复用缓存短缓冲并随机起点循环，不在动画起手生成十几万采样）
      const crackleBuf = crackleFor(audio);
      const crackle = audio.createBufferSource();
      crackle.buffer = crackleBuf;
      crackle.loop = true;
      const crackleFilter = audio.createBiquadFilter();
      crackleFilter.type = "highpass";
      crackleFilter.frequency.value = 1800;
      const crackleGain = audio.createGain();
      crackleGain.gain.value = 0.085;
      crackle.connect(crackleFilter);
      crackleFilter.connect(crackleGain);
      crackleGain.connect(out(audio));
      crackle.start(now, Math.random() * 0.65);

      let stopped = false;
      const end = () => {
        if (stopped) return;
        stopped = true;
        try {
          fireNoise.stop();
          crackle.stop();
        } catch {
          /* ignore */
        }
      };
      const timer = setTimeout(end, (duration + 0.2) * 1000);
      stopCurrent = () => {
        clearTimeout(timer);
        end();
      };
      return;
    }

    if (paper.kind === "matrix") {
      // 彩蛋 4：黑客帝国幽绿代码雨赛博数据流音频（极度温润轻柔，耳语级音量，绝无惊吓）
      const carrier = audio.createOscillator();
      const mod = audio.createOscillator();
      const modGain = audio.createGain();
      const masterGain = audio.createGain();
      const lowFilter = audio.createBiquadFilter();

      // 纯净柔和正弦波，低沉平静（240Hz~360Hz）
      carrier.type = "sine";
      mod.type = "sine";
      carrier.frequency.setValueAtTime(260, now);
      carrier.frequency.linearRampToValueAtTime(360, now + duration * 0.35);
      carrier.frequency.exponentialRampToValueAtTime(190, now + duration);

      mod.frequency.setValueAtTime(9, now);
      mod.frequency.linearRampToValueAtTime(22, now + duration);
      modGain.gain.setValueAtTime(35, now);

      mod.connect(modGain);
      modGain.connect(carrier.frequency);

      // 低通滤波切除 520Hz 以上频段，确保水润无刺耳高频
      lowFilter.type = "lowpass";
      lowFilter.frequency.setValueAtTime(520, now);

      // 峰值降至极其柔和的 0.015，平滑淡入淡出
      masterGain.gain.setValueAtTime(0.0001, now);
      masterGain.gain.linearRampToValueAtTime(0.015, now + 0.07);
      masterGain.gain.setValueAtTime(0.013, now + Math.max(0.07, duration - 0.08));
      masterGain.gain.exponentialRampToValueAtTime(0.0001, now + duration + 0.06);

      carrier.connect(lowFilter);
      lowFilter.connect(masterGain);
      masterGain.connect(out(audio));

      carrier.start(now);
      mod.start(now);

      // 极轻微的微弱赛博气泡音（耳语级 0.005，只增添科幻流动感，绝不惊吓）
      const blip = audio.createOscillator();
      const blipGain = audio.createGain();
      blip.type = "sine";
      blip.frequency.setValueAtTime(440, now + 0.04);
      blip.frequency.setValueAtTime(580, now + duration * 0.35);
      blipGain.gain.setValueAtTime(0.0001, now);
      blipGain.gain.setValueAtTime(0.005, now + 0.04);
      blipGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.08);
      blipGain.gain.setValueAtTime(0.004, now + duration * 0.35);
      blipGain.gain.exponentialRampToValueAtTime(0.0001, now + duration * 0.35 + 0.05);
      blip.connect(blipGain);
      blipGain.connect(out(audio));
      blip.start(now);
      blip.stop(now + duration + 0.1);

      let stopped = false;
      const end = () => {
        if (stopped) return;
        stopped = true;
        try {
          carrier.stop();
          mod.stop();
          blip.stop();
        } catch {
          /* ignore */
        }
      };
      const timer = setTimeout(end, (duration + 0.12) * 1000);
      stopCurrent = () => {
        clearTimeout(timer);
        end();
      };
      return;
    }

    // 相纸 / 设计稿专属特征：咬合初始带清脆的相纸涂层破裂微声
    if (paper.kind === "photo" || paper.kind === "design") {
      const snap = audio.createBufferSource();
      snap.buffer = makeNoiseBuffer(audio, 0.035);
      const snapFilter = audio.createBiquadFilter();
      snapFilter.type = "highpass";
      snapFilter.frequency.value = 2600;
      const snapGain = audio.createGain();
      snapGain.gain.setValueAtTime(0.035, now);
      snapGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.03);
      snap.connect(snapFilter);
      snapFilter.connect(snapGain);
      snapGain.connect(out(audio));
      snap.start(now);
    }

    // 条切 / 粒碎：纸张撕裂噪 + 刀齿调制 + 马达低鸣（大文件带顿挫降频再爆发！）
    const isHeavyDoc = heavy || paper.kind === "kraft" || paper.kind === "folder";
    const isGridDoc = paper.kind === "grid";

    const noise = audio.createBufferSource();
    noise.buffer = makeNoiseBuffer(audio, 0.55);
    noise.loop = true;

    const filter = audio.createBiquadFilter();
    filter.type = "bandpass";
    // 集纸仓越满，声音略微沉闷，模拟箱体共鸣变化
    const muffling = 1 - fillRatio * 0.16;
    const baseBite = (paper.bite || 760) * (mode === "cross" ? 1.26 : 1.0) * muffling;
    filter.frequency.setValueAtTime(baseBite * 0.88, now);
    filter.frequency.linearRampToValueAtTime(baseBite * 1.12, now + 0.07);
    if (isHeavyDoc) {
      // 大文件/厚重牛皮纸在 36%~54% 处模拟吃力卡顿，之后猛地咬破高频爆发
      filter.frequency.setValueAtTime(baseBite * 0.62, now + duration * 0.36);
      filter.frequency.setValueAtTime(baseBite * 0.58, now + duration * 0.52);
      filter.frequency.linearRampToValueAtTime(baseBite * 1.32, now + duration * 0.6);
    }
    filter.Q.value = mode === "cross" ? 1.12 : isGridDoc ? 0.95 : 0.72;

    const lfo = audio.createOscillator();
    const lfoGain = audio.createGain();
    lfo.type = "sawtooth";
    // 表格文件赋予点钞机般的爽快高频刷刷声
    lfo.frequency.value = mode === "cross" ? 28 : isGridDoc ? 32 : 17;
    lfoGain.gain.value = 0.022;

    const noiseGain = audio.createGain();
    noiseGain.gain.setValueAtTime(0.0001, now);
    noiseGain.gain.exponentialRampToValueAtTime(isHeavyDoc ? 0.088 : 0.072, now + 0.04);
    noiseGain.gain.setValueAtTime(isHeavyDoc ? 0.082 : 0.068, now + Math.max(0.06, duration - 0.09));
    noiseGain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    lfo.connect(lfoGain);
    lfoGain.connect(noiseGain.gain);
    noise.connect(filter);
    filter.connect(noiseGain);
    noiseGain.connect(out(audio));

    // 马达低鸣（带大文件降频闷吼 + 停机惯性减速）
    const motorHz = (paper.motor || 54) * (isHeavyDoc ? 0.82 : 1);
    const motor = audio.createOscillator();
    motor.type = "sawtooth";
    motor.frequency.setValueAtTime(motorHz * 0.85, now);
    motor.frequency.linearRampToValueAtTime(motorHz * 1.04, now + 0.06);
    if (isHeavyDoc) {
      motor.frequency.linearRampToValueAtTime(motorHz * 0.66, now + duration * 0.44);
      motor.frequency.linearRampToValueAtTime(motorHz * 1.15, now + duration * 0.6);
    }
    motor.frequency.setValueAtTime(motorHz, now + duration);
    motor.frequency.exponentialRampToValueAtTime(motorHz * 0.46, now + duration + tail);

    const motorFilter = audio.createBiquadFilter();
    motorFilter.type = "lowpass";
    motorFilter.frequency.value = isHeavyDoc ? 170 : 225;

    const motorGain = audio.createGain();
    motorGain.gain.setValueAtTime(0.0001, now);
    motorGain.gain.linearRampToValueAtTime(isHeavyDoc ? 0.065 : 0.038, now + 0.05);
    motorGain.gain.setValueAtTime(isHeavyDoc ? 0.06 : 0.035, now + duration);
    motorGain.gain.exponentialRampToValueAtTime(0.0001, now + duration + tail);

    motor.connect(motorFilter);
    motorFilter.connect(motorGain);
    motorGain.connect(out(audio));

    // 停机收尾“咔哒”继电器轻响
    const relay = audio.createOscillator();
    const relayGain = audio.createGain();
    relay.type = "triangle";
    relay.frequency.setValueAtTime(920, now + duration + tail * 0.85);
    relay.frequency.exponentialRampToValueAtTime(280, now + duration + tail * 0.85 + 0.02);
    relayGain.gain.setValueAtTime(0.0001, now);
    relayGain.gain.setValueAtTime(0.032, now + duration + tail * 0.85);
    relayGain.gain.exponentialRampToValueAtTime(0.0001, now + duration + tail * 0.85 + 0.025);
    relay.connect(relayGain);
    relayGain.connect(out(audio));

    noise.start(now);
    lfo.start(now);
    motor.start(now);
    relay.start(now + duration + tail * 0.85);
    relay.stop(now + duration + tail * 0.85 + 0.03);

    let stopped = false;
    const end = () => {
      if (stopped) return;
      stopped = true;
      try {
        noise.stop();
        lfo.stop();
        motor.stop();
      } catch {
        /* ignore */
      }
    };

    const timer = setTimeout(end, (duration + tail + 0.06) * 1000);
    stopCurrent = () => {
      clearTimeout(timer);
      end();
    };
  }

  // 对外接口：全部经过音效包。事件名见 docs/SOUNDS.md
  const modeEvent = (mode) => `shred.${mode === "cross" || mode === "burn" ? mode : "strip"}`;
  return {
    play(ms, paper, mode = "strip", opts) {
      const ev = modeEvent(mode);
      stopCurrent();
      stopPreheat();
      run(
        ev,
        () => play(ms, paper, mode, opts),
        { duration: Math.max(0.38, ms / 1000) + 0.22, holdMs: ms + 3000 },
        (stop) => {
          stopCurrent = stop;
        },
      );
    },
    click: () => run("key.click", click),
    press: () => run("key.press", press),
    release: () => run("key.release", release),
    jam: () => run("jam", jam),
    trashLand: (d) => run("pour.land", () => trashLand(d)),
    suck: (d) => run("pour.suck", () => suck(d)),
    gulp: () => run("pour.gulp", gulp),
    boing: (up = true) => run(up ? "pour.pop" : "pour.shrink", () => boing(up)),
    rewind: (d) => run("undo.rewind", () => rewind(d)),
    tick: () => run("counter.tick", () => tick()),
    slideIn: () => run("paper.in", slideIn),
    playDump: () => run("bin.dump", playDump),
    preheat(active) {
      if (!active) {
        stopPreheat();
        return;
      }
      stopPreheat();
      run(
        "motor.preheat",
        () => preheat(true),
        { loop: true, holdMs: 20000 },
        (stop) => {
          stopPreheat = stop;
        },
      );
    },
    setPack,
    setMuted,
    get muted() {
      return muted;
    },
    // 诊断用：音频引擎当前状态（muted / none / running / suspended …）
    state() {
      if (muted) return "muted";
      return ctx ? ctx.state : "none";
    },
  };
}
