//! 令牌的安全存储：写入 Windows 凭据管理器（Credential Manager）。
//!
//! 为什么不用配置文件/SQLite：目标是「密钥不明文落盘」。凭据管理器由系统加密保管，
//! 且能按用户隔离。这里按「目标名」存通用凭据：提示词库一个、本地媒体桥一个，
//! 互不覆盖。
//!
//! 非 Windows 平台没有等价设施，直接返回错误，由调用方降级到环境变量。

/// 提示词库令牌的凭据目标名。用 ASCII，避免不同代码页下的乱码问题。
pub const PROMPT_TARGET: &str = "YunZhang/PromptLibrary";

/// 本地媒体桥令牌的凭据目标名（与提示词库分开，互不覆盖）。
pub const MEDIA_BRIDGE_TARGET: &str = "YunZhang/MediaBridge";

/// 火山方舟（Ark）API Key 的凭据目标名（与媒体桥分开，互不覆盖）。
/// 密钥不写进源码 / settings.json / EXE / 日志。
pub const VOLC_TARGET: &str = "YunZhang/Volcengine";

/// 保存一条通用凭据。成功后覆盖同名旧值。
#[cfg(windows)]
pub fn save(target: &str, token: &str) -> Result<(), String> {
    imp::save(target, token)
}

/// 读取一条通用凭据；没有则 `None`。
#[cfg(windows)]
pub fn load(target: &str) -> Option<String> {
    imp::load(target)
}

/// 删除一条通用凭据。本来就没有也算成功。
#[cfg(windows)]
pub fn delete(target: &str) -> Result<(), String> {
    imp::delete(target)
}

#[cfg(not(windows))]
pub fn save(_target: &str, _token: &str) -> Result<(), String> {
    Err("当前平台没有系统凭据存储，请改用环境变量".to_owned())
}

#[cfg(not(windows))]
pub fn load(_target: &str) -> Option<String> {
    None
}

#[cfg(not(windows))]
pub fn delete(_target: &str) -> Result<(), String> {
    Err("当前平台没有系统凭据存储".to_owned())
}

/// 保存提示词库令牌。成功后覆盖旧值。
pub fn save_prompt_token(token: &str) -> Result<(), String> {
    save(PROMPT_TARGET, token)
}

/// 读取提示词库令牌；没有则 `None`。
pub fn load_prompt_token() -> Option<String> {
    load(PROMPT_TARGET)
}

/// 删除提示词库令牌。本来就没有也算成功。
pub fn delete_prompt_token() -> Result<(), String> {
    delete(PROMPT_TARGET)
}

#[cfg(windows)]
mod imp {
    use std::ptr;
    use std::sync::Mutex;

    use windows_sys::Win32::Foundation::{FILETIME, GetLastError};
    use windows_sys::Win32::Security::Credentials::{
        CREDENTIALW, CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC, CredDeleteW, CredFree, CredReadW,
        CredWriteW,
    };

    static CRED_LOCK: Mutex<()> = Mutex::new(());

    fn wide(value: &str) -> Vec<u16> {
        value.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn last_error(context: &str) -> String {
        let code = unsafe { GetLastError() };
        format!("{context}失败（Win32 错误码 {code}）")
    }

    pub fn save(target: &str, token: &str) -> Result<(), String> {
        let _guard = CRED_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let mut target_w = wide(target);
        let mut user_w = wide("云章");
        let mut blob = token.as_bytes().to_vec();
        let credential = CREDENTIALW {
            Flags: 0,
            Type: CRED_TYPE_GENERIC,
            TargetName: target_w.as_mut_ptr(),
            Comment: ptr::null_mut(),
            LastWritten: FILETIME {
                dwLowDateTime: 0,
                dwHighDateTime: 0,
            },
            CredentialBlobSize: blob.len() as u32,
            CredentialBlob: blob.as_mut_ptr(),
            Persist: CRED_PERSIST_LOCAL_MACHINE,
            AttributeCount: 0,
            Attributes: ptr::null_mut(),
            TargetAlias: ptr::null_mut(),
            UserName: user_w.as_mut_ptr(),
        };
        let ok = unsafe { CredWriteW(&credential, 0) };
        // 用完就把内存里的明文擦掉（不指望编译器不保留副本，但至少不主动留着）
        blob.fill(0);
        if ok == 0 {
            return Err(last_error("写入系统凭据"));
        }
        Ok(())
    }

    pub fn load(target: &str) -> Option<String> {
        let _guard = CRED_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let target_w = wide(target);
        let mut raw: *mut CREDENTIALW = ptr::null_mut();
        let ok = unsafe { CredReadW(target_w.as_ptr(), CRED_TYPE_GENERIC, 0, &mut raw) };
        if ok == 0 || raw.is_null() {
            return None;
        }
        // SAFETY: CredReadW 成功时返回一块由 CredFree 释放的结构体。
        let credential = unsafe { &*raw };
        let bytes = unsafe {
            std::slice::from_raw_parts(
                credential.CredentialBlob,
                credential.CredentialBlobSize as usize,
            )
        };
        let token = String::from_utf8_lossy(bytes).trim().to_owned();
        unsafe { CredFree(raw as *const core::ffi::c_void) };
        (!token.is_empty()).then_some(token)
    }

    pub fn delete(target: &str) -> Result<(), String> {
        let _guard = CRED_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let target_w = wide(target);
        let ok = unsafe { CredDeleteW(target_w.as_ptr(), CRED_TYPE_GENERIC, 0) };
        if ok == 0 {
            let code = unsafe { GetLastError() };
            // 1168 = ERROR_NOT_FOUND：本来就没有，视为成功。
            if code == 1168 {
                return Ok(());
            }
            return Err(last_error("删除系统凭据"));
        }
        Ok(())
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    /// 用带随机后缀的目标名做往返测试，结束时一定删除，不污染用户真实凭据。
    #[test]
    fn credential_roundtrip() {
        let target = format!("{}-test-{}", PROMPT_TARGET, uuid::Uuid::new_v4().simple());
        assert!(imp::load(&target).is_none(), "新目标名不该有值");

        imp::save(&target, "token-秘密-123").expect("应当能写入");
        assert_eq!(imp::load(&target).as_deref(), Some("token-秘密-123"));

        imp::save(&target, "token-2").expect("覆盖写入应当成功");
        assert_eq!(imp::load(&target).as_deref(), Some("token-2"));

        imp::delete(&target).expect("应当能删除");
        assert!(imp::load(&target).is_none(), "删除后不该再读到");

        // 再删一次也不该报错
        imp::delete(&target).expect("重复删除应当幂等");
    }
}

