use super::*;

#[test]
#[ignore = "Run make test-managed-tools with the isolated SSH fixture dependencies"]
fn managed_tools_loopback() {
    assert!(
        std::env::var_os("TERNWAY_QA_KNOWN_HOSTS").is_some(),
        "Use the Makefile's isolated trust file"
    );
    let fixture = crate::ssh_test_fixture::SshFixture::start("features");
    let store = Store::open(
        &fixture.directory.join("state.sqlite"),
        &fixture.directory.join("vault"),
    )
    .unwrap();
    let draft = serde_json::from_value(serde_json::json!({"name":"Disposable tools", "host":"127.0.0.1", "port":fixture.port, "username":"qa", "authMethod":"password"})).unwrap();
    let profile = store.save_server(&draft).unwrap();
    let error = connect(&store, &profile.id, None).unwrap_err();
    let crate::AppError::HostKeyUnknown { fingerprint, .. } = crate::AppError::from(error) else {
        panic!("First contact must require host-key review")
    };
    crate::ssh::accept_host_key(&store, &profile.id, "127.0.0.1", fixture.port, &fingerprint)
        .unwrap();
    store
        .set_ssh_password(&profile.id, " fixture SSH password ", false)
        .unwrap();
    connect(&store, &profile.id, None).unwrap();
    let cards = dashboard(&store, &profile.id, None).unwrap();
    let disks = cards
        .iter()
        .find_map(|card| {
            if let DashboardCard::Storage { disks } = card {
                Some(disks)
            } else {
                None
            }
        })
        .unwrap();
    assert_eq!(disks[0].mount, "/");
    assert_eq!(disks[0].percent, 25.0);
    let processes = processes(&store, &profile.id, 0, 20, None).unwrap();
    assert_eq!(processes.items[0].pid, 42);
    assert_eq!(processes.items[0].rss_bytes, 1024 * 1024);
    let units = services(&store, &profile.id, 0, 20, None).unwrap();
    assert_eq!(units.items.len(), 2, "Failed systemd units must remain visible");
    assert_eq!(units.items[1].name, "failed.service");
    assert_eq!(units.items[1].enabled, Some(false));
    let details = service_details(&store, &profile.id, "fixture.service", None).unwrap();
    assert!(details.journal.contains("fixture service started"));
    assert_eq!(details.unit_file.as_deref(), Some("/etc/systemd/system/fixture.service"));
    let jobs = cron_jobs(&store, &profile.id, None).unwrap();
    assert_eq!(jobs.len(), 2);
    assert_eq!(jobs[1].command, "printf \"system  fixture\"");
    assert!(!jobs[1].editable);
    let all_packages = packages(&store, &profile.id, "", false, 0, 20, None).unwrap();
    assert_eq!(all_packages.packages.items.len(), 2);
    assert_eq!(all_packages.packages.items[0].upgrade_version.as_deref(), Some("2.0"));
    assert!(all_packages.packages.items[1].upgrade_version.is_none(), "An amd64 upgrade must not apply to i386");
    let installed = packages(&store, &profile.id, "", true, 0, 20, None).unwrap();
    assert_eq!(installed.packages.items.len(), 1);
    assert_eq!(installed.packages.items[0].upgrade_version.as_deref(), Some("2.0"));
    let searched = packages(&store, &profile.id, "fixture", false, 0, 20, None).unwrap();
    assert!(searched.packages.items[0].installed);
    assert!(package_details(&store, &profile.id, "fixture", None).unwrap().contains("Version: 1.0"));
    assert_eq!(ports(&store, &profile.id, 0, 20, None).unwrap().items[0].pid, Some(42));
    let users = accounts(&store, &profile.id, None).unwrap();
    assert!(users.users[0].locked);
    assert_eq!(users.users[0].groups, vec!["qa", "operators"]);
    exercise_saved_script_arguments(&store, &profile.id);
    let log_request = serde_json::from_value(serde_json::json!({"source":"system", "lines":20})).unwrap();
    assert!(logs(&store, &profile.id, &log_request, None).unwrap().contains("fixture service started"));
    for section in ["containers", "images", "volumes", "networks"] {
        let snapshot = docker_snapshot(&store, &profile.id, section, 0, 20, None).unwrap();
        assert_eq!(snapshot.runtime, "docker");
        match section {
            "containers" => assert_eq!(snapshot.containers[0].memory_usage_bytes, Some(1024 * 1024)),
            "images" => assert_eq!(snapshot.images[0].repository, "nginx"),
            "volumes" => assert_eq!(snapshot.volumes[0].name, "fixture-data"),
            "networks" => assert_eq!(snapshot.networks[0].name, "fixture-net"),
            _ => unreachable!(),
        }
    }
    let disk = crate::disk::disk_snapshot(&store, &profile.id, None).unwrap();
    assert_eq!(disk.mounts[0].mount, "/");
    assert_eq!(disk.largest_files[0].path, "/var/log/fixture.log");
    file_action(
        &store,
        &profile.id,
        "mkdir",
        "/test-files",
        None,
        None,
        None,
    )
    .unwrap();
    write_file(
        &store,
        &profile.id,
        "/test-files/example.txt",
        "λ 漢字\n",
        None,
    )
    .unwrap();
    assert_eq!(
        read_file(&store, &profile.id, "/test-files/example.txt", None).unwrap(),
        "λ 漢字\n"
    );
    file_action(
        &store,
        &profile.id,
        "chmod",
        "/test-files/example.txt",
        None,
        Some("000".into()),
        None,
    )
    .unwrap();
    file_action(
        &store,
        &profile.id,
        "chmod",
        "/test-files/example.txt",
        None,
        Some("0644".into()),
        None,
    )
    .unwrap();
    assert_eq!(
        read_file(&store, &profile.id, "/test-files/example.txt", None).unwrap(),
        "λ 漢字\n"
    );
    file_action(
        &store,
        &profile.id,
        "rename",
        "/test-files/example.txt",
        Some("renamed.txt".into()),
        None,
        None,
    )
    .unwrap();
    file_action(
        &store,
        &profile.id,
        "delete",
        "/test-files",
        None,
        None,
        None,
    )
    .unwrap();
    assert!(!fixture.directory.join("files/test-files").exists());
    let large = fixture.directory.join("files").join("large-directory");
    std::fs::create_dir(&large).unwrap();
    const ENTRIES: usize = 1_200;
    const PAGE: usize = 137;
    for index in 0..ENTRIES {
        std::fs::File::create(large.join(format!("entry {index:04} λ.txt"))).unwrap();
    }
    std::fs::File::create(large.join(".hidden")).unwrap();
    let mut names = std::collections::BTreeSet::new();
    let start = std::time::Instant::now();
    for offset in (0..ENTRIES).step_by(PAGE) {
        let request = RemotePathRequest {
            path: "/large-directory".into(),
            show_hidden: false,
            offset,
            limit: PAGE,
        };
        let page = list_files(&store, &profile.id, &request, None).unwrap();
        assert_eq!(page.items.len(), (ENTRIES - offset).min(PAGE));
        assert_eq!(page.has_more, offset + PAGE < ENTRIES);
        for item in page.items {
            assert!(names.insert(item.name), "A file was returned on two SFTP pages");
        }
    }
    assert_eq!(names.len(), ENTRIES);
    assert!(!names.contains(".hidden"));
    eprintln!("Paged through {ENTRIES} real SFTP entries in {:?}", start.elapsed());
    crate::ssh::disconnect_server(&profile.id).unwrap();
    assert!(!fixture.directory.join("vault").exists());
}

fn exercise_saved_script_arguments(store: &crate::storage::Store, server_id: &str) {
    use crate::{models::SavedCommandInput, saved_script};
    use std::time::Instant;

    let saved = store
        .save_saved_command(&SavedCommandInput {
            id: None,
            server_id: Some(server_id.into()),
            name: "Argument probe".into(),
            command: "printf '%s\\n' \"$@\"\nprintf 'fixture diagnostics\\n' >&2\nexit 7".into(),
            parameters: vec!["Comment".into()],
            accepts_paths: true,
        })
        .unwrap();
    let paths: Vec<_> = (0..64)
        .map(|index| format!("/path {index}/' λ $(printf QA)"))
        .collect();
    let mut elapsed = Vec::new();
    for index in 0..24 {
        let start = Instant::now();
        let value = format!("probe {index}: $(printf unexpected); ' λ");
        let result = saved_script::run(
            store,
            server_id,
            &saved.id,
            std::slice::from_ref(&value),
            &paths,
            Some(&saved.command),
            None,
        )
        .unwrap();
        assert_eq!(result.stdout, format!("{value}\n{}\n", paths.join("\n")));
        assert_eq!(result.stderr, "fixture diagnostics\n");
        assert_eq!(result.exit_code, 7);
        elapsed.push(start.elapsed());
    }
    elapsed.sort_unstable();
    let p95 = elapsed[(elapsed.len() * 95).div_ceil(100) - 1];
    eprintln!(
        "{} SSH script runs with 65 arguments each, p95 {p95:?}",
        elapsed.len()
    );
    assert!(saved_script::run(store, server_id, &saved.id, &[], &paths, None, None).is_err());
    assert!(store.list_library_commands().unwrap().iter().any(|entry| entry.id == saved.id));
    let stale = saved_script::run(store, server_id, &saved.id, &["qa".into()], &paths, Some("echo previous"), None).unwrap_err();
    assert!(stale.contains("This snippet changed"));
    let other_server = store.save_server(
        &serde_json::from_value(serde_json::json!({
            "name": "Other QA host", "host": "other.example.invalid", "username": "qa", "port": 22
        })).unwrap(),
    ).unwrap();
    let error = saved_script::run(
        store,
        &other_server.id,
        &saved.id,
        &["qa".into()],
        &paths,
        None,
        None,
    )
    .unwrap_err();
    assert!(error.contains("no longer available for this host"));
}

#[test]
fn overview_keeps_the_root_filesystem_even_after_many_temporary_mounts() {
    let mut df = "Filesystem 1024-blocks Used Available Capacity Mounted on\n".to_string();
    for index in 0..30 {
        df.push_str(&format!("tmpfs 1024 32 992 4% /run/mount-{index}\n"));
    }
    df.push_str("/dev/root 100000 25000 75000 25% /\n");
    let disks = parse_disks(&df);
    assert_eq!(disks.len(), 20);
    assert_eq!(disks[0].mount, "/");
    assert_eq!(disks[0].used_bytes, 25_000 * 1024);
}

#[test]
fn monitor_distinguishes_missing_metrics_from_zeros_and_reads_valid_temperatures() {
    let sample = parse_monitor_sample(concat!(
        "__TERNWAY_OVERVIEW_V1__cpu\n",
        "before\t1 0 0 5 0 0 0 0\nafter\t1 0 0 10 0 0 0 0\n",
        "__TERNWAY_OVERVIEW_V1__uptime\n0\n0.00 0.02 0.01\n",
        "__TERNWAY_OVERVIEW_V1__temperature\n42000\ninvalid\n47500\n999999\n",
    )).unwrap();
    assert_eq!(sample.cpu_percent, Some(0.0));
    assert_eq!(sample.uptime_seconds, Some(0));
    assert_eq!(sample.load, Some(0.0));
    assert_eq!(sample.temperature_c, Some(47.5));
    assert!(sample.memory.is_none() && sample.swap.is_none() && sample.disks.is_empty());
    assert!(parse_monitor_sample("__TERNWAY_OVERVIEW_V1__profile\nhostname\tFixture").is_err());
}

#[test]
fn malformed_remote_disk_numbers_do_not_panic_or_hide_valid_rows() {
    let disks = parse_disks("Filesystem Blocks Used Available Use% Mounted on\n/dev/bad 18446744073709551615 1 1 1% /bad\n/dev/root 100 25 75 25% /\n/dev/data 100 20 80 20% /data with spaces\n");
    assert_eq!(disks.len(), 2);
    assert_eq!(disks[1].mount, "/data with spaces");
}

#[test]
fn exhausted_memory_does_not_replace_an_explicit_zero_available_with_cache() {
    let memory =
        parse_memory("MemTotal: 1024 kB\nMemAvailable: 0 kB\nMemFree: 10 kB\nCached: 100 kB\n");
    assert_eq!(memory.free_bytes, 0);
    assert_eq!(memory.percent, 100.0);
    assert_eq!(
        parse_memory("MemTotal: 1024 kB\nMemFree: 10 kB\nCached: 100 kB\n").free_bytes,
        110 * 1024
    );
}

#[test]
fn remote_memory_overflow_is_bounded() {
    let value = "MemTotal: 18446744073709551615 kB\nSwapTotal: 18446744073709551615 kB\n";
    assert_eq!(parse_memory(value).total_bytes, 0);
    assert_eq!(parse_swap(value).total_bytes, 0);
}

#[test]
fn file_permissions_accept_zero_without_accepting_invalid_mode_bits() {
    assert_eq!(permission_mode("000"), Ok(0));
    assert_eq!(permission_mode("0644"), Ok(0o644));
    assert_eq!(permission_mode("755"), Ok(0o755));
    for value in ["", "888", "10000", "-1", "+644"] {
        assert!(permission_mode(value).is_err());
    }
}

#[test]
fn socket_rows_require_both_endpoints_and_keep_ipv6_process_details() {
    let ports = parse_ss_ports("tcp LISTEN 0 128 [::]:239 [::]:* users:((\"sshd\",pid=123,fd=3))\ntcp LISTEN 0 128 127.0.0.1:22\n");
    assert_eq!(ports.len(), 1);
    assert_eq!(ports[0].local_address, "[::]:239");
    assert_eq!(ports[0].remote_address, "[::]:*");
    assert_eq!(ports[0].pid, Some(123));
}

#[test]
fn cron_preserves_shell_whitespace_and_includes_shorthand_jobs() {
    let jobs = parse_user_crontab("MAILTO = \"one two three four five six\"\n@reboot /opt/start --label 'two  spaces'\n0 1 * * * printf 'a  b'   >> '/tmp/a  b'\n", "qa");
    assert_eq!(jobs.len(), 2);
    assert_eq!(jobs[0].schedule, "@reboot");
    assert_eq!(jobs[0].command, "/opt/start --label 'two  spaces'");
    assert_eq!(jobs[1].command, "printf 'a  b'   >> '/tmp/a  b'");
}

#[test]
fn cron_uses_linux_sunday_numbering() {
    assert!(validate_cron("0 0 * * 0").is_ok());
    assert!(validate_cron("0 0 * * 7").is_ok());
    assert!(validate_cron("@daily").is_ok());
    let next = chrono::DateTime::parse_from_rfc3339(&next_cron_run("0 0 * * 1").unwrap()).unwrap();
    use chrono::Datelike;
    assert_eq!(next.weekday(), chrono::Weekday::Mon);
}
