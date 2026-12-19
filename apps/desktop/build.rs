//! 桌面端伴随程序的构建脚本。
//!
//! 生成两个产物：
//!
//! * `embedded_input_assets.rs` — 安全输入服务的二进制文件，内嵌后安装服务不再
//!   依赖旁挂文件；
//! * 版本资源 — 随构建号变化的 VERSIONINFO。
//!
//! 桌面端 HTTP 管理面已移除，nsh 面板由 nsh CLI 预编译后通过 include_str! 嵌入。

use std::{
    env, fs,
    path::{Path, PathBuf},
};

use sha2::{Digest, Sha256};

const REQUIRED_FILES: &[&str] = &["QingLinkService.exe"];

/// Frontend project directory, relative to this crate.

/// Sources whose modification makes an embedded service binary outdated.
///
/// The service binary is not built by this crate, so nothing else can notice
/// that `assets/input/QingLinkService.exe` predates the management protocol the
/// desktop speaks. Shipping a stale asset produces a running service that the
/// interface reports as "未连接", which is expensive to diagnose from outside.
///
/// `crates/qinglink-windows` is part of that surface even though it is not the
/// protocol: the icon pipeline the management interface (and the phone) depends
/// on lives there, so a service binary older than it silently resolves no icons.
const SERVICE_ASSET_SOURCES: &[&str] = &[
    "../../services/qinglink-service/src",
    "../../services/qinglink-service/Cargo.toml",
    "../../crates/qinglink-protocol/src",
    "../../crates/qinglink-windows/src",
    "../../crates/qinglink-windows/Cargo.toml",
];

fn find_asset(name: &str) -> Option<PathBuf> {
    let manifest_dir = PathBuf::from(env::var_os("CARGO_MANIFEST_DIR").expect("manifest dir"));
    let asset_dir = manifest_dir.join("assets/input");
    let path = asset_dir.join(name);
    if path.is_file() {
        return Some(path);
    }
    if let Ok(target_dir) = env::var("QINGLINK_INPUT_SERVICE_PATH") {
        let path = PathBuf::from(&target_dir).join(name);
        if path.is_file() {
            return Some(path);
        }
    }
    let target_dir = env::var_os("CARGO_TARGET_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| manifest_dir.join("../../../target"));
    // 优先当前 profile：固定 release 优先会让 debug 桌面端在两种产物都存在时静默内嵌
    // 上一次的 release 服务（"改了 services/ 却没生效"的常见来源）。
    let current_profile = env::var("PROFILE").unwrap_or_default();
    let profiles: [&str; 2] = if current_profile == "release" {
        ["release", "debug"]
    } else {
        ["debug", "release"]
    };
    for profile in profiles {
        let path = target_dir.join(profile).join(name);
        if path.is_file() {
            return Some(path);
        }
    }
    None
}

fn main() {
    println!("cargo:rerun-if-env-changed=QINGLINK_REQUIRE_INPUT_ASSETS");
    println!("cargo:rerun-if-env-changed=QINGLINK_INPUT_SERVICE_PATH");
    println!("cargo:rerun-if-changed=assets/input");
    println!("cargo:rerun-if-changed=assets/tray-icon.svg");
    println!("cargo:rerun-if-changed=qinglink.rc");
    // qinglink.rc 引用了这个 ICO；换图标时必须重新编译资源，否则 exe 里还是旧图标。
    println!("cargo:rerun-if-changed=assets/app-icon.ico");
    println!("cargo:rerun-if-changed=qinglink.exe.manifest");
    // 构建号一变，嵌进可执行文件的版本资源也要跟着变（见 embed_version_resource）。
    println!("cargo:rerun-if-changed=../../crates/qinglink-version/build-number.txt");
    for entry in SERVICE_ASSET_SOURCES {
        println!("cargo:rerun-if-changed={entry}");
    }
    #[cfg(windows)]
    // .rc 里嵌入了 `RT_MANIFEST`（见 qinglink.rc / qinglink.exe.manifest）：
    // 应用清单在这里嵌入，失败会丢掉 PerMonitorV2 DPI 感知、Common-Controls
    // 依赖和执行级别声明。
    embed_resource::compile("qinglink.rc", embed_resource::NONE)
        .manifest_optional()
        .unwrap_or_else(|error| panic!("cannot embed qinglink.rc: {error}"));
    embed_version_resource();

    let missing: Vec<_> = REQUIRED_FILES
        .iter()
        .filter(|name| find_asset(name).is_none())
        .copied()
        .collect();
    if !missing.is_empty()
        && env::var_os("QINGLINK_REQUIRE_INPUT_ASSETS").is_some_and(|value| value == "1")
    {
        panic!(
            "secure-input release assets are missing: {}",
            missing.join(", ")
        );
    }

    // A service asset older than the service sources is the signature of a
    // service that cannot answer the desktop's management protocol. Warn (or
    // fail the release build) instead of silently embedding it again.
    let manifest_dir = PathBuf::from(env::var_os("CARGO_MANIFEST_DIR").expect("manifest dir"));
    if missing.is_empty()
        && let Some(asset) = find_asset(REQUIRED_FILES[0])
        && service_asset_is_stale(&manifest_dir, &asset)
    {
        let message = format!(
            "secure-input asset {} is older than the service sources; \
             rebuild it with `cargo build -p qinglink-service --bin QingLinkService` \
             and copy the executable to apps/desktop/assets/input/",
            asset.display()
        );
        if env::var_os("QINGLINK_REQUIRE_INPUT_ASSETS").is_some_and(|value| value == "1") {
            panic!("{message}");
        }
        println!("cargo:warning={message}");
    }

    let output =
        PathBuf::from(env::var_os("OUT_DIR").expect("out dir")).join("embedded_input_assets.rs");
    let mut generated = String::from("const INPUT_ASSETS: &[EmbeddedAsset] = &[\n");
    if missing.is_empty() {
        for name in REQUIRED_FILES {
            let path = find_asset(name).expect("asset file exists");
            let bytes = fs::read(&path).expect("read secure-input asset");
            let hash = format!("{:x}", Sha256::digest(&bytes));
            generated.push_str(&format!(
                "    EmbeddedAsset {{ relative_path: {name:?}, bytes: include_bytes!({path:?}), sha256: {hash:?} }},\n",
                path = path.to_string_lossy()
            ));
        }
    }
    generated.push_str("];\n");
    fs::write(output, generated).expect("write generated secure-input assets");
}

/// 生成并嵌入随构建号变化的版本资源。
///
/// `qinglink.rc` 只保留应用清单：版本信息里的构建号每次源码改动都会变，写死在
/// 仓库里必然与界面显示的 `0.1.0+13` 脱节，因此按当前版本与构建号现生成一份。
fn embed_version_resource() {
    let script = qinglink_version::version_info_rc("QingLink Desktop", "QingLink.exe");
    let path = PathBuf::from(env::var_os("OUT_DIR").expect("out dir")).join("version_info.rc");
    fs::write(&path, script).expect("write generated version resource");

    #[cfg(windows)]
    embed_resource::compile(&path, embed_resource::NONE)
        .manifest_optional()
        .unwrap_or_else(|error| panic!("cannot embed version_info.rc: {error}"));
}

/// Whether the embedded service binary predates the service sources.
///
/// A heuristic, but the failure it catches (a stale service that cannot answer
/// the management protocol) is otherwise invisible until runtime.
fn service_asset_is_stale(manifest_dir: &Path, asset: &Path) -> bool {
    let Ok(asset_modified) = fs::metadata(asset).and_then(|metadata| metadata.modified()) else {
        return false;
    };
    let mut sources: Vec<PathBuf> = Vec::new();
    for entry in SERVICE_ASSET_SOURCES {
        let path = manifest_dir.join(entry);
        if path.is_dir() {
            collect_files(&path, &mut sources);
        } else if path.is_file() {
            sources.push(path);
        }
    }
    sources
        .into_iter()
        .filter_map(|path| fs::metadata(&path).ok()?.modified().ok())
        .any(|modified| modified > asset_modified)
}

/// Collect every regular file below `directory`, ignoring build output.
fn collect_files(directory: &std::path::Path, output: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(directory) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name();
        if matches!(name.to_str(), Some("node_modules" | "dist" | ".vite")) {
            continue;
        }
        if path.is_dir() {
            collect_files(&path, output);
        } else {
            output.push(path);
        }
    }
}
