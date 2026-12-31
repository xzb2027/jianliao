// API Key 加密存储（与桌面端共用 data_dir()/keys.json）
// - Windows：DPAPI（CryptProtectData / CryptUnprotectData，当前用户绑定）
// - Android：沙盒目录 + 轻量 XOR 混淆
// - 其它平台：hex 编码（保持 API 可用）
// keys.json 中存放 hex 密文；读-改-写由跨进程锁 + 原子写入保护。

#[cfg(windows)]
use windows::core::PCWSTR;
#[cfg(windows)]
use windows::Win32::Foundation::LocalFree;
#[cfg(windows)]
use windows::Win32::Security::Cryptography::{
    CryptProtectData, CryptUnprotectData, CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN,
};

use crate::store::{atomic_write, data_dir, with_file_lock};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;

#[cfg(windows)]
fn protect(plain: &[u8]) -> Result<Vec<u8>, String> {
    let in_blob = CRYPT_INTEGER_BLOB { cbData: plain.len() as u32, pbData: plain.as_ptr() as *mut _ };
    let mut out_blob = CRYPT_INTEGER_BLOB { cbData: 0, pbData: std::ptr::null_mut() };
    // 可选熵为空；CRYPTPROTECT_UI_FORBIDDEN 保证不弹任何 UI
    let res = unsafe {
        CryptProtectData(
            &in_blob,
            PCWSTR::null(),
            None,
            None,
            None,
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut out_blob,
        )
    };
    res.map_err(|e| format!("CryptProtectData: {:?}", e))?;
    let slice = unsafe { std::slice::from_raw_parts(out_blob.pbData as *const u8, out_blob.cbData as usize) };
    let data = slice.to_vec();
    unsafe { LocalFree(windows::Win32::Foundation::HLOCAL(out_blob.pbData as *mut core::ffi::c_void)) };
    Ok(data)
}

#[cfg(windows)]
fn unprotect(blob: &[u8]) -> Result<Vec<u8>, String> {
    let in_blob = CRYPT_INTEGER_BLOB { cbData: blob.len() as u32, pbData: blob.as_ptr() as *mut _ };
    let mut out_blob = CRYPT_INTEGER_BLOB { cbData: 0, pbData: std::ptr::null_mut() };
    let res = unsafe {
        CryptUnprotectData(&in_blob, None, None, None, None, CRYPTPROTECT_UI_FORBIDDEN, &mut out_blob)
    };
    res.map_err(|e| format!("CryptUnprotectData: {:?}", e))?;
    let slice = unsafe { std::slice::from_raw_parts(out_blob.pbData as *const u8, out_blob.cbData as usize) };
    let data = slice.to_vec();
    unsafe { LocalFree(windows::Win32::Foundation::HLOCAL(out_blob.pbData as *mut core::ffi::c_void)) };
    Ok(data)
}

#[cfg(target_os = "android")]
fn protect(plain: &[u8]) -> Result<Vec<u8>, String> {
    const K: &[u8] = b"jianlian-android-v1";
    Ok(plain.iter().enumerate().map(|(i, b)| b ^ K[i % K.len()]).collect())
}

#[cfg(target_os = "android")]
fn unprotect(blob: &[u8]) -> Result<Vec<u8>, String> {
    const K: &[u8] = b"jianlian-android-v1";
    Ok(blob.iter().enumerate().map(|(i, b)| b ^ K[i % K.len()]).collect())
}

#[cfg(all(not(windows), not(target_os = "android")))]
fn protect(plain: &[u8]) -> Result<Vec<u8>, String> {
    Ok(plain.iter().map(|b| format!("{:02x}", b)).collect::<String>().into_bytes())
}

#[cfg(all(not(windows), not(target_os = "android")))]
fn unprotect(blob: &[u8]) -> Result<Vec<u8>, String> {
    let s = std::str::from_utf8(blob).map_err(|e| e.to_string())?;
    hex_decode(s)
}

/// 明文 -> 密文（hex 编码便于 JSON 落盘）
/// 加密失败必须返回 Err，绝不能返回空串把已保存的密钥覆盖掉。
pub fn encrypt(plain: &str) -> Result<String, String> {
    let blob = protect(plain.as_bytes())?;
    Ok(blob.iter().map(|b| format!("{:02x}", b)).collect())
}

/// 密文（hex）-> 明文
pub fn decrypt(hex: &str) -> Result<String, String> {
    let blob = hex_decode(hex)?;
    let plain = unprotect(&blob)?;
    String::from_utf8(plain).map_err(|e| format!("utf8: {}", e))
}

fn hex_decode(s: &str) -> Result<Vec<u8>, String> {
    if s.is_empty() {
        return Err("empty ciphertext".into());
    }
    if s.len() % 2 != 0 {
        return Err("odd-length hex".into());
    }
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).map_err(|e| e.to_string()))
        .collect()
}

// ============ keys.json ============

#[derive(Default, Deserialize, Serialize)]
struct KeyStore {
    #[serde(default)]
    keys: HashMap<String, String>, // provider -> hex 密文
}

fn keys_path() -> PathBuf {
    data_dir().join("keys.json")
}

fn load_keys() -> KeyStore {
    match fs::read_to_string(keys_path()) {
        Ok(s) => serde_json::from_str(&s).unwrap_or_default(),
        Err(_) => KeyStore::default(),
    }
}

/// 写入前严格读取：密钥文件损坏时宁可报错，也不能当成空库把用户其它已保存的密钥全部覆盖掉
fn load_keys_for_write() -> Result<KeyStore, String> {
    match fs::read_to_string(keys_path()) {
        Ok(s) => serde_json::from_str(&s).map_err(|e| format!("密钥文件损坏，已取消写入以免覆盖其它已保存的密钥（{}）", e)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(KeyStore::default()),
        Err(e) => Err(format!("读取密钥文件失败：{}", e)),
    }
}

fn key_lock_path() -> PathBuf {
    data_dir().join("keys.json.lock")
}

pub fn key_save(provider: &str, key: &str) -> Result<(), String> {
    let encrypted = encrypt(key)?;
    if encrypted.is_empty() {
        return Err("加密结果为空，已取消保存以免覆盖原密钥".into());
    }
    with_file_lock(&key_lock_path(), || {
        let mut store = load_keys_for_write()?;
        store.keys.insert(provider.to_string(), encrypted);
        atomic_write(&keys_path(), &serde_json::to_vec(&store).unwrap())
    })
}

pub fn key_get(provider: &str) -> Result<String, String> {
    // 读操作不需要抢写锁：keys.json 由 atomic_write 原子替换，读到的要么是旧完整文件、要么是新完整文件。
    // 旧实现读一次也创建/删除锁文件，容易和 CLI/后台写锁互相等待（还会拖慢桌面端读完密钥的启动流程）。
    let store = load_keys();
    match store.keys.get(provider) {
        Some(hex) => decrypt(hex),
        None => Err("not found".into()),
    }
}

pub fn key_delete(provider: &str) -> Result<(), String> {
    with_file_lock(&key_lock_path(), || {
        let mut store = load_keys_for_write()?;
        store.keys.remove(provider);
        atomic_write(&keys_path(), &serde_json::to_vec(&store).unwrap())
    })
}

pub fn key_list() -> Vec<String> {
    let mut names: Vec<String> = load_keys().keys.keys().cloned().collect();
    names.sort();
    names
}

/// 启动自检：能否加密解密（决定 key 存储是否真正加密）
pub fn dpapi_selftest() -> bool {
    let probe = "jianlian-dpapi-probe";
    match encrypt(probe) {
        Ok(enc) => !enc.is_empty() && decrypt(&enc).map(|s| s == probe).unwrap_or(false),
        Err(_) => false,
    }
}

/// 密钥掩码：sk-…0424；过短时不暴露任何字符
pub fn mask_key(key: &str) -> String {
    let chars: Vec<char> = key.chars().collect();
    if chars.len() < 8 {
        return "已保存".into();
    }
    let head: String = chars[..3].iter().collect();
    let tail: String = chars[chars.len() - 4..].iter().collect();
    format!("{}…{}", head, tail)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encrypt_decrypt_roundtrip() {
        let secret = "sk-abc123-你好-🔑";
        let enc = encrypt(secret).unwrap();
        assert!(!enc.is_empty());
        assert!(!enc.contains(secret));
        assert_eq!(decrypt(&enc).unwrap(), secret);
    }

    #[test]
    fn decrypt_garbage_fails() {
        assert!(decrypt("zz").is_err());
        assert!(decrypt("").is_err());
    }

    #[test]
    fn hex_decode_odd_length() {
        assert!(decrypt("abc").is_err());
    }

    #[test]
    fn mask_hides_middle() {
        assert_eq!(mask_key("sk-abcdefgh0424"), "sk-…0424");
        assert_eq!(mask_key("short"), "已保存");
    }
}