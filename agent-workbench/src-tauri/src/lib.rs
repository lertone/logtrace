mod agent_profiles;
mod acp_sessions;
mod assistant;
mod attachments;
mod chat_search;
mod cli_catalog;
mod commands;
mod companion;
mod detection;
mod discovery;
mod gateway;
mod gateway_hijack;
mod git_guard;
mod github;
mod history;
mod ide_dispatch;
mod injector;
mod ledger;
mod models;
mod official_relay;
mod ops;
mod paths;
mod permissions;
mod personas;
mod platform;
mod projects;
mod relay;
mod relay_remote;
mod security;
mod sessions;
mod skills;
mod task_personas;
mod todos;
mod usage;
mod watcher;
mod workspace_watcher;
mod notifications;

use tauri::menu::{MenuBuilder, MenuItemBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Emitter, Manager};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

/// 公共中继地址在构建时注入（`LOGTRACE_RELAY_BASE=https://xxx.workers.dev`）。
/// 地址不是密钥，写进二进制没有隐私问题；房间口令才是每台机器单独生成的。
pub(crate) const DEFAULT_RELAY_BASE: &str = match option_env!("LOGTRACE_RELAY_BASE") {
    Some(value) => value,
    None => "https://logtrace-relay.logtrace-app.workers.dev",
};

pub use commands::push_project_cli;

/// 用户请求退出时如果还有 Agent 会话在跑：先隐藏窗口与托盘，让进程留在后台
/// 等这些 CLI 自己跑完，再自动退出，避免中断正在执行的任务。
static QUIT_WHEN_IDLE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

pub(crate) fn request_quit(app: &tauri::AppHandle) {
    if commands::running_chats().is_empty() {
        app.exit(0);
        return;
    }
    for label in ["main", "widget"] {
        if let Some(window) = app.get_webview_window(label) {
            let _ = window.hide();
        }
    }
    let _ = app.remove_tray_by_id("logtrace-tray");
    // 已经决定退出：先停掉手机伴侣与中继，避免「退出后手机还能连上电脑」。
    stop_background_services();
    if QUIT_WHEN_IDLE.swap(true, std::sync::atomic::Ordering::SeqCst) {
        return;
    }
    let handle = app.clone();
    std::thread::spawn(move || {
        // 最多在后台守候 30 分钟，避免某个卡在授权确认的会话让进程永远不退出。
        for _ in 0..(30 * 60) {
            std::thread::sleep(std::time::Duration::from_secs(1));
            if !QUIT_WHEN_IDLE.load(std::sync::atomic::Ordering::SeqCst) {
                return;
            }
            if commands::running_chats().is_empty() {
                QUIT_WHEN_IDLE.store(false, std::sync::atomic::Ordering::SeqCst);
                handle.exit(0);
                return;
            }
        }
        QUIT_WHEN_IDLE.store(false, std::sync::atomic::Ordering::SeqCst);
        handle.exit(0);
    });
}

/// 启动本机后台服务：网关、手机伴侣、中继连接。退出守候期间会被停掉，
/// 用户重新打开窗口时再恢复。
fn start_background_services(app: &tauri::AppHandle) {
    let config = ledger::load_config();
    if config.gateway_enabled {
        let _ = gateway::start(config.gateway_port);
    }
    // Older builds injected a bare gateway URL and lost each provider's
    // path. Re-apply once with route ids so multi-provider setups keep
    // their own upstreams.
    let _ = gateway_hijack::migrate(config.gateway_port);
    if config.companion_enabled {
        let _ = companion::start(
            app.clone(),
            config.companion_port,
            config.companion_lan,
        );
    }
    if config.relay_enabled {
        let _ = relay::start(&config);
    }
    // 公共中继：地址可以在设置里换成自定义域名（workers.dev 在部分地区被
    // DNS 污染，手机端解析不到）；没填就用构建时注入的官方地址。
    let relay_base = {
        let custom = config.relay_remote_base.trim();
        if custom.is_empty() {
            DEFAULT_RELAY_BASE.to_string()
        } else {
            custom.trim_end_matches('/').to_string()
        }
    };
    if config.companion_enabled && !relay_base.is_empty() {
        if let Ok(url) = relay_remote::ensure_room(&relay_base) {
            let _ = relay_remote::start(&url);
        }
    }
}

fn stop_background_services() {
    companion::stop();
    relay_remote::stop();
    relay::stop();
    gateway::stop();
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // 同一 AppID 只允许一个实例，跨版本生效：0.11.0 运行时再启动 0.11.1
        // 也只会聚焦已有窗口，不会出现两个账本同时写盘。放在最前面，
        // 确保后续插件初始化前就完成实例检查。
        .plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            // 组件独立模式下托盘已隐藏：再次启动时恢复主窗口与托盘。
            show_main_window(app);
            let _ = app.emit("second-instance", (argv, cwd));
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            ops::install_panic_hook();
            paths::ensure_dirs()?;
            setup_tray(app.handle())?;
            prune_old_scripts();
            // Ctrl+Alt+L releases the widget from click-through mode.
            let pin_shortcut = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::KeyL);
            let handle = app.handle().clone();
            app.handle().plugin(
                tauri_plugin_global_shortcut::Builder::new()
                    .with_handler(move |_app, shortcut, event| {
                        if shortcut == &pin_shortcut
                            && event.state() == ShortcutState::Pressed
                        {
                            commands::toggle_widget_pin(&handle);
                        }
                    })
                    .build(),
            )?;
            let _ = app.global_shortcut().register(pin_shortcut);
            let watch = watcher::start(app.handle().clone()).map_err(std::io::Error::other)?;
            app.manage(watch);
            if ledger::load_config().watch_workspace {
                workspace_watcher::start();
            }
            let config = ledger::load_config();
            if config.gateway_enabled {
                let _ = gateway::start(config.gateway_port);
            }
            // Older builds injected a bare gateway URL and lost each provider's
            // path. Re-apply once with route ids so multi-provider setups keep
            // their own upstreams.
            let _ = gateway_hijack::migrate(config.gateway_port);
            if config.companion_enabled {
                let _ = companion::start(
                    app.handle().clone(),
                    config.companion_port,
                    config.companion_lan,
                );
            }
            if config.relay_enabled {
                let _ = relay::start(&config);
            }
            // 公共中继：地址可以在设置里换成自定义域名（workers.dev 在部分地区被
            // DNS 污染，手机端解析不到）；没填就用构建时注入的官方地址。
            let relay_base = {
                let custom = config.relay_remote_base.trim();
                if custom.is_empty() {
                    DEFAULT_RELAY_BASE.to_string()
                } else {
                    custom.trim_end_matches('/').to_string()
                }
            };
            if config.companion_enabled && !relay_base.is_empty() {
                if let Ok(url) = relay_remote::ensure_room(&relay_base) {
                    let _ = relay_remote::start(&url);
                }
            }
            // Some Windows setups report a larger logical monitor than the
            // physical work area (150% scaling), which pushes the bottom of
            // the sidebar off-screen. Fit the main window to 90% of the work
            // area on startup instead of trusting the config size blindly.
            if let Some(main) = app.get_webview_window("main") {
                if let Ok(Some(monitor)) = main.current_monitor() {
                    let area = monitor.work_area();
                    let scale = monitor.scale_factor().max(1.0);
                    let avail_w = area.size.width as f64 / scale;
                    let avail_h = area.size.height as f64 / scale;
                    let width = (avail_w * 0.92).clamp(980.0, 1500.0);
                    // Leave ~18% of the work area free so the fixed sidebar
                    // dock never lands under the taskbar.
                    let height = (avail_h * 0.82).clamp(520.0, 920.0);
                    let _ = main.set_size(tauri::LogicalSize::new(width, height));
                    let _ = main.set_position(tauri::LogicalPosition::new(0.0, 0.0));
                }
            }
            if let Some(widget) = app.get_webview_window("widget") {
                commands::place_widget_top_right(&widget);
                let _ = widget.set_always_on_top(true);
                // 桌面组件是独立于任务栏的贴边窗口；显式再设一次，避免部分
                // Windows 主题把它当成普通窗口出现在任务切换器里。
                let _ = widget.set_skip_taskbar(true);
                let _ = widget.show();
            }
            let startup_handle = app.handle().clone();
            std::thread::spawn(move || {
                // Warm the two slow caches before the first snapshot request:
                // Agent detection walks shortcuts/registry and session scanning
                // walks local transcripts. Both are cached afterwards.
                let _ = detection::detect_all_cached();
                let _ = sessions::scan_fast();
                injector::refresh_all_global_personas();
                // Existing Git projects: make sure the two deterministic checks
                // are installed before any Agent commits. Hooks back up and
                // chain existing hooks, so this is non-destructive.
                for project in projects::load_projects() {
                    // 用户手动卸载过守卫的项目不再自动重装，否则「关闭」在
                    // 重启后会被悄悄推翻。
                    if git_guard::is_git(&project.path)
                        && !project.guard_disabled
                        && !projects::is_container_blocked(&project)
                    {
                        let _ = security::install_precommit_hook(&project);
                    }
                    if !projects::is_container_blocked(&project) {
                        // 启动时只更新项目契约块；全局上下文与技能由下面的
                        // background_sync 统一刷新一次，避免逐项目重复生成。
                        injector::refresh_existing_contracts(&project);
                    }
                }
                // Persona assignment only touches global surfaces and projects
                // that already carry a contract. Never scan Agent sessions or
                // register new projects automatically.
                // Rewrite generated Agent contexts/native skills at startup so
                // persona and skill fixes take effect without waiting for the
                // one-minute background tick.
                commands::background_sync();
                let _ = startup_handle.emit("ledger-changed", ());
            });
            std::thread::spawn(|| loop {
                std::thread::sleep(std::time::Duration::from_secs(30));
                commands::auto_commit_tick();
            });
            // Agent context refresh and todo inbox sync used to run inside
            // every snapshot read (the phone polls every few seconds). Keep
            // snapshots read-only and do the writes on a slow tick.
            std::thread::spawn(|| loop {
                std::thread::sleep(std::time::Duration::from_secs(60));
                commands::background_sync();
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            ops::log_frontend_error,
            ops::export_diagnostics,
            ops::check_app_update,
            ops::install_app_update,
            ops::quit_app,
            official_relay::official_relay_available,
            official_relay::official_relay_enable,
            official_relay::official_relay_disable,
            ops::logs_dir_path,
            commands::get_snapshot,
            commands::add_project,
            commands::remove_project,
            commands::trash_project,
            commands::export_project_conversations,
            commands::set_container_policy,
            commands::rescan_agents,
            cli_catalog::cli_catalog,
            cli_catalog::install_cli_agent,
            cli_catalog::login_cli_agent,
            chat_search::search_chat_text,
            commands::discover_projects,
            commands::search_project_files,
            commands::remove_contract,
            commands::remove_all_contracts,
            commands::get_contract_template,
            commands::get_project_brief,
            commands::save_project_brief,
            commands::append_project_brief,
            commands::inject_contract,
            commands::append_note,
            commands::set_note_status,
            commands::import_attachments,
            commands::import_attachment_data,
            commands::drop_paths,
            commands::update_todo,
            commands::set_project_executor,
            commands::update_project_label,
            commands::delete_entry,
            commands::restore_entry,
            commands::update_note,
            commands::edit_todo_content,
            commands::add_entry_attachments,
            commands::update_entry_attachments,
            commands::entry_attachments,
            commands::delete_todo,
            commands::cleanup_todos,
            commands::scan_agent_sessions,
            commands::refresh_acp_sessions,
            commands::global_search,
            commands::get_session_messages,
            commands::send_session_message,
            commands::poll_session_chat,
            commands::stop_session_chat,
            commands::get_session_models,
            commands::set_session_model,
            commands::set_session_option,
            commands::set_chat_session_meta,
            commands::resolve_chat_permission,
            commands::list_chat_permissions,
            commands::preview_todo_agent,
            commands::run_todo,
            commands::stop_todo,
            commands::set_todo_dependencies,
            commands::retry_todo,
            commands::retry_failed_todos,
            permissions::get_permissions,
            permissions::set_permission,
            history::list_history,
            history::restore_history,
            commands::gateway_status,
            commands::gateway_restart,
            commands::gateway_hijack_status,
            commands::gateway_hijack_enable,
            commands::gateway_hijack_disable,
            commands::open_companion_firewall,
            commands::companion_status,
            commands::companion_restart,
            commands::companion_devices,
            commands::companion_pair_device,
            commands::companion_revoke_device,
            commands::companion_rotate_device,
            commands::relay_status,
            commands::remote_relay_status,
            commands::remote_relay_restart,
            commands::relay_restart,
            commands::autostart_status,
            commands::autostart_set,
            commands::assistant_dispatch_todo,
            commands::cleanup_dev_artifacts,
            commands::decide_proposal,
            commands::send_proposal_to_agent,
            commands::reject_superseded_proposals,
            commands::run_secret_scan,
            commands::install_guard,
            commands::uninstall_guard,
            commands::acl_status,
            commands::harden_data_acl,
            commands::relax_data_acl,
            commands::usage_report,
            commands::assistant_status,
            commands::assistant_set_key,
            commands::assistant_chat,
            commands::assistant_manage,
            commands::list_assistant_tasks,
            commands::suggest_commit_message,
            commands::import_git_history,
            commands::cleanup_backups,
            commands::update_config,
            commands::get_app_info,
            commands::set_window_theme,
            commands::list_personas,
            commands::read_persona,
            commands::save_persona,
            commands::delete_persona,
            commands::attach_persona,
            commands::list_persona_pools,
            commands::create_persona_pool,
            commands::rename_persona_pool,
            commands::delete_persona_pool,
            commands::assign_persona_pool,
            commands::sync_persona_projects,
            commands::list_skills,
            commands::read_skill,
            commands::save_skill,
            commands::delete_skill,
            commands::assign_skill_agent,
            commands::attach_skill_file,
            commands::remove_skill_file,
            commands::get_task_persona,
            commands::save_task_persona,
            commands::read_pool_persona,
            commands::save_pool_persona,
            commands::delete_pool_persona,
            commands::attach_pool_persona,
            commands::github_config,
            commands::github_save,
            commands::github_use_gh,
            commands::github_test,
            commands::github_inspect_sync_repo,
            commands::github_repo,
            commands::github_sync,
            commands::github_pull,
            commands::github_check_update,
            commands::push_project,
            commands::set_widget_visible,
            commands::set_widget_pinned,
            commands::set_widget_mini,
            commands::set_widget_click_through,
            commands::set_widget_expanded,
            commands::set_widget_height,
            commands::show_main,
            commands::install_claude_guard,
            commands::get_commits,
            commands::project_commit_stats,
            commands::agent_work_spans,
            commands::open_path,
            commands::open_file,
            commands::home_dir,
            commands::get_config,
            commands::get_guard_state,
        ])
        .on_window_event(|window, event| {
            // Closing the main window keeps Log Trace alive in the tray so
            // background todos can still finish and notify.
            if window.label() == "main" {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

/// Old `~/.agent-ledger/scripts/todo-*` files are one-off launcher artifacts,
/// not pending todos. Prune them after two weeks so the folder stays small.
fn prune_old_scripts() {
    let dir = paths::ledger_home().join("scripts");
    let Ok(entries) = std::fs::read_dir(&dir) else {
        return;
    };
    let cutoff = std::time::SystemTime::now() - std::time::Duration::from_secs(14 * 24 * 3600);
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if !name.starts_with("todo-") {
            continue;
        }
        let path = entry.path();
        let is_old = entry
            .metadata()
            .and_then(|meta| meta.modified())
            .map(|modified| modified < cutoff)
            .unwrap_or(false);
        if is_old {
            let _ = std::fs::remove_file(&path);
        }
    }
}

fn setup_tray(app: &tauri::AppHandle) -> tauri::Result<()> {
    if app.tray_by_id("logtrace-tray").is_some() {
        return Ok(());
    }
    let show_item = MenuItemBuilder::with_id("show", "打开工作台").build(app)?;
    let quit_item = MenuItemBuilder::with_id("quit", "退出 Log Trace").build(app)?;
    let menu = MenuBuilder::new(app).items(&[&show_item, &quit_item]).build()?;
    let mut tray = TrayIconBuilder::with_id("logtrace-tray")
        .tooltip("Log Trace")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show" => show_main_window(app),
            "quit" => quit_from_tray(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon().cloned() {
        tray = tray.icon(icon);
    }
    tray.build(app)?;
    Ok(())
}

/// 托盘「退出 Log Trace」：桌面组件可见时只关闭工作台与托盘，让组件继续
/// 贴边待命（进程保留，快照/速记后端继续可用）；组件隐藏时才真正退出。
fn quit_from_tray(app: &tauri::AppHandle) {
    let widget_visible = app
        .get_webview_window("widget")
        .map(|win| win.is_visible().unwrap_or(false))
        .unwrap_or(false);
    if widget_visible {
        if let Some(main) = app.get_webview_window("main") {
            let _ = main.hide();
        }
        let _ = app.remove_tray_by_id("logtrace-tray");
    } else {
        app.exit(0);
    }
}

pub(crate) fn show_main_window(app: &tauri::AppHandle) {
    // 之前从托盘退出后只保留了桌面组件：再次打开工作台时把托盘一起恢复。
    let _ = setup_tray(app);
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}
