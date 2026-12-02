#[tauri::command]
pub(crate) fn list_interface_fonts(window: tauri::WebviewWindow) -> Result<Vec<String>, String> {
    let mut families = visible_families(&window)?;
    families.retain(|name| !name.trim().is_empty() && !name.starts_with('.'));
    families.sort_unstable();
    families.dedup();
    Ok(families)
}

#[cfg(target_os = "linux")]
fn visible_families(window: &tauri::WebviewWindow) -> Result<Vec<String>, String> {
    use gtk::{pango::prelude::FontFamilyExt, prelude::WidgetExt};

    // This synchronous IPC command runs on the GTK event thread.
    let gtk_window = window.gtk_window().map_err(|error| error.to_string())?;
    Ok(gtk_window
        .pango_context()
        .list_families()
        .into_iter()
        .map(|family| family.name().to_string())
        .collect())
}

#[cfg(target_os = "macos")]
fn visible_families(_: &tauri::WebviewWindow) -> Result<Vec<String>, String> {
    use core_foundation::{
        array::{CFArray, CFArrayRef},
        base::TCFType,
        string::CFString,
    };

    #[link(name = "CoreText", kind = "framework")]
    extern "C" {
        fn CTFontManagerCopyAvailableFontFamilyNames() -> CFArrayRef;
    }

    // Core Text returns a retained array of CFStrings, or null on error.
    let families = unsafe { CTFontManagerCopyAvailableFontFamilyNames() };
    if families.is_null() {
        return Err("Core Text could not list installed font families".into());
    }
    let families = unsafe { CFArray::<CFString>::wrap_under_create_rule(families) };
    Ok(families.iter().map(|family| family.to_string()).collect())
}

#[cfg(not(any(target_os = "linux", target_os = "macos")))]
fn visible_families(_: &tauri::WebviewWindow) -> Result<Vec<String>, String> {
    Err("Installed font browsing is unavailable on this platform".into())
}
