mod app_menu;
#[cfg(unix)]
mod agent_transport;
mod appimage;
mod config;
mod config_edit;
mod child_process;
mod credentials;
mod cron_support;
mod secret_provider;
mod vault_lock;
mod disk;
mod editor;
mod directory_bookmarks;
mod identities;
mod interface_fonts;
mod infrastructure;
mod local_pty;
mod local_files;
mod desktop_windows;
mod desktop_screen;
mod layout_files;
mod launch_shortcuts;
mod log_stream;
mod models;
mod mosh;
mod openssh;
mod openssh_pool;
mod providers;
mod pty_output;
mod quick;
mod remote_edit;
mod remote_host;
mod transfer_queue;
mod connection_library;
mod connection_folders;
mod folder_defaults;
mod folder_sync;
mod ftps;
mod connection_sidebar;
mod library_backup;
mod library_profiles;
mod remote_fs;
mod sftp_wire;
mod remote_integration;
mod ssh;
mod ssh_ed448;
mod secret;
mod vnc;
mod ssh_config;
mod saved_script;
#[cfg(test)]
mod ssh_test_fixture;
mod service_shortcuts;
mod session_tools;
mod storage;
mod tailscale;
mod terminal;
mod tier3;
mod tunnels;
mod update_support;
mod window_geometry;
mod terminal_window;
mod ghostty;
mod git_sync;
mod desktop_clipboard;

use log_stream::LogSessions;
use models::*;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tauri::{
    AppHandle, Emitter, Manager, Runtime, State,
    WebviewWindow,
};
use terminal::TerminalSessions;
use zeroize::Zeroizing;

/// Structured error payloads serialized over the Tauri IPC boundary. Control
/// flow (credential prompts, host-key review) is expressed as a typed `kind`
/// instead of prose prefixes the frontend has to scrape out of strings —
/// remote output can never forge one of these variants.
#[derive(Debug, Clone, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum AppError {
    Message {
        message: String,
    },
    SshPasswordRequired {
        server_id: String,
        message: String,
    },
    MasterPasswordRequired {
        message: String,
    },
    MasterPasswordSetupRequired {
        message: String,
    },
    MasterPasswordInvalid {
        message: String,
    },
    HostKeyMismatch {
        host: String,
        port: u16,
        key_type: String,
        old_fingerprints: Vec<String>,
        new_fingerprint: String,
    },
    HostKeyUnknown {
        host: String,
        port: u16,
        key_type: String,
        fingerprint: String,
    },
    UploadConflict {
        paths: Vec<String>,
        count: usize,
    },
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct HostKeyMismatchPayload {
    host: String,
    port: u16,
    key_type: String,
    #[serde(default)]
    old_fingerprints: Vec<String>,
    new_fingerprint: String,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct HostKeyUnknownPayload {
    host: String,
    port: u16,
    key_type: String,
    fingerprint: String,
}

#[derive(serde::Deserialize)]
struct UploadConflictPayload {
    paths: Vec<String>,
    count: usize,
}

impl From<String> for AppError {
    fn from(value: String) -> Self {
        if let Some(payload) = value.strip_prefix("SSH_PASSWORD_REQUIRED:") {
            if let Ok(parsed) = serde_json::from_str::<serde_json::Value>(payload) {
                if let (Some(id), Some(message)) =
                    (parsed["serverId"].as_str(), parsed["message"].as_str())
                {
                    return AppError::SshPasswordRequired {
                        server_id: id.to_owned(),
                        message: message.to_owned(),
                    };
                }
            }
        }
        if let Some(payload) = value.strip_prefix("HOST_KEY_MISMATCH:") {
            if let Ok(parsed) = serde_json::from_str::<HostKeyMismatchPayload>(payload) {
                return AppError::HostKeyMismatch {
                    host: parsed.host,
                    port: parsed.port,
                    key_type: parsed.key_type,
                    old_fingerprints: parsed.old_fingerprints,
                    new_fingerprint: parsed.new_fingerprint,
                };
            }
        }
        if let Some(payload) = value.strip_prefix("HOST_KEY_UNKNOWN:") {
            if let Ok(parsed) = serde_json::from_str::<HostKeyUnknownPayload>(payload) {
                return AppError::HostKeyUnknown {
                    host: parsed.host,
                    port: parsed.port,
                    key_type: parsed.key_type,
                    fingerprint: parsed.fingerprint,
                };
            }
        }
        if let Some(payload) = value.strip_prefix("UPLOAD_CONFLICT:") {
            if let Ok(parsed) = serde_json::from_str::<UploadConflictPayload>(payload) {
                return AppError::UploadConflict {
                    paths: parsed.paths,
                    count: parsed.count,
                };
            }
        }
        const MARKERS: [(&str, fn(String) -> AppError); 3] = [
            ("MASTER_PASSWORD_SETUP_REQUIRED:", |message| {
                AppError::MasterPasswordSetupRequired { message }
            }),
            ("MASTER_PASSWORD_REQUIRED:", |message| {
                AppError::MasterPasswordRequired { message }
            }),
            ("MASTER_PASSWORD_INVALID:", |message| {
                AppError::MasterPasswordInvalid { message }
            }),
        ];
        for (marker, build) in MARKERS {
            if let Some(rest) = value.strip_prefix(marker) {
                return build(rest.trim().to_string());
            }
        }
        AppError::Message { message: value }
    }
}

impl From<&str> for AppError {
    fn from(value: &str) -> Self {
        AppError::from(value.to_string())
    }
}

#[derive(Clone)]
pub struct AppState {
    pub store: storage::Store,
    pub terminals: TerminalSessions,
    pub log_streams: LogSessions,
}

impl AppState {
    fn open(data_path: PathBuf) -> Result<Self, String> {
        Ok(Self {
            store: storage::Store::open(
                &data_path.join("ternway.sqlite3"),
                &data_path.join("ternway.credentials"),
            )?,
            terminals: Arc::new(Mutex::new(HashMap::new())),
            log_streams: Arc::new(Mutex::new(HashMap::new())),
        })
    }
}

#[tauri::command(async)]
fn get_credential_status(state: State<'_, AppState>) -> CredentialStatus {
    state.store.credential_status()
}

#[tauri::command]
fn lock_credentials(app: AppHandle, state: State<'_, AppState>) {
    state.store.lock_credentials();
    let _ = app.emit("vault-locked", ());
}

#[tauri::command]
fn credential_activity(state: State<'_, AppState>) { state.store.credential_activity(); }

#[tauri::command(async)]
fn unlock_credentials(
    state: State<'_, AppState>,
    master_password: String,
) -> Result<CredentialStatus, AppError> {
    let master_password = Zeroizing::new(master_password);
    Ok(state.store.unlock_credentials(master_password.as_str())?)
}

#[tauri::command(async)]
fn change_master_password(
    state: State<'_, AppState>,
    current_password: String,
    new_password: String,
) -> Result<CredentialStatus, AppError> {
    let current_password = Zeroizing::new(current_password);
    let new_password = Zeroizing::new(new_password);
    desktop_screen::close_routed(None);
    tunnels::stop_all();
    log_stream::close_all(&state.log_streams);
    terminal::close_remote(&state.terminals);
    ssh::disconnect_all();
    Ok(state
        .store
        .change_master_password(current_password.as_str(), new_password.as_str())?)
}

#[tauri::command(async)]
fn reset_credentials(state: State<'_, AppState>, master_password: String) -> Result<(), AppError> {
    let master_password = Zeroizing::new(master_password);
    desktop_screen::close_routed(None);
    tunnels::stop_all();
    log_stream::close_all(&state.log_streams);
    terminal::close_remote(&state.terminals);
    ssh::disconnect_all();
    Ok(state.store.reset_credentials(master_password.as_str())?)
}

#[tauri::command(async)]
fn get_state(state: State<'_, AppState>) -> Result<AppStateSnapshot, AppError> {
    let (ssh_keys, ssh_config_entries) = scan_ssh_material()?;
    Ok(AppStateSnapshot {
        version: APP_VERSION,
        servers: state.store.list_servers()?,
        connection_order: state.store.connection_order()?,
        connection_folders: state.store.connection_folders()?,
        connection_folder_defaults: state.store.connection_folder_defaults()?,
        connection_folder_order: state.store.connection_folder_order()?,
        default_connection_folder: state.store.default_connection_folder()?,
        identities: state.store.list_identities()?,
        ssh_keys,
        ssh_config_entries,
    })
}

#[tauri::command(async)]
fn find_onepassword_agent() -> Result<String, AppError> {
    Ok(identities::find_onepassword_agent()?)
}

#[tauri::command(async)]
fn check_ssh_agent(reference: String) -> Result<usize, AppError> {
    Ok(identities::probe_agent(&reference)?)
}

#[tauri::command(async)]
fn create_identity(
    state: State<'_, AppState>,
    name: String,
    username: String,
    reference: String,
) -> Result<(), AppError> {
    state.store.create_identity(&identities::Identity {
        id: uuid::Uuid::new_v4().to_string(),
        name,
        username,
        provider: identities::IdentityProvider::SshAgent,
        reference,
    })?;
    Ok(())
}

#[tauri::command(async)]
fn delete_identity(state: State<'_, AppState>, identity_id: String) -> Result<(), AppError> {
    state.store.delete_identity(&identity_id)?;
    Ok(())
}

#[tauri::command(async)]
fn set_connection_group(
    app: AppHandle,
    state: State<'_, AppState>,
    server_ids: Vec<String>,
    group_name: String,
) -> Result<(), AppError> {
    let before = folder_defaults::capture_routes(&state.store)?;
    state.store.set_connection_group(&server_ids, &group_name)?;
    let result = folder_defaults::finish_route_change(&state, before);
    let _ = app.emit("library-changed", ());
    result
}

#[tauri::command(async)]
fn set_ssh_password(
    state: State<'_, AppState>,
    server_id: String,
    password: String,
    remember: bool,
) -> Result<(), AppError> {
    let password = zeroize::Zeroizing::new(password);
    state
        .store
        .set_ssh_password(&server_id, password.as_str(), remember)?;
    let affected = affected_server_ids(&state.store, &server_id)?;
    close_server_activity(&state, &affected)?;
    Ok(())
}

#[tauri::command(async)]
fn save_server(
    app: AppHandle,
    state: State<'_, AppState>,
    draft: ServerDraft,
) -> Result<ServerSaveResult, AppError> {
    let credentials_changed = draft.password.is_some() || draft.key_passphrase.is_some();
    let previous = draft
        .id
        .as_deref()
        .and_then(|id| state.store.get_server(id).ok());
    let saved = state.store.save_server(&draft)?;
    // Connectivity changes invalidate this server and every profile routed
    // through it. Metadata-only edits must not disturb unrelated activity.
    let changed = credentials_changed
        || !previous
            .as_ref()
            .is_some_and(|old| ssh::profile_key(old) == ssh::profile_key(&saved));
    let invalidated_server_ids = if changed {
        let affected = affected_server_ids(&state.store, &saved.id)?;
        close_server_activity(&state, &affected)?;
        affected
    } else {
        Vec::new()
    };
    if draft.appearance.is_some() {
        let _ = app.emit("library-changed", ());
    }
    Ok(ServerSaveResult {
        server: saved,
        invalidated_server_ids,
    })
}

#[tauri::command(async)]
fn rename_server(
    state: State<'_, AppState>,
    server_id: String,
    name: String,
) -> Result<ServerProfile, AppError> {
    Ok(state.store.rename_server(&server_id, &name)?)
}

#[tauri::command(async)]
fn delete_server(state: State<'_, AppState>, server_id: String) -> Result<(), AppError> {
    let affected = affected_server_ids(&state.store, &server_id)?;
    close_server_activity(&state, &affected)?;
    state.store.delete_server(&server_id)?;
    Ok(())
}

fn affected_server_ids(
    store: &storage::Store,
    changed_server_id: &str,
) -> Result<Vec<String>, AppError> {
    let profiles = store.list_servers()?;
    let mut affected = HashSet::from([changed_server_id.to_string()]);
    loop {
        let mut added = false;
        for profile in &profiles {
            if !affected.contains(&profile.id)
                && profile
                    .jump_host_id
                    .as_ref()
                    .is_some_and(|jump_id| affected.contains(jump_id))
            {
                affected.insert(profile.id.clone());
                added = true;
            }
        }
        if !added {
            break;
        }
    }
    let mut affected = affected.into_iter().collect::<Vec<_>>();
    affected.sort_unstable();
    Ok(affected)
}

fn close_server_activity(state: &AppState, server_ids: &[String]) -> Result<(), AppError> {
    for server_id in server_ids {
        for id in state.store.tunnel_ids(Some(server_id))? {
            tunnels::stop(&id)?;
        }
        log_stream::close_server(&state.log_streams, server_id);
        desktop_screen::close_routed(Some(server_id));
        terminal::close_server(&state.terminals, server_id);
        ssh::disconnect_server(server_id)?;
    }
    Ok(())
}

#[tauri::command(async)]
fn duplicate_server(
    state: State<'_, AppState>,
    server_id: String,
) -> Result<ServerProfile, AppError> {
    Ok(state.store.duplicate_server(&server_id)?)
}

#[tauri::command(async)]
fn get_cron_jobs(
    state: State<'_, AppState>,
    server_id: String,
    operation_id: Option<String>,
) -> Result<Vec<CronJob>, AppError> {
    Ok(providers::cron_jobs(
        &state.store,
        &server_id,
        operation_id.as_deref(),
    )?)
}

#[tauri::command(async)]
fn save_cron_job(
    state: State<'_, AppState>,
    server_id: String,
    input: CronJobInput,
    operation_id: Option<String>,
) -> Result<(), AppError> {
    Ok(providers::save_cron_job(
        &state.store,
        &server_id,
        &input,
        operation_id.as_deref(),
    )?)
}

#[tauri::command(async)]
fn cron_action(
    state: State<'_, AppState>,
    server_id: String,
    id: String,
    action: String,
    operation_id: Option<String>,
) -> Result<(), AppError> {
    Ok(providers::cron_action(
        &state.store,
        &server_id,
        &id,
        &action,
        operation_id.as_deref(),
    )?)
}

#[tauri::command(async)]
fn get_packages(
    state: State<'_, AppState>,
    server_id: String,
    query: String,
    upgrades_only: bool,
    offset: usize,
    limit: usize,
    operation_id: Option<String>,
) -> Result<PackagePage, AppError> {
    Ok(providers::packages(
        &state.store,
        &server_id,
        &query,
        upgrades_only,
        offset,
        limit,
        operation_id.as_deref(),
    )?)
}

#[tauri::command(async)]
fn get_package_details(
    state: State<'_, AppState>,
    server_id: String,
    name: String,
    operation_id: Option<String>,
) -> Result<String, AppError> {
    Ok(providers::package_details(
        &state.store,
        &server_id,
        &name,
        operation_id.as_deref(),
    )?)
}

#[tauri::command(async)]
fn package_action(
    state: State<'_, AppState>,
    server_id: String,
    action: String,
    name: Option<String>,
    operation_id: Option<String>,
) -> Result<String, AppError> {
    Ok(providers::package_action(
        &state.store,
        &server_id,
        &action,
        name.as_deref(),
        operation_id.as_deref(),
    )?)
}

#[tauri::command(async)]
fn get_accounts(
    state: State<'_, AppState>,
    server_id: String,
    operation_id: Option<String>,
) -> Result<AccountSnapshot, AppError> {
    Ok(providers::accounts(
        &state.store,
        &server_id,
        operation_id.as_deref(),
    )?)
}

#[tauri::command(async)]
fn create_user(
    state: State<'_, AppState>,
    server_id: String,
    input: UserCreateInput,
    operation_id: Option<String>,
) -> Result<(), AppError> {
    Ok(providers::create_user(
        &state.store,
        &server_id,
        &input,
        operation_id.as_deref(),
    )?)
}

#[tauri::command(async)]
fn account_action(
    state: State<'_, AppState>,
    server_id: String,
    action: String,
    name: String,
    value: Option<String>,
    operation_id: Option<String>,
) -> Result<(), AppError> {
    Ok(providers::account_action(
        &state.store,
        &server_id,
        &action,
        &name,
        value.as_deref(),
        operation_id.as_deref(),
    )?)
}

#[tauri::command(async)]
fn reset_user_password(
    state: State<'_, AppState>,
    server_id: String,
    name: String,
    password: String,
    operation_id: Option<String>,
) -> Result<(), AppError> {
    let password = Zeroizing::new(password);
    Ok(providers::reset_user_password(
        &state.store,
        &server_id,
        &name,
        password.as_str(),
        operation_id.as_deref(),
    )?)
}

#[tauri::command(async)]
fn get_compose_projects(
    state: State<'_, AppState>,
    server_id: String,
    operation_id: Option<String>,
) -> Result<Vec<ComposeProject>, AppError> {
    Ok(tier3::compose_projects(
        &state.store,
        &server_id,
        operation_id.as_deref(),
    )?)
}

#[tauri::command(async)]
fn compose_action(
    state: State<'_, AppState>,
    server_id: String,
    path: String,
    action: String,
    service: Option<String>,
    command: Option<String>,
    operation_id: Option<String>,
    lines: Option<u32>,
    since: Option<String>,
) -> Result<String, AppError> {
    Ok(tier3::compose_action(
        &state.store,
        &server_id,
        &path,
        &action,
        service.as_deref(),
        command.as_deref(),
        operation_id.as_deref(),
        lines,
        since.as_deref(),
    )?)
}

#[tauri::command(async)]
fn get_firewall(
    state: State<'_, AppState>,
    server_id: String,
    operation_id: Option<String>,
) -> Result<FirewallSnapshot, AppError> {
    Ok(tier3::firewall(
        &state.store,
        &server_id,
        operation_id.as_deref(),
    )?)
}

#[tauri::command(async)]
fn firewall_action(
    state: State<'_, AppState>,
    server_id: String,
    action: String,
    port: Option<u32>,
    protocol: Option<String>,
    source: Option<String>,
    operation_id: Option<String>,
) -> Result<(), AppError> {
    Ok(tier3::firewall_action(
        &state.store,
        &server_id,
        &action,
        port,
        protocol.as_deref(),
        source.as_deref(),
        operation_id.as_deref(),
    )?)
}

#[tauri::command(async)]
fn get_authorized_keys(
    state: State<'_, AppState>,
    server_id: String,
    operation_id: Option<String>,
) -> Result<Vec<AuthorizedKey>, AppError> {
    Ok(tier3::authorized_keys(
        &state.store,
        &server_id,
        operation_id.as_deref(),
    )?)
}

#[tauri::command(async)]
fn authorized_key_action(
    state: State<'_, AppState>,
    server_id: String,
    action: String,
    key: String,
    operation_id: Option<String>,
) -> Result<(), AppError> {
    Ok(tier3::authorized_key_action(
        &state.store,
        &server_id,
        &action,
        &key,
        operation_id.as_deref(),
    )?)
}

#[tauri::command(async)]
fn get_security_snapshot(
    state: State<'_, AppState>,
    server_id: String,
    operation_id: Option<String>,
) -> Result<SecuritySnapshot, AppError> {
    Ok(tier3::security(
        &state.store,
        &server_id,
        operation_id.as_deref(),
    )?)
}

#[tauri::command(async)]
fn run_quick_action(
    state: State<'_, AppState>,
    server_id: String,
    action: String,
    operation_id: Option<String>,
) -> Result<String, AppError> {
    Ok(tier3::quick_action(
        &state.store,
        &server_id,
        &action,
        operation_id.as_deref(),
    )?)
}

#[tauri::command(async)]
fn get_saved_commands(
    state: State<'_, AppState>,
    server_id: Option<String>,
    library: Option<bool>,
) -> Result<Vec<SavedCommand>, AppError> {
    if library == Some(true) {
        return Ok(state.store.list_library_commands()?);
    }
    Ok(state.store.list_saved_commands(server_id.as_deref())?)
}

#[tauri::command(async)]
fn save_saved_command(
    state: State<'_, AppState>,
    input: SavedCommandInput,
) -> Result<SavedCommand, AppError> {
    Ok(state.store.save_saved_command(&input)?)
}

#[tauri::command(async)]
fn delete_saved_command(state: State<'_, AppState>, id: String) -> Result<(), AppError> {
    Ok(state.store.delete_saved_command(&id)?)
}

#[tauri::command(async)]
fn run_saved_command(
    state: State<'_, AppState>,
    server_id: String,
    command: String,
    operation_id: Option<String>,
) -> Result<CommandResult, AppError> {
    Ok(tier3::run_command(
        &state.store,
        &server_id,
        &command,
        operation_id.as_deref(),
    )?)
}

#[tauri::command(async)]
fn run_saved_script(
    state: State<'_, AppState>,
    server_id: String,
    command_id: String,
    values: Vec<String>,
    paths: Vec<String>,
    expected_command: Option<String>,
    operation_id: Option<String>,
) -> Result<CommandResult, AppError> {
    Ok(saved_script::run(&state.store, &server_id, &command_id, &values, &paths, expected_command.as_deref(), operation_id.as_deref())?)
}

#[tauri::command(async)]
fn get_tunnels(
    state: State<'_, AppState>,
    server_id: String,
) -> Result<Vec<TunnelConfig>, AppError> {
    Ok(state.store.list_tunnels(&server_id)?)
}

#[tauri::command(async)]
fn list_library_tunnels(state: State<'_, AppState>) -> Result<serde_json::Value, AppError> {
    let tunnels = state.store.list_tunnels_for(None)?;
    let statuses = tunnels::statuses(&tunnels.iter().map(|tunnel| tunnel.id.clone()).collect::<Vec<_>>());
    Ok(serde_json::json!({ "tunnels": tunnels, "statuses": statuses }))
}

#[tauri::command(async)]
fn inspect_ssh_key(state: State<'_, AppState>, path: String, certificate: bool) -> Result<String, AppError> {
    let allowed = if certificate {
        state.store.list_servers()?.iter().any(|server| server.open_ssh.as_ref()
            .and_then(|reference| reference.certificate_path.as_deref()) == Some(path.as_str()))
    } else {
        scan_ssh_material()?.0.iter().any(|key| key.path == path)
    };
    if !allowed { return Err("The key is no longer in the library".to_string().into()); }
    if !certificate {
        if let Some(key) = ssh_ed448::load(std::path::Path::new(&path), None) {
            return Ok(ssh_ed448::fingerprint(&key)?);
        }
    }
    let mut command = std::process::Command::new("/usr/bin/ssh-keygen");
    command.env("LC_ALL", "C");
    command.args(if certificate { ["-L", "-f"] } else { ["-l", "-f"] });
    command.arg(path);
    let output = child_process::run(command, None, 32 * 1024, std::time::Duration::from_secs(5), None)?;
    if output.exit_code != 0 { return Err(output.stderr.trim().to_owned().into()); }
    Ok(output.stdout)
}

#[tauri::command(async)]
fn save_tunnel(state: State<'_, AppState>, input: TunnelInput) -> Result<TunnelConfig, AppError> {
    Ok(state.store.save_tunnel(&input)?)
}

#[tauri::command(async)]
fn delete_tunnel(state: State<'_, AppState>, id: String) -> Result<(), AppError> {
    Ok(state.store.delete_tunnel(&id)?)
}

#[tauri::command(async)]
fn get_tunnel_statuses(
    state: State<'_, AppState>,
    server_id: String,
) -> Result<Vec<TunnelStatus>, AppError> {
    let ids = state
        .store
        .list_tunnels(&server_id)?
        .into_iter()
        .map(|tunnel| tunnel.id)
        .collect::<Vec<_>>();
    Ok(tunnels::statuses(&ids))
}

#[tauri::command(async)]
fn start_tunnel(state: State<'_, AppState>, id: String) -> Result<TunnelStatus, AppError> {
    let tunnel = state.store.get_tunnel(&id)?;
    Ok(tunnels::start(state.store.clone(), tunnel)?)
}

#[tauri::command(async)]
fn stop_tunnel(id: String) -> Result<(), AppError> {
    Ok(tunnels::stop(&id)?)
}

#[tauri::command(async)]
fn connect_server(
    state: State<'_, AppState>,
    server_id: String,
    operation_id: Option<String>,
) -> Result<ServerConnection, AppError> {
    Ok(providers::connect(
        &state.store,
        &server_id,
        operation_id.as_deref(),
    )?)
}

#[tauri::command(async)]
fn replace_host_key(
    state: State<'_, AppState>,
    server_id: String,
    expected_host: String,
    expected_port: u16,
    expected_fingerprint: String,
) -> Result<(), AppError> {
    Ok(ssh::replace_host_key(
        &state.store,
        &server_id,
        &expected_host,
        expected_port,
        &expected_fingerprint,
    )?)
}

#[tauri::command(async)]
fn accept_host_key(
    state: State<'_, AppState>,
    server_id: String,
    expected_host: String,
    expected_port: u16,
    expected_fingerprint: String,
) -> Result<(), AppError> {
    Ok(ssh::accept_host_key(
        &state.store,
        &server_id,
        &expected_host,
        expected_port,
        &expected_fingerprint,
    )?)
}

#[tauri::command(async)]
fn get_server_capabilities(
    state: State<'_, AppState>,
    server_id: String,
    operation_id: Option<String>,
) -> Result<ServerCapabilities, AppError> {
    Ok(ssh::with_client(
        &state.store,
        &server_id,
        operation_id.as_deref(),
        |client, _| ssh::detect_capabilities(client),
    )?)
}

#[tauri::command(async)]
fn refresh_remote_host(
    app: AppHandle,
    state: State<'_, AppState>,
    server_id: String,
    if_stale: bool,
    public_ip: bool,
    operation_id: Option<String>,
) -> Result<Option<remote_host::HostInfo>, AppError> {
    let info = remote_host::refresh(&state.store, &server_id, if_stale, public_ip, operation_id.as_deref())?;
    if info.is_some() {
        let _ = app.emit("library-changed", ());
    }
    Ok(info)
}

#[tauri::command(async)]
fn get_dashboard(
    state: State<'_, AppState>,
    server_id: String,
    operation_id: Option<String>,
) -> Result<Vec<DashboardCard>, AppError> {
    Ok(providers::dashboard(
        &state.store,
        &server_id,
        operation_id.as_deref(),
    )?)
}

#[tauri::command(async)]
fn get_monitor_sample(
    state: State<'_, AppState>,
    server_id: String,
    operation_id: String,
) -> Result<providers::MonitorSample, AppError> {
    Ok(providers::monitor_sample(&state.store, &server_id, &operation_id)?)
}

#[tauri::command(async)]
fn get_disk_snapshot(
    state: State<'_, AppState>,
    server_id: String,
    operation_id: Option<String>,
) -> Result<DiskExplorerSnapshot, AppError> {
    Ok(disk::disk_snapshot(
        &state.store,
        &server_id,
        operation_id.as_deref(),
    )?)
}

#[tauri::command(async)]
fn get_disk_varlog(
    state: State<'_, AppState>,
    server_id: String,
    operation_id: Option<String>,
) -> Result<Vec<LargestDirectory>, AppError> {
    Ok(disk::varlog_usage(
        &state.store,
        &server_id,
        operation_id.as_deref(),
    )?)
}

#[tauri::command(async)]
fn get_processes(
    state: State<'_, AppState>,
    server_id: String,
    offset: usize,
    limit: usize,
    operation_id: Option<String>,
) -> Result<Page<ProcessInfo>, AppError> {
    Ok(providers::processes(
        &state.store,
        &server_id,
        offset,
        limit,
        operation_id.as_deref(),
    )?)
}

#[tauri::command(async)]
fn signal_process(
    state: State<'_, AppState>,
    server_id: String,
    pid: u32,
    force: bool,
    operation_id: Option<String>,
) -> Result<(), AppError> {
    Ok(providers::signal_process(
        &state.store,
        &server_id,
        pid,
        force,
        operation_id.as_deref(),
    )?)
}

#[tauri::command(async)]
fn get_services(
    state: State<'_, AppState>,
    server_id: String,
    offset: usize,
    limit: usize,
    operation_id: Option<String>,
) -> Result<Page<ServiceInfo>, AppError> {
    Ok(providers::services(
        &state.store,
        &server_id,
        offset,
        limit,
        operation_id.as_deref(),
    )?)
}

#[tauri::command(async)]
fn get_service_details(
    state: State<'_, AppState>,
    server_id: String,
    service: String,
    operation_id: Option<String>,
) -> Result<ServiceDetails, AppError> {
    Ok(providers::service_details(
        &state.store,
        &server_id,
        &service,
        operation_id.as_deref(),
    )?)
}

#[tauri::command(async)]
fn service_action(
    state: State<'_, AppState>,
    server_id: String,
    service: String,
    action: String,
    operation_id: Option<String>,
) -> Result<(), AppError> {
    Ok(providers::service_action(
        &state.store,
        &server_id,
        &service,
        &action,
        operation_id.as_deref(),
    )?)
}

#[tauri::command(async)]
fn get_docker(
    state: State<'_, AppState>,
    server_id: String,
    section: String,
    offset: usize,
    limit: usize,
    operation_id: Option<String>,
) -> Result<DockerPage, AppError> {
    Ok(providers::docker_snapshot(
        &state.store,
        &server_id,
        &section,
        offset,
        limit,
        operation_id.as_deref(),
    )?)
}

#[tauri::command(async)]
fn docker_action(
    state: State<'_, AppState>,
    server_id: String,
    action: String,
    target: String,
    operation_id: Option<String>,
) -> Result<(), AppError> {
    Ok(providers::docker_action(
        &state.store,
        &server_id,
        &action,
        &target,
        operation_id.as_deref(),
    )?)
}

#[tauri::command(async)]
fn container_exec(
    state: State<'_, AppState>,
    server_id: String,
    container: String,
    operation_id: Option<String>,
) -> Result<ContainerExec, AppError> {
    Ok(providers::container_exec(
        &state.store,
        &server_id,
        &container,
        operation_id.as_deref(),
    )?)
}

#[tauri::command(async)]
fn docker_logs(
    state: State<'_, AppState>,
    server_id: String,
    container: String,
    lines: u32,
    since: Option<String>,
    operation_id: Option<String>,
) -> Result<String, AppError> {
    Ok(providers::docker_logs(
        &state.store,
        &server_id,
        &container,
        lines,
        since.as_deref(),
        operation_id.as_deref(),
    )?)
}

#[tauri::command(async)]
fn docker_inspect(
    state: State<'_, AppState>,
    server_id: String,
    target: String,
    kind: String,
    operation_id: Option<String>,
) -> Result<String, AppError> {
    Ok(providers::docker_inspect(
        &state.store,
        &server_id,
        &target,
        &kind,
        operation_id.as_deref(),
    )?)
}

#[tauri::command(async)]
fn docker_pull(
    state: State<'_, AppState>,
    server_id: String,
    image: String,
    operation_id: Option<String>,
) -> Result<String, AppError> {
    Ok(providers::docker_pull(
        &state.store,
        &server_id,
        &image,
        operation_id.as_deref(),
    )?)
}

#[tauri::command(async)]
fn docker_create(
    state: State<'_, AppState>,
    server_id: String,
    input: DockerCreateInput,
    operation_id: Option<String>,
) -> Result<String, AppError> {
    Ok(providers::docker_create(
        &state.store,
        &server_id,
        &input,
        operation_id.as_deref(),
    )?)
}

#[tauri::command(async)]
fn get_logs(
    state: State<'_, AppState>,
    server_id: String,
    request: LogsRequest,
    operation_id: Option<String>,
) -> Result<String, AppError> {
    Ok(providers::logs(
        &state.store,
        &server_id,
        &request,
        operation_id.as_deref(),
    )?)
}

#[tauri::command(async)]
fn get_log_files(
    state: State<'_, AppState>,
    server_id: String,
    operation_id: Option<String>,
) -> Result<Vec<String>, AppError> {
    Ok(providers::log_files(
        &state.store,
        &server_id,
        operation_id.as_deref(),
    )?)
}

#[tauri::command(async)]
fn start_log_stream(
    app: AppHandle,
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    request: LogStreamRequest,
) -> Result<LogStreamStarted, AppError> {
    let started = log_stream::start(
        app.clone(),
        state.store.clone(),
        state.log_streams.clone(),
        request,
    )?;
    desktop_windows::own_log(&app, window.label(), &started.session_id)?;
    Ok(started)
}

#[tauri::command]
fn close_log_stream(state: State<'_, AppState>, session_id: String) -> Result<(), AppError> {
    Ok(log_stream::close(&state.log_streams, &session_id)?)
}

#[tauri::command(async)]
fn get_ports(
    state: State<'_, AppState>,
    server_id: String,
    offset: usize,
    limit: usize,
    operation_id: Option<String>,
) -> Result<Page<PortInfo>, AppError> {
    Ok(providers::ports(
        &state.store,
        &server_id,
        offset,
        limit,
        operation_id.as_deref(),
    )?)
}

#[tauri::command(async)]
fn list_remote_files(
    state: State<'_, AppState>,
    server_id: String,
    request: RemotePathRequest,
    operation_id: Option<String>,
) -> Result<Page<RemoteFile>, AppError> {
    Ok(providers::list_files(
        &state.store,
        &server_id,
        &request,
        operation_id.as_deref(),
    )?)
}

#[tauri::command(async)]
fn read_remote_file(
    state: State<'_, AppState>,
    server_id: String,
    path: String,
    operation_id: Option<String>,
) -> Result<String, AppError> {
    Ok(providers::read_file(&state.store, &server_id, &path, operation_id.as_deref())?)
}

#[tauri::command(async)]
fn open_remote_text(
    state: State<'_, AppState>,
    server_id: String,
    path: String,
    operation_id: Option<String>,
) -> Result<serde_json::Value, AppError> {
    let route = transfer_queue::route_key(&state.store, &server_id)?;
    let content = providers::read_text_file(
        &state.store,
        &server_id,
        &path,
        operation_id.as_deref(),
        true,
    )?;
    if transfer_queue::route_key(&state.store, &server_id)? != route {
        return Err("The connection changed while the file was opening. Open it again.".to_string().into());
    }
    let revision = providers::editor_revision(content.as_bytes());
    Ok(serde_json::json!({ "content": content, "revision": revision, "route": route }))
}

#[tauri::command(async)]
fn write_remote_file(
    state: State<'_, AppState>,
    server_id: String,
    path: String,
    content: String,
    operation_id: Option<String>,
) -> Result<(), AppError> {
    Ok(providers::write_file(&state.store, &server_id, &path, &content, operation_id.as_deref())?)
}

#[tauri::command(async)]
fn save_remote_text(
    state: State<'_, AppState>,
    server_id: String,
    path: String,
    content: String,
    revision: String,
    route: String,
    operation_id: Option<String>,
) -> Result<String, AppError> {
    providers::write_file_if_current(
        &state.store,
        &server_id,
        &path,
        &content,
        Some((&revision, &route)),
        operation_id.as_deref(),
    )?;
    Ok(providers::editor_revision(content.as_bytes()))
}

#[tauri::command(async)]
fn remote_file_action(
    state: State<'_, AppState>,
    server_id: String,
    action: String,
    path: String,
    target: Option<String>,
    mode: Option<String>,
    operation_id: Option<String>,
) -> Result<(), AppError> {
    Ok(providers::file_action(
        &state.store,
        &server_id,
        &action,
        &path,
        target,
        mode,
        operation_id.as_deref(),
    )?)
}

#[tauri::command(async)]
fn upload_path(
    app: AppHandle,
    state: State<'_, AppState>,
    server_id: String,
    local_path: String,
    remote_path: String,
    overwrite: bool,
    operation_id: Option<String>,
) -> Result<TransferProgress, AppError> {
    Ok(providers::upload_path(
        &state.store,
        &server_id,
        &local_path,
        &remote_path,
        overwrite,
        app,
        providers::TransferOptions { operation_id: operation_id.as_deref(), queue_id: None, sync: None },
    )?)
}

#[tauri::command(async)]
fn download_path(
    app: AppHandle,
    state: State<'_, AppState>,
    server_id: String,
    remote_path: String,
    local_path: String,
    operation_id: Option<String>,
) -> Result<TransferProgress, AppError> {
    Ok(providers::download_path(
        &state.store,
        &server_id,
        &remote_path,
        &local_path,
        app,
        providers::TransferOptions { operation_id: operation_id.as_deref(), queue_id: None, sync: None },
    )?)
}

#[tauri::command(async)]
fn cancel_operation(operation_id: String) -> Result<(), AppError> {
    Ok(ssh::cancel_operation(&operation_id)?)
}

#[tauri::command(async)]
fn background_activity(state: State<'_, AppState>, queue: State<'_, transfer_queue::TransferQueue>, server_id: Option<String>) -> Result<serde_json::Value, AppError> {
    let tunnel_ids = state.store.tunnel_ids(server_id.as_deref())?;
    let tunnels=tunnels::statuses(&tunnel_ids).into_iter().filter(|t|t.running).count();
    Ok(serde_json::json!({"tunnels":tunnels,"transfers":queue.pending_count(server_id.as_deref())}))
}

#[tauri::command(async)]
fn connection_health(
    state: State<'_, AppState>,
    server_ids: Vec<String>,
    session_ids: Vec<String>,
) -> Result<serde_json::Value, AppError> {
    if server_ids.len() > 64 || session_ids.len() > 512 {
        return Err("Too many sessions to check at once".to_string().into());
    }
    let (sessions, active_servers) = {
        let terminals = state.terminals.lock().map_err(|e| e.to_string())?;
        let sessions: std::collections::HashMap<_, _> = session_ids.into_iter()
            .map(|id| { let live = terminals.contains_key(&id); (id, live) }).collect();
        let servers: std::collections::HashSet<_> = terminals.values()
            .map(|terminal| terminal.server_id.clone()).collect();
        (sessions, servers)
    };
    let mut connections = std::collections::HashMap::new();
    for id in server_ids {
        let connected = match state.store.get_server(&id) {
            Ok(profile) if profile.auth_method == models::AuthMethod::OpenSsh => openssh_pool::ready(&profile),
            Ok(_) => active_servers.contains(&id) || ssh::cached_is_connected(&id),
            Err(_) => false,
        };
        connections.insert(id, connected);
    }
    Ok(serde_json::json!({ "sessions": sessions, "connections": connections }))
}

#[tauri::command(async)]
fn shared_ssh_ready(state: State<'_, AppState>, server_id: String) -> Result<bool, AppError> {
    Ok(openssh_pool::ready(&state.store.get_server(&server_id)?))
}

#[tauri::command(async)]
fn disconnect_server(state: State<'_, AppState>, server_id: String) -> Result<(), AppError> {
    // Explicit disconnect also closes independent forwarding sessions for this profile.
    // Tunnel definitions remain saved and can be started again later.
    for id in state.store.tunnel_ids(Some(&server_id))? {
        tunnels::stop(&id)?;
    }
    log_stream::close_server(&state.log_streams, &server_id);
    desktop_screen::close_routed(Some(&server_id));
    terminal::close_server(&state.terminals, &server_id);
    state.store.forget_session_password(&server_id);
    Ok(ssh::disconnect_server(&server_id)?)
}

#[tauri::command(async)]
fn start_terminal(
    app: AppHandle,
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    request: TerminalRequest,
    engine_id: String,
    operation_id: Option<String>,
    mosh_session: Option<bool>,
    x11_session: Option<bool>,
) -> Result<TerminalStarted, AppError> {
    let engine=app.state::<ghostty::EngineService>();
    let output=engine.bind(window.label(),&engine_id)?;
    let start = if mosh_session.unwrap_or_default() { mosh::start }
        else if x11_session.unwrap_or_default() { openssh::start_x11 } else { terminal::start };
    let started = start(
        output,
        state.store.clone(),
        state.terminals.clone(),
        request,
        operation_id.as_deref(),
    )?;
    mount_started_terminal(&app, window.label(), &state.terminals, engine_id, started)
}

#[tauri::command]
fn start_local_terminal(
    app: AppHandle,
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    request: LocalTerminalRequest,
    engine_id: String,
) -> Result<TerminalStarted, AppError> {
    let engine=app.state::<ghostty::EngineService>();
    let output=engine.bind(window.label(),&engine_id)?;
    let started = local_pty::start(
        output,
        state.terminals.clone(),
        request,
    )?;
    mount_started_terminal(&app, window.label(), &state.terminals, engine_id, started)
}

fn mount_started_terminal(
    app: &AppHandle,
    window: &str,
    terminals: &TerminalSessions,
    engine_id: String,
    started: TerminalStarted,
) -> Result<TerminalStarted, AppError> {
    let result = desktop_windows::own(app, window, &started.session_id).and_then(|()| {
        app.state::<ghostty::EngineService>().activate(engine_id, terminals.clone(), started.session_id.clone())
    });
    if let Err(error) = result {
        let _ = terminal::close(terminals, &started.session_id);
        return Err(error.into());
    }
    Ok(started)
}

#[tauri::command(async)]
fn save_session(app: AppHandle, window: tauri::WebviewWindow, contents: String) -> Result<(), AppError> {
    let _: serde_json::Value = serde_json::from_str(&contents).map_err(|_| "Invalid session data".to_string())?;
    Ok(layout_files::private_write(&desktop_windows::session_path(&app, window.label())?, contents.as_bytes())?)
}

#[tauri::command(async)]
fn load_session(app: AppHandle, window: tauri::WebviewWindow) -> Result<Option<String>, AppError> {
    let path = desktop_windows::session_path(&app, window.label())?;
    if !path.exists() { return Ok(None); }
    Ok(Some(layout_files::read(&path)?))
}

fn workspace_directory(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(library_profiles::data_path(app).join("workspaces"))
}
#[tauri::command(async)]
fn list_workspaces(app: AppHandle) -> Result<layout_files::WorkspaceList, AppError> { Ok(layout_files::list(&workspace_directory(&app)?)?) }
#[tauri::command(async)]
fn save_workspace(app: AppHandle, id: Option<String>, name: String, layout: serde_json::Value) -> Result<layout_files::WorkspaceFile, AppError> { Ok(layout_files::save(&workspace_directory(&app)?, id.as_deref(), &name, layout)?) }
#[tauri::command(async)]
fn load_workspace(app: AppHandle, id: String) -> Result<layout_files::WorkspaceFile, AppError> { Ok(layout_files::load(&workspace_directory(&app)?, &id)?) }
#[tauri::command(async)]
fn delete_workspace(app: AppHandle, id: String) -> Result<(), AppError> { Ok(layout_files::remove(&workspace_directory(&app)?, &id)?) }
#[tauri::command]
fn new_workspace_window(app: AppHandle, layout_id: Option<String>) -> Result<String, AppError> {
    if let Some(id) = &layout_id { layout_files::load(&workspace_directory(&app)?, id)?; }
    Ok(desktop_windows::new_window(&app, layout_id.as_deref())?)
}
#[tauri::command]
fn set_window_restore(app: AppHandle, window: tauri::WebviewWindow, enabled: bool) -> Result<(), AppError> {
    Ok(desktop_windows::set_restore(&app, window.label(), enabled)?)
}
#[tauri::command]
fn request_app_quit(app: AppHandle) -> Result<(), AppError> { Ok(desktop_windows::request_quit(&app)?) }

#[tauri::command]
async fn request_app_restart(app: AppHandle) -> Result<(), AppError> {
    let result=desktop_windows::request_restart(&app)?;
    tauri::async_runtime::spawn_blocking(move || result.recv_timeout(std::time::Duration::from_secs(125)).map_err(|_| "Restart cancelled because a window did not finish saving".to_string())?)
        .await.map_err(|error|error.to_string())??;
    Ok(())
}
#[tauri::command]
fn cancel_app_shutdown(app: AppHandle, token: String) -> Result<(), AppError> { Ok(desktop_windows::cancel_shutdown(&app,&token)?) }

#[tauri::command]
fn pending_quit(app: AppHandle, window: tauri::WebviewWindow) -> Option<serde_json::Value> { desktop_windows::pending_quit(&app, window.label()) }
#[tauri::command]
fn acknowledge_quit(app: AppHandle, window: tauri::WebviewWindow, token: String, ready: bool) -> Result<(), AppError> { Ok(desktop_windows::acknowledge_quit(&app, window.label(), &token, ready)?) }

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RemoteEditOpened {
    id: String,
    local_path: String,
    /// Shell command that opens the local copy in the user's editor.
    command: String,
}

#[tauri::command(async)]
fn start_remote_edit(
    app: AppHandle,
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    edits: State<'_, remote_edit::RemoteEdits>,
    server_id: String,
    path: String,
    editor: Option<String>,
) -> Result<RemoteEditOpened, AppError> {
    let started = remote_edit::start(
        app,
        window.label().to_owned(),
        state.store.clone(),
        edits.inner().clone(),
        server_id,
        path,
    )?;
    Ok(RemoteEditOpened {
        // --wait keeps GUI editors alive while the file is open, so the session ends with them.
        command: editor::login_shell_command(&editor::invocation(
            &editor::editor(editor.as_deref()),
            &started.local_path,
            None,
            None,
            true,
        )),
        id: started.id,
        local_path: started.local_path,
    })
}

/// Opens a local file (a `file:line` link) in the editor. Returns the command for a terminal
/// pane, or None when a GUI editor was started directly.
#[tauri::command(async)]
fn open_in_editor(
    path: String,
    line: Option<u32>,
    column: Option<u32>,
    editor: Option<String>,
) -> Result<Option<String>, AppError> {
    let editor = editor::editor(editor.as_deref());
    let invocation = editor::invocation(&editor, &path, line, column, false);
    if editor::is_gui_editor(&editor) {
        editor::spawn_detached(&invocation)?;
        return Ok(None);
    }
    Ok(Some(editor::login_shell_command(&invocation)))
}

/// Launches the configured host and folder via VS Code's Remote - SSH extension.
#[tauri::command(async)]
fn open_remote_directory_in_vscode(
    state: State<'_, AppState>,
    server_id: String,
    path: String,
) -> Result<(), AppError> {
    let profile = state.store.get_server(&server_id)?;
    editor::open_remote_directory_in_vscode(&profile, &path)?;
    Ok(())
}

/// Which of the candidate paths (relative to `base`, or `~/...`) are existing files.
#[tauri::command(async)]
fn resolve_paths(base: Option<String>, candidates: Vec<String>) -> Vec<Option<String>> {
    let home = dirs::home_dir();
    candidates
        .iter()
        .map(|candidate| {
            let path = match (candidate.strip_prefix("~/"), &home) {
                (Some(rest), Some(home)) => home.join(rest),
                _ if candidate.starts_with('/') => PathBuf::from(candidate),
                _ => PathBuf::from(base.as_ref()?).join(candidate),
            };
            path.is_file().then(|| path.display().to_string())
        })
        .collect()
}

/// `preferred` if nothing listens on it locally, otherwise a free port chosen by the system.
#[tauri::command]
fn free_local_port(preferred: u16) -> Result<u16, AppError> {
    if preferred >= 1024 && std::net::TcpListener::bind(("127.0.0.1", preferred)).is_ok() {
        return Ok(preferred);
    }
    let listener = std::net::TcpListener::bind(("127.0.0.1", 0))
        .map_err(|error| format!("Could not find a free local port: {error}"))?;
    Ok(listener
        .local_addr()
        .map_err(|error| format!("Could not find a free local port: {error}"))?
        .port())
}

static QUICK_SHORTCUT: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

/// Applies the quick terminal settings and (re)registers its global hotkey. Fails when the
/// desktop does not allow global hotkeys (GNOME on Wayland); `ternway --toggle-quick` works there.
#[tauri::command]
fn configure_quick_terminal(
    app: AppHandle,
    position: String,
    size: String,
    autohide: bool,
    shortcut: Option<String>,
) -> Result<(), AppError> {
    use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
    quick::configure(quick::QuickConfig {
        position,
        size,
        autohide,
    });
    let mut current = QUICK_SHORTCUT
        .lock()
        .map_err(|_| "Quick terminal lock was poisoned".to_string())?;
    if *current == shortcut {
        return Ok(());
    }
    if let Some(previous) = current.take() {
        let _ = app.global_shortcut().unregister(previous.as_str());
    }
    if let Some(accelerator) = shortcut {
        app.global_shortcut()
            .on_shortcut(accelerator.as_str(), |app, _shortcut, event| {
                if event.state == ShortcutState::Pressed {
                    quick::toggle(app);
                }
            })
            .map_err(|error| {
                format!("Could not register the quick terminal hotkey {accelerator}: {error}")
            })?;
        *current = Some(accelerator);
    }
    Ok(())
}

#[tauri::command]
fn toggle_quick_terminal(app: AppHandle) {
    quick::toggle(&app);
}

#[tauri::command]
fn overwrite_remote_edit(
    edits: State<'_, remote_edit::RemoteEdits>,
    id: String,
) -> Result<(), AppError> {
    Ok(remote_edit::overwrite(&edits, &id)?)
}

#[tauri::command(async)]
fn list_remote_edit_recoveries(app: AppHandle, edits: State<'_, remote_edit::RemoteEdits>) -> Result<Vec<remote_edit::Recovery>, AppError> { Ok(remote_edit::recoveries(&app, &edits)?) }

#[tauri::command(async)]
fn retry_remote_edit_recovery(app: AppHandle, state: State<'_, AppState>, edits: State<'_, remote_edit::RemoteEdits>, id: String, overwrite: bool) -> Result<(), AppError> { Ok(remote_edit::retry_recovery(&app, &edits, &state.store, &id, overwrite)?) }

#[tauri::command(async)]
fn flush_remote_edit(edits: State<'_, remote_edit::RemoteEdits>, id: String) -> Result<(), AppError> { Ok(remote_edit::flush(&edits, &id)?) }

#[tauri::command(async)]
fn finish_remote_edit(
    edits: State<'_, remote_edit::RemoteEdits>,
    id: String,
) -> Result<(), AppError> {
    Ok(remote_edit::finish(&edits, &id)?)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AppMetadata {
    version: String,
    os: &'static str,
    arch: &'static str,
    commit: &'static str,
    debug: bool,
    /// Empty when the built-in updater can replace this installation.
    update_unsupported_reason: &'static str,
}

#[tauri::command]
fn app_metadata(app: AppHandle) -> AppMetadata {
    // Only packaged installations can replace themselves; source builds get release links.
    let executable = std::env::current_exe().ok();
    let reason = update_support::unsupported_reason(
        cfg!(debug_assertions),
        std::env::consts::OS,
        tauri::utils::platform::bundle_type().is_some(),
        executable.as_deref(),
    );
    AppMetadata {
        version: app.package_info().version.to_string(),
        os: std::env::consts::OS,
        arch: std::env::consts::ARCH,
        commit: option_env!("TERNWAY_BUILD_COMMIT").unwrap_or(""),
        debug: cfg!(debug_assertions),
        update_unsupported_reason: reason,
    }
}

#[tauri::command(async)]
fn load_config(
    app: AppHandle,
    watcher: State<'_, config::ConfigWatcher>,
) -> Result<config::LoadedConfig, AppError> {
    Ok(config::load(&app, &watcher)?)
}

#[tauri::command(async)]
fn save_config_settings(app: AppHandle, profile: Option<String>, expected_revision: String, updates: Vec<config::ConfigUpdate>) -> Result<(), AppError> {
    config_edit::save_at(&config::config_path()?, profile.as_deref(), &expected_revision, &updates)?;
    let _ = app.emit("config-changed", ());
    Ok(())
}

#[tauri::command(async)]
fn import_ghostty_config() -> Result<Vec<config::ConfigEntry>, AppError> {
    Ok(config::import_ghostty_config()?)
}

#[tauri::command(async)]
fn save_workspace_preference(
    app: AppHandle,
    watcher: State<'_, config::ConfigWatcher>,
    key: String,
    value: String,
) -> Result<(), AppError> {
    let path = config::config_path()?;
    if !path.exists() {
        config::load(&app, &watcher)?;
    }
    config_edit::save_preference_at(&path, key, value)?;
    let _ = app.emit("config-changed", ());
    Ok(())
}
#[tauri::command(async)]
fn create_config_profile(app: AppHandle, name: String) -> Result<(), AppError> {
    config_edit::create_at(&config::config_path()?, &name)?;
    let _ = app.emit("config-changed", ());
    Ok(())
}
#[tauri::command(async)]
fn delete_config_profile(app: AppHandle, name: String, expected_revision: String) -> Result<(), AppError> {
    config_edit::delete_at(&config::config_path()?, &name, &expected_revision)?;
    let _ = app.emit("config-changed", ());
    Ok(())
}

#[tauri::command(async)]
fn load_theme(name: String) -> Result<Vec<config::ConfigEntry>, AppError> {
    Ok(config::load_theme(&name)?)
}

#[tauri::command]
fn open_config_file(app: AppHandle) -> Result<(), AppError> {
    use tauri_plugin_opener::OpenerExt;
    let path = config::config_path()?;
    app.opener()
        .open_path(path.display().to_string(), None::<&str>)
        .map_err(|error| format!("Could not open {}: {error}", path.display()))?;
    Ok(())
}

#[tauri::command]
fn terminal_input(
    state: State<'_, AppState>,
    session_id: String,
    data: String,
) -> Result<(), AppError> {
    Ok(terminal::input(&state.terminals, &session_id, data)?)
}

#[tauri::command]
fn terminal_resize(state: State<'_, AppState>, request: TerminalResize) -> Result<(), AppError> {
    Ok(terminal::resize(&state.terminals, request)?)
}

#[tauri::command]
fn terminal_ack(
    state: State<'_, AppState>,
    session_id: String,
    bytes: usize,
) -> Result<(), AppError> {
    Ok(terminal::ack(&state.terminals, &session_id, bytes)?)
}

#[tauri::command(async)]
fn terminal_activities(state: State<'_, AppState>, session_ids: Vec<String>) -> Result<std::collections::HashMap<String, terminal::TerminalActivity>, AppError> {
    Ok(terminal::activities(&state.terminals, &session_ids)?)
}

#[tauri::command]
fn close_terminal(state: State<'_, AppState>, session_id: String) -> Result<(), AppError> {
    Ok(terminal::close(&state.terminals, &session_id)?)
}

fn scan_ssh_material() -> Result<(Vec<SshKey>, Vec<SshConfigEntry>), String> {
    let Some(home) = dirs::home_dir() else {
        return Ok((Vec::new(), Vec::new()));
    };
    let ssh_dir = home.join(".ssh");
    let mut keys = Vec::new();
    if let Ok(entries) = fs::read_dir(&ssh_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(metadata) = entry.metadata() else {
                continue;
            };
            if !metadata.is_file()
                || path
                    .file_name()
                    .and_then(|value| value.to_str())
                    .is_some_and(|name| {
                        name.ends_with(".pub")
                            || ["config", "known_hosts", "authorized_keys"].contains(&name)
                    })
            {
                continue;
            }
            let name = path
                .file_name()
                .and_then(|value| value.to_str())
                .unwrap_or_default();
            let key_like =
                name.starts_with("id_") || name.ends_with(".pem") || name.ends_with(".key");
            if key_like {
                keys.push(SshKey {
                    path: path.to_string_lossy().to_string(),
                    name: name.to_string(),
                    kind: if name.starts_with("id_ed25519") {
                        "Ed25519"
                    } else if name.starts_with("id_ed448") {
                        "Ed448"
                    } else if name.starts_with("id_rsa") {
                        "RSA"
                    } else if name.starts_with("id_ecdsa") {
                        "ECDSA"
                    } else {
                        "Private key"
                    }
                    .to_string(),
                    size_bytes: metadata.len(),
                });
            }
        }
    }
    keys.sort_by(|left, right| left.name.cmp(&right.name));
    Ok((keys, parse_ssh_config(&ssh_dir.join("config"))))
}

fn parse_ssh_config(path: &std::path::Path) -> Vec<SshConfigEntry> {
    ssh_config::read(path).unwrap_or_default()
}

#[tauri::command(async)]
fn read_ssh_config(path: String) -> Result<Vec<SshConfigEntry>, String> {
    let path = if let Some(tail) = path.strip_prefix("~/") {
        dirs::home_dir()
            .ok_or("Home directory unavailable")?
            .join(tail)
    } else {
        std::path::PathBuf::from(path)
    };
    ssh_config::read(&path)
}

fn monitor_for_window<R: Runtime>(window: &WebviewWindow<R>) -> Option<tauri::Monitor> {
    window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| window.primary_monitor().ok().flatten())
        .or_else(|| {
            window
                .available_monitors()
                .ok()
                .and_then(|monitors| monitors.into_iter().next())
        })
}

fn fit_initial_window_to_work_area<R: Runtime>(window: &WebviewWindow<R>) {
    let Some(monitor) = monitor_for_window(window) else {
        return;
    };
    // Hidden GTK windows may not have their configured size yet. Compute from the
    // logical startup dimensions rather than feeding unrealized geometry back in.
    let Some(geometry) = window_geometry::initial_geometry(
        *monitor.work_area(),
        tauri::PhysicalRect {
            position: *monitor.position(),
            size: *monitor.size(),
        },
        monitor.scale_factor(),
    ) else {
        return;
    };
    let _ = window.set_min_size(Some(geometry.minimum));
    let _ = window.set_size(geometry.size);
    let _ = window.set_position(geometry.position);
}

pub fn run() {
    tauri::Builder::default()
        // First, so a second launch reaches the running app instead of starting another.
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            if launch_shortcuts::receive(app, &argv) {
                return;
            }
            if argv.iter().any(|argument| argument == quick::TOGGLE_FLAG) {
                quick::toggle(app);
            } else if let Some(window) = desktop_windows::focused(app) {
                let _ = window.show();
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(launch_shortcuts::LaunchQueue::default())
        .manage(config::ConfigWatcher::default())
        .manage(ghostty::EngineService::default())
        .manage(remote_edit::RemoteEdits::default())
        .manage(ftps::Sessions::default())
        .setup(|app| {
            #[cfg(target_os = "linux")]
            terminal_window::watch_desktop_theme(app.handle().clone());
            app.set_menu(app_menu::build(app.handle())?)?;
            app.on_menu_event(app_menu::handle);
            let profiles = library_profiles::LibraryProfiles::open(app.path().app_local_data_dir()?)
                .map_err(std::io::Error::other)?;
            let data_dir = profiles.active_path();
            app.manage(profiles);
            if let Err(error) = local_pty::install_shell_integration(&data_dir) {
                eprintln!("ternway shell integration unavailable: {error}");
            }
            let state = AppState::open(data_dir.clone()).map_err(std::io::Error::other)?;
            app.manage(state);
            app.manage(transfer_queue::TransferQueue::open_recovering(data_dir.join("transfers.json")).map_err(std::io::Error::other)?);
            vault_lock::install(app.handle());
            desktop_windows::setup(app.handle()).map_err(std::io::Error::other)?;
            // `ternway --toggle-quick` as the first launch opens only the quick terminal.
            let quick_only = std::env::args().any(|argument| argument == quick::TOGGLE_FLAG);
            if let Some(window) = app.get_webview_window("main") {
                fit_initial_window_to_work_area(&window);
                if !quick_only {
                    window.show()?;
                }
            }
            launch_shortcuts::receive(app.handle(), &std::env::args().collect::<Vec<_>>());
            if quick_only {
                match config::load(app.handle(), &app.state::<config::ConfigWatcher>()) {
                    Ok(config) => quick::configure(quick::QuickConfig::from_entries(&config.entries)),
                    Err(error) => eprintln!("Could not load quick terminal settings: {error}"),
                }
                quick::toggle(app.handle());
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            desktop_clipboard::read_clipboard_text,
            desktop_clipboard::write_clipboard_text,
            ghostty::ghostty_create,
            ghostty::ghostty_action,
            app_metadata,
            interface_fonts::list_interface_fonts,
            get_credential_status,
            lock_credentials,
            credential_activity,
            unlock_credentials,
            change_master_password,
            reset_credentials,
            get_state,
            library_profiles::get_library_profiles,
            library_profiles::save_library_profile,
            library_profiles::switch_library_profile,
            launch_shortcuts::create_launch_shortcut,
            launch_shortcuts::take_launch_shortcuts,
            connection_sidebar::get_connection_library,
            connection_library::import_connection,
            connection_library::inspect_import_source,
            tailscale::list_tailscale_peers,
            tailscale::import_tailscale_peers,
            connection_library::bulk_connection_metadata,
            library_backup::export_library_backup,
            git_sync::preview_git_library,
            git_sync::sync_git_library,
            library_backup::preview_library_backup,
            library_backup::restore_library_backup,
            save_server,
            set_ssh_password,
            set_connection_group,
            connection_library::set_connection_order,
            connection_sidebar::reorganize_connection,
            connection_sidebar::set_connection_folder_order,
            connection_folders::create_connection_folder,
            connection_folders::rename_connection_folder,
            connection_folders::delete_connection_folder,
            folder_defaults::save_folder_defaults,
            read_ssh_config,
            create_identity,
            find_onepassword_agent,
            check_ssh_agent,
            delete_identity,
            rename_server,
            delete_server,
            duplicate_server,
            cancel_operation,
            disconnect_server,
            shared_ssh_ready,
            connection_health,
            background_activity,
            connect_server,
            replace_host_key,
            accept_host_key,
            get_dashboard,
            get_monitor_sample,
            refresh_remote_host,
            get_server_capabilities,
            get_disk_snapshot,
            get_disk_varlog,
            get_processes,
            signal_process,
            get_services,
            get_service_details,
            service_action,
            get_cron_jobs,
            save_cron_job,
            cron_action,
            get_packages,
            get_package_details,
            package_action,
            get_accounts,
            create_user,
            account_action,
            reset_user_password,
            get_compose_projects,
            infrastructure::discover_proxmox,
            infrastructure::discover_kubernetes,
            compose_action,
            get_firewall,
            firewall_action,
            get_authorized_keys,
            authorized_key_action,
            get_security_snapshot,
            run_quick_action,
            get_saved_commands,
            save_saved_command,
            delete_saved_command,
            run_saved_command,
            service_shortcuts::get_service_shortcuts,
            service_shortcuts::save_service_shortcut,
            service_shortcuts::open_service_shortcut,
            service_shortcuts::open_desktop_shortcut,
            service_shortcuts::stop_service_shortcut,
            service_shortcuts::delete_service_shortcut,
            run_saved_script,
            get_tunnels,
            list_library_tunnels,
            inspect_ssh_key,
            session_tools::list_tmux_sessions,
            session_tools::eternal_terminal_command,
            save_tunnel,
            delete_tunnel,
            get_tunnel_statuses,
            start_tunnel,
            stop_tunnel,
            get_docker,
            docker_action,
            container_exec,
            docker_logs,
            docker_inspect,
            docker_pull,
            docker_create,
            get_logs,
            get_log_files,
            start_log_stream,
            close_log_stream,
            get_ports,
            local_files::list_local_files,
            ftps::connect_ftps,
            ftps::list_ftps,
            ftps::transfer_ftps,
            ftps::disconnect_ftps,
            folder_sync::preview_folder_sync,
            list_remote_files,
            directory_bookmarks::list_directory_bookmarks,
            directory_bookmarks::set_directory_bookmark,
            open_remote_directory_in_vscode,
            read_remote_file,
            write_remote_file,
            open_remote_text,
            save_remote_text,
            remote_file_action,
            transfer_queue::list_transfer_jobs,
            transfer_queue::transfer_queue_notice,
            transfer_queue::enqueue_transfer,
            transfer_queue::enqueue_folder_sync,
            transfer_queue::transfer_job_action,
            transfer_queue::run_transfer_job,
            transfer_queue::pause_running_transfer,
            upload_path,
            download_path,
            start_terminal,
            desktop_screen::desktop_screen_start,
            desktop_screen::desktop_screen_frame,
            desktop_screen::desktop_screen_input,
            desktop_screen::desktop_screen_clipboard,
            desktop_screen::desktop_screen_audio,
            desktop_screen::desktop_screen_close,
            start_local_terminal,
            terminal_input,
            terminal_resize,
            terminal_ack,
            load_config,
            save_config_settings,
            save_workspace_preference,
            import_ghostty_config,
            create_config_profile,
            delete_config_profile,
            terminal_window::configure_terminal_window,
            terminal_window::system_prefers_dark,
            save_session,
            load_session,
            list_workspaces,
            save_workspace,
            load_workspace,
            delete_workspace,
            new_workspace_window,
            acknowledge_quit,
            pending_quit,
            request_app_restart,
            cancel_app_shutdown,
            request_app_quit,
            set_window_restore,
            start_remote_edit,
            configure_quick_terminal,
            toggle_quick_terminal,
            open_in_editor,
            resolve_paths,
            free_local_port,
            overwrite_remote_edit,
            finish_remote_edit,
            flush_remote_edit,
            list_remote_edit_recoveries,
            retry_remote_edit_recovery,
            load_theme,
            open_config_file,
            close_terminal,
            terminal_activities
        ])
        .build(tauri::generate_context!())
        .expect("error while building ternway application")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                let state = app.state::<AppState>();
                terminal::close_all(&state.terminals);
                log_stream::close_all(&state.log_streams);
                tunnels::stop_all();
                ssh::disconnect_all();
            }
            if let tauri::RunEvent::ExitRequested { code, api, .. } = event {
                if matches!(code, None | Some(0)) && !app.state::<desktop_windows::DesktopWindows>().allow_exit.load(std::sync::atomic::Ordering::SeqCst) {
                    api.prevent_exit();
                    if let Err(error) = desktop_windows::request_quit(app) { eprintln!("Could not prepare to quit Ternway: {error}"); }
                }
            }
        });
}
