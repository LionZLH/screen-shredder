export function isDesktop() {
  return typeof window !== "undefined" && !!window.__TAURI_INTERNALS__;
}

async function api() {
  const core = await import("@tauri-apps/api/core");
  const event = await import("@tauri-apps/api/event");
  return { invoke: core.invoke, listen: event.listen };
}

export async function connectDesktop() {
  if (!isDesktop()) return null;
  const { invoke, listen } = await api();
  await invoke("ready");
  return {
    async pointer() {
      return invoke("pointer");
    },
    async setPassThrough(pass) {
      await invoke("set_pass_through", { pass });
    },
    async setPanelWidth(width) {
      await invoke("set_panel_width", { width });
    },
    onUpdate(handler) {
      return listen("update-status", (event) => handler(event.payload));
    },
    async checkUpdate() {
      return invoke("check_update");
    },
    async installUpdate() {
      return invoke("install_update");
    },
    async installLocationIssue() {
      return invoke("install_location_issue").catch(() => null);
    },
    async appVersion() {
      return invoke("app_version");
    },
    onPointerWake(handler) {
      return listen("pointer-wake", () => handler());
    },
    setEdgeWatch(on) {
      invoke("set_edge_watch", { on }).catch(() => {});
    },
    setWakeZone(px) {
      invoke("set_wake_zone", { px }).catch(() => {});
    },
    undoKeep(ids) {
      return invoke("undo_keep", { ids }).catch(() => {});
    },
    undoForget(ids) {
      return invoke("undo_forget", { ids }).catch(() => {});
    },
    async restoreFromTrash(id) {
      return invoke("restore_from_trash", { id });
    },
    async startPour(args) {
      return invoke("start_pour", args);
    },
    // 倒纸屑窗口一直没画出第一帧：抢着取消。true = 抢到了，它不会再画；false = 它已经接手了
    async cancelPour(id) {
      return invoke("pour_cancel", { id });
    },
    onPour(handler) {
      return listen("pour-event", (event) => handler(event.payload));
    },
    // 弹系统的「允许辅助功能」窗口（每个 App 只会真的弹一次）。返回现在有没有权限
    async requestAccessibility() {
      return invoke("request_accessibility");
    },
    async openAccessibility() {
      await invoke("open_accessibility");
    },
    // ---- 机身屏幕上的提示：点屏幕打开对应的设置 / 文件夹 ----
    async canOpenLoginItems() {
      return invoke("can_open_login_items").catch(() => false);
    },
    async openLoginItems() {
      return invoke("open_login_items").catch(() => false);
    },
    async revealInstallTarget() {
      return invoke("reveal_install_target").catch(() => {});
    },
    async openDesktopIcons() {
      return invoke("open_desktop_icons").catch(() => {});
    },
    async revealDiagLog() {
      return invoke("reveal_diag_log").catch(() => {});
    },
    // 开发版自测：SHREDDER_SELFTEST 指向的文件夹里的文件（发布版、没设这个变量时都是空的）
    async selftestFiles() {
      return invoke("selftest_files").catch(() => []);
    },
    // 自测的实验开关（逗号分隔的字符串）
    async selftestOpts() {
      return invoke("selftest_opts").catch(() => "");
    },
    // 辅助功能权限变了（在系统设置里开 / 关）：{ accessibility, axChanged }
    onPermissions(handler) {
      return listen("permissions-changed", (event) => handler(event.payload));
    },
    async pin() {
      await invoke("pin_window");
    },
    haptic(pattern = 1) {
      invoke("haptic", { pattern }).catch(() => {});
    },
    // 诊断日志：追加到 App 日志目录的 diag.log（每行一条 JSON）
    async diagAppend(lines) {
      return invoke("diag_append", { lines });
    },
    // 又打开了一次（已经在运行）：只留这一个，Rust 那边发 second-instance 过来
    onSecondInstance(handler) {
      return listen("second-instance", () => handler());
    },
    // 第一次启动时刚默认打开了「开机时自动启动」？（只回答 true 一次）
    async takeAutostartNotice() {
      return invoke("take_autostart_notice").catch(() => false);
    },
    async trash(paths) {
      return invoke("move_to_trash", { paths });
    },
    // 托盘「撤销」那一项：count 为 0 时变灰
    async setUndoMenu(count, label) {
      return invoke("set_undo_menu", { count, label: label || null });
    },
    onMenu(kind, handler) {
      return listen(kind, handler);
    },
    onDrag(handler) {
      return import("@tauri-apps/api/webview").then(({ getCurrentWebview }) =>
        getCurrentWebview().onDragDropEvent((event) => handler(event.payload)),
      );
    },
  };
}
