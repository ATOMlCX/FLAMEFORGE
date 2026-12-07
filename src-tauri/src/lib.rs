#[tauri::command]
fn ff_rust_engine_info() -> Result<String, String> {
    let caps = ff_native::native_capabilities();
    serde_json::to_string(&caps).map_err(|e| e.to_string())
}

#[tauri::command]
fn ff_rust_dispatch_timeline(payload_json: String) -> Result<String, String> {
    ff_native::dispatch_timeline_json(&payload_json).map_err(|e| e.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            ff_rust_engine_info,
            ff_rust_dispatch_timeline
        ])
        .run(tauri::generate_context!())
        .expect("error while running FrameForge Studio desktop shell");
}
