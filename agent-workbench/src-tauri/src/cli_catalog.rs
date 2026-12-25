//! 工作台的 CLI Agent 目录：发现已安装/未安装的 CLI，支持一键安装与登录引导。
//! 安装只跑各官方 npm 包，不碰用户已有配置；状态探测结果短暂缓存。

use serde::{Deserialize, Serialize};
use std::io::Read;
use std::process::{Command, Stdio};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::Emitter;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CliCatalogItem {
    pub id: String,
    pub name: String,
    pub vendor: String,
    pub region: String,
    pub description: String,
    pub chat: bool,
    pub installed: bool,
    pub path: Option<String>,
    pub version: Option<String>,
    pub install_kind: Option<String>,
    pub install_package: Option<String>,
    pub login_hint: String,
    pub login_command: Option<String>,
    /// logged_in / logged_out / unknown
    pub auth_state: String,
    pub auth_detail: String,
    pub docs: Option<String>,
}

struct CatalogDef {
    id: &'static str,
    name: &'static str,
    vendor: &'static str,
    region: &'static str,
    description: &'static str,
    binaries: &'static [&'static str],
    npm: Option<&'static str>,
    npm_scripts: &'static [&'static str],
    login_args: Option<&'static [&'static str]>,
    login_hint: &'static str,
    docs: Option<&'static str>,
}

const CATALOG: &[CatalogDef] = &[
    CatalogDef {
        id: "claude-code", name: "Claude Code", vendor: "Anthropic", region: "global",
        description: "Anthropic 官方终端编程 Agent，支持 hooks 与 skills。",
        binaries: &["claude"], npm: Some("@anthropic-ai/claude-code"), npm_scripts: &[],
        login_args: Some(&["auth", "login"]), login_hint: "点「登录」在终端完成 Anthropic 账号登录，或配置 ANTHROPIC_API_KEY",
        docs: Some("https://docs.anthropic.com/en/docs/claude-code"),
    },
    CatalogDef {
        id: "codex", name: "Codex CLI", vendor: "OpenAI", region: "global",
        description: "OpenAI 终端编程 Agent，读取 AGENTS.md。",
        binaries: &["codex"], npm: Some("@openai/codex"), npm_scripts: &[],
        login_args: Some(&["login"]), login_hint: "点「登录」在终端完成 ChatGPT 账号登录",
        docs: Some("https://github.com/openai/codex"),
    },
    CatalogDef {
        id: "opencode", name: "OpenCode", vendor: "SST", region: "global",
        description: "开源终端 Agent，支持 ACP 与多模型供应商。",
        binaries: &["opencode"], npm: Some("opencode-ai"), npm_scripts: &[],
        login_args: Some(&["auth", "login"]), login_hint: "点「登录」配置模型供应商与 API Key",
        docs: Some("https://opencode.ai/docs"),
    },
    CatalogDef {
        id: "copilot-cli", name: "GitHub Copilot CLI", vendor: "GitHub", region: "global",
        description: "GitHub 官方终端 Agent，支持 ACP。",
        binaries: &["copilot"], npm: Some("@github/copilot"), npm_scripts: &[],
        login_args: Some(&["login"]), login_hint: "点「登录」完成 GitHub Copilot 设备码授权",
        docs: Some("https://docs.github.com/copilot/how-tos/use-copilot-agents/use-copilot-cli"),
    },
    CatalogDef {
        id: "gemini-cli", name: "Gemini CLI", vendor: "Google", region: "global",
        description: "Google 开源终端 Agent，支持 ACP。",
        binaries: &["gemini"], npm: Some("@google/gemini-cli"), npm_scripts: &[],
        login_args: Some(&[]), login_hint: "点「登录」打开终端，按提示选择 Google 账号登录，或配置 GEMINI_API_KEY",
        docs: Some("https://geminicli.com/docs/"),
    },
    CatalogDef {
        id: "qwen-code", name: "Qwen Code", vendor: "阿里巴巴", region: "cn",
        description: "通义千问终端 Agent，支持 ACP 与 OpenAI 兼容模型。",
        binaries: &["qwen"], npm: Some("@qwen-code/qwen-code"), npm_scripts: &[],
        login_args: Some(&[]), login_hint: "点「登录」打开终端，按提示完成通义账号或 API Key 配置",
        docs: Some("https://qwenlm.github.io/qwen-code-docs/"),
    },
    CatalogDef {
        id: "cursor", name: "Cursor CLI", vendor: "Anysphere", region: "global",
        description: "Cursor 命令行 Agent，原生支持 ACP。",
        binaries: &["cursor-agent"], npm: None, npm_scripts: &[],
        login_args: Some(&["login"]), login_hint: "点「登录」完成 Cursor 账号授权",
        docs: Some("https://cursor.com/docs/cli"),
    },
    CatalogDef {
        id: "kimi-cli", name: "Kimi Code CLI", vendor: "月之暗面", region: "cn",
        description: "Kimi 终端编程 Agent，支持 ACP 与 wire 会话。",
        binaries: &["kimi", "kimi-cli"], npm: Some("@moonshot-ai/kimi-code"), npm_scripts: &[],
        login_args: Some(&["login"]), login_hint: "点「登录」通过设备码授权 Kimi 账号",
        docs: Some("https://www.kimi.com/code/docs/"),
    },
    CatalogDef {
        id: "iflow", name: "iFlow CLI", vendor: "心流", region: "cn",
        description: "心流终端 Agent，支持 ACP 与 OpenAI 兼容端点。",
        binaries: &["iflow"], npm: Some("@iflow-ai/iflow-cli"), npm_scripts: &[],
        login_args: Some(&[]), login_hint: "点「登录」打开终端，按提示完成心流账号或 API Key 配置",
        docs: Some("https://platform.iflow.cn/"),
    },
