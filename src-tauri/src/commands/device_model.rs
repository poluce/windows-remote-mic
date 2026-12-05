//! 机型目录。界面只拿到已经能连接的机型，避免列出还没实现的适配器。

use serde::Serialize;

use crate::config_store;

#[derive(Debug, Clone, Serialize)]
pub struct DeviceModelInfo {
    pub id: String,
    pub name: String,
    pub short_name: String,
    pub protocol: String,
    pub has_voice: bool,
    pub connectable: bool,
    /// 是否是当前机型。映射和 MCP 都作用在这一份上。
    pub active: bool,
}

/// 当前可连接的机型。未接入的机型不出现。
#[tauri::command]
pub fn get_device_models() -> Vec<DeviceModelInfo> {
    let active = config_store()
        .and_then(|store| store.load().ok())
        .map(|cfg| cfg.active_model_id)
        .filter(|id| core_model::is_connectable(id))
        .unwrap_or_else(|| core_model::XIAOMI_RC003.to_string());

    core_model::connectable_models()
        .map(|model| DeviceModelInfo {
            id: model.id.to_string(),
            name: model.name.to_string(),
            short_name: model.short_name.to_string(),
            protocol: model.protocol.to_string(),
            has_voice: model.has_voice,
            connectable: model.connectable,
            active: model.id == active,
        })
        .collect()
}
