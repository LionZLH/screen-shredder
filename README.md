<div align="center">
  <img src="src/assets/app-icon.png" alt="屏幕碎纸机图标" width="88" />
  <h1>屏幕碎纸机 · Screen Shredder</h1>
  <p><strong>把枯燥的文件删除，变成桌面上最解压的拟物小仪式</strong></p>
  <p>基于 Rust + Tauri v2 构建 · 纯本地零上传 · macOS &amp; Windows 双平台支持</p>
  <p>
    <a href="https://github.com/LionZLH/screen-shredder/releases/latest">
      <img src="https://img.shields.io/github/v/release/LionZLH/screen-shredder?color=ea580c&label=Download&style=for-the-badge" alt="Download Latest" />
    </a>
    <a href="https://gitee.com/EvanWorks/screen-shredder/releases">
      <img src="https://img.shields.io/badge/国内镜像-Gitee%20Releases-16a34a?style=for-the-badge" alt="Gitee Mirror" />
    </a>
    <img src="https://img.shields.io/badge/Platform-macOS%20%7C%20Windows-2563eb?style=for-the-badge" alt="Platform" />
    <img src="https://img.shields.io/badge/License-Noncommercial%201.0-4b5563?style=for-the-badge" alt="License" />
  </p>
  <p>
    <a href="#-下载安装">📥 下载安装包</a> ·
    <a href="#-核心功能一览">🎬 功能演示</a> ·
    <a href="#%EF%B8%8F-本地开发与自编译">🛠️ 自行编译</a> ·
    <a href="#-隐私与权限">🔒 隐私安全</a> ·
    <a href="#-关于作者">📺 抖音 / 联系作者</a>
  </p>
</div>

---

## 🎬 核心功能一览

### 1. 屏幕边缘停靠 · 智能纸张染色
> 平时仅露出一枚极简侧耳隐身在屏幕边缘，完全不遮挡工作区与滚动条；拖入文件瞬间顺滑弹出，自动识别压缩包、表格、文档、图片、代码等格式生成专属拟物纸张。

<p align="center">
  <img src="assets/feat-drag-shred.gif" alt="边缘唤醒与智能碎纸" width="300" />
  &nbsp;&nbsp;&nbsp;
  <img src="assets/feat-batch.gif" alt="双皮肤与极速连碎" width="300" />
</p>
<p align="center">
  <sub>左：侧耳唤醒 + 牛皮纸压缩包条切 ｜ 右：博朗象牙白皮肤 + 10 份文件连续极速吞吐</sub>
</p>

<br/>

### 2. 烈焰焚毁 · 时光倒流撤销 · 飞瀑倾泻倒垃圾
> 不仅有清脆的机械微动与纸屑落仓物理动效，还能一键**焚毁绝密文档**；手滑删错？点一下**撤销**直接逆向吐出并 100% 原位放回原文件夹；透明仓攒满后点击**倒掉纸屑**，纸屑精准飞入系统真实废纸篓！

<table>
  <tr>
    <td align="center" width="33%">
      <img src="assets/feat-burn.gif" alt="烈焰焚毁模式" width="240" /><br/>
      <strong>🔥 三重粉碎 · 烈焰焚毁</strong><br/>
      <sub>支持条切 / 粒碎 / 焚毁三档切换</sub>
    </td>
    <td align="center" width="33%">
      <img src="assets/feat-undo.gif" alt="时光倒流一键撤销" width="240" /><br/>
      <strong>⏪ 100% 安全 · 原位撤销</strong><br/>
      <sub>真移入系统回收站，随时倒卷恢复</sub>
    </td>
    <td align="center" width="33%">
      <img src="assets/feat-pour.gif" alt="飞瀑倒进系统废纸篓" width="240" /><br/>
      <strong>🗑️ 像素级 · 飞瀑倒纸屑</strong><br/>
      <sub>自动定位 Dock 废纸篓 / 桌面回收站</sub>
    </td>
  </tr>
</table>

---

## ✨ 更多细节体验

* 🎛️ **黑曜石 / 博朗象牙白双免费主题**：单击机身铭牌即时换主题，长按铭牌可跨层自由混搭皮肤、音效、动效与纸张材质。
* 🔄 **内置双源自动更新**：优先直连 GitHub Releases，12 秒超时自动回退国内 Gitee 镜像；有新版本时机身 OLED 屏幕主动提示，点击即可无感升级。
* 🕶️ **极客隐藏彩蛋**：拖入代码文件或极速连发投喂，触发全屏「黑客帝国数字代码雨」等隐藏特效。
* 🪶 **极致轻量常驻**：空闲时渲染与指针监听自动休眠，闲置内存仅数十 MB。

---

## 📥 下载安装

前往 [**GitHub Releases 发布页**](https://github.com/LionZLH/screen-shredder/releases/latest)（国内网络推荐 [**Gitee 镜像站**](https://gitee.com/EvanWorks/screen-shredder/releases)）下载安装包，双击即可使用：

| 系统环境 | 下载文件名 | 适用设备 |
| :--- | :--- | :--- |
| **macOS (Apple Silicon)** | `*_aarch64.dmg` | M1 / M2 / M3 / M4 系列芯片 Mac |
| **macOS (Intel)** | `*_x64.dmg` | Intel 处理器 Mac |
| **Windows (64位)** | `*_x64-setup.exe` | Windows 10 / 11 系统一键安装 |

<details>
<summary>💡 <strong>首次打开遇到系统拦截怎么办？（点此展开 10 秒解决指南）</strong></summary>

* **macOS 首次打开**：若提示「无法验证开发者」，前往 **系统设置 → 隐私与安全性** 拉到底部点击 **「仍要打开」**；若提示「已损坏」，打开终端执行：
  ```bash
  xattr -dr com.apple.quarantine /Applications/Screen-Shredder.app
  ```
* **Windows 首次打开**：若 SmartScreen 提示保护，点击 **「更多信息」→「仍要运行」** 即可。

</details>

---

## 🛠️ 本地开发与自编译

公开仓库代码可直接编译运行（**自编译版本默认同样启用双源自动更新，方便接收后续新功能推送**）：

```bash
# 1. 克隆仓库（国内网络可直接改用 Gitee 镜像：https://gitee.com/EvanWorks/screen-shredder.git）
git clone https://github.com/LionZLH/screen-shredder.git
cd screen-shredder

# 2. 安装前端依赖
npm install

# 3. 启动开发调试
npm run tauri dev

# 4. 构建本机安装包
npm run tauri build
```

---

## 🔒 隐私与权限

**不联网、不上传、不写磁盘擦除。** 没有账号体系，也没有用户行为追踪。唯一的网络请求是自动「检查更新」（优先访问 GitHub Releases，超时自动回退 Gitee 公开镜像）。

- **只读拖入的文件本身**：图片缩小成缩略图、文本读取开头数行用于绘制拟物纸张，动画播完即释放，绝不上传或保存。
- **删除只进系统原生回收站**：支持 Finder / 资源管理器随时还原，永不越权彻底删除。

<details>
<summary>📋 <strong>本机数据存储位置、系统权限与彻底卸载说明（点此展开）</strong></summary>

| 项目 | 位置 / 作用 | 清理方式 |
| :--- | :--- | :--- |
| **撤销记录** | macOS：`~/Library/Application Support/com.ggzyyx.shredder/`<br>Windows：`%APPDATA%\com.ggzyyx.shredder\` | 30 天自动过期，或倒掉纸屑时清空 |
| **诊断日志** | macOS：`~/Library/Logs/com.ggzyyx.shredder/`<br>Windows：`%LOCALAPPDATA%\com.ggzyyx.shredder\logs\` | 上限 512KB 自动轮转，仅保留 2 份 |
| **macOS 辅助功能权限（可选）** | 读取 Dock 废纸篓精确坐标（不给则按估算位置，仍可正常删文件） | 系统设置 → 隐私与安全性 → 辅助功能 |
| **macOS 控制 Finder（可选）** | 点击「撤销」时把文件从废纸篓原位放回 | 系统设置 → 隐私与安全性 → 自动化 |

Windows 不需要任何特殊权限；卸载前先在托盘取消「开机时自动启动」即可。

</details>

---

## 📺 关于作者

<table>
  <tr>
    <td width="160" align="center">
      <img src="src/assets/douyin-qr.webp" alt="EVAN的AI实验室 抖音二维码" width="136" />
    </td>
    <td>
      <strong>EVAN的AI实验室</strong>（抖音号：<code>EvanAiLab</code>）<br/>
      AI 加持的全栈设计师 · 更多桌面效率工具、拟物硬件设计与限定商业皮肤更新欢迎关注。<br/><br/>
      • 开源主仓库：<a href="https://github.com/LionZLH/screen-shredder">LionZLH/screen-shredder</a><br/>
      • 商用授权 / 商业定制皮肤联系：<a href="https://github.com/LionZLH/screen-shredder/issues">GitHub Issues</a>
    </td>
  </tr>
</table>

---

## 📄 授权协议

本项目采用 [**PolyForm Noncommercial License 1.0.0**](LICENSE)：

- ✅ **个人学习、研究、娱乐及非商业传播与使用：完全免费**
- ❌ **严禁任何商业用途**（公司内部部署、集成进商业产品、收费分发、商业定制或二改售卖等，均须事先获得作者书面授权）

<p align="center">
  <br/>
  如果这台桌面碎纸机有治愈到你，欢迎在右上角点一颗 ⭐️ <strong>Star</strong> 支持！
</p>
