//! Software updates have a separate, build-time trust root from question banks.
use crate::model::{err, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::{
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_updater::UpdaterExt;

static INSTALLING: AtomicBool = AtomicBool::new(false);
pub const BACKGROUND_RESTART_FLAG: &str = "background-update-restart.flag";

struct UpdateGuard {
    app: AppHandle,
}
impl Drop for UpdateGuard {
    fn drop(&mut self) {
        INSTALLING.store(false, Ordering::SeqCst);
        let _ = self.app.emit("software-update-unblocked", ());
    }
}
pub fn settings(endpoint: &str, key: &str) -> Result<Option<(reqwest::Url, String)>> {
    if endpoint.is_empty() && key.is_empty() {
        return Ok(None);
    }
    let url = reqwest::Url::parse(endpoint).map_err(|_| "软件更新源配置无效")?;
    if url.scheme() != "https"
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
    {
        return Err("软件更新源必须使用 HTTPS 且不能包含账户信息".into());
    }
    let decoded = STANDARD
        .decode(key.trim())
        .map_err(|_| "更新签名公钥无效")?;
    let text = String::from_utf8(decoded).map_err(|_| "更新签名公钥无效")?;
    let raw = STANDARD
        .decode(text.lines().nth(1).unwrap_or(""))
        .map_err(|_| "更新签名公钥无效")?;
    if !text.starts_with("untrusted comment:")
        || raw.len() != 42
        || (raw[..2] != *b"Ed" && raw[..2] != *b"ED")
    {
        return Err("更新签名公钥无效".into());
    }
    Ok(Some((url, key.trim().into())))
}
fn configured() -> Result<Option<(reqwest::Url, String)>> {
    settings(
        option_env!("QBANK_UPDATER_ENDPOINT").unwrap_or(""),
        option_env!("QBANK_UPDATER_PUBLIC_KEY").unwrap_or(""),
    )
}
async fn latest(app: &AppHandle, download: bool) -> Result<Option<tauri_plugin_updater::Update>> {
    let (url, key) = configured()?.ok_or("此构建尚未配置软件更新源")?;
    app.updater_builder()
        .endpoints(vec![url])
        .map_err(err)?
        .pubkey(key)
        .timeout(Duration::from_secs(if download { 300 } else { 15 }))
        .build()
        .map_err(err)?
        .check()
        .await
        .map_err(err)
}

pub fn background_update_active() -> bool {
    INSTALLING.load(Ordering::SeqCst)
}

pub fn show_update_blocked(app: &AppHandle) {
    crate::desktop::focus(app);
    let _ = app.emit("software-update-blocked", ());
}

/// Called when the main window is closed into the macOS background / Windows
/// tray. The update is checked, downloaded and installed without asking the
/// user. A marker file makes the relaunched app start hidden again.
pub fn start_background_update(app: AppHandle) {
    match configured() {
        Ok(Some(_)) => {}
        Ok(None) => return,
        Err(error) => {
            eprintln!("Could not configure background update: {error}");
            return;
        }
    }
    if INSTALLING.swap(true, Ordering::SeqCst) {
        return;
    }
    let guard_app = app.clone();
    let marker = app
        .path()
        .app_data_dir()
        .map(|dir| dir.join(BACKGROUND_RESTART_FLAG))
        .ok();
    tauri::async_runtime::spawn(async move {
        let _reset = UpdateGuard { app: guard_app };
        let result: Result<bool> = async {
            let Some(update) = latest(&app, true).await.map_err(err)? else {
                return Ok(false);
            };
            eprintln!(
                "Background update {} found; downloading",
                update.version
            );
            let marker = marker
                .as_ref()
                .ok_or_else(|| "无法保存后台升级重启状态".to_string())?;
            std::fs::write(marker, update.version.as_bytes()).map_err(err)?;
            // The updater verifies the artifact signature before installing.
            // On Windows this exits after launching the silent installer; the
            // installer starts the updated app, which reads the marker below.
            update
                .download_and_install(|_, _| {}, || {})
                .await
                .map_err(err)?;
            Ok(true)
        }
        .await;
        match result {
            Ok(true) => {
                eprintln!("Background update ready; restarting");
                app.restart();
            }
            Ok(false) => {
                eprintln!("No background update available");
            }
            Err(error) => {
                eprintln!("Background update failed: {error}");
                if let Some(marker) = marker.as_ref() {
                    let _ = std::fs::remove_file(marker);
                }
            }
        }
    });
}
#[tauri::command]
pub async fn software_update_check(app: AppHandle) -> Result<Value> {
    if configured()?.is_none() {
        return Ok(json!({"configured":false}));
    }
    Ok(match latest(&app, false).await? {
        Some(u) => json!({"configured":true,"version":u.version,"notes":u.body}),
        None => json!({"configured":true,"version":null}),
    })
}
#[tauri::command]
pub async fn software_update_install(app: AppHandle, version: String) -> Result<()> {
    if INSTALLING.swap(true, Ordering::SeqCst) {
        return Err("更新正在进行".into());
    }
    let _reset = UpdateGuard { app: app.clone() };
    let update = latest(&app, true)
        .await?
        .ok_or("已没有可安装的更新，请重新检查")?;
    if update.version != version {
        return Err("更新版本已变化，请重新检查并确认".into());
    }
    let mut downloaded = 0_u64;
    // The upstream installer verifies the artifact signature before replacing the app.
    update
        .download_and_install(
            |chunk, total| {
                downloaded += chunk as u64;
                let _ = app.emit(
                    "software-update-progress",
                    json!({"downloaded":downloaded,"total":total}),
                );
            },
            || {},
        )
        .await
        .map_err(err)?;
    app.restart();
}
