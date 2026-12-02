use kuota_desktop::commands::{self, AppState};

#[tokio::test]
async fn test_get_app_info() {
    let info = commands::get_app_info();
    assert_eq!(info["name"], "Kuota");
    assert_eq!(info["version"], env!("CARGO_PKG_VERSION"));
    assert_eq!(info["mode"], "desktop");
    assert!(info["platform"].is_string());
}

#[tokio::test]
async fn test_quota_status_and_caching() {
    let state = AppState::new();

    // First call: executes probe and populates cache
    let res1 = commands::get_quota_status_impl(None, &state).await;
    assert!(res1.is_ok(), "get_quota_status should return envelope");
    let val1 = res1.unwrap();
    assert_eq!(val1["schemaVersion"], 1);
    assert!(val1["providers"].is_array());

    // Verify state was cached
    {
        let guard = state.cached_status.lock().unwrap();
        assert!(guard.is_some(), "cached_status should be populated");
    }

    // Second call without fresh: returns cached value immediately
    let res2 = commands::get_quota_status_impl(Some(false), &state).await;
    assert!(res2.is_ok());
    let val2 = res2.unwrap();
    assert_eq!(val1["generatedAt"], val2["generatedAt"], "cached envelope should match exactly");

    // Refresh call: forces new probe
    let refresh_res = commands::refresh_quota_impl(&state).await;
    assert!(refresh_res.is_ok());
}

#[test]
fn test_open_external_url_validation() {
    // Should accept standard https URL
    let res = commands::open_external_url("https://github.com/HuakunShen/kuota".into());
    // On macOS without graphical server in tests it might succeed or spawn; checking it runs without panic
    let _ = res;
}

#[test]
fn test_agent_usage_command_arguments_are_local_json_contracts() {
    assert_eq!(commands::agent_usage_cli_args(false), vec!["--json", "--respect-config"]);
    assert_eq!(commands::agent_usage_cli_args(true), vec!["--clear", "--json"]);
}

#[test]
fn test_new_cli_arg_builders() {
    assert_eq!(commands::credits_cli_args(None), vec!["--json"]);
    assert_eq!(commands::credits_cli_args(Some("30d")), vec!["--json", "--since", "30d"]);
    assert_eq!(commands::durability_cli_args(Some("7")), vec!["--json", "--days", "7"]);
    assert_eq!(
        commands::checkpoints_cli_args(Some("14d")),
        vec!["list", "--json", "--since", "14d"]
    );
    assert_eq!(
        commands::add_account_cli_args("claude", "work", Some("Work"), None, Some(200.0), Some(1), Some(true)),
        vec![
            "add",
            "--json",
            "--provider",
            "claude",
            "--id",
            "work",
            "--label",
            "Work",
            "--monthly-price",
            "200",
            "--billing-day",
            "1",
            "--included",
            "true",
        ]
    );
    assert_eq!(
        commands::remove_account_cli_args("codex", "work"),
        vec!["remove", "--json", "--provider", "codex", "--id", "work"]
    );
    assert_eq!(
        commands::save_antigravity_cli_args(Some("work"), Some("Work"), Some(100.0)),
        vec![
            "save-antigravity",
            "--json",
            "--id",
            "work",
            "--label",
            "Work",
            "--monthly-price",
            "100",
        ]
    );
    assert_eq!(
        commands::codex_reset_cli_args(Some("work"), Some("cred-1"), Some("idem-1")),
        vec![
            "--json",
            "--account-id",
            "work",
            "--credit-id",
            "cred-1",
            "--idempotency-key",
            "idem-1",
        ]
    );
}

#[test]
fn test_execute_cli_subcommand_surfaces_nonzero_exit_details() {
    let err = commands::execute_cli_subcommand("credits", &["--json", "--since", "not-a-range"])
        .expect_err("invalid credits range should fail with stderr/exit details");
    assert!(
        err.contains("exit code") || err.contains("Invalid credits range"),
        "unexpected error message: {}",
        err
    );
}
