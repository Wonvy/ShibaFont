use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

const MAX_MEMORY_ENTRIES: usize = 600;
const MAX_LOG_FILE_BYTES: u64 = 2 * 1024 * 1024; // 2 MB rotation threshold

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LogEntry {
    pub id: u64,
    pub timestamp: String,
    pub level: String,
    pub scope: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppLogsResponse {
    pub log_file_path: String,
    pub entries: Vec<LogEntry>,
}

struct LoggerState {
    next_id: u64,
    log_file: Option<PathBuf>,
    entries: VecDeque<LogEntry>,
}

static LOGGER: OnceLock<Mutex<LoggerState>> = OnceLock::new();

fn state() -> &'static Mutex<LoggerState> {
    LOGGER.get_or_init(|| {
        Mutex::new(LoggerState {
            next_id: 1,
            log_file: None,
            entries: VecDeque::with_capacity(MAX_MEMORY_ENTRIES),
        })
    })
}

pub fn init(data_dir: &Path) {
    let logs_dir = data_dir.join("logs");
    let _ = fs::create_dir_all(&logs_dir);
    let log_file = logs_dir.join("shibafont.log");

    // Preload tail lines from existing log file so recent history is visible after restart.
    let mut restored: VecDeque<LogEntry> = VecDeque::new();
    let mut next_id = 1u64;
    if let Ok(content) = fs::read_to_string(&log_file) {
        let lines: Vec<&str> = content.lines().collect();
        let start = lines.len().saturating_sub(MAX_MEMORY_ENTRIES);
        for line in &lines[start..] {
            if let Some(entry) = parse_log_line(next_id, line) {
                restored.push_back(entry);
                next_id += 1;
            }
        }
    }

    if let Ok(mut guard) = state().lock() {
        guard.log_file = Some(log_file);
        if guard.entries.is_empty() {
            guard.entries = restored;
            guard.next_id = next_id;
        }
    }
    info("app", "ShibaFont logger initialized");
}

fn parse_log_line(id: u64, line: &str) -> Option<LogEntry> {
    // Format: [2026-12-06 14:00:00] [INFO] [scanner] message
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some(rest) = trimmed.strip_prefix('[') {
        if let Some((ts, after_ts)) = rest.split_once("] [") {
            if let Some((lvl, after_lvl)) = after_ts.split_once("] [") {
                if let Some((scope, msg)) = after_lvl.split_once("] ") {
                    return Some(LogEntry {
                        id,
                        timestamp: ts.to_string(),
                        level: lvl.to_string(),
                        scope: scope.to_string(),
                        message: msg.to_string(),
                    });
                }
            }
        }
    }
    Some(LogEntry {
        id,
        timestamp: String::new(),
        level: "INFO".to_string(),
        scope: "app".to_string(),
        message: trimmed.to_string(),
    })
}

fn normalize_level(level: &str) -> &'static str {
    match level.trim().to_ascii_uppercase().as_str() {
        "ERROR" | "ERR" => "ERROR",
        "WARN" | "WARNING" => "WARN",
        "DEBUG" => "DEBUG",
        _ => "INFO",
    }
}

pub fn log(level: &str, scope: &str, message: impl AsRef<str>) {
    let lvl = normalize_level(level);
    let clean_scope = scope.trim();
    let scope_str = if clean_scope.is_empty() {
        "app"
    } else {
        clean_scope
    };
    let clean_msg = message
        .as_ref()
        .replace('\r', " ")
        .replace('\n', " | ")
        .trim()
        .to_string();
    if clean_msg.is_empty() {
        return;
    }

    let ts = chrono::Local::now().format("%Y-%m-%d %H:%M:%S").to_string();
    let line = format!("[{}] [{}] [{}] {}\n", ts, lvl, scope_str, clean_msg);

    let file_opt = if let Ok(mut guard) = state().lock() {
        let id = guard.next_id;
        guard.next_id += 1;
        if guard.entries.len() >= MAX_MEMORY_ENTRIES {
            guard.entries.pop_front();
        }
        guard.entries.push_back(LogEntry {
            id,
            timestamp: ts,
            level: lvl.to_string(),
            scope: scope_str.to_string(),
            message: clean_msg,
        });
        guard.log_file.clone()
    } else {
        None
    };

    if let Some(path) = file_opt {
        if let Ok(meta) = fs::metadata(&path) {
            if meta.len() >= MAX_LOG_FILE_BYTES {
                let backup = path.with_extension("log.1");
                let _ = fs::remove_file(&backup);
                let _ = fs::rename(&path, &backup);
            }
        }
        if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(&path) {
            let _ = f.write_all(line.as_bytes());
        }
    }
}

pub fn info(scope: &str, message: impl AsRef<str>) {
    log("INFO", scope, message);
}

pub fn warn(scope: &str, message: impl AsRef<str>) {
    log("WARN", scope, message);
}

pub fn error(scope: &str, message: impl AsRef<str>) {
    log("ERROR", scope, message);
}

pub fn get_logs(limit: Option<usize>, level_filter: Option<&str>) -> AppLogsResponse {
    let max_items = limit.unwrap_or(300).clamp(1, MAX_MEMORY_ENTRIES);
    let wanted_level = level_filter
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("all"))
        .map(normalize_level);

    if let Ok(guard) = state().lock() {
        let log_file_path = guard
            .log_file
            .as_ref()
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_default();
        let filtered: Vec<LogEntry> = guard
            .entries
            .iter()
            .rev()
            .filter(|e| match wanted_level {
                Some(lvl) => e.level == lvl,
                None => true,
            })
            .take(max_items)
            .cloned()
            .collect();
        return AppLogsResponse {
            log_file_path,
            entries: filtered,
        };
    }

    AppLogsResponse {
        log_file_path: String::new(),
        entries: Vec::new(),
    }
}

pub fn clear_logs() -> Result<(), String> {
    let file_opt = if let Ok(mut guard) = state().lock() {
        guard.entries.clear();
        guard.log_file.clone()
    } else {
        None
    };
    if let Some(path) = file_opt {
        if path.exists() {
            fs::write(&path, b"").map_err(|e| format!("清空日志文件失败: {}", e))?;
        }
    }
    info("app", "Logs cleared by user");
    Ok(())
}

pub fn log_file_path() -> Option<PathBuf> {
    state().lock().ok().and_then(|g| g.log_file.clone())
}
