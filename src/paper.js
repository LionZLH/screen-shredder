// 文件 → 纸张种类（决定纸材、颜色、碎纸声音和手感）。
// 规则全部来自当前纸张包 src/packs/sheets/<id>/sheets.json，见 docs/SHEETS.md。

import { current } from "./packs/index.js";

const FALLBACK = {
  kind: "generic",
  frame: null,
  tone: "#f2f3f6",
  ink: "#2a2d33",
  accent: "#6b7280",
  speed: 1,
  motor: 56,
  bite: 760,
  strips: 16,
  tall: 1,
  sway: 1,
};

// 每个包的匹配规则只编译一次
const compiled = new WeakMap();
function rulesOf(pack) {
  let c = compiled.get(pack);
  if (c) return c;
  c = {
    codeExts: new Set((pack.matrix?.exts || []).map((s) => String(s).toLowerCase())),
    matrixNames: (pack.matrix?.names || []).map((s) => String(s).toLowerCase()),
    docKinds: new Set(pack.docKinds || []),
    nameRules: (pack.nameRules || [])
      .map((r) => {
        try {
          return { ...r, re: new RegExp(r.pattern, r.flags ?? "i") };
        } catch {
          console.warn("[sheets] 文件名规则写错了：", r);
          return null;
        }
      })
      .filter(Boolean),
  };
  compiled.set(pack, c);
  return c;
}

function kindOf(pack, key) {
  const k = key && pack.kinds?.[key];
  return k ? { ...FALLBACK, ...k, kind: key } : null;
}

export function paperFor(item) {
  const pack = current().sheets;
  if (!pack) return FALLBACK;
  const R = rulesOf(pack);
  const get = (key) => kindOf(pack, key) || kindOf(pack, pack.defaultKind) || FALLBACK;
  if (item.isDir) return get(pack.folderKind || "folder");
  const ext = (item.ext || "").toLowerCase();
  const name = (item.name || "").toLowerCase();

  // 高优先级全局文件名规则（any: true，例如 virus / 病毒 / backup / 备份），优先于扩展名彩蛋
  for (const rule of R.nameRules) {
    if (rule.any && rule.re.test(name)) {
      const paper = get(rule.kind);
      const accent = pack.accents?.[ext];
      return accent ? { ...paper, accent: accent[0], ink: accent[1] } : paper;
    }
  }

  // 彩蛋：黑客帝国幽绿代码雨（代码文件，或文件名带 matrix / hack / cyber）
  if (pack.matrix?.kind && (R.codeExts.has(ext) || R.matrixNames.some((n) => name.includes(n)))) {
    return get(pack.matrix.kind);
  }

  let base = pack.ext?.[ext] || pack.defaultKind || "generic"; // 没见过的扩展名：通用文件卡
  for (const rule of R.nameRules) {
    if (!rule.any && R.docKinds.has(base) && rule.re.test(name)) {
      base = rule.kind;
      break;
    }
  }
  const paper = get(base);
  const accent = pack.accents?.[ext];
  if (!accent) return paper;
  return { ...paper, accent: accent[0], ink: accent[1] };
}
