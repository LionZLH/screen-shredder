//! 读 macOS 废纸篓里的 .DS_Store，找出某个文件的“放回原处”信息。
//!
//! Finder 用 ⌘⌫ 删除文件时，会在废纸篓的 .DS_Store 里给这个文件记两条：
//!   ptbL（ustr）：原来所在的文件夹，相对卷根目录，例如 "Users/evan/Desktop/"
//!   ptbN（ustr）：原来的文件名（废纸篓里有同名文件时，废纸篓里的名字会被改成 "报告 18.23.11.pdf"）
//! Finder 右键“放回原处”用的就是这两条。这里只读不写。

use std::path::{Path, PathBuf};

type RecordVisitor<'a> = dyn FnMut(&str, &[u8; 4], Option<&str>) + 'a;

struct Reader<'a> {
    d: &'a [u8],
}

impl<'a> Reader<'a> {
    fn u32(&self, o: usize) -> Option<u32> {
        let b = self.d.get(o..o.checked_add(4)?)?;
        Some(u32::from_be_bytes([b[0], b[1], b[2], b[3]]))
    }
    fn bytes(&self, o: usize, n: usize) -> Option<&'a [u8]> {
        self.d.get(o..o.checked_add(n)?)
    }
    fn utf16(&self, o: usize, chars: usize) -> Option<String> {
        let b = self.bytes(o, chars.checked_mul(2)?)?;
        let units: Vec<u16> = b.chunks_exact(2).map(|c| u16::from_be_bytes([c[0], c[1]])).collect();
        Some(String::from_utf16_lossy(&units))
    }
}

struct Store<'a> {
    r: Reader<'a>,
    offsets: Vec<u32>,
}

impl<'a> Store<'a> {
    fn open(d: &'a [u8]) -> Option<Self> {
        let r = Reader { d };
        if r.bytes(4, 4)? != b"Bud1" {
            return None;
        }
        let root = 4usize.checked_add(r.u32(8)? as usize)?;
        let n = r.u32(root)? as usize;
        if n > 1_000_000 {
            return None;
        }
        let mut offsets = Vec::with_capacity(n.min(d.len() / 4));
        for i in 0..n {
            offsets.push(r.u32(root.checked_add(8)?.checked_add(i.checked_mul(4)?)?)?);
        }
        Some(Self { r, offsets })
    }

    fn block(&self, id: u32) -> Option<usize> {
        let v = *self.offsets.get(id as usize)?;
        4usize.checked_add((v & !0x1f) as usize)
    }

    /// 根块里的目录：找到 "DSDB" 对应的块号
    fn dsdb(&self) -> Option<u32> {
        let root = 4usize.checked_add(self.r.u32(8)? as usize)?;
        let n = self.offsets.len();
        let mut p = root.checked_add(8)?.checked_add(4usize.checked_mul(n.div_ceil(256))?.checked_mul(256)?)?;
        let count = self.r.u32(p)?;
        p = p.checked_add(4)?;
        for _ in 0..count.min(64) {
            let len = *self.r.d.get(p)? as usize;
            let name = self.r.bytes(p.checked_add(1)?, len)?;
            p = p.checked_add(1)?.checked_add(len)?;
            let id = self.r.u32(p)?;
            p = p.checked_add(4)?;
            if name == b"DSDB" {
                return Some(id);
            }
        }
        None
    }

    /// 读一条记录，返回 (文件名, 代码, ustr 值（只有 ustr 类型才有）, 下一条的位置)
    fn record(&self, mut o: usize) -> Option<(String, [u8; 4], Option<String>, usize)> {
        let len = self.r.u32(o)? as usize;
        o = o.checked_add(4)?;
        let name = self.r.utf16(o, len)?;
        o = o.checked_add(len.checked_mul(2)?)?;
        let code: [u8; 4] = self.r.bytes(o, 4)?.try_into().ok()?;
        let ty = self.r.bytes(o.checked_add(4)?, 4)?;
        o = o.checked_add(8)?;
        let mut val = None;
        match ty {
            b"long" | b"shor" | b"type" => {
                self.r.bytes(o, 4)?;
                o = o.checked_add(4)?;
            }
            b"bool" => {
                self.r.bytes(o, 1)?;
                o = o.checked_add(1)?;
            }
            b"comp" | b"dutc" => {
                self.r.bytes(o, 8)?;
                o = o.checked_add(8)?;
            }
            b"blob" => {
                let n = self.r.u32(o)? as usize;
                let next = o.checked_add(4)?.checked_add(n)?;
                self.r.bytes(o.checked_add(4)?, n)?;
                o = next;
            }
            b"ustr" => {
                let n = self.r.u32(o)? as usize;
                val = Some(self.r.utf16(o.checked_add(4)?, n)?);
                o = o.checked_add(4)?.checked_add(n.checked_mul(2)?)?;
            }
            _ => return None,
        }
        Some((name, code, val, o))
    }

    fn walk(&self, node: u32, depth: u32, visited: &mut usize, f: &mut RecordVisitor<'_>) -> Option<()> {
        if depth > 16 || *visited > 4096 {
            return None;
        }
        *visited += 1;
        let mut o = self.block(node)?;
        let p = self.r.u32(o)?;
        let count = self.r.u32(o.checked_add(4)?)?;
        o = o.checked_add(8)?;
        for _ in 0..count.min(100_000) {
            if p != 0 {
                let child = self.r.u32(o)?;
                o = o.checked_add(4)?;
                self.walk(child, depth + 1, visited, f)?;
            }
            let (name, code, val, next) = self.record(o)?;
            f(&name, &code, val.as_deref());
            o = next;
        }
        if p != 0 {
            self.walk(p, depth + 1, visited, f)?;
        }
        Some(())
    }
}

fn volume_root_of_trashed(trashed: &Path) -> PathBuf {
    // 外置卷废纸篓为 /Volumes/<Name>/.Trashes/<uid>/<file>，ptbL 相对该外置卷根而非 /
    let mut cur = trashed.parent();
    while let Some(p) = cur {
        if p.file_name().and_then(|n| n.to_str()) == Some(".Trashes") {
            if let Some(vol) = p.parent() {
                return vol.to_path_buf();
            }
        }
        cur = p.parent();
    }
    PathBuf::from("/")
}

/// 废纸篓里的 `trashed` 原来在哪：读它所在文件夹的 .DS_Store。拿不到返回 None。
pub fn put_back_location(trashed: &Path) -> Option<PathBuf> {
    let dir = trashed.parent()?;
    let key = trashed.file_name()?.to_string_lossy().into_owned();
    let data = std::fs::read(dir.join(".DS_Store")).ok()?;
    let store = Store::open(&data)?;
    let dsdb = store.block(store.dsdb()?)?;
    let root = store.r.u32(dsdb)?;
    let mut folder: Option<String> = None;
    let mut name: Option<String> = None;
    let mut visited = 0usize;
    store.walk(root, 0, &mut visited, &mut |rec, code, val| {
        if rec != key {
            return;
        }
        match code {
            b"ptbL" => folder = val.map(str::to_owned),
            b"ptbN" => name = val.map(str::to_owned),
            _ => {}
        }
    })?;
    let folder = folder?;
    let folder = if folder.starts_with('/') {
        PathBuf::from(folder)
    } else {
        volume_root_of_trashed(trashed).join(folder)
    };
    Some(folder.join(name.unwrap_or(key)))
}
