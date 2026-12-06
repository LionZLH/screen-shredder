mod diag;
mod dock;
#[cfg(target_os = "macos")]
mod dsstore;
mod trash;
mod updater;

use serde::Serialize;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use tauri::{
    menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem},
    tray::TrayIconBuilder,
    Emitter, Manager, PhysicalPosition, PhysicalSize, Position, Size, WebviewWindow,
};

/// 悬浮窗逻辑宽度（随界面缩放变化，默认 390）
static PANEL_WIDTH: AtomicU32 = AtomicU32::new(390);
/// 前端 ready() 是否已成功接管主窗口（避免 2 秒启动兜底线程覆盖已悬停的鼠标穿透状态）
static MAIN_READY: AtomicBool = AtomicBool::new(false);

#[derive(Serialize)]
struct Pointer {
    x: f64,
    y: f64,
}

#[tauri::command]
async fn move_to_trash(paths: Vec<String>) -> Result<Vec<trash::TrashReport>, String> {
    tauri::async_runtime::spawn_blocking(move || trash::move_to_trash(paths))
        .await
        .map_err(|err| err.to_string())
}

/// 诊断日志：前端攒一批 JSON 行写进 diag.log（见 diag.rs）
#[tauri::command]
async fn diag_append(lines: Vec<String>) {
    let _ = tauri::async_runtime::spawn_blocking(move || diag::append(&lines)).await;
}

/// 启动时：前端告诉后端哪些撤销编号还有效
#[tauri::command]
async fn undo_keep(ids: Vec<String>) {
    let _ = tauri::async_runtime::spawn_blocking(move || trash::undo_keep(ids)).await;
}

/// 倒了纸屑 / 超出撤销步数：这些编号不要了
#[tauri::command]
async fn undo_forget(ids: Vec<String>) {
    let _ = tauri::async_runtime::spawn_blocking(move || trash::undo_forget(ids)).await;
}

/// 撤销：把文件从废纸篓放回原处，返回放回去的路径
#[tauri::command]
async fn restore_from_trash(id: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || trash::restore_from_trash(&id))
        .await
        .map_err(|err| err.to_string())?
}

/// macOS：没拖进「应用程序」就直接在 dmg 里 / 被系统隔离着运行时，返回提示
/// （这种情况下权限和自动更新都不可靠）
#[tauri::command]
fn install_location_issue() -> Option<String> {
    #[cfg(target_os = "macos")]
    {
        let exe = std::env::current_exe().ok()?;
        let s = exe.to_string_lossy();
        if s.starts_with("/Volumes/") || s.contains("/AppTranslocation/") {
            return Some("请先把我拖进「应用程序」文件夹，再从那里打开".into());
        }
    }
    None
}

#[tauri::command]
fn ready(window: WebviewWindow) -> Result<(), String> {
    MAIN_READY.store(true, Ordering::Release);
    place(&window)?;
    window
        .set_ignore_cursor_events(true)
        .map_err(|err| err.to_string())?;
    window.show().map_err(|err| err.to_string())?;
    Ok(())
}

#[tauri::command]
fn pin_window(window: WebviewWindow) -> Result<(), String> {
    place(&window)?;
    Ok(())
}

/// 界面缩放时调整悬浮窗宽度，窗口始终贴着屏幕右边
#[tauri::command]
fn set_panel_width(window: WebviewWindow, width: f64) -> Result<(), String> {
    let w = width.clamp(300.0, 1000.0).round() as u32;
    PANEL_WIDTH.store(w, Ordering::Relaxed);
    place(&window)
}

// ------------------------------------------------------------------
// 倒纸屑：纸屑从纸屑仓飞进 Dock 上的废纸篓
// 用一个覆盖整块屏幕、鼠标可穿透的透明窗口来画（主窗口只有屏幕边缘那一条）
// ------------------------------------------------------------------

#[derive(serde::Deserialize)]
struct PourRect {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

struct PourState {
    /// 倒纸屑窗口还没加载好时攒着的请求（可能不止一个）
    pending: Vec<serde_json::Value>,
    ready: bool,
    /// 每次开始/唤醒倒纸屑递增，用于使旧的 45 秒闲置销毁定时器失效
    gen: u64,
    timer_running: bool,
    destroy_at: Option<std::time::Instant>,
}

static POUR_BUILD_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
static LAST_POUR_AT_MS: AtomicU64 = AtomicU64::new(0);

static POUR: std::sync::LazyLock<std::sync::Mutex<PourState>> = std::sync::LazyLock::new(|| {
    std::sync::Mutex::new(PourState {
        pending: Vec::new(),
        ready: false,
        gen: 0,
        timer_running: false,
        destroy_at: None,
    })
});

/// image：纸屑图集；rect：纸屑仓画布在主窗口里的位置（CSS px）
/// extra：每片纸屑的位置角度（items）、仓内坐标系（bin）、压在底下合并的纸屑（residue），原样转给倒纸屑窗口
/// 返回 { ok, exact }：ok=false 表示找不到 Dock 废纸篓，前端退回原来的倒纸屑动画
#[tauri::command]
async fn start_pour(
    app: tauri::AppHandle,
    window: WebviewWindow,
    image: String,
    rect: PourRect,
    extra: Option<serde_json::Value>,
) -> Result<serde_json::Value, String> {
    // 刚在系统设置里开了辅助功能：托盘文字马上跟着变（不用等监听线程那 15 秒）
    refresh_permission_menu(&app);
    // 先递增代数取消任何待执行的闲置销毁，防止在定位期间把刚要复用的倒纸屑窗销毁掉
    if let Ok(mut st) = POUR.lock() {
        st.gen = st.gen.wrapping_add(1);
        st.destroy_at = None;
    }
    let monitor = get_target_monitor(&window)?;
    let scale = monitor.scale_factor();
    let mpos = *monitor.position();
    let msize = *monitor.size();
    let area = monitor.work_area();
    let screen = dock::Rect {
        x: mpos.x as f64 / scale,
        y: mpos.y as f64 / scale,
        w: msize.width as f64 / scale,
        h: msize.height as f64 / scale,
    };
    let work = dock::Rect {
        x: area.position.x as f64 / scale,
        y: area.position.y as f64 / scale,
        w: area.size.width as f64 / scale,
        h: area.size.height as f64 / scale,
    };

    // 找系统废纸篓：macOS 是 Dock 上的废纸篓，Windows 是桌面上的回收站图标
    let (located, sys_icon) = tauri::async_runtime::spawn_blocking(move || {
        let located = dock::locate(screen, work, scale).and_then(|t| {
            // 不在主屏上（Dock / 回收站在另一块显示器）：不跨屏飞。Dock 藏起来时只看沿着 Dock 的那个方向
            let cx = t.rect.x + t.rect.w / 2.0;
            let cy = t.rect.y + t.rect.h / 2.0;
            let in_x = cx >= screen.x - 2.0 && cx <= screen.x + screen.w + 2.0;
            let in_y = cy >= screen.y - 2.0 && cy <= screen.y + screen.h + 2.0;
            let ok = if t.hidden {
                if t.side == "bottom" {
                    in_x
                } else {
                    in_y
                }
            } else {
                in_x && in_y
            };
            if ok {
                Ok(t)
            } else {
                Err("offscreen")
            }
        });
        // 系统废纸篓图标：盖在真废纸篓上做放大吞纸动画（没开辅助功能时在估算位置画系统原版废纸篓图标；不在本屏/桌面被挡时给虚拟废纸篓兜底）
        let want_icon = match &located {
            Ok(t) => !t.hidden,
            Err(_) => true,
        };
        let icon = if want_icon { dock::trash_icon_data_url() } else { None };
        (located, icon)
    })
    .await
    .map_err(|err| err.to_string())?;
    let (trash, miss) = match located {
        Ok(t) => (Some(t), None),
        Err(reason) => (None, Some(reason)),
    };
    let is_virtual = trash.is_none();
    let exact = trash.as_ref().is_some_and(|t| t.exact);
    let icon = if is_virtual { None } else { sys_icon.clone() };

    let pour_existed = app.get_webview_window("pour").is_some();
    let win = {
        let _build_guard = POUR_BUILD_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        if let Ok(mut st) = POUR.lock() {
            st.gen = st.gen.wrapping_add(1);
            st.destroy_at = None;
        }
        match app.get_webview_window("pour") {
            Some(win) => win,
            None => {
                if let Ok(mut st) = POUR.lock() {
                    st.ready = false;
                }
                tauri::WebviewWindowBuilder::new(&app, "pour", tauri::WebviewUrl::App("pour.html".into()))
                    .title("pour")
                    .transparent(true)
                    .decorations(false)
                    .shadow(false)
                    .always_on_top(true)
                    .skip_taskbar(true)
                    .resizable(false)
                    .minimizable(false)
                    .focused(false)
                    .visible(false)
                    .visible_on_all_workspaces(true)
                    .position(screen.x, screen.y)
                    .inner_size(screen.w, screen.h)
                    .build()
                    .map_err(|err| err.to_string())?
            }
        }
    };
    let _ = win.set_position(Position::Physical(PhysicalPosition::new(mpos.x, mpos.y)));
    let _ = win.set_size(Size::Physical(PhysicalSize::new(msize.width, msize.height)));
    let _ = win.set_ignore_cursor_events(true);
    let _ = win.show();
    lift_above_other_windows(&win);

    // 读取倒纸屑窗口真实的逻辑原点与尺寸（防止多屏或菜单栏约束引起任何隐性窗口偏移）
    let pour_scale = win.scale_factor().ok().filter(|s| *s > 0.0).unwrap_or(scale);
    let (pour_x, pour_y) = match win.inner_position() {
        Ok(p) => (p.x as f64 / pour_scale, p.y as f64 / pour_scale),
        _ => (screen.x, screen.y),
    };
    let pour_size = win
        .inner_size()
        .ok()
        .map(|s| [s.width as f64 / pour_scale, s.height as f64 / pour_scale]);

    let wscale = window.scale_factor().map_err(|err| err.to_string())?;
    let inner = window.inner_position().map_err(|err| err.to_string())?;
    let main_x = inner.x as f64 / wscale;
    let main_y = inner.y as f64 / wscale;
    let from = serde_json::json!({
        "x": main_x + rect.x - pour_x,
        "y": main_y + rect.y - pour_y,
        "w": rect.w,
        "h": rect.h,
    });
    let now_ms = diag::now_ms();
    let prev_ms = LAST_POUR_AT_MS.swap(now_ms, Ordering::Relaxed);
    let since_last_ms = if prev_ms > 0 { Some(now_ms.saturating_sub(prev_ms)) } else { None };
    let win_rect_age_ms = win_rect().map(|r| r.updated_at.elapsed().as_millis() as u64);

    // 诊断：倒纸屑往哪倒（含窗口位置、缩放、屏幕与缓存年龄，方便排查时好时坏）
    diag::event(
        "pour-locate",
        serde_json::json!({
            "ax": dock::ax_trusted(),
            "found": trash.is_some(),
            "reason": miss,
            "exact": trash.as_ref().map(|t| t.exact),
            "hidden": trash.as_ref().map(|t| t.hidden),
            "side": trash.as_ref().map(|t| t.side.clone()),
            "rect": trash.as_ref().map(|t| t.rect),
            "from": from,
            "screen": screen,
            "work": work,
            "mon": monitor.name(),
            "mainPos": [main_x, main_y],
            "mainScale": wscale,
            "pourOrigin": [pour_x, pour_y],
            "pourSize": pour_size,
            "pourScale": pour_scale,
            "scale": scale,
            "sinceLastMs": since_last_ms,
            "prefsAgeMs": dock::prefs_cache_age_ms(),
            "winRectAgeMs": win_rect_age_ms,
            "sysIcon": sys_icon.is_some(),
            "iconUsed": icon.is_some(),
            "pourWin": pour_existed,
            // Windows：ListView 给的原始矩形、DPI、桌面图标大小（macOS 上是 null）
            "win": dock::win_diag(),
        }),
    );

    let to = match trash.as_ref() {
        Some(t) => serde_json::json!({
            "x": t.rect.x - pour_x,
            "y": t.rect.y - pour_y,
            "w": t.rect.w,
            "h": t.rect.h,
        }),
        None => serde_json::Value::Null,
    };
    let mut payload = serde_json::json!({
        "image": image,
        "from": from,
        "to": to,
        "virtual": is_virtual,
        "reason": miss,
        "screen": {
            "w": screen.w,
            "h": screen.h,
        },
        "work": {
            "x": work.x - pour_x,
            "y": work.y - pour_y,
            "w": work.w,
            "h": work.h,
        },
        "side": trash.as_ref().map(|t| t.side.clone()).unwrap_or_else(|| "bottom".into()),
        "exact": exact,
        "hidden": trash.as_ref().is_some_and(|t| t.hidden),
        "icon": icon,
    });
    if let (Some(serde_json::Value::Object(extra)), Some(obj)) = (extra, payload.as_object_mut()) {
        for key in ["items", "bin", "residue", "reqId", "sentAt", "motion", "virtualIcon"] {
            if let Some(v) = extra.get(key) {
                if !v.is_null() {
                    obj.insert(key.to_string(), v.clone());
                }
            }
        }
    }
    // 虚拟废纸篓：皮肤没给图，就用系统废纸篓 / 回收站自己的图标
    if is_virtual {
        if let (Some(obj), Some(icon)) = (payload.as_object_mut(), sys_icon) {
            obj.entry("virtualIcon").or_insert(serde_json::Value::String(icon));
        }
    }

    // 判断 + 攒起来要在同一把锁里：否则窗口正好在中间取走了队列，这一个就丢了
    let emit_now = match POUR.lock() {
        Ok(mut st) => {
            if st.ready {
                true
            } else {
                if st.pending.len() >= 4 {
                    st.pending.remove(0);
                }
                st.pending.push(payload.clone());
                false
            }
        }
        Err(_) => true,
    };
    if emit_now {
        let _ = app.emit_to("pour", "pour-start", payload);
    }
    Ok(serde_json::json!({ "ok": true, "exact": exact, "virtual": is_virtual, "reason": miss }))
}

/// 倒纸屑窗口加载完时来取第一份任务
#[tauri::command]
fn pour_pending() -> Vec<serde_json::Value> {
    POUR.lock()
        .map(|mut st| {
            st.ready = true;
            std::mem::take(&mut st.pending)
        })
        .unwrap_or_default()
}

/// 倒纸屑窗口开始新的一轮时调用：上一轮结束时它可能刚被藏起来
#[tauri::command]
fn pour_reveal(app: tauri::AppHandle) {
    if let Ok(mut st) = POUR.lock() {
        st.gen = st.gen.wrapping_add(1);
        st.destroy_at = None;
    }
    if let Some(win) = app.get_webview_window("pour") {
        let _ = win.set_ignore_cursor_events(true);
        let _ = win.show();
        lift_above_other_windows(&win);
    }
}

/// 倒纸屑窗口 → 主窗口：shown（已接手画面）/ impact（第一片落进桶）/ end
#[tauri::command]
fn pour_signal(app: tauri::AppHandle, kind: String) {
    let _ = app.emit_to("main", "pour-event", kind);
}

// ------------------------------------------------------------------
// 每一批倒纸屑由谁来演：倒纸屑窗口（pour_accept）还是主窗口自己在仓里倒（pour_cancel）。
// 先到先得，只会有一边赢。以前两边各看各的表（deadline）：图集太大、窗口刚重建时，
// 主窗口等 2.6 秒没等到第一帧就在仓里倒，倒纸屑窗口那边其实已经开始画了，两边一起演
// ------------------------------------------------------------------

#[derive(Clone, Copy, PartialEq)]
enum PourClaim {
    Accepted,
    Cancelled,
}

static POUR_CLAIMS: std::sync::LazyLock<std::sync::Mutex<std::collections::HashMap<String, (PourClaim, std::time::Instant)>>> =
    std::sync::LazyLock::new(|| std::sync::Mutex::new(std::collections::HashMap::new()));

/// true = 这一边赢了（或者早就归这一边）
fn pour_claim(id: &str, want: PourClaim) -> bool {
    let Ok(mut m) = POUR_CLAIMS.lock() else {
        // 锁坏了：两边都当成“主窗口自己倒”，至少不会演两遍
        return want == PourClaim::Cancelled;
    };
    let now = std::time::Instant::now();
    m.retain(|_, (_, t)| now.duration_since(*t).as_secs() < 120);
    if let Some((c, _)) = m.get(id) {
        return *c == want;
    }
    m.insert(id.to_string(), (want, now));
    true
}

/// 倒纸屑窗口准备好了、要开画：接手这一批。false = 主窗口已经取消，别画
#[tauri::command]
fn pour_accept(app: tauri::AppHandle, id: String) -> bool {
    let ok = pour_claim(&id, PourClaim::Accepted);
    if ok {
        let _ = app.emit_to("main", "pour-event", format!("accepted:{id}"));
    }
    ok
}

/// 主窗口等不到第一帧：抢着取消。true = 抢到了，倒纸屑窗口不会再画；false = 它已经接手了
#[tauri::command]
fn pour_cancel(app: tauri::AppHandle, id: String) -> bool {
    let won = pour_claim(&id, PourClaim::Cancelled);
    if won {
        let mut stuck_unready = false;
        if let Ok(mut st) = POUR.lock() {
            st.pending.retain(|p| p.get("reqId").and_then(|v| v.as_str()) != Some(id.as_str()));
            if !st.ready && st.pending.is_empty() {
                stuck_unready = true;
            }
        }
        if stuck_unready {
            if let Some(win) = app.get_webview_window("pour") {
                let _ = win.destroy();
            }
        }
    }
    won
}

#[tauri::command]
fn pour_done(app: tauri::AppHandle) {
    if let Some(win) = app.get_webview_window("pour") {
        let _ = win.hide();
    }
    // 闲置 45 秒没再倒：销毁倒纸屑窗口，释放内存。复用单个计时线程并在锁内二次核对代数，防止误毁新窗口
    let spawn_timer = match POUR.lock() {
        Ok(mut st) => {
            st.destroy_at = Some(std::time::Instant::now() + std::time::Duration::from_secs(45));
            if st.timer_running {
                false
            } else {
                st.timer_running = true;
                true
            }
        }
        Err(_) => false,
    };
    if !spawn_timer {
        return;
    }
    let app = app.clone();
    let _ = std::thread::Builder::new().name("pour-idle".into()).spawn(move || loop {
        let (wait_dur, expected_gen) = match POUR.lock() {
            Ok(mut st) => match st.destroy_at {
                Some(deadline) => {
                    let now = std::time::Instant::now();
                    if now < deadline {
                        (Some(deadline - now), st.gen)
                    } else {
                        (None, st.gen)
                    }
                }
                None => {
                    st.timer_running = false;
                    return;
                }
            },
            Err(_) => return,
        };
        if let Some(d) = wait_dur {
            std::thread::sleep(d);
            continue;
        }
        let _build_guard = POUR_BUILD_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let should_destroy = match POUR.lock() {
            Ok(mut st) => {
                let now = std::time::Instant::now();
                match st.destroy_at {
                    Some(deadline) if st.gen == expected_gen && now >= deadline => {
                        st.ready = false;
                        st.pending.clear();
                        st.destroy_at = None;
                        st.timer_running = false;
                        true
                    }
                    Some(_) => false, // 期间又有新一轮，继续循环等新的 deadline
                    None => {
                        st.timer_running = false;
                        return;
                    }
                }
            }
            Err(_) => return,
        };
        if should_destroy {
            if let Some(win) = app.get_webview_window("pour") {
                let _ = win.destroy();
            }
            return;
        }
    });
}

#[tauri::command]
fn request_accessibility() -> bool {
    let ok = dock::request_ax_trust();
    diag::event("ax-request", serde_json::json!({ "trusted": ok }));
    ok
}

/// 直接打开「系统设置 → 隐私与安全性 → 辅助功能」。
/// 系统的授权弹窗每个 App 只弹一次，之后再请求不会有任何反应，所以用户点屏幕时直接开设置页
#[tauri::command]
fn open_accessibility() {
    open_ax_settings();
}

// ------------------------------------------------------------------
// 机身屏幕上的提示：点屏幕直接打开对应的系统设置 / 文件夹（main.js 的 setOled(…, { tap })）
// ------------------------------------------------------------------

/// macOS 主版本号（sw_vers，只问一次）
#[cfg(target_os = "macos")]
fn macos_major() -> u32 {
    static V: std::sync::OnceLock<u32> = std::sync::OnceLock::new();
    *V.get_or_init(|| {
        std::process::Command::new("/usr/bin/sw_vers")
            .arg("-productVersion")
            .output()
            .ok()
            .and_then(|o| String::from_utf8(o.stdout).ok())
            .and_then(|s| s.trim().split('.').next().and_then(|m| m.parse().ok()))
            .unwrap_or(0)
    })
}

/// 能不能打开「开机启动」的系统设置。
/// macOS 13 起开机启动（LaunchAgent）列在「通用 → 登录项 → 允许在后台」里；
/// macOS 11 / 12 的「用户与群组 → 登录项」里根本不显示它，打开也没用，就不给点
#[tauri::command]
fn can_open_login_items() -> bool {
    if cfg!(windows) {
        return true;
    }
    #[cfg(target_os = "macos")]
    if macos_major() >= 13 {
        return true;
    }
    false
}

/// 后台启动外部命令并回收子进程退出状态（避免 macOS 常驻期间残留僵尸进程）
fn spawn_reaped(mut cmd: std::process::Command) {
    if let Ok(mut child) = cmd.spawn() {
        #[cfg(unix)]
        std::thread::spawn(move || {
            let _ = child.wait();
        });
        #[cfg(not(unix))]
        let _ = &mut child;
    }
}

#[tauri::command]
fn open_login_items() -> bool {
    if !can_open_login_items() {
        return false;
    }
    #[cfg(target_os = "macos")]
    {
        let mut cmd = std::process::Command::new("/usr/bin/open");
        cmd.arg("x-apple.systempreferences:com.apple.LoginItems-Settings.extension");
        spawn_reaped(cmd);
    }
    #[cfg(windows)]
    {
        let explorer = std::env::var_os("SystemRoot")
            .map(|r| std::path::PathBuf::from(r).join("explorer.exe"))
            .unwrap_or_else(|| std::path::PathBuf::from("explorer.exe"));
        let mut cmd = std::process::Command::new(explorer);
        cmd.arg("ms-settings:startupapps");
        spawn_reaped(cmd);
    }
    true
}

/// 「MOVE ME」（没拖进「应用程序」就在运行）：打开「应用程序」文件夹；
/// 是从 dmg 里直接打开的，再在 Finder 里选中 dmg 里的 App，两个窗口一摆，拖过去就行。
/// 被系统隔离（AppTranslocation）时那个路径是临时的，选中它没意义，只开「应用程序」
#[tauri::command]
fn reveal_install_target() {
    #[cfg(target_os = "macos")]
    {
        let app = std::env::current_exe()
            .ok()
            .and_then(|exe| exe.ancestors().find(|p| p.extension().is_some_and(|x| x == "app")).map(|p| p.to_path_buf()));
        if let Some(app) = app.filter(|p| p.starts_with("/Volumes/")) {
            let mut cmd = std::process::Command::new("/usr/bin/open");
            cmd.arg("-R").arg(&app);
            spawn_reaped(cmd);
        }
        let mut cmd = std::process::Command::new("/usr/bin/open");
        cmd.arg("/Applications");
        spawn_reaped(cmd);
    }
}

/// Windows 桌面上没有回收站：打开「桌面图标设置」，勾上回收站就行
#[tauri::command]
fn open_desktop_icons() {
    #[cfg(windows)]
    {
        let rundll = std::env::var_os("SystemRoot")
            .map(|r| std::path::PathBuf::from(r).join("System32").join("rundll32.exe"))
            .unwrap_or_else(|| std::path::PathBuf::from("rundll32.exe"));
        let mut cmd = std::process::Command::new(rundll);
        cmd.args(["shell32.dll,Control_RunDLL", "desk.cpl,,0"]);
        spawn_reaped(cmd);
    }
}

/// 碎纸失败（REJECTED / ERROR）：在 Finder / 资源管理器里选中诊断日志，方便发给开发者
#[tauri::command]
fn reveal_diag_log() {
    diag::reveal();
}

/// 开发版自测：用 `SHREDDER_SELFTEST=<文件夹> npm run tauri dev` 启动时，返回这个文件夹里的文件（按名字排序，跳过隐藏文件），
/// 前端会自动碎掉它们、再倒一次纸屑，每一步写进诊断日志（selftest），不用人去拖文件。
/// 发布版永远返回空：这个开关只在开发版里有用
#[tauri::command]
fn selftest_files() -> Vec<String> {
    if !cfg!(debug_assertions) {
        return Vec::new();
    }
    let Some(dir) = std::env::var_os("SHREDDER_SELFTEST") else {
        return Vec::new();
    };
    let mut out: Vec<String> = match std::fs::read_dir(&dir) {
        Ok(rd) => rd
            .filter_map(|e| e.ok())
            .map(|e| e.path())
            .filter(|p| p.file_name().and_then(|n| n.to_str()).is_some_and(|n| !n.starts_with('.')))
            .filter_map(|p| p.to_str().map(String::from))
            .collect(),
        Err(_) => Vec::new(),
    };
    out.sort();
    diag::event("selftest-files", serde_json::json!({ "n": out.len() }));
    out
}

/// 开发版自测的实验开关：SHREDDER_SELFTEST_OPTS=noblur,nofx,noair,rapidonly（逗号分隔，见 main.js runSelftest）
#[tauri::command]
fn selftest_opts() -> String {
    if !cfg!(debug_assertions) {
        return String::new();
    }
    std::env::var("SHREDDER_SELFTEST_OPTS").unwrap_or_default()
}

// ------------------------------------------------------------------
// 托盘顶部两行权限状态。以前只在启动时生成一次文字：在系统设置里开了权限，
// 托盘还一直显示「点此开启…」，要重启才变。现在由监听废纸篓的线程每 5 秒顺便看一眼（不新开线程、不新加定时器），
// 倒纸屑时也看一眼；变了就改字，并告诉前端（permissions-changed）
// ------------------------------------------------------------------

#[cfg(target_os = "macos")]
struct PermMenu {
    ax: MenuItem<tauri::Wry>,
    /// 上次看到的辅助功能状态
    last: std::sync::Mutex<bool>,
}

#[cfg(target_os = "macos")]
fn ax_label(ready: bool) -> &'static str {
    if ready {
        "倒纸屑：已精确对准 Dock 废纸篓"
    } else {
        "倒纸屑精确对准废纸篓：点此开启辅助功能权限…"
    }
}

#[cfg(target_os = "macos")]
pub(crate) fn refresh_permission_menu(app: &tauri::AppHandle) {
    let Some(menu) = app.try_state::<PermMenu>() else {
        return;
    };
    let now = dock::ax_trusted();
    match menu.last.lock() {
        Ok(mut last) => {
            if *last == now {
                return;
            }
            *last = now;
        }
        Err(_) => return,
    }
    let _ = menu.ax.set_text(ax_label(now));
    let _ = menu.ax.set_enabled(!now);
    let st = serde_json::json!({ "accessibility": now, "axChanged": true });
    diag::event("permissions", st.clone());
    let _ = app.emit_to("main", "permissions-changed", st);
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn refresh_permission_menu(_app: &tauri::AppHandle) {}

/// 后台 15 秒巡检（遵循 AGENTS.md ≥15s 约定）：
/// 1. macOS 上同步辅助功能权限开关与托盘文字；
/// 2. 检查主显示器分辨率 / 缩放比 / Dock 或任务栏工作区是否变化，变了自动重贴边并刷新 WIN_RECT。
fn start_perm_watch(app: tauri::AppHandle) {
    let _ = std::thread::Builder::new().name("perm-watch".into()).spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_secs(15));
        #[cfg(target_os = "macos")]
        refresh_permission_menu(&app);

        if let Some(window) = app.get_webview_window("main") {
            let changed = match (win_rect(), get_target_monitor(&window)) {
                (Some(cached), Ok(mon)) => {
                    let s = mon.scale_factor();
                    let a = mon.work_area();
                    let w = PANEL_WIDTH.load(Ordering::Relaxed) as f64;
                    let nx = (a.position.x as f64 + a.size.width as f64) / s - w;
                    let ny = a.position.y as f64 / s;
                    let nh = a.size.height as f64 / s;
                    (cached.scale - s).abs() > 0.001
                        || (cached.x - nx).abs() > 1.0
                        || (cached.y - ny).abs() > 1.0
                        || (cached.h - nh).abs() > 1.0
                }
                _ => false,
            };
            if changed {
                let w = window.clone();
                let _ = window.run_on_main_thread(move || {
                    let _ = place(&w);
                });
            }
        }
    });
}

// ------------------------------------------------------------------
// 托盘「撤销」那一项：前端的撤销记录变了就告诉这里（set_undo_menu）。
// 没东西可撤销时变灰；有的话写清楚撤销的是哪个文件、还能撤销几次
// ------------------------------------------------------------------

struct UndoMenu(MenuItem<tauri::Wry>);

const UNDO_EMPTY_LABEL: &str = "撤销上一次碎纸（没有可以撤销的）";

/// count：还能撤销几批；label：前端拼好的文字（count 为 0 时不用）
#[tauri::command]
fn set_undo_menu(app: tauri::AppHandle, count: usize, label: Option<String>) {
    let Some(menu) = app.try_state::<UndoMenu>() else {
        return;
    };
    let text = match label {
        Some(l) if count > 0 && !l.trim().is_empty() => l,
        _ if count > 0 => "撤销上一次碎纸".to_string(),
        _ => UNDO_EMPTY_LABEL.to_string(),
    };
    let _ = menu.0.set_text(text);
    let _ = menu.0.set_enabled(count > 0);
}

// ------------------------------------------------------------------
// 开机自动启动（tauri-plugin-autostart：macOS 写 ~/Library/LaunchAgents，Windows 写注册表 HKCU\…\Run）
// - 第一次启动、而且装对了位置（不在 dmg 里、没被系统隔离）时默认打开，机身屏幕上说一声托盘里能关
// - 只自动打开这一次（App 数据目录里的 autostart-init）：用户关掉以后不会再被打开
// - 开发版（npm run tauri dev）不能开：会把 target/debug 里的程序登记成开机启动
// ------------------------------------------------------------------

struct AutostartMenu(CheckMenuItem<tauri::Wry>);

static AUTOSTART_NOTICE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

fn can_autostart() -> bool {
    !cfg!(debug_assertions) && install_location_issue().is_none()
}

fn autostart_label() -> &'static str {
    if cfg!(debug_assertions) {
        "开机时自动启动（打包后的版本才有）"
    } else if install_location_issue().is_some() {
        "开机时自动启动（先把我拖进「应用程序」）"
    } else {
        "开机时自动启动"
    }
}

fn autostart_enabled(app: &tauri::AppHandle) -> bool {
    use tauri_plugin_autostart::ManagerExt;
    app.autolaunch().is_enabled().unwrap_or(false)
}

/// 第一次启动：默认打开开机自动启动（只做一次）
fn autostart_first_run(app: &tauri::AppHandle) {
    if !can_autostart() {
        return;
    }
    let Ok(dir) = app.path().app_data_dir() else {
        return;
    };
    let marker = dir.join("autostart-init");
    if marker.exists() {
        return;
    }
    use tauri_plugin_autostart::ManagerExt;
    let res = app.autolaunch().enable();
    let ok = res.is_ok();
    let _ = std::fs::create_dir_all(&dir);
    let _ = std::fs::write(&marker, if ok { "on" } else { "failed" });
    if ok {
        AUTOSTART_NOTICE.store(true, Ordering::Relaxed);
    }
    diag::event("autostart", serde_json::json!({ "via": "first-run", "enabled": ok, "error": res.err().map(|e| e.to_string()) }));
}

/// 托盘「开机时自动启动」：开 ↔ 关，勾选状态以系统里真实的为准
fn toggle_autostart(app: &tauri::AppHandle) {
    use tauri_plugin_autostart::ManagerExt;
    let manager = app.autolaunch();
    let was = manager.is_enabled().unwrap_or(false);
    let res = if was { manager.disable() } else { manager.enable() };
    let now = manager.is_enabled().unwrap_or(was);
    if let Some(m) = app.try_state::<AutostartMenu>() {
        let _ = m.0.set_checked(now);
    }
    diag::event("autostart", serde_json::json!({ "via": "menu", "enabled": now, "error": res.err().map(|e| e.to_string()) }));
}

/// 前端启动后问一次：第一次启动时是不是刚打开了开机自动启动（只回答 true 一次）
#[tauri::command]
fn take_autostart_notice() -> bool {
    AUTOSTART_NOTICE.swap(false, Ordering::Relaxed)
}

/// 又打开了一次（双击了两次 / 开机启动后又手动开）：新的那个直接退出，这里把已有的机身滑出来
fn on_second_instance(app: &tauri::AppHandle) {
    diag::event("second-instance", serde_json::Value::Null);
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.emit("second-instance", ());
    }
}

fn open_ax_settings() {
    #[cfg(target_os = "macos")]
    {
        let mut cmd = std::process::Command::new("/usr/bin/open");
        cmd.arg("x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility");
        spawn_reaped(cmd);
    }
}

#[tauri::command]
fn set_pass_through(window: WebviewWindow, pass: bool) -> Result<(), String> {
    window
        .set_ignore_cursor_events(pass)
        .map_err(|err| err.to_string())
}

// ------------------------------------------------------------------
// 鼠标位置：常驻时最频繁的调用（机身展开时 60ms 一次 + 边缘唤醒线程）。
// window.cursor_position() / outer_position() 每次都要排队到主线程等回复，
// 所以改成：窗口位置在 place() 里记下来（窗口只会被 place() 挪动），
// 鼠标用系统的线程安全接口直接读（macOS CGEventGetLocation、Windows GetCursorPos），不碰主线程。
// ------------------------------------------------------------------

#[derive(Clone, Copy)]
struct WinRect {
    /// 逻辑坐标（macOS 是点，Windows 是 物理像素 / 缩放）
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    scale: f64,
    updated_at: std::time::Instant,
}

static WIN_RECT: std::sync::Mutex<Option<WinRect>> = std::sync::Mutex::new(None);

fn win_rect() -> Option<WinRect> {
    WIN_RECT.lock().ok().and_then(|g| *g)
}

/// 鼠标在屏幕上的位置（逻辑坐标，和 WinRect 同一套）
#[cfg(target_os = "macos")]
fn cursor_native(_scale: f64) -> Option<(f64, f64)> {
    use std::ffi::c_void;
    #[repr(C)]
    struct CGPoint {
        x: f64,
        y: f64,
    }
    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGEventCreate(source: *const c_void) -> *mut c_void;
        fn CGEventGetLocation(event: *mut c_void) -> CGPoint;
    }
    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFRelease(cf: *const c_void);
    }
    unsafe {
        let ev = CGEventCreate(std::ptr::null());
        if ev.is_null() {
            return None;
        }
        let p = CGEventGetLocation(ev);
        CFRelease(ev as *const c_void);
        Some((p.x, p.y))
    }
}

#[cfg(windows)]
fn cursor_native(scale: f64) -> Option<(f64, f64)> {
    #[repr(C)]
    struct POINT {
        x: i32,
        y: i32,
    }
    #[link(name = "user32")]
    extern "system" {
        fn GetCursorPos(p: *mut POINT) -> i32;
    }
    let mut p = POINT { x: 0, y: 0 };
    if unsafe { GetCursorPos(&mut p) } == 0 {
        return None;
    }
    let s = if scale > 0.0 { scale } else { 1.0 };
    Some((p.x as f64 / s, p.y as f64 / s))
}

#[cfg(not(any(target_os = "macos", windows)))]
fn cursor_native(_scale: f64) -> Option<(f64, f64)> {
    None
}

/// 鼠标相对主窗口左上角（逻辑坐标）。拿不到缓存时退回 Tauri 的接口
fn pointer_fast() -> Option<Pointer> {
    let r = win_rect()?;
    let (cx, cy) = cursor_native(r.scale)?;
    Some(Pointer { x: cx - r.x, y: cy - r.y })
}

/// async：不在主线程上执行（同步命令默认跑在主线程）
#[tauri::command]
async fn pointer(window: WebviewWindow) -> Result<Pointer, String> {
    if let Some(p) = pointer_fast() {
        return Ok(p);
    }
    let cursor = window.cursor_position().map_err(|err| err.to_string())?;
    let origin = window.outer_position().map_err(|err| err.to_string())?;
    let scale = window.scale_factor().map_err(|err| err.to_string())?;
    Ok(Pointer {
        x: (cursor.x - origin.x as f64) / scale,
        y: (cursor.y - origin.y as f64) / scale,
    })
}

// ------------------------------------------------------------------
// 边缘唤醒：机身收着、鼠标离屏幕边远的时候，网页里的指针检测会睡着，
// 这个原生线程每 90ms 看一眼鼠标（只是读个坐标，不经过网页），
// 鼠标一进入右侧边缘区域就发 pointer-wake 把它叫醒。
// ------------------------------------------------------------------

/// 边缘区域宽度（CSS px，跟前端的 170 × 缩放一致），存成 f64 的 bits
static WAKE_ZONE: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0x4065400000000000); // 170.0

#[tauri::command]
fn set_wake_zone(px: f64) {
    if px.is_finite() && px > 10.0 {
        WAKE_ZONE.store(px.to_bits(), std::sync::atomic::Ordering::Relaxed);
    }
}

/// 网页里的指针检测睡着时才需要这个线程盯着；醒着时直接挂起在 Condvar 上（零唤醒零 CPU）
static EDGE_WATCH: std::sync::LazyLock<(std::sync::Mutex<bool>, std::sync::Condvar)> =
    std::sync::LazyLock::new(|| (std::sync::Mutex::new(false), std::sync::Condvar::new()));

#[tauri::command]
fn set_edge_watch(on: bool) {
    let (lock, cvar) = &*EDGE_WATCH;
    if let Ok(mut g) = lock.lock() {
        *g = on;
        if on {
            cvar.notify_one();
        }
    }
}

fn start_wake_watch(app: tauri::AppHandle) {
    let _ = std::thread::Builder::new().name("edge-wake".into()).spawn(move || {
        use std::sync::atomic::Ordering::Relaxed;
        let (lock, cvar) = &*EDGE_WATCH;
        loop {
            {
                let Ok(mut g) = lock.lock() else { return };
                while !*g {
                    g = match cvar.wait(g) {
                        Ok(guard) => guard,
                        Err(_) => return,
                    };
                }
            }
            std::thread::sleep(std::time::Duration::from_millis(90));
            if !lock.lock().map(|g| *g).unwrap_or(false) {
                continue;
            }
            let zone = f64::from_bits(WAKE_ZONE.load(Relaxed));
            // 快速路径：缓存的窗口位置 + 系统鼠标接口（不碰主线程）
            let near = if let Some((r, (cx, cy))) = win_rect().and_then(|r| cursor_native(r.scale).map(|c| (r, c))) {
                cx >= r.x + r.w - zone && cx <= r.x + r.w + 2.0 && cy >= r.y - 30.0 && cy <= r.y + r.h + 30.0
            } else {
                // 后备：Tauri 接口（要排到主线程），慢一点问
                std::thread::sleep(std::time::Duration::from_millis(160));
                let Some(win) = app.get_webview_window("main") else { continue };
                let (Ok(c), Ok(o), Ok(size), Ok(scale)) =
                    (win.cursor_position(), win.outer_position(), win.outer_size(), win.scale_factor())
                else {
                    continue;
                };
                let z = zone * scale;
                let right = o.x as f64 + size.width as f64;
                let top = o.y as f64;
                let bottom = top + size.height as f64;
                c.x >= right - z && c.x <= right + 2.0 * scale && c.y >= top - 30.0 * scale && c.y <= bottom + 30.0 * scale
            };
            if near {
                if let Ok(mut g) = lock.lock() {
                    *g = false;
                }
                let _ = app.emit_to("main", "pointer-wake", ());
            }
        }
    });
}

/// macOS Force Touch 触控板微震反馈 (0 = Generic, 1 = Alignment, 2 = LevelChange)
#[tauri::command]
fn haptic(window: WebviewWindow, pattern: Option<isize>) {
    #[cfg(target_os = "macos")]
    {
        let pat = pattern.unwrap_or(1);
        let _ = window.run_on_main_thread(move || unsafe {
            if let Some(cls) = objc2::runtime::AnyClass::get(c"NSHapticFeedbackManager") {
                let performer: *mut objc2::runtime::AnyObject =
                    objc2::msg_send![cls, defaultPerformer];
                if !performer.is_null() {
                    // NSHapticFeedbackPerformanceTimeNow = 1
                    let _: () = objc2::msg_send![performer, performFeedbackPattern: pat, performanceTime: 1usize];
                }
            }
        });
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (window, pattern);
    }
}

fn get_target_monitor(window: &WebviewWindow) -> Result<tauri::Monitor, String> {
    if let Ok(val) = std::env::var("SHREDDER_MONITOR") {
        if let Ok(monitors) = window.available_monitors() {
            let val_lower = val.trim().to_lowercase();
            if val_lower == "external" || val_lower == "secondary" || val_lower == "sidecar" || val_lower == "1" {
                if let Ok(Some(primary)) = window.primary_monitor() {
                    if let Some(other) = monitors.into_iter().find(|m| m.name() != primary.name()) {
                        return Ok(other);
                    }
                }
            } else if let Ok(idx) = val.parse::<usize>() {
                if let Some(m) = monitors.into_iter().nth(idx) {
                    return Ok(m);
                }
            }
        }
    }
    window
        .primary_monitor()
        .map_err(|err| err.to_string())?
        .ok_or_else(|| "找不到主屏幕".to_string())
}

fn place(window: &WebviewWindow) -> Result<(), String> {
    let monitor = get_target_monitor(window)?;
    let area = monitor.work_area();
    let scale = monitor.scale_factor();
    let width = (PANEL_WIDTH.load(Ordering::Relaxed) as f64 * scale).round() as u32;
    let height = area.size.height;
    let x = area.position.x + area.size.width as i32 - width as i32;
    let y = area.position.y;
    if let Ok(mut g) = WIN_RECT.lock() {
        *g = Some(WinRect {
            x: x as f64 / scale,
            y: y as f64 / scale,
            w: width as f64 / scale,
            h: height as f64 / scale,
            scale,
            updated_at: std::time::Instant::now(),
        });
    }

    let current_pos = window.outer_position().map_err(|err| err.to_string())?;
    let current_size = window.outer_size().map_err(|err| err.to_string())?;
    if current_pos.x != x || current_pos.y != y {
        window
            .set_position(Position::Physical(PhysicalPosition::new(x, y)))
            .map_err(|err| err.to_string())?;
    }
    if current_size.width != width || current_size.height != height {
        window
            .set_size(Size::Physical(PhysicalSize::new(width, height)))
            .map_err(|err| err.to_string())?;
    }
    let _ = window.set_visible_on_all_workspaces(true);
    lift_above_other_windows(window);
    Ok(())
}

fn lift_above_other_windows(window: &WebviewWindow) {
    #[cfg(target_os = "macos")]
    {
        let w = window.clone();
        let _ = window.run_on_main_thread(move || unsafe {
            let Ok(raw) = w.ns_window() else {
                return;
            };
            let ns = raw as *mut objc2::runtime::AnyObject;
            if ns.is_null() {
                return;
            }
            // NSStatusWindowLevel。比普通窗口高，工作区又不盖住菜单栏。
            let _: () = objc2::msg_send![ns, setLevel: 25isize];
            let _: () = objc2::msg_send![ns, setHidesOnDeactivate: false];
        });
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = window.set_always_on_top(true);
    }
}

fn build_edition() -> &'static str {
    if cfg!(debug_assertions) {
        "dev"
    } else if option_env!("SHREDDER_EDITION") == Some("official") {
        "official"
    } else {
        "community"
    }
}

fn build_id() -> Option<&'static str> {
    option_env!("SHREDDER_BUILD_ID").filter(|s| !s.is_empty())
}

#[tauri::command]
fn about_info(app: tauri::AppHandle) -> serde_json::Value {
    serde_json::json!({
        "version": app.package_info().version.to_string(),
        "edition": build_edition(),
        "buildId": build_id(),
        "os": std::env::consts::OS,
        "arch": std::env::consts::ARCH,
    })
}

#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    let allowed = url == "https://github.com/LionZLH/screen-shredder"
        || url.starts_with("https://github.com/LionZLH/screen-shredder/")
        || url == "https://gitee.com/EvanWorks/screen-shredder-releases"
        || url.starts_with("https://gitee.com/EvanWorks/screen-shredder-releases/");
    if !allowed {
        return Err("仅支持打开官方项目主页链接".into());
    }
    #[cfg(target_os = "macos")]
    {
        let mut cmd = std::process::Command::new("/usr/bin/open");
        cmd.arg(&url);
        spawn_reaped(cmd);
    }
    #[cfg(windows)]
    {
        let mut cmd = std::process::Command::new("rundll32");
        cmd.args(["url.dll,FileProtocolHandler", &url]);
        spawn_reaped(cmd);
    }
    Ok(())
}

fn open_about_window(app: &tauri::AppHandle) {
    if let Some(win) = app.get_webview_window("about") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
        return;
    }
    if let Ok(win) = tauri::WebviewWindowBuilder::new(
        app,
        "about",
        tauri::WebviewUrl::App("about.html".into()),
    )
    .title("关于屏幕碎纸机")
    .inner_size(680.0, 446.0)
    .resizable(false)
    .maximizable(false)
    .minimizable(false)
    .background_color(tauri::window::Color(21, 23, 26, 255))
    .center()
    .focused(true)
    .build()
    {
        let _ = win.show();
        let _ = win.set_focus();
    }
}

fn setup_tray(app: &tauri::App) -> tauri::Result<()> {
    #[cfg(target_os = "macos")]
    let (ax_status, sep0) = {
        let ax_ready = dock::ax_trusted();
        let ax_status = MenuItem::with_id(app, "ax-status", ax_label(ax_ready), !ax_ready, None::<&str>)?;
        // 记下这一行：辅助功能开了 / 关了以后改字（refresh_permission_menu）
        app.manage(PermMenu {
            ax: ax_status.clone(),
            last: std::sync::Mutex::new(ax_ready),
        });
        let sep0 = PredefinedMenuItem::separator(app)?;
        (ax_status, sep0)
    };
    // 「选择文件 / 文件夹放入回收站」去掉了：拖进机身就能碎，用不上选择框
    let dump = MenuItem::with_id(app, "dump", "倒掉纸屑", true, None::<&str>)?;
    // 一开始先灰着：前端启动后马上按撤销记录改（set_undo_menu）
    let undo = MenuItem::with_id(app, "undo", UNDO_EMPTY_LABEL, false, None::<&str>)?;
    app.manage(UndoMenu(undo.clone()));
    let reset_count = MenuItem::with_id(app, "reset-count", "计数器清零（也可以长按机身屏幕 1 秒）", true, None::<&str>)?;
    let theme = MenuItem::with_id(app, "theme", "切换主题（长按机身铭牌可自由搭配）", true, None::<&str>)?;
    let version = app.package_info().version.to_string();
    let edition = build_edition();
    let update_label = match (cfg!(feature = "updater"), edition) {
        (true, "official") => format!("检查更新（官方版 v{version}）"),
        (true, "dev") => format!("检查更新（开发版 v{version}）"),
        (true, _) => format!("检查更新（当前 v{version}）"),
        (false, "official") => format!("v{version} · 官方发行版"),
        (false, "dev") => format!("v{version} · 开发版（不自动更新）"),
        (false, _) => format!("v{version} · 社区自编译版（不自动更新）"),
    };
    let update = MenuItem::with_id(app, "update", update_label, cfg!(feature = "updater"), None::<&str>)?;
    let perf = MenuItem::with_id(app, "perf", "性能面板（再点一次关闭）", true, None::<&str>)?;
    let diag_item = MenuItem::with_id(app, "diag", "打开诊断日志（反馈问题时附上）", true, None::<&str>)?;
    let about = MenuItem::with_id(app, "about", "关于屏幕碎纸机…", true, None::<&str>)?;
    let sep = PredefinedMenuItem::separator(app)?;
    let autostart = CheckMenuItem::with_id(app, "autostart", autostart_label(), can_autostart(), autostart_enabled(app.handle()), None::<&str>)?;
    app.manage(AutostartMenu(autostart.clone()));
    let quit = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;
    // 以前第一行是「快捷键删除 / 在 Finder 里删除也碎纸」：这个功能已经去掉，只有拖进机身的才碎
    let mut items: Vec<&dyn tauri::menu::IsMenuItem<tauri::Wry>> = Vec::new();
    #[cfg(target_os = "macos")]
    {
        items.push(&ax_status);
        items.push(&sep0);
    }
    let main_items: [&dyn tauri::menu::IsMenuItem<tauri::Wry>; 4] = [&dump, &undo, &reset_count, &theme];
    items.extend(main_items);
    items.push(&sep);
    items.push(&autostart);
    // 性能面板只给开发版（npm run tauri dev）：发布版的用户用不上，反馈卡顿时看诊断日志里 feed 的 eng 就行
    if cfg!(debug_assertions) {
        items.push(&perf);
    }
    let tail: [&dyn tauri::menu::IsMenuItem<tauri::Wry>; 4] = [&diag_item, &update, &about, &quit];
    items.extend(tail);
    let menu = Menu::with_items(app, &items)?;

    let mut tray = TrayIconBuilder::new()
        .tooltip("屏幕碎纸机")
        .menu(&menu)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "quit" => app.exit(0),
            "dump" => emit(app, "menu-dump"),
            "undo" => emit(app, "menu-undo"),
            "reset-count" => emit(app, "menu-reset-count"),
            "perf" => emit(app, "menu-perf"),
            "theme" => emit(app, "menu-theme"),
            "autostart" => toggle_autostart(app),
            "diag" => diag::reveal(),
            "about" => open_about_window(app),
            "update" => {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.show();
                }
                updater::check_from_menu(app);
            }
            "ax-status" => {
                if !dock::request_ax_trust() {
                    open_ax_settings();
                }
            }
            _ => {}
        });

    if let Ok(icon) = tauri::image::Image::from_bytes(include_bytes!("../icons/tray-template.png")) {
        tray = tray.icon(icon);
    } else if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }

    #[cfg(target_os = "macos")]
    {
        tray = tray.icon_as_template(true);
    }

    tray.build(app)?;
    // 自测时看托盘建好了没有、自启动项是什么状态（菜单本身没法从脚本里点开看）
    diag::event(
        "tray",
        serde_json::json!({
            "edition": edition,
            "autostartAllowed": can_autostart(),
            "autostartOn": autostart_enabled(app.handle()),
            "perf": cfg!(debug_assertions)
        }),
    );
    Ok(())
}

fn emit(app: &tauri::AppHandle, event: &str) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        // 注意：不要在这里强改 set_ignore_cursor_events(false)，否则会与前端 passThrough 缓存失步，
        // 导致主窗口收起后右侧 390px 屏幕区域永久吞掉底层鼠标点击；穿透状态统一由前端 syncChrome 管理
        let _ = window.emit(event, ());
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // 系统对话框插件已经去掉：托盘里的「选择文件 / 文件夹」删了，别处也没用到
    // 单实例插件必须第一个注册（文档要求）。注意：开发版和装好的版本 identifier 一样，
    // 装好的那个开着时跑 npm run tauri dev，开发版会直接退出，先把装好的退掉
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| on_second_instance(app)))
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, None));
    updater::attach(builder)
        .invoke_handler(tauri::generate_handler![
            updater::check_update,
            updater::install_update,
            updater::app_version,
            updater::updater_enabled,
            install_location_issue,
            set_wake_zone,
            set_edge_watch,
            move_to_trash,
            diag_append,
            restore_from_trash,
            undo_keep,
            undo_forget,
            ready,
            pin_window,
            set_pass_through,
            set_panel_width,
            start_pour,
            pour_pending,
            pour_signal,
            pour_done,
            pour_reveal,
            pour_accept,
            pour_cancel,
            request_accessibility,
            open_accessibility,
            can_open_login_items,
            open_login_items,
            reveal_install_target,
            open_desktop_icons,
            reveal_diag_log,
            selftest_files,
            selftest_opts,
            set_undo_menu,
            take_autostart_notice,
            about_info,
            open_external_url,
            pointer,
            haptic
        ])
        .setup(|app| {
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);

            if let Ok(dir) = app.path().app_data_dir() {
                trash::init_undo_store(dir); // 读回上次的撤销记录
            }
            if let Ok(dir) = app.path().app_log_dir() {
                diag::init(dir, &app.package_info().version.to_string(), build_edition(), build_id());
            }
            // 不再监听废纸篓（Finder 里删除触发碎纸的功能去掉了：卸载一个 App 就会碎上百张）
            start_perm_watch(app.handle().clone());
            updater::start(app.handle().clone());
            start_wake_watch(app.handle().clone());
            autostart_first_run(app.handle()); // 要在 setup_tray 前面：托盘里的勾选状态才对
            setup_tray(app)?;
            if let Some(window) = app.get_webview_window("main") {
                let _ = place(&window);
                let _ = window.set_ignore_cursor_events(true);
                let win_ev = window.clone();
                window.on_window_event(move |ev| {
                    if matches!(ev, tauri::WindowEvent::ScaleFactorChanged { .. }) {
                        let _ = place(&win_ev);
                    }
                });
                let fallback = window.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_secs(2));
                    if !MAIN_READY.load(Ordering::Acquire) {
                        let _ = fallback.set_ignore_cursor_events(true);
                        let _ = fallback.show();
                    }
                });
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("屏幕碎纸机启动失败");
}
