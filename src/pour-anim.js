// 纸屑倒进 Dock 废纸篓（桌面端全屏透明窗口、浏览器预览共用）
//
// 纸屑：每一片都是原样（条切的卷曲纸条、粒碎的小方片、焚毁的灰烬），带着它在仓里的位置和角度。
//       压在最底下、没单独留图的那部分（纸屑特别多时）按网格切块，最后才走。
//
// 节奏（吸尘器式）：
//   0. 废纸篓先往下一蹲，然后“嘭”地弹起放大、冲过头再回落，歪头把桶口对准碎纸机
//   1. 仓里的纸屑被吸得哗哗发抖，往出口方向挤；从上面、靠废纸篓那边开始，一片片被猛地拔出去
//   2. 大力吸：几乎直线冲向桶口，越近越快，顺着速度方向拉成一道道细长的残影，在桶口打旋；
//      空中有一缕缕被吸走的气流线
//   3. 每吞一口：压扁、鼓一下、晃一下；吃得越多肚子越大
//   4. 最后一大口：狠狠压扁 + 跳起来 + 甩头，鼓着腮帮子停一下，打个嗝喷出几片碎屑，
//      然后“啵”地缩回去（缩过头再弹回来），晃几下停稳，和真实图标重合
//
// payload：
//   from / to        纸屑仓、废纸篓在屏幕上的矩形
//   image / atlasCanvas      纸屑图集（data URL / 直接给 canvas）
//   items            每片纸屑在图集里的位置 + 在仓里的位置、大小、角度（仓内坐标）
//   bin              仓内坐标系的宽高
//   residue / residueCanvas  压在底下合并成一张的纸屑（可选）
//   icon             Dock 废纸篓图标；trashDom：预览里用 DOM 假图标
//
// hooks: shown / pop / impact / gulp / shrink / trash(sx, sy, rot, lift) / end

import { mergeMotion } from "./packs/motion-defaults.js";

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const rnd = (a, b) => a + Math.random() * (b - a);

function loadImage(url) {
  if (!url) return Promise.resolve(null);
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

// 虚拟废纸篓：系统废纸篓 / 回收站不在屏幕上时，从屏幕底边冒出来接纸屑的那个桶（皮肤没给图时画一个）
let virtualIcon = null;
function drawVirtualIcon() {
  if (virtualIcon) return virtualIcon;
  const S = 256;
  const c = document.createElement("canvas");
  c.width = S;
  c.height = S;
  const g = c.getContext("2d");
  // 桶身：微微收腰的金属网桶
  const body = () => {
    g.beginPath();
    g.moveTo(52, 62);
    g.lineTo(204, 62);
    g.lineTo(188, 236);
    g.quadraticCurveTo(128, 248, 68, 236);
    g.closePath();
  };
  const metal = g.createLinearGradient(52, 0, 204, 0);
  metal.addColorStop(0, "#8d939d");
  metal.addColorStop(0.18, "#e9ecf1");
  metal.addColorStop(0.45, "#c3c8d0");
  metal.addColorStop(0.78, "#f4f6f9");
  metal.addColorStop(1, "#8a909a");
  g.save();
  g.shadowColor = "rgba(0, 0, 0, 0.35)";
  g.shadowBlur = 16;
  g.shadowOffsetY = 6;
  g.fillStyle = metal;
  body();
  g.fill();
  g.restore();
  g.save();
  body();
  g.clip();
  g.strokeStyle = "rgba(70, 76, 86, 0.35)";
  g.lineWidth = 2;
  for (let x = 40; x < 230; x += 12) {
    g.beginPath();
    g.moveTo(x, 64);
    g.lineTo(x + (x - 128) * -0.1, 244);
    g.stroke();
  }
  for (let y = 84; y < 244; y += 16) {
    g.beginPath();
    g.moveTo(40, y);
    g.lineTo(220, y);
    g.stroke();
  }
  g.restore();
  // 桶口：深色内腔 + 亮边
  g.fillStyle = "#2b2f36";
  g.beginPath();
  g.ellipse(128, 62, 78, 15, 0, 0, Math.PI * 2);
  g.fill();
  g.strokeStyle = "#f7f8fa";
  g.lineWidth = 6;
  g.beginPath();
  g.ellipse(128, 62, 78, 15, 0, 0, Math.PI * 2);
  g.stroke();
  g.strokeStyle = "rgba(0, 0, 0, 0.25)";
  g.lineWidth = 2;
  g.beginPath();
  g.ellipse(128, 65, 74, 13, 0, 0, Math.PI);
  g.stroke();
  virtualIcon = c;
  return c;
}

// 欠阻尼弹簧：每帧积分一步
// 线段 (ax,ay)→(bx,by) 离点 (mx,my) 最近是否不到 r
function segNear(ax, ay, bx, by, mx, my, r) {
  const vx = bx - ax;
  const vy = by - ay;
  const L2 = vx * vx + vy * vy;
  const t = L2 > 0 ? clamp(((mx - ax) * vx + (my - ay) * vy) / L2, 0, 1) : 0;
  const dx = ax + vx * t - mx;
  const dy = ay + vy * t - my;
  return dx * dx + dy * dy < r * r;
}

function spring(s, target, k, c, dt) {
  s.v += (k * (target - s.x) - c * s.v) * dt;
  s.x += s.v * dt;
}

function angDiff(a, b) {
  let d = a - b;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

// 没有单独留图的纸屑：按网格切块，只留有纸屑的格子
function sliceGrid(img, from, out) {
  const iw = img?.naturalWidth || img?.width || 0;
  const ih = img?.naturalHeight || img?.height || 0;
  if (!iw || !ih || !from?.w || !from?.h) return;
  const off = document.createElement("canvas");
  off.width = iw;
  off.height = ih;
  const octx = off.getContext("2d", { willReadFrequently: true });
  octx.drawImage(img, 0, 0);
  let px = null;
  try {
    px = octx.getImageData(0, 0, off.width, off.height).data;
  } catch {
    px = null;
  }
  const k = off.width / from.w;
  const cell = 13;
  const cols = Math.max(4, Math.round(from.w / cell));
  const rows = Math.max(3, Math.round(from.h / cell));
  const cw = from.w / cols;
  const ch = from.h / rows;
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      const sx = Math.floor(c * cw * k);
      const sy = Math.floor(r * ch * k);
      const sw = Math.max(1, Math.min(off.width - sx, Math.floor(cw * k)));
      const sh = Math.max(1, Math.min(off.height - sy, Math.floor(ch * k)));
      let cov = 1;
      if (px) {
        let sum = 0;
        let n = 0;
        for (let y = sy; y < sy + sh; y += 2) {
          for (let x = sx; x < sx + sw; x += 2) {
            sum += px[(y * off.width + x) * 4 + 3];
            n += 1;
          }
        }
        cov = n ? sum / (n * 255) : 0;
      }
      if (cov < 0.07) continue;
      out.push({
        src: off,
        sx,
        sy,
        sw,
        sh,
        x0: from.x + (c + 0.5) * cw,
        y0: from.y + (r + 0.5) * ch,
        w: cw,
        h: ch,
        a0: 0,
        kind: "grid",
        state: 0,
      });
    }
  }
}

// 先把图片都加载好（倒纸屑窗口收到的是 data URL；预览里直接给 canvas）
export async function preparePour(payload) {
  const [atlasL, residueL, iconL] = await Promise.all([
    payload?.atlasCanvas ? null : loadImage(payload?.image),
    payload?.residueCanvas ? null : loadImage(payload?.residue),
    // 虚拟废纸篓用皮肤给的图（skin.json 的 assets.virtualTrash），没给就现画一个
    loadImage(payload?.icon || (payload?.virtual ? payload?.virtualIcon : null)),
  ]);
  return {
    atlas: payload?.atlasCanvas || atlasL,
    residue: payload?.residueCanvas || residueL,
    icon: iconL,
  };
}

// 一批纸屑 → 动画里的碎片
function buildParts(payload, prep) {
  const from = payload.from;
  const parts = [];
  const items = Array.isArray(payload.items) ? payload.items : null;
  // 底下合并的那层（或旧版整仓截图）先放进去：画的时候在最下面
  const gridSrc = prep.residue || (items ? null : prep.atlas);
  if (gridSrc) sliceGrid(gridSrc, from, parts);
  const gridCount = parts.length;
  if (items && prep.atlas) {
    const kx = from.w / (payload.bin?.w || from.w);
    const ky = from.h / (payload.bin?.h || from.h);
    for (const it of items) {
      parts.push({
        src: prep.atlas,
        sx: it.sx,
        sy: it.sy,
        sw: it.sw,
        sh: it.sh,
        x0: from.x + it.x * kx,
        y0: from.y + it.y * ky,
        w: it.w * kx,
        h: it.h * ky,
        a0: it.angle || 0,
        kind: it.kind || "strip",
        state: 0,
      });
    }
  }
  return { parts, gridCount };
}

// 开始一轮倒纸屑。返回 { done, add(payload, prep, onShown) }：
//   add：动画还没结束时，再来一批纸屑直接并进这一轮（废纸篓已经吞完的话会重新张嘴）；
//        这一轮已经结束了返回 false，调用方另起一轮
// 没东西可倒返回 null
export function startPour(canvas, payload, prep, hooks = {}) {
  const done = () => hooks.end?.();
  const from = payload?.from;
  const MO = mergeMotion(payload?.motion);
  const W = window.innerWidth;
  const H = window.innerHeight;
  // virtual：系统废纸篓不在屏幕上（Dock 在另一块屏、Windows 桌面上没有回收站……）：
  // 在纸屑仓左下方、屏幕（工作区）底边冒出一个桶来接
  const virtual = !!payload?.virtual || !payload?.to;
  let to = payload?.to;
  const work = payload?.work || { x: 0, y: 0, w: W, h: H };
  if (virtual && from) {
    const vs = 58;
    // 放在纸屑仓左下方（碎纸机贴着屏幕右边），留出一段飞行距离
    const cx = clamp(from.x - 110, work.x + vs, work.x + work.w - vs);
    to = { x: cx - vs / 2, y: work.y + work.h - vs - 10, w: vs, h: vs };
  }
  const icon = prep?.icon || (virtual ? drawVirtualIcon() : null);
  if (!from || !to || from.w < 2 || from.h < 2 || (!prep?.atlas && !prep?.residue)) return null;
  const built = buildParts(payload, prep);
  if (!built.parts.length) return null;
  const parts = built.parts;
  const gridCount = built.gridCount;
  let N = parts.length;

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(W * dpr);
  canvas.height = Math.round(H * dpr);
  canvas.style.width = `${W}px`;
  canvas.style.height = `${H}px`;
  const ctx = canvas.getContext("2d");


  // ---------- 2. 废纸篓 ----------
  const side = payload.side || "bottom";
  // Windows 桌面上的回收站（side = "desktop"）：真图标一直留在原地，我们画的这个要一直叠在它上面 ——
  // 以图标中心为支点放大，几乎不跳。以前和 Dock 一样以底边为支点往上长、往上跳：
  // 放大到 1.6–2 倍时画出来的图标中心往上移了半个多图标，最后一口再跳一下，
  // 看起来像和真图标错开了将近一个图标（Dock 上没问题：Dock 图标本来就是从底边往上放大的）
  const onDesk = side === "desktop";
  let hidden = !!payload.hidden && !virtual;
  const size = Math.min(to.w, to.h);
  const icx = to.x + to.w / 2;
  const icy = to.y + to.h / 2;
  if (side === "bottom" && icy > H + 4) hidden = true;
  // 只有画得出废纸篓（真实图标图片，或者预览里的假图标）时才做形变；
  // 否则废纸篓不动，纸屑直接飞进真实图标的位置
  const showTrash = !hidden && (!!icon || (!!payload.trashDom && !virtual));
  const box = { x: icx - size / 2, y: icy - size / 2, s: size };
  const origin = onDesk
    ? { x: icx, y: icy }
    : side === "left"
      ? { x: box.x, y: icy }
      : side === "right"
        ? { x: box.x + size, y: icy }
        : { x: icx, y: box.y + size };
  const up = side === "left" ? { x: 1, y: 0 } : side === "right" ? { x: -1, y: 0 } : { x: 0, y: -1 };
  const mouthRel = { x: 0.5, y: 0.3 }; // 桶口在图标里的位置
  const S = { x: 1, v: 0 }; // 整体缩放
  const Q = { x: 0, v: 0 }; // 压扁量：>0 横向变宽、纵向变矮
  const R = { x: 0, v: 0 }; // 歪头（弧度）
  const L = { x: 0, v: 0 }; // 跳起的高度（px）
  const T = MO.trash;
  const SU = MO.suck;
  const GROW = T.grow;
  const BELLY = T.belly;
  const CROUCH = T.crouch;
  // 虚拟桶：一开始藏在屏幕底边下面，弹上来；吃完再沉下去
  const HIDE = virtual ? size * 1.45 + 14 : 0;
  if (virtual) L.x = -HIDE;

  const xf = (lx, ly) => {
    const sx = S.x * (1 + Q.x);
    const sy = S.x * (1 - Q.x);
    const dx = (lx - origin.x) * sx;
    const dy = (ly - origin.y) * sy;
    const c = Math.cos(R.x);
    const s = Math.sin(R.x);
    return { x: origin.x + dx * c - dy * s + up.x * L.x, y: origin.y + dx * s + dy * c + up.y * L.x };
  };
  const mouthLocal = { x: box.x + box.s * mouthRel.x, y: box.y + box.s * mouthRel.y };
  const mouthAt = () => {
    if (hidden) {
      if (side === "left") return { x: -16, y: clamp(icy, 20, H - 20) };
      if (side === "right") return { x: W + 16, y: clamp(icy, 20, H - 20) };
      return { x: clamp(icx, 20, W - 20), y: H + 16 };
    }
    return xf(mouthLocal.x, mouthLocal.y);
  };
  const mouthR = Math.max(10, size * 0.3);

  const binC = { x: from.x + from.w / 2, y: from.y + from.h / 2 };
  const a0 = Math.atan2(mouthLocal.y - origin.y, mouthLocal.x - origin.x);
  const a1 = Math.atan2(binC.y - origin.y, binC.x - origin.x);
  const lean = clamp(angDiff(a1, a0) * T.lean, -T.leanMax, T.leanMax);

  // ---------- 3. 出仓顺序 ----------
  const target0 = mouthAt();
  const pd = Math.hypot(target0.x - binC.x, target0.y - binC.y) || 1;
  const pullX = (target0.x - binC.x) / pd; // 仓里纸屑往这个方向挤
  const pullY = (target0.y - binC.y) / pd;
  const nearX = pullX < 0 ? from.x : from.x + from.w;
  let top = Infinity;
  for (const q of parts) top = Math.min(top, q.y0);
  const spillStart = 0.15;
  // 最上面、靠废纸篓那边的先被拔出去；后落下的压在上面，先走；带点随机，出来的是一股一股的
  const schedule = (list, gridN, startAt, dur) => {
    const n = list.length;
    const shaped = Math.max(1, n - gridN);
    list.forEach((q, i) => {
      const newer = i >= gridN ? (i - gridN) / shaped : 0;
      q.key =
        (q.y0 - top) * 0.8 + Math.abs(q.x0 - nearX) * 0.42 - newer * 50 + (q.kind === "grid" ? 220 : 0) + Math.random() * 30;
      q.jx = Math.random() * 100;
      q.jy = Math.random() * 100;
      q.swirl = rnd(0.6, 1.2) * (Math.random() < 0.5 ? -1 : 1);
      q.pull = rnd(0.88, 1.18);
      q.smax = clamp(60 / Math.max(q.w, 12), 0.45, 1.7); // 长纸条别拉得太夸张
    });
    const order = list.map((_, i) => i).sort((a, b) => list[a].key - list[b].key);
    order.forEach((idx, rank) => {
      list[idx].release = startAt + Math.pow(rank / n, 0.8) * dur + Math.random() * 0.03;
    });
  };
  schedule(parts, gridCount, spillStart, clamp(0.26 + N * 0.0011, 0.35, 0.75) * SU.spill);

  const draw = (q, x, y, a, sx, sy, alpha) => {
    if (alpha <= 0.01 || sx <= 0.01 || sy <= 0.01) return;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(x, y);
    ctx.rotate(a);
    ctx.scale(sx, sy);
    ctx.drawImage(q.src, q.sx, q.sy, q.sw, q.sh, -q.w / 2, -q.h / 2, q.w, q.h);
    ctx.restore();
  };

  const drawIcon = (alpha) => {
    if (!icon || !showTrash || alpha <= 0.01) return;
    ctx.save();
    if (virtual) {
      // 藏在工作区底边下面的那部分不画（别盖在 Dock / 任务栏上）
      ctx.beginPath();
      ctx.rect(work.x, work.y, work.w, work.h);
      ctx.clip();
    }
    ctx.globalAlpha = alpha;
    ctx.translate(origin.x + up.x * L.x, origin.y + up.y * L.x);
    ctx.rotate(R.x);
    ctx.scale(S.x * (1 + Q.x), S.x * (1 - Q.x));
    ctx.translate(-origin.x, -origin.y);
    const float = clamp((S.x - 1) * 0.5 + L.x / 60, 0, 0.32);
    if (float > 0.01) {
      ctx.shadowColor = `rgba(0, 0, 0, ${float.toFixed(3)})`;
      ctx.shadowBlur = size * 0.2;
      ctx.shadowOffsetY = size * 0.06;
    }
    ctx.drawImage(icon, box.x, box.y, box.s, box.s);
    ctx.restore();
  };

  const t0 = performance.now();
  let finished = false;
  let capAt = 8;
  const pendingShown = [];
  const ctl = { done: null, add: () => false };

  ctl.done = new Promise((resolve) => {
    let last = t0;
    let shown = false;
    let popped = false;
    let eaten = 0;
    let firstBite = false;
    let gulped = false;
    let gulpAt = 0;
    let shrunk = false;
    let iconAlpha = 0;
    let glow = 0;
    let windAcc = 0;
    const puffs = [];
    const eatenParts = [];
    const wind = [];

    ctl.add = (p2, prep2, onShown) => {
      if (finished) return false;
      const b = buildParts(p2, prep2);
      if (!b.parts.length) {
        onShown?.();
        return true;
      }
      const nowT = (performance.now() - t0) / 1000;
      for (const q of b.parts) top = Math.min(top, q.y0);
      schedule(b.parts, b.gridCount, nowT + 0.03, clamp(0.12 + b.parts.length * 0.0011, 0.12, 0.55) * SU.spill);
      parts.push(...b.parts);
      N = parts.length;
      // 已经吞完、正在缩回去：重新张嘴
      if (gulped) {
        gulped = false;
        shrunk = false;
      }
      capAt = Math.max(capAt, nowT + 8);
      if (onShown) pendingShown.push(onShown);
      return true;
    };

    const finish = () => {
      finished = true;
      hooks.trash?.(1, 1, 0, 0);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      done();
      resolve(true);
    };

    // 吸力场：所有被吸的东西（纸屑、气流线）都按这个转向
    const steerTo = (o, M, dt, base, ramp, swirlAmt, grip = 1) => {
      const dx = M.x - o.x;
      const dy = M.y - o.y;
      const d = Math.hypot(dx, dy) || 1;
      const nx = dx / d;
      const ny = dy / d;
      const suck = clamp((o.age - 0.015) / 0.16, 0, 1);
      const speed = (base + o.age * ramp) * (o.pull || 1);
      const steer = Math.min(1, (4 + 26 * grip * suck) * dt);
      const near = clamp(1 - d / 180, 0, 1);
      const sw = swirlAmt * 720 * near * (1 - near * 0.5);
      o.vx += (nx * speed - ny * sw - o.vx) * steer;
      o.vy += (ny * speed + nx * sw - o.vy) * steer + 700 * (1 - suck) * dt;
      o.x += o.vx * dt;
      o.y += o.vy * dt;
      return { d, suck };
    };

    function frame(now) {
      const t = Math.max(0, (now - t0) / 1000);
      const dt = Math.min(1 / 30, Math.max(1 / 240, (now - last) / 1000));
      last = now;

      // ---- 废纸篓：蹲 → 弹起放大 → 吃 → 最后一大口 → 缩回 ----
      if (showTrash) {
        let sT;
        let sk;
        let sc;
        let qT = 0;
        let rT = 0;
        if (!gulped) {
          if (t < CROUCH) {
            sT = T.crouchScale;
            qT = T.crouchSquash;
            sk = 700;
            sc = 34;
          } else {
            if (!popped) {
              popped = true;
              hooks.pop?.();
            }
            sT = GROW + BELLY * (eaten / N);
            rT = lean;
            [sk, sc] = T.popSpring;
          }
        } else {
          const hold = t - gulpAt < T.hold;
          if (!hold && !shrunk) {
            shrunk = true;
            hooks.shrink?.();
          }
          sT = hold ? (GROW + BELLY) * T.holdPuff : 1;
          sk = hold ? 260 : T.shrinkSpring[0];
          sc = hold ? 14 : T.shrinkSpring[1];
        }
        // 虚拟桶：吃完、缩回后沉下去
        const sinking = virtual && gulped && t - gulpAt > T.hold + 0.25;
        const ns = Math.min(8, Math.ceil(dt / (1 / 240)));
        const subDt = dt / ns;
        for (let k = 0; k < ns; k += 1) {
          spring(S, sT, sk, sc, subDt);
          spring(Q, qT, T.squashSpring[0], T.squashSpring[1], subDt);
          spring(R, rT, T.leanSpring[0], T.leanSpring[1], subDt);
          spring(L, sinking ? -HIDE : 0, T.jumpSpring[0], T.jumpSpring[1], subDt);
        }
        Q.x = clamp(Q.x, -0.32, 0.42);
        R.x = clamp(R.x, -0.6, 0.6);
        if (S.x > T.maxScale) {
          S.x = T.maxScale;
          S.v = Math.min(S.v, 0);
        }
        hooks.trash?.(S.x * (1 + Q.x), S.x * (1 - Q.x), R.x, L.x);
      }

      const M = mouthAt();
      let bites = 0;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);

      if (!gulped) iconAlpha = Math.min(1, iconAlpha + dt / 0.07);
      drawIcon(iconAlpha);

      // ---- 气流线：一缕缕被吸走的空气 ----
      if (!gulped && t > spillStart) {
        windAcc += dt * SU.wind;
        while (windAcc >= 1) {
          windAcc -= 1;
          wind.push({
            x: from.x + rnd(0.05, 0.95) * from.w,
            y: from.y + rnd(-0.1, 0.55) * from.h,
            vx: pullX * 300,
            vy: pullY * 300 - 120,
            age: 0,
            pull: rnd(1.1, 1.4),
            swirl: rnd(-1, 1),
          });
        }
      }
      if (wind.length) {
        ctx.save();
        ctx.lineCap = "round";
        ctx.strokeStyle = "rgba(255, 255, 255, 1)";
        for (let i = wind.length - 1; i >= 0; i -= 1) {
          const w = wind[i];
          // 和纸屑一样分小步、按路线判断进没进桶口（否则掉帧时气流线会绕着桶口转成一团）
          const wn = Math.min(10, Math.ceil(dt / (1 / 240)));
          let d = Infinity;
          let gone = false;
          for (let k = 0; k < wn && !gone; k += 1) {
            const px = w.x;
            const py = w.y;
            w.age += dt / wn;
            ({ d } = steerTo(w, M, dt / wn, 1100, 6000, w.swirl));
            gone = d < mouthR * 0.7 || segNear(px, py, w.x, w.y, M.x, M.y, mouthR * 0.7);
          }
          if (gone || w.age > 0.9) {
            wind.splice(i, 1);
            continue;
          }
          const fade = clamp(w.age / 0.08, 0, 1) * clamp(d / 90, 0, 1);
          const len = 0.028;
          ctx.globalAlpha = 0.17 * fade;
          ctx.lineWidth = 1.1;
          ctx.beginPath();
          ctx.moveTo(w.x - w.vx * len, w.y - w.vy * len);
          ctx.lineTo(w.x, w.y);
          ctx.stroke();
        }
        ctx.restore();
      }

      // ---- 纸屑 ----
      let inFlight = 0;
      for (const q of parts) if (q.state === 1) inFlight += 1;
      for (const q of parts) {
        if (q.state === 3) continue;

        // 还在仓里：被吸得哗哗发抖，往出口方向挤，轮到自己时被猛地拔出去
        if (q.state === 0) {
          const near = clamp(1 - (q.release - t) / 0.3, 0, 1);
          const n2 = near * near;
          const amp = (0.4 + SU.shake * n2) * clamp(t / 0.1, 0, 1);
          const x = q.x0 + Math.sin(t * 67 + q.jx) * amp + pullX * n2 * 8;
          const y = q.y0 + Math.sin(t * 59 + q.jy) * amp * 0.7 + pullY * n2 * 8 - n2 * 4;
          const a = q.a0 + Math.sin(t * 51 + q.jx) * 0.08 * near;
          if (t < q.release) {
            draw(q, x, y, a, 1, 1, 1);
            continue;
          }
          q.state = 1;
          q.x = x;
          q.y = y;
          q.a = a;
          const dx0 = M.x - x;
          const dy0 = M.y - y;
          const d0 = Math.hypot(dx0, dy0) || 1;
          const kick = rnd(SU.kick[0], SU.kick[1]);
          q.vx = (dx0 / d0) * kick * 0.6 + rnd(-40, 40);
          q.vy = (dy0 / d0) * kick * 0.6 - rnd(180, 320);
          q.age = 0;
        }

        if (q.state === 1) {
          // 分小步算：掉帧时一步跨太远会直接飞过桶口，然后被旋涡甩着绕圈（纸屑多、机器忙时满屏乱飞）。
          // 每小步不超过 1/240 秒，而且每一步都检查这段路线有没有经过桶口
          const capR = mouthR * 0.6 * Math.max(1, S.x);
          const n = Math.min(10, Math.ceil(dt / (1 / 240)));
          const h = dt / n;
          let d = Infinity;
          let suck = 0;
          let hit = false;
          for (let k = 0; k < n && !hit; k += 1) {
            const px = q.x;
            const py = q.y;
            q.age += h;
            ({ d, suck } = steerTo(q, M, h, SU.speed, SU.accel, q.swirl * SU.swirl, SU.grip));
            hit = d < capR || segNear(px, py, q.x, q.y, M.x, M.y, capR);
          }
          if (hit || q.age > 1.6) {
            q.state = 2;
            q.eat = 0;
            q.ex = q.x;
            q.ey = q.y;
            q.es = q.es || 0.4;
          } else {
            const v = Math.hypot(q.vx, q.vy);
            const va = Math.atan2(q.vy, q.vx);
            // 长边转向速度方向（纸条两头对称，挑转得少的那个方向）
            let da = angDiff(va, q.a);
            if (Math.abs(da) > Math.PI / 2) da = angDiff(va + Math.PI, q.a);
            q.a += da * Math.min(1, dt * (5 + 20 * suck));
            const stretch = 1 + clamp((v / 1400) * SU.stretch, 0, q.smax);
            const shrink = 0.32 + 0.68 * clamp(d / 320, 0, 1);
            q.es = shrink;
            const sx = shrink * stretch;
            const sy = shrink / Math.sqrt(stretch);
            // 速度很快时拖出两道残影
            if (SU.trails && v > 700 && inFlight < 160) {
              const back = 0.011;
              draw(q, q.x - q.vx * back * 2, q.y - q.vy * back * 2, q.a, sx, sy, 0.12);
              draw(q, q.x - q.vx * back, q.y - q.vy * back, q.a, sx, sy, 0.26);
            }
            draw(q, q.x, q.y, q.a, sx, sy, 1);
            continue;
          }
        }

        if (q.state === 2) {
          // 最后一下：被拽成一道细线、没进桶口里
          q.eat += dt / 0.07;
          const e = Math.min(1, q.eat);
          const x = q.ex + (M.x - q.ex) * e;
          const y = q.ey + (M.y - q.ey) * e;
          draw(q, x, y, q.a, q.es * (1 - e) * 1.5, q.es * (1 - e) * 0.6, 1 - e * 0.4);
          if (e >= 1) {
            q.state = 3;
            eaten += 1;
            bites += 1;
            if (eatenParts.length < 40) eatenParts.push(q);
          }
        }
      }

      // ---- 吞一口：压扁、鼓一下、晃一下 ----
      if (bites) {
        if (!firstBite) {
          firstBite = true;
          hooks.impact?.();
        }
        const w = (40 / Math.max(40, N)) ** 0.35;
        Q.v += Math.min(2.8, T.biteSquash * Math.sqrt(bites) * w);
        S.v += Math.min(0.6, T.biteSwell * Math.sqrt(bites) * w);
        R.v += rnd(-1, 1) * T.biteWobble * w;
        glow = Math.min(1, glow + bites * 0.05);
      }

      // ---- 最后一大口：狠狠压扁、跳起来、甩头，打个嗝 ----
      if (!gulped && eaten >= N) {
        gulped = true;
        gulpAt = t;
        Q.v += T.gulpSquash;
        // 桌面上只轻轻一顿：跳高了就和底下的真图标错开了
        L.v += T.gulpJump * (onDesk ? 0.25 : 1);
        R.v += (lean >= 0 ? -1 : 1) * T.gulpSpin;
        hooks.gulp?.();
        if (showTrash && eatenParts.length) {
          const base = Math.atan2(up.y, up.x) + R.x;
          for (let i = 0; i < T.burp; i += 1) {
            const q = eatenParts[Math.floor(Math.random() * eatenParts.length)];
            const a = base + rnd(-0.85, 0.85);
            const v = rnd(170, 330);
            puffs.push({
              q,
              x: M.x,
              y: M.y,
              vx: Math.cos(a) * v,
              vy: Math.sin(a) * v,
              a: Math.random() * 6,
              va: rnd(-14, 14),
              s: clamp(9 / Math.max(q.w, 9), 0.12, 0.34),
              age: 0,
              life: rnd(0.45, 0.7),
            });
          }
        }
      }

      for (let i = puffs.length - 1; i >= 0; i -= 1) {
        const d = puffs[i];
        d.age += dt;
        d.vy += 900 * dt;
        d.vx *= 0.985;
        d.x += d.vx * dt;
        d.y += d.vy * dt;
        d.a += d.va * dt;
        const life = d.age / d.life;
        if (life >= 1) {
          puffs.splice(i, 1);
          continue;
        }
        draw(d.q, d.x, d.y, d.a, d.s, d.s, 1 - life * life);
      }

      // 桶口微光
      glow *= Math.exp(-dt * 6);
      if (glow > 0.01 && !hidden) {
        const r = mouthR * 1.6 * Math.max(1, S.x);
        const g = ctx.createRadialGradient(M.x, M.y, 0, M.x, M.y, r);
        g.addColorStop(0, `rgba(255, 255, 255, ${(0.18 * glow).toFixed(3)})`);
        g.addColorStop(1, "rgba(255, 255, 255, 0)");
        ctx.fillStyle = g;
        ctx.fillRect(M.x - r, M.y - r, r * 2, r * 2);
      }

      if (!shown) {
        shown = true;
        hooks.shown?.();
      }
      // add 进来的那批：画上第一帧了，主窗口可以把它们从仓里拿走
      while (pendingShown.length) pendingShown.shift()();

      // 收尾：弹回原样、和真实图标重合后淡出
      if (gulped) {
        let over;
        if (!showTrash) {
          over = puffs.length === 0 && wind.length === 0;
        } else {
          const sunk = !virtual || L.x < -HIDE * 0.92;
          const calm =
            sunk &&
            Math.abs(S.x - 1) < 0.006 &&
            Math.abs(S.v) < 0.08 &&
            Math.abs(Q.x) < 0.008 &&
            Math.abs(Q.v) < 0.12 &&
            Math.abs(R.x) < 0.005 &&
            Math.abs(R.v) < 0.06 &&
            (virtual || (Math.abs(L.x) < 0.4 && Math.abs(L.v) < 4)) &&
            puffs.length === 0;
          over = calm || t - gulpAt > (virtual ? 3 : 2.2);
        }
        if (over) {
          iconAlpha -= dt / 0.12;
          if (iconAlpha <= 0 || !icon || !showTrash) {
            finish();
            return;
          }
        }
      }
      if (t > capAt) {
        finish();
        return;
      }
      requestAnimationFrame(frame);
    }

    requestAnimationFrame(frame);
  });

  return ctl;
}
