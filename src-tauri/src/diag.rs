//! 诊断日志：排查「碎纸效果不显示」「倒纸屑没对准废纸篓」「一个文件碎两次」用。
//! 前端每碎一批纸写几行 JSON 进来（见 src/diag.js），Rust 这边也直接记（event）。
//! 位置：App 日志目录下的 diag.log
//!   macOS：~/Library/Logs/com.ggzyyx.shredder/diag.log
//!   Windows：%LOCALAPPDATA%\com.ggzyyx.shredder\logs\diag.log
//! 超过 512KB 就把旧的改名成 diag.old.log，最多留两份。
//! 不记文件名：要对照「是不是同一个文件」时用 tag()（文件名的短哈希）。系统报错原文里可能带路径。

use std::io::Write;
use std::path::PathBuf;
use std::sync::Mutex;

static PATH: Mutex<Option<PathBuf>> = Mutex::new(None);
const MAX_BYTES: u64 = 512 * 1024;

pub fn init(dir: PathBuf, version: &str, edition: &str, build_id: Option<&str>) {
    let _ = std::fs::create_dir_all(&dir);
    if let Ok(mut g) = PATH.lock() {
        *g = Some(dir.join("diag.log"));
    }
    event(
        "native",
        serde_json::json!({
            "os": std::env::consts::OS,
            "arch": std::env::consts::ARCH,
            "version": version,
            "edition": edition,
            "buildId": build_id,
        }),
    );
}

fn path() -> Option<PathBuf> {
    PATH.lock().ok()?.clone()
}

/// 现在的 Unix 毫秒（和前端 diag.js 的 at 字段对得上，用来排先后）
pub fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// 文件名 → 8 位短哈希。日志里不出现文件名，但能看出两条记录是不是同一个文件
pub fn tag(name: &str) -> String {
    let mut h: u32 = 0x811c_9dc5;
    for b in name.as_bytes() {
        h ^= *b as u32;
        h = h.wrapping_mul(0x0100_0193);
    }
    format!("{h:08x}")
}

/// Rust 这边记一条：{"ev":..., "src":"native", "at":毫秒, ...data}
pub fn event(ev: &str, data: serde_json::Value) {
    let mut obj = match data {
        serde_json::Value::Object(m) => m,
        serde_json::Value::Null => serde_json::Map::new(),
        other => {
            let mut m = serde_json::Map::new();
            m.insert("data".into(), other);
            m
        }
    };
    obj.insert("ev".into(), ev.into());
    obj.insert("src".into(), "native".into());
    obj.insert("at".into(), now_ms().into());
    append(&[serde_json::Value::Object(obj).to_string()]);
}

pub fn append(lines: &[String]) {
    let Ok(guard) = PATH.lock() else { return };
    let Some(p) = guard.as_ref() else { return };
    if std::fs::metadata(p).map(|m| m.len() > MAX_BYTES).unwrap_or(false) {
        // 改名失败（Windows 上被杀毒软件 / 别的程序占着）：直接清空重来，日志绝不能无限变大
        if std::fs::rename(p, p.with_file_name("diag.old.log")).is_err() {
            let _ = std::fs::write(p, "");
        }
    }
    let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(p) else {
        return;
    };
    for line in lines {
        // 一行一条：去掉换行，防止一条记录被拆成两行
        let one = line.replace(['\r', '\n'], " ");
        let _ = writeln!(f, "{one}");
    }
}

/// 托盘菜单「打开诊断日志」：在 Finder / 资源管理器里选中 diag.log
pub fn reveal() {
    let Some(p) = path() else { return };
    if !p.exists() {
        let _ = std::fs::write(&p, "");
    }
    #[cfg(target_os = "macos")]
    {
        if let Ok(mut child) = std::process::Command::new("/usr/bin/open").arg("-R").arg(&p).spawn() {
            std::thread::spawn(move || {
                let _ = child.wait();
            });
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let explorer = std::env::var_os("SystemRoot")
            .map(|r| PathBuf::from(r).join("explorer.exe"))
            .unwrap_or_else(|| PathBuf::from("explorer.exe"));
        let _ = std::process::Command::new(explorer)
            .raw_arg(format!("/select,\"{}\"", p.display()))
            .spawn();
    }
}
