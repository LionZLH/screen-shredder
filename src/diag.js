// 诊断日志：排查「碎纸效果不显示」用。
// 只在碎纸、网页可见性变化这些时刻记一笔，没有定时器、没有轮询（不破坏后台常驻的性能约定）。
// - 网页里：最近 60 条存在 localStorage「shredder-diag」，预览页控制台里 __shredderDiag() 可以看
// - 桌面版：同时追加到 App 日志目录的 diag.log（托盘菜单「打开诊断日志」能找到它）

const KEY = "shredder-diag";
const MAX = 60;

let sink = null; // 桌面版：把一行写进 diag.log
let pending = [];
let flushTimer = 0;

function load() {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) || "[]");
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

const ring = load();

function stamp() {
  const d = new Date();
  const p = (n, w = 2) => String(n).padStart(w, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
}

function flush() {
  flushTimer = 0;
  try {
    localStorage.setItem(KEY, JSON.stringify(ring.slice(-MAX)));
  } catch {
    /* 存不下就算了 */
  }
  if (sink && pending.length) {
    const lines = pending;
    pending = [];
    sink(lines).catch(() => {});
  }
}

// 当前网页环境：每条碎纸记录都带上，方便对比「出效果」和「没出效果」那次有什么不同
export function envSnapshot() {
  const mq = (q) => {
    try {
      return window.matchMedia(q).matches;
    } catch {
      return null;
    }
  };
  return {
    vis: document.visibilityState,
    focus: typeof document.hasFocus === "function" ? document.hasFocus() : null,
    reduce: mq("(prefers-reduced-motion: reduce)"),
    dpr: Math.round((window.devicePixelRatio || 1) * 100) / 100,
    win: `${window.innerWidth}x${window.innerHeight}`,
  };
}

export function diag(ev, data = {}) {
  // at：Unix 毫秒，和 Rust 那边（src:"native"）的记录对得上先后
  const rec = { t: stamp(), at: Date.now(), ev, ...data };
  ring.push(rec);
  if (ring.length > MAX) ring.splice(0, ring.length - MAX);
  pending.push(JSON.stringify(rec));
  // 还没接上 diag.log（预览页 / 刚启动）：最多攒 MAX 条
  if (!sink && pending.length > MAX) pending.splice(0, pending.length - MAX);
  // 合并成一次写入：碎一批纸只写一次盘
  if (!flushTimer) flushTimer = setTimeout(flush, 400);
}

// 桌面版启动后接上 diag.log：只补写这次启动、接上之前记的那几条。
// localStorage 里上次留下的记录早就写进 diag.log 了，不要再写（以前每次启动都整段重写一遍，日志里全是重复）
export function attachDiagSink(fn) {
  sink = fn;
  flush();
}

// 网页从「看得见」变成「看不见」时，requestAnimationFrame 会停掉，碎纸动画就画不出来。
// 这里只记变化（事件驱动），用来对照碎纸记录里 frames 很少的那几次。
document.addEventListener("visibilitychange", () => {
  diag("visibility", { vis: document.visibilityState });
});

if (typeof window !== "undefined") {
  window.__shredderDiag = () => {
    console.table(ring);
    return ring.slice();
  };
}
