use crate::models::{Page, RemoteFile};
use serde::Serialize;
use std::fs::FileType;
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
    let mut sorted = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|error| error.to_string())?;
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        let hidden = name.starts_with('.');
        if hidden && !show_hidden {
            continue;
        }
        let Some(kind) = entry.file_type().ok().and_then(file_kind) else {
            continue;
        };
        sorted.push((kind != "directory", name, entry));
    }
    sorted.sort_unstable_by(|left, right| (left.0, &left.1).cmp(&(right.0, &right.1)));

    // Ordering only needs the type returned by the directory iterator. Read
    // full metadata for this page and one lookahead entry.
    let mut files = sorted
        .into_iter()
        .skip(offset)
        .filter_map(|(_, name, entry)| {
            let metadata = entry.metadata().ok()?;
            let kind = file_kind(metadata.file_type())?;
            let hidden = name.starts_with('.');
            let modified_at = metadata.modified().ok().and_then(|time| {
                time.duration_since(UNIX_EPOCH)
                    .ok()?
                    .as_secs()
                    .try_into()
                    .ok()
            });
            Some(RemoteFile {
                name,
                path: entry.path().to_string_lossy().into_owned(),
                kind: kind.into(),
                size_bytes: metadata.len(),
                modified_at,
                permissions: None,
                uid: None,
                gid: None,
                hidden,
            })
        });
    let items = files.by_ref().take(limit.clamp(1, 200)).collect();
    Ok(Directory {
        path: visible_path.into(),
        entries: Page {
            items,
            has_more: files.next().is_some(),
        },
    })
}

fn file_kind(kind: FileType) -> Option<&'static str> {
    if kind.is_dir() {
        Some("directory")
    } else if kind.is_symlink() {
        Some("symlink")
    } else if kind.is_file() {
        Some("file")
    } else {
        None
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::{fs, os::unix::fs::symlink};

    #[test]
    fn pages_sort_directories_first_and_keep_hidden_files_and_symlinks_distinct() {
        let path =
            std::env::temp_dir().join(format!("ternway-local-files-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&path).unwrap();
        fs::create_dir(path.join("z-folder")).unwrap();
        fs::write(path.join("a-file"), b"abc").unwrap();
        fs::write(path.join(".hidden"), b"").unwrap();
        symlink("z-folder", path.join("link")).unwrap();

        let page = |hidden, offset, limit| {
            list_local_files(Some(path.to_str().unwrap().into()), hidden, offset, limit)
                .unwrap()
                .entries
        };
        let first = page(false, 0, 2);
        assert!(first.has_more);
        assert_eq!(first.items[0].name, "z-folder");
        assert_eq!(first.items[1].size_bytes, 3);
        let last = page(false, 2, 2);
        assert!(!last.has_more);
        assert_eq!(last.items[0].kind, "symlink");
        assert_eq!(page(true, 1, 1).items[0].name, ".hidden");
        assert!(page(false, 3, 10).items.is_empty());
        fs::remove_dir_all(path).unwrap();
    }
}
