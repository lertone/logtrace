//! 「今天」「用量」两个页面需要的轻量统计：按天的提交/增删行，以及带 Agent 的
//! 会话活跃时段。只读，不改账本；git 统计放在阻塞线程里避免卡住窗口。

use crate::git_guard;
use crate::projects;

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DayCommitStat {
    pub date: String,
    pub commits: i64,
    pub additions: i64,
    pub deletions: i64,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitStats {
    pub days: Vec<DayCommitStat>,
    pub commits: i64,
    pub additions: i64,
    pub deletions: i64,
}

#[tauri::command]
pub async fn project_commit_stats(project_id: String, days: i64) -> Result<CommitStats, String> {
    tauri::async_runtime::spawn_blocking(move || compute_commit_stats(&project_id, days))
        .await
        .map_err(|e| format!("读取提交统计失败：{e}"))?
}

fn compute_commit_stats(project_id: &str, days: i64) -> Result<CommitStats, String> {
    let project = projects::get_project(project_id).ok_or("项目不存在")?;
    let days = days.clamp(1, 120);
    let today = chrono::Local::now().date_naive();
    let mut daily: Vec<DayCommitStat> = (0..days)
        .map(|i| {
            let date = today - chrono::Duration::days(days - 1 - i);
            DayCommitStat {
                date: date.format("%Y-%m-%d").to_string(),
                commits: 0,
                additions: 0,
                deletions: 0,
            }
        })
        .collect();
    if !git_guard::is_git(&project.path) {
        return Ok(CommitStats {
            days: daily,
            commits: 0,
            additions: 0,
            deletions: 0,
        });
    }
    let since = (today - chrono::Duration::days(days - 1))
        .format("%Y-%m-%d")
        .to_string();
    let since_arg = format!("--since={since} 00:00:00");
    let raw = git_guard::git(
        &project.path,
        &[
            "log",
            &since_arg,
            "--date=short",
            "--numstat",
            "--pretty=format:\u{1}%ad\u{2}%h",
        ],
    )
    .unwrap_or_default();
    let mut current_date: Option<String> = None;
    let mut seen_hashes: std::collections::HashSet<String> = std::collections::HashSet::new();
    for line in raw.lines() {
        if let Some(rest) = line.strip_prefix('\u{1}') {
            let mut parts = rest.splitn(2, '\u{2}');
            let date = parts.next().unwrap_or("").trim().to_string();
            let hash = parts.next().unwrap_or("").trim().to_string();
            if seen_hashes.insert(hash) {
                if let Some(day) = daily.iter_mut().find(|d| d.date == date) {
                    day.commits += 1;
                }
            }
            current_date = Some(date);
        } else if line.trim().is_empty() {
            continue;
        } else if let Some(date) = &current_date {
            let mut cols = line.split('\t');
            let add = cols.next().unwrap_or("-");
            let del = cols.next().unwrap_or("-");
            if let Some(day) = daily.iter_mut().find(|d| d.date == *date) {
                day.additions += add.parse::<i64>().unwrap_or(0);
                day.deletions += del.parse::<i64>().unwrap_or(0);
            }
        }
    }
    let commits = daily.iter().map(|d| d.commits).sum();
    let additions = daily.iter().map(|d| d.additions).sum();
    let deletions = daily.iter().map(|d| d.deletions).sum();
    Ok(CommitStats {
        days: daily,
        commits,
        additions,
        deletions,
    })
}

#[tauri::command]
pub async fn agent_work_spans() -> Vec<crate::sessions::AgentSpan> {
    tauri::async_runtime::spawn_blocking(crate::sessions::agent_spans)
        .await
        .unwrap_or_default()
}
