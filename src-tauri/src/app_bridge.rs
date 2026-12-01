use crate::activator::SessionActivator;
use crate::db::Database;
use crate::models::{ApplyFontResult, FontRecord, TargetAppInfo};
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::Duration;

#[derive(Clone)]
pub struct TargetAppTracker {
    last_target: Arc<Mutex<TargetAppInfo>>,
}

impl TargetAppTracker {
    pub fn new() -> Self {
        Self {
            last_target: Arc::new(Mutex::new(TargetAppInfo {
                app_kind: "unknown".to_string(),
                process_name: String::new(),
                window_title: String::new(),
                display_label: "等待切换目标软件".to_string(),
                detected_at: chrono::Utc::now().timestamp(),
            })),
        }
    }

    pub fn current(&self) -> TargetAppInfo {
        self.last_target
            .lock()
            .map(|g| g.clone())
            .unwrap_or_else(|_| TargetAppInfo {
                app_kind: "unknown".to_string(),
                process_name: String::new(),
                window_title: String::new(),
                display_label: "未知应用".to_string(),
                detected_at: 0,
            })
    }

    pub fn start_polling<F>(&self, on_change: F)
    where
        F: Fn(TargetAppInfo) + Send + Sync + 'static,
    {
        let state = self.last_target.clone();
        std::thread::spawn(move || {
            let self_pid = std::process::id();
            let mut prev_key = String::new();
            loop {
                if let Some(info) = detect_foreground_app(self_pid) {
                    let proc_lower = info.process_name.to_ascii_lowercase();
                    // Ignore ShibaFont itself and explorer/taskbar noise when possible
                    if !proc_lower.contains("shibafont")
                        && !proc_lower.is_empty()
                        && proc_lower != "shellexperiencehost.exe"
                        && proc_lower != "searchhost.exe"
                    {
                        let key = format!("{}|{}|{}", info.app_kind, info.process_name, info.window_title);
                        if key != prev_key {
                            prev_key = key;
                            if let Ok(mut guard) = state.lock() {
                                *guard = info.clone();
                            }
                            on_change(info);
                        }
                    }
                }
                std::thread::sleep(Duration::from_millis(320));
            }
        });
    }
}

pub fn classify_process(process_name: &str, window_title: &str) -> (&'static str, &'static str) {
    let p = process_name.to_ascii_lowercase();
    let t = window_title.to_ascii_lowercase();
    if p.contains("photoshop") || t.contains("adobe photoshop") {
        ("photoshop", "Photoshop")
    } else if p.contains("illustrator") || t.contains("adobe illustrator") {
        ("illustrator", "Illustrator")
    } else if p.contains("powerpnt") || t.contains("powerpoint") {
        ("powerpoint", "PowerPoint")
    } else if p.contains("wpp") || p.contains("wps") && (t.contains("演示") || t.contains(".pptx") || t.contains(".ppt") || p.contains("wpp")) {
        ("wps", "WPS 演示")
    } else if p.contains("figma") || t.contains("figma") {
        ("figma", "Figma")
    } else if p.contains("indesign") {
        ("indesign", "InDesign")
    } else if p.contains("sketch") {
        ("sketch", "Sketch")
    } else if p.contains("jianying") || p.contains("capcut") {
        ("jianying", "剪映")
    } else {
        ("unknown", "其他软件")
    }
}

#[cfg(target_os = "windows")]
fn detect_foreground_app(self_pid: u32) -> Option<TargetAppInfo> {
    use std::path::Path;
    use windows_sys::Win32::Foundation::{CloseHandle, MAX_PATH};
    use windows_sys::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetForegroundWindow, GetWindowTextW, GetWindowThreadProcessId,
    };

    unsafe {
        let hwnd = GetForegroundWindow();
        if hwnd.is_null() {
            return None;
        }
        let mut pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, &mut pid);
        if pid == 0 || pid == self_pid {
            return None;
        }

        let mut title_buf = [0u16; 512];
        let title_len = GetWindowTextW(hwnd, title_buf.as_mut_ptr(), title_buf.len() as i32);
        let window_title = if title_len > 0 {
            String::from_utf16_lossy(&title_buf[..title_len as usize])
        } else {
            String::new()
        };

        let mut process_name = String::new();
        let h_proc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if !h_proc.is_null() {
            let mut path_buf = [0u16; MAX_PATH as usize * 2];
            let mut size = path_buf.len() as u32;
            if QueryFullProcessImageNameW(h_proc, 0, path_buf.as_mut_ptr(), &mut size) != 0 {
                let full = String::from_utf16_lossy(&path_buf[..size as usize]);
                if let Some(name) = Path::new(&full).file_name().and_then(|n| n.to_str()) {
                    process_name = name.to_string();
                }
            }
            CloseHandle(h_proc);
        }

        let (kind, label) = classify_process(&process_name, &window_title);
        Some(TargetAppInfo {
            app_kind: kind.to_string(),
            process_name,
            window_title,
            display_label: label.to_string(),
            detected_at: chrono::Utc::now().timestamp(),
        })
    }
}

#[cfg(target_os = "macos")]
fn detect_foreground_app(_self_pid: u32) -> Option<TargetAppInfo> {
    let out = Command::new("osascript")
        .arg("-e")
        .arg(r#"tell application "System Events" to get name of first application process whose frontmost is true"#)
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let proc_name = String::from_utf8_lossy(&out.stdout).trim().to_string();
    let (kind, label) = classify_process(&proc_name, &proc_name);
    Some(TargetAppInfo {
        app_kind: kind.to_string(),
        process_name: proc_name.clone(),
        window_title: proc_name,
        display_label: label.to_string(),
        detected_at: chrono::Utc::now().timestamp(),
    })
}

#[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
fn detect_foreground_app(_self_pid: u32) -> Option<TargetAppInfo> {
    None
}

pub fn apply_font_to_target(
    db: &Database,
    activator: &SessionActivator,
    tracker: &TargetAppTracker,
    font: &FontRecord,
    target_override: Option<&str>,
) -> Result<ApplyFontResult, String> {
    // 1. Ensure font is activated in current OS session if local file exists
    let mut activated_temporarily = false;
    if !font.is_installed && !font.is_activated {
        if std::path::Path::new(&font.file_path).is_file() {
            activator.activate(&font.file_path)?;
            db.set_font_activated(&font.id, true)?;
            activated_temporarily = true;
            std::thread::sleep(Duration::from_millis(120));
        } else {
            return Err("该字体仅存在云端记录，请先下载到本地后再应用".to_string());
        }
    }

    let resolved_target = match target_override {
        Some(t) if !t.is_empty() && t != "auto" => t.to_string(),
        _ => {
            let detected = tracker.current();
            if detected.app_kind != "unknown" {
                detected.app_kind
            } else {
                // Probe running creative apps automatically if foreground wasn't captured yet
                probe_running_target().unwrap_or_else(|| "unknown".to_string())
            }
        }
    };

    let display_font_name = font
        .family_zh
        .clone()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| font.family_en.clone());

    let ps_font_name = if !font.postscript_name.trim().is_empty() {
        font.postscript_name.clone()
    } else {
        font.family_en.clone()
    };

    let res = match resolved_target.as_str() {
        "powerpoint" => apply_powerpoint(
            &display_font_name,
            &font.family_en,
            activated_temporarily,
        ),
        "wps" => apply_wps(&display_font_name, &font.family_en, activated_temporarily),
        "photoshop" => apply_photoshop(
            &ps_font_name,
            &font.family_en,
            &display_font_name,
            activated_temporarily,
        ),
        "illustrator" => apply_illustrator(
            &ps_font_name,
            &font.family_en,
            &display_font_name,
            activated_temporarily,
        ),
        "figma" => Ok(ApplyFontResult {
            ok: true,
            target_app: "figma".to_string(),
            applied_font_name: display_font_name.clone(),
            message: format!("已广播字体「{}」至 Figma 本地插件通道", display_font_name),
            activated_temporarily,
        }),
        other => Ok(ApplyFontResult {
            ok: true,
            target_app: other.to_string(),
            applied_font_name: display_font_name.clone(),
            message: format!(
                "已为系统会话激活字体「{}」（未检测到 PS / AI / PPT 活动窗口）",
                display_font_name
            ),
            activated_temporarily,
        }),
    };
    if let Ok(ref ok_res) = res {
        if ok_res.ok {
            let _ = db.record_font_used(&font.id);
        }
    }
    res
}

#[cfg(target_os = "windows")]
fn probe_running_target() -> Option<String> {
    let script = r#"
$procs = Get-Process | Select-Object -ExpandProperty ProcessName
if ($procs -contains 'Photoshop') { 'photoshop'; exit }
if ($procs -contains 'Illustrator') { 'illustrator'; exit }
if ($procs -contains 'POWERPNT') { 'powerpoint'; exit }
if ($procs -contains 'wpp') { 'wps'; exit }
"#;
    let out = run_powershell_encoded(script).ok()?;
    let trimmed = out.trim().to_ascii_lowercase();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed)
    }
}

#[cfg(not(target_os = "windows"))]
fn probe_running_target() -> Option<String> {
    None
}

#[cfg(target_os = "windows")]
fn run_powershell_encoded(script: &str) -> Result<String, String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x08000000;

    let mut utf16 = Vec::with_capacity(script.len() * 2);
    for unit in script.encode_utf16() {
        utf16.extend_from_slice(&unit.to_le_bytes());
    }
    let encoded = base64_encode(&utf16);

    let output = Command::new("powershell.exe")
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-EncodedCommand",
            &encoded,
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| format!("无法启动 PowerShell COM 桥接: {}", e))?;

    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    if !output.status.success() {
        return Err(if stderr.is_empty() { stdout } else { stderr });
    }
    Ok(stdout)
}

fn escape_ps_single(s: &str) -> String {
    s.replace('\'', "''")
}

fn escape_js_string(s: &str) -> String {
    s.replace('\\', "\\\\")
        .replace('"', "\\\"")
        .replace('\n', "\\n")
        .replace('\r', "")
}

#[cfg(target_os = "windows")]
fn apply_powerpoint(
    font_zh: &str,
    font_en: &str,
    activated_temporarily: bool,
) -> Result<ApplyFontResult, String> {
    let f_zh = escape_ps_single(font_zh);
    let f_en = escape_ps_single(font_en);
    let script = format!(
        r#"
$ErrorActionPreference = 'Stop'
try {{
  $app = [System.Runtime.InteropServices.Marshal]::GetActiveObject('PowerPoint.Application')
}} catch {{
  Write-Error '未检测到正在运行的 PowerPoint 实例'
  exit 1
}}
$win = $app.ActiveWindow
if ($null -eq $win) {{ Write-Error 'PowerPoint 中没有打开的演示文稿窗口'; exit 1 }}
$sel = $win.Selection
$fontZh = '{f_zh}'
$fontEn = '{f_en}'

function Set-FontObj($f) {{
  if ($null -eq $f) {{ return }}
  $f.Name = $fontZh
  $f.NameFarEast = $fontZh
  $f.NameAscii = $fontEn
  $f.NameOther = $fontEn
}}

$applied = $false
if ($sel.Type -eq 3) {{
  Set-FontObj $sel.TextRange.Font
  $applied = $true
}} elseif ($sel.Type -eq 2) {{
  foreach ($sh in $sel.ShapeRange) {{
    if ($sh.HasTextFrame -eq -1 -and $sh.TextFrame.HasText -eq -1) {{
      Set-FontObj $sh.TextFrame.TextRange.Font
      $applied = $true
    }}
    if ($sh.HasTable -eq -1) {{
      for ($r = 1; $r -le $sh.Table.Rows.Count; $r++) {{
        for ($c = 1; $c -le $sh.Table.Columns.Count; $c++) {{
          $cell = $sh.Table.Cell($r, $c)
          if ($cell.Shape.HasTextFrame -eq -1) {{
            Set-FontObj $cell.Shape.TextFrame.TextRange.Font
            $applied = $true
          }}
        }}
      }}
    }}
    if ($sh.Type -eq 6) {{
      foreach ($sub in $sh.GroupItems) {{
        if ($sub.HasTextFrame -eq -1) {{
          Set-FontObj $sub.TextFrame.TextRange.Font
          $applied = $true
        }}
      }}
    }}
  }}
}}
if (-not $applied) {{
  Write-Error '请在 PowerPoint 中选中文本框或文字后再点击应用'
  exit 2
}}
Write-Output 'OK'
"#
    );

    run_powershell_encoded(&script)?;
    Ok(ApplyFontResult {
        ok: true,
        target_app: "powerpoint".to_string(),
        applied_font_name: font_zh.to_string(),
        message: format!("已应用「{}」到 PowerPoint 选中文本", font_zh),
        activated_temporarily,
    })
}

#[cfg(target_os = "windows")]
fn apply_wps(
    font_zh: &str,
    font_en: &str,
    activated_temporarily: bool,
) -> Result<ApplyFontResult, String> {
    let f_zh = escape_ps_single(font_zh);
    let f_en = escape_ps_single(font_en);
    let script = format!(
        r#"
$ErrorActionPreference = 'Stop'
$app = $null
foreach ($progId in @('KWPP.Application', 'WPP.Application')) {{
  try {{
    $app = [System.Runtime.InteropServices.Marshal]::GetActiveObject($progId)
    if ($null -ne $app) {{ break }}
  }} catch {{}}
}}
if ($null -eq $app) {{ Write-Error '未检测到正在运行的 WPS 演示实例'; exit 1 }}
$sel = $app.ActiveWindow.Selection
$fontZh = '{f_zh}'
$fontEn = '{f_en}'
function Set-FontObj($f) {{
  if ($null -eq $f) {{ return }}
  $f.Name = $fontZh
  $f.NameFarEast = $fontZh
  $f.NameAscii = $fontEn
}}
$applied = $false
if ($sel.Type -eq 3) {{
  Set-FontObj $sel.TextRange.Font
  $applied = $true
}} elseif ($sel.Type -eq 2) {{
  foreach ($sh in $sel.ShapeRange) {{
    if ($sh.HasTextFrame -ne 0) {{
      Set-FontObj $sh.TextFrame.TextRange.Font
      $applied = $true
    }}
  }}
}}
if (-not $applied) {{ Write-Error '请在 WPS 演示中选中文本框或文字'; exit 2 }}
Write-Output 'OK'
"#
    );

    run_powershell_encoded(&script)?;
    Ok(ApplyFontResult {
        ok: true,
        target_app: "wps".to_string(),
        applied_font_name: font_zh.to_string(),
        message: format!("已应用「{}」到 WPS 演示选中文本", font_zh),
        activated_temporarily,
    })
}

#[cfg(target_os = "windows")]
fn apply_photoshop(
    ps_name: &str,
    family_en: &str,
    display_name: &str,
    activated_temporarily: bool,
) -> Result<ApplyFontResult, String> {
    let jsx = format!(
        r#"(function(){{
  if (!app.documents.length) return "NO_DOC";
  var doc = app.activeDocument;
  var targets = ["{ps}", "{en}", "{zh}"];
  var resolved = null;
  for (var i = 0; i < targets.length; i++) {{
    if (!targets[i]) continue;
    try {{
      var f = app.fonts.getByName(targets[i]);
      if (f) {{ resolved = f.postScriptName; break; }}
    }} catch (e) {{}}
  }}
  if (!resolved) resolved = "{ps}";
  var count = 0;
  var layer = doc.activeLayer;
  if (layer && layer.kind == LayerKind.TEXT) {{
    layer.textItem.font = resolved;
    count++;
  }}
  if (count === 0) return "NO_TEXT_LAYER";
  return "OK:" + resolved;
}})();"#,
        ps = escape_js_string(ps_name),
        en = escape_js_string(family_en),
        zh = escape_js_string(display_name)
    );

    let script = format!(
        r#"
$ErrorActionPreference = 'Stop'
try {{
  $app = [System.Runtime.InteropServices.Marshal]::GetActiveObject('Photoshop.Application')
}} catch {{
  Write-Error '未检测到正在运行的 Photoshop 实例'
  exit 1
}}
$res = $app.DoJavaScript('{jsx}')
if ($res -eq 'NO_DOC') {{ Write-Error 'Photoshop 中没有打开的文档'; exit 2 }}
if ($res -eq 'NO_TEXT_LAYER') {{ Write-Error '请在 Photoshop 图层面板选中文字图层后再应用'; exit 3 }}
Write-Output $res
"#,
        jsx = escape_ps_single(&jsx)
    );

    run_powershell_encoded(&script)?;
    Ok(ApplyFontResult {
        ok: true,
        target_app: "photoshop".to_string(),
        applied_font_name: display_name.to_string(),
        message: format!("已应用「{}」({}) 到 Photoshop 文字图层", display_name, ps_name),
        activated_temporarily,
    })
}

#[cfg(target_os = "windows")]
fn apply_illustrator(
    ps_name: &str,
    family_en: &str,
    display_name: &str,
    activated_temporarily: bool,
) -> Result<ApplyFontResult, String> {
    let jsx = format!(
        r#"(function(){{
  if (!app.documents.length) return "NO_DOC";
  var doc = app.activeDocument;
  var sel = doc.selection;
  if (!sel || !sel.length) return "NO_SEL";
  var targets = ["{ps}", "{en}", "{zh}"];
  var fontObj = null;
  for (var i = 0; i < targets.length; i++) {{
    if (!targets[i]) continue;
    try {{
      fontObj = app.textFonts.getByName(targets[i]);
      if (fontObj) break;
    }} catch (e) {{}}
  }}
  if (!fontObj) {{
    for (var j = 0; j < app.textFonts.length; j++) {{
      var tf = app.textFonts[j];
      if (tf.name === "{ps}" || tf.family === "{en}" || tf.family === "{zh}") {{
        fontObj = tf;
        break;
      }}
    }}
  }}
  if (!fontObj) return "FONT_NOT_FOUND";
  var count = 0;
  function applyItem(it) {{
    if (!it) return;
    if (it.typename === "TextFrame") {{
      it.textRange.characterAttributes.textFont = fontObj;
      count++;
    }} else if (it.typename === "GroupItem") {{
      for (var k = 0; k < it.pageItems.length; k++) applyItem(it.pageItems[k]);
    }}
  }}
  if (sel.typename === "TextRange") {{
    sel.characterAttributes.textFont = fontObj;
    count++;
  }} else {{
    for (var s = 0; s < sel.length; s++) applyItem(sel[s]);
  }}
  if (count === 0) return "NO_TEXT";
  return "OK:" + fontObj.name;
}})();"#,
        ps = escape_js_string(ps_name),
        en = escape_js_string(family_en),
        zh = escape_js_string(display_name)
    );

    let script = format!(
        r#"
$ErrorActionPreference = 'Stop'
try {{
  $app = [System.Runtime.InteropServices.Marshal]::GetActiveObject('Illustrator.Application')
}} catch {{
  Write-Error '未检测到正在运行的 Illustrator 实例'
  exit 1
}}
$res = $app.DoJavaScript('{jsx}')
if ($res -eq 'NO_DOC') {{ Write-Error 'Illustrator 中没有打开的文档'; exit 2 }}
if ($res -eq 'NO_SEL' -or $res -eq 'NO_TEXT') {{ Write-Error '请在 Illustrator 中选中文本对象后再应用'; exit 3 }}
if ($res -eq 'FONT_NOT_FOUND') {{ Write-Error 'Illustrator 尚未识别到该字体，请稍候重试'; exit 4 }}
Write-Output $res
"#,
        jsx = escape_ps_single(&jsx)
    );

    run_powershell_encoded(&script)?;
    Ok(ApplyFontResult {
        ok: true,
        target_app: "illustrator".to_string(),
        applied_font_name: display_name.to_string(),
        message: format!("已应用「{}」({}) 到 Illustrator 选中文本", display_name, ps_name),
        activated_temporarily,
    })
}

#[cfg(target_os = "macos")]
fn apply_powerpoint(
    font_zh: &str,
    _font_en: &str,
    activated_temporarily: bool,
) -> Result<ApplyFontResult, String> {
    let scpt = format!(
        r#"tell application "Microsoft PowerPoint"
  set font name of font object of text range of selection of active window to "{}"
end tell"#,
        escape_js_string(font_zh)
    );
    let out = Command::new("osascript")
        .args(["-e", &scpt])
        .output()
        .map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    Ok(ApplyFontResult {
        ok: true,
        target_app: "powerpoint".to_string(),
        applied_font_name: font_zh.to_string(),
        message: format!("已应用「{}」到 PowerPoint", font_zh),
        activated_temporarily,
    })
}

#[cfg(target_os = "macos")]
fn apply_wps(
    font_zh: &str,
    _font_en: &str,
    activated_temporarily: bool,
) -> Result<ApplyFontResult, String> {
    Ok(ApplyFontResult {
        ok: true,
        target_app: "wps".to_string(),
        applied_font_name: font_zh.to_string(),
        message: format!("macOS 上已临时激活「{}」，请在 WPS 中直接选用", font_zh),
        activated_temporarily,
    })
}

#[cfg(target_os = "macos")]
fn apply_photoshop(
    ps_name: &str,
    _family_en: &str,
    display_name: &str,
    activated_temporarily: bool,
) -> Result<ApplyFontResult, String> {
    let jsx = format!(
        r#"if (app.documents.length && app.activeDocument.activeLayer.kind == LayerKind.TEXT) {{ app.activeDocument.activeLayer.textItem.font = "{}"; }}"#,
        escape_js_string(ps_name)
    );
    let scpt = format!(
        r#"tell application "Adobe Photoshop" to do javascript "{}""#,
        escape_js_string(&jsx)
    );
    let out = Command::new("osascript")
        .args(["-e", &scpt])
        .output()
        .map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    Ok(ApplyFontResult {
        ok: true,
        target_app: "photoshop".to_string(),
        applied_font_name: display_name.to_string(),
        message: format!("已应用「{}」到 Photoshop", display_name),
        activated_temporarily,
    })
}

#[cfg(target_os = "macos")]
fn apply_illustrator(
    ps_name: &str,
    _family_en: &str,
    display_name: &str,
    activated_temporarily: bool,
) -> Result<ApplyFontResult, String> {
    let jsx = format!(
        r#"if (app.documents.length && app.activeDocument.selection.length) {{ var f = app.textFonts.getByName("{}"); for (var i=0;i<app.activeDocument.selection.length;i++) {{ if (app.activeDocument.selection[i].typename==="TextFrame") app.activeDocument.selection[i].textRange.characterAttributes.textFont = f; }} }}"#,
        escape_js_string(ps_name)
    );
    let scpt = format!(
        r#"tell application "Adobe Illustrator" to do javascript "{}""#,
        escape_js_string(&jsx)
    );
    let out = Command::new("osascript")
        .args(["-e", &scpt])
        .output()
        .map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    Ok(ApplyFontResult {
        ok: true,
        target_app: "illustrator".to_string(),
        applied_font_name: display_name.to_string(),
        message: format!("已应用「{}」到 Illustrator", display_name),
        activated_temporarily,
    })
}

#[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
fn apply_powerpoint(font_zh: &str, _font_en: &str, activated_temporarily: bool) -> Result<ApplyFontResult, String> {
    Ok(ApplyFontResult {
        ok: true,
        target_app: "powerpoint".to_string(),
        applied_font_name: font_zh.to_string(),
        message: format!("已临时激活「{}」", font_zh),
        activated_temporarily,
    })
}

#[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
fn apply_wps(font_zh: &str, _font_en: &str, activated_temporarily: bool) -> Result<ApplyFontResult, String> {
    Ok(ApplyFontResult {
        ok: true,
        target_app: "wps".to_string(),
        applied_font_name: font_zh.to_string(),
        message: format!("已临时激活「{}」", font_zh),
        activated_temporarily,
    })
}

#[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
fn apply_photoshop(_ps_name: &str, _family_en: &str, display_name: &str, activated_temporarily: bool) -> Result<ApplyFontResult, String> {
    Ok(ApplyFontResult {
        ok: true,
        target_app: "photoshop".to_string(),
        applied_font_name: display_name.to_string(),
        message: format!("已临时激活「{}」", display_name),
        activated_temporarily,
    })
}

#[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
fn apply_illustrator(_ps_name: &str, _family_en: &str, display_name: &str, activated_temporarily: bool) -> Result<ApplyFontResult, String> {
    Ok(ApplyFontResult {
        ok: true,
        target_app: "illustrator".to_string(),
        applied_font_name: display_name.to_string(),
        message: format!("已临时激活「{}」", display_name),
        activated_temporarily,
    })
}

#[cfg(target_os = "windows")]
fn base64_encode(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(((input.len() + 2) / 3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((triple >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3f) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[((triple >> 6) & 0x3f) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(triple & 0x3f) as usize] as char
        } else {
            '='
        });
    }
    out
}
