//! 图标载荷到 data URL 的统一转换。
//!
//! 服务端与进程图标通常已是规范化 PNG，但历史数据与用户手选文件可能是 ICO
//! （以及 BMP / JPEG / GIF / WebP）。这里按魔数识别格式；ICO 先经
//! `qinglink-windows` 的解码链转成 PNG 再内联，避免 nsh 的图片解码器因缺少
//! 对应格式而显示空白。

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;

/// 把 base64 图标载荷包成 nsh `<Image>` 可用的 `data:` URL。
///
/// 空载荷、非法 base64 或无法识别的容器返回 `None`。
pub(crate) fn icon_data_url(encoded: Option<String>) -> Option<String> {
    let encoded = encoded?;
    if encoded.is_empty() {
        return None;
    }
    let bytes = BASE64.decode(encoded.as_bytes()).ok()?;
    let mime = image_mime(&bytes);
    if mime == "image/x-icon" {
        // ICO 容器：转成规范 PNG；解码失败时保留原始 ICO，交给后端尽力显示。
        if let Some(png) = qinglink_windows::platform_windows::base64_image_to_icon_base64(&encoded)
        {
            return Some(format!("data:image/png;base64,{png}"));
        }
        return Some(format!("data:image/x-icon;base64,{encoded}"));
    }
    Some(format!("data:{mime};base64,{encoded}"))
}

/// 按文件魔数判断 MIME；未知内容按 PNG 处理（与既有实现保持一致）。
fn image_mime(bytes: &[u8]) -> &'static str {
    if bytes.starts_with(&[0x89, b'P', b'N', b'G']) {
        "image/png"
    } else if bytes.starts_with(b"BM") {
        "image/bmp"
    } else if bytes.starts_with(&[0xFF, 0xD8]) {
        "image/jpeg"
    } else if bytes.starts_with(b"GIF8") {
        "image/gif"
    } else if bytes.len() > 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        "image/webp"
    } else if bytes.starts_with(&[0x00, 0x00, 0x01, 0x00]) {
        "image/x-icon"
    } else {
        "image/png"
    }
}
