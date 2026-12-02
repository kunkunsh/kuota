use std::path::PathBuf;
use std::process::Command;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use serde_json::Value;
use tauri::{Manager, State};

pub struct AppState {
    pub cached_status: Mutex<Option<(Instant, Value)>>,
}

impl AppState {
    pub fn new() -> Self {
        Self {
            cached_status: Mutex::new(None),
        }
    }
}

const CACHE_TTL: Duration = Duration::from_secs(15);

fn get_augmented_path() -> String {
    let home = std::env::var("HOME").unwrap_or_default();
    let current_path = std::env::var("PATH").unwrap_or_default();
    format!("{}/.bun/bin:/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:{}/.cargo/bin:{}/.local/bin:{}", home, home, home, current_path)
}

fn find_repo_root() -> Option<PathBuf> {
    // 1. Try current working directory
    if let Ok(current) = std::env::current_dir() {
        let mut cur = current;
        for _ in 0..6 {
            if cur.join("packages").join("cli").exists() {
                return Some(cur);
            }
            if let Some(parent) = cur.parent() {
                cur = parent.to_path_buf();
            } else {
                break;
            }
        }
    }

    // 2. Try current executable parent tree (e.g. apps/desktop/src-tauri/target/release/...)
    if let Ok(exe_path) = std::env::current_exe() {
        let mut cur = exe_path;
        for _ in 0..10 {
            if cur.join("packages").join("cli").exists() {
                return Some(cur);
            }
            if let Some(parent) = cur.parent() {
                cur = parent.to_path_buf();
            } else {
                break;
            }
        }
    }

    // 3. Try compile-time manifest parent tree (apps/desktop/src-tauri -> repo root)
    if let Some(manifest_dir) = option_env!("CARGO_MANIFEST_DIR") {
        let mut cur = PathBuf::from(manifest_dir);
        for _ in 0..4 {
            if cur.join("packages").join("cli").exists() {
                return Some(cur);
            }
            if let Some(parent) = cur.parent() {
                cur = parent.to_path_buf();
            } else {
                break;
            }
        }
    }

    // 4. Try standard developer repository path
    if let Ok(home) = std::env::var("HOME") {
        let dev_path = PathBuf::from(&home).join("Dev").join("kuota");
        if dev_path.join("packages").join("cli").exists() {
            return Some(dev_path);
        }
    }

    None
}

fn find_binary(name: &str) -> Option<PathBuf> {
    let augmented = get_augmented_path();
    for path in std::env::split_paths(&augmented) {
        let candidate = path.join(name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

fn inject_keyring_env(cmd: &mut Command) {
    const PROVIDERS: &[(&str, &str)] = &[
        ("moonshot", "MOONSHOT_API_KEY"),
        ("deepseek", "DEEPSEEK_API_KEY"),
        ("openrouter", "OPENROUTER_API_KEY"),
        ("glm", "ZHIPU_API_KEY"),
        ("mimo", "MIMO_API_KEY"),
        ("opencodego", "OPENCODE_API_KEY"),
        ("opencodego", "OPENCODE_ZEN_API_KEY"),
        ("claude", "ANTHROPIC_API_KEY"),
        ("codex", "OPENAI_API_KEY"),
        ("gemini", "GEMINI_API_KEY"),
        ("minimax", "MINIMAX_API_KEY"),
        ("grok", "GROK_API_KEY"),
        ("openai", "OPENAI_API_KEY"),
    ];

    for (prov, env_var) in PROVIDERS {
        if let Ok(entry) = keyring::Entry::new("dev.huakun.kuota", &format!("api_key:{}", prov)) {
            if let Ok(sec) = entry.get_password() {
                if !sec.is_empty() {
                    cmd.env(env_var, sec);
                }
            }
        }
    }
}

fn inject_cli_credentials(subcmd: &str, cmd: &mut Command) {
    if subcmd != "agents" {
        inject_keyring_env(cmd);
    }
}

enum CliCandidateOutcome {
    Success(Value),
    CliError(String),
    Unavailable(String),
}

fn run_cli_candidate(cmd: &mut Command, label: &str, subcmd: &str) -> CliCandidateOutcome {
    let output = match cmd.output() {
        Ok(out) => out,
        Err(err) => return CliCandidateOutcome::Unavailable(format!("{}: {}", label, err)),
    };

    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();

    if output.status.success() {
        return match serde_json::from_str::<Value>(&stdout) {
            Ok(v) => CliCandidateOutcome::Success(v),
            Err(err) => CliCandidateOutcome::CliError(format!(
                "{} (`{}`) returned invalid JSON: {}{}",
                label,
                subcmd,
                err,
                if stderr.is_empty() {
                    String::new()
                } else {
                    format!(" (stderr: {})", stderr)
                }
            )),
        };
    }

    if (subcmd == "status" || subcmd == "agents") && !stdout.is_empty() {
        if let Ok(v) = serde_json::from_str::<Value>(&stdout) {
            if v.get("schemaVersion").is_some() {
                return CliCandidateOutcome::Success(v);
            }
        }
    }

    let status_desc = output
        .status
        .code()
        .map(|code| format!("exit code {}", code))
        .unwrap_or_else(|| "terminated by signal".to_string());
    let detail = match (stderr.is_empty(), stdout.is_empty()) {
        (false, false) => format!("stderr: {}; stdout: {}", stderr, stdout),
        (false, true) => format!("stderr: {}", stderr),
        (true, false) => format!("stdout: {}", stdout),
        (true, true) => "no output".to_string(),
    };
    CliCandidateOutcome::CliError(format!(
        "{} (`{}`) failed ({}): {}",
        label, subcmd, status_desc, detail
    ))
}

pub fn execute_cli_subcommand(subcmd: &str, extra_args: &[&str]) -> Result<Value, String> {
    let augmented_path = get_augmented_path();
    let repo_root = find_repo_root();
    let mut unavailable_reasons: Vec<String> = Vec::new();

    // Candidate 1: bun packages/cli/src/main.ts <subcmd> <args>
    if let Some(ref root) = repo_root {
        let bun_path = find_binary("bun").unwrap_or_else(|| PathBuf::from("bun"));
        let cli_script = root.join("packages").join("cli").join("src").join("main.ts");
        if cli_script.exists() {
            let mut cmd = Command::new(&bun_path);
            cmd.arg(&cli_script)
                .arg(subcmd)
                .args(extra_args)
                .env("PATH", &augmented_path)
                .current_dir(root);
            inject_cli_credentials(subcmd, &mut cmd);
            match run_cli_candidate(&mut cmd, "bun cli", subcmd) {
                CliCandidateOutcome::Success(v) => return Ok(v),
                CliCandidateOutcome::CliError(err) => return Err(err),
                CliCandidateOutcome::Unavailable(reason) => unavailable_reasons.push(reason),
            }
        } else {
            unavailable_reasons.push(format!("missing {}", cli_script.display()));
        }

        // Candidate 2: node packages/cli/dist/main.mjs <subcmd> <args>
        let node_path = find_binary("node").unwrap_or_else(|| PathBuf::from("node"));
        let dist_script = root.join("packages").join("cli").join("dist").join("main.mjs");
        if dist_script.exists() {
            let mut cmd = Command::new(&node_path);
            cmd.arg(&dist_script)
                .arg(subcmd)
                .args(extra_args)
                .env("PATH", &augmented_path)
                .current_dir(root);
            inject_cli_credentials(subcmd, &mut cmd);
            match run_cli_candidate(&mut cmd, "node dist cli", subcmd) {
                CliCandidateOutcome::Success(v) => return Ok(v),
                CliCandidateOutcome::CliError(err) => return Err(err),
                CliCandidateOutcome::Unavailable(reason) => unavailable_reasons.push(reason),
            }
        } else {
            unavailable_reasons.push(format!("missing {}", dist_script.display()));
        }
    } else {
        unavailable_reasons.push("repo root not found".to_string());
    }

    // Candidate 3: global kuota command
    let kuota_path = find_binary("kuota").unwrap_or_else(|| PathBuf::from("kuota"));
    let mut cmd = Command::new(&kuota_path);
    cmd.arg(subcmd)
        .args(extra_args)
        .env("PATH", &augmented_path);
    inject_cli_credentials(subcmd, &mut cmd);
    match run_cli_candidate(&mut cmd, "global kuota", subcmd) {
        CliCandidateOutcome::Success(v) => return Ok(v),
        CliCandidateOutcome::CliError(err) => return Err(err),
        CliCandidateOutcome::Unavailable(reason) => unavailable_reasons.push(reason),
    }

    if subcmd == "agents" {
        return Ok(serde_json::json!({
            "schemaVersion": 1,
            "generatedAt": chrono::Utc::now().to_rfc3339(),
            "error": {"code": "AGENT_USAGE_UNAVAILABLE"}
        }));
    }

    if subcmd == "status" {
        return Ok(serde_json::json!({
            "schemaVersion": 1,
            "generatedAt": chrono::Utc::now().to_rfc3339(),
            "providers": [],
            "errors": [{"code": "NO_CLI_AVAILABLE"}]
        }));
    }

    Err(format!(
        "Unable to execute `kuota {}`: {}",
        subcmd,
        unavailable_reasons.join("; ")
    ))
}

fn execute_probe() -> Result<Value, String> {
    execute_cli_subcommand("status", &["--json"])
}

pub async fn get_quota_status_impl(
    fresh: Option<bool>,
    state: &AppState,
) -> Result<Value, String> {
    let force_fresh = fresh.unwrap_or(false);

    if !force_fresh {
        if let Ok(guard) = state.cached_status.lock() {
            if let Some((fetched_at, ref value)) = *guard {
                if fetched_at.elapsed() < CACHE_TTL {
                    return Ok(value.clone());
                }
            }
        }
    }

    // Run probe in background blocking thread so event loop is never blocked
    let result = tauri::async_runtime::spawn_blocking(execute_probe)
        .await
        .map_err(|e| e.to_string())??;

    if let Ok(mut guard) = state.cached_status.lock() {
        *guard = Some((Instant::now(), result.clone()));
    }

    Ok(result)
}

pub async fn refresh_quota_impl(state: &AppState) -> Result<Value, String> {
    get_quota_status_impl(Some(true), state).await
}

#[tauri::command]
pub async fn get_quota_status(
    fresh: Option<bool>,
    state: State<'_, AppState>,
) -> Result<Value, String> {
    get_quota_status_impl(fresh, &state).await
}

#[tauri::command]
pub async fn refresh_quota(state: State<'_, AppState>) -> Result<Value, String> {
    refresh_quota_impl(&state).await
}

pub fn agent_usage_cli_args(clear: bool) -> Vec<&'static str> {
    if clear {
        vec!["--clear", "--json"]
    } else {
        vec!["--json", "--respect-config"]
    }
}

fn execute_agent_usage(clear: bool) -> Result<Value, String> {
    execute_cli_subcommand("agents", &agent_usage_cli_args(clear))
}

#[tauri::command]
pub async fn get_agent_usage() -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(|| execute_agent_usage(false))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn clear_agent_usage() -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(|| execute_agent_usage(true))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn get_app_info() -> Value {
    serde_json::json!({
        "name": "Kuota",
        "version": env!("CARGO_PKG_VERSION"),
        "platform": std::env::consts::OS,
        "arch": std::env::consts::ARCH,
        "mode": "desktop"
    })
}

fn get_config_path() -> Option<PathBuf> {
    let home = std::env::var("HOME").ok()?;
    Some(PathBuf::from(home).join(".kuota").join("config.json"))
}

#[tauri::command]
pub fn get_user_config() -> Value {
    if let Some(path) = get_config_path() {
        if let Ok(contents) = std::fs::read_to_string(path) {
            if let Ok(val) = serde_json::from_str::<Value>(&contents) {
                return val;
            }
        }
    }
    serde_json::json!({
        "version": 1,
        "keys": {},
        "visibility": {}
    })
}

#[tauri::command]
pub fn save_user_config(config: Value) -> Result<(), String> {
    if let Some(path) = get_config_path() {
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let formatted = serde_json::to_string_pretty(&config).map_err(|e| e.to_string())?;
        std::fs::write(path, formatted).map_err(|e| e.to_string())?;
        Ok(())
    } else {
        Err("Cannot resolve HOME directory".into())
    }
}

#[tauri::command]
pub fn update_tray_title(app: tauri::AppHandle, title: Option<String>) -> Result<(), String> {
    if let Some(tray) = app.tray_by_id("main-tray") {
        let _ = tray.set_title(title);
    }
    Ok(())
}

#[tauri::command]
pub fn open_external_url(url: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(&url)
            .spawn()
            .map_err(|e| e.to_string())?;
        Ok(())
    }
    #[cfg(target_os = "windows")]
    {
        Command::new("cmd")
            .args(["/C", "start", &url])
            .spawn()
            .map_err(|e| e.to_string())?;
        Ok(())
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        Command::new("xdg-open")
            .arg(&url)
            .spawn()
            .map_err(|e| e.to_string())?;
        Ok(())
    }
}

#[tauri::command]
pub fn get_keychain_password(provider: String) -> Option<String> {
    let entry = keyring::Entry::new("dev.huakun.kuota", &format!("api_key:{}", provider)).ok()?;
    entry.get_password().ok()
}

#[tauri::command]
pub fn set_keychain_password(provider: String, secret: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let status = Command::new("security")
            .arg("add-generic-password")
            .arg("-s")
            .arg("dev.huakun.kuota")
            .arg("-a")
            .arg(format!("api_key:{}", provider))
            .arg("-w")
            .arg(&secret)
            .arg("-A")
            .arg("-U")
            .status();

        if let Ok(s) = status {
            if s.success() {
                return Ok(());
            }
        }
    }

    let entry = keyring::Entry::new("dev.huakun.kuota", &format!("api_key:{}", provider))
        .map_err(|e| e.to_string())?;
    entry.set_password(&secret).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn delete_keychain_password(provider: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let _ = Command::new("security")
            .arg("delete-generic-password")
            .arg("-s")
            .arg("dev.huakun.kuota")
            .arg("-a")
            .arg(format!("api_key:{}", provider))
            .status();
    }

    let entry = keyring::Entry::new("dev.huakun.kuota", &format!("api_key:{}", provider))
        .map_err(|e| e.to_string())?;
    let _ = entry.delete_credential();
    Ok(())
}

#[tauri::command]
pub fn open_dashboard_window(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.show();
        let _ = win.set_focus();
    }
    if let Some(tray_win) = app.get_webview_window("tray") {
        let _ = tray_win.hide();
    }
    Ok(())
}

#[tauri::command]
pub fn set_menu_bar_visible(app: tauri::AppHandle, visible: bool) -> Result<(), String> {
    if let Some(tray) = app.tray_by_id("main-tray") {
        let _ = tray.set_visible(visible);
    }
    Ok(())
}

#[tauri::command]
pub fn exit_app(app: tauri::AppHandle) {
    app.exit(0);
}

#[tauri::command]
pub fn send_desktop_notification(
    title: String,
    subtitle: Option<String>,
    body: String,
    sound: Option<bool>,
) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let sound_clause = if sound.unwrap_or(true) {
            " sound name \"Purr\""
        } else {
            ""
        };
        let sub_clause = match subtitle {
            Some(s) => format!(" subtitle \"{}\"", s.replace('"', "\\\"")),
            None => "".to_string(),
        };
        let script = format!(
            "display notification \"{}\" with title \"{}\"{}{}",
            body.replace('"', "\\\""),
            title.replace('"', "\\\""),
            sub_clause,
            sound_clause
        );
        let _ = Command::new("osascript")
            .arg("-e")
            .arg(&script)
            .status();
        return Ok(());
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (title, subtitle, body, sound);
        Ok(())
    }
}

#[tauri::command]
pub async fn get_quota_history(
    from: Option<String>,
    to: Option<String>,
    provider: Option<String>,
    window: Option<String>,
) -> Result<Value, String> {
    let mut args = vec!["--json".to_string()];
    if let Some(f) = from {
        args.push("--from".to_string());
        args.push(f);
    }
    if let Some(t) = to {
        args.push("--to".to_string());
        args.push(t);
    }
    if let Some(p) = provider {
        args.push("--provider".to_string());
        args.push(p);
    }
    if let Some(w) = window {
        args.push("--window".to_string());
        args.push(w);
    }
    let str_args: Vec<&str> = args.iter().map(|s| s.as_str()).collect();
    execute_cli_subcommand("history", &str_args)
}

#[tauri::command]
pub async fn get_quota_forecast(
    provider: Option<String>,
    window: Option<String>,
    mode: Option<String>,
) -> Result<Value, String> {
    let mut args = vec!["--json".to_string()];
    if let Some(p) = provider {
        args.push("--provider".to_string());
        args.push(p);
    }
    if let Some(w) = window {
        args.push("--window".to_string());
        args.push(w);
    }
    if let Some(m) = mode {
        args.push("--mode".to_string());
        args.push(m);
    }
    let str_args: Vec<&str> = args.iter().map(|s| s.as_str()).collect();
    execute_cli_subcommand("forecast", &str_args)
}

#[tauri::command]
pub async fn collect_quota_snapshot() -> Result<Value, String> {
    execute_cli_subcommand("collect", &["--once", "--json"])
}

fn run_blocking_cli(subcmd: &'static str, args: Vec<String>) -> impl std::future::Future<Output = Result<Value, String>> {
    async move {
        tauri::async_runtime::spawn_blocking(move || {
            let str_args: Vec<&str> = args.iter().map(|s| s.as_str()).collect();
            execute_cli_subcommand(subcmd, &str_args)
        })
        .await
        .map_err(|e| e.to_string())?
    }
}

pub fn credits_cli_args(since: Option<&str>) -> Vec<String> {
    let mut args = vec!["--json".to_string()];
    if let Some(s) = since.map(str::trim).filter(|s| !s.is_empty()) {
        args.push("--since".to_string());
        args.push(s.to_string());
    }
    args
}

pub fn durability_cli_args(days: Option<&str>) -> Vec<String> {
    let mut args = vec!["--json".to_string()];
    if let Some(d) = days.map(str::trim).filter(|d| !d.is_empty()) {
        args.push("--days".to_string());
        args.push(d.to_string());
    }
    args
}

pub fn checkpoints_cli_args(since: Option<&str>) -> Vec<String> {
    let mut args = vec!["list".to_string(), "--json".to_string()];
    if let Some(s) = since.map(str::trim).filter(|s| !s.is_empty()) {
        args.push("--since".to_string());
        args.push(s.to_string());
    }
    args
}

pub fn add_account_cli_args(
    provider: &str,
    id: &str,
    label: Option<&str>,
    dir: Option<&str>,
    monthly_price_usd: Option<f64>,
    billing_day: Option<u32>,
    included: Option<bool>,
) -> Vec<String> {
    let mut args = vec![
        "add".to_string(),
        "--json".to_string(),
        "--provider".to_string(),
        provider.to_string(),
        "--id".to_string(),
        id.to_string(),
    ];
    if let Some(l) = label.map(str::trim).filter(|l| !l.is_empty()) {
        args.push("--label".to_string());
        args.push(l.to_string());
    }
    if let Some(d) = dir.map(str::trim).filter(|d| !d.is_empty()) {
        args.push("--dir".to_string());
        args.push(d.to_string());
    }
    if let Some(price) = monthly_price_usd.filter(|p| p.is_finite() && *p > 0.0) {
        args.push("--monthly-price".to_string());
        args.push(price.to_string());
    }
    if let Some(day) = billing_day {
        args.push("--billing-day".to_string());
        args.push(day.to_string());
    }
    if let Some(inc) = included {
        args.push("--included".to_string());
        args.push(inc.to_string());
    }
    args
}

pub fn remove_account_cli_args(provider: &str, id: &str) -> Vec<String> {
    vec![
        "remove".to_string(),
        "--json".to_string(),
        "--provider".to_string(),
        provider.to_string(),
        "--id".to_string(),
        id.to_string(),
    ]
}

pub fn save_antigravity_cli_args(
    id: Option<&str>,
    label: Option<&str>,
    monthly_price_usd: Option<f64>,
) -> Vec<String> {
    let mut args = vec!["save-antigravity".to_string(), "--json".to_string()];
    if let Some(i) = id.map(str::trim).filter(|i| !i.is_empty()) {
        args.push("--id".to_string());
        args.push(i.to_string());
    }
    if let Some(l) = label.map(str::trim).filter(|l| !l.is_empty()) {
        args.push("--label".to_string());
        args.push(l.to_string());
    }
    if let Some(price) = monthly_price_usd.filter(|p| p.is_finite() && *p > 0.0) {
        args.push("--monthly-price".to_string());
        args.push(price.to_string());
    }
    args
}

#[tauri::command]
pub async fn get_credits(since: Option<String>) -> Result<Value, String> {
    run_blocking_cli("credits", credits_cli_args(since.as_deref())).await
}

#[tauri::command]
pub async fn list_accounts() -> Result<Value, String> {
    run_blocking_cli("accounts", vec!["list".to_string(), "--json".to_string()]).await
}

#[tauri::command]
pub async fn add_account(
    provider: String,
    id: String,
    label: Option<String>,
    dir: Option<String>,
    monthly_price_usd: Option<f64>,
    billing_day: Option<u32>,
    included: Option<bool>,
    state: State<'_, AppState>,
) -> Result<Value, String> {
    let args = add_account_cli_args(
        &provider,
        &id,
        label.as_deref(),
        dir.as_deref(),
        monthly_price_usd,
        billing_day,
        included,
    );
    let result = run_blocking_cli("accounts", args).await?;
    if let Ok(mut guard) = state.cached_status.lock() {
        *guard = None;
    }
    Ok(result)
}

#[tauri::command]
pub async fn remove_account(
    provider: String,
    id: String,
    state: State<'_, AppState>,
) -> Result<Value, String> {
    let args = remove_account_cli_args(&provider, &id);
    let result = run_blocking_cli("accounts", args).await?;
    if let Ok(mut guard) = state.cached_status.lock() {
        *guard = None;
    }
    Ok(result)
}

#[tauri::command]
pub async fn save_antigravity_account(
    id: Option<String>,
    label: Option<String>,
    monthly_price_usd: Option<f64>,
    state: State<'_, AppState>,
) -> Result<Value, String> {
    let args = save_antigravity_cli_args(id.as_deref(), label.as_deref(), monthly_price_usd);
    let result = run_blocking_cli("accounts", args).await?;
    if let Ok(mut guard) = state.cached_status.lock() {
        *guard = None;
    }
    Ok(result)
}

pub fn codex_reset_cli_args(
    account_id: Option<&str>,
    credit_id: Option<&str>,
    idempotency_key: Option<&str>,
) -> Vec<String> {
    let mut args = vec!["--json".to_string()];
    if let Some(a) = account_id.map(str::trim).filter(|s| !s.is_empty()) {
        args.push("--account-id".to_string());
        args.push(a.to_string());
    }
    if let Some(c) = credit_id.map(str::trim).filter(|s| !s.is_empty()) {
        args.push("--credit-id".to_string());
        args.push(c.to_string());
    }
    if let Some(k) = idempotency_key.map(str::trim).filter(|s| !s.is_empty()) {
        args.push("--idempotency-key".to_string());
        args.push(k.to_string());
    }
    args
}

#[tauri::command]
pub async fn consume_codex_reset_credit(
    account_id: Option<String>,
    credit_id: Option<String>,
    idempotency_key: Option<String>,
    state: State<'_, AppState>,
) -> Result<Value, String> {
    let args = codex_reset_cli_args(
        account_id.as_deref(),
        credit_id.as_deref(),
        idempotency_key.as_deref(),
    );
    let result = run_blocking_cli("codex-reset", args).await?;
    if let Ok(mut guard) = state.cached_status.lock() {
        *guard = None;
    }
    Ok(result)
}

#[tauri::command]
pub async fn get_durability(days: Option<String>) -> Result<Value, String> {
    run_blocking_cli("durability", durability_cli_args(days.as_deref())).await
}

#[tauri::command]
pub async fn get_checkpoints(since: Option<String>) -> Result<Value, String> {
    run_blocking_cli("checkpoint", checkpoints_cli_args(since.as_deref())).await
}

#[tauri::command]
pub async fn get_drift() -> Result<Value, String> {
    run_blocking_cli("drift", vec!["--json".to_string()]).await
}

#[tauri::command]
pub async fn get_session_storage() -> Result<Value, String> {
    run_blocking_cli("storage", vec!["--json".to_string()]).await
}

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug)]
pub struct FrontmostAppInfo {
    pub app_name: String,
    pub bundle_id: Option<String>,
    pub mapped_provider: Option<String>,
}

fn map_app_to_provider(name: &str, bundle_id: Option<&str>) -> Option<String> {
    let lower_name = name.to_lowercase();
    let lower_bundle = bundle_id.unwrap_or("").to_lowercase();

    if lower_bundle.contains("antigravity") || lower_name.contains("antigravity") {
        Some("antigravity".to_string())
    } else if lower_bundle.contains("vscode")
        || lower_name == "code"
        || lower_bundle.contains("codex")
        || lower_name.contains("codex")
        || lower_bundle.contains("cursor")
        || lower_name.contains("cursor")
    {
        Some("codex".to_string())
    } else if lower_bundle.contains("claude")
        || lower_name.contains("claude")
        || lower_bundle.contains("ghostty")
        || lower_name == "ghostty"
        || lower_bundle.contains("iterm")
        || lower_name == "iterm2"
        || lower_bundle.contains("terminal")
        || lower_name == "terminal"
        || lower_bundle.contains("alacritty")
        || lower_name == "alacritty"
        || lower_bundle.contains("kitty")
        || lower_name == "kitty"
    {
        Some("claude".to_string())
    } else if lower_bundle.contains("opencode") || lower_name.contains("opencode") {
        Some("opencodego".to_string())
    } else {
        None
    }
}

#[tauri::command]
pub async fn get_frontmost_app() -> Result<Option<FrontmostAppInfo>, String> {
    #[cfg(target_os = "macos")]
    {
        let script = r#"tell application "System Events"
            set p to first process whose frontmost is true
            return (name of p) & "|||" & (bundle identifier of p)
        end tell"#;
        let output = Command::new("osascript")
            .arg("-e")
            .arg(script)
            .output();

        if let Ok(out) = output {
            if out.status.success() {
                let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
                let parts: Vec<&str> = stdout.split("|||").collect();
                let app_name = parts.get(0).unwrap_or(&"").trim().to_string();
                let bundle_id = parts.get(1).map(|s| s.trim().to_string()).filter(|s| !s.is_empty());

                let mapped_provider = map_app_to_provider(&app_name, bundle_id.as_deref());

                return Ok(Some(FrontmostAppInfo {
                    app_name,
                    bundle_id,
                    mapped_provider,
                }));
            }
        }
    }
    Ok(None)
}

use std::collections::HashSet;
use std::sync::RwLock;

static ALERTED_LOW_WINDOWS: std::sync::LazyLock<RwLock<HashSet<String>>> =
    std::sync::LazyLock::new(|| RwLock::new(HashSet::new()));

pub fn check_and_send_quota_alerts(status: &Value) {
    let providers = match status.get("providers").and_then(|p| p.as_array()) {
        Some(arr) => arr,
        None => return,
    };

    let mut alerted = match ALERTED_LOW_WINDOWS.write() {
        Ok(guard) => guard,
        Err(_) => return,
    };

    for prov in providers {
        let provider_id = prov.get("provider").and_then(|p| p.as_str()).unwrap_or("unknown");
        let provider_name = match provider_id {
            "codex" => "OpenAI Codex",
            "claude" => "Claude Code",
            "antigravity" => "Google Antigravity",
            "opencodego" => "OpenCode Go",
            _ => provider_id,
        };

        if let Some(windows) = prov.get("windows").and_then(|w| w.as_array()) {
            for win in windows {
                let win_id = win.get("windowId").and_then(|w| w.as_str()).unwrap_or("default");
                let key = format!("{}:{}", provider_id, win_id);

                if let Some(rem) = win.get("remainingPercent").and_then(|r| r.as_f64()) {
                    if rem <= 15.0 {
                        if !alerted.contains(&key) {
                            alerted.insert(key.clone());
                            let reset_desc = win.get("resetAt")
                                .and_then(|r| r.as_str())
                                .map(|_| " Check your dashboard for reset timing.".to_string())
                                .unwrap_or_default();

                            let _ = send_desktop_notification(
                                "Kuota · Quota Low Warning".to_string(),
                                Some(format!("{} Low Quota", provider_name)),
                                format!("{}: only {:.0}% remaining.{}", provider_name, rem, reset_desc),
                                Some(true),
                            );
                        }
                    } else if rem >= 90.0 {
                        if alerted.contains(&key) {
                            alerted.remove(&key);
                            let _ = send_desktop_notification(
                                "Kuota · Quota Restored".to_string(),
                                Some(format!("{} Restored", provider_name)),
                                format!("{} quota has reset to {:.0}%!", provider_name, rem),
                                Some(true),
                            );
                        }
                    }
                }
            }
        }
    }
}

use tauri_plugin_updater::UpdaterExt;

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug)]
pub struct AppUpdateInfo {
    pub current_version: String,
    pub available: bool,
    pub target_version: Option<String>,
    pub body: Option<String>,
    pub date: Option<String>,
}

#[tauri::command]
pub async fn check_for_updates(app: tauri::AppHandle) -> Result<AppUpdateInfo, String> {
    let current_version = env!("CARGO_PKG_VERSION").to_string();
    let updater = match app.updater() {
        Ok(u) => u,
        Err(e) => return Err(format!("Updater not initialized: {}", e)),
    };

    match updater.check().await {
        Ok(Some(update)) => Ok(AppUpdateInfo {
            current_version,
            available: true,
            target_version: Some(update.version),
            body: update.body,
            date: update.date.map(|d| d.to_string()),
        }),
        Ok(None) => Ok(AppUpdateInfo {
            current_version,
            available: false,
            target_version: None,
            body: None,
            date: None,
        }),
        Err(e) => Err(format!("Failed to check for updates: {}", e)),
    }
}

#[tauri::command]
pub async fn install_update(app: tauri::AppHandle) -> Result<(), String> {
    let updater = match app.updater() {
        Ok(u) => u,
        Err(e) => return Err(format!("Updater not initialized: {}", e)),
    };

    let update = match updater.check().await {
        Ok(Some(u)) => u,
        Ok(None) => return Err("No update available to install".to_string()),
        Err(e) => return Err(format!("Failed to fetch update: {}", e)),
    };

    update
        .download_and_install(|_downloaded, _total| {}, || {})
        .await
        .map_err(|e| format!("Failed to download and install update: {}", e))?;

    Ok(())
}
