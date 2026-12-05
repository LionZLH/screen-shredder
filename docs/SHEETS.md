# 纸张包（sheets）

位置：`src/packs/sheets/<id>/sheets.json` + 同目录的纸材图片。现在只有 `classic`（20 种纸）。

一个纸张包决定三件事：

1. **哪个文件用哪种纸**：按扩展名，再按文件名关键词。
2. **每种纸的手感和声音**：颜色、碎纸速度、电机声。
3. **每种纸长什么样**：纸材图片，文件名、内容、缩略图画在纸上的哪个位置。

整张纸先画在一块画布上，碎纸条直接从这张画布切出来，所以纸条上的图案和纸完全一样。

## 一、纸材图片

- **透明背景** PNG 或 WebP，纸张外面全透明（纸张的轮廓就是图的不透明区域）。
- 长边 ≤ 900px 就够（显示时最高 212px），WebP 质量 85 左右。原图放别处，只把压缩好的放进包里。
- 需要代码写字的地方**留空**，或者画成灰色占位线（代码可以用旁边干净的纸面把占位线盖掉，见 `titleErase`）。
- 拍立得、胶片这种「中间放照片」的，照片窗口要**挖空成透明**。

## 二、sheets.json 结构

```jsonc
{
  "name": "经典纸张",
  "size": { "area": 36000, "maxW": 250, "maxH": 212 },   // 每张纸显示面积大致相同，再限制最宽最高（px）
  "defaultKind": "generic",      // 不认识的扩展名用哪种
  "folderKind": "folder",        // 文件夹用哪种
  "matrix": { "kind": "matrix", "exts": ["rs", "py", "js"], "names": ["matrix", "hack", "cyber"] },  // 代码雨彩蛋
  "ext": { "pdf": "pdf", "docx": "word", "xlsx": "grid" },   // 扩展名 → 种类
  "docKinds": ["pdf", "word", "notes", "generic", "markdown"],
  "nameRules": [                 // 文件名关键词 → 换成更有戏的种类，从上往下第一个命中的生效
    { "kind": "contract", "pattern": "contract|合同|协议", "flags": "i" },   // 只对 docKinds 里的种类生效
    { "kind": "warning", "any": true, "pattern": "virus|病毒", "flags": "i" } // any: 任何种类都换
  ],
  "accents": { "fig": ["#f24e1e", "#8a2a10"] },   // 某些扩展名单独换强调色 [accent, ink]
  "kinds": {                     // 种类：用哪张纸 + 手感
    "pdf": { "frame": "pdf", "tone": "#f6e7e2", "ink": "#6d3029", "accent": "#c4473c",
             "speed": 1, "motor": 56, "bite": 760, "strips": 16, "tall": 1, "sway": 1 }
  },
  "frames": {                    // 纸材：图片 + 版式
    "pdf": { "file": "frame-pdf.webp", "size": [688, 900], "title": { ... }, "snippet": { ... }, "print": { ... } }
  }
}
```

### kinds（种类）字段

| 字段 | 说明 |
| :--- | :--- |
| `frame` | 用 `frames` 里哪张纸 |
| `tone` / `ink` / `accent` | 纸色、墨色、强调色（代码雨彩蛋、焚毁等用） |
| `speed` | 碎纸速度倍数（大 = 慢，比如厚纸板） |
| `motor` / `bite` | 电机声的音高、刀口咬合声的频率 |
| `sway` | 纸屑飘动幅度（轻薄的纸大一点） |
| `strips` / `tall` | 旧版参数，保留 |

### frames（纸材版式）字段

**所有位置都是相对纸面的比例（0–1）**：`box: [x, y, w, h]`；字号 `size` 是纸宽的比例（0.06 = 纸宽的 6%）。

| 字段 | 作用 |
| :--- | :--- |
| `file` | 图片文件名 |
| `size` | 图片像素尺寸 `[宽, 高]`（必须和图片一致，决定纸的比例） |
| `scale` | 显示面积倍数，默认 1（软盘这种小东西可以 0.9） |
| `title` | 文件名写在哪：`box`、`font`、`weight`、`size`、`color`、`align: "center"`、`tilt: true`（手写微歪）、`rotate`（弧度）、`lines`（最多几行）、`linePitch`、`shadow` |
| `snippet` | 文本内容写在横线上：`x`、`w`、`from`（第一条线的位置）、`pitch`（线距）、`to`（最后到哪）、`font`、`size`、`color` |
| `cells` | CSV 内容填进表格格子：`from`、`pitch`（行高）、`x0`、`step`（列宽）、`cols`、`rows`、`font`、`size`、`color` |
| `code` | 代码按行排（绿色等宽字 + 发光）：`x`、`w`、`from`、`pitch`、`rows`、`font`、`size`、`color`、`comment` |
| `print` | 文档缩略图「印」在纸上：`box`、`blend`（`multiply` 印在白纸上 / `screen` 印在深色纸上）、`blueprint: true`（变成蓝图晒图） |
| `window` | 照片 / 视频缩略图放进透明窗口：`box`、`empty`（没有缩略图时：`polaroid` 未显影 / `film` 空胶片） |
| `caption` | 片名像字幕一样压在窗口底部：`box`、`font`、`size`、`color` |
| `label` | 先贴一张标签贴纸再写字（文件夹）：`box` |
| `titleErase` / `bodyErase` | 用纸面上干净的一条（`src`）拉伸盖住占位线（`dst`），都是 `[x, y, w, h]`。标题那条总是盖；有内容时盖正文区 |

`font` 写这四个之一：`sans`（苹方 / 雅黑）、`mono`（等宽）、`hand`（手写）、`marker`（马克笔）。

## 三、加一种新纸

1. 图片放进 `sheets/classic/`。
2. 在 `frames` 里加一项：先只写 `file` 和 `size`，再按需要加 `title` 等版式。
3. 在 `kinds` 里加一个种类，`frame` 指向它。
4. 在 `ext` 或 `nameRules` 里写清楚哪些文件用它。
5. `npm run dev` → 拖一个对应的文件进去（或者在 `main.js` 的 `GALLERY` 里加一个示例，用「纸张图鉴」按钮看）。

调位置的诀窍：把图片在看图工具里打开，量出像素坐标，再除以图片宽高。
