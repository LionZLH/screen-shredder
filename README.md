# 屏幕碎纸机 (Screen Shredder)

<p align="center">
  <img src="assets/demo.gif" alt="屏幕碎纸机演示" width="360" />
</p>

<p align="center">
  <strong>一款治愈感满满的桌面拟物交互工具 · 支持 macOS 与 Windows 双平台</strong>
</p>

<p align="center">
  <a href="https://github.com/LionZLH/screen-shredder/releases/latest"><img src="https://img.shields.io/github/v/release/LionZLH/screen-shredder?color=brightgreen&label=Download" alt="Download"></a>
  <a href="https://gitee.com/EvanWorks/screen-shredder-releases/releases"><img src="https://img.shields.io/badge/Mirror-Gitee%20Releases-brightgreen" alt="Gitee Mirror"></a>
  <img src="https://img.shields.io/badge/Platform-macOS%20%7C%20Windows-blue" alt="Platform">
  <img src="https://img.shields.io/badge/Powered%20By-Tauri%20v2-orange" alt="Tauri v2">
  <img src="https://img.shields.io/badge/License-PolyForm%20Noncommercial%201.0.0-lightgrey" alt="License">
</p>

---

## ✨ 亮点特色

* 🗄️ **屏幕边缘拟物进纸口**：平时轻隐在屏幕边缘，鼠标或拖拽文件靠近时顺滑滑出；全透明无框体，不阻挡桌面正常操作。
* ✂️ **三重粉碎模式 + 物理拟音**：支持**条切**、**粒碎**、**焚毁**三种模式，内置微动开关与机械切纸拟音，伴随真实纸张卷入与纸屑掉落物理动效。
* 🎨 **文件类型智能染色**：自动感知拖入文件类型（PDF、表格、图片、代码文件等），生成对应纹理与色泽的真实纸屑。
* 🛡️ **绝对安全的「真删除」**：文件直接安全移入**系统原生回收站**（macOS 废纸篓 / Windows 回收站），支持一键时光倒流原位放回，绝不擅自擦写磁盘。
* 🗑️ **像素级倒纸屑**：点击透明垃圾仓「倒掉纸屑」，纸屑会精准飞入系统 Dock 废纸篓或桌面回收站。
* 🔄 **内置双源自动更新**：优先连接 GitHub Releases，超时自动回退国内 Gitee 镜像；有新版本时机身屏幕自动提示，点击即可无感升级。
* 🕶️ **趣味彩蛋**：支持极速连发连碎与神秘的「黑客帝国代码雨」等隐藏视觉效果。

---

## 📥 下载安装

直接前往 [**GitHub Releases 发布页**](https://github.com/LionZLH/screen-shredder/releases/latest)（或 [**Gitee 国内镜像**](https://gitee.com/EvanWorks/screen-shredder-releases/releases)）下载对应系统的安装包，双击即可运行，**无需任何开发环境**：

| 系统 | 下载文件 | 说明 |
| :--- | :--- | :--- |
| **macOS (Apple Silicon)** | `*.aarch64.dmg` | M1 / M2 / M3 / M4 芯片 Mac |
| **macOS (Intel)** | `*.x64.dmg` | Intel 处理器 Mac |
| **Windows** | `*-setup.exe` | Windows 10 / 11 64位系统一键安装 |

> **提示**：
> * **macOS 首次打开**：若提示未受信任开发者，前往「系统设置 → 隐私与安全性」点击「仍要打开」即可。
> * **Windows 首次打开**：若提示 SmartScreen 拦截，点击「更多信息 → 仍要运行」即可。

---

## 🎨 主题与商业皮肤

仓库内置 **黑曜石（`obsidian`）** 与 **博朗象牙白（`ivory-mac`）** 两套免费基础主题。
**单击机身铭牌换主题，长按铭牌自由搭配**（比如黑曜石皮肤配安静音效、克制动效）。
更多限定商业皮肤、定制版本与商用授权，请通过 [GitHub Issues](https://github.com/LionZLH/screen-shredder/issues) 联系作者。

---

## 🛠️ 本地开发与自行编译

如果你想自己查看代码或本地编译（**编译产物默认同样启用自动更新，可接收后续新功能推送**）：

```bash
# 1. 克隆仓库
git clone https://github.com/LionZLH/screen-shredder.git
cd screen-shredder

# 2. 安装前端依赖
npm install

# 3. 启动开发模式
npm run tauri dev

# 4. 构建本机安装包
npm run tauri build
```

---

## 🔒 隐私与权限

**不联网、不上传。** 没有账号、没有使用统计。唯一的网络请求是自动「检查更新」（优先访问 GitHub Releases，12 秒超时后自动回退 Gitee 公开镜像）。

**会读你的文件吗？** 只读你拖进机身的那个文件（在 Finder 里删的文件不会碰）：图片在本机缩小成缩略图，文本文件读开头几百个字，画在碎纸动画的纸上。用完就丢，不保存、不发出去。

**删除只进系统废纸篓 / 回收站**，从来不会永久删除或覆写文件，可以随时放回原处。

### 存在你电脑上的东西

| 内容 | 位置 | 什么时候清掉 |
| :--- | :--- | :--- |
| 撤销记录（文件名、原来的位置、在废纸篓里的位置） | macOS：`~/Library/Application Support/com.ggzyyx.shredder/`<br>Windows：`%APPDATA%\com.ggzyyx.shredder\` | 30 天后自动过期；倒掉纸屑时一起清空 |
| 计数器、主题搭配等设置 | App 自己的网页存储 | 卸载时删掉数据目录 |
| 诊断日志 `diag.log`（动画帧数、权限状态、报错信息；**不记文件名**，只记一个短代号，但系统报错原文里可能带路径） | macOS：`~/Library/Logs/com.ggzyyx.shredder/`<br>Windows：`%LOCALAPPDATA%\com.ggzyyx.shredder\logs\` | 超过 512KB 自动换新，最多留两份。只有你自己发给开发者才会离开电脑 |
| 开机自动启动 | macOS：`~/Library/LaunchAgents/` 里的一个 plist<br>Windows：注册表 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` | 托盘菜单「开机时自动启动」取消勾选就删掉 |

### macOS 会请求的权限（都可以不给）

| 权限 | 用来做什么 | 不给会怎样 |
| :--- | :--- | :--- |
| 辅助功能 | 问 Dock 废纸篓在屏幕上的准确位置，倒纸屑时对准它 | 按 Dock 设置估算位置，可能差半个图标 |
| 控制 Finder | 撤销时请 Finder 把文件从废纸篓放回原处 | 撤销放不回去，可以到废纸篓里右键「放回原处」 |

不需要「完全磁盘访问」。Windows 不需要任何权限：倒纸屑时只读桌面上回收站图标的位置。

### 卸载后想删干净

1. 先在托盘菜单里取消「开机时自动启动」，再退出。
2. macOS：把 App 移到废纸篓，再删掉 `~/Library/Application Support/com.ggzyyx.shredder`、`~/Library/Logs/com.ggzyyx.shredder`、`~/Library/WebKit/com.ggzyyx.shredder`，并在「系统设置 → 隐私与安全性」里移除「辅助功能」。
3. Windows：在「设置 → 应用」里卸载，再删掉 `%APPDATA%\com.ggzyyx.shredder` 和 `%LOCALAPPDATA%\com.ggzyyx.shredder`。

---

## 📄 授权协议

本项目采用 [PolyForm Noncommercial License 1.0.0](LICENSE)：

- ✅ **个人学习、研究、娱乐及非商业传播与使用：完全免费**
- ❌ **严禁任何商业用途**（公司内部部署、集成进商业产品、收费分发、商业定制或二改售卖等，均须事先获得作者书面授权）

需要商用授权或获取商业限定皮肤，请通过 [GitHub Issues](https://github.com/LionZLH/screen-shredder/issues) 联系作者。
