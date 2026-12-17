//! 系统凭据存储（Windows Credential Manager）。
//! 目标名与云章 studio 保持一致：`YunZhang/Model/<id>`，钥匙只配一份。

#[cfg(windows)]
mod imp {
    use std::ptr;
    use std::sync::Mutex;

    use windows_sys::Win32::Foundation::{FILETIME, GetLastError};
    use windows_sys::Win32::Security::Credentials::{
        CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC, CREDENTIALW, CredDeleteW, CredFree,
        CredReadW, CredWriteW,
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
            if code == 1168 {
                return Ok(());
            }
            return Err(last_error("删除系统凭据"));
        }
        Ok(())
    }
}

#[cfg(not(windows))]
mod imp {
    pub fn save(_target: &str, _token: &str) -> Result<(), String> {
        Err("当前平台没有系统凭据存储".to_owned())
    }
    pub fn load(_target: &str) -> Option<String> {
        None
    }
    pub fn delete(_target: &str) -> Result<(), String> {
        Ok(())
    }
}

pub const GATEWAY_TOKEN_TARGET: &str = "YunZhang/Gateway/Token";

fn model_target(id: &str) -> String {
    format!("YunZhang/Model/{id}")
}

pub fn save_model_key(id: &str, key: &str) -> Result<(), String> {
    imp::save(&model_target(id), key)
}

pub fn load_model_key(id: &str) -> Option<String> {
    imp::load(&model_target(id))
}

pub fn delete_model_key(id: &str) -> Result<(), String> {
    imp::delete(&model_target(id))
}

/// 网关访问令牌：没有就生成一个并存进凭据管理器。
pub fn ensure_gateway_token() -> String {
    if let Some(existing) = imp::load(GATEWAY_TOKEN_TARGET) {
        return existing;
    }
    let token = format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    );
    let _ = imp::save(GATEWAY_TOKEN_TARGET, &token);
    token
}

pub fn reset_gateway_token() -> (String, Result<(), String>) {
    let token = format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    );
    (token.clone(), imp::save(GATEWAY_TOKEN_TARGET, &token))
}
