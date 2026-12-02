//! Apply terminal configuration to the window that requested it.
use serde::Deserialize;
use tauri::{LogicalSize, Theme, WebviewWindow};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WindowSettings {
    title: String,
    fullscreen: Option<bool>,
    decorations: Option<bool>,
    theme: Option<String>,
    width: Option<f64>,
    height: Option<f64>,
}

#[tauri::command(async)]
pub(crate) fn configure_terminal_window(
    window: WebviewWindow,
    settings: WindowSettings,
) -> Result<(), String> {
    if settings.title.len() > 4096 || settings.title.chars().any(char::is_control) {
        return Err("Window title is too long or contains control characters".into());
    }
    let theme = match settings.theme.as_deref() {
        Some("dark") => Some(Theme::Dark),
        Some("light") => Some(Theme::Light),
        Some("system") => desktop_theme(),
        None => return apply_window(window, settings, None, false),
        _ => return Err("Invalid window theme".into()),
    };
    apply_window(window, settings, theme, true)
}

#[cfg(target_os = "linux")]
mod desktop {
    use super::Theme;
    use gtk::gio::{self, Cancellable, DBusCallFlags};
    use gtk::glib::variant::ToVariant;
    use tauri::{AppHandle, Emitter, Manager};

    const SERVICE: &str = "org.freedesktop.portal.Desktop";
    const PATH: &str = "/org/freedesktop/portal/desktop";
    const SETTINGS: &str = "org.freedesktop.portal.Settings";
    const APPEARANCE: &str = "org.freedesktop.appearance";
    const COLOR_SCHEME: &str = "color-scheme";

    pub(super) fn current() -> Option<Theme> {
        let bus = gio::bus_get_sync(gio::BusType::Session, Cancellable::NONE).ok()?;
        let reply = bus
            .call_sync(
                Some(SERVICE),
                PATH,
                SETTINGS,
                "Read",
                Some(&(APPEARANCE, COLOR_SCHEME).to_variant()),
                None,
                DBusCallFlags::NONE,
                350,
                Cancellable::NONE,
            )
            .ok()?;
        let value = reply
            .try_child_value(0)?
            .as_variant()?
            .as_variant()?
            .get::<u32>()?;
        Some(if value == 1 {
            Theme::Dark
        } else {
            Theme::Light
        })
    }

    pub(super) fn watch(app: AppHandle) {
        gtk::glib::MainContext::default().spawn_local(async move {
            let Ok(bus) = gio::bus_get_future(gio::BusType::Session).await else {
                return;
            };
            let events = app.clone();
            bus.signal_subscribe(
                Some(SERVICE),
                Some(SETTINGS),
                Some("SettingChanged"),
                Some(PATH),
                Some(APPEARANCE),
                gio::DBusSignalFlags::NONE,
                move |_, _, _, _, _, parameters| {
                    if parameters
                        .try_child_value(1)
                        .as_ref()
                        .and_then(|key| key.str())
                        == Some(COLOR_SCHEME)
                    {
                        let _ = events.emit("desktop-theme-changed", ());
                    }
                },
            );
            // Signal dispatch requires the bus connection to stay alive for the app's lifetime.
            app.manage(bus);
        });
    }
}

#[cfg(target_os = "linux")]
pub(crate) fn watch_desktop_theme(app: tauri::AppHandle) {
    desktop::watch(app);
}

#[cfg(target_os = "linux")]
fn desktop_theme() -> Option<Theme> {
    // Tao treats an unset GTK theme as light. Seed it from the portal.
    desktop::current()
}

#[cfg(not(target_os = "linux"))]
fn desktop_theme() -> Option<Theme> {
    None
}

#[tauri::command(async)]
pub(crate) fn system_prefers_dark() -> Option<bool> {
    desktop_theme().map(|theme| theme == Theme::Dark)
}

fn apply_window(
    window: WebviewWindow,
    settings: WindowSettings,
    theme: Option<Theme>,
    set_theme: bool,
) -> Result<(), String> {
    for dimension in [settings.width, settings.height].into_iter().flatten() {
        if !dimension.is_finite() || !(100.0..=32000.0).contains(&dimension) {
            return Err("Invalid window size".into());
        }
    }
    window
        .set_title(&settings.title)
        .map_err(|e| e.to_string())?;
    if let Some(decorations) = settings.decorations {
        window
            .set_decorations(decorations)
            .map_err(|e| e.to_string())?;
    }
    if set_theme {
        window.set_theme(theme).map_err(|e| e.to_string())?;
    }
    if settings.width.is_some() || settings.height.is_some() {
        let current = window
            .inner_size()
            .map_err(|e| e.to_string())?
            .to_logical::<f64>(window.scale_factor().map_err(|e| e.to_string())?);
        let available = crate::monitor_for_window(&window).and_then(|monitor| {
            let scale = monitor.scale_factor();
            let area = crate::window_geometry::monitor_work_area(&monitor)?;
            (scale.is_finite() && scale > 0.0).then(|| area.size.to_logical::<f64>(scale))
        });
        let fit = |requested: Option<f64>, current: f64, limit: Option<f64>| {
            requested.map_or(current, |value| {
                limit.map_or(value, |limit| value.min(limit))
            })
        };
        let size = LogicalSize::new(
            fit(
                settings.width,
                current.width,
                available.map(|size| size.width),
            ),
            fit(
                settings.height,
                current.height,
                available.map(|size| size.height),
            ),
        );
        window.set_size(size).map_err(|e| e.to_string())?;
    }
    if let Some(fullscreen) = settings.fullscreen {
        window
            .set_fullscreen(fullscreen)
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}
