//! Reversible redirect of local Agent configs to the Log Trace gateway.
//!
//! Only base-URL string values are rewritten; tokens, models and all other
//! keys stay untouched. Every file is backed up before a change and the exact
//! original value is stored in `gateway-hijack.json`, so disabling restores
//! only values that still equal what Log Trace injected.
//!
//! Injected URLs keep the original path and carry an opaque route id:
//! `http://127.0.0.1:<port>/u/<slug><original-path>`. The gateway uses the
//! slug to find the original upstream, so providers with different hosts or
//! prefixes (DashScope, OpenRouter, OpenCode Zen, ...) no longer collapse into
//! one fixed upstream.

use crate::paths;
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct HijackEntry {
    pub file: String,
    pub key: String,
    pub original: String,
    pub injected: String,
    /// Route id used by the gateway; empty for entries written by old versions.
    #[serde(default)]
    pub slug: String,
    /// "rewrite" for an existing value, "added" for a provider override that
    /// Log Trace inserted and must remove again when disabling.
    #[serde(default)]
    pub mode: String,
}

impl HijackEntry {
    fn is_added(&self) -> bool {
        self.mode == "added"
    }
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

/// Slug -> upstream origin. The gateway forwards the remaining path unchanged.
pub fn routes() -> HashMap<String, String> {
    let mut out = HashMap::new();
    for entry in load_state().entries {
        if entry.slug.is_empty() {
            continue;
        }
        if let Some((origin, _)) = split_url(&entry.original) {
            out.insert(entry.slug, origin);
        }
    }
    out
}

/// Old versions injected a bare gateway URL and lost the provider path. Rewrite
/// those entries once so every provider keeps its own upstream.
pub fn migrate(port: u16) -> Result<(), String> {
    let state = load_state();
    if state.enabled && state.entries.iter().any(|entry| entry.slug.is_empty()) {
        disable()?;
        enable(port)?;
    }
    Ok(())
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

/// Split a base URL into its origin and path. Query strings and fragments are
/// dropped because a base URL must not carry them.
fn split_url(url: &str) -> Option<(String, String)> {
    let url = url.trim();
    let (scheme, rest) = url.split_once("://")?;
    if scheme.is_empty() || rest.is_empty() {
        return None;
    }
    let rest = rest.split(['?', '#']).next().unwrap_or(rest);
    let (host, path) = match rest.find('/') {
        Some(index) => (&rest[..index], &rest[index..]),
        None => (rest, ""),
    };
    if host.is_empty() {
        return None;
    }
    Some((
        format!("{scheme}://{host}"),
        path.trim_end_matches('/').to_string(),
    ))
}

fn route_slug(original: &str) -> String {
    let (origin, path) =
        split_url(original).unwrap_or_else(|| (original.to_string(), String::new()));
    let mut base = String::new();
    for c in format!("{origin}{path}").chars() {
        if c.is_ascii_alphanumeric() {
            base.push(c.to_ascii_lowercase());
        } else if !base.ends_with('-') {
            base.push('-');
        }
    }
    let base: String = base
        .trim_matches('-')
        .chars()
        .take(28)
        .collect::<String>()
        .trim_end_matches('-')
        .to_string();
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in original.as_bytes() {
        hash ^= *byte as u64;
        hash = hash.wrapping_mul(0x100_0000_01b3);
    }
    let base = if base.is_empty() { "upstream" } else { base.as_str() };
    format!("{base}-{:06x}", hash & 0x00ff_ffff)
}

fn injected_url(original: &str, port: u16) -> (String, String) {
    let slug = route_slug(original);
    let (_, path) = split_url(original).unwrap_or_default();
    (
        format!("http://127.0.0.1:{port}/u/{slug}{path}"),
        slug,
    )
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
        let (injected, slug) = injected_url(original, port);
        if original == injected {
            continue;
        }
        entries.push(HijackEntry {
            file: file.to_string_lossy().into_owned(),
            key: key.as_str().to_string(),
            original: original.to_string(),
            injected: injected.clone(),
            slug,
            mode: "rewrite".into(),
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
        let (injected, slug) = injected_url(original, port);
        if original == injected {
            continue;
        }
        entries.push(HijackEntry {
            file: file.to_string_lossy().into_owned(),
            key: key.as_str().trim().to_string(),
            original: original.to_string(),
            injected: injected.clone(),
            slug,
            mode: "rewrite".into(),
        });
        out.push_str(&text[last..value.start()]);
        out.push_str(&injected);
        last = value.end();
    }
    out.push_str(&text[last..]);
    out
}

/// OpenCode's built-in `opencode` provider has no Base URL entry in
/// `opencode.json`, so the generic rewrite never sees it. The client does honour
/// `provider.<id>.options.baseURL`, which lets the gateway meter `opencode/*`
/// models without touching auth or model definitions.
const OPENCODE_BUILTIN_UPSTREAM: &str = "https://opencode.ai/inference/openai/v1";

fn add_opencode_builtin(text: &str, file: &Path, port: u16) -> Option<(String, HijackEntry)> {
    let mut value: serde_json::Value = serde_json::from_str(text).ok()?;
    if value
        .pointer("/provider/opencode/options/baseURL")
        .is_some()
        || value
            .pointer("/provider/opencode/options/base_url")
            .is_some()
    {
        return None;
    }
    let (injected, slug) = injected_url(OPENCODE_BUILTIN_UPSTREAM, port);
    let root = value.as_object_mut()?;
    let provider = root
        .entry("provider")
        .or_insert_with(|| serde_json::json!({}))
        .as_object_mut()?;
    let opencode = provider
        .entry("opencode")
        .or_insert_with(|| serde_json::json!({}))
        .as_object_mut()?;
    let options = opencode
        .entry("options")
        .or_insert_with(|| serde_json::json!({}))
        .as_object_mut()?;
    options.insert(
        "baseURL".into(),
        serde_json::Value::String(injected.clone()),
    );
    let text = serde_json::to_string_pretty(&value).ok()?;
    Some((
        text,
        HijackEntry {
            file: file.to_string_lossy().into_owned(),
            key: "baseURL".into(),
            original: OPENCODE_BUILTIN_UPSTREAM.into(),
            injected,
            slug,
            mode: "added".into(),
        },
    ))
}

/// Restore rewritten values one occurrence at a time. Two providers can share
/// the same injected string (old scheme); a global replace would restore both
/// with the first provider's original URL.
fn restore_text(mut text: String, entries: &[HijackEntry]) -> (String, bool) {
    let mut changed = false;
    for entry in entries.iter().filter(|entry| !entry.is_added()) {
        if text.contains(&entry.injected) {
            text = text.replacen(&entry.injected, &entry.original, 1);
            changed = true;
        }
    }
    (text, changed)
}

fn remove_added_json(text: &str, injected: &str) -> Option<String> {
    let mut value: serde_json::Value = serde_json::from_str(text).ok()?;
    let mut removed = false;
    let mut drop_provider = false;
    if let Some(provider) = value.get_mut("provider").and_then(|v| v.as_object_mut()) {
        if let Some(opencode) = provider
            .get_mut("opencode")
            .and_then(|v| v.as_object_mut())
        {
            if let Some(options) = opencode
                .get_mut("options")
                .and_then(|v| v.as_object_mut())
            {
                if options.get("baseURL").and_then(|v| v.as_str()) == Some(injected) {
                    options.remove("baseURL");
                    removed = true;
                }
                if options.is_empty() {
                    opencode.remove("options");
                }
            }
            if opencode.is_empty() {
                provider.remove("opencode");
            }
        }
        drop_provider = provider.is_empty();
    }
    if drop_provider {
        if let Some(root) = value.as_object_mut() {
            root.remove("provider");
        }
    }
    if !removed {
        return None;
    }
    serde_json::to_string_pretty(&value).ok()
}

pub fn enable(port: u16) -> Result<HijackStatus, String> {
    let mut state = load_state();
    if state.enabled {
        if state.entries.iter().all(|entry| !entry.slug.is_empty()) {
            return Ok(status());
        }
        // Old scheme: restore first, then re-apply with route ids below.
        disable()?;
        state = load_state();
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
        let mut next = if is_toml {
            patch_toml(&original_text, &file, port, &mut file_entries)
        } else {
            patch_json(&original_text, &file, port, &mut file_entries)
        };
        if !is_toml
            && file
                .file_name()
                .map(|name| name == "opencode.json")
                .unwrap_or(false)
        {
            if let Some((updated, entry)) = add_opencode_builtin(&next, &file, port) {
                next = updated;
                file_entries.push(entry);
            }
        }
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
    let mut by_file: HashMap<String, Vec<HijackEntry>> = HashMap::new();
    for entry in &state.entries {
        by_file
            .entry(entry.file.clone())
            .or_default()
            .push(entry.clone());
    }
    for (file, entries) in by_file {
        let path = PathBuf::from(&file);
        let Ok(mut text) = fs::read_to_string(&path) else {
            continue;
        };
        let mut changed = false;
        for entry in entries.iter().filter(|entry| entry.is_added()) {
            if let Some(next) = remove_added_json(&text, &entry.injected) {
                text = next;
                changed = true;
            }
        }
        let (restored, rewrites) = restore_text(text, &entries);
        text = restored;
        changed |= rewrites;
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
    fn json_patch_preserves_original_path() {
        let text = r#"{"env":{"ANTHROPIC_AUTH_TOKEN":"secret-value","ANTHROPIC_BASE_URL":"https://dashscope.aliyuncs.com/apps/anthropic"},"model":"x"}"#;
        let mut entries = Vec::new();
        let next = patch_json(text, Path::new("demo.json"), 8787, &mut entries);
        assert!(next.contains("secret-value"));
        assert!(next.contains("http://127.0.0.1:8787/u/"));
        assert!(next.contains("/apps/anthropic"));
        assert!(!next.contains("https://dashscope.aliyuncs.com"));
        assert_eq!(entries.len(), 1);
        assert!(!entries[0].slug.is_empty());
    }

    #[test]
    fn toml_patch_preserves_original_path() {
        let text = "[model_providers.demo]\nbase_url = \"https://api.lwxiaoye.top/v1\"\nenv_key = \"DEMO_KEY\"\n";
        let mut entries = Vec::new();
        let next = patch_toml(text, Path::new("demo.toml"), 8787, &mut entries);
        assert!(next.contains("http://127.0.0.1:8787/u/"));
        assert!(next.contains("/v1"));
        assert!(next.contains("env_key"));
        assert_eq!(entries.len(), 1);
    }

    #[test]
    fn opencode_builtin_provider_is_added_and_removed() {
        let text = r#"{"$schema":"https://opencode.ai/config.json","provider":{"open":{"options":{"apiKey":"k"}}}}"#;
        let file = Path::new("opencode.json");
        let (next, entry) = add_opencode_builtin(text, file, 8787).expect("builtin entry");
        assert_eq!(entry.mode, "added");
        assert!(next.contains("/u/"));
        assert!(next.contains("/inference/openai/v1"));
        let restored = remove_added_json(&next, &entry.injected).expect("removed");
        assert!(!restored.contains("/u/"));
        assert!(restored.contains("apiKey"));
        assert!(!restored.contains("opencode\":{\"options\""));
    }

    #[test]
    fn existing_opencode_base_url_is_not_overwritten() {
        let text = r#"{"provider":{"opencode":{"options":{"baseURL":"https://example.com/v1"}}}}"#;
        assert!(add_opencode_builtin(text, Path::new("opencode.json"), 8787).is_none());
    }

    #[test]
    fn restore_replaces_one_occurrence_per_entry() {
        let text = r#"{"a":"http://127.0.0.1:8787/v1","b":"http://127.0.0.1:8787/v1"}"#.to_string();
        let entries = vec![
            HijackEntry {
                injected: "http://127.0.0.1:8787/v1".into(),
                original: "https://a.example/v1".into(),
                ..Default::default()
            },
            HijackEntry {
                injected: "http://127.0.0.1:8787/v1".into(),
                original: "https://b.example".into(),
                ..Default::default()
            },
        ];
        let (restored, changed) = restore_text(text, &entries);
        assert!(changed);
        assert!(restored.contains("https://a.example/v1"));
        assert!(restored.contains("https://b.example"));
    }

    #[test]
    fn route_slug_is_stable_and_unique_per_upstream() {
        let a = route_slug("https://openrouter.ai/api/v1");
        let b = route_slug("https://openrouter.ai/api/v1");
        let c = route_slug("https://api.lwxiaoye.top");
        assert_eq!(a, b);
        assert_ne!(a, c);
        assert!(a.starts_with("https-openrouter-ai-api-v1-"));
    }
}
