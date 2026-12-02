//! The quick terminal (Ghostty's quick terminal, iTerm2's hotkey window): a borderless,
//! always-on-top window with local shells, shown and hidden by a global hotkey or by running
//! `ternway --toggle-quick` (for desktops where apps cannot grab global keys, such as GNOME on
//! Wayland, which also ignores window positions).

use std::sync::Mutex;
use tauri::{
    AppHandle, Manager, PhysicalPosition, PhysicalSize, Runtime, WebviewUrl, WebviewWindowBuilder,
    WindowEvent,
};

pub const LABEL: &str = "quick";
pub const TOGGLE_FLAG: &str = "--toggle-quick";

/// Ghostty's quick-terminal-position, quick-terminal-size and quick-terminal-autohide.
#[derive(Debug, Clone, PartialEq)]
pub struct QuickConfig {
    pub position: String,
    pub size: String,
    pub autohide: bool,
}

impl Default for QuickConfig {
    fn default() -> Self {
        Self {
            position: "top".into(),
            size: String::new(),
            autohide: true,
        }
    }
}

impl QuickConfig {
    /// A quick-only launch needs the same resolved settings before either webview is ready.
    pub(crate) fn from_entries(entries: &[crate::config::ConfigEntry]) -> Self {
        let mut settings = Self::default();
        for entry in entries {
            match (entry.key.as_str(), entry.value.as_str()) {
                (
                    "quick-terminal-position",
                    position @ ("top" | "bottom" | "left" | "right" | "center"),
                ) => {
                    settings.position = position.into();
                }
                ("quick-terminal-size", size) => settings.size = size.into(),
                ("quick-terminal-autohide", "true") => settings.autohide = true,
                ("quick-terminal-autohide", "false") => settings.autohide = false,
                _ => {}
            }
        }
        settings
    }
}

static CONFIG: Mutex<Option<QuickConfig>> = Mutex::new(None);

pub fn configure(config: QuickConfig) {
    if let Ok(mut current) = CONFIG.lock() {
        *current = Some(config);
    }
}

fn config() -> QuickConfig {
    CONFIG
        .lock()
        .ok()
        .and_then(|config| config.clone())
        .unwrap_or_default()
}

fn percentage_size(total: u32, percent: f64) -> u32 {
    ((f64::from(total) * percent / 100.0).round() as u32)
        .max(1)
        .min(total)
}

/// One `quick-terminal-size` value: `40%` of the screen, or pixels (`800px` or `800`).
fn size_value(value: &str, total: u32) -> Option<u32> {
    let value = value.trim();
    if let Some(percent) = value.strip_suffix('%') {
        let percent: f64 = percent.trim().parse().ok()?;
        return percent
            .is_finite()
            .then(|| percentage_size(total, percent.clamp(1.0, 100.0)));
    }
    let pixels: u32 = value
        .strip_suffix("px")
        .unwrap_or(value)
        .trim()
        .parse()
        .ok()?;
    Some(pixels.max(1).min(total))
}

/// The window rectangle within the work area (x, y, width, height). The first size value is the
/// dimension away from the edge (height for top/bottom), the second the one along it.
pub fn geometry(work: (i32, i32, u32, u32), position: &str, size: &str) -> (i32, i32, u32, u32) {
    let (x, y, width, height) = work;
    let mut values = size.split(',');
    let primary = values.next().unwrap_or("");
    let secondary = values.next().unwrap_or("");
    match position {
        "bottom" | "top" => {
            let h = size_value(primary, height).unwrap_or_else(|| percentage_size(height, 40.0));
            let w = size_value(secondary, width).unwrap_or(width);
            let left = x + ((width - w) / 2) as i32;
            let top = if position == "top" {
                y
            } else {
                y + (height - h) as i32
            };
            (left, top, w, h)
        }
        "left" | "right" => {
            let w = size_value(primary, width).unwrap_or_else(|| percentage_size(width, 40.0));
            let h = size_value(secondary, height).unwrap_or(height);
            let left = if position == "left" {
                x
            } else {
                x + (width - w) as i32
            };
            (left, y + ((height - h) / 2) as i32, w, h)
        }
        _ => {
            let w = size_value(primary, width).unwrap_or_else(|| percentage_size(width, 60.0));
            let h = size_value(secondary, height).unwrap_or_else(|| percentage_size(height, 60.0));
            (
                x + ((width - w) / 2) as i32,
                y + ((height - h) / 2) as i32,
                w,
                h,
            )
        }
    }
}

struct Placement {
    position: PhysicalPosition<i32>,
    size: PhysicalSize<u32>,
    scale: f64,
}

#[cfg(target_os = "linux")]
fn fixed_size(size: PhysicalSize<u32>) -> tauri::WindowSizeConstraints {
    let width = tauri::PhysicalUnit::new(size.width).into();
    let height = tauri::PhysicalUnit::new(size.height).into();
    tauri::WindowSizeConstraints {
        min_width: Some(width),
        min_height: Some(height),
        max_width: Some(width),
        max_height: Some(height),
    }
}

/// Chooses the monitor with the mouse pointer, or falls back to the primary one.
fn placement<R: Runtime>(app: &AppHandle<R>) -> Option<Placement> {
    let cursor = app.cursor_position().ok();
    let monitors = app.available_monitors().unwrap_or_default();
    let monitor = cursor
        .and_then(|cursor| {
            monitors
                .iter()
                .find(|monitor| {
                    let (position, size) = (monitor.position(), monitor.size());
                    cursor.x >= position.x as f64
                        && cursor.y >= position.y as f64
                        && cursor.x < (position.x + size.width as i32) as f64
                        && cursor.y < (position.y + size.height as i32) as f64
                })
                .cloned()
        })
        .or_else(|| app.primary_monitor().ok().flatten())
        .or_else(|| monitors.into_iter().next())?;
    let work = crate::window_geometry::monitor_work_area(&monitor)?;
    let config = config();
    let (x, y, width, height) = geometry(
        (
            work.position.x,
            work.position.y,
            work.size.width,
            work.size.height,
        ),
        &config.position,
        &config.size,
    );
    Some(Placement {
        position: PhysicalPosition::new(x, y),
        size: PhysicalSize::new(width, height),
        scale: monitor.scale_factor(),
    })
}

fn create<R: Runtime>(
    app: &AppHandle<R>,
    placement: Option<&Placement>,
) -> tauri::Result<tauri::WebviewWindow<R>> {
    let mut builder =
        WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("index.html?quick=1".into()))
            .title("Ternway quick terminal")
            .decorations(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .resizable(false)
            .visible(false);
    if let Some(placement) = placement.filter(|p| p.scale.is_finite() && p.scale > 0.0) {
        let size = placement.size.to_logical::<f64>(placement.scale);
        builder = builder.inner_size(size.width, size.height);
        // GTK keeps non-resizable windows at their first size. Equal bounds keep
        // the Quick Terminal fixed while allowing a new configured size on reopen.
        #[cfg(target_os = "linux")]
        {
            builder = builder
                .resizable(true)
                .inner_size_constraints(fixed_size(placement.size));
        }
    }
    let window = builder.build()?;
    #[cfg(target_os = "linux")]
    let _ = window.hide_menu();
    let handle = window.clone();
    window.on_window_event(move |event| {
        if let WindowEvent::Focused(false) = event {
            if config().autohide {
                let _ = handle.hide();
            }
        }
    });
    Ok(window)
}

/// Shows the quick terminal (creating it the first time), or hides it if it has focus.
pub fn toggle<R: Runtime>(app: &AppHandle<R>) {
    let existing = app.get_webview_window(LABEL);
    if let Some(window) = existing.as_ref().filter(|window| {
        window.is_visible().unwrap_or(false) && window.is_focused().unwrap_or(false)
    }) {
        let _ = window.hide();
        return;
    }
    let placement = placement(app);
    let window = match existing {
        Some(window) => window,
        None => match create(app, placement.as_ref()) {
            Ok(window) => window,
            Err(error) => {
                eprintln!("Ternway quick terminal unavailable: {error}");
                return;
            }
        },
    };
    if let Some(placement) = placement {
        #[cfg(target_os = "linux")]
        {
            let _ = window.set_resizable(true);
            let _ = window.set_size_constraints(fixed_size(placement.size));
        }
        let _ = window.set_size(placement.size);
        let _ = window.set_position(placement.position);
    }
    let _ = window.show();
    let _ = window.set_focus();
}

#[cfg(test)]
mod tests {
    use super::*;

    const WORK: (i32, i32, u32, u32) = (0, 30, 1920, 1050);

    #[test]
    fn quick_only_launch_applies_resolved_config_in_order() {
        let mut entries = Vec::new();
        for (key, value) in [
            ("quick-terminal-position", "right"),
            ("quick-terminal-size", "50%"),
            ("quick-terminal-autohide", "false"),
            ("quick-terminal-position", "invalid"),
            ("quick-terminal-size", "30%,840px"),
        ] {
            entries.push(crate::config::ConfigEntry {
                file: "fixture".into(),
                line: entries.len() + 1,
                key: key.into(),
                value: value.into(),
            });
        }
        let settings = QuickConfig::from_entries(&entries);
        assert_eq!(settings.position, "right");
        assert_eq!(settings.size, "30%,840px");
        assert!(!settings.autohide);
        assert_eq!(
            geometry(WORK, &settings.position, &settings.size),
            (1344, 135, 576, 840)
        );
    }

    #[test]
    fn top_by_default_forty_percent() {
        assert_eq!(geometry(WORK, "top", ""), (0, 30, 1920, 420));
        assert_eq!(geometry(WORK, "bottom", "50%"), (0, 555, 1920, 525));
    }

    #[test]
    fn sizes_in_percent_and_pixels() {
        assert_eq!(geometry(WORK, "top", "30%,1000px"), (460, 30, 1000, 315));
        assert_eq!(geometry(WORK, "left", "600"), (0, 30, 600, 1050));
        assert_eq!(geometry(WORK, "right", "25%"), (1440, 30, 480, 1050));
        assert_eq!(
            geometry(WORK, "center", "800px,600px"),
            (560, 255, 800, 600)
        );
    }

    #[test]
    fn oversized_and_invalid_values() {
        assert_eq!(geometry(WORK, "top", "5000px"), (0, 30, 1920, 1050));
        assert_eq!(geometry(WORK, "top", "huge"), (0, 30, 1920, 420));
        assert_eq!(geometry(WORK, "top", "NaN%,inf%"), (0, 30, 1920, 420));
        assert_eq!(geometry((0, 0, 1, 1), "top", "1%"), (0, 0, 1, 1));
    }
}
