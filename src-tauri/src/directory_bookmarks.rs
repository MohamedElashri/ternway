use crate::{storage::Store, AppError, AppState};
use rusqlite::{params, Connection};
use serde::Serialize;
use tauri::{AppHandle, Emitter, State};

const BOOKMARK_LIMIT: usize = 100;

#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct DirectoryBookmark {
    path: String,
    label: String,
}

pub(crate) fn validate(path: &str, label: &str) -> Result<(), String> {
    if !path.starts_with('/') || path.len() > 4096 || path.chars().any(char::is_control) {
        return Err(
            "Use an absolute directory path of up to 4096 bytes without control characters.".into(),
        );
    }
    if label.trim().is_empty() || label.chars().count() > 80 || label.chars().any(char::is_control)
    {
        return Err("Use a bookmark name of up to 80 characters without line breaks.".into());
    }
    Ok(())
}

fn list(db: &Connection, server_id: &str) -> Result<Vec<DirectoryBookmark>, String> {
    let mut statement = db.prepare(
        "SELECT path, label FROM directory_bookmarks WHERE server_id = ?1 ORDER BY label COLLATE NOCASE, path"
    ).map_err(|error| error.to_string())?;
    let rows = statement
        .query_map([server_id], |row| {
            Ok(DirectoryBookmark {
                path: row.get(0)?,
                label: row.get(1)?,
            })
        })
        .map_err(|error| error.to_string())?;
    rows.collect::<rusqlite::Result<_>>()
        .map_err(|error| error.to_string())
}

fn save(
    store: &Store,
    server_id: &str,
    path: &str,
    label: Option<&str>,
) -> Result<Vec<DirectoryBookmark>, String> {
    validate(path, label.unwrap_or("Remove bookmark"))?;
    let mut db = store.connection.lock().map_err(|error| error.to_string())?;
    let tx = db.transaction().map_err(|error| error.to_string())?;
    if let Some(label) = label {
        let changed = tx
            .execute(
                "INSERT INTO directory_bookmarks (server_id, path, label)
             SELECT ?1, ?2, ?3 WHERE
                 EXISTS (SELECT 1 FROM directory_bookmarks WHERE server_id = ?1 AND path = ?2)
                 OR (SELECT COUNT(*) FROM directory_bookmarks WHERE server_id = ?1) < ?4
             ON CONFLICT(server_id, path) DO UPDATE SET label = excluded.label",
                params![server_id, path, label.trim(), BOOKMARK_LIMIT],
            )
            .map_err(|error| format!("Could not save directory bookmark: {error}"))?;
        if changed == 0 {
            return Err(format!(
                "A host can have up to {BOOKMARK_LIMIT} directory bookmarks."
            ));
        }
    } else {
        tx.execute(
            "DELETE FROM directory_bookmarks WHERE server_id = ?1 AND path = ?2",
            params![server_id, path],
        )
        .map_err(|error| format!("Could not remove directory bookmark: {error}"))?;
    }
    let bookmarks = list(&tx, server_id)?;
    tx.commit().map_err(|error| error.to_string())?;
    Ok(bookmarks)
}

#[tauri::command(async)]
pub fn list_directory_bookmarks(
    state: State<'_, AppState>,
    server_id: String,
) -> Result<Vec<DirectoryBookmark>, AppError> {
    let db = state
        .store
        .connection
        .lock()
        .map_err(|error| error.to_string())?;
    Ok(list(&db, &server_id)?)
}

#[tauri::command(async)]
pub fn set_directory_bookmark(
    app: AppHandle,
    state: State<'_, AppState>,
    server_id: String,
    path: String,
    label: Option<String>,
) -> Result<Vec<DirectoryBookmark>, AppError> {
    let bookmarks = save(&state.store, &server_id, &path, label.as_deref())?;
    let _ = app.emit("directory-bookmarks-changed", &server_id);
    Ok(bookmarks)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::ServerDraft;
    use serde_json::json;

    #[test]
    fn directory_bookmarks_are_bound_to_a_host_and_survive_reopening() {
        let dir = std::env::temp_dir().join(format!("ternway-bookmarks-{}", uuid::Uuid::new_v4()));
        let path = dir.join("state.sqlite");
        let vault = dir.join("vault");
        let store = Store::open(&path, &vault).unwrap();
        let create = |name| {
            store.save_server(&serde_json::from_value::<ServerDraft>(
            json!({"name": name, "host": name, "port": 22, "username": "qa", "authMethod": "privateKey"})
        ).unwrap()).unwrap().id
        };
        let first = create("first");
        let second = create("second");
        assert!(save(&store, &first, "relative", Some("Invalid")).is_err());
        assert!(save(&store, &first, "/var/log", Some(" ")).is_err());
        save(&store, &first, "/var/log", Some("Logs")).unwrap();
        save(&store, &first, "/var/log", Some("System logs")).unwrap();
        save(&store, &second, "/var/log", Some("Other logs")).unwrap();
        drop(store);
        let store = Store::open(&path, &vault).unwrap();
        assert_eq!(
            list(&store.connection.lock().unwrap(), &first).unwrap(),
            vec![DirectoryBookmark {
                path: "/var/log".into(),
                label: "System logs".into()
            }]
        );
        assert!(save(&store, &first, "/var/log", None).unwrap().is_empty());
        assert_eq!(
            list(&store.connection.lock().unwrap(), &second).unwrap()[0].label,
            "Other logs"
        );
        drop(store);
        let _ = std::fs::remove_dir_all(dir);
    }
}
