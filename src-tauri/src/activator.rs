use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// Tracks session-activated font paths so ShibaFont can cleanly deactivate them
/// on request or on exit without touching system-installed fonts.
#[derive(Default)]
pub struct SessionActivator {
    active_paths: Mutex<HashSet<String>>,
}

impl SessionActivator {
    pub fn is_active(&self, file_path: &str) -> bool {
        self.active_paths
            .lock()
            .map(|set| set.contains(file_path))
            .unwrap_or(false)
    }

    pub fn activate(&self, file_path: &str) -> Result<(), String> {
        let path = Path::new(file_path);
        if !path.is_file() {
            return Err(format!("字体文件不存在: {}", file_path));
        }
        if self.is_active(file_path) {
            return Ok(());
        }
        activate_os_font(path)?;
        if let Ok(mut set) = self.active_paths.lock() {
            set.insert(file_path.to_string());
        }
        Ok(())
    }

    /// Ensures the font is active in the OS session and notifies `target_kind` directly
    /// (plus desktop broadcast) if it was freshly activated.
    /// Returns `Ok(true)` if freshly activated in this call, `Ok(false)` if already active.
    pub fn activate_for_target(&self, file_path: &str, target_kind: &str) -> Result<bool, String> {
        let _ = target_kind;
        let path = Path::new(file_path);
        if !path.is_file() {
            return Err(format!("字体文件不存在: {}", file_path));
        }
        if self.is_active(file_path) {
            return Ok(false);
        }
        #[cfg(target_os = "windows")]
        {
            activate_os_font_no_broadcast(path)?;
            if let Ok(mut set) = self.active_paths.lock() {
                set.insert(file_path.to_string());
            }
            let _ = crate::win_com::notify_target_app_font_change(target_kind);
            Ok(true)
        }
        #[cfg(not(target_os = "windows"))]
        {
            activate_os_font(path)?;
            if let Ok(mut set) = self.active_paths.lock() {
                set.insert(file_path.to_string());
            }
            Ok(true)
        }
    }

    pub fn deactivate(&self, file_path: &str) -> Result<(), String> {
        let path = Path::new(file_path);
        deactivate_os_font(path)?;
        if let Ok(mut set) = self.active_paths.lock() {
            set.remove(file_path);
        }
        Ok(())
    }

    pub fn activate_batch(&self, file_paths: &[String]) -> (usize, usize) {
        let mut activated_count = 0usize;
        let mut failed_count = 0usize;
        let mut newly_added: Vec<String> = Vec::new();
        for fp in file_paths {
            let path = Path::new(fp);
            if !path.is_file() {
                failed_count += 1;
                continue;
            }
            if self.is_active(fp) {
                activated_count += 1;
                continue;
            }
            if activate_os_font_no_broadcast(path).is_ok() {
                newly_added.push(fp.clone());
                activated_count += 1;
            } else {
                failed_count += 1;
            }
        }
        if !newly_added.is_empty() {
            if let Ok(mut set) = self.active_paths.lock() {
                for fp in newly_added {
                    set.insert(fp);
                }
            }
            broadcast_font_change_public();
        }
        (activated_count, failed_count)
    }

    pub fn deactivate_batch(&self, file_paths: &[String]) -> (usize, usize) {
        let mut deactivated_count = 0usize;
        let mut failed_count = 0usize;
        let mut removed: Vec<String> = Vec::new();
        for fp in file_paths {
            let path = Path::new(fp);
            if deactivate_os_font_no_broadcast(path).is_ok() {
                removed.push(fp.clone());
                deactivated_count += 1;
            } else {
                failed_count += 1;
            }
        }
        if !removed.is_empty() {
            if let Ok(mut set) = self.active_paths.lock() {
                for fp in removed {
                    set.remove(&fp);
                }
            }
            broadcast_font_change_public();
        }
        (deactivated_count, failed_count)
    }

    pub fn deactivate_all(&self) {
        let paths: Vec<String> = {
            let Ok(mut set) = self.active_paths.lock() else {
                return;
            };
            set.drain().collect()
        };
        if paths.is_empty() {
            return;
        }
        for p in &paths {
            let _ = deactivate_os_font_no_broadcast(Path::new(p));
        }
        broadcast_font_change_public();
    }
}

/// Permanently install a font file into the current user's OS font library (no elevation needed).
#[allow(dead_code)]
pub fn install_font_for_user(path: &Path, display_name: &str) -> Result<PathBuf, String> {
    install_font_for_user_with_options(path, display_name, false, None)
}

/// Permanently install a font file for the current user.
/// On Windows, when `use_shortcut` is true, registers the font via `HKCU\...\Fonts`
/// using its absolute path instead of copying into `%LOCALAPPDATA%\Microsoft\Windows\Fonts` (C: drive).
/// If `path` is inside an ephemeral cache directory (like `cloud-cache` or `%TEMP%`) and
/// `preferred_library_dir` is provided, the font is copied into `preferred_library_dir` first.
pub fn install_font_for_user_with_options(
    path: &Path,
    display_name: &str,
    use_shortcut: bool,
    preferred_library_dir: Option<&Path>,
) -> Result<PathBuf, String> {
    let _ = (display_name, use_shortcut, preferred_library_dir);
    if !path.is_file() {
        return Err(format!("字体文件不存在: {}", path.display()));
    }
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "无效的字体文件名".to_string())?;

    #[cfg(target_os = "windows")]
    {
        let dest = if use_shortcut {
            let norm = crate::db::normalize_dir_path_key(&path.to_string_lossy());
            let is_temp = std::env::temp_dir()
                .to_str()
                .map(|t| crate::db::path_is_under_dir(&path.to_string_lossy(), t))
                .unwrap_or(false);
            let is_cloud_cache = norm.contains("/cloud-cache/");
            if (is_temp || is_cloud_cache)
                && preferred_library_dir
                    .map(|d| !d.as_os_str().is_empty())
                    .unwrap_or(false)
            {
                let lib_dir = preferred_library_dir.unwrap();
                std::fs::create_dir_all(lib_dir)
                    .map_err(|e| format!("创建目标字体库目录失败: {}", e))?;
                let _ = ensure_dir_font_read_acl(lib_dir);
                let target = lib_dir.join(file_name);
                if target != path {
                    std::fs::copy(path, &target)
                        .map_err(|e| format!("复制字体到外部字体库失败: {}", e))?;
                }
                target
            } else {
                if let Some(parent) = path.parent() {
                    let _ = ensure_dir_font_read_acl(parent);
                }
                path.to_path_buf()
            }
        } else {
            let local_app = std::env::var("LOCALAPPDATA")
                .map_err(|_| "无法定位 LOCALAPPDATA 目录".to_string())?;
            let fonts_dir = PathBuf::from(local_app)
                .join("Microsoft")
                .join("Windows")
                .join("Fonts");
            std::fs::create_dir_all(&fonts_dir)
                .map_err(|e| format!("创建用户字体目录失败: {}", e))?;
            let dest = fonts_dir.join(file_name);
            if dest != path {
                std::fs::copy(path, &dest)
                    .map_err(|e| format!("复制字体到系统用户目录失败: {}", e))?;
            }
            dest
        };

        let ext = dest
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let type_suffix = if ext == "otf" {
            "(OpenType)"
        } else {
            "(TrueType)"
        };
        let clean_name = display_name.trim().replace('"', "");
        let reg_name = format!(
            "{} {}",
            if clean_name.is_empty() { file_name } else { &clean_name },
            type_suffix
        );
        let dest_str = dest.to_string_lossy().to_string();
        write_windows_font_registry_value(false, &reg_name, &dest_str)?;
        activate_os_font(&dest)?;
        return Ok(dest);
    }

    #[cfg(target_os = "macos")]
    {
        let home = dirs::home_dir().ok_or_else(|| "无法解析用户目录".to_string())?;
        let fonts_dir = home.join("Library").join("Fonts");
        std::fs::create_dir_all(&fonts_dir).map_err(|e| e.to_string())?;
        let dest = fonts_dir.join(file_name);
        if dest != path {
            write_clean_font_copy(path, &dest)?;
        }
        activate_os_font(&dest)?;
        return Ok(dest);
    }

    #[cfg(target_os = "linux")]
    {
        let home = dirs::home_dir().ok_or_else(|| "无法解析用户目录".to_string())?;
        let fonts_dir = home.join(".local/share/fonts/ShibaFont");
        std::fs::create_dir_all(&fonts_dir).map_err(|e| e.to_string())?;
        let dest = fonts_dir.join(file_name);
        if dest != path {
            std::fs::copy(path, &dest).map_err(|e| e.to_string())?;
        }
        let _ = std::process::Command::new("fc-cache").arg("-f").output();
        return Ok(dest);
    }
}

#[allow(dead_code)]
pub fn activate_os_font_public(path: &Path) -> Result<(), String> {
    activate_os_font(path)
}

#[allow(dead_code)]
pub fn deactivate_os_font_public(path: &Path) -> Result<(), String> {
    deactivate_os_font(path)
}

/// Registers a font with Windows GDI (`AddFontResourceW`) WITHOUT broadcasting `WM_FONTCHANGE`.
/// Callers performing bulk operations MUST call `broadcast_font_change_public()` once after the batch.
pub fn activate_os_font_no_broadcast(path: &Path) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use windows_sys::Win32::Graphics::Gdi::AddFontResourceW;
        if is_woff2_path(path) {
            return Err("WOFF2 网页字体不支持 Windows 系统临时激活，请使用 TTF / OTF / TTC 字体".to_string());
        }
        let wide = to_win_path_wide_null(path);
        let added = unsafe { AddFontResourceW(wide.as_ptr()) };
        if added == 0 {
            return Err(format!("Windows 字体临时注册失败: {}", path.display()));
        }
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        activate_os_font(path)
    }
}

/// Unregisters a font from Windows GDI (`RemoveFontResourceW`) WITHOUT broadcasting `WM_FONTCHANGE`.
/// Callers performing bulk operations MUST call `broadcast_font_change_public()` once after the batch.
pub fn deactivate_os_font_no_broadcast(path: &Path) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use windows_sys::Win32::Graphics::Gdi::RemoveFontResourceW;
        let wide = to_win_path_wide_null(path);
        unsafe {
            RemoveFontResourceW(wide.as_ptr());
        }
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        deactivate_os_font(path)
    }
}

/// Sends a single desktop-wide `WM_FONTCHANGE` notification after a batch of font updates.
pub fn broadcast_font_change_public() {
    #[cfg(target_os = "windows")]
    {
        broadcast_font_change();
    }
}

#[cfg(target_os = "windows")]
pub fn windows_fonts_dir() -> PathBuf {
    if let Ok(win_dir) = std::env::var("WINDIR") {
        PathBuf::from(win_dir).join("Fonts")
    } else {
        PathBuf::from(r"C:\Windows\Fonts")
    }
}

#[cfg(target_os = "windows")]
pub fn windows_user_fonts_dir() -> Option<PathBuf> {
    std::env::var("LOCALAPPDATA")
        .ok()
        .map(|d| PathBuf::from(d).join("Microsoft").join("Windows").join("Fonts"))
}

#[cfg(target_os = "windows")]
pub fn resolve_windows_registry_font_path(hive_is_hklm: bool, raw_value: &str) -> PathBuf {
    let trimmed = raw_value.trim().trim_matches('"');
    let p = PathBuf::from(trimmed);
    if p.is_absolute() || trimmed.starts_with(r"\\") {
        p
    } else if hive_is_hklm {
        windows_fonts_dir().join(trimmed)
    } else if let Some(user_dir) = windows_user_fonts_dir() {
        user_dir.join(trimmed)
    } else {
        windows_fonts_dir().join(trimmed)
    }
}

#[cfg(target_os = "windows")]
pub fn read_windows_font_registry(hive_is_hklm: bool) -> Vec<(String, String)> {
    use windows_sys::Win32::Foundation::{ERROR_NO_MORE_ITEMS, ERROR_SUCCESS};
    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegEnumValueW, RegOpenKeyExW, HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE,
        KEY_READ, REG_EXPAND_SZ, REG_SZ,
    };

    let root = if hive_is_hklm {
        HKEY_LOCAL_MACHINE
    } else {
        HKEY_CURRENT_USER
    };
    let subkey = to_wide_null(std::ffi::OsStr::new(
        r"Software\Microsoft\Windows NT\CurrentVersion\Fonts",
    ));
    let mut hkey: HKEY = std::ptr::null_mut();
    let status = unsafe { RegOpenKeyExW(root, subkey.as_ptr(), 0, KEY_READ, &mut hkey) };
    if status != ERROR_SUCCESS {
        return Vec::new();
    }

    let mut out = Vec::new();
    let mut index: u32 = 0;
    let mut name_buf = vec![0u16; 1024];
    let mut data_buf = vec![0u8; 4096];

    loop {
        let mut name_len = name_buf.len() as u32;
        let mut data_len = data_buf.len() as u32;
        let mut reg_type: u32 = 0;
        let ret = unsafe {
            RegEnumValueW(
                hkey,
                index,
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
        index += 1;
        if ret != ERROR_SUCCESS {
            continue;
        }
        if reg_type != REG_SZ && reg_type != REG_EXPAND_SZ {
            continue;
        }
        let name = String::from_utf16_lossy(&name_buf[..name_len as usize]);
        let u16_len = (data_len as usize) / 2;
        let mut wide_val = Vec::with_capacity(u16_len);
        for chunk in data_buf[..u16_len * 2].chunks_exact(2) {
            wide_val.push(u16::from_le_bytes([chunk[0], chunk[1]]));
        }
        while wide_val.last() == Some(&0) {
            wide_val.pop();
        }
        let val = String::from_utf16_lossy(&wide_val).trim().to_string();
        if !name.is_empty() && !val.is_empty() {
            out.push((name, val));
        }
    }

    unsafe {
        RegCloseKey(hkey);
    }
    out
}

#[cfg(target_os = "windows")]
pub fn write_windows_font_registry_value(
    hive_is_hklm: bool,
    value_name: &str,
    value_data: &str,
) -> Result<(), String> {
    use windows_sys::Win32::Foundation::ERROR_SUCCESS;
    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegCreateKeyExW, RegSetValueExW, HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE,
        KEY_SET_VALUE, REG_OPTION_NON_VOLATILE, REG_SZ,
    };

    let root = if hive_is_hklm {
        HKEY_LOCAL_MACHINE
    } else {
        HKEY_CURRENT_USER
    };
    let subkey = to_wide_null(std::ffi::OsStr::new(
        r"Software\Microsoft\Windows NT\CurrentVersion\Fonts",
    ));
    let mut hkey: HKEY = std::ptr::null_mut();
    let status = unsafe {
        RegCreateKeyExW(
            root,
            subkey.as_ptr(),
            0,
            std::ptr::null(),
            REG_OPTION_NON_VOLATILE,
            KEY_SET_VALUE,
            std::ptr::null(),
            &mut hkey,
            std::ptr::null_mut(),
        )
    };
    if status != ERROR_SUCCESS {
        return Err(format!(
            "打开字体注册表失败 ({}, Win32={})",
            if hive_is_hklm { "HKLM" } else { "HKCU" },
            status
        ));
    }

    let wide_name = to_wide_null(std::ffi::OsStr::new(value_name));
    let wide_data = to_wide_null(std::ffi::OsStr::new(value_data));
    let byte_len = (wide_data.len() * std::mem::size_of::<u16>()) as u32;
    let ret = unsafe {
        RegSetValueExW(
            hkey,
            wide_name.as_ptr(),
            0,
            REG_SZ,
            wide_data.as_ptr() as *const u8,
            byte_len,
        )
    };
    unsafe {
        RegCloseKey(hkey);
    }
    if ret != ERROR_SUCCESS {
        return Err(format!(
            "写入字体注册表失败 ({}::{}, Win32={})",
            if hive_is_hklm { "HKLM" } else { "HKCU" },
            value_name,
            ret
        ));
    }
    Ok(())
}

#[cfg(target_os = "windows")]
#[allow(dead_code)]
pub fn delete_windows_font_registry_value(
    hive_is_hklm: bool,
    value_name: &str,
) -> Result<(), String> {
    use windows_sys::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS};
    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegDeleteValueW, RegOpenKeyExW, HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE,
        KEY_SET_VALUE,
    };

    let root = if hive_is_hklm {
        HKEY_LOCAL_MACHINE
    } else {
        HKEY_CURRENT_USER
    };
    let subkey = to_wide_null(std::ffi::OsStr::new(
        r"Software\Microsoft\Windows NT\CurrentVersion\Fonts",
    ));
    let mut hkey: HKEY = std::ptr::null_mut();
    let status = unsafe { RegOpenKeyExW(root, subkey.as_ptr(), 0, KEY_SET_VALUE, &mut hkey) };
    if status != ERROR_SUCCESS {
        return Err(format!(
            "打开字体注册表以删除值失败 ({}, Win32={})",
            if hive_is_hklm { "HKLM" } else { "HKCU" },
            status
        ));
    }
    let wide_name = to_wide_null(std::ffi::OsStr::new(value_name));
    let ret = unsafe { RegDeleteValueW(hkey, wide_name.as_ptr()) };
    unsafe {
        RegCloseKey(hkey);
    }
    if ret != ERROR_SUCCESS && ret != ERROR_FILE_NOT_FOUND {
        return Err(format!(
            "删除字体注册表值失败 ({}::{}, Win32={})",
            if hive_is_hklm { "HKLM" } else { "HKCU" },
            value_name,
            ret
        ));
    }
    Ok(())
}

/// Reuses opened HKLM/HKCU `...\CurrentVersion\Fonts` handles across bulk registry edits
/// so batch migration/rollback avoids hundreds of redundant `RegCreateKeyExW`/`RegCloseKey` pairs.
#[cfg(target_os = "windows")]
pub struct WindowsFontRegistryBatch {
    hklm: Option<windows_sys::Win32::System::Registry::HKEY>,
    hkcu: Option<windows_sys::Win32::System::Registry::HKEY>,
}

// Win32 HKEY handles are process-global kernel handles safe to send across threads when synchronized.
#[cfg(target_os = "windows")]
unsafe impl Send for WindowsFontRegistryBatch {}

#[cfg(target_os = "windows")]
impl WindowsFontRegistryBatch {
    pub fn new() -> Self {
        Self {
            hklm: None,
            hkcu: None,
        }
    }

    fn ensure_handle(
        &mut self,
        hive_is_hklm: bool,
    ) -> Result<windows_sys::Win32::System::Registry::HKEY, String> {
        use windows_sys::Win32::Foundation::ERROR_SUCCESS;
        use windows_sys::Win32::System::Registry::{
            RegCreateKeyExW, HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_SET_VALUE,
            REG_OPTION_NON_VOLATILE,
        };

        let slot = if hive_is_hklm {
            &mut self.hklm
        } else {
            &mut self.hkcu
        };
        if let Some(h) = *slot {
            return Ok(h);
        }

        let root = if hive_is_hklm {
            HKEY_LOCAL_MACHINE
        } else {
            HKEY_CURRENT_USER
        };
        let subkey = to_wide_null(std::ffi::OsStr::new(
            r"Software\Microsoft\Windows NT\CurrentVersion\Fonts",
        ));
        let mut hkey: HKEY = std::ptr::null_mut();
        let status = unsafe {
            RegCreateKeyExW(
                root,
                subkey.as_ptr(),
                0,
                std::ptr::null(),
                REG_OPTION_NON_VOLATILE,
                KEY_SET_VALUE,
                std::ptr::null(),
                &mut hkey,
                std::ptr::null_mut(),
            )
        };
        if status != ERROR_SUCCESS {
            return Err(format!(
                "打开字体注册表失败 ({}, Win32={})",
                if hive_is_hklm { "HKLM" } else { "HKCU" },
                status
            ));
        }
        *slot = Some(hkey);
        Ok(hkey)
    }

    pub fn set_value(
        &mut self,
        hive_is_hklm: bool,
        value_name: &str,
        value_data: &str,
    ) -> Result<(), String> {
        use windows_sys::Win32::Foundation::ERROR_SUCCESS;
        use windows_sys::Win32::System::Registry::{RegSetValueExW, REG_SZ};

        let hkey = self.ensure_handle(hive_is_hklm)?;
        let wide_name = to_wide_null(std::ffi::OsStr::new(value_name));
        let wide_data = to_wide_null(std::ffi::OsStr::new(value_data));
        let byte_len = (wide_data.len() * std::mem::size_of::<u16>()) as u32;
        let ret = unsafe {
            RegSetValueExW(
                hkey,
                wide_name.as_ptr(),
                0,
                REG_SZ,
                wide_data.as_ptr() as *const u8,
                byte_len,
            )
        };
        if ret != ERROR_SUCCESS {
            return Err(format!(
                "写入字体注册表失败 ({}::{}, Win32={})",
                if hive_is_hklm { "HKLM" } else { "HKCU" },
                value_name,
                ret
            ));
        }
        Ok(())
    }

    pub fn delete_value(&mut self, hive_is_hklm: bool, value_name: &str) -> Result<(), String> {
        use windows_sys::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS};
        use windows_sys::Win32::System::Registry::RegDeleteValueW;

        let hkey = self.ensure_handle(hive_is_hklm)?;
        let wide_name = to_wide_null(std::ffi::OsStr::new(value_name));
        let ret = unsafe { RegDeleteValueW(hkey, wide_name.as_ptr()) };
        if ret != ERROR_SUCCESS && ret != ERROR_FILE_NOT_FOUND {
            return Err(format!(
                "删除字体注册表值失败 ({}::{}, Win32={})",
                if hive_is_hklm { "HKLM" } else { "HKCU" },
                value_name,
                ret
            ));
        }
        Ok(())
    }
}

#[cfg(target_os = "windows")]
impl Drop for WindowsFontRegistryBatch {
    fn drop(&mut self) {
        use windows_sys::Win32::System::Registry::RegCloseKey;
        if let Some(h) = self.hklm.take() {
            unsafe {
                RegCloseKey(h);
            }
        }
        if let Some(h) = self.hkcu.take() {
            unsafe {
                RegCloseKey(h);
            }
        }
    }
}

/// Returns normalized lowercase paths for ALL fonts registered in Windows HKLM + HKCU Fonts keys.
#[cfg(target_os = "windows")]
pub fn list_windows_installed_font_paths() -> HashSet<String> {
    let mut out = HashSet::new();
    for hive_is_hklm in [true, false] {
        for (_name, raw_val) in read_windows_font_registry(hive_is_hklm) {
            let resolved = resolve_windows_registry_font_path(hive_is_hklm, &raw_val);
            out.insert(crate::db::normalize_dir_path_key(&resolved.to_string_lossy()));
        }
    }
    out
}

#[cfg(not(target_os = "windows"))]
pub fn list_windows_installed_font_paths() -> HashSet<String> {
    HashSet::new()
}

/// Returns existing physical font files registered via external absolute paths (shortcut-installed)
/// outside `C:\Windows\Fonts` and `%LOCALAPPDATA%\Microsoft\Windows\Fonts`.
#[cfg(target_os = "windows")]
pub fn list_windows_external_shortcut_font_files() -> Vec<PathBuf> {
    let win_fonts = crate::db::normalize_dir_path_key(&windows_fonts_dir().to_string_lossy());
    let user_fonts = windows_user_fonts_dir()
        .map(|d| crate::db::normalize_dir_path_key(&d.to_string_lossy()));
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for hive_is_hklm in [true, false] {
        for (_name, raw_val) in read_windows_font_registry(hive_is_hklm) {
            let resolved = resolve_windows_registry_font_path(hive_is_hklm, &raw_val);
            let norm = crate::db::normalize_dir_path_key(&resolved.to_string_lossy());
            if norm.starts_with(&format!("{}/", win_fonts)) {
                continue;
            }
            if let Some(ref uf) = user_fonts {
                if norm.starts_with(&format!("{}/", uf)) {
                    continue;
                }
            }
            if resolved.is_file() && seen.insert(norm) {
                out.push(resolved);
            }
        }
    }
    out
}

#[cfg(not(target_os = "windows"))]
pub fn list_windows_external_shortcut_font_files() -> Vec<PathBuf> {
    Vec::new()
}

/// Grants Read & Execute inherited permissions to `ALL APPLICATION PACKAGES` (S-1-15-2-1)
/// and `LOCAL SERVICE` (S-1-5-19) so DirectWrite / UWP / Edge / Office / FontCache can load
/// shortcut-installed fonts cleanly from the target directory.
#[cfg(target_os = "windows")]
pub fn ensure_dir_font_read_acl(dir: &Path) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x08000000;
    if !dir.is_dir() {
        return Err(format!("目标目录不存在: {}", dir.display()));
    }
    let dir_str = dir.to_string_lossy().to_string();
    let out = std::process::Command::new("icacls.exe")
        .creation_flags(CREATE_NO_WINDOW)
        .args([
            &dir_str,
            "/grant",
            "*S-1-15-2-1:(OI)(CI)(RX)",
            "/grant",
            "*S-1-5-19:(OI)(CI)(RX)",
            "/C",
            "/Q",
        ])
        .output()
        .map_err(|e| format!("调用 icacls 配置目录字体读取权限失败: {}", e))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        let stdout = String::from_utf8_lossy(&out.stdout);
        return Err(format!(
            "icacls 权限配置未完全成功: {} {}",
            stderr.trim(),
            stdout.trim()
        ));
    }
    Ok(())
}

#[cfg(target_os = "windows")]
fn to_wide_null(s: &std::ffi::OsStr) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;
    s.encode_wide().chain(std::iter::once(0)).collect()
}

#[cfg(target_os = "windows")]
fn is_woff2_path(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("woff2"))
        .unwrap_or(false)
}

#[cfg(target_os = "windows")]
fn to_win_path_wide_null(path: &Path) -> Vec<u16> {
    let raw = path.to_string_lossy();
    if raw.contains('/') {
        let normalized = raw.replace('/', "\\");
        normalized.encode_utf16().chain(std::iter::once(0)).collect()
    } else {
        to_wide_null(path.as_os_str())
    }
}

#[cfg(target_os = "windows")]
fn broadcast_font_change() {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        PostMessageW, HWND_BROADCAST, WM_FONTCHANGE,
    };
    // Non-blocking broadcast avoids stalling 400ms per hung/slow top-level window.
    unsafe {
        let _ = PostMessageW(HWND_BROADCAST, WM_FONTCHANGE, 0, 0);
    }
}

#[cfg(target_os = "windows")]
fn activate_os_font(path: &Path) -> Result<(), String> {
    activate_os_font_no_broadcast(path)?;
    broadcast_font_change();
    Ok(())
}

#[cfg(target_os = "windows")]
fn deactivate_os_font(path: &Path) -> Result<(), String> {
    deactivate_os_font_no_broadcast(path)?;
    broadcast_font_change();
    Ok(())
}

#[cfg(any(target_os = "macos", test))]
const K_CT_FONT_MANAGER_SCOPE_PERSISTENT: u32 = 2;
#[cfg(any(target_os = "macos", test))]
const K_CT_FONT_MANAGER_SCOPE_SESSION: u32 = 3;

#[cfg(any(target_os = "macos", test))]
const K_CT_FONT_MANAGER_ERROR_FILE_NOT_FOUND: isize = 101;
#[cfg(any(target_os = "macos", test))]
const K_CT_FONT_MANAGER_ERROR_INSUFFICIENT_PERMISSIONS: isize = 102;
#[cfg(any(target_os = "macos", test))]
const K_CT_FONT_MANAGER_ERROR_UNRECOGNIZED_FORMAT: isize = 103;
#[cfg(any(target_os = "macos", test))]
const K_CT_FONT_MANAGER_ERROR_INVALID_FONT_DATA: isize = 104;
#[cfg(any(target_os = "macos", test))]
const K_CT_FONT_MANAGER_ERROR_ALREADY_REGISTERED: isize = 105;
#[cfg(any(target_os = "macos", test))]
const K_CT_FONT_MANAGER_ERROR_NOT_REGISTERED: isize = 201;
#[cfg(any(target_os = "macos", test))]
const K_CT_FONT_MANAGER_ERROR_DUPLICATED_NAME: isize = 305;

#[cfg(any(target_os = "macos", test))]
#[derive(Debug, PartialEq, Eq)]
enum CoreTextRegisterOutcome {
    AlreadyActive,
    DuplicatedName,
    Fatal(String),
}

#[cfg(any(target_os = "macos", test))]
#[derive(Debug, PartialEq, Eq)]
enum CoreTextUnregisterOutcome {
    NotRegistered,
    Fatal(String),
}

#[cfg(any(target_os = "macos", test))]
fn describe_coretext_error_code(code: Option<isize>) -> &'static str {
    match code {
        Some(K_CT_FONT_MANAGER_ERROR_FILE_NOT_FOUND) => "文件不存在或无法访问",
        Some(K_CT_FONT_MANAGER_ERROR_INSUFFICIENT_PERMISSIONS) => "权限不足（可能受 macOS 目录保护限制）",
        Some(K_CT_FONT_MANAGER_ERROR_UNRECOGNIZED_FORMAT) => "无法识别的字体格式（文件可能已损坏）",
        Some(K_CT_FONT_MANAGER_ERROR_INVALID_FONT_DATA) => "字体数据无效或已损坏",
        Some(K_CT_FONT_MANAGER_ERROR_ALREADY_REGISTERED) => "字体已注册",
        Some(K_CT_FONT_MANAGER_ERROR_NOT_REGISTERED) => "字体未注册",
        Some(K_CT_FONT_MANAGER_ERROR_DUPLICATED_NAME) => "系统中已存在同名字体",
        _ => "CoreText 操作失败",
    }
}

#[cfg(any(target_os = "macos", test))]
fn interpret_coretext_register_error(
    path_display: &str,
    code: Option<isize>,
    detail: Option<&str>,
) -> CoreTextRegisterOutcome {
    match code {
        Some(K_CT_FONT_MANAGER_ERROR_ALREADY_REGISTERED) => CoreTextRegisterOutcome::AlreadyActive,
        Some(K_CT_FONT_MANAGER_ERROR_DUPLICATED_NAME) => CoreTextRegisterOutcome::DuplicatedName,
        _ => {
            let reason = describe_coretext_error_code(code);
            let msg = match (code, detail) {
                (Some(c), Some(d)) => format!(
                    "macOS CoreText 激活字体失败 (code={}, {}): {} [{}]",
                    c, reason, path_display, d
                ),
                (Some(c), None) => format!(
                    "macOS CoreText 激活字体失败 (code={}, {}): {}",
                    c, reason, path_display
                ),
                (None, Some(d)) => format!(
                    "macOS CoreText 激活字体失败 ({}): {} [{}]",
                    reason, path_display, d
                ),
                (None, None) => format!(
                    "macOS CoreText 激活字体失败 ({}): {}",
                    reason, path_display
                ),
            };
            CoreTextRegisterOutcome::Fatal(msg)
        }
    }
}

#[cfg(any(target_os = "macos", test))]
fn interpret_coretext_unregister_error(
    path_display: &str,
    code: Option<isize>,
    detail: Option<&str>,
) -> CoreTextUnregisterOutcome {
    if code == Some(K_CT_FONT_MANAGER_ERROR_NOT_REGISTERED) {
        return CoreTextUnregisterOutcome::NotRegistered;
    }
    let reason = describe_coretext_error_code(code);
    let msg = match (code, detail) {
        (Some(c), Some(d)) => format!(
            "macOS CoreText 停用字体失败 (code={}, {}): {} [{}]",
            c, reason, path_display, d
        ),
        (Some(c), None) => format!(
            "macOS CoreText 停用字体失败 (code={}, {}): {}",
            c, reason, path_display
        ),
        (None, Some(d)) => format!(
            "macOS CoreText 停用字体失败 ({}): {} [{}]",
            reason, path_display, d
        ),
        (None, None) => format!(
            "macOS CoreText 停用字体失败 ({}): {}",
            reason, path_display
        ),
    };
    CoreTextUnregisterOutcome::Fatal(msg)
}

#[cfg(any(target_os = "macos", test))]
fn macos_session_staging_dir(home: &Path) -> PathBuf {
    home.join("Library")
        .join("Caches")
        .join("ShibaFont")
        .join("session-fonts")
}

#[cfg(any(target_os = "macos", test))]
fn normalize_posix_prefix_key(path: &Path) -> String {
    let mut s = path.to_string_lossy().replace('\\', "/").to_ascii_lowercase();
    while s.len() > 1 && s.ends_with('/') {
        s.pop();
    }
    s
}

#[cfg(any(target_os = "macos", test))]
fn posix_path_is_under(path: &Path, dir: &Path) -> bool {
    let p = normalize_posix_prefix_key(path);
    let d = normalize_posix_prefix_key(dir);
    p == d || (p.starts_with(&d) && p.as_bytes().get(d.len()) == Some(&b'/'))
}

/// On macOS 10.15+, `fontd` (and other user-session apps) often cannot read font files located
/// inside TCC-protected directories such as `~/Documents`, `~/Desktop`, `~/Downloads`, or
/// external volumes, and copied files may carry `com.apple.quarantine` / `com.apple.macl` xattrs.
/// Stage any non-Library font into `~/Library/Caches/ShibaFont/session-fonts` before registering.
#[cfg(any(target_os = "macos", test))]
fn macos_path_needs_session_staging(path: &Path, home: Option<&Path>) -> bool {
    if posix_path_is_under(path, Path::new("/System/Library/Fonts"))
        || posix_path_is_under(path, Path::new("/Library/Fonts"))
    {
        return false;
    }
    if let Some(h) = home {
        if posix_path_is_under(path, &h.join("Library").join("Fonts"))
            || posix_path_is_under(path, &macos_session_staging_dir(h))
        {
            return false;
        }
    }
    true
}

#[cfg(any(target_os = "macos", test))]
fn fnv1a_64(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for &b in bytes {
        hash ^= b as u64;
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}

#[cfg(any(target_os = "macos", test))]
fn macos_staged_font_path(src: &Path, home: &Path) -> PathBuf {
    let key = src.to_string_lossy();
    let hash = fnv1a_64(key.as_bytes());
    let ext = src
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.trim().to_ascii_lowercase())
        .filter(|e| !e.is_empty() && e.bytes().all(|b| b.is_ascii_alphanumeric()))
        .unwrap_or_else(|| "ttf".to_string());
    macos_session_staging_dir(home).join(format!("{:016x}.{}", hash, ext))
}

/// Copies a font file by reading its raw bytes and writing a fresh regular file so macOS
/// extended attributes (`com.apple.quarantine`, `com.apple.macl`) are not propagated.
#[cfg(any(target_os = "macos", test))]
fn write_clean_font_copy(src: &Path, dst: &Path) -> Result<(), String> {
    if src == dst {
        return Ok(());
    }
    let src_meta = std::fs::metadata(src)
        .map_err(|e| format!("读取字体文件元数据失败 ({}): {}", src.display(), e))?;
    if let Ok(dst_meta) = std::fs::metadata(dst) {
        let same_len = dst_meta.len() == src_meta.len() && dst_meta.len() > 0;
        let fresh_enough = match (src_meta.modified(), dst_meta.modified()) {
            (Ok(sm), Ok(dm)) => dm >= sm,
            _ => false,
        };
        if same_len && fresh_enough {
            return Ok(());
        }
    }
    if let Some(parent) = dst.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("创建 macOS 字体缓存目录失败 ({}): {}", parent.display(), e))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(parent, std::fs::Permissions::from_mode(0o755));
        }
    }
    let bytes = std::fs::read(src)
        .map_err(|e| format!("读取字体文件失败 ({}): {}", src.display(), e))?;
    let tmp_name = format!(
        ".{}.{}.tmp",
        dst.file_name().and_then(|n| n.to_str()).unwrap_or("font"),
        std::process::id()
    );
    let tmp_path = dst
        .parent()
        .map(|p| p.join(&tmp_name))
        .unwrap_or_else(|| PathBuf::from(&tmp_name));
    std::fs::write(&tmp_path, &bytes)
        .map_err(|e| format!("写入 macOS 字体缓存失败 ({}): {}", dst.display(), e))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&tmp_path, std::fs::Permissions::from_mode(0o644));
    }
    if let Err(rename_err) = std::fs::rename(&tmp_path, dst) {
        let _ = std::fs::remove_file(&tmp_path);
        std::fs::write(dst, &bytes).map_err(|e| {
            format!(
                "写入 macOS 字体缓存失败 ({}): {}; rename error: {}",
                dst.display(),
                e,
                rename_err
            )
        })?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(dst, std::fs::Permissions::from_mode(0o644));
        }
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn resolve_macos_staged_path(path: &Path) -> Option<PathBuf> {
    let home = dirs::home_dir()?;
    if macos_path_needs_session_staging(path, Some(&home)) {
        Some(macos_staged_font_path(path, &home))
    } else {
        None
    }
}

#[cfg(target_os = "macos")]
fn activate_os_font(path: &Path) -> Result<(), String> {
    let register_path = if let Some(staged) = resolve_macos_staged_path(path) {
        write_clean_font_copy(path, &staged)?;
        staged
    } else {
        path.to_path_buf()
    };
    coretext_mac::activate_font(path, &register_path)
}

#[cfg(target_os = "macos")]
fn deactivate_os_font(path: &Path) -> Result<(), String> {
    let staged = resolve_macos_staged_path(path);
    coretext_mac::deactivate_font(path, staged.as_deref())
}

#[cfg(target_os = "macos")]
mod coretext_mac {
    use std::ffi::c_void;
    use std::path::Path;

    use super::{
        interpret_coretext_register_error, interpret_coretext_unregister_error,
        CoreTextRegisterOutcome, CoreTextUnregisterOutcome, K_CT_FONT_MANAGER_SCOPE_PERSISTENT,
        K_CT_FONT_MANAGER_SCOPE_SESSION,
    };

    type CFStringRef = *const c_void;
    type CFURLRef = *const c_void;
    type CFAllocatorRef = *const c_void;
    type CFErrorRef = *mut c_void;

    const K_CF_URL_POSIX_PATH_STYLE: isize = 0;
    const K_CF_STRING_ENCODING_UTF8: u32 = 0x0800_0100;

    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFStringCreateWithBytes(
            alloc: CFAllocatorRef,
            bytes: *const u8,
            num_bytes: isize,
            encoding: u32,
            is_external_representation: u8,
        ) -> CFStringRef;
        fn CFStringGetLength(the_string: CFStringRef) -> isize;
        fn CFStringGetMaximumSizeForEncoding(length: isize, encoding: u32) -> isize;
        fn CFStringGetCString(
            the_string: CFStringRef,
            buffer: *mut u8,
            buffer_size: isize,
            encoding: u32,
        ) -> u8;
        fn CFURLCreateWithFileSystemPath(
            allocator: CFAllocatorRef,
            file_path: CFStringRef,
            path_style: isize,
            is_directory: u8,
        ) -> CFURLRef;
        fn CFErrorGetCode(err: CFErrorRef) -> isize;
        fn CFErrorGetDomain(err: CFErrorRef) -> CFStringRef;
        fn CFErrorCopyDescription(err: CFErrorRef) -> CFStringRef;
        fn CFRelease(cf: *const c_void);
    }

    #[link(name = "CoreText", kind = "framework")]
    extern "C" {
        fn CTFontManagerRegisterFontsForURL(
            font_url: CFURLRef,
            scope: u32,
            error: *mut CFErrorRef,
        ) -> u8;
        fn CTFontManagerUnregisterFontsForURL(
            font_url: CFURLRef,
            scope: u32,
            error: *mut CFErrorRef,
        ) -> u8;
    }

    unsafe fn cf_string_to_rust(cf_str: CFStringRef) -> Option<String> {
        if cf_str.is_null() {
            return None;
        }
        let len = CFStringGetLength(cf_str);
        let max_size = CFStringGetMaximumSizeForEncoding(len, K_CF_STRING_ENCODING_UTF8) + 1;
        if max_size <= 0 {
            return None;
        }
        let mut buf = vec![0u8; max_size as usize];
        let ok = CFStringGetCString(
            cf_str,
            buf.as_mut_ptr(),
            max_size,
            K_CF_STRING_ENCODING_UTF8,
        );
        if ok == 0 {
            return None;
        }
        let nul = buf.iter().position(|&b| b == 0).unwrap_or(buf.len());
        Some(String::from_utf8_lossy(&buf[..nul]).into_owned())
    }

    unsafe fn extract_and_release_cf_error(err: CFErrorRef) -> (Option<isize>, Option<String>) {
        if err.is_null() {
            return (None, None);
        }
        let code = CFErrorGetCode(err);
        let domain = cf_string_to_rust(CFErrorGetDomain(err));
        let desc_cf = CFErrorCopyDescription(err);
        let desc = cf_string_to_rust(desc_cf);
        if !desc_cf.is_null() {
            CFRelease(desc_cf);
        }
        CFRelease(err as *const c_void);
        let detail = match (domain, desc) {
            (Some(d), Some(m)) => Some(format!("{}: {}", d, m)),
            (None, Some(m)) => Some(m),
            (Some(d), None) => Some(d),
            (None, None) => None,
        };
        (Some(code), detail)
    }

    unsafe fn create_cf_url_for_path(path: &Path) -> Result<CFURLRef, String> {
        let s = path.to_string_lossy();
        let bytes = s.as_bytes();
        let cf_str = CFStringCreateWithBytes(
            std::ptr::null(),
            bytes.as_ptr(),
            bytes.len() as isize,
            K_CF_STRING_ENCODING_UTF8,
            0,
        );
        if cf_str.is_null() {
            return Err("CFStringCreateWithBytes failed".into());
        }
        let cf_url = CFURLCreateWithFileSystemPath(
            std::ptr::null(),
            cf_str,
            K_CF_URL_POSIX_PATH_STYLE,
            0,
        );
        CFRelease(cf_str);
        if cf_url.is_null() {
            return Err("CFURLCreateWithFileSystemPath failed".into());
        }
        Ok(cf_url)
    }

    fn try_register_url(path: &Path, scope: u32) -> Result<(), CoreTextRegisterOutcome> {
        let path_display = path.to_string_lossy();
        unsafe {
            let cf_url = match create_cf_url_for_path(path) {
                Ok(u) => u,
                Err(e) => return Err(CoreTextRegisterOutcome::Fatal(e)),
            };
            let mut err: CFErrorRef = std::ptr::null_mut();
            let ok = CTFontManagerRegisterFontsForURL(cf_url, scope, &mut err);
            CFRelease(cf_url);
            if ok != 0 {
                if !err.is_null() {
                    CFRelease(err as *const c_void);
                }
                return Ok(());
            }
            let (code, detail) = extract_and_release_cf_error(err);
            Err(interpret_coretext_register_error(
                &path_display,
                code,
                detail.as_deref(),
            ))
        }
    }

    fn try_unregister_url(path: &Path, scope: u32) -> Result<(), CoreTextUnregisterOutcome> {
        let path_display = path.to_string_lossy();
        unsafe {
            let cf_url = match create_cf_url_for_path(path) {
                Ok(u) => u,
                Err(e) => return Err(CoreTextUnregisterOutcome::Fatal(e)),
            };
            let mut err: CFErrorRef = std::ptr::null_mut();
            let ok = CTFontManagerUnregisterFontsForURL(cf_url, scope, &mut err);
            CFRelease(cf_url);
            if ok != 0 {
                if !err.is_null() {
                    CFRelease(err as *const c_void);
                }
                return Ok(());
            }
            let (code, detail) = extract_and_release_cf_error(err);
            Err(interpret_coretext_unregister_error(
                &path_display,
                code,
                detail.as_deref(),
            ))
        }
    }

    pub fn activate_font(original_path: &Path, register_path: &Path) -> Result<(), String> {
        match try_register_url(register_path, K_CT_FONT_MANAGER_SCOPE_SESSION) {
            Ok(()) | Err(CoreTextRegisterOutcome::AlreadyActive) => Ok(()),
            Err(CoreTextRegisterOutcome::DuplicatedName) => {
                // Earlier ShibaFont versions mistakenly used Persistent scope (2) directly on the
                // original path; clear any stale registration and retry session registration once.
                let _ = try_unregister_url(original_path, K_CT_FONT_MANAGER_SCOPE_PERSISTENT);
                let _ = try_unregister_url(original_path, K_CT_FONT_MANAGER_SCOPE_SESSION);
                match try_register_url(register_path, K_CT_FONT_MANAGER_SCOPE_SESSION) {
                    Ok(())
                    | Err(CoreTextRegisterOutcome::AlreadyActive)
                    | Err(CoreTextRegisterOutcome::DuplicatedName) => Ok(()),
                    Err(CoreTextRegisterOutcome::Fatal(msg)) => Err(msg),
                }
            }
            Err(CoreTextRegisterOutcome::Fatal(msg)) => Err(msg),
        }
    }

    pub fn deactivate_font(original_path: &Path, staged_path: Option<&Path>) -> Result<(), String> {
        let mut last_err: Option<String> = None;
        if let Some(staged) = staged_path {
            match try_unregister_url(staged, K_CT_FONT_MANAGER_SCOPE_SESSION) {
                Ok(()) | Err(CoreTextUnregisterOutcome::NotRegistered) => {}
                Err(CoreTextUnregisterOutcome::Fatal(msg)) => {
                    let _ = try_unregister_url(staged, K_CT_FONT_MANAGER_SCOPE_PERSISTENT);
                    last_err = Some(msg);
                }
            }
            let _ = std::fs::remove_file(staged);
        }

        // Also clean up any legacy direct registration (session or persistent) on original_path.
        let _ = try_unregister_url(original_path, K_CT_FONT_MANAGER_SCOPE_SESSION);
        let _ = try_unregister_url(original_path, K_CT_FONT_MANAGER_SCOPE_PERSISTENT);

        if let Some(err) = last_err {
            return Err(err);
        }
        Ok(())
    }
}

#[cfg(target_os = "linux")]
fn session_font_dir() -> Option<std::path::PathBuf> {
    dirs::home_dir().map(|h| h.join(".local/share/fonts/ShibaFont-Session"))
}

#[cfg(target_os = "linux")]
fn activate_os_font(path: &Path) -> Result<(), String> {
    let dir = session_font_dir().ok_or("Cannot resolve home dir")?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let name = path.file_name().ok_or("Invalid filename")?;
    let dst = dir.join(name);
    if !dst.exists() {
        std::os::unix::fs::symlink(path, &dst)
            .or_else(|_| std::fs::copy(path, &dst).map(|_| ()))
            .map_err(|e| e.to_string())?;
    }
    let _ = std::process::Command::new("fc-cache").arg("-f").output();
    Ok(())
}

#[cfg(target_os = "linux")]
fn deactivate_os_font(path: &Path) -> Result<(), String> {
    if let (Some(dir), Some(name)) = (session_font_dir(), path.file_name()) {
        let dst = dir.join(name);
        if dst.exists() {
            let _ = std::fs::remove_file(dst);
            let _ = std::process::Command::new("fc-cache").arg("-f").output();
        }
    }
    Ok(())
}

#[cfg(test)]
mod macos_activation_tests {
    use super::*;

    #[test]
    fn coretext_scope_constants_match_apple_sdk() {
        assert_eq!(K_CT_FONT_MANAGER_SCOPE_PERSISTENT, 2);
        assert_eq!(K_CT_FONT_MANAGER_SCOPE_SESSION, 3);
    }

    #[test]
    fn coretext_error_interpretation_handles_idempotent_and_fatal_codes() {
        assert_eq!(
            interpret_coretext_register_error("/tmp/a.ttf", Some(105), None),
            CoreTextRegisterOutcome::AlreadyActive
        );
        assert_eq!(
            interpret_coretext_register_error("/tmp/a.ttf", Some(305), None),
            CoreTextRegisterOutcome::DuplicatedName
        );
        match interpret_coretext_register_error(
            "/tmp/a.ttf",
            Some(102),
            Some("com.apple.CoreText.CTFontManagerErrorDomain: permission denied"),
        ) {
            CoreTextRegisterOutcome::Fatal(msg) => {
                assert!(msg.contains("code=102"));
                assert!(msg.contains("/tmp/a.ttf"));
                assert!(msg.contains("permission denied"));
            }
            other => panic!("expected Fatal, got {:?}", other),
        }

        assert_eq!(
            interpret_coretext_unregister_error("/tmp/a.ttf", Some(201), None),
            CoreTextUnregisterOutcome::NotRegistered
        );
    }

    #[test]
    fn macos_staging_targets_tcc_protected_and_custom_paths_but_skips_library_fonts() {
        let home = Path::new("/Users/sunminghua");
        assert!(macos_path_needs_session_staging(
            Path::new("/Users/sunminghua/Documents/ShibaFont/cloud-cache/8d1cead1150f42e5.ttf"),
            Some(home),
        ));
        assert!(macos_path_needs_session_staging(
            Path::new("/Users/sunminghua/Desktop/font.otf"),
            Some(home),
        ));
        assert!(macos_path_needs_session_staging(
            Path::new("/Volumes/External/Fonts/demo.ttf"),
            Some(home),
        ));
        assert!(!macos_path_needs_session_staging(
            Path::new("/Users/sunminghua/Library/Fonts/demo.ttf"),
            Some(home),
        ));
        assert!(!macos_path_needs_session_staging(
            Path::new("/Library/Fonts/Arial.ttf"),
            Some(home),
        ));
        assert!(!macos_path_needs_session_staging(
            Path::new("/System/Library/Fonts/SFNS.ttf"),
            Some(home),
        ));
        assert!(!macos_path_needs_session_staging(
            Path::new("/Users/sunminghua/Library/Caches/ShibaFont/session-fonts/0123456789abcdef.ttf"),
            Some(home),
        ));
    }

    #[test]
    fn macos_staged_font_path_is_deterministic_ascii_and_preserves_ext() {
        let home = Path::new("/Users/sunminghua");
        let src = Path::new("/Users/sunminghua/Documents/ShibaFont/字库江湖古风体.OTF");
        let p1 = macos_staged_font_path(src, home);
        let p2 = macos_staged_font_path(src, home);
        assert_eq!(p1, p2);
        assert!(p1.starts_with(macos_session_staging_dir(home)));
        let fname = p1.file_name().unwrap().to_string_lossy();
        assert!(fname.ends_with(".otf"));
        assert!(fname.is_ascii());
    }

    #[test]
    fn write_clean_font_copy_copies_and_updates_bytes() {
        let dir = std::env::temp_dir().join(format!(
            "shibafont_mac_stage_test_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let src = dir.join("src.ttf");
        let dst = dir.join("staged").join("dst.ttf");
        let payload = b"\x00\x01\x00\x00fake-ttf-payload";
        std::fs::write(&src, payload).unwrap();

        write_clean_font_copy(&src, &dst).unwrap();
        assert_eq!(std::fs::read(&dst).unwrap(), payload);

        let updated = b"\x00\x01\x00\x00updated-ttf-payload-longer";
        std::fs::write(&src, updated).unwrap();
        write_clean_font_copy(&src, &dst).unwrap();
        assert_eq!(std::fs::read(&dst).unwrap(), updated);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn windows_woff2_activation_returns_clear_error() {
        let dir = std::env::temp_dir().join(format!(
            "shibafont_woff2_test_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let woff2 = dir.join("demo.woff2");
        std::fs::write(&woff2, b"wOF2dummy").unwrap();

        let act = SessionActivator::default();
        let err = act.activate(woff2.to_str().unwrap()).unwrap_err();
        assert!(err.contains("WOFF2"));
        assert!(!act.is_active(woff2.to_str().unwrap()));

        let _ = std::fs::remove_dir_all(&dir);
    }
}
