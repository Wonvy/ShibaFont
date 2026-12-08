use crate::activator::SessionActivator;
use crate::db::{match_font_by_name, Database};
use crate::doc_parser;
use crate::models::{
    ActiveAppFontEntry, ActiveAppFontsResult, ApplyFontResult, FontRecord, FontUsageRef,
    TargetAppInfo,
};
use std::collections::HashMap;
use std::path::Path;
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
            let should_probe = state
                .lock()
                .map(|g| g.app_kind == "unknown")
                .unwrap_or(true);
            if should_probe {
                if let Some(kind) = probe_running_target() {
                    let label = app_kind_label(&kind).to_string();
                    let info = TargetAppInfo {
                        app_kind: kind,
                        process_name: label.clone(),
                        window_title: String::new(),
                        display_label: label,
                        detected_at: chrono::Utc::now().timestamp(),
                    };
                    prev_key = format!("{}|{}|{}", info.app_kind, info.process_name, info.window_title);
                    if let Ok(mut guard) = state.lock() {
                        *guard = info.clone();
                    }
                    on_change(info);
                }
            }
            loop {
                if let Some(info) = detect_foreground_app(self_pid) {
                    let proc_lower = info.process_name.to_ascii_lowercase();
                    // Ignore ShibaFont itself and explorer/taskbar noise when possible
                    if !proc_lower.contains("shibafont")
                        && !proc_lower.is_empty()
                        && proc_lower != "shellexperiencehost.exe"
                        && proc_lower != "searchhost.exe"
                    {
                        let has_known_target = state
                            .lock()
                            .map(|g| g.app_kind != "unknown")
                            .unwrap_or(false);
                        if info.app_kind == "unknown" && has_known_target {
                            std::thread::sleep(Duration::from_millis(320));
                            continue;
                        }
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
    if p.contains("shibadesign") || t.contains("shibadesign") {
        ("shibadesign", "ShibaDesign")
    } else if p.contains("photoshop") || t.contains("adobe photoshop") {
        ("photoshop", "Photoshop")
    } else if p.contains("illustrator") || t.contains("adobe illustrator") {
        ("illustrator", "Illustrator")
    } else if p.contains("indesign") || t.contains("adobe indesign") {
        ("indesign", "InDesign")
    } else if p.contains("coreldrw") || p.contains("coreldraw") || t.contains("coreldraw") {
        ("coreldraw", "CorelDRAW")
    } else if p.contains("afterfx") || t.contains("after effects") {
        ("aftereffects", "After Effects")
    } else if p.contains("premiere") || t.contains("premiere pro") {
        ("premiere", "Premiere Pro")
    } else if p.contains("affinity")
        || ((p.contains("designer") || p.contains("photo") || p.contains("publisher"))
            && t.contains("affinity"))
    {
        ("affinity", "Affinity")
    } else if p.contains("powerpnt") || t.contains("powerpoint") {
        ("powerpoint", "PowerPoint")
    } else if p.contains("wpp")
        || (p.contains("wps") && (t.contains("演示") || t.contains(".pptx") || t.contains(".ppt")))
    {
        ("wps", "WPS 演示")
    } else if p.contains("winword")
        || t.contains("microsoft word")
        || (p.contains("wps") && (t.contains("文字") || t.contains(".doc")))
    {
        ("word", "Word / WPS 文字")
    } else if p.contains("figma") || t.contains("figma") {
        ("figma", "Figma")
    } else if p.contains("sketch") {
        ("sketch", "Sketch")
    } else if p.contains("jianying") || p.contains("capcut") {
        ("jianying", "剪映 / CapCut")
    } else if p.contains("cinema 4d")
        || p.contains("cinema4d")
        || p.contains("blender")
        || t.contains("cinema 4d")
        || t.contains("blender")
    {
        ("c4d", "Cinema 4D / Blender")
    } else if p.contains("keynote") {
        ("keynote", "Keynote")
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

fn resolve_target_kind(tracker: &TargetAppTracker, target_override: Option<&str>) -> String {
    match target_override {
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
    }
}

fn app_kind_label(kind: &str) -> &'static str {
    match kind {
        "shibadesign" => "ShibaDesign",
        "photoshop" => "Photoshop",
        "illustrator" => "Illustrator",
        "indesign" => "InDesign",
        "coreldraw" => "CorelDRAW",
        "aftereffects" => "After Effects",
        "premiere" => "Premiere Pro",
        "affinity" => "Affinity",
        "powerpoint" => "PowerPoint",
        "wps" => "WPS 演示",
        "word" => "Word / WPS 文字",
        "figma" => "Figma",
        "sketch" => "Sketch",
        "jianying" => "剪映 / CapCut",
        "c4d" => "Cinema 4D / Blender",
        "keynote" => "Keynote",
        _ => "设计/办公软件",
    }
}

pub fn apply_font_to_target(
    db: &Database,
    activator: &SessionActivator,
    tracker: &TargetAppTracker,
    font: &FontRecord,
    target_override: Option<&str>,
) -> Result<ApplyFontResult, String> {
    apply_font_to_target_with_progress(db, activator, tracker, font, target_override, |_, _| {})
}

pub fn apply_font_to_target_with_progress<F>(
    db: &Database,
    activator: &SessionActivator,
    tracker: &TargetAppTracker,
    font: &FontRecord,
    target_override: Option<&str>,
    on_stage: F,
) -> Result<ApplyFontResult, String>
where
    F: Fn(&str, Option<&str>),
{
    let resolved_target = resolve_target_kind(tracker, target_override);

    // 1. Ensure font is activated in current OS session if local file exists
    let mut activated_temporarily = false;
    if !font.is_installed && !font.is_activated {
        if std::path::Path::new(&font.file_path).is_file() {
            on_stage("activating", Some(&resolved_target));
            activator.activate(&font.file_path)?;
            db.set_font_activated(&font.id, true)?;
            activated_temporarily = true;
            std::thread::sleep(Duration::from_millis(120));
        } else {
            return Err("该字体仅存在云端记录，请先下载到本地后再应用".to_string());
        }
    }

    on_stage("applying", Some(&resolved_target));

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
        "shibadesign" => apply_shibadesign(
            font,
            &display_font_name,
            &ps_font_name,
            activated_temporarily,
        ),
        "powerpoint" => apply_powerpoint(
            &display_font_name,
            &font.family_en,
            activated_temporarily,
        ),
        "wps" => apply_wps(&display_font_name, &font.family_en, activated_temporarily),
        "word" => apply_word(&display_font_name, &font.family_en, activated_temporarily),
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
        "indesign" => apply_indesign(
            &ps_font_name,
            &font.family_en,
            &display_font_name,
            &font.subfamily,
            activated_temporarily,
        ),
        "coreldraw" => apply_coreldraw(
            &display_font_name,
            &font.family_en,
            activated_temporarily,
        ),
        "aftereffects" => apply_aftereffects(
            &ps_font_name,
            &font.family_en,
            &display_font_name,
            activated_temporarily,
        ),
        "figma" | "sketch" | "affinity" | "premiere" | "jianying" | "c4d" | "keynote" => {
            let label = app_kind_label(&resolved_target);
            Ok(ApplyFontResult {
                ok: true,
                target_app: resolved_target.clone(),
                applied_font_name: display_font_name.clone(),
                message: format!(
                    "已为系统激活「{}」并推送至 {}（若字体菜单未刷新请重新点击文本工具）",
                    display_font_name, label
                ),
                activated_temporarily,
            })
        }
        other => Ok(ApplyFontResult {
            ok: true,
            target_app: other.to_string(),
            applied_font_name: display_font_name.clone(),
            message: format!(
                "已为系统会话激活字体「{}」（可在当前设计/办公软件字体列表中直接选用）",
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
    if read_shibadesign_bridge_info().is_some() {
        return Some("shibadesign".to_string());
    }
    let script = r#"
$procs = Get-Process | Select-Object -ExpandProperty ProcessName
if ($procs -contains 'ShibaDesign') { 'shibadesign'; exit }
if ($procs -contains 'Photoshop') { 'photoshop'; exit }
if ($procs -contains 'Illustrator') { 'illustrator'; exit }
if ($procs -contains 'InDesign') { 'indesign'; exit }
if ($procs -contains 'CorelDRW') { 'coreldraw'; exit }
if ($procs -contains 'AfterFX') { 'aftereffects'; exit }
if ($procs -contains 'POWERPNT') { 'powerpoint'; exit }
if ($procs -contains 'wpp') { 'wps'; exit }
if ($procs -contains 'WINWORD') { 'word'; exit }
if ($procs -contains 'AffinityDesigner2' -or $procs -contains 'AffinityPhoto2' -or $procs -contains 'AffinityPublisher2' -or $procs -contains 'Designer') { 'affinity'; exit }
if ($procs -contains 'Adobe Premiere Pro') { 'premiere'; exit }
if ($procs -contains 'Figma') { 'figma'; exit }
if ($procs -contains 'JianyingPro' -or $procs -contains 'CapCut') { 'jianying'; exit }
if ($procs -contains 'Cinema 4D' -or $procs -contains 'blender') { 'c4d'; exit }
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
    if read_shibadesign_bridge_info().is_some() {
        return Some("shibadesign".to_string());
    }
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

#[cfg(target_os = "windows")]
fn build_indesign_jsx(
    ps_name: &str,
    family_en: &str,
    display_name: &str,
    subfamily: &str,
) -> String {
    let combined_tab = if subfamily.trim().is_empty() {
        String::new()
    } else {
        format!("{}\t{}", family_en, subfamily)
    };
    format!(
        r#"(function(){{
  if (!app.documents.length) return "NO_DOC";
  var sel = app.selection;
  if (!sel || !sel.length) return "NO_SEL";
  var candidates = ["{ps}", "{tab}", "{en}", "{zh}"];
  var fontObj = null;
  for (var i = 0; i < candidates.length; i++) {{
    if (!candidates[i]) continue;
    try {{
      var f = app.fonts.itemByName(candidates[i]);
      if (f && f.isValid && f.status == FontStatus.INSTALLED) {{ fontObj = f; break; }}
    }} catch (e) {{}}
  }}
  if (!fontObj) {{
    var allFonts = app.fonts.everyItem().getElements();
    for (var j = 0; j < allFonts.length; j++) {{
      var it = allFonts[j];
      if (it.postscriptName === "{ps}" || it.fontFamily === "{en}" || it.fontFamily === "{zh}") {{
        fontObj = it;
        break;
      }}
    }}
  }}
  if (!fontObj) return "FONT_NOT_FOUND";
  var count = 0;
  function applyTarget(t) {{
    if (!t) return;
    var cname = t.constructor ? t.constructor.name : "";
    if (cname === "Text" || cname === "Character" || cname === "Word" || cname === "Line" || cname === "Paragraph" || cname === "TextStyleRange" || cname === "TextColumn" || cname === "Story" || cname === "InsertionPoint") {{
      t.appliedFont = fontObj;
      count++;
      return;
    }}
    if (cname === "TextFrame") {{
      t.texts.everyItem().appliedFont = fontObj;
      count++;
      return;
    }}
    if (t.allPageItems) {{
      var items = t.allPageItems;
      for (var k = 0; k < items.length; k++) applyTarget(items[k]);
    }}
  }}
  for (var s = 0; s < sel.length; s++) applyTarget(sel[s]);
  if (count === 0) return "NO_TEXT";
  return "OK:" + fontObj.name;
}})();"#,
        ps = escape_js_string(ps_name),
        tab = escape_js_string(&combined_tab),
        en = escape_js_string(family_en),
        zh = escape_js_string(display_name)
    )
}

#[cfg(target_os = "windows")]
fn apply_indesign(
    ps_name: &str,
    family_en: &str,
    display_name: &str,
    subfamily: &str,
    activated_temporarily: bool,
) -> Result<ApplyFontResult, String> {
    let jsx = build_indesign_jsx(ps_name, family_en, display_name, subfamily);
    let script = format!(
        r#"
$ErrorActionPreference = 'Stop'
$app = $null
foreach ($pid in @('InDesign.Application', 'InDesign.Application.2025', 'InDesign.Application.2024', 'InDesign.Application.2023', 'InDesign.Application.2022', 'InDesign.Application.CC.2021', 'InDesign.Application.CC.2020', 'InDesign.Application.CC.2019')) {{
  try {{
    $app = [System.Runtime.InteropServices.Marshal]::GetActiveObject($pid)
    if ($null -ne $app) {{ break }}
  }} catch {{}}
}}
if ($null -eq $app) {{
  Write-Error '未检测到正在运行的 Adobe InDesign 实例'
  exit 1
}}
# 1246973031 = 'JSCR' (idJavascript)
$res = $app.DoScript('{jsx}', 1246973031)
if ($res -eq 'NO_DOC') {{ Write-Error 'InDesign 中没有打开的文档'; exit 2 }}
if ($res -eq 'NO_SEL' -or $res -eq 'NO_TEXT') {{ Write-Error '请在 InDesign 中选中文本框或文字范围后再应用'; exit 3 }}
if ($res -eq 'FONT_NOT_FOUND') {{ Write-Error 'InDesign 尚未识别到该字体，请稍候重试'; exit 4 }}
Write-Output $res
"#,
        jsx = escape_ps_single(&jsx)
    );

    run_powershell_encoded(&script)?;
    Ok(ApplyFontResult {
        ok: true,
        target_app: "indesign".to_string(),
        applied_font_name: display_name.to_string(),
        message: format!("已应用「{}」({}) 到 InDesign 选中文本", display_name, ps_name),
        activated_temporarily,
    })
}

#[cfg(target_os = "windows")]
fn apply_coreldraw(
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
$progIds = @('CorelDRAW.Application') + (26..16 | ForEach-Object {{ "CorelDRAW.Application.$_" }})
foreach ($pid in $progIds) {{
  try {{
    $app = [System.Runtime.InteropServices.Marshal]::GetActiveObject($pid)
    if ($null -ne $app) {{ break }}
  }} catch {{}}
}}
if ($null -eq $app) {{
  Write-Error '未检测到正在运行的 CorelDRAW 实例'
  exit 1
}}
$doc = $app.ActiveDocument
if ($null -eq $doc) {{ Write-Error 'CorelDRAW 中没有打开的文档'; exit 2 }}
$sel = $app.ActiveSelectionRange
if ($null -eq $sel -or $sel.Count -eq 0) {{
  $single = $app.ActiveShape
  if ($null -eq $single) {{ Write-Error '请在 CorelDRAW 中选中文本对象后再应用'; exit 3 }}
  $shapes = @($single)
}} else {{
  $shapes = @()
  for ($i = 1; $i -le $sel.Count; $i++) {{ $shapes += $sel.Item($i) }}
}}
$fontZh = '{f_zh}'
$fontEn = '{f_en}'
$script:applied = 0
function Set-CdrShapeFont($s) {{
  if ($null -eq $s) {{ return }}
  if ($s.Type -eq 7) {{
    $sub = $s.Shapes
    for ($j = 1; $j -le $sub.Count; $j++) {{ Set-CdrShapeFont $sub.Item($j) }}
  }} elseif ($s.Type -eq 6) {{
    try {{
      $s.Text.Story.Font = $fontZh
      $script:applied++
    }} catch {{
      try {{
        $s.Text.Story.Font = $fontEn
        $script:applied++
      }} catch {{}}
    }}
  }}
}}
$doc.BeginCommandGroup('ShibaFont Apply Font')
try {{
  foreach ($s in $shapes) {{ Set-CdrShapeFont $s }}
}} finally {{
  $doc.EndCommandGroup()
}}
if ($script:applied -eq 0) {{
  Write-Error '当前选区中未包含 CorelDRAW 文本对象'
  exit 4
}}
Write-Output "OK:$($script:applied)"
"#,
        f_zh = f_zh,
        f_en = f_en
    );

    run_powershell_encoded(&script)?;
    Ok(ApplyFontResult {
        ok: true,
        target_app: "coreldraw".to_string(),
        applied_font_name: font_zh.to_string(),
        message: format!("已应用「{}」到 CorelDRAW 选中文本", font_zh),
        activated_temporarily,
    })
}

#[cfg(target_os = "windows")]
fn apply_aftereffects(
    ps_name: &str,
    _family_en: &str,
    display_name: &str,
    activated_temporarily: bool,
) -> Result<ApplyFontResult, String> {
    let jsx = format!(
        r#"(function(){{
  var comp = app.project.activeItem;
  if (!comp || !(comp instanceof CompItem)) return;
  var layers = comp.selectedLayers;
  if (!layers || !layers.length) return;
  app.beginUndoGroup("ShibaFont Apply Font");
  for (var i = 0; i < layers.length; i++) {{
    var lyr = layers[i];
    if (lyr instanceof TextLayer) {{
      var prop = lyr.property("Source Text");
      var td = prop.value;
      td.font = "{ps}";
      prop.setValue(td);
    }}
  }}
  app.endUndoGroup();
}})();"#,
        ps = escape_js_string(ps_name)
    );
    let script = format!(
        r#"
$ErrorActionPreference = 'Stop'
$proc = Get-Process -Name 'AfterFX' -ErrorAction SilentlyContinue | Select-Object -First 1
if ($null -eq $proc -or -not $proc.Path) {{
  Write-Error '未检测到正在运行的 After Effects 实例'
  exit 1
}}
$tmp = [System.IO.Path]::ChangeExtension([System.IO.Path]::GetTempFileName(), '.jsx')
try {{
  [System.IO.File]::WriteAllText($tmp, '{jsx}', [System.Text.Encoding]::UTF8)
  & $proc.Path -r $tmp | Out-Null
}} finally {{
  Remove-Item $tmp -ErrorAction SilentlyContinue
}}
"#,
        jsx = escape_ps_single(&jsx)
    );

    run_powershell_encoded(&script)?;
    Ok(ApplyFontResult {
        ok: true,
        target_app: "aftereffects".to_string(),
        applied_font_name: display_name.to_string(),
        message: format!("已应用「{}」({}) 到 After Effects 文本图层", display_name, ps_name),
        activated_temporarily,
    })
}

#[cfg(target_os = "windows")]
fn apply_word(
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
foreach ($pid in @('Word.Application', 'Kwps.Application')) {{
  try {{
    $app = [System.Runtime.InteropServices.Marshal]::GetActiveObject($pid)
    if ($null -ne $app) {{ break }}
  }} catch {{}}
}}
if ($null -eq $app) {{
  Write-Error '未检测到正在运行的 Word / WPS 文字实例'
  exit 1
}}
$sel = $app.Selection
if ($null -eq $sel -or $null -eq $sel.Font) {{
  Write-Error '请在 Word / WPS 文字中选中文本后再应用'
  exit 2
}}
$sel.Font.Name = '{f_zh}'
$sel.Font.NameFarEast = '{f_zh}'
$sel.Font.NameAscii = '{f_en}'
$sel.Font.NameOther = '{f_en}'
"#,
        f_zh = f_zh,
        f_en = f_en
    );

    run_powershell_encoded(&script)?;
    Ok(ApplyFontResult {
        ok: true,
        target_app: "word".to_string(),
        applied_font_name: font_zh.to_string(),
        message: format!("已应用「{}」到 Word / WPS 选中文字", font_zh),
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

#[cfg(target_os = "macos")]
fn apply_indesign(
    ps_name: &str,
    _family_en: &str,
    display_name: &str,
    _subfamily: &str,
    activated_temporarily: bool,
) -> Result<ApplyFontResult, String> {
    let jsx = format!(
        r#"if (app.documents.length && app.selection.length) {{ var f = app.fonts.itemByName("{}"); if (f.isValid) {{ for (var i=0;i<app.selection.length;i++) {{ try {{ app.selection[i].appliedFont = f; }} catch(e) {{ try {{ app.selection[i].texts.everyItem().appliedFont = f; }} catch(e2) {{}} }} }} }} }}"#,
        escape_js_string(ps_name)
    );
    let scpt = format!(
        r#"tell application id "com.adobe.InDesign" to do script "{}" language javascript"#,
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
        target_app: "indesign".to_string(),
        applied_font_name: display_name.to_string(),
        message: format!("已应用「{}」到 InDesign", display_name),
        activated_temporarily,
    })
}

#[cfg(target_os = "macos")]
fn apply_coreldraw(
    font_zh: &str,
    _font_en: &str,
    activated_temporarily: bool,
) -> Result<ApplyFontResult, String> {
    Ok(ApplyFontResult {
        ok: true,
        target_app: "coreldraw".to_string(),
        applied_font_name: font_zh.to_string(),
        message: format!("macOS 上已临时激活「{}」，请在 CorelDRAW 中直接选用", font_zh),
        activated_temporarily,
    })
}

#[cfg(target_os = "macos")]
fn apply_aftereffects(
    ps_name: &str,
    _family_en: &str,
    display_name: &str,
    activated_temporarily: bool,
) -> Result<ApplyFontResult, String> {
    let jsx = format!(
        r#"var c = app.project.activeItem; if (c && c instanceof CompItem) {{ for (var i=0;i<c.selectedLayers.length;i++) {{ if (c.selectedLayers[i] instanceof TextLayer) {{ var p=c.selectedLayers[i].property("Source Text"); var td=p.value; td.font="{}"; p.setValue(td); }} }} }}"#,
        escape_js_string(ps_name)
    );
    let scpt = format!(
        r#"tell application "Adobe After Effects" to DoScript "{}""#,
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
        target_app: "aftereffects".to_string(),
        applied_font_name: display_name.to_string(),
        message: format!("已应用「{}」到 After Effects", display_name),
        activated_temporarily,
    })
}

#[cfg(target_os = "macos")]
fn apply_word(
    font_zh: &str,
    _font_en: &str,
    activated_temporarily: bool,
) -> Result<ApplyFontResult, String> {
    let scpt = format!(
        r#"tell application "Microsoft Word" to set name of font object of selection to "{}""#,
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
        target_app: "word".to_string(),
        applied_font_name: font_zh.to_string(),
        message: format!("已应用「{}」到 Word", font_zh),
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

#[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
fn apply_indesign(_ps_name: &str, _family_en: &str, display_name: &str, _subfamily: &str, activated_temporarily: bool) -> Result<ApplyFontResult, String> {
    Ok(ApplyFontResult {
        ok: true,
        target_app: "indesign".to_string(),
        applied_font_name: display_name.to_string(),
        message: format!("已临时激活「{}」", display_name),
        activated_temporarily,
    })
}

#[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
fn apply_coreldraw(font_zh: &str, _font_en: &str, activated_temporarily: bool) -> Result<ApplyFontResult, String> {
    Ok(ApplyFontResult {
        ok: true,
        target_app: "coreldraw".to_string(),
        applied_font_name: font_zh.to_string(),
        message: format!("已临时激活「{}」", font_zh),
        activated_temporarily,
    })
}

#[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
fn apply_aftereffects(_ps_name: &str, _family_en: &str, display_name: &str, activated_temporarily: bool) -> Result<ApplyFontResult, String> {
    Ok(ApplyFontResult {
        ok: true,
        target_app: "aftereffects".to_string(),
        applied_font_name: display_name.to_string(),
        message: format!("已临时激活「{}」", display_name),
        activated_temporarily,
    })
}

#[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
fn apply_word(font_zh: &str, _font_en: &str, activated_temporarily: bool) -> Result<ApplyFontResult, String> {
    Ok(ApplyFontResult {
        ok: true,
        target_app: "word".to_string(),
        applied_font_name: font_zh.to_string(),
        message: format!("已临时激活「{}」", font_zh),
        activated_temporarily,
    })
}

#[derive(Debug, Clone, Default)]
struct RawAppDocumentFonts {
    document_name: String,
    document_path: Option<String>,
    fonts: Vec<(String, Option<bool>)>,
    usages: HashMap<String, Vec<FontUsageRef>>,
    usage_counts: HashMap<String, usize>,
    note: Option<String>,
}

fn is_noise_font_name(raw: &str) -> bool {
    let cleaned = raw.trim();
    if cleaned.is_empty() || cleaned.len() > 140 {
        return true;
    }
    let lower = cleaned.to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "adobeinvisfont"
            | "serif"
            | "sans-serif"
            | "monospace"
            | "cursive"
            | "fantasy"
            | "system-ui"
            | "ui-sans-serif"
            | "ui-serif"
            | "inherit"
            | "initial"
            | "unset"
            | "auto"
            | "none"
    ) || lower.starts_with("+mj-")
        || lower.starts_with("+mn-")
}

fn push_raw_font(
    out: &mut Vec<(String, Option<bool>)>,
    index_by_lower: &mut HashMap<String, usize>,
    raw_name: &str,
    missing_flag: Option<bool>,
) {
    let cleaned = raw_name
        .trim()
        .trim_matches(|c| c == '"' || c == '\'')
        .trim();
    if is_noise_font_name(cleaned) {
        return;
    }
    let key = cleaned.to_lowercase();
    if let Some(&idx) = index_by_lower.get(&key) {
        if missing_flag == Some(true) {
            out[idx].1 = Some(true);
        } else if out[idx].1.is_none() {
            out[idx].1 = missing_flag;
        }
        return;
    }
    index_by_lower.insert(key, out.len());
    out.push((cleaned.to_string(), missing_flag));
}

fn push_raw_usage(
    usages: &mut HashMap<String, Vec<FontUsageRef>>,
    font_name: &str,
    usage: FontUsageRef,
) {
    let cleaned_font = font_name
        .trim()
        .trim_matches(|c| c == '"' || c == '\'')
        .trim();
    if is_noise_font_name(cleaned_font) {
        return;
    }
    if usage.snippet.trim().is_empty() || usage.location.trim().is_empty() {
        return;
    }
    let key = cleaned_font.to_lowercase();
    let list = usages.entry(key).or_default();
    if list.len() >= 6 {
        return;
    }
    if list.iter().any(|u| {
        u.location == usage.location && u.snippet == usage.snippet && u.hidden == usage.hidden
    }) {
        return;
    }
    list.push(usage);
}

fn parse_raw_app_fonts_output(stdout: &str) -> RawAppDocumentFonts {
    let mut raw = RawAppDocumentFonts::default();
    let mut index_by_lower: HashMap<String, usize> = HashMap::new();

    for line in stdout.lines() {
        let line = line.trim_end_matches('\r');
        if line.is_empty() {
            continue;
        }
        if let Some(rest) = line.strip_prefix("DOC_NAME\t") {
            let trimmed = rest.trim();
            if !trimmed.is_empty() {
                raw.document_name = trimmed.to_string();
            }
        } else if let Some(rest) = line.strip_prefix("DOC_PATH\t") {
            let trimmed = rest.trim();
            if !trimmed.is_empty() {
                raw.document_path = Some(trimmed.to_string());
            }
        } else if let Some(rest) = line.strip_prefix("NOTE\t") {
            let trimmed = rest.trim();
            if !trimmed.is_empty() {
                raw.note = Some(trimmed.to_string());
            }
        } else if let Some(rest) = line.strip_prefix("FONT\t") {
            let mut parts = rest.splitn(2, '\t');
            let font_name = parts.next().unwrap_or("");
            let flag = match parts.next().map(|s| s.trim()) {
                Some("1") | Some("true") => Some(true),
                Some("0") | Some("false") => Some(false),
                _ => None,
            };
            push_raw_font(&mut raw.fonts, &mut index_by_lower, font_name, flag);
        } else if let Some(rest) = line.strip_prefix("USAGE\t") {
            let mut parts = rest.splitn(4, '\t');
            let font_name = parts.next().unwrap_or("");
            let location = parts.next().unwrap_or("").trim().to_string();
            let hidden = matches!(parts.next().map(|s| s.trim()), Some("1") | Some("true"));
            let snippet = parts.next().unwrap_or("").trim().to_string();
            push_raw_usage(
                &mut raw.usages,
                font_name,
                FontUsageRef {
                    location,
                    snippet,
                    hidden,
                },
            );
        } else if let Some(rest) = line.strip_prefix("USAGE_COUNT\t") {
            let mut parts = rest.splitn(2, '\t');
            let font_name = parts
                .next()
                .unwrap_or("")
                .trim()
                .trim_matches(|c| c == '"' || c == '\'')
                .trim();
            if !is_noise_font_name(font_name) {
                if let Some(count) = parts.next().and_then(|s| s.trim().parse::<usize>().ok()) {
                    let key = font_name.to_lowercase();
                    let entry = raw.usage_counts.entry(key).or_insert(0);
                    *entry = (*entry).max(count);
                }
            }
        }
    }

    raw
}

fn merge_doc_parser_fonts(raw: &mut RawAppDocumentFonts) {
    let Some(ref doc_path) = raw.document_path else {
        return;
    };
    let path = Path::new(doc_path);
    if !path.is_file() {
        return;
    }
    if let Ok(parsed) = doc_parser::extract_fonts_from_document_path(path) {
        let mut index_by_lower: HashMap<String, usize> = raw
            .fonts
            .iter()
            .enumerate()
            .map(|(i, (n, _))| (n.to_lowercase(), i))
            .collect();
        for n in parsed.font_names {
            push_raw_font(&mut raw.fonts, &mut index_by_lower, &n, None);
        }
        for (font_key, refs) in parsed.font_usages {
            for r in refs {
                push_raw_usage(&mut raw.usages, &font_key, r);
            }
        }
        for (font_key, cnt) in parsed.font_usage_counts {
            let entry = raw.usage_counts.entry(font_key).or_insert(0);
            *entry = (*entry).max(cnt);
        }
    }
}

fn enrich_active_app_fonts(
    db: &Database,
    app_kind: &str,
    app_label: &str,
    mut raw: RawAppDocumentFonts,
) -> Result<ActiveAppFontsResult, String> {
    let all_db_fonts = db.get_all_fonts()?;
    let project_dir = raw.document_path.as_deref().and_then(|p| {
        let parent = Path::new(p).parent()?;
        if parent.as_os_str().is_empty() {
            None
        } else {
            Some(parent.to_string_lossy().to_string())
        }
    });

    let mut entries = Vec::with_capacity(raw.fonts.len());
    let mut all_font_names = Vec::with_capacity(raw.fonts.len());
    let mut missing_font_names = Vec::new();

    for (name, app_reported_missing) in raw.fonts {
        all_font_names.push(name.clone());
        let matched = match_font_by_name(&all_db_fonts, &name);

        let (
            status,
            matched_font_id,
            matched_display_name,
            matched_file_path,
            is_installed,
            is_activated,
            license_tier,
            license_note,
        ) = match matched {
            Some((font, _by)) => {
                let has_local_file =
                    !font.file_path.starts_with("cloud://") && Path::new(&font.file_path).is_file();
                let status = if app_reported_missing == Some(true) {
                    if has_local_file {
                        "missing_matched_local"
                    } else {
                        "missing_matched_cloud"
                    }
                } else if font.is_installed || font.is_activated {
                    "installed"
                } else if has_local_file {
                    "missing_matched_local"
                } else {
                    "missing_matched_cloud"
                };

                if status != "installed" {
                    missing_font_names.push(name.clone());
                }

                (
                    status.to_string(),
                    Some(font.id),
                    Some(font.display_name),
                    Some(font.file_path),
                    font.is_installed,
                    font.is_activated,
                    Some(font.license_tier),
                    font.license_note,
                )
            }
            None => {
                missing_font_names.push(name.clone());
                let guessed_tier =
                    crate::scanner::detect_license_tier(None, &name, &name, &name, None, None);
                (
                    "missing".to_string(),
                    None,
                    None,
                    None,
                    false,
                    false,
                    Some(guessed_tier),
                    None,
                )
            }
        };

        let lower_key = name.to_lowercase();
        let usages = raw.usages.remove(&lower_key).unwrap_or_default();
        let usage_count = raw.usage_counts.remove(&lower_key).unwrap_or(0).max(usages.len());

        entries.push(ActiveAppFontEntry {
            name,
            status,
            app_reported_missing,
            matched_font_id,
            matched_display_name,
            matched_file_path,
            is_installed,
            is_activated,
            license_tier,
            license_note,
            usages,
            usage_count,
        });
    }

    let doc_name = if raw.document_name.trim().is_empty() {
        format!("{} 当前文档", app_label)
    } else {
        raw.document_name
    };

    Ok(ActiveAppFontsResult {
        app_kind: app_kind.to_string(),
        app_label: app_label.to_string(),
        document_name: doc_name,
        document_path: raw.document_path,
        project_dir,
        fonts: entries,
        all_font_names,
        missing_font_names,
        note: raw.note,
    })
}

pub fn extract_fonts_from_active_app(
    db: &Database,
    tracker: &TargetAppTracker,
    target_override: Option<&str>,
) -> Result<ActiveAppFontsResult, String> {
    let resolved_target = resolve_target_kind(tracker, target_override);
    let label = app_kind_label(&resolved_target);

    if resolved_target == "unknown" {
        return Err(
            "未检测到正在运行的设计或办公软件，请先切换或打开 PS / AI / ID / CDR / AE / PPT / Word 后重试"
                .to_string(),
        );
    }

    let mut raw = match resolved_target.as_str() {
        "shibadesign" => extract_shibadesign_fonts()?,
        "photoshop" => extract_photoshop_fonts()?,
        "illustrator" => extract_illustrator_fonts()?,
        "indesign" => extract_indesign_fonts()?,
        "powerpoint" => extract_powerpoint_fonts()?,
        "wps" => extract_wps_fonts()?,
        "word" => extract_word_fonts()?,
        "coreldraw" => extract_coreldraw_fonts()?,
        "aftereffects" => extract_aftereffects_fonts()?,
        _ => {
            return Err(format!(
                "{} 暂未提供本机文档字体读取接口，请拖入导出文档或直接粘贴缺失字体名",
                label
            ));
        }
    };

    merge_doc_parser_fonts(&mut raw);
    enrich_active_app_fonts(db, &resolved_target, label, raw)
}

#[cfg(target_os = "windows")]
fn parse_jsx_error(stdout: &str, app_label: &str) -> Result<RawAppDocumentFonts, String> {
    for line in stdout.lines() {
        let trimmed = line.trim();
        if let Some(code) = trimmed.strip_prefix("ERR:") {
            return Err(match code {
                "NO_DOC" => format!("{} 中当前没有打开的文档", app_label),
                other => format!("读取 {} 文档字体失败: {}", app_label, other),
            });
        }
    }
    Ok(parse_raw_app_fonts_output(stdout))
}

#[cfg(target_os = "windows")]
fn extract_photoshop_fonts() -> Result<RawAppDocumentFonts, String> {
    let jsx = r#"(function(){
  if (!app.documents.length) return "ERR:NO_DOC";
  var doc = app.activeDocument;
  var lines = ["DOC_NAME\t" + doc.name];
  try {
    if (doc.fullName) lines.push("DOC_PATH\t" + doc.fullName.fsName);
  } catch (e) {}

  var seen = {};
  var usageSeen = {};
  var usageCount = {};
  var usageTotal = {};
  var canonicalName = {};
  function cleanField(val) {
    return String(val || "").replace(/[\t\r\n]+/g, " ").replace(/^\s+|\s+$/g, "");
  }
  function formatSnippet(raw) {
    if (raw === null || raw === undefined) return "";
    var s = String(raw).replace(/\u0003/g, "");
    if (!s) return "";
    if (/^[\s\r\n\u00a0]+$/.test(s)) return "（纯空格）";
    s = s.replace(/[\r\n\t\s]+/g, " ").replace(/^\s+|\s+$/g, "");
    if (!s) return "";
    return s.length > 40 ? s.slice(0, 40) + "…" : s;
  }
  function addFont(name) {
    if (!name) return;
    var s = cleanField(name);
    if (!s || s === "AdobeInvisFont") return;
    var k = s.toLowerCase();
    if (!canonicalName[k]) canonicalName[k] = s;
    if (seen[k]) return;
    seen[k] = true;
    lines.push("FONT\t" + s);
  }
  function addUsage(name, layerName, hidden, rawText) {
    if (!name) return;
    var s = cleanField(name);
    if (!s || s === "AdobeInvisFont") return;
    var snippet = formatSnippet(rawText);
    if (!snippet) return;
    var loc = "图层「" + (cleanField(layerName) || "未命名文字图层") + "」";
    var fk = s.toLowerCase();
    if (!canonicalName[fk]) canonicalName[fk] = s;
    usageTotal[fk] = (usageTotal[fk] || 0) + 1;
    if ((usageCount[fk] || 0) >= 6) return;
    var dedupeKey = fk + "\t" + loc + "\t" + (hidden ? "1" : "0") + "\t" + snippet;
    if (usageSeen[dedupeKey]) return;
    usageSeen[dedupeKey] = true;
    usageCount[fk] = (usageCount[fk] || 0) + 1;
    lines.push("USAGE\t" + s + "\t" + loc + "\t" + (hidden ? "1" : "0") + "\t" + snippet);
  }

  try {
    var refDoc = new ActionReference();
    refDoc.putProperty(charIDToTypeID("Prpr"), stringIDToTypeID("numberOfLayers"));
    refDoc.putEnumerated(charIDToTypeID("Dcmn"), charIDToTypeID("Ordn"), charIDToTypeID("Trgt"));
    var descDoc = executeActionGet(refDoc);
    var numLayers = descDoc.getInteger(stringIDToTypeID("numberOfLayers"));
    var idLyr = charIDToTypeID("Lyr ");
    var idNm = charIDToTypeID("Nm  ");
    var idVsbl = charIDToTypeID("Vsbl");
    var idTextKey = stringIDToTypeID("textKey");
    var idTxt = charIDToTypeID("Txt ");
    var idTextStyleRange = stringIDToTypeID("textStyleRange");
    var idFrom = charIDToTypeID("From");
    var idTo = charIDToTypeID("T   ");
    var idTextStyle = stringIDToTypeID("textStyle");
    var idFontPS = stringIDToTypeID("fontPostScriptName");
    var idFontName = stringIDToTypeID("fontName");
    for (var i = 0; i <= numLayers; i++) {
      try {
        var r = new ActionReference();
        r.putIndex(idLyr, i);
        var d = executeActionGet(r);
        if (!d.hasKey(idTextKey)) continue;
        var lyrName = d.hasKey(idNm) ? d.getString(idNm) : ("图层 #" + (i + 1));
        var isHidden = d.hasKey(idVsbl) ? !d.getBoolean(idVsbl) : false;
        var tk = d.getObjectValue(idTextKey);
        var fullText = tk.hasKey(idTxt) ? tk.getString(idTxt) : "";
        if (!tk.hasKey(idTextStyleRange)) continue;
        var ranges = tk.getList(idTextStyleRange);
        for (var j = 0; j < ranges.count; j++) {
          var rangeObj = ranges.getObjectValue(j);
          if (!rangeObj.hasKey(idTextStyle)) continue;
          var style = rangeObj.getObjectValue(idTextStyle);
          var fname = "";
          if (style.hasKey(idFontPS)) {
            fname = style.getString(idFontPS);
          } else if (style.hasKey(idFontName)) {
            fname = style.getString(idFontName);
          }
          if (!fname) continue;
          addFont(fname);
          var part = fullText;
          if (fullText && rangeObj.hasKey(idFrom) && rangeObj.hasKey(idTo)) {
            var fromIdx = rangeObj.getInteger(idFrom);
            var toIdx = rangeObj.getInteger(idTo);
            if (toIdx > fromIdx && fromIdx < fullText.length) {
              part = fullText.slice(Math.max(0, fromIdx), Math.min(fullText.length, toIdx));
            }
          }
          addUsage(fname, lyrName, isHidden, part || fullText);
        }
      } catch (eLayer) {}
    }
  } catch (eAm) {}

  function walkLayers(parent) {
    try {
      var art = parent.artLayers;
      for (var i = 0; i < art.length; i++) {
        var lyr = art[i];
        if (lyr.kind == LayerKind.TEXT) {
          try {
            var fname = lyr.textItem.font;
            addFont(fname);
            addUsage(fname, lyr.name, !lyr.visible, lyr.textItem.contents);
          } catch (e) {}
        }
      }
    } catch (e1) {}
    try {
      var sets = parent.layerSets;
      for (var k = 0; k < sets.length; k++) {
        walkLayers(sets[k]);
      }
    } catch (e2) {}
  }
  if (lines.length <= 2) {
    walkLayers(doc);
  }
  for (var fk in usageTotal) {
    if (usageTotal[fk] > 0) {
      lines.push("USAGE_COUNT\t" + (canonicalName[fk] || fk) + "\t" + usageTotal[fk]);
    }
  }
  return lines.join("\n");
})();"#;

    let script = format!(
        r#"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8
$ErrorActionPreference = 'Stop'
try {{
  $app = [System.Runtime.InteropServices.Marshal]::GetActiveObject('Photoshop.Application')
}} catch {{
  Write-Error '未检测到正在运行的 Photoshop 实例'
  exit 1
}}
$res = $app.DoJavaScript('{jsx}')
Write-Output $res
"#,
        jsx = escape_ps_single(jsx)
    );

    let out = run_powershell_encoded(&script)?;
    parse_jsx_error(&out, "Photoshop")
}

#[cfg(target_os = "windows")]
fn extract_illustrator_fonts() -> Result<RawAppDocumentFonts, String> {
    let jsx = r#"(function(){
  if (!app.documents.length) return "ERR:NO_DOC";
  var doc = app.activeDocument;
  var lines = ["DOC_NAME\t" + doc.name];
  try {
    if (doc.saved && doc.fullName && doc.fullName.exists) {
      lines.push("DOC_PATH\t" + doc.fullName.fsName);
    }
  } catch (e) {}

  var seen = {};
  function addFont(name) {
    if (!name) return;
    var s = String(name).replace(/^\s+|\s+$/g, "");
    if (!s || s === "AdobeInvisFont") return;
    var k = s.toLowerCase();
    if (seen[k]) return;
    seen[k] = true;
    lines.push("FONT\t" + s);
  }

  var frames = doc.textFrames;
  var maxFrames = Math.min(frames.length, 600);
  for (var i = 0; i < maxFrames; i++) {
    var tf = frames[i];
    try {
      var f = tf.textRange.characterAttributes.textFont;
      if (f && f.name) {
        addFont(f.name);
        continue;
      }
    } catch (eMixed) {}
    try {
      var paras = tf.paragraphs;
      var maxP = Math.min(paras.length, 80);
      for (var p = 0; p < maxP; p++) {
        try {
          var pf = paras[p].characterAttributes.textFont;
          if (pf && pf.name) {
            addFont(pf.name);
            continue;
          }
        } catch (eP) {}
        try {
          var words = paras[p].words;
          var maxW = Math.min(words.length, 60);
          for (var w = 0; w < maxW; w++) {
            try {
              var wf = words[w].characterAttributes.textFont;
              if (wf && wf.name) addFont(wf.name);
            } catch (eW) {}
          }
        } catch (eWords) {}
      }
    } catch (eParas) {}
  }
  return lines.join("\n");
})();"#;

    let script = format!(
        r#"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8
$ErrorActionPreference = 'Stop'
try {{
  $app = [System.Runtime.InteropServices.Marshal]::GetActiveObject('Illustrator.Application')
}} catch {{
  Write-Error '未检测到正在运行的 Illustrator 实例'
  exit 1
}}
$res = $app.DoJavaScript('{jsx}')
Write-Output $res
"#,
        jsx = escape_ps_single(jsx)
    );

    let out = run_powershell_encoded(&script)?;
    parse_jsx_error(&out, "Illustrator")
}

#[cfg(target_os = "windows")]
fn extract_indesign_fonts() -> Result<RawAppDocumentFonts, String> {
    let jsx = r#"(function(){
  if (!app.documents.length) return "ERR:NO_DOC";
  var doc = app.activeDocument;
  var lines = ["DOC_NAME\t" + doc.name];
  try {
    if (doc.saved && doc.fullName) {
      lines.push("DOC_PATH\t" + doc.fullName.fsName);
    }
  } catch (e) {}

  var fonts = doc.fonts.everyItem().getElements();
  for (var i = 0; i < fonts.length; i++) {
    var f = fonts[i];
    var nm = "";
    try { nm = f.postscriptName; } catch (e1) {}
    if (!nm) {
      try { nm = String(f.name).replace(/\t/g, " "); } catch (e2) {}
    }
    if (!nm) {
      try { nm = f.fontFamily; } catch (e3) {}
    }
    if (!nm) continue;
    var missing = 0;
    try {
      if (f.status != FontStatus.INSTALLED) missing = 1;
    } catch (e4) {}
    lines.push("FONT\t" + nm + "\t" + missing);
  }
  return lines.join("\n");
})();"#;

    let script = format!(
        r#"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8
$ErrorActionPreference = 'Stop'
$app = $null
foreach ($pid in @('InDesign.Application', 'InDesign.Application.2025', 'InDesign.Application.2024', 'InDesign.Application.2023', 'InDesign.Application.2022', 'InDesign.Application.CC.2021', 'InDesign.Application.CC.2020', 'InDesign.Application.CC.2019')) {{
  try {{
    $app = [System.Runtime.InteropServices.Marshal]::GetActiveObject($pid)
    if ($null -ne $app) {{ break }}
  }} catch {{}}
}}
if ($null -eq $app) {{
  Write-Error '未检测到正在运行的 Adobe InDesign 实例'
  exit 1
}}
$res = $app.DoScript('{jsx}', 1246973031)
Write-Output $res
"#,
        jsx = escape_ps_single(jsx)
    );

    let out = run_powershell_encoded(&script)?;
    parse_jsx_error(&out, "InDesign")
}

#[cfg(target_os = "windows")]
fn extract_powerpoint_fonts() -> Result<RawAppDocumentFonts, String> {
    let script = r#"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8
$ErrorActionPreference = 'Stop'
try {
  $app = [System.Runtime.InteropServices.Marshal]::GetActiveObject('PowerPoint.Application')
} catch {
  Write-Error '未检测到正在运行的 PowerPoint 实例'
  exit 1
}
$pres = $app.ActivePresentation
if ($null -eq $pres) {
  Write-Error 'PowerPoint 中没有打开的演示文稿'
  exit 2
}
Write-Output ("DOC_NAME`t" + $pres.Name)
if (-not [string]::IsNullOrWhiteSpace($pres.Path)) {
  Write-Output ("DOC_PATH`t" + $pres.FullName)
}
$seen = @{}
function Emit-Font($n) {
  if ([string]::IsNullOrWhiteSpace($n)) { return }
  $t = $n.Trim()
  if (-not $seen.ContainsKey($t.ToLowerInvariant())) {
    $seen[$t.ToLowerInvariant()] = $true
    Write-Output ("FONT`t" + $t)
  }
}
try {
  foreach ($f in $pres.Fonts) {
    Emit-Font $f.Name
  }
} catch {}
if ($seen.Count -eq 0) {
  try {
    $maxSlides = [Math]::Min($pres.Slides.Count, 80)
    for ($si = 1; $si -le $maxSlides; $si++) {
      $slide = $pres.Slides.Item($si)
      foreach ($sh in $slide.Shapes) {
        if ($sh.HasTextFrame -eq -1 -and $sh.TextFrame.HasText -eq -1) {
          $tf = $sh.TextFrame.TextRange.Font
          Emit-Font $tf.Name
          Emit-Font $tf.NameFarEast
          Emit-Font $tf.NameAscii
        }
      }
    }
  } catch {}
}
"#;

    let out = run_powershell_encoded(script)?;
    Ok(parse_raw_app_fonts_output(&out))
}

#[cfg(target_os = "windows")]
fn extract_wps_fonts() -> Result<RawAppDocumentFonts, String> {
    let script = r#"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8
$ErrorActionPreference = 'Stop'
$app = $null
foreach ($progId in @('KWPP.Application', 'WPP.Application')) {
  try {
    $app = [System.Runtime.InteropServices.Marshal]::GetActiveObject($progId)
    if ($null -ne $app) { break }
  } catch {}
}
if ($null -eq $app) {
  Write-Error '未检测到正在运行的 WPS 演示实例'
  exit 1
}
$pres = $app.ActivePresentation
if ($null -eq $pres) {
  Write-Error 'WPS 演示中没有打开的文档'
  exit 2
}
Write-Output ("DOC_NAME`t" + $pres.Name)
if (-not [string]::IsNullOrWhiteSpace($pres.Path)) {
  Write-Output ("DOC_PATH`t" + $pres.FullName)
}
$seen = @{}
function Emit-Font($n) {
  if ([string]::IsNullOrWhiteSpace($n)) { return }
  $t = $n.Trim()
  if (-not $seen.ContainsKey($t.ToLowerInvariant())) {
    $seen[$t.ToLowerInvariant()] = $true
    Write-Output ("FONT`t" + $t)
  }
}
try {
  foreach ($f in $pres.Fonts) {
    Emit-Font $f.Name
  }
} catch {}
try {
  $maxSlides = [Math]::Min($pres.Slides.Count, 80)
  for ($si = 1; $si -le $maxSlides; $si++) {
    $slide = $pres.Slides.Item($si)
    foreach ($sh in $slide.Shapes) {
      if ($sh.HasTextFrame -ne 0) {
        try {
          $tf = $sh.TextFrame.TextRange.Font
          Emit-Font $tf.Name
          Emit-Font $tf.NameFarEast
          Emit-Font $tf.NameAscii
        } catch {}
      }
    }
  }
} catch {}
"#;

    let out = run_powershell_encoded(script)?;
    Ok(parse_raw_app_fonts_output(&out))
}

#[cfg(target_os = "windows")]
fn extract_word_fonts() -> Result<RawAppDocumentFonts, String> {
    let script = r#"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8
$ErrorActionPreference = 'Stop'
$app = $null
foreach ($pid in @('Word.Application', 'Kwps.Application')) {
  try {
    $app = [System.Runtime.InteropServices.Marshal]::GetActiveObject($pid)
    if ($null -ne $app) { break }
  } catch {}
}
if ($null -eq $app) {
  Write-Error '未检测到正在运行的 Word / WPS 文字实例'
  exit 1
}
$doc = $app.ActiveDocument
if ($null -eq $doc) {
  Write-Error 'Word / WPS 文字中没有打开的文档'
  exit 2
}
Write-Output ("DOC_NAME`t" + $doc.Name)
if (-not [string]::IsNullOrWhiteSpace($doc.Path)) {
  Write-Output ("DOC_PATH`t" + $doc.FullName)
}
$seen = @{}
function Emit-Font($n) {
  if ([string]::IsNullOrWhiteSpace($n)) { return }
  $t = $n.Trim()
  if (-not $seen.ContainsKey($t.ToLowerInvariant())) {
    $seen[$t.ToLowerInvariant()] = $true
    Write-Output ("FONT`t" + $t)
  }
}
try {
  $xml = $doc.Content.WordOpenXML
  if (-not [string]::IsNullOrEmpty($xml)) {
    $matches = [regex]::Matches($xml, 'w:(?:ascii|eastAsia|hAnsi|cs|name)="([^"]+)"')
    foreach ($m in $matches) {
      Emit-Font $m.Groups[1].Value
    }
  }
} catch {}
if ($seen.Count -eq 0) {
  try {
    $maxP = [Math]::Min($doc.Paragraphs.Count, 300)
    for ($i = 1; $i -le $maxP; $i++) {
      $f = $doc.Paragraphs.Item($i).Range.Font
      Emit-Font $f.Name
      Emit-Font $f.NameFarEast
      Emit-Font $f.NameAscii
    }
  } catch {}
}
"#;

    let out = run_powershell_encoded(script)?;
    Ok(parse_raw_app_fonts_output(&out))
}

#[cfg(target_os = "windows")]
fn extract_coreldraw_fonts() -> Result<RawAppDocumentFonts, String> {
    let script = r#"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8
$ErrorActionPreference = 'Stop'
$app = $null
$progIds = @('CorelDRAW.Application') + (26..16 | ForEach-Object { "CorelDRAW.Application.$_" })
foreach ($pid in $progIds) {
  try {
    $app = [System.Runtime.InteropServices.Marshal]::GetActiveObject($pid)
    if ($null -ne $app) { break }
  } catch {}
}
if ($null -eq $app) {
  Write-Error '未检测到正在运行的 CorelDRAW 实例'
  exit 1
}
$doc = $app.ActiveDocument
if ($null -eq $doc) {
  Write-Error 'CorelDRAW 中没有打开的文档'
  exit 2
}
Write-Output ("DOC_NAME`t" + $doc.Name)
try {
  if (-not [string]::IsNullOrWhiteSpace($doc.FilePath)) {
    Write-Output ("DOC_PATH`t" + $doc.FullFileName)
  }
} catch {}
$seen = @{}
function Emit-Font($n) {
  if ([string]::IsNullOrWhiteSpace($n)) { return }
  $t = $n.Trim()
  if (-not $seen.ContainsKey($t.ToLowerInvariant())) {
    $seen[$t.ToLowerInvariant()] = $true
    Write-Output ("FONT`t" + $t)
  }
}
function Walk-CdrShape($s) {
  if ($null -eq $s) { return }
  if ($s.Type -eq 7) {
    $sub = $s.Shapes
    for ($j = 1; $j -le $sub.Count; $j++) { Walk-CdrShape $sub.Item($j) }
  } elseif ($s.Type -eq 6) {
    try { Emit-Font $s.Text.Story.Font } catch {}
    try {
      foreach ($p in $s.Text.Story.Paragraphs) {
        try { Emit-Font $p.Font } catch {}
      }
    } catch {}
  }
}
for ($pi = 1; $pi -le $doc.Pages.Count; $pi++) {
  $pg = $doc.Pages.Item($pi)
  for ($si = 1; $si -le $pg.Shapes.Count; $si++) {
    Walk-CdrShape $pg.Shapes.Item($si)
  }
}
"#;

    let out = run_powershell_encoded(script)?;
    Ok(parse_raw_app_fonts_output(&out))
}

#[cfg(target_os = "windows")]
fn extract_aftereffects_fonts() -> Result<RawAppDocumentFonts, String> {
    let script = r#"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8
$ErrorActionPreference = 'Stop'
$proc = Get-Process -Name 'AfterFX' -ErrorAction SilentlyContinue | Select-Object -First 1
if ($null -eq $proc -or -not $proc.Path) {
  Write-Error '未检测到正在运行的 After Effects 实例'
  exit 1
}
$base = [System.IO.Path]::GetTempFileName()
$jsxPath = [System.IO.Path]::ChangeExtension($base, '.jsx')
$outPath = $base + '.out.txt'
$donePath = $base + '.done'
$outJs = $outPath.Replace('\', '\\')
$doneJs = $donePath.Replace('\', '\\')
$jsx = @"
(function(){
  var lines = [];
  var projName = "After Effects Project";
  try {
    if (app.project && app.project.file) {
      projName = app.project.file.name;
      lines.push("DOC_PATH\t" + app.project.file.fsName);
    }
  } catch (e) {}
  lines.unshift("DOC_NAME\t" + projName);
  var seen = {};
  function addFont(name) {
    if (!name) return;
    var s = String(name).replace(/^\s+|\s+$/g, "");
    if (!s) return;
    var k = s.toLowerCase();
    if (seen[k]) return;
    seen[k] = true;
    lines.push("FONT\t" + s);
  }
  if (app.project) {
    for (var i = 1; i <= app.project.numItems; i++) {
      var item = app.project.item(i);
      if (item instanceof CompItem) {
        for (var l = 1; l <= item.numLayers; l++) {
          var lyr = item.layer(l);
          if (lyr instanceof TextLayer) {
            try {
              var prop = lyr.property("Source Text");
              if (prop) {
                addFont(prop.value.font);
                if (prop.numKeys > 0) {
                  var maxK = Math.min(prop.numKeys, 40);
                  for (var k = 1; k <= maxK; k++) {
                    addFont(prop.keyValue(k).font);
                  }
                }
              }
            } catch (eProp) {}
          }
        }
      }
    }
  }
  var fOut = new File("$outJs");
  fOut.encoding = "UTF-8";
  if (fOut.open("w")) {
    fOut.write(lines.join("\n"));
    fOut.close();
  }
  var fDone = new File("$doneJs");
  if (fDone.open("w")) {
    fDone.write("1");
    fDone.close();
  }
})();
"@
try {
  [System.IO.File]::WriteAllText($jsxPath, $jsx, [System.Text.Encoding]::UTF8)
  & $proc.Path -r $jsxPath | Out-Null
  for ($w = 0; $w -lt 60; $w++) {
    if (Test-Path $donePath) { break }
    Start-Sleep -Milliseconds 100
  }
  if (-not (Test-Path $outPath)) {
    Write-Error '读取 After Effects 字体超时，请确认软件处于就绪状态'
    exit 2
  }
  $txt = [System.IO.File]::ReadAllText($outPath, [System.Text.Encoding]::UTF8)
  Write-Output $txt
} finally {
  Remove-Item $base, $jsxPath, $outPath, $donePath -ErrorAction SilentlyContinue
}
"#;

    let out = run_powershell_encoded(script)?;
    Ok(parse_raw_app_fonts_output(&out))
}

#[cfg(not(target_os = "windows"))]
fn extract_photoshop_fonts() -> Result<RawAppDocumentFonts, String> {
    #[cfg(target_os = "macos")]
    {
        let jsx = r#"(function(){if(!app.documents.length)return "ERR:NO_DOC";var d=app.activeDocument;var l=["DOC_NAME\t"+d.name];try{if(d.fullName)l.push("DOC_PATH\t"+d.fullName.fsName);}catch(e){}function w(p){try{for(var i=0;i<p.artLayers.length;i++){if(p.artLayers[i].kind==LayerKind.TEXT)l.push("FONT\t"+p.artLayers[i].textItem.font);}}catch(e){}try{for(var k=0;k<p.layerSets.length;k++)w(p.layerSets[k]);}catch(e){}}w(d);return l.join("\n");})();"#;
        let scpt = format!(r#"tell application "Adobe Photoshop" to do javascript "{}""#, escape_js_string(jsx));
        let out = Command::new("osascript").args(["-e", &scpt]).output().map_err(|e| e.to_string())?;
        if !out.status.success() {
            return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
        }
        return Ok(parse_raw_app_fonts_output(&String::from_utf8_lossy(&out.stdout)));
    }
    #[cfg(not(target_os = "macos"))]
    Err("当前系统暂不支持直接读取 Photoshop 打开文档的字体".to_string())
}

#[cfg(not(target_os = "windows"))]
fn extract_illustrator_fonts() -> Result<RawAppDocumentFonts, String> {
    #[cfg(target_os = "macos")]
    {
        let jsx = r#"(function(){if(!app.documents.length)return "ERR:NO_DOC";var d=app.activeDocument;var l=["DOC_NAME\t"+d.name];try{if(d.saved&&d.fullName)l.push("DOC_PATH\t"+d.fullName.fsName);}catch(e){}for(var i=0;i<d.textFrames.length;i++){try{l.push("FONT\t"+d.textFrames[i].textRange.characterAttributes.textFont.name);}catch(e){}}return l.join("\n");})();"#;
        let scpt = format!(r#"tell application "Adobe Illustrator" to do javascript "{}""#, escape_js_string(jsx));
        let out = Command::new("osascript").args(["-e", &scpt]).output().map_err(|e| e.to_string())?;
        if !out.status.success() {
            return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
        }
        return Ok(parse_raw_app_fonts_output(&String::from_utf8_lossy(&out.stdout)));
    }
    #[cfg(not(target_os = "macos"))]
    Err("当前系统暂不支持直接读取 Illustrator 打开文档的字体".to_string())
}

#[cfg(not(target_os = "windows"))]
fn extract_indesign_fonts() -> Result<RawAppDocumentFonts, String> {
    #[cfg(target_os = "macos")]
    {
        let jsx = r#"(function(){if(!app.documents.length)return "ERR:NO_DOC";var d=app.activeDocument;var l=["DOC_NAME\t"+d.name];try{if(d.saved&&d.fullName)l.push("DOC_PATH\t"+d.fullName.fsName);}catch(e){}var fs=d.fonts.everyItem().getElements();for(var i=0;i<fs.length;i++){var f=fs[i];var nm=f.postscriptName||f.fontFamily;var m=(f.status!=FontStatus.INSTALLED)?1:0;l.push("FONT\t"+nm+"\t"+m);}return l.join("\n");})();"#;
        let scpt = format!(r#"tell application id "com.adobe.InDesign" to do script "{}" language javascript"#, escape_js_string(jsx));
        let out = Command::new("osascript").args(["-e", &scpt]).output().map_err(|e| e.to_string())?;
        if !out.status.success() {
            return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
        }
        return Ok(parse_raw_app_fonts_output(&String::from_utf8_lossy(&out.stdout)));
    }
    #[cfg(not(target_os = "macos"))]
    Err("当前系统暂不支持直接读取 InDesign 打开文档的字体".to_string())
}

#[cfg(not(target_os = "windows"))]
fn extract_powerpoint_fonts() -> Result<RawAppDocumentFonts, String> {
    Err("当前系统暂不支持直接读取 PowerPoint 打开文档的字体，请拖入 .pptx 文件提取".to_string())
}

#[cfg(not(target_os = "windows"))]
fn extract_wps_fonts() -> Result<RawAppDocumentFonts, String> {
    Err("当前系统暂不支持直接读取 WPS 演示打开文档的字体，请拖入 .pptx 文件提取".to_string())
}

#[cfg(not(target_os = "windows"))]
fn extract_word_fonts() -> Result<RawAppDocumentFonts, String> {
    Err("当前系统暂不支持直接读取 Word 打开文档的字体，请拖入 .docx 文件提取".to_string())
}

#[cfg(not(target_os = "windows"))]
fn extract_coreldraw_fonts() -> Result<RawAppDocumentFonts, String> {
    Err("当前系统暂不支持直接读取 CorelDRAW 打开文档的字体".to_string())
}

#[cfg(not(target_os = "windows"))]
fn extract_aftereffects_fonts() -> Result<RawAppDocumentFonts, String> {
    Err("当前系统暂不支持直接读取 After Effects 打开项目的字体".to_string())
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

#[derive(serde::Deserialize)]
struct ShibaDesignBridgeInfo {
    port: u16,
    token: String,
}

fn shibadesign_bridge_info_path() -> Option<std::path::PathBuf> {
    dirs::config_dir().map(|dir| dir.join("ShibaDesign").join("font-bridge.json"))
}

fn read_shibadesign_bridge_info() -> Option<ShibaDesignBridgeInfo> {
    let path = shibadesign_bridge_info_path()?;
    let raw = std::fs::read_to_string(path).ok()?;
    let info: ShibaDesignBridgeInfo = serde_json::from_str(&raw).ok()?;
    if info.port == 0 || info.token.trim().is_empty() {
        return None;
    }
    Some(info)
}

fn shibadesign_http_request(
    info: &ShibaDesignBridgeInfo,
    method: &str,
    path: &str,
    body: Option<&str>,
) -> Result<(u16, String), String> {
    use std::io::{Read, Write};
    use std::net::{SocketAddr, TcpStream};

    let addr: SocketAddr = ([127, 0, 0, 1], info.port).into();
    let mut stream = TcpStream::connect_timeout(&addr, Duration::from_secs(2))
        .map_err(|_| "未检测到正在运行的 ShibaDesign 实例（请先打开 ShibaDesign 桌面版）".to_string())?;
    let _ = stream.set_read_timeout(Some(Duration::from_secs(9)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(3)));

    let body_bytes = body.unwrap_or("").as_bytes();
    let mut req = format!(
        "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nX-Shiba-Token: {}\r\nConnection: close\r\n",
        info.port, info.token
    );
    if body.is_some() {
        req.push_str("Content-Type: application/json; charset=utf-8\r\n");
        req.push_str(&format!("Content-Length: {}\r\n", body_bytes.len()));
    }
    req.push_str("\r\n");

    stream
        .write_all(req.as_bytes())
        .and_then(|_| {
            if !body_bytes.is_empty() {
                stream.write_all(body_bytes)
            } else {
                Ok(())
            }
        })
        .map_err(|e| format!("向 ShibaDesign 发送字体请求失败: {}", e))?;

    let mut response = Vec::new();
    stream
        .read_to_end(&mut response)
        .map_err(|e| format!("读取 ShibaDesign 响应失败: {}", e))?;

    let raw = String::from_utf8_lossy(&response);
    let (head, resp_body) = raw
        .split_once("\r\n\r\n")
        .or_else(|| raw.split_once("\n\n"))
        .ok_or_else(|| "ShibaDesign 返回了无效的响应格式".to_string())?;
    let status = head
        .lines()
        .next()
        .and_then(|line| line.split_whitespace().nth(1))
        .and_then(|code| code.parse::<u16>().ok())
        .unwrap_or(500);
    Ok((status, resp_body.trim().to_string()))
}

fn apply_shibadesign(
    font: &FontRecord,
    display_name: &str,
    ps_name: &str,
    activated_temporarily: bool,
) -> Result<ApplyFontResult, String> {
    let info = read_shibadesign_bridge_info().ok_or_else(|| {
        "未检测到正在运行的 ShibaDesign 实例（请先打开 ShibaDesign 桌面版）".to_string()
    })?;

    let mut payload = serde_json::Map::new();
    payload.insert("familyEn".into(), serde_json::Value::String(font.family_en.clone()));
    if let Some(zh) = font.family_zh.as_ref().filter(|s| !s.trim().is_empty()) {
        payload.insert("familyZh".into(), serde_json::Value::String(zh.clone()));
    }
    if !ps_name.trim().is_empty() {
        payload.insert("postscriptName".into(), serde_json::Value::String(ps_name.to_string()));
    }
    if !display_name.trim().is_empty() {
        payload.insert("displayName".into(), serde_json::Value::String(display_name.to_string()));
    }
    if !font.subfamily.trim().is_empty() {
        payload.insert("subfamily".into(), serde_json::Value::String(font.subfamily.clone()));
    }
    if font.weight_class >= 100 && font.weight_class <= 1000 {
        payload.insert("weight".into(), serde_json::Value::Number(font.weight_class.into()));
    }
    payload.insert("italic".into(), serde_json::Value::Bool(font.is_italic));
    if !font.file_path.trim().is_empty() && Path::new(&font.file_path).is_file() {
        payload.insert("filePath".into(), serde_json::Value::String(font.file_path.clone()));
    }

    let body = serde_json::Value::Object(payload).to_string();
    let (status, resp_body) = shibadesign_http_request(&info, "POST", "/apply-font", Some(&body))?;
    if status != 200 {
        return Err(format!("ShibaDesign 拒绝了字体请求 (HTTP {})", status));
    }

    let parsed: serde_json::Value = serde_json::from_str(&resp_body)
        .map_err(|_| "无法解析 ShibaDesign 字体应用结果".to_string())?;
    let ok = parsed.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
    let code = parsed.get("code").and_then(|v| v.as_str()).unwrap_or("error");
    if !ok {
        return Err(match code {
            "no_selection" => "请在 ShibaDesign 中选中文本框或文字后再点击应用".to_string(),
            "no_window" => "ShibaDesign 中没有打开的文档窗口".to_string(),
            "font_not_found" => format!("ShibaDesign 未能找到字体「{}」", display_name),
            "invalid_font" => format!("ShibaDesign 无法解析字体文件「{}」", display_name),
            "timeout" => "ShibaDesign 响应超时，请稍后重试".to_string(),
            other => format!("ShibaDesign 应用字体失败: {}", other),
        });
    }

    Ok(ApplyFontResult {
        ok: true,
        target_app: "shibadesign".to_string(),
        applied_font_name: display_name.to_string(),
        message: format!("已应用「{}」到 ShibaDesign 选中文本", display_name),
        activated_temporarily,
    })
}

fn extract_shibadesign_fonts() -> Result<RawAppDocumentFonts, String> {
    let info = read_shibadesign_bridge_info().ok_or_else(|| {
        "未检测到正在运行的 ShibaDesign 实例（请先打开 ShibaDesign 桌面版）".to_string()
    })?;
    let (status, resp_body) = shibadesign_http_request(&info, "GET", "/document-fonts", None)?;
    if status != 200 {
        return Err(format!("读取 ShibaDesign 文档字体失败 (HTTP {})", status));
    }
    let parsed: serde_json::Value = serde_json::from_str(&resp_body)
        .map_err(|_| "无法解析 ShibaDesign 文档字体响应".to_string())?;
    let ok = parsed.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
    if !ok {
        return Err("ShibaDesign 中当前没有打开的文档".to_string());
    }
    let document_name = parsed
        .get("documentName")
        .and_then(|v| v.as_str())
        .unwrap_or("ShibaDesign")
        .to_string();
    let mut fonts = Vec::new();
    if let Some(arr) = parsed.get("fonts").and_then(|v| v.as_array()) {
        for item in arr {
            if let Some(family) = item.get("family").and_then(|v| v.as_str()) {
                let trimmed = family.trim();
                if !trimmed.is_empty() {
                    fonts.push((trimmed.to_string(), None));
                }
            }
        }
    }
    Ok(RawAppDocumentFonts {
        document_name,
        document_path: None,
        fonts,
        usages: HashMap::new(),
        usage_counts: HashMap::new(),
        note: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_creative_and_office_applications() {
        assert_eq!(classify_process("InDesign.exe", "magazine.indd").0, "indesign");
        assert_eq!(classify_process("CorelDRW.exe", "poster.cdr").0, "coreldraw");
        assert_eq!(classify_process("AfterFX.exe", "motion.aep").0, "aftereffects");
        assert_eq!(classify_process("Adobe Premiere Pro.exe", "cut.prproj").0, "premiere");
        assert_eq!(classify_process("WINWORD.EXE", "report.docx").0, "word");
        assert_eq!(classify_process("Designer.exe", "Affinity Designer 2").0, "affinity");
        assert_eq!(classify_process("Cinema 4D.exe", "scene.c4d").0, "c4d");
        assert_eq!(classify_process("blender.exe", "Blender").0, "c4d");
        assert_eq!(classify_process("JianyingPro.exe", "剪映专业版").0, "jianying");
        assert_eq!(classify_process("Figma.exe", "Design System").0, "figma");
        assert_eq!(classify_process("Photoshop.exe", "banner.psd").0, "photoshop");
        assert_eq!(classify_process("Illustrator.exe", "logo.ai").0, "illustrator");
        assert_eq!(classify_process("POWERPNT.EXE", "deck.pptx").0, "powerpoint");
    }

    #[test]
    fn parses_raw_app_fonts_utf8_and_deduplicates_with_missing_promotion() {
        let raw_stdout = concat!(
            "DOC_NAME\t海报设计-终版.psd\n",
            "DOC_PATH\tD:\\设计项目\\品牌视觉\\海报设计-终版.psd\n",
            "FONT\tAdobeInvisFont\n",
            "FONT\t+mj-ea\n",
            "FONT\tSourceHanSansCN-Bold\t0\n",
            "FONT\tsourcehansanscn-bold\t1\n",
            "FONT\t\"方正小标宋简体\"\n",
            "FONT\tsans-serif\n",
            "NOTE\t测试备注\n"
        );
        let parsed = parse_raw_app_fonts_output(raw_stdout);
        assert_eq!(parsed.document_name, "海报设计-终版.psd");
        assert_eq!(
            parsed.document_path.as_deref(),
            Some("D:\\设计项目\\品牌视觉\\海报设计-终版.psd")
        );
        assert_eq!(parsed.note.as_deref(), Some("测试备注"));
        assert_eq!(parsed.fonts.len(), 2);
        assert_eq!(parsed.fonts[0], ("SourceHanSansCN-Bold".to_string(), Some(true)));
        assert_eq!(parsed.fonts[1], ("方正小标宋简体".to_string(), None));
    }

    #[test]
    fn enriches_active_app_fonts_against_database_states() {
        let db = Database::open_in_memory().expect("open mem db");
        let temp_dir = std::env::temp_dir().join(format!(
            "shibafont_test_bridge_{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&temp_dir).unwrap();
        let installed_font_path = temp_dir.join("InstalledFont.otf");
        let local_font_path = temp_dir.join("LocalFont.otf");
        std::fs::write(&installed_font_path, b"dummy installed font").unwrap();
        std::fs::write(&local_font_path, b"dummy local font").unwrap();
        let doc_path = temp_dir.join("project.indd");
        std::fs::write(&doc_path, b"dummy doc").unwrap();

        let make_rec = |id: &str, ps: &str, fam_en: &str, path: &str, installed: bool| FontRecord {
            id: id.into(),
            file_path: path.into(),
            file_name: format!("{}.otf", ps),
            file_ext: "otf".into(),
            file_size: 100,
            file_sha256: id.into(),
            source_type: if installed { "system" } else { "folder" }.into(),
            folder_id: None,
            display_name: fam_en.into(),
            family_zh: None,
            family_en: fam_en.into(),
            subfamily: "Regular".into(),
            postscript_name: ps.into(),
            full_name: fam_en.into(),
            weight_class: 400,
            width_ratio: 0.0,
            is_italic: false,
            is_variable: false,
            variable_axes: vec![],
            detected_scripts: vec![],
            version: None,
            copyright: None,
            pinyin_full: "".into(),
            pinyin_initials: "".into(),
            is_installed: installed,
            is_activated: installed,
            is_favorite: false,
            tags: vec![],
            collection_ids: vec![],
            name_aliases: vec![],
            license_tier: "open_source".into(),
            license_manual: false,
            license_source: "auto".into(),
            license_note: None,
            license_expires_at: None,
            style_override: None,
            brand_override: None,
            script_override: None,
            use_count: 0,
            last_used_at: None,
            cloud_synced: path.starts_with("cloud://"),
            cloud_key: None,
            preview_key: None,
            updated_at: 100,
            license_ref: None,
            system_font: None,
        };

        db.upsert_fonts_batch(&[
            make_rec("f_inst", "InstalledFont-Regular", "Installed Font", installed_font_path.to_str().unwrap(), true),
            make_rec("f_local", "LocalInactive-Bold", "Local Inactive", local_font_path.to_str().unwrap(), false),
            make_rec("f_cloud", "CloudOnly-Medium", "Cloud Only", "cloud://shibafont/fonts/c/cloud.otf", false),
        ])
        .unwrap();

        let raw2 = RawAppDocumentFonts {
            document_name: "project.indd".into(),
            document_path: Some(doc_path.to_string_lossy().to_string()),
            fonts: vec![
                ("InstalledFont-Regular".into(), Some(false)),
                ("LocalInactive-Bold".into(), Some(true)),
                ("CloudOnly-Medium".into(), None),
                ("TotallyMissing-Heavy".into(), None),
            ],
            usages: HashMap::new(),
            usage_counts: HashMap::new(),
            note: None,
        };

        let res = enrich_active_app_fonts(&db, "indesign", "InDesign", raw2).expect("enrich");
        assert_eq!(res.project_dir.as_deref(), Some(temp_dir.to_string_lossy().as_ref()));
        assert_eq!(res.all_font_names.len(), 4);
        assert_eq!(res.missing_font_names.len(), 3);
        assert_eq!(res.fonts[0].status, "installed");
        assert_eq!(res.fonts[1].status, "missing_matched_local");
        assert_eq!(res.fonts[2].status, "missing_matched_cloud");
        assert_eq!(res.fonts[3].status, "missing");

        // App explicitly reporting an installed font as missing (e.g. InDesign FontStatus) must NOT mark it installed
        let raw_override = RawAppDocumentFonts {
            document_name: "project.indd".into(),
            document_path: None,
            fonts: vec![("InstalledFont-Regular".into(), Some(true))],
            usages: HashMap::new(),
            usage_counts: HashMap::new(),
            note: None,
        };
        let res_ov = enrich_active_app_fonts(&db, "indesign", "InDesign", raw_override).expect("enrich override");
        assert_eq!(res_ov.fonts[0].status, "missing_matched_local");
        assert_eq!(res_ov.missing_font_names, vec!["InstalledFont-Regular".to_string()]);

        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn parse_raw_app_fonts_output_parses_usage_lines_and_dedupes() {
        let stdout = "\
DOC_NAME\t海报_v3.psd
FONT\tSourceHanSansCN-Bold
USAGE\tSourceHanSansCN-Bold\t图层「主标题」\t0\t秋季新品主视觉
USAGE\tSourceHanSansCN-Bold\t图层「主标题」\t0\t秋季新品主视觉
USAGE\tSourceHanSansCN-Bold\t图层「隐藏角标」\t1\t（纯空格）
USAGE_COUNT\tSourceHanSansCN-Bold\t12
";
        let raw = parse_raw_app_fonts_output(stdout);
        assert_eq!(raw.document_name, "海报_v3.psd");
        assert_eq!(raw.fonts.len(), 1);
        assert_eq!(raw.usage_counts.get("sourcehansanscn-bold").copied(), Some(12));
        let usages = raw
            .usages
            .get("sourcehansanscn-bold")
            .expect("usages present");
        assert_eq!(usages.len(), 2);
        assert_eq!(usages[0].location, "图层「主标题」");
        assert_eq!(usages[0].snippet, "秋季新品主视觉");
        assert!(!usages[0].hidden);
        assert_eq!(usages[1].location, "图层「隐藏角标」");
        assert_eq!(usages[1].snippet, "（纯空格）");
        assert!(usages[1].hidden);
    }

    #[test]
    fn classify_process_detects_shibadesign() {
        assert_eq!(
            classify_process("ShibaDesign.exe", "海报.shiba — ShibaDesign"),
            ("shibadesign", "ShibaDesign")
        );
        assert_eq!(
            classify_process("electron.exe", "未命名 — ShibaDesign"),
            ("shibadesign", "ShibaDesign")
        );
    }
}
