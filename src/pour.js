// 倒纸屑窗口：覆盖整块屏幕、鼠标穿透的透明窗口，只负责画纸屑飞进 Dock 废纸篓
//
// 每个请求带 reqId。开画之前先去 Rust 那边“接手”（pour_accept）：主窗口等太久、已经抢先取消（pour_cancel）
// 的话就不画 —— 先到先得，只会有一边演（以前两边各看各的表，主窗口在仓里倒的同时这边也在画）。
// 给主窗口回：
//   shown:<id>  这批纸屑已经画上第一帧（主窗口可以把它们从纸屑仓里拿走）
//   end:<id>    这批所在的那一轮动画全部结束
//   skip:<id>   没播（图片坏了、被取消了……）：主窗口自己处理这批纸屑
// 以及音效用的 pop / impact / gulp / shrink。
// 动画还没结束时又来一批：直接并进正在吸的这一轮。
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { preparePour, startPour } from "./pour-anim.js";

const canvas = document.getElementById("pour");
const signal = (kind) => invoke("pour_signal", { kind }).catch(() => {});
// 诊断：写进主程序的 diag.log（src:"pour"）
const diag = (ev, data = {}) =>
  invoke("diag_append", { lines: [JSON.stringify({ ev, src: "pour", at: Date.now(), ...data })] }).catch(() => {});
// 这个窗口是不是刚建出来（闲置 45 秒会被销毁，下次要重建：建窗口 + 加载页面要时间）
const bornAt = Date.now();

let current = null; // 正在播的那一轮
let running = 0;
let inbox = Promise.resolve();

function idle() {
  if (running === 0) invoke("pour_done").catch(() => {});
}

// 这一批不画：告诉主窗口自己处理
function skip(id, info, reason, extra = {}) {
  diag("pour-skip", { ...info, reason, ...extra });
  signal(`skip:${id}`);
  idle();
}

async function handle(payload) {
  if (!payload) return;
  const id = payload.reqId ?? "";
  const gotAt = Date.now();
  // waitMs：主窗口发出后多久才到这里（建窗口、加载页面、传图片都算在里面）
  const base = { id, waitMs: payload.sentAt ? gotAt - payload.sentAt : null, winAgeMs: gotAt - bornAt };
  let prep = null;
  let prepError = "";
  try {
    prep = await preparePour(payload);
  } catch (err) {
    prepError = String(err);
    console.error(err);
  }
  base.prepMs = Date.now() - gotAt;
  if (!prep) {
    skip(id, base, "prep-failed", { error: prepError });
    return;
  }
  // 接手：抢不到说明主窗口等不及、已经自己在仓里倒了，别再画一遍
  const accepted = await invoke("pour_accept", { id }).catch(() => false);
  if (!accepted) {
    skip(id, base, "cancelled");
    return;
  }
  const acceptAt = Date.now();
  let framed = false;
  const onShown = () => {
    signal(`shown:${id}`);
    if (framed) return;
    framed = true;
    // 接手到画出第一帧用了多久（主窗口那边“等不到第一帧”时看这个）
    diag("pour-frame", { id, ms: Date.now() - acceptAt });
  };

  const info = {
    ...base,
    exact: !!payload.exact,
    hidden: !!payload.hidden,
    virtual: !!payload.virtual,
    side: payload.side,
    from: payload.from,
    to: payload.to,
    hasIcon: !!prep.icon, // 没图标 = 不画“废纸篓放大、吞纸”
    items: payload.items?.length ?? 0,
    view: `${window.innerWidth}x${window.innerHeight}`,
    expView: payload.screen ? `${Math.round(payload.screen.w)}x${Math.round(payload.screen.h)}` : null,
    winPos: [window.screenX, window.screenY],
    dpr: window.devicePixelRatio || 1,
    vis: document.visibilityState,
  };
  if (current && current.add(payload, prep, onShown)) {
    current.ids.push(id);
    diag("pour-run", { ...info, merged: true });
    return;
  }

  const ctl = startPour(canvas, payload, prep, {
    shown: onShown,
    pop: () => signal("pop"),
    impact: () => signal("impact"),
    gulp: () => signal("gulp"),
    shrink: () => signal("shrink"),
  });
  if (!ctl) {
    skip(id, info, "start-failed");
    return;
  }
  diag("pour-run", { ...info, merged: false });
  // 上一轮结束时可能刚把窗口藏起来：重新亮出来
  invoke("pour_reveal").catch(() => {});
  ctl.ids = [id];
  current = ctl;
  running += 1;
  ctl.done
    .catch((err) => console.error(err))
    .finally(() => {
      for (const i of ctl.ids) signal(`end:${i}`);
      if (current === ctl) current = null;
      running -= 1;
      idle();
    });
}

// 一个一个接（加载图片要时间，别让两批交错）；但不等动画播完
function enqueue(payload) {
  inbox = inbox.then(() => handle(payload)).catch((err) => console.error(err));
}

listen("pour-start", (event) => enqueue(event.payload));
invoke("pour_pending")
  .then((list) => {
    for (const p of Array.isArray(list) ? list : list ? [list] : []) enqueue(p);
  })
  .catch(() => {});
