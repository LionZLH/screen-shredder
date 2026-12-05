# 音效包（sounds）

位置：`src/packs/sounds/<id>/sounds.json` + 同目录的音频文件（可选）。复制 `_template` 改名开始。

默认所有声音都是 `src/sound.js` 用代码实时合成的（没有音频文件）。音效包可以：

- 调整整体音量（`master`）
- 给每个声音事件调音量、静音
- 把某个事件换成自己的音频文件（mp3 / wav / ogg / m4a）

## sounds.json

```jsonc
{
  "name": "安静办公",
  "order": 2,
  "description": "整体更小声，去掉卡通弹簧声",
  "master": 0.6,                       // 整体音量 0–2，默认 1
  "events": {
    "key.press":   { "gain": 0.7 },    // 音量倍数 0–2
    "key.release": { "mute": true },   // 静音
    "pour.gulp":   { "file": "gulp.mp3", "gain": 0.9 },              // 换成音频文件
    "key.click":   { "file": ["click-1.wav", "click-2.wav"], "rateJitter": 0.06 },  // 多个文件随机挑一个，音高随机 ±6%
    "shred.strip": { "file": "motor-loop.wav", "loop": true }        // 持续类：循环播放到这张纸碎完
  }
}
```

没写的事件按默认合成音、音量 1 播放。

| 字段 | 说明 |
| :--- | :--- |
| `gain` | 音量倍数，0–2 |
| `mute` | `true` = 这个事件不出声 |
| `file` | 音频文件名（同目录），或者文件名数组（每次随机挑一个） |
| `loop` | 持续类事件用：文件循环播放直到这个声音该结束 |
| `rate` | 播放速度 / 音高，1 = 原样 |
| `rateJitter` | 每次随机变化的幅度，0.05 = ±5%，避免机械重复感 |

音频文件第一次用到时才加载；还没加载好的那一次会先用合成音顶上。

## 声音事件一览

| 事件 | 什么时候响 | 类型 |
| :--- | :--- | :--- |
| `key.press` | 按下机身上任意实体键（咔） | 单次 |
| `key.release` | 松开按键（哒） | 单次 |
| `key.click` | 程序触发的完整「咔哒」（托盘菜单、双击复位等） | 单次 |
| `paper.in` | 纸张滑到进纸口 | 单次 |
| `motor.preheat` | 拖着文件靠近时电机空转 | 持续，拖走或开始碎纸时停 |
| `shred.strip` | 条切模式碎一张纸 | 持续，时长 = 这张纸碎完 |
| `shred.cross` | 粒碎模式碎一张纸 | 持续 |
| `shred.burn` | 焚毁模式烧一张纸 | 持续 |
| `jam` | 满仓卡纸（电机憋停 + 咚） | 单次 |
| `bin.dump` | 点「倒掉纸屑」 | 单次 |
| `pour.suck` | 纸屑开始被吸向废纸篓 | 单次（约 1 秒） |
| `pour.pop` | 废纸篓弹起放大（嘭~） | 单次 |
| `pour.land` | 第一口纸屑吞进废纸篓 | 单次 |
| `pour.gulp` | 最后一大口（咕） | 单次 |
| `pour.shrink` | 废纸篓缩回原样（啵） | 单次 |
| `undo.rewind` | 撤销：电机倒转，纸屑倒吸回去 | 单次（约 1–2 秒） |
| `counter.tick` | 计数器滚轮转过一格（嗒） | 单次，很短；25ms 内只响一次 |

左上角旋钮（声音开关）关掉时，所有事件都不响。

## 音频素材建议

- 单次类：短、开头干净（不要有空白），结尾自然衰减。按键类 30–120ms，吞纸类 150–400ms。
- 持续类（`shred.*`、`motor.preheat`）：做成**可以无缝循环**的 1–3 秒片段，加上 `"loop": true`。
- 格式：wav 或 mp3，44.1/48kHz，单声道就够。响度对齐到 -16 LUFS 左右，再用 `gain` 微调。
- 同一个事件准备 2–4 个变体放进数组，听起来更真实。

## 改合成音本身

在 `src/sound.js`，每个事件对应一个函数（`press`、`release`、`jam`、`suck`、`boing`、`gulp`、`trashLand`、`slideIn`、`preheat`、`playDump`、`play`）。
合成音必须接到 `out(audio)` 上（不要直接接 `audio.destination`），音效包的音量和静音才会生效。

新增一个声音事件：

1. 在 sound.js 写合成函数。
2. 在文件末尾的返回对象里加一项 `xxx: () => run("事件名", xxx)`。
3. 在这张表里补上事件名。
