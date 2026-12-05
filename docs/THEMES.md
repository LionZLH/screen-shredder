# 主题包系统

## 四层 + 主题

| 层 | 管什么 | 位置 | 清单文件 |
| :--- | :--- | :--- | :--- |
| 皮肤 | 外观：素材图片、零件位置、颜色、字号、纸屑仓尺寸 | `src/packs/skins/<id>/` | `skin.json` |
| 音效 | 每个声音事件：音量、静音、换成音频文件 | `src/packs/sounds/<id>/` | `sounds.json` |
| 动效 | 手感：放大倍数、弹性、吸力、纸屑飘落、卡纸 | `src/packs/motion/<id>/` | `motion.json` |
| 纸张 | 每类文件的纸材、版式、匹配规则 | `src/packs/sheets/<id>/` | `sheets.json` |
| **主题** | 一份默认搭配：用哪个皮肤 / 音效 / 动效 / 纸张 | `src/packs/themes/<id>/` | `theme.json` |

- **尺寸位置都在皮肤里，动效只管“多夸张、多快”**，所以任意皮肤配任意动效都不会错位。
- 每个包一个文件夹，**文件夹名就是 id**。放进去自动加载，不用注册。
- 文件夹名以 `_` 开头（比如 `_template`）的不会被加载，用来放模板。
- 包里的 `name` 显示在搭配面板上，`order` 决定排序（小的在前），`description` 是鼠标悬停提示。

## 现在有的包

| 主题 | 皮肤 | 音效 | 动效 | 纸张 |
| :--- | :--- | :--- | :--- | :--- |
| `obsidian` 黑曜石 | `dark` 黑曜石（图片皮肤） | `mech` 机械 | `cartoon` 卡通夸张 | `classic` 经典纸张 |
| `ivory-mac` 博朗象牙白 | `ivory` 博朗象牙白（图片皮肤） | `mech` 机械 | `cartoon` 卡通夸张 | `classic` 经典纸张 |

## theme.json

```json
{
  "name": "黑曜石",
  "order": 1,
  "description": "深色喷砂铝机身 · 机械音 · 卡通夸张动效",
  "skin": "dark",
  "sound": "mech",
  "motion": "cartoon",
  "sheets": "classic"
}
```

写的 id 不存在时，那一层用列表里的第一个。

## 用户怎么切

- **单击机身铭牌**（印着 S-01 DARK 的那块）：换到下一个主题，四层一起换。
- **长按铭牌**（约半秒）：打开搭配面板，每一层可以单独 ‹ › 切换。
  - 和主题默认不一样的那一层显示成强调色，面板顶部显示「自定义」，可以一键「恢复主题搭配」。
  - 只有一个包的层（比如现在的纸张）不显示。
  - 点面板外面、按 Esc、或者机身收回去，面板就关上。
- 托盘菜单「切换主题」= 单击铭牌。
- 选择存在 `localStorage` 的 `shredder-mix` 里：`{ theme, over: { skin?, sound?, motion?, sheets? } }`。

## 做一个新主题

1. **只换搭配**：复制一个 `themes/<id>/` 文件夹改名，改 `theme.json` 里引用的 id 就行。
2. **带新素材**：先按对应文档做皮肤 / 音效 / 动效 / 纸张包，再写 `theme.json` 引用它们。
3. `npm run dev` 打开预览，单击铭牌切到新主题，或者长按铭牌在面板里单独试每一层。

## 代码里怎么用（改逻辑时才需要看）

`src/packs/index.js`：

```js
import { current, subscribe, cycle, setLayer, selectTheme, resetToTheme, available } from "./packs/index.js";

current();        // { theme, skin, sound, motion, sheets, motionParams, custom }
                  //   每个包对象 = 清单内容 + { id, layer, url(文件名) → 素材地址 }
                  //   motionParams = 合并了默认值的完整动效参数
subscribe((cur, reason) => { /* reason: "theme" | "skin" | "sound" | "motion" | "sheets" | "reset" */ });
cycle("skin", 1); // 某一层切到下一个；cycle("theme", 1) 换主题
```

`main.js` 的 `applyMix()` 负责把当前搭配应用到界面：

- **皮肤**：写 `data-skin-kind` / `data-skin` / `data-tone`，把坐标颜色换算成 CSS 变量，调整纸屑仓物理尺寸。
- **音效**：`sound.setPack()`。
- **动效**：`engine.setMotion()` + `--m-*` CSS 变量；倒纸屑时把 `trash` / `suck` 两组参数随请求一起发给倒纸屑窗口。
- **纸张**：`sheets.js` / `paper.js` 每次都读当前纸张包。
