pub mod backup;
pub mod cloud;
mod commands;
mod credentials;
pub mod db;
mod desktop;
pub mod drafts;
pub mod exchange;
pub mod intake;
pub mod library;
pub mod model;
pub mod ocr;
pub mod promotion;
pub mod review;
mod tray_style;
pub mod updater;
use db::{Query, Results, Store};
use model::*;
use std::{
    path::PathBuf,
    sync::{Arc, Mutex},
};
use tauri::{Manager, PhysicalSize, State};

const MAIN_WINDOW_ASPECT_RATIO: f64 = 4.0 / 3.0;

struct AppState {
    store: Store,
    writes: Arc<Mutex<()>>,
}
async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(err)?
}

pub fn run() {
    let resize_tracker = Arc::new(Mutex::new(None::<PhysicalSize<u32>>));
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            desktop::focus(app)
        }))
        .on_window_event({
            let resize_tracker = Arc::clone(&resize_tracker);
            move |w, event| {
                if w.label() == "main" {
                    if let tauri::WindowEvent::Resized(size) = event {
                        let size = *size;
                        if let Ok(mut previous_size) = resize_tracker.lock() {
                            let previous = previous_size.replace(size);
                            if size.width > 0
                                && size.height > 0
                                && !w.is_maximized().unwrap_or(false)
                                && !w.is_fullscreen().unwrap_or(false)
                            {
                                if let Some(previous) = previous {
                                    let width_change = size.width.abs_diff(previous.width);
                                    let height_change = size.height.abs_diff(previous.height);
                                    let constrained = if width_change >= height_change {
                                        PhysicalSize::new(
                                            size.width,
                                            (size.width as f64 / MAIN_WINDOW_ASPECT_RATIO).round() as u32,
                                        )
                                    } else {
                                        PhysicalSize::new(
                                            (size.height as f64 * MAIN_WINDOW_ASPECT_RATIO).round() as u32,
                                            size.height,
                                        )
                                    };
                                    if constrained != size {
                                        *previous_size = Some(constrained);
                                        if let Err(error) = w.set_size(constrained) {
                                            eprintln!("Could not preserve main window aspect ratio: {error}");
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    if w.label() == "main" && w.app_handle()
                        .try_state::<desktop::Features>()
                        .is_some_and(|f| f.tray)
                    {
                        api.prevent_close();
                        if updater::background_update_active() {
                            updater::show_update_blocked(w.app_handle());
                        } else if let Err(error) = desktop::hide_after_close(w.app_handle(), w) {
                            eprintln!("Could not hide main window: {error}");
                        } else {
                            updater::start_background_update(w.app_handle().clone());
                        }
                    }
                }
                if let tauri::WindowEvent::ThemeChanged(_) = event {
                    tray_style::refresh_system_style(w.app_handle());
                }
            }
        })
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let dir = std::env::var_os("QBANK_DATA_DIR")
                .map(PathBuf::from)
                .unwrap_or(app.path().app_data_dir()?);
            let store =
                Store::open(dir.join("question-bank.sqlite")).map_err(std::io::Error::other)?;
            store.seed().map_err(std::io::Error::other)?;
            let restart_hidden = std::fs::remove_file(dir.join(updater::BACKGROUND_RESTART_FLAG)).is_ok();
            tray_style::init(app.handle(), &dir);
            let features = desktop::install(app);
            if features.tray {
                tray_style::watch_system_style(app.handle());
            }
            app.manage(features);
            app.manage(AppState {
                store,
                writes: Arc::new(Mutex::new(())),
            });
            if restart_hidden {
                if let Err(error) = desktop::hide(app.handle()) {
                    eprintln!("Could not hide background-restarted window: {error}");
                }
            } else if let Some(window) = app.get_webview_window("main") {
                if let Err(error) = window.show() {
                    eprintln!("Could not show main window: {error}");
                }
                let _ = window.set_focus();
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            tray_style::get_tray_style,
            tray_style::set_tray_style,
            updater::software_update_check,
            updater::software_update_install,
            commands::exchange::backup_database,
            commands::cloud::cloud_request,
            commands::cloud::credential_save,
            commands::cloud::credential_login,
            commands::cloud::credential_refresh_save,
            commands::cloud::credential_resume,
            commands::cloud::credential_logout,
            commands::cloud::client_state,
            commands::intake::draft_records,
            commands::cloud::promotion_tasks,
            commands::cloud::promotion_prepare,
            commands::intake::draft_export,
            commands::intake::draft_save,
            commands::intake::draft_submit,
            commands::intake::draft_commit_local,
            commands::cloud::cloud_transfer,
            commands::cloud::cloud_receipt,
            commands::cloud::cloud_versions,
            commands::cloud::cloud_clear_cached_snapshot,
            commands::cloud::cloud_apply,
            commands::library::bank_questions,
            commands::library::banks,
            commands::library::search,
            commands::ocr::ocr_image_file,
            commands::ocr::ocr_recognize,
            commands::ocr::ocr_clipboard,
            commands::ocr::clipboard_write_text,
            commands::intake::intake_preview,
            commands::intake::intake_save,
            commands::intake::intake_edit,
            commands::intake::intake_batches,
            commands::intake::intake_entries,
            commands::intake::intake_mark_upload,
            commands::intake::intake_export,
            commands::intake::import_delta,
            commands::ocr::ocr_capture,
            commands::ocr::ocr_cancel_capture,
            commands::ocr::ocr_match,
            commands::library::create_bank,
            commands::library::save_question,
            commands::library::delete_question,
            commands::library::fork_bank,
            commands::library::delete_bank,
            commands::exchange::export_name,
            commands::exchange::export_bank,
            commands::review::stage_review,
            commands::review::pending_reviews,
            commands::review::pending_review_count,
            commands::review::clear_pending_reviews,
            commands::review::discard_pending_reviews,
            commands::review::stage_review_delete,
            commands::review::cancel_pending_delete,
            commands::exchange::export_review_questions,
            commands::exchange::count_recorded_questions,
            commands::exchange::export_recorded_questions,
            commands::exchange::export_remote_questions,
            commands::library::history,
            commands::library::rebuild_index,
            commands::system::open_external,
            commands::library::app_info,
            commands::exchange::read_text_file,
            commands::library::save_benchmark
        ])
        .build(tauri::generate_context!())
        .expect("题库启动失败")
        .run(|app, event| {
            if let tauri::RunEvent::ExitRequested { code, api, .. } = &event {
                if *code != Some(tauri::RESTART_EXIT_CODE) && updater::background_update_active() {
                    api.prevent_exit();
                    updater::show_update_blocked(app);
                }
            }
            // Finder and Dock reuse the running process on macOS, so they do
            // not trigger the single-instance plugin's new-process callback.
            #[cfg(target_os = "macos")]
            if matches!(event, tauri::RunEvent::Reopen { .. }) {
                desktop::focus(app);
            }
            #[cfg(not(target_os = "macos"))]
            let _ = (app, event);
        });
}
