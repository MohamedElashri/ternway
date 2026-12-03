use crate::{
    connection_folders,
    models::{AuthMethod, ConnectionAppearance, ServerProfile},
    storage::Store,
    AppError, AppState,
};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use tauri::{AppHandle, Emitter, State};

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct FolderDefaults {
    pub username: Option<String>,
    // An empty ID stops inheritance without selecting an identity or bastion.
    pub identity_id: Option<String>,
    pub jump_host_id: Option<String>,
    pub appearance: Option<ConnectionAppearance>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct FolderInheritance {
    pub username: bool,
    pub identity: bool,
    pub bastion: bool,
    pub appearance: bool,
}

impl FolderInheritance {
    pub fn is_empty(&self) -> bool {
        *self == Self::default()
    }

    pub fn for_auth(self, method: &AuthMethod) -> Self {
        Self {
            username: self.username
                && matches!(method, AuthMethod::Password | AuthMethod::PrivateKey),
            identity: self.identity && *method == AuthMethod::SshAgent,
            bastion: self.bastion && *method != AuthMethod::OpenSsh,
            appearance: self.appearance,
        }
    }
}

pub type DefaultsByFolder = BTreeMap<String, FolderDefaults>;

pub fn entries(db: &Connection) -> Result<DefaultsByFolder, String> {
    let mut statement = db
        .prepare("SELECT path,defaults_json FROM connection_folder_defaults")
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|error| error.to_string())?;
    rows.map(|row| {
        let (path, json) = row.map_err(|error| error.to_string())?;
        let defaults = serde_json::from_str(&json)
            .map_err(|error| format!("Invalid defaults for {path}: {error}"))?;
        Ok((path, defaults))
    })
    .collect()
}

pub fn effective(entries: &DefaultsByFolder, group: Option<&str>) -> FolderDefaults {
    let mut defaults = FolderDefaults::default();
    let mut path = group.unwrap_or_default().to_lowercase();
    loop {
        if let Some(folder) = entries.get(&path) {
            defaults.username = defaults.username.or_else(|| folder.username.clone());
            defaults.identity_id = defaults.identity_id.or_else(|| folder.identity_id.clone());
            defaults.jump_host_id = defaults
                .jump_host_id
                .or_else(|| folder.jump_host_id.clone());
            defaults.appearance = defaults.appearance.or_else(|| folder.appearance.clone());
        }
        let Some(separator) = path.rfind('/') else {
            break;
        };
        path.truncate(separator);
    }
    defaults
}

pub fn apply(db: &Connection, profiles: &mut [ServerProfile]) -> Result<(), String> {
    if profiles
        .iter()
        .all(|profile| profile.folder_inheritance.is_empty())
    {
        return Ok(());
    }
    let entries = entries(db)?;
    let usernames = if profiles
        .iter()
        .any(|profile| profile.folder_inheritance.identity)
    {
        crate::identities::list(db)?
            .into_iter()
            .map(|identity| (identity.id, identity.username))
            .collect::<HashMap<_, _>>()
    } else {
        HashMap::new()
    };
    for profile in profiles {
        let flags = profile.folder_inheritance.for_auth(&profile.auth_method);
        if flags.is_empty() {
            continue;
        }
        let defaults = effective(&entries, profile.group_name.as_deref());
        if flags.username {
            if let Some(username) = defaults.username {
                profile.username = username;
            }
        }
        if flags.identity {
            if let Some(identity_id) = defaults.identity_id.filter(|id| !id.is_empty()) {
                let username = usernames
                    .get(&identity_id)
                    .ok_or("The folder SSH identity no longer exists")?;
                profile.username.clone_from(username);
                profile.identity_id = Some(identity_id);
            }
        }
        if flags.bastion {
            profile.jump_host_id = defaults.jump_host_id.filter(|id| !id.is_empty());
        }
        if flags.appearance {
            profile.appearance = defaults
                .appearance
                .filter(|appearance| appearance.label.is_some() || appearance.accent.is_some());
        }
    }
    Ok(())
}

pub fn write_inheritance(
    db: &Connection,
    id: &str,
    flags: FolderInheritance,
) -> Result<(), String> {
    if flags.is_empty() {
        db.execute(
            "DELETE FROM connection_folder_inheritance WHERE server_id=?1",
            [id],
        )
        .map_err(|error| error.to_string())?;
    } else {
        db.execute(
            "INSERT INTO connection_folder_inheritance(server_id,flags_json) VALUES(?1,?2)
             ON CONFLICT(server_id) DO UPDATE SET flags_json=excluded.flags_json",
            params![
                id,
                serde_json::to_string(&flags).map_err(|error| error.to_string())?
            ],
        )
        .map_err(|error| error.to_string())?;
    }
    Ok(())
}

pub fn write_defaults(
    db: &Connection,
    path: &str,
    defaults: &FolderDefaults,
) -> Result<(), String> {
    if *defaults == FolderDefaults::default() {
        db.execute(
            "DELETE FROM connection_folder_defaults WHERE path=?1",
            [path],
        )
        .map_err(|error| error.to_string())?;
    } else {
        db.execute(
            "INSERT INTO connection_folder_defaults(path,defaults_json) VALUES(?1,?2)
             ON CONFLICT(path) DO UPDATE SET defaults_json=excluded.defaults_json",
            params![
                path,
                serde_json::to_string(defaults).map_err(|error| error.to_string())?
            ],
        )
        .map_err(|error| error.to_string())?;
    }
    Ok(())
}

fn normalize(defaults: FolderDefaults) -> Result<FolderDefaults, String> {
    let username = defaults
        .username
        .as_deref()
        .map(str::trim)
        .filter(|username| !username.is_empty());
    if username
        .is_some_and(|username| username.len() > 256 || username.chars().any(char::is_control))
    {
        return Err("Use an SSH username of at most 256 bytes without control characters".into());
    }
    let appearance = defaults
        .appearance
        .map(|appearance| {
            Ok::<_, String>(appearance.normalized()?.unwrap_or(ConnectionAppearance {
                label: None,
                accent: None,
            }))
        })
        .transpose()?;
    Ok(FolderDefaults {
        username: username.map(str::to_owned),
        appearance,
        ..defaults
    })
}

pub fn validate_references(db: &Connection) -> Result<(), String> {
    let defaults = entries(db)?;
    if defaults.is_empty() {
        return Ok(());
    }
    let folders = connection_folders::folders(db)?
        .into_iter()
        .map(|path| path.to_lowercase())
        .collect::<HashSet<_>>();
    let identities = crate::identities::list(db)?
        .into_iter()
        .filter(|identity| identity.provider == crate::identities::IdentityProvider::SshAgent)
        .map(|identity| identity.id)
        .collect::<HashSet<_>>();
    for (path, values) in defaults {
        if (!path.is_empty() && !folders.contains(&path)) || normalize(values.clone())? != values {
            return Err("Invalid connection folder defaults".into());
        }
        if values
            .identity_id
            .as_ref()
            .is_some_and(|id| !id.is_empty() && !identities.contains(id))
        {
            return Err("The selected folder identity no longer exists".into());
        }
        if let Some(id) = values.jump_host_id.filter(|id| !id.is_empty()) {
            let managed = db
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM servers WHERE id=?1 AND auth_method!='openSsh')",
                    [&id],
                    |row| row.get::<_, bool>(0),
                )
                .map_err(|error| error.to_string())?;
            if !managed {
                return Err("Choose an existing managed connection as the folder bastion".into());
            }
        }
    }
    Ok(())
}

pub fn validate_routes(db: &Connection) -> Result<(), String> {
    let has_inheritance = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM connection_folder_inheritance)",
            [],
            |row| row.get::<_, bool>(0),
        )
        .map_err(|error| error.to_string())?;
    if !has_inheritance {
        return Ok(());
    }
    let profiles = crate::storage::list_servers_in(db)?;
    let by_id: HashMap<_, _> = profiles
        .iter()
        .map(|profile| (profile.id.as_str(), profile))
        .collect();
    let mut checked = HashSet::new();
    for profile in profiles
        .iter()
        .filter(|profile| profile.folder_inheritance.bastion)
    {
        let mut current = profile;
        let mut visited = HashSet::new();
        while !checked.contains(current.id.as_str()) {
            if !visited.insert(current.id.as_str()) {
                return Err("Bastion profiles cannot contain a connection cycle. Check the inherited folder bastion and connection overrides".into());
            }
            let Some(jump) = current.jump_host_id.as_deref() else {
                break;
            };
            current = by_id
                .get(jump)
                .copied()
                .ok_or("The selected bastion no longer exists")?;
            if current.auth_method == AuthMethod::OpenSsh {
                return Err("Managed bastions cannot use OpenSSH-linked connections".into());
            }
        }
        checked.extend(visited);
    }
    Ok(())
}

impl Store {
    pub fn connection_folder_defaults(&self) -> Result<DefaultsByFolder, String> {
        let db = self.connection.lock().map_err(|error| error.to_string())?;
        entries(&db)
    }

    pub fn save_folder_defaults(&self, path: &str, defaults: FolderDefaults) -> Result<(), String> {
        let key = if path.is_empty() {
            String::new()
        } else {
            connection_folders::normalize_path(path)?.to_lowercase()
        };
        let mut db = self.connection.lock().map_err(|error| error.to_string())?;
        let tx = db.transaction().map_err(|error| error.to_string())?;
        write_defaults(&tx, &key, &normalize(defaults)?)?;
        validate_references(&tx)?;
        validate_routes(&tx)?;
        tx.commit().map_err(|error| error.to_string())
    }
}

pub fn capture_routes(store: &Store) -> Result<Option<Vec<ServerProfile>>, AppError> {
    {
        let db = store.connection.lock().map_err(|error| error.to_string())?;
        let inherited = db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM connection_folder_inheritance)",
                [],
                |row| row.get::<_, bool>(0),
            )
            .map_err(|error| error.to_string())?;
        if !inherited {
            return Ok(None);
        }
    }
    Ok(Some(store.list_servers()?))
}

pub fn finish_route_change(
    state: &AppState,
    before: Option<Vec<ServerProfile>>,
) -> Result<(), AppError> {
    let Some(before) = before else { return Ok(()) };
    let after = state.store.list_servers()?;
    let prior = before
        .iter()
        .map(|profile| (profile.id.as_str(), profile))
        .collect::<HashMap<_, _>>();
    let mut dependents: HashMap<&str, Vec<&str>> = HashMap::new();
    let mut pending = Vec::new();
    for profile in &after {
        if let Some(bastion) = profile.jump_host_id.as_deref() {
            dependents
                .entry(bastion)
                .or_default()
                .push(profile.id.as_str());
        }
        if prior
            .get(profile.id.as_str())
            .is_some_and(|old| crate::ssh::profile_key(old) != crate::ssh::profile_key(profile))
        {
            state.store.forget_session_password(&profile.id);
            pending.push(profile.id.as_str());
        }
    }
    let mut affected = HashSet::new();
    while let Some(server) = pending.pop() {
        if affected.insert(server) {
            if let Some(children) = dependents.get(server) {
                pending.extend(children);
            }
        }
    }
    let affected = affected.into_iter().map(str::to_owned).collect::<Vec<_>>();
    state.store.clear_route_observations(&affected)?;
    crate::close_server_activity(state, &affected)
}

#[tauri::command(async)]
pub fn save_folder_defaults(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
    defaults: FolderDefaults,
) -> Result<(), AppError> {
    let before = capture_routes(&state.store)?;
    state.store.save_folder_defaults(&path, defaults)?;
    let result = finish_route_change(&state, before);
    let _ = app.emit("library-changed", ());
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        identities::{Identity, IdentityProvider},
        models::ServerDraft,
    };
    use serde_json::json;

    #[test]
    fn folder_defaults_resolve_live_and_participate_in_folder_operations_and_backups() {
        let path =
            std::env::temp_dir().join(format!("ternway-folder-defaults-{}", uuid::Uuid::new_v4()));
        let store = Store::open(&path.join("library.db"), &path.join("vault")).unwrap();
        let draft = |name| -> ServerDraft {
            serde_json::from_value(json!({
                "name": name, "host": "folder-test.example.invalid", "username": "explicit", "port": 22
            })).unwrap()
        };
        let bastion = store.save_server(&draft("Bastion")).unwrap();
        let legacy = store.save_server(&draft("Existing connection")).unwrap();
        store
            .set_connection_group(&[legacy.id.clone()], "Work/Prod")
            .unwrap();
        let first = Identity {
            id: "agent-a".into(),
            name: "First agent".into(),
            username: "agent-first".into(),
            provider: IdentityProvider::SshAgent,
            reference: "env:SSH_AUTH_SOCK".into(),
        };
        store.create_identity(&first).unwrap();
        let second = Identity {
            id: "agent-b".into(),
            name: "Second agent".into(),
            username: "agent-second".into(),
            ..first.clone()
        };
        store.create_identity(&second).unwrap();

        let mut defaults = FolderDefaults {
            username: Some("deploy".into()),
            jump_host_id: Some(bastion.id.clone()),
            identity_id: Some(first.id.clone()),
            appearance: Some(ConnectionAppearance {
                label: Some("Work".into()),
                accent: Some("red".into()),
            }),
        };
        store
            .save_folder_defaults("Work", defaults.clone())
            .unwrap();
        store
            .save_folder_defaults(
                "Work/Prod",
                FolderDefaults {
                    jump_host_id: Some(String::new()),
                    appearance: Some(ConnectionAppearance {
                        label: Some("Production".into()),
                        accent: None,
                    }),
                    ..FolderDefaults::default()
                },
            )
            .unwrap();
        let mut direct = draft("Production host");
        direct.group_name = Some("work/prod".into());
        direct.folder_inheritance = FolderInheritance {
            username: true,
            bastion: true,
            appearance: true,
            identity: false,
        };
        let direct = store.save_server(&direct).unwrap();
        assert_eq!(direct.username, "deploy");
        assert_eq!(direct.jump_host_id, None);
        assert_eq!(
            direct.appearance.unwrap().label.as_deref(),
            Some("Production")
        );
        assert_eq!(store.get_server(&legacy.id).unwrap().username, "explicit");

        let mut agent = draft("Staging host");
        agent.group_name = Some("Work/Staging".into());
        agent.auth_method = AuthMethod::SshAgent;
        agent.folder_inheritance = FolderInheritance {
            identity: true,
            bastion: true,
            ..Default::default()
        };
        let agent = store.save_server(&agent).unwrap();
        assert_eq!(agent.username, "agent-first");
        assert_eq!(agent.jump_host_id.as_deref(), Some(bastion.id.as_str()));
        assert!(store.delete_server(&bastion.id).is_err());
        assert!(store.delete_identity(&first.id).is_err());

        defaults.username = Some("deployer".into());
        defaults.identity_id = Some(second.id.clone());
        store
            .save_folder_defaults("Work", defaults.clone())
            .unwrap();
        assert_eq!(
            store.get_server(&agent.id).unwrap().username,
            "agent-second"
        );
        assert_eq!(store.get_server(&direct.id).unwrap().username, "deployer");
        assert_eq!(store.get_server(&legacy.id).unwrap().username, "explicit");

        defaults.jump_host_id = Some(agent.id.clone());
        assert!(store
            .save_folder_defaults("Work", defaults)
            .unwrap_err()
            .contains("cycle"));
        assert_eq!(
            store.get_server(&agent.id).unwrap().jump_host_id.as_deref(),
            Some(bastion.id.as_str())
        );

        store
            .change_connection_folder("Work/Prod", Some("Engineering/Prod"))
            .unwrap();
        let moved = store.get_server(&direct.id).unwrap();
        assert_eq!(moved.group_name.as_deref(), Some("Engineering/Prod"));
        assert_eq!(moved.username, "explicit");
        assert_eq!(
            moved.appearance.unwrap().label.as_deref(),
            Some("Production")
        );
        let backup = path.join("library.json");
        store.export_backup(&backup, false).unwrap();
        let restored =
            Store::open(&path.join("restored.db"), &path.join("restored-vault")).unwrap();
        use sha2::{Digest, Sha256};
        let checksum = format!("{:x}", Sha256::digest(std::fs::read(&backup).unwrap()));
        restored
            .restore_backup(&backup, &checksum, &path.join("recovery.json"))
            .unwrap();
        assert_eq!(
            restored.connection_folder_defaults().unwrap(),
            store.connection_folder_defaults().unwrap()
        );
        assert_eq!(
            restored.get_server(&agent.id).unwrap().username,
            "agent-second"
        );

        store.change_connection_folder("Engineering", None).unwrap();
        let ungrouped = store.get_server(&direct.id).unwrap();
        assert!(ungrouped.group_name.is_none() && ungrouped.appearance.is_none());
        assert!(!store
            .connection_folder_defaults()
            .unwrap()
            .contains_key("engineering/prod"));

        drop(restored);
        drop(store);
        std::fs::remove_dir_all(path).unwrap();
    }
}
