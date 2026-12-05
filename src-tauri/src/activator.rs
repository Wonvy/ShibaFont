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
    pub fn activate(&self, file_path: &str) -> Result<(), String> {
        let path = Path::new(file_path);
        if !path.is_file() {
            return Err(format!("字体文件不存在: {}", file_path));
        }
        activate_os_font(path)?;
        if let Ok(mut set) = self.active_paths.lock() {
            set.insert(file_path.to_string());
        }
        Ok(())
    }

    pub fn deactivate(&self, file_path: &str) -> Result<(), String> {
        let path = Path::new(file_path);
        deactivate_os_font(path)?;
        if let Ok(mut set) = self.active_paths.lock() {
            set.remove(file_path);
        }
        Ok(())
    }

    pub fn deactivate_all(&self) {
        let paths: Vec<String> = {
            let Ok(mut set) = self.active_paths.lock() else {
                return;
            };
            set.drain().collect()
        };
        for p in paths {
            let _ = deactivate_os_font(Path::new(&p));
        }
    }
}

/// Permanently install a font file into the current user's OS font library (no elevation needed).
pub fn install_font_for_user(path: &Path, display_name: &str) -> Result<PathBuf, String> {
    let _ = display_name;
    if !path.is_file() {
        return Err(format!("字体文件不存在: {}", path.display()));
    }
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "无效的字体文件名".to_string())?;

    #[cfg(target_os = "windows")]
    {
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
        let ext = path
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
        // reg.exe is a console program; without this a console window flashes up.
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        let status = std::process::Command::new("reg.exe")
            .creation_flags(CREATE_NO_WINDOW)
            .args([
                "add",
                r"HKCU\Software\Microsoft\Windows NT\CurrentVersion\Fonts",
                "/v",
                &reg_name,
                "/t",
                "REG_SZ",
                "/d",
                &dest_str,
                "/f",
            ])
            .output()
            .map_err(|e| format!("写入用户字体注册表失败: {}", e))?;
        if !status.status.success() {
            let err_txt = String::from_utf8_lossy(&status.stderr);
            return Err(format!("写入用户字体注册表失败: {}", err_txt.trim()));
        }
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
            std::fs::copy(path, &dest).map_err(|e| e.to_string())?;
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

#[cfg(target_os = "windows")]
fn to_wide_null(s: &std::ffi::OsStr) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;
    s.encode_wide().chain(std::iter::once(0)).collect()
}

#[cfg(target_os = "windows")]
fn broadcast_font_change() {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        SendMessageTimeoutW, HWND_BROADCAST, SMTO_ABORTIFHUNG, WM_FONTCHANGE,
    };
    unsafe {
        SendMessageTimeoutW(
            HWND_BROADCAST,
            WM_FONTCHANGE,
            0,
            0,
            SMTO_ABORTIFHUNG,
            400,
            std::ptr::null_mut(),
        );
    }
}

#[cfg(target_os = "windows")]
fn activate_os_font(path: &Path) -> Result<(), String> {
    use windows_sys::Win32::Graphics::Gdi::AddFontResourceW;
    let wide = to_wide_null(path.as_os_str());
    let added = unsafe { AddFontResourceW(wide.as_ptr()) };
    if added == 0 {
        return Err(format!("Windows 字体临时注册失败: {}", path.display()));
    }
    broadcast_font_change();
    Ok(())
}

#[cfg(target_os = "windows")]
fn deactivate_os_font(path: &Path) -> Result<(), String> {
    use windows_sys::Win32::Graphics::Gdi::RemoveFontResourceW;
    let wide = to_wide_null(path.as_os_str());
    unsafe {
        RemoveFontResourceW(wide.as_ptr());
    }
    broadcast_font_change();
    Ok(())
}

#[cfg(target_os = "macos")]
fn activate_os_font(path: &Path) -> Result<(), String> {
    // Use CoreText via swift/python or AppleScript fallback if CoreText FFI isn't linked;
    // link CoreText directly for zero-overhead session registration.
    coretext_mac::register_font(path, true)
}

#[cfg(target_os = "macos")]
fn deactivate_os_font(path: &Path) -> Result<(), String> {
    coretext_mac::register_font(path, false)
}

#[cfg(target_os = "macos")]
mod coretext_mac {
    use std::ffi::c_void;
    use std::path::Path;

    type CFStringRef = *const c_void;
    type CFURLRef = *const c_void;
    type CFAllocatorRef = *const c_void;
    type CFErrorRef = *mut c_void;

    const K_CF_URL_POSIX_PATH_STYLE: i64 = 0;
    const K_CT_FONT_MANAGER_SCOPE_SESSION: u32 = 2;

    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFStringCreateWithBytes(
            alloc: CFAllocatorRef,
            bytes: *const u8,
            num_bytes: isize,
            encoding: u32,
            is_external_representation: u8,
        ) -> CFStringRef;
        fn CFURLCreateWithFileSystemPath(
            allocator: CFAllocatorRef,
            file_path: CFStringRef,
            path_style: i64,
            is_directory: u8,
        ) -> CFURLRef;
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

    pub fn register_font(path: &Path, register: bool) -> Result<(), String> {
        let s = path.to_string_lossy();
        let bytes = s.as_bytes();
        unsafe {
            let cf_str = CFStringCreateWithBytes(
                std::ptr::null(),
                bytes.as_ptr(),
                bytes.len() as isize,
                0x08000100, // kCFStringEncodingUTF8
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
            let mut err: CFErrorRef = std::ptr::null_mut();
            let ok = if register {
                CTFontManagerRegisterFontsForURL(cf_url, K_CT_FONT_MANAGER_SCOPE_SESSION, &mut err)
            } else {
                CTFontManagerUnregisterFontsForURL(cf_url, K_CT_FONT_MANAGER_SCOPE_SESSION, &mut err)
            };
            CFRelease(cf_url);
            if ok == 0 {
                return Err(format!("macOS CoreText font operation failed: {}", s));
            }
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
