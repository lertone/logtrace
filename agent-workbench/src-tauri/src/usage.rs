//! Per-call token usage store.
//!
//! Every request that passes the local gateway becomes one line in
//! `~/.agent-ledger/llm-calls.jsonl`. Attribution is keyed by project, so a
//! handover between agents never breaks the running total; `agent` is only a
//! dimension used for breakdowns. Calls whose provider response carried no
//! usage are kept with `observed = false` instead of being dropped, so reports
//! can surface "unmetered" instead of silently under-reporting.

use crate::models::{AgentUsage, ProjectUsage};
use crate::paths;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};

pub const SCHEMA_VERSION: u32 = 1;

/// Keep snapshot reads bounded even if the file grows for years.
const TAIL_LIMIT: u64 = 16 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct LlmCall {
    #[serde(default)]
    pub schema_version: u32,
    #[serde(default)]
    pub call_id: String,
    #[serde(default)]
    pub timestamp: String,
    /// Canonical project name (folder name), the attribution key.
    #[serde(default)]
    pub project: String,
    #[serde(default)]
    pub project_id: String,
    #[serde(default)]
    pub run_id: String,
    /// Agent dimension, inferred from user-agent or an explicit header.
    #[serde(default)]
    pub agent: String,
    #[serde(default)]
    pub provider: String,
    #[serde(default)]
    pub model: String,
    #[serde(default)]
    pub stream: bool,
    #[serde(default)]
    pub input_tokens: i64,
    #[serde(default)]
    pub output_tokens: i64,
    #[serde(default)]
    pub total_tokens: i64,
    /// Provider returned a usage object.
    #[serde(default)]
    pub observed: bool,
    /// Recorded without provider usage; kept out of authoritative totals.
    #[serde(default)]
    pub estimated: bool,
    #[serde(default)]
    pub provider_request_id: String,
    #[serde(default)]
    pub status: u16,
    #[serde(default)]
    pub latency_ms: u64,
    #[serde(default)]
    pub todo_id: String,
}

pub fn calls_file() -> PathBuf {
    paths::ledger_home().join("llm-calls.jsonl")
}

fn next_call_id() -> String {
    static SEQ: AtomicU64 = AtomicU64::new(1);
    let seq = SEQ.fetch_add(1, Ordering::Relaxed);
    format!(
        "{}-{:06}",
        chrono::Local::now().format("%Y%m%d%H%M%S%3f"),
        seq
    )
}

pub fn new_call() -> LlmCall {
    LlmCall {
        schema_version: SCHEMA_VERSION,
        call_id: next_call_id(),
        timestamp: paths::now_iso(),
        ..Default::default()
    }
}

pub fn append(call: &LlmCall) {
    let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(calls_file())
    else {
        return;
    };
    if let Ok(line) = serde_json::to_string(call) {
        let _ = writeln!(file, "{line}");
    }
}

/// Read the tail of the store. A partially cut first line fails to parse and
/// is skipped by `load_calls`, which is acceptable for an append-only log.
fn read_tail() -> String {
    let Ok(mut file) = File::open(calls_file()) else {
        return String::new();
    };
    let len = file.metadata().map(|m| m.len()).unwrap_or(0);
    if len > TAIL_LIMIT {
        let _ = file.seek(SeekFrom::Start(len - TAIL_LIMIT));
    }
    let mut text = String::new();
    let _ = file.read_to_string(&mut text);
    text
}

pub fn load_calls() -> Vec<LlmCall> {
    read_tail()
        .lines()
        .filter_map(|line| serde_json::from_str::<LlmCall>(line).ok())
        .collect()
}
