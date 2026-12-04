use tauri::{
    menu::{
        Menu, MenuEvent, MenuItem, PredefinedMenuItem as Native, Submenu, HELP_SUBMENU_ID,
        WINDOW_SUBMENU_ID,
    },
    AppHandle, Emitter, Manager, Wry,
};

pub(crate) fn build(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let item = |id, title| MenuItem::with_id(app, id, title, true, None::<&str>);
    let separator = || Native::separator(app);
    let title = |label, mnemonic| {
        if cfg!(target_os = "macos") {
            label
        } else {
            mnemonic
        }
    };
    let menu = Menu::new(app)?;
    let about = item("menu-about", title("About Ternway", "&About Ternway"))?;
    let updates = item(
        "menu-updates",
        title("Check for Updates…", "Check for &Updates…"),
    )?;
    let preferences = MenuItem::with_id(
        app,
        "menu-settings",
        if cfg!(target_os = "macos") {
            "Settings…"
        } else {
            "Pre&ferences…"
        },
        true,
        Some("CmdOrCtrl+,"),
    )?;
    let quit = MenuItem::with_id(
        app,
        "menu-quit",
        "Quit Ternway",
        true,
        if cfg!(target_os = "macos") {
            Some("CmdOrCtrl+Q")
        } else {
            None
        },
    )?;

    #[cfg(target_os = "macos")]
    menu.append(&Submenu::with_items(
        app,
        "Ternway",
        true,
        &[
            &about,
            &updates,
            &separator()?,
            &preferences,
            &separator()?,
            &Native::services(app, None)?,
            &separator()?,
            &Native::hide(app, None)?,
            &Native::hide_others(app, None)?,
            &Native::show_all(app, None)?,
            &separator()?,
            &quit,
        ],
    )?)?;

    menu.append(&Submenu::with_items(
        app,
        title("File", "&File"),
        true,
        &[
            &item("menu-new-window", title("New Window", "&New Window"))?,
            &item("menu-new-terminal", "New Terminal Tab")?,
            &item("menu-add-host", title("New Host…", "New &Host…"))?,
            &item("menu-import-ssh", "Import SSH Config…")?,
            &separator()?,
            &item("menu-open-workspace", "Open Saved Workspace…")?,
            &item("menu-save-workspace", "Save Current Layout…")?,
            &separator()?,
            &item("menu-close-window", title("Close Window", "&Close Window"))?,
            #[cfg(not(target_os = "macos"))]
            &quit,
        ],
    )?)?;
    // GTK's predefined clipboard items simulate X11 keys, which do not work
    // on Wayland. The webview also needs to distinguish terminal and form focus.
    menu.append(&Submenu::with_items(
        app,
        title("Edit", "&Edit"),
        true,
        &[
            &item("menu-undo", "Undo")?,
            &item("menu-redo", "Redo")?,
            &separator()?,
            &item("menu-cut", title("Cut", "Cu&t"))?,
            &item("menu-copy", title("Copy", "&Copy"))?,
            &item("menu-paste", title("Paste", "&Paste"))?,
            &item("menu-select-all", title("Select All", "Select &All"))?,
            #[cfg(not(target_os = "macos"))]
            &separator()?,
            #[cfg(not(target_os = "macos"))]
            &preferences,
        ],
    )?)?;
    menu.append(&Submenu::with_items(
        app,
        title("View", "&View"),
        true,
        &[
            &item("menu-hosts", "Hosts")?,
            &item("menu-search", "Search Commands…")?,
            &separator()?,
            #[cfg(target_os = "macos")]
            &Native::fullscreen(app, None)?,
            #[cfg(not(target_os = "macos"))]
            &item("menu-fullscreen", "Toggle Full Screen")?,
        ],
    )?)?;
    menu.append(&Submenu::with_id_and_items(
        app,
        WINDOW_SUBMENU_ID,
        title("Window", "&Window"),
        true,
        &[
            #[cfg(target_os = "macos")]
            &Native::minimize(app, None)?,
            #[cfg(target_os = "macos")]
            &Native::maximize(app, Some("Zoom"))?,
            #[cfg(not(target_os = "macos"))]
            &item("menu-minimize", "Minimize")?,
            #[cfg(not(target_os = "macos"))]
            &item("menu-maximize", "Toggle Maximize")?,
        ],
    )?)?;
    menu.append(&Submenu::with_id_and_items(
        app,
        HELP_SUBMENU_ID,
        title("Help", "&Help"),
        true,
        &[
            &item("menu-help", "Ternway Help")?,
            &item("menu-report", "Report an Issue…")?,
            #[cfg(not(target_os = "macos"))]
            &separator()?,
            #[cfg(not(target_os = "macos"))]
            &updates,
            #[cfg(not(target_os = "macos"))]
            &about,
        ],
    )?)?;
    Ok(menu)
}

pub(crate) fn handle(app: &AppHandle, event: MenuEvent) {
    let id = event.id().as_ref();
    if id == "menu-quit" {
        let _ = crate::desktop_windows::request_quit(app);
        return;
    }

    let focused = app
        .webview_windows()
        .into_values()
        .find(|window| window.is_focused().unwrap_or(false));
    let window = || {
        focused
            .clone()
            .or_else(|| crate::desktop_windows::focused(app))
    };
    match id {
        "menu-minimize" | "menu-maximize" | "menu-fullscreen" | "menu-close-window" => {
            if let Some(window) = window() {
                let result = match id {
                    "menu-minimize" => window.minimize(),
                    "menu-maximize" => window.is_maximized().and_then(|current| {
                        if current {
                            window.unmaximize()
                        } else {
                            window.maximize()
                        }
                    }),
                    "menu-fullscreen" => window
                        .is_fullscreen()
                        .and_then(|current| window.set_fullscreen(!current)),
                    _ => window.close(),
                };
                let _ = result;
            }
        }
        "menu-undo" | "menu-redo" | "menu-cut" | "menu-copy" | "menu-paste" | "menu-select-all" => {
            if let Some(window) = window() {
                let _ = window.emit_to(window.label(), "native-menu-action", id);
            }
        }
        "menu-settings"
        | "menu-about"
        | "menu-updates"
        | "menu-new-window"
        | "menu-new-terminal"
        | "menu-add-host"
        | "menu-import-ssh"
        | "menu-open-workspace"
        | "menu-save-workspace"
        | "menu-hosts"
        | "menu-search"
        | "menu-help"
        | "menu-report" => {
            if let Some(window) = crate::desktop_windows::focused(app) {
                let _ = window.show();
                let _ = window.unminimize();
                let _ = window.set_focus();
                let _ = window.emit_to(window.label(), "native-menu-action", id);
            }
        }
        _ => {}
    }
}
