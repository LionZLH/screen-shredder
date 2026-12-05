import "./style.css";
import "./image-skin.css";
import "./skeuo.css";
import { createSound } from "./sound.js";
import { connectDesktop, isDesktop } from "./desktop.js";
import { paperFor } from "./paper.js";
import { createShredderEngine, loadImageAsync } from "./shredder-engine.js";
import { demoThumbnailFor, extractBrowserPreview } from "./thumbnail.js";
import { createSheetCanvas, frameKeyFor, frameUrl, preloadSheets } from "./sheets.js";
import { available, current, cycle, LAYER_NAMES, LAYERS, resetToTheme, subscribe } from "./packs/index.js";
import { preparePour, startPour } from "./pour-anim.js";
import { attachDiagSink, diag, envSnapshot } from "./diag.js";

const machine = document.querySelector("#machine");
const dockEar = document.querySelector(".dock-ear");
const throatBack = document.querySelector(".throat-back");
const shredderHead = document.querySelector(".shredder-head");
const wasteBin = document.querySelector("#waste-bin");
const statusEl = document.querySelector("#status");
const oledStateEl = document.querySelector("#oled-state");
const oledCounterEl = document.querySelector("#oled-counter");
const pile = document.querySelector("#pile");
const lamp = document.querySelector("#lamp");
const skinToggleBtn = document.querySelector("#skin-toggle");
const skinLabelEl = document.querySelector("#skin-label");
const undoKey = document.querySelector("#undo-key");
const dumpBtn = document.querySelector("#dump");
const dumpTextEl = document.querySelector("#dump-text");
const modeStripBtn = document.querySelector("#mode-strip");
const modeCrossBtn = document.querySelector("#mode-cross");
const modeBurnBtn = document.querySelector("#mode-burn");
const demoBatchBtn = document.querySelector("#demo-batch");
const demoMatrixBtn = document.querySelector("#demo-matrix");
const canvas = document.querySelector("#shred-canvas");

const sound = createSound();
const preview = !isDesktop();
// 系统「减弱动态效果」：碎纸照常（纸进刀口、纸屑落进仓、声音照常），只去掉大动作：
// 进纸左右抖、机身震动（CSS）、纸堆晃、倒纸屑满屏飞（改成在仓里倒）、卡纸动画、撤销时纸屑飞回去。
// 以前开了它就什么都没有（纸一闪、没纸屑、没声音），用户以为碎纸机坏了。中途改了系统设置也跟着变
const reduceMq = window.matchMedia("(prefers-reduced-motion: reduce)");
let reduce = reduceMq.matches;
reduceMq.addEventListener?.("change", (e) => {
  reduce = e.matches;
  diag("reduce-motion", { reduce });
});

// 点屏幕做什么：跟着屏幕上正在显示的那条提示走（见 setOled）。
// 要在第一次 setOled() 之前声明（下面 STANDBY 那行就会调用）
let tapAction = null; // { run, until, id }
let tapTimer = 0;
let desktop = null;
let passThrough = true;
let shredding = false;
let rewinding = false;
let currentShredUndoable = false;
let pendingUndos = 0;
let draggingPos = false;
let resizing = false;
let holdUntil = 0;
let summary = "拖入文件 · 放入废纸篓";
let shreddedTotal = Number.parseInt(localStorage.getItem("shredder-count") || "0", 10) || 0;
// 计数器滚轮状态（要在第一次 syncCounter() 之前声明）
const WHEEL_DIGITS = "01234567890123456789";
const wheelPos = (i) => `translateY(${-i * 5}%)`; // 每格是整条的 1/20
let counterShown = null; // { text, value }
let resettingCounter = false;
let binFiles = 0;
let binBytes = 0;
const savedMode = localStorage.getItem("shredder-mode");
let cutMode = savedMode === "cross" || savedMode === "burn" ? savedMode : "strip";

function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return "0 KB";
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function haptic(pattern = 1) {
  desktop?.haptic?.(pattern);
}

// 满仓卡纸：仓满后新文件不会被移入废纸篓，卡在进纸口，倒掉纸屑后自动续碎
const JAM_RATIO = 0.995;
const JAM_EJECT_MS = 20000;
let jam = null; // { paths: 未处理的真实路径, items: 预览项, simulated, timer }

const engine = createShredderEngine(canvas, {
  onCountChange(count, fillRatio = 0) {
    const hasScraps = count > 0;
    const pct = Math.min(100, Math.round(fillRatio * 100));
    const isFull = pct >= 82;
    const isMax = hasScraps && fillRatio >= JAM_RATIO;
    machine.classList.toggle("has-scraps", hasScraps);
    machine.classList.toggle("bin-full", hasScraps && isFull);
    machine.classList.toggle("bin-max", isMax);
    // 侧耳小废纸篓里的“水位”（有纸屑就至少露一点）
    machine.style.setProperty("--bin-fill", hasScraps ? Math.max(0.14, Math.min(1, fillRatio)).toFixed(3) : "0");
    dumpBtn.hidden = !hasScraps;
    dumpBtn.disabled = !hasScraps;
    dumpBtn.tabIndex = hasScraps ? 0 : -1;
    dumpBtn.setAttribute("aria-hidden", hasScraps ? "false" : "true");
    if (hasScraps) {
      dumpTextEl.textContent = isMax ? "卡纸 · 清空" : isFull ? `将满 · ${pct}%` : pct >= 8 ? `倒掉纸屑 · ${pct}%` : "倒掉纸屑";
    } else {
      dumpTextEl.textContent = "倒掉纸屑";
    }
    dumpBtn.classList.toggle("is-long", dumpTextEl.textContent.length > 5);
  },
});
dumpBtn.disabled = true;
dumpBtn.tabIndex = -1;
dumpBtn.setAttribute("aria-hidden", "true");
// ================================
// 主题包：皮肤 / 音效 / 动效 / 纸张（src/packs，见 docs/THEMES.md）
// ================================

const DEFAULT_BIN = { w: 244, h: 224, floor: 170, maxPile: 128, volume: 0.45 };
let activeSkin = null;
let motion = current().motionParams; // 当前动效参数（完整，已合并默认值）
const SKIN_VARS = new Set();
let mixPanel = null;
let mixOpen = false;

const kebab = (str) => String(str).replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
const cssPx = (n) => `${Math.round(n * 100) / 100}px`;

function applyBinGeometry(skin) {
  const g = { ...DEFAULT_BIN, ...(skin?.bin?.physics || {}) };
  engine.resize(g.w, g.h, { floor: g.floor, maxPile: g.maxPile, volume: g.volume });
}

// 图片皮肤：skin.json 里的素材像素坐标 → CSS 变量（image-skin.css 用）
function imageSkinVars(skin) {
  const v = {};
  const s = Number(skin.scale) || 0.4;
  const url = (key) => {
    const name = skin.assets?.[key];
    const u = name ? skin.url(name) : "";
    return u ? `url("${u}")` : null;
  };
  const [cwA, chA] = skin.chassis?.size || [852, 630];
  const split = skin.chassis?.split ?? 56;
  const cw = cwA * s;
  const ch = chA * s;
  Object.assign(v, {
    "--s-chassis": url("chassis"),
    "--s-knob": url("knob"),
    "--s-key": url("key"),
    "--s-key-lit": url("keyLit"),
    "--s-pill": url("pill"),
    "--s-bin-back": url("binBack"),
    "--s-bin-front": url("binFront"),
    "--s-dump-key": url("dumpKey"),
    "--cw": cssPx(cw),
    "--ch": cssPx(ch),
    "--split": cssPx(split * s),
    "--feed-w": cssPx((skin.chassis?.feedWidth ?? cwA - 112) * s),
  });
  const L = skin.layout || {};
  // 机身下半部（刀口以下）的零件：坐标相对机身图左上角，CSS 里相对刀口那一行
  const head = (r, name) => {
    if (!r) return;
    v[`--${name}-x`] = cssPx(r.x * s);
    v[`--${name}-y`] = cssPx((r.y - split) * s);
    v[`--${name}-w`] = cssPx(r.w * s);
    v[`--${name}-h`] = cssPx(r.h * s);
  };
  head(L.lamp, "lamp");
  head(L.plate, "plate");
  head(L.screen, "screen");
  head(L.pick, "pick");
  if (L.keys) {
    v["--key-y"] = cssPx((L.keys.y - split) * s);
    v["--key-w"] = cssPx(L.keys.w * s);
    v["--key-h"] = cssPx(L.keys.h * s);
    (L.keys.x || []).slice(0, 3).forEach((x, i) => {
      v[`--key${i + 1}-x`] = cssPx(x * s);
    });
  }
  if (L.teeth) {
    v["--teeth-x"] = cssPx(L.teeth.x * s);
    v["--teeth-w"] = cssPx(L.teeth.w * s);
    v["--teeth-back-y"] = cssPx(L.teeth.backY * s);
    v["--teeth-back-h"] = cssPx(L.teeth.backH * s);
    v["--teeth-front-h"] = cssPx(L.teeth.frontH * s);
  }
  const B = skin.bin || {};
  if (B.size) {
    const bs = Number(B.scale) || s;
    const bw = B.size[0] * bs;
    const bh = B.size[1] * bs;
    v["--bw"] = cssPx(bw);
    v["--bh"] = cssPx(bh);
    if (B.anchor) {
      v["--bin-dx"] = cssPx(B.anchor.x * s - (cw - bw) / 2);
      v["--bin-dy"] = cssPx(B.anchor.y * s - ch);
    }
    if (B.canvas) {
      v["--canvas-x"] = cssPx(B.canvas.x * bs);
      v["--canvas-y"] = cssPx(B.canvas.y * bs);
    }
    if (B.dump) {
      v["--dump-x"] = cssPx(B.dump.x * bs);
      v["--dump-y"] = cssPx(B.dump.y * bs);
      v["--dump-w"] = cssPx(B.dump.w * bs);
      v["--dump-h"] = cssPx(B.dump.h * bs);
    }
  }
  if (Number.isFinite(skin.machine?.earTop)) v["--ear-top"] = cssPx(skin.machine.earTop);
  for (const [k, n] of Object.entries(skin.fonts || {})) {
    if (Number.isFinite(+n)) v[`--fs-${kebab(k)}`] = cssPx(+n);
  }
  return v;
}

function applySkinPack(skin) {
  activeSkin = skin;
  for (const k of SKIN_VARS) machine.style.removeProperty(k);
  SKIN_VARS.clear();
  if (!skin) return;
  const set = (k, val) => {
    if (val == null || val === "") return;
    machine.style.setProperty(k, String(val));
    SKIN_VARS.add(k);
  };
  const kind = skin.kind === "image" ? "image" : "css";
  machine.dataset.skinKind = kind;
  machine.dataset.skin = kind === "image" ? skin.id : skin.cssSkin || skin.id;
  machine.dataset.tone = skin.tone === "light" ? "light" : "dark";
  if (Number.isFinite(skin.machine?.lift)) set("--lift", cssPx(skin.machine.lift));
  if (kind === "image") {
    for (const [k, val] of Object.entries(imageSkinVars(skin))) set(k, val);
  }
  for (const [k, val] of Object.entries(skin.colors || {})) set(`--c-${kebab(k)}`, val);
  if (skinLabelEl) skinLabelEl.textContent = skin.label || skin.name || "";
  applyBinGeometry(skin);
  try {
    applyDockRatio(dockRatio);
  } catch {
    /* 启动早期 dockRatio 尚未初始化，稍后会自行应用 */
  }
}

function applyMotion(m) {
  motion = m;
  engine.setMotion(m.shred);
  const ms = (n) => `${Math.max(0, Math.round(n))}ms`;
  machine.style.setProperty("--m-slide", ms(m.machine.slide));
  machine.style.setProperty("--m-rumble", String(m.machine.rumble));
  machine.style.setProperty("--m-drawer-in", ms(m.machine.drawerIn));
  machine.style.setProperty("--m-drawer-out", ms(m.machine.drawerOut));
  machine.style.setProperty("--m-drawer-delay", ms(m.machine.drawerDelay));
  machine.style.setProperty("--m-jam-kick", ms(m.jam.kick));
}

function applyMix(cur, { silent = false, reason = "" } = {}) {
  if (cur.skin !== activeSkin) applySkinPack(cur.skin);
  sound.setPack(cur.sound, cur.sound ? cur.sound.url : null);
  applyMotion(cur.motionParams);
  preloadSheets();
  syncMixPanel(cur);
  if (silent) return;
  haptic(1);
  engine.impulse(0, 14, 0.025);
  if (shredding || jam) return;
  if (reason === "theme") setOled("THEME", `主题 · ${cur.theme.name}`);
  else if (reason === "reset") setOled("THEME", `已恢复主题搭配 · ${cur.theme.name}`);
  else if (LAYERS.includes(reason)) setOled("MIX", `${LAYER_NAMES[reason]} · ${cur[reason]?.name || "—"}${cur.custom ? " · 自定义" : ""}`);
}

if (preview) document.documentElement.classList.add("preview");
syncLamp();
applyMix(current(), { silent: true });
subscribe((cur, reason) => applyMix(cur, { reason }));
syncMode(cutMode, { silent: true });
syncCounter();
setOled("STANDBY", summary);

// ---------- 机身铭牌：单击换主题，长按打开搭配面板 ----------
// 托盘菜单「切换主题」也走这里（menu-theme）
function cycleTheme() {
  cycle("theme", 1);
}

function buildMixPanel() {
  const el = document.createElement("div");
  el.id = "mix-panel";
  el.hidden = true;
  const rows = ["theme", ...LAYERS]
    .filter((l) => l === "theme" || available(l).length > 1)
    .map(
      (l) =>
        `<div class="mix-row" data-layer="${l}"><span class="mix-k">${LAYER_NAMES[l]}</span>` +
        `<button class="mix-step" data-dir="-1" type="button" aria-label="上一个">‹</button>` +
        `<span class="mix-v"></span>` +
        `<button class="mix-step" data-dir="1" type="button" aria-label="下一个">›</button></div>`,
    )
    .join("");
  el.innerHTML =
    `<div class="mix-head"><span>搭配 · MIX</span><b class="mix-custom" hidden>自定义</b></div>${rows}` +
    `<div class="mix-foot"><button class="mix-reset" type="button" hidden>恢复主题搭配</button>` +
    `<button class="mix-close" type="button">完成</button></div>`;
  el.addEventListener("click", (event) => {
    const b = event.target.closest("button");
    if (!b) return;
    if (b.classList.contains("mix-step")) cycle(b.closest(".mix-row").dataset.layer, Number(b.dataset.dir) || 1);
    else if (b.classList.contains("mix-reset")) resetToTheme();
    else if (b.classList.contains("mix-close")) closeMix();
  });
  // 点面板空白处不要拖动机身
  el.addEventListener("pointerdown", (event) => {
    if (!event.target.closest("button")) event.stopPropagation();
  });
  shredderHead.appendChild(el);
  return el;
}

function syncMixPanel(cur = current()) {
  if (!mixPanel) return;
  for (const row of mixPanel.querySelectorAll(".mix-row")) {
    const l = row.dataset.layer;
    const pack = l === "theme" ? cur.theme : cur[l];
    row.querySelector(".mix-v").textContent = pack?.name || pack?.id || "—";
    row.title = pack?.description || "";
    row.classList.toggle("is-custom", l !== "theme" && !!pack && !!cur.theme[l] && pack.id !== cur.theme[l]);
    const n = (l === "theme" ? available("theme") : available(l)).length;
    for (const b of row.querySelectorAll(".mix-step")) b.disabled = n <= 1;
  }
  mixPanel.querySelector(".mix-custom").hidden = !cur.custom;
  mixPanel.querySelector(".mix-reset").hidden = !cur.custom;
}

function openMix() {
  if (!mixPanel) mixPanel = buildMixPanel();
  syncMixPanel();
  mixPanel.hidden = false;
  mixOpen = true;
  holdUntil = Date.now() + 1500;
  machine.classList.add("open");
  if (!shredding && !jam) setOled("MIX", "自由搭配 · 皮肤 / 音效 / 动效");
}

function closeMix() {
  if (!mixPanel || mixPanel.hidden) {
    mixOpen = false;
    return;
  }
  mixPanel.hidden = true;
  mixOpen = false;
}

let plateTimer = 0;
let plateLong = false;
if (skinToggleBtn) {
  skinToggleBtn.title = "单击换主题 · 长按自由搭配";
  skinToggleBtn.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    plateLong = false;
    clearTimeout(plateTimer);
    plateTimer = setTimeout(() => {
      plateLong = true;
      haptic(2);
      if (mixOpen) closeMix();
      else openMix();
    }, 450);
  });
  for (const type of ["pointerup", "pointerleave", "pointercancel"]) {
    skinToggleBtn.addEventListener(type, () => clearTimeout(plateTimer));
  }
  skinToggleBtn.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    haptic(2);
    if (mixOpen) closeMix();
    else openMix();
  });
  skinToggleBtn.addEventListener("click", (event) => {
    if (plateLong) {
      plateLong = false;
      return;
    }
    if (event.shiftKey) {
      haptic(2);
      if (mixOpen) closeMix();
      else openMix();
      return;
    }
    if (mixOpen) {
      closeMix();
      return;
    }
    cycleTheme();
  });
}
window.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && mixOpen) closeMix();
  // ⌘Z / Ctrl+Z：撤销上一次碎纸（窗口有焦点时）
  if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "z") {
    event.preventDefault();
    requestUndo("key");
  }
});
document.addEventListener("pointerdown", (event) => {
  if (!mixOpen || !mixPanel) return;
  if (mixPanel.contains(event.target) || skinToggleBtn?.contains(event.target)) return;
  closeMix();
});


function syncLamp() {
  const on = !sound.muted;
  lamp.setAttribute("aria-pressed", on ? "true" : "false");
  lamp.setAttribute("aria-label", on ? "声音已开启" : "声音已静音");
  machine.classList.toggle("muted", !on);
}

function syncMode(nextMode, { silent = false } = {}) {
  cutMode = nextMode === "cross" || nextMode === "burn" ? nextMode : "strip";
  localStorage.setItem("shredder-mode", cutMode);
  machine.dataset.mode = cutMode;
  modeStripBtn.classList.toggle("is-active", cutMode === "strip");
  modeCrossBtn.classList.toggle("is-active", cutMode === "cross");
  modeBurnBtn.classList.toggle("is-active", cutMode === "burn");
  if (!silent) {
    sound.click();
    haptic(1);
    if (!shredding) {
      const labelMap = {
        strip: ["STRIP-CUT", "已切换 · 经典条状切碎"],
        cross: ["CROSS-CUT", "已切换 · 粒状粉碎模式"],
        burn: ["INCINERATE", "已切换 · 碳化焚毁模式"],
      };
      setOled(labelMap[cutMode][0], labelMap[cutMode][1]);
    }
  }
}

// 计数器固定占 3–4 个字符宽：000–999 原样，之后 1.2K / 12K / 1.2M，不会把左边的状态字挤掉
function counterText(n) {
  if (n < 1000) return String(n).padStart(3, "0");
  const fmt = (v, unit) => (v < 10 ? v.toFixed(1).replace(/\.0$/, "") : String(Math.floor(v))) + unit;
  if (n < 1e6) return fmt(Math.floor(n / 100) / 10, "K");
  if (n < 1e9) return fmt(Math.floor(n / 1e5) / 10, "M");
  return "999M";
}

// ---------- 机械滚轮计数器 ----------
// 每一位是一个数字滚轮（0–9 排两遍，方便 9→0 往前滚），K / M / 小数点是固定字。
// 数字变大往前滚、变小往回滚；进位时高位晚一点才转（像真的里程表）。

function buildCounter(text, startAtZero = false) {
  const cells = [];
  for (const ch of text) {
    const cell = document.createElement("span");
    if (/\d/.test(ch)) {
      cell.className = "cw";
      const strip = document.createElement("span");
      strip.className = "cw-strip";
      for (const d of WHEEL_DIGITS) {
        const g = document.createElement("span");
        g.textContent = d;
        strip.appendChild(g);
      }
      cell.appendChild(strip);
      cell._digit = startAtZero ? 0 : Number(ch);
      strip.style.transform = wheelPos(cell._digit);
    } else {
      cell.className = "cw-fixed";
      cell.textContent = ch;
    }
    cells.push(cell);
  }
  oledCounterEl.replaceChildren(...cells);
  return cells;
}

// 滚一个轮子到 b。dir>0 往前（数字变大方向），dir<0 往回。返回动画结束的时间（ms）
function rollWheel(cell, b, dir, delay = 0, { steps: forceSteps, duration } = {}) {
  const strip = cell.firstChild;
  const a = cell._digit ?? 0;
  cell._digit = b;
  const steps = forceSteps ?? (dir > 0 ? (b - a + 10) % 10 : (a - b + 10) % 10);
  strip.style.transform = wheelPos(b);
  if (!steps || reduce || !strip.animate) return 0;
  // 0–9 排了两遍：往前从 a 滚到 a+steps；往回从 a+10 滚到 a+10-steps。终点和 b 是同一个字，动画结束无缝切回
  const from = dir > 0 ? a : a + 10;
  const to = dir > 0 ? from + steps : from - steps;
  const ms = duration ?? Math.min(900, 230 + steps * 55);
  strip.animate([{ transform: wheelPos(from) }, { transform: wheelPos(to) }], {
    duration: ms,
    delay,
    easing: "cubic-bezier(0.3, 1.32, 0.55, 1)", // 到位时略冲过头再弹回，像棘轮卡进去
    fill: "backwards",
  });
  setTimeout(() => cell.classList.add("spinning"), delay);
  setTimeout(() => cell.classList.remove("spinning"), delay + ms * 0.75);
  // 每转过一格“嗒”一声（转得快时声音自己会合并）
  const n = Math.min(steps, 6);
  for (let k = 1; k <= n; k += 1) setTimeout(() => sound.tick?.(), delay + (ms * 0.8 * k) / n);
  return delay + ms;
}

function showCounter(value, { animate = true } = {}) {
  const text = counterText(value);
  const prev = counterShown;
  counterShown = { text, value };
  oledCounterEl.setAttribute("aria-label", `累计 ${value}`);
  if (!prev || !animate) {
    buildCounter(text);
    return 0;
  }
  if (prev.text === text) return 0;
  const sameShape =
    prev.text.length === text.length && [...text].every((c, i) => /\d/.test(c) === /\d/.test(prev.text[i]));
  if (!sameShape) {
    // 999 → 1K 这类位数变了：换一排新轮子，从 0 滚到位
    const cells = buildCounter(text, true);
    let end = 0;
    cells.forEach((cell, i) => {
      if (cell.classList.contains("cw")) end = Math.max(end, rollWheel(cell, Number(text[i]), 1, i * 70));
    });
    return end;
  }
  const dir = value >= prev.value ? 1 : -1;
  const cells = [...oledCounterEl.children];
  let end = 0;
  let order = 0;
  for (let i = cells.length - 1; i >= 0; i -= 1) {
    const cell = cells[i];
    if (!cell.classList.contains("cw")) continue;
    const b = Number(text[i]);
    if (cell._digit !== b) end = Math.max(end, rollWheel(cell, b, dir, order * 90));
    order += 1; // 越高位越晚，进位一级一级传上去
  }
  return end;
}

function syncCounter({ animate = true } = {}) {
  if (!Number.isSafeInteger(shreddedTotal) || shreddedTotal < 0) shreddedTotal = 0;
  showCounter(shreddedTotal, { animate: animate && !resettingCounter });
  oledCounterEl.title = `累计碎了 ${shreddedTotal.toLocaleString()} 个 · 长按屏幕 1 秒清零`;
}

// 清零：所有轮子一起往回猛转一圈多，停在 000
async function resetCounter() {
  if (resettingCounter) return;
  const from = shreddedTotal;
  shreddedTotal = 0;
  localStorage.setItem("shredder-count", "0");
  haptic(2);
  machine.classList.add("open");
  holdUntil = Date.now() + 2200;
  if (!shredding && !jam) setOled("RESET", from ? `计数器已清零（之前 ${from.toLocaleString()}）` : "计数器已清零");
  if (!from || reduce) {
    counterShown = null;
    return syncCounter();
  }
  resettingCounter = true;
  oledCounterEl.classList.add("counter-rolling");
  let end = 0;
  const cells = [...oledCounterEl.children];
  cells.forEach((cell, i) => {
    if (cell.classList.contains("cw")) {
      const a = cell._digit ?? 0;
      end = Math.max(end, rollWheel(cell, 0, -1, i * 45, { steps: a + 10, duration: 760 }));
    } else {
      cell.classList.add("cw-fade"); // K / M / 小数点淡出
    }
  });
  await wait(end + 80);
  oledCounterEl.classList.remove("counter-rolling");
  resettingCounter = false;
  counterShown = null;
  syncCounter();
}

// 长按屏幕 1 秒清零计数器：由机身拖动把手处理（屏幕在把手里面，按下时把手会抓住指针，
// 屏幕和数字自己收不到完整的按下/松开），见 setupVerticalDrag 里的 holdTimer。
// ---------- 机身屏幕 ----------
// setOled(state, text, { tap, ms, id })：显示一条提示，同时登记“点屏幕做什么”，有效 ms（默认 8 秒）。
// 换成别的提示（不管带不带动作）就换掉 —— 点了做什么永远跟着屏幕上显示的那条走。
// 带动作的提示文字里要写“点屏幕…”，标题会变蓝、鼠标变手形（.tap-ready）。
// 没登记动作时点屏幕：碎完 8 秒内撤销 > 有新版本就更新 > 什么都不做（见 screenTap）
function setTapAction(opt) {
  clearTimeout(tapTimer);
  if (!opt?.tap) {
    tapAction = null;
    machine.classList.remove("tap-ready");
    return;
  }
  const ms = opt.ms ?? 8000;
  tapAction = { run: opt.tap, until: Date.now() + ms, id: opt.id || "" };
  machine.classList.add("tap-ready");
  tapTimer = setTimeout(() => setTapAction(null), ms);
}

// 某件事已经办好了（比如权限刚开了）：屏幕上还挂着它的提示，就把“点了做什么”撤掉
function clearTapAction(id) {
  if (tapAction && (!id || tapAction.id === id)) setTapAction(null);
}

function setOled(state, text, opt = null) {
  oledStateEl.textContent = state;
  statusEl.textContent = text;
  setTapAction(opt);
}

function isHeavyItem(item) {
  return !!item.isDir || (item.bytes || 0) >= 2_400_000;
}

function shredMs(item) {
  const paper = paperFor(item);
  const mb = Math.max(0, (item.bytes || 0) / (1024 * 1024));
  const heavyExtra = isHeavyItem(item) ? 260 : 0;
  const ms = (760 + Math.sqrt(mb) * 340) * (paper.speed || 1) + heavyExtra;
  return Math.round(Math.min(2800, Math.max(520, ms)));
}

function labelOf(item) {
  return item.isDir ? `${item.name}/` : item.name;
}

function pointInRect(x, y, rect, pad = 0) {
  if (!rect || rect.width <= 0 || rect.height <= 0) return false;
  return x >= rect.left - pad && x <= rect.right + pad && y >= rect.top - pad && y <= rect.bottom + pad;
}

function hitVisibleBody(x, y) {
  const isOpen = machine.classList.contains("open");
  if (!isOpen) {
    return pointInRect(x, y, dockEar.getBoundingClientRect(), 12);
  }
  const pad = Math.ceil(10 * Math.max(1, typeof uiScale === "number" ? uiScale : 1));
  if (pointInRect(x, y, throatBack.getBoundingClientRect(), pad)) return true;
  if (pointInRect(x, y, shredderHead.getBoundingClientRect(), pad)) return true;
  // 图片皮肤的纸屑仓是抽屉：在碎纸、有纸屑、卡纸或倒纸屑/撤销保持推出时可见
  const binVisible =
    (machine.dataset.skinKind !== "image" && machine.classList.contains("bin-open")) ||
    machine.classList.contains("shredding") ||
    machine.classList.contains("has-scraps") ||
    machine.classList.contains("pour-hold") ||
    machine.classList.contains("jammed");
  if (binVisible && pointInRect(x, y, wasteBin.getBoundingClientRect(), 8)) return true;
  return false;
}

// 什么时候机身要留在屏幕上。仓里有纸屑不算：碎完照样缩回去，不挡屏幕，
// 侧耳上的小灯会变成琥珀色（快满变橙）提醒还有纸屑；鼠标碰一下侧耳就出来。
// 卡纸时留着（要提醒用户倒纸屑）。
function wantsOpen() {
  return draggingPos || resizing || shredding || rewinding || !!jam || machine.classList.contains("pour-hold") || Date.now() < holdUntil;
}

// 收着的时候要用到仓的位置（托盘里点倒纸屑 / 撤销）：先滑出来，等滑到位
async function ensureOut(holdMs = 2400) {
  holdUntil = Math.max(holdUntil, Date.now() + holdMs);
  if (machine.classList.contains("open")) return;
  machine.classList.add("open");
  await wait(reduce ? 0 : 430);
}

let earHoverAt = 0;
const EAR_HOVER_MS = 120;

async function syncChrome(x, y) {
  const isOpen = machine.classList.contains("open");
  const rawOver = draggingPos || resizing || hitVisibleBody(x, y);
  let overBody = rawOver;
  // 收起态鼠标擦过屏幕右边缘（如拉浏览器滚动条）防误触：需在侧耳停留满 120ms 才唤醒滑出且不提前拦截点击
  if (!isOpen && rawOver && !draggingPos && !resizing) {
    const now = performance.now();
    if (!earHoverAt) earHoverAt = now;
    overBody = now - earHoverAt >= EAR_HOVER_MS;
  } else {
    earHoverAt = 0;
  }
  if (overBody) holdUntil = Date.now() + 700;
  const open = overBody || wantsOpen();
  machine.classList.toggle("open", open);
  if (!open && mixOpen) closeMix(); // 机身收回去了，面板也收起

  const pass = !overBody && !draggingPos && !resizing;
  if (desktop && pass !== passThrough) {
    passThrough = pass;
    await desktop.setPassThrough(pass);
  }
}

function makeSheet(item) {
  const paper = paperFor(item);
  const el = document.createElement("div");
  el.className = "sheet";
  el.dataset.kind = paper.kind;

  // 拟物纸材：整张纸画在 canvas 上，同一块 canvas 也是碎纸条的切片纹理
  const frameKey = frameKeyFor(paper);
  if (frameKey) {
    const { canvas, w, h, ready } = createSheetCanvas(item, frameKey);
    el.classList.add("is-framed");
    el.dataset.frame = frameKey;
    el.style.setProperty("--sw", `${w}px`);
    el.style.setProperty("--sh", `${h}px`);
    el.style.setProperty("--frame-url", `url("${frameUrl(frameKey)}")`);
    el.appendChild(canvas);
    el._texture = canvas;
    el._sheetW = w;
    el._sheetH = h;
    el._ready = ready;
    return el;
  }
  el.style.setProperty("--tone", paper.tone);
  el.style.setProperty("--ink", paper.ink);
  el.style.setProperty("--accent", paper.accent);

  if (item.thumbnail) {
    el.classList.add("has-thumb");
    const img = document.createElement("img");
    img.className = "sheet-thumb";
    img.src = item.thumbnail;
    img.alt = labelOf(item);
    img.draggable = false;
    el.appendChild(img);
  }

  const head = document.createElement("div");
  head.className = "sheet-head";

  const name = document.createElement("strong");
  name.textContent = labelOf(item);

  const ext = document.createElement("span");
  ext.className = "sheet-ext";
  ext.textContent = item.isDir ? "DIR" : (item.ext || "FILE").slice(0, 4);

  head.appendChild(name);
  head.appendChild(ext);
  el.appendChild(head);

  if (!item.thumbnail && item.snippet) {
    const pre = document.createElement("pre");
    pre.className = "sheet-snippet";
    pre.textContent = item.snippet;
    el.appendChild(pre);
  }

  return el;
}

function placeSheet(el, index) {
  const side = index === 0 ? 0 : index % 2 === 0 ? -1 : 1;
  el.style.setProperty("--x", `${side * index * 5}px`);
  el.style.setProperty("--y", `${-index * 16}px`);
  el.style.setProperty("--r", `${side * index * 1.1}deg`);
  el.style.setProperty("--s", `${Math.max(0.88, 1 - index * 0.035)}`);
  el.style.zIndex = String(10 - index);
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// 统一强制复位碎纸机运转状态（避免任何未捕获异常导致滚轴无限空转）
function resetShreddingState() {
  shredding = false;
  sound.preheat(false);
  machine.classList.remove("shredding", "heavy-load", "is-matrix", "drag-over");
  pile.replaceChildren();
  pile.hidden = true;
}

// 帧级同步进纸 + 大文件吃力顿挫 + 真实切片/焚毁/彩蛋幽绿代码雨 + 各类文件专属视听
async function feedFront(front, item, { speedScale = 1 } = {}) {
  const paper = paperFor(item);
  const heavy = isHeavyItem(item);
  const isMatrix = paper.kind === "matrix";
  // 拟物纸材已经把缩略图画进纸里了（front._texture），引擎不用它；只有老式 CSS 纸才要再解码一遍
  const thumbImg = item.thumbnail && !front._texture ? await loadImageAsync(item.thumbnail) : null;
  if (front._ready) await front._ready;

  const baseMs = shredMs(item);
  // 仓越满越吃力：70% 以上开始变慢、抖得更厉害，电机声更闷更重
  const load = Math.max(0, Math.min(1, (engine.fillRatio - 0.7) / 0.3));
  const ms = Math.max(220, Math.round((baseMs * speedScale * (1 + load * 0.55)) / Math.max(0.1, motion.feed.speed)));
  const travelY = (front._sheetH || 126) + 6; // 整张纸都要吃进去

  machine.classList.add("shredding", "bin-open");
  if (cutMode === "burn") front.classList.add("is-burning");
  if (isMatrix) machine.classList.add("is-matrix");

  // 根据各类文件类型定制鲜明的 OLED 仪表盘状态与标签
  if (isMatrix) {
    setOled("MATRIX PROTOCOL", `> PURGE [${labelOf(item)}] 0x7F`);
    haptic(2);
  } else if (cutMode === "burn") {
    setOled("INCINERATE", labelOf(item));
    haptic(1);
  } else {
    const kindInfo = {
      photo: ["[EXPOSURE]", "图像切片"],
      design: ["[CMYK VECTOR]", "矢量拆解"],
      grid: ["[SPREADSHEET]", "表格抹除"],
      wave: ["[AUDIO TRACK]", "音轨切断"],
      film: ["[VIDEO REEL]", "胶卷粉碎"],
      kraft: ["[ARCHIVE]", "重度碾压"],
      folder: ["[DIRECTORY]", "目录封存"],
      pdf: ["[CONFIDENTIAL]", "公文销毁"],
      word: ["[DOCUMENT]", "文档销毁"],
      notes: ["[MEMO NOTE]", "便签碎纸"],
      contract: ["[CONTRACT]", "合同作废"],
      invoice: ["[RECEIPT]", "票据粉碎"],
      secret: ["[TOP SECRET]", "机密销毁"],
      warning: ["[BIOHAZARD]", "危险品处置"],
      spiral: ["[NOTEBOOK]", "笔记本粉碎"],
      generic: ["[FILE]", "文件销毁"],
      markdown: ["[MARKDOWN]", "文稿粉碎"],
      disk: ["[FLOPPY]", "磁盘消磁"],
    }[paper.kind] || ["[FILE]", "粉碎处理"];
    setOled(kindInfo[0], `${kindInfo[1]} · ${labelOf(item)}`);
    haptic(1);
  }

  front.classList.add("is-feeding");
  if (load > 0.6) machine.classList.add("heavy-load");
  sound.play(ms, paper, cutMode, { heavy: heavy || load > 0.6, fillRatio: engine.fillRatio });
  front.style.setProperty("--fy", "0px");
  const scrapsBefore = engine.count;
  engine.takePerf?.(); // 清零：下面 feed 记录里的引擎耗时只算这一张纸
  const session = engine.beginFeed(paper, cutMode, thumbImg, {
    texture: front._texture,
    paperWidth: front._sheetW,
    paperHeight: front._sheetH,
    owner: item._owner, // 纸屑记下是谁的，撤销时只把它的拿回来
  });

  // 诊断：这一张纸到底有没有演出来
  // via=raf 正常结束；via=timer 是保险定时器收的尾（期间网页没刷新画面，纸屑就没生成）。reduce=true 是开了系统「减弱动态效果」
  const diagStart = { ...envSnapshot(), skin: machine.dataset.skin, kind: paper.kind, mode: cutMode, ms };
  const diagEnd = (via, frames, startedAt) => {
    const tex = front._texture;
    diag("feed", {
      ...diagStart,
      via,
      frames,
      took: Math.round(performance.now() - startedAt),
      visEnd: document.visibilityState,
      scraps: engine.count - scrapsBefore,
      tex: tex ? `${tex.width}x${tex.height}` : "none",
      canvas: `${canvas.width}x${canvas.height}`,
      audio: sound.state?.() ?? "",
      pile: pile.children.length, // 进纸口上方排队的纸张数（每张都是一块大画布）
      eng: engine.takePerf?.() ?? null, // 引擎每帧耗时；gapMax 远大于 tickMax = 时间花在引擎外面
    });
  };

  return new Promise((resolve) => {
    const start = performance.now();
    let heavyTriggered = false;
    let heavyBroken = false;
    let resolved = false;
    let frames = 0;

    const done = (via = "timer") => {
      if (resolved) return;
      resolved = true;
      machine.classList.remove("heavy-load");
      try {
        session.finish();
      } catch {
        /* ignore */
      }
      diagEnd(via, frames, start);
      resolve();
    };

    // 绝对安全防死锁定时器：保证即便 requestAnimationFrame 因后台节流延迟，也必定准时结束
    const safetyTimer = setTimeout(done, ms + 320);

    function step(now) {
      if (resolved) return;
      frames += 1;
      const elapsed = Math.max(0, now - start);
      const raw = Math.min(1, elapsed / ms);

      // 计算真实进纸进度曲线：大文件/文件夹在 34%~54% 出现吃力微顿挫，随后猛地咬破加速吞完！
      let progress = raw;
      if (raw < 0.08) {
        progress = (raw / 0.08) * (raw / 0.08) * 0.08;
      } else if (heavy && cutMode !== "burn") {
        if (raw >= 0.34 && raw < 0.54) {
          if (!heavyTriggered) {
            heavyTriggered = true;
            machine.classList.add("heavy-load");
            setOled("HEAVY LOAD", labelOf(item));
            haptic(0);
          }
          // 吃力减速卡顿段
          progress = 0.34 + (raw - 0.34) * 0.28;
        } else if (raw >= 0.54) {
          if (!heavyBroken) {
            heavyBroken = true;
            machine.classList.remove("heavy-load");
            setOled("SHREDDING", labelOf(item));
            haptic(2); // 咬破瞬间给一次爽快的触感反馈！
          }
          const t = (raw - 0.54) / 0.46;
          // 猛地加速绞碎剩余部分
          progress = 0.396 + Math.pow(t, 0.85) * 0.604;
        }
      }

      // 减弱动态效果：纸照样往下进，只是不左右抖
      const jitterAmp = reduce ? 0 : (heavyTriggered && !heavyBroken ? 2.6 : 1.3) + load * 1.6;
      const jitterX = raw < 1 ? (Math.random() - 0.5) * jitterAmp : 0;
      const y = progress * travelY;
      front.style.setProperty("--fy", `${y.toFixed(1)}px`); // 刀口压暗带跟着进纸深度走
      front.style.transform = `translate3d(${jitterX.toFixed(2)}px, ${y.toFixed(2)}px, 0) scaleX(${(1 - progress * 0.025).toFixed(4)})`;

      session.update(progress);

      if (raw < 1) {
        requestAnimationFrame(step);
      } else {
        clearTimeout(safetyTimer);
        done("raf");
      }
    }

    requestAnimationFrame(step);
  });
}

async function playPile(items, { rapid = false } = {}) {
  const waiting = items.slice();
  pile.replaceChildren();
  waiting.splice(0, Math.min(4, waiting.length)).forEach((item) => {
    const el = makeSheet(item);
    el.style.setProperty("--x", "0px");
    el.style.setProperty("--y", "-110px");
    el.style.setProperty("--r", "0deg");
    el.style.setProperty("--s", "1");
    pile.appendChild(el);
  });

  pile.hidden = false;
  void pile.offsetHeight;
  [...pile.children].forEach((el, index) => placeSheet(el, index));
  sound.slideIn();

  if (!reduce) {
    if (items.length > 1) {
      setOled(rapid ? "RAPID FEED" : "QUEUE", `共 ${items.length} 份 · ${rapid ? "极速点钞连续进纸" : "逐张进纸"}`);
      await wait(rapid ? 120 : 260);
    } else {
      await wait(120);
    }
  }

  const speedScale = rapid ? 0.42 : 1;
  const interWait = rapid ? 45 : 140;

  for (const item of items) {
    const front = pile.firstElementChild;
    if (!front) break;
    await feedFront(front, item, { speedScale });
    front.remove();
    shreddedTotal += 1;
    binFiles += 1;
    binBytes += item.bytes || 0;
    localStorage.setItem("shredder-count", String(shreddedTotal));
    syncCounter();

    if (waiting.length) {
      const el = makeSheet(waiting.shift());
      placeSheet(el, pile.children.length);
      pile.appendChild(el);
    }
    [...pile.children].forEach((el, index) => placeSheet(el, index));
    if (pile.children.length && !reduce) {
      sound.slideIn();
      await wait(interWait);
    }
  }
}

let queue = Promise.resolve();
let ownerSeq = 0;

function enqueue(job) {
  queue = queue.then(job, job);
  return queue;
}

async function runReports(items, { simulated, rapid } = {}) {
  const ok = items.filter((item) => item.trashed);
  const bad = items.filter((item) => !item.trashed);

  diag("batch", {
    ok: ok.length,
    bad: bad.length,
    simulated: !!simulated,
    errors: bad.slice(0, 3).map((it) => `${it.ext || (it.isDir ? "dir" : "?")}: ${it.error || ""}`),
  });

  if (!ok.length) {
    resetShreddingState();
    machine.classList.add("open", "error");
    setOled("REJECTED · 点屏看日志", bad[0]?.error || "无法移入废纸篓", {
      id: "diag",
      tap: () => desktop?.revealDiagLog?.(),
    });
    holdUntil = Date.now() + 2200;
    return;
  }

  // 限制最大连续视觉纸张数为 8 张，其余在后台静默累计，避免用户被长时间挂在动画中
  const visual = ok.slice(0, 8);
  for (const it of visual) it._owner = `own-${++ownerSeq}`;
  const undoable = simulated ? ok : ok.filter((it) => it.undoId);
  const isRapidBatch = rapid ?? ok.length >= 4;
  shredding = true;
  currentShredUndoable = undoable.length > 0;
  sound.preheat(false);
  machine.classList.add("open", "bin-open");
  machine.classList.remove("error", "drag-over");

  try {
    await playPile(visual, { rapid: isRapidBatch });
  } finally {
    resetShreddingState();
    currentShredUndoable = false;
    // 超过 8 个的那些没演出来，但也进了废纸篓：计数器和仓里的统计要算上
    // （以前没算：拖 20 个只记 8 个，撤销时却减 20 个）
    const rest = ok.slice(visual.length);
    if (rest.length) {
      shreddedTotal += rest.length;
      binFiles += rest.length;
      binBytes += rest.reduce((s, it) => s + (it.bytes || 0), 0);
      localStorage.setItem("shredder-count", String(shreddedTotal));
      syncCounter();
    }
    // 记下这一批，可以撤销（真实文件要有撤销编号；预览模式只演动画）。放在 finally 保证紧随排队的 undoLast 能立刻拿到
    if (undoable.length) pushUndo({ items: undoable, simulated: !!simulated });
  }

  if (simulated) {
    summary = "预览完成 · 原文件未变动";
  } else if (bad.length) {
    summary = `已进废纸篓 ${ok.length} 个，${bad.length} 个跳过`;
  } else if (ok.length > visual.length) {
    summary = `已进废纸篓 ${ok.length} 个`;
  } else if (ok.length === 1) {
    summary = "已安全放入废纸篓";
  } else {
    summary = `已安全放入废纸篓 · 共 ${ok.length} 个`;
  }

  setOled(undoable.length ? "DONE · ↩ 点屏撤销" : "DONE", summary);
  if (undoable.length) flashUndoHint();
  if (binIsFull()) setOled("BIN FULL", "纸屑仓已满 · 请倒掉纸屑");
  holdUntil = Date.now() + 1800;
}

async function shredPaths(paths) {
  if (!paths.length) return;
  if (jam || binIsFull()) {
    // 卡纸：不移动任何文件
    diag("jam", { files: paths.length, fill: Math.round(engine.fillRatio * 100) });
    await triggerJam({ paths });
    return;
  }

  // 0ms 即时响应：松手瞬间立刻咬合启动
  holdUntil = Date.now() + 1600;
  machine.classList.add("open", "shredding");
  sound.preheat(true);
  const count = paths.length;
  setOled("INGESTING", count === 1 ? "正在咬入文件..." : `正在咬入 ${count} 份文件...`);

  try {
    if (!desktop) {
      const items = paths.map((path) => {
        const name = path.split(/[/\\]/).pop() || path;
        const ext = name.includes(".") ? name.split(".").pop() : "";
        const item = { path, name, ext, bytes: 950000, isDir: false, trashed: true };
        return { ...item, thumbnail: demoThumbnailFor(item) };
      });
      await runReports(items, { simulated: true });
      return;
    }

    let items = [];
    try {
      items = await desktop.trash(paths);
    } catch (error) {
      diag("trash-error", { files: paths.length, error: String(error) });
      machine.classList.add("open", "error");
      setOled("ERROR · 点屏看日志", "没能放进废纸篓", { id: "diag", tap: () => desktop.revealDiagLog?.() });
      console.error(error);
      return;
    }
    await runReports(items, { simulated: false });
  } finally {
    resetShreddingState();
  }
}

function pretend(list, { rapid } = {}) {
  const items = list.map((it) => {
    const base = {
      name: it.name,
      ext: it.ext || "",
      bytes: it.bytes || 900000,
      isDir: !!it.isDir,
      trashed: true,
      thumbnail: it.thumbnail || null,
      snippet: it.snippet || null,
    };
    if (!base.thumbnail && !base.snippet && /^(png|jpe?g|webp|gif|heic|mov|mp4)$/i.test(base.ext)) {
      base.thumbnail = demoThumbnailFor({ ...base, ext: "png" });
    }
    return base;
  });
  return enqueue(() => {
    if (jam || binIsFull()) return triggerJam({ items, simulated: true });
    return runReports(items, { simulated: true, rapid });
  });
}

// ================================
// 满仓卡纸
// ================================

function binIsFull() {
  return engine.count > 0 && engine.fillRatio >= JAM_RATIO;
}

function itemFromPath(path) {
  const name = path.split(/[/\\]/).pop() || path;
  const ext = name.includes(".") ? name.split(".").pop() : "";
  return { path, name, ext, bytes: 0, isDir: false };
}

let jamKickTimer = 0;
function jamKick() {
  machine.classList.remove("jam-kick");
  void machine.offsetWidth;
  machine.classList.add("jam-kick");
  clearTimeout(jamKickTimer);
  jamKickTimer = setTimeout(() => machine.classList.remove("jam-kick"), motion.jam.kick + 60);
}

// 纸张咬进一小截后被硬生生卡住，猛抖几下停在半截
function animateJam(el) {
  return new Promise((resolve) => {
    const start = performance.now();
    const biteMs = motion.jam.bite;
    const shakeMs = motion.jam.shake;
    const depth = motion.jam.depth;
    function step(now) {
      const t = Math.max(0, now - start);
      let x = 0;
      let y = 0;
      let r = 0;
      if (t < biteMs) {
        const p = t / biteMs;
        y = depth * p * p;
        x = (Math.random() - 0.5) * 1.2;
      } else {
        const s = Math.min(1, (t - biteMs) / shakeMs);
        const amp = 3.2 * (1 - s) + 0.4;
        y = depth + (Math.random() - 0.5) * amp * 0.8;
        x = (Math.random() - 0.5) * amp * 1.6;
        r = (Math.random() - 0.5) * amp * 0.5 - 1.4 * s;
      }
      el.style.transform = `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0) rotate(${r.toFixed(2)}deg)`;
      el.style.setProperty("--fy", `${y.toFixed(1)}px`);
      if (t < biteMs + shakeMs) {
        requestAnimationFrame(step);
      } else {
        el.style.transform = `translate3d(0, ${depth}px, 0) rotate(-1.4deg)`;
        resolve();
      }
    }
    requestAnimationFrame(step);
  });
}

async function triggerJam({ paths = [], items = [], simulated = false }) {
  if (!paths.length && !items.length) return;
  holdUntil = Date.now() + 2400;
  machine.classList.add("open", "jammed");
  machine.classList.remove("drag-over", "shredding");
  sound.preheat(false);

  // 已经卡着了：新来的排队，再憋一下
  if (jam) {
    jam.paths.push(...paths);
    jam.items.push(...items);
    clearTimeout(jam.timer);
    const curJam = jam;
    jam.timer = setTimeout(() => enqueue(() => ejectJam(curJam)), JAM_EJECT_MS);
    sound.jam();
    haptic(2);
    jamKick();
    setOled("PAPER JAM", `卡纸中 · 已排队 ${jam.paths.length + jam.items.length} 份`);
    return;
  }

  jam = { paths: [...paths], items: [...items], simulated, timer: 0 };
  const curJam = jam;
  const first = items[0] || itemFromPath(paths[0]);
  pile.replaceChildren();
  const el = makeSheet(first);
  el.style.setProperty("--x", "0px");
  el.style.setProperty("--y", "-110px");
  el.style.setProperty("--r", "0deg");
  el.style.setProperty("--s", "1");
  pile.appendChild(el);
  pile.hidden = false;
  void pile.offsetHeight;
  placeSheet(el, 0);
  sound.slideIn();
  await wait(reduce ? 0 : 260);
  if (jam !== curJam) return;

  const crease = document.createElement("div");
  crease.className = "jam-crease";
  el.appendChild(crease);
  el.classList.add("is-feeding", "is-jammed");
  sound.jam();
  haptic(2);
  jamKick();
  setOled("PAPER JAM", "纸屑仓已满 · 倒掉纸屑后继续");
  if (reduce) {
    el.style.transform = `translate3d(0, ${motion.jam.depth}px, 0)`;
  } else {
    await animateJam(el);
  }
  if (jam === curJam) jam.timer = setTimeout(() => enqueue(() => ejectJam(curJam)), JAM_EJECT_MS);
}

function clearJam() {
  if (!jam) return null;
  clearTimeout(jam.timer);
  const pending = jam;
  jam = null;
  return pending;
}

// 一直没人倒纸屑：自动退纸，文件原地不动（进串行队列，避免与新拖入/清仓/撤销撞车清空 #pile）
async function ejectJam(expected = jam) {
  if (!jam || jam !== expected) return;
  const pending = clearJam();
  if (!pending) return;
  const el = pile.firstElementChild;
  if (el && !reduce) {
    el.classList.remove("is-feeding");
    el.style.transition = "transform 380ms cubic-bezier(0.3, 0.7, 0.2, 1), opacity 380ms ease";
    el.style.transform = "translate3d(0, -150px, 0) rotate(-3deg)";
    el.style.opacity = "0";
    sound.slideIn();
    await wait(400);
  }
  if (jam || shredding || rewinding) return;
  machine.classList.remove("jammed", "jam-kick");
  pile.replaceChildren();
  pile.hidden = true;
  setOled("EJECTED", pending.simulated ? "已退纸 · 预览未变动" : "已退纸 · 文件原地未动");
  holdUntil = Date.now() + 1800;
}

// ================================
// 悬浮窗垂直位置拖动调整 + 记忆
// ================================

const DEFAULT_DOCK_RATIO = preview ? 0.5 : 0.44;
let dockRatio = Number.parseFloat(localStorage.getItem("shredder-dock-y") || "");
if (!Number.isFinite(dockRatio)) dockRatio = DEFAULT_DOCK_RATIO;

function clampDockPx(px) {
  const vh = window.innerHeight || 800;
  // 留出顶部进纸舞台与底部机头安全边距
  // 上下各留多少由皮肤决定（skin.json 的 machine.dock）：纸张最高 212px，顶部要留够；底下要放得下纸屑仓
  // 当放大（1.4x–1.6x）或小屏（720p 逻辑高）导致上下安全距之和超过屏高时，翻转可拖动区间，保证用户总能把纸屑仓拖上来点「倒掉纸屑」
  const dock = { top: 283, bottom: 190, ...(activeSkin?.machine?.dock || {}) };
  const s = typeof uiScale === "number" ? uiScale : 1;
  const topBound = (preview ? 286 : dock.top) * s;
  const botBound = vh - (preview ? 400 : dock.bottom) * s;
  const lo = Math.min(topBound, Math.max(72 * s, botBound));
  const hi = Math.max(topBound, botBound);
  return Math.max(lo, Math.min(hi, px));
}

function applyDockRatio(ratio, { save = false } = {}) {
  const vh = window.innerHeight || 800;
  const px = clampDockPx(ratio * vh);
  dockRatio = px / vh;
  machine.style.setProperty("--dock-y", `${Math.round(px)}px`);
  if (save) {
    localStorage.setItem("shredder-dock-y", dockRatio.toFixed(4));
  }
}

applyDockRatio(dockRatio);
window.addEventListener("resize", () => applyDockRatio(dockRatio));

// 跨显示器移动导致 devicePixelRatio 变化时，重新同步纸屑仓画布分辨率
let dprMql = null;
function watchDprChange() {
  if (typeof window.matchMedia !== "function") return;
  dprMql = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
  dprMql.addEventListener?.(
    "change",
    () => {
      if (activeSkin) applyBinGeometry(activeSkin);
      watchDprChange();
    },
    { once: true },
  );
}
watchDprChange();

// ================================
// 拖动边缘缩放整个界面
// ================================

const UI_MIN = 0.7;
const UI_MAX = 1.6;
const BASE_PANEL_WIDTH = 390;
var uiScale = clampScale(Number.parseFloat(localStorage.getItem("shredder-ui-scale") || "1"));
let lastPanelWidth = 0;

function clampScale(s) {
  if (!Number.isFinite(s)) return 1;
  return Math.max(UI_MIN, Math.min(UI_MAX, s));
}

function syncPanelWidth() {
  if (!desktop?.setPanelWidth) return;
  const w = Math.ceil(BASE_PANEL_WIDTH * Math.max(1, uiScale));
  if (Math.abs(w - lastPanelWidth) < 2) return;
  lastPanelWidth = w;
  desktop.setPanelWidth(w).catch(() => {});
}

function applyUiScale(next, { save = false } = {}) {
  uiScale = clampScale(Math.round(next * 100) / 100);
  machine.style.setProperty("--ui-scale", String(uiScale));
  syncPanelWidth();
  applyDockRatio(dockRatio);
  if (save) {
    localStorage.setItem("shredder-ui-scale", uiScale.toFixed(2));
    engine.setPixelScale(uiScale);
  }
}

applyUiScale(uiScale);
engine.setPixelScale(uiScale);

function setupResize(el) {
  let sx = 0;
  let s0 = 1;
  let w0 = 1;
  let lastStep = 0;
  let raf = 0;
  let pending = 1;

  el.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    resizing = true;
    sx = event.screenX;
    s0 = uiScale;
    w0 = (headAssembly.offsetWidth || 340) * s0;
    lastStep = Math.round(uiScale * 20);
    pending = uiScale;
    el.setPointerCapture(event.pointerId);
    machine.classList.add("resizing");
    sound.press();
  });

  el.addEventListener("pointermove", (event) => {
    if (!resizing || !el.hasPointerCapture(event.pointerId)) return;
    // 用屏幕坐标：窗口变宽时左边界会移动，clientX 会跟着跳
    const dx = sx - event.screenX; // 往左拖 = 放大
    const ratio = (w0 + dx) / w0;
    let next = clampScale(s0 * ratio);
    if (Math.abs(next - 1) < 0.03) next = 1; // 100% 处有个磁吸档位
    pending = next;
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      applyUiScale(pending);
      // 每 5% 一格，像拧阻尼旋钮一样轻轻“哒”一下
      const step = Math.round(uiScale * 20);
      if (step !== lastStep) {
        lastStep = step;
        sound.release();
        if (uiScale === 1) haptic(1);
      }
      if (!shredding && !jam) setOled("SCALE", `界面大小 · ${Math.round(uiScale * 100)}%`);
    });
  });

  const end = (event) => {
    if (!resizing) return;
    resizing = false;
    if (el.hasPointerCapture(event.pointerId)) el.releasePointerCapture(event.pointerId);
    machine.classList.remove("resizing");
    if (raf) {
      cancelAnimationFrame(raf);
      raf = 0;
    }
    applyUiScale(pending, { save: true });
    sound.release();
    haptic(1);
    holdUntil = Date.now() + 1200;
    if (!shredding && !jam) setOled("SCALE", `已保存 · ${Math.round(uiScale * 100)}%`);
  };
  el.addEventListener("pointerup", end);
  el.addEventListener("pointercancel", end);

  el.addEventListener("dblclick", (event) => {
    event.stopPropagation();
    applyUiScale(1, { save: true });
    sound.click();
    haptic(1);
    if (!shredding && !jam) setOled("SCALE", "已恢复默认大小 · 100%");
  });
}

const headAssembly = document.querySelector(".head-assembly");
const resizeEdge = document.createElement("div");
resizeEdge.className = "resize-edge";
resizeEdge.title = "拖动调整大小 · 双击恢复";
headAssembly.append(resizeEdge);
setupResize(resizeEdge);

function setupVerticalDrag(handleEl) {
  let startClientY = 0;
  let startTopPx = 0;
  let lastDragY = 0;
  let moved = false;

  // 摇一摇撤销：上下来回快速甩 4 下
  let shakeDir = 0;
  let shakeFrom = 0;
  let shakeFlips = [];
  let shook = false;

  let downOnScreen = false;
  let holdTimer = 0;
  let hintTimer = 0;
  let held = false;
  let downX = 0;
  const stopHold = () => {
    clearTimeout(holdTimer);
    clearTimeout(hintTimer);
    oledCounterEl.classList.remove("counter-arming");
  };

  handleEl.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    if (event.target.closest("button")) return;
    downOnScreen = !!event.target.closest(".oled-screen");
    held = false;
    downX = event.clientX;
    stopHold();
    if (downOnScreen) {
      // 按住屏幕不动：0.25 秒后数字开始闪，1 秒清零
      hintTimer = setTimeout(() => {
        oledCounterEl.classList.add("counter-arming");
        if (!shredding && !jam) setOled("HOLD", "继续按住 · 计数器清零");
      }, 250);
      holdTimer = setTimeout(() => {
        held = true;
        stopHold();
        resetCounter();
      }, 1000);
    }
    draggingPos = true;
    moved = false;
    shakeDir = 0;
    shakeFrom = event.clientY;
    shakeFlips = [];
    shook = false;
    startClientY = event.clientY;
    lastDragY = event.clientY;
    startTopPx = Number.parseFloat(getComputedStyle(machine).top) || (window.innerHeight || 800) * dockRatio;
    handleEl.setPointerCapture(event.pointerId);
    machine.classList.add("dragging");
    event.preventDefault();
  });

  handleEl.addEventListener("pointermove", (event) => {
    if (!draggingPos) return;
    const dy = event.clientY - startClientY;
    const instantDy = event.clientY - lastDragY;
    lastDragY = event.clientY;
    if (Math.abs(dy) > 3) moved = true;
    if (held) return; // 已经清零了：这次按压不再拖动机身
    if (Math.abs(dy) > 6 || Math.abs(event.clientX - downX) > 6) {
      // 一动就是要拖机身，不是长按
      if (oledCounterEl.classList.contains("counter-arming") && !shredding && !jam) setOled("STANDBY", summary);
      stopHold();
    }
    if (Math.abs(instantDy) > 0.4) {
      // 上下拖拽位移反向作用于透明仓纸堆，注入真实阻尼晃动
      engine.impulse(0, -instantDy * 1.5, -instantDy * 0.0015);
    }
    if (!shook && Math.abs(instantDy) > 1.2) {
      const dir = Math.sign(instantDy);
      if (dir !== shakeDir) {
        if (shakeDir !== 0 && Math.abs(event.clientY - shakeFrom) > 14) {
          const now = performance.now();
          shakeFlips = shakeFlips.filter((t) => now - t < 900);
          shakeFlips.push(now);
          if (shakeFlips.length >= 4) {
            shook = true;
            // 摇完回到原位，不算挪动位置
            machine.style.setProperty("--dock-y", `${Math.round(clampDockPx(startTopPx))}px`);
            dockRatio = clampDockPx(startTopPx) / (window.innerHeight || 800);
            requestUndo("shake");
          }
        }
        shakeDir = dir;
        shakeFrom = event.clientY;
      }
    }
    if (shook) return;
    const nextPx = clampDockPx(startTopPx + dy);
    const vh = window.innerHeight || 800;
    dockRatio = nextPx / vh;
    machine.style.setProperty("--dock-y", `${Math.round(nextPx)}px`);
  });

  const endDrag = (event) => {
    if (!draggingPos) return;
    draggingPos = false;
    machine.classList.remove("dragging");
    if (handleEl.hasPointerCapture(event.pointerId)) {
      handleEl.releasePointerCapture(event.pointerId);
    }
    // 松手时惯性沉底与弹性回弹
    engine.impulse((Math.random() - 0.5) * 6, 15, (Math.random() - 0.5) * 0.035);
    const wasArming = oledCounterEl.classList.contains("counter-arming");
    stopHold();
    if (held) return; // 长按清零了
    if (wasArming && !shredding && !jam) setOled("STANDBY", summary); // 按了一半松手：取消
    if (!moved && !shook && downOnScreen && event.type === "pointerup" && !wasArming) {
      screenTap(); // 在屏幕上点了一下（没拖动）
      return;
    }
    if (moved && !shook) {
      localStorage.setItem("shredder-dock-y", dockRatio.toFixed(4));
      haptic(1);
      if (!shredding) setOled("POSITION", "已保存停靠位置");
    }
  };

  handleEl.addEventListener("pointerup", endDrag);
  handleEl.addEventListener("pointercancel", endDrag);

  handleEl.addEventListener("dblclick", (event) => {
    if (event.target.closest("button")) return;
    applyDockRatio(DEFAULT_DOCK_RATIO, { save: true });
    sound.click();
    haptic(1);
    engine.impulse(0, 16, 0.02);
    if (!shredding) setOled("POSITION", "已重置默认位置");
  });
}

setupVerticalDrag(shredderHead);
setupVerticalDrag(throatBack);
setupVerticalDrag(dockEar);

// 亚克力集纸仓物理交互：划过仓体扰动纸堆，轻敲果冻回弹
let lastBinX = 0;
let lastBinY = 0;
wasteBin.addEventListener("pointerenter", (event) => {
  lastBinX = event.clientX;
  lastBinY = event.clientY;
});
wasteBin.addEventListener("pointermove", (event) => {
  const dx = event.clientX - lastBinX;
  const dy = event.clientY - lastBinY;
  lastBinX = event.clientX;
  lastBinY = event.clientY;
  if (Math.abs(dx) > 1 || Math.abs(dy) > 1) {
    engine.impulse(dx * 0.26, dy * 0.16, dx * 0.0022);
  }
});
wasteBin.addEventListener("pointerdown", (event) => {
  if (event.target.closest("button")) return;
  engine.impulse((Math.random() - 0.5) * 12, 16, (Math.random() - 0.5) * 0.04);
  haptic(0);
});

// ================================
// 事件绑定
// ================================

// 实体按键「咔哒」：按下咔、抬起哒
let pressedKey = null;
machine.addEventListener("pointerdown", (event) => {
  if (event.button !== 0) return;
  const key = event.target.closest("button");
  if (!key || !machine.contains(key) || key.disabled) return;
  pressedKey = key;
  sound.press();
});
const releaseKey = () => {
  if (!pressedKey) return;
  pressedKey = null;
  sound.release();
};
window.addEventListener("pointerup", releaseKey);
window.addEventListener("pointercancel", releaseKey);

lamp.addEventListener("click", () => {
  sound.setMuted(!sound.muted);
  syncLamp();
  if (!sound.muted) sound.click();
});

modeStripBtn.addEventListener("click", () => syncMode("strip"));
modeCrossBtn.addEventListener("click", () => syncMode("cross"));
modeBurnBtn.addEventListener("click", () => syncMode("burn"));

// 选文件：只从托盘菜单进来（机身上的键换成了撤销键）
// 撤销键：按下“咔”、抬起“哒”（和模式键一样的手感），有东西可撤销才真的撤销
function canQueueUndo() {
  return undoStack.length + (shredding && currentShredUndoable ? 1 : 0) - pendingUndos > 0;
}

undoKey?.addEventListener("click", () => {
  if (!canQueueUndo()) {
    sound.click?.();
    haptic(0);
    undoKey.classList.remove("is-empty-press");
    void undoKey.offsetWidth;
    undoKey.classList.add("is-empty-press");
    setTimeout(() => undoKey.classList.remove("is-empty-press"), 300);
    requestUndo("key-empty");
    return;
  }
  sound.click?.();
  haptic(1);
  requestUndo("button");
});

// ================================
// 倒纸屑：倒进 Dock 上的废纸篓
// ================================
//
// 一次“倒纸屑”是一个 session：
//   · 打包时连还在空中的纸屑一起带走（原地定住，等动画接手），一次就能倒干净
//   · 动画还没结束又点了：把新落下的纸屑并进正在吸的这一波（废纸篓吞完了会重新张嘴）
//   · 每一批都有自己的 id，倒纸屑窗口按 id 回信号，批与批之间不会串

const pourWaiters = new Map();
let pourSeq = 0;
// 编号前缀：主窗口刷新后 pourSeq 从 1 重新数，倒纸屑窗口和 Rust 那边可能还记着旧编号，别撞号
const POUR_RUN = Date.now().toString(36);
// 等倒纸屑窗口画出第一帧；等不到就去 Rust 那边抢“取消”（pour_cancel，先到先得）
const POUR_SHOWN_MS = 2600;
// 倒纸屑窗口已经抢先接手、只是第一帧来得慢：再多等这么久
const POUR_LATE_MS = 4000;
// 一次最多带多少片单独的纸屑过去，更早的先合进底层图（飞出去时是一块块的）。
// 以前 1316 片打包成 3MB 的图，光编码就 1.9 秒，传过去又要几百毫秒，倒纸屑窗口来不及接
const POUR_ITEM_CAP = 300;
// 没人在等时先到的信号（主窗口刚等超时、正在问 Rust 谁来演，问完马上来取）：key → { v, t }
const pourEarly = new Map();
// 倒纸屑窗口接手（pour_accept 赢了）的时间：id → performance.now()，诊断用
const pourAccepted = new Map();
let pourSession = null;
let pourHinted = false;
let lastVirtualReason = null;
const VIRTUAL_REASONS = {
  covered: "回收站被窗口挡住了",
  "not-on-desktop": "桌面上没有回收站",
  "icons-hidden": "桌面图标被隐藏了",
  offscreen: "废纸篓在另一块屏幕上",
  "no-desktop": "找不到桌面",
};
// 用了自带的桶时，屏幕上告诉用户怎么让纸屑飞回系统回收站（Windows）。
// 「回收站被挡住」「在另一块屏幕」没有对应的设置页，只说原因
const VIRTUAL_FIX = {
  "not-on-desktop": { text: "点屏幕打开设置", tap: () => desktop?.openDesktopIcons?.() },
  "icons-hidden": { text: "右键桌面→查看→显示图标" },
};

// 皮肤可以给“虚拟废纸篓”一张自己的图（skin.json 的 assets.virtualTrash），没给就由动画现画一个
function virtualTrashUrl() {
  const name = activeSkin?.assets?.virtualTrash;
  const u = name ? activeSkin.url(name) : "";
  return u ? new URL(u, window.location.href).href : null;
}

function waitFor(key, ms) {
  // 信号比等待先到了（见 pourEarly）
  if (pourEarly.has(key)) {
    const { v } = pourEarly.get(key);
    pourEarly.delete(key);
    return Promise.resolve(v);
  }
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pourWaiters.delete(key);
      resolve(false);
    }, ms);
    pourWaiters.set(key, (ok = true) => {
      clearTimeout(timer);
      pourWaiters.delete(key);
      resolve(ok);
    });
  });
}

function resolveWaiter(key, ok = true) {
  pourWaiters.get(key)?.(ok);
}

// 有人在等就交给它，没人等就先记下（30 秒后作废）
function settlePour(key, v) {
  if (pourWaiters.has(key)) {
    resolveWaiter(key, v);
    return;
  }
  const now = performance.now();
  for (const [k, e] of pourEarly) if (now - e.t > 30000) pourEarly.delete(k);
  pourEarly.set(key, { v, t: now });
}

const pourSounds = {
  pop: () => sound.boing(true),
  impact: () => {
    sound.trashLand();
    haptic(1);
  },
  gulp: () => {
    sound.gulp();
    haptic(2);
  },
  shrink: () => sound.boing(false),
};

// 倒纸屑窗口发回来的信号
function pourDispatch(kind) {
  if (typeof kind !== "string") return;
  if (kind.startsWith("accepted:")) {
    pourAccepted.set(kind.slice(9), performance.now());
    return;
  }
  if (kind.startsWith("skip:")) {
    const id = kind.slice(5);
    // "skip"：倒纸屑窗口确定不画（和“等超时了”分开：超时还得去问一下谁来演）
    settlePour(`shown:${id}`, "skip");
    settlePour(`end:${id}`, true);
    return;
  }
  if (kind.startsWith("shown:") || kind.startsWith("end:")) {
    settlePour(kind, true);
    return;
  }
  if (pourWaiters.has(kind)) {
    resolveWaiter(kind, true);
    return;
  }
  pourSounds[kind]?.();
}

// 浏览器预览：页面底部放一条假的 Dock，在页面里演示同样的动画
function ensureFakeDock() {
  let dock = document.querySelector("#fake-dock");
  if (dock) return dock;
  dock = document.createElement("div");
  dock.id = "fake-dock";
  dock.setAttribute("aria-hidden", "true");
  dock.innerHTML = '<i></i><i></i><i></i><i></i><i></i><i></i><b></b><i class="fake-folder"></i><span class="fake-trash"></span>';
  document.body.appendChild(dock);
  return dock;
}

// 倒纸屑或撤销期间：纸屑仓抽屉保持推出（引用计数，防止并发时提前关上）
let drawerHolds = 0;
function holdDrawer(on) {
  drawerHolds = Math.max(0, drawerHolds + (on ? 1 : -1));
  machine.classList.toggle("pour-hold", drawerHolds > 0);
}

// 纸屑真正从仓里拿走的那一刻（卡纸排队的文件要等到这时才能继续碎，否则马上又满仓）
let markReleased = () => {};
let releasedP = Promise.resolve();
function armRelease() {
  releasedP = new Promise((resolve) => {
    markReleased = () => {
      markReleased = () => {};
      resolve();
    };
  });
}

// 把仓里的纸屑打包：落稳的 + 还在空中的，每一片原样 + 位置角度
function packScraps() {
  const snap = engine.snapshotScraps({ maxItems: POUR_ITEM_CAP });
  if (!snap) return null;
  const r = canvas.getBoundingClientRect();
  if ((!snap.items.length && !snap.residue) || r.width < 4 || r.height < 4) {
    engine.abandonSnapshot(snap);
    return null;
  }
  return { snap, rect: { x: r.left, y: r.top, w: r.width, h: r.height } };
}

function pourLayer() {
  let layer = document.querySelector("#pour-layer");
  if (!layer) {
    layer = document.createElement("canvas");
    layer.id = "pour-layer";
    document.body.appendChild(layer);
  }
  return layer;
}

// 预览：在页面里播
async function pourBatchInPage(pack, session) {
  const trash = ensureFakeDock().querySelector(".fake-trash");
  const tr = trash.getBoundingClientRect();
  const { snap, rect } = pack;
  const payload = {
    atlasCanvas: snap.atlas,
    residueCanvas: snap.residue,
    items: snap.items,
    bin: { w: snap.binW, h: snap.binH },
    from: rect,
    to: { x: tr.left, y: tr.top, w: tr.width, h: tr.height },
    side: "bottom",
    hidden: false,
    trashDom: true,
    motion: { trash: motion.trash, suck: motion.suck },
  };
  const prep = await preparePour(payload);
  let markShown = () => {};
  const shownP = new Promise((resolve) => {
    markShown = () => resolve(true);
  });
  if (!session.ctl?.add(payload, prep, markShown)) {
    const ctl = startPour(pourLayer(), payload, prep, {
      shown: markShown,
      pop: () => sound.boing(true),
      impact: () => sound.trashLand(),
      gulp: () => sound.gulp(),
      shrink: () => sound.boing(false),
      trash: (sx, sy, rot = 0, lift = 0) => {
        trash.style.transform =
          sx === 1 && sy === 1 && !rot && !lift
            ? ""
            : `translateY(${(-lift).toFixed(2)}px) rotate(${rot.toFixed(4)}rad) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;
      },
    });
    if (!ctl) {
      engine.abandonSnapshot(snap);
      return "fail";
    }
    session.ctl = ctl;
    session.ends.push(ctl.done);
  }
  const ok = await Promise.race([shownP, wait(4000).then(() => false)]);
  if (!ok) {
    engine.abandonSnapshot(snap);
    return "fail";
  }
  engine.releaseSnapshot(snap);
  markReleased();
  return "ok";
}

// 画布 → data URL。toBlob 是异步编码（不占主线程），toDataURL 是同步的：2048² 的图集要卡几百毫秒
function canvasDataUrl(c) {
  if (!c.toBlob || typeof FileReader === "undefined") return Promise.resolve(c.toDataURL("image/png"));
  return new Promise((resolve, reject) => {
    c.toBlob((blob) => {
      if (!blob) {
        try {
          resolve(c.toDataURL("image/png"));
        } catch (err) {
          reject(err);
        }
        return;
      }
      const fr = new FileReader();
      fr.onload = () => resolve(fr.result);
      fr.onerror = () => reject(fr.error);
      fr.readAsDataURL(blob);
    }, "image/png");
  });
}

// 桌面：交给全屏透明的倒纸屑窗口
async function pourBatchDesktop(pack, session) {
  const { snap, rect } = pack;
  const t0 = performance.now();
  // 诊断：这一批纸屑倒出去了没有。result 不是 ok 时，前端在仓里直接倒（看不到飞进废纸篓）
  const pd = (result, res = null, extra = {}) =>
    diag("pour", { result, items: snap.items.length, residue: !!snap.residue, took: Math.round(performance.now() - t0), exact: res?.exact, virtual: res?.virtual, reason: res?.reason, ...extra });
  let image;
  let residue = null;
  try {
    [image, residue] = await Promise.all([canvasDataUrl(snap.atlas), snap.residue ? canvasDataUrl(snap.residue) : null]);
  } catch (error) {
    pd("encode-failed", null, { error: String(error) });
    engine.abandonSnapshot(snap);
    return "fail";
  }
  const encodeMs = Math.round(performance.now() - t0);
  const imageKB = Math.round((image.length + (residue?.length || 0)) / 1024);
  const id = `${POUR_RUN}-${++pourSeq}`;
  // 先挂好监听，再让倒纸屑窗口开始
  const shownP = waitFor(`shown:${id}`, POUR_SHOWN_MS);
  const endP = waitFor(`end:${id}`, 16000);
  let res = null;
  let startError = "";
  try {
    res = await desktop.startPour({
      image,
      rect,
      // 不再带 deadline（两边各看各的表会对不上）：谁来演由 Rust 那边裁决，见下面的 cancelPour
      extra: {
        items: snap.items,
        bin: { w: snap.binW, h: snap.binH },
        residue,
        reqId: id,
        sentAt: Date.now(),
        motion: { trash: motion.trash, suck: motion.suck },
        virtualIcon: virtualTrashUrl(),
      },
    });
  } catch (error) {
    startError = String(error);
    console.error(error);
  }
  if (!res?.ok) {
    pd("start-failed", res, { error: startError, id, encodeMs, imageKB });
    resolveWaiter(`shown:${id}`, false);
    resolveWaiter(`end:${id}`, true);
    engine.abandonSnapshot(snap);
    return "fail";
  }
  // 用了虚拟废纸篓：告诉用户为什么（同一个原因只提示一次）
  if (res.virtual && res.reason !== lastVirtualReason) {
    lastVirtualReason = res.reason;
    const why = VIRTUAL_REASONS[res.reason] || "没找到系统废纸篓";
    const fix = VIRTUAL_FIX[res.reason];
    setTimeout(() => {
      if (shredding || jam) return;
      setOled("TRASH", `${why} · ${fix?.text || "用自带的桶接"}`, fix?.tap ? { id: "trash", tap: fix.tap } : null);
    }, 1500);
  }
  // 没有辅助功能权限：位置是估算的。等这次倒纸屑播完再请用户开权限（见 axNudge）
  if (!res.exact && !res.virtual) axNudge(endP);
  // 等倒纸屑窗口画出第一帧。等不到时不能直接在仓里倒：它可能只是慢、马上就要画了（以前两边一起演）。
  // 去 Rust 那边抢“取消”：抢到了 = 它不会再画，在仓里倒；没抢到 = 它已经接手，再多等一会儿第一帧
  let shown = await shownP;
  let result = "ok";
  if (shown !== true && shown !== "skip") {
    const cancelled = desktop.cancelPour ? await desktop.cancelPour(id).catch(() => false) : true;
    if (cancelled) {
      shown = "cancelled";
    } else {
      shown = await waitFor(`shown:${id}`, POUR_LATE_MS);
      // 接手了却一直没画出第一帧：还是当它在演、纸屑从仓里拿走 —— 宁可少演一次，也不演两遍
      result = shown === true ? "late-ok" : "no-frame";
    }
  }
  const acceptedAt = pourAccepted.get(id);
  pourAccepted.delete(id);
  const info = {
    id,
    encodeMs,
    imageKB,
    acceptMs: acceptedAt != null ? Math.round(acceptedAt - t0) : null, // 点了以后多久倒纸屑窗口接手
  };
  if (shown === "skip" || shown === "cancelled") {
    // 倒纸屑窗口确定不画：在仓里倒（调用方 engine.dump()）
    pd(shown, res, info);
    resolveWaiter(`end:${id}`, true);
    engine.abandonSnapshot(snap);
    return "fail";
  }
  pd(result, res, info);
  engine.releaseSnapshot(snap); // 倒纸屑窗口已经接手：这批纸屑从仓里拿走
  markReleased();
  session.ends.push(endP);
  return "ok";
}

// macOS 没有辅助功能权限时，纸屑按 Dock 设置 + 校准值估算位置飞（最小化窗口变动时可能偏出几个格子）。
// - 整个安装只问一次（localStorage shredder-ax-asked）：第一次倒完纸屑后弹系统的授权窗口。
//   放在“倒完”之后：用户刚看完纸屑飞进废纸篓，知道这个权限是干嘛的；也不会在动画中途抢焦点。
// - 之后每次启动最多在屏幕上提示一次，点屏幕直接打开辅助功能设置（系统弹窗不会再弹第二次）。
const AX_ASKED_KEY = "shredder-ax-asked";
function axNudge(endP) {
  if (pourHinted || !desktop) return;
  pourHinted = true;
  const firstTime = localStorage.getItem(AX_ASKED_KEY) !== "1";
  Promise.resolve(endP)
    .then(() => wait(400))
    .then(async () => {
      if (firstTime && desktop.requestAccessibility) {
        localStorage.setItem(AX_ASKED_KEY, "1");
        const ok = await desktop.requestAccessibility().catch(() => false);
        diag("ax-ask", { granted: !!ok });
        if (ok) return;
      }
      if (shredding || jam) return;
      machine.classList.add("open");
      holdUntil = Math.max(holdUntil, Date.now() + 6000);
      // 第一次时系统弹窗正开着：用户关掉了弹窗也还能点屏幕去设置里开
      setOled("TRASH ≈", firstTime ? "按系统提示开启 · 或点屏幕打开设置" : "点屏幕开启辅助功能 · 精确对准废纸篓", {
        id: "ax",
        tap: () => desktop.openAccessibility?.(),
      });
    })
    .catch(() => {});
}

// 倒一批：'ok' 交给动画了 / 'none' 仓里没东西 / 'fail' 倒不了（调用方在仓里直接倒）
async function pourBatch(session) {
  if (reduce) {
    diag("pour", { result: "reduce" });
    return "fail";
  }
  const pack = packScraps();
  if (!pack) return "none";
  if (desktop?.startPour) return pourBatchDesktop(pack, session);
  if (!desktop && preview) return pourBatchInPage(pack, session);
  engine.abandonSnapshot(pack.snap);
  return "fail";
}

function allSettledWithin(list, ms) {
  return Promise.race([Promise.all(list).then(() => true), wait(ms).then(() => false)]);
}

async function runPourSession() {
  const session = { ends: [], more: false, ctl: null };
  pourSession = session;
  armRelease();
  holdDrawer(true);
  try {
    const first = await pourBatch(session);
    if (first !== "ok") {
      // 倒不了（找不到 Dock、系统减弱动态效果……）：没在碎纸就直接倒空，正在碎纸就只清已落稳纸堆
      if (first === "fail") {
        if (!shredding) engine.dump();
        else engine.clearSettled();
      }
      return;
    }
    sound.suck();
    const startedAt = performance.now();
    while (performance.now() - startedAt < 16000) {
      // 动画还没结束又点了一次：新落下的这些也吸走
      if (session.more) {
        session.more = false;
        const r = await pourBatch(session);
        if (r === "ok") sound.suck(0.6);
        else if (r === "fail") {
          if (!shredding) engine.dump();
          else engine.clearSettled();
        }
        continue;
      }
      if ((await allSettledWithin(session.ends, 90)) && !session.more) break;
    }
  } catch (error) {
    console.error(error);
    if (!shredding) engine.dump();
    else engine.clearSettled();
  } finally {
    if (pourSession === session) pourSession = null;
    markReleased();
    holdDrawer(false);
    // 浏览器预览页的整屏 Retina 画布用完释放宽高（一张约 20–30MB，遵循 AGENTS.md 性能约定）
    const pl = document.querySelector("#pour-layer");
    if (pl) {
      pl.width = 0;
      pl.height = 0;
    }
  }
}

if (preview) ensureFakeDock();

dumpBtn.addEventListener("click", () => {
  if (rewinding) {
    haptic(0);
    setOled("UNDO", "正在放回文件 · 稍后再倒");
    return;
  }
  if (engine.count === 0 && !pourSession && !jam) {
    if (!shredding) setOled("EMPTY", "纸屑仓已经是空的");
    return;
  }
  haptic(2);
  clearUndo(); // 纸屑倒掉了：这些文件就不能“拼回去”了，撤销记录一起清空
  const clearedFiles = binFiles;
  const clearedBytes = binBytes;
  binFiles = 0;
  binBytes = 0;
  if (pourSession) {
    // 上一次还在吸：并进去，不另起一轮
    pourSession.more = true;
  } else {
    sound.playDump();
    // 碎纸进行中也可以倒；不排进碎纸队列（否则要等这批碎完才倒）
    runPourSession();
  }
  machine.classList.remove("bin-open", "bin-full");
  if (!shredding) {
    if (clearedFiles > 0) {
      setOled("CLEARED", `已清仓 · ${clearedFiles} 份 (${formatBytes(clearedBytes)})`);
    } else {
      setOled("EMPTY", "纸屑已清空");
    }
  }
  const pending = clearJam();
  if (pending) {
    setOled("CLEARING", "已清仓 · 马上继续");
    enqueue(async () => {
      await releasedP; // 纸屑真正从仓里拿走了再重新吃纸
      await wait(reduce ? 0 : 220);
      machine.classList.remove("jammed", "jam-kick");
      if (pending.paths.length) await shredPaths(pending.paths);
      if (pending.items.length) await runReports(pending.items, { simulated: pending.simulated });
    });
  }
});

// ================================
// 性能面板：托盘菜单「性能面板」/ 预览页按 P。只在打开时跑
// 帧率、最慢一帧、卡顿帧（>34ms）次数、纸屑数量
// ================================
let perfHud = null;
function togglePerfHud() {
  if (perfHud) {
    perfHud.stop();
    perfHud = null;
    return;
  }
  const el = document.createElement("div");
  el.id = "perf-hud";
  document.body.appendChild(el);
  let raf = 0;
  let last = performance.now();
  let frames = [];
  let longs = 0;
  let worst = 0;
  let lastPaint = 0;
  const loop = (now) => {
    const dt = now - last;
    last = now;
    frames.push(dt);
    if (frames.length > 120) frames.shift();
    if (dt > 34) longs += 1;
    worst = Math.max(worst * 0.995, dt);
    if (now - lastPaint > 250) {
      lastPaint = now;
      const avg = frames.reduce((s, v) => s + v, 0) / Math.max(1, frames.length);
      const st = engine.stats || {};
      const fps = Math.round(1000 / Math.max(1, avg));
      el.innerHTML =
        `<span class="${fps < 50 ? "bad" : ""}">FPS ${fps}</span>  最慢 <span class="${worst > 34 ? "bad" : ""}">${worst.toFixed(0)}ms</span>  卡顿 ${longs}\n` +
        `进刀 ${st.feeding ?? "-"}  飘落 ${st.falling ?? "-"}  落稳 ${st.settled ?? "-"}\n` +
        `档案 ${st.records ?? "-"}${st.residue ? " +底层" : ""}  纹理 ${st.texMB ?? "-"}MB  满 ${Math.round(engine.fillRatio * 100)}%  引擎 ${st.running ? "运行" : "停"}${st.layer ? "" : " 单层"}` +
        (performance.memory ? `\nJS 堆 ${(performance.memory.usedJSHeapSize / 1048576).toFixed(0)}MB` : "");
    }
    raf = requestAnimationFrame(loop);
  };
  raf = requestAnimationFrame(loop);
  perfHud = {
    stop() {
      cancelAnimationFrame(raf);
      el.remove();
    },
  };
}
if (preview) {
  window.addEventListener("keydown", (event) => {
    if (event.key.toLowerCase() === "p" && !event.metaKey && !event.ctrlKey && !event.altKey) togglePerfHud();
  });
}

// ================================
// 撤销：纸屑倒着飞回刀口，拼回一整张纸吐出来，文件从废纸篓放回原处
// 触发：摇一摇机身 / ⌘Z / 碎完后点屏幕 / 托盘菜单
// ================================

const UNDO_MAX = 30;
const UNDO_DAYS = 30; // 和 Rust 那边（trash.rs 的 UNDO_DAYS）一致
const UNDO_KEY = "shredder-undo";
const undoStack = loadUndo(); // 每一项是一批：{ items, simulated, at }
let undoHintTimer = 0;
queueMicrotask(() => syncUndoKey()); // 撤销键：上次没撤销的还能撤销，灯亮着

// ---------- 撤销记录存到硬盘（退出重开后还能撤销）----------
// 这里存“哪几批、每批有哪些文件”（localStorage），Rust 那边存每个文件在废纸篓里的位置（undo.json）。
// 不存缩略图（太大）：重开后撤销时纸张用纸材模板画；仓里的纸屑重开后不在了，撤销只演纸张退出来。
// 倒了纸屑 = 不能撤销了，两边一起清掉。
const undoIds = (batches) => batches.flatMap((b) => b.items.map((it) => it.undoId)).filter(Boolean);

function loadUndo() {
  try {
    const raw = JSON.parse(localStorage.getItem(UNDO_KEY) || "null");
    if (!raw || raw.v !== 1 || !Array.isArray(raw.batches)) return [];
    const cutoff = Date.now() - UNDO_DAYS * 86400000;
    return raw.batches
      .filter((b) => Array.isArray(b?.items) && b.items.length && (b.at || 0) >= cutoff)
      .map((b) => ({ ...b, fromDisk: true }))
      .slice(-UNDO_MAX);
  } catch {
    return [];
  }
}

function saveUndo() {
  const slimItem = (it) => ({
    name: it.name,
    ext: it.ext,
    bytes: it.bytes,
    isDir: !!it.isDir,
    path: it.path,
    undoId: it.undoId,
    trashed: true,
    _owner: it._owner,
    snippet: typeof it.snippet === "string" ? it.snippet.slice(0, 360) : null,
  });
  const data = { v: 1, batches: undoStack.map((b) => ({ items: b.items.map(slimItem), simulated: !!b.simulated, at: b.at || Date.now() })) };
  try {
    localStorage.setItem(UNDO_KEY, JSON.stringify(data));
  } catch {
    // 存不下（极少见）：只留最近 10 批
    try {
      data.batches = data.batches.slice(-10);
      localStorage.setItem(UNDO_KEY, JSON.stringify(data));
    } catch {
      /* 算了 */
    }
  }
}

function clearUndo() {
  if (!undoStack.length) return;
  const ids = undoIds(undoStack);
  undoStack.length = 0;
  machine.classList.remove("can-undo");
  syncUndoKey();
  saveUndo();
  if (ids.length) desktop?.undoForget?.(ids);
}

function pushUndo(batch) {
  // 撤销动画最多演最后 6 张，其余的缩略图（图片文件的可能有几百 KB）不用留着
  const keep = 6;
  const items = batch.items.map((it, i, a) => (i < a.length - keep && (it.thumbnail || it.snippet) ? { ...it, thumbnail: null, snippet: null } : it));
  batch = { at: Date.now(), ...batch, items };
  undoStack.push(batch);
  const dropped = undoStack.length > UNDO_MAX ? undoStack.splice(0, undoStack.length - UNDO_MAX) : [];
  syncUndoKey();
  saveUndo();
  const ids = undoIds(dropped);
  if (ids.length) desktop?.undoForget?.(ids);
}

// 撤销键的灯：有可撤销的就亮；角标显示还能撤销几批
function syncUndoKey() {
  syncUndoMenu();
  if (!undoKey) return;
  const n = undoStack.length;
  undoKey.classList.toggle("is-armed", n > 0);
  if (n > 1) undoKey.dataset.count = String(n);
  else delete undoKey.dataset.count;
  const last = undoStack[n - 1];
  const what = last ? (last.items.length === 1 ? labelOf(last.items[0]) : `${last.items.length} 个文件`) : "";
  undoKey.title = n ? `撤销：放回 ${what}${n > 1 ? `（还能再撤销 ${n - 1} 次）` : ""}` : "没有可以撤销的";
}

// 托盘「撤销」那一项跟着变：没东西可撤销时变灰，有的话写清楚放回什么（只在变了的时候发）
let undoMenuSent = "";
function syncUndoMenu() {
  if (!desktop?.setUndoMenu) return;
  const n = undoStack.length;
  let label = "";
  if (n) {
    const last = undoStack[n - 1];
    const one = last.items.length === 1;
    const name = one ? labelOf(last.items[0]) : `${last.items.length} 个文件`;
    const short = [...name].length > 22 ? `${[...name].slice(0, 21).join("")}…` : name;
    label = `撤销：放回${one ? `「${short}」` : ` ${short}`}${n > 1 ? `（还能再撤销 ${n - 1} 次）` : ""}`;
  }
  const key = `${n}|${label}`;
  if (key === undoMenuSent) return;
  undoMenuSent = key;
  desktop.setUndoMenu(n, label).catch(() => {});
}

function flashUndoHint() {
  machine.classList.add("can-undo");
  clearTimeout(undoHintTimer);
  undoHintTimer = setTimeout(() => machine.classList.remove("can-undo"), 8000);
}

function requestUndo(via = "") {
  if (!canQueueUndo()) {
    if (via !== "screen") {
      haptic(0);
      machine.classList.add("open");
      holdUntil = Date.now() + 1400;
      if (!shredding && !jam) setOled("UNDO", "没有可以撤销的");
    }
    return;
  }
  machine.classList.remove("can-undo");
  if (shredding && !jam) setOled("UNDO", "碎完这一张就撤销");
  pendingUndos += 1;
  enqueue(() =>
    undoLast().finally(() => {
      pendingUndos = Math.max(0, pendingUndos - 1);
    }),
  );
}


// ================================
// 自动更新：后台发现新版本 → 机身屏幕提示 → 点屏幕下载安装 → 自动重启
// （只有发布版打开了自动更新，开发版托盘里显示“开发版”）
// ================================
let pendingUpdate = null;
let updating = false;

function handleUpdate(st) {
  if (!st) return;
  const v = st.version ? `v${st.version}` : "";
  const show = (state, text, ms = 2600, opt = null) => {
    machine.classList.add("open");
    holdUntil = Date.now() + ms;
    if (!shredding && !jam) setOled(state, text, opt);
  };
  switch (st.state) {
    case "checking":
      show("UPDATE", "正在检查更新…");
      break;
    case "none":
      show("UPDATE", "已经是最新版本");
      break;
    case "disabled":
      show("UPDATE", "开发版不自动更新");
      break;
    case "available":
      pendingUpdate = st;
      machine.classList.add("has-update");
      // 后台发现的：别打断正在做的事，空闲时才提示。
      // 提示过了以后，只要指示灯还是绿的，点屏幕照样能更新（screenTap 的 has-update）
      if (st.manual || (!shredding && !jam && !pourSession)) {
        show(`NEW ${v}`, "有新版本 · 点屏幕更新", 6000, { id: "update", tap: () => startUpdate(), ms: 6000 });
      }
      break;
    case "downloading": {
      updating = true;
      const pct = st.progress != null ? ` ${Math.round(st.progress * 100)}%` : "";
      show("UPDATING", `正在下载 ${v}${pct}`, 4000);
      break;
    }
    case "installing":
      updating = true;
      show("UPDATING", "正在安装，马上重启…", 8000);
      break;
    case "error":
      updating = false;
      machine.classList.add("error");
      setTimeout(() => machine.classList.remove("error"), 2400);
      // 报错原文很长、屏幕只有一行：原文进诊断日志，屏幕上只说能重试。
      // 下载 / 安装失败（手里有新版本）→ 重新下载；检查失败 → 再检查一次
      diag("update-error", { error: String(st.error || ""), manual: !!st.manual, hadUpdate: !!pendingUpdate });
      show("UPDATE FAILED", "更新失败 · 点屏幕重试", 8000, {
        id: "update",
        tap: () => (pendingUpdate ? startUpdate() : desktop?.checkUpdate?.()),
      });
      break;
    default:
      break;
  }
}

async function startUpdate() {
  if (!pendingUpdate || updating || !desktop?.installUpdate) return;
  if (shredding || jam || pourSession) {
    setOled("UPDATE", "等这一轮碎完再更新");
    return;
  }
  updating = true;
  sound.click?.();
  machine.classList.remove("has-update");
  try {
    await desktop.installUpdate(); // 成功会直接重启，走不到下面
  } catch (error) {
    updating = false;
    machine.classList.add("has-update");
    handleUpdate({ state: "error", error: String(error?.message || error) });
  }
}

// 点屏幕：屏幕上那条提示登记的动作 > 碎完 8 秒内撤销 > 有新版本就更新 > 什么都不做。
// 以前按 class 排优先级：没开完全磁盘访问时 needs-fda 一直挂着，屏幕上明明写着「点屏幕更新」，
// 点了却打开完全磁盘访问的设置，永远更新不了
// 注意：屏幕在机身拖动把手里面，按下时把手会抓住指针（setPointerCapture），
// 浏览器的 click 就不会落到屏幕上了。所以由拖动把手在“按下没挪动就松开”时调用 screenTap()，
// click 只作为没被抓住时的后备，两条路用时间戳去重。
let lastScreenTap = 0;
function screenTap() {
  const now = performance.now();
  if (now - lastScreenTap < 350) return;
  lastScreenTap = now;
  if (tapAction && Date.now() < tapAction.until) {
    const { run, id } = tapAction;
    setTapAction(null); // 点过了：同一条提示不再响应第二次
    diag("screen-tap", { id });
    haptic(1);
    return Promise.resolve()
      .then(run)
      .catch(() => {});
  }
  if (machine.classList.contains("can-undo")) return requestUndo("screen");
  if (machine.classList.contains("has-update")) return startUpdate();
}
const oledScreenEl = document.querySelector(".oled-screen");
if (oledScreenEl) {
  oledScreenEl.tabIndex = 0;
  oledScreenEl.setAttribute("role", "button");
  oledScreenEl.addEventListener("click", () => screenTap());
  oledScreenEl.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      screenTap();
    }
  });
}

// ---------- 撤销动画：把碎纸“倒放” ----------
// 一条连续的时间线，不是一张一张分开演：
//   · 电机先反转，仓里这批文件的纸屑开始松动、发抖
//   · 纸屑被一股气流从上往下一层层吸起来，边飘边摆正，冲回刀口（纸条会转回竖直、对准原来的那一列）
//   · 同时整张纸从进纸口往外退：退出的进度和纸屑进刀口的进度对齐，哪张纸在退，就是哪张纸的纸屑在进
//   · 一张退完紧接着下一张（极速进纸倒过来），退出来的纸叠回上面的纸堆，最后一起飞回原处
// 进纸是 slow-in，倒放就是 slow-out：每张纸最后 8% 慢下来，然后“啪”地弹一下脱离刀口。
const smooth01 = (u) => (u <= 0 ? 0 : u >= 1 ? 1 : u * u * (3 - 2 * u));
const clamp01 = (u) => (u < 0 ? 0 : u > 1 ? 1 : u);

function rewindPlan(count) {
  const D = count === 1 ? 0.95 : Math.max(0.42, 0.8 - count * 0.06); // 每张纸退出用时（秒）
  const lead = 0.34; // 电机先转、纸屑先松动
  const gap = 0.04;
  const starts = Array.from({ length: count }, (_, k) => lead + k * (D + gap));
  return { D, lead, starts, end: lead + count * (D + gap) - gap };
}

// 纸屑层只盖住纸屑仓（再往左右各留一点摆动的余量），坐标仍按整屏算
function rewindLayer(rect) {
  let layer = document.querySelector("#rewind-layer");
  if (!layer) {
    layer = document.createElement("canvas");
    layer.id = "rewind-layer";
    document.body.appendChild(layer);
  }
  const pad = 24;
  const ox = Math.floor(rect.x - pad);
  const oy = Math.floor(rect.y - 4);
  const W = Math.ceil(rect.w + pad * 2);
  const H = Math.ceil(rect.h + 16);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  layer.style.left = `${ox}px`;
  layer.style.top = `${oy}px`;
  layer.style.width = `${W}px`;
  layer.style.height = `${H}px`;
  layer.width = Math.round(W * dpr);
  layer.height = Math.round(H * dpr);
  layer.hidden = false;
  return { layer, ctx: layer.getContext("2d"), W, H, dpr, ox, oy };
}

function dropRewindLayer() {
  const layer = document.querySelector("#rewind-layer");
  if (!layer) return;
  layer.width = 0; // 释放显存
  layer.height = 0;
  layer.hidden = true;
}

// 给每片纸屑排时间表：属于第 k 张纸的纸屑，在第 k 张纸往外退的那段时间里依次进刀口
function planScraps(snap, rect, sheets, plan, ownerIndex) {
  const kx = rect.w / (snap.binW || rect.w);
  const ky = rect.h / (snap.binH || rect.h);
  const cx = rect.x + rect.w / 2;
  const mouthY = rect.y;
  const groups = sheets.map(() => []);
  let rr = 0;
  for (const it of snap.items) {
    const k = ownerIndex.has(it.owner) ? ownerIndex.get(it.owner) : rr++ % sheets.length;
    groups[k].push({
      ...it,
      x0: rect.x + it.x * kx,
      y0: rect.y + it.y * ky,
      w: it.w * kx,
      h: it.h * ky,
    });
  }
  const parts = [];
  const speed = Math.min(1, plan.D / 0.75);
  groups.forEach((g, k) => {
    if (!g.length) return;
    const pw = (sheets[k]._sheetW || 168) * kx * 0.94;
    // 纸条按现在的左右顺序分回各列
    const strips = g.filter((q) => q.kind === "strip").sort((a, b) => a.x0 - b.x0);
    strips.forEach((q, i) => {
      q.tx = cx - pw / 2 + ((i + 0.5) / strips.length) * pw;
    });
    for (const q of g) {
      if (q.kind !== "strip") q.tx = cx + (Math.random() - 0.5) * pw * 0.9;
      q.longX = q.w > q.h; // 纸屑图片的长边方向
      q.ty = mouthY - Math.max(q.w, q.h) / 2 - 3; // 整片穿过刀口才算进去
    }
    // 最上面（最后落下）的先回去
    g.sort((a, b) => a.y0 - b.y0);
    const N = g.length;
    g.forEach((q, rank) => {
      const at = plan.starts[k] + plan.D * (0.04 + (0.9 * rank) / Math.max(1, N - 1)) + (Math.random() - 0.5) * 0.05;
      const fly = (q.kind === "strip" ? 0.52 + Math.random() * 0.2 : 0.44 + Math.random() * 0.22) * (0.75 + 0.25 * speed);
      q.s = Math.max(0.1 + Math.random() * 0.12, at - fly);
      q.f = Math.max(0.18, at - q.s);
      q.ph = Math.random() * Math.PI * 2;
      q.freq = 5 + Math.random() * 5;
      q.sway = (q.kind === "strip" ? 3 + Math.random() * 4 : 7 + Math.random() * 9) * kx;
      q.spin = (Math.random() - 0.5) * (q.kind === "strip" ? 0 : 7);
      // 纸条转回竖直（长边朝上下）：挑离现在角度最近的那个
      const base = q.longX ? Math.PI / 2 : 0;
      q.at = q.kind === "strip" ? base + Math.round((q.angle - base) / Math.PI) * Math.PI : q.angle + q.spin;
      q.j1 = Math.random() * 100;
      q.j2 = Math.random() * 100;
      parts.push(q);
    });
  });
  return parts;
}

// 第 u（0–1）时刻纸屑在哪：先慢慢被提起来，越靠近刀口越快；左右边飘边收拢
function scrapPose(q, u) {
  const ey = u * u * (1.6 - 0.6 * u);
  const ex = smooth01(u * 1.25);
  const fade = (1 - u) * (1 - u);
  const x = q.x0 + (q.tx - q.x0) * ex + q.sway * fade * Math.sin(q.ph + u * q.freq);
  const y = q.y0 + (q.ty - q.y0) * ey;
  const a =
    q.kind === "strip"
      ? q.angle + (q.at - q.angle) * smooth01(u * 1.12) + 0.22 * fade * Math.sin(q.ph * 1.3 + u * q.freq)
      : q.angle + (q.at - q.angle) * u;
  const st = q.kind === "strip" ? 1 + 0.07 * u * u : 1; // 被拉进刀口时顺着长边微微拉长
  return { x, y, a, sx: q.longX ? st : 1, sy: q.longX ? 1 : st };
}

async function playRewind(items, snap, rect, { onSheetOut } = {}) {
  const plan = rewindPlan(items.length);

  // 纸张：先都藏在进纸口里（进纸台把刀口以下裁掉了）
  pile.replaceChildren();
  pile.hidden = false;
  const sheets = items.map((item) => {
    const el = makeSheet(item);
    el.classList.add("is-feeding");
    el.style.zIndex = "20";
    pile.appendChild(el);
    return el;
  });
  const travel = sheets.map((el) => (el._sheetH || 126) + 6);
  sheets.forEach((el, k) => {
    el.style.transform = `translate3d(0, ${travel[k]}px, 0)`;
    el.style.setProperty("--fy", `${travel[k]}px`);
  });
  await Promise.all(sheets.map((el) => el._ready).filter(Boolean));

  const ownerIndex = new Map(items.map((it, k) => [it._owner, k]));
  const parts = snap && rect ? planScraps(snap, rect, sheets, plan, ownerIndex) : [];
  const L = parts.length ? rewindLayer(rect) : null;
  if (!parts.length && snap) engine.releaseSnapshot(snap);

  const started = new Array(sheets.length).fill(false);
  const released = new Array(sheets.length).fill(false);

  const startSheet = (k) => {
    started[k] = true;
    setOled("RESTORING", items.length > 1 ? `${k + 1}/${items.length} · ${labelOf(items[k])}` : labelOf(items[k]));
    // 前面退出来的纸往后让一格，给这张腾位置（和进纸时往前补位正好相反）
    for (let j = 0; j < k; j += 1) {
      const el = sheets[j];
      const idx = k - j;
      el.style.transition = "transform 300ms cubic-bezier(0.22, 1, 0.36, 1), opacity 300ms ease";
      placeSheet(el, idx);
      if (idx >= 4) el.style.opacity = "0";
    }
  };

  const releaseSheet = (k) => {
    released[k] = true;
    const el = sheets[k];
    el.classList.remove("is-feeding");
    el.style.transform = "";
    el.style.setProperty("--fy", "0px");
    placeSheet(el, 0);
    el.style.zIndex = "12";
    if (!reduce && el.animate) {
      // 脱离刀口那一下：往上一弹再落回
      el.animate(
        [
          { transform: "translate3d(0, 0, 0)" },
          { transform: "translate3d(0, -9px, 0) rotate(-0.7deg)", offset: 0.4 },
          { transform: "translate3d(0, 1px, 0)", offset: 0.75 },
          { transform: "translate3d(0, 0, 0)" },
        ],
        { duration: 320, easing: "ease-out" },
      );
    }
    haptic(1);
    engine.impulse(0, -5, (Math.random() - 0.5) * 0.02);
    onSheetOut?.(k);
  };

  await new Promise((resolve) => {
    const t0 = performance.now();
    let snapReleased = false;
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      for (let k = 0; k < sheets.length; k += 1) if (!released[k]) releaseSheet(k);
      if (L) dropRewindLayer();
      if (snap && !snapReleased) engine.releaseSnapshot(snap);
      resolve();
    };
    const safety = setTimeout(finish, (plan.end + 3) * 1000);

    const drawPart = (ctx, q, x, y, a, sx, sy, alpha) => {
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.translate(x, y);
      ctx.rotate(a);
      ctx.scale(sx, sy);
      ctx.drawImage(snap.atlas, q.sx, q.sy, q.sw, q.sh, -q.w / 2, -q.h / 2, q.w, q.h);
      ctx.restore();
    };

    function frame(now) {
      if (finished) return;
      const t = (now - t0) / 1000;

      // 纸张
      for (let k = 0; k < sheets.length; k += 1) {
        if (released[k]) continue;
        const raw = (t - plan.starts[k]) / plan.D;
        if (raw <= 0) continue;
        if (!started[k]) startSheet(k);
        if (raw >= 1) {
          releaseSheet(k);
          continue;
        }
        const x = 1 - raw; // 倒放：进纸进度从 1 倒回 0
        const p = x < 0.08 ? (x * x) / 0.08 : x;
        const y = p * travel[k];
        const jx = (Math.random() - 0.5) * 1.1;
        const el = sheets[k];
        el.style.setProperty("--fy", `${y.toFixed(1)}px`);
        el.style.transform = `translate3d(${jx.toFixed(2)}px, ${y.toFixed(2)}px, 0) scaleX(${(1 - p * 0.025).toFixed(4)})`;
      }

      // 纸屑
      let alive = 0;
      if (L) {
        const { ctx, W, H, dpr, ox, oy } = L;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, W, H);
        ctx.translate(-ox, -oy);
        ctx.save();
        ctx.beginPath();
        ctx.rect(rect.x - 8, rect.y, rect.w + 16, rect.h + 10); // 只在仓里可见，过了刀口就看不见了
        ctx.clip();
        for (const q of parts) {
          if (t < q.s) {
            // 松动：越接近起飞抖得越厉害，还微微往上浮
            const near = clamp01(1 - (q.s - t) / 0.24);
            const amp = (0.25 + 1.5 * near * near) * (rect.w / 280);
            drawPart(ctx, q, q.x0 + Math.sin(t * 61 + q.j1) * amp, q.y0 - near * 2 + Math.sin(t * 53 + q.j2) * amp * 0.5, q.angle, 1, 1, 1);
            alive += 1;
            continue;
          }
          const u = (t - q.s) / q.f;
          if (u >= 1) continue;
          alive += 1;
          // 快到刀口时拖一点残影
          if (u > 0.5) {
            const g = scrapPose(q, Math.max(0, u - 0.07));
            drawPart(ctx, q, g.x, g.y, g.a, g.sx, g.sy, 0.28 * ((u - 0.5) / 0.5));
          }
          const s = scrapPose(q, u);
          drawPart(ctx, q, s.x, s.y, s.a, s.sx, s.sy, 1);
        }
        ctx.restore();
        if (!snapReleased) {
          snapReleased = true;
          engine.releaseSnapshot(snap); // 第一帧画上了：仓里这些纸屑交给动画
        }
      }

      if (t > plan.end && alive === 0 && released.every(Boolean)) {
        clearTimeout(safety);
        finish();
        return;
      }
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  });

  // 收尾：叠好的纸一起飞回原处（最上面的先走）
  await wait(220);
  const visible = sheets.filter((el) => el.style.opacity !== "0");
  sound.slideIn?.();
  const flights = visible.map((el, i) => {
    if (!el.animate) return Promise.resolve();
    const from = getComputedStyle(el).transform;
    const a = el.animate(
      [
        { transform: from === "none" ? "translate3d(0,0,0)" : from, opacity: 1 },
        { transform: "translate3d(-24px, -40px, 0) rotate(-4deg) scale(0.96)", opacity: 1, offset: 0.35 },
        { transform: "translate3d(-96px, -150px, 0) rotate(-13deg) scale(0.78)", opacity: 0 },
      ],
      { duration: 520, delay: i * 60, easing: "cubic-bezier(0.45, 0, 0.7, 0.4)", fill: "forwards" },
    );
    return a.finished.catch(() => {});
  });
  await Promise.all(flights);
}

async function undoLast() {
  const batch = undoStack.pop();
  syncUndoKey();
  saveUndo();
  if (!batch) return;
  while (pourSession) await wait(80); // 正在往废纸篓倒：等倒完
  rewinding = true;
  try {
    const slideOut = ensureOut(3000); // 收着的话先滑出来（和放回文件同时进行）
    // 卡纸时也能撤销：先把卡着的纸收起来（撤销动画要用进纸口），撤完再看仓还满不满
    const jamPending = clearJam();
    if (jamPending) {
      machine.classList.remove("jammed", "jam-kick");
      pile.replaceChildren();
      pile.hidden = true;
    }
    const resumeJam = async () => {
      if (!jamPending) return;
      if (binIsFull()) {
        await triggerJam(jamPending); // 撤销后还是满：重新卡上
      } else {
        // 腾出地方了：接着碎排队的文件
        enqueue(async () => {
          if (jamPending.paths.length) await shredPaths(jamPending.paths);
          if (jamPending.items.length) await runReports(jamPending.items, { simulated: jamPending.simulated });
        });
      }
    };
    setOled("UNDO", "正在放回原处…");

    // 先把文件放回去：失败就不演动画，纸屑也留着
    const restored = [];
    const failed = [];
    for (const it of batch.items) {
      if (batch.simulated || !desktop?.restoreFromTrash) {
        restored.push(it);
        continue;
      }
      try {
        const at = await desktop.restoreFromTrash(it.undoId);
        restored.push({ ...it, restoredTo: at });
      } catch (error) {
        failed.push([it, String(error?.message || error)]);
      }
    }
    if (!restored.length) {
      machine.classList.add("error");
      setOled("UNDO FAILED", failed[0]?.[1] || "没能放回原处");
      haptic(0);
      setTimeout(() => machine.classList.remove("error"), 2600);
      holdUntil = Date.now() + 3200;
      if (failed.length) pushUndo({ ...batch, items: failed.map(([it]) => it) }); // 还能再试
      await resumeJam();
      return;
    }

    // 动画：一条连续的倒放时间线（见 playRewind）
    await slideOut;
    holdUntil = Math.max(holdUntil, Date.now() + 1500);
    machine.classList.add("rewinding");
    holdDrawer(true);
    const n = restored.length;
    const owners = new Set(restored.map((it) => it._owner).filter(Boolean));
    // 倒放：最后碎的（压在纸堆最上面的）最先退出来
    const shown = restored.slice(-6).reverse();
    let counted = 0;
    const countBack = (k = 1) => {
      counted += k;
      shreddedTotal = Math.max(0, shreddedTotal - k);
      localStorage.setItem("shredder-count", String(shreddedTotal));
      syncCounter(); // 计数器滚轮跟着一格一格往回转
    };
    let snap = null;
    let snapSettled = false;
    try {
      snap = owners.size ? engine.snapshotScraps({ owners }) : null;
      if (reduce) {
        if (snap) {
          engine.releaseSnapshot(snap);
          snapSettled = true;
        }
        sound.rewind(0.4);
      } else {
        const r = canvas.getBoundingClientRect();
        const rect = r.width > 4 && r.height > 4 ? { x: r.left, y: r.top, w: r.width, h: r.height } : null;
        if (!rect && snap) {
          engine.releaseSnapshot(snap);
          snapSettled = true;
        }
        sound.rewind(rewindPlan(shown.length).end + 0.25);
        snapSettled = true; // playRewind 内部 finish() 会确保 releaseSnapshot
        await playRewind(shown, rect ? snap : null, rect, {
          // 每退出一张纸计数器减一；没演出来的那些在最后一张一起减
          onSheetOut: (k) => countBack(k === shown.length - 1 ? n - counted : 1),
        });
      }
    } finally {
      if (snap && !snapSettled) engine.abandonSnapshot(snap);
      machine.classList.remove("rewinding");
      pile.replaceChildren();
      pile.hidden = true;
      holdDrawer(false);
    }
    if (counted < n) countBack(n - counted);
    binFiles = Math.max(0, binFiles - n);
    binBytes = Math.max(0, binBytes - restored.reduce((s, it) => s + (it.bytes || 0), 0));
    const what = n === 1 ? labelOf(restored[0]) : `${n} 个文件`;
    const tail = batch.simulated ? "（预览）" : "";
    setOled("RESTORED", failed.length ? `已放回 ${n} 个，${failed.length} 个没成功` : `已放回原处 · ${what}${tail}`);
    haptic(2);
    holdUntil = Date.now() + 2200;
    if (failed.length) pushUndo({ ...batch, items: failed.map(([it]) => it) });
    await resumeJam();
  } finally {
    rewinding = false;
  }
}

// 预览工作台交互
document.querySelectorAll(".file-card").forEach((card) => {
  card.addEventListener("dragstart", (event) => {
    const payload = JSON.stringify({
      name: card.dataset.name,
      ext: card.dataset.ext || "",
      bytes: Number(card.dataset.bytes) || 900000,
      isDir: card.dataset.dir === "1",
    });
    event.dataTransfer.setData("application/x-shredder-file", payload);
  });

  card.addEventListener("click", () => {
    pretend([
      {
        name: card.dataset.name,
        ext: card.dataset.ext || "",
        bytes: Number(card.dataset.bytes) || 900000,
        isDir: card.dataset.dir === "1",
      },
    ]);
  });
});

demoBatchBtn?.addEventListener("click", () => {
  pretend([
    { name: "2026_Q4_保密合同.pdf", ext: "pdf", bytes: 1420000 },
    { name: "十一月报销明细.xlsx", ext: "xlsx", bytes: 860000 },
    { name: "屏幕截图_1520.png", ext: "png", bytes: 3800000 },
    { name: "旧版设计稿_废弃", ext: "", isDir: true, bytes: 5200000 },
  ]);
});

// 纸张图鉴：18 种纸材，每次换 6 张
const GALLERY = [
  { name: "2026_Q4_保密合同.pdf", ext: "pdf", bytes: 1420000 },
  { name: "季度财报_终版.pdf", ext: "pdf", bytes: 2200000, snippet: "一、经营概况\n本季度营收同比增长 18.6%，毛利率提升 2.1 个百分点。\n二、费用情况\n销售费用率下降，研发投入持续加大。" },
  { name: "产品需求文档_v3.docx", ext: "docx", bytes: 640000, snippet: "背景\n用户希望在桌面上直接销毁文件，并获得真实的碎纸反馈。\n目标\n1. 拖入即碎\n2. 可从废纸篓恢复" },
  { name: "十一月报销明细.xlsx", ext: "xlsx", bytes: 860000, snippet: "日期,项目,金额\n11/02,打车,46\n11/05,午餐,38\n11/09,高铁,553\n11/16,住宿,420\n11/21,办公用品,129" },
  { name: "年终述职.pptx", ext: "pptx", bytes: 4800000 },
  { name: "屏幕截图_1520.png", ext: "png", bytes: 3800000 },
  { name: "团建花絮.mov", ext: "mov", bytes: 9800000 },
  { name: "深夜电台_EP12.mp3", ext: "mp3", bytes: 5400000 },
  { name: "系统备份_2019.dmg", ext: "dmg", bytes: 7200000 },
  { name: "旧版设计稿_废弃", ext: "", isDir: true, bytes: 5200000 },
  { name: "素材归档.zip", ext: "zip", bytes: 6600000 },
  { name: "首页改版_终稿.fig", ext: "fig", bytes: 3100000 },
  { name: "会议纪要.txt", ext: "txt", bytes: 12000, snippet: "周一例会\n- 碎纸动画再拟物一点\n- 满仓要能卡纸\n- 纸屑仓改成抽屉" },
  { name: "旅行日记.md", ext: "md", bytes: 8000, snippet: "10月3日 晴\n早上去了海边，风很大。\n晚上在小馆子吃了蟹黄面。" },
  { name: "matrix_payload.rs", ext: "rs", bytes: 102400, snippet: "fn purge_memory() {\n    let stream = 0x7F;\n    drop(stream);\n}" },
  { name: "便利店小票.pdf", ext: "pdf", bytes: 90000 },
  { name: "绝密_项目代号.pdf", ext: "pdf", bytes: 1300000 },
  { name: "virus_sample.exe", ext: "exe", bytes: 2600000 },
  { name: "README.md", ext: "md", bytes: 6000, snippet: "# 屏幕碎纸机\n把文件拖进屏幕边缘的碎纸机，\n安全放进系统废纸篓。\n## 特色\n- 拟物碎纸动画" },
  { name: "未知格式_数据.dat", ext: "dat", bytes: 420000 },
];
let galleryPage = 0;
document.querySelector("#demo-gallery")?.addEventListener("click", () => {
  const per = 6;
  const pages = Math.ceil(GALLERY.length / per);
  const batch = GALLERY.slice((galleryPage % pages) * per, (galleryPage % pages) * per + per);
  galleryPage += 1;
  pretend(batch, { rapid: false });
});

demoMatrixBtn?.addEventListener("click", () => {
  pretend([
    {
      name: "matrix_payload.rs",
      ext: "rs",
      bytes: 102400,
      snippet: "fn purge_memory() {\n    let stream = 0x7F;\n    drop(stream);\n}",
    },
  ]);
});

let preheating = false;

window.addEventListener("dragover", (event) => {
  if (!preview) return;
  event.preventDefault();
  machine.classList.add("drag-over");
  if (!shredding) {
    setOled("DROP READY", "松手开始销毁");
    if (!preheating) {
      preheating = true;
      if (!jam) sound.preheat(true);
    }
  }
});

function clearPreviewDrag() {
  machine.classList.remove("drag-over");
  preheating = false;
  sound.preheat(false);
  if (!shredding && !jam) setOled("STANDBY", summary);
}

window.addEventListener("dragleave", (event) => {
  if (!preview) return;
  if (event.relatedTarget === null) clearPreviewDrag();
});

window.addEventListener("dragend", () => {
  if (!preview) return;
  clearPreviewDrag();
});

window.addEventListener("drop", async (event) => {
  if (!preview) return;
  event.preventDefault();
  machine.classList.remove("drag-over");
  preheating = false;
  sound.preheat(false);

  const custom = event.dataTransfer.getData("application/x-shredder-file");
  if (custom) {
    try {
      pretend([JSON.parse(custom)]);
      return;
    } catch {
      /* ignore */
    }
  }

  const entries = [...(event.dataTransfer.items || [])].map((it) => it.webkitGetAsEntry?.() || null);
  const files = [...event.dataTransfer.files];
  if (!files.length) return;
  // 视觉最多播放前 8 张、撤销最多保留最后 6 张缩略图：其余文件不解码大图，防止一次拖入几十张原图撑爆内存
  const enriched = await Promise.all(
    files.map(async (file, i) => {
      const isDir = Boolean(entries[i]?.isDirectory);
      const ext = !isDir && file.name.includes(".") ? file.name.split(".").pop() : "";
      const wantPreview = !isDir && (i < 8 || i >= files.length - 6);
      const { thumbnail, snippet } = wantPreview ? await extractBrowserPreview(file) : { thumbnail: null, snippet: null };
      return {
        name: file.name,
        ext,
        bytes: file.size,
        isDir,
        thumbnail,
        snippet,
      };
    }),
  );
  pretend(enriched);
});

// ================================
// Tauri 桌面端启动与联动
// ================================

async function boot() {
  desktop = await connectDesktop();
  if (!desktop) return;
  // 诊断日志接到 diag.log，并记下这次启动的环境
  if (desktop.diagAppend) {
    attachDiagSink((lines) => desktop.diagAppend(lines));
    const version = (await desktop.appVersion?.().catch(() => "")) ?? "";
    const cur = current();
    diag("boot", {
      version,
      ua: navigator.userAgent,
      screen: `${screen.width}x${screen.height}`,
      skin: cur.skin?.id,
      motion: cur.motion?.id,
      ...envSnapshot(),
    });
  }
  // 上次留下的撤销记录：告诉后端哪些还有效（倒过纸屑 / 过期的那些它就删掉）
  desktop.undoKeep?.(undoIds(undoStack));
  syncUndoMenu(); // 托盘「撤销」：上次没撤销的还能撤销，就不要灰着
  // 又打开了一次（双击了两次 / 开机启动后又手动开）：只有这一个在跑，把机身滑出来让用户看到
  await desktop.onSecondInstance?.(() => {
    window.dispatchEvent(new Event("shredder-wake"));
    holdUntil = Math.max(holdUntil, Date.now() + 2600);
    machine.classList.add("open");
    if (!shredding && !jam) setOled("HELLO", "已经在运行 · 就在屏幕右边");
    haptic(1);
  });
  syncPanelWidth();
  passThrough = true;
  await desktop.setPassThrough(true);

  await desktop.onDrag((payload) => {
    if (payload.type === "enter" || payload.type === "over") {
      window.dispatchEvent(new Event("shredder-wake"));
      holdUntil = Date.now() + 900;
      machine.classList.add("open", "drag-over");
      if (!shredding) {
        setOled("DROP READY", "松手，安全放入废纸篓");
        if (!preheating) {
          preheating = true;
          if (!jam) sound.preheat(true);
        }
      }
    }
    if (payload.type === "drop") {
      machine.classList.remove("drag-over");
      preheating = false;
      sound.preheat(false);
      const paths = payload.paths || [];
      enqueue(() => shredPaths(paths));
    }
    if (payload.type === "leave") {
      machine.classList.remove("drag-over");
      preheating = false;
      sound.preheat(false);
      if (!shredding) setOled("STANDBY", summary);
    }
  });

  const wakeFromMenu = () => {
    window.dispatchEvent(new Event("shredder-wake"));
    passThrough = null; // 让下一次 syncChrome 强制重新同步穿透状态
  };
  await desktop.onMenu("menu-dump", async () => {
    wakeFromMenu();
    await ensureOut();
    dumpBtn.click();
  });
  await desktop.onMenu("menu-undo", () => {
    wakeFromMenu();
    requestUndo("menu");
  });
  await desktop.onMenu("menu-reset-count", async () => {
    wakeFromMenu();
    await ensureOut(2200);
    resetCounter();
  });
  await desktop.onMenu("menu-perf", () => {
    wakeFromMenu();
    togglePerfHud();
  });
  await desktop.onUpdate?.((st) => handleUpdate(st));
  desktop.installLocationIssue?.().then((msg) => {
    if (!msg) return;
    setTimeout(() => {
      machine.classList.add("open", "error");
      // 点屏幕：打开「应用程序」文件夹（从 dmg 里打开的，顺便在 Finder 里选中 dmg 里的 App）
      setOled("MOVE ME", "先拖进「应用程序」· 点屏幕打开", { id: "move", tap: () => desktop.revealInstallTarget?.() });
      holdUntil = Date.now() + 8000;
      setTimeout(() => machine.classList.remove("error"), 8000);
    }, 2600);
  });
  // 第一次启动时默认打开了「开机时自动启动」：说一声在哪里关（只说这一次）。
  // 放在 7 秒后：别和刚启动时的其他提示（MOVE ME 等）抢屏幕
  desktop.takeAutostartNotice?.().then(async (on) => {
    if (!on) return;
    // macOS 13+ / Windows 能直接打开系统的开机启动设置；macOS 11/12 那里看不到它，只说托盘里能关
    const canOpen = await desktop.canOpenLoginItems?.().catch(() => false);
    setTimeout(() => {
      if (shredding || jam) return;
      machine.classList.add("open");
      holdUntil = Math.max(holdUntil, Date.now() + 5000);
      if (canOpen) {
        setOled("AUTO START", "已设为开机启动 · 点屏幕打开设置", { id: "autostart", tap: () => desktop.openLoginItems?.() });
      } else {
        setOled("AUTO START", "已设为开机启动 · 托盘里可以关");
      }
    }, 7000);
  });
  await desktop.onPour?.((kind) => pourDispatch(kind));
  await desktop.onMenu("menu-theme", async () => {
    wakeFromMenu();
    await ensureOut(2200);
    cycleTheme();
  });
  // 只有拖进机身的文件才碎纸。以前在 Finder 里 ⌘⌫ 删除也会碎（要「完全磁盘访问」权限），
  // 但卸载工具删一个 App 就往废纸篓里倒上百个文件，每个都碎一遍，体验很差，整个功能去掉了

  // 在系统设置里开 / 关了辅助功能（Rust 那边 15 秒看一眼、倒纸屑时也看，变了才发）：不用重启就生效
  await desktop.onPermissions?.((st) => {
    if (st?.axChanged) {
      clearTapAction("ax");
      if (st.accessibility) {
        // 下次倒纸屑就是精确对准了；如果以后权限又没了（ad-hoc 签名的版本更新后），再提示一次
        pourHinted = false;
        if (!shredding && !jam) {
          machine.classList.add("open");
          holdUntil = Math.max(holdUntil, Date.now() + 2600);
          setOled("TRASH ✓", "辅助功能已开启 · 纸屑会精确飞进废纸篓");
          haptic(2);
        }
      }
    }
  });

  // 指针检测（后台常驻最主要的开销）：
  // - 机身展开 / 鼠标在右侧边缘区域 / 正在碎纸：60ms 一次，跟手
  // - 收着且鼠标远离边缘超过 1 秒：睡眠。Rust 那边有个很轻的原生线程盯着鼠标，
  //   一进入边缘区域就发 pointer-wake 叫醒这里（不经过网页，不占 JS）。
  //   万一没叫醒（旧版后端），睡眠时也会 1.5 秒自己醒一次看看。
  // - 鼠标静止且不需要改变展开态时，跳过 getBoundingClientRect() 布局计算
  let lastPtrX = -9999;
  let lastPtrY = -9999;
  let lastOpenState = false;
  let pollTimer = 0;
  let farSince = 0;
  let sleeping = false;
  let sentZone = 0;
  const canWake = typeof desktop.onPointerWake === "function";

  let slideUntil = 0;
  let wasOpenObserved = machine.classList.contains("open");
  const schedulePoll = (ms) => {
    clearTimeout(pollTimer);
    pollTimer = window.setTimeout(pollPointer, ms);
  };
  const wakePoll = () => {
    farSince = 0;
    if (!sleeping) return;
    sleeping = false;
    desktop.setEdgeWatch?.(false);
    schedulePoll(0);
  };
  if (canWake) await desktop.onPointerWake(wakePoll);
  window.addEventListener("shredder-wake", wakePoll);
  // 任何途径（首次启动提示、后台发现更新、辅助功能引导、托盘菜单、侧耳悬停）只要让机身进入 .open，
  // 立即唤醒指针检测并在 520ms 滑出动画期内持续复核命中，避免睡眠态或动画中途停住鼠标导致按键点击穿透
  const openObserver = new MutationObserver(() => {
    const isOpenNow = machine.classList.contains("open");
    const justOpened = isOpenNow && !wasOpenObserved;
    wasOpenObserved = isOpenNow;
    if (justOpened) {
      slideUntil = performance.now() + 520;
      passThrough = null;
      farSince = 0;
      if (sleeping) wakePoll();
      else schedulePoll(0);
    }
  });
  openObserver.observe(machine, { attributes: true, attributeFilter: ["class"] });

  async function pollPointer() {
    let nextDelay = 220;
    try {
      const zone = Math.round(170 * Math.max(1, uiScale));
      if (canWake && zone !== sentZone) {
        sentZone = zone;
        desktop.setWakeZone?.(zone);
      }
      const point = await desktop.pointer();
      const moved = Math.abs(point.x - lastPtrX) > 0.5 || Math.abs(point.y - lastPtrY) > 0.5;
      const nowOpen = machine.classList.contains("open");
      const slidingOut = nowOpen && performance.now() < slideUntil;
      const needCheck =
        moved ||
        slidingOut ||
        passThrough === null ||
        earHoverAt > 0 ||
        nowOpen !== lastOpenState ||
        (nowOpen && !wantsOpen());

      if (needCheck) {
        lastPtrX = point.x;
        lastPtrY = point.y;
        await syncChrome(point.x, point.y);
        lastOpenState = machine.classList.contains("open");
      }

      const winW = window.innerWidth || BASE_PANEL_WIDTH;
      const winH = window.innerHeight || 800;
      const nearEdge = point.x >= winW - zone && point.x <= winW + 4 && point.y >= -30 && point.y <= winH + 30;
      const busy = lastOpenState || nearEdge || shredding || rewinding || resizing || draggingPos || !!pourSession;
      if (busy) {
        nextDelay = 60;
        farSince = 0;
        if (sleeping) {
          sleeping = false;
          desktop.setEdgeWatch?.(false);
        }
      } else if (canWake) {
        farSince ||= performance.now();
        if (performance.now() - farSince > 1000) {
          if (!sleeping) desktop.setEdgeWatch?.(true); // 交给原生线程盯着
          sleeping = true;
          nextDelay = 15000;
        }
      }
    } catch (error) {
      console.error(error);
      nextDelay = 400;
    }
    schedulePoll(nextDelay);
  }

  pollPointer();

  // 降频窗口贴边校准（15 秒一次，大幅减少主线程唤醒）
  window.setInterval(() => {
    desktop.pin().catch(() => {});
  }, 15000);

  // 开发版自测（SHREDDER_SELFTEST=<文件夹> 启动才有文件；发布版永远是空的）
  desktop.selftestFiles?.().then(async (files) => {
    if (!files?.length) return;
    const opts = String((await desktop.selftestOpts?.()) || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    runSelftest(files, opts);
  });
}

// ================================
// 开发版自测：不用人拖文件，按顺序走一遍
//   1. 一张一张碎前 2 个文件 → 2. 倒一次纸屑 → 3. 剩下的连着丢进来（看连续碎纸卡不卡）
// 每一步都写进诊断日志（ev: selftest），feed / pour 等原有记录照常写
// 用的是真的碎纸流程：文件真的进废纸篓，所以只能拿测试用的临时文件来跑
//
// 实验开关（SHREDDER_SELFTEST_OPTS，逗号分隔），用来找连续碎纸卡在哪：
//   rapidonly 跳过 1、2，全部连着碎   noblur 纸堆投影不用真模糊   noair 空中的纸屑不画
//   nofx 关掉页面上所有 CSS 动画 / 滤镜 / 阴影（机身抖动、发光等）
// ================================
async function runSelftest(files, opts = []) {
  const t0 = Date.now();
  const has = (k) => opts.includes(k);
  const step = (name, extra = {}) => diag("selftest", { step: name, ms: Date.now() - t0, opts: opts.join(","), ...extra });
  engine.setDebug?.({ noBlur: has("noblur"), noAir: has("noair"), noLean: has("nolean") });
  if (has("nofx")) {
    const st = document.createElement("style");
    st.textContent =
      "*,*::before,*::after{animation:none!important;filter:none!important;backdrop-filter:none!important;" +
      "-webkit-backdrop-filter:none!important;box-shadow:none!important;text-shadow:none!important}";
    document.head.appendChild(st);
  }
  step("start", { files: files.length });
  await wait(3000); // 等启动时的提示过去

  // 连续倒纸屑压测模式（SHREDDER_SELFTEST_OPTS=pourstress）：
  // 用模拟碎纸填仓 + 真实桌面倒纸屑链路，连续跑 24 次，覆盖冷启动建窗、连续快倒、机身移动/缩放、
  // 等待 >45 秒触发倒纸屑窗销毁再重建、切换 Dock 自动隐藏与还原，记录每一步定位与动画结果。
  if (has("pourstress")) {
    const waitPourIdle = async (maxMs = 7000) => {
      const end = Date.now() + maxMs;
      while (pourSession && Date.now() < end) await wait(80);
    };
    const doOnePour = async (idx, tag, { quick = false } = {}) => {
      await enqueue(() =>
        runReports([{ name: `stress-${idx}.txt`, ext: "txt", bytes: 512, isDir: false, trashed: true }], { simulated: true }),
      );
      await wait(quick ? 250 : 650);
      await ensureOut();
      step("pour-trigger", { idx, tag });
      dumpBtn.click();
      if (!quick) {
        await waitPourIdle(7000);
        await wait(250);
      } else {
        // 刻意在上一轮即将结束时再触发下一轮，压测 pour_done / pour_reveal 竞态
        await waitPourIdle(7000);
        await wait(20);
      }
    };
    const savedRatio = dockRatio;
    const savedScale = uiScale;
    let idx = 0;

    // 阶段 A：冷建窗 + 连续正常/紧贴结束连倒（6 次）
    step("phase-a");
    for (let i = 0; i < 6; i += 1) {
      await doOnePour(++idx, i === 0 ? "cold" : i >= 3 ? "tight" : "warm", { quick: i >= 3 });
    }

    // 阶段 B：移动机身位置 + 改缩放（6 次）
    step("phase-b-move");
    const moves = [
      { r: 0.14, s: 1.0, tag: "move-top" },
      { r: 0.5, s: 1.0, tag: "move-mid" },
      { r: 0.84, s: 1.0, tag: "move-bot" },
      { r: 0.45, s: 1.3, tag: "scale-1.3" },
      { r: 0.72, s: 0.8, tag: "scale-0.8" },
      { r: savedRatio, s: savedScale, tag: "move-restore" },
    ];
    for (const m of moves) {
      applyUiScale(m.s);
      applyDockRatio(m.r);
      await wait(350);
      await doOnePour(++idx, m.tag);
    }

    // 阶段 C：闲置 48 秒触发 pour_done 销毁倒纸屑窗口，再重建倒 4 次
    step("phase-c-wait48s");
    await wait(48000);
    for (let i = 0; i < 4; i += 1) {
      await doOnePour(++idx, i === 0 ? "post-48s-rebuild" : "post-48s-warm");
    }

    // 阶段 D：配合外部脚本切换 Dock 自动隐藏（开 4 次 → 还原 4 次）
    step("phase-d-autohide-on");
    await wait(5000);
    for (let i = 0; i < 4; i += 1) {
      await doOnePour(++idx, `autohide-on-${i + 1}`);
    }
    step("phase-d-autohide-off");
    await wait(5000);
    for (let i = 0; i < 4; i += 1) {
      await doOnePour(++idx, `autohide-off-${i + 1}`);
    }

    applyUiScale(savedScale);
    applyDockRatio(savedRatio);
    await waitPourIdle(7000);
    step("done", { totalPours: idx });
    return;
  }

  const single = has("rapidonly") ? [] : files.slice(0, 2);
  const rapid = has("rapidonly") ? files : files.slice(2);
  for (const path of single) {
    await enqueue(() => shredPaths([path]));
    await wait(1500);
  }
  if (single.length) {
    step("single-done", { n: single.length });

    await wait(2500);
    await ensureOut();
    dumpBtn.click();
    await wait(12000); // 倒纸屑动画 + 超时兜底最多 6.6 秒，留足
    step("pour-done", { session: !!pourSession });
  }

  // 连着碎的这一段同时量两样东西：
  //   画面帧间隔（requestAnimationFrame）——用户看到的卡不卡
  //   主线程延迟（每 16ms 的定时器晚到多久）——网页脚本有没有被堵住
  // 帧慢但主线程不堵 = 时间花在画到屏幕上（浏览器的绘制 / 合成），不是 JS
  const meter = startFrameMeter();
  for (const path of rapid) {
    enqueue(() => shredPaths([path]));
    await wait(300); // 差不多是人一个接一个拖进来的速度
  }
  await queue;
  const shredStats = meter.stop();
  await wait(5000); // 等最后一批纸条落完
  step("rapid-done", {
    n: rapid.length,
    inBin: engine.count,
    fill: Math.round(engine.fillRatio * 100),
    focus: document.hasFocus(),
    ...shredStats,
  });
  step("done");
}

// 自测用的帧率 / 主线程延迟计。只在自测时跑
function startFrameMeter() {
  const gaps = [];
  const lags = [];
  let last = 0;
  let raf = 0;
  let running = true;
  const onFrame = (now) => {
    if (!running) return;
    if (last) gaps.push(now - last);
    last = now;
    raf = requestAnimationFrame(onFrame);
  };
  raf = requestAnimationFrame(onFrame);
  let expect = performance.now() + 16;
  const timer = setInterval(() => {
    const now = performance.now();
    lags.push(Math.max(0, now - expect));
    expect = now + 16;
  }, 16);
  const t0 = performance.now();
  return {
    stop() {
      running = false;
      cancelAnimationFrame(raf);
      clearInterval(timer);
      const secs = (performance.now() - t0) / 1000;
      const q = (arr, p) => {
        if (!arr.length) return 0;
        const s = [...arr].sort((a, b) => a - b);
        return Math.round(s[Math.min(s.length - 1, Math.floor(p * s.length))] * 10) / 10;
      };
      return {
        secs: Math.round(secs * 10) / 10,
        fps: Math.round((gaps.length / Math.max(0.1, secs)) * 10) / 10,
        gapP50: q(gaps, 0.5),
        gapP95: q(gaps, 0.95),
        gapMax: q(gaps, 1),
        slow: gaps.filter((g) => g > 34).length, // 超过 34ms 的帧（肉眼明显卡）
        lagP95: q(lags, 0.95),
        lagMax: q(lags, 1),
      };
    },
  };
}

boot();
