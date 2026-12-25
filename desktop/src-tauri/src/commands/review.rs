use super::*;

#[tauri::command]
pub(crate) async fn stage_review(
    s: State<'_, AppState>,
    bank_id: String,
    question_id: String,
    status: String,
    reference_url: Option<String>,
    reference_title: Option<String>,
    note: Option<String>,
) -> Result<usize> {
    let d = s.store.clone();
    let lock = s.writes.clone();
    blocking(move || {
        let _g = lock.lock().map_err(err)?;
        crate::review::stage_review(
            &d,
            &bank_id,
            &question_id,
            &status,
            reference_url.as_deref(),
            reference_title.as_deref(),
            note.as_deref(),
        )
    })
    .await
}

#[tauri::command]
pub(crate) async fn pending_reviews(s: State<'_, AppState>, bank_id: String) -> Result<Vec<crate::review::PendingReview>> {
    let d = s.store.clone();
    blocking(move || crate::review::pending_reviews(&d, &bank_id)).await
}

#[tauri::command]
pub(crate) async fn pending_review_count(s: State<'_, AppState>, bank_id: String) -> Result<usize> {
    let d = s.store.clone();
    blocking(move || crate::review::pending_count(&d, &bank_id)).await
}

#[tauri::command]
pub(crate) async fn clear_pending_reviews(s: State<'_, AppState>, bank_id: String) -> Result<usize> {
    let d = s.store.clone();
    let lock = s.writes.clone();
    blocking(move || {
        let _g = lock.lock().map_err(err)?;
        crate::review::clear_pending(&d, &bank_id)
    })
    .await
}

#[tauri::command]
pub(crate) async fn discard_pending_reviews(s: State<'_, AppState>, bank_id: String) -> Result<usize> {
    let d = s.store.clone();
    let lock = s.writes.clone();
    blocking(move || {
        let _g = lock.lock().map_err(err)?;
        crate::review::discard_pending(&d, &bank_id)
    })
    .await
}

#[tauri::command]
pub(crate) async fn stage_review_delete(
    s: State<'_, AppState>,
    bank_id: String,
    question_id: String,
    note: Option<String>,
) -> Result<usize> {
    let d = s.store.clone();
    let lock = s.writes.clone();
    blocking(move || {
        let _g = lock.lock().map_err(err)?;
        crate::review::stage_delete(&d, &bank_id, &question_id, note.as_deref())
    })
    .await
}

#[tauri::command]
pub(crate) async fn cancel_pending_delete(
    s: State<'_, AppState>,
    bank_id: String,
    question_id: String,
) -> Result<()> {
    let d = s.store.clone();
    let lock = s.writes.clone();
    blocking(move || {
        let _g = lock.lock().map_err(err)?;
        crate::review::cancel_pending_delete(&d, &bank_id, &question_id)
    })
    .await
}
