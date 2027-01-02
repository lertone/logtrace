fn main() {
    println!("cargo:rerun-if-env-changed=LOGTRACE_RELAY_CA_B64");
    // 本机构建兜底：没注入 `LOGTRACE_RELAY_CA_B64` 时，读取工作区里 Android 预构建
    // 生成的同一份中继 CA（不入库；不存在就跳过，仍由运行时兜底处理）。
    // 不兜底的话本机构建连自有中继会一直报 TLS 握手失败，公网配对失效。
    if std::env::var("LOGTRACE_RELAY_CA_B64")
        .map(|v| v.trim().is_empty())
        .unwrap_or(true)
    {
        // 构建脚本的 cwd 是 src-tauri，仓库根在两级之上。
        let pem_path = std::path::Path::new(
            "../../mobile-app/android/app/src/main/res/raw/logtrace_ca.pem",
        );
        if pem_path.is_file() {
            println!("cargo:rerun-if-changed={}", pem_path.display());
            if let Ok(pem) = std::fs::read(pem_path) {
                if !pem.is_empty() {
                    println!("cargo:rustc-env=LOGTRACE_RELAY_CA_B64={}", base64(&pem));
                }
            }
        }
    }
    tauri_build::build()
}

/// 不引入额外依赖的最小 base64 编码（PEM 文本很短）。
fn base64(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((input.len() + 2) / 3 * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = *chunk.get(1).unwrap_or(&0) as u32;
        let b2 = *chunk.get(2).unwrap_or(&0) as u32;
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((triple >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3f) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[((triple >> 6) & 0x3f) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(triple & 0x3f) as usize] as char
        } else {
            '='
        });
    }
    out
}
