use crate::db::Database;
#[cfg(target_os = "windows")]
use crate::models::{
    FontMigrationItemResult, FontMigrationRegistryRef, MigratableFontItem, MigrationDriveOption,
};
use crate::models::{
    FontMigrationBatchSummary, FontMigrationReport, FontMigrationRequest,
    FontMigrationRollbackReport, FontMigrationScanReport, MigrationTargetValidation,
    TaskProgressEvent,
};
use std::sync::atomic::AtomicBool;

/// Well-known Windows TrustedInstaller SID (locale-independent).
#[cfg(target_os = "windows")]
const TRUSTED_INSTALLER_SID: &str =
    "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464";

/// Well-known NT AUTHORITY\SYSTEM SID (locale-independent).
#[cfg(target_os = "windows")]
const LOCAL_SYSTEM_SID: &str = "S-1-5-18";

/// Hardcoded safety net for core Windows UI & system fallback font files
/// (protects even modified/debloated Windows installs where NTFS ownership was changed).
const CORE_WINDOWS_FONT_EXACT: &[&str] = &[
    "marlett.ttf",
    "segmdl2.ttf",
    "segoeicons.ttf",
    "seguisym.ttf",
    "seguiemj.ttf",
    "micross.ttf",
    "lucon.ttf",
    "l_10646.ttf",
    "symbol.ttf",
    "webdings.ttf",
    "wingding.ttf",
    "sansserifcollection.ttf",
    "sylfaen.ttf",
    "himalaya.ttf",
    "javatext.ttf",
    "monbaiti.ttf",
    "mvboli.ttf",
    "msyi.ttf",
    "impact.ttf",
    "inkfree.ttf",
    "gabriola.ttf",
    "framd.ttf",
    "framdit.ttf",
    "simfang.ttf",
    "simhei.ttf",
    "simkai.ttf",
    "msgothic.ttc",
    "msmincho.ttc",
    "holomdl2.ttf",
    "bahnschrift.ttf",
];

const CORE_WINDOWS_FONT_PREFIXES: &[&str] = &[
    "segoe",
    "segui",
    "arial",
    "calibri",
    "cambria",
    "candara",
    "cascadia",
    "comic",
    "consola",
    "constan",
    "corbel",
    "cour",
    "deng",
    "ebrima",
    "gadugi",
    "georgia",
    "leela",
    "malgun",
    "meiryo",
    "mingliu",
    "mmrtext",
    "msjh",
    "msyh",
    "nirmala",
    "ntailu",
    "pala",
    "phagspa",
    "simsun",
    "sitka",
    "tahoma",
    "times",
    "trebuc",
    "verdana",
    "yugoth",
];

pub fn is_builtin_core_windows_font_name(file_name: &str) -> bool {
    let lower = file_name.trim().to_ascii_lowercase();
    if lower.ends_with(".fon") || lower.ends_with(".fnt") {
        return true;
    }
    if CORE_WINDOWS_FONT_EXACT.contains(&lower.as_str()) {
        return true;
    }
    CORE_WINDOWS_FONT_PREFIXES
        .iter()
        .any(|prefix| lower.starts_with(prefix))
}

pub fn is_cloud_sync_path(path: &str) -> bool {
    let norm = path.replace('\\', "/").to_ascii_lowercase();
    let markers = [
        "/onedrive",
        "/dropbox",
        "/iclouddrive",
        "/icloud drive",
        "/google drive",
        "/googledrive",
        "/baidunetdisk",
        "/nutstore",
        "/坚果云",
        "/百度网盘",
        "/夸克网盘",
        "/阿里云盘",
    ];
    markers.iter().any(|m| norm.contains(m))
}

/// Entrypoint invoked from `main.rs` when ShibaFont is launched as an elevated single-shot
/// worker (`--elevated-migrate <job.json>` or `--elevated-rollback <job.json>`).
/// Returns `Some(exit_code)` if an elevated worker CLI flag was handled (caller must exit).
pub fn maybe_run_elevated_worker_from_args() -> Option<i32> {
    #[cfg(target_os = "windows")]
    {
        win_impl::maybe_run_elevated_worker_from_args()
    }
    #[cfg(not(target_os = "windows"))]
    {
        None
    }
}

pub fn scan_migratable_fonts(db: &Database) -> Result<FontMigrationScanReport, String> {
    #[cfg(target_os = "windows")]
    {
        win_impl::scan_migratable_fonts(db)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = db;
        Ok(FontMigrationScanReport {
            supported: false,
            system_drive: String::new(),
            default_target_dir: String::new(),
            available_drives: Vec::new(),
            recommended_count: 0,
            recommended_bytes: 0,
            caution_count: 0,
            caution_bytes: 0,
            protected_count: 0,
            protected_bytes: 0,
            existing_shortcut_count: 0,
            pending_cleanup_count: 0,
            items: Vec::new(),
        })
    }
}

pub fn validate_target_dir(
    target_dir: &str,
    required_bytes: u64,
    allow_system_drive: bool,
) -> MigrationTargetValidation {
    #[cfg(target_os = "windows")]
    {
        win_impl::validate_target_dir(target_dir, required_bytes, allow_system_drive)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (target_dir, required_bytes, allow_system_drive);
        MigrationTargetValidation {
            ok: false,
            normalized_path: String::new(),
            drive_type: "unknown".to_string(),
            is_system_drive: false,
            is_cloud_sync_dir: false,
            free_bytes: 0,
            required_bytes,
            warnings: Vec::new(),
            errors: vec!["C 盘字体瘦身迁移功能仅适用于 Windows 系统".to_string()],
        }
    }
}

pub fn execute_migration<F>(
    db: &Database,
    req: FontMigrationRequest,
    cancel: &AtomicBool,
    on_progress: F,
) -> Result<FontMigrationReport, String>
where
    F: Fn(TaskProgressEvent) + Sync,
{
    #[cfg(target_os = "windows")]
    {
        win_impl::execute_migration(db, req, cancel, on_progress)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (db, req, cancel, on_progress);
        Err("C 盘字体瘦身迁移功能仅适用于 Windows 系统".to_string())
    }
}

pub fn list_batches(db: &Database) -> Result<Vec<FontMigrationBatchSummary>, String> {
    db.list_migration_batches()
}

pub fn rollback_batch<F>(
    db: &Database,
    batch_id: &str,
    on_progress: F,
) -> Result<FontMigrationRollbackReport, String>
where
    F: Fn(TaskProgressEvent),
{
    #[cfg(target_os = "windows")]
    {
        win_impl::rollback_batch(db, batch_id, on_progress)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (db, batch_id, on_progress);
        Err("字体迁移回滚功能仅适用于 Windows 系统".to_string())
    }
}

#[cfg(target_os = "windows")]
mod win_impl {
    use super::*;
    use crate::activator::{
        activate_os_font_no_broadcast, broadcast_font_change_public,
        deactivate_os_font_no_broadcast, ensure_dir_font_read_acl, read_windows_font_registry,
        resolve_windows_registry_font_path, windows_fonts_dir, windows_user_fonts_dir,
        WindowsFontRegistryBatch,
    };
    use crate::db::{normalize_dir_path_key, path_is_same_or_under_dir};
    use crate::scanner::is_supported_font_path;
    use chrono::{DateTime, Local};
    use serde::{Deserialize, Serialize};
    use sha2::{Digest, Sha256};
    use std::collections::{HashMap, HashSet};
    use std::ffi::OsStr;
    use std::fs;
    use std::io::{Read, Write};
    use std::os::windows::ffi::OsStrExt;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use std::sync::Mutex;
    use std::time::{Duration, Instant, SystemTime};
    use ttf_parser::{name_id, Face, PlatformId};

    fn to_wide_null(s: &OsStr) -> Vec<u16> {
        s.encode_wide().chain(std::iter::once(0)).collect()
    }

    fn system_drive_letter() -> String {
        if let Ok(sd) = std::env::var("SystemDrive") {
            let trimmed = sd.trim();
            if trimmed.len() >= 2 && trimmed.as_bytes()[1] == b':' {
                return trimmed[..2].to_ascii_uppercase();
            }
        }
        "C:".to_string()
    }

    fn extract_drive_letter(path: &str) -> Option<String> {
        let trimmed = path.trim();
        let cleaned = trimmed
            .strip_prefix(r"\\?\")
            .or_else(|| trimmed.strip_prefix("//?/"))
            .unwrap_or(trimmed);
        let bytes = cleaned.as_bytes();
        if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
            Some(format!("{}:", (bytes[0] as char).to_ascii_uppercase()))
        } else {
            None
        }
    }

    fn drive_type_string(root_path: &str) -> String {
        use windows_sys::Win32::Storage::FileSystem::GetDriveTypeW;
        let wide = to_wide_null(OsStr::new(root_path));
        match unsafe { GetDriveTypeW(wide.as_ptr()) } {
            2 => "removable".to_string(),
            3 => "fixed".to_string(),
            4 => "remote".to_string(),
            5 => "cdrom".to_string(),
            6 => "ramdisk".to_string(),
            _ => "unknown".to_string(),
        }
    }

    fn drive_space(root_path: &str) -> Option<(u64, u64)> {
        use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
        let wide = to_wide_null(OsStr::new(root_path));
        let mut free_avail: u64 = 0;
        let mut total_bytes: u64 = 0;
        let mut total_free: u64 = 0;
        let ok = unsafe {
            GetDiskFreeSpaceExW(
                wide.as_ptr(),
                &mut free_avail,
                &mut total_bytes,
                &mut total_free,
            )
        };
        if ok != 0 {
            Some((free_avail, total_bytes))
        } else {
            None
        }
    }

    fn list_available_fixed_drives() -> Vec<MigrationDriveOption> {
        use windows_sys::Win32::Storage::FileSystem::GetLogicalDrives;
        let sys_drive = system_drive_letter();
        let mask = unsafe { GetLogicalDrives() };
        let mut drives = Vec::new();
        for bit in 0..26u32 {
            if (mask & (1 << bit)) == 0 {
                continue;
            }
            let letter = (b'A' + bit as u8) as char;
            let dl = format!("{}:", letter);
            let root = format!("{}\\", dl);
            if drive_type_string(&root) != "fixed" {
                continue;
            }
            let Some((free_bytes, total_bytes)) = drive_space(&root) else {
                continue;
            };
            let is_sys = dl.eq_ignore_ascii_case(&sys_drive);
            drives.push(MigrationDriveOption {
                drive_letter: dl.clone(),
                suggested_path: format!("{}\\Fonts", dl),
                free_bytes,
                total_bytes,
                is_system_drive: is_sys,
            });
        }
        // Prefer non-system fixed drives with the largest free space first.
        drives.sort_by(|a, b| {
            a.is_system_drive
                .cmp(&b.is_system_drive)
                .then_with(|| b.free_bytes.cmp(&a.free_bytes))
        });
        drives
    }

    fn pick_default_target_dir(
        saved_dir: &str,
        drives: &[MigrationDriveOption],
    ) -> String {
        let trimmed = saved_dir.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
        if let Some(best) = drives.iter().find(|d| !d.is_system_drive) {
            return best.suggested_path.clone();
        }
        drives
            .first()
            .map(|d| d.suggested_path.clone())
            .unwrap_or_else(|| r"D:\Fonts".to_string())
    }

    /// Reads NTFS Owner SID string + human-readable `DOMAIN\Name`.
    fn inspect_ntfs_owner(path: &Path) -> (String, String) {
        use windows_sys::Win32::Foundation::{ERROR_SUCCESS, LocalFree};
        use windows_sys::Win32::Security::Authorization::{
            ConvertSidToStringSidW, GetNamedSecurityInfoW, SE_FILE_OBJECT,
        };
        use windows_sys::Win32::Security::{
            LookupAccountSidW, OWNER_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR, PSID,
        };

        let wide_path = to_wide_null(path.as_os_str());
        let mut owner_sid: PSID = std::ptr::null_mut();
        let mut sd: PSECURITY_DESCRIPTOR = std::ptr::null_mut();
        let ret = unsafe {
            GetNamedSecurityInfoW(
                wide_path.as_ptr(),
                SE_FILE_OBJECT,
                OWNER_SECURITY_INFORMATION,
                &mut owner_sid,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                &mut sd,
            )
        };
        if ret != ERROR_SUCCESS || owner_sid.is_null() {
            if !sd.is_null() {
                unsafe {
                    LocalFree(sd);
                }
            }
            return (String::new(), "Unknown".to_string());
        }

        let mut sid_str = String::new();
        let mut sid_ptr: *mut u16 = std::ptr::null_mut();
        unsafe {
            if ConvertSidToStringSidW(owner_sid, &mut sid_ptr) != 0 && !sid_ptr.is_null() {
                let mut len = 0usize;
                while *sid_ptr.add(len) != 0 {
                    len += 1;
                }
                sid_str = String::from_utf16_lossy(std::slice::from_raw_parts(sid_ptr, len));
                LocalFree(sid_ptr as *mut _);
            }
        }

        let mut name_buf = vec![0u16; 256];
        let mut domain_buf = vec![0u16; 256];
        let mut name_len = name_buf.len() as u32;
        let mut domain_len = domain_buf.len() as u32;
        let mut sid_use = 0i32;
        let ok = unsafe {
            LookupAccountSidW(
                std::ptr::null(),
                owner_sid,
                name_buf.as_mut_ptr(),
                &mut name_len,
                domain_buf.as_mut_ptr(),
                &mut domain_len,
                &mut sid_use,
            )
        };
        let display = if ok != 0 {
            let name = String::from_utf16_lossy(&name_buf[..name_len as usize]);
            let domain = String::from_utf16_lossy(&domain_buf[..domain_len as usize]);
            if domain.is_empty() {
                name
            } else {
                format!("{}\\{}", domain, name)
            }
        } else if !sid_str.is_empty() {
            sid_str.clone()
        } else {
            "Unknown".to_string()
        };

        if !sd.is_null() {
            unsafe {
                LocalFree(sd);
            }
        }
        (sid_str, display)
    }

    /// Returns `(hardlink_count, has_winsxs_hardlink)`.
    fn inspect_hardlinks(path: &Path) -> (u32, bool) {
        use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
        use windows_sys::Win32::Storage::FileSystem::{
            CreateFileW, FindClose, FindFirstFileNameW, FindNextFileNameW,
            GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION, FILE_ATTRIBUTE_NORMAL,
            FILE_FLAG_BACKUP_SEMANTICS, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE,
            OPEN_EXISTING,
        };

        let wide = to_wide_null(path.as_os_str());
        let handle = unsafe {
            CreateFileW(
                wide.as_ptr(),
                0, // query attributes/link count only (no read access needed!)
                FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                std::ptr::null(),
                OPEN_EXISTING,
                FILE_ATTRIBUTE_NORMAL | FILE_FLAG_BACKUP_SEMANTICS,
                std::ptr::null_mut(),
            )
        };
        if handle == INVALID_HANDLE_VALUE {
            return (1, false);
        }
        let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
        let ok = unsafe { GetFileInformationByHandle(handle, &mut info) };
        unsafe {
            CloseHandle(handle);
        }
        let link_count = if ok != 0 {
            info.nNumberOfLinks.max(1)
        } else {
            1
        };
        if link_count <= 1 {
            return (link_count, false);
        }

        let mut has_winsxs = false;
        let mut buf = vec![0u16; 1024];
        let mut buf_len = buf.len() as u32;
        let find_h = unsafe { FindFirstFileNameW(wide.as_ptr(), 0, &mut buf_len, buf.as_mut_ptr()) };
        if find_h != INVALID_HANDLE_VALUE {
            loop {
                let s = {
                    let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
                    String::from_utf16_lossy(&buf[..end]).to_ascii_lowercase()
                };
                if s.contains("\\winsxs\\") {
                    has_winsxs = true;
                    break;
                }
                buf.fill(0);
                buf_len = buf.len() as u32;
                let next_ok = unsafe { FindNextFileNameW(find_h, &mut buf_len, buf.as_mut_ptr()) };
                if next_ok == 0 {
                    break;
                }
            }
            unsafe {
                FindClose(find_h);
            }
        }
        (link_count, has_winsxs)
    }

    /// Reads `FontLink\SystemLink` filenames and `FontSubstitutes` font names dynamically
    /// from HKLM so we never migrate any font that Windows UI/fallback depends on.
    fn read_windows_system_font_dependencies() -> (HashSet<String>, HashSet<String>) {
        use windows_sys::Win32::Foundation::{ERROR_NO_MORE_ITEMS, ERROR_SUCCESS};
        use windows_sys::Win32::System::Registry::{
            RegCloseKey, RegEnumValueW, RegOpenKeyExW, HKEY, HKEY_LOCAL_MACHINE, KEY_READ,
            REG_MULTI_SZ, REG_SZ,
        };

        let mut linked_files: HashSet<String> = HashSet::new();
        let mut substitute_names: HashSet<String> = HashSet::new();

        // 1. FontLink\SystemLink (REG_MULTI_SZ: "MSYH.TTC,Microsoft YaHei UI" ...)
        let subkey = to_wide_null(OsStr::new(
            r"SOFTWARE\Microsoft\Windows NT\CurrentVersion\FontLink\SystemLink",
        ));
        let mut hkey: HKEY = std::ptr::null_mut();
        if unsafe { RegOpenKeyExW(HKEY_LOCAL_MACHINE, subkey.as_ptr(), 0, KEY_READ, &mut hkey) }
            == ERROR_SUCCESS
        {
            let mut idx = 0u32;
            let mut name_buf = vec![0u16; 512];
            let mut data_buf = vec![0u8; 16384];
            loop {
                let mut name_len = name_buf.len() as u32;
                let mut data_len = data_buf.len() as u32;
                let mut reg_type = 0u32;
                let ret = unsafe {
                    RegEnumValueW(
                        hkey,
                        idx,
                        name_buf.as_mut_ptr(),
                        &mut name_len,
                        std::ptr::null_mut(),
                        &mut reg_type,
                        data_buf.as_mut_ptr(),
                        &mut data_len,
                    )
                };
                if ret == ERROR_NO_MORE_ITEMS {
                    break;
                }
                idx += 1;
                if ret != ERROR_SUCCESS {
                    continue;
                }
                let key_font_name = String::from_utf16_lossy(&name_buf[..name_len as usize])
                    .trim()
                    .to_ascii_lowercase();
                if !key_font_name.is_empty() {
                    substitute_names.insert(key_font_name);
                }
                if reg_type == REG_MULTI_SZ || reg_type == REG_SZ {
                    let u16_len = (data_len as usize) / 2;
                    let mut wide = Vec::with_capacity(u16_len);
                    for chunk in data_buf[..u16_len * 2].chunks_exact(2) {
                        wide.push(u16::from_le_bytes([chunk[0], chunk[1]]));
                    }
                    for part in wide.split(|&c| c == 0) {
                        if part.is_empty() {
                            continue;
                        }
                        let entry = String::from_utf16_lossy(part);
                        if let Some(fname) = entry.split(',').next() {
                            let clean = fname.trim().to_ascii_lowercase();
                            if !clean.is_empty() {
                                linked_files.insert(clean);
                            }
                        }
                    }
                }
            }
            unsafe {
                RegCloseKey(hkey);
            }
        }

        // 2. FontSubstitutes (REG_SZ: "MS Shell Dlg" = "Microsoft Sans Serif")
        let subkey2 = to_wide_null(OsStr::new(
            r"SOFTWARE\Microsoft\Windows NT\CurrentVersion\FontSubstitutes",
        ));
        let mut hkey2: HKEY = std::ptr::null_mut();
        if unsafe { RegOpenKeyExW(HKEY_LOCAL_MACHINE, subkey2.as_ptr(), 0, KEY_READ, &mut hkey2) }
            == ERROR_SUCCESS
        {
            let mut idx = 0u32;
            let mut name_buf = vec![0u16; 512];
            let mut data_buf = vec![0u8; 2048];
            loop {
                let mut name_len = name_buf.len() as u32;
                let mut data_len = data_buf.len() as u32;
                let mut reg_type = 0u32;
                let ret = unsafe {
                    RegEnumValueW(
                        hkey2,
                        idx,
                        name_buf.as_mut_ptr(),
                        &mut name_len,
                        std::ptr::null_mut(),
                        &mut reg_type,
                        data_buf.as_mut_ptr(),
                        &mut data_len,
                    )
                };
                if ret == ERROR_NO_MORE_ITEMS {
                    break;
                }
                idx += 1;
                if ret != ERROR_SUCCESS || reg_type != REG_SZ {
                    continue;
                }
                let u16_len = (data_len as usize) / 2;
                let mut wide = Vec::with_capacity(u16_len);
                for chunk in data_buf[..u16_len * 2].chunks_exact(2) {
                    wide.push(u16::from_le_bytes([chunk[0], chunk[1]]));
                }
                while wide.last() == Some(&0) {
                    wide.pop();
                }
                let val = String::from_utf16_lossy(&wide);
                if let Some(target_face) = val.split(',').next() {
                    let clean = target_face.trim().to_ascii_lowercase();
                    if !clean.is_empty() {
                        substitute_names.insert(clean);
                    }
                }
            }
            unsafe {
                RegCloseKey(hkey2);
            }
        }

        (linked_files, substitute_names)
    }

    fn clean_registry_font_label(reg_name: &str) -> String {
        let mut s = reg_name.trim().to_string();
        for suffix in [
            "(TrueType)",
            "(OpenType)",
            "(All res)",
            "(TrueType Collection)",
        ] {
            if let Some(stripped) = s.strip_suffix(suffix) {
                s = stripped.trim().to_string();
            }
        }
        s
    }

    fn quick_extract_font_name(path: &Path) -> Option<(String, String, String)> {
        // Fast path: only read small-to-medium files when not already in DB.
        let meta = fs::metadata(path).ok()?;
        if meta.len() == 0 || meta.len() > 48 * 1024 * 1024 {
            return None;
        }
        let bytes = fs::read(path).ok()?;
        let face = Face::parse(&bytes, 0).ok()?;
        let mut family_zh: Option<String> = None;
        let mut family_en: Option<String> = None;
        let mut subfamily: Option<String> = None;
        for name in face.names() {
            if !name.is_unicode() {
                continue;
            }
            let Some(val) = name.to_string() else {
                continue;
            };
            let clean = val.trim().to_string();
            if clean.is_empty() {
                continue;
            }
            let is_zh = matches!(name.language_id, 0x0804 | 0x0404 | 0x0C04 | 0x1004);
            let is_en = name.language_id == 0x0409
                || (name.platform_id == PlatformId::Macintosh && name.language_id == 0);
            match name.name_id {
                name_id::TYPOGRAPHIC_FAMILY | name_id::FAMILY => {
                    if is_zh && family_zh.is_none() {
                        family_zh = Some(clean);
                    } else if is_en && family_en.is_none() {
                        family_en = Some(clean);
                    }
                }
                name_id::TYPOGRAPHIC_SUBFAMILY | name_id::SUBFAMILY => {
                    if subfamily.is_none() || is_en {
                        subfamily = Some(clean);
                    }
                }
                _ => {}
            }
        }
        let en = family_en.clone().unwrap_or_default();
        let display = family_zh.or(family_en)?;
        let family_en_out = if en.is_empty() { display.clone() } else { en };
        Some((
            display,
            family_en_out,
            subfamily.unwrap_or_else(|| "Regular".to_string()),
        ))
    }

    fn format_created_timestamp(meta: &fs::Metadata) -> (Option<i64>, String) {
        let sys_time = meta.created().or_else(|_| meta.modified()).ok();
        let Some(st) = sys_time else {
            return (None, String::new());
        };
        let ts = st
            .duration_since(SystemTime::UNIX_EPOCH)
            .ok()
            .map(|d| d.as_secs() as i64);
        let dt: DateTime<Local> = st.into();
        (ts, dt.format("%Y-%m-%d").to_string())
    }

    fn classify_font_risk(
        file_path: &Path,
        file_name: &str,
        source_scope: &str,
        display_name: &str,
        family_en: &str,
        reg_entries: &[FontMigrationRegistryRef],
        linked_files: &HashSet<String>,
        substitute_names: &HashSet<String>,
    ) -> (String, String, String, u32) {
        let norm_path = file_path.to_string_lossy().to_ascii_lowercase();
        let (owner_sid, owner_display) = inspect_ntfs_owner(file_path);
        let (hardlink_count, has_winsxs) = inspect_hardlinks(file_path);

        // Layer 5: WindowsApps / Store packages
        if norm_path.contains("\\windowsapps\\") {
            return (
                "protected".to_string(),
                "windows_apps".to_string(),
                owner_display,
                hardlink_count,
            );
        }

        // Layer 1: TrustedInstaller owner (100% OS-managed CBS / language pack font)
        if owner_sid.eq_ignore_ascii_case(TRUSTED_INSTALLER_SID)
            || owner_display.to_ascii_lowercase().contains("trustedinstaller")
        {
            return (
                "protected".to_string(),
                "trusted_installer".to_string(),
                owner_display,
                hardlink_count,
            );
        }

        // Layer 2: WinSxS hardlink (deleting saves 0 bytes on C: and harms CBS integrity)
        if has_winsxs || (source_scope == "system_fonts" && hardlink_count >= 2) {
            return (
                "protected".to_string(),
                "winsxs_hardlink".to_string(),
                owner_display,
                hardlink_count,
            );
        }

        // Layer 3: Dynamic registry dependency (FontLink\SystemLink & FontSubstitutes)
        let fname_lower = file_name.to_ascii_lowercase();
        let reg_label_hits_sub = reg_entries.iter().any(|r| {
            let lbl = clean_registry_font_label(&r.value_name).to_ascii_lowercase();
            substitute_names.contains(&lbl)
        });
        if linked_files.contains(&fname_lower)
            || substitute_names.contains(&display_name.to_ascii_lowercase())
            || substitute_names.contains(&family_en.to_ascii_lowercase())
            || reg_label_hits_sub
        {
            return (
                "protected".to_string(),
                "font_link_dependency".to_string(),
                owner_display,
                hardlink_count,
            );
        }

        // Layer 4: Hardcoded core Windows font safety net
        if source_scope == "system_fonts" && is_builtin_core_windows_font_name(file_name) {
            return (
                "protected".to_string(),
                "builtin_core_font".to_string(),
                owner_display,
                hardlink_count,
            );
        }

        // User-profile fonts directory (%LOCALAPPDATA%\Microsoft\Windows\Fonts): safest, no UAC
        if source_scope == "user_fonts" {
            return (
                "recommended".to_string(),
                "user_dir".to_string(),
                owner_display,
                hardlink_count,
            );
        }

        // Caution tier: C:\Windows\Fonts owned by NT AUTHORITY\SYSTEM (often Office/CAD/MSI installers)
        if owner_sid.eq_ignore_ascii_case(LOCAL_SYSTEM_SID)
            || owner_display.eq_ignore_ascii_case(r"NT AUTHORITY\SYSTEM")
        {
            return (
                "caution".to_string(),
                "system_service_installer".to_string(),
                owner_display,
                hardlink_count,
            );
        }

        // Remaining files in C:\Windows\Fonts (typically BUILTIN\Administrators / user all-users installs)
        (
            "recommended".to_string(),
            "admin_installed".to_string(),
            owner_display,
            hardlink_count,
        )
    }

    pub fn scan_migratable_fonts(db: &Database) -> Result<FontMigrationScanReport, String> {
        let sys_drive = system_drive_letter();
        let drives = list_available_fixed_drives();
        let settings = db.load_settings();
        let default_target_dir =
            pick_default_target_dir(&settings.windows_migration_target_dir, &drives);

        let win_fonts = windows_fonts_dir();
        let user_fonts = windows_user_fonts_dir();
        let win_fonts_norm = normalize_dir_path_key(&win_fonts.to_string_lossy());
        let user_fonts_norm = user_fonts
            .as_ref()
            .map(|d| normalize_dir_path_key(&d.to_string_lossy()));

        // Build bidirectional map: normalized resolved path -> all registry entries pointing to it
        let mut reg_map: HashMap<String, Vec<FontMigrationRegistryRef>> = HashMap::new();
        let mut external_shortcut_paths: HashSet<String> = HashSet::new();

        for (hive_is_hklm, hive_label) in [(true, "HKLM"), (false, "HKCU")] {
            for (val_name, raw_val) in read_windows_font_registry(hive_is_hklm) {
                let resolved = resolve_windows_registry_font_path(hive_is_hklm, &raw_val);
                let norm = normalize_dir_path_key(&resolved.to_string_lossy());
                let in_win = norm.starts_with(&format!("{}/", win_fonts_norm));
                let in_user = user_fonts_norm
                    .as_ref()
                    .map(|u| norm.starts_with(&format!("{}/", u)))
                    .unwrap_or(false);
                if !in_win && !in_user && resolved.is_file() {
                    external_shortcut_paths.insert(norm.clone());
                }
                reg_map.entry(norm).or_default().push(FontMigrationRegistryRef {
                    hive: hive_label.to_string(),
                    value_name: val_name,
                    raw_value: raw_val,
                });
            }
        }

        let (linked_files, substitute_names) = read_windows_system_font_dependencies();
        let db_meta = db.font_preview_meta_by_path();

        let mut scan_roots: Vec<(PathBuf, &str)> = Vec::new();
        if let Some(uf) = user_fonts {
            if uf.is_dir() {
                scan_roots.push((uf, "user_fonts"));
            }
        }
        if win_fonts.is_dir() {
            scan_roots.push((win_fonts, "system_fonts"));
        }

        let mut items: Vec<MigratableFontItem> = Vec::new();
        let mut seen_paths: HashSet<String> = HashSet::new();

        for (dir, scope) in scan_roots {
            let Ok(entries) = fs::read_dir(&dir) else {
                continue;
            };
            for entry in entries.flatten() {
                let p = entry.path();
                if !p.is_file() {
                    continue;
                }
                let file_name = p
                    .file_name()
                    .and_then(|s| s.to_str())
                    .unwrap_or("")
                    .to_string();
                if file_name.is_empty() {
                    continue;
                }
                let ext = p
                    .extension()
                    .and_then(|s| s.to_str())
                    .unwrap_or("")
                    .to_ascii_lowercase();
                if !is_supported_font_path(&p) && ext != "fon" {
                    continue;
                }
                let file_path = p.to_string_lossy().to_string();
                let norm = normalize_dir_path_key(&file_path);
                if !seen_paths.insert(norm.clone()) {
                    continue;
                }
                let Ok(meta) = fs::metadata(&p) else {
                    continue;
                };
                let file_size = meta.len() as i64;
                let (created_at, created_date) = format_created_timestamp(&meta);
                let reg_entries = reg_map.get(&norm).cloned().unwrap_or_default();
                let is_orphan = reg_entries.is_empty();

                let (display_name, family_en, subfamily, file_sha256) =
                    if let Some((dn, fe, sub, sha)) = db_meta.get(&norm) {
                        (dn.clone(), fe.clone(), sub.clone(), sha.clone())
                    } else if let Some(first_reg) = reg_entries.first() {
                        let lbl = clean_registry_font_label(&first_reg.value_name);
                        (lbl.clone(), lbl, "Regular".to_string(), String::new())
                    } else if let Some((dn, fe, sub)) = quick_extract_font_name(&p) {
                        (dn, fe, sub, String::new())
                    } else {
                        let stem = p
                            .file_stem()
                            .and_then(|s| s.to_str())
                            .unwrap_or(&file_name)
                            .to_string();
                        (stem.clone(), stem, "Regular".to_string(), String::new())
                    };

                let (risk_level, risk_reason, owner, hardlink_count) = classify_font_risk(
                    &p,
                    &file_name,
                    scope,
                    &display_name,
                    &family_en,
                    &reg_entries,
                    &linked_files,
                    &substitute_names,
                );

                let default_selected = risk_level == "recommended";
                let requires_uac = scope == "system_fonts";

                items.push(MigratableFontItem {
                    file_path,
                    file_name,
                    display_name,
                    family_en,
                    subfamily,
                    file_ext: ext,
                    file_size,
                    file_sha256,
                    source_scope: scope.to_string(),
                    risk_level,
                    risk_reason,
                    owner,
                    hardlink_count,
                    created_at,
                    created_date,
                    registry_entries: reg_entries,
                    is_orphan,
                    requires_uac,
                    default_selected,
                });
            }
        }

        // Sort: recommended first, then caution, then protected; within each group largest first.
        let risk_rank = |r: &str| match r {
            "recommended" => 0,
            "caution" => 1,
            _ => 2,
        };
        items.sort_by(|a, b| {
            risk_rank(&a.risk_level)
                .cmp(&risk_rank(&b.risk_level))
                .then_with(|| b.file_size.cmp(&a.file_size))
                .then_with(|| a.display_name.to_lowercase().cmp(&b.display_name.to_lowercase()))
        });

        let mut recommended_count = 0usize;
        let mut recommended_bytes = 0i64;
        let mut caution_count = 0usize;
        let mut caution_bytes = 0i64;
        let mut protected_count = 0usize;
        let mut protected_bytes = 0i64;
        for it in &items {
            match it.risk_level.as_str() {
                "recommended" => {
                    recommended_count += 1;
                    recommended_bytes += it.file_size;
                }
                "caution" => {
                    caution_count += 1;
                    caution_bytes += it.file_size;
                }
                _ => {
                    protected_count += 1;
                    protected_bytes += it.file_size;
                }
            }
        }

        Ok(FontMigrationScanReport {
            supported: true,
            system_drive: sys_drive,
            default_target_dir,
            available_drives: drives,
            recommended_count,
            recommended_bytes,
            caution_count,
            caution_bytes,
            protected_count,
            protected_bytes,
            existing_shortcut_count: external_shortcut_paths.len(),
            pending_cleanup_count: db.count_pending_cleanups(),
            items,
        })
    }

    pub fn validate_target_dir(
        target_dir: &str,
        required_bytes: u64,
        allow_system_drive: bool,
    ) -> MigrationTargetValidation {
        let trimmed = target_dir.trim();
        let mut errors = Vec::new();
        let mut warnings = Vec::new();

        if trimmed.is_empty() {
            return MigrationTargetValidation {
                ok: false,
                normalized_path: String::new(),
                drive_type: "unknown".to_string(),
                is_system_drive: false,
                is_cloud_sync_dir: false,
                free_bytes: 0,
                required_bytes,
                warnings,
                errors: vec!["请选择一个有效的目标文件夹路径（例如 D:\\Fonts）".to_string()],
            };
        }

        if trimmed.starts_with(r"\\") || trimmed.starts_with("//") {
            return MigrationTargetValidation {
                ok: false,
                normalized_path: trimmed.to_string(),
                drive_type: "remote".to_string(),
                is_system_drive: false,
                is_cloud_sync_dir: false,
                free_bytes: 0,
                required_bytes,
                warnings,
                errors: vec![
                    "不支持将系统快捷方式字体迁移到网络共享/NAS 路径（断网会导致系统字体失效）"
                        .to_string(),
                ],
            };
        }

        let Some(drive) = extract_drive_letter(trimmed) else {
            return MigrationTargetValidation {
                ok: false,
                normalized_path: trimmed.to_string(),
                drive_type: "unknown".to_string(),
                is_system_drive: false,
                is_cloud_sync_dir: false,
                free_bytes: 0,
                required_bytes,
                warnings,
                errors: vec!["请输入完整的本地磁盘绝对路径（例如 D:\\Fonts）".to_string()],
            };
        };

        let root = format!("{}\\", drive);
        let drive_type = drive_type_string(&root);
        let sys_drive = system_drive_letter();
        let is_system_drive = drive.eq_ignore_ascii_case(&sys_drive);
        let is_cloud = is_cloud_sync_path(trimmed);

        match drive_type.as_str() {
            "removable" => {
                errors.push(
                    "目标位于可移动磁盘（U 盘/移动硬盘），拔出后会导致所有快捷方式字体失效，请改用本机固定硬盘"
                        .to_string(),
                );
            }
            "remote" => {
                errors.push(
                    "目标位于网络映射驱动器，断网或重启时会导致系统加载字体卡顿与缺字，请改用本机固定硬盘"
                        .to_string(),
                );
            }
            "cdrom" => {
                errors.push("目标位于只读光驱，无法写入字体文件".to_string());
            }
            "unknown" => {
                errors.push(format!("磁盘 {} 不存在或无法访问", drive));
            }
            _ => {}
        }

        // Prevent targeting C:\Windows or %LOCALAPPDATA%\Microsoft\Windows\Fonts
        let win_dir = std::env::var("WINDIR").unwrap_or_else(|_| r"C:\Windows".to_string());
        if path_is_same_or_under_dir(trimmed, &win_dir) {
            errors.push("不能将目标文件夹设置在 Windows 系统目录内".to_string());
        }
        if let Some(uf) = windows_user_fonts_dir() {
            if path_is_same_or_under_dir(trimmed, &uf.to_string_lossy()) {
                errors.push("不能将目标文件夹设置在系统用户字体目录内".to_string());
            }
        }

        if is_system_drive {
            if !allow_system_drive {
                errors.push(format!(
                    "当前目标仍在系统盘（{}），无法释放系统盘空间；建议选择 D:\\Fonts 等非系统盘，或勾选「允许在系统盘整理」",
                    sys_drive
                ));
            } else {
                warnings.push(format!(
                    "目标位于系统盘（{}），本次仅做目录整理与快捷方式化，不会释放系统盘空间",
                    sys_drive
                ));
            }
        }

        if is_cloud {
            warnings.push(
                "检测到目标目录可能位于网盘/OneDrive 同步目录内；若开启按需占位释放本地文件，可能导致系统字体失效"
                    .to_string(),
            );
        }

        let free_bytes = drive_space(&root).map(|(f, _)| f).unwrap_or(0);
        let safe_required = required_bytes
            .saturating_mul(12)
            .checked_div(10)
            .unwrap_or(required_bytes)
            .saturating_add(100 * 1024 * 1024);
        if required_bytes > 0 && free_bytes < safe_required {
            errors.push(format!(
                "磁盘 {} 可用空间不足（可用 {:.1} MB，建议至少预留 {:.1} MB）",
                drive,
                free_bytes as f64 / (1024.0 * 1024.0),
                safe_required as f64 / (1024.0 * 1024.0)
            ));
        }

        let normalized_path = trimmed
            .replace('/', "\\")
            .trim_end_matches('\\')
            .to_string();
        let normalized_path = if normalized_path.len() == 2 && normalized_path.ends_with(':') {
            format!("{}\\Fonts", normalized_path)
        } else {
            normalized_path
        };

        MigrationTargetValidation {
            ok: errors.is_empty(),
            normalized_path,
            drive_type,
            is_system_drive,
            is_cloud_sync_dir: is_cloud,
            free_bytes,
            required_bytes,
            warnings,
            errors,
        }
    }

    fn is_current_process_elevated() -> bool {
        use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
        use windows_sys::Win32::Security::{
            GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY,
        };
        use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

        let mut token: HANDLE = std::ptr::null_mut();
        let ok = unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) };
        if ok == 0 || token.is_null() {
            return false;
        }
        let mut elev = TOKEN_ELEVATION { TokenIsElevated: 0 };
        let mut ret_len = 0u32;
        let ok2 = unsafe {
            GetTokenInformation(
                token,
                TokenElevation,
                &mut elev as *mut _ as *mut _,
                std::mem::size_of::<TOKEN_ELEVATION>() as u32,
                &mut ret_len,
            )
        };
        unsafe {
            CloseHandle(token);
        }
        ok2 != 0 && elev.TokenIsElevated != 0
    }

    const COPY_BUF_SIZE: usize = 512 * 1024;

    pub(super) fn sha256_file(path: &Path) -> Result<String, String> {
        let mut file =
            fs::File::open(path).map_err(|e| format!("读取文件失败 ({}): {}", path.display(), e))?;
        let mut hasher = Sha256::new();
        let mut buf = vec![0u8; COPY_BUF_SIZE];
        loop {
            let n = file
                .read(&mut buf)
                .map_err(|e| format!("计算文件校验失败 ({}): {}", path.display(), e))?;
            if n == 0 {
                break;
            }
            hasher.update(&buf[..n]);
        }
        Ok(hex::encode(hasher.finalize()))
    }

    /// Copies `src` to `dst` in a single streaming pass while computing the source SHA-256.
    /// Eliminates an extra full disk read of `src` when strict hash verification is enabled.
    pub(super) fn copy_file_with_sha256(src: &Path, dst: &Path) -> Result<(u64, String), String> {
        let mut reader =
            fs::File::open(src).map_err(|e| format!("读取源文件失败 ({}): {}", src.display(), e))?;
        let mut writer = fs::File::create(dst)
            .map_err(|e| format!("创建目标文件失败 ({}): {}", dst.display(), e))?;
        let mut hasher = Sha256::new();
        let mut buf = vec![0u8; COPY_BUF_SIZE];
        let mut total_written: u64 = 0;
        loop {
            let n = reader
                .read(&mut buf)
                .map_err(|e| format!("读取源文件失败 ({}): {}", src.display(), e))?;
            if n == 0 {
                break;
            }
            writer
                .write_all(&buf[..n])
                .map_err(|e| format!("写入目标文件失败 ({}): {}", dst.display(), e))?;
            hasher.update(&buf[..n]);
            total_written += n as u64;
        }
        writer
            .flush()
            .map_err(|e| format!("刷新目标文件缓冲失败 ({}): {}", dst.display(), e))?;
        Ok((total_written, hex::encode(hasher.finalize())))
    }

    fn schedule_delete_on_reboot(path: &Path) -> bool {
        use windows_sys::Win32::Storage::FileSystem::{MoveFileExW, MOVEFILE_DELAY_UNTIL_REBOOT};
        let wide = to_wide_null(path.as_os_str());
        unsafe { MoveFileExW(wide.as_ptr(), std::ptr::null(), MOVEFILE_DELAY_UNTIL_REBOOT) != 0 }
    }

    fn target_sub_dir(target_root: &Path, folder_layout: &str, source_scope: &str) -> PathBuf {
        if folder_layout == "by_source" {
            if source_scope == "user_fonts" {
                target_root.join("UserFonts")
            } else {
                target_root.join("SystemFonts")
            }
        } else {
            target_root.to_path_buf()
        }
    }

    /// Selects a destination path in `sub_dir`, reserving new paths across worker threads via
    /// `claimed_dests`. Avoids any SHA-256 hashing unless a same-name file with the exact same
    /// byte size already exists at the destination (in which case it hashes lazily to deduplicate).
    pub(super) fn choose_dest_path(
        sub_dir: &Path,
        file_name: &str,
        src: &Path,
        src_size: u64,
        src_sha_cache: &mut Option<String>,
        claimed_dests: &Mutex<HashSet<String>>,
    ) -> Result<(PathBuf, bool), String> {
        let stem = Path::new(file_name)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("font");
        let ext = Path::new(file_name)
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("ttf");

        for n in 1..=9999u32 {
            let candidate = if n == 1 {
                sub_dir.join(file_name)
            } else {
                sub_dir.join(format!("{}_{}.{}", stem, n, ext))
            };
            let key = normalize_dir_path_key(&candidate.to_string_lossy());

            let existing_on_disk = {
                let mut claimed = claimed_dests
                    .lock()
                    .map_err(|_| "目标路径锁异常".to_string())?;
                if claimed.contains(&key) {
                    continue;
                }
                if !candidate.exists() {
                    claimed.insert(key);
                    return Ok((candidate, false));
                }
                true
            };

            if existing_on_disk {
                // Fast reject: if byte size differs, contents cannot be identical — skip hashing.
                let same_size = fs::metadata(&candidate)
                    .map(|m| m.is_file() && m.len() == src_size)
                    .unwrap_or(false);
                if !same_size {
                    continue;
                }
                let src_sha = if let Some(ref cached) = src_sha_cache {
                    cached.clone()
                } else {
                    let computed = sha256_file(src)?;
                    *src_sha_cache = Some(computed.clone());
                    computed
                };
                if let Ok(existing_sha) = sha256_file(&candidate) {
                    if existing_sha.eq_ignore_ascii_case(&src_sha) {
                        return Ok((candidate, true));
                    }
                }
            }
        }
        Err(format!("目标目录同名冲突过多: {}", file_name))
    }

    #[derive(Debug, Clone, Serialize, Deserialize)]
    struct PlannedMigrationItem {
        file_path: String,
        file_name: String,
        display_name: String,
        file_size: i64,
        #[serde(default)]
        file_sha256: String,
        source_scope: String,
        registry_entries: Vec<FontMigrationRegistryRef>,
    }

    #[derive(Debug, Clone, Serialize, Deserialize)]
    struct WorkerProgress {
        current: usize,
        total: usize,
        current_item: String,
        phase: String,
    }

    #[derive(Debug, Clone, Serialize, Deserialize)]
    struct ElevatedMigrateJob {
        batch_id: String,
        target_dir: String,
        mode: String,
        folder_layout: String,
        #[serde(default)]
        verify_hash: bool,
        items: Vec<PlannedMigrationItem>,
        progress_path: String,
        cancel_path: String,
        result_path: String,
    }

    #[derive(Debug, Clone, Serialize, Deserialize)]
    struct ElevatedMigrateResult {
        acl_configured: bool,
        cancelled: bool,
        items: Vec<FontMigrationItemResult>,
        errors: Vec<String>,
    }

    #[derive(Debug, Clone, Serialize, Deserialize)]
    struct ElevatedRollbackJob {
        batch_id: String,
        mode: String,
        items: Vec<FontMigrationItemResult>,
        progress_path: String,
        result_path: String,
    }

    #[derive(Debug, Clone, Serialize, Deserialize)]
    struct ElevatedRollbackResult {
        restored_count: usize,
        failed_count: usize,
        skipped_count: usize,
        restored_pairs: Vec<(String, String)>, // (new_path, old_path)
        errors: Vec<String>,
    }

    fn execute_planned_items_local(
        items: &[PlannedMigrationItem],
        target_dir: &Path,
        mode: &str,
        folder_layout: &str,
        verify_hash: bool,
        is_elevated: bool,
        cancel_check: &(dyn Fn() -> bool + Sync),
        progress_cb: &(dyn Fn(usize, usize, &str) + Sync),
    ) -> ElevatedMigrateResult {
        if let Err(e) = fs::create_dir_all(target_dir) {
            return ElevatedMigrateResult {
                acl_configured: false,
                cancelled: false,
                items: Vec::new(),
                errors: vec![format!("创建目标目录失败: {}", e)],
            };
        }
        if folder_layout == "by_source" {
            for sub in ["UserFonts", "SystemFonts"] {
                let sub_path = target_dir.join(sub);
                if items.iter().any(|it| {
                    (sub == "UserFonts" && it.source_scope == "user_fonts")
                        || (sub == "SystemFonts" && it.source_scope != "user_fonts")
                }) {
                    if let Err(e) = fs::create_dir_all(&sub_path) {
                        return ElevatedMigrateResult {
                            acl_configured: false,
                            cancelled: false,
                            items: Vec::new(),
                            errors: vec![format!("创建目标子目录失败 ({}): {}", sub_path.display(), e)],
                        };
                    }
                }
            }
        }
        let acl_configured = ensure_dir_font_read_acl(target_dir).is_ok();

        let total = items.len();
        if total == 0 {
            return ElevatedMigrateResult {
                acl_configured,
                cancelled: false,
                items: Vec::new(),
                errors: Vec::new(),
            };
        }

        let worker_count = std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(4)
            .clamp(1, 4)
            .min(total);

        let next_idx = AtomicUsize::new(0);
        let completed_count = AtomicUsize::new(0);
        let cancelled = AtomicBool::new(false);
        let any_gdi_changed = AtomicBool::new(false);
        let claimed_dests = Mutex::new(HashSet::<String>::new());
        let reg_batch = Mutex::new(WindowsFontRegistryBatch::new());
        let results_acc = Mutex::new(Vec::<(usize, FontMigrationItemResult)>::with_capacity(total));
        let errors_acc = Mutex::new(Vec::<String>::new());

        std::thread::scope(|s| {
            for _ in 0..worker_count {
                s.spawn(|| loop {
                    if cancelled.load(Ordering::Relaxed) || cancel_check() {
                        cancelled.store(true, Ordering::Relaxed);
                        break;
                    }
                    let idx = next_idx.fetch_add(1, Ordering::Relaxed);
                    if idx >= total {
                        break;
                    }
                    let item = &items[idx];
                    let src = Path::new(&item.file_path);

                    let (item_result, item_err) = (|| -> (FontMigrationItemResult, Option<String>) {
                        if !src.is_file() {
                            return (
                                FontMigrationItemResult {
                                    old_path: item.file_path.clone(),
                                    new_path: String::new(),
                                    file_name: item.file_name.clone(),
                                    display_name: item.display_name.clone(),
                                    file_size: item.file_size,
                                    file_sha256: item.file_sha256.clone(),
                                    source_scope: item.source_scope.clone(),
                                    status: "skipped".to_string(),
                                    message: "源文件已不存在，已跳过".to_string(),
                                    registry_entries: item.registry_entries.clone(),
                                },
                                None,
                            );
                        }

                        let src_size = match fs::metadata(src) {
                            Ok(m) => m.len(),
                            Err(e) => {
                                let msg = format!("读取源文件属性失败: {}", e);
                                return (
                                    FontMigrationItemResult {
                                        old_path: item.file_path.clone(),
                                        new_path: String::new(),
                                        file_name: item.file_name.clone(),
                                        display_name: item.display_name.clone(),
                                        file_size: item.file_size,
                                        file_sha256: item.file_sha256.clone(),
                                        source_scope: item.source_scope.clone(),
                                        status: "failed".to_string(),
                                        message: msg.clone(),
                                        registry_entries: item.registry_entries.clone(),
                                    },
                                    Some(format!("{}: {}", item.file_name, msg)),
                                );
                            }
                        };

                        let mut src_sha_cache: Option<String> = if item.file_sha256.len() == 64 {
                            Some(item.file_sha256.clone())
                        } else {
                            None
                        };

                        let sub_dir = target_sub_dir(target_dir, folder_layout, &item.source_scope);
                        let (dest_path, already_existed_same) = match choose_dest_path(
                            &sub_dir,
                            &item.file_name,
                            src,
                            src_size,
                            &mut src_sha_cache,
                            &claimed_dests,
                        ) {
                            Ok(v) => v,
                            Err(e) => {
                                return (
                                    FontMigrationItemResult {
                                        old_path: item.file_path.clone(),
                                        new_path: String::new(),
                                        file_name: item.file_name.clone(),
                                        display_name: item.display_name.clone(),
                                        file_size: item.file_size,
                                        file_sha256: src_sha_cache.unwrap_or_default(),
                                        source_scope: item.source_scope.clone(),
                                        status: "failed".to_string(),
                                        message: e.clone(),
                                        registry_entries: item.registry_entries.clone(),
                                    },
                                    Some(format!("{}: {}", item.file_name, e)),
                                );
                            }
                        };

                        if !already_existed_same {
                            if verify_hash {
                                // Strict mode: single-pass stream copy + source SHA-256, then verify target SHA-256.
                                let (written, src_sha) = match copy_file_with_sha256(src, &dest_path)
                                {
                                    Ok(v) => v,
                                    Err(e) => {
                                        let _ = fs::remove_file(&dest_path);
                                        return (
                                            FontMigrationItemResult {
                                                old_path: item.file_path.clone(),
                                                new_path: dest_path.to_string_lossy().to_string(),
                                                file_name: item.file_name.clone(),
                                                display_name: item.display_name.clone(),
                                                file_size: item.file_size,
                                                file_sha256: src_sha_cache.unwrap_or_default(),
                                                source_scope: item.source_scope.clone(),
                                                status: "failed".to_string(),
                                                message: e.clone(),
                                                registry_entries: item.registry_entries.clone(),
                                            },
                                            Some(format!("{}: {}", item.file_name, e)),
                                        );
                                    }
                                };
                                src_sha_cache = Some(src_sha.clone());
                                if written != src_size {
                                    let _ = fs::remove_file(&dest_path);
                                    let msg = "目标文件写入大小与源文件不一致，已中止该字体迁移"
                                        .to_string();
                                    return (
                                        FontMigrationItemResult {
                                            old_path: item.file_path.clone(),
                                            new_path: String::new(),
                                            file_name: item.file_name.clone(),
                                            display_name: item.display_name.clone(),
                                            file_size: item.file_size,
                                            file_sha256: src_sha,
                                            source_scope: item.source_scope.clone(),
                                            status: "failed".to_string(),
                                            message: msg.clone(),
                                            registry_entries: item.registry_entries.clone(),
                                        },
                                        Some(format!("{}: {}", item.file_name, msg)),
                                    );
                                }
                                match sha256_file(&dest_path) {
                                    Ok(dst_sha) if dst_sha.eq_ignore_ascii_case(&src_sha) => {}
                                    Ok(_) => {
                                        let _ = fs::remove_file(&dest_path);
                                        let msg =
                                            "目标文件 SHA-256 校验不一致，已中止该字体迁移以防损坏"
                                                .to_string();
                                        return (
                                            FontMigrationItemResult {
                                                old_path: item.file_path.clone(),
                                                new_path: String::new(),
                                                file_name: item.file_name.clone(),
                                                display_name: item.display_name.clone(),
                                                file_size: item.file_size,
                                                file_sha256: src_sha,
                                                source_scope: item.source_scope.clone(),
                                                status: "failed".to_string(),
                                                message: msg.clone(),
                                                registry_entries: item.registry_entries.clone(),
                                            },
                                            Some(format!("{}: {}", item.file_name, msg)),
                                        );
                                    }
                                    Err(e) => {
                                        let _ = fs::remove_file(&dest_path);
                                        return (
                                            FontMigrationItemResult {
                                                old_path: item.file_path.clone(),
                                                new_path: String::new(),
                                                file_name: item.file_name.clone(),
                                                display_name: item.display_name.clone(),
                                                file_size: item.file_size,
                                                file_sha256: src_sha,
                                                source_scope: item.source_scope.clone(),
                                                status: "failed".to_string(),
                                                message: e.clone(),
                                                registry_entries: item.registry_entries.clone(),
                                            },
                                            Some(format!("{}: {}", item.file_name, e)),
                                        );
                                    }
                                }
                            } else {
                                // Fast mode (default): Win32 kernel fs::copy + strict byte-length verification.
                                let copied = match fs::copy(src, &dest_path) {
                                    Ok(n) => n,
                                    Err(e) => {
                                        let _ = fs::remove_file(&dest_path);
                                        let msg = format!("复制到目标目录失败: {}", e);
                                        return (
                                            FontMigrationItemResult {
                                                old_path: item.file_path.clone(),
                                                new_path: dest_path.to_string_lossy().to_string(),
                                                file_name: item.file_name.clone(),
                                                display_name: item.display_name.clone(),
                                                file_size: item.file_size,
                                                file_sha256: src_sha_cache.unwrap_or_default(),
                                                source_scope: item.source_scope.clone(),
                                                status: "failed".to_string(),
                                                message: msg.clone(),
                                                registry_entries: item.registry_entries.clone(),
                                            },
                                            Some(format!("{}: {}", item.file_name, msg)),
                                        );
                                    }
                                };
                                let dst_len = fs::metadata(&dest_path).map(|m| m.len()).unwrap_or(0);
                                if copied != src_size || dst_len != src_size {
                                    let _ = fs::remove_file(&dest_path);
                                    let msg = format!(
                                        "目标文件大小校验不一致（源 {}B，目标 {}B），已中止该字体迁移",
                                        src_size, dst_len
                                    );
                                    return (
                                        FontMigrationItemResult {
                                            old_path: item.file_path.clone(),
                                            new_path: String::new(),
                                            file_name: item.file_name.clone(),
                                            display_name: item.display_name.clone(),
                                            file_size: item.file_size,
                                            file_sha256: src_sha_cache.unwrap_or_default(),
                                            source_scope: item.source_scope.clone(),
                                            status: "failed".to_string(),
                                            message: msg.clone(),
                                            registry_entries: item.registry_entries.clone(),
                                        },
                                        Some(format!("{}: {}", item.file_name, msg)),
                                    );
                                }
                            }
                        }

                        let final_sha = src_sha_cache.unwrap_or_default();
                        let new_path_str = dest_path.to_string_lossy().to_string();

                        // 3. Update registry entries using shared open HKEY handle
                        let reg_err: Option<String> = {
                            let mut reg_guard = match reg_batch.lock() {
                                Ok(g) => g,
                                Err(_) => {
                                    if !already_existed_same {
                                        let _ = fs::remove_file(&dest_path);
                                    }
                                    let msg = "注册表写入锁异常".to_string();
                                    return (
                                        FontMigrationItemResult {
                                            old_path: item.file_path.clone(),
                                            new_path: String::new(),
                                            file_name: item.file_name.clone(),
                                            display_name: item.display_name.clone(),
                                            file_size: item.file_size,
                                            file_sha256: final_sha,
                                            source_scope: item.source_scope.clone(),
                                            status: "failed".to_string(),
                                            message: msg.clone(),
                                            registry_entries: item.registry_entries.clone(),
                                        },
                                        Some(format!("{}: {}", item.file_name, msg)),
                                    );
                                }
                            };

                            let mut err_opt: Option<String> = None;
                            let mut written_regs: Vec<&FontMigrationRegistryRef> = Vec::new();
                            if mode == "library_only" {
                                for reg in &item.registry_entries {
                                    let is_hklm = reg.hive.eq_ignore_ascii_case("HKLM");
                                    if let Err(e) = reg_guard.delete_value(is_hklm, &reg.value_name)
                                    {
                                        err_opt = Some(e);
                                        break;
                                    }
                                    written_regs.push(reg);
                                }
                            } else if item.registry_entries.is_empty() {
                                let is_hklm = item.source_scope == "system_fonts";
                                let ext = dest_path
                                    .extension()
                                    .and_then(|s| s.to_str())
                                    .unwrap_or("")
                                    .to_ascii_lowercase();
                                let suffix = if ext == "otf" {
                                    "(OpenType)"
                                } else {
                                    "(TrueType)"
                                };
                                let vname = format!("{} {}", item.display_name.trim(), suffix);
                                if let Err(e) = reg_guard.set_value(is_hklm, &vname, &new_path_str)
                                {
                                    err_opt = Some(e);
                                }
                            } else {
                                for reg in &item.registry_entries {
                                    let is_hklm = reg.hive.eq_ignore_ascii_case("HKLM");
                                    if let Err(e) = reg_guard.set_value(
                                        is_hklm,
                                        &reg.value_name,
                                        &new_path_str,
                                    ) {
                                        err_opt = Some(e);
                                        break;
                                    }
                                    written_regs.push(reg);
                                }
                            }

                            if err_opt.is_some() {
                                for reg in written_regs {
                                    let is_hklm = reg.hive.eq_ignore_ascii_case("HKLM");
                                    let _ = reg_guard.set_value(
                                        is_hklm,
                                        &reg.value_name,
                                        &reg.raw_value,
                                    );
                                }
                            }
                            err_opt
                        };

                        if let Some(e) = reg_err {
                            if !already_existed_same {
                                let _ = fs::remove_file(&dest_path);
                            }
                            return (
                                FontMigrationItemResult {
                                    old_path: item.file_path.clone(),
                                    new_path: String::new(),
                                    file_name: item.file_name.clone(),
                                    display_name: item.display_name.clone(),
                                    file_size: item.file_size,
                                    file_sha256: final_sha,
                                    source_scope: item.source_scope.clone(),
                                    status: "failed".to_string(),
                                    message: e.clone(),
                                    registry_entries: item.registry_entries.clone(),
                                },
                                Some(format!("{}: {}", item.file_name, e)),
                            );
                        }

                        // Update GDI session table WITHOUT per-font WM_FONTCHANGE broadcast;
                        // a single desktop broadcast is sent once after the entire batch finishes.
                        let _ = deactivate_os_font_no_broadcast(src);
                        if mode != "library_only" {
                            let _ = activate_os_font_no_broadcast(&dest_path);
                        }
                        any_gdi_changed.store(true, Ordering::Relaxed);

                        // 4. Clean up old C: drive file (with graceful fallback when locked)
                        let (status, message) = match fs::remove_file(src) {
                            Ok(()) => (
                                "migrated".to_string(),
                                if mode == "library_only" {
                                    "已迁出至字体库并取消系统常驻注册".to_string()
                                } else {
                                    "已迁移并以快捷方式安装，C 盘原文件已清理".to_string()
                                },
                            ),
                            Err(rm_err) => {
                                if is_elevated && schedule_delete_on_reboot(src) {
                                    (
                                        "migrated_pending_reboot".to_string(),
                                        "已迁移并更新快捷方式；原文件正被其他软件占用，已登记为重启电脑后自动清理"
                                            .to_string(),
                                    )
                                } else {
                                    (
                                        "migrated_pending_cleanup".to_string(),
                                        format!(
                                            "已迁移并更新快捷方式；原文件正被占用（{}），已加入待清理队列",
                                            rm_err
                                        ),
                                    )
                                }
                            }
                        };

                        (
                            FontMigrationItemResult {
                                old_path: item.file_path.clone(),
                                new_path: new_path_str,
                                file_name: item.file_name.clone(),
                                display_name: item.display_name.clone(),
                                file_size: item.file_size,
                                file_sha256: final_sha,
                                source_scope: item.source_scope.clone(),
                                status,
                                message,
                                registry_entries: item.registry_entries.clone(),
                            },
                            None,
                        )
                    })();

                    if let Some(err) = item_err {
                        if let Ok(mut errs) = errors_acc.lock() {
                            errs.push(err);
                        }
                    }
                    if let Ok(mut res) = results_acc.lock() {
                        res.push((idx, item_result));
                    }
                    let done = completed_count.fetch_add(1, Ordering::Relaxed) + 1;
                    progress_cb(done, total, &item.display_name);
                });
            }
        });

        drop(reg_batch);
        if any_gdi_changed.load(Ordering::Relaxed) {
            broadcast_font_change_public();
        }

        let mut indexed = results_acc.into_inner().unwrap_or_default();
        indexed.sort_by_key(|(idx, _)| *idx);
        let results = indexed.into_iter().map(|(_, r)| r).collect();
        let errors = errors_acc.into_inner().unwrap_or_default();

        ElevatedMigrateResult {
            acl_configured,
            cancelled: cancelled.load(Ordering::Relaxed),
            items: results,
            errors,
        }
    }

    fn execute_rollback_items_local(
        items: &[FontMigrationItemResult],
        mode: &str,
        progress_cb: &dyn Fn(usize, usize, &str),
    ) -> ElevatedRollbackResult {
        let mut restored_count = 0usize;
        let mut failed_count = 0usize;
        let mut skipped_count = 0usize;
        let mut restored_pairs = Vec::new();
        let mut errors = Vec::new();
        let mut any_gdi_changed = false;
        let mut reg_batch = WindowsFontRegistryBatch::new();
        let total = items.len();

        for (idx, item) in items.iter().enumerate() {
            progress_cb(idx + 1, total, &item.display_name);
            if !item.status.starts_with("migrated") || item.new_path.is_empty() {
                skipped_count += 1;
                continue;
            }
            let src_new = Path::new(&item.new_path);
            let dst_old = Path::new(&item.old_path);
            if !src_new.is_file() {
                if !dst_old.is_file() {
                    skipped_count += 1;
                    errors.push(format!("{}: 目标盘字体文件已不存在，无法还原", item.file_name));
                    continue;
                }
            } else if !dst_old.is_file() {
                if let Some(parent) = dst_old.parent() {
                    let _ = fs::create_dir_all(parent);
                }
                if let Err(e) = fs::copy(src_new, dst_old) {
                    failed_count += 1;
                    errors.push(format!("{}: 复制还原到原路径失败: {}", item.file_name, e));
                    continue;
                }
            }

            let mut reg_failed = false;
            for reg in &item.registry_entries {
                let is_hklm = reg.hive.eq_ignore_ascii_case("HKLM");
                if let Err(e) = reg_batch.set_value(is_hklm, &reg.value_name, &reg.raw_value) {
                    failed_count += 1;
                    errors.push(format!("{}: 还原注册表失败: {}", item.file_name, e));
                    reg_failed = true;
                    break;
                }
            }
            if reg_failed {
                continue;
            }

            if mode != "library_only" {
                let _ = deactivate_os_font_no_broadcast(src_new);
            }
            let _ = activate_os_font_no_broadcast(dst_old);
            any_gdi_changed = true;
            if src_new.is_file() && dst_old.is_file() && src_new != dst_old {
                let _ = fs::remove_file(src_new);
            }
            restored_count += 1;
            restored_pairs.push((item.new_path.clone(), item.old_path.clone()));
        }

        drop(reg_batch);
        if any_gdi_changed {
            broadcast_font_change_public();
        }

        ElevatedRollbackResult {
            restored_count,
            failed_count,
            skipped_count,
            restored_pairs,
            errors,
        }
    }

    fn run_elevated_self<F>(
        flag: &str,
        job_path: &Path,
        progress_path: &Path,
        cancel_path: Option<&Path>,
        cancel: Option<&AtomicBool>,
        progress_offset: usize,
        grand_total: usize,
        on_progress: &F,
    ) -> Result<(), String>
    where
        F: Fn(TaskProgressEvent),
    {
        use windows_sys::Win32::Foundation::{CloseHandle, GetLastError, WAIT_OBJECT_0};
        use windows_sys::Win32::System::Threading::{GetExitCodeProcess, WaitForSingleObject};
        use windows_sys::Win32::UI::Shell::{
            ShellExecuteExW, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW,
        };
        use windows_sys::Win32::UI::WindowsAndMessaging::SW_HIDE;

        let exe = std::env::current_exe().map_err(|e| format!("无法定位当前程序路径: {}", e))?;
        let verb = to_wide_null(OsStr::new("runas"));
        let file = to_wide_null(exe.as_os_str());
        let params_str = format!("{} \"{}\"", flag, job_path.display());
        let params = to_wide_null(OsStr::new(&params_str));

        let mut sei: SHELLEXECUTEINFOW = unsafe { std::mem::zeroed() };
        sei.cbSize = std::mem::size_of::<SHELLEXECUTEINFOW>() as u32;
        sei.fMask = SEE_MASK_NOCLOSEPROCESS;
        sei.lpVerb = verb.as_ptr();
        sei.lpFile = file.as_ptr();
        sei.lpParameters = params.as_ptr();
        sei.nShow = SW_HIDE;

        let launched = unsafe { ShellExecuteExW(&mut sei) };
        if launched == 0 {
            let err = unsafe { GetLastError() };
            if err == 1223 {
                return Err("已取消管理员（UAC）授权，未修改 C:\\Windows\\Fonts 中的字体".to_string());
            }
            return Err(format!("启动管理员迁移进程失败 (Win32={})", err));
        }

        let hproc = sei.hProcess;
        if hproc.is_null() {
            return Err("管理员迁移进程句柄无效".to_string());
        }

        let mut cancel_written = false;
        let mut last_reported = 0usize;
        loop {
            if let (Some(c), Some(cp)) = (cancel, cancel_path) {
                if !cancel_written && c.load(Ordering::Relaxed) {
                    let _ = fs::write(cp, "1");
                    cancel_written = true;
                }
            }
            if let Ok(raw) = fs::read_to_string(progress_path) {
                if let Ok(wp) = serde_json::from_str::<WorkerProgress>(&raw) {
                    if wp.current != last_reported {
                        last_reported = wp.current;
                        on_progress(TaskProgressEvent {
                            kind: "migrate".to_string(),
                            phase: wp.phase,
                            current: (progress_offset + wp.current).min(grand_total),
                            total: grand_total,
                            current_item: wp.current_item,
                            done: false,
                            cancelled: cancel_written,
                        });
                    }
                }
            }
            let wait = unsafe { WaitForSingleObject(hproc, 60) };
            if wait == WAIT_OBJECT_0 {
                break;
            }
        }

        let mut exit_code = 0u32;
        unsafe {
            GetExitCodeProcess(hproc, &mut exit_code);
            CloseHandle(hproc);
        }
        if exit_code != 0 {
            return Err(format!("管理员迁移进程异常退出 (exit={})", exit_code));
        }
        Ok(())
    }

    pub fn maybe_run_elevated_worker_from_args() -> Option<i32> {
        let args: Vec<String> = std::env::args().collect();
        if args.len() < 3 {
            return None;
        }
        let flag = args[1].as_str();
        let job_path = PathBuf::from(&args[2]);
        if flag == "--elevated-migrate" {
            let code = match fs::read_to_string(&job_path)
                .map_err(|e| e.to_string())
                .and_then(|s| serde_json::from_str::<ElevatedMigrateJob>(&s).map_err(|e| e.to_string()))
            {
                Ok(job) => {
                    let cancel_path = PathBuf::from(&job.cancel_path);
                    let progress_path = PathBuf::from(&job.progress_path);
                    let last_progress_write =
                        Mutex::new(Instant::now() - Duration::from_secs(1));
                    let result = execute_planned_items_local(
                        &job.items,
                        Path::new(&job.target_dir),
                        &job.mode,
                        &job.folder_layout,
                        job.verify_hash,
                        true,
                        &|| cancel_path.exists(),
                        &|cur, tot, name| {
                            let should_write = if cur <= 1 || cur >= tot {
                                true
                            } else if let Ok(mut guard) = last_progress_write.lock() {
                                if guard.elapsed() >= Duration::from_millis(60) {
                                    *guard = Instant::now();
                                    true
                                } else {
                                    false
                                }
                            } else {
                                false
                            };
                            if should_write {
                                let wp = WorkerProgress {
                                    current: cur,
                                    total: tot,
                                    current_item: name.to_string(),
                                    phase: "system_fonts".to_string(),
                                };
                                if let Ok(txt) = serde_json::to_string(&wp) {
                                    let _ = fs::write(&progress_path, txt);
                                }
                            }
                        },
                    );
                    if let Ok(out_txt) = serde_json::to_string(&result) {
                        let _ = fs::write(&job.result_path, out_txt);
                    }
                    0
                }
                Err(_) => 2,
            };
            return Some(code);
        }

        if flag == "--elevated-rollback" {
            let code = match fs::read_to_string(&job_path)
                .map_err(|e| e.to_string())
                .and_then(|s| serde_json::from_str::<ElevatedRollbackJob>(&s).map_err(|e| e.to_string()))
            {
                Ok(job) => {
                    let progress_path = PathBuf::from(&job.progress_path);
                    let result = execute_rollback_items_local(&job.items, &job.mode, &|cur, tot, name| {
                        let wp = WorkerProgress {
                            current: cur,
                            total: tot,
                            current_item: name.to_string(),
                            phase: "rollback".to_string(),
                        };
                        if let Ok(txt) = serde_json::to_string(&wp) {
                            let _ = fs::write(&progress_path, txt);
                        }
                    });
                    if let Ok(out_txt) = serde_json::to_string(&result) {
                        let _ = fs::write(&job.result_path, out_txt);
                    }
                    0
                }
                Err(_) => 2,
            };
            return Some(code);
        }

        None
    }

    pub fn execute_migration<F>(
        db: &Database,
        req: FontMigrationRequest,
        cancel: &AtomicBool,
        on_progress: F,
    ) -> Result<FontMigrationReport, String>
    where
        F: Fn(TaskProgressEvent) + Sync,
    {
        if req.source_paths.is_empty() {
            return Err("请至少选择一款需要迁移的字体".to_string());
        }
        let mode = if req.mode == "library_only" {
            "library_only".to_string()
        } else {
            "shortcut".to_string()
        };
        let folder_layout = if req.folder_layout == "by_source" {
            "by_source".to_string()
        } else {
            "flat".to_string()
        };
        let verify_hash = req.verify_hash;

        // Inspect ONLY the requested source_paths against live system state & 5-layer safety rules
        // instead of re-scanning every font in C:\Windows\Fonts.
        let win_fonts = windows_fonts_dir();
        let user_fonts = windows_user_fonts_dir();
        let win_fonts_norm = normalize_dir_path_key(&win_fonts.to_string_lossy());
        let user_fonts_norm = user_fonts
            .as_ref()
            .map(|d| normalize_dir_path_key(&d.to_string_lossy()));

        let mut reg_map: HashMap<String, Vec<FontMigrationRegistryRef>> = HashMap::new();
        for (hive_is_hklm, hive_label) in [(true, "HKLM"), (false, "HKCU")] {
            for (val_name, raw_val) in read_windows_font_registry(hive_is_hklm) {
                let resolved = resolve_windows_registry_font_path(hive_is_hklm, &raw_val);
                let norm = normalize_dir_path_key(&resolved.to_string_lossy());
                reg_map.entry(norm).or_default().push(FontMigrationRegistryRef {
                    hive: hive_label.to_string(),
                    value_name: val_name,
                    raw_value: raw_val,
                });
            }
        }
        let (linked_files, substitute_names) = read_windows_system_font_dependencies();
        let db_meta = db.font_preview_meta_by_path();

        let mut user_plan: Vec<PlannedMigrationItem> = Vec::new();
        let mut system_plan: Vec<PlannedMigrationItem> = Vec::new();
        let mut selected_bytes = 0u64;
        let mut pre_errors: Vec<String> = Vec::new();

        let mut dedup_req: HashSet<String> = HashSet::new();
        for raw in &req.source_paths {
            let key = normalize_dir_path_key(raw);
            if !dedup_req.insert(key.clone()) {
                continue;
            }
            let p = PathBuf::from(raw);
            let scope = if key.starts_with(&format!("{}/", win_fonts_norm)) {
                "system_fonts"
            } else if user_fonts_norm
                .as_ref()
                .map(|u| key.starts_with(&format!("{}/", u)))
                .unwrap_or(false)
            {
                "user_fonts"
            } else {
                pre_errors.push(format!("未在 C 盘字体目录中找到: {}", raw));
                continue;
            };
            if !p.is_file() {
                pre_errors.push(format!("未在 C 盘字体目录中找到: {}", raw));
                continue;
            }
            let file_name = p
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("")
                .to_string();
            let ext = p
                .extension()
                .and_then(|s| s.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            if file_name.is_empty() || (!is_supported_font_path(&p) && ext != "fon") {
                pre_errors.push(format!("不支持的字体文件: {}", raw));
                continue;
            }
            let Ok(meta) = fs::metadata(&p) else {
                pre_errors.push(format!("无法读取字体文件信息: {}", raw));
                continue;
            };
            let file_size = meta.len() as i64;
            let reg_entries = reg_map.get(&key).cloned().unwrap_or_default();

            let (display_name, family_en, file_sha256) =
                if let Some((dn, fe, _sub, sha)) = db_meta.get(&key) {
                    (dn.clone(), fe.clone(), sha.clone())
                } else if let Some(first_reg) = reg_entries.first() {
                    let lbl = clean_registry_font_label(&first_reg.value_name);
                    (lbl.clone(), lbl, String::new())
                } else if let Some((dn, fe, _sub)) = quick_extract_font_name(&p) {
                    (dn, fe, String::new())
                } else {
                    let stem = p
                        .file_stem()
                        .and_then(|s| s.to_str())
                        .unwrap_or(&file_name)
                        .to_string();
                    (stem.clone(), stem, String::new())
                };

            let (risk_level, _risk_reason, _owner, _hardlink_count) = classify_font_risk(
                &p,
                &file_name,
                scope,
                &display_name,
                &family_en,
                &reg_entries,
                &linked_files,
                &substitute_names,
            );
            if risk_level == "protected" {
                pre_errors.push(format!(
                    "已拒绝迁移受保护的系统默认字体: {} ({})",
                    display_name, file_name
                ));
                continue;
            }
            selected_bytes = selected_bytes.saturating_add(file_size.max(0) as u64);
            let planned = PlannedMigrationItem {
                file_path: p.to_string_lossy().to_string(),
                file_name,
                display_name,
                file_size,
                file_sha256,
                source_scope: scope.to_string(),
                registry_entries: reg_entries,
            };
            if scope == "system_fonts" {
                system_plan.push(planned);
            } else {
                user_plan.push(planned);
            }
        }

        let total_requested = user_plan.len() + system_plan.len();
        if total_requested == 0 {
            return Err(if pre_errors.is_empty() {
                "没有符合安全条件的可迁移字体".to_string()
            } else {
                pre_errors.join("；")
            });
        }

        let validation = validate_target_dir(&req.target_dir, selected_bytes, req.allow_system_drive);
        if !validation.ok {
            return Err(validation.errors.join("；"));
        }
        let target_dir_str = validation.normalized_path;
        let target_dir = PathBuf::from(&target_dir_str);

        let batch_id = format!("mig_{}", uuid::Uuid::new_v4().simple());
        let mut all_items: Vec<FontMigrationItemResult> = Vec::with_capacity(total_requested);
        let mut all_errors = pre_errors;
        let mut acl_configured = false;
        let mut cancelled = false;
        let mut uac_used = false;

        // Phase A: Migrate per-user fonts (%LOCALAPPDATA%\Microsoft\Windows\Fonts) without UAC
        if !user_plan.is_empty() {
            let already_elev = is_current_process_elevated();
            let user_res = execute_planned_items_local(
                &user_plan,
                &target_dir,
                &mode,
                &folder_layout,
                verify_hash,
                already_elev,
                &|| cancel.load(Ordering::Relaxed),
                &|cur, _tot, name| {
                    on_progress(TaskProgressEvent {
                        kind: "migrate".to_string(),
                        phase: "user_fonts".to_string(),
                        current: cur,
                        total: total_requested,
                        current_item: name.to_string(),
                        done: false,
                        cancelled: false,
                    });
                },
            );
            acl_configured |= user_res.acl_configured;
            cancelled |= user_res.cancelled;
            all_items.extend(user_res.items);
            all_errors.extend(user_res.errors);
        }

        // Phase B: Migrate C:\Windows\Fonts (requires elevation unless already elevated)
        if !system_plan.is_empty() && !cancelled && !cancel.load(Ordering::Relaxed) {
            let offset = user_plan.len();
            if is_current_process_elevated() {
                let sys_res = execute_planned_items_local(
                    &system_plan,
                    &target_dir,
                    &mode,
                    &folder_layout,
                    verify_hash,
                    true,
                    &|| cancel.load(Ordering::Relaxed),
                    &|cur, _tot, name| {
                        on_progress(TaskProgressEvent {
                            kind: "migrate".to_string(),
                            phase: "system_fonts".to_string(),
                            current: (offset + cur).min(total_requested),
                            total: total_requested,
                            current_item: name.to_string(),
                            done: false,
                            cancelled: false,
                        });
                    },
                );
                acl_configured |= sys_res.acl_configured;
                cancelled |= sys_res.cancelled;
                all_items.extend(sys_res.items);
                all_errors.extend(sys_res.errors);
            } else {
                uac_used = true;
                let tmp = std::env::temp_dir();
                let job_path = tmp.join(format!("shibafont-{}.job.json", batch_id));
                let progress_path = tmp.join(format!("shibafont-{}.progress.json", batch_id));
                let cancel_path = tmp.join(format!("shibafont-{}.cancel", batch_id));
                let result_path = tmp.join(format!("shibafont-{}.result.json", batch_id));
                let job = ElevatedMigrateJob {
                    batch_id: batch_id.clone(),
                    target_dir: target_dir_str.clone(),
                    mode: mode.clone(),
                    folder_layout: folder_layout.clone(),
                    verify_hash,
                    items: system_plan.clone(),
                    progress_path: progress_path.to_string_lossy().to_string(),
                    cancel_path: cancel_path.to_string_lossy().to_string(),
                    result_path: result_path.to_string_lossy().to_string(),
                };
                let job_json = serde_json::to_string(&job).map_err(|e| e.to_string())?;
                fs::write(&job_path, job_json)
                    .map_err(|e| format!("写入提权任务文件失败: {}", e))?;

                on_progress(TaskProgressEvent {
                    kind: "migrate".to_string(),
                    phase: "uac_prompt".to_string(),
                    current: offset,
                    total: total_requested,
                    current_item: "等待管理员授权 (UAC)...".to_string(),
                    done: false,
                    cancelled: false,
                });

                let exec_res = run_elevated_self(
                    "--elevated-migrate",
                    &job_path,
                    &progress_path,
                    Some(&cancel_path),
                    Some(cancel),
                    offset,
                    total_requested,
                    &on_progress,
                );

                match exec_res {
                    Ok(()) => {
                        match fs::read_to_string(&result_path)
                            .map_err(|e| format!("读取迁移结果失败: {}", e))
                            .and_then(|s| {
                                serde_json::from_str::<ElevatedMigrateResult>(&s)
                                    .map_err(|e| format!("解析迁移结果失败: {}", e))
                            }) {
                            Ok(sys_res) => {
                                acl_configured |= sys_res.acl_configured;
                                cancelled |= sys_res.cancelled;
                                all_items.extend(sys_res.items);
                                all_errors.extend(sys_res.errors);
                            }
                            Err(e) => {
                                all_errors.push(e);
                            }
                        }
                    }
                    Err(e) => {
                        all_errors.push(e);
                    }
                }

                let _ = fs::remove_file(&job_path);
                let _ = fs::remove_file(&progress_path);
                let _ = fs::remove_file(&cancel_path);
                let _ = fs::remove_file(&result_path);
            }
        }

        // Summarize counts & queue any non-elevated pending cleanups
        let mut migrated_count = 0usize;
        let mut immediate_freed_bytes = 0i64;
        let mut pending_reboot_count = 0usize;
        let mut pending_reboot_bytes = 0i64;
        let mut pending_cleanup_count = 0usize;
        let mut pending_cleanup_bytes = 0i64;
        let mut skipped_count = 0usize;
        let mut failed_count = 0usize;

        for item in &all_items {
            match item.status.as_str() {
                "migrated" => {
                    migrated_count += 1;
                    immediate_freed_bytes += item.file_size;
                }
                "migrated_pending_reboot" => {
                    migrated_count += 1;
                    pending_reboot_count += 1;
                    pending_reboot_bytes += item.file_size;
                }
                "migrated_pending_cleanup" => {
                    migrated_count += 1;
                    pending_cleanup_count += 1;
                    pending_cleanup_bytes += item.file_size;
                    let _ = db.enqueue_pending_cleanup(
                        &item.old_path,
                        &batch_id,
                        item.file_size,
                        &item.message,
                    );
                }
                "skipped" => {
                    skipped_count += 1;
                }
                _ => {
                    failed_count += 1;
                }
            }
        }

        let total_migrated_bytes =
            immediate_freed_bytes + pending_reboot_bytes + pending_cleanup_bytes;

        // Add target folder as a watched folder if requested and at least 1 font migrated
        let mut watched_folder_added = false;
        let mut target_folder_id: Option<String> = None;
        if migrated_count > 0 {
            if let Ok(existing_folders) = db.list_folders() {
                if let Some(f) = existing_folders
                    .iter()
                    .find(|f| path_is_same_or_under_dir(&target_dir_str, &f.path))
                {
                    target_folder_id = Some(f.id.clone());
                } else if req.add_watched_folder {
                    if let Ok(added) = db.add_folder(&target_dir_str, None) {
                        target_folder_id = Some(added.id);
                        watched_folder_added = true;
                    }
                }
            }

            // Preserve user collections, favorites, tags, license & usage counts in SQLite
            let still_installed = mode != "library_only";
            let remaps: Vec<(String, String, Option<String>, bool)> = all_items
                .iter()
                .filter(|it| it.status.starts_with("migrated") && !it.new_path.is_empty())
                .map(|it| {
                    (
                        it.old_path.clone(),
                        it.new_path.clone(),
                        target_folder_id.clone(),
                        still_installed,
                    )
                })
                .collect();
            let _ = db.remap_migrated_font_records(&remaps);

            // Persist migration batch for history & one-click rollback
            let _ = db.save_migration_batch(
                &batch_id,
                &mode,
                &target_dir_str,
                total_requested,
                migrated_count,
                total_migrated_bytes,
                &all_items,
            );

            // Remember target dir in settings
            let mut settings = db.load_settings();
            settings.windows_migration_target_dir = target_dir_str.clone();
            let _ = db.save_settings(&settings);
        }

        on_progress(TaskProgressEvent {
            kind: "migrate".to_string(),
            phase: "complete".to_string(),
            current: total_requested,
            total: total_requested,
            current_item: String::new(),
            done: true,
            cancelled,
        });

        Ok(FontMigrationReport {
            batch_id,
            ok: migrated_count > 0 || (failed_count == 0 && all_errors.is_empty()),
            cancelled,
            mode,
            target_dir: target_dir_str,
            total_requested,
            migrated_count,
            immediate_freed_bytes,
            pending_reboot_count,
            pending_reboot_bytes,
            pending_cleanup_count,
            pending_cleanup_bytes,
            skipped_count,
            failed_count,
            acl_configured,
            watched_folder_added,
            uac_used,
            items: all_items,
            errors: all_errors,
        })
    }

    pub fn rollback_batch<F>(
        db: &Database,
        batch_id: &str,
        on_progress: F,
    ) -> Result<FontMigrationRollbackReport, String>
    where
        F: Fn(TaskProgressEvent),
    {
        let (mode, items) = db.get_migration_batch_items(batch_id)?;
        let mig_items: Vec<FontMigrationItemResult> = items
            .into_iter()
            .filter(|it| it.status.starts_with("migrated") && !it.new_path.is_empty())
            .collect();
        if mig_items.is_empty() {
            return Err("该批次没有可还原的已迁移字体".to_string());
        }

        let total = mig_items.len();
        let (sys_items, user_items): (Vec<_>, Vec<_>) = mig_items
            .into_iter()
            .partition(|it| {
                it.source_scope == "system_fonts"
                    || it
                        .registry_entries
                        .iter()
                        .any(|r| r.hive.eq_ignore_ascii_case("HKLM"))
            });

        let mut restored_count = 0usize;
        let mut failed_count = 0usize;
        let mut skipped_count = 0usize;
        let mut restored_pairs: Vec<(String, String)> = Vec::new();
        let mut errors: Vec<String> = Vec::new();
        let mut uac_used = false;

        if !user_items.is_empty() {
            let res = execute_rollback_items_local(&user_items, &mode, &|cur, _tot, name| {
                on_progress(TaskProgressEvent {
                    kind: "migrate".to_string(),
                    phase: "rollback".to_string(),
                    current: cur,
                    total,
                    current_item: name.to_string(),
                    done: false,
                    cancelled: false,
                });
            });
            restored_count += res.restored_count;
            failed_count += res.failed_count;
            skipped_count += res.skipped_count;
            restored_pairs.extend(res.restored_pairs);
            errors.extend(res.errors);
        }

        if !sys_items.is_empty() {
            let offset = user_items.len();
            if is_current_process_elevated() {
                let res = execute_rollback_items_local(&sys_items, &mode, &|cur, _tot, name| {
                    on_progress(TaskProgressEvent {
                        kind: "migrate".to_string(),
                        phase: "rollback".to_string(),
                        current: (offset + cur).min(total),
                        total,
                        current_item: name.to_string(),
                        done: false,
                        cancelled: false,
                    });
                });
                restored_count += res.restored_count;
                failed_count += res.failed_count;
                skipped_count += res.skipped_count;
                restored_pairs.extend(res.restored_pairs);
                errors.extend(res.errors);
            } else {
                uac_used = true;
                let tmp = std::env::temp_dir();
                let rid = uuid::Uuid::new_v4().simple().to_string();
                let job_path = tmp.join(format!("shibafont-rb-{}.job.json", rid));
                let progress_path = tmp.join(format!("shibafont-rb-{}.progress.json", rid));
                let result_path = tmp.join(format!("shibafont-rb-{}.result.json", rid));
                let job = ElevatedRollbackJob {
                    batch_id: batch_id.to_string(),
                    mode: mode.clone(),
                    items: sys_items,
                    progress_path: progress_path.to_string_lossy().to_string(),
                    result_path: result_path.to_string_lossy().to_string(),
                };
                let job_json = serde_json::to_string(&job).map_err(|e| e.to_string())?;
                fs::write(&job_path, job_json)
                    .map_err(|e| format!("写入回滚任务文件失败: {}", e))?;

                let exec_res = run_elevated_self(
                    "--elevated-rollback",
                    &job_path,
                    &progress_path,
                    None,
                    None,
                    offset,
                    total,
                    &on_progress,
                );
                match exec_res {
                    Ok(()) => {
                        match fs::read_to_string(&result_path)
                            .map_err(|e| format!("读取回滚结果失败: {}", e))
                            .and_then(|s| {
                                serde_json::from_str::<ElevatedRollbackResult>(&s)
                                    .map_err(|e| format!("解析回滚结果失败: {}", e))
                            }) {
                            Ok(res) => {
                                restored_count += res.restored_count;
                                failed_count += res.failed_count;
                                skipped_count += res.skipped_count;
                                restored_pairs.extend(res.restored_pairs);
                                errors.extend(res.errors);
                            }
                            Err(e) => errors.push(e),
                        }
                    }
                    Err(e) => errors.push(e),
                }
                let _ = fs::remove_file(&job_path);
                let _ = fs::remove_file(&progress_path);
                let _ = fs::remove_file(&result_path);
            }
        }

        if !restored_pairs.is_empty() {
            let remaps: Vec<(String, String, Option<String>, bool)> = restored_pairs
                .into_iter()
                .map(|(new_p, old_p)| (new_p, old_p, None, true))
                .collect();
            let _ = db.remap_migrated_font_records(&remaps);
        }
        if restored_count > 0 && failed_count == 0 {
            let _ = db.mark_migration_batch_rolled_back(batch_id);
        }

        on_progress(TaskProgressEvent {
            kind: "migrate".to_string(),
            phase: "complete".to_string(),
            current: total,
            total,
            current_item: String::new(),
            done: true,
            cancelled: false,
        });

        // Give Windows FontCache a brief moment before caller rescans
        std::thread::sleep(Duration::from_millis(80));

        Ok(FontMigrationRollbackReport {
            batch_id: batch_id.to_string(),
            ok: restored_count > 0 && failed_count == 0,
            restored_count,
            failed_count,
            skipped_count,
            uac_used,
            errors,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn protects_core_windows_fonts_and_allows_third_party_fonts() {
        assert!(is_builtin_core_windows_font_name("msyh.ttc"));
        assert!(is_builtin_core_windows_font_name("MARLETT.TTF"));
        assert!(is_builtin_core_windows_font_name("SegoeUI.ttf"));
        assert!(is_builtin_core_windows_font_name("Deng.ttf"));
        assert!(is_builtin_core_windows_font_name("8514fix.fon"));
        assert!(!is_builtin_core_windows_font_name("SourceHanSansSC-Regular.otf"));
        assert!(!is_builtin_core_windows_font_name("AlibabaPuHuiTi-2-55-Regular.ttf"));
        assert!(!is_builtin_core_windows_font_name("MiSans-Bold.ttf"));
    }

    #[test]
    fn detects_cloud_sync_paths() {
        assert!(is_cloud_sync_path(r"C:\Users\Me\OneDrive\Fonts"));
        assert!(is_cloud_sync_path(r"D:\Dropbox\Fonts"));
        assert!(!is_cloud_sync_path(r"D:\Fonts"));
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn scans_windows_c_drive_fonts_and_protects_core_system_fonts() {
        let db = Database::open_in_memory().expect("in-memory db");
        let report = scan_migratable_fonts(&db).expect("scan migratable fonts");
        assert!(report.supported);
        assert!(report.default_target_dir.ends_with("\\Fonts"));
        assert!(!report.default_target_dir.contains("ShibaFonts"));
        // If Windows Fonts folder has standard fonts on this machine, verify msyh/arial are protected
        for item in &report.items {
            let lower = item.file_name.to_ascii_lowercase();
            if matches!(lower.as_str(), "arial.ttf" | "msyh.ttc" | "marlett.ttf" | "deng.ttf") {
                assert_eq!(
                    item.risk_level, "protected",
                    "core system font {} must be protected",
                    item.file_name
                );
                assert!(!item.default_selected);
            }
        }
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn validates_target_dir_blocks_windows_and_network_paths() {
        let win_res = validate_target_dir(r"C:\Windows\Fonts\Sub", 1024, true);
        assert!(!win_res.ok);

        let unc_res = validate_target_dir(r"\\nas\share\Fonts", 1024, false);
        assert!(!unc_res.ok);

        let sys_blocked = validate_target_dir(r"C:\Fonts", 1024, false);
        assert!(!sys_blocked.ok);
        assert!(sys_blocked.is_system_drive);

        let sys_allowed = validate_target_dir(r"C:\Fonts", 1024, true);
        assert!(sys_allowed.is_system_drive);
        assert!(!sys_allowed.warnings.is_empty());
    }

    #[test]
    fn db_remaps_migrated_font_collections_and_records_batch_history() {
        use crate::models::{FontMigrationItemResult, FontRecord};
        use sha2::{Digest, Sha256};

        let db = Database::open_in_memory().expect("in-memory db");
        let old_path = r"C:\Windows\Fonts\MyCustomFont.ttf".to_string();
        let new_path = r"D:\Fonts\MyCustomFont.ttf".to_string();
        let old_id = hex::encode(Sha256::digest(old_path.as_bytes()))[..24].to_string();
        let new_id = hex::encode(Sha256::digest(new_path.as_bytes()))[..24].to_string();

        let rec = FontRecord {
            id: old_id.clone(),
            file_path: old_path.clone(),
            file_name: "MyCustomFont.ttf".into(),
            file_ext: "ttf".into(),
            file_size: 4096,
            file_sha256: "abc123".into(),
            source_type: "system".into(),
            folder_id: None,
            display_name: "测试自定义字体".into(),
            family_zh: Some("测试自定义字体".into()),
            family_en: "MyCustomFont".into(),
            subfamily: "Regular".into(),
            postscript_name: "MyCustomFont-Regular".into(),
            full_name: "MyCustomFont Regular".into(),
            weight_class: 400,
            width_ratio: 0.0,
            is_italic: false,
            is_variable: false,
            variable_axes: vec![],
            detected_scripts: vec![],
            version: None,
            copyright: None,
            pinyin_full: "ceshizidingyiziti".into(),
            pinyin_initials: "cszdyzt".into(),
            is_installed: true,
            is_activated: true,
            is_favorite: true,
            tags: vec!["海报".into()],
            collection_ids: vec![],
            name_aliases: vec![],
            license_tier: "free_commercial".into(),
            license_manual: true,
            license_source: "manual".into(),
            license_note: Some("verified".into()),
            license_expires_at: None,
            style_override: None,
            brand_override: None,
            script_override: None,
            use_count: 7,
            last_used_at: Some(1_700_000_000),
            cloud_synced: false,
            cloud_key: None,
            preview_key: None,
            updated_at: 1_700_000_000,
            license_ref: None,
            system_font: None,
        };
        db.upsert_fonts_batch(&[rec]).unwrap();
        let col = db.create_collection("客户项目A", None).unwrap();
        db.toggle_font_collection(&old_id, &col.id, true).unwrap();
        let folder = db.add_folder(r"D:\Fonts", Some("Fonts")).unwrap();

        let remapped = db
            .remap_migrated_font_records(&[(
                old_path.clone(),
                new_path.clone(),
                Some(folder.id.clone()),
                true,
            )])
            .unwrap();
        assert_eq!(remapped, 1);

        let moved = db
            .get_font_by_id(&new_id)
            .unwrap()
            .expect("remapped font must exist under new_id");
        assert_eq!(moved.file_path, new_path);
        assert_eq!(moved.folder_id.as_deref(), Some(folder.id.as_str()));
        assert!(moved.is_installed);
        assert!(moved.is_favorite);
        assert_eq!(moved.collection_ids, vec![col.id.clone()]);
        assert!(db.get_font_by_id(&old_id).unwrap().is_none());

        db.save_migration_batch(
            "mig_test1",
            "shortcut",
            r"D:\Fonts",
            1,
            1,
            4096,
            &[FontMigrationItemResult {
                old_path,
                new_path,
                file_name: "MyCustomFont.ttf".into(),
                display_name: "测试自定义字体".into(),
                file_size: 4096,
                file_sha256: "abc123".into(),
                source_scope: "system_fonts".into(),
                status: "migrated".into(),
                message: "ok".into(),
                registry_entries: vec![],
            }],
        )
        .unwrap();
        let batches = db.list_migration_batches().unwrap();
        assert_eq!(batches.len(), 1);
        assert!(!batches[0].rolled_back);
        db.mark_migration_batch_rolled_back("mig_test1").unwrap();
        let batches_after = db.list_migration_batches().unwrap();
        assert!(batches_after[0].rolled_back);
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn stream_copy_with_sha256_and_lazy_dest_dedup_work() {
        use std::collections::HashSet;
        use std::sync::Mutex;

        let root = std::env::temp_dir().join(format!(
            "shibafont_mig_test_{}",
            uuid::Uuid::new_v4().simple()
        ));
        let src_dir = root.join("src");
        let dst_dir = root.join("dst");
        std::fs::create_dir_all(&src_dir).unwrap();
        std::fs::create_dir_all(&dst_dir).unwrap();

        let src_a = src_dir.join("Demo.ttf");
        let payload_a = b"ShibaFont-Test-Payload-AAAA-1234567890";
        std::fs::write(&src_a, payload_a).unwrap();

        let dst_a = dst_dir.join("Demo.ttf");
        let (written, stream_sha) = win_impl::copy_file_with_sha256(&src_a, &dst_a).unwrap();
        assert_eq!(written, payload_a.len() as u64);
        assert_eq!(stream_sha, win_impl::sha256_file(&dst_a).unwrap());

        // 1. Existing identical file should be deduplicated (reused = true)
        let claimed = Mutex::new(HashSet::new());
        let mut sha_cache: Option<String> = None;
        let (chosen_same, existed_same) = win_impl::choose_dest_path(
            &dst_dir,
            "Demo.ttf",
            &src_a,
            payload_a.len() as u64,
            &mut sha_cache,
            &claimed,
        )
        .unwrap();
        assert!(existed_same);
        assert_eq!(chosen_same, dst_a);
        assert_eq!(sha_cache.as_deref(), Some(stream_sha.as_str()));

        // 2. Same filename with different size should skip hashing and pick Demo_2.ttf
        let src_b = src_dir.join("DemoDiffSize.ttf");
        let payload_b = b"DifferentSizePayload";
        std::fs::write(&src_b, payload_b).unwrap();
        let mut sha_cache_b: Option<String> = None;
        let (chosen_b, existed_b) = win_impl::choose_dest_path(
            &dst_dir,
            "Demo.ttf",
            &src_b,
            payload_b.len() as u64,
            &mut sha_cache_b,
            &claimed,
        )
        .unwrap();
        assert!(!existed_b);
        assert_eq!(chosen_b, dst_dir.join("Demo_2.ttf"));
        // Proof that hashing was skipped when size differed:
        assert!(sha_cache_b.is_none());

        // 3. Another worker requesting the same name while Demo_2.ttf is claimed gets Demo_3.ttf
        let mut sha_cache_c: Option<String> = None;
        let (chosen_c, existed_c) = win_impl::choose_dest_path(
            &dst_dir,
            "Demo.ttf",
            &src_b,
            payload_b.len() as u64,
            &mut sha_cache_c,
            &claimed,
        )
        .unwrap();
        assert!(!existed_c);
        assert_eq!(chosen_c, dst_dir.join("Demo_3.ttf"));
        assert!(sha_cache_c.is_none());

        let _ = std::fs::remove_dir_all(&root);
    }
}
