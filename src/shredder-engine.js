// 真实照片级切片碎纸引擎 (True Sliced Paper Physics + Static Pile Baking)：
// 1. 真实画面切片：把待碎纸张（含缩略图/文档纹理）精确纵向切成 18~20 列真实纹理纸条，
//    上方纸张底边先入刀口，下方就同步先吐出底边画面像素，上下严丝合缝！
// 2. 告别“泡面波浪”：真实纸张带挺度与刀辊压出的优雅微弧（C-curve），配真实刀切利落边缘与柔和接触投影
// 3. 真实杂乱蓬松堆叠 + 离屏烘培：落地自然交错斜靠并迅速静止，烘培到底层画布永不消失且满帧 60fps

function parseHex(hex) {
  const clean = (hex || "#f3ecdf").replace("#", "");
  const n = Number.parseInt(clean, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgbStr(c, alpha = 1) {
  return alpha < 1 ? `rgba(${c[0]},${c[1]},${c[2]},${alpha})` : `rgb(${c[0]},${c[1]},${c[2]})`;
}

// 将图片或文档纸张生成标准 180x132 源纹理画布，用于精准切片
function createSheetTexture(paper, img) {
  const w = 180;
  const h = 132;
  const off = document.createElement("canvas");
  off.width = w;
  off.height = h;
  const c = off.getContext("2d");

  const tone = parseHex(paper.tone);
  const accent = parseHex(paper.accent);
  const ink = parseHex(paper.ink);

  // 彩蛋 4：黑客帝国幽绿代码雨 (Matrix Stream) 真实切片纹理
  if (paper.kind === "matrix") {
    c.fillStyle = "#010803";
    c.fillRect(0, 0, w, h);

    // 幽绿 CRT 扫描线背景
    c.fillStyle = "rgba(0, 255, 102, 0.06)";
    for (let y = 0; y < h; y += 3) {
      c.fillRect(0, y, w, 1);
    }

    // 纵向下坠幽绿代码字符流
    const glyphs = "0123456789ABCDEF<>/{}$#*+=-_[]FNLETRS";
    const cols = 18;
    const colStep = w / cols;
    c.font = "bold 8.5px ui-monospace, 'SF Mono', Menlo, monospace";
    c.textAlign = "center";

    for (let col = 0; col < cols; col += 1) {
      const cx = col * colStep + colStep * 0.5;
      const seed = (col * 37) % h;
      for (let r = 0; r < 13; r += 1) {
        const cy = (seed + r * 10) % h;
        const char = glyphs[Math.floor(Math.random() * glyphs.length)];
        if (r === 0) {
          c.fillStyle = "#f0fff4"; // 最前端高亮青白发光字符
        } else if (r <= 2) {
          c.fillStyle = "#34d399"; // 亮绿
        } else if (r <= 6) {
          c.fillStyle = "#059669"; // 矩阵纯绿
        } else {
          c.fillStyle = "#022c22"; // 幽暗拖尾
        }
        c.fillText(char, cx, cy + 8);
      }
    }
    return off;
  }

  if (img && img.complete && img.naturalWidth > 0) {
    // 带极细白边的真实缩略图画面
    c.fillStyle = "#f7f5f0";
    c.fillRect(0, 0, w, h);
    const pad = 4;
    const dw = w - pad * 2;
    const dh = h - pad * 2;
    const imgRatio = img.naturalWidth / img.naturalHeight;
    const boxRatio = dw / dh;
    let sx = 0;
    let sy = 0;
    let sw = img.naturalWidth;
    let sh = img.naturalHeight;
    if (imgRatio > boxRatio) {
      sw = img.naturalHeight * boxRatio;
      sx = (img.naturalWidth - sw) * 0.5;
    } else {
      sh = img.naturalWidth / boxRatio;
    }
    c.drawImage(img, sx, sy, sw, sh, pad, pad, dw, dh);
    return off;
  }

  // 无图片缩略图时，合成逼真的文档纸面纹理（页眉色块 + 缩微段落线条）
  c.fillStyle = rgbStr(tone);
  c.fillRect(0, 0, w, h);

  // 顶部色带
  c.fillStyle = rgbStr(accent, 0.88);
  c.fillRect(0, 0, w, 22);

  // 纸面印刷行纹
  c.fillStyle = rgbStr(ink, 0.24);
  for (let y = 34; y < h - 10; y += 11) {
    const lineW = (y % 33 === 0 ? 0.62 : 0.84) * (w - 28);
    c.fillRect(14, y, lineW, 3);
  }

  if (paper.kind === "grid") {
    c.strokeStyle = rgbStr(accent, 0.26);
    c.lineWidth = 1;
    for (let x = 36; x < w; x += 36) {
      c.beginPath();
      c.moveTo(x, 22);
      c.lineTo(x, h);
      c.stroke();
    }
  }

  return off;
}

export function loadImageAsync(url) {
  if (!url) return Promise.resolve(null);
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

import { DEFAULT_MOTION } from "./packs/motion-defaults.js";

export function createShredderEngine(canvas, { onCountChange } = {}) {
  const ctx = canvas.getContext("2d");
  // 系统「减弱动态效果」：纸屑照样切、照样落进仓里（以前一片都不生成，碎纸机看起来像坏了），
  // 只是纸堆不晃（impulse）。中途改了系统设置也跟着变
  const reduceMq = window.matchMedia("(prefers-reduced-motion: reduce)");
  let reduce = reduceMq.matches;
  reduceMq.addEventListener?.("change", (e) => {
    reduce = e.matches;
  });

  // 落稳的纸堆单独一层画布，叠在纸屑画布下面（DOM 里的兄弟节点）。
  // 以前每一帧都要把整个纸堆旋转着重画到主画布上（纸堆越大、分辨率越高越贵），
  // 现在纸堆只在有新纸屑落稳时才画一笔，晃动交给 CSS transform（合成器做，不占主线程）。
  // 主画布每帧只画还在飘、还在进刀的那几十片。
  const bakedCanvas = document.createElement("canvas");
  const bakedCtx = bakedCanvas.getContext("2d");
  const pileLayer = !!canvas.parentNode && typeof canvas.parentNode.insertBefore === "function";
  let pileTf = "";
  if (pileLayer) {
    bakedCanvas.id = "shred-pile";
    bakedCanvas.setAttribute("aria-hidden", "true");
    canvas.parentNode.insertBefore(bakedCanvas, canvas);
  }
  // 纸堆层和纸屑画布对齐（皮肤换了、界面缩放了都要重新对一下）
  function syncPileBox() {
    if (!pileLayer) return;
    const st = bakedCanvas.style;
    st.left = `${canvas.offsetLeft}px`;
    st.top = `${canvas.offsetTop}px`;
    const z = getComputedStyle(canvas).zIndex;
    st.zIndex = z && z !== "auto" ? z : "2";
  }
  if (pileLayer && typeof ResizeObserver === "function") {
    new ResizeObserver(() => syncPileBox()).observe(canvas.parentNode);
  }
  let pileShown = false;
  function setPileTransform(tf) {
    if (!pileLayer || tf === pileTf) return;
    pileTf = tf;
    const show = tf !== "hidden";
    if (show !== pileShown) {
      pileShown = show;
      bakedCanvas.style.visibility = show ? "visible" : "hidden"; // 只重绘，不重排
    }
    if (show) bakedCanvas.style.transform = tf;
  }

  let width = 244;
  let height = 224;
  let pixelScale = 1; // 界面缩放倍数，画布分辨率跟着走，放大不发糊
  let dpr = Math.min(window.devicePixelRatio || 1, 2);

  const SLOT_Y = 0;
  const PAPER_WIDTH = 168;
  const BIN_PADDING_X = 12;
  let BIN_FLOOR_Y = 170;
  let MAX_PILE_HEIGHT = 128;
  let VOLUME_SCALE = 1; // 纸屑压实系数：越小，同样的仓能装越多份文件
  const REPOSE_STEP = 7; // 纸堆休止角：相邻两格最大落差，超出就向两边塌
  // 纸屑下落、堆叠的手感（来自动效包的 shred 组，见 docs/MOTION.md）
  let MO = { ...DEFAULT_MOTION.shred };
  function setMotion(m) {
    MO = { ...DEFAULT_MOTION.shred, ...(m || {}) };
  }

  let activeStrips = []; // 正在从出纸口同步切出的真实纹理纸条
  let strips = []; // 切断后正在下落或阻尼落稳中的纸条
  let chips = []; // 粒状粉碎模式的小纸片（也带真实切片纹理！）
  let ashes = []; // 焚毁模式：焦黑灰烬片（带灼热余温红边，落底后冷却烘培成炭渣堆）
  let embers = []; // 焚毁模式：漂浮闪烁的橙红火星余烬
  let bakedCount = 0;
  // 每一片落稳的纸屑都记一份档案（怎么画它，见 recordOf），倒进废纸篓 / 撤销时一片片原样现画出来
  let records = [];
  const RECORD_CAP = 900; // 再多就把最底下的合进 residue（反正被压在下面）
  let residue = null;
  let residueCtx = null;
  let residueUsed = false;
  let dumping = false;
  let dumpOffsetY = 0;
  let dumpVy = 0;
  let rafId = 0;
  let lastTime = 0;
  let lastNotifiedCount = 0;

  // 亚克力集纸仓物理晃动与弹性惯性系统 (Jiggle Spring-Damper Physics)
  // 当上下拖动机身、鼠标划过仓体或落纸冲击时，纸堆产生极度逼真的物理倾斜与微震回弹
  let jiggleX = 0;
  let jiggleY = 0;
  let jiggleAngle = 0;
  let jiggleVx = 0;
  let jiggleVy = 0;
  let jiggleVa = 0;

  const JIGGLE_K = 210; // 弹簧刚度 (轻质纸堆果冻弹性)
  const JIGGLE_DAMP = 17; // 阻尼系数 (迅速收敛沉实，不拖泥带水)
  const JIGGLE_K_ROT = 240;
  const JIGGLE_DAMP_ROT = 19;

  const BUCKETS = 40;
  let pileHeight = new Float32Array(BUCKETS);
  // 已经合进底层图（residue）的那些纸屑占的高度：重铺纸堆时它们没有档案了，体积要单独记着，
  // 不然撤销 / 换皮肤后仓会“变空”，满仓判断也跟着错
  const residueHeight = new Float32Array(BUCKETS);

  let skinKind = "";
  let skinTone = "dark";

  function syncSkinMeta() {
    const m = canvas.closest?.("#machine");
    if (m) {
      skinKind = m.dataset.skinKind || "";
      skinTone = m.dataset.tone || "dark";
    }
  }

  function resetFloor() {
    pileHeight.fill(0);
  }

  function clearBaked() {
    clearTimeout(mergeTimer);
    mergeTimer = 0;
    resetFloor();
    bakedCtx.setTransform(1, 0, 0, 1, 0, 0);
    bakedCtx.clearRect(0, 0, bakedCanvas.width, bakedCanvas.height);
    records = [];
    residueUsed = false;
    residueHeight.fill(0);
    if (residueCtx) {
      residueCtx.save();
      residueCtx.setTransform(1, 0, 0, 1, 0, 0);
      residueCtx.clearRect(0, 0, residue.width, residue.height);
      residueCtx.restore();
    }
    bakedCount = 0;
    dumpOffsetY = 0;
    dumpVy = 0;
  }

  // 只清空已经落稳的纸堆，保留空中正在进刀/下落的纸屑（用于减弱动态效果下边碎纸边点清仓）
  function clearSettled() {
    clearBaked();
    lastNotifiedCount = -999;
    notifyIfNeeded();
    ensureLoop();
  }

  // rebuild：改完尺寸后按档案重铺纸堆（设成画布尺寸会把画布清空）
  function resize(w = width, h = height, { floor, maxPile, volume } = {}, rebuild = true) {
    syncSkinMeta();
    if (volume != null) VOLUME_SCALE = volume;
    const old = { w: width, h: height, floor: BIN_FLOOR_Y, maxPile: MAX_PILE_HEIGHT };
    const changed = w !== width || h !== height || (floor != null && floor !== BIN_FLOOR_Y) || (maxPile != null && maxPile !== MAX_PILE_HEIGHT);
    width = w;
    height = h;
    if (floor != null) BIN_FLOOR_Y = floor;
    if (maxPile != null) MAX_PILE_HEIGHT = maxPile;
    if (dumping) {
      activeStrips = [];
      strips = [];
      chips = [];
      ashes = [];
      embers = [];
      dumping = false;
      clearBaked();
    }
    const keep = rebuild && totalScraps() > 0;
    if (changed && keep) {
      // 换皮肤换了仓的大小：以前直接把纸屑全清空（换个主题纸屑就没了，撤销也演不出来）。
      // 现在落稳的按新仓的比例挪过去；还在空中、正在进刀的几十片直接丢掉（看不出来）
      mergeOld();
      activeStrips = [];
      strips = [];
      chips = [];
      ashes = [];
      embers = [];
      dumping = false;
      const sx = (width - BIN_PADDING_X * 2) / Math.max(1, old.w - BIN_PADDING_X * 2);
      const sy = MAX_PILE_HEIGHT / Math.max(1, old.maxPile);
      for (const r of records) {
        r.x = BIN_PADDING_X + (r.x - BIN_PADDING_X) * sx;
        r.y = BIN_FLOOR_Y - (old.floor - r.y) * sy;
      }
      for (let i = 0; i < BUCKETS; i += 1) residueHeight[i] = Math.min(MAX_PILE_HEIGHT, residueHeight[i] * sy);
      if (residueUsed && residue) {
        const prev = residue;
        residue = null;
        ensureResidue(); // 新尺寸
        residueCtx.save();
        residueCtx.setTransform(2 * sx, 0, 0, 2 * sy, 2 * (BIN_PADDING_X - BIN_PADDING_X * sx), 2 * (BIN_FLOOR_Y - old.floor * sy));
        residueCtx.drawImage(prev, 0, 0, old.w, old.h);
        residueCtx.restore();
        residueUsed = true;
      }
    }
    dpr = Math.min((window.devicePixelRatio || 1) * pixelScale, 4);
    const pw = Math.max(1, Math.round(width * dpr));
    const ph = Math.max(1, Math.round(height * dpr));
    canvas.width = pw;
    canvas.height = ph;
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    bakedCanvas.width = pw;
    bakedCanvas.height = ph;
    bakedCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (pileLayer) {
      bakedCanvas.style.width = `${width}px`;
      bakedCanvas.style.height = `${height}px`;
      bakedCanvas.style.transformOrigin = `${width / 2}px ${BIN_FLOOR_Y}px`;
      syncPileBox();
      requestAnimationFrame(syncPileBox); // 皮肤的 CSS 变量可能下一帧才生效
    }
    if (keep) rebuildPile();
  }

  function bucketIndex(x) {
    const usable = width - BIN_PADDING_X * 2;
    const norm = Math.max(0, Math.min(0.999, (x - BIN_PADDING_X) / usable));
    return Math.floor(norm * BUCKETS);
  }

  function getSurfaceY(x) {
    return BIN_FLOOR_Y - pileHeight[bucketIndex(x)];
  }

  function getSurfaceSlope(x) {
    const idx = bucketIndex(x);
    const left = pileHeight[Math.max(0, idx - 2)];
    const right = pileHeight[Math.min(BUCKETS - 1, idx + 2)];
    return Math.atan2(left - right, 24) * 0.7;
  }

  function depositVolume(x, thickness, spread = 4, arr = pileHeight) {
    const center = bucketIndex(x);
    for (let offset = -spread; offset <= spread; offset += 1) {
      const idx = center + offset;
      if (idx < 0 || idx >= BUCKETS) continue;
      const t = offset / (spread + 1);
      const weight = 0.5 * (1 + Math.cos(t * Math.PI));
      arr[idx] = Math.min(MAX_PILE_HEIGHT, arr[idx] + thickness * VOLUME_SCALE * weight);
    }
    relaxPile(arr);
  }

  const depositRecord = (r, arr = pileHeight) => depositVolume(r.x, r.vol?.[0] ?? 0.8, r.vol?.[1] ?? 3, arr);

  // 按档案把纸堆整个重铺一遍（撤销拿走一部分、换皮肤换了仓的大小之后）
  function rebuildPile() {
    bakedCtx.setTransform(1, 0, 0, 1, 0, 0);
    bakedCtx.clearRect(0, 0, bakedCanvas.width, bakedCanvas.height);
    bakedCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (residueUsed && residue) bakedCtx.drawImage(residue, 0, 0, width, height);
    for (const r of records) drawRecord(bakedCtx, r);
    pileHeight.set(residueUsed ? residueHeight : new Float32Array(BUCKETS));
    for (const r of records) depositRecord(r);
    bakedCount = records.length + (residueUsed ? 1 : 0);
    lastNotifiedCount = -999;
    notifyIfNeeded();
    ensureLoop();
  }

  // 纸堆自然塌落：中间堆高了会往两边滑，仓才能被真正装满
  function relaxPile(h = pileHeight) {
    for (let pass = 0; pass < 3; pass += 1) {
      for (let i = 0; i < BUCKETS - 1; i += 1) {
        const d = h[i] - h[i + 1];
        if (d > REPOSE_STEP) {
          const move = (d - REPOSE_STEP) * 0.5;
          h[i] -= move;
          h[i + 1] += move;
        } else if (-d > REPOSE_STEP) {
          const move = (-d - REPOSE_STEP) * 0.5;
          h[i + 1] -= move;
          h[i] += move;
        }
      }
    }
  }

  function totalScraps() {
    return activeStrips.length + strips.length + chips.length + ashes.length + bakedCount;
  }

  function getFillRatio() {
    let sum = 0;
    for (let i = 0; i < BUCKETS; i += 1) sum += pileHeight[i];
    const avg = sum / BUCKETS;
    return Math.max(0, Math.min(1, avg / (MAX_PILE_HEIGHT * 0.9)));
  }

  function notifyIfNeeded() {
    const count = totalScraps();
    if ((count > 0) !== (lastNotifiedCount > 0) || Math.abs(count - lastNotifiedCount) >= 5) {
      lastNotifiedCount = count;
      onCountChange?.(count, getFillRatio());
    }
  }

  function ensureLoop() {
    if (rafId) return;
    lastTime = performance.now();
    rafId = requestAnimationFrame(tick);
  }

  // opts.texture：外部画好的整张纸（拟物纸材）；opts.paperWidth / paperHeight：纸张显示尺寸
  function beginFeed(paper, mode = "strip", thumbImg = null, opts = {}) {
    if (dumping) {
      dumping = false;
      strips = [];
      chips = [];
      ashes = [];
      clearBaked();
    }

    // 本张纸的切片纹理：优先用拟物纸材画好的整张纸；代码雨彩蛋保留专属纹理
    const texture = opts.texture && paper.kind !== "matrix" ? opts.texture : createSheetTexture(paper, thumbImg);
    const owner = opts.owner ?? null; // 这些纸屑属于哪个文件（撤销时只拿它的）
    if (texture && !texture._pw) texture._pw = opts.paperWidth || PAPER_WIDTH; // 给 slim() 用
    const PW = Math.max(60, Math.min(width - BIN_PADDING_X * 2 - 6, opts.paperWidth || PAPER_WIDTH));
    const PH = opts.paperHeight || 126;
    const startX = (width - PW) / 2;

    if (mode === "burn") {
      // 焚毁/碳化模式：焦黑碳化灰烬片 + 明亮橙红余烬火星
      let lastRowProgress = 0;
      const cols = 13;
      const colW = PW / cols;
      const totalRows = 12;
      const step = 1 / totalRows;

      return {
        update(progress) {
          while (progress >= lastRowProgress + step * 0.45 && lastRowProgress < 1) {
            lastRowProgress += step;
            for (let c = 0; c < cols; c += 1) {
              const x = startX + c * colW + colW * 0.5 + (Math.random() - 0.5) * 4;
              const spread = (c / (cols - 1) - 0.5) * 2;
              const toneVal = 24 + Math.floor(Math.random() * 26);
              ashes.push({
                owner,
                x,
                y: SLOT_Y + 2 + Math.random() * 4,
                vx: spread * (16 + Math.random() * 28) + (Math.random() - 0.5) * 26,
                vy: 62 + Math.random() * 58,
                w: 7 + Math.random() * 8,
                h: 5 + Math.random() * 6,
                angle: (Math.random() - 0.5) * 1.4,
                va: (Math.random() - 0.5) * 6,
                heat: 0.75 + Math.random() * 0.45, // 刚出来带着灼热橙红余温，落底冷却成灰
                shade: toneVal,
                settled: false,
                restAngle: (Math.random() - 0.5) * 2.1,
              });

              // 伴随火星余烬
              if (Math.random() < 0.55) {
                embers.push({
                  x: x + (Math.random() - 0.5) * 6,
                  y: SLOT_Y + 2 + Math.random() * 6,
                  vx: spread * (24 + Math.random() * 34) + (Math.random() - 0.5) * 32,
                  vy: 30 + Math.random() * 75,
                  size: 1.4 + Math.random() * 2.1,
                  life: 0.65 + Math.random() * 0.7,
                  age: 0,
                  phase: Math.random() * Math.PI * 2,
                });
              }
            }
            notifyIfNeeded();
            ensureLoop();
          }
        },
        finish() {
          this.update(1.01);
        },
      };
    }

    if (mode === "cross") {
      let lastRowProgress = 0;
      const cols = 15;
      const colW = PW / cols;
      const srcColW = texture.width / cols;
      const totalRows = 11;
      const srcRowH = texture.height / totalRows;
      const step = 1 / totalRows;

      return {
        update(progress) {
          while (progress >= lastRowProgress + step * 0.5 && lastRowProgress < 1) {
            const rowIndex = Math.min(totalRows - 1, Math.floor(lastRowProgress * totalRows));
            // 底边先入刀口，所以从最底行 (totalRows - 1 - rowIndex) 开始往上切！
            const srcY = (totalRows - 1 - rowIndex) * srcRowH;
            lastRowProgress += step;

            for (let c = 0; c < cols; c += 1) {
              const x = startX + c * colW + colW * 0.5 + (Math.random() - 0.5) * 1.6;
              const spread = (c / (cols - 1) - 0.5) * 2;
              chips.push({
                owner,
                texture,
                sx: c * srcColW,
                sy: srcY,
                sw: srcColW,
                sh: srcRowH,
                x,
                y: SLOT_Y + 2 + Math.random() * 3,
                vx: spread * (18 + Math.random() * 26) + (Math.random() - 0.5) * 22,
                vy: 105 + Math.random() * 65,
                w: colW * 0.88,
                h: 9.5 + Math.random() * 3,
                angle: (Math.random() - 0.5) * 0.7,
                va: (Math.random() - 0.5) * 8,
                flip: Math.random() * Math.PI * 2,
                vflip: 5 + Math.random() * 6,
                settled: false,
                restAngle: (Math.random() - 0.5) * 1.7,
                vt: (150 + Math.random() * 70) * MO.fall,
                phase: Math.random() * Math.PI * 2,
                fw: (6 + Math.random() * 5) * MO.flutter,
                famp: (55 + Math.random() * 65) * (paper.sway || 1) * MO.sway,
              });
            }
            notifyIfNeeded();
            ensureLoop();
          }
        },
        finish() {
          this.update(1.01);
        },
      };
    }

    // 条切模式 (strip)：18 根真实纹理切片纸条（自然挺度 + 优雅微弧，绝不是泡面波浪）
    // 纸条根数跟纸宽走（约 9px 一根），长度跟纸高走
    const count = Math.max(8, Math.min(22, Math.round(PW / 9.3)));
    const colW = PW / count;
    const srcColW = texture.width / count;
    const fullLen = Math.max(60, Math.min(108, PH * 0.62)); // 真实比例细长纸条
    const session = [];

    for (let i = 0; i < count; i += 1) {
      const normX = (i / (count - 1)) * 2 - 1;
      const anchorX = startX + i * colW + colW * 0.5;

      // 真实纸张经滚轴切出后的轻微单弧弯度（只弯 3~8px，自然优雅、绝不扭成面条）
      const bendSign = i % 2 === 0 ? 1 : -1;
      const feedBend = bendSign * (2.5 + Math.random() * 4.5) + normX * 4;
      const restBend = bendSign * (5 + Math.random() * 7.5);

      const strip = {
        owner,
        texture,
        sx: i * srcColW,
        sw: srcColW,
        anchorX,
        w: colW - 1.2, // 清晰的刀切间隙
        progress: 0,
        fullLen: fullLen * (0.94 + Math.random() * 0.12),
        splay: normX * (0.09 + Math.random() * 0.06) + (Math.random() - 0.5) * 0.04,
        feedBend,
        restBend,
        jitterX: 0,
      };
      session.push(strip);
      activeStrips.push(strip);
    }

    notifyIfNeeded();
    ensureLoop();

    return {
      update(progress) {
        const p = Math.max(0, Math.min(1, progress));
        for (const s of session) {
          s.progress = p;
          s.jitterX = (Math.random() - 0.5) * 0.55;
        }
      },
      finish() {
        this.update(1);
        for (const s of session) {
          const idx = activeStrips.indexOf(s);
          if (idx !== -1) activeStrips.splice(idx, 1);

          // 脱离刀口时保持当前角度和位置无缝衔接，绝不瞬移！
          const startAngle = Math.PI * 0.5 + s.splay;
          const x = s.anchorX + Math.sin(s.splay) * s.fullLen * 0.45;
          const y = SLOT_Y + s.fullLen * 0.5;
          // 落底时自然随机斜躺或横叠（±42° 到接近水平，像真实散落的一堆纸条）
          const fallSign = Math.random() < 0.5 ? -1 : 1;
          const naturalAngle = fallSign * (0.08 + Math.random() * 0.55);
          const sway = paper.sway || 1;

          // 刀口处抖落的细小纸屑：比纸条轻，飘得更久
          if (Math.random() < MO.dust) {
            const dustH = 3 + Math.random() * 3;
            chips.push({
                owner,
              texture: s.texture,
              sx: s.sx,
              sy: Math.random() * (s.texture.height - 8),
              sw: s.sw,
              sh: 8,
              x: s.anchorX + (Math.random() - 0.5) * 6,
              y: SLOT_Y + s.fullLen * (0.6 + Math.random() * 0.3),
              vx: (Math.random() - 0.5) * 40,
              vy: 10 + Math.random() * 30,
              w: s.w * (0.6 + Math.random() * 0.4),
              h: dustH,
              angle: (Math.random() - 0.5) * 1.2,
              va: (Math.random() - 0.5) * 6,
              flip: Math.random() * Math.PI * 2,
              vflip: 4 + Math.random() * 5,
              settled: false,
              restAngle: (Math.random() - 0.5) * 2.4,
              dust: true,
              vt: (70 + Math.random() * 45) * MO.fall,
              phase: Math.random() * Math.PI * 2,
              fw: (6 + Math.random() * 5) * MO.flutter,
              famp: (70 + Math.random() * 60) * sway * MO.sway,
            });
          }

          strips.push({
            owner,
            texture: s.texture,
            sx: s.sx,
            sw: s.sw,
            x,
            y,
            vx: s.splay * 95 + (Math.random() - 0.5) * 48,
            vy: 68 + Math.random() * 44,
            angle: startAngle,
            targetAngle: naturalAngle,
            w: s.w,
            len: s.fullLen,
            bend: s.feedBend,
            restBend: s.restBend,
            shade: (Math.random() - 0.5) * 0.14, // 每根纸条受光角度微差
            state: "falling",
            // 飘落：空气阻力决定终端速度，左右摆动 + 来回翻折
            age: 0,
            vt: ((210 + Math.random() * 90) / Math.max(0.6, sway)) * MO.fall,
            phase: Math.random() * Math.PI * 2,
            fw: (4.2 + Math.random() * 3.2) * MO.flutter,
            famp: (70 + Math.random() * 70) * sway * MO.sway,
            baseBend: s.feedBend,
            wobble: 0,
            settleT: 0,
            startSettleAngle: 0,
            startSettleY: 0,
            startSettleBend: 0,
            restY: 0,
          });
        }
        notifyIfNeeded();
      },
    };
  }

  function dump() {
    if (!totalScraps()) return;
    for (const o of strips) o.frozen = false;
    for (const o of chips) o.frozen = false;
    for (const o of ashes) o.frozen = false;
    dumping = true;
    dumpVy = 125;
    resetFloor();

    for (const r of strips) {
      r.state = "falling";
      r.vt = 0; // 倒纸屑时整团直接掉，不再飘
      r.wobble = 0;
      r.vy = 95 + Math.random() * 140;
      r.vx = (Math.random() - 0.5) * 65;
    }
    for (const c of chips) {
      c.settled = false;
      c.waitBake = false;
      c.vt = 4000;
      c.famp = 0;
      c.vy = 95 + Math.random() * 135;
      c.vx = (Math.random() - 0.5) * 65;
      c.va = (Math.random() - 0.5) * 10;
    }
    for (const a of ashes) {
      a.settled = false;
      a.vy = 95 + Math.random() * 130;
      a.vx = (Math.random() - 0.5) * 60;
    }
    ensureLoop();
  }

  // 高性能绘制带真实源图切片纹理 + 优雅微弧的纸条
  // 关键优化：动态帧彻底禁用 shadowBlur（避免每帧数百次软件高斯模糊导致卡顿），
  // 改用零开销微偏移阴影层，仅在最终烘培或单次描边时保持立体层次，稳定满帧 60fps+
  function drawRealStrip(
    targetCtx,
    { texture, sx, sw, cx, cy, angle, len, w, bend, progress = 1, fromTop = false, shade = 0, withShadow = false, segs: segCount = 5, lean = false },
  ) {
    if (len < 2 || progress <= 0.01) return;

    // 分几截画出弯曲：空中纸条很多时用 3 截（看不出差别，绘制量少 40%）
    const segs = segCount;
    const totalSrcH = texture.height * progress;
    const srcStartY = texture.height - totalSrcH;
    const srcSegH = totalSrcH / segs;

    // 先算好每一截的位置
    const parts = [];
    for (let i = 0; i < segs; i += 1) {
      const t0 = i / segs;
      const t1 = (i + 1) / segs;
      const u0 = fromTop ? t0 * len : (t0 - 0.5) * len;
      const u1 = fromTop ? t1 * len : (t1 - 0.5) * len;
      const y0 = fromTop ? t0 * t0 * bend : (t0 - 0.5) * (t0 - 0.5) * 4 * bend - bend * 0.5;
      const y1 = fromTop ? t1 * t1 * bend : (t1 - 0.5) * (t1 - 0.5) * 4 * bend - bend * 0.5;
      const dx = u1 - u0;
      const dy = y1 - y0;
      parts.push({ i, tm: (t0 + t1) * 0.5, u0, y0, a: Math.atan2(dy, dx) - Math.PI * 0.5, l: Math.hypot(dx, dy) + 0.7 });
    }

    // 省力画法（空中纸条多的时候用）：每截只贴一次纸面，不画明暗和刀切边，也不 save/restore，
    // 直接算好每一截的变换矩阵。连续碎纸时空中有四五十条，每条 5 截 × 6 个绘制命令，
    // 实测这部分是卡顿的大头（主线程不忙、画面却掉到 45 帧：时间花在 WebKit 真正把这些命令画出来）。
    // 纸条在空中飞得很快、只有几像素宽，少了明暗看不出来。只用于主画布（基础变换是 dpr 缩放）
    if (lean) {
      const ca = Math.cos(angle);
      const sa = Math.sin(angle);
      for (const p of parts) {
        const px = cx + p.u0 * ca - p.y0 * sa;
        const py = cy + p.u0 * sa + p.y0 * ca;
        const c = Math.cos(angle + p.a) * dpr;
        const s = Math.sin(angle + p.a) * dpr;
        targetCtx.setTransform(c, s, -s, c, px * dpr, py * dpr);
        targetCtx.drawImage(texture, sx, srcStartY + p.i * srcSegH, sw, Math.max(1, srcSegH + 0.4), -w * 0.5, 0, w, p.l);
      }
      targetCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      return;
    }

    targetCtx.save();
    targetCtx.translate(cx, cy);
    targetCtx.rotate(angle);

    // 投影：只在落稳烘焙时画一次，用真实模糊，纸堆才有一层压一层的厚度
    if (withShadow && liteShadow) {
      // 批量重画时的省力版投影：两层错开的半透明暗条代替真模糊（模糊很贵，一次画几百片会卡）
      targetCtx.save();
      for (const [ox, oy, grow, alpha] of [[0.9, 1.9, 1.6, 0.1], [0.6, 1.2, 0.5, 0.2]]) {
        targetCtx.fillStyle = `rgba(0, 0, 0, ${alpha})`;
        for (const p of parts) {
          targetCtx.save();
          targetCtx.translate(p.u0, p.y0);
          targetCtx.rotate(p.a);
          targetCtx.fillRect(-w * 0.5 - grow * 0.5 + ox, oy - grow * 0.3, w + grow, p.l + grow * 0.6);
          targetCtx.restore();
        }
      }
      targetCtx.restore();
    } else if (withShadow) {
      targetCtx.save();
      targetCtx.shadowColor = "rgba(0, 0, 0, 0.5)";
      targetCtx.shadowBlur = 3.2 * dpr;
      targetCtx.shadowOffsetX = 0.6 * dpr;
      targetCtx.shadowOffsetY = 1.4 * dpr;
      targetCtx.fillStyle = "rgba(0, 0, 0, 0.22)";
      for (const p of parts) {
        targetCtx.save();
        targetCtx.translate(p.u0, p.y0);
        targetCtx.rotate(p.a);
        targetCtx.fillRect(-w * 0.5 + 0.4, 0.6, w, p.l);
        targetCtx.restore();
      }
      targetCtx.restore();
    }

    for (const p of parts) {
      targetCtx.save();
      targetCtx.translate(p.u0, p.y0);
      targetCtx.rotate(p.a);

      // 贴上对应这一截的真实纸面切片
      targetCtx.drawImage(texture, sx, srcStartY + p.i * srcSegH, sw, Math.max(1, srcSegH + 0.4), -w * 0.5, 0, w, p.l);

      // 纸条卷曲后的明暗：拱起的一面亮、背光的一面暗
      const lightDelta = shade + (p.tm - 0.45) * (bend >= 0 ? 0.18 : -0.18);
      if (lightDelta > 0.02) {
        targetCtx.fillStyle = `rgba(255, 255, 255, ${Math.min(0.22, lightDelta)})`;
        targetCtx.fillRect(-w * 0.5, 0, w, p.l);
      } else if (lightDelta < -0.02) {
        targetCtx.fillStyle = `rgba(12, 14, 18, ${Math.min(0.28, -lightDelta)})`;
        targetCtx.fillRect(-w * 0.5, 0, w, p.l);
      }
      // 刀切边：一侧细细的亮边，一侧暗边，纸条有厚度
      targetCtx.fillStyle = "rgba(255, 255, 255, 0.16)";
      targetCtx.fillRect(-w * 0.5, 0, 0.6, p.l);
      targetCtx.fillStyle = "rgba(0, 0, 0, 0.18)";
      targetCtx.fillRect(w * 0.5 - 0.6, 0, 0.6, p.l);
      targetCtx.restore();
    }

    targetCtx.restore();
  }

  function drawChip(targetCtx, c, soft = false) {
    const scaleY = c.settled ? 0.88 : Math.cos(c.flip);
    const absScale = Math.max(0.2, Math.abs(scaleY));
    if (!soft) {
      // 空中碎屑走单次矩阵直绘（免掉每片 save/translate/rotate/scale/restore 5 次状态栈开销）
      const ca = Math.cos(c.angle) * dpr;
      const sa = Math.sin(c.angle) * dpr;
      targetCtx.setTransform(ca, sa, -sa * absScale, ca * absScale, c.x * dpr, c.y * dpr);
      targetCtx.drawImage(c.texture, c.sx, c.sy, c.sw, c.sh, -c.w * 0.5, -c.h * 0.5, c.w, c.h);
      if (scaleY < 0) {
        targetCtx.fillStyle = "rgba(18, 20, 24, 0.26)";
        targetCtx.fillRect(-c.w * 0.5, -c.h * 0.5, c.w, c.h);
      }
      return;
    }

    targetCtx.save();
    targetCtx.translate(c.x, c.y);
    targetCtx.rotate(c.angle);
    targetCtx.scale(1, absScale);

    if (liteShadow) {
      targetCtx.fillStyle = "rgba(0, 0, 0, 0.16)";
      targetCtx.fillRect(-c.w * 0.5 - 0.6, -c.h * 0.5 + 0.6, c.w + 1.2, c.h + 1.2);
      targetCtx.fillStyle = "rgba(0, 0, 0, 0.22)";
      targetCtx.fillRect(-c.w * 0.5, -c.h * 0.5 + 0.9, c.w, c.h);
      targetCtx.drawImage(c.texture, c.sx, c.sy, c.sw, c.sh, -c.w * 0.5, -c.h * 0.5, c.w, c.h);
    } else {
      targetCtx.save();
      targetCtx.shadowColor = "rgba(0, 0, 0, 0.45)";
      targetCtx.shadowBlur = 2.4 * dpr;
      targetCtx.shadowOffsetY = 1 * dpr;
      targetCtx.drawImage(c.texture, c.sx, c.sy, c.sw, c.sh, -c.w * 0.5, -c.h * 0.5, c.w, c.h);
      targetCtx.restore();
    }

    if (scaleY < 0) {
      targetCtx.fillStyle = "rgba(18, 20, 24, 0.26)";
      targetCtx.fillRect(-c.w * 0.5, -c.h * 0.5, c.w, c.h);
    }

    targetCtx.restore();
  }

  function bakeStrip(r) {
    const b0 = performance.now();
    // 忙的时候（上一帧引擎超过 8ms / 空中纸条很多）用省力版投影：真模糊投影一片要 5 次软件模糊，连续碎纸时是最大的开销
    const savedLite = liteShadow;
    liteShadow = savedLite || bakeLite || dbg.noBlur;
    bakedCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawRealStrip(bakedCtx, {
      texture: r.texture,
      sx: r.sx,
      sw: r.sw,
      cx: r.x,
      cy: r.y,
      angle: r.angle,
      len: r.len,
      w: r.w,
      bend: r.restBend,
      progress: 1,
      fromTop: false,
      shade: r.shade,
      withShadow: true,
    });
    liteShadow = savedLite;
    perf.bakes += 1;
    if (bakeLite) perf.liteBakes += 1;
    perf.bakeMs += performance.now() - b0;
    bakedCount += 1;
    keepRecord(recordOf("strip", r));
  }

  function drawAsh(targetCtx, a, cool = false) {
    targetCtx.save();
    targetCtx.translate(a.x, a.y);
    targetCtx.rotate(a.angle);
    const v = a.shade;
    targetCtx.fillStyle = `rgb(${v}, ${v}, ${v + 3})`;
    targetCtx.beginPath();
    targetCtx.moveTo(-a.w * 0.5, -a.h * 0.35);
    targetCtx.lineTo(a.w * 0.45, -a.h * 0.5);
    targetCtx.lineTo(a.w * 0.5, a.h * 0.4);
    targetCtx.lineTo(-a.w * 0.4, a.h * 0.5);
    targetCtx.closePath();
    targetCtx.fill();

    // 未冷却前边缘发着灼热橙红余温光
    if (!cool && a.heat > 0.06) {
      targetCtx.strokeStyle = `rgba(255, 105, 32, ${Math.min(0.92, a.heat)})`;
      targetCtx.lineWidth = 1.2;
      targetCtx.stroke();
    } else {
      targetCtx.strokeStyle = "rgba(255, 255, 255, 0.08)";
      targetCtx.lineWidth = 0.5;
      targetCtx.stroke();
    }
    targetCtx.restore();
  }

  function drawEmber(targetCtx, e) {
    const t = e.age / e.life;
    const alpha = Math.max(0, 1 - t * t);
    targetCtx.save();
    targetCtx.globalCompositeOperation = "lighter";
    const grad = targetCtx.createRadialGradient(e.x, e.y, 0, e.x, e.y, e.size * 3.2);
    grad.addColorStop(0, `rgba(255, 236, 175, ${alpha})`);
    grad.addColorStop(0.45, `rgba(255, 108, 34, ${alpha * 0.85})`);
    grad.addColorStop(1, "rgba(255, 60, 10, 0)");
    targetCtx.fillStyle = grad;
    targetCtx.beginPath();
    targetCtx.arc(e.x, e.y, e.size * 3.2, 0, Math.PI * 2);
    targetCtx.fill();
    targetCtx.restore();
  }

  function bakeAsh(a) {
    bakedCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawAsh(bakedCtx, a, true);
    bakedCount += 1;
    keepRecord(recordOf("ash", a));
  }

  function bakeChip(c) {
    const b0 = performance.now();
    const savedLite = liteShadow;
    liteShadow = savedLite || bakeLite || dbg.noBlur;
    bakedCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawChip(bakedCtx, c, true);
    liteShadow = savedLite;
    perf.bakes += 1;
    if (bakeLite) perf.liteBakes += 1;
    perf.bakeMs += performance.now() - b0;
    bakedCount += 1;
    keepRecord(recordOf("chip", c));
  }

  // ---------- 纸屑留档：倒进废纸篓时用 ----------
  // 每片纸屑画成一张以自身中心为原点、不旋转的小图；位置和角度另记
  // ---------- 落稳纸屑的“档案” ----------
  // 倒纸屑 / 撤销时要把每一片原样拿出来，所以每片落稳的纸屑都记一份。
  // 以前每片都画成一张小画布（一条纸条约 90KB，满仓 1000 多片 → 一两百 MB 画布，WebKit 里每张还是一块显存），
  // 纸屑一多整个页面就卡。现在只记“怎么画它”（引用原来那张纸的纹理 + 几个参数），要用的时候再现画。
  let liteShadow = false;
  // 开发版自测用的实验开关（main.js 按 SHREDDER_SELFTEST_OPTS 设）：找连续碎纸卡在哪
  //   noBlur：烘焙一律用省力投影（不用真模糊）；noAir：空中的纸条 / 纸屑不画（物理照算）；
  //   noLean：空中纸条多时也照旧精细画（对比省力画法的效果）
  const dbg = { noBlur: false, noAir: false, noLean: false };

  // 落稳纸屑的档案引用的是整张纸的纹理。纸张画布是 3 倍密度（250px 宽的纸 → 750×636，约 1.9MB），
  // 档案一直留着它，满仓时几十张纸的原图都在内存里（约 70MB）。
  // 落稳的纸屑很小，用不着这么清楚：每张纸第一次有纸屑落稳时做一份 1.5 倍的缩小版，档案改引用它，
  // 原图等纸张离开后就能被回收。
  const slimTex = new WeakMap();
  function slim(texture) {
    if (!texture || !texture.width) return { tex: texture, k: 1 };
    let s = slimTex.get(texture);
    if (s) return s;
    const target = Math.ceil((texture._pw || 250) * 1.5);
    if (texture.width <= target * 1.1) {
      s = { tex: texture, k: 1 };
    } else {
      const k = target / texture.width;
      const c = document.createElement("canvas");
      c.width = target;
      c.height = Math.max(1, Math.round(texture.height * k));
      const g = c.getContext("2d");
      g.imageSmoothingQuality = "high";
      g.drawImage(texture, 0, 0, c.width, c.height);
      s = { tex: c, k };
    }
    slimTex.set(texture, s);
    return s;
  }

  function recordOf(kind, o) {
    let hx;
    let hy;
    if (kind === "strip") {
      hx = o.len / 2 + o.w + 7;
      hy = Math.abs(o.restBend || 0) / 2 + o.w + 7;
    } else {
      hx = o.w / 2 + 5;
      hy = o.h / 2 + 5;
    }
    const t = kind === "ash" ? null : slim(o.texture);
    const src =
      kind === "strip"
        ? { texture: t.tex, sx: o.sx * t.k, sw: o.sw * t.k, len: o.len, w: o.w, restBend: o.restBend, shade: o.shade }
        : kind === "chip"
          ? { texture: t.tex, sx: o.sx * t.k, sy: o.sy * t.k, sw: o.sw * t.k, sh: o.sh * t.k, w: o.w, h: o.h, flip: o.flip, settled: true }
          : { w: o.w, h: o.h, shade: o.shade, heat: 0 };
    // vol：落地时往纸堆里加的体积（和 tick 里 depositVolume 的参数一致），重铺纸堆时按它算
    const vol = kind === "strip" ? [2.4, 5] : kind === "chip" ? (o.dust ? [0.12, 1] : [0.8, 3]) : [1.0, 3];
    return { kind, src, vol, w: hx * 2, h: hy * 2, x: o.x, y: o.y, angle: o.angle || 0, owner: o.owner ?? null };
  }

  // 按档案把一片纸屑画到 (x, y)、转 angle。pxScale：目标画布每 CSS px 几个像素（阴影模糊按它算）
  // lite：批量重画（打包图集、合进底层、撤销后重铺）时用省力版投影
  function paintRecord(target, rec, x, y, angle, pxScale, lite = true) {
    const saved = dpr;
    const savedLite = liteShadow;
    dpr = pxScale;
    liteShadow = lite;
    try {
      const s = rec.src;
      if (rec.kind === "strip") {
        drawRealStrip(target, {
          texture: s.texture,
          sx: s.sx,
          sw: s.sw,
          cx: x,
          cy: y,
          angle,
          len: s.len,
          w: s.w,
          bend: s.restBend,
          progress: 1,
          fromTop: false,
          shade: s.shade,
          withShadow: true,
        });
      } else if (rec.kind === "chip") {
        drawChip(target, { ...s, x, y, angle }, true);
      } else {
        drawAsh(target, { ...s, x, y, angle }, true);
      }
    } finally {
      dpr = saved;
      liteShadow = savedLite;
    }
  }

  function drawRecord(target, rec, pxScale = dpr) {
    paintRecord(target, rec, rec.x, rec.y, rec.angle, pxScale);
  }

  function ensureResidue() {
    const rw = Math.max(1, Math.round(width * 2));
    const rh = Math.max(1, Math.round(height * 2));
    if (!residue || residue.width !== rw || residue.height !== rh) {
      residue = document.createElement("canvas");
      residue.width = rw;
      residue.height = rh;
      residueCtx = residue.getContext("2d");
      residueUsed = false;
    }
    residueCtx.setTransform(2, 0, 0, 2, 0, 0);
  }

  // 超过上限的老档案合进底层图（residue）。不在落纸的那一帧做（会和碎纸动画抢时间），
  // 攒着等引擎空下来再分几小段合；倒纸屑 / 撤销要打包时，没合完的当场合完。
  let mergeTimer = 0;
  function keepRecord(rec) {
    records.push(rec);
    if (records.length > RECORD_CAP + 60 && !mergeTimer) mergeTimer = setTimeout(mergeIdle, 400);
  }
  // cap：留多少片单独的档案，更早的合进底层图（倒纸屑时传更小的 cap，打包出来的图集就小）
  function mergeOld(limitMs = Infinity, cap = RECORD_CAP) {
    const t0 = performance.now();
    if (records.length <= cap) return true;
    ensureResidue();
    while (records.length > cap) {
      const old = records.shift();
      drawRecord(residueCtx, old, 2);
      depositRecord(old, residueHeight);
      residueUsed = true;
      if (performance.now() - t0 > limitMs) return false;
    }
    return true;
  }
  function mergeIdle() {
    mergeTimer = 0;
    if (rafId) {
      mergeTimer = setTimeout(mergeIdle, 500); // 还在动：再等等
      return;
    }
    if (!mergeOld(6)) mergeTimer = setTimeout(mergeIdle, 16);
  }

  // 把当前落稳的纸屑打包成一张图集 + 每片的位置角度（不改动纸屑仓）
  // owners：只打包这些文件的纸屑（撤销用）；不给 = 全部
  // maxItems：整仓打包时最多带多少片单独的档案，更早的先合进底层图（倒纸屑用，见 main.js 的 POUR_ITEM_CAP）
  function snapshotScraps({ includeFalling = true, owners = null, maxItems = RECORD_CAP } = {}) {
    if (dumping) return null; // 正在仓里直接倒：别再打包一份
    if (!owners) mergeOld(Infinity, Math.max(0, maxItems)); // 整仓打包：底层图要是最新的
    const mine = (o) => !owners || owners.has(o.owner);
    const recs = records.filter(mine);
    const live = new Set();
    const withResidue = !owners && residueUsed;
    if (includeFalling) {
      for (const r of strips) {
        if (r.frozen || !mine(r)) continue;
        recs.push(recordOf("strip", { ...r, angle: r.angle + (r.wobble || 0), restBend: r.bend }));
        r.frozen = true;
        live.add(r);
      }
      for (const c of chips) {
        if (c.frozen || !mine(c)) continue;
        recs.push(recordOf("chip", { ...c, settled: true }));
        c.frozen = true;
        live.add(c);
      }
      for (const a of ashes) {
        if (a.frozen || !mine(a)) continue;
        recs.push(recordOf("ash", a));
        a.frozen = true;
        live.add(a);
      }
    }
    if (!recs.length && !withResidue) return null;
    // 打包成一张图集：片数多时降低分辨率，图集最多 2048×2048（再大 WebKit 画不了，转 PNG 也会卡好几秒）
    const maxW = 2048;
    const maxH = 2048;
    let AS = Math.min(2, Math.max(1, dpr));
    if (recs.length > 260) AS = Math.min(AS, 1.25);
    if (recs.length > 600) AS = 1;
    const order = recs.map((_, i) => i).sort((a, b) => recs[b].h - recs[a].h);
    let pos;
    let dims;
    let right;
    let bottom;
    for (let tries = 0; tries < 8; tries += 1) {
      pos = new Array(recs.length);
      dims = new Array(recs.length);
      let x = 0;
      let y = 0;
      let rowH = 0;
      right = 1;
      for (const i of order) {
        const w = Math.max(1, Math.ceil(recs[i].w * AS));
        const h = Math.max(1, Math.ceil(recs[i].h * AS));
        if (x > 0 && x + w > maxW) {
          x = 0;
          y += rowH + 2;
          rowH = 0;
        }
        pos[i] = [x, y];
        dims[i] = [w, h];
        x += w + 2;
        right = Math.max(right, x);
        rowH = Math.max(rowH, h);
      }
      bottom = y + rowH;
      if (bottom <= maxH) break;
      AS *= Math.sqrt(maxH / bottom) * 0.97; // 放不下：按面积缩小再排一次
    }
    const atlas = document.createElement("canvas");
    atlas.width = Math.max(1, Math.min(maxW, right));
    atlas.height = Math.max(1, Math.min(maxH, bottom));
    const actx = atlas.getContext("2d");
    recs.forEach((r, i) => {
      // 每片画在自己格子的正中，不转（转角跟着 items 走）
      actx.setTransform(AS, 0, 0, AS, pos[i][0] + (r.w * AS) / 2, pos[i][1] + (r.h * AS) / 2);
      paintRecord(actx, r, 0, 0, 0, AS);
    });
    actx.setTransform(1, 0, 0, 1, 0, 0);
    const items = recs.map((r, i) => ({
      sx: pos[i][0],
      sy: pos[i][1],
      sw: dims[i][0],
      sh: dims[i][1],
      x: r.x,
      y: r.y,
      w: r.w,
      h: r.h,
      angle: r.angle,
      kind: r.kind,
      owner: r.owner ?? null,
    }));
    let res = null;
    if (withResidue && residue) {
      res = document.createElement("canvas");
      res.width = residue.width;
      res.height = residue.height;
      res.getContext("2d").drawImage(residue, 0, 0);
    }
    return { atlas, items, residue: res, binW: width, binH: height, taken: new Set(recs), live, hadResidue: withResidue };
  }

  // 倒纸屑没成功：被冻住的纸屑继续往下落
  function abandonSnapshot(snap) {
    if (!snap?.live) return;
    for (const o of snap.live) o.frozen = false;
    ensureLoop();
  }

  // 倒纸屑动画已经接手：把这批纸屑从仓里拿走。之后才落稳的（碎纸还在进行）留在仓里
  function releaseSnapshot(snap) {
    if (!snap) return;
    if (snap.live?.size) {
      strips = strips.filter((r) => !snap.live.has(r));
      chips = chips.filter((c) => !snap.live.has(c));
      ashes = ashes.filter((a) => !snap.live.has(a));
    }
    records = records.filter((r) => !snap.taken.has(r));
    if (snap.hadResidue) {
      residueUsed = false;
      residueHeight.fill(0);
      if (residueCtx) {
        residueCtx.save();
        residueCtx.setTransform(1, 0, 0, 1, 0, 0);
        residueCtx.clearRect(0, 0, residue.width, residue.height);
        residueCtx.restore();
      }
    }
    dumping = false;
    dumpOffsetY = 0;
    dumpVy = 0;
    rebuildPile();
  }

  function impulse(ix = 0, iy = 0, ia = 0) {
    if (reduce) return;
    ix *= MO.jiggle;
    iy *= MO.jiggle;
    ia *= MO.jiggle;
    // 限制冲量上限，防止大幅异常数据导致撕裂
    jiggleVx = Math.max(-140, Math.min(140, jiggleVx + ix));
    jiggleVy = Math.max(-160, Math.min(160, jiggleVy + iy));
    jiggleVa = Math.max(-0.45, Math.min(0.45, jiggleVa + ia));
    ensureLoop();
  }

  // ---------- 性能统计（诊断日志的 feed 记录里带上，见 takePerf） ----------
  const newPerf = () => ({ frames: 0, tickMs: 0, tickMax: 0, physMs: 0, drawMs: 0, bakeMs: 0, bakes: 0, liteBakes: 0, gapMax: 0, maxAir: 0, maxSubsteps: 0 });
  let perf = newPerf();
  let lastTickMs = 0;
  let bakeLite = false; // 这一帧烘焙用省力版投影
  // 落稳的纸屑要“烘”进纸堆层（比较贵）。一帧最多烘这么多片，剩下的原地停着、下一帧再烘
  let stripBudget = 5;
  let chipBudget = 20;

  function tick(now) {
    const t0 = performance.now();
    const gap = now - lastTime;
    // 按真实时间推进，每步最多 28ms。以前整帧的 dt 直接封顶 0.028：掉帧到 60ms 一帧时纸屑只走一半路，
    // 在空中飘得更久 → 同时要画的纸条更多 → 更卡（连续碎纸越碎越卡的原因之一）
    let total = Math.min(0.1, Math.max(0.004, gap / 1000));
    lastTime = now;

    const air = strips.length + chips.length + ashes.length;
    const busy = lastTickMs > 8 || air > 40;
    bakeLite = busy;
    // 用省力投影时烘焙很便宜，一帧多烘几片，别让落稳的纸条攒在空中层里每帧重画
    stripBudget = busy ? 14 : 5;
    chipBudget = busy ? 48 : 20;

    let moving = false;
    let substeps = 0;
    while (total > 0.0005) {
      const dt = Math.min(0.028, total);
      total -= dt;
      substeps += 1;
      if (stepPhysics(dt, now)) moving = true;
    }
    const t1 = performance.now();
    perf.physMs += t1 - t0;
    perf.maxSubsteps = Math.max(perf.maxSubsteps, substeps);
    perf.maxAir = Math.max(perf.maxAir, air);
    if (perf.frames > 0) perf.gapMax = Math.max(perf.gapMax, gap);

    moving = render(now, moving);

    const t2 = performance.now();
    lastTickMs = t2 - t0;
    perf.frames += 1;
    perf.tickMs += lastTickMs;
    perf.tickMax = Math.max(perf.tickMax, lastTickMs);
    perf.drawMs += t2 - t1;

    if (moving || dumping) {
      rafId = requestAnimationFrame(tick);
    } else {
      rafId = 0;
      notifyIfNeeded();
    }
  }

  // 物理推进一小步（dt ≤ 28ms）。返回这一步里还有没有东西在动
  function stepPhysics(dt, now) {
    const gravity = MO.gravity;
    let moving = activeStrips.length > 0;

    // 更新亚克力仓果冻晃动物理 (Spring Damper Jiggle)
    const jiggleActive =
      Math.abs(jiggleX) > 0.04 ||
      Math.abs(jiggleY) > 0.04 ||
      Math.abs(jiggleAngle) > 0.001 ||
      Math.abs(jiggleVx) > 0.08 ||
      Math.abs(jiggleVy) > 0.08 ||
      Math.abs(jiggleVa) > 0.002;

    if (jiggleActive) {
      moving = true;
      const ax = -JIGGLE_K * jiggleX - JIGGLE_DAMP * jiggleVx;
      const ay = -JIGGLE_K * jiggleY - JIGGLE_DAMP * jiggleVy;
      const aa = -JIGGLE_K_ROT * jiggleAngle - JIGGLE_DAMP_ROT * jiggleVa;

      jiggleVx += ax * dt;
      jiggleVy += ay * dt;
      jiggleVa += aa * dt;

      jiggleX += jiggleVx * dt;
      jiggleY += jiggleVy * dt;
      jiggleAngle += jiggleVa * dt;
    } else {
      jiggleX = 0;
      jiggleY = 0;
      jiggleAngle = 0;
      jiggleVx = 0;
      jiggleVy = 0;
      jiggleVa = 0;
    }

    if (dumping && bakedCount > 0) {
      moving = true;
      dumpVy += gravity * 1.45 * dt;
      dumpOffsetY += dumpVy * dt;
      if (dumpOffsetY > height + 40) {
        clearBaked();
      }
    }

    // 1. 更新下落与阻尼落稳中的真实切片纸条
    for (let i = strips.length - 1; i >= 0; i -= 1) {
      const r = strips[i];
      if (r.frozen) {
        moving = true;
        continue;
      }

      if (r.state === "falling") {
        moving = true;
        if (r.vt) {
          // 真实纸条：空气阻力让它很快到达终端速度，然后左右飘、来回翻折
          r.age += dt;
          r.vy += (gravity - r.vy * (gravity / r.vt)) * dt;
          const wave = Math.sin(r.phase + r.age * r.fw);
          const ramp = Math.min(1, r.age * 2.2);
          r.vx += wave * r.famp * ramp * dt;
          r.vx *= 0.968;
          r.wobble = wave * 0.36 * ramp;
          r.bend = r.baseBend + Math.cos(r.phase + r.age * r.fw * 1.3) * 4 * ramp;
        } else {
          r.vy += gravity * dt;
          r.vx *= 0.965;
          r.vy *= 0.992;
        }
        r.x += r.vx * dt;
        r.y += r.vy * dt;
        // 下落中平缓朝自然斜躺角度偏转，过程流畅无突变
        r.angle += (r.targetAngle - r.angle) * Math.min(1, dt * 3.2);

        if (!dumping) {
          const minX = BIN_PADDING_X + 18;
          const maxX = width - BIN_PADDING_X - 18;
          if (r.x < minX) {
            r.x = minX;
            r.vx = Math.abs(r.vx) * 0.35;
          } else if (r.x > maxX) {
            r.x = maxX;
            r.vx = -Math.abs(r.vx) * 0.35;
          }

          const surfaceY = getSurfaceY(r.x);
          if (r.y + 8 >= surfaceY) {
            r.state = "settling";
            r.settleT = 0;
            r.startSettleAngle = r.angle + (r.wobble || 0);
            r.angle = r.startSettleAngle;
            r.wobble = 0;
            r.startSettleY = r.y;
            r.startSettleBend = r.bend;
            const slope = getSurfaceSlope(r.x);
            r.targetAngle = slope + (Math.random() - 0.5) * 0.58;
            r.restY = surfaceY - 2 - Math.random() * 4;
            depositVolume(r.x, 2.4, 5);
          }
        } else if (r.y > height + 90) {
          strips.splice(i, 1);
        }
      } else if (r.state === "settling") {
        moving = true;
        r.settleT = Math.min(1, r.settleT + dt / Math.max(0.04, MO.settle));
        const t = r.settleT;
        const ease = 1 - Math.pow(1 - t, 3);
        // 落到纸堆上轻轻弹一下再趴稳
        const backCurve = 1 + 2.2 * Math.pow(t - 1, 3) + 1.2 * Math.pow(t - 1, 2);
        const back = ease + (backCurve - ease) * MO.bounce;
        r.angle = r.startSettleAngle + (r.targetAngle - r.startSettleAngle) * ease;
        r.y = r.startSettleY + (r.restY - r.startSettleY) * back;
        r.bend = r.startSettleBend + (r.restBend - r.startSettleBend) * ease;
        if (r.settleT >= 1 && stripBudget > 0) {
          stripBudget -= 1;
          bakeStrip(r);
          strips.splice(i, 1);
          impulse((Math.random() - 0.5) * 5, 4.5, (Math.random() - 0.5) * 0.015);
        }
      }
    }

    // 2. 更新粒状碎纸片
    for (let i = chips.length - 1; i >= 0; i -= 1) {
      const c = chips[i];
      moving = true;
      if (c.frozen) continue;
      if (c.waitBake) {
        if (chipBudget > 0) {
          chipBudget -= 1;
          bakeChip(c);
          chips.splice(i, 1);
        }
        continue;
      }
      c.age = (c.age || 0) + dt;
      const cvt = c.vt || 165;
      c.vy += (gravity - c.vy * (gravity / cvt)) * dt;
      c.vx += Math.sin((c.phase || 0) + c.age * (c.fw || 7)) * (c.famp || 75) * Math.min(1, c.age * 3) * dt;
      c.vx *= 0.96;
      c.x += c.vx * dt;
      c.y += c.vy * dt;
      c.angle += c.va * dt;
      c.flip += c.vflip * dt;

      if (!dumping) {
        const minX = BIN_PADDING_X + 6;
        const maxX = width - BIN_PADDING_X - 6;
        if (c.x < minX) {
          c.x = minX;
          c.vx = Math.abs(c.vx) * 0.35;
        } else if (c.x > maxX) {
          c.x = maxX;
          c.vx = -Math.abs(c.vx) * 0.35;
        }

        const surfaceY = getSurfaceY(c.x);
        if (c.y + c.h * 0.4 >= surfaceY) {
          c.y = surfaceY - c.h * 0.25;
          c.angle = c.restAngle;
          c.settled = true;
          depositVolume(c.x, c.dust ? 0.12 : 0.8, c.dust ? 1 : 3); // 粒碎颗粒更细，压得更实
          if (chipBudget > 0) {
            chipBudget -= 1;
            bakeChip(c);
            chips.splice(i, 1);
          } else {
            c.waitBake = true; // 原地停着，下一帧再烘
          }
        }
      } else if (c.y > height + 60) {
        chips.splice(i, 1);
      }
    }

    // 2.5 更新焚毁模式的焦黑灰烬片与火星余烬
    for (let i = ashes.length - 1; i >= 0; i -= 1) {
      const a = ashes[i];
      moving = true;
      if (a.frozen) continue;
      a.vy += gravity * 0.58 * dt;
      a.vx += Math.sin(now * 0.005 + i) * 14 * dt;
      a.vx *= 0.96;
      a.vy *= 0.985;
      a.x += a.vx * dt;
      a.y += a.vy * dt;
      a.angle += a.va * dt;
      a.heat = Math.max(0, a.heat - dt * 0.9);

      if (!dumping) {
        const minX = BIN_PADDING_X + 6;
        const maxX = width - BIN_PADDING_X - 6;
        if (a.x < minX) {
          a.x = minX;
          a.vx = Math.abs(a.vx) * 0.3;
        } else if (a.x > maxX) {
          a.x = maxX;
          a.vx = -Math.abs(a.vx) * 0.3;
        }

        const surfaceY = getSurfaceY(a.x);
        if (a.y + a.h * 0.4 >= surfaceY) {
          a.y = surfaceY - a.h * 0.2;
          a.angle = a.restAngle;
          a.settled = true;
          depositVolume(a.x, 1.0, 3);
          bakeAsh(a);
          ashes.splice(i, 1);
        }
      } else if (a.y > height + 60) {
        ashes.splice(i, 1);
      }
    }

    for (let i = embers.length - 1; i >= 0; i -= 1) {
      const e = embers[i];
      moving = true;
      e.age += dt;
      if (e.age >= e.life) {
        embers.splice(i, 1);
        continue;
      }
      e.vx += Math.sin(now * 0.012 + e.phase) * 48 * dt;
      e.vy += (40 - e.age * 160) * dt; // 先飘落，热气流微微托起
      e.vx *= 0.97;
      e.x += e.vx * dt;
      e.y += e.vy * dt;
    }

    return moving;
  }

  // 3. 合成渲染（每帧一次，不管物理走了几步）
  function render(now, moving) {
    // 空中纸条多了就省力画（见 drawRealStrip 的 lean）：超过 16 条不画明暗 / 刀切边、只分 3 截，超过 32 条只分 2 截。
    // 实测卡在绘制命令的条数上（WebKit 把画布命令交给单独的进程画，每条命令都有开销），所以少分几截最管用。
    // 单张碎纸时空中十几条，照旧精细画
    const lean = strips.length > 16 && !dbg.noLean;
    const segs = dbg.noLean ? (strips.length > 48 ? 3 : 5) : lean ? (strips.length > 32 ? 2 : 3) : 5;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    // 纸堆：平时在自己那层，用 CSS transform 晃（以仓底中心为支点）。
    // 只有“在仓里直接倒”（找不到废纸篓时的后备）要整堆掉出仓外、被仓口裁掉，才画回主画布
    const inlinePile = !pileLayer || dumping;
    if (pileLayer) {
      if (inlinePile || bakedCount === 0) {
        setPileTransform("hidden");
      } else {
        const q = (v, k = 100) => Math.round(v * k) / k;
        setPileTransform(
          jiggleX || jiggleY || jiggleAngle
            ? `rotate(${q(jiggleAngle, 10000)}rad) translate(${q(jiggleX)}px, ${q(jiggleY)}px)`
            : "none",
        );
      }
    }
    if (bakedCount > 0 && inlinePile) {
      ctx.save();
      // 以亚克力集纸仓底部中心为支点做微幅摇晃与弹性形变
      const pivotX = width * 0.5;
      const pivotY = BIN_FLOOR_Y + dumpOffsetY;
      ctx.translate(pivotX, pivotY);
      ctx.rotate(jiggleAngle);
      ctx.translate(-pivotX + jiggleX, -pivotY + jiggleY);
      ctx.drawImage(bakedCanvas, 0, dumpOffsetY, width, height);
      ctx.restore();
    }

    if (!dbg.noAir) {
      if (chips.length) {
        for (const c of chips) drawChip(ctx, c, false);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
      for (const a of ashes) drawAsh(ctx, a, false);
    }

    for (const r of dbg.noAir ? [] : strips) {
      // 空中的纸条只有几像素宽：从缩小版纹理取（和落稳后的档案同一份，见 slim），
      // 不用每帧从 3 倍密度的整张纸上缩采样
      const st = slim(r.texture);
      drawRealStrip(ctx, {
        texture: st.tex,
        sx: r.sx * st.k,
        sw: r.sw * st.k,
        cx: r.x,
        cy: r.y,
        angle: r.angle + (r.wobble || 0),
        len: r.len,
        w: r.w,
        bend: r.bend,
        progress: 1,
        fromTop: false,
        shade: r.shade,
        withShadow: false,
        segs,
        lean,
      });
    }

    const activeLean = (strips.length + activeStrips.length > 26) && !dbg.noLean;
    const activeSegs = activeLean ? 3 : 5;
    for (const s of activeStrips) {
      const st = slim(s.texture);
      drawRealStrip(ctx, {
        texture: st.tex,
        sx: s.sx * st.k,
        sw: s.sw * st.k,
        cx: s.anchorX + s.jitterX,
        cy: SLOT_Y,
        angle: Math.PI * 0.5 + s.splay,
        len: s.fullLen * s.progress,
        w: s.w,
        bend: s.feedBend * s.progress,
        progress: s.progress,
        fromTop: true,
        shade: 0,
        withShadow: false,
        segs: activeSegs,
        lean: activeLean,
      });
    }

    for (const e of embers) drawEmber(ctx, e);

    // 图片皮肤顶部阴影已由 .waste-bin::before (--c-lip-shadow) 统一渲染，避免双层阴影与清空跳变
    if (totalScraps() > 0 && skinKind !== "image") {
      const isWhiteSkin = skinTone === "light";
      const topShadow = ctx.createLinearGradient(0, 0, 0, 14);
      if (isWhiteSkin) {
        topShadow.addColorStop(0, "rgba(0, 0, 0, 0.12)");
        topShadow.addColorStop(1, "rgba(0, 0, 0, 0)");
      } else {
        topShadow.addColorStop(0, "rgba(6, 7, 9, 0.78)");
        topShadow.addColorStop(1, "rgba(6, 7, 9, 0)");
      }
      ctx.fillStyle = topShadow;
      ctx.fillRect(0, 0, width, 14);
    }

    if (dumping && !strips.length && !chips.length && !ashes.length && bakedCount === 0) {
      dumping = false;
      notifyIfNeeded();
    }

    return moving;
  }

  // 取走这段时间的性能统计并清零（main.js 每张纸开始时清一次、结束时取一次，写进诊断日志的 feed 记录）
  function takePerf() {
    const p = perf;
    perf = newPerf();
    const n = Math.max(1, p.frames);
    const r1 = (v) => Math.round(v * 10) / 10;
    return {
      frames: p.frames,
      tickAvg: r1(p.tickMs / n), // 引擎每帧平均耗时（ms）
      tickMax: r1(p.tickMax),
      physAvg: r1(p.physMs / n),
      drawAvg: r1(p.drawMs / n),
      bakeMs: r1(p.bakeMs), // 这段时间烘焙一共花了多久
      bakes: p.bakes,
      liteBakes: p.liteBakes,
      gapMax: r1(p.gapMax), // 最长的一帧间隔（ms）：远大于 tickMax 说明时间花在引擎外面（DOM、合成、别的脚本）
      maxAir: p.maxAir, // 空中最多同时有几片
      maxSubsteps: p.maxSubsteps,
    };
  }

  resize(width, height);

  function setPixelScale(next) {
    const s = Math.max(0.5, Math.min(2, next || 1));
    if (Math.abs(s - pixelScale) < 0.01) return;
    pixelScale = s;
    // 松手确定缩放比时只调用一次：直接按新分辨率重铺纸堆档案，保证放大后纸屑依然清晰锐利
    resize(width, height, {}, true);
    ensureLoop();
  }

  // 纸屑已经交给“倒进废纸篓”的动画去画：仓里立刻清空，不再播放仓内下落
  function clearAll() {
    activeStrips = [];
    strips = [];
    chips = [];
    ashes = [];
    embers = [];
    resetFloor();
    clearBaked();
    dumping = false;
    jiggleX = 0;
    jiggleY = 0;
    jiggleAngle = 0;
    jiggleVx = 0;
    jiggleVy = 0;
    jiggleVa = 0;
    ensureLoop();
  }

  return {
    resize,
    setMotion,
    setPixelScale,
    clearAll,
    clearSettled,
    snapshotScraps,
    releaseSnapshot,
    abandonSnapshot,
    get settledCount() {
      return bakedCount;
    },
    beginFeed,
    dump,
    impulse,
    takePerf,
    // 开发版自测的实验开关（见 dbg）
    setDebug(opts = {}) {
      Object.assign(dbg, opts);
    },
    get count() {
      return totalScraps();
    },
    get fillRatio() {
      return getFillRatio();
    },
    // 性能面板用
    get stats() {
      // 纸屑还在引用的纹理占多少内存
      const seen = new Set();
      let bytes = 0;
      const add = (tex) => {
        if (!tex || seen.has(tex)) return;
        seen.add(tex);
        bytes += (tex.width || 0) * (tex.height || 0) * 4;
      };
      for (const r of records) add(r.src?.texture);
      for (const s of strips) add(s.texture);
      for (const c of chips) add(c.texture);
      for (const s of activeStrips) add(s.texture);
      return {
        texMB: Math.round((bytes / 1048576) * 10) / 10,
        feeding: activeStrips.length,
        falling: strips.length + chips.length + ashes.length,
        settled: bakedCount,
        records: records.length,
        residue: residueUsed,
        layer: pileLayer,
        running: !!rafId,
      };
    },
  };
}
