// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.len() >= 3 && args[1] == "--push-project" {
        match agent_workbench_lib::push_project_cli(&args[2]) {
            Ok(message) => {
                let _ = std::fs::write(
                    std::env::temp_dir().join("logtrace-push-result.txt"),
                    message,
                );
            }
            Err(err) => {
                let _ = std::fs::write(
                    std::env::temp_dir().join("logtrace-push-result.txt"),
                    format!("ERROR: {err}"),
                );
                std::process::exit(1);
            }
        }
        return;
    }
    agent_workbench_lib::run()
}
