// 主题包系统
//
// 四层各自独立，可以自由搭配；主题 = 一份默认搭配：
//   皮肤 skins/<id>/skin.json      外观、素材、零件位置、纸屑仓尺寸
//   音效 sounds/<id>/sounds.json   每个声音事件的音量 / 静音 / 换成音频文件
//   动效 motion/<id>/motion.json   手感参数（放大倍数、弹性、吸力、飘落……）
//   纸张 sheets/<id>/sheets.json   每类文件长什么样的纸、版式、匹配规则
//   主题 themes/<id>/theme.json    { skin, sound, motion, sheets }
//
// 新建一个包 = 新建一个文件夹（文件夹名就是 id），放进清单和素材，自动出现在搭配面板里。
// 文件夹名以 _ 开头（比如 _template）的不会被加载。详见 docs/THEMES.md。

import { mergeMotion } from "./motion-defaults.js";

const JSON_FILES = import.meta.glob(["./*/*/*.json", "!./*/_*/**"], { eager: true, import: "default" });
const ASSET_FILES = import.meta.glob(
  ["./*/*/**/*.{png,webp,jpg,jpeg,gif,svg,mp3,wav,ogg,m4a,aac}", "!./*/_*/**"],
  {
    eager: true,
    query: "?url",
    import: "default",
  },
);

export const LAYERS = ["skin", "sound", "motion", "sheets"];
export const LAYER_NAMES = { theme: "主题", skin: "皮肤", sound: "音效", motion: "动效", sheets: "纸张" };
const DIRS = { theme: "themes", skin: "skins", sound: "sounds", motion: "motion", sheets: "sheets" };
const MANIFEST = { theme: "theme.json", skin: "skin.json", sound: "sounds.json", motion: "motion.json", sheets: "sheets.json" };

export function assetUrl(dir, id, name) {
  if (!name) return "";
  if (/^(data:|https?:|blob:)/.test(name)) return name;
  return ASSET_FILES[`./${dir}/${id}/${name}`] || "";
}

function collect(layer) {
  const dir = DIRS[layer];
  const file = MANIFEST[layer];
  const list = [];
  for (const [path, data] of Object.entries(JSON_FILES)) {
    const m = path.match(/^\.\/([^/]+)\/([^/]+)\/([^/]+)$/);
    if (!m || m[1] !== dir || m[3] !== file) continue;
    const id = m[2];
    if (id.startsWith("_")) continue; // 模板
    if (!data || typeof data !== "object") continue;
    list.push({ ...data, id, layer, url: (name) => assetUrl(dir, id, name) });
  }
  return list.sort((a, b) => (a.order ?? 100) - (b.order ?? 100) || a.id.localeCompare(b.id));
}

const PACKS = {
  theme: collect("theme"),
  skin: collect("skin"),
  sound: collect("sound"),
  motion: collect("motion"),
  sheets: collect("sheets"),
};
for (const m of PACKS.motion) m.resolved = mergeMotion(m);

export function available(layer) {
  return PACKS[layer] || [];
}

function byId(layer, id) {
  return (PACKS[layer] || []).find((p) => p.id === id) || null;
}

// ---------- 当前选择：{ theme, over: { skin?, sound?, motion?, sheets? } } ----------
const STORE = "shredder-mix";
const listeners = new Set();

function load() {
  try {
    const s = JSON.parse(localStorage.getItem(STORE) || "null");
    if (s && typeof s.theme === "string") return { theme: s.theme, over: s.over && typeof s.over === "object" ? s.over : {} };
  } catch {
    /* 坏数据就重来 */
  }
  // 旧版本只存了皮肤：找用这个皮肤的主题（旧版 white / braun 迁移到象牙白 ivory）
  const old = localStorage.getItem("shredder-skin");
  const oldSkin = old === "white" || old === "braun" ? "ivory" : old ? "dark" : null;
  const t = (oldSkin && PACKS.theme.find((x) => x.skin === oldSkin)) || PACKS.theme[0];
  return { theme: t?.id || "", over: {} };
}

let state = load();

function save() {
  try {
    localStorage.setItem(STORE, JSON.stringify(state));
  } catch {
    /* 存不了就算了 */
  }
}

function emit(reason) {
  const cur = current();
  for (const fn of listeners) {
    try {
      fn(cur, reason);
    } catch (err) {
      console.error(err);
    }
  }
}

export function current() {
  const theme = byId("theme", state.theme) || PACKS.theme[0] || { id: "", name: "默认" };
  const pick = (layer) => byId(layer, state.over[layer]) || byId(layer, theme[layer]) || PACKS[layer][0] || null;
  const skin = pick("skin");
  const sound = pick("sound");
  const motion = pick("motion");
  const sheets = pick("sheets");
  const custom = LAYERS.some((l) => {
    const p = { skin, sound, motion, sheets }[l];
    return p && theme[l] && p.id !== theme[l];
  });
  return {
    theme,
    skin,
    sound,
    motion,
    sheets,
    motionParams: motion?.resolved || mergeMotion(null),
    custom,
  };
}

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function selectTheme(id) {
  if (!byId("theme", id)) return;
  state = { theme: id, over: {} };
  save();
  emit("theme");
}

export function setLayer(layer, id) {
  if (!LAYERS.includes(layer) || !byId(layer, id)) return;
  const theme = byId("theme", state.theme);
  const over = { ...state.over };
  if (theme && theme[layer] === id) delete over[layer];
  else over[layer] = id;
  state = { ...state, over };
  save();
  emit(layer);
}

// 在某一层里切到上一个 / 下一个（layer 可以是 "theme"）
export function cycle(layer, dir = 1) {
  const list = layer === "theme" ? PACKS.theme : PACKS[layer];
  if (!list?.length) return;
  const cur = current();
  const id = layer === "theme" ? cur.theme.id : cur[layer]?.id;
  const i = Math.max(0, list.findIndex((p) => p.id === id));
  const next = list[(i + dir + list.length) % list.length];
  if (layer === "theme") selectTheme(next.id);
  else setLayer(layer, next.id);
}

export function resetToTheme() {
  state = { ...state, over: {} };
  save();
  emit("reset");
}
