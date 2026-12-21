//! Commandes liées aux fenêtres.
//!
//! PiP (Étape 3b) MIS EN QUARANTAINE : les commandes `open_player_window` /
//! `close_player_window` / `mark_player_ready` restent disponibles (la
//! fenêtre "player" pré-créée et le code Rust sont conservés), mais le
//! bouton frontend est masqué — plus rien ne les appelle.
//!
//! Mode flottant (bouton épingle) : bascule la fenêtre PRINCIPALE en
//! "toujours au-dessus" + SANS BORDURE + taille compacte. Le déplacement
//! et le redimensionnement se font côté frontend via
//! `data-tauri-drag-region` et `plugin:window|start_resize_dragging`
//! (permissions `core:window:allow-start-dragging` /
//! `allow-start-resize-dragging`), puisque une fenêtre sans bordure n'a
//! plus ni barre de titre ni poignées natives.
use std::sync::Mutex;
use crate::db::repositories::window_state_repository::{self, WindowStateRecord};
use crate::state::AppState;
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewWindow};

static SAVED_WINDOWED_BOUNDS: Mutex<Option<(i32, i32, u32, u32)>> = Mutex::new(None);

const DEFAULT_WIDTH: f64 = 420.0;
const DEFAULT_HEIGHT: f64 = 280.0;
const MIN_WIDTH: f64 = 280.0;
const MIN_HEIGHT: f64 = 180.0;
const SCREEN_MARGIN: f64 = 24.0;

// ---------------------------------------------------------------------
// PiP — EN QUARANTAINE (bouton frontend masqué, commandes conservées)
// ---------------------------------------------------------------------

#[tauri::command]
pub async fn open_player_window(app: AppHandle) -> Result<(), String> {
    let (x, y, width, height) = resolve_geometry(&app)
        .unwrap_or((100.0, 100.0, DEFAULT_WIDTH, DEFAULT_HEIGHT));
    let window = if let Some(existing) = app.get_webview_window("player") {
        log::info!("[PiP] Réouverture de la fenêtre \"player\" existante.");
        let _ = existing.set_size(tauri::Size::Logical(tauri::LogicalSize { width, height }));
        let _ = existing.set_position(tauri::Position::Logical(tauri::LogicalPosition { x, y }));
        existing.show().map_err(|e| {
            log::error!("[PiP] Échec de l'affichage de la fenêtre \"player\" : {e}");
            e.to_string()
        })?;
        existing
    } else {
        // Création paresseuse à la demande : économise un processus WebView2 permanent
        // au démarrage lorsque le mode PiP détaché n'est pas utilisé.
        log::info!("[PiP] Création à la demande de la fenêtre \"player\".");
        tauri::WebviewWindowBuilder::new(
            &app,
            "player",
            tauri::WebviewUrl::App("index.html".into()),
        )
        .title("AetherVault Media — Lecteur")
        .inner_size(width, height)
        .min_inner_size(MIN_WIDTH, MIN_HEIGHT)
        .position(x, y)
        .decorations(false)
        .always_on_top(true)
        .resizable(true)
        .additional_browser_args("--ignore-gpu-blocklist")
        .build()
        .map_err(|e| {
            log::error!("[PiP] Échec de la création de la fenêtre \"player\" : {e}");
            e.to_string()
        })?
    };
    window.set_focus().map_err(|e| {
        log::error!("[PiP] Échec de la mise au premier plan de la fenêtre \"player\" : {e}");
        e.to_string()
    })?;
    let _ = app.emit_to("player", "pip-activate", ());
    Ok(())
}

#[tauri::command]
pub fn close_player_window(app: AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window("player") {
        log::info!("[PiP] Fermeture de la fenêtre \"player\" (libération RAM WebView2).");
        let _ = app.emit_to("player", "pip-deactivate", ());
        persist_geometry(&app, &window);
        window.close().map_err(|e| {
            log::error!("[PiP] Échec de la fermeture de la fenêtre \"player\" : {e}");
            e.to_string()
        })?;
        let _ = app.emit_to("main", "player-window-closed", ());
    } else {
        log::info!("[PiP] close_player_window appelée mais aucune fenêtre \"player\" n'existe.");
    }
    Ok(())
}

#[tauri::command]
pub fn mark_player_ready(_app: AppHandle) -> Result<(), String> {
    Ok(())
}

// ---------------------------------------------------------------------
// Mode flottant (fenêtre principale toujours au-dessus, sans bordure)
// ---------------------------------------------------------------------

/// Bascule la fenêtre principale en mode flottant : toujours au-dessus,
/// sans bordure, taille compacte en bas à droite. Un second clic rend la
/// bordure, la taille et la position normales. Le frontend (événement
/// `floating-changed`) affiche alors les poignées de redimensionnement
/// et la zone de déplacement.
#[tauri::command]
pub fn toggle_floating_player(app: AppHandle) -> Result<(), String> {
    let window = app.get_webview_window("main")
        .ok_or_else(|| "Fenêtre principale introuvable.".to_string())?;

    let currently_on_top = window.is_always_on_top().unwrap_or(false);
    let should_enable = !currently_on_top;

    window.set_always_on_top(should_enable).map_err(|e| e.to_string())?;
    // Mode flottant = sans bordure ; mode normal = avec bordure.
    let _ = window.set_decorations(!should_enable);

        if should_enable {
        // ⚠️ Correctif redimensionnement libre : tauri.conf.json impose un
        // minimum de 900×600 à la fenêtre principale — le redimensionnement
        // à la souris le respecte strictement (contrairement à set_size),
        // ce qui bloquait toute réduction et provoquait des « sauts ».
        // En mode flottant, on abaisse ce minimum.
        let _ = window.set_min_size(Some(tauri::Size::Logical(tauri::LogicalSize {
            width: 280.0,
            height: 180.0,
        })));
        window.set_size(tauri::Size::Logical(tauri::LogicalSize {
            width: 560.0,
            height: 360.0,
        })).map_err(|e| e.to_string())?;
        let target_monitor = window
            .current_monitor()
            .ok()
            .flatten()
            .or_else(|| app.primary_monitor().ok().flatten());
        if let Some(monitor) = target_monitor {
            let wa = monitor.work_area();
            let scale = monitor.scale_factor();
            let win_w = (560.0 * scale).round() as i32;
            let win_h = (360.0 * scale).round() as i32;
            let margin = (16.0 * scale).round() as i32;
            let x = wa.position.x + (wa.size.width as i32 - win_w - margin).max(0);
            let y = wa.position.y + (wa.size.height as i32 - win_h - margin).max(0);
            window
                .set_position(tauri::Position::Physical(PhysicalPosition { x, y }))
                .map_err(|e| e.to_string())?;
        }
        } else {
        // Restaure le minimum du mode normal (valeur de tauri.conf.json).
        let _ = window.set_min_size(Some(tauri::Size::Logical(tauri::LogicalSize {
            width: 900.0,
            height: 600.0,
        })));
        window.set_size(tauri::Size::Logical(tauri::LogicalSize {
            width: 1100.0,
            height: 720.0,
        })).map_err(|e| e.to_string())?;
        center_within_work_area(&window);
    }

    // Préviens le frontend pour qu'il affiche/masque les poignées de
    // redimensionnement et la zone de déplacement.
    let _ = app.emit_to("main", "floating-changed", should_enable);
    log::info!("[Floating] Mode toujours au-dessus : {}", should_enable);
    Ok(())
}

// ---------------------------------------------------------------------
// Ajustement strict à la zone de travail (bords de l'écran + barre des tâches)
// ---------------------------------------------------------------------

#[cfg(target_os = "windows")]
mod win32_frame {
    use std::ffi::c_void;
    use tauri::WebviewWindow;

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    pub struct Rect {
        pub left: i32,
        pub top: i32,
        pub right: i32,
        pub bottom: i32,
    }

    #[link(name = "user32")]
    extern "system" {
        fn GetWindowRect(hwnd: *mut c_void, rect: *mut Rect) -> i32;
        fn SetWindowPos(
            hwnd: *mut c_void,
            insert_after: *mut c_void,
            x: i32,
            y: i32,
            cx: i32,
            cy: i32,
            flags: u32,
        ) -> i32;
    }

    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmGetWindowAttribute(
            hwnd: *mut c_void,
            attribute: u32,
            pv_attribute: *mut Rect,
            cb_attribute: u32,
        ) -> i32;
    }

    const DWMWA_EXTENDED_FRAME_BOUNDS: u32 = 9;
    const SWP_NOZORDER: u32 = 0x0004;
    const SWP_NOACTIVATE: u32 = 0x0010;

    fn frame_rects(window: &WebviewWindow) -> Option<(*mut c_void, Rect, Rect)> {
        let hwnd = window.hwnd().ok()?.0 as *mut c_void;
        let mut win = Rect::default();
        let mut ext = Rect::default();
        unsafe {
            if GetWindowRect(hwnd, &mut win) == 0 {
                return None;
            }
            let hr = DwmGetWindowAttribute(
                hwnd,
                DWMWA_EXTENDED_FRAME_BOUNDS,
                &mut ext,
                std::mem::size_of::<Rect>() as u32,
            );
            if hr != 0 {
                ext = win;
            }
        }
        Some((hwnd, win, ext))
    }

    /// Retourne les bornes VISIBLES réelles (x, y, largeur, hauteur) en pixels
    /// physiques (sans les bordures invisibles de redimensionnement Windows).
    pub fn visible_bounds(window: &WebviewWindow) -> Option<(i32, i32, i32, i32)> {
        let (_, _, ext) = frame_rects(window)?;
        Some((ext.left, ext.top, ext.right - ext.left, ext.bottom - ext.top))
    }

    /// Compense exactement les marges invisibles DWM (`WS_THICKFRAME`, souvent
    /// ~7-8 px à gauche/droite/bas sous Windows 10/11) afin que le cadre VISIBLE
    /// épouse `(target_x, target_y, target_w, target_h)` au pixel près.
    pub fn snap_visible_to(
        window: &WebviewWindow,
        target_x: i32,
        target_y: i32,
        target_w: i32,
        target_h: i32,
    ) -> bool {
        let Some((hwnd, win, ext)) = frame_rects(window) else {
            return false;
        };
        let pad_l = (ext.left - win.left).clamp(0, 32);
        let pad_t = (ext.top - win.top).clamp(0, 32);
        let pad_r = (win.right - ext.right).clamp(0, 32);
        let pad_b = (win.bottom - ext.bottom).clamp(0, 32);

        let cur_w = ext.right - ext.left;
        let cur_h = ext.bottom - ext.top;
        if (ext.left - target_x).abs() <= 1
            && (ext.top - target_y).abs() <= 1
            && (cur_w - target_w).abs() <= 1
            && (cur_h - target_h).abs() <= 1
        {
            return true;
        }

        unsafe {
            SetWindowPos(
                hwnd,
                std::ptr::null_mut(),
                target_x - pad_l,
                target_y - pad_t,
                target_w + pad_l + pad_r,
                target_h + pad_t + pad_b,
                SWP_NOZORDER | SWP_NOACTIVATE,
            ) != 0
        }
    }
}

fn resolve_monitor(window: &WebviewWindow) -> Option<tauri::Monitor> {
    window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| window.primary_monitor().ok().flatten())
}

fn center_within_work_area(window: &WebviewWindow) {
    let Some(monitor) = resolve_monitor(window) else {
        let _ = window.center();
        return;
    };
    let wa = monitor.work_area();
    let Ok(size) = window.outer_size() else {
        let _ = window.center();
        return;
    };
    let x = wa.position.x + ((wa.size.width as i32 - size.width as i32).max(0) / 2);
    let y = wa.position.y + ((wa.size.height as i32 - size.height as i32).max(0) / 2);
    let _ = window.set_position(tauri::Position::Physical(PhysicalPosition { x, y }));
}

/// Colle la fenêtre bord-à-bord à la zone de travail utile du moniteur actif
/// (respecte strictement les 4 bords et la barre des tâches, sans état `maximized`
/// afin d'éviter les artefacts DWM sur fenêtre frameless sous Windows).
pub(crate) fn snap_window_to_work_area(window: &WebviewWindow) -> Result<(), String> {
    if window.is_maximized().unwrap_or(false) {
        let _ = window.unmaximize();
    }
    let monitor = resolve_monitor(window).ok_or_else(|| "Aucun écran détecté.".to_string())?;
    let wa = monitor.work_area();
    let target_w = wa.size.width.max(900);
    let target_h = wa.size.height.max(600);

    #[cfg(target_os = "windows")]
    {
        if win32_frame::snap_visible_to(
            window,
            wa.position.x,
            wa.position.y,
            target_w as i32,
            target_h as i32,
        ) {
            // Re-vérifie si le moniteur ou les marges DWM ont changé après déplacement.
            let monitor2 = resolve_monitor(window).unwrap_or(monitor);
            let wa2 = monitor2.work_area();
            let _ = win32_frame::snap_visible_to(
                window,
                wa2.position.x,
                wa2.position.y,
                wa2.size.width.max(900) as i32,
                wa2.size.height.max(600) as i32,
            );
            return Ok(());
        }
    }

    window
        .set_position(tauri::Position::Physical(PhysicalPosition {
            x: wa.position.x,
            y: wa.position.y,
        }))
        .map_err(|e| e.to_string())?;

    // Re-lit la zone de travail après déplacement (utile si un changement d'écran modifie le DPI).
    let monitor = resolve_monitor(window).unwrap_or(monitor);
    let wa = monitor.work_area();
    window
        .set_size(tauri::Size::Physical(PhysicalSize {
            width: wa.size.width.max(900),
            height: wa.size.height.max(600),
        }))
        .map_err(|e| e.to_string())?;
    let _ = window.set_position(tauri::Position::Physical(PhysicalPosition {
        x: wa.position.x,
        y: wa.position.y,
    }));
    Ok(())
}

pub(crate) fn is_window_fitted_to_work_area(window: &WebviewWindow) -> bool {
    if window.is_maximized().unwrap_or(false) {
        return true;
    }
    let Some(monitor) = resolve_monitor(window) else {
        return false;
    };
    let wa = monitor.work_area();

    #[cfg(target_os = "windows")]
    if let Some((vx, vy, vw, vh)) = win32_frame::visible_bounds(window) {
        return (vx - wa.position.x).abs() <= 4
            && (vy - wa.position.y).abs() <= 4
            && (vw - wa.size.width as i32).abs() <= 4
            && (vh - wa.size.height as i32).abs() <= 4;
    }

    let (Ok(pos), Ok(size)) = (window.outer_position(), window.outer_size()) else {
        return false;
    };
    (pos.x - wa.position.x).abs() <= 4
        && (pos.y - wa.position.y).abs() <= 4
        && (size.width as i32 - wa.size.width as i32).abs() <= 4
        && (size.height as i32 - wa.size.height as i32).abs() <= 4
}

#[tauri::command]
pub fn fit_window_to_work_area(app: AppHandle) -> Result<(), String> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "Fenêtre principale introuvable.".to_string())?;
    snap_window_to_work_area(&window)
}

#[tauri::command]
pub fn is_window_work_area_fitted(app: AppHandle) -> bool {
    app.get_webview_window("main")
        .map(|w| is_window_fitted_to_work_area(&w))
        .unwrap_or(false)
}

#[tauri::command]
pub fn toggle_window_work_area(app: AppHandle) -> Result<bool, String> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "Fenêtre principale introuvable.".to_string())?;

    if is_window_fitted_to_work_area(&window) {
        if window.is_maximized().unwrap_or(false) {
            let _ = window.unmaximize();
        }
        let monitor = resolve_monitor(&window).ok_or_else(|| "Aucun écran détecté.".to_string())?;
        let wa = monitor.work_area();
        let saved = SAVED_WINDOWED_BOUNDS
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .take();

        let (x, y, w, h) = match saved {
            Some((sx, sy, sw, sh))
                if sw >= 900
                    && sh >= 600
                    && sw < wa.size.width.saturating_sub(8)
                    && sh < wa.size.height.saturating_sub(8) =>
            {
                let max_x = wa.position.x + (wa.size.width as i32 - sw as i32).max(0);
                let max_y = wa.position.y + (wa.size.height as i32 - sh as i32).max(0);
                (
                    sx.clamp(wa.position.x, max_x),
                    sy.clamp(wa.position.y, max_y),
                    sw,
                    sh,
                )
            }
            _ => {
                let rw = ((wa.size.width as f64) * 0.82).round() as u32;
                let rh = ((wa.size.height as f64) * 0.82).round() as u32;
                let w = rw.clamp(900.min(wa.size.width), wa.size.width.saturating_sub(24).max(900));
                let h = rh.clamp(600.min(wa.size.height), wa.size.height.saturating_sub(24).max(600));
                let x = wa.position.x + ((wa.size.width as i32 - w as i32).max(0) / 2);
                let y = wa.position.y + ((wa.size.height as i32 - h as i32).max(0) / 2);
                (x, y, w, h)
            }
        };

        window
            .set_size(tauri::Size::Physical(PhysicalSize { width: w, height: h }))
            .map_err(|e| e.to_string())?;
        window
            .set_position(tauri::Position::Physical(PhysicalPosition { x, y }))
            .map_err(|e| e.to_string())?;
        return Ok(false);
    }

    if let (Ok(pos), Ok(size)) = (window.outer_position(), window.outer_size()) {
        *SAVED_WINDOWED_BOUNDS
            .lock()
            .unwrap_or_else(|p| p.into_inner()) = Some((pos.x, pos.y, size.width, size.height));
    }
    snap_window_to_work_area(&window)?;
    Ok(true)
}

// ---------------------------------------------------------------------
// Aides (géométrie PiP — quarantaine)
// ---------------------------------------------------------------------

fn resolve_geometry(app: &AppHandle) -> Result<(f64, f64, f64, f64), String> {
    let (screen_width, screen_height) = primary_monitor_logical_size(app)?;
    let saved = {
        let state = app.state::<AppState>();
        let conn = state.get_conn()?;
        window_state_repository::get(&conn).map_err(|e| e.to_string())?
    };
    if let Some(saved) = saved {
        let fits = saved.x >= 0.0
            && saved.y >= 0.0
            && saved.width >= MIN_WIDTH
            && saved.height >= MIN_HEIGHT
            && saved.x + saved.width <= screen_width
            && saved.y + saved.height <= screen_height;
        if fits {
            return Ok((saved.x, saved.y, saved.width, saved.height));
        }
    }
    let x = (screen_width - DEFAULT_WIDTH - SCREEN_MARGIN).max(0.0);
    let y = (screen_height - DEFAULT_HEIGHT - SCREEN_MARGIN).max(0.0);
    Ok((x, y, DEFAULT_WIDTH, DEFAULT_HEIGHT))
}

fn primary_monitor_logical_size(app: &AppHandle) -> Result<(f64, f64), String> {
    let monitor = app
        .primary_monitor()
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Aucun écran détecté.".to_string())?;
    let scale_factor = monitor.scale_factor();
    let size = monitor.size();
    Ok((size.width as f64 / scale_factor, size.height as f64 / scale_factor))
}

fn persist_geometry(app: &AppHandle, window: &WebviewWindow) {
    let (Ok(position), Ok(size)) = (window.outer_position(), window.inner_size()) else {
        return;
    };
    let scale_factor = window.scale_factor().unwrap_or(1.0);
    let record = WindowStateRecord {
        x: position.x as f64 / scale_factor,
        y: position.y as f64 / scale_factor,
        width: size.width as f64 / scale_factor,
        height: size.height as f64 / scale_factor,
    };
    let state = app.state::<AppState>();
    if let Ok(conn) = state.db_pool.get() {
        let _ = window_state_repository::save(&conn, &record);
    }
}