//! Reversible redirect of local Agent configs to the Log Trace gateway.
//!
//! Only base-URL string values are rewritten; tokens, models and all other
//! keys stay untouched. Every file is backed up before a change and the exact
//! original value is stored in `gateway-hijack.json`, so disabling restores
//! only values that still equal what Log Trace injected.

use crate::paths;
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct HijackEntry {
    pub file: String,
    pub key: String,
    pub original: String,
    pub injected: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct HijackState {
    pub enabled: bool,
    pub entries: Vec<HijackEntry>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct HijackStatus {
    pub enabled: bool,
    pub files: Vec<String>,
    pub entries: usize,
}

fn state_file() -> PathBuf {
    paths::ledger_home().join("gateway-hijack.json")
}

pub fn load_state() -> HijackState {
    fs::read_to_string(state_file())
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

fn save_state(state: &HijackState) -> Result<(), String> {
    let text = serde_json::to_string_pretty(state).map_err(|e| e.to_string())?;
    fs::write(state_file(), text).map_err(|e| format!("保存网关接管状态失败：{e}"))
}

pub fn status() -> HijackStatus {
    let state = load_state();
    let mut files: Vec<String> = Vec::new();
    for entry in &state.entries {
        if !files.contains(&entry.file) {
            files.push(entry.file.clone());
        }
    }
    HijackStatus {
        enabled: state.enabled,
        files,
        entries: state.entries.len(),
    }
}

fn candidates() -> Vec<PathBuf> {
    let home = paths::home();
    let mut out = vec![
        home.join(".claude").join("settings.json"),
        home.join(".config").join("opencode").join("opencode.json"),
        home.join(".codex").join("config.toml"),
        home.join(".workbuddy").join("app").join("app-config.json"),
        paths::expand("%APPDATA%/WorkBuddy/settings.json"),
        paths::expand("%APPDATA%/WorkBuddy/config.json"),
        paths::expand("%APPDATA%/WorkBuddy/WorkBuddy/settings.json"),
    ];
    out.retain(|path| path.is_file());
    out
}

fn backup(path: &Path) -> Result<PathBuf, String> {
    let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S%.3f");
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "config".into());
    let target = paths::backups_dir().join(format!("hijack-{name}-{stamp}.bak"));
    fs::create_dir_all(paths::backups_dir()).map_err(|e| format!("创建备份目录失败：{e}"))?;
    fs::copy(path, &target).map_err(|e| format!("备份 {name} 失败：{e}"))?;
    Ok(target)
}

fn injected_url(key: &str, original: &str, port: u16) -> String {
    let key_lower = key.to_lowercase();
    let value_lower = original.to_lowercase();
    let anthropic = key_lower.contains("anthropic")
        || value_lower.contains("anthropic")
        || value_lower.contains("/apps/anthropic");
    if anthropic {
        format!("http://127.0.0.1:{port}")
    } else {
        format!("http://127.0.0.1:{port}/v1")
    }
}

fn patch_json(
    text: &str,
    file: &Path,
    port: u16,
    entries: &mut Vec<HijackEntry>,
) -> String {
    let re = Regex::new(
        r#""(?P<key>ANTHROPIC_BASE_URL|OPENAI_BASE_URL|OPENAI_API_BASE|baseURL|base_url)"\s*:\s*"(?P<val>[^"]*)""#,
    )
    .expect("base url json regex");
    let mut out = String::new();
    let mut last = 0usize;
    for cap in re.captures_iter(text) {
        let Some(full) = cap.get(0) else { continue };
        let Some(key) = cap.name("key") else { continue };
        let Some(value) = cap.name("val") else { continue };
        let original = value.as_str();
        let injected = injected_url(key.as_str(), original, port);
        if original == injected {
            continue;
        }
        entries.push(HijackEntry {
            file: file.to_string_lossy().into_owned(),
            key: key.as_str().to_string(),
            original: original.to_string(),
            injected: injected.clone(),
        });
        out.push_str(&text[last..value.start()]);
        out.push_str(&injected);
        last = value.end();
        let _ = full;
    }
    out.push_str(&text[last..]);
    out
}

fn patch_toml(
    text: &str,
    file: &Path,
    port: u16,
    entries: &mut Vec<HijackEntry>,
) -> String {
    let re = Regex::new(r#"(?m)^(?P<key>\s*(?:base_url|baseURL)\s*=\s*")(?P<val>[^"]*)(")"#)
        .expect("base url toml regex");
    let mut out = String::new();
    let mut last = 0usize;
    for cap in re.captures_iter(text) {
        let Some(key) = cap.name("key") else { continue };
        let Some(value) = cap.name("val") else { continue };
        let original = value.as_str();
        let injected = injected_url("base_url", original, port);
        if original == injected {
            continue;
        }
        entries.push(HijackEntry {
            file: file.to_string_lossy().into_owned(),
            key: key.as_str().trim().to_string(),
            original: original.to_string(),
            injected: injected.clone(),
        });
        out.push_str(&text[last..value.start()]);
        out.push_str(&injected);
        last = value.end();
    }
    out.push_str(&text[last..]);
    out
}

pub fn enable(port: u16) -> Result<HijackStatus, String> {
    let mut state = load_state();
    if state.enabled {
        return Ok(status());
    }
    let mut entries: Vec<HijackEntry> = Vec::new();
    let mut changed: Vec<(PathBuf, String, String)> = Vec::new();
    for file in candidates() {
        let Ok(original_text) = fs::read_to_string(&file) else {
            continue;
        };
        let is_toml = file
            .extension()
            .map(|e| e.eq_ignore_ascii_case("toml"))
            .unwrap_or(false);
        let mut file_entries = Vec::new();
        let next = if is_toml {
            patch_toml(&original_text, &file, port, &mut file_entries)
        } else {
            patch_json(&original_text, &file, port, &mut file_entries)
        };
        if next == original_text || file_entries.is_empty() {
            continue;
        }
        backup(&file)?;
        if let Err(err) = fs::write(&file, &next) {
            // Roll back anything already changed in this pass.
            for (path, before, _) in changed.iter().rev() {
                let _ = fs::write(path, before);
            }
            return Err(format!("写入 {} 失败：{err}", file.display()));
        }
        changed.push((file.clone(), original_text, next));
        entries.extend(file_entries);
    }
    if entries.is_empty() {
        return Err(
            "没有找到可接管的 Base URL 配置。请确认 Claude Code / OpenCode / Codex 已安装并写过配置；WorkBuddy 的模型地址可能保存在加密存储里，暂不支持。".into(),
        );
    }
    state.enabled = true;
    state.entries = entries;
    state.updated_at = paths::now_iso();
    save_state(&state)?;
    Ok(status())
}

pub fn disable() -> Result<HijackStatus, String> {
    let state = load_state();
    if !state.enabled || state.entries.is_empty() {
        return Ok(status());
    }
    let mut by_file: std::collections::HashMap<String, Vec<&HijackEntry>> =
        std::collections::HashMap::new();
    for entry in &state.entries {
        by_file.entry(entry.file.clone()).or_default().push(entry);
    }
    for (file, entries) in by_file {
        let path = PathBuf::from(&file);
        let Ok(mut text) = fs::read_to_string(&path) else {
            continue;
        };
        let mut changed = false;
        for entry in entries {
            if text.contains(&entry.injected) {
                text = text.replace(&entry.injected, &entry.original);
                changed = true;
            }
        }
        if changed {
            backup(&path)?;
            fs::write(&path, text).map_err(|e| format!("恢复 {file} 失败：{e}"))?;
        }
    }
    let next = HijackState {
        enabled: false,
        entries: Vec::new(),
        updated_at: paths::now_iso(),
    };
    save_state(&next)?;
    Ok(status())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn json_patch_only_touches_base_url_values() {
        let text = r#"{"env":{"ANTHROPIC_AUTH_TOKEN":"secret-value","ANTHROPIC_BASE_URL":"https://api.anthropic.com"},"model":"x"}"#;
        let mut entries = Vec::new();
        let next = patch_json(text, Path::new("demo.json"), 8787, &mut entries);
        assert!(next.contains("secret-value"));
        assert!(next.contains("http://127.0.0.1:8787"));
        assert!(!next.contains("https://api.anthropic.com"));
        assert_eq!(entries.len(), 1);
    }

    #[test]
    fn toml_patch_only_touches_base_url_values() {
        let text = "[model_providers.demo]\nbase_url = \"https://api.openai.com/v1\"\nenv_key = \"DEMO_KEY\"\n";
        let mut entries = Vec::new();
        let next = patch_toml(text, Path::new("demo.toml"), 8787, &mut entries);
        assert!(next.contains("http://127.0.0.1:8787/v1"));
        assert!(next.contains("env_key"));
        assert_eq!(entries.len(), 1);
    }
}
