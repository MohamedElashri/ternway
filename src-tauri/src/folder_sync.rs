use crate::{remote_fs::RemoteFs, ssh::ensure_not_cancelled, storage::Store, AppError, AppState};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use ssh2::ErrorCode;
use std::{
    collections::BTreeMap,
    fs::OpenOptions,
    io::Read,
    os::unix::fs::OpenOptionsExt,
    path::{Component, Path, PathBuf},
    sync::{atomic::AtomicBool, Arc},
};
use tauri::State;

pub(crate) const MAX_FILES: usize = 1_000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SyncGuard {
    pub local_hash: Option<String>,
    pub remote_hash: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Plan {
    pub server_id: String,
    pub route: String,
    pub source: PathBuf,
    pub destination: PathBuf,
    pub entries: Vec<PlanEntry>,
    pub unchanged: usize,
    pub remote_only: Vec<PathBuf>,
    pub skipped: usize,
    #[serde(default)]
    pub direction: Direction,
}

#[derive(Clone, Copy, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Direction {
    #[default]
    Push,
    Pull,
}

#[derive(Serialize, Deserialize)]
pub(crate) struct PlanEntry {
    pub relative: PathBuf,
    pub guard: SyncGuard,
}

fn digest(mut file: impl Read, cancel: Option<&Arc<AtomicBool>>) -> Result<String, String> {
    let mut buffer = [0; 128 * 1024];
    let mut hash = Sha256::new();
    loop {
        ensure_not_cancelled(cancel)?;
        let length = file.read(&mut buffer).map_err(|error| error.to_string())?;
        if length == 0 {
            return Ok(format!("{:x}", hash.finalize()));
        }
        hash.update(&buffer[..length]);
    }
}

pub(crate) fn plain_relative(path: &Path) -> bool {
    !path.as_os_str().is_empty()
        && path
            .components()
            .all(|part| matches!(part, Component::Normal(_)))
}

pub(crate) fn absolute_folder(path: &Path) -> bool {
    path.is_absolute()
        && path
            .components()
            .all(|part| matches!(part, Component::RootDir | Component::Normal(_)))
}

pub(crate) fn remote_parents(sftp: &RemoteFs, parent: &Path, create: bool) -> Result<(), String> {
    if !absolute_folder(parent) {
        return Err("Choose an absolute remote folder".into());
    }
    let mut current = PathBuf::from("/");
    for part in parent.components().skip(1) {
        current.push(part);
        match sftp.lstat(&current) {
            Ok(stat) if stat.perm.is_some_and(|mode| mode & 0o170000 == 0o040000) => {}
            Err(error) if error.code() == ErrorCode::SFTP(2) && create => {
                if let Err(error) = sftp.mkdir(&current, 0o755) {
                    if !sftp
                        .lstat(&current)
                        .is_ok_and(|stat| stat.perm.is_some_and(|mode| mode & 0o170000 == 0o040000))
                    {
                        return Err(format!("Could not create {}: {error}", current.display()));
                    }
                }
            }
            Ok(_) => {
                return Err(format!(
                    "Folder sync does not traverse {}",
                    current.display()
                ))
            }
            Err(error) => return Err(format!("Could not inspect {}: {error}", current.display())),
        }
    }
    Ok(())
}

pub(crate) fn verify_local(
    file: &Path,
    expected: Option<&str>,
    cancel: Option<&Arc<AtomicBool>>,
) -> Result<(), String> {
    let unchanged = match std::fs::symlink_metadata(file) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => expected.is_none(),
        Err(error) => return Err(error.to_string()),
        Ok(stat) if stat.is_file() && file.canonicalize().ok().as_deref() == Some(file) => {
            Some(local_digest(file, cancel)?.as_str()) == expected
        }
        Ok(_) => false,
    };
    if !unchanged {
        return Err(
            "A local file changed after the sync preview. Preview the folder again.".into(),
        );
    }
    Ok(())
}

fn local_digest(path: &Path, cancel: Option<&Arc<AtomicBool>>) -> Result<String, String> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
        .map_err(|error| error.to_string())?;
    if !file
        .metadata()
        .map_err(|error| error.to_string())?
        .is_file()
    {
        return Err("A local file changed during folder sync. Preview the folder again.".into());
    }
    digest(file, cancel)
}

pub(crate) fn local_parents(
    parent: &Path,
    create: bool,
    created: &mut Vec<PathBuf>,
) -> Result<(), String> {
    if !absolute_folder(parent) {
        return Err("Choose an absolute local folder".into());
    }
    let mut current = PathBuf::from("/");
    for part in parent.components().skip(1) {
        current.push(part);
        match std::fs::symlink_metadata(&current) {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound && create => {
                match std::fs::create_dir(&current) {
                    Ok(()) => created.push(current.clone()),
                    Err(error)
                        if error.kind() == std::io::ErrorKind::AlreadyExists
                            && std::fs::symlink_metadata(&current)
                                .is_ok_and(|stat| stat.is_dir()) => {}
                    Err(error) => return Err(error.to_string()),
                }
            }
            Ok(stat) if stat.is_dir() => {}
            Ok(_) => {
                return Err(format!(
                    "Folder sync does not traverse {}",
                    current.display()
                ))
            }
            Err(error) => return Err(error.to_string()),
        }
    }
    Ok(())
}

pub(crate) fn verify_remote(
    sftp: &RemoteFs,
    path: &Path,
    expected: Option<&str>,
    cancel: Option<&Arc<AtomicBool>>,
) -> Result<(), String> {
    let unchanged = match sftp.lstat(path) {
        Ok(stat)
            if stat.perm.is_some_and(|mode| mode & 0o170000 == 0o100000) && expected.is_some() =>
        {
            let file = sftp.open(path).map_err(|error| error.to_string())?;
            Some(digest(file, cancel)?.as_str()) == expected
        }
        Err(error) if error.code() == ErrorCode::SFTP(2) => expected.is_none(),
        Err(error) => return Err(error.to_string()),
        Ok(_) => false,
    };
    if !unchanged {
        return Err(
            "A remote file changed after the sync preview. Preview the folder again.".into(),
        );
    }
    Ok(())
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum EntryKind {
    File,
    Directory,
    Other,
}

type Inventory = BTreeMap<PathBuf, EntryKind>;

fn is_transfer_checkpoint(path: &Path) -> bool {
    let Some(name) = path.file_name().and_then(|part| part.to_str()) else {
        return false;
    };
    let id = name
        .strip_prefix(".ternway-download-")
        .map(|suffix| suffix.strip_suffix(".part").unwrap_or(suffix))
        .or_else(|| {
            name.strip_prefix('.')
                .and_then(|name| name.rsplit_once(".ternway-upload-"))
                .and_then(|(_, suffix)| suffix.strip_suffix(".part"))
        });
    id.is_some_and(|id| uuid::Uuid::parse_str(id).is_ok_and(|parsed| parsed.to_string() == id))
}

fn remote_files(
    sftp: &RemoteFs,
    root: &Path,
    cancel: Option<&Arc<AtomicBool>>,
) -> Result<Inventory, String> {
    let mut pending = vec![PathBuf::new()];
    let mut files = Inventory::new();
    let mut visited = 0;
    while let Some(relative) = pending.pop() {
        let path = root.join(&relative);
        if !relative.as_os_str().is_empty() {
            remote_parents(sftp, &path, false)?;
        }
        let mut directory = sftp.opendir(&path).map_err(|error| error.to_string())?;
        loop {
            ensure_not_cancelled(cancel)?;
            let (name, stat) = match directory.readdir() {
                Ok(entry) => entry,
                Err(error) if error.code() == ErrorCode::Session(-16) => break,
                Err(error) => return Err(error.to_string()),
            };
            if name.file_name() != Some(name.as_os_str()) {
                continue;
            }
            visited += 1;
            if visited > MAX_FILES {
                return Err("Folder sync previews are limited to 1,000 remote entries".into());
            }
            if is_transfer_checkpoint(&name) {
                continue;
            }
            let name = relative.join(name);
            let kind = match stat.perm.map(|mode| mode & 0o170000) {
                Some(0o040000) => {
                    pending.push(name.clone());
                    EntryKind::Directory
                }
                Some(0o100000) => EntryKind::File,
                _ => EntryKind::Other,
            };
            files.insert(name, kind);
        }
    }
    Ok(files)
}

fn local_files(root: &Path, cancel: Option<&Arc<AtomicBool>>) -> Result<Inventory, String> {
    let mut files = Inventory::new();
    let mut walk = walkdir::WalkDir::new(root).min_depth(1).into_iter();
    let mut visited = 0;
    while let Some(entry) = walk.next() {
        ensure_not_cancelled(cancel)?;
        visited += 1;
        if visited > MAX_FILES {
            return Err("Folder sync previews are limited to 1,000 local entries".into());
        }
        let entry = entry.map_err(|error| error.to_string())?;
        if is_transfer_checkpoint(entry.path()) {
            if entry.file_type().is_dir() {
                walk.skip_current_dir();
            }
            continue;
        }
        let relative = entry
            .path()
            .strip_prefix(root)
            .map_err(|error| error.to_string())?;
        let kind = if entry.file_type().is_dir() {
            EntryKind::Directory
        } else if entry.file_type().is_file() {
            EntryKind::File
        } else {
            EntryKind::Other
        };
        files.insert(relative.to_path_buf(), kind);
    }
    Ok(files)
}

fn blocked_destination(entries: &Inventory, relative: &Path) -> bool {
    entries
        .get(relative)
        .is_some_and(|kind| *kind != EntryKind::File)
        || relative.ancestors().skip(1).any(|parent| {
            entries
                .get(parent)
                .is_some_and(|kind| *kind != EntryKind::Directory)
        })
}

#[tauri::command(async)]
pub(crate) fn preview_folder_sync(
    state: State<'_, AppState>,
    server_id: String,
    source: PathBuf,
    destination: PathBuf,
    operation_id: Option<String>,
    direction: Option<Direction>,
) -> Result<Plan, AppError> {
    Ok(preview(
        &state.store,
        &server_id,
        source,
        destination,
        operation_id.as_deref(),
        direction.unwrap_or_default(),
    )?)
}

fn preview(
    store: &Store,
    server_id: &str,
    source: PathBuf,
    destination: PathBuf,
    operation_id: Option<&str>,
    direction: Direction,
) -> Result<Plan, String> {
    let route = crate::transfer_queue::route_key(store, server_id)?;
    if !absolute_folder(&source) || !absolute_folder(&destination) {
        return Err("Choose absolute paths for both folders".into());
    }
    let source = source.canonicalize().map_err(|error| error.to_string())?;
    if !source.is_dir() {
        return Err("Choose a local folder to sync".into());
    }
    crate::ssh::with_client(store, server_id, operation_id, |client, _| {
        let cancellation = client.cancellation_token();
        let cancel = cancellation.as_ref();
        let sftp = client.sftp()?;
        remote_parents(&sftp, &destination, false)?;
        let local = local_files(&source, cancel)?;
        let remote = remote_files(&sftp, &destination, cancel)?;
        let (from, to) = match direction {
            Direction::Push => (&local, &remote),
            Direction::Pull => (&remote, &local),
        };
        let mut entries = Vec::new();
        let mut unchanged = 0;
        let mut skipped = 0;

        for (relative, kind) in from {
            ensure_not_cancelled(cancel)?;
            if *kind == EntryKind::Directory {
                continue;
            }
            if *kind != EntryKind::File
                || relative.to_str().is_none()
                || blocked_destination(to, relative)
            {
                skipped += 1;
                continue;
            }
            let local_hash = if local.get(relative) == Some(&EntryKind::File) {
                let path = source.join(relative);
                local_parents(
                    path.parent().ok_or("Missing source folder")?,
                    false,
                    &mut Vec::new(),
                )?;
                Some(local_digest(&path, cancel)?)
            } else {
                None
            };
            let remote_hash = if remote.get(relative) == Some(&EntryKind::File) {
                let path = destination.join(relative);
                remote_parents(&sftp, path.parent().ok_or("Missing remote folder")?, false)?;
                if !sftp
                    .lstat(&path)
                    .is_ok_and(|stat| stat.perm.is_some_and(|mode| mode & 0o170000 == 0o100000))
                {
                    return Err(
                        "A remote file changed during the sync preview. Preview the folder again."
                            .into(),
                    );
                }
                let file = sftp.open(&path).map_err(|error| error.to_string())?;
                Some(digest(file, cancel)?)
            } else {
                None
            };
            if local_hash == remote_hash {
                unchanged += 1;
            } else {
                entries.push(PlanEntry {
                    relative: relative.clone(),
                    guard: SyncGuard {
                        local_hash,
                        remote_hash,
                    },
                });
            }
        }
        if crate::transfer_queue::route_key(store, server_id)? != route {
            return Err("The connection changed. Preview the folder again.".into());
        }
        let remote_only = to
            .iter()
            .filter(|(path, kind)| {
                **kind == EntryKind::File && !from.contains_key(*path) && path.to_str().is_some()
            })
            .map(|(path, _)| path.clone())
            .collect();
        Ok(Plan {
            server_id: server_id.into(),
            route,
            source,
            destination,
            entries,
            unchanged,
            remote_only,
            skipped,
            direction,
        })
    })
}
