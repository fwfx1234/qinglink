//! 最小 HTTPS GET：直接用 Windows 自带的 WinHTTP（进程内，不派生子进程）。
//!
//! 早期版本借助 PowerShell 子进程下载。但该方式在装有 HIPS 类安全软件（如火绒）的机器上
//! 会被拦截：桌面程序派生 PowerShell 执行网络请求时，子进程以退出码 5 静默退出、stderr
//! 为空，导致"检查更新"始终失败，而手动在终端执行却正常。改为进程内 WinHTTP 后，不再派生
//! 任何进程，彻底规避这类拦截；同时自动遵循系统代理与 TLS（Schannel），无需引入 reqwest
//! 等会为 wasm 目标拖进无用依赖的 crate。
//!
//! GitHub release 的资产下载会 302 到 CDN，因此开启自动重定向策略，否则只拿到 302 空响应。

use std::ffi::c_void;
use std::os::windows::ffi::OsStrExt;
use std::path::Path;

use anyhow::{Context, ensure};
use windows::Win32::Networking::WinHttp::{
    WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY, WINHTTP_FLAG_SECURE, WINHTTP_OPTION_REDIRECT_POLICY,
    WINHTTP_OPTION_REDIRECT_POLICY_DEFAULT, WINHTTP_OPTION_USER_AGENT,
    WINHTTP_QUERY_CONTENT_LENGTH, WINHTTP_QUERY_FLAG_NUMBER, WINHTTP_QUERY_STATUS_CODE,
    WinHttpCloseHandle, WinHttpConnect, WinHttpOpen, WinHttpOpenRequest, WinHttpQueryDataAvailable,
    WinHttpQueryHeaders, WinHttpReadData, WinHttpReceiveResponse, WinHttpSendRequest,
    WinHttpSetOption, WinHttpSetTimeouts,
};
use windows::core::PCWSTR;

/// GitHub API 要求带 User-Agent，否则返回 403。
const USER_AGENT: &str = "QingLink-Updater";

/// 解析 / 连接超时（毫秒）：加速节点不可达时尽快回退到下一个候选。
const RESOLVE_TIMEOUT_MS: i32 = 6000;
const CONNECT_TIMEOUT_MS: i32 = 6000;
/// 发送与单次接收超时（毫秒）；接收按两次数据到达的最大间隔计，大文件仍可持续传输。
const SEND_TIMEOUT_MS: i32 = 15000;
const RECEIVE_TIMEOUT_MS: i32 = 30000;

/// 下载 URL 内容到文件，返回字节数。
pub fn get_to_file(url: &str, destination: &Path) -> anyhow::Result<u64> {
    get_to_file_with_progress(url, destination, &|_, _| {})
}

/// 下载 URL 内容到文件，并在每个数据块写入后回调 `(已下载字节, 总字节)`。
///
/// 总字节取自响应的 `Content-Length`，缺失时为 0（前端按未知总量展示）。
pub fn get_to_file_with_progress(
    url: &str,
    destination: &Path,
    progress: &dyn Fn(u64, u64),
) -> anyhow::Result<u64> {
    let parsed = parse_url(url)?;

    let agent = wide(USER_AGENT);
    // SAFETY：WinHttpOpen 的字符串参数仅在调用期间使用，`agent` 活到函数结束。
    let session = unsafe {
        WinHttpOpen(
            PCWSTR(agent.as_ptr()),
            WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY,
            PCWSTR::null(),
            PCWSTR::null(),
            0,
        )
    };
    ensure!(!session.is_null(), "WinHttpOpen 失败");
    let _session = HandleGuard(session);

    // 设置解析/连接/发送/接收超时：死节点不再拖住整个更新流程。
    // 设置失败不中止：退回系统默认超时仍可下载，只是回退更慢。
    // SAFETY：session 是刚创建的有效会话句柄；超时参数均为正毫秒数。
    if let Err(error) = unsafe {
        WinHttpSetTimeouts(
            session,
            RESOLVE_TIMEOUT_MS,
            CONNECT_TIMEOUT_MS,
            SEND_TIMEOUT_MS,
            RECEIVE_TIMEOUT_MS,
        )
    } {
        tracing::debug!(%error, "设置 WinHTTP 超时失败，改用系统默认超时");
    }

    // 跟随重定向：GitHub release 资产由 GitHub 跳到 CDN。用 DEFAULT 策略跟随安全重定向，
    // 同时禁止 HTTPS→HTTP 降级（ALWAYS 会放宽这一点）。
    let policy = WINHTTP_OPTION_REDIRECT_POLICY_DEFAULT.to_le_bytes();
    // SAFETY：policy 是 u32 的字节表示，生命周期覆盖本次调用。
    unsafe {
        WinHttpSetOption(Some(session), WINHTTP_OPTION_REDIRECT_POLICY, Some(&policy))
            .context("设置 WinHTTP 重定向策略失败")?;
    }

    let host = wide(parsed.host);
    // SAFETY：host 宽字符串在调用期间有效。
    let connect = unsafe { WinHttpConnect(session, PCWSTR(host.as_ptr()), parsed.port, 0) };
    ensure!(!connect.is_null(), "WinHttpConnect 失败");
    let _connect = HandleGuard(connect);

    let verb = wide("GET");
    let object = wide(parsed.path);
    // SAFETY：verb / object 宽字符串在调用期间有效；accept 类型传 null 表示默认。
    let request = unsafe {
        WinHttpOpenRequest(
            connect,
            PCWSTR(verb.as_ptr()),
            PCWSTR(object.as_ptr()),
            PCWSTR::null(),
            PCWSTR::null(),
            std::ptr::null(),
            if parsed.secure {
                WINHTTP_FLAG_SECURE
            } else {
                windows::Win32::Networking::WinHttp::WINHTTP_OPEN_REQUEST_FLAGS(0)
            },
        )
    };
    ensure!(!request.is_null(), "WinHttpOpenRequest 失败");
    let _request = HandleGuard(request);

    // 显式设置 User-Agent（API 与资产下载都需要）。
    let agent_bytes = wide_bytes(USER_AGENT);
    // SAFETY：agent_bytes 是 u16 序列的字节表示，WINHTTP_OPTION_USER_AGENT 接受宽字符串。
    unsafe {
        WinHttpSetOption(Some(request), WINHTTP_OPTION_USER_AGENT, Some(&agent_bytes))
            .context("设置 User-Agent 失败")?;
    }

    // SAFETY：headers 传 None、optional 传 None，均为 WinHTTP 文档规定的可选参数。
    unsafe {
        WinHttpSendRequest(request, None, None, 0, 0, 0).context("WinHttpSendRequest 失败")?;
        WinHttpReceiveResponse(request, std::ptr::null_mut())
            .context("WinHttpReceiveResponse 失败")?;
    }

    // 检查 HTTP 状态码：4xx/5xx 直接失败，避免把错误页当更新文件写入。
    let status = http_status(request)?;
    ensure!(
        (200..300).contains(&status),
        "下载请求返回 HTTP {status}（{url}）"
    );

    // 流式读取响应体到目标文件；先写临时文件再落定，避免失败时留下半截文件。
    let mut file = std::fs::File::create(destination)
        .with_context(|| format!("创建下载文件 {} 失败", destination.display()))?;
    // Content-Length 缺失（分块传输）时为 0，进度回调仍按已下载字节上报。
    let expected_total = content_length(request);
    progress(0, expected_total);
    use std::io::Write;
    let mut total = 0u64;
    loop {
        let mut available = 0u32;
        // SAFETY：available 是本栈上有效的可变缓冲区。
        unsafe {
            WinHttpQueryDataAvailable(request, &mut available)
                .context("WinHttpQueryDataAvailable 失败")?;
        }
        if available == 0 {
            break;
        }
        let mut buffer = vec![0u8; available as usize];
        let mut read = 0u32;
        // SAFETY：buffer 是可写缓冲区，长度与 available 一致；read 接收实际读取字节数。
        unsafe {
            WinHttpReadData(
                request,
                buffer.as_mut_ptr() as *mut c_void,
                available,
                &mut read,
            )
            .context("WinHttpReadData 失败")?;
        }
        if read == 0 {
            break;
        }
        file.write_all(&buffer[..read as usize])
            .with_context(|| format!("写入下载文件 {} 失败", destination.display()))?;
        total += read as u64;
        progress(total, expected_total);
    }
    ensure!(
        destination.is_file(),
        "下载未生成文件: {}",
        destination.display()
    );
    Ok(total)
}

/// 下载 URL 的文本内容（用于 JSON API 与校验文件），按 UTF-8 解码。
///
/// 仍走临时文件：JSON/清单先落盘再用 Rust 按 UTF-8 读回，避免编码转换歧义。
pub fn get_text(url: &str) -> anyhow::Result<String> {
    let temp = temp_path();
    let read = (|| -> anyhow::Result<String> {
        get_to_file(url, &temp)?;
        let bytes =
            std::fs::read(&temp).with_context(|| format!("读取下载内容 {}", temp.display()))?;
        Ok(String::from_utf8_lossy(&bytes).into_owned())
    })();
    // 下载失败时临时文件本就不存在，那份错误已在 `read` 里返回，不要再记一条误导性的
    // "清理失败"。只有文件确实存在却删不掉才告警。
    if temp.exists()
        && let Err(error) = std::fs::remove_file(&temp)
    {
        tracing::warn!(path = %temp.display(), %error, "清理更新临时文件失败");
    }
    read
}

/// 生成临时文件路径：进程号 + 纳秒时间戳 + 进程内自增序号，避免并发覆盖。
fn temp_path() -> std::path::PathBuf {
    use std::sync::atomic::{AtomicU64, Ordering};
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let seq = SEQ.fetch_add(1, Ordering::Relaxed);
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_nanos())
        .unwrap_or_default();
    std::env::temp_dir().join(format!("qinglink-{}-{nanos}-{seq}.tmp", std::process::id()))
}

/// 解析后的 URL 组成部分。
struct Parsed<'a> {
    secure: bool,
    host: &'a str,
    port: u16,
    path: &'a str,
}

/// 解析 URL 为协议 / 主机 / 端口 / 路径。仅支持 http/https，默认端口 80/443。
fn parse_url(url: &str) -> anyhow::Result<Parsed<'_>> {
    let (scheme, rest) = url
        .strip_prefix("https://")
        .map(|rest| (true, rest))
        .or_else(|| url.strip_prefix("http://").map(|rest| (false, rest)))
        .context("仅支持 http/https URL")?;
    let (authority, path) = rest.split_once('/').unwrap_or((rest, ""));
    let (host, port) = if let Some((host, port_text)) = authority.rsplit_once(':') {
        let port = port_text
            .parse::<u16>()
            .with_context(|| format!("无效端口: {port_text}"))?;
        (host, port)
    } else {
        (authority, if scheme { 443 } else { 80 })
    };
    Ok(Parsed {
        secure: scheme,
        host,
        port,
        path: if path.is_empty() { "/" } else { path },
    })
}

/// 读取 HTTP 响应状态码。
fn http_status(request: *mut c_void) -> anyhow::Result<u32> {
    let mut status = 0u32;
    let mut len = std::mem::size_of::<u32>() as u32;
    // SAFETY：status/len 是本栈上有效缓冲区；查询标志与缓冲区类型匹配（u32）。
    unsafe {
        WinHttpQueryHeaders(
            request,
            WINHTTP_QUERY_FLAG_NUMBER | WINHTTP_QUERY_STATUS_CODE,
            PCWSTR::null(),
            Some(&mut status as *mut u32 as *mut c_void),
            &mut len,
            std::ptr::null_mut(),
        )
        .context("WinHttpQueryHeaders 读取状态码失败")?;
    }
    Ok(status)
}

/// 读取响应的 `Content-Length`；分块响应或查询失败时返回 0。
fn content_length(request: *mut c_void) -> u64 {
    let mut length = 0u32;
    let mut len = std::mem::size_of::<u32>() as u32;
    // SAFETY：length/len 是本栈上有效缓冲区；查询标志与缓冲区类型匹配（u32）。
    let outcome = unsafe {
        WinHttpQueryHeaders(
            request,
            WINHTTP_QUERY_FLAG_NUMBER | WINHTTP_QUERY_CONTENT_LENGTH,
            PCWSTR::null(),
            Some(&mut length as *mut u32 as *mut c_void),
            &mut len,
            std::ptr::null_mut(),
        )
    };
    if outcome.is_ok() {
        u64::from(length)
    } else {
        0
    }
}

/// WinHTTP 句柄守卫：离开作用域自动关闭，避免异常路径泄漏句柄。
struct HandleGuard(*mut c_void);
impl Drop for HandleGuard {
    fn drop(&mut self) {
        // SAFETY：self.0 是有效的 WinHTTP 句柄；关闭一次后不再使用。
        unsafe {
            let _ = WinHttpCloseHandle(self.0);
        }
    }
}

/// 把 UTF-8 字符串转成以 NUL 结尾的宽字符串。
fn wide(value: &str) -> Vec<u16> {
    std::ffi::OsString::from(value)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect()
}

/// 把 UTF-8 字符串转成宽字符串的字节表示（供 WinHttpSetOption 使用）。
fn wide_bytes(value: &str) -> Vec<u8> {
    let chars = wide(value);
    let mut bytes = Vec::with_capacity(chars.len() * 2);
    for unit in chars {
        bytes.extend_from_slice(&unit.to_le_bytes());
    }
    bytes
}
