#![cfg(target_os = "windows")]

use std::collections::{HashMap, HashSet};
use std::mem::ManuallyDrop;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, OnceLock};
use std::time::Duration;

use windows::core::{BSTR, GUID, HRESULT, Interface, PCWSTR};
use windows::Win32::Foundation::{
    DISP_E_EXCEPTION, RPC_E_CALL_REJECTED, RPC_E_DISCONNECTED, RPC_E_SERVERCALL_RETRYLATER,
    VARIANT_BOOL,
};
use windows::Win32::System::Com::{
    CLSIDFromProgID, CoInitializeEx, IDispatch, COINIT_APARTMENTTHREADED, DISPATCH_FLAGS,
    DISPATCH_METHOD, DISPATCH_PROPERTYGET, DISPATCH_PROPERTYPUT, DISPPARAMS, EXCEPINFO,
};
use windows::Win32::System::Ole::GetActiveObject;
use windows::Win32::System::Variant::{
    VariantClear, VARIANT, VT_BOOL, VT_BSTR, VT_DISPATCH, VT_EMPTY, VT_I2, VT_I4, VT_I8, VT_INT,
    VT_NULL, VT_UI2, VT_UI4, VT_UINT,
};

const DISPID_PROPERTYPUT: i32 = -3;
const LOCALE_USER_DEFAULT: u32 = 0x0400;
const RPC_S_SERVER_UNAVAILABLE: i32 = 0x800706BAu32 as i32;
const RPC_S_CALL_FAILED: i32 = 0x800706BEu32 as i32;
const RPC_S_CALL_FAILED_DNE: i32 = 0x800706BFu32 as i32;
const CO_E_OBJNOTCONNECTED: i32 = 0x800401FDu32 as i32;
const MK_E_UNAVAILABLE: i32 = 0x800401E3u32 as i32;
const CO_E_CLASSSTRING: i32 = 0x800401F3u32 as i32;

/// Global monotonic counter used to supersede stale in-flight font apply requests
/// when the user rapidly clicks through fonts.
static APPLY_GENERATION: AtomicU64 = AtomicU64::new(0);

pub fn next_apply_generation() -> u64 {
    APPLY_GENERATION.fetch_add(1, Ordering::AcqRel) + 1
}

pub fn is_apply_superseded(generation: Option<u64>) -> bool {
    match generation {
        Some(g) => APPLY_GENERATION.load(Ordering::Acquire) != g,
        None => false,
    }
}

#[derive(Debug, Clone)]
pub enum ComCallError {
    NotRunning(String),
    Superseded,
    Message(String),
}

impl ComCallError {
    pub fn into_string(self) -> String {
        match self {
            ComCallError::NotRunning(s) | ComCallError::Message(s) => s,
            ComCallError::Superseded => "已被新的应用请求替代".to_string(),
        }
    }
}

struct OwnedVariant(VARIANT);

impl OwnedVariant {
    fn empty() -> Self {
        Self(VARIANT::default())
    }

    fn from_str(s: &str) -> Self {
        let mut v = VARIANT::default();
        unsafe {
            let inner = &mut *v.Anonymous.Anonymous;
            inner.vt = VT_BSTR;
            inner.Anonymous.bstrVal = ManuallyDrop::new(BSTR::from(s));
        }
        Self(v)
    }

    fn from_i32(val: i32) -> Self {
        let mut v = VARIANT::default();
        unsafe {
            let inner = &mut *v.Anonymous.Anonymous;
            inner.vt = VT_I4;
            inner.Anonymous.lVal = val;
        }
        Self(v)
    }

    fn as_string(&self) -> Option<String> {
        unsafe {
            let inner = &*self.0.Anonymous.Anonymous;
            match inner.vt {
                VT_BSTR => Some(inner.Anonymous.bstrVal.to_string()),
                VT_I4 => Some(inner.Anonymous.lVal.to_string()),
                VT_I2 => Some(inner.Anonymous.iVal.to_string()),
                VT_I8 => Some(inner.Anonymous.llVal.to_string()),
                VT_BOOL => Some(if inner.Anonymous.boolVal.0 != 0 {
                    "true".to_string()
                } else {
                    "false".to_string()
                }),
                VT_EMPTY | VT_NULL => Some(String::new()),
                _ => None,
            }
        }
    }

    fn as_i32(&self) -> Option<i32> {
        unsafe {
            let inner = &*self.0.Anonymous.Anonymous;
            match inner.vt {
                VT_I4 => Some(inner.Anonymous.lVal),
                VT_I2 => Some(inner.Anonymous.iVal as i32),
                VT_I8 => Some(inner.Anonymous.llVal as i32),
                VT_INT => Some(inner.Anonymous.intVal),
                VT_UI2 => Some(inner.Anonymous.uiVal as i32),
                VT_UI4 => Some(inner.Anonymous.ulVal as i32),
                VT_UINT => Some(inner.Anonymous.uintVal as i32),
                VT_BOOL => Some(if inner.Anonymous.boolVal != VARIANT_BOOL(0) {
                    -1
                } else {
                    0
                }),
                _ => None,
            }
        }
    }

    fn as_dispatch(&self) -> Option<IDispatch> {
        unsafe {
            let inner = &*self.0.Anonymous.Anonymous;
            if inner.vt == VT_DISPATCH {
                (*inner.Anonymous.pdispVal).clone()
            } else {
                None
            }
        }
    }
}

impl Drop for OwnedVariant {
    fn drop(&mut self) {
        unsafe {
            let _ = VariantClear(&mut self.0);
        }
    }
}

fn drop_excepinfo_bstrs(ex: &mut EXCEPINFO) {
    unsafe {
        ManuallyDrop::drop(&mut ex.bstrSource);
        ManuallyDrop::drop(&mut ex.bstrDescription);
        ManuallyDrop::drop(&mut ex.bstrHelpFile);
    }
}

fn format_excepinfo(ex: &mut EXCEPINFO, fallback_hr: HRESULT) -> String {
    if let Some(fill) = ex.pfnDeferredFillIn {
        unsafe {
            let _ = fill(ex);
        }
    }
    let desc = ex.bstrDescription.to_string();
    let src = ex.bstrSource.to_string();
    let scode = ex.scode;
    drop_excepinfo_bstrs(ex);

    let clean_desc = desc.trim();
    let clean_src = src.trim();
    if !clean_desc.is_empty() && !clean_src.is_empty() {
        format!("{}: {}", clean_src, clean_desc)
    } else if !clean_desc.is_empty() {
        clean_desc.to_string()
    } else if scode != 0 {
        format!("COM 异常 (0x{:08X})", scode as u32)
    } else {
        format!("COM 调用失败 (0x{:08X})", fallback_hr.0 as u32)
    }
}

fn is_busy_hresult(hr: HRESULT) -> bool {
    hr == RPC_E_CALL_REJECTED || hr == RPC_E_SERVERCALL_RETRYLATER
}

fn is_disconnect_hresult(hr: HRESULT) -> bool {
    hr == RPC_E_DISCONNECTED
        || hr.0 == RPC_S_SERVER_UNAVAILABLE
        || hr.0 == RPC_S_CALL_FAILED
        || hr.0 == RPC_S_CALL_FAILED_DNE
        || hr.0 == CO_E_OBJNOTCONNECTED
        || hr.0 == MK_E_UNAVAILABLE
}

fn to_wide_null(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

fn get_dispid(disp: &IDispatch, name: &str) -> Result<i32, HRESULT> {
    let wide = to_wide_null(name);
    let mut name_ptr = PCWSTR(wide.as_ptr());
    let mut dispid: i32 = 0;
    unsafe {
        disp.GetIDsOfNames(
            &GUID::zeroed(),
            &mut name_ptr,
            1,
            LOCALE_USER_DEFAULT,
            &mut dispid,
        )
        .map_err(|e| e.code())?;
    }
    Ok(dispid)
}

#[derive(Debug)]
enum InvokeErr {
    HResult(HRESULT, String),
    Superseded,
}

fn invoke_raw_once(
    disp: &IDispatch,
    dispid: i32,
    flags: DISPATCH_FLAGS,
    args_in_order: &mut [OwnedVariant],
    is_put: bool,
) -> Result<OwnedVariant, (HRESULT, String)> {
    // COM DISPPARAMS expects arguments in REVERSE order.
    let mut raw_args: Vec<VARIANT> = Vec::with_capacity(args_in_order.len());
    for v in args_in_order.iter().rev() {
        // Shallow-copy raw VARIANT bytes; ownership stays in `args_in_order`
        // so `raw_args` is NOT passed to VariantClear.
        raw_args.push(unsafe { std::ptr::read(&v.0) });
    }

    let mut named_put = DISPID_PROPERTYPUT;
    let params = DISPPARAMS {
        rgvarg: if raw_args.is_empty() {
            std::ptr::null_mut()
        } else {
            raw_args.as_mut_ptr()
        },
        rgdispidNamedArgs: if is_put {
            &mut named_put
        } else {
            std::ptr::null_mut()
        },
        cArgs: raw_args.len() as u32,
        cNamedArgs: if is_put { 1 } else { 0 },
    };

    let mut result = OwnedVariant::empty();
    let mut excep = EXCEPINFO::default();
    let mut arg_err: u32 = 0;

    let res = unsafe {
        disp.Invoke(
            dispid,
            &GUID::zeroed(),
            LOCALE_USER_DEFAULT,
            flags,
            &params,
            if is_put { None } else { Some(&mut result.0) },
            Some(&mut excep),
            Some(&mut arg_err),
        )
    };

    // Prevent raw_args from doing anything on drop (VARIANT doesn't implement Drop in windows-0.62).
    match res {
        Ok(()) => {
            drop_excepinfo_bstrs(&mut excep);
            Ok(result)
        }
        Err(err) => {
            let hr = err.code();
            let msg = if hr == DISP_E_EXCEPTION {
                format_excepinfo(&mut excep, hr)
            } else {
                drop_excepinfo_bstrs(&mut excep);
                format!("COM 调用失败 (0x{:08X}): {}", hr.0 as u32, err.message())
            };
            Err((hr, msg))
        }
    }
}

fn invoke_with_busy_retry(
    disp: &IDispatch,
    dispid: i32,
    flags: DISPATCH_FLAGS,
    args_in_order: &mut [OwnedVariant],
    is_put: bool,
    generation: Option<u64>,
) -> Result<OwnedVariant, InvokeErr> {
    const BACKOFF_MS: &[u64] = &[40, 60, 80, 100, 130, 160, 200, 240];
    let mut attempt = 0usize;
    loop {
        if is_apply_superseded(generation) {
            return Err(InvokeErr::Superseded);
        }
        match invoke_raw_once(disp, dispid, flags, args_in_order, is_put) {
            Ok(val) => return Ok(val),
            Err((hr, msg)) => {
                if is_busy_hresult(hr) && attempt < BACKOFF_MS.len() {
                    let wait = BACKOFF_MS[attempt];
                    attempt += 1;
                    std::thread::sleep(Duration::from_millis(wait));
                    continue;
                }
                return Err(InvokeErr::HResult(hr, msg));
            }
        }
    }
}

fn disp_get_prop(
    disp: &IDispatch,
    name: &str,
    generation: Option<u64>,
) -> Result<OwnedVariant, InvokeErr> {
    let dispid = get_dispid(disp, name)
        .map_err(|hr| InvokeErr::HResult(hr, format!("获取属性 {} 失败 (0x{:08X})", name, hr.0 as u32)))?;
    invoke_with_busy_retry(disp, dispid, DISPATCH_PROPERTYGET, &mut [], false, generation)
}

fn disp_call_method(
    disp: &IDispatch,
    name: &str,
    mut args: Vec<OwnedVariant>,
    generation: Option<u64>,
) -> Result<OwnedVariant, InvokeErr> {
    let dispid = get_dispid(disp, name)
        .map_err(|hr| InvokeErr::HResult(hr, format!("获取方法 {} 失败 (0x{:08X})", name, hr.0 as u32)))?;
    invoke_with_busy_retry(
        disp,
        dispid,
        DISPATCH_METHOD | DISPATCH_PROPERTYGET,
        &mut args,
        false,
        generation,
    )
}

fn disp_put_str(
    disp: &IDispatch,
    name: &str,
    value: &str,
    generation: Option<u64>,
) -> Result<(), InvokeErr> {
    let dispid = get_dispid(disp, name)
        .map_err(|hr| InvokeErr::HResult(hr, format!("设置属性 {} 失败 (0x{:08X})", name, hr.0 as u32)))?;
    let mut args = [OwnedVariant::from_str(value)];
    let _ = invoke_with_busy_retry(disp, dispid, DISPATCH_PROPERTYPUT, &mut args, true, generation)?;
    Ok(())
}

struct CachedApp {
    disp: IDispatch,
    dispids: HashMap<String, i32>,
}

struct ComWorkerState {
    apps: HashMap<String, CachedApp>,
}

impl ComWorkerState {
    fn new() -> Self {
        Self {
            apps: HashMap::new(),
        }
    }

    fn connect_any(prog_ids: &[&str]) -> Option<IDispatch> {
        for prog_id in prog_ids {
            let wide = to_wide_null(prog_id);
            let clsid = match unsafe { CLSIDFromProgID(PCWSTR(wide.as_ptr())) } {
                Ok(c) => c,
                Err(e) => {
                    let _ = e.code() == HRESULT(CO_E_CLASSSTRING);
                    continue;
                }
            };
            let mut unk = None;
            let hr = unsafe { GetActiveObject(&clsid, None, &mut unk) };
            if hr.is_ok() {
                if let Some(u) = unk {
                    if let Ok(disp) = u.cast::<IDispatch>() {
                        return Some(disp);
                    }
                }
            }
        }
        None
    }

    fn get_or_connect(
        &mut self,
        cache_key: &str,
        prog_ids: &[&str],
        not_running_msg: &str,
    ) -> Result<&mut CachedApp, ComCallError> {
        if !self.apps.contains_key(cache_key) {
            let disp = Self::connect_any(prog_ids)
                .ok_or_else(|| ComCallError::NotRunning(not_running_msg.to_string()))?;
            self.apps.insert(
                cache_key.to_string(),
                CachedApp {
                    disp,
                    dispids: HashMap::new(),
                },
            );
        }
        Ok(self.apps.get_mut(cache_key).unwrap())
    }

    fn evict(&mut self, cache_key: &str) {
        self.apps.remove(cache_key);
    }

    fn invoke_cached_method(
        &mut self,
        cache_key: &str,
        prog_ids: &[&str],
        method_name: &str,
        make_args: impl Fn() -> Vec<OwnedVariant>,
        not_running_msg: &str,
        generation: Option<u64>,
    ) -> Result<OwnedVariant, ComCallError> {
        for attempt in 0..2 {
            if is_apply_superseded(generation) {
                return Err(ComCallError::Superseded);
            }
            let (disp, dispid) = {
                let entry = self.get_or_connect(cache_key, prog_ids, not_running_msg)?;
                let dispid = if let Some(&id) = entry.dispids.get(method_name) {
                    id
                } else {
                    match get_dispid(&entry.disp, method_name) {
                        Ok(id) => {
                            entry.dispids.insert(method_name.to_string(), id);
                            id
                        }
                        Err(hr) => {
                            if attempt == 0 && is_disconnect_hresult(hr) {
                                self.evict(cache_key);
                                continue;
                            }
                            return Err(ComCallError::Message(format!(
                                "查询 {} 方法失败 (0x{:08X})",
                                method_name, hr.0 as u32
                            )));
                        }
                    }
                };
                (entry.disp.clone(), dispid)
            };

            let mut args = make_args();
            match invoke_with_busy_retry(&disp, dispid, DISPATCH_METHOD, &mut args, false, generation) {
                Ok(val) => return Ok(val),
                Err(InvokeErr::Superseded) => return Err(ComCallError::Superseded),
                Err(InvokeErr::HResult(hr, msg)) => {
                    if attempt == 0 && is_disconnect_hresult(hr) {
                        self.evict(cache_key);
                        continue;
                    }
                    if is_disconnect_hresult(hr) {
                        self.evict(cache_key);
                        return Err(ComCallError::NotRunning(not_running_msg.to_string()));
                    }
                    return Err(ComCallError::Message(msg));
                }
            }
        }
        Err(ComCallError::NotRunning(not_running_msg.to_string()))
    }

    fn with_app<T>(
        &mut self,
        cache_key: &str,
        prog_ids: &[&str],
        not_running_msg: &str,
        generation: Option<u64>,
        f: impl Fn(&IDispatch) -> Result<T, AppOpError>,
    ) -> Result<T, ComCallError> {
        for attempt in 0..2 {
            if is_apply_superseded(generation) {
                return Err(ComCallError::Superseded);
            }
            let disp = self
                .get_or_connect(cache_key, prog_ids, not_running_msg)?
                .disp
                .clone();
            match f(&disp) {
                Ok(val) => return Ok(val),
                Err(AppOpError::Superseded) => return Err(ComCallError::Superseded),
                Err(AppOpError::Disconnect) => {
                    self.evict(cache_key);
                    if attempt == 0 {
                        continue;
                    }
                    return Err(ComCallError::NotRunning(not_running_msg.to_string()));
                }
                Err(AppOpError::Message(msg)) => return Err(ComCallError::Message(msg)),
            }
        }
        Err(ComCallError::NotRunning(not_running_msg.to_string()))
    }
}

enum AppOpError {
    Disconnect,
    Superseded,
    Message(String),
}

impl From<InvokeErr> for AppOpError {
    fn from(e: InvokeErr) -> Self {
        match e {
            InvokeErr::Superseded => AppOpError::Superseded,
            InvokeErr::HResult(hr, msg) => {
                if is_disconnect_hresult(hr) {
                    AppOpError::Disconnect
                } else {
                    AppOpError::Message(msg)
                }
            }
        }
    }
}

enum ComJob {
    DoJavaScript {
        cache_key: String,
        prog_ids: Vec<&'static str>,
        jsx: String,
        not_running_msg: &'static str,
        generation: Option<u64>,
        reply: mpsc::Sender<Result<String, ComCallError>>,
    },
    InDesignDoScript {
        jsx: String,
        generation: Option<u64>,
        reply: mpsc::Sender<Result<String, ComCallError>>,
    },
    ApplyPowerPoint {
        font_zh: String,
        font_en: String,
        generation: Option<u64>,
        reply: mpsc::Sender<Result<(), ComCallError>>,
    },
    ApplyWps {
        font_zh: String,
        font_en: String,
        generation: Option<u64>,
        reply: mpsc::Sender<Result<(), ComCallError>>,
    },
    ApplyWord {
        font_zh: String,
        font_en: String,
        generation: Option<u64>,
        reply: mpsc::Sender<Result<(), ComCallError>>,
    },
    ApplyCorelDraw {
        font_zh: String,
        font_en: String,
        generation: Option<u64>,
        reply: mpsc::Sender<Result<usize, ComCallError>>,
    },
}

/// Runs all Windows COM automation calls on a single dedicated persistent STA thread.
/// Reusing `IDispatch` proxies + `DISPID`s avoids both spawning `powershell.exe` (~500ms)
/// and PowerShell's per-process COM TypeLib reflection overhead (~2,700ms for Illustrator),
/// cutting steady-state apply latency from ~3,200ms down to ~15ms.
fn com_tx() -> &'static mpsc::Sender<ComJob> {
    static TX: OnceLock<mpsc::Sender<ComJob>> = OnceLock::new();
    TX.get_or_init(|| {
        let (tx, rx) = mpsc::channel::<ComJob>();
        let _ = std::thread::Builder::new()
            .name("shibafont-com-bridge".to_string())
            .spawn(move || {
                unsafe {
                    let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
                }
                let mut state = ComWorkerState::new();
                while let Ok(job) = rx.recv() {
                    match job {
                        ComJob::DoJavaScript {
                            cache_key,
                            prog_ids,
                            jsx,
                            not_running_msg,
                            generation,
                            reply,
                        } => {
                            let res = state
                                .invoke_cached_method(
                                    &cache_key,
                                    &prog_ids,
                                    "DoJavaScript",
                                    || vec![OwnedVariant::from_str(&jsx)],
                                    not_running_msg,
                                    generation,
                                )
                                .map(|v| v.as_string().unwrap_or_default());
                            let _ = reply.send(res);
                        }
                        ComJob::InDesignDoScript {
                            jsx,
                            generation,
                            reply,
                        } => {
                            const PROG_IDS: &[&str] = &[
                                "InDesign.Application",
                                "InDesign.Application.2026",
                                "InDesign.Application.2025",
                                "InDesign.Application.2024",
                                "InDesign.Application.2023",
                                "InDesign.Application.2022",
                                "InDesign.Application.CC.2021",
                                "InDesign.Application.CC.2020",
                                "InDesign.Application.CC.2019",
                            ];
                            // 1246973031 = 'JSCR' (idJavascript)
                            let res = state
                                .invoke_cached_method(
                                    "indesign",
                                    PROG_IDS,
                                    "DoScript",
                                    || {
                                        vec![
                                            OwnedVariant::from_str(&jsx),
                                            OwnedVariant::from_i32(1246973031),
                                        ]
                                    },
                                    "未检测到正在运行的 Adobe InDesign 实例",
                                    generation,
                                )
                                .map(|v| v.as_string().unwrap_or_default());
                            let _ = reply.send(res);
                        }
                        ComJob::ApplyPowerPoint {
                            font_zh,
                            font_en,
                            generation,
                            reply,
                        } => {
                            let res = state.with_app(
                                "powerpoint",
                                &["PowerPoint.Application"],
                                "未检测到正在运行的 PowerPoint 实例",
                                generation,
                                |app| apply_office_slide_app(app, &font_zh, &font_en, true, "PowerPoint", generation),
                            );
                            let _ = reply.send(res);
                        }
                        ComJob::ApplyWps {
                            font_zh,
                            font_en,
                            generation,
                            reply,
                        } => {
                            let res = state.with_app(
                                "wps",
                                &["KWPP.Application", "WPP.Application"],
                                "未检测到正在运行的 WPS 演示实例",
                                generation,
                                |app| apply_office_slide_app(app, &font_zh, &font_en, false, "WPS 演示", generation),
                            );
                            let _ = reply.send(res);
                        }
                        ComJob::ApplyWord {
                            font_zh,
                            font_en,
                            generation,
                            reply,
                        } => {
                            let res = state.with_app(
                                "word",
                                &["Word.Application", "Kwps.Application"],
                                "未检测到正在运行的 Word / WPS 文字实例",
                                generation,
                                |app| apply_word_com(app, &font_zh, &font_en, generation),
                            );
                            let _ = reply.send(res);
                        }
                        ComJob::ApplyCorelDraw {
                            font_zh,
                            font_en,
                            generation,
                            reply,
                        } => {
                            const PROG_IDS: &[&str] = &[
                                "CorelDRAW.Application",
                                "CorelDRAW.Application.27",
                                "CorelDRAW.Application.26",
                                "CorelDRAW.Application.25",
                                "CorelDRAW.Application.24",
                                "CorelDRAW.Application.23",
                                "CorelDRAW.Application.22",
                                "CorelDRAW.Application.21",
                                "CorelDRAW.Application.20",
                                "CorelDRAW.Application.19",
                                "CorelDRAW.Application.18",
                                "CorelDRAW.Application.17",
                                "CorelDRAW.Application.16",
                            ];
                            let res = state.with_app(
                                "coreldraw",
                                PROG_IDS,
                                "未检测到正在运行的 CorelDRAW 实例",
                                generation,
                                |app| apply_coreldraw_com(app, &font_zh, &font_en, generation),
                            );
                            let _ = reply.send(res);
                        }
                    }
                }
            });
        tx
    })
}

fn set_office_font_props(
    font_disp: &IDispatch,
    font_zh: &str,
    font_en: &str,
    set_name_other: bool,
    generation: Option<u64>,
) -> Result<(), AppOpError> {
    disp_put_str(font_disp, "Name", font_zh, generation)?;
    let _ = disp_put_str(font_disp, "NameFarEast", font_zh, generation);
    let _ = disp_put_str(font_disp, "NameAscii", font_en, generation);
    if set_name_other {
        let _ = disp_put_str(font_disp, "NameOther", font_en, generation);
    }
    Ok(())
}

fn apply_slide_shape_recursive(
    shape: &IDispatch,
    font_zh: &str,
    font_en: &str,
    set_name_other: bool,
    generation: Option<u64>,
) -> Result<bool, AppOpError> {
    let mut applied = false;

    if let Ok(v) = disp_get_prop(shape, "HasTextFrame", generation) {
        if v.as_i32().unwrap_or(0) != 0 {
            if let Ok(tf_v) = disp_get_prop(shape, "TextFrame", generation) {
                if let Some(tf) = tf_v.as_dispatch() {
                    let has_text = disp_get_prop(&tf, "HasText", generation)
                        .ok()
                        .and_then(|ht| ht.as_i32())
                        .unwrap_or(-1);
                    if has_text != 0 {
                        if let Ok(tr_v) = disp_get_prop(&tf, "TextRange", generation) {
                            if let Some(tr) = tr_v.as_dispatch() {
                                if let Ok(f_v) = disp_get_prop(&tr, "Font", generation) {
                                    if let Some(f) = f_v.as_dispatch() {
                                        set_office_font_props(&f, font_zh, font_en, set_name_other, generation)?;
                                        applied = true;
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    if let Ok(v) = disp_get_prop(shape, "HasTable", generation) {
        if v.as_i32().unwrap_or(0) != 0 {
            if let Ok(tbl_v) = disp_get_prop(shape, "Table", generation) {
                if let Some(tbl) = tbl_v.as_dispatch() {
                    let rows = disp_get_prop(&tbl, "Rows", generation)
                        .ok()
                        .and_then(|x| x.as_dispatch())
                        .and_then(|r| disp_get_prop(&r, "Count", generation).ok())
                        .and_then(|c| c.as_i32())
                        .unwrap_or(0);
                    let cols = disp_get_prop(&tbl, "Columns", generation)
                        .ok()
                        .and_then(|x| x.as_dispatch())
                        .and_then(|r| disp_get_prop(&r, "Count", generation).ok())
                        .and_then(|c| c.as_i32())
                        .unwrap_or(0);
                    for r in 1..=rows {
                        for c in 1..=cols {
                            if let Ok(cell_v) = disp_call_method(
                                &tbl,
                                "Cell",
                                vec![OwnedVariant::from_i32(r), OwnedVariant::from_i32(c)],
                                generation,
                            ) {
                                if let Some(cell) = cell_v.as_dispatch() {
                                    if let Ok(csh_v) = disp_get_prop(&cell, "Shape", generation) {
                                        if let Some(csh) = csh_v.as_dispatch() {
                                            if apply_slide_shape_recursive(
                                                &csh,
                                                font_zh,
                                                font_en,
                                                set_name_other,
                                                generation,
                                            )? {
                                                applied = true;
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    if let Ok(v) = disp_get_prop(shape, "Type", generation) {
        // msoGroup == 6
        if v.as_i32() == Some(6) {
            if let Ok(grp_v) = disp_get_prop(shape, "GroupItems", generation) {
                if let Some(grp) = grp_v.as_dispatch() {
                    let count = disp_get_prop(&grp, "Count", generation)
                        .ok()
                        .and_then(|c| c.as_i32())
                        .unwrap_or(0);
                    for i in 1..=count {
                        if let Ok(sub_v) =
                            disp_call_method(&grp, "Item", vec![OwnedVariant::from_i32(i)], generation)
                        {
                            if let Some(sub) = sub_v.as_dispatch() {
                                if apply_slide_shape_recursive(
                                    &sub,
                                    font_zh,
                                    font_en,
                                    set_name_other,
                                    generation,
                                )? {
                                    applied = true;
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    Ok(applied)
}

fn apply_office_slide_app(
    app: &IDispatch,
    font_zh: &str,
    font_en: &str,
    set_name_other: bool,
    app_label: &str,
    generation: Option<u64>,
) -> Result<(), AppOpError> {
    let win = match disp_get_prop(app, "ActiveWindow", generation) {
        Ok(v) => v.as_dispatch().ok_or_else(|| {
            AppOpError::Message(format!("{} 中没有打开的演示文稿窗口", app_label))
        })?,
        Err(InvokeErr::Superseded) => return Err(AppOpError::Superseded),
        Err(InvokeErr::HResult(hr, _)) if is_disconnect_hresult(hr) => {
            return Err(AppOpError::Disconnect);
        }
        Err(_) => {
            return Err(AppOpError::Message(format!(
                "{} 中没有打开的演示文稿窗口",
                app_label
            )));
        }
    };
    let sel = match disp_get_prop(&win, "Selection", generation) {
        Ok(v) => v.as_dispatch().ok_or_else(|| {
            AppOpError::Message(format!("请在 {} 中选中文本框或文字后再点击应用", app_label))
        })?,
        Err(InvokeErr::Superseded) => return Err(AppOpError::Superseded),
        Err(InvokeErr::HResult(hr, _)) if is_disconnect_hresult(hr) => {
            return Err(AppOpError::Disconnect);
        }
        Err(_) => {
            return Err(AppOpError::Message(format!(
                "请在 {} 中选中文本框或文字后再点击应用",
                app_label
            )));
        }
    };
    let sel_type = disp_get_prop(&sel, "Type", generation)?
        .as_i32()
        .unwrap_or(0);

    let mut applied = false;
    if sel_type == 3 {
        // ppSelectionText
        if let Some(tr) = disp_get_prop(&sel, "TextRange", generation)?.as_dispatch() {
            if let Some(f) = disp_get_prop(&tr, "Font", generation)?.as_dispatch() {
                set_office_font_props(&f, font_zh, font_en, set_name_other, generation)?;
                applied = true;
            }
        }
    } else if sel_type == 2 {
        // ppSelectionShapes
        if let Some(sr) = disp_get_prop(&sel, "ShapeRange", generation)?.as_dispatch() {
            let count = disp_get_prop(&sr, "Count", generation)?
                .as_i32()
                .unwrap_or(0);
            for i in 1..=count {
                if let Some(sh) =
                    disp_call_method(&sr, "Item", vec![OwnedVariant::from_i32(i)], generation)?
                        .as_dispatch()
                {
                    if apply_slide_shape_recursive(
                        &sh,
                        font_zh,
                        font_en,
                        set_name_other,
                        generation,
                    )? {
                        applied = true;
                    }
                }
            }
        }
    }

    if !applied {
        return Err(AppOpError::Message(format!(
            "请在 {} 中选中文本框或文字后再点击应用",
            app_label
        )));
    }
    Ok(())
}

fn apply_word_com(
    app: &IDispatch,
    font_zh: &str,
    font_en: &str,
    generation: Option<u64>,
) -> Result<(), AppOpError> {
    let sel = match disp_get_prop(app, "Selection", generation) {
        Ok(v) => v.as_dispatch().ok_or_else(|| {
            AppOpError::Message("请在 Word / WPS 文字中选中文本后再应用".to_string())
        })?,
        Err(InvokeErr::Superseded) => return Err(AppOpError::Superseded),
        Err(InvokeErr::HResult(hr, _)) if is_disconnect_hresult(hr) => {
            return Err(AppOpError::Disconnect);
        }
        Err(_) => {
            return Err(AppOpError::Message(
                "请在 Word / WPS 文字中打开文档并选中文本后再应用".to_string(),
            ));
        }
    };
    let font = match disp_get_prop(&sel, "Font", generation) {
        Ok(v) => v.as_dispatch().ok_or_else(|| {
            AppOpError::Message("请在 Word / WPS 文字中选中文本后再应用".to_string())
        })?,
        Err(InvokeErr::Superseded) => return Err(AppOpError::Superseded),
        Err(InvokeErr::HResult(hr, _)) if is_disconnect_hresult(hr) => {
            return Err(AppOpError::Disconnect);
        }
        Err(_) => {
            return Err(AppOpError::Message(
                "请在 Word / WPS 文字中选中文本后再应用".to_string(),
            ));
        }
    };
    set_office_font_props(&font, font_zh, font_en, true, generation)?;
    Ok(())
}

fn apply_cdr_shape_recursive(
    shape: &IDispatch,
    font_zh: &str,
    font_en: &str,
    generation: Option<u64>,
) -> Result<usize, AppOpError> {
    let shape_type = disp_get_prop(shape, "Type", generation)?
        .as_i32()
        .unwrap_or(0);
    // cdrGroupShape == 7, cdrTextShape == 6
    if shape_type == 7 {
        let mut applied = 0usize;
        if let Some(sub) = disp_get_prop(shape, "Shapes", generation)?.as_dispatch() {
            let count = disp_get_prop(&sub, "Count", generation)?
                .as_i32()
                .unwrap_or(0);
            for j in 1..=count {
                if let Some(child) =
                    disp_call_method(&sub, "Item", vec![OwnedVariant::from_i32(j)], generation)?
                        .as_dispatch()
                {
                    applied += apply_cdr_shape_recursive(&child, font_zh, font_en, generation)?;
                }
            }
        }
        return Ok(applied);
    }
    if shape_type == 6 {
        if let Some(text) = disp_get_prop(shape, "Text", generation)?.as_dispatch() {
            if let Some(story) = disp_get_prop(&text, "Story", generation)?.as_dispatch() {
                if disp_put_str(&story, "Font", font_zh, generation).is_ok() {
                    return Ok(1);
                }
                if font_en != font_zh && disp_put_str(&story, "Font", font_en, generation).is_ok() {
                    return Ok(1);
                }
            }
        }
    }
    Ok(0)
}

fn apply_coreldraw_com(
    app: &IDispatch,
    font_zh: &str,
    font_en: &str,
    generation: Option<u64>,
) -> Result<usize, AppOpError> {
    let doc = match disp_get_prop(app, "ActiveDocument", generation) {
        Ok(v) => v
            .as_dispatch()
            .ok_or_else(|| AppOpError::Message("CorelDRAW 中没有打开的文档".to_string()))?,
        Err(InvokeErr::Superseded) => return Err(AppOpError::Superseded),
        Err(InvokeErr::HResult(hr, _)) if is_disconnect_hresult(hr) => {
            return Err(AppOpError::Disconnect);
        }
        Err(_) => {
            return Err(AppOpError::Message("CorelDRAW 中没有打开的文档".to_string()));
        }
    };

    let mut shapes: Vec<IDispatch> = Vec::new();
    if let Ok(sel_v) = disp_get_prop(app, "ActiveSelectionRange", generation) {
        if let Some(sel) = sel_v.as_dispatch() {
            let count = disp_get_prop(&sel, "Count", generation)
                .ok()
                .and_then(|c| c.as_i32())
                .unwrap_or(0);
            for i in 1..=count {
                if let Ok(item_v) =
                    disp_call_method(&sel, "Item", vec![OwnedVariant::from_i32(i)], generation)
                {
                    if let Some(sh) = item_v.as_dispatch() {
                        shapes.push(sh);
                    }
                }
            }
        }
    }

    if shapes.is_empty() {
        if let Some(single) = disp_get_prop(app, "ActiveShape", generation)?.as_dispatch() {
            shapes.push(single);
        } else {
            return Err(AppOpError::Message("请在 CorelDRAW 中选中文本对象后再应用".to_string()));
        }
    }

    let _ = disp_call_method(
        &doc,
        "BeginCommandGroup",
        vec![OwnedVariant::from_str("ShibaFont Apply Font")],
        generation,
    );
    let mut applied = 0usize;
    let res = (|| -> Result<(), AppOpError> {
        for sh in &shapes {
            applied += apply_cdr_shape_recursive(sh, font_zh, font_en, generation)?;
        }
        Ok(())
    })();
    let _ = disp_call_method(&doc, "EndCommandGroup", vec![], generation);
    res?;

    if applied == 0 {
        return Err(AppOpError::Message(
            "当前选区中未包含 CorelDRAW 文本对象".to_string(),
        ));
    }
    Ok(applied)
}

pub fn do_javascript(
    cache_key: &str,
    prog_ids: &[&'static str],
    jsx: &str,
    not_running_msg: &'static str,
    generation: Option<u64>,
) -> Result<String, ComCallError> {
    if is_apply_superseded(generation) {
        return Err(ComCallError::Superseded);
    }
    let (reply_tx, reply_rx) = mpsc::channel();
    com_tx()
        .send(ComJob::DoJavaScript {
            cache_key: cache_key.to_string(),
            prog_ids: prog_ids.to_vec(),
            jsx: jsx.to_string(),
            not_running_msg,
            generation,
            reply: reply_tx,
        })
        .map_err(|_| ComCallError::Message("Windows COM 桥接线程不可用".to_string()))?;
    reply_rx
        .recv()
        .map_err(|_| ComCallError::Message("Windows COM 桥接线程异常退出".to_string()))?
}

pub fn indesign_do_script(jsx: &str, generation: Option<u64>) -> Result<String, ComCallError> {
    if is_apply_superseded(generation) {
        return Err(ComCallError::Superseded);
    }
    let (reply_tx, reply_rx) = mpsc::channel();
    com_tx()
        .send(ComJob::InDesignDoScript {
            jsx: jsx.to_string(),
            generation,
            reply: reply_tx,
        })
        .map_err(|_| ComCallError::Message("Windows COM 桥接线程不可用".to_string()))?;
    reply_rx
        .recv()
        .map_err(|_| ComCallError::Message("Windows COM 桥接线程异常退出".to_string()))?
}

pub fn apply_powerpoint(
    font_zh: &str,
    font_en: &str,
    generation: Option<u64>,
) -> Result<(), ComCallError> {
    if is_apply_superseded(generation) {
        return Err(ComCallError::Superseded);
    }
    let (reply_tx, reply_rx) = mpsc::channel();
    com_tx()
        .send(ComJob::ApplyPowerPoint {
            font_zh: font_zh.to_string(),
            font_en: font_en.to_string(),
            generation,
            reply: reply_tx,
        })
        .map_err(|_| ComCallError::Message("Windows COM 桥接线程不可用".to_string()))?;
    reply_rx
        .recv()
        .map_err(|_| ComCallError::Message("Windows COM 桥接线程异常退出".to_string()))?
}

pub fn apply_wps(
    font_zh: &str,
    font_en: &str,
    generation: Option<u64>,
) -> Result<(), ComCallError> {
    if is_apply_superseded(generation) {
        return Err(ComCallError::Superseded);
    }
    let (reply_tx, reply_rx) = mpsc::channel();
    com_tx()
        .send(ComJob::ApplyWps {
            font_zh: font_zh.to_string(),
            font_en: font_en.to_string(),
            generation,
            reply: reply_tx,
        })
        .map_err(|_| ComCallError::Message("Windows COM 桥接线程不可用".to_string()))?;
    reply_rx
        .recv()
        .map_err(|_| ComCallError::Message("Windows COM 桥接线程异常退出".to_string()))?
}

pub fn apply_word(
    font_zh: &str,
    font_en: &str,
    generation: Option<u64>,
) -> Result<(), ComCallError> {
    if is_apply_superseded(generation) {
        return Err(ComCallError::Superseded);
    }
    let (reply_tx, reply_rx) = mpsc::channel();
    com_tx()
        .send(ComJob::ApplyWord {
            font_zh: font_zh.to_string(),
            font_en: font_en.to_string(),
            generation,
            reply: reply_tx,
        })
        .map_err(|_| ComCallError::Message("Windows COM 桥接线程不可用".to_string()))?;
    reply_rx
        .recv()
        .map_err(|_| ComCallError::Message("Windows COM 桥接线程异常退出".to_string()))?
}

pub fn apply_coreldraw(
    font_zh: &str,
    font_en: &str,
    generation: Option<u64>,
) -> Result<usize, ComCallError> {
    if is_apply_superseded(generation) {
        return Err(ComCallError::Superseded);
    }
    let (reply_tx, reply_rx) = mpsc::channel();
    com_tx()
        .send(ComJob::ApplyCorelDraw {
            font_zh: font_zh.to_string(),
            font_en: font_en.to_string(),
            generation,
            reply: reply_tx,
        })
        .map_err(|_| ComCallError::Message("Windows COM 桥接线程不可用".to_string()))?;
    reply_rx
        .recv()
        .map_err(|_| ComCallError::Message("Windows COM 桥接线程异常退出".to_string()))?
}

fn query_process_image_path(pid: u32) -> Option<String> {
    use windows_sys::Win32::Foundation::{CloseHandle, MAX_PATH};
    use windows_sys::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION,
    };

    if pid == 0 {
        return None;
    }
    unsafe {
        let h_proc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if h_proc.is_null() {
            return None;
        }
        let mut path_buf = [0u16; MAX_PATH as usize * 2];
        let mut size = path_buf.len() as u32;
        let ok = QueryFullProcessImageNameW(h_proc, 0, path_buf.as_mut_ptr(), &mut size);
        CloseHandle(h_proc);
        if ok != 0 && size > 0 {
            Some(String::from_utf16_lossy(&path_buf[..size as usize]))
        } else {
            None
        }
    }
}

struct EnumTargetState {
    self_pid: u32,
    pid_proc_names: HashMap<u32, Option<String>>,
    found_kinds: HashSet<&'static str>,
}

/// Fast native (<2ms) replacement for spawning `powershell.exe Get-Process` to detect
/// running creative/office apps.
pub fn probe_running_target_native() -> Option<String> {
    use windows_sys::Win32::Foundation::{BOOL, HWND, LPARAM};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetWindowTextW, GetWindowThreadProcessId,
    };

    unsafe extern "system" fn enum_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let state = &mut *(lparam as *mut EnumTargetState);
        let mut pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, &mut pid);
        if pid == 0 || pid == state.self_pid {
            return 1;
        }
        let proc_name = state
            .pid_proc_names
            .entry(pid)
            .or_insert_with(|| {
                query_process_image_path(pid).and_then(|full| {
                    Path::new(&full)
                        .file_name()
                        .and_then(|n| n.to_str())
                        .map(|s| s.to_string())
                })
            })
            .clone();
        let Some(proc_name) = proc_name else {
            return 1;
        };
        if proc_name.is_empty() {
            return 1;
        }
        let mut title_buf = [0u16; 256];
        let tlen = GetWindowTextW(hwnd, title_buf.as_mut_ptr(), title_buf.len() as i32);
        let title = if tlen > 0 {
            String::from_utf16_lossy(&title_buf[..tlen as usize])
        } else {
            String::new()
        };
        let (kind, _) = crate::app_bridge::classify_process(&proc_name, &title);
        if kind != "unknown" {
            state.found_kinds.insert(kind);
        }
        1
    }

    let mut state = EnumTargetState {
        self_pid: std::process::id(),
        pid_proc_names: HashMap::new(),
        found_kinds: HashSet::new(),
    };
    unsafe {
        EnumWindows(Some(enum_proc), &mut state as *mut EnumTargetState as LPARAM);
    }

    const PRIORITY: &[&str] = &[
        "shibadesign",
        "photoshop",
        "illustrator",
        "indesign",
        "coreldraw",
        "aftereffects",
        "powerpoint",
        "wps",
        "word",
        "affinity",
        "premiere",
        "figma",
        "jianying",
        "c4d",
    ];
    for kind in PRIORITY {
        if state.found_kinds.contains(kind) {
            return Some((*kind).to_string());
        }
    }
    None
}

/// Finds the full executable path of a running process by executable filename (e.g. "afterfx.exe").
pub fn find_process_exe_path(target_exe_lower: &str) -> Option<String> {
    use windows_sys::Win32::Foundation::{BOOL, HWND, LPARAM};
    use windows_sys::Win32::UI::WindowsAndMessaging::{EnumWindows, GetWindowThreadProcessId};

    struct FindExeState<'a> {
        self_pid: u32,
        target_lower: &'a str,
        seen_pids: HashSet<u32>,
        found: Option<String>,
    }

    unsafe extern "system" fn enum_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let state = &mut *(lparam as *mut FindExeState);
        let mut pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, &mut pid);
        if pid == 0 || pid == state.self_pid || !state.seen_pids.insert(pid) {
            return 1;
        }
        if let Some(full) = query_process_image_path(pid) {
            let name_lower = Path::new(&full)
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            if name_lower == state.target_lower {
                state.found = Some(full);
                return 0;
            }
        }
        1
    }

    let mut state = FindExeState {
        self_pid: std::process::id(),
        target_lower: target_exe_lower,
        seen_pids: HashSet::new(),
        found: None,
    };
    unsafe {
        EnumWindows(Some(enum_proc), &mut state as *mut FindExeState as LPARAM);
    }
    state.found
}

/// Sends a non-blocking high-priority `WM_FONTCHANGE` directly to every top-level window
/// belonging to `target_kind` (visible and hidden, so Adobe CoolType / Office message loops
/// receive it immediately), followed by a non-blocking `PostMessageW(HWND_BROADCAST, WM_FONTCHANGE)`.
pub fn notify_target_app_font_change(target_kind: &str) -> usize {
    use windows_sys::Win32::Foundation::{BOOL, HWND, LPARAM};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetWindowTextW, GetWindowThreadProcessId, PostMessageW, SendNotifyMessageW,
        HWND_BROADCAST, WM_FONTCHANGE,
    };

    struct NotifyState<'a> {
        self_pid: u32,
        target_kind: &'a str,
        pid_proc_names: HashMap<u32, Option<String>>,
        matched_pids: HashSet<u32>,
        notified: usize,
    }

    unsafe extern "system" fn enum_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let state = &mut *(lparam as *mut NotifyState);
        let mut pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, &mut pid);
        if pid == 0 || pid == state.self_pid {
            return 1;
        }
        let matches = if state.matched_pids.contains(&pid) {
            true
        } else {
            let proc_name = state
                .pid_proc_names
                .entry(pid)
                .or_insert_with(|| {
                    query_process_image_path(pid).and_then(|full| {
                        Path::new(&full)
                            .file_name()
                            .and_then(|n| n.to_str())
                            .map(|s| s.to_string())
                    })
                })
                .clone();
            if let Some(proc_name) = proc_name {
                let mut title_buf = [0u16; 128];
                let tlen = GetWindowTextW(hwnd, title_buf.as_mut_ptr(), title_buf.len() as i32);
                let title = if tlen > 0 {
                    String::from_utf16_lossy(&title_buf[..tlen as usize])
                } else {
                    String::new()
                };
                if crate::app_bridge::classify_process(&proc_name, &title).0 == state.target_kind {
                    state.matched_pids.insert(pid);
                    true
                } else {
                    false
                }
            } else {
                false
            }
        };

        if matches {
            // SendNotifyMessageW returns immediately for cross-process windows while
            // delivering WM_FONTCHANGE at sent-message priority.
            let _ = SendNotifyMessageW(hwnd, WM_FONTCHANGE, 0, 0);
            state.notified += 1;
        }
        1
    }

    let mut state = NotifyState {
        self_pid: std::process::id(),
        target_kind,
        pid_proc_names: HashMap::new(),
        matched_pids: HashSet::new(),
        notified: 0,
    };
    unsafe {
        if !target_kind.is_empty() && target_kind != "unknown" {
            EnumWindows(Some(enum_proc), &mut state as *mut NotifyState as LPARAM);
        }
        let _ = PostMessageW(HWND_BROADCAST, WM_FONTCHANGE, 0, 0);
    }
    state.notified
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn owned_variant_roundtrips_string_and_i32_safely() {
        let s = OwnedVariant::from_str("RampartOne-Regular ランパート One");
        assert_eq!(
            s.as_string().as_deref(),
            Some("RampartOne-Regular ランパート One")
        );
        let n = OwnedVariant::from_i32(1246973031);
        assert_eq!(n.as_i32(), Some(1246973031));
        assert_eq!(n.as_string().as_deref(), Some("1246973031"));
        let e = OwnedVariant::empty();
        assert_eq!(e.as_string().as_deref(), Some(""));
    }

    #[test]
    fn apply_generation_tracks_superseding() {
        let g1 = next_apply_generation();
        assert!(!is_apply_superseded(Some(g1)));
        let g2 = next_apply_generation();
        assert!(g2 > g1);
        assert!(is_apply_superseded(Some(g1)));
        assert!(!is_apply_superseded(Some(g2)));
        assert!(!is_apply_superseded(None));
    }

    #[test]
    fn probe_running_target_native_is_fast() {
        let t0 = std::time::Instant::now();
        let _found = probe_running_target_native();
        let elapsed = t0.elapsed();
        assert!(
            elapsed < Duration::from_secs(1),
            "native process probe should be near-instant, took {:?}",
            elapsed
        );
    }

    #[test]
    #[ignore]
    fn live_illustrator_readonly_com_benchmark() {
        let jsx = r#"(function(){
  var f = app.textFonts.getByName("RampartOne-Regular");
  return "OK:" + f.name + ":" + app.textFonts.length;
})();"#;
        for i in 1..=3 {
            let t0 = std::time::Instant::now();
            let res = do_javascript(
                "illustrator",
                &["Illustrator.Application"],
                jsx,
                "未检测到 Illustrator",
                None,
            );
            println!("Rust native COM call #{}: {:?} -> {:?}", i, t0.elapsed(), res);
            assert!(res.is_ok(), "call {} failed: {:?}", i, res);
        }
    }
}
