//! The ternway config file, in Ghostty's `key = value` format.
//!
//! Rust reads the files, follows `config-file` includes, finds theme files and watches
//! everything it read; the frontend interprets the keys. Standalone Ghostty settings can
//! be read separately and copied into the Ternway configuration.

use notify::event::ModifyKind;
use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{mpsc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter};

const MAX_INCLUDE_DEPTH: usize = 10;
const RELOAD_DEBOUNCE: Duration = Duration::from_millis(150);

const DEFAULT_CONFIG_HEADER: &str = "\
# Ternway configuration, in Ghostty's format: https://ghostty.org/docs/config
#
# Changes to this file apply to Ternway when saved.
";
const LEGACY_CONFIG_HEADER: &str = "\
# Ternway configuration, in Ghostty's format: https://ghostty.org/docs/config
#
# Your Ghostty config is included below. Set workspace size and window mode in Ternway.
# Settings after the include override it for Ternway only. Changes apply on save.
";

fn ghostty_config_paths() -> Vec<PathBuf> {
    let mut paths = Vec::new();
    if let Some(config_home) = config_home() {
        let directory = config_home.join("ghostty");
        paths.extend([directory.join("config.ghostty"), directory.join("config")]);
    }
    if cfg!(target_os = "macos") {
        if let Some(home) = dirs::home_dir() {
            let directory = home.join("Library/Application Support/com.mitchellh.ghostty");
            paths.extend([directory.join("config.ghostty"), directory.join("config")]);
        }
    }
    paths
}

fn generated_ghostty_include(text: &str, value: &str, config_path: &Path) -> bool {
    let Some(value) = value.strip_prefix('?') else {
        return false;
    };
    if !text.starts_with(LEGACY_CONFIG_HEADER) {
        return false;
    }
    let target = expand_home(value);
    ghostty_config_paths().iter().any(|path| path == &target)
        || config_path.parent().and_then(Path::parent)
            .is_some_and(|home| target == home.join("ghostty/config"))
        || dirs::home_dir().is_some_and(|home| target == home.join(".config/ghostty/config"))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigEntry {
    pub file: String,
    pub line: usize,
    pub key: String,
    pub value: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadedConfig {
    pub path: String,
    pub revision: String,
    pub includes: Vec<String>,
    pub entries: Vec<ConfigEntry>,
    pub errors: Vec<String>,
    /// Files in `profiles/`; each is layered on top of the main config.
    pub profiles: Vec<ProfileConfig>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileConfig {
    pub name: String,
    pub revision: String,
    pub includes: Vec<String>,
    pub entries: Vec<ConfigEntry>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigUpdate {
    pub key: String,
    pub values: Vec<String>,
}
fn includes(path: &Path) -> Vec<String> {
    let text = fs::read_to_string(path).unwrap_or_default();
    text.lines().filter_map(parse_line)
        .filter_map(|(key, value)| (key == "config-file" && !generated_ghostty_include(&text, &value, path)).then_some(value)).collect()
}

/// Keeps the file watcher alive; replaced on every load because includes can change.
#[derive(Default)]
pub struct ConfigWatcher(Mutex<Option<RecommendedWatcher>>);

/// `$XDG_CONFIG_HOME` or `~/.config`, on macOS too, like Ghostty.
fn config_home() -> Option<PathBuf> {
    std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .or_else(|| dirs::home_dir().map(|home| home.join(".config")))
}

pub fn config_path() -> Result<PathBuf, String> {
    config_home()
        .map(|home| home.join("ternway").join("config"))
        .ok_or_else(|| "Could not find your home directory".to_string())
}

fn expand_home(value: &str) -> PathBuf {
    match (value.strip_prefix("~/"), dirs::home_dir()) {
        (Some(rest), Some(home)) => home.join(rest),
        _ => PathBuf::from(value),
    }
}

/// Splits a `key = value` line. Comments and blank lines give `None`.
pub(crate) fn parse_line(line: &str) -> Option<(String, String)> {
    let line = line.trim();
    if line.is_empty() || line.starts_with('#') {
        return None;
    }
    let (key, value) = line.split_once('=').unwrap_or((line, ""));
    let value = value.trim();
    let value = value
        .strip_prefix('"')
        .and_then(|inner| inner.strip_suffix('"'))
        .unwrap_or(value);
    Some((key.trim().to_string(), value.to_string()))
}

fn read_entries(
    path: &Path,
    depth: usize,
    visited: &mut HashSet<PathBuf>,
    loaded: &mut LoadedConfig,
    files: &mut Vec<PathBuf>,
    ghostty_configs: &[PathBuf],
    from_ghostty: bool,
) {
    let canonical = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let from_ghostty = from_ghostty || ghostty_configs.contains(&canonical);
    if !visited.insert(canonical) {
        loaded
            .errors
            .push(format!("{} is included more than once", path.display()));
        return;
    }
    files.push(path.to_path_buf());
    let text = match fs::read_to_string(path) {
        Ok(text) => text,
        Err(error) => {
            loaded
                .errors
                .push(format!("Could not read {}: {error}", path.display()));
            return;
        }
    };
    let mut entries: Vec<_> = text.lines().enumerate()
        .filter_map(|(index, line)| parse_line(line).map(|(key, value)| (index, key, value)))
        .collect();
    if from_ghostty {
        // Standalone Ghostty applies includes after the containing file.
        entries.sort_by_key(|(_, key, _)| key == "config-file");
    }
    for (index, key, value) in entries {
        if key == "config-file" {
            if depth == 0 && generated_ghostty_include(&text, &value, path) {
                continue;
            }
            let (optional, target) = match value.strip_prefix('?') {
                Some(target) => (true, target),
                None => (false, value.as_str()),
            };
            let target = expand_home(target);
            let target = if target.is_absolute() {
                target
            } else {
                path.parent().unwrap_or(Path::new("/")).join(target)
            };
            if depth >= MAX_INCLUDE_DEPTH {
                loaded
                    .errors
                    .push(format!("Includes nest too deeply at {}", target.display()));
            } else if target.exists() {
                read_entries(
                    &target, depth + 1, visited, loaded, files, ghostty_configs, from_ghostty,
                );
            } else if !optional {
                loaded
                    .errors
                    .push(format!("Included file {} does not exist", target.display()));
            } else {
                // Watch optional includes too, so creating one later applies it.
                files.push(target);
            }
            continue;
        }
        // Sizing and framing the Ghostty terminal is independent of the Ternway workspace.
        if from_ghostty
            && matches!(key.as_str(), "window-width" | "window-height" | "fullscreen" | "window-decoration")
        {
            continue;
        }
        loaded.entries.push(ConfigEntry {
            file: path.display().to_string(),
            line: index + 1,
            key,
            value,
        });
    }
}

/// Loads the config (creating the default one first) and watches every file it read.
pub fn load(app: &AppHandle, watcher: &ConfigWatcher) -> Result<LoadedConfig, String> {
    let path = config_path()?;
    if !path.exists() {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)
                .map_err(|error| format!("Could not create {}: {error}", parent.display()))?;
        }
        fs::write(&path, DEFAULT_CONFIG_HEADER)
            .map_err(|error| format!("Could not create {}: {error}", path.display()))?;
    }
    let mut loaded = LoadedConfig {
        path: path.display().to_string(),
        revision: crate::config_edit::revision(&fs::read_to_string(&path).unwrap_or_default()),
        includes: includes(&path),
        entries: Vec::new(),
        errors: Vec::new(),
        profiles: Vec::new(),
    };
    let mut files = Vec::new();
    let mut ghostty_paths = ghostty_config_paths();
    // An existing Ternway config can still include this path after XDG_CONFIG_HOME changes.
    if let Some(home) = dirs::home_dir() {
        ghostty_paths.push(home.join(".config/ghostty/config"));
    }
    let ghostty_configs: Vec<_> = ghostty_paths
        .into_iter()
        .filter_map(|path| fs::canonicalize(path).ok())
        .collect();
    read_entries(
        &path, 0, &mut HashSet::new(), &mut loaded, &mut files, &ghostty_configs, false,
    );
    let profiles_dir = path.with_file_name("profiles");
    loaded.profiles = read_profiles(&profiles_dir, &mut loaded.errors, &mut files, &ghostty_configs);
    if let Err(error) = watch(app, watcher, &files, &profiles_dir) {
        loaded.errors.push(error);
    }
    Ok(loaded)
}

pub fn import_ghostty_config() -> Result<Vec<ConfigEntry>, String> {
    let paths: Vec<_> = ghostty_config_paths().into_iter().filter(|path| path.is_file()).collect();
    if paths.is_empty() {
        return Err("No standalone Ghostty configuration was found.".into());
    }
    let mut loaded = LoadedConfig {
        path: String::new(),
        revision: String::new(),
        includes: Vec::new(),
        entries: Vec::new(),
        errors: Vec::new(),
        profiles: Vec::new(),
    };
    let mut visited = HashSet::new();
    let mut files = Vec::new();
    for path in paths {
        if fs::canonicalize(&path).is_ok_and(|path| visited.contains(&path)) {
            continue;
        }
        read_entries(&path, 0, &mut visited, &mut loaded, &mut files, &[], true);
    }
    if loaded.errors.is_empty() { Ok(loaded.entries) } else { Err(loaded.errors.join("\n")) }
}

fn read_profiles(
    dir: &Path,
    errors: &mut Vec<String>,
    files: &mut Vec<PathBuf>,
    ghostty_configs: &[PathBuf],
) -> Vec<ProfileConfig> {
    let Ok(listing) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut paths: Vec<PathBuf> = listing
        .filter_map(|entry| entry.ok().map(|entry| entry.path()))
        .filter(|path| path.is_file())
        .filter(|path| {
            path.file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| !name.starts_with('.') && !name.ends_with('~'))
        })
        .collect();
    paths.sort();
    paths
        .into_iter()
        .map(|path| {
            let mut profile = LoadedConfig {
                path: path.display().to_string(),
                revision: crate::config_edit::revision(&fs::read_to_string(&path).unwrap_or_default()),
                includes: includes(&path),
                entries: Vec::new(),
                errors: Vec::new(),
                profiles: Vec::new(),
            };
            read_entries(
                &path, 0, &mut HashSet::new(), &mut profile, files, ghostty_configs, false,
            );
            errors.append(&mut profile.errors);
            ProfileConfig {
                name: path
                    .file_name()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .into_owned(),
                revision: profile.revision,
                includes: profile.includes,
                entries: profile.entries,
            }
        })
        .collect()
}

/// Theme lookup order matches Ghostty: user theme directories, then the bundled themes.
fn theme_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(home) = config_home() {
        dirs.push(home.join("ternway").join("themes"));
        dirs.push(home.join("ghostty").join("themes"));
    }
    if let Some(resources) = std::env::var_os("GHOSTTY_RESOURCES_DIR") {
        dirs.push(PathBuf::from(resources).join("themes"));
    }
    dirs.push(PathBuf::from("/usr/share/ghostty/themes"));
    dirs.push(PathBuf::from("/usr/local/share/ghostty/themes"));
    dirs.push(PathBuf::from(
        "/Applications/Ghostty.app/Contents/Resources/ghostty/themes",
    ));
    dirs
}

/// Reads a theme by name, or by absolute path as Ghostty allows.
pub fn load_theme(name: &str) -> Result<Vec<ConfigEntry>, String> {
    let name = name.trim();
    let path = if name.starts_with('/') || name.starts_with("~/") {
        expand_home(name)
    } else {
        if name.is_empty() || name.contains('/') || name.contains("..") {
            return Err(format!("Invalid theme name \"{name}\""));
        }
        theme_dirs()
            .into_iter()
            .map(|dir| dir.join(name))
            .find(|path| path.is_file())
            .ok_or_else(|| format!("Theme \"{name}\" was not found"))?
    };
    let text = fs::read_to_string(&path)
        .map_err(|error| format!("Could not read theme {}: {error}", path.display()))?;
    Ok(text
        .lines()
        .enumerate()
        .filter_map(|(index, line)| {
            parse_line(line).map(|(key, value)| ConfigEntry {
                file: path.display().to_string(),
                line: index + 1,
                key,
                value,
            })
        })
        .collect())
}

fn watch(
    app: &AppHandle,
    watcher: &ConfigWatcher,
    files: &[PathBuf],
    profiles_dir: &Path,
) -> Result<(), String> {
    let watched: HashSet<PathBuf> = files.iter().cloned().collect();
    let profiles = profiles_dir.to_path_buf();
    let (sender, receiver) = mpsc::channel::<()>();
    let mut new_watcher =
        notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
            if let Ok(event) = event {
                // Reading the config produces access events; only react to real changes.
                let changed = matches!(
                    event.kind,
                    EventKind::Create(_)
                        | EventKind::Remove(_)
                        | EventKind::Modify(
                            ModifyKind::Data(_) | ModifyKind::Name(_) | ModifyKind::Any
                        )
                );
                // Any file in profiles/ counts, so new profiles are picked up.
                let relevant = event.paths.iter().any(|path| {
                    watched.contains(path) || path == &profiles || path.parent() == Some(profiles.as_path())
                });
                if changed && relevant {
                    let _ = sender.send(());
                }
            }
        })
        .map_err(|error| format!("Could not watch the config file: {error}"))?;
    // Watch directories: editors often save by replacing the file.
    let mut dirs: HashSet<&Path> = files.iter().filter_map(|file| file.parent()).collect();
    dirs.insert(profiles_dir);
    for dir in dirs.into_iter().filter(|dir| dir.is_dir()) {
        let _ = new_watcher.watch(dir, RecursiveMode::NonRecursive);
    }
    let app = app.clone();
    std::thread::spawn(move || {
        // Ends when the watcher (and with it the sender) is replaced or dropped.
        while receiver.recv().is_ok() {
            std::thread::sleep(RELOAD_DEBOUNCE);
            while receiver.try_recv().is_ok() {}
            let _ = app.emit("config-changed", ());
        }
    });
    *watcher
        .0
        .lock()
        .map_err(|_| "Config watcher lock was poisoned".to_string())? = Some(new_watcher);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_ghostty_lines() {
        assert_eq!(
            parse_line("palette = 0=#21222c  "),
            Some(("palette".into(), "0=#21222c".into()))
        );
        assert_eq!(
            parse_line("cursor-style = \"block\""),
            Some(("cursor-style".into(), "block".into()))
        );
        assert_eq!(
            parse_line("font-family ="),
            Some(("font-family".into(), "".into()))
        );
        assert_eq!(parse_line("  # comment"), None);
        assert_eq!(parse_line(""), None);
    }

    #[test]
    fn follows_includes_once() {
        let dir = std::env::temp_dir().join(format!("ternway-config-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        fs::write(
            dir.join("config"),
            "font-size = 12\nconfig-file = extra\nconfig-file = ?missing\nconfig-file = config\n",
        )
        .unwrap();
        fs::write(dir.join("extra"), "theme = Dracula\n").unwrap();
        let mut loaded = LoadedConfig {
            path: String::new(),
            revision: String::new(),
            includes: Vec::new(),
            entries: Vec::new(),
            errors: Vec::new(),
            profiles: Vec::new(),
        };
        let mut files = Vec::new();
        read_entries(
            &dir.join("config"),
            0,
            &mut HashSet::new(),
            &mut loaded,
            &mut files,
            &[],
            false,
        );
        let keys: Vec<_> = loaded
            .entries
            .iter()
            .map(|entry| entry.key.as_str())
            .collect();
        assert_eq!(keys, ["font-size", "theme"]);
        assert_eq!(loaded.errors.len(), 1, "{:?}", loaded.errors);
        assert!(files.contains(&dir.join("missing")));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn old_generated_ghostty_includes_are_dormant_and_explicit_includes_still_work() {
        let directory = std::env::temp_dir().join(format!("ternway-config-{}", uuid::Uuid::new_v4()));
        let ghostty = directory.join("ghostty/config");
        let ternway = directory.join("ternway/config");
        fs::create_dir_all(ghostty.parent().unwrap()).unwrap();
        fs::create_dir_all(ternway.parent().unwrap()).unwrap();
        fs::write(&ghostty, "theme = Dracula\nfont-size = 18\n").unwrap();
        let config = format!("{LEGACY_CONFIG_HEADER}config-file = ?{}\nfont-size = 13\n", ghostty.display());
        fs::write(&ternway, &config).unwrap();
        assert!(includes(&ternway).is_empty());
        let (mut loaded, mut files) = (LoadedConfig {
            path: String::new(), revision: String::new(), includes: Vec::new(), entries: Vec::new(),
            errors: Vec::new(), profiles: Vec::new(),
        }, Vec::new());
        read_entries(&ternway, 0, &mut HashSet::new(), &mut loaded, &mut files, &[], false);
        assert_eq!(loaded.entries.len(), 1);
        assert_eq!(loaded.entries[0].value, "13");
        assert_eq!(files, [ternway.clone()]);
        assert_eq!(fs::read_to_string(&ternway).unwrap(), config);
        let explicit = format!("{LEGACY_CONFIG_HEADER}config-file = {}\n", ghostty.display());
        fs::write(&ternway, explicit).unwrap();
        assert_eq!(includes(&ternway), [ghostty.display().to_string()]);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn ghostty_includes_keep_terminal_settings_without_sizing_or_framing_the_workspace() {
        let dir = std::env::temp_dir().join(format!("ternway-shared-config-{}", uuid::Uuid::new_v4()));
        let ghostty = dir.join("ghostty/config");
        fs::create_dir_all(ghostty.parent().unwrap()).unwrap();
        fs::write(&ghostty, "window-width = 80\nfullscreen = true\nfont-size = 14\nconfig-file = nested\n").unwrap();
        fs::write(ghostty.with_file_name("nested"), "window-height = 20\nwindow-decoration = false\nfont-family = Mono\nquick-terminal-size = 35%\n").unwrap();
        fs::write(dir.join("workspace"), "window-height = 32\nwindow-decoration = true\n").unwrap();
        let main = dir.join("config");
        fs::write(&main, "config-file = ghostty/config\nconfig-file = workspace\nwindow-width = 110\nfullscreen = false\n").unwrap();

        let mut loaded = LoadedConfig {
            path: String::new(),
            revision: String::new(),
            includes: Vec::new(),
            entries: Vec::new(),
            errors: Vec::new(),
            profiles: Vec::new(),
        };
        read_entries(
            &main,
            0,
            &mut HashSet::new(),
            &mut loaded,
            &mut Vec::new(),
            &[fs::canonicalize(&ghostty).unwrap()],
            false,
        );
        let settings: Vec<_> = loaded.entries.iter().map(|entry| (entry.key.as_str(), entry.value.as_str())).collect();
        assert_eq!(settings, [
            ("font-size", "14"), ("font-family", "Mono"), ("quick-terminal-size", "35%"),
            ("window-height", "32"), ("window-decoration", "true"),
            ("window-width", "110"), ("fullscreen", "false"),
        ]);
        assert!(loaded.errors.is_empty(), "{:?}", loaded.errors);
        fs::remove_dir_all(dir).unwrap();
    }
}
