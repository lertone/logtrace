//! Imported attachments for todos and AI assistant messages.
//!
//! Files are copied into `~/.agent-ledger/attachments/<stamp>-<index>/` so a
//! project repository never receives a stray upload and the desktop asset
//! protocol can be scoped to one directory. The ledger stores only metadata.

use crate::models::Attachment;
use crate::paths;
use std::fs;
use std::path::Path;

/// 512 MB is a hard ceiling; videos larger than this are rejected instead of
/// silently copied into the ledger home.
const MAX_BYTES: u64 = 512 * 1024 * 1024;

fn ext_of(path: &Path) -> String {
    path.extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default()
}

fn kind_for(ext: &str) -> &'static str {
    match ext {
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "bmp" | "svg" | "avif" | "heic" => "image",
        "mp4" | "webm" | "mov" | "mkv" | "avi" | "m4v" => "video",
        _ => "file",
    }
}

fn mime_for(ext: &str) -> &'static str {
    match ext {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "svg" => "image/svg+xml",
        "avif" => "image/avif",
        "heic" => "image/heic",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "mov" => "video/quicktime",
        "mkv" => "video/x-matroska",
        "avi" => "video/x-msvideo",
        "m4v" => "video/x-m4v",
        "pdf" => "application/pdf",
        "json" => "application/json",
        "md" => "text/markdown",
        "txt" => "text/plain",
        "csv" => "text/csv",
        "zip" => "application/zip",
        _ => "application/octet-stream",
    }
}

pub fn import_many(input: &[String]) -> Result<Vec<Attachment>, String> {
    if input.is_empty() {
        return Ok(Vec::new());
    }
    let root = paths::attachments_dir();
    fs::create_dir_all(&root).map_err(|e| format!("创建附件目录失败：{e}"))?;
    let stamp = paths::safe_name(&chrono::Local::now().format("%Y%m%d-%H%M%S%.3f").to_string());
    let mut out = Vec::new();
    for (index, raw) in input.iter().enumerate() {
        let src = Path::new(raw);
        if !src.is_file() {
            return Err(format!("附件不存在或不是文件：{raw}"));
        }
        let name = src
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .filter(|n| !n.trim().is_empty())
            .ok_or_else(|| format!("无法读取附件文件名：{raw}"))?;
        let size = fs::metadata(src)
            .map_err(|e| format!("读取附件信息失败：{e}"))?
            .len();
        if size > MAX_BYTES {
            return Err(format!("附件过大（上限 512 MB）：{name}"));
        }
        let ext = ext_of(src);
        let folder = root.join(format!("{stamp}-{index}"));
        fs::create_dir_all(&folder).map_err(|e| format!("创建附件目录失败：{e}"))?;
        let dest = folder.join(paths::safe_name(&name));
        fs::copy(src, &dest).map_err(|e| format!("复制附件失败：{e}"))?;
        out.push(Attachment {
            name,
            path: dest.to_string_lossy().into_owned(),
            mime: mime_for(&ext).to_string(),
            size,
            kind: kind_for(&ext).to_string(),
        });
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn imports_image_and_classifies_kind() {
        let stamp = chrono::Local::now().format("%Y%m%d%H%M%S%3f");
        let source = std::env::temp_dir().join(format!("logtrace-attach-{stamp}.png"));
        fs::write(&source, b"\x89PNG\r\n\x1a\n").expect("write temp image");
        let imported = import_many(&[source.to_string_lossy().into_owned()]).expect("import");
        assert_eq!(imported.len(), 1);
        assert_eq!(imported[0].kind, "image");
        assert_eq!(imported[0].mime, "image/png");
        assert!(Path::new(&imported[0].path).is_file());
        if let Some(parent) = Path::new(&imported[0].path).parent() {
            let _ = fs::remove_dir_all(parent);
        }
        let _ = fs::remove_file(source);
    }
}
