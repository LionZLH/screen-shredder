// 拟物纸张：每类文件一张真实纸材（来自当前纸张包 src/packs/sheets/<id>/），
// 文件名 / 文本片段 / 缩略图按各自纸面版式“印”或“写”上去。版式和匹配规则都在 sheets.json 里，见 docs/SHEETS.md。
// 整张纸画在一块 canvas 上：既是进纸口上方显示的那张纸，也直接拿来当碎纸条的切片纹理，
// 所以纸条上的图案和纸张一模一样。

import { current } from "./packs/index.js";

const HAND = `"Bradley Hand", "Noteworthy", "Segoe Print", "Ink Free", "HanziPen SC", "Hannotate SC", "Kaiti SC", "STKaiti", "KaiTi", cursive`;
const MARKER = `"Marker Felt", "Chalkboard SE", "Segoe Print", "HanziPen SC", "Kaiti SC", "STKaiti", "KaiTi", cursive`;
const SANS = `"PingFang SC", "Hiragino Sans GB", "SF Pro Text", "Microsoft YaHei", sans-serif`;
const MONO = `"SF Mono", Menlo, Consolas, "PingFang SC", monospace`;

// sheets.json 里 font 写这几个名字之一
const FONTS = { hand: HAND, marker: MARKER, sans: SANS, mono: MONO };

// 每个纸张包第一次用到时：解析素材地址、预加载全部纸材图片
const packFrames = new WeakMap();
function framesOf(pack) {
  let frames = packFrames.get(pack);
  if (frames) return frames;
  frames = {};
  for (const [key, spec] of Object.entries(pack.frames || {})) {
    const frame = { ...spec, src: pack.url(spec.file) };
    const img = new Image();
    img.decoding = "async";
    img.src = frame.src;
    frame.img = img;
    frame.ready = new Promise((resolve) => {
      if (img.complete && img.naturalWidth) resolve();
      img.onload = () => resolve();
      img.onerror = () => resolve();
    });
    frames[key] = frame;
  }
  packFrames.set(pack, frames);
  return frames;
}

function activePack() {
  return current().sheets || null;
}

function frameOf(key) {
  const pack = activePack();
  return pack && key ? framesOf(pack)[key] || null : null;
}

// 切换纸张包时调用：提前把图片加载好
export function preloadSheets() {
  const pack = activePack();
  if (pack) framesOf(pack);
}

export function frameKeyFor(paper) {
  const key = paper?.frame;
  return key && frameOf(key) ? key : null;
}

export function frameUrl(key) {
  return frameOf(key)?.src || "";
}

// 不同纸材按真实比例给不同大小：面积大致相同，再限制最高最宽（sheets.json 的 size）
export function sheetSizeFor(key) {
  const frame = frameOf(key);
  if (!frame) return { w: 172, h: 126 };
  const lim = activePack()?.size || {};
  const AREA = lim.area || 36000;
  const MAX_W = lim.maxW || 250;
  const MAX_H = lim.maxH || 212;
  const ratio = frame.size[0] / frame.size[1];
  const area = AREA * (frame.scale || 1);
  let w = Math.sqrt(area * ratio);
  let h = w / ratio;
  if (h > MAX_H) {
    h = MAX_H;
    w = h * ratio;
  }
  if (w > MAX_W) {
    w = MAX_W;
    h = w / ratio;
  }
  return { w: Math.round(w), h: Math.round(h) };
}

function loadImage(url) {
  if (!url) return Promise.resolve(null);
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

function hashOf(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967295;
}

function drawCover(ctx, img, x, y, w, h) {
  const iw = img?.naturalWidth || img?.width || 0;
  const ih = img?.naturalHeight || img?.height || 0;
  if (!iw || !ih || !w || !h) return;
  const ir = iw / ih;
  const br = w / h;
  let sw = iw;
  let sh = ih;
  let sx = 0;
  let sy = 0;
  if (ir > br) {
    sw = sh * br;
    sx = (iw - sw) / 2;
  } else {
    sh = sw / br;
    sy = (ih - sh) / 2;
  }
  ctx.drawImage(img, sx, sy, sw, sh, x, y, w, h);
}

function drawContainTop(ctx, img, x, y, w, h) {
  const iw = img?.naturalWidth || img?.width || 0;
  const ih = img?.naturalHeight || img?.height || 0;
  if (!iw || !ih || !w || !h) return;
  const s = Math.min(w / iw, h / ih);
  const dw = iw * s;
  const dh = ih * s;
  ctx.drawImage(img, x + (w - dw) / 2, y, dw, dh);
}

// 蓝图效果：缩略图转灰度再反相，叠在蓝纸上就是一张晒图
const blueprintCache = new WeakMap();
function blueprintOf(img) {
  if (blueprintCache.has(img)) return blueprintCache.get(img);
  const c = document.createElement("canvas");
  const s = Math.min(1, 480 / Math.max(img.naturalWidth, img.naturalHeight));
  c.width = Math.max(1, Math.round(img.naturalWidth * s));
  c.height = Math.max(1, Math.round(img.naturalHeight * s));
  const x = c.getContext("2d");
  x.drawImage(img, 0, 0, c.width, c.height);
  try {
    const d = x.getImageData(0, 0, c.width, c.height);
    const p = d.data;
    for (let i = 0; i < p.length; i += 4) {
      const l = 255 - (p[i] * 0.3 + p[i + 1] * 0.59 + p[i + 2] * 0.11);
      const v = Math.min(255, Math.max(0, (l - 40) * 1.35));
      p[i] = v;
      p[i + 1] = v;
      p[i + 2] = v;
    }
    x.putImageData(d, 0, 0);
  } catch {
    /* 跨域图片读不到像素时，退回原图 */
  }
  blueprintCache.set(img, c);
  return c;
}

// 按宽度折行；超出行数时最后一行加省略号
function wrapText(ctx, text, maxW, maxLines, { ellipsis = true } = {}) {
  const lines = [];
  let line = "";
  const chars = Array.from(String(text).replace(/\t/g, "  ").replace(/\r/g, ""));
  let i = 0;
  for (; i < chars.length; i += 1) {
    const ch = chars[i];
    if (ch === "\n") {
      lines.push(line);
      line = "";
      if (lines.length >= maxLines) break;
      continue;
    }
    const next = line + ch;
    if (line && ctx.measureText(next).width > maxW) {
      lines.push(line);
      line = ch;
      if (lines.length >= maxLines) {
        line = "";
        break;
      }
    } else {
      line = next;
    }
  }
  if (line && lines.length < maxLines) {
    lines.push(line);
    i = chars.length;
  }
  if (ellipsis && i < chars.length && lines.length) {
    let last = lines[lines.length - 1];
    while (last && ctx.measureText(`${last}…`).width > maxW) last = last.slice(0, -1);
    lines[lines.length - 1] = `${last}…`;
  }
  return lines;
}

function setFont(ctx, spec, W) {
  ctx.font = `${spec.weight || 400} ${Math.max(1, spec.size * W).toFixed(2)}px ${FONTS[spec.font] || spec.font}`;
}

function drawTitle(ctx, spec, text, W, H, seed) {
  if (!text) return;
  const [bx, by, bw, bh] = spec.box;
  const x = bx * W;
  const y = by * H;
  const w = bw * W;
  const h = bh * H;
  setFont(ctx, spec, W);
  const maxLines = spec.lines || 1;
  const lines = wrapText(ctx, text, w, maxLines);
  ctx.save();
  ctx.fillStyle = spec.color;
  ctx.textBaseline = "middle";
  ctx.textAlign = spec.align === "center" ? "center" : "left";
  if (spec.shadow) {
    ctx.shadowColor = spec.shadow;
    ctx.shadowBlur = W * 0.006;
    ctx.shadowOffsetY = W * 0.003;
  }
  const ax = spec.align === "center" ? x + w / 2 : x;
  const pitch = spec.linePitch ? spec.linePitch * H : h;
  const rot = spec.rotate || (spec.tilt ? (seed - 0.5) * 0.05 : 0);
  lines.forEach((ln, i) => {
    const cy = maxLines > 1 ? y + pitch * i + pitch * 0.55 : y + h / 2;
    ctx.save();
    ctx.translate(ax, cy);
    if (rot) ctx.rotate(rot);
    ctx.fillText(ln, 0, 0);
    ctx.restore();
  });
  ctx.restore();
}

// 文本片段写在纸面的横线上
function drawRuled(ctx, spec, text, W, H) {
  if (!text) return;
  setFont(ctx, spec, W);
  const maxW = spec.w * W;
  const count = Math.max(0, Math.floor((spec.to - spec.from) / spec.pitch) + 1);
  const lines = wrapText(ctx, text, maxW, count, { ellipsis: false });
  ctx.save();
  ctx.fillStyle = spec.color;
  ctx.textBaseline = "alphabetic";
  lines.forEach((ln, i) => {
    const baseline = (spec.from + spec.pitch * i) * H - spec.size * W * 0.18;
    ctx.fillText(ln, spec.x * W, baseline);
  });
  ctx.restore();
}

function drawCode(ctx, spec, name, text, W, H) {
  setFont(ctx, spec, W);
  const maxW = spec.w * W;
  const rows = [];
  rows.push({ text: `// ${name}`, color: spec.comment });
  if (text) {
    for (const ln of wrapText(ctx, text, maxW, spec.rows - 1, { ellipsis: false })) {
      rows.push({ text: ln, color: spec.color });
    }
  }
  ctx.save();
  ctx.textBaseline = "middle";
  ctx.shadowColor = "rgba(60, 240, 124, 0.55)";
  ctx.shadowBlur = W * 0.008;
  rows.slice(0, spec.rows).forEach((row, i) => {
    ctx.fillStyle = row.color;
    ctx.fillText(row.text, spec.x * W, (spec.from + spec.pitch * i) * H);
  });
  ctx.restore();
}

// CSV 片段填进表格格子
function drawCells(ctx, spec, text, W, H) {
  if (!text) return;
  setFont(ctx, spec, W);
  const rows = String(text).split(/\r?\n/).slice(0, spec.rows);
  const cellW = spec.step * W * 0.92;
  ctx.save();
  ctx.fillStyle = spec.color;
  ctx.textBaseline = "middle";
  rows.forEach((row, r) => {
    const cells = row.split(/[,\t;]/).slice(0, spec.cols);
    const cy = (spec.from + spec.pitch * (r + 0.5)) * H;
    cells.forEach((cell, c) => {
      let t = cell.trim().replace(/^"|"$/g, "");
      while (t && ctx.measureText(t).width > cellW) t = t.slice(0, -1);
      ctx.fillText(t, (spec.x0 + spec.step * c) * W + W * 0.006, cy);
    });
  });
  ctx.restore();
}

function drawEmptyWindow(ctx, kind, x, y, w, h) {
  const g = ctx.createLinearGradient(x, y, x + w * 0.3, y + h);
  if (kind === "polaroid") {
    // 还没显影的拍立得：暗灰绿底
    g.addColorStop(0, "#3b3d36");
    g.addColorStop(1, "#24261f");
  } else {
    // 空胶片：暖褐色片基
    g.addColorStop(0, "#3a2817");
    g.addColorStop(1, "#140c06");
  }
  ctx.fillStyle = g;
  ctx.fillRect(x, y, w, h);
}

function drawLabel(ctx, spec, W, H) {
  const [bx, by, bw, bh] = spec.box;
  const x = bx * W;
  const y = by * H;
  const w = bw * W;
  const h = bh * H;
  const r = h * 0.18;
  ctx.save();
  ctx.shadowColor = "rgba(60, 40, 10, 0.35)";
  ctx.shadowBlur = W * 0.01;
  ctx.shadowOffsetY = W * 0.004;
  ctx.fillStyle = "#f7f0dc";
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
  ctx.save();
  ctx.strokeStyle = "rgba(120, 90, 40, 0.35)";
  ctx.lineWidth = Math.max(1, W * 0.002);
  ctx.stroke();
  ctx.restore();
}

// 用纸面上干净的一条，拉伸盖住占位线
function eraseRegion(ctx, frame, spec, W, H) {
  const img = frame.img;
  if (!img?.naturalWidth) return;
  const iw = img.naturalWidth;
  const ih = img.naturalHeight;
  const [sx, sy, sw, sh] = spec.src;
  const [dx, dy, dw, dh] = spec.dst;
  ctx.drawImage(img, sx * iw, sy * ih, sw * iw, sh * ih, dx * W, dy * H, dw * W, dh * H);
}

function drawCaption(ctx, spec, text, W, H) {
  if (!text) return;
  const [bx, by, bw, bh] = spec.box;
  const x = bx * W;
  const y = by * H;
  const w = bw * W;
  const h = bh * H;
  const g = ctx.createLinearGradient(0, y + h * 0.55, 0, y + h);
  g.addColorStop(0, "rgba(0, 0, 0, 0)");
  g.addColorStop(1, "rgba(0, 0, 0, 0.62)");
  ctx.fillStyle = g;
  ctx.fillRect(x, y + h * 0.5, w, h * 0.5);
  setFont(ctx, spec, W);
  const [line] = wrapText(ctx, text, w - W * 0.12, 1);
  ctx.save();
  ctx.fillStyle = spec.color;
  ctx.textBaseline = "alphabetic";
  ctx.shadowColor = "rgba(0, 0, 0, 0.6)";
  ctx.shadowBlur = W * 0.008;
  ctx.fillText(line || "", x + W * 0.06, y + h - H * 0.03);
  ctx.restore();
}

function titleOf(item) {
  return item.isDir ? `${item.name}/` : item.name || "";
}

function drawSheet(canvas, key, item, thumb) {
  const frame = frameOf(key);
  if (!frame) return;
  const ctx = canvas.getContext("2d");
  const W = canvas.width;
  const H = canvas.height;
  const seed = hashOf(item.name || key);
  ctx.clearRect(0, 0, W, H);

  // 1. 窗口型纸材（拍立得 / 胶片）：先画照片，再盖上相框
  if (frame.window) {
    const [bx, by, bw, bh] = frame.window.box;
    if (thumb) drawCover(ctx, thumb, bx * W, by * H, bw * W, bh * H);
    else drawEmptyWindow(ctx, frame.window.empty, bx * W, by * H, bw * W, bh * H);
    if (frame.caption) drawCaption(ctx, frame.caption, titleOf(item), W, H);
  }

  // 2. 纸材本身
  if (frame.img?.complete && frame.img.naturalWidth) {
    ctx.drawImage(frame.img, 0, 0, W, H);
  } else {
    ctx.fillStyle = "#f4efe4";
    ctx.fillRect(0, 0, W, H);
  }

  // 2.5 新版文档卡：标题那条占位线总是盖掉；有缩略图或文本时，盖掉下面所有占位线
  const text0 = item.snippet || "";
  if (frame.titleErase) eraseRegion(ctx, frame, frame.titleErase, W, H);
  if (frame.bodyErase && ((frame.print && thumb) || (frame.snippet && text0))) {
    eraseRegion(ctx, frame, frame.bodyErase, W, H);
  }

  // 3. 文档缩略图“印”在纸面上
  if (frame.print && thumb) {
    const [bx, by, bw, bh] = frame.print.box;
    ctx.save();
    ctx.beginPath();
    ctx.rect(bx * W, by * H, bw * W, bh * H);
    ctx.clip();
    ctx.globalCompositeOperation = frame.print.blend || "multiply";
    if (frame.print.blueprint) {
      ctx.globalAlpha = 0.78;
      drawContainTop(ctx, blueprintOf(thumb), bx * W, by * H, bw * W, bh * H);
    } else {
      ctx.globalAlpha = 0.94;
      drawContainTop(ctx, thumb, bx * W, by * H, bw * W, bh * H);
    }
    ctx.restore();
  }

  // 4. 标签贴纸
  if (frame.label) drawLabel(ctx, frame.label, W, H);

  // 5. 文字
  const text = item.snippet || "";
  if (frame.title) drawTitle(ctx, frame.title, titleOf(item), W, H, seed);
  if (frame.snippet && !(frame.print && thumb)) drawRuled(ctx, frame.snippet, text, W, H);
  if (frame.cells) drawCells(ctx, frame.cells, text, W, H);
  if (frame.code) drawCode(ctx, frame.code, titleOf(item), text, W, H);
}

// 文件缩略图只在用得上的纸材里使用（文件夹/压缩包等的系统图标缩略图不画）
function wantsThumb(key) {
  const frame = frameOf(key);
  return !!(frame && (frame.window || frame.print));
}

// 生成一张纸：返回 { canvas, w, h, ready }
export function createSheetCanvas(item, key, { density = 3 } = {}) {
  const { w, h } = sheetSizeFor(key);
  const canvas = document.createElement("canvas");
  canvas.className = "sheet-canvas";
  canvas.width = Math.round(w * density);
  canvas.height = Math.round(h * density);
  const frame = frameOf(key);
  const thumbP = wantsThumb(key) && item.thumbnail ? loadImage(item.thumbnail) : Promise.resolve(null);
  if (frame?.img?.complete && frame.img.naturalWidth) drawSheet(canvas, key, item, null);
  const ready = Promise.all([frame?.ready, thumbP]).then(([, thumb]) => {
    drawSheet(canvas, key, item, thumb);
    return canvas;
  });
  return { canvas, w, h, ready };
}
