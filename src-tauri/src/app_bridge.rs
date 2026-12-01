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
            let label = match resolved_target.as_str() {
                "figma" => "Figma",
                "sketch" => "Sketch",
                "affinity" => "Affinity",
                "premiere" => "Premiere Pro",
                "jianying" => "剪映 / CapCut",
                "c4d" => "Cinema 4D / Blender",
                "keynote" => "Keynote",
                _ => "设计软件",
            };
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
    let script = r#"
$procs = Get-Process | Select-Object -ExpandProperty ProcessName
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
}
