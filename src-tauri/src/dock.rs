//! 找到系统废纸篓在屏幕上的位置，给“倒纸屑”动画当落点。
//! macOS：Dock 上的废纸篓。Windows：桌面上的回收站图标（见文件末尾）。
//! 找不到时返回 Err(原因)，前端改用“虚拟废纸篓”（从屏幕底边冒出一个桶来接）。
//!
//! 1. 有“辅助功能”权限：直接问 Dock 进程里那个废纸篓项（AXTrashDockItem）的矩形，并剥除槽位间距与贴屏幕边一侧 20pt
//!    运行指示点留白，换算出真实图标正方形，像素级对准（Dock 在左/下/右、自动缩放、自动隐藏都对），同时把无权限估算偏差记进 `dock-calib.txt`。
//! 2. 没有权限：读 Dock 的设置（方向、图标大小、固定了哪些 App）+ 正在运行的 App 数 + `dock-calib.txt` 校准值，
//!    推算 Dock 最右（竖放时最下）那个格子的真实图标位置，同样使用系统废纸篓原图播放放大吞纸动画。
//!
//! 坐标都是“逻辑点”，原点在主屏左上角（和 AX、Tauri 逻辑坐标一致）。

use serde::Serialize;

#[derive(Clone, Copy, Debug, Serialize)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DockTrash {
    pub rect: Rect,
    /// bottom / left / right
    pub side: String,
    /// true = 用辅助功能拿到的真实位置；false = 估算
    pub exact: bool,
    /// Dock 当前藏起来了（自动隐藏）：纸屑飞到屏幕边缘就算进去了
    pub hidden: bool,
}

/// Dock 上废纸篓图标的图片（满的那个），给倒纸屑动画画“放大、吸进去”的假图标用。
/// 依次试：Dock 自己的资源 → 系统图标库（用 sips 转成 PNG）。都拿不到就返回 None，前端跳过图标动画。
#[cfg(target_os = "macos")]
fn has_modern_dock_trash_icon() -> bool {
    use std::sync::OnceLock;
    static MODERN: OnceLock<bool> = OnceLock::new();
    *MODERN.get_or_init(|| {
        std::path::Path::new("/System/Library/CoreServices/Dock.app/Contents/Resources/s-trashfull@2x.png").exists()
            || std::path::Path::new("/System/Library/CoreServices/Dock.app/Contents/Resources/s-trashfull.png").exists()
    })
}

#[cfg(target_os = "macos")]
pub fn trash_icon_data_url() -> Option<String> {
    use std::sync::OnceLock;
    static ICON: OnceLock<Option<String>> = OnceLock::new();
    ICON.get_or_init(|| {
        let dock_res = "/System/Library/CoreServices/Dock.app/Contents/Resources";
        // macOS Tahoe / 26+ 使用 Liquid Glass 风格 s-trashfull@2x.png，旧版系统回退 trashfull@2x.png
        for name in [
            "s-trashfull@2x.png",
            "s-trashfull.png",
            "trashfull@2x.png",
            "trashfull.png",
        ] {
            let path = format!("{dock_res}/{name}");
            if let Ok(raw) = std::fs::read(&path) {
                if raw.len() > 64 && raw.starts_with(&[0x89, b'P', b'N', b'G']) {
                    return Some(format!("data:image/png;base64,{}", crate::trash::encode_base64(&raw)));
                }
            }
        }
        let icns = "/System/Library/CoreServices/CoreTypes.bundle/Contents/Resources/FullTrashIcon.icns";
        if std::path::Path::new(icns).exists() {
            let out = std::env::temp_dir().join("shredder-trash-icon.png");
            let ok = std::process::Command::new("/usr/bin/sips")
                .args(["-s", "format", "png", "-Z", "256", icns, "--out"])
                .arg(&out)
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status()
                .map(|st| st.success())
                .unwrap_or(false);
            if ok {
                if let Ok(raw) = std::fs::read(&out) {
                    let _ = std::fs::remove_file(&out);
                    if raw.len() > 64 {
                        return Some(format!("data:image/png;base64,{}", crate::trash::encode_base64(&raw)));
                    }
                }
            }
        }
        None
    })
    .clone()
}

#[cfg(not(any(target_os = "macos", windows)))]
pub fn trash_icon_data_url() -> Option<String> {
    None
}

#[cfg(not(any(target_os = "macos", windows)))]
pub fn locate(_screen: Rect, _work: Rect, _scale: f64) -> Result<DockTrash, &'static str> {
    Err("unsupported")
}

#[cfg(not(target_os = "macos"))]
pub fn ax_trusted() -> bool {
    true
}

#[cfg(not(target_os = "macos"))]
pub fn request_ax_trust() -> bool {
    true
}

#[cfg(target_os = "macos")]
pub fn ax_trusted() -> bool {
    ax::trusted()
}

/// 弹出系统的“允许辅助功能”对话框，并把本 App 加进列表
#[cfg(target_os = "macos")]
pub fn request_ax_trust() -> bool {
    ax::request_trust()
}

#[cfg(any(target_os = "macos", test))]
/// 从 Dock 的 `AXTrashDockItem` 槽位矩形里剥出真实图标正方形：
/// - 新版 macOS（存在 `s-trashfull@2x.png`）：256×256 图标在槽位矩形内双向居中渲染（实测与真像素偏差 < 0.2pt）。
/// - 旧版 macOS（仅 `trashfull@2x.png`）：垂直于排列方向在贴屏幕边一侧留有约 20pt 指示圆点带，图标贴内侧对齐。
fn icon_rect_from_ax_item_mode(x: f64, y: f64, w: f64, h: f64, side: &str, modern: bool) -> Rect {
    if modern {
        let tile = match side {
            "left" | "right" => (h * 84.0 / 88.0).min(w),
            _ => (w * 84.0 / 88.0).min(h),
        };
        return Rect {
            x: x + (w - tile) / 2.0,
            y: y + (h - tile) / 2.0,
            w: tile,
            h: tile,
        };
    }
    match side {
        "left" => {
            let tile = (h * 84.0 / 88.0).min(w);
            Rect {
                x: x + w - tile,
                y: y + (h - tile) / 2.0,
                w: tile,
                h: tile,
            }
        }
        "right" => {
            let tile = (h * 84.0 / 88.0).min(w);
            Rect {
                x,
                y: y + (h - tile) / 2.0,
                w: tile,
                h: tile,
            }
        }
        _ => {
            let tile = (w * 84.0 / 88.0).min(h);
            Rect {
                x: x + (w - tile) / 2.0,
                y,
                w: tile,
                h: tile,
            }
        }
    }
}

#[cfg(target_os = "macos")]
fn icon_rect_from_ax_item(x: f64, y: f64, w: f64, h: f64, side: &str) -> Rect {
    icon_rect_from_ax_item_mode(x, y, w, h, side, has_modern_dock_trash_icon())
}

#[cfg(target_os = "macos")]
pub fn locate(screen: Rect, work: Rect, _scale: f64) -> Result<DockTrash, &'static str> {
    let prefs = read_prefs();

    if ax::trusted() {
        if let Some(pid) = dock_pid_cached(false) {
            let found = ax::trash_rect(pid).or_else(|| dock_pid_cached(true).and_then(ax::trash_rect));
            if let Some((x, y, w, h)) = found {
                if w > 1.0 && h > 1.0 {
                    let inside = x >= screen.x - 1.0
                        && y >= screen.y - 1.0
                        && x + w <= screen.x + screen.w + 1.0
                        && y + h <= screen.y + screen.h + 1.0;

                    if !inside {
                        // 区分「在本屏边缘自动隐藏」与「Dock 实际停在另一块显示器」
                        let cx = x + w / 2.0;
                        let cy = y + h / 2.0;
                        let parked_near_edge = match prefs.orientation.as_str() {
                            "left" => {
                                cy >= screen.y - 2.0
                                    && cy <= screen.y + screen.h + 2.0
                                    && x + w >= screen.x - 200.0
                                    && x <= screen.x + 16.0
                            }
                            "right" => {
                                cy >= screen.y - 2.0
                                    && cy <= screen.y + screen.h + 2.0
                                    && x >= screen.x + screen.w - 16.0
                                    && x <= screen.x + screen.w + 200.0
                            }
                            _ => {
                                cx >= screen.x - 2.0
                                    && cx <= screen.x + screen.w + 2.0
                                    && y >= screen.y + screen.h - 16.0
                                    && y <= screen.y + screen.h + 200.0
                            }
                        };
                        if !parked_near_edge {
                            return Err("offscreen");
                        }
                    }

                    let rect = if inside {
                        icon_rect_from_ax_item(x, y, w, h, &prefs.orientation)
                    } else {
                        Rect { x, y, w, h }
                    };

                    // 后台更新无权限估算的自动校准值（直接拿 minimized=0 的无权限估算与真实图标中心对比，
                    // 把常驻最小化窗口 / 接力图标的偏移一并记入 dock-calib.txt）
                    if inside {
                        let prefs_bg = prefs.clone();
                        tauri::async_runtime::spawn_blocking(move || {
                            let (est_unpriv, detail, gap_used) = estimate_inner(&prefs_bg, screen, work, 0.0, true);
                            let dx = (est_unpriv.rect.x + est_unpriv.rect.w / 2.0) - (rect.x + rect.w / 2.0);
                            let dy = (est_unpriv.rect.y + est_unpriv.rect.h / 2.0) - (rect.y + rect.h / 2.0);
                            crate::diag::event(
                                "dock-calib",
                                serde_json::json!({
                                    "exact": rect,
                                    "est": est_unpriv.rect,
                                    "dx": dx,
                                    "dy": dy,
                                    "tile": prefs_bg.tilesize,
                                    "pinned": prefs_bg.pinned_units,
                                    "others": prefs_bg.others_units,
                                    "recents": prefs_bg.show_recents,
                                    "side": prefs_bg.orientation,
                                    "detail": detail,
                                }),
                            );
                            // 满屏自动缩比时已由可见工作区留白 gap 直接反推 pitch 与总跨度（误差 < 1pt），
                            // 此时跳过写入 dock-calib.txt，避免 gap_pitch 平坦平台把二分搜索推向边界 -6.0 污染后续未缩比估算。
                            if !gap_used {
                                let target = if prefs_bg.orientation == "bottom" {
                                    rect.x + rect.w / 2.0
                                } else {
                                    rect.y + rect.h / 2.0
                                };
                                let corr = solve_corr_tiles(&prefs_bg.orientation, target, |mid| {
                                    estimate_inner(&prefs_bg, screen, work, mid, false).0.rect
                                });
                                save_corr(corr);
                            }
                        });
                    }

                    return Ok(DockTrash {
                        rect,
                        side: prefs.orientation,
                        exact: true,
                        hidden: !inside,
                    });
                }
            }
        }
    }

    let est = estimate(&prefs, screen, work, load_corr()).0;
    // 主屏没留出 Dock 边距，且系统没开「自动隐藏 Dock」：说明 Dock 在另一块显示器上
    if est.hidden && !prefs.autohide {
        return Err("offscreen");
    }
    Ok(est)
}

#[cfg(any(target_os = "macos", test))]
fn pitch_of(tile: f64) -> f64 {
    tile * 88.0 / 84.0
}

#[cfg(target_os = "macos")]
fn corr_path() -> Option<std::path::PathBuf> {
    let home = std::env::var_os("HOME")?;
    Some(std::path::PathBuf::from(home).join("Library/Application Support/com.ggzyyx.shredder/dock-calib.txt"))
}

#[cfg(target_os = "macos")]
fn load_corr() -> f64 {
    corr_path()
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|s| s.trim().parse::<f64>().ok())
        .filter(|v| v.is_finite() && v.abs() <= 6.0)
        .unwrap_or(0.0)
}

#[cfg(target_os = "macos")]
fn save_corr(tiles: f64) {
    if !tiles.is_finite() || tiles.abs() > 6.0 {
        return;
    }
    let tiles = (tiles * 10.0).round() / 10.0;
    if (load_corr() - tiles).abs() < 0.05 {
        return;
    }
    if let Some(p) = corr_path() {
        if let Some(dir) = p.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let _ = std::fs::write(p, format!("{tiles}\n"));
    }
}

#[cfg(target_os = "macos")]
#[derive(Clone)]
struct Prefs {
    orientation: String,
    tilesize: f64,
    show_recents: bool,
    autohide: bool,
    pinned_ids: Vec<String>,
    pinned_units: f64,
    others_units: f64,
    recent_ids: Vec<String>,
}

#[cfg(target_os = "macos")]
fn defaults_read(key: &str) -> Option<String> {
    let out = std::process::Command::new("/usr/bin/defaults")
        .args(["read", "com.apple.dock", key])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    Some(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

#[cfg(target_os = "macos")]
fn plist_values(text: &str, key: &str) -> Vec<String> {
    let mut out = Vec::new();
    for line in text.lines() {
        let line = line.trim();
        let rest = if let Some(r) = line.strip_prefix(&format!("\"{key}\"")) {
            r
        } else if let Some(r) = line.strip_prefix(key) {
            r
        } else {
            continue;
        };
        let Some(v) = rest.trim_start().strip_prefix('=') else {
            continue;
        };
        let v = v.trim().trim_end_matches(';').trim().trim_matches('"').to_string();
        out.push(v);
    }
    out
}

#[cfg(target_os = "macos")]
fn tile_units(text: &str) -> f64 {
    plist_values(text, "tile-type")
        .iter()
        .map(|t| if t == "small-spacer-tile" { 0.5 } else { 1.0 })
        .sum()
}

#[cfg(target_os = "macos")]
static PREFS_CACHE: std::sync::LazyLock<std::sync::Mutex<Option<(std::time::Instant, Prefs)>>> =
    std::sync::LazyLock::new(|| std::sync::Mutex::new(None));

/// 诊断用：Dock 设置缓存距离上次刷新过了多少毫秒（非 macOS 为 None）
pub fn prefs_cache_age_ms() -> Option<u64> {
    #[cfg(target_os = "macos")]
    {
        PREFS_CACHE
            .lock()
            .ok()?
            .as_ref()
            .map(|(at, _)| at.elapsed().as_millis() as u64)
    }
    #[cfg(not(target_os = "macos"))]
    {
        None
    }
}

#[cfg(target_os = "macos")]
fn read_prefs() -> Prefs {
    use std::time::{Duration, Instant};
    if let Ok(cache) = PREFS_CACHE.lock() {
        if let Some((at, p)) = cache.as_ref() {
            if at.elapsed() < Duration::from_secs(2) {
                return p.clone();
            }
        }
    }

    let orientation = match defaults_read("orientation").as_deref() {
        Some("left") => "left".to_string(),
        Some("right") => "right".to_string(),
        _ => "bottom".to_string(),
    };
    let tilesize = defaults_read("tilesize")
        .and_then(|v| v.parse::<f64>().ok())
        .filter(|v| *v >= 16.0 && *v <= 128.0)
        .unwrap_or(48.0);
    let show_recents = defaults_read("show-recents").map(|v| v != "0").unwrap_or(true);
    let autohide = defaults_read("autohide").is_some_and(|v| v == "1" || v.eq_ignore_ascii_case("true"));
    let apps = defaults_read("persistent-apps").unwrap_or_default();
    let others = defaults_read("persistent-others").unwrap_or_default();
    let recents = defaults_read("recent-apps").unwrap_or_default();

    let prefs = Prefs {
        orientation,
        tilesize,
        show_recents,
        autohide,
        pinned_ids: plist_values(&apps, "bundle-identifier"),
        pinned_units: tile_units(&apps),
        others_units: tile_units(&others),
        recent_ids: plist_values(&recents, "bundle-identifier"),
    };
    if let Ok(mut cache) = PREFS_CACHE.lock() {
        *cache = Some((Instant::now(), prefs.clone()));
    }
    prefs
}

#[cfg(any(target_os = "macos", test))]
fn solve_corr_tiles<F>(side: &str, target: f64, eval_rect: F) -> f64
where
    F: Fn(f64) -> Rect,
{
    let mut lo = -6.0f64;
    let mut hi = 6.0f64;
    for _ in 0..16 {
        let mid = (lo + hi) * 0.5;
        let r = eval_rect(mid);
        let cur = if side == "bottom" {
            r.x + r.w / 2.0
        } else {
            r.y + r.h / 2.0
        };
        if cur < target {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    (lo + hi) * 0.5
}

#[cfg(any(target_os = "macos", test))]
#[allow(clippy::too_many_arguments)]
fn estimate_geometry_inner(
    side: &str,
    base_tile: f64,
    items: f64,
    seps: f64,
    corr_tiles: f64,
    screen: Rect,
    work: Rect,
    modern: bool,
    use_gap_shrink: bool,
    running_total: usize,
    running_unpinned: usize,
    recents: usize,
) -> (DockTrash, serde_json::Value, bool) {
    let gap_bottom = (screen.y + screen.h) - (work.y + work.h);
    let gap_left = work.x - screen.x;
    let gap_right = (screen.x + screen.w) - (work.x + work.w);
    let gap = match side {
        "left" => gap_left,
        "right" => gap_right,
        _ => gap_bottom,
    };
    let hidden = gap < 8.0;

    // macOS Dock 真实几何定律（AX 实测反推，误差 < 0.01pt）：
    // - 普通/文件夹/废纸篓项占 1.0 * pitch，分隔线 AXSeparatorDockItem 恒为 0.45 * pitch
    // - 图标过多触发自动缩比时，Dock 两侧各留 (pitch - 6pt) 页边距：
    //     slot_units * pitch + 2 * (pitch - 6) <= axis_len
    //   即 max_pitch = (axis_len + 12) / (slot_units + 2)
    // - 槽位贴屏幕外边缘固定留 5pt，垂直于排列方向尺寸为 pitch + 16pt
    let base_pitch = pitch_of(base_tile);
    let slot_units = (items + corr_tiles + 0.45 * seps).max(2.0);
    let axis_len = match side {
        "left" | "right" => (screen.h - (work.y - screen.y).max(0.0)).max(base_pitch * 2.0),
        _ => screen.w.max(base_pitch * 2.0),
    };
    let max_pitch = (axis_len + 12.0) / (slot_units + 2.0);
    let mut pitch = base_pitch.min(max_pitch).max(16.0);
    let mut span = slot_units * pitch;

    // 满屏自动缩比时（支持下/左/右停靠）：系统工作区留白 gap = round(pitch) + 23pt 会同步收窄。
    // 只要 gap 已明显小于未缩比留白，就直接由真实 gap 反推缩比后的 pitch 与总跨度（既修正最小化窗口/接力漏算，也免疫陈旧正 corr_tiles）。
    let mut gap_used = false;
    if use_gap_shrink && !hidden && modern && gap >= 39.0 {
        let gap_pitch = gap - 23.0;
        if gap_pitch < base_pitch - 2.0 && (gap_pitch - pitch).abs() > 1.5 {
            pitch = gap_pitch.max(16.0);
            span = (axis_len + 12.0 - 2.0 * pitch).max(pitch * 2.0);
            gap_used = true;
        }
    }
    let shrink = pitch / base_pitch;

    let (slot_x, slot_y, slot_w, slot_h) = match side {
        "left" => {
            let mid = work.y + work.h / 2.0;
            let sy = (mid + span / 2.0 - pitch).min(screen.y + screen.h - pitch);
            (screen.x + 5.0, sy, pitch + 16.0, pitch)
        }
        "right" => {
            let mid = work.y + work.h / 2.0;
            let sy = (mid + span / 2.0 - pitch).min(screen.y + screen.h - pitch);
            let sw = pitch + 16.0;
            (screen.x + screen.w - 5.0 - sw, sy, sw, pitch)
        }
        _ => {
            let mid = screen.x + screen.w / 2.0;
            let sx = (mid + span / 2.0 - pitch).min(screen.x + screen.w - pitch);
            let sh = pitch + 16.0;
            (sx, screen.y + screen.h - 5.0 - sh, pitch, sh)
        }
    };

    let rect = icon_rect_from_ax_item_mode(slot_x, slot_y, slot_w, slot_h, side, modern);
    let detail = serde_json::json!({
        "running": running_total,
        "runningUnpinned": running_unpinned,
        "recentsShown": recents,
        "tile": rect.w,
        "pitch": pitch,
        "items": items,
        "seps": seps,
        "span": span,
        "gap": gap,
        "gapUsed": gap_used,
        "shrink": shrink,
        "modern": modern,
        "corrTiles": corr_tiles,
    });
    let trash = DockTrash {
        rect,
        side: side.to_string(),
        exact: false,
        hidden,
    };
    (trash, detail, gap_used)
}

#[cfg(test)]
#[allow(clippy::too_many_arguments)]
fn estimate_geometry(
    side: &str,
    base_tile: f64,
    items: f64,
    seps: f64,
    corr_tiles: f64,
    screen: Rect,
    work: Rect,
    modern: bool,
    running_total: usize,
    running_unpinned: usize,
    recents: usize,
) -> (DockTrash, serde_json::Value) {
    let (trash, detail, _) = estimate_geometry_inner(
        side,
        base_tile,
        items,
        seps,
        corr_tiles,
        screen,
        work,
        modern,
        true,
        running_total,
        running_unpinned,
        recents,
    );
    (trash, detail)
}

#[cfg(target_os = "macos")]
fn estimate_inner(
    p: &Prefs,
    screen: Rect,
    work: Rect,
    corr_tiles: f64,
    use_gap_shrink: bool,
) -> (DockTrash, serde_json::Value, bool) {
    let running = running_regular_apps();
    let running_unpinned = running
        .iter()
        .filter(|id| id.as_str() != "com.apple.finder" && !p.pinned_ids.contains(*id))
        .count();
    let recents = if p.show_recents {
        p.recent_ids
            .iter()
            .filter(|id| !p.pinned_ids.contains(*id) && !running.contains(*id))
            .count()
            .min(3)
    } else {
        0
    };

    let items = 1.0 + p.pinned_units + running_unpinned as f64 + recents as f64 + p.others_units + 1.0;
    let middle = running_unpinned + recents;
    let seps = 1.0 + if p.show_recents && middle > 0 { 1.0 } else { 0.0 };
    estimate_geometry_inner(
        p.orientation.as_str(),
        p.tilesize,
        items,
        seps,
        corr_tiles,
        screen,
        work,
        has_modern_dock_trash_icon(),
        use_gap_shrink,
        running.len(),
        running_unpinned,
        recents,
    )
}

#[cfg(target_os = "macos")]
fn estimate(p: &Prefs, screen: Rect, work: Rect, corr_tiles: f64) -> (DockTrash, serde_json::Value) {
    let (trash, detail, _) = estimate_inner(p, screen, work, corr_tiles, true);
    (trash, detail)
}

#[cfg(target_os = "macos")]
fn running_regular_apps() -> Vec<String> {
    let run = std::panic::AssertUnwindSafe(|| {
        objc2::rc::autoreleasepool(|_| unsafe {
            use objc2::runtime::{AnyClass, AnyObject};
            let mut out = Vec::new();
            let Some(cls) = AnyClass::get(c"NSWorkspace") else {
                return out;
            };
            let ws: *mut AnyObject = objc2::msg_send![cls, sharedWorkspace];
            if ws.is_null() {
                return out;
            }
            let apps: *mut AnyObject = objc2::msg_send![ws, runningApplications];
            if apps.is_null() {
                return out;
            }
            let n: usize = objc2::msg_send![apps, count];
            for i in 0..n {
                let app: *mut AnyObject = objc2::msg_send![apps, objectAtIndex: i];
                if app.is_null() {
                    continue;
                }
                let policy: isize = objc2::msg_send![app, activationPolicy];
                if policy != 0 {
                    continue;
                }
                let bid: *mut AnyObject = objc2::msg_send![app, bundleIdentifier];
                if !bid.is_null() {
                    let cstr: *const std::ffi::c_char = objc2::msg_send![bid, UTF8String];
                    if !cstr.is_null() {
                        out.push(std::ffi::CStr::from_ptr(cstr).to_string_lossy().into_owned());
                        continue;
                    }
                }
                let pid: i32 = objc2::msg_send![app, processIdentifier];
                out.push(format!("__pid_{pid}"));
            }
            out
        })
    });
    std::panic::catch_unwind(run).unwrap_or_default()
}

#[cfg(target_os = "macos")]
fn dock_pid_cached(force_refresh: bool) -> Option<i32> {
    use std::sync::atomic::{AtomicI32, Ordering};
    static PID: AtomicI32 = AtomicI32::new(0);
    if !force_refresh {
        let cur = PID.load(Ordering::Relaxed);
        if cur > 0 {
            return Some(cur);
        }
    }
    let out = std::process::Command::new("/usr/bin/pgrep")
        .args(["-x", "Dock"])
        .output()
        .ok()?;
    let pid = String::from_utf8_lossy(&out.stdout)
        .lines()
        .next()?
        .trim()
        .parse::<i32>()
        .ok()
        .filter(|p| *p > 0)?;
    PID.store(pid, Ordering::Relaxed);
    Some(pid)
}

// ------------------------------------------------------------------
// 辅助功能（Accessibility）
// ------------------------------------------------------------------

#[cfg(target_os = "macos")]
#[allow(non_upper_case_globals)]
mod ax {
    use std::ffi::{c_char, c_void, CStr, CString};

    type CFTypeRef = *const c_void;

    #[repr(C)]
    #[derive(Default, Clone, Copy)]
    struct CGPoint {
        x: f64,
        y: f64,
    }

    #[repr(C)]
    #[derive(Default, Clone, Copy)]
    struct CGSize {
        width: f64,
        height: f64,
    }

    #[repr(C)]
    struct DictKeyCallBacks {
        _p: [usize; 6],
    }

    #[repr(C)]
    struct DictValueCallBacks {
        _p: [usize; 5],
    }

    #[link(name = "ApplicationServices", kind = "framework")]
    extern "C" {
        static kAXTrustedCheckOptionPrompt: CFTypeRef;
        fn AXIsProcessTrusted() -> u8;
        fn AXIsProcessTrustedWithOptions(options: CFTypeRef) -> u8;
        fn AXUIElementCreateApplication(pid: i32) -> CFTypeRef;
        fn AXUIElementCopyAttributeValue(element: CFTypeRef, attribute: CFTypeRef, value: *mut CFTypeRef) -> i32;
        fn AXValueGetValue(value: CFTypeRef, the_type: u32, value_ptr: *mut c_void) -> u8;
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        static kCFBooleanTrue: CFTypeRef;
        static kCFTypeDictionaryKeyCallBacks: DictKeyCallBacks;
        static kCFTypeDictionaryValueCallBacks: DictValueCallBacks;
        fn CFDictionaryCreate(
            allocator: CFTypeRef,
            keys: *const CFTypeRef,
            values: *const CFTypeRef,
            count: isize,
            key_callbacks: *const DictKeyCallBacks,
            value_callbacks: *const DictValueCallBacks,
        ) -> CFTypeRef;
        fn CFStringCreateWithCString(allocator: CFTypeRef, c_str: *const c_char, encoding: u32) -> CFTypeRef;
        fn CFStringGetCString(s: CFTypeRef, buffer: *mut c_char, size: isize, encoding: u32) -> u8;
        fn CFGetTypeID(cf: CFTypeRef) -> usize;
        fn CFStringGetTypeID() -> usize;
        fn CFArrayGetTypeID() -> usize;
        fn CFArrayGetCount(array: CFTypeRef) -> isize;
        fn CFArrayGetValueAtIndex(array: CFTypeRef, index: isize) -> CFTypeRef;
        fn CFRelease(cf: CFTypeRef);
    }

    const UTF8: u32 = 0x0800_0100;
    const AX_VALUE_CGPOINT: u32 = 1;
    const AX_VALUE_CGSIZE: u32 = 2;

    /// 用完自动 CFRelease
    struct Owned(CFTypeRef);
    impl Drop for Owned {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe { CFRelease(self.0) };
            }
        }
    }

    pub fn trusted() -> bool {
        unsafe { AXIsProcessTrusted() != 0 }
    }

    pub fn request_trust() -> bool {
        unsafe {
            let keys = [kAXTrustedCheckOptionPrompt];
            let values = [kCFBooleanTrue];
            let dict = Owned(CFDictionaryCreate(
                std::ptr::null(),
                keys.as_ptr(),
                values.as_ptr(),
                1,
                &kCFTypeDictionaryKeyCallBacks,
                &kCFTypeDictionaryValueCallBacks,
            ));
            AXIsProcessTrustedWithOptions(dict.0) != 0
        }
    }

    fn cfstr(s: &str) -> Owned {
        let c = CString::new(s).unwrap_or_default();
        Owned(unsafe { CFStringCreateWithCString(std::ptr::null(), c.as_ptr(), UTF8) })
    }

    fn attr(element: CFTypeRef, name: &str) -> Option<Owned> {
        let key = cfstr(name);
        if key.0.is_null() {
            return None;
        }
        let mut out: CFTypeRef = std::ptr::null();
        let err = unsafe { AXUIElementCopyAttributeValue(element, key.0, &mut out) };
        if err != 0 || out.is_null() {
            return None;
        }
        Some(Owned(out))
    }

    fn attr_string(element: CFTypeRef, name: &str) -> Option<String> {
        let v = attr(element, name)?;
        unsafe {
            if CFGetTypeID(v.0) != CFStringGetTypeID() {
                return None;
            }
            let mut buf = [0 as c_char; 256];
            if CFStringGetCString(v.0, buf.as_mut_ptr(), buf.len() as isize, UTF8) == 0 {
                return None;
            }
            Some(CStr::from_ptr(buf.as_ptr()).to_string_lossy().into_owned())
        }
    }

    fn children(element: CFTypeRef) -> Option<(Owned, isize)> {
        let v = attr(element, "AXChildren")?;
        unsafe {
            if CFGetTypeID(v.0) != CFArrayGetTypeID() {
                return None;
            }
            let n = CFArrayGetCount(v.0);
            Some((v, n))
        }
    }

    /// Dock 进程 → AXList → 子项里 subrole 为 AXTrashDockItem 的那个
    pub fn trash_rect(pid: i32) -> Option<(f64, f64, f64, f64)> {
        let app = Owned(unsafe { AXUIElementCreateApplication(pid) });
        if app.0.is_null() {
            return None;
        }
        let (lists, n) = children(app.0)?;
        for i in 0..n {
            let list = unsafe { CFArrayGetValueAtIndex(lists.0, i) };
            if list.is_null() || attr_string(list, "AXRole").as_deref() != Some("AXList") {
                continue;
            }
            let Some((items, m)) = children(list) else {
                continue;
            };
            for j in (0..m).rev() {
                let item = unsafe { CFArrayGetValueAtIndex(items.0, j) };
                if item.is_null() || attr_string(item, "AXSubrole").as_deref() != Some("AXTrashDockItem") {
                    continue;
                }
                let pos = attr(item, "AXPosition")?;
                let size = attr(item, "AXSize")?;
                let mut p = CGPoint::default();
                let mut s = CGSize::default();
                unsafe {
                    if AXValueGetValue(pos.0, AX_VALUE_CGPOINT, &mut p as *mut CGPoint as *mut c_void) == 0 {
                        return None;
                    }
                    if AXValueGetValue(size.0, AX_VALUE_CGSIZE, &mut s as *mut CGSize as *mut c_void) == 0 {
                        return None;
                    }
                }
                return Some((p.x, p.y, s.width, s.height));
            }
        }
        None
    }
}


// ------------------------------------------------------------------
// Windows：桌面上的回收站图标
//
// 桌面其实是 explorer 进程里的一个 ListView（Progman / WorkerW → SHELLDLL_DefView → SysListView32）。
// 1. 用系统给的回收站名字（随语言、用户改名而变）在桌面图标里找到它
// 2. 跨进程读它的图标矩形（LVM_GETITEMRECT 的指针参数要放在 explorer 的内存里）
// 3. 在图标上取几个点问“这里最上面是谁的窗口”，被别的窗口挡住就不算
// 直接声明 Win32 函数，不引入额外依赖。返回的是物理像素，locate 里换成逻辑点。
// ------------------------------------------------------------------

/// Windows：上一次找回收站时的原始数据（ListView 给的几个矩形、DPI、图标大小……），
/// 写进诊断日志 pour-locate 的 win 字段，用来查“位置偏了一截”是哪一步算偏的
#[cfg(windows)]
static WIN_DIAG: std::sync::Mutex<Option<serde_json::Value>> = std::sync::Mutex::new(None);

pub fn win_diag() -> serde_json::Value {
    #[cfg(windows)]
    {
        return WIN_DIAG.lock().ok().and_then(|g| g.clone()).unwrap_or(serde_json::Value::Null);
    }
    #[cfg(not(windows))]
    {
        serde_json::Value::Null
    }
}

#[cfg(windows)]
pub fn locate(_screen: Rect, _work: Rect, scale: f64) -> Result<DockTrash, &'static str> {
    let s = if scale > 0.0 { scale } else { 1.0 };
    let (x, y, w, h) = win::recycle_bin_icon_rect(s)?;
    Ok(DockTrash {
        rect: Rect { x: x / s, y: y / s, w: w / s, h: h / s },
        side: "desktop".to_string(),
        exact: true,
        hidden: false,
    })
}

/// 回收站（满）的图标，256px PNG，给倒纸屑动画盖在真图标上 / 当虚拟废纸篓
#[cfg(windows)]
pub fn trash_icon_data_url() -> Option<String> {
    use std::sync::OnceLock;
    static ICON: OnceLock<Option<String>> = OnceLock::new();
    ICON.get_or_init(|| {
        let _com = win::Com::init();
        win::recycle_bin_png(256).map(|png| format!("data:image/png;base64,{}", crate::trash::encode_base64(&png)))
    })
    .clone()
}

#[cfg(windows)]
#[allow(non_snake_case, dead_code, clippy::upper_case_acronyms)]
mod win {
    use std::ffi::c_void;

    type HWND = *mut c_void;
    type HANDLE = *mut c_void;
    type HICON = *mut c_void;
    type HBITMAP = *mut c_void;
    type HDC = *mut c_void;
    type HKEY = *mut c_void;
    type BOOL = i32;
    type HRESULT = i32;

    #[repr(C)]
    #[derive(Default, Clone, Copy)]
    struct POINT {
        x: i32,
        y: i32,
    }

    #[repr(C)]
    #[derive(Default, Clone, Copy)]
    struct RECT {
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
    }

    #[repr(C)]
    struct GUID {
        data1: u32,
        data2: u16,
        data3: u16,
        data4: [u8; 8],
    }

    #[repr(C)]
    struct LVITEMW {
        mask: u32,
        i_item: i32,
        i_sub_item: i32,
        state: u32,
        state_mask: u32,
        psz_text: *mut u16,
        cch_text_max: i32,
        i_image: i32,
        l_param: isize,
        i_indent: i32,
        i_group_id: i32,
        c_columns: u32,
        pu_columns: *mut u32,
        pi_col_fmt: *mut i32,
        i_group: i32,
    }

    #[repr(C)]
    struct SHSTOCKICONINFO {
        cb_size: u32,
        h_icon: HICON,
        i_sys_image_index: i32,
        i_icon: i32,
        sz_path: [u16; 260],
    }

    #[repr(C)]
    struct ICONINFO {
        f_icon: BOOL,
        x_hotspot: u32,
        y_hotspot: u32,
        hbm_mask: HBITMAP,
        hbm_color: HBITMAP,
    }

    #[repr(C)]
    struct BITMAP {
        bm_type: i32,
        bm_width: i32,
        bm_height: i32,
        bm_width_bytes: i32,
        bm_planes: u16,
        bm_bits_pixel: u16,
        bm_bits: *mut c_void,
    }

    #[repr(C)]
    struct BITMAPINFOHEADER {
        bi_size: u32,
        bi_width: i32,
        bi_height: i32,
        bi_planes: u16,
        bi_bit_count: u16,
        bi_compression: u32,
        bi_size_image: u32,
        bi_x_pels_per_meter: i32,
        bi_y_pels_per_meter: i32,
        bi_clr_used: u32,
        bi_clr_important: u32,
    }

    #[repr(C)]
    struct BITMAPINFO {
        bmi_header: BITMAPINFOHEADER,
        bmi_colors: [u32; 1],
    }

    type WNDENUMPROC = unsafe extern "system" fn(HWND, isize) -> BOOL;

    #[link(name = "user32")]
    extern "system" {
        fn FindWindowW(class: *const u16, name: *const u16) -> HWND;
        fn FindWindowExW(parent: HWND, after: HWND, class: *const u16, name: *const u16) -> HWND;
        fn EnumWindows(cb: WNDENUMPROC, lparam: isize) -> BOOL;
        fn SendMessageTimeoutW(hwnd: HWND, msg: u32, wparam: usize, lparam: isize, flags: u32, timeout: u32, result: *mut usize) -> isize;
        fn GetWindowThreadProcessId(hwnd: HWND, pid: *mut u32) -> u32;
        fn IsWindowVisible(hwnd: HWND) -> BOOL;
        fn ClientToScreen(hwnd: HWND, pt: *mut POINT) -> BOOL;
        fn WindowFromPoint(pt: POINT) -> HWND;
        fn GetWindow(hwnd: HWND, cmd: u32) -> HWND;
        fn GetAncestor(hwnd: HWND, flags: u32) -> HWND;
        fn GetClassNameW(hwnd: HWND, buf: *mut u16, max: i32) -> i32;
        fn DestroyIcon(icon: HICON) -> BOOL;
        fn GetIconInfo(icon: HICON, info: *mut ICONINFO) -> BOOL;
        fn GetWindowRect(hwnd: HWND, rect: *mut RECT) -> BOOL;
        fn GetDpiForWindow(hwnd: HWND) -> u32;
        fn GetThreadDpiAwarenessContext() -> *mut c_void;
        fn GetAwarenessFromDpiAwarenessContext(ctx: *mut c_void) -> i32;
        fn GetDC(hwnd: HWND) -> HDC;
        fn ReleaseDC(hwnd: HWND, hdc: HDC) -> i32;
    }

    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmGetWindowAttribute(hwnd: HWND, attr: u32, val: *mut c_void, cb: u32) -> HRESULT;
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn OpenProcess(access: u32, inherit: BOOL, pid: u32) -> HANDLE;
        fn CloseHandle(h: HANDLE) -> BOOL;
        fn VirtualAllocEx(h: HANDLE, addr: *mut c_void, size: usize, kind: u32, protect: u32) -> *mut c_void;
        fn VirtualFreeEx(h: HANDLE, addr: *mut c_void, size: usize, kind: u32) -> BOOL;
        fn ReadProcessMemory(h: HANDLE, base: *const c_void, buf: *mut c_void, size: usize, read: *mut usize) -> BOOL;
        fn WriteProcessMemory(h: HANDLE, base: *mut c_void, buf: *const c_void, size: usize, written: *mut usize) -> BOOL;
        fn GetCurrentProcessId() -> u32;
    }

    #[link(name = "shell32")]
    extern "system" {
        fn SHGetKnownFolderIDList(rfid: *const GUID, flags: u32, token: HANDLE, ppidl: *mut *mut c_void) -> HRESULT;
        fn SHGetNameFromIDList(pidl: *const c_void, sigdn: i32, name: *mut *mut u16) -> HRESULT;
        fn SHGetStockIconInfo(siid: i32, flags: u32, info: *mut SHSTOCKICONINFO) -> HRESULT;
        fn SHDefExtractIconW(file: *const u16, index: i32, flags: u32, large: *mut HICON, small: *mut HICON, size: u32) -> HRESULT;
    }

    #[link(name = "ole32")]
    extern "system" {
        fn CoInitializeEx(reserved: *mut c_void, coinit: u32) -> HRESULT;
        fn CoUninitialize();
        fn CoTaskMemFree(p: *mut c_void);
    }

    #[link(name = "gdi32")]
    extern "system" {
        fn GetObjectW(h: *mut c_void, size: i32, out: *mut c_void) -> i32;
        fn GetDIBits(hdc: HDC, hbm: HBITMAP, start: u32, lines: u32, bits: *mut c_void, bmi: *mut BITMAPINFO, usage: u32) -> i32;
        fn DeleteObject(h: *mut c_void) -> BOOL;
    }

    #[link(name = "advapi32")]
    extern "system" {
        fn RegGetValueW(hkey: HKEY, subkey: *const u16, value: *const u16, flags: u32, kind: *mut u32, data: *mut c_void, cb: *mut u32) -> i32;
    }

    const LVM_GETITEMCOUNT: u32 = 0x1004;
    const LVM_GETITEMRECT: u32 = 0x100E;
    const LVM_GETITEMTEXTW: u32 = 0x1073;
    const LVIF_TEXT: u32 = 0x1;
    const LVIR_ICON: i32 = 1;
    const SMTO_ABORTIFHUNG: u32 = 0x2;
    const GA_ROOT: u32 = 2;
    const SIID_RECYCLERFULL: i32 = 32;
    // {B7534046-3ECB-4C18-BE4E-64CD4CB7D6AC}
    const FOLDERID_RECYCLE_BIN: GUID = GUID {
        data1: 0xB753_4046,
        data2: 0x3ECB,
        data3: 0x4C18,
        data4: [0xBE, 0x4E, 0x64, 0xCD, 0x4C, 0xB7, 0xD6, 0xAC],
    };

    fn w(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    /// 当前线程的 COM 初始化（只有这次成功初始化的才负责反初始化）
    pub struct Com(bool);
    impl Com {
        pub fn init() -> Self {
            let hr = unsafe { CoInitializeEx(std::ptr::null_mut(), 0x2 | 0x4) };
            Com(hr >= 0)
        }
    }
    impl Drop for Com {
        fn drop(&mut self) {
            if self.0 {
                unsafe { CoUninitialize() };
            }
        }
    }

    /// 在 explorer 进程里借一小块内存，给 ListView 消息放结构体
    struct Remote {
        proc: HANDLE,
        base: *mut c_void,
    }
    impl Remote {
        fn open(hwnd: HWND, size: usize) -> Option<Self> {
            unsafe {
                let mut pid = 0u32;
                GetWindowThreadProcessId(hwnd, &mut pid);
                if pid == 0 {
                    return None;
                }
                // PROCESS_VM_OPERATION | PROCESS_VM_READ | PROCESS_VM_WRITE
                let proc = OpenProcess(0x0008 | 0x0010 | 0x0020, 0, pid);
                if proc.is_null() {
                    return None;
                }
                // MEM_COMMIT | MEM_RESERVE, PAGE_READWRITE
                let base = VirtualAllocEx(proc, std::ptr::null_mut(), size, 0x1000 | 0x2000, 0x04);
                if base.is_null() {
                    CloseHandle(proc);
                    return None;
                }
                Some(Remote { proc, base })
            }
        }
        fn addr(&self, off: usize) -> usize {
            self.base as usize + off
        }
        fn write<T>(&self, off: usize, v: &T) -> bool {
            unsafe {
                WriteProcessMemory(
                    self.proc,
                    (self.base as *mut u8).add(off) as *mut c_void,
                    v as *const T as *const c_void,
                    std::mem::size_of::<T>(),
                    std::ptr::null_mut(),
                ) != 0
            }
        }
        fn read_into<T>(&self, off: usize, out: &mut [T]) -> bool {
            unsafe {
                ReadProcessMemory(
                    self.proc,
                    (self.base as *const u8).add(off) as *const c_void,
                    out.as_mut_ptr() as *mut c_void,
                    std::mem::size_of_val(&*out),
                    std::ptr::null_mut(),
                ) != 0
            }
        }
    }
    impl Drop for Remote {
        fn drop(&mut self) {
            unsafe {
                VirtualFreeEx(self.proc, self.base, 0, 0x8000); // MEM_RELEASE
                CloseHandle(self.proc);
            }
        }
    }

    /// explorer 卡住时别把我们也拖住
    fn send(hwnd: HWND, msg: u32, wp: usize, lp: isize) -> Option<usize> {
        let mut res = 0usize;
        let ok = unsafe { SendMessageTimeoutW(hwnd, msg, wp, lp, SMTO_ABORTIFHUNG, 300, &mut res) };
        if ok == 0 {
            None
        } else {
            Some(res)
        }
    }

    unsafe extern "system" fn find_defview(hwnd: HWND, lp: isize) -> BOOL {
        let mut buf = [0u16; 32];
        let n = GetClassNameW(hwnd, buf.as_mut_ptr(), buf.len() as i32);
        let cls = String::from_utf16_lossy(&buf[..n.max(0) as usize]);
        if cls != "WorkerW" && cls != "Progman" {
            return 1;
        }
        let dv = FindWindowExW(hwnd, std::ptr::null_mut(), w("SHELLDLL_DefView").as_ptr(), std::ptr::null());
        if !dv.is_null() {
            *(lp as *mut HWND) = dv;
            return 0;
        }
        1
    }

    /// 桌面图标所在的 ListView
    fn desktop_listview() -> Option<HWND> {
        unsafe {
            let progman = FindWindowW(w("Progman").as_ptr(), std::ptr::null());
            let mut defview: HWND = std::ptr::null_mut();
            if !progman.is_null() {
                defview = FindWindowExW(progman, std::ptr::null_mut(), w("SHELLDLL_DefView").as_ptr(), std::ptr::null());
            }
            if defview.is_null() {
                // 换过动态壁纸 / 按过 Win+Tab 后，图标会挂到某个 WorkerW 下面
                EnumWindows(find_defview, &mut defview as *mut HWND as isize);
            }
            if defview.is_null() {
                return None;
            }
            let lv = FindWindowExW(defview, std::ptr::null_mut(), w("SysListView32").as_ptr(), std::ptr::null());
            if lv.is_null() {
                None
            } else {
                Some(lv)
            }
        }
    }

    /// 回收站现在叫什么（跟系统语言走，用户改过名也跟着变）
    fn recycle_bin_name() -> Option<String> {
        unsafe {
            let mut pidl: *mut c_void = std::ptr::null_mut();
            if SHGetKnownFolderIDList(&FOLDERID_RECYCLE_BIN, 0, std::ptr::null_mut(), &mut pidl) < 0 || pidl.is_null() {
                return None;
            }
            let mut name: *mut u16 = std::ptr::null_mut();
            let hr = SHGetNameFromIDList(pidl, 0 /* SIGDN_NORMALDISPLAY */, &mut name);
            CoTaskMemFree(pidl);
            if hr < 0 || name.is_null() {
                return None;
            }
            let mut len = 0usize;
            while *name.add(len) != 0 && len < 1024 {
                len += 1;
            }
            let s = String::from_utf16_lossy(std::slice::from_raw_parts(name, len));
            CoTaskMemFree(name as *mut c_void);
            if s.is_empty() {
                None
            } else {
                Some(s)
            }
        }
    }

    /// “查看 → 图标大小”（96 DPI 下的像素：小 32 / 中 48 / 大 96）
    fn desktop_icon_size() -> Option<u32> {
        let mut v: u32 = 0;
        let mut cb: u32 = 4;
        let hkcu = (0x8000_0001u32 as i32) as isize as HKEY;
        let r = unsafe {
            RegGetValueW(
                hkcu,
                w("Software\\Microsoft\\Windows\\Shell\\Bags\\1\\Desktop").as_ptr(),
                w("IconSize").as_ptr(),
                0x10, // RRF_RT_REG_DWORD
                std::ptr::null_mut(),
                &mut v as *mut u32 as *mut c_void,
                &mut cb,
            )
        };
        if r == 0 && (16..=256).contains(&v) {
            Some(v)
        } else {
            None
        }
    }

    /// 屏幕上这个点最上面是不是桌面（跳过碎纸机自己的透明置顶窗，继续往下看有没有别的窗口挡着）
    fn desktop_on_top_at(lv: HWND, x: i32, y: i32, own: u32) -> bool {
        unsafe {
            let hit = WindowFromPoint(POINT { x, y });
            if hit.is_null() {
                return false;
            }
            let lv_root = GetAncestor(lv, GA_ROOT);
            let mut cur = GetAncestor(hit, GA_ROOT);
            if cur.is_null() {
                cur = hit;
            }
            let mut pid = 0u32;
            GetWindowThreadProcessId(cur, &mut pid);
            if pid == own {
                // 跳过我们自己的窗口，沿 Z 序向下找第一个覆盖 (x, y) 的可见非隐藏窗口
                let mut steps = 0;
                while !cur.is_null() && steps < 256 {
                    cur = GetWindow(cur, 2 /* GW_HWNDNEXT */);
                    steps += 1;
                    if cur.is_null() || IsWindowVisible(cur) == 0 {
                        continue;
                    }
                    let mut p = 0u32;
                    GetWindowThreadProcessId(cur, &mut p);
                    if p == own {
                        continue;
                    }
                    let mut cloaked: u32 = 0;
                    if DwmGetWindowAttribute(cur, 14 /* DWMWA_CLOAKED */, &mut cloaked as *mut u32 as *mut c_void, 4) == 0 && cloaked != 0 {
                        continue;
                    }
                    let mut rc = RECT::default();
                    if GetWindowRect(cur, &mut rc) == 0 {
                        continue;
                    }
                    if x >= rc.left && x < rc.right && y >= rc.top && y < rc.bottom {
                        break;
                    }
                }
                if cur.is_null() {
                    return true;
                }
            }
            if cur == lv_root {
                return true;
            }
            let mut buf = [0u16; 64];
            let n = GetClassNameW(cur, buf.as_mut_ptr(), buf.len() as i32);
            let cls = String::from_utf16_lossy(&buf[..n.max(0) as usize]);
            cls == "Progman" || cls == "WorkerW"
        }
    }

    fn rect_json(r: &RECT) -> serde_json::Value {
        serde_json::json!([r.left, r.top, r.right, r.bottom])
    }

    /// 回收站图标在屏幕上的位置（物理像素：x, y, w, h）。每一步的原始数据记进 WIN_DIAG
    pub fn recycle_bin_icon_rect(scale: f64) -> Result<(f64, f64, f64, f64), &'static str> {
        let mut d = serde_json::Map::new();
        let res = icon_rect_inner(scale, &mut d);
        match &res {
            Ok((x, y, w, h)) => {
                d.insert("result".into(), serde_json::json!([x, y, w, h]));
            }
            Err(e) => {
                d.insert("error".into(), serde_json::Value::from(*e));
            }
        }
        if let Ok(mut g) = super::WIN_DIAG.lock() {
            *g = Some(serde_json::Value::Object(d));
        }
        res
    }

    fn icon_rect_inner(scale: f64, d: &mut serde_json::Map<String, serde_json::Value>) -> Result<(f64, f64, f64, f64), &'static str> {
        let _com = Com::init();
        d.insert("scale".into(), scale.into());
        // 我们这个线程的 DPI 感知（0 不感知 / 1 系统 / 2 每显示器）：不是 2 的话，系统给的坐标会被缩放
        let awareness = unsafe { GetAwarenessFromDpiAwarenessContext(GetThreadDpiAwarenessContext()) };
        d.insert("awareness".into(), awareness.into());
        let lv = desktop_listview().ok_or("no-desktop")?;
        if unsafe { IsWindowVisible(lv) } == 0 {
            return Err("icons-hidden"); // 右键桌面 → 查看 → 显示桌面图标 被关了
        }
        let mut lv_win = RECT::default();
        unsafe { GetWindowRect(lv, &mut lv_win) };
        d.insert("lvWin".into(), rect_json(&lv_win));
        d.insert("lvDpi".into(), unsafe { GetDpiForWindow(lv) }.into());
        let name = recycle_bin_name().ok_or("no-name")?;
        let remote = Remote::open(lv, 4096).ok_or("no-access")?;
        let count = send(lv, LVM_GETITEMCOUNT, 0, 0).ok_or("hung")? as i32;
        d.insert("count".into(), count.into());

        const TEXT_OFF: usize = 512;
        const TEXT_LEN: usize = 260;
        const RECT_OFF: usize = 2048;
        let mut buf = vec![0u16; TEXT_LEN];
        let mut found = None;
        for i in 0..count.clamp(0, 3000) {
            let mut it: LVITEMW = unsafe { std::mem::zeroed() };
            it.mask = LVIF_TEXT;
            it.i_item = i;
            it.i_sub_item = 0;
            it.psz_text = remote.addr(TEXT_OFF) as *mut u16;
            it.cch_text_max = TEXT_LEN as i32;
            if !remote.write(0, &it) {
                return Err("no-access");
            }
            let n = send(lv, LVM_GETITEMTEXTW, i as usize, remote.addr(0) as isize).ok_or("hung")?;
            if n == 0 || !remote.read_into(TEXT_OFF, &mut buf) {
                continue;
            }
            let len = buf.iter().position(|c| *c == 0).unwrap_or(TEXT_LEN);
            if String::from_utf16_lossy(&buf[..len]) == name {
                found = Some(i);
                break;
            }
        }
        let idx = found.ok_or("not-on-desktop")?;
        d.insert("idx".into(), idx.into());

        // 问 ListView 这一项的某个矩形（0 整项 / 1 图标 / 2 文字），换成屏幕坐标
        let get_rect = |code: i32| -> Option<(RECT, RECT)> {
            let ask = RECT { left: code, top: 0, right: 0, bottom: 0 };
            if !remote.write(RECT_OFF, &ask) {
                return None;
            }
            if send(lv, LVM_GETITEMRECT, idx as usize, remote.addr(RECT_OFF) as isize)? == 0 {
                return None;
            }
            let mut got = [RECT::default()];
            if !remote.read_into(RECT_OFF, &mut got) {
                return None;
            }
            let rc = got[0];
            let mut a = POINT { x: rc.left, y: rc.top };
            let mut b = POINT { x: rc.right, y: rc.bottom };
            unsafe {
                ClientToScreen(lv, &mut a);
                ClientToScreen(lv, &mut b);
            }
            Some((rc, RECT { left: a.x, top: a.y, right: b.x, bottom: b.y }))
        };
        let (icon_client, icon_rc) = get_rect(LVIR_ICON).ok_or("no-rect")?;
        d.insert("iconClient".into(), rect_json(&icon_client));
        d.insert("iconRc".into(), rect_json(&icon_rc));
        if let Some((_, r)) = get_rect(0) {
            d.insert("boundsRc".into(), rect_json(&r));
        }
        if let Some((_, r)) = get_rect(2) {
            d.insert("labelRc".into(), rect_json(&r));
        }
        let mut a = POINT { x: icon_rc.left, y: icon_rc.top };
        let mut b = POINT { x: icon_rc.right, y: icon_rc.bottom };
        // 若用户未注销动态改过系统缩放比，explorer 的 SysListView32 仍按登录时的 lv_dpi 报告局部坐标
        let lv_dpi = unsafe { GetDpiForWindow(lv) };
        let target_dpi = scale * 96.0;
        if lv_dpi > 0 && (target_dpi - lv_dpi as f64).abs() > 1.0 {
            let ratio = target_dpi / lv_dpi as f64;
            a.x = lv_win.left + ((icon_client.left as f64) * ratio).round() as i32;
            a.y = lv_win.top + ((icon_client.top as f64) * ratio).round() as i32;
            b.x = lv_win.left + ((icon_client.right as f64) * ratio).round() as i32;
            b.y = lv_win.top + ((icon_client.bottom as f64) * ratio).round() as i32;
        }
        let (rw, rh) = ((b.x - a.x) as f64, (b.y - a.y) as f64);
        if rw < 4.0 || rh < 4.0 {
            return Err("no-rect");
        }

        // 图标区域比图标本身大一圈：按桌面图标大小算出真正的图标，居中放
        let side = rw.min(rh);
        let reg = desktop_icon_size();
        if let Some(v) = reg {
            d.insert("iconSizeReg".into(), v.into());
        }
        let icon = reg.map(|s| s as f64 * scale).filter(|s| *s >= 12.0).map(|s| s.min(side)).unwrap_or(side * 0.92);
        let cx = a.x as f64 + rw / 2.0;
        let cy = a.y as f64 + rh / 2.0;

        // 被窗口挡住了：中心必须露着，五个点里至少四个露着
        let own = unsafe { GetCurrentProcessId() };
        let q = icon * 0.25;
        let pts = [(cx, cy), (cx - q, cy - q), (cx + q, cy - q), (cx - q, cy + q), (cx + q, cy + q)];
        let open: Vec<bool> = pts.iter().map(|(x, y)| desktop_on_top_at(lv, *x as i32, *y as i32, own)).collect();
        if !open[0] || open.iter().filter(|v| **v).count() < 4 {
            return Err("covered");
        }

        Ok((cx - icon / 2.0, cy - icon / 2.0, icon, icon))
    }

    /// 系统回收站（满）图标 → PNG
    pub fn recycle_bin_png(size: u32) -> Option<Vec<u8>> {
        unsafe {
            let mut info: SHSTOCKICONINFO = std::mem::zeroed();
            info.cb_size = std::mem::size_of::<SHSTOCKICONINFO>() as u32;
            if SHGetStockIconInfo(SIID_RECYCLERFULL, 0 /* SHGSI_ICONLOCATION */, &mut info) < 0 {
                return None;
            }
            let mut large: HICON = std::ptr::null_mut();
            let hr = SHDefExtractIconW(info.sz_path.as_ptr(), info.i_icon, 0, &mut large, std::ptr::null_mut(), size);
            if hr != 0 || large.is_null() {
                if !large.is_null() {
                    DestroyIcon(large);
                }
                return None;
            }
            let png = icon_to_png(large);
            DestroyIcon(large);
            png
        }
    }

    unsafe fn bitmap_bgra(dc: HDC, hbm: HBITMAP, w: i32, h: i32) -> Option<Vec<u8>> {
        let mut bmi: BITMAPINFO = std::mem::zeroed();
        bmi.bmi_header.bi_size = std::mem::size_of::<BITMAPINFOHEADER>() as u32;
        bmi.bmi_header.bi_width = w;
        bmi.bmi_header.bi_height = -h; // 从上往下
        bmi.bmi_header.bi_planes = 1;
        bmi.bmi_header.bi_bit_count = 32;
        let mut px = vec![0u8; (w * h * 4) as usize];
        let lines = GetDIBits(dc, hbm, 0, h as u32, px.as_mut_ptr() as *mut c_void, &mut bmi, 0 /* DIB_RGB_COLORS */);
        if lines == h {
            Some(px)
        } else {
            None
        }
    }

    unsafe fn icon_to_png(icon: HICON) -> Option<Vec<u8>> {
        let mut ii: ICONINFO = std::mem::zeroed();
        if GetIconInfo(icon, &mut ii) == 0 {
            return None;
        }
        let mut out = None;
        if !ii.hbm_color.is_null() {
            let mut bm: BITMAP = std::mem::zeroed();
            if GetObjectW(ii.hbm_color, std::mem::size_of::<BITMAP>() as i32, &mut bm as *mut BITMAP as *mut c_void) != 0 {
                let (w, h) = (bm.bm_width, bm.bm_height.abs());
                if w > 0 && h > 0 && w <= 1024 && h <= 1024 {
                    let dc = GetDC(std::ptr::null_mut());
                    let color = bitmap_bgra(dc, ii.hbm_color, w, h);
                    let mask = if ii.hbm_mask.is_null() { None } else { bitmap_bgra(dc, ii.hbm_mask, w, h) };
                    ReleaseDC(std::ptr::null_mut(), dc);
                    if let Some(mut px) = color {
                        let has_alpha = px.chunks_exact(4).any(|p| p[3] != 0);
                        for (i, p) in px.chunks_exact_mut(4).enumerate() {
                            p.swap(0, 2); // BGRA → RGBA
                            if !has_alpha {
                                // 老式图标没有 alpha：用遮罩（白 = 透明）
                                let clear = mask.as_ref().is_some_and(|m| m[i * 4] != 0);
                                p[3] = if clear { 0 } else { 255 };
                            }
                        }
                        out = Some(super::png_rgba(w as u32, h as u32, &px));
                    }
                }
            }
        }
        if !ii.hbm_color.is_null() {
            DeleteObject(ii.hbm_color);
        }
        if !ii.hbm_mask.is_null() {
            DeleteObject(ii.hbm_mask);
        }
        out
    }
}

/// 最简单的 PNG 编码（不压缩），只用来把系统图标交给网页
#[cfg(windows)]
fn png_rgba(w: u32, h: u32, rgba: &[u8]) -> Vec<u8> {
    fn crc32(parts: &[&[u8]]) -> u32 {
        let mut c = 0xFFFF_FFFFu32;
        for part in parts {
            for &b in *part {
                c ^= b as u32;
                for _ in 0..8 {
                    c = if c & 1 != 0 { 0xEDB8_8320 ^ (c >> 1) } else { c >> 1 };
                }
            }
        }
        !c
    }
    fn chunk(out: &mut Vec<u8>, kind: &[u8; 4], data: &[u8]) {
        out.extend_from_slice(&(data.len() as u32).to_be_bytes());
        out.extend_from_slice(kind);
        out.extend_from_slice(data);
        out.extend_from_slice(&crc32(&[kind, data]).to_be_bytes());
    }
    let row = (w * 4) as usize;
    let mut raw = Vec::with_capacity((row + 1) * h as usize);
    for y in 0..h as usize {
        raw.push(0); // 不做行过滤
        raw.extend_from_slice(&rgba[y * row..(y + 1) * row]);
    }
    // zlib：存储块（不压缩）+ adler32
    let mut z = vec![0x78, 0x01];
    let mut blocks = raw.chunks(65_535).peekable();
    while let Some(block) = blocks.next() {
        z.push(if blocks.peek().is_none() { 1 } else { 0 });
        let len = block.len() as u16;
        z.extend_from_slice(&len.to_le_bytes());
        z.extend_from_slice(&(!len).to_le_bytes());
        z.extend_from_slice(block);
    }
    let (mut a, mut b) = (1u32, 0u32);
    for &x in &raw {
        a = (a + x as u32) % 65_521;
        b = (b + a) % 65_521;
    }
    z.extend_from_slice(&((b << 16) | a).to_be_bytes());

    let mut out = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
    let mut ihdr = Vec::with_capacity(13);
    ihdr.extend_from_slice(&w.to_be_bytes());
    ihdr.extend_from_slice(&h.to_be_bytes());
    ihdr.extend_from_slice(&[8, 6, 0, 0, 0]); // 8 位 RGBA
    chunk(&mut out, b"IHDR", &ihdr);
    chunk(&mut out, b"IDAT", &z);
    chunk(&mut out, b"IEND", &[]);
    out
}

#[cfg(test)]
mod tests {
    use super::{estimate_geometry, estimate_geometry_inner, icon_rect_from_ax_item_mode, solve_corr_tiles, Rect};

    #[test]
    fn ax_item_to_icon_rect_strips_indicator_band() {
        let b = icon_rect_from_ax_item_mode(1703.6, 1134.0, 88.0, 104.0, "bottom", false);
        assert!((b.x - 1705.6).abs() < 1e-6);
        assert!((b.y - 1134.0).abs() < 1e-6);
        assert!((b.w - 84.0).abs() < 1e-6);
        assert!((b.h - 84.0).abs() < 1e-6);

        let l = icon_rect_from_ax_item_mode(0.0, 800.0, 104.0, 88.0, "left", false);
        assert!((l.x - 20.0).abs() < 1e-6);
        assert!((l.y - 802.0).abs() < 1e-6);
        assert!((l.w - 84.0).abs() < 1e-6);
        assert!((l.h - 84.0).abs() < 1e-6);

        let r = icon_rect_from_ax_item_mode(1816.0, 800.0, 104.0, 88.0, "right", false);
        assert!((r.x - 1816.0).abs() < 1e-6);
        assert!((r.y - 802.0).abs() < 1e-6);
        assert!((r.w - 84.0).abs() < 1e-6);
        assert!((r.h - 84.0).abs() < 1e-6);
    }

    #[test]
    fn modern_shrunk_dock_matches_measured_trash_pixels() {
        let screen = Rect { x: 0.0, y: 0.0, w: 1920.0, h: 1243.0 };
        // 19 项（17 图标 + 2 分隔线，无最小化窗口，work.h = 1085 -> gap = 120）
        let work_19 = Rect { x: 0.0, y: 38.0, w: 1920.0, h: 1085.0 };
        let (est_19, _) = estimate_geometry("bottom", 128.0, 17.0, 2.0, 0.0, screen, work_19, true, 10, 6, 0);
        assert!(!est_19.hidden);
        assert!((est_19.rect.x - 1734.04).abs() < 0.2, "x19={}", est_19.rect.x);
        assert!((est_19.rect.y - 1135.12).abs() < 0.2, "y19={}", est_19.rect.y);
        assert!((est_19.rect.w - 92.67).abs() < 0.2, "w19={}", est_19.rect.w);

        // 含最小化窗口导致实际缩到 24 项（work.h = 1104 -> gap = 101，真实 AX 槽位 x=1770.82 -> 图标 x=1772.58）
        let work_24 = Rect { x: 0.0, y: 38.0, w: 1920.0, h: 1104.0 };
        let (est_24, _) = estimate_geometry("bottom", 128.0, 17.0, 2.0, 0.0, screen, work_24, true, 10, 6, 0);
        assert!((est_24.rect.x - 1772.58).abs() < 1.2, "x24={}", est_24.rect.x);

        // 18 项（15 可枚举项 + 1 最小化窗口 + 2 分隔线，work.h = 1080 -> gap = 125，实测 AX 中心 1772.67）
        let work_18 = Rect { x: 0.0, y: 38.0, w: 1920.0, h: 1080.0 };
        let (est_18, _, gap_used) = estimate_geometry_inner("bottom", 128.0, 15.0, 2.0, 0.0, screen, work_18, true, true, 10, 4, 0);
        assert!(gap_used);
        assert!(((est_18.rect.x + est_18.rect.w / 2.0) - 1772.67).abs() < 0.5);

        // 陈旧正 corr_tiles（如 +4.0）在满屏缩比时仍由真实 gap 纠偏，不被拉偏
        let (est_stale, _, gap_used_stale) = estimate_geometry_inner("bottom", 128.0, 15.0, 2.0, 4.0, screen, work_18, true, true, 10, 4, 0);
        assert!(gap_used_stale);
        assert!(((est_stale.rect.x + est_stale.rect.w / 2.0) - 1772.67).abs() < 0.5);
    }

    #[test]
    fn calib_solver_is_monotonic_without_gap_override_and_side_dock_uses_gap() {
        let screen = Rect { x: 0.0, y: 0.0, w: 1920.0, h: 1243.0 };
        let work_18 = Rect { x: 0.0, y: 38.0, w: 1920.0, h: 1080.0 };
        // 关闭 gap 覆盖做校准反解：1 个最小化窗口应精确解出 corr ≈ +1.0（而不是被 gap 平台压到 -6.0）
        let corr = solve_corr_tiles("bottom", 1772.6667, |mid| {
            estimate_geometry_inner("bottom", 128.0, 15.0, 2.0, mid, screen, work_18, true, false, 10, 4, 0).0.rect
        });
        assert!((corr - 1.0).abs() < 0.05, "corr={corr}");

        // 右侧满屏缩比 Dock（含未枚举最小化窗口使 gap 缩至 85pt -> pitch=62pt）
        let work_right = Rect { x: 0.0, y: 38.0, w: 1835.0, h: 1205.0 };
        let (est_r, _, gap_used_r) = estimate_geometry_inner("right", 128.0, 15.0, 2.0, 0.0, screen, work_right, true, true, 10, 4, 0);
        assert!(gap_used_r);
        let expected_slot_y = 1243.0 + 6.0 - 2.0 * 62.0; // 1125.0
        let expected_cy = expected_slot_y + 31.0;
        assert!(((est_r.rect.y + est_r.rect.h / 2.0) - expected_cy).abs() < 0.5);
    }

    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "只读本机实时对照测试：需要本机 Dock 与辅助功能权限"]
    fn readonly_live_dock_comparison() {
        use super::{ax, dock_pid_cached, estimate_inner, icon_rect_from_ax_item, read_prefs};
        let screen = Rect { x: 0.0, y: 0.0, w: 1920.0, h: 1243.0 };
        let work = Rect { x: 0.0, y: 38.0, w: 1920.0, h: 1080.0 };
        let prefs = read_prefs();
        let trusted = ax::trusted();
        let pid = dock_pid_cached(true).expect("Dock PID");
        let raw = ax::trash_rect(pid).expect("AXTrashDockItem rect");
        let exact_rect = icon_rect_from_ax_item(raw.0, raw.1, raw.2, raw.3, &prefs.orientation);
        let (est, detail, gap_used) = estimate_inner(&prefs, screen, work, 0.0, true);
        let dx = (est.rect.x + est.rect.w / 2.0) - (exact_rect.x + exact_rect.w / 2.0);
        let dy = (est.rect.y + est.rect.h / 2.0) - (exact_rect.y + exact_rect.h / 2.0);
        println!("ax_trusted={trusted} side={} tilesize={} gap_used={gap_used}", prefs.orientation, prefs.tilesize);
        println!("AX raw    : ({:.2}, {:.2}, {:.2}, {:.2})", raw.0, raw.1, raw.2, raw.3);
        println!("exact     : ({:.2}, {:.2}, {:.2}, {:.2}) center=({:.2}, {:.2})", exact_rect.x, exact_rect.y, exact_rect.w, exact_rect.h, exact_rect.x + exact_rect.w / 2.0, exact_rect.y + exact_rect.h / 2.0);
        println!("estimate  : ({:.2}, {:.2}, {:.2}, {:.2}) center=({:.2}, {:.2})", est.rect.x, est.rect.y, est.rect.w, est.rect.h, est.rect.x + est.rect.w / 2.0, est.rect.y + est.rect.h / 2.0);
        println!("est-exact : dx={dx:+.2}pt, dy={dy:+.2}pt | detail={detail}");
        assert!(dx.abs() < 2.0 && dy.abs() < 2.0, "deviation too large: dx={dx}, dy={dy}");
    }
}
