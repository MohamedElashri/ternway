use crate::models::{Page, RemoteFile};
use serde::Serialize;
use std::path::PathBuf;
use std::time::UNIX_EPOCH;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Directory {
    path: String,
    entries: Page<RemoteFile>,
}

#[tauri::command(async)]
pub(crate) fn list_local_files(
    path: Option<String>,
    show_hidden: bool,
    offset: usize,
    limit: usize,
) -> Result<Directory, String> {
    let path = match path {
        Some(path) if PathBuf::from(&path).is_absolute() => PathBuf::from(path),
        Some(_) => return Err("Choose an absolute local path".into()),
        None => dirs::home_dir().ok_or("Could not locate your home directory")?,
    };
    let path = path.canonicalize().map_err(|error| error.to_string())?;
    let visible_path = path.to_str().ok_or("The local path is not valid UTF-8")?;
    let entries = std::fs::read_dir(&path).map_err(|error| error.to_string())?;
    let mut files = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|error| error.to_string())?;
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        let hidden = name.starts_with('.');
        if hidden && !show_hidden {
            continue;
        }
        let Ok(metadata) = entry.metadata() else {
            continue;
        };
        let kind = if metadata.is_dir() {
            "directory"
        } else if metadata.is_symlink() {
            "symlink"
        } else if metadata.is_file() {
            "file"
        } else {
            continue;
        };
        let modified_at = metadata.modified().ok().and_then(|time| {
            time.duration_since(UNIX_EPOCH)
                .ok()?
                .as_secs()
                .try_into()
                .ok()
        });
        files.push(RemoteFile {
            name: name.into(),
            path: entry.path().to_string_lossy().into_owned(),
            kind: kind.into(),
            size_bytes: metadata.len(),
            modified_at,
            permissions: None,
            uid: None,
            gid: None,
            hidden,
        });
    }
    files.sort_unstable_by(|left, right| {
        (left.kind != "directory", &left.name).cmp(&(right.kind != "directory", &right.name))
    });
    let limit = limit.clamp(1, 200);
    let has_more = files.len() > offset.saturating_add(limit);
    Ok(Directory {
        path: visible_path.into(),
        entries: Page {
            items: files.into_iter().skip(offset).take(limit).collect(),
            has_more,
        },
    })
}
