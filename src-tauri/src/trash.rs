use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

/// 只进系统回收站。不要在这里改成永久删除或多次覆写。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashReport {
    pub path: String,
    pub name: String,
    pub ext: String,
    pub bytes: u64,
    pub is_dir: bool,
    pub trashed: bool,
    pub error: Option<String>,
    pub thumbnail: Option<String>,
    pub snippet: Option<String>,
    /// 撤销用：交给 restore_from_trash。拿不到（比如移进废纸篓失败）时为空
    pub undo_id: Option<String>,
}

pub fn move_to_trash(paths: Vec<String>) -> Vec<TrashReport> {
    let mut seen = std::collections::BTreeSet::new();
    let mut reports = Vec::new();
    let mut ql_budget: usize = 3; // 一次拖入多个文件时，耗时的缩略图（QuickLook / 大图片缩小）全局最多做 3 次
    for path in paths {
        // 注意：不要 .trim()，文件名首尾允许合法带空格；裁掉空格可能报错或误删旁边的同名无空格文件
        if path.is_empty() || !seen.insert(path.clone()) {
            continue;
        }
        let allow_ql = ql_budget > 0;
        reports.push(trash_one(path, allow_ql, &mut ql_budget));
    }
    flush_undo();
    reports
}

fn trash_one(path: String, allow_ql: bool, ql_budget: &mut usize) -> TrashReport {
    let started = std::time::Instant::now();
    let file = PathBuf::from(&path);
    let name = file
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.clone());
    let ext = file
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default();

    let meta = match std::fs::symlink_metadata(&file) {
        Ok(meta) => meta,
        Err(_) => {
            diag_own(&name, &ext, false, false, "not-found", None, "none", started);
            return TrashReport {
                path,
                name,
                ext,
                bytes: 0,
                is_dir: false,
                trashed: false,
                error: Some("找不到这个文件".into()),
                thumbnail: None,
                snippet: None,
                undo_id: None,
            };
        }
    };

    if is_unsafe_target(&file) {
        diag_own(&name, &ext, meta.is_dir(), false, "unsafe-target", None, "none", started);
        return TrashReport {
            path,
            name,
            ext,
            bytes: 0,
            is_dir: meta.is_dir(),
            trashed: false,
            error: Some("这个位置不能整夹放进回收站".into()),
            thumbnail: None,
            snippet: None,
            undo_id: None,
        };
    }

    let is_dir = meta.is_dir();
    let bytes = if meta.is_file() { meta.len() } else { 0 };
    let cloud_only = is_cloud_placeholder(&file, &meta, is_dir, bytes);

    // 在移入回收站之前抓取缩略图或文本摘录（图片/代码文本瞬时读取，慢速 QuickLook 严格受限预算）
    let (thumbnail, snippet) = if !is_dir && !cloud_only {
        capture_preview_safe(&file, &ext, bytes, allow_ql, ql_budget)
    } else {
        (None, None)
    };
    let preview = if thumbnail.is_some() {
        "thumb"
    } else if snippet.is_some() {
        "snippet"
    } else {
        "none"
    };

    match delete_to_system_trash(&file) {
        Ok(trashed_at) => {
            diag_own(&name, &ext, is_dir, true, "", trashed_at.as_deref(), preview, started);
            let undo_id = Some(remember_undo(file.clone(), trashed_at));
            TrashReport {
                path,
                name,
                ext,
                bytes,
                is_dir,
                trashed: true,
                error: None,
                thumbnail,
                snippet,
                undo_id,
            }
        }
        Err(err) => {
            diag_own(&name, &ext, is_dir, false, &err, None, preview, started);
            TrashReport {
                path,
                name,
                ext,
                bytes,
                is_dir,
                trashed: false,
                error: Some(format!("回收站没收下：{err}")),
                thumbnail: None,
                snippet: None,
                undo_id: None,
            }
        }
    }
}

/// 诊断：自己往废纸篓里放的每个文件记一笔（不记文件名，只记短哈希 tag，和监听那边的 watch-item 对照）
#[allow(clippy::too_many_arguments)]
fn diag_own(name: &str, ext: &str, is_dir: bool, ok: bool, error: &str, trashed_at: Option<&Path>, preview: &str, started: std::time::Instant) {
    let trashed_name = trashed_at.and_then(|p| p.file_name()).map(|n| n.to_string_lossy().into_owned());
    #[cfg(unix)]
    let ino = trashed_at.and_then(|p| std::fs::symlink_metadata(p).ok()).map(|m| {
        use std::os::unix::fs::MetadataExt;
        m.ino()
    });
    #[cfg(not(unix))]
    let ino: Option<u64> = None;
    crate::diag::event(
        "own-trash",
        serde_json::json!({
            "ok": ok,
            "error": if error.is_empty() { None } else { Some(error) },
            "tag": crate::diag::tag(name),
            "trashedTag": trashed_name.as_deref().map(crate::diag::tag),
            "renamed": trashed_name.as_deref().is_some_and(|n| n != name),
            "atKnown": trashed_at.is_some(),
            "ino": ino,
            "ext": ext,
            "isDir": is_dir,
            "preview": preview,
            "tookMs": started.elapsed().as_millis() as u64,
        }),
    );
}

/// 识别云端未下载到本地的占位文件（macOS iCloud dataless / Windows OneDrive Recall-on-Data-Access），
/// 避免读取内容或调用缩略图时触发内核同步下载大文件导致卡死。
fn is_cloud_placeholder(file: &Path, meta: &std::fs::Metadata, is_dir: bool, bytes: u64) -> bool {
    if let Some(name) = file.file_name().and_then(|n| n.to_str()) {
        if name.starts_with('.') && name.ends_with(".icloud") {
            return true;
        }
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        // 非空普通文件若占用 0 个物理磁盘块，在 APFS/iCloud Drive 上即为未下载的 dataless 占位文件
        if !is_dir && bytes > 0 && meta.blocks() == 0 {
            return true;
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        // FILE_ATTRIBUTE_OFFLINE | FILE_ATTRIBUTE_RECALL_ON_OPEN | FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS
        const CLOUD_ATTRS: u32 = 0x0000_1000 | 0x0004_0000 | 0x0040_0000;
        if !is_dir && (meta.file_attributes() & CLOUD_ATTRS) != 0 {
            return true;
        }
    }
    let _ = (meta, is_dir, bytes);
    false
}

/// 移进系统废纸篓。成功时尽量返回它在废纸篓里的新位置（macOS 拿得到，撤销时直接搬回去）。
/// macOS 直接走原生 NSFileManager.trashItemAtURL，返回本地化中文错误描述且避免把完整文件路径打进日志。
fn delete_to_system_trash(file: &Path) -> Result<Option<PathBuf>, String> {
    #[cfg(target_os = "macos")]
    {
        mac::trash_item(file)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let result: Result<Option<PathBuf>, String> =
            trash::delete(file).map(|_| None).map_err(|e| e.to_string());
        #[cfg(windows)]
        if result.is_ok() {
            notify_shell_deleted(file);
        }
        result
    }
}

/// 删除成功后通知 Windows Shell：文件已经从原位置消失。
///
/// 只靠 `trash` crate 的 IFileOperation，资源管理器有时不会立刻重画桌面 / 文件夹视图，
/// 表现就是文件已经进了回收站，桌面图标却要手动刷新（F5）才消失（issue #1）。
/// SHCNE_DELETE 让 Shell 移除这一项，SHCNE_UPDATEDIR 让父目录（桌面就是其中一个）重读内容。
#[cfg(windows)]
fn notify_shell_deleted(file: &Path) {
    use std::os::windows::ffi::OsStrExt;

    #[link(name = "shell32")]
    extern "system" {
        fn SHChangeNotify(
            weventid: i32,
            uflags: u32,
            dwitem1: *const std::ffi::c_void,
            dwitem2: *const std::ffi::c_void,
        );
    }

    const SHCNE_DELETE: i32 = 0x0000_0004;
    const SHCNE_UPDATEDIR: i32 = 0x0000_1000;
    const SHCNF_PATHW: u32 = 0x0005;

    let item: Vec<u16> = file.as_os_str().encode_wide().chain(std::iter::once(0)).collect();

    unsafe {
        SHChangeNotify(SHCNE_DELETE, SHCNF_PATHW, item.as_ptr().cast(), std::ptr::null());

        if let Some(parent) = file.parent() {
            let dir: Vec<u16> = parent.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
            SHChangeNotify(SHCNE_UPDATEDIR, SHCNF_PATHW, dir.as_ptr().cast(), std::ptr::null());
        }
    }
}

// ------------------------------------------------------------------
// 撤销：把刚碎掉（= 移进废纸篓）的文件放回原处
// ------------------------------------------------------------------

#[derive(Clone, Serialize, Deserialize)]
struct UndoEntry {
    /// 原来的位置。Finder ⌘⌫ 删的文件一开始不知道，撤销时再从废纸篓的 .DS_Store 里查
    original: Option<PathBuf>,
    trashed: Option<PathBuf>,
    /// 记下的时间（Unix 秒）。超过 UNDO_DAYS 天的启动时丢掉
    #[serde(default)]
    at: u64,
}

static UNDO: std::sync::LazyLock<std::sync::Mutex<(u64, std::collections::HashMap<String, UndoEntry>)>> =
    std::sync::LazyLock::new(|| std::sync::Mutex::new((0, std::collections::HashMap::new())));

// ---------- 撤销记录存到硬盘：退出重开后还能撤销 ----------
// 存在 App 数据目录的 undo.json（macOS：~/Library/Application Support/com.ggzyyx.shredder/）。
// 只存路径，不存文件内容；文件本身一直在系统废纸篓里。
// 前端也存了一份“哪几批可以撤销”（localStorage），启动时用 undo_keep 把两边对齐。

const UNDO_DAYS: u64 = 30;
static UNDO_FILE: std::sync::Mutex<Option<PathBuf>> = std::sync::Mutex::new(None);
static UNDO_DIRTY: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[derive(Serialize, Deserialize)]
struct UndoFile {
    next: u64,
    entries: std::collections::HashMap<String, UndoEntry>,
}

fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// 启动时调用：读回上次的撤销记录（过期的和格式异常的丢掉）
/// 锁顺序严格固定为 UNDO_FILE -> UNDO，防止与 flush_undo 交叉死锁或乱序覆盖
pub fn init_undo_store(dir: PathBuf) {
    let _ = std::fs::create_dir_all(&dir);
    let file = dir.join("undo.json");
    let Ok(mut file_guard) = UNDO_FILE.lock() else { return };
    if let Ok(raw) = std::fs::read(&file) {
        if let Ok(saved) = serde_json::from_slice::<UndoFile>(&raw) {
            let cutoff = now_secs().saturating_sub(UNDO_DAYS * 86_400);
            if let Ok(mut g) = UNDO.lock() {
                let mut max_id = 0u64;
                for (id, e) in saved.entries {
                    let Some(num) = id.strip_prefix('u').and_then(|s| s.parse::<u64>().ok()) else {
                        continue;
                    };
                    max_id = max_id.max(num);
                    if e.at == 0 || e.at >= cutoff {
                        g.1.insert(id, e);
                    }
                }
                g.0 = g.0.max(saved.next).max(max_id);
            }
        } else {
            eprintln!("[shredder/undo] undo.json 读不了，忽略");
        }
    }
    *file_guard = Some(file);
}

/// 有改动就写盘（在 UNDO_FILE 锁保护下串行写临时文件再原子改名，避免并发线程争抢 undo.json.tmp 或旧快照覆盖新快照）
pub fn flush_undo() {
    let Ok(file_guard) = UNDO_FILE.lock() else { return };
    let Some(file) = file_guard.as_ref() else { return };
    if !UNDO_DIRTY.swap(false, std::sync::atomic::Ordering::SeqCst) {
        return;
    }
    let json = {
        let Ok(g) = UNDO.lock() else { return };
        serde_json::to_vec(&UndoFile { next: g.0, entries: g.1.clone() })
    };
    let Ok(json) = json else { return };
    let tmp = file.with_extension("json.tmp");
    if std::fs::write(&tmp, json).is_ok() {
        if std::fs::rename(&tmp, file).is_err() {
            // Windows 上若被杀软短暂占用，回写脏标记留待下次落盘
            UNDO_DIRTY.store(true, std::sync::atomic::Ordering::SeqCst);
        }
    } else {
        UNDO_DIRTY.store(true, std::sync::atomic::Ordering::SeqCst);
    }
}

fn mark_dirty() {
    UNDO_DIRTY.store(true, std::sync::atomic::Ordering::SeqCst);
}

/// 只留这些编号（启动时前端告诉后端哪些还能撤销，其余的是倒过纸屑 / 过期的）
pub fn undo_keep(ids: Vec<String>) {
    let keep: std::collections::HashSet<String> = ids.into_iter().collect();
    if let Ok(mut g) = UNDO.lock() {
        let before = g.1.len();
        g.1.retain(|k, _| keep.contains(k));
        if g.1.len() != before {
            mark_dirty();
        }
    }
    flush_undo();
}

/// 不再需要的编号（倒了纸屑、超出撤销步数）
pub fn undo_forget(ids: Vec<String>) {
    if let Ok(mut g) = UNDO.lock() {
        for id in ids {
            if g.1.remove(&id).is_some() {
                mark_dirty();
            }
        }
    }
    flush_undo();
}

fn remember_undo(original: PathBuf, trashed: Option<PathBuf>) -> String {
    remember(Some(original), trashed)
}

fn remember(original: Option<PathBuf>, trashed: Option<PathBuf>) -> String {
    let Ok(mut g) = UNDO.lock() else {
        return String::new();
    };
    g.0 += 1;
    let id = format!("u{}", g.0);
    // 最多记 500 个
    if g.1.len() >= 500 {
        let oldest = g.1.keys().filter_map(|k| k.strip_prefix('u')?.parse::<u64>().ok()).min();
        if let Some(n) = oldest {
            g.1.remove(&format!("u{n}"));
        } else if let Some(any_key) = g.1.keys().next().cloned() {
            g.1.remove(&any_key);
        }
    }
    g.1.insert(id.clone(), UndoEntry { original, trashed, at: now_secs() });
    mark_dirty(); // 由调用方在一批做完后 flush_undo()
    id
}

/// 原位置已经有同名文件了：在名字后面加“（已恢复）”
fn free_destination(original: &Path) -> PathBuf {
    if std::fs::symlink_metadata(original).is_err() {
        return original.to_path_buf();
    }
    let parent = original.parent().map(Path::to_path_buf).unwrap_or_default();
    let stem = original.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let ext = original.extension().map(|s| format!(".{}", s.to_string_lossy())).unwrap_or_default();
    for n in 1..200 {
        let tag = if n == 1 { "（已恢复）".to_string() } else { format!("（已恢复 {n}）") };
        let cand = parent.join(format!("{stem}{tag}{ext}"));
        if std::fs::symlink_metadata(&cand).is_err() {
            return cand;
        }
    }
    parent.join(format!("{stem}（已恢复 {}）{ext}", std::process::id()))
}

/// 放回原处，返回放回去的路径
pub fn restore_from_trash(id: &str) -> Result<String, String> {
    let entry = {
        let Ok(mut g) = UNDO.lock() else {
            return Err("内部错误".into());
        };
        g.1.remove(id).ok_or("这一次已经撤销过了，或者记录过期了")?
    };
    let result = restore_entry(&entry);
    if result.is_err() {
        // 没成功：记录放回去，用户还能再试
        if let Ok(mut g) = UNDO.lock() {
            g.1.insert(id.to_string(), entry);
        }
    } else {
        mark_dirty();
    }
    flush_undo();
    result.map(|p| p.to_string_lossy().into_owned())
}

/// 能不能直接读 ~/.Trash（有「完全磁盘访问」）。碎纸机不再要这个权限，只用来给旧的撤销记录挑报错文字
#[cfg(target_os = "macos")]
fn can_read_local_trash() -> bool {
    std::env::var_os("HOME")
        .map(|home| std::fs::read_dir(PathBuf::from(home).join(".Trash")).is_ok())
        .unwrap_or(false)
}

#[cfg(target_os = "macos")]
fn restore_entry(e: &UndoEntry) -> Result<PathBuf, String> {
    let trashed = e.trashed.as_ref().ok_or("不知道它在废纸篓里的位置，请到废纸篓里右键“放回原处”")?;
    if std::fs::symlink_metadata(trashed).is_err() && !mac::exists_via_finder(trashed) {
        return Err("废纸篓里已经找不到它了（可能清空了废纸篓）".into());
    }
    // 旧版本留下的记录：那时 Finder 里 ⌘⌫ 删的也会碎纸，只知道它在废纸篓里的位置，
    // 原来的位置要读废纸篓 .DS_Store 里 Finder 记下的“放回原处”信息。新版本只记拖进机身的，都知道原位置
    let original = match &e.original {
        Some(p) => p.clone(),
        None => crate::dsstore::put_back_location(trashed).ok_or(if can_read_local_trash() {
            "Finder 没记下它原来的位置，请到废纸篓里右键“放回原处”"
        } else {
            "请到废纸篓里右键“放回原处”"
        })?,
    };
    if let Some(parent) = original.parent() {
        if !parent.exists() {
            std::fs::create_dir_all(parent).map_err(|err| format!("原来的文件夹没了，也建不出来：{err}"))?;
        }
    }
    let dest = free_destination(&original);
    // 1. 直接搬回去（同一块盘，瞬间完成）
    match std::fs::rename(trashed, &dest) {
        Ok(()) => return Ok(dest),
        Err(err) => eprintln!("[shredder/trash] 直接放回失败，改用 Finder：{err}"),
    }
    // 2. 没有“完全磁盘访问”时读不了废纸篓：请 Finder 帮忙搬（第一次会弹“允许控制 Finder”）
    mac::move_via_finder(trashed, &dest)?;
    Ok(dest)
}

#[cfg(any(windows, all(unix, not(target_os = "macos"), not(target_os = "ios"), not(target_os = "android"))))]
fn same_restore_path(a: &Path, b: &Path) -> bool {
    if a == b {
        return true;
    }
    let na = normalize_path_str(a);
    let nb = normalize_path_str(b);
    if cfg!(windows) {
        na.eq_ignore_ascii_case(&nb)
    } else {
        na == nb
    }
}

#[cfg(any(windows, all(unix, not(target_os = "macos"), not(target_os = "ios"), not(target_os = "android"))))]
fn restore_entry(e: &UndoEntry) -> Result<PathBuf, String> {
    let _ = &e.trashed;
    let original = e.original.as_ref().ok_or("不知道它原来的位置，请到回收站里手动还原")?;
    if let Some(parent) = original.parent() {
        if !parent.as_os_str().is_empty() && !parent.exists() {
            std::fs::create_dir_all(parent).map_err(|err| format!("原来的文件夹没了，也建不出来：{err}"))?;
        }
    }
    let dest = free_destination(original);
    let orig_canon = original.parent().and_then(|p| p.canonicalize().ok()).and_then(|cp| {
        original.file_name().map(|n| cp.join(n))
    });
    let items = trash::os_limited::list().map_err(|err| format!("读不了回收站：{err}"))?;
    let mut hits: Vec<_> = items
        .into_iter()
        .filter(|it| {
            let p = it.original_path();
            same_restore_path(&p, original)
                || orig_canon.as_ref().is_some_and(|c| same_restore_path(&p, c))
        })
        .collect();
    hits.sort_by_key(|it| it.time_deleted);
    let mut item = hits.pop().ok_or("回收站里已经找不到它了（可能清空了回收站）")?;
    if dest != *original {
        if let Some(new_name) = dest.file_name() {
            item.name = new_name.to_os_string();
        }
    }
    trash::os_limited::restore_all([item]).map_err(|err| format!("还原失败：{err}"))?;
    if std::fs::symlink_metadata(&dest).is_err() {
        return Err("系统未完成还原，请到回收站里手动还原".into());
    }
    Ok(dest)
}

#[cfg(not(any(target_os = "macos", windows, all(unix, not(target_os = "ios"), not(target_os = "android")))))]
fn restore_entry(_e: &UndoEntry) -> Result<PathBuf, String> {
    Err("这个系统不支持撤销".into())
}

#[cfg(target_os = "macos")]
mod mac {
    use objc2::runtime::{AnyClass, AnyObject};
    use std::ffi::{c_char, CStr, CString};
    use std::os::unix::ffi::OsStrExt;
    use std::path::{Path, PathBuf};

    unsafe fn ns_string(s: &CStr) -> *mut AnyObject {
        let Some(cls) = AnyClass::get(c"NSString") else {
            return std::ptr::null_mut();
        };
        objc2::msg_send![cls, stringWithUTF8String: s.as_ptr()]
    }

    unsafe fn describe(err: *mut AnyObject) -> String {
        if err.is_null() {
            return "未知错误".into();
        }
        let desc: *mut AnyObject = objc2::msg_send![err, localizedDescription];
        if desc.is_null() {
            return "未知错误".into();
        }
        let c: *const c_char = objc2::msg_send![desc, UTF8String];
        if c.is_null() {
            "未知错误".into()
        } else {
            CStr::from_ptr(c).to_string_lossy().into_owned()
        }
    }

    /// NSFileManager.trashItemAtURL：返回它在废纸篓里的新位置
    pub fn trash_item(file: &Path) -> Result<Option<PathBuf>, String> {
        let c = CString::new(file.as_os_str().as_bytes()).map_err(|_| "路径里有非法字符".to_string())?;
        objc2::rc::autoreleasepool(|_| unsafe {
            let path = ns_string(&c);
            let url_cls = AnyClass::get(c"NSURL").ok_or("NSURL 不可用")?;
            let fm_cls = AnyClass::get(c"NSFileManager").ok_or("NSFileManager 不可用")?;
            if path.is_null() {
                return Err("路径转换失败".into());
            }
            let url: *mut AnyObject = objc2::msg_send![url_cls, fileURLWithPath: path];
            let fm: *mut AnyObject = objc2::msg_send![fm_cls, defaultManager];
            let mut result: *mut AnyObject = std::ptr::null_mut();
            let mut err: *mut AnyObject = std::ptr::null_mut();
            let ok: bool = objc2::msg_send![
                fm,
                trashItemAtURL: url,
                resultingItemURL: &mut result as *mut *mut AnyObject,
                error: &mut err as *mut *mut AnyObject
            ];
            if !ok {
                return Err(describe(err));
            }
            if result.is_null() {
                return Ok(None);
            }
            let p: *mut AnyObject = objc2::msg_send![result, path];
            if p.is_null() {
                return Ok(None);
            }
            let c: *const c_char = objc2::msg_send![p, UTF8String];
            if c.is_null() {
                return Ok(None);
            }
            let s = CStr::from_ptr(c).to_string_lossy().into_owned();
            Ok(Some(PathBuf::from(s)))
        })
    }

    fn osascript_argv(script: &str, args: &[&Path]) -> Result<String, String> {
        let mut cmd = std::process::Command::new("/usr/bin/osascript");
        cmd.args(["-e", script, "--"]);
        for a in args {
            cmd.arg(a);
        }
        let out = cmd.output().map_err(|err| err.to_string())?;
        if out.status.success() {
            let s = String::from_utf8_lossy(&out.stdout);
            Ok(s.trim_end_matches(['\r', '\n']).to_string())
        } else {
            Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
        }
    }

    /// 没有完全磁盘访问权限时，stat 废纸篓里的文件会失败：问 Finder 它在不在。
    /// 注意绝不能用 `as alias`（会在传给 Finder 前解引用软链接，失效软链接报错、有效软链接指向原目标）。
    pub fn exists_via_finder(p: &Path) -> bool {
        let script = "on run argv\nset f to POSIX file (item 1 of argv)\ntell application \"Finder\" to return (exists item f)\nend run";
        osascript_argv(script, &[p]).map(|s| s.trim() == "true").unwrap_or(false)
    }

    /// 请 Finder 把废纸篓里的文件先搬到目标目录下的空临时中转夹，再原子改名到 dest。
    /// 这样既不会因 `as alias` 把软链接指向的源文件偷走，也不会在原位置已有同名文件时触发 Finder -15267 冲突。
    pub fn move_via_finder(trashed: &Path, dest: &Path) -> Result<(), String> {
        let parent = dest.parent().ok_or("目标路径不对")?;
        let seq = super::next_temp_seq();
        let stage = parent.join(format!(".shredder-restore-{}-{seq}", std::process::id()));
        std::fs::create_dir(&stage).map_err(|err| format!("无法在原文件夹创建临时中转目录：{err}"))?;
        struct StageGuard(PathBuf);
        impl Drop for StageGuard {
            fn drop(&mut self) {
                let _ = std::fs::remove_dir_all(&self.0);
            }
        }
        let _guard = StageGuard(stage.clone());

        let script = "on run argv\nset srcFile to POSIX file (item 1 of argv)\nset dstDir to POSIX file (item 2 of argv)\ntell application \"Finder\"\nmove item srcFile to folder dstDir\nend tell\nend run";
        osascript_argv(script, &[trashed, &stage]).map_err(|err| {
            if err.contains("-1743") {
                "需要允许碎纸机控制 Finder：系统设置 → 隐私与安全性 → 自动化".to_string()
            } else {
                format!("Finder 没能放回：{err}")
            }
        })?;

        let moved = std::fs::read_dir(&stage)
            .ok()
            .and_then(|mut rd| rd.find_map(|e| e.ok().map(|x| x.path())))
            .ok_or_else(|| "Finder 未将文件移出废纸篓".to_string())?;
        std::fs::rename(&moved, dest).map_err(|err| format!("放回了，但没能改回原名：{err}"))?;
        Ok(())
    }
}

fn next_temp_seq() -> u64 {
    static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
}

pub fn capture_preview_safe(
    file: &Path,
    ext: &str,
    bytes: u64,
    allow_ql: bool,
    ql_budget: &mut usize,
) -> (Option<String>, Option<String>) {
    let Ok(meta) = std::fs::symlink_metadata(file) else {
        return (None, None);
    };
    // 只对真实普通文件做预览读取，跳过目录、软链接、FIFO 命名管道、设备节点与云端未下载文件
    if !meta.is_file() || is_cloud_placeholder(file, &meta, false, bytes) {
        return (None, None);
    }
    capture_preview(file, ext, bytes, allow_ql, ql_budget)
}

fn capture_preview(
    file: &Path,
    ext: &str,
    bytes: u64,
    allow_ql: bool,
    ql_budget: &mut usize,
) -> (Option<String>, Option<String>) {
    // 1. 常见图片直接读取编码（<= 2.5MB 时零开销瞬时返回）
    let direct_mime = match ext {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "webp" => Some("image/webp"),
        "gif" => Some("image/gif"),
        _ => None,
    };

    // 图片：小的直接用；大的（手机照片动辄几 MB、上千万像素）先缩到 640px 再传。
    // 以前原图整个转 base64 走 IPC，网页里还要把几千万像素解码出来，只为画一张 250px 宽的纸，碎图片时会卡一下
    if let Some(mime) = direct_mime {
        if bytes > 0 && bytes <= 350_000 {
            if let Ok(raw) = std::fs::read(file) {
                return (Some(format!("data:{mime};base64,{}", encode_base64(&raw))), None);
            }
        }
        // 大图片要花时间（缩图 / 编码），和 QuickLook 共用预算：一次拖进几十张照片时只处理前几张，
        // 其余的用纸张模板（反正只有前 8 张会演出来）。以前这里没扣预算，50 张大照片要先缩 50 次才开始碎
        if bytes > 0 && *ql_budget > 0 {
            *ql_budget -= 1;
            #[cfg(target_os = "macos")]
            if let Some(url) = sips_thumbnail(file) {
                return (Some(url), None);
            }
            if bytes <= 1_200_000 {
                if let Ok(raw) = std::fs::read(file) {
                    return (Some(format!("data:{mime};base64,{}", encode_base64(&raw))), None);
                }
            }
        }
        return (None, None);
    }

    // 2. 纯文本/代码文件读取前 320 字节用于纸张微缩排版
    const TEXT_EXTS: &[&str] = &[
        "txt", "md", "markdown", "json", "js", "ts", "jsx", "tsx", "py", "rs", "go", "css",
        "html", "xml", "yml", "yaml", "toml", "csv", "log", "sh", "sql",
    ];
    if TEXT_EXTS.contains(&ext) && bytes > 0 {
        if let Ok(mut f) = std::fs::File::open(file) {
            use std::io::Read;
            let mut buf = vec![0u8; 360];
            if let Ok(n) = f.read(&mut buf) {
                buf.truncate(n);
                // 若恰好截断在多字节 UTF-8 字符（如中文）中间，裁掉末尾残缺字节避免出现  乱码
                if let Err(e) = std::str::from_utf8(&buf) {
                    if e.error_len().is_none() {
                        buf.truncate(e.valid_up_to());
                    }
                }
                let text = String::from_utf8_lossy(&buf).trim().to_string();
                if !text.is_empty() {
                    return (None, Some(text));
                }
            }
        }
    }

    // 3. macOS QuickLook 缩略图：仅在有预算时执行，避免拖入多文件时串行卡顿
    #[cfg(target_os = "macos")]
    if allow_ql && *ql_budget > 0 {
        *ql_budget -= 1;
        if let Some(data_url) = quicklook_thumbnail(file) {
            return (Some(data_url), None);
        }
    }

    (None, None)
}

/// macOS 自带的 sips 把图片缩到长边 640px、转 JPEG（一张 1200 万像素的照片约 50–150ms）
#[cfg(target_os = "macos")]
fn sips_thumbnail(file: &Path) -> Option<String> {
    use std::process::{Command, Stdio};
    use std::time::{Duration, Instant};
    let seq = next_temp_seq();
    let out = std::env::temp_dir().join(format!("shredder-sips-{}-{seq}.jpg", std::process::id()));
    let mut child = Command::new("/usr/bin/sips")
        .args(["-Z", "640", "-s", "format", "jpeg", "-s", "formatOptions", "78"])
        .arg(file)
        .arg("--out")
        .arg(&out)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let deadline = Instant::now() + Duration::from_millis(700);
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => break,
            Ok(Some(_)) | Err(_) => {
                let _ = std::fs::remove_file(&out);
                return None;
            }
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    let _ = std::fs::remove_file(&out);
                    return None;
                }
                std::thread::sleep(Duration::from_millis(15));
            }
        }
    }
    let raw = std::fs::read(&out).ok();
    let _ = std::fs::remove_file(&out);
    let raw = raw.filter(|r| !r.is_empty())?;
    Some(format!("data:image/jpeg;base64,{}", encode_base64(&raw)))
}

#[cfg(target_os = "macos")]
fn quicklook_thumbnail(file: &Path) -> Option<String> {
    use std::process::Command;
    use std::time::{Duration, Instant};

    let seq = next_temp_seq();
    let dir = std::env::temp_dir().join(format!("shredder-thumb-{}-{seq}", std::process::id()));
    std::fs::create_dir_all(&dir).ok()?;

    // 启动失败也要把刚建的临时文件夹删掉（以前直接返回，临时目录里会留下空文件夹）
    let spawned = Command::new("/usr/bin/qlmanage")
        .args(["-t", "-s", "340", "-o"])
        .arg(&dir)
        .arg(file)
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn();
    let Ok(mut child) = spawned else {
        let _ = std::fs::remove_dir_all(&dir);
        return None;
    };

    // 严控 220ms 超时保护：绝不拖延主界面动效启动
    let deadline = Instant::now() + Duration::from_millis(220);
    let mut succeeded = false;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                succeeded = status.success();
                break;
            }
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    break;
                }
                std::thread::sleep(Duration::from_millis(25));
            }
            Err(_) => break,
        }
    }

    let mut result = None;
    if succeeded {
        if let Ok(entries) = std::fs::read_dir(&dir) {
            for entry in entries.flatten() {
                let p = entry.path();
                if p.extension().and_then(|e| e.to_str()) == Some("png") {
                    if let Ok(raw) = std::fs::read(&p) {
                        if !raw.is_empty() && raw.len() <= 1_800_000 {
                            result = Some(format!("data:image/png;base64,{}", encode_base64(&raw)));
                        }
                    }
                    break;
                }
            }
        }
    }

    let _ = std::fs::remove_dir_all(&dir);
    result
}

pub(crate) fn encode_base64(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 63) as usize] as char);
        out.push(TABLE[((n >> 12) & 63) as usize] as char);
        out.push(if chunk.len() > 1 { TABLE[((n >> 6) & 63) as usize] as char } else { '=' });
        out.push(if chunk.len() > 2 { TABLE[(n & 63) as usize] as char } else { '=' });
    }
    out
}

/// 统一去掉 Windows `\\?\` 长路径前缀与末尾多余的斜杠，供安全拦截与跨格式路径比对共用
fn normalize_path_str(path: &Path) -> String {
    let raw = path.to_string_lossy();
    let s = if let Some(unc) = raw.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{unc}")
    } else if let Some(rest) = raw.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        raw.into_owned()
    };
    let trimmed = s.trim_end_matches(['/', '\\']);
    if trimmed.is_empty() {
        return "/".to_string();
    }
    // 盘符根如 "C:" 保留为 "C:\"
    if trimmed.len() == 2 && trimmed.as_bytes()[0].is_ascii_alphabetic() && trimmed.as_bytes()[1] == b':' {
        return format!("{trimmed}\\");
    }
    trimmed.to_string()
}

pub fn is_unsafe_target(path: &Path) -> bool {
    if is_blocked(path) {
        return true;
    }
    match path.canonicalize() {
        Ok(canonical) => is_blocked(&canonical),
        Err(_) => false,
    }
}

fn is_blocked(path: &Path) -> bool {
    let norm = normalize_path_str(path);
    let lower = norm.to_ascii_lowercase();

    // 根目录、任意 Windows 盘符根（C:\、D:\ 等）与 UNC 共享根一律拦截
    if lower == "/" {
        return true;
    }
    if lower.len() == 3 && lower.as_bytes()[0].is_ascii_alphabetic() && &lower[1..] == ":\\" {
        return true;
    }
    if Path::new(&norm).parent().is_none() {
        return true;
    }

    if let Some(home) = home_dir() {
        let home_norm = normalize_path_str(&home);
        if norm == home_norm || (cfg!(windows) && lower == home_norm.to_ascii_lowercase()) {
            return true;
        }
    }

    const UNIX: &[&str] = &[
        "/system",
        "/usr",
        "/bin",
        "/sbin",
        "/library",
        "/applications",
        "/users",
        "/private",
        "/private/etc",
        "/private/var",
        "/private/tmp",
        "/volumes",
        "/opt",
        "/var",
        "/etc",
        "/tmp",
        "/dev",
    ];
    if UNIX.iter().any(|item| lower == *item) {
        return true;
    }

    const WINDOWS: &[&str] = &[
        "c:\\windows",
        "c:\\program files",
        "c:\\program files (x86)",
        "c:\\programdata",
        "c:\\users",
    ];
    if WINDOWS.iter().any(|item| lower == *item) {
        return true;
    }

    for var in ["SystemRoot", "ProgramFiles", "ProgramFiles(x86)", "ProgramData"] {
        if let Some(val) = std::env::var_os(var) {
            let env_norm = normalize_path_str(Path::new(&val)).to_ascii_lowercase();
            if !env_norm.is_empty() && lower == env_norm {
                return true;
            }
        }
    }

    false
}

fn home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_home_root_and_system() {
        let home = home_dir().expect("home");
        assert!(is_unsafe_target(&home));
        assert!(is_blocked(Path::new(&format!("{}/", home.display()))));
        assert!(is_unsafe_target(Path::new("/")));
        assert!(is_unsafe_target(Path::new("/System")));
        assert!(is_unsafe_target(Path::new("/System/")));
        assert!(is_unsafe_target(Path::new("/etc/")));
        assert!(is_blocked(Path::new("/private/etc")));
        assert!(is_blocked(Path::new("C:\\Windows")));
        assert!(is_blocked(Path::new("C:\\Windows\\")));
        assert!(is_blocked(Path::new(r"\\?\C:\Windows")));
        assert!(is_blocked(Path::new(r"\\?\D:\")));
        assert!(is_blocked(Path::new("D:\\")));
    }

    #[test]
    fn preserves_trailing_space_in_filename() {
        let dir = std::env::temp_dir().join(format!("shredder-space-test-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let neighbor = dir.join("report");
        let spaced = dir.join("report ");
        std::fs::write(&neighbor, "keep-me").unwrap();
        // spaced 不存在时，绝不能把旁边无空格的 neighbor 误删掉
        let report = move_to_trash(vec![spaced.display().to_string()]);
        assert_eq!(report.len(), 1);
        assert!(!report[0].trashed);
        assert!(neighbor.exists(), "neighbor file without trailing space must never be trashed!");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn allows_a_normal_file() {
        let home = home_dir().expect("home");
        let file = home.join("Desktop").join("合同.pdf");
        assert!(!is_unsafe_target(&file));
    }

    #[test]
    fn missing_file_is_reported() {
        let report = move_to_trash(vec!["/tmp/shredder-does-not-exist-xyz.pdf".into()]);
        assert_eq!(report.len(), 1);
        assert!(!report[0].trashed);
        assert_eq!(report[0].error.as_deref(), Some("找不到这个文件"));
    }

    #[test]
    fn puts_a_real_file_in_the_trash() {
        let path = std::env::temp_dir().join(format!("shredder-trash-{}.txt", std::process::id()));
        std::fs::write(&path, "放进回收站").unwrap();
        let report = move_to_trash(vec![path.display().to_string()]);
        assert!(report[0].trashed, "{:?}", report[0].error);
        assert!(!path.exists());
        assert_eq!(report[0].name, path.file_name().unwrap().to_string_lossy());
        if let Some(id) = report[0].undo_id.as_ref() {
            if let Ok(restored) = restore_from_trash(id) {
                let _ = std::fs::remove_file(restored);
            }
        }
    }

    #[test]
    #[cfg(target_os = "macos")]
    fn restores_symlink_and_handles_collision() {
        use std::os::unix::fs::symlink;
        let dir = std::env::temp_dir().join(format!("shredder-symlink-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let real_target = dir.join("real-source.txt");
        let link_path = dir.join("shortcut-link.txt");
        std::fs::write(&real_target, "source-must-stay-intact").unwrap();
        symlink(&real_target, &link_path).unwrap();

        let report = move_to_trash(vec![link_path.display().to_string()]);
        assert!(report[0].trashed, "{:?}", report[0].error);
        assert!(std::fs::symlink_metadata(&link_path).is_err());
        assert!(real_target.exists(), "trashing symlink must leave target untouched");

        // 在原位置故意放一个同名新文件，验证还原时自动改名为「（已恢复）」且软链接不被解引用偷移原文件
        std::fs::write(&link_path, "new-occupant").unwrap();
        let id = report[0].undo_id.as_ref().expect("undo_id");
        if let Ok(restored_str) = restore_from_trash(id) {
            let restored = PathBuf::from(&restored_str);
            assert_ne!(restored, link_path);
            let meta = std::fs::symlink_metadata(&restored).expect("restored metadata");
            assert!(meta.file_type().is_symlink(), "restored item must remain a symlink!");
            assert_eq!(std::fs::read_to_string(&real_target).unwrap(), "source-must-stay-intact");
            assert_eq!(std::fs::read_to_string(&link_path).unwrap(), "new-occupant");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    #[cfg(windows)]
    fn restores_a_real_file_from_trash() {
        let path = std::env::temp_dir().join(format!("shredder-restore-test-{}.txt", std::process::id()));
        std::fs::write(&path, "测试撤销还原").unwrap();
        let report = move_to_trash(vec![path.display().to_string()]);
        assert!(report[0].trashed);
        assert!(!path.exists());
        let id = report[0].undo_id.as_ref().expect("undo_id");
        let restored = restore_from_trash(id).expect("restore");
        assert_eq!(restored, path.display().to_string());
        assert!(path.exists());
        let content = std::fs::read_to_string(&path).unwrap();
        assert_eq!(content, "测试撤销还原");
        let _ = std::fs::remove_file(&path);
    }
}
