use crate::{desktop_windows, layout_files, storage::Store, AppError};
use serde::{Deserialize, Serialize};
use std::{
    io::ErrorKind,
    os::unix::fs::DirBuilderExt,
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{AppHandle, Emitter, Manager, State};
use uuid::Uuid;

const DEFAULT: Uuid = Uuid::nil();
const LIMIT: usize = 32;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryProfile {
    id: Uuid,
    name: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Catalog {
    version: u8,
    active_id: Uuid,
    profiles: Vec<LibraryProfile>,
}

impl Default for Catalog {
    fn default() -> Self {
        Self {
            version: 1,
            active_id: DEFAULT,
            profiles: vec![LibraryProfile {
                id: DEFAULT,
                name: "Default".into(),
            }],
        }
    }
}

pub struct LibraryProfiles {
    root: PathBuf,
    active_id: Uuid,
    catalog: Mutex<Catalog>,
}

fn normalize_name(value: &str) -> Result<String, String> {
    let name = value.split_whitespace().collect::<Vec<_>>().join(" ");
    if name.is_empty() || name.chars().count() > 60 || value.chars().any(|c| c.is_control()) {
        return Err("Use a library name of 1–60 characters".into());
    }
    Ok(name)
}

fn catalog_path(root: &Path) -> PathBuf {
    root.join("library-profiles.json")
}

fn write_catalog(root: &Path, catalog: &Catalog) -> Result<(), String> {
    layout_files::private_write(
        &catalog_path(root),
        &serde_json::to_vec_pretty(catalog).map_err(|error| error.to_string())?,
    )
}

impl LibraryProfiles {
    pub fn open(root: PathBuf) -> Result<Self, String> {
        let catalog = match std::fs::metadata(catalog_path(&root)) {
            Ok(_) => {
                let content = layout_files::read(&catalog_path(&root))?;
                serde_json::from_str::<Catalog>(&content)
                    .map_err(|error| format!("Could not read the library profiles: {error}"))?
            }
            Err(error) if error.kind() == ErrorKind::NotFound => Catalog::default(),
            Err(error) => return Err(format!("Could not read the library profiles: {error}")),
        };
        let mut ids = std::collections::BTreeSet::new();
        let mut names = std::collections::BTreeSet::new();
        if catalog.version != 1
            || catalog.profiles.len() > LIMIT
            || !catalog.profiles.iter().any(|profile| profile.id == DEFAULT)
            || !catalog
                .profiles
                .iter()
                .any(|profile| profile.id == catalog.active_id)
            || catalog.profiles.iter().any(|profile| {
                !ids.insert(profile.id)
                    || !names.insert(profile.name.to_lowercase())
                    || normalize_name(&profile.name).as_deref() != Ok(profile.name.as_str())
            })
        {
            return Err("The library profile catalog is invalid".into());
        }
        let profiles = Self {
            root,
            active_id: catalog.active_id,
            catalog: Mutex::new(catalog),
        };
        profiles.ensure_directory(profiles.active_id)?;
        Ok(profiles)
    }

    fn directory(&self, id: Uuid) -> PathBuf {
        if id == DEFAULT {
            self.root.clone()
        } else {
            self.root.join("libraries").join(id.to_string())
        }
    }

    fn ensure_directory(&self, id: Uuid) -> Result<PathBuf, String> {
        let path = self.directory(id);
        std::fs::DirBuilder::new()
            .mode(0o700)
            .recursive(true)
            .create(&path)
            .map_err(|error| format!("Could not create library data directory: {error}"))?;
        Ok(path)
    }

    pub fn active_id(&self) -> Uuid {
        self.active_id
    }

    pub fn active_path(&self) -> PathBuf {
        self.directory(self.active_id)
    }

    fn edit(&self, id: Option<Uuid>, name: &str) -> Result<LibraryProfile, String> {
        let name = normalize_name(name)?;
        let mut catalog = self.catalog.lock().map_err(|error| error.to_string())?;
        let mut next = catalog.clone();
        if id.is_some_and(|id| !next.profiles.iter().any(|profile| profile.id == id)) {
            return Err("This library no longer exists".into());
        }
        let id = id.unwrap_or_else(Uuid::new_v4);
        if next
            .profiles
            .iter()
            .any(|profile| profile.id != id && profile.name.to_lowercase() == name.to_lowercase())
        {
            return Err("A library already has this name".into());
        }
        let profile = LibraryProfile { id, name };
        if let Some(previous) = next.profiles.iter_mut().find(|entry| entry.id == id) {
            *previous = profile.clone();
        } else {
            if next.profiles.len() >= LIMIT {
                return Err("You can keep up to 32 libraries".into());
            }
            self.ensure_directory(id)?;
            next.profiles.push(profile.clone());
        }
        write_catalog(&self.root, &next)?;
        *catalog = next;
        Ok(profile)
    }

    pub fn can_switch(&self, id: Uuid) -> Result<bool, String> {
        let catalog = self.catalog.lock().map_err(|error| error.to_string())?;
        if !catalog.profiles.iter().any(|profile| profile.id == id) {
            return Err("This library no longer exists".into());
        }
        Ok(id != self.active_id)
    }

    pub fn activate(&self, id: Uuid) -> Result<(), String> {
        if !self.can_switch(id)? {
            return Ok(());
        }
        let path = self.ensure_directory(id)?;
        // Validate the target's database and recovery state before committing the switch.
        Store::open(
            &path.join("ternway.sqlite3"),
            &path.join("ternway.credentials"),
        )?;
        let mut catalog = self.catalog.lock().map_err(|error| error.to_string())?;
        let mut next = catalog.clone();
        next.active_id = id;
        write_catalog(&self.root, &next)?;
        *catalog = next;
        Ok(())
    }
}

pub fn data_path(app: &AppHandle) -> PathBuf {
    app.state::<LibraryProfiles>().active_path()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibrarySelection {
    active_id: Uuid,
    profiles: Vec<LibraryProfile>,
}

#[tauri::command]
pub fn get_library_profiles(
    state: State<'_, LibraryProfiles>,
) -> Result<LibrarySelection, AppError> {
    let catalog = state.catalog.lock().map_err(|error| error.to_string())?;
    Ok(LibrarySelection {
        active_id: state.active_id,
        profiles: catalog.profiles.clone(),
    })
}

#[tauri::command(async)]
pub fn save_library_profile(
    app: AppHandle,
    state: State<'_, LibraryProfiles>,
    id: Option<Uuid>,
    name: String,
) -> Result<LibraryProfile, AppError> {
    let profile = state.edit(id, &name)?;
    let _ = app.emit("library-profiles-changed", ());
    Ok(profile)
}

#[tauri::command(async)]
pub fn switch_library_profile(
    app: AppHandle,
    state: State<'_, LibraryProfiles>,
    id: Uuid,
) -> Result<(), AppError> {
    if state.can_switch(id)? {
        desktop_windows::request_library_switch(&app, id)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::ServerDraft;
    use serde_json::json;

    #[test]
    fn library_profiles_keep_the_existing_data_and_isolate_connections_and_credentials() {
        let root =
            std::env::temp_dir().join(format!("ternway-library-profiles-{}", Uuid::new_v4()));
        let catalog = LibraryProfiles::open(root.clone()).unwrap();
        assert_eq!(catalog.active_path(), root);
        let existing = Store::open(
            &root.join("ternway.sqlite3"),
            &root.join("ternway.credentials"),
        )
        .unwrap();
        let draft: ServerDraft = serde_json::from_value(json!({
            "name": "Personal host", "host": "personal.example.invalid", "username": "qa", "port": 22
        })).unwrap();
        let id = existing.save_server(&draft).unwrap().id;
        existing
            .unlock_credentials("fixture master password")
            .unwrap();
        existing
            .set_ssh_password(&id, "fixture password", true)
            .unwrap();
        layout_files::private_write(&root.join("session.json"), b"personal layout").unwrap();
        let other = catalog.edit(None, " Work ").unwrap();
        assert!(catalog.edit(None, "work").is_err());
        assert_eq!(catalog.active_path(), root);
        catalog.activate(other.id).unwrap();
        let reopened = LibraryProfiles::open(root.clone()).unwrap();
        assert_eq!(reopened.active_id, other.id);
        let path = reopened.active_path();
        assert_ne!(path, root);
        let store = Store::open(
            &path.join("ternway.sqlite3"),
            &path.join("ternway.credentials"),
        )
        .unwrap();
        assert!(store.list_servers().unwrap().is_empty());
        assert!(!store.credential_status().configured);
        assert!(store.get_secret(&id, "password").unwrap().is_none());
        assert!(!path.join("session.json").exists());
        layout_files::private_write(&path.join("session.json"), b"work layout").unwrap();
        reopened.activate(DEFAULT).unwrap();
        assert_eq!(
            LibraryProfiles::open(root.clone()).unwrap().active_path(),
            root
        );
        assert_eq!(
            std::fs::read(root.join("session.json")).unwrap(),
            b"personal layout"
        );
        assert_eq!(
            std::fs::read(path.join("session.json")).unwrap(),
            b"work layout"
        );
        drop(store);
        drop(existing);
        let original = Store::open(
            &root.join("ternway.sqlite3"),
            &root.join("ternway.credentials"),
        )
        .unwrap();
        assert!(original.credential_status().configured);
        assert!(!original.credential_status().unlocked);
        original
            .unlock_credentials("fixture master password")
            .unwrap();
        assert_eq!(
            original.get_secret(&id, "password").unwrap().as_deref(),
            Some("fixture password")
        );
        drop(original);
        std::fs::remove_dir_all(root).unwrap();
    }
}
