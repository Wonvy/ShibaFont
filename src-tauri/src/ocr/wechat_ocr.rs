#![cfg(target_os = "windows")]

use crate::models::{OcrBox, OcrCharBox, OcrLine};
use std::collections::HashMap;
use std::ffi::{c_char, c_int, c_void, CString};
use std::os::windows::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};
use windows_sys::Win32::System::LibraryLoader::{GetModuleHandleW, GetProcAddress, LoadLibraryW};
use windows_sys::Win32::System::Registry::{
    RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ,
    REG_SZ,
};

// MMMojo C ABI constants (matching Tencent mmmojo_64.dll)
const MM_METHOD_PUSH: c_int = 1;

const CB_USER_DATA: c_int = 0;
const CB_READ_PUSH: c_int = 1;
const CB_READ_PULL: c_int = 2;
const CB_READ_SHARED: c_int = 3;
const CB_REMOTE_CONNECT: c_int = 4;
const CB_REMOTE_DISCONNECT: c_int = 5;
const CB_REMOTE_PROCESS_LAUNCHED: c_int = 6;
const CB_REMOTE_PROCESS_LAUNCH_FAILED: c_int = 7;
const CB_REMOTE_MOJO_ERROR: c_int = 8;

const PARAM_HOST_PROCESS: c_int = 0;
const PARAM_EXE_PATH: c_int = 2;

const REQ_ID_WX3_OCR_PUSH: u32 = 1;
const REQ_ID_WX4_HAND_SHAKE: u32 = 10001;
const REQ_ID_WX4_REQ_OCR: u32 = 10010;
const REQ_ID_WX4_RESP_OCR: u32 = 10011;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WeChatOcrVariant {
    Wx4,      // Weixin.exe + wxocr.dll + mmmojo_64.dll
    Wx3,      // WeChatOCR.exe + mmmojo_64.dll (installed WeChat 3.x)
    Portable, // Standalone WeChatOCR.exe + mmmojo_64.dll without WeChat installed
}

#[derive(Debug, Clone)]
pub struct DetectedWeChatOcr {
    pub variant: WeChatOcrVariant,
    /// Executable launched by mmmojo (`Weixin.exe` for 4.x, `WeChatOCR.exe` for 3.x/portable).
    pub exe_path: PathBuf,
    /// Directory containing `mmmojo_64.dll` (passed to `--user-lib-dir`).
    pub mojo_dir: PathBuf,
    /// For WeChat 4.x: directory containing `wxocr.dll` (passed to `--app-path`).
    pub wx4_app_dir: Option<PathBuf>,
    pub label: String,
}

fn to_wide_null(s: &str) -> Vec<u16> {
    std::ffi::OsStr::new(s)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect()
}

fn read_registry_string(root: windows_sys::Win32::System::Registry::HKEY, subkey: &str, name: &str) -> Option<String> {
    let w_sub = to_wide_null(subkey);
    let w_name = to_wide_null(name);
    let mut hkey = std::ptr::null_mut();
    unsafe {
        if RegOpenKeyExW(root, w_sub.as_ptr(), 0, KEY_READ, &mut hkey) != 0 {
            return None;
        }
        let mut typ: u32 = 0;
        let mut size: u32 = 0;
        let rc = RegQueryValueExW(
            hkey,
            w_name.as_ptr(),
            std::ptr::null(),
            &mut typ,
            std::ptr::null_mut(),
            &mut size,
        );
        if rc != 0 || typ != REG_SZ || size < 2 {
            RegCloseKey(hkey);
            return None;
        }
        let mut buf: Vec<u16> = vec![0; (size as usize + 1) / 2];
        let rc2 = RegQueryValueExW(
            hkey,
            w_name.as_ptr(),
            std::ptr::null(),
            &mut typ,
            buf.as_mut_ptr() as *mut u8,
            &mut size,
        );
        RegCloseKey(hkey);
        if rc2 != 0 {
            return None;
        }
        let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        let s = String::from_utf16_lossy(&buf[..end]).trim().to_string();
        if s.is_empty() { None } else { Some(s) }
    }
}

fn parse_version_tuple(name: &str) -> Vec<u64> {
    name.split('.')
        .filter_map(|p| p.parse::<u64>().ok())
        .collect()
}

/// Finds the newest version subdirectory containing `target_file` (or `base` itself).
fn find_newest_dir_with_file(base: &Path, target_file: &str) -> Option<PathBuf> {
    if !base.is_dir() {
        return None;
    }
    if base.join(target_file).is_file() {
        return Some(base.to_path_buf());
    }
    let mut candidates: Vec<(Vec<u64>, PathBuf)> = Vec::new();
    if let Ok(entries) = std::fs::read_dir(base) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_dir() {
                if p.join(target_file).is_file() {
                    let ver = parse_version_tuple(&entry.file_name().to_string_lossy());
                    candidates.push((ver, p));
                } else if p.join("extracted").join(target_file).is_file() {
                    let ver = parse_version_tuple(&entry.file_name().to_string_lossy());
                    candidates.push((ver, p.join("extracted")));
                }
            }
        }
    }
    candidates.sort_by(|a, b| b.0.cmp(&a.0));
    candidates.into_iter().next().map(|(_, p)| p)
}

fn check_portable_dir(dir: &Path, label_prefix: &str) -> Option<DetectedWeChatOcr> {
    if !dir.is_dir() {
        return None;
    }
    // Check standalone WeChatOCR.exe + mmmojo_64.dll in same folder or immediate subfolders.
    let exe = if dir.join("WeChatOCR.exe").is_file() {
        Some(dir.join("WeChatOCR.exe"))
    } else {
        find_newest_dir_with_file(dir, "WeChatOCR.exe").map(|d| d.join("WeChatOCR.exe"))
    };
    let mojo_dir = find_newest_dir_with_file(dir, "mmmojo_64.dll");
    if let (Some(exe_path), Some(mojo)) = (exe, mojo_dir) {
        return Some(DetectedWeChatOcr {
            variant: WeChatOcrVariant::Portable,
            exe_path,
            mojo_dir: mojo,
            wx4_app_dir: None,
            label: format!("WeChatOCR ({})", label_prefix),
        });
    }
    // Check standalone WeChat 4.x portable bundle (Weixin.exe + mmmojo_64.dll + wxocr.dll).
    if let (Some(wx4_app), Some(mojo)) = (
        find_newest_dir_with_file(dir, "wxocr.dll"),
        find_newest_dir_with_file(dir, "mmmojo_64.dll"),
    ) {
        let weixin_exe = mojo
            .parent()
            .map(|p| p.join("Weixin.exe"))
            .filter(|p| p.is_file())
            .or_else(|| Some(dir.join("Weixin.exe")).filter(|p| p.is_file()));
        if let Some(exe_path) = weixin_exe {
            return Some(DetectedWeChatOcr {
                variant: WeChatOcrVariant::Wx4,
                exe_path,
                mojo_dir: mojo,
                wx4_app_dir: Some(wx4_app),
                label: format!("WeChatOCR 4.x ({})", label_prefix),
            });
        }
    }
    None
}

fn detect_installed_wx4() -> Option<DetectedWeChatOcr> {
    let appdata = std::env::var_os("APPDATA").map(PathBuf::from)?;
    let plugin_root = appdata
        .join("Tencent")
        .join("xwechat")
        .join("xplugin")
        .join("plugins")
        .join("WeChatOcr");
    let wx4_app_dir = find_newest_dir_with_file(&plugin_root, "wxocr.dll")?;

    let mut install_roots: Vec<PathBuf> = Vec::new();
    if let Some(reg) = read_registry_string(HKEY_CURRENT_USER, r"Software\Tencent\Weixin", "InstallPath") {
        install_roots.push(PathBuf::from(reg));
    }
    if let Some(reg) = read_registry_string(HKEY_LOCAL_MACHINE, r"SOFTWARE\Tencent\Weixin", "InstallPath") {
        install_roots.push(PathBuf::from(reg));
    }
    for drive in ["C:", "D:", "E:"] {
        install_roots.push(PathBuf::from(format!(r"{}\Program Files\Tencent\Weixin", drive)));
        install_roots.push(PathBuf::from(format!(r"{}\Program Files (x86)\Tencent\Weixin", drive)));
    }

    for root in install_roots {
        if let Some(mojo_dir) = find_newest_dir_with_file(&root, "mmmojo_64.dll") {
            let exe_path = mojo_dir
                .parent()
                .map(|p| p.join("Weixin.exe"))
                .filter(|p| p.is_file())
                .or_else(|| Some(root.join("Weixin.exe")).filter(|p| p.is_file()));
            if let Some(exe) = exe_path {
                return Some(DetectedWeChatOcr {
                    variant: WeChatOcrVariant::Wx4,
                    exe_path: exe,
                    mojo_dir,
                    wx4_app_dir: Some(wx4_app_dir),
                    label: "WeChatOCR 4.x".to_string(),
                });
            }
        }
    }
    None
}

fn detect_installed_wx3() -> Option<DetectedWeChatOcr> {
    let appdata = std::env::var_os("APPDATA").map(PathBuf::from)?;
    let plugin_root = appdata
        .join("Tencent")
        .join("WeChat")
        .join("XPlugin")
        .join("Plugins")
        .join("WeChatOCR");
    let ocr_dir = find_newest_dir_with_file(&plugin_root, "WeChatOCR.exe")?;
    let exe_path = ocr_dir.join("WeChatOCR.exe");

    let mut install_roots: Vec<PathBuf> = Vec::new();
    if let Some(reg) = read_registry_string(HKEY_CURRENT_USER, r"Software\Tencent\WeChat", "InstallPath") {
        install_roots.push(PathBuf::from(reg));
    }
    if let Some(reg) = read_registry_string(HKEY_LOCAL_MACHINE, r"SOFTWARE\WOW6432Node\Tencent\WeChat", "InstallPath") {
        install_roots.push(PathBuf::from(reg));
    }
    for drive in ["C:", "D:", "E:"] {
        install_roots.push(PathBuf::from(format!(r"{}\Program Files\Tencent\WeChat", drive)));
        install_roots.push(PathBuf::from(format!(r"{}\Program Files (x86)\Tencent\WeChat", drive)));
    }

    for root in install_roots {
        if let Some(mojo_dir) = find_newest_dir_with_file(&root, "mmmojo_64.dll") {
            return Some(DetectedWeChatOcr {
                variant: WeChatOcrVariant::Wx3,
                exe_path,
                mojo_dir,
                wx4_app_dir: None,
                label: "WeChatOCR 3.x".to_string(),
            });
        }
    }
    None
}

/// Discovers local WeChatOCR in priority order:
/// 1) User-configured standalone directory (works without WeChat installed)
/// 2) ShibaFont portable drop-in folder (`<data_dir>/ocr/wechat-ocr` or `<exe_dir>/ocr/wechat-ocr`)
/// 3) Installed WeChat 4.x (`Weixin.exe` + `wxocr.dll` + `mmmojo_64.dll`)
/// 4) Installed WeChat 3.x (`WeChatOCR.exe` + `mmmojo_64.dll`)
pub fn detect_wechat_ocr(custom_dir: &str, data_dir: Option<&Path>) -> Option<DetectedWeChatOcr> {
    let trimmed = custom_dir.trim();
    if !trimmed.is_empty() {
        let p = Path::new(trimmed);
        let dir = if p.is_file() { p.parent().unwrap_or(p) } else { p };
        if let Some(found) = check_portable_dir(dir, "自定义目录") {
            return Some(found);
        }
    }
    if let Some(dd) = data_dir {
        if let Some(found) = check_portable_dir(&dd.join("ocr").join("wechat-ocr"), "独立包") {
            return Some(found);
        }
    }
    if let Ok(cur_exe) = std::env::current_exe() {
        if let Some(exe_dir) = cur_exe.parent() {
            if let Some(found) = check_portable_dir(&exe_dir.join("ocr").join("wechat-ocr"), "内置目录") {
                return Some(found);
            }
            if let Some(found) = check_portable_dir(&exe_dir.join("wechat-ocr"), "内置目录") {
                return Some(found);
            }
        }
    }
    detect_installed_wx4().or_else(detect_installed_wx3)
}

// ---------- Minimal pure-Rust Protobuf wire encoder / decoder ----------

fn pb_write_varint(buf: &mut Vec<u8>, mut val: u64) {
    loop {
        let byte = (val & 0x7F) as u8;
        val >>= 7;
        if val == 0 {
            buf.push(byte);
            break;
        }
        buf.push(byte | 0x80);
    }
}

fn pb_write_tag(buf: &mut Vec<u8>, field: u32, wire: u32) {
    pb_write_varint(buf, ((field as u64) << 3) | (wire as u64));
}

fn pb_write_bytes_field(buf: &mut Vec<u8>, field: u32, payload: &[u8]) {
    pb_write_tag(buf, field, 2);
    pb_write_varint(buf, payload.len() as u64);
    buf.extend_from_slice(payload);
}

fn encode_wx3_request(task_id: u64, pic_path: &str) -> Vec<u8> {
    let mut input = Vec::new();
    pb_write_bytes_field(&mut input, 1, pic_path.as_bytes());
    let mut req = Vec::new();
    // field 1: type = 0 (explicitly encode for safety)
    pb_write_tag(&mut req, 1, 0);
    pb_write_varint(&mut req, 0);
    // field 2: task_id
    pb_write_tag(&mut req, 2, 0);
    pb_write_varint(&mut req, task_id);
    // field 3: input
    pb_write_bytes_field(&mut req, 3, &input);
    req
}

fn encode_wx4_request(task_id: u64, pic_path: &str) -> Vec<u8> {
    let mut rt = Vec::new();
    pb_write_tag(&mut rt, 1, 0);
    pb_write_varint(&mut rt, 1);
    pb_write_tag(&mut rt, 2, 0);
    pb_write_varint(&mut rt, 1);
    pb_write_tag(&mut rt, 3, 0);
    pb_write_varint(&mut rt, 0);

    let mut req = Vec::new();
    pb_write_tag(&mut req, 1, 0);
    pb_write_varint(&mut req, task_id);
    pb_write_bytes_field(&mut req, 2, pic_path.as_bytes());
    pb_write_bytes_field(&mut req, 6, &rt);
    req
}

struct PbCursor<'a> {
    data: &'a [u8],
    pos: usize,
}

impl<'a> PbCursor<'a> {
    fn new(data: &'a [u8]) -> Self {
        Self { data, pos: 0 }
    }

    fn read_varint(&mut self) -> Option<u64> {
        let mut out = 0u64;
        let mut shift = 0u32;
        while self.pos < self.data.len() && shift < 64 {
            let b = self.data[self.pos];
            self.pos += 1;
            out |= ((b & 0x7F) as u64) << shift;
            if b & 0x80 == 0 {
                return Some(out);
            }
            shift += 7;
        }
        None
    }

    fn read_fixed32(&mut self) -> Option<u32> {
        if self.pos + 4 > self.data.len() {
            return None;
        }
        let v = u32::from_le_bytes([
            self.data[self.pos],
            self.data[self.pos + 1],
            self.data[self.pos + 2],
            self.data[self.pos + 3],
        ]);
        self.pos += 4;
        Some(v)
    }

    fn read_fixed64(&mut self) -> Option<u64> {
        if self.pos + 8 > self.data.len() {
            return None;
        }
        let mut arr = [0u8; 8];
        arr.copy_from_slice(&self.data[self.pos..self.pos + 8]);
        self.pos += 8;
        Some(u64::from_le_bytes(arr))
    }

    fn read_bytes(&mut self) -> Option<&'a [u8]> {
        let len = self.read_varint()? as usize;
        if self.pos + len > self.data.len() {
            return None;
        }
        let slice = &self.data[self.pos..self.pos + len];
        self.pos += len;
        Some(slice)
    }

    fn skip(&mut self, wire: u32) -> bool {
        match wire {
            0 => self.read_varint().is_some(),
            1 => self.read_fixed64().is_some(),
            2 => self.read_bytes().is_some(),
            5 => self.read_fixed32().is_some(),
            _ => false,
        }
    }

    fn next_field(&mut self) -> Option<(u32, u32)> {
        if self.pos >= self.data.len() {
            return None;
        }
        let tag = self.read_varint()?;
        Some(((tag >> 3) as u32, (tag & 0x07) as u32))
    }
}

#[derive(Debug, Default, Clone)]
struct RawWeChatChar {
    chars: String,
    left: f32,
    top: f32,
    right: f32,
    bottom: f32,
}

#[derive(Debug, Default, Clone)]
struct RawWeChatLine {
    text: String,
    rate: f32,
    left: f32,
    top: f32,
    right: f32,
    bottom: f32,
    chars: Vec<RawWeChatChar>,
}

#[derive(Debug, Default, Clone)]
struct RawWeChatOutput {
    err_code: i32,
    img_width: u32,
    img_height: u32,
    lines: Vec<RawWeChatLine>,
}

fn decode_point(data: &[u8]) -> (f32, f32) {
    let mut c = PbCursor::new(data);
    let mut x = 0.0f32;
    let mut y = 0.0f32;
    while let Some((f, w)) = c.next_field() {
        match (f, w) {
            (1, 5) => if let Some(bits) = c.read_fixed32() { x = f32::from_bits(bits); },
            (2, 5) => if let Some(bits) = c.read_fixed32() { y = f32::from_bits(bits); },
            _ => if !c.skip(w) { break; },
        }
    }
    (x, y)
}

fn decode_box(data: &[u8]) -> Option<(f32, f32, f32, f32)> {
    let mut c = PbCursor::new(data);
    let mut min_x = f32::INFINITY;
    let mut min_y = f32::INFINITY;
    let mut max_x = f32::NEG_INFINITY;
    let mut max_y = f32::NEG_INFINITY;
    let mut count = 0usize;
    while let Some((f, w)) = c.next_field() {
        if matches!(f, 1..=4) && w == 2 {
            if let Some(sub) = c.read_bytes() {
                let (x, y) = decode_point(sub);
                if x.is_finite() && y.is_finite() {
                    if x < min_x { min_x = x; }
                    if y < min_y { min_y = y; }
                    if x > max_x { max_x = x; }
                    if y > max_y { max_y = y; }
                    count += 1;
                }
            }
        } else if !c.skip(w) {
            break;
        }
    }
    if count >= 2 && max_x > min_x && max_y > min_y {
        Some((min_x, min_y, max_x, max_y))
    } else {
        None
    }
}

fn decode_char_block(data: &[u8]) -> Option<RawWeChatChar> {
    let mut c = PbCursor::new(data);
    let mut out = RawWeChatChar::default();
    let mut has_box = false;
    while let Some((f, w)) = c.next_field() {
        match (f, w) {
            (1, 2) => {
                if let Some(sub) = c.read_bytes() {
                    if let Some((l, t, r, b)) = decode_box(sub) {
                        out.left = l;
                        out.top = t;
                        out.right = r;
                        out.bottom = b;
                        has_box = true;
                    }
                }
            }
            (2, 2) => {
                if let Some(bytes) = c.read_bytes() {
                    out.chars = String::from_utf8_lossy(bytes).into_owned();
                }
            }
            _ => if !c.skip(w) { break; },
        }
    }
    if has_box && !out.chars.trim().is_empty() {
        Some(out)
    } else {
        None
    }
}

fn decode_result_line(data: &[u8]) -> Option<RawWeChatLine> {
    let mut c = PbCursor::new(data);
    let mut line = RawWeChatLine::default();
    let mut box_fallback: Option<(f32, f32, f32, f32)> = None;
    let mut has_rect = false;
    while let Some((f, w)) = c.next_field() {
        match (f, w) {
            (1, 2) => {
                if let Some(sub) = c.read_bytes() {
                    box_fallback = decode_box(sub);
                }
            }
            (2, 2) => {
                if let Some(bytes) = c.read_bytes() {
                    line.text = String::from_utf8_lossy(bytes).into_owned();
                }
            }
            (3, 5) => if let Some(bits) = c.read_fixed32() { line.rate = f32::from_bits(bits); },
            (4, 2) => {
                if let Some(sub) = c.read_bytes() {
                    if let Some(ch) = decode_char_block(sub) {
                        line.chars.push(ch);
                    }
                }
            }
            (5, 5) => if let Some(bits) = c.read_fixed32() { line.left = f32::from_bits(bits); has_rect = true; },
            (6, 5) => if let Some(bits) = c.read_fixed32() { line.top = f32::from_bits(bits); },
            (7, 5) => if let Some(bits) = c.read_fixed32() { line.right = f32::from_bits(bits); },
            (8, 5) => if let Some(bits) = c.read_fixed32() { line.bottom = f32::from_bits(bits); },
            _ => if !c.skip(w) { break; },
        }
    }
    if (!has_rect || line.right <= line.left || line.bottom <= line.top) && box_fallback.is_some() {
        if let Some((l, t, r, b)) = box_fallback {
            line.left = l;
            line.top = t;
            line.right = r;
            line.bottom = b;
        }
    }
    if line.text.trim().is_empty() {
        None
    } else {
        Some(line)
    }
}

fn decode_wx3_output_buffer(data: &[u8]) -> RawWeChatOutput {
    let mut c = PbCursor::new(data);
    let mut out = RawWeChatOutput::default();
    while let Some((f, w)) = c.next_field() {
        match (f, w) {
            (1, 2) => {
                if let Some(sub) = c.read_bytes() {
                    if let Some(line) = decode_result_line(sub) {
                        out.lines.push(line);
                    }
                }
            }
            (2, 0) => if let Some(v) = c.read_varint() { out.img_width = v as u32; },
            (3, 0) => if let Some(v) = c.read_varint() { out.img_height = v as u32; },
            _ => if !c.skip(w) { break; },
        }
    }
    out
}

fn decode_wx4_result_info(data: &[u8]) -> RawWeChatOutput {
    let mut c = PbCursor::new(data);
    let mut out = RawWeChatOutput::default();
    while let Some((f, w)) = c.next_field() {
        match (f, w) {
            (3, 2) => {
                if let Some(sub) = c.read_bytes() {
                    if let Some(line) = decode_result_line(sub) {
                        out.lines.push(line);
                    }
                }
            }
            (4, 0) => if let Some(v) = c.read_varint() { out.img_width = v as u32; },
            (5, 0) => if let Some(v) = c.read_varint() { out.img_height = v as u32; },
            _ => if !c.skip(w) { break; },
        }
    }
    out
}

fn decode_wx3_respond(data: &[u8]) -> (i32, u64, i32, Option<RawWeChatOutput>) {
    let mut c = PbCursor::new(data);
    let mut msg_type = 0i32;
    let mut task_id = 0u64;
    let mut err_code = 0i32;
    let mut result = None;
    while let Some((f, w)) = c.next_field() {
        match (f, w) {
            (1, 0) => if let Some(v) = c.read_varint() { msg_type = v as i32; },
            (2, 0) => if let Some(v) = c.read_varint() { task_id = v; },
            (3, 0) => if let Some(v) = c.read_varint() { err_code = v as i32; },
            (4, 2) => if let Some(sub) = c.read_bytes() { result = Some(decode_wx3_output_buffer(sub)); },
            _ => if !c.skip(w) { break; },
        }
    }
    (msg_type, task_id, err_code, result)
}

fn decode_wx4_handshake(data: &[u8]) -> bool {
    let mut c = PbCursor::new(data);
    while let Some((f, w)) = c.next_field() {
        match (f, w) {
            (1, 0) => if let Some(v) = c.read_varint() { return v != 0; },
            _ => if !c.skip(w) { break; },
        }
    }
    false
}

fn decode_wx4_respond(data: &[u8]) -> (u64, i32, Option<RawWeChatOutput>) {
    let mut c = PbCursor::new(data);
    let mut task_id = 0u64;
    let mut err_code = 0i32;
    let mut result = None;
    while let Some((f, w)) = c.next_field() {
        match (f, w) {
            (1, 0) => if let Some(v) = c.read_varint() { task_id = v; },
            (2, 0) => if let Some(v) = c.read_varint() { err_code = v as i32; },
            (3, 2) => if let Some(sub) = c.read_bytes() { result = Some(decode_wx4_result_info(sub)); },
            _ => if !c.skip(w) { break; },
        }
    }
    (task_id, err_code, result)
}

// ---------- MMMojo dynamic loader & persistent session ----------

type FnInitializeMMMojo = unsafe extern "C" fn(c_int, *const *const c_char);
type FnCreateEnv = unsafe extern "C" fn() -> *mut c_void;
type FnSetCallbacks = unsafe extern "C" fn(*mut c_void, c_int, ...);
type FnSetInitParams = unsafe extern "C" fn(*mut c_void, c_int, ...);
type FnAppendSwitch = unsafe extern "C" fn(*mut c_void, *const c_char, *const u16);
type FnStartEnv = unsafe extern "C" fn(*mut c_void);
type FnStopEnv = unsafe extern "C" fn(*mut c_void);
type FnRemoveEnv = unsafe extern "C" fn(*mut c_void);
type FnCreateWriteInfo = unsafe extern "C" fn(c_int, bool, u32) -> *mut c_void;
type FnGetWriteRequest = unsafe extern "C" fn(*mut c_void, usize) -> *mut c_void;
type FnSendWriteInfo = unsafe extern "C" fn(*mut c_void, *mut c_void) -> bool;
type FnRemoveWriteInfo = unsafe extern "C" fn(*mut c_void);
type FnGetReadRequest = unsafe extern "C" fn(*const c_void, *mut u32) -> *const c_void;
type FnRemoveReadInfo = unsafe extern "C" fn(*const c_void);

struct MojoApi {
    initialize: FnInitializeMMMojo,
    create_env: FnCreateEnv,
    set_callbacks: FnSetCallbacks,
    set_init_params: FnSetInitParams,
    append_switch: FnAppendSwitch,
    start_env: FnStartEnv,
    stop_env: FnStopEnv,
    remove_env: FnRemoveEnv,
    create_write_info: FnCreateWriteInfo,
    get_write_request: FnGetWriteRequest,
    send_write_info: FnSendWriteInfo,
    remove_write_info: FnRemoveWriteInfo,
    get_read_request: FnGetReadRequest,
    remove_read_info: FnRemoveReadInfo,
}

unsafe impl Send for MojoApi {}
unsafe impl Sync for MojoApi {}

static LOADED_MOJO: OnceLock<Result<(&'static MojoApi, PathBuf), String>> = OnceLock::new();

fn load_mojo_api(mojo_dir: &Path) -> Result<&'static MojoApi, String> {
    let res = LOADED_MOJO.get_or_init(|| {
        let dll_path = mojo_dir.join("mmmojo_64.dll");
        if !dll_path.is_file() {
            return Err(format!("未找到 mmmojo_64.dll: {}", dll_path.display()));
        }
        let w_name = to_wide_null("mmmojo_64.dll");
        let w_full = to_wide_null(&dll_path.to_string_lossy());
        let hmod = unsafe {
            let existing = GetModuleHandleW(w_name.as_ptr());
            if !existing.is_null() {
                existing
            } else {
                LoadLibraryW(w_full.as_ptr())
            }
        };
        if hmod.is_null() {
            return Err(format!("加载 mmmojo_64.dll 失败: {}", dll_path.display()));
        }

        macro_rules! load_sym {
            ($name:literal, $ty:ty) => {{
                let cstr = concat!($name, "\0");
                let ptr = unsafe { GetProcAddress(hmod, cstr.as_ptr()) };
                match ptr {
                    Some(f) => unsafe { std::mem::transmute::<_, $ty>(f) },
                    None => return Err(format!("mmmojo_64.dll 缺少导出函数 {}", $name)),
                }
            }};
        }

        let api = Box::leak(Box::new(MojoApi {
            initialize: load_sym!("InitializeMMMojo", FnInitializeMMMojo),
            create_env: load_sym!("CreateMMMojoEnvironment", FnCreateEnv),
            set_callbacks: load_sym!("SetMMMojoEnvironmentCallbacks", FnSetCallbacks),
            set_init_params: load_sym!("SetMMMojoEnvironmentInitParams", FnSetInitParams),
            append_switch: load_sym!("AppendMMSubProcessSwitchNative", FnAppendSwitch),
            start_env: load_sym!("StartMMMojoEnvironment", FnStartEnv),
            stop_env: load_sym!("StopMMMojoEnvironment", FnStopEnv),
            remove_env: load_sym!("RemoveMMMojoEnvironment", FnRemoveEnv),
            create_write_info: load_sym!("CreateMMMojoWriteInfo", FnCreateWriteInfo),
            get_write_request: load_sym!("GetMMMojoWriteInfoRequest", FnGetWriteRequest),
            send_write_info: load_sym!("SendMMMojoWriteInfo", FnSendWriteInfo),
            remove_write_info: load_sym!("RemoveMMMojoWriteInfo", FnRemoveWriteInfo),
            get_read_request: load_sym!("GetMMMojoReadInfoRequest", FnGetReadRequest),
            remove_read_info: load_sym!("RemoveMMMojoReadInfo", FnRemoveReadInfo),
        }));

        unsafe {
            (api.initialize)(0, std::ptr::null());
        }
        Ok((api as &'static MojoApi, mojo_dir.to_path_buf()))
    });

    match res {
        Ok((api, _)) => Ok(*api),
        Err(e) => Err(e.clone()),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ConnState {
    Pending,
    Connected,
    Inited,
    Failed,
}

struct SessionShared {
    api: &'static MojoApi,
    is_wx4: bool,
    state: Mutex<ConnState>,
    state_cv: Condvar,
    pending: Mutex<HashMap<u64, Option<RawWeChatOutput>>>,
    pending_cv: Condvar,
}

unsafe extern "C" fn cb_read_push(
    request_id: u32,
    request_info: *const c_void,
    user_data: *mut c_void,
) {
    let _ = std::panic::catch_unwind(|| {
        if user_data.is_null() || request_info.is_null() {
            return;
        }
        let shared = &*(user_data as *const SessionShared);
        let mut pb_size: u32 = 0;
        let pb_ptr = (shared.api.get_read_request)(request_info, &mut pb_size);
        let bytes = if !pb_ptr.is_null() && pb_size > 0 {
            std::slice::from_raw_parts(pb_ptr as *const u8, pb_size as usize).to_vec()
        } else {
            Vec::new()
        };
        (shared.api.remove_read_info)(request_info);

        if bytes.is_empty() {
            return;
        }

        if shared.is_wx4 {
            if request_id == REQ_ID_WX4_HAND_SHAKE {
                let supported = decode_wx4_handshake(&bytes);
                if let Ok(mut st) = shared.state.lock() {
                    if *st == ConnState::Pending || *st == ConnState::Connected {
                        *st = if supported { ConnState::Inited } else { ConnState::Failed };
                        shared.state_cv.notify_all();
                    }
                }
            } else if request_id == REQ_ID_WX4_RESP_OCR {
                let (task_id, err_code, maybe_out) = decode_wx4_respond(&bytes);
                let mut out = maybe_out.unwrap_or_default();
                out.err_code = err_code;
                if let Ok(mut map) = shared.pending.lock() {
                    if let Some(slot) = map.get_mut(&task_id) {
                        *slot = Some(out);
                        shared.pending_cv.notify_all();
                    }
                }
            }
        } else if request_id == REQ_ID_WX3_OCR_PUSH {
            let (msg_type, task_id, err_code, maybe_out) = decode_wx3_respond(&bytes);
            if msg_type == 1 {
                if let Ok(mut st) = shared.state.lock() {
                    if *st == ConnState::Pending || *st == ConnState::Connected {
                        *st = if err_code == 0 { ConnState::Inited } else { ConnState::Failed };
                        shared.state_cv.notify_all();
                    }
                }
            } else if msg_type == 0 {
                let mut out = maybe_out.unwrap_or_default();
                out.err_code = err_code;
                if let Ok(mut map) = shared.pending.lock() {
                    if let Some(slot) = map.get_mut(&task_id) {
                        *slot = Some(out);
                        shared.pending_cv.notify_all();
                    }
                }
            }
        }
    });
}

unsafe extern "C" fn cb_read_noop(
    _request_id: u32,
    request_info: *const c_void,
    user_data: *mut c_void,
) {
    let _ = std::panic::catch_unwind(|| {
        if !user_data.is_null() && !request_info.is_null() {
            let shared = &*(user_data as *const SessionShared);
            (shared.api.remove_read_info)(request_info);
        }
    });
}

unsafe extern "C" fn cb_remote_connect(is_connected: bool, user_data: *mut c_void) {
    let _ = std::panic::catch_unwind(|| {
        if user_data.is_null() {
            return;
        }
        let shared = &*(user_data as *const SessionShared);
        if let Ok(mut st) = shared.state.lock() {
            if *st == ConnState::Pending {
                *st = if is_connected { ConnState::Connected } else { ConnState::Failed };
                shared.state_cv.notify_all();
            }
        }
    });
}

unsafe extern "C" fn cb_remote_disconnect(user_data: *mut c_void) {
    let _ = std::panic::catch_unwind(|| {
        if user_data.is_null() {
            return;
        }
        let shared = &*(user_data as *const SessionShared);
        if let Ok(mut st) = shared.state.lock() {
            *st = ConnState::Failed;
            shared.state_cv.notify_all();
        }
        shared.pending_cv.notify_all();
    });
}

unsafe extern "C" fn cb_process_launched(_user_data: *mut c_void) {}

unsafe extern "C" fn cb_process_launch_failed(_err_code: c_int, user_data: *mut c_void) {
    let _ = std::panic::catch_unwind(|| {
        if user_data.is_null() {
            return;
        }
        let shared = &*(user_data as *const SessionShared);
        if let Ok(mut st) = shared.state.lock() {
            if *st == ConnState::Pending {
                *st = ConnState::Failed;
                shared.state_cv.notify_all();
            }
        }
    });
}

unsafe extern "C" fn cb_mojo_error(_buf: *const c_void, _size: c_int, _user_data: *mut c_void) {}

struct WeChatOcrSession {
    info: DetectedWeChatOcr,
    api: &'static MojoApi,
    env: *mut c_void,
    shared: Arc<SessionShared>,
    /// Keep raw pointer alive for as long as the mmmojo environment exists.
    _shared_pin: *const SessionShared,
}

unsafe impl Send for WeChatOcrSession {}

impl Drop for WeChatOcrSession {
    fn drop(&mut self) {
        if !self.env.is_null() {
            unsafe {
                (self.api.stop_env)(self.env);
                (self.api.remove_env)(self.env);
            }
            self.env = std::ptr::null_mut();
        }
        // Intentionally leak the tiny SessionShared Arc clone to guarantee callbacks on mmmojo's
        // background IO thread can never hit a dangling pointer after env teardown.
        let _ = self._shared_pin;
    }
}

impl WeChatOcrSession {
    fn start(info: DetectedWeChatOcr) -> Result<Self, String> {
        let api = load_mojo_api(&info.mojo_dir)?;
        let env = unsafe { (api.create_env)() };
        if env.is_null() {
            return Err("CreateMMMojoEnvironment 返回空句柄".to_string());
        }

        let is_wx4 = info.variant == WeChatOcrVariant::Wx4;
        let shared = Arc::new(SessionShared {
            api,
            is_wx4,
            state: Mutex::new(ConnState::Pending),
            state_cv: Condvar::new(),
            pending: Mutex::new(HashMap::new()),
            pending_cv: Condvar::new(),
        });
        let user_data_ptr = Arc::into_raw(shared.clone());

        unsafe {
            (api.set_callbacks)(env, CB_USER_DATA, user_data_ptr as *mut c_void);
            (api.set_callbacks)(env, CB_READ_PUSH, cb_read_push as *const c_void);
            (api.set_callbacks)(env, CB_READ_PULL, cb_read_noop as *const c_void);
            (api.set_callbacks)(env, CB_READ_SHARED, cb_read_noop as *const c_void);
            (api.set_callbacks)(env, CB_REMOTE_CONNECT, cb_remote_connect as *const c_void);
            (api.set_callbacks)(env, CB_REMOTE_DISCONNECT, cb_remote_disconnect as *const c_void);
            (api.set_callbacks)(env, CB_REMOTE_PROCESS_LAUNCHED, cb_process_launched as *const c_void);
            (api.set_callbacks)(env, CB_REMOTE_PROCESS_LAUNCH_FAILED, cb_process_launch_failed as *const c_void);
            (api.set_callbacks)(env, CB_REMOTE_MOJO_ERROR, cb_mojo_error as *const c_void);

            (api.set_init_params)(env, PARAM_HOST_PROCESS, 1 as c_int);
            let w_exe = to_wide_null(&info.exe_path.to_string_lossy());
            (api.set_init_params)(env, PARAM_EXE_PATH, w_exe.as_ptr());

            let add_switch = |k: &str, v: &str| {
                if let Ok(ck) = CString::new(k) {
                    let wv = to_wide_null(v);
                    (api.append_switch)(env, ck.as_ptr(), wv.as_ptr());
                }
            };

            add_switch("no-sandbox", "");
            add_switch("user-lib-dir", &info.mojo_dir.to_string_lossy());
            if let Some(ref app_dir) = info.wx4_app_dir {
                add_switch("type", "wxocr");
                add_switch("app-path", &app_dir.to_string_lossy());
            }

            (api.start_env)(env);
        }

        let session = Self {
            info,
            api,
            env,
            shared,
            _shared_pin: user_data_ptr,
        };

        // Wait up to 4.5s for WeChatOCR / Weixin worker handshake.
        let deadline = Instant::now() + Duration::from_millis(4500);
        let mut st = session
            .shared
            .state
            .lock()
            .map_err(|_| "WeChatOCR 状态锁异常".to_string())?;
        while *st == ConnState::Pending || *st == ConnState::Connected {
            let rem = deadline.saturating_duration_since(Instant::now());
            if rem.is_zero() {
                return Err(format!("{} 初始化握手超时", session.info.label));
            }
            let (guard, _) = session
                .shared
                .state_cv
                .wait_timeout(st, rem)
                .map_err(|_| "WeChatOCR 等待初始化异常".to_string())?;
            st = guard;
        }
        if *st != ConnState::Inited {
            return Err(format!("{} 启动连接失败", session.info.label));
        }
        drop(st);

        Ok(session)
    }

    fn is_alive(&self) -> bool {
        self.shared
            .state
            .lock()
            .map(|s| *s == ConnState::Inited)
            .unwrap_or(false)
    }

    fn recognize_file(&self, img_path: &Path) -> Result<RawWeChatOutput, String> {
        static NEXT_TASK_ID: AtomicU64 = AtomicU64::new(2);
        let raw_id = NEXT_TASK_ID.fetch_add(1, Ordering::Relaxed);
        // Keep strictly in [2, 0x7FFF_FFFF] per WeChatOCR 31-bit task_id constraint.
        let task_id = 2 + (raw_id % 0x7FFF_FFFD);

        let canonical = std::fs::canonicalize(img_path).unwrap_or_else(|_| img_path.to_path_buf());
        let mut path_str = canonical.to_string_lossy().into_owned();
        if let Some(stripped) = path_str.strip_prefix(r"\\?\") {
            path_str = stripped.to_string();
        }

        let (pb, req_id) = if self.shared.is_wx4 {
            (encode_wx4_request(task_id, &path_str), REQ_ID_WX4_REQ_OCR)
        } else {
            (encode_wx3_request(task_id, &path_str), REQ_ID_WX3_OCR_PUSH)
        };

        {
            let mut map = self
                .shared
                .pending
                .lock()
                .map_err(|_| "WeChatOCR 任务表锁异常".to_string())?;
            map.insert(task_id, None);
        }

        let sent = unsafe {
            let write_info = (self.api.create_write_info)(MM_METHOD_PUSH, false, req_id);
            if write_info.is_null() {
                false
            } else {
                let dst = (self.api.get_write_request)(write_info, pb.len());
                if dst.is_null() {
                    (self.api.remove_write_info)(write_info);
                    false
                } else {
                    std::ptr::copy_nonoverlapping(pb.as_ptr(), dst as *mut u8, pb.len());
                    (self.api.send_write_info)(self.env, write_info)
                }
            }
        };

        if !sent {
            if let Ok(mut map) = self.shared.pending.lock() {
                map.remove(&task_id);
            }
            return Err("发送 WeChatOCR 识别请求失败".to_string());
        }

        let deadline = Instant::now() + Duration::from_secs(8);
        let mut map = self
            .shared
            .pending
            .lock()
            .map_err(|_| "WeChatOCR 等待锁异常".to_string())?;
        loop {
            if let Some(Some(result)) = map.get(&task_id) {
                let out = result.clone();
                map.remove(&task_id);
                return Ok(out);
            }
            if !self.is_alive() {
                map.remove(&task_id);
                return Err("WeChatOCR 进程连接中断".to_string());
            }
            let rem = deadline.saturating_duration_since(Instant::now());
            if rem.is_zero() {
                map.remove(&task_id);
                return Err("WeChatOCR 识别超时".to_string());
            }
            let (guard, _) = self
                .shared
                .pending_cv
                .wait_timeout(map, rem)
                .map_err(|_| "WeChatOCR 等待结果异常".to_string())?;
            map = guard;
        }
    }
}

static SESSION: OnceLock<Mutex<Option<WeChatOcrSession>>> = OnceLock::new();

fn session_mutex() -> &'static Mutex<Option<WeChatOcrSession>> {
    SESSION.get_or_init(|| Mutex::new(None))
}

pub fn recognize_bytes(
    image_bytes: &[u8],
    fallback_w: f32,
    fallback_h: f32,
    custom_dir: &str,
    data_dir: Option<&Path>,
) -> Result<(String, Vec<OcrLine>), String> {
    let detected = detect_wechat_ocr(custom_dir, data_dir)
        .ok_or_else(|| "未检测到本机 WeChatOCR".to_string())?;

    // Write bytes to a short-lived temp file (WeChatOCR expects a local image file path).
    let ext = if image_bytes.len() >= 3 && image_bytes[0] == 0xFF && image_bytes[1] == 0xD8 {
        "jpg"
    } else {
        "png"
    };
    let tmp_path = std::env::temp_dir().join(format!(
        "shibafont_wxocr_{}_{}.{}",
        std::process::id(),
        uuid::Uuid::new_v4().simple(),
        ext
    ));
    std::fs::write(&tmp_path, image_bytes)
        .map_err(|e| format!("写入临时识别图片失败: {}", e))?;

    struct TempCleanup(PathBuf);
    impl Drop for TempCleanup {
        fn drop(&mut self) {
            let _ = std::fs::remove_file(&self.0);
        }
    }
    let _cleanup = TempCleanup(tmp_path.clone());

    let mut guard = session_mutex()
        .lock()
        .map_err(|_| "WeChatOCR 会话锁异常".to_string())?;

    let need_start = match guard.as_ref() {
        Some(sess) => !sess.is_alive() || sess.info.exe_path != detected.exe_path,
        None => true,
    };
    if need_start {
        *guard = None;
        *guard = Some(WeChatOcrSession::start(detected.clone())?);
    }

    let raw_out = match guard.as_ref().unwrap().recognize_file(&tmp_path) {
        Ok(res) => res,
        Err(_first_err) => {
            // One clean restart retry in case the background worker exited while idle.
            *guard = None;
            *guard = Some(WeChatOcrSession::start(detected.clone())?);
            guard.as_ref().unwrap().recognize_file(&tmp_path)?
        }
    };

    if raw_out.err_code != 0 && raw_out.lines.is_empty() {
        return Err(format!("WeChatOCR 返回错误码 {}", raw_out.err_code));
    }

    let img_w = if raw_out.img_width > 0 {
        raw_out.img_width as f32
    } else {
        fallback_w.max(1.0)
    };
    let img_h = if raw_out.img_height > 0 {
        raw_out.img_height as f32
    } else {
        fallback_h.max(1.0)
    };

    let norm_rect = |l: f32, t: f32, r: f32, b: f32| -> Option<OcrBox> {
        if !l.is_finite() || !t.is_finite() || !r.is_finite() || !b.is_finite() || r <= l || b <= t {
            return None;
        }
        let already_norm = r <= 1.05 && b <= 1.05;
        let (dx, dy) = if already_norm { (1.0, 1.0) } else { (img_w, img_h) };
        Some(OcrBox {
            x: (l / dx).clamp(0.0, 1.0),
            y: (t / dy).clamp(0.0, 1.0),
            w: ((r - l) / dx).clamp(0.0, 1.0),
            h: ((b - t) / dy).clamp(0.0, 1.0),
        })
    };

    let mut lines = Vec::with_capacity(raw_out.lines.len());
    for raw_line in raw_out.lines {
        let cleaned = super::clean_cjk_line_text(&raw_line.text);
        if cleaned.is_empty() {
            continue;
        }
        let Some(box_rect) = norm_rect(raw_line.left, raw_line.top, raw_line.right, raw_line.bottom) else {
            continue;
        };
        let conf = if raw_line.rate > 0.0 && raw_line.rate <= 1.0 {
            raw_line.rate
        } else {
            0.94
        };
        let mut chars = Vec::with_capacity(raw_line.chars.len());
        for ch_block in raw_line.chars {
            let Some(cb) = norm_rect(ch_block.left, ch_block.top, ch_block.right, ch_block.bottom) else {
                continue;
            };
            let non_ws: Vec<char> = ch_block.chars.chars().filter(|c| !c.is_whitespace()).collect();
            if non_ws.is_empty() {
                continue;
            }
            if non_ws.len() == 1 {
                chars.push(OcrCharBox {
                    ch: non_ws[0].to_string(),
                    x: cb.x,
                    y: cb.y,
                    w: cb.w,
                    h: cb.h,
                    confidence: conf,
                });
            } else if cb.h * img_h > cb.w * img_w * 1.65 {
                let step = cb.h / (non_ws.len() as f32);
                for (ci, ch) in non_ws.into_iter().enumerate() {
                    chars.push(OcrCharBox {
                        ch: ch.to_string(),
                        x: cb.x,
                        y: (cb.y + step * (ci as f32)).clamp(0.0, 1.0),
                        w: cb.w,
                        h: step.clamp(0.0, 1.0),
                        confidence: conf,
                    });
                }
            } else {
                let step = cb.w / (non_ws.len() as f32);
                for (ci, ch) in non_ws.into_iter().enumerate() {
                    chars.push(OcrCharBox {
                        ch: ch.to_string(),
                        x: (cb.x + step * (ci as f32)).clamp(0.0, 1.0),
                        y: cb.y,
                        w: step.clamp(0.0, 1.0),
                        h: cb.h,
                        confidence: conf,
                    });
                }
            }
        }

        lines.push(OcrLine {
            text: cleaned,
            box_rect,
            confidence: conf,
            angle_deg: None,
            chars,
        });
    }

    let engine_id = match detected.variant {
        WeChatOcrVariant::Wx4 => "wechat_ocr_v4",
        WeChatOcrVariant::Wx3 => "wechat_ocr_v3",
        WeChatOcrVariant::Portable => "wechat_ocr_portable",
    };
    Ok((engine_id.to_string(), lines))
}
