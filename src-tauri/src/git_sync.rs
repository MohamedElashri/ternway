use crate::{
    child_process, connection_folders, models::OpenSshConfig, openssh, AppError, AppState,
};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    os::unix::fs::DirBuilderExt,
    path::PathBuf,
    process::Command,
    time::Duration,
};
use tauri::{AppHandle, Emitter, State, Url};
use uuid::Uuid;

const BRANCH: &str = "refs/heads/ternway-library";
const MANIFEST: &str = "connections.json";
const MAX_MANIFEST: usize = 4 * 1024 * 1024;
const MAX_CONNECTIONS: usize = 5_000;

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Profile {
    name: String,
    host: String,
    port: u16,
    user: String,
    group: String,
    tags: Vec<String>,
    favorite: bool,
    alias: Option<String>,
}

impl Profile {
    fn valid(&self) -> bool {
        let field =
            |value: &str, max: usize| value.len() <= max && !value.chars().any(char::is_control);
        self.port != 0
            && !self.name.trim().is_empty()
            && field(&self.name, 256)
            && !self.host.trim().is_empty()
            && field(&self.host, 512)
            && field(&self.user, 128)
            && (self.group.is_empty()
                || connection_folders::normalize_path(&self.group)
                    .is_ok_and(|group| group == self.group))
            && self.tags.len() <= 100
            && self.tags.iter().all(|tag| field(tag, 128))
            && self.alias.as_ref().is_none_or(|alias| {
                field(alias, 512)
                    && openssh::validate_reference(&OpenSshConfig {
                        alias: alias.clone(),
                        config_path: None,
                        share_connection: true,
                        ..OpenSshConfig::default()
                    })
                    .is_ok()
            })
    }

    fn same_route(&self, other: &Self) -> bool {
        self.host == other.host
            && self.port == other.port
            && self.user == other.user
            && self.alias == other.alias
    }
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Library {
    version: u8,
    connections: BTreeMap<String, Profile>,
}

impl Library {
    fn empty() -> Self {
        Self {
            version: 1,
            connections: BTreeMap::new(),
        }
    }

    fn decode(text: &str) -> Result<Self, String> {
        let library: Self = serde_json::from_str(text)
            .map_err(|error| format!("The Git library format is invalid: {error}"))?;
        if library.version != 1
            || library.connections.len() > MAX_CONNECTIONS
            || library
                .connections
                .iter()
                .any(|(id, profile)| Uuid::parse_str(id).is_err() || !profile.valid())
        {
            return Err("The Git library contains unsupported or invalid connections".into());
        }
        Ok(library)
    }

    fn encode(&self) -> Result<Vec<u8>, String> {
        let mut bytes = serde_json::to_vec_pretty(self).map_err(|error| error.to_string())?;
        bytes.push(b'\n');
        if bytes.len() > MAX_MANIFEST || self.connections.len() > MAX_CONNECTIONS {
            return Err("The Git library exceeds its size limit".into());
        }
        Ok(bytes)
    }
}

struct Repo(PathBuf);

impl Repo {
    fn create(root: &std::path::Path) -> Result<Self, String> {
        std::fs::create_dir_all(root).map_err(|error| error.to_string())?;
        let path = root.join(Uuid::new_v4().simple().to_string());
        std::fs::DirBuilder::new()
            .mode(0o700)
            .create(&path)
            .map_err(|error| error.to_string())?;
        let repo = Repo(path);
        repo.output(&["init", "--bare", "--quiet"], None)?;
        Ok(repo)
    }

    fn run(&self, args: &[&str], input: Option<Vec<u8>>) -> Result<crate::ssh::ExecOutput, String> {
        let mut command = Command::new("git");
        command
            .arg("--git-dir")
            .arg(&self.0)
            .args([
                "-c",
                "core.hooksPath=/dev/null",
                "-c",
                "protocol.ext.allow=never",
            ])
            .args(args)
            .env("GIT_TERMINAL_PROMPT", "0");
        for name in [
            "GIT_DIR",
            "GIT_WORK_TREE",
            "GIT_INDEX_FILE",
            "GIT_COMMON_DIR",
            "GIT_OBJECT_DIRECTORY",
            "GIT_ALTERNATE_OBJECT_DIRECTORIES",
        ] {
            command.env_remove(name);
        }
        child_process::run(command, input, MAX_MANIFEST, Duration::from_secs(25), None)
            .map_err(|error| format!("Git library command failed: {error}"))
    }

    fn output(&self, args: &[&str], input: Option<Vec<u8>>) -> Result<String, String> {
        let output = self.run(args, input)?;
        if output.exit_code != 0 {
            let error = output.stderr.trim();
            return Err(if error.is_empty() {
                format!("Git exited with status {}", output.exit_code)
            } else {
                error.chars().take(500).collect()
            });
        }
        Ok(output.stdout)
    }

    fn fetch(&self, remote: &str) -> Result<(Option<String>, Library), String> {
        let probe = self.run(
            &["ls-remote", "--exit-code", "--heads", "--", remote, BRANCH],
            None,
        )?;
        if probe.exit_code == 2 && probe.stdout.trim().is_empty() {
            return Ok((None, Library::empty()));
        }
        if probe.exit_code != 0 {
            return Err(format!(
                "Could not read the Git repository: {}",
                probe.stderr.trim().chars().take(500).collect::<String>()
            ));
        }
        self.output(
            &[
                "fetch",
                "--quiet",
                "--no-tags",
                "--no-recurse-submodules",
                "--",
                remote,
                BRANCH,
            ],
            None,
        )?;
        let head = self
            .output(&["rev-parse", "--verify", "FETCH_HEAD^{commit}"], None)?
            .trim()
            .to_owned();
        let data = self.output(&["show", &format!("{head}:{MANIFEST}")], None)?;
        Ok((Some(head), Library::decode(&data)?))
    }

    fn publish(&self, remote: &str, parent: Option<&str>, library: &Library) -> Result<(), String> {
        let blob = self.output(&["hash-object", "-w", "--stdin"], Some(library.encode()?))?;
        let tree = self.output(
            &["mktree"],
            Some(format!("100644 blob {}\t{MANIFEST}\n", blob.trim()).into_bytes()),
        )?;
        let mut args = vec![
            "-c",
            "user.name=Ternway",
            "-c",
            "user.email=ternway@localhost",
            "commit-tree",
            tree.trim(),
            "-m",
            "Sync Ternway connection library",
        ];
        if let Some(parent) = parent {
            args.extend(["-p", parent]);
        }
        let commit = self.output(&args, None)?;
        self.output(
            &[
                "push",
                "--quiet",
                "--",
                remote,
                &format!("{}:{BRANCH}", commit.trim()),
            ],
            None,
        )?;
        Ok(())
    }
}

impl Drop for Repo {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Settings {
    remote: String,
    folders: Vec<String>,
}

impl Settings {
    fn normalized(self) -> Result<Self, String> {
        let remote = self.remote.trim();
        let safe = remote.len() <= 2048
            && !remote
                .chars()
                .any(|character: char| character.is_whitespace() || character.is_control());
        let approved_url = Url::parse(remote).ok().is_some_and(|url| {
            matches!(url.scheme(), "ssh" | "https")
                && url.host_str().is_some()
                && url.password().is_none()
                && (url.scheme() != "https" || url.username().is_empty())
                && url.query().is_none()
                && url.fragment().is_none()
                || url.scheme() == "file" && url.to_file_path().is_ok()
        });
        let approved_scp = remote.split_once(':').is_some_and(|(address, path)| {
            let Some((user, host)) = address.split_once('@') else {
                return false;
            };
            let word = |value: &str| {
                !value.is_empty()
                    && !value.starts_with('-')
                    && value
                        .bytes()
                        .all(|byte| byte.is_ascii_alphanumeric() || b"-_.".contains(&byte))
            };
            word(user)
                && word(host)
                && !path.is_empty()
                && !path.starts_with('-')
                && path
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || b"-_./~".contains(&byte))
        });
        if !safe || !(approved_url || approved_scp) {
            return Err("Enter a Git SSH, HTTPS or file URL without embedded credentials".into());
        }
        if self.folders.is_empty() || self.folders.len() > 100 {
            return Err("Choose from one to 100 connection folders".into());
        }
        let folders = self
            .folders
            .iter()
            .map(|folder| {
                if folder.trim().is_empty() {
                    Ok(String::new())
                } else {
                    connection_folders::normalize_path(folder)
                }
            })
            .collect::<Result<BTreeSet<String>, _>>()?
            .into_iter()
            .collect();
        Ok(Self {
            remote: remote.into(),
            folders,
        })
    }

    fn includes(&self, group: &str) -> bool {
        self.folders.iter().any(|folder| {
            group == folder
                || !folder.is_empty()
                    && group
                        .strip_prefix(folder)
                        .is_some_and(|child| child.starts_with('/'))
        })
    }
}

struct Local {
    portable: BTreeMap<String, Profile>,
    existing: BTreeSet<String>,
}

fn read_local(db: &Connection) -> Result<Local, String> {
    let mut statement = db.prepare(
        "SELECT id, name, host, port, username, COALESCE(group_name,''), tags_json, favorite,
                auth_method, jump_host_id, (SELECT reference_json FROM openssh_connections WHERE server_id=servers.id),
                (SELECT flags_json FROM connection_folder_inheritance WHERE server_id=servers.id)
         FROM servers"
    ).map_err(|error| error.to_string())?;
    let mut rows = statement.query([]).map_err(|error| error.to_string())?;
    let mut result = Local {
        portable: BTreeMap::new(),
        existing: BTreeSet::new(),
    };
    loop {
        let Some(row) = rows.next().map_err(|error| error.to_string())? else {
            break;
        };
        let get_error = |error: rusqlite::Error| error.to_string();
        let id: String = row.get(0).map_err(get_error)?;
        result.existing.insert(id.clone());
        let jump: Option<String> = row.get(9).map_err(get_error)?;
        let inheritance = row.get::<_, Option<String>>(11).map_err(get_error)?
            .map(|json| serde_json::from_str::<crate::folder_defaults::FolderInheritance>(&json))
            .transpose().map_err(|error| error.to_string())?.unwrap_or_default();
        if jump.is_some() || inheritance.username || inheritance.identity || inheritance.bastion || Uuid::parse_str(&id).is_err() {
            continue;
        }
        let method: String = row.get(8).map_err(get_error)?;
        let alias = if method == "openSsh" {
            let reference: Option<String> = row.get(10).map_err(get_error)?;
            let Some(reference) =
                reference.and_then(|value| serde_json::from_str::<OpenSshConfig>(&value).ok())
            else {
                continue;
            };
            if reference.config_path.is_some() || reference.identity_path.is_some()
                || reference.certificate_path.is_some() || reference.forward_agent.is_some() {
                continue;
            }
            Some(reference.alias)
        } else {
            None
        };
        let tags: String = row.get(6).map_err(get_error)?;
        let profile = Profile {
            name: row.get(1).map_err(get_error)?,
            host: row.get(2).map_err(get_error)?,
            port: row.get(3).map_err(get_error)?,
            user: row.get(4).map_err(get_error)?,
            group: row.get(5).map_err(get_error)?,
            tags: serde_json::from_str(&tags).map_err(|error| error.to_string())?,
            favorite: row.get(7).map_err(get_error)?,
            alias,
        };
        if profile.valid() {
            result.portable.insert(id, profile);
        }
    }
    Ok(result)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Change {
    id: String,
    local: Option<Profile>,
    git: Option<Profile>,
    can_use_git: bool,
    locked: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    token: String,
    changes: Vec<Change>,
    skipped_local: usize,
}

fn preview_token(settings: &Settings, head: Option<&str>, local: &Local) -> Result<String, String> {
    let bytes = serde_json::to_vec(&(settings, head, &local.portable, &local.existing))
        .map_err(|error| error.to_string())?;
    Ok(format!("{:x}", Sha256::digest(bytes)))
}

fn review(
    settings: &Settings,
    head: Option<&str>,
    local: &Local,
    remote: &Library,
) -> Result<Preview, String> {
    let git = &remote.connections;
    let ids: BTreeSet<_> = local
        .portable
        .iter()
        .chain(git)
        .filter(|(_, row)| settings.includes(&row.group))
        .map(|(id, _)| id)
        .collect();
    let changes = ids
        .into_iter()
        .filter_map(|id| {
            let here = local.portable.get(id);
            let there = git.get(id).filter(|row| settings.includes(&row.group));
            if here == there {
                return None;
            }
            let locked = here.is_none() && local.existing.contains(id)
                || git
                    .get(id)
                    .is_some_and(|row| !settings.includes(&row.group));
            let can_use_git = !locked
                && there.is_some_and(|there| here.is_none_or(|here| here.same_route(there)));
            Some(Change {
                id: id.clone(),
                local: here.cloned(),
                git: there.cloned(),
                can_use_git,
                locked,
            })
        })
        .collect();
    Ok(Preview {
        token: preview_token(settings, head, local)?,
        changes,
        skipped_local: local.existing.len() - local.portable.len(),
    })
}

#[derive(Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Choice {
    Local,
    Git,
    Skip,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncResult {
    imported: usize,
    published: bool,
}

fn apply_profile(db: &Connection, id: &str, profile: &Profile, exists: bool) -> Result<(), String> {
    if !profile.group.is_empty() {
        connection_folders::ensure_folders(db, &profile.group)?;
    }
    let tags = serde_json::to_string(&profile.tags).map_err(|error| error.to_string())?;
    let now = chrono::Utc::now().to_rfc3339();
    let group = (!profile.group.is_empty()).then_some(&profile.group);
    if exists {
        db.execute(
            "UPDATE servers SET name=?2,group_name=?3,tags_json=?4,favorite=?5,updated_at=?6 WHERE id=?1",
            params![id, profile.name, group, tags, profile.favorite, now],
        ).map_err(|error| error.to_string())?;
    } else {
        let method = if profile.alias.is_some() {
            "openSsh"
        } else {
            "password"
        };
        db.execute(
            "INSERT INTO servers(id,name,host,username,port,auth_method,group_name,tags_json,favorite,created_at,updated_at)
             VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?10)",
            params![id, profile.name, profile.host, profile.user, profile.port, method, group, tags, profile.favorite, now],
        ).map_err(|error| error.to_string())?;
        if let Some(alias) = &profile.alias {
            let reference = OpenSshConfig {
                alias: alias.clone(),
                config_path: None,
                share_connection: true,
                ..OpenSshConfig::default()
            };
            let json = serde_json::to_string(&reference).map_err(|error| error.to_string())?;
            db.execute(
                "INSERT INTO openssh_connections(server_id,reference_json) VALUES(?1,?2)",
                params![id, json],
            )
            .map_err(|error| error.to_string())?;
        }
    }
    Ok(())
}

fn apply(
    db: &mut Connection,
    repo: &Repo,
    settings: &Settings,
    head: Option<&str>,
    mut remote: Library,
    token: &str,
    mut choices: BTreeMap<String, Choice>,
) -> Result<SyncResult, String> {
    let transaction = db.transaction().map_err(|error| error.to_string())?;
    let local = read_local(&transaction)?;
    let preview = review(settings, head, &local, &remote)?;
    if preview.token != token {
        return Err("The local or Git library changed. Review it again before syncing".into());
    }
    let mut imported = 0;
    let mut published = false;
    for change in preview.changes {
        let choice = choices.remove(&change.id).unwrap_or(Choice::Skip);
        match choice {
            Choice::Skip => {}
            Choice::Local if !change.locked => {
                let profile = change
                    .local
                    .filter(|profile| settings.includes(&profile.group))
                    .ok_or("That local connection is outside the selected folders")?;
                remote.connections.insert(change.id, profile);
                published = true;
            }
            Choice::Git if change.can_use_git => {
                let profile = change.git.ok_or("That Git connection is missing")?;
                apply_profile(
                    &transaction,
                    &change.id,
                    &profile,
                    local.existing.contains(&change.id),
                )?;
                imported += 1;
            }
            _ => return Err("Choose a supported resolution for every selected connection".into()),
        }
    }
    if !choices.is_empty() {
        return Err("The sync selection changed. Review it again".into());
    }
    crate::folder_defaults::validate_references(&transaction)?;
    crate::folder_defaults::validate_routes(&transaction)?;
    if published {
        repo.publish(&settings.remote, head, &remote)?;
    }
    transaction.commit().map_err(|error| error.to_string())?;
    Ok(SyncResult {
        imported,
        published,
    })
}

fn repo(app: &AppHandle) -> Result<Repo, AppError> {
    let data = crate::library_profiles::data_path(app);
    Ok(Repo::create(&data.join("git-sync"))?)
}

#[tauri::command(async)]
pub fn preview_git_library(
    app: AppHandle,
    state: State<'_, AppState>,
    settings: Settings,
) -> Result<Preview, AppError> {
    let settings = settings.normalized()?;
    let (head, remote) = repo(&app)?.fetch(&settings.remote)?;
    let db = state
        .store
        .connection
        .lock()
        .map_err(|error| error.to_string())?;
    Ok(review(
        &settings,
        head.as_deref(),
        &read_local(&db)?,
        &remote,
    )?)
}

#[tauri::command(async)]
pub fn sync_git_library(
    app: AppHandle,
    state: State<'_, AppState>,
    settings: Settings,
    token: String,
    choices: BTreeMap<String, Choice>,
) -> Result<SyncResult, AppError> {
    let settings = settings.normalized()?;
    let repo = repo(&app)?;
    let (head, remote) = repo.fetch(&settings.remote)?;
    let before = crate::folder_defaults::capture_routes(&state.store)?;
    let result = {
        let mut db = state
            .store
            .connection
            .lock()
            .map_err(|error| error.to_string())?;
        apply(
            &mut db,
            &repo,
            &settings,
            head.as_deref(),
            remote,
            &token,
            choices,
        )?
    };
    if result.imported > 0 {
        let routing = crate::folder_defaults::finish_route_change(&state, before);
        let _ = app.emit("library-changed", ());
        routing?;
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{models::ServerDraft, storage::Store};

    #[test]
    fn git_sync_previews_reconciles_and_rejects_stale_or_changed_routes() {
        let root = std::env::temp_dir();
        let remote_repo = Repo::create(&root).unwrap();
        let work = Repo::create(&root).unwrap();
        let remote_url = Url::from_file_path(&remote_repo.0).unwrap().to_string();
        let settings = Settings {
            remote: remote_url,
            folders: vec!["Lab".into()],
        }
        .normalized()
        .unwrap();
        let first = Store::open(&work.0.join("first.sqlite"), &work.0.join("first.vault")).unwrap();
        let second =
            Store::open(&work.0.join("second.sqlite"), &work.0.join("second.vault")).unwrap();

        let draft: ServerDraft = serde_json::from_value(serde_json::json!({
            "name": "Build", "host": "build.example.test", "username": "qa", "port": 2201,
            "groupName": "Lab/Servers", "notes": "private scratchpad", "tags": ["build"],
        }))
        .unwrap();
        let saved = first.save_server(&draft).unwrap();
        let mut unrelated = draft.clone();
        unrelated.name = "Unrelated".into();
        unrelated.group_name = Some("Personal".into());
        first.save_server(&unrelated).unwrap();

        let (head, remote) = work.fetch(&settings.remote).unwrap();
        assert!(head.is_none());
        let published = {
            let mut db = first.connection.lock().unwrap();
            let review = review(
                &settings,
                head.as_deref(),
                &read_local(&db).unwrap(),
                &remote,
            )
            .unwrap();
            assert_eq!(review.changes.len(), 1);
            apply(
                &mut db,
                &work,
                &settings,
                head.as_deref(),
                remote,
                &review.token,
                BTreeMap::from([(saved.id.clone(), Choice::Local)]),
            )
            .unwrap()
        };
        assert!(published.published);
        let (head, remote) = work.fetch(&settings.remote).unwrap();
        assert!(head.is_some());
        assert_eq!(remote.connections.len(), 1);
        assert!(!String::from_utf8(remote.encode().unwrap())
            .unwrap()
            .contains("scratchpad"));

        {
            let mut db = second.connection.lock().unwrap();
            let review = review(
                &settings,
                head.as_deref(),
                &read_local(&db).unwrap(),
                &remote,
            )
            .unwrap();
            let change = &review.changes[0];
            assert!(change.can_use_git);
            let result = apply(
                &mut db,
                &work,
                &settings,
                head.as_deref(),
                remote.clone(),
                &review.token,
                BTreeMap::from([(saved.id.clone(), Choice::Git)]),
            )
            .unwrap();
            assert_eq!(result.imported, 1);
            assert!(!result.published);
        }
        let imported = second.get_server(&saved.id).unwrap();
        assert_eq!(imported.host, saved.host);
        assert_eq!(imported.port, saved.port);
        assert!(imported.notes.is_empty());

        let mut changed = remote.clone();
        let row = changed.connections.get_mut(&saved.id).unwrap();
        row.host = "different.example.test".into();
        work.publish(&settings.remote, head.as_deref(), &changed)
            .unwrap();
        let (changed_head, changed) = work.fetch(&settings.remote).unwrap();
        assert!(work
            .publish(&settings.remote, head.as_deref(), &remote)
            .is_err());
        let mut db = second.connection.lock().unwrap();
        let local = read_local(&db).unwrap();
        let stale = preview_token(&settings, head.as_deref(), &local).unwrap();
        let review = review(&settings, changed_head.as_deref(), &local, &changed).unwrap();
        assert!(!review.changes[0].can_use_git);
        for (token, expected) in [(stale, "changed"), (review.token, "supported resolution")] {
            let error = apply(
                &mut db,
                &work,
                &settings,
                changed_head.as_deref(),
                changed.clone(),
                &token,
                BTreeMap::from([(saved.id.clone(), Choice::Git)]),
            )
            .err()
            .unwrap();
            assert!(error.contains(expected), "{error}");
        }
    }

    #[test]
    fn remote_selection_rejects_command_transports_and_embedded_secrets() {
        for remote in [
            "ext::run",
            "--upload-pack=bad",
            "https://token@example.test/library",
            "ssh://git:token@example.test/library",
        ] {
            assert!(Settings {
                remote: remote.into(),
                folders: vec!["Lab".into()]
            }
            .normalized()
            .is_err());
        }
    }
}
