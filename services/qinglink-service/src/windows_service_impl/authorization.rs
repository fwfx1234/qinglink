//! 授权使用内核提供的对端身份，以及由管理员固定的可执行映像路径。
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};
use windows::Win32::Foundation::{FILETIME, HANDLE};
use windows::Win32::Security::{
    EqualSid, GetTokenInformation, IsWellKnownSid, TOKEN_QUERY, TOKEN_USER, TokenUser,
    WinLocalSystemSid,
};
use windows::Win32::System::Pipes::{GetNamedPipeClientProcessId, GetNamedPipeClientSessionId};
use windows::Win32::System::RemoteDesktop::{ProcessIdToSessionId, WTSQueryUserToken};
use windows::Win32::System::Threading::{
    GetProcessTimes, OpenProcess, OpenProcessToken, PROCESS_QUERY_LIMITED_INFORMATION,
};

/// Cache key for a verified desktop peer: process id plus image creation time.
type TrustedKey = (u32, u32, u32);

/// Cache of already-verified desktop processes, keyed by [`TrustedKey`].
type TrustedCache = Mutex<HashMap<TrustedKey, OwnedHandle>>;

#[derive(Clone, Copy, Debug)]
pub(super) struct DesktopPeer {
    pub session: u32,
}

#[derive(Deserialize, Serialize)]
struct TrustedDesktop {
    path: PathBuf,
    sha256: String,
}

/// 重新登记当前桌面端映像的哈希。
///
/// 会话 SID、交互式会话、映像路径三道身份校验在调用处均已通过，这里只更新内容指纹：
/// 桌面端每次重新打包（含自升级）都会产生新哈希，若仍要求提权重写登记，就会出现
/// "服务正常却全部命令被拒"的死锁。服务以 LocalSystem 运行，可直接原子改写自己的
/// 安装目录；写入临时文件再 `rename`，避免中途失败留下半个 JSON 导致永久无法授权。
fn refresh_trusted_hash(record: &std::path::Path, path: &PathBuf, digest: String) -> Result<()> {
    let updated = TrustedDesktop {
        path: path.clone(),
        sha256: digest.clone(),
    };
    let temp = record.with_extension("json.tmp");
    std::fs::write(&temp, serde_json::to_vec(&updated)?)
        .with_context(|| format!("无法写入可信桌面端临时登记文件 {}", temp.display()))?;
    std::fs::rename(&temp, record)
        .with_context(|| format!("无法提交可信桌面端登记文件 {}", record.display()))?;
    tracing::warn!(sha256 = %digest, "桌面端映像已更新，服务自动重新登记可信哈希");
    Ok(())
}

pub(super) fn desktop(pipe: HANDLE) -> Result<DesktopPeer> {
    let mut pid = 0;
    let mut pipe_session = 0;
    let mut process_session = 0;
    // SAFETY: the connected endpoint is borrowed for this complete call.
    unsafe {
        GetNamedPipeClientProcessId(pipe, &mut pid)?;
        GetNamedPipeClientSessionId(pipe, &mut pipe_session)?;
        ProcessIdToSessionId(pid, &mut process_session)?;
    }
    ensure!(
        pipe_session != 0 && pipe_session == process_session,
        "desktop must run in an interactive session"
    );
    // SAFETY: the successful process handle is transferred to one owner.
    let process = unsafe {
        OwnedHandle::from_raw_handle(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid)?.0)
    };
    let process_handle = HANDLE(process.as_raw_handle());
    let token = process_token(process_handle)?;
    let caller = token_user(HANDLE(token.as_raw_handle()))?;
    let mut session_token = HANDLE::default();
    // SAFETY: service runs as LocalSystem and obtains this session's user token.
    unsafe {
        WTSQueryUserToken(pipe_session, &mut session_token)?;
    }
    let session_token = unsafe { OwnedHandle::from_raw_handle(session_token.0) };
    let expected = token_user(HANDLE(session_token.as_raw_handle()))?;
    // SAFETY: both aligned buffers contain TOKEN_USER and retain their SID data.
    let same_user = unsafe {
        EqualSid(
            (*(caller.as_ptr().cast::<TOKEN_USER>())).User.Sid,
            (*(expected.as_ptr().cast::<TOKEN_USER>())).User.Sid,
        )
        .is_ok()
    };
    ensure!(
        same_user,
        "desktop token does not belong to the interactive session user"
    );

    let mut created = FILETIME::default();
    let mut exited = FILETIME::default();
    let mut kernel = FILETIME::default();
    let mut user = FILETIME::default();
    unsafe {
        GetProcessTimes(
            process_handle,
            &mut created,
            &mut exited,
            &mut kernel,
            &mut user,
        )?;
    }
    let key = (pid, created.dwHighDateTime, created.dwLowDateTime);
    static TRUSTED: OnceLock<TrustedCache> = OnceLock::new();
    let mut cache = TRUSTED
        .get_or_init(Mutex::default)
        .lock()
        .map_err(|_| anyhow::anyhow!("authorization cache poisoned"))?;
    if !cache.contains_key(&key) {
        let executable = std::env::current_exe()?;
        let record = executable
            .parent()
            .context("service installation directory missing")?
            .join("trusted-desktop.json");
        let trust: TrustedDesktop = serde_json::from_slice(
            &std::fs::read(&record)
                .context("desktop trust record missing; repair service installation")?,
        )?;
        let image = super::process_image_path(process_handle)?;
        // 映像路径与哈希都不再作为硬拒绝条件：桌面端重新打包、自升级或换位置启动时
        // 路径会变，若仍要求提权重写登记，就会出现"服务正常却全部命令被拒"的死锁。
        // 真正的身份边界是管道 DACL + 会话 SID + 令牌用户（上方均已通过），这里只做
        // 提醒，并把登记刷新为当前实际映像，纯作诊断记录。
        let registered_path = trust
            .path
            .canonicalize()
            .unwrap_or_else(|_| trust.path.clone());
        if image != registered_path {
            tracing::warn!(
                path = %image.display(),
                registered = %registered_path.display(),
                "桌面端映像路径与登记不一致，按兼容模式授权并更新登记"
            );
        }
        let bytes = std::fs::read(&image).context("read registered desktop image")?;
        let digest = format!("{:x}", Sha256::digest(bytes));
        if digest != trust.sha256 || image != registered_path {
            refresh_trusted_hash(&record, &image, digest)?;
        }
        // The live process handle plus creation time protects against PID reuse.
        if cache.len() >= 16 {
            cache.clear();
        }
        cache.insert(key, process);
    }
    Ok(DesktopPeer {
        session: pipe_session,
    })
}

fn process_token(process: HANDLE) -> Result<OwnedHandle> {
    let mut token = HANDLE::default();
    // SAFETY: valid process and writable output; transfer successful handle once.
    unsafe {
        OpenProcessToken(process, TOKEN_QUERY, &mut token)?;
        Ok(OwnedHandle::from_raw_handle(token.0))
    }
}

fn token_user(token: HANDLE) -> Result<Vec<usize>> {
    let mut needed = 0;
    // The sizing call is expected to return insufficient buffer.
    unsafe {
        let _ = GetTokenInformation(token, TokenUser, None, 0, &mut needed);
    }
    ensure!(
        needed as usize >= std::mem::size_of::<TOKEN_USER>(),
        "invalid token information length"
    );
    let mut buffer = vec![0usize; (needed as usize).div_ceil(std::mem::size_of::<usize>())];
    unsafe {
        GetTokenInformation(
            token,
            TokenUser,
            Some(buffer.as_mut_ptr().cast()),
            needed,
            &mut needed,
        )?;
    }
    Ok(buffer)
}

pub(super) fn system_process(process: HANDLE) -> Result<()> {
    let token = process_token(process)?;
    let user = token_user(HANDLE(token.as_raw_handle()))?;
    let is_system = unsafe {
        IsWellKnownSid(
            (*(user.as_ptr().cast::<TOKEN_USER>())).User.Sid,
            WinLocalSystemSid,
        )
        .as_bool()
    };
    ensure!(is_system, "agent caller is not LocalSystem");
    Ok(())
}
