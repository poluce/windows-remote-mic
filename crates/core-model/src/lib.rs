//! 遥控器机型目录。
//!
//! 机型描述的是「这一类硬件怎么认、有没有语音、能不能连接」，不是某一台蓝牙设备。
//! 同一机型的按键映射共用一份。运行时同一时间只连接一台；换一台必须先断开当前连接。
//!
//! 这一轮只有小米 RC003 有连接实现。未接入的机型不要登记成可连接，否则界面会假装能加。

/// 小米蓝牙语音遥控器 2 Pro（RC003）。当前唯一可连接机型。
pub const XIAOMI_RC003: &str = "xiaomi_rc003";

/// 一份静态机型描述。键位表本身仍在 `core-mapping`，这里只登记能力。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DeviceModel {
    pub id: &'static str,
    pub name: &'static str,
    pub short_name: &'static str,
    pub protocol: &'static str,
    pub has_voice: bool,
    /// 是否已有连接实现。未接入的机型保持 `false`，目录接口不会把它交给界面。
    pub connectable: bool,
}

const MODELS: &[DeviceModel] = &[DeviceModel {
    id: XIAOMI_RC003,
    name: "小米蓝牙遥控器 2 Pro",
    short_name: "小米 2 Pro",
    protocol: "ATVV 16kHz + HID 旁路",
    has_voice: true,
    connectable: true,
}];

/// 全部已登记机型。未接入的不要放进来充数。
pub fn models() -> &'static [DeviceModel] {
    MODELS
}

/// 这一轮界面可以展示、也可以连接的机型。
pub fn connectable_models() -> impl Iterator<Item = &'static DeviceModel> {
    models().iter().filter(|model| model.connectable)
}

pub fn model_by_id(id: &str) -> Option<&'static DeviceModel> {
    let id = id.trim();
    models().iter().find(|model| model.id == id)
}

/// 空 id 或未登记 id 都不能连接。调用方应回落到 [`XIAOMI_RC003`]。
pub fn is_connectable(id: &str) -> bool {
    model_by_id(id).is_some_and(|model| model.connectable)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_rc003_is_connectable() {
        let connectable: Vec<_> = connectable_models().map(|model| model.id).collect();
        assert_eq!(connectable, vec![XIAOMI_RC003]);
        assert!(is_connectable(XIAOMI_RC003));
        assert!(!is_connectable("apple_siri_3"));
        assert!(!is_connectable(""));
        assert!(!is_connectable("  "));
    }

    #[test]
    fn rc003_declares_voice() {
        let model = model_by_id(XIAOMI_RC003).expect("RC003 必须在目录里");
        assert!(model.has_voice);
        assert_eq!(model.short_name, "小米 2 Pro");
    }
}
