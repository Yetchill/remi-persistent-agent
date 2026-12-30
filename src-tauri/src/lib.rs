mod bridge;
mod pet_pack;
mod platform;
mod window;

fn native_handler() -> impl Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool {
    tauri::generate_handler![
        window::get_work_area,
        window::get_pet_position,
        window::set_pet_position,
        window::set_pet_window_size,
        window::open_chat_bubble,
        window::is_chat_bubble_visible,
        window::open_speech_bubble,
        window::hide_current_window,
        window::sync_chat_bubble_position,
        window::open_settings_window,
        window::quit_app,
        pet_pack::list_pet_packs,
        pet_pack::import_pet_pack,
        pet_pack::read_pet_pack_frame,
        pet_pack::activate_pet_pack,
        bridge::set_reminder_ui_ready
    ]
}

pub fn run() {
    let native = native_handler();
    tauri::Builder::default()
        .setup(|app| {
            if let Err(error) = bridge::start(app.handle()) {
                if error.kind() == std::io::ErrorKind::AlreadyExists {
                    app.handle().exit(0);
                } else {
                    return Err(error.into());
                }
            }
            Ok(())
        })
        .invoke_handler(move |invoke| match invoke.message.command() {
            "get_work_area"
            | "get_pet_position"
            | "set_pet_position"
            | "set_pet_window_size"
            | "open_chat_bubble"
            | "is_chat_bubble_visible"
            | "open_speech_bubble"
            | "hide_current_window"
            | "sync_chat_bubble_position"
            | "open_settings_window"
            | "quit_app"
            | "list_pet_packs"
            | "import_pet_pack"
            | "read_pet_pack_frame"
            | "activate_pet_pack"
            | "set_reminder_ui_ready" => native(invoke),
            _ => bridge::forward(invoke),
        })
        .run(tauri::generate_context!())
        .expect("failed to run Remi");
}
