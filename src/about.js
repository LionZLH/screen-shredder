import "./about.css";
import appIconUrl from "./assets/app-icon.png";
import douyinQrUrl from "./assets/douyin-qr.webp";

const appIconEl = document.querySelector("#app-icon");
const qrEl = document.querySelector("#douyin-qr");
const versionBadgeEl = document.querySelector("#version-badge");
const editionBadgeEl = document.querySelector("#edition-badge");
const checkUpdateBtn = document.querySelector("#check-update-btn");
const copyEnvBtn = document.querySelector("#copy-env-btn");
const statusTipEl = document.querySelector("#status-tip");

if (appIconEl) appIconEl.src = appIconUrl;
if (qrEl) qrEl.src = douyinQrUrl;

const isTauri = typeof window !== "undefined" && !!window.__TAURI_INTERNALS__;
let envInfo = {
  version: "0.2.3",
  edition: "community",
  buildId: null,
  os: "macos",
  arch: "aarch64",
};

const EDITION_LABEL = {
  official: "官方发行版",
  community: "社区自编译版",
  dev: "开发版",
};

let tipTimer = 0;
function showTip(text) {
  if (!statusTipEl) return;
  statusTipEl.textContent = text;
  clearTimeout(tipTimer);
  tipTimer = setTimeout(() => {
    statusTipEl.textContent = "";
  }, 2600);
}

async function copyText(text, label = "已复制") {
  try {
    await navigator.clipboard.writeText(text);
    showTip(label);
    return true;
  } catch {
    return false;
  }
}

function applyInfo(info) {
  if (!info) return;
  envInfo = { ...envInfo, ...info };
  if (versionBadgeEl) versionBadgeEl.textContent = `v${envInfo.version}`;
  if (editionBadgeEl) {
    editionBadgeEl.textContent = EDITION_LABEL[envInfo.edition] || envInfo.edition;
    editionBadgeEl.classList.toggle("is-official", envInfo.edition === "official");
  }
}

async function openUrl(url) {
  if (!url) return;
  if (isTauri) {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("open_external_url", { url });
  } else {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}

for (const btn of document.querySelectorAll(".link-open")) {
  btn.addEventListener("click", () => {
    openUrl(btn.dataset.url).catch(() => {});
  });
}

for (const btn of document.querySelectorAll(".copy-btn")) {
  btn.addEventListener("click", async () => {
    const ok = await copyText(btn.dataset.copy || "", "已复制到剪贴板");
    if (ok) {
      const old = btn.textContent;
      btn.textContent = "已复制";
      setTimeout(() => {
        btn.textContent = old;
      }, 1400);
    }
  });
}

checkUpdateBtn?.addEventListener("click", async () => {
  if (!isTauri) {
    showTip("预览模式：请前往 Releases 查看新版");
    return;
  }
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("check_update");
    showTip("已在检查更新，若有新版机身将提示");
  } catch {
    showTip("触发检查更新失败");
  }
});

copyEnvBtn?.addEventListener("click", () => {
  const buildPart = envInfo.buildId ? ` #${envInfo.buildId}` : "";
  const summary = `Screen Shredder v${envInfo.version} (${envInfo.edition}${buildPart} / ${envInfo.os} ${envInfo.arch})`;
  copyText(summary, "已复制环境信息");
});

window.addEventListener("keydown", async (event) => {
  if (event.key === "Escape" && isTauri) {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    getCurrentWindow().close().catch(() => {});
  }
});

if (isTauri) {
  import("@tauri-apps/api/core")
    .then(({ invoke }) => invoke("about_info"))
    .then(applyInfo)
    .catch(() => {});
}
