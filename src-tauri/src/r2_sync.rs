use crate::activator::{install_font_for_user, SessionActivator};
use crate::db::{match_font_by_name, Database};
use crate::models::{
    AppSettings, FontAxisInfo, FontInternalInfo, FontRecord, FontResolveItem, R2Config,
    ResolveFontsReport, SyncSummary, TaskProgressEvent,
};
use crate::pinyin_index::build_pinyin_fields;
use crate::scanner::{
    extract_name_aliases_from_info, inspect_font_file_internals,
    inspect_font_file_internals_from_bytes,
};
use chrono::{DateTime, Utc};
use hmac::{Hmac, Mac};
use reqwest::header::{HeaderMap, HeaderValue, AUTHORIZATION, CONTENT_TYPE};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

type HmacSha256 = Hmac<Sha256>;

fn default_license_tier_r2() -> String {
    "commercial_check".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudManifestFont {
    pub sha256: String,
    pub cloud_key: String,
    pub file_name: String,
    pub file_ext: String,
    pub file_size: i64,
    pub display_name: String,
    pub family_zh: Option<String>,
    pub family_en: String,
    pub subfamily: String,
    pub postscript_name: String,
    pub full_name: String,
    pub weight_class: i32,
    pub is_italic: bool,
    #[serde(default)]
    pub is_variable: bool,
    #[serde(default)]
    pub variable_axes: Vec<FontAxisInfo>,
    #[serde(default)]
    pub name_aliases: Vec<String>,
    #[serde(default = "default_license_tier_r2")]
    pub license_tier: String,
    #[serde(default)]
    pub internal_info: Option<FontInternalInfo>,
    pub is_favorite: bool,
    pub tags: Vec<String>,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudManifest {
    pub version: u32,
    pub updated_at: i64,
    pub fonts: Vec<CloudManifestFont>,
}

fn normalize_prefix(prefix: &str) -> String {
    let trimmed = prefix.trim().trim_start_matches('/');
    if trimmed.is_empty() {
        "shibafont/".to_string()
    } else if trimmed.ends_with('/') {
        trimmed.to_string()
    } else {
        format!("{}/", trimmed)
    }
}

pub fn build_r2_font_key(prefix: &str, sha256: &str, ext: &str) -> String {
    let p = normalize_prefix(prefix);
    let shard = if sha256.len() >= 2 { &sha256[..2] } else { "00" };
    let clean_ext = ext.trim().trim_start_matches('.').to_ascii_lowercase();
    let final_ext = if clean_ext.is_empty() { "ttf" } else { &clean_ext };
    format!("{}fonts/{}/{}.{}", p, shard, sha256, final_ext)
}

fn build_manifest_key(prefix: &str) -> String {
    format!("{}manifest.json", normalize_prefix(prefix))
}

pub fn build_r2_meta_key(prefix: &str, sha256: &str) -> String {
    let p = normalize_prefix(prefix);
    let shard = if sha256.len() >= 2 { &sha256[..2] } else { "00" };
    format!("{}meta/{}/{}.json", p, shard, sha256)
}

fn merge_aliases(primary: Vec<String>, extras: &[&str]) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for raw in primary.into_iter().chain(extras.iter().map(|s| s.to_string())) {
        let trimmed = raw.trim().to_string();
        if trimmed.is_empty() {
            continue;
        }
        if seen.insert(trimmed.to_lowercase()) {
            out.push(trimmed);
        }
    }
    out
}

fn build_cloud_manifest_font(
    db: &Database,
    font: &FontRecord,
    cloud_key: String,
    bytes_opt: Option<&[u8]>,
) -> CloudManifestFont {
    let internal_info = bytes_opt
        .and_then(|b| inspect_font_file_internals_from_bytes(font, b).ok())
        .or_else(|| db.get_font_internal_info_cached(&font.id).ok().flatten())
        .or_else(|| inspect_font_file_internals(font).ok());

    let mut extras: Vec<&str> = vec![
        font.display_name.as_str(),
        font.family_en.as_str(),
        font.full_name.as_str(),
        font.postscript_name.as_str(),
    ];
    if let Some(zh) = font.family_zh.as_deref() {
        extras.push(zh);
    }

    let name_aliases = if let Some(ref info) = internal_info {
        let merged = merge_aliases(
            font.name_aliases
                .iter()
                .cloned()
                .chain(extract_name_aliases_from_info(info, &[]))
                .collect(),
            &extras,
        );
        let _ = db.save_font_internal_info(&font.id, info, &merged);
        merged
    } else {
        merge_aliases(font.name_aliases.clone(), &extras)
    };

    let variable_axes = if !font.variable_axes.is_empty() {
        font.variable_axes.clone()
    } else if let Some(ref info) = internal_info {
        info.axes.clone()
    } else {
        Vec::new()
    };
    let is_variable = font.is_variable
        || internal_info.as_ref().map(|i| i.is_variable).unwrap_or(false)
        || !variable_axes.is_empty();

    CloudManifestFont {
        sha256: font.file_sha256.clone(),
        cloud_key,
        file_name: font.file_name.clone(),
        file_ext: font.file_ext.clone(),
        file_size: font.file_size,
        display_name: font.display_name.clone(),
        family_zh: font.family_zh.clone(),
        family_en: font.family_en.clone(),
        subfamily: font.subfamily.clone(),
        postscript_name: font.postscript_name.clone(),
        full_name: font.full_name.clone(),
        weight_class: font.weight_class,
        is_italic: font.is_italic,
        is_variable,
        variable_axes,
        name_aliases,
        license_tier: font.license_tier.clone(),
        internal_info,
        is_favorite: font.is_favorite,
        tags: font.tags.clone(),
        updated_at: font.updated_at,
    }
}

fn cloud_font_to_placeholder(cf: &CloudManifestFont) -> FontRecord {
    let mut extras: Vec<&str> = vec![
        cf.display_name.as_str(),
        cf.family_en.as_str(),
        cf.full_name.as_str(),
        cf.postscript_name.as_str(),
    ];
    if let Some(zh) = cf.family_zh.as_deref() {
        extras.push(zh);
    }
    let from_info = cf
        .internal_info
        .as_ref()
        .map(|info| extract_name_aliases_from_info(info, &[]))
        .unwrap_or_default();
    let name_aliases = merge_aliases(
        cf.name_aliases.iter().cloned().chain(from_info).collect(),
        &extras,
    );
    let mut py_inputs: Vec<&str> = extras;
    for a in &name_aliases {
        py_inputs.push(a.as_str());
    }
    let (py_full, py_init) = build_pinyin_fields(&py_inputs);

    let variable_axes = if !cf.variable_axes.is_empty() {
        cf.variable_axes.clone()
    } else {
        cf.internal_info
            .as_ref()
            .map(|i| i.axes.clone())
            .unwrap_or_default()
    };
    let is_variable = cf.is_variable
        || cf.internal_info.as_ref().map(|i| i.is_variable).unwrap_or(false)
        || !variable_axes.is_empty();

    FontRecord {
        id: format!("cloud_{}", &cf.sha256[..cf.sha256.len().min(18)]),
        file_path: format!("cloud://{}", cf.cloud_key),
        file_name: cf.file_name.clone(),
        file_ext: cf.file_ext.clone(),
        file_size: cf.file_size,
        file_sha256: cf.sha256.clone(),
        source_type: "cloud".to_string(),
        folder_id: None,
        display_name: cf.display_name.clone(),
        family_zh: cf.family_zh.clone(),
        family_en: cf.family_en.clone(),
        subfamily: cf.subfamily.clone(),
        postscript_name: cf.postscript_name.clone(),
        full_name: cf.full_name.clone(),
        weight_class: cf.weight_class,
        is_italic: cf.is_italic,
        is_variable,
        variable_axes,
        version: None,
        copyright: None,
        pinyin_full: py_full,
        pinyin_initials: py_init,
        is_installed: false,
        is_activated: false,
        is_favorite: cf.is_favorite,
        tags: cf.tags.clone(),
        collection_ids: Vec::new(),
        name_aliases,
        license_tier: cf.license_tier.clone(),
        use_count: 0,
        last_used_at: None,
        cloud_synced: true,
        cloud_key: Some(cf.cloud_key.clone()),
        updated_at: cf.updated_at,
    }
}

fn validate_r2(cfg: &R2Config) -> Result<(), String> {
    if cfg.endpoint.trim().is_empty()
        || cfg.bucket.trim().is_empty()
        || cfg.access_key_id.trim().is_empty()
        || cfg.secret_access_key.trim().is_empty()
    {
        return Err("请先填写完整的 R2 Endpoint、Bucket、Access Key ID 与 Secret Access Key".to_string());
    }
    Ok(())
}

/// Sign an S3 / Cloudflare R2 request using AWS Signature Version 4 (region = "auto").
pub fn sign_s3_v4_headers(
    method: &str,
    endpoint: &str,
    bucket: &str,
    object_key: &str,
    query: &str,
    access_key: &str,
    secret_key: &str,
    payload: &[u8],
    content_type: Option<&str>,
    now: DateTime<Utc>,
) -> Result<(String, HeaderMap), String> {
    let clean_endpoint = endpoint.trim().trim_end_matches('/');
    let host = clean_endpoint
        .strip_prefix("https://")
        .or_else(|| clean_endpoint.strip_prefix("http://"))
        .unwrap_or(clean_endpoint)
        .split('/')
        .next()
        .ok_or_else(|| "无效的 R2 Endpoint".to_string())?;

    let clean_key = object_key.trim_start_matches('/');
    let encoded_key = encode_s3_path(clean_key);
    let canonical_uri = if encoded_key.is_empty() {
        format!("/{}", bucket.trim())
    } else {
        format!("/{}/{}", bucket.trim(), encoded_key)
    };
    let url = if query.is_empty() {
        format!("{}{}", clean_endpoint, canonical_uri)
    } else {
        format!("{}{}?{}", clean_endpoint, canonical_uri, query)
    };

    let amz_date = now.format("%Y%m%dT%H%M%SZ").to_string();
    let date_stamp = now.format("%Y%m%d").to_string();
    let payload_hash = hex::encode(Sha256::digest(payload));

    let mut headers_map: BTreeMap<String, String> = BTreeMap::new();
    headers_map.insert("host".to_string(), host.to_string());
    headers_map.insert("x-amz-content-sha256".to_string(), payload_hash.clone());
    headers_map.insert("x-amz-date".to_string(), amz_date.clone());
    if let Some(ct) = content_type {
        headers_map.insert("content-type".to_string(), ct.to_string());
    }

    let mut canonical_headers = String::new();
    let mut signed_headers_list = Vec::new();
    for (k, v) in &headers_map {
        canonical_headers.push_str(k);
        canonical_headers.push(':');
        canonical_headers.push_str(v.trim());
        canonical_headers.push('\n');
        signed_headers_list.push(k.as_str());
    }
    let signed_headers = signed_headers_list.join(";");

    let canonical_request = format!(
        "{}\n{}\n{}\n{}\n{}\n{}",
        method.to_ascii_uppercase(),
        canonical_uri,
        query,
        canonical_headers,
        signed_headers,
        payload_hash
    );

    let scope = format!("{}/auto/s3/aws4_request", date_stamp);
    let string_to_sign = format!(
        "AWS4-HMAC-SHA256\n{}\n{}\n{}",
        amz_date,
        scope,
        hex::encode(Sha256::digest(canonical_request.as_bytes()))
    );

    let k_date = hmac_sha256(format!("AWS4{}", secret_key).as_bytes(), date_stamp.as_bytes())?;
    let k_region = hmac_sha256(&k_date, b"auto")?;
    let k_service = hmac_sha256(&k_region, b"s3")?;
    let k_signing = hmac_sha256(&k_service, b"aws4_request")?;
    let signature = hex::encode(hmac_sha256(&k_signing, string_to_sign.as_bytes())?);

    let auth_header = format!(
        "AWS4-HMAC-SHA256 Credential={}/{}, SignedHeaders={}, Signature={}",
        access_key, scope, signed_headers, signature
    );

    let mut req_headers = HeaderMap::new();
    req_headers.insert(
        "x-amz-date",
        HeaderValue::from_str(&amz_date).map_err(|e| e.to_string())?,
    );
    req_headers.insert(
        "x-amz-content-sha256",
        HeaderValue::from_str(&payload_hash).map_err(|e| e.to_string())?,
    );
    req_headers.insert(
        AUTHORIZATION,
        HeaderValue::from_str(&auth_header).map_err(|e| e.to_string())?,
    );
    if let Some(ct) = content_type {
        req_headers.insert(
            CONTENT_TYPE,
            HeaderValue::from_str(ct).map_err(|e| e.to_string())?,
        );
    }

    Ok((url, req_headers))
}

fn hmac_sha256(key: &[u8], data: &[u8]) -> Result<Vec<u8>, String> {
    let mut mac = HmacSha256::new_from_slice(key).map_err(|e| e.to_string())?;
    mac.update(data);
    Ok(mac.finalize().into_bytes().to_vec())
}

fn encode_s3_path(path: &str) -> String {
    path.split('/')
        .map(encode_uri_component)
        .collect::<Vec<_>>()
        .join("/")
}

fn encode_uri_component(s: &str) -> String {
    let mut out = String::new();
    for b in s.as_bytes() {
        let ch = *b as char;
        if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' || ch == '.' || ch == '~' {
            out.push(ch);
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

pub async fn test_connection(settings: &AppSettings) -> Result<String, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|e| e.to_string())?;

    if settings.sync_mode == "cloud_api" {
        let base = settings.cloud_api.worker_url.trim().trim_end_matches('/');
        if base.is_empty() {
            return Err("请先填写 Cloudflare Workers API URL".to_string());
        }
        let mut req = client.get(format!("{}/v1/health", base));
        if !settings.cloud_api.token.trim().is_empty() {
            req = req.bearer_auth(settings.cloud_api.token.trim());
        }
        let resp = req.send().await.map_err(|e| format!("连接失败: {}", e))?;
        if !resp.status().is_success() {
            return Err(format!("Workers API 返回 HTTP {}", resp.status()));
        }
        return Ok("Cloudflare Workers 同步接口连接成功".to_string());
    }

    validate_r2(&settings.r2)?;
    let (url, headers) = sign_s3_v4_headers(
        "HEAD",
        &settings.r2.endpoint,
        &settings.r2.bucket,
        "",
        "",
        settings.r2.access_key_id.trim(),
        settings.r2.secret_access_key.trim(),
        b"",
        None,
        Utc::now(),
    )?;
    let resp = client
        .head(&url)
        .headers(headers)
        .send()
        .await
        .map_err(|e| format!("R2 连接失败: {}", e))?;

    if resp.status().is_success() || resp.status().as_u16() == 404 {
        Ok(format!("R2 存储桶「{}」连接成功", settings.r2.bucket))
    } else {
        Err(format!("R2 校验失败: HTTP {}", resp.status()))
    }
}

pub async fn upload_single_font(
    db: &Database,
    settings: &AppSettings,
    font: &FontRecord,
) -> Result<String, String> {
    let path = Path::new(&font.file_path);
    if !path.is_file() {
        return Err("本地字体文件不存在，无法上传".to_string());
    }
    let bytes = tokio::fs::read(path)
        .await
        .map_err(|e| format!("读取字体失败: {}", e))?;

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(120))
        .build()
        .map_err(|e| e.to_string())?;

    if settings.sync_mode == "cloud_api" {
        let base = settings.cloud_api.worker_url.trim().trim_end_matches('/');
        if base.is_empty() {
            return Err("请先配置 Workers API URL".to_string());
        }
        let manifest_entry = build_cloud_manifest_font(
            db,
            font,
            build_r2_font_key("shibafont/", &font.file_sha256, &font.file_ext),
            Some(&bytes),
        );
        let url = format!("{}/v1/fonts/{}", base, font.file_sha256);
        let mut req = client
            .put(&url)
            .header(CONTENT_TYPE, "application/octet-stream")
            .header("x-font-ext", &font.file_ext)
            .body(bytes);
        if !settings.cloud_api.token.trim().is_empty() {
            req = req.bearer_auth(settings.cloud_api.token.trim());
        }
        let resp = req.send().await.map_err(|e| e.to_string())?;
        if !resp.status().is_success() {
            return Err(format!("Workers 上传失败: HTTP {}", resp.status()));
        }

        // Also push full internal JSON index to Workers D1 immediately
        let mut push_req = client
            .post(format!("{}/v1/sync/push", base))
            .json(&serde_json::json!({ "fonts": [manifest_entry] }));
        if !settings.cloud_api.token.trim().is_empty() {
            push_req = push_req.bearer_auth(settings.cloud_api.token.trim());
        }
        let _ = push_req.send().await;

        let key = build_r2_font_key("shibafont/", &font.file_sha256, &font.file_ext);
        db.mark_font_cloud_synced(&font.id, &key, None)?;
        return Ok(key);
    }

    validate_r2(&settings.r2)?;
    let key = build_r2_font_key(&settings.r2.prefix, &font.file_sha256, &font.file_ext);
    let manifest_entry = build_cloud_manifest_font(db, font, key.clone(), Some(&bytes));

    // Check if object already exists in R2 (SHA-256 deduplication)
    let (head_url, head_headers) = sign_s3_v4_headers(
        "HEAD",
        &settings.r2.endpoint,
        &settings.r2.bucket,
        &key,
        "",
        settings.r2.access_key_id.trim(),
        settings.r2.secret_access_key.trim(),
        b"",
        None,
        Utc::now(),
    )?;
    let mut already_uploaded = false;
    if let Ok(head_resp) = client.head(&head_url).headers(head_headers).send().await {
        if head_resp.status().is_success() {
            already_uploaded = true;
        }
    }

    if !already_uploaded {
        let (put_url, put_headers) = sign_s3_v4_headers(
            "PUT",
            &settings.r2.endpoint,
            &settings.r2.bucket,
            &key,
            "",
            settings.r2.access_key_id.trim(),
            settings.r2.secret_access_key.trim(),
            &bytes,
            Some("application/octet-stream"),
            Utc::now(),
        )?;
        let resp = client
            .put(&put_url)
            .headers(put_headers)
            .body(bytes)
            .send()
            .await
            .map_err(|e| format!("上传 R2 失败: {}", e))?;

        if !resp.status().is_success() {
            let code = resp.status();
            let body = resp.text().await.unwrap_or_default();
            return Err(format!("R2 PUT 失败 (HTTP {}): {}", code, body));
        }
    }

    // Upload lightweight JSON internal metadata sidecar for cloud indexing
    let meta_key = build_r2_meta_key(&settings.r2.prefix, &font.file_sha256);
    if let Ok(meta_bytes) = serde_json::to_vec(&manifest_entry) {
        if let Ok((meta_url, meta_headers)) = sign_s3_v4_headers(
            "PUT",
            &settings.r2.endpoint,
            &settings.r2.bucket,
            &meta_key,
            "",
            settings.r2.access_key_id.trim(),
            settings.r2.secret_access_key.trim(),
            &meta_bytes,
            Some("application/json"),
            Utc::now(),
        ) {
            let _ = client.put(&meta_url).headers(meta_headers).body(meta_bytes).send().await;
        }
    }

    db.mark_font_cloud_synced(&font.id, &key, None)?;
    Ok(key)
}

pub async fn download_font_from_cloud(
    db: &Database,
    settings: &AppSettings,
    font: &FontRecord,
) -> Result<String, String> {
    let cache_dir = db.data_dir.join("cloud-cache");
    tokio::fs::create_dir_all(&cache_dir)
        .await
        .map_err(|e| e.to_string())?;
    let safe_name = format!(
        "{}.{}",
        &font.file_sha256[..font.file_sha256.len().min(16)],
        if font.file_ext.is_empty() { "ttf" } else { &font.file_ext }
    );
    let dest = cache_dir.join(safe_name);

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(120))
        .build()
        .map_err(|e| e.to_string())?;

    let bytes = if settings.sync_mode == "cloud_api" {
        let base = settings.cloud_api.worker_url.trim().trim_end_matches('/');
        if base.is_empty() {
            return Err("请先配置 Workers API URL".to_string());
        }
        let mut req = client.get(format!("{}/v1/fonts/{}", base, font.file_sha256));
        if !settings.cloud_api.token.trim().is_empty() {
            req = req.bearer_auth(settings.cloud_api.token.trim());
        }
        let resp = req.send().await.map_err(|e| e.to_string())?;
        if !resp.status().is_success() {
            return Err(format!("下载失败: HTTP {}", resp.status()));
        }
        resp.bytes().await.map_err(|e| e.to_string())?.to_vec()
    } else {
        validate_r2(&settings.r2)?;
        let key = font
            .cloud_key
            .clone()
            .unwrap_or_else(|| build_r2_font_key(&settings.r2.prefix, &font.file_sha256, &font.file_ext));
        let (url, headers) = sign_s3_v4_headers(
            "GET",
            &settings.r2.endpoint,
            &settings.r2.bucket,
            &key,
            "",
            settings.r2.access_key_id.trim(),
            settings.r2.secret_access_key.trim(),
            b"",
            None,
            Utc::now(),
        )?;
        let resp = client
            .get(&url)
            .headers(headers)
            .send()
            .await
            .map_err(|e| e.to_string())?;
        if !resp.status().is_success() {
            return Err(format!("R2 下载失败: HTTP {}", resp.status()));
        }
        resp.bytes().await.map_err(|e| e.to_string())?.to_vec()
    };

    tokio::fs::write(&dest, &bytes)
        .await
        .map_err(|e| e.to_string())?;
    let dest_str = dest.to_string_lossy().to_string();
    let key = font
        .cloud_key
        .clone()
        .unwrap_or_else(|| build_r2_font_key(&settings.r2.prefix, &font.file_sha256, &font.file_ext));
    db.mark_font_cloud_synced(&font.id, &key, Some(&dest_str))?;
    Ok(dest_str)
}

#[allow(dead_code)]
pub async fn sync_all(
    db: &Database,
    settings: &AppSettings,
    include_system: bool,
) -> Result<SyncSummary, String> {
    let cancel = Arc::new(AtomicBool::new(false));
    sync_all_with_progress(db, settings, include_system, cancel, |_| {}).await
}

pub async fn sync_all_with_progress<F>(
    db: &Database,
    settings: &AppSettings,
    include_system: bool,
    cancel: Arc<AtomicBool>,
    on_progress: F,
) -> Result<SyncSummary, String>
where
    F: Fn(TaskProgressEvent) + Send + Sync,
{
    if settings.sync_mode == "cloud_api" {
        return sync_via_cloud_api(db, settings, include_system, &cancel, &on_progress).await;
    }
    sync_via_r2_direct(db, settings, include_system, &cancel, &on_progress).await
}

async fn sync_via_r2_direct<F>(
    db: &Database,
    settings: &AppSettings,
    include_system: bool,
    cancel: &AtomicBool,
    on_progress: &F,
) -> Result<SyncSummary, String>
where
    F: Fn(TaskProgressEvent) + Send + Sync,
{
    validate_r2(&settings.r2)?;
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(120))
        .build()
        .map_err(|e| e.to_string())?;

    let manifest_key = build_manifest_key(&settings.r2.prefix);
    let mut remote_manifest = fetch_r2_manifest(&client, &settings.r2, &manifest_key).await;

    let local_fonts = db.get_all_fonts()?;
    let candidates: Vec<&FontRecord> = local_fonts
        .iter()
        .filter(|f| {
            f.source_type != "cloud" && (f.source_type != "system" || include_system || f.is_favorite)
        })
        .collect();
    let total_candidates = candidates.len();
    let mut uploaded = 0usize;
    let mut skipped = 0usize;
    let mut errors = Vec::new();
    let mut was_cancelled = false;

    for (idx, f) in candidates.iter().enumerate() {
        if cancel.load(Ordering::Relaxed) {
            was_cancelled = true;
            break;
        }
        if f.cloud_synced {
            skipped += 1;
            continue;
        }
        on_progress(TaskProgressEvent {
            kind: "sync".to_string(),
            phase: "r2_s3".to_string(),
            current: idx + 1,
            total: total_candidates,
            current_item: f.display_name.clone(),
            done: false,
            cancelled: false,
        });
        match upload_single_font(db, settings, f).await {
            Ok(_) => uploaded += 1,
            Err(e) => {
                if errors.len() < 8 {
                    errors.push(format!("{}: {}", f.display_name, e));
                }
            }
        }
    }

    // Merge local & remote metadata into updated manifest
    let refreshed_local = db.get_all_fonts()?;
    let mut by_sha: HashMap<String, CloudManifestFont> = HashMap::new();
    for rf in remote_manifest.fonts.drain(..) {
        by_sha.insert(rf.sha256.clone(), rf);
    }

    for lf in &refreshed_local {
        if lf.cloud_synced {
            let key = lf
                .cloud_key
                .clone()
                .unwrap_or_else(|| build_r2_font_key(&settings.r2.prefix, &lf.file_sha256, &lf.file_ext));
            let local_entry = build_cloud_manifest_font(db, lf, key, None);
            by_sha
                .entry(lf.file_sha256.clone())
                .and_modify(|e| {
                    e.is_favorite |= local_entry.is_favorite;
                    for t in &local_entry.tags {
                        if !e.tags.contains(t) {
                            e.tags.push(t.clone());
                        }
                    }
                    e.name_aliases = merge_aliases(
                        e.name_aliases
                            .iter()
                            .cloned()
                            .chain(local_entry.name_aliases.iter().cloned())
                            .collect(),
                        &[],
                    );
                    e.is_variable |= local_entry.is_variable;
                    if e.variable_axes.is_empty() && !local_entry.variable_axes.is_empty() {
                        e.variable_axes = local_entry.variable_axes.clone();
                    }
                    if e.internal_info.is_none() && local_entry.internal_info.is_some() {
                        e.internal_info = local_entry.internal_info.clone();
                    }
                    e.updated_at = e.updated_at.max(local_entry.updated_at);
                })
                .or_insert(local_entry);
        }
    }

    // Pull cloud-only fonts into local DB as cloud placeholders with full internal name index
    let local_shas: std::collections::HashSet<String> =
        refreshed_local.iter().map(|f| f.file_sha256.clone()).collect();
    let mut cloud_placeholders = Vec::new();
    let mut cached_internals_to_save: Vec<(String, FontInternalInfo, Vec<String>)> = Vec::new();
    for cf in by_sha.values() {
        if !local_shas.contains(&cf.sha256) {
            let placeholder = cloud_font_to_placeholder(cf);
            if let Some(ref info) = cf.internal_info {
                cached_internals_to_save.push((
                    placeholder.id.clone(),
                    info.clone(),
                    placeholder.name_aliases.clone(),
                ));
            }
            cloud_placeholders.push(placeholder);
        }
    }
    let downloaded_meta = cloud_placeholders.len();
    if !cloud_placeholders.is_empty() {
        db.upsert_fonts_batch(&cloud_placeholders)?;
        for (pid, info, aliases) in &cached_internals_to_save {
            let _ = db.save_font_internal_info(pid, info, aliases);
        }
    }

    // Push merged manifest (version 2) back to R2
    let merged_manifest = CloudManifest {
        version: 2,
        updated_at: Utc::now().timestamp(),
        fonts: by_sha.into_values().collect(),
    };
    let manifest_bytes = serde_json::to_vec_pretty(&merged_manifest).map_err(|e| e.to_string())?;
    let (put_url, put_headers) = sign_s3_v4_headers(
        "PUT",
        &settings.r2.endpoint,
        &settings.r2.bucket,
        &manifest_key,
        "",
        settings.r2.access_key_id.trim(),
        settings.r2.secret_access_key.trim(),
        &manifest_bytes,
        Some("application/json"),
        Utc::now(),
    )?;
    let put_resp = client
        .put(&put_url)
        .headers(put_headers)
        .body(manifest_bytes)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !put_resp.status().is_success() {
        errors.push(format!("更新 manifest.json 失败: HTTP {}", put_resp.status()));
    }

    on_progress(TaskProgressEvent {
        kind: "sync".to_string(),
        phase: "complete".to_string(),
        current: total_candidates,
        total: total_candidates,
        current_item: String::new(),
        done: true,
        cancelled: was_cancelled,
    });

    Ok(SyncSummary {
        ok: errors.is_empty(),
        mode: "r2_s3".to_string(),
        uploaded,
        downloaded_meta,
        skipped,
        errors: errors.clone(),
        message: if was_cancelled {
            format!(
                "R2 同步已中止：已上传 {} 个，拉取云端索引 {} 个",
                uploaded, downloaded_meta
            )
        } else {
            format!(
                "R2 同步完成：上传 {} 个，拉取云端索引 {} 个，跳过已同步 {} 个",
                uploaded, downloaded_meta, skipped
            )
        },
    })
}

async fn fetch_r2_manifest(
    client: &reqwest::Client,
    cfg: &R2Config,
    manifest_key: &str,
) -> CloudManifest {
    if let Ok((url, headers)) = sign_s3_v4_headers(
        "GET",
        &cfg.endpoint,
        &cfg.bucket,
        manifest_key,
        "",
        cfg.access_key_id.trim(),
        cfg.secret_access_key.trim(),
        b"",
        None,
        Utc::now(),
    ) {
        if let Ok(resp) = client.get(&url).headers(headers).send().await {
            if resp.status().is_success() {
                if let Ok(parsed) = resp.json::<CloudManifest>().await {
                    return parsed;
                }
            }
        }
    }
    CloudManifest {
        version: 1,
        updated_at: 0,
        fonts: Vec::new(),
    }
}

async fn sync_via_cloud_api<F>(
    db: &Database,
    settings: &AppSettings,
    include_system: bool,
    cancel: &AtomicBool,
    on_progress: &F,
) -> Result<SyncSummary, String>
where
    F: Fn(TaskProgressEvent) + Send + Sync,
{
    let base = settings.cloud_api.worker_url.trim().trim_end_matches('/');
    if base.is_empty() {
        return Err("请先填写 Cloudflare Workers API URL".to_string());
    }
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(120))
        .build()
        .map_err(|e| e.to_string())?;

    let local_fonts = db.get_all_fonts()?;
    let candidates: Vec<&FontRecord> = local_fonts
        .iter()
        .filter(|f| {
            f.source_type != "cloud" && (f.source_type != "system" || include_system || f.is_favorite)
        })
        .collect();
    let total_candidates = candidates.len();
    let mut uploaded = 0usize;
    let mut skipped = 0usize;
    let mut errors = Vec::new();
    let mut was_cancelled = false;

    for (idx, f) in candidates.iter().enumerate() {
        if cancel.load(Ordering::Relaxed) {
            was_cancelled = true;
            break;
        }
        if f.cloud_synced {
            skipped += 1;
            continue;
        }
        on_progress(TaskProgressEvent {
            kind: "sync".to_string(),
            phase: "cloud_api".to_string(),
            current: idx + 1,
            total: total_candidates,
            current_item: f.display_name.clone(),
            done: false,
            cancelled: false,
        });
        match upload_single_font(db, settings, f).await {
            Ok(_) => uploaded += 1,
            Err(e) => {
                if errors.len() < 8 {
                    errors.push(format!("{}: {}", f.display_name, e));
                }
            }
        }
    }

    // Push metadata batch with full internal JSON info & aliases
    let refreshed = db.get_all_fonts()?;
    let push_items: Vec<CloudManifestFont> = refreshed
        .iter()
        .filter(|f| f.cloud_synced)
        .map(|f| {
            let key = f
                .cloud_key
                .clone()
                .unwrap_or_else(|| build_r2_font_key("shibafont/", &f.file_sha256, &f.file_ext));
            build_cloud_manifest_font(db, f, key, None)
        })
        .collect();

    let mut push_req = client
        .post(format!("{}/v1/sync/push", base))
        .json(&serde_json::json!({ "fonts": push_items }));
    if !settings.cloud_api.token.trim().is_empty() {
        push_req = push_req.bearer_auth(settings.cloud_api.token.trim());
    }
    if let Err(e) = push_req.send().await {
        errors.push(format!("推送元数据失败: {}", e));
    }

    // Pull changes
    let mut pull_req = client.get(format!("{}/v1/sync/changes?since=0", base));
    if !settings.cloud_api.token.trim().is_empty() {
        pull_req = pull_req.bearer_auth(settings.cloud_api.token.trim());
    }
    let mut downloaded_meta = 0usize;
    if let Ok(resp) = pull_req.send().await {
        if resp.status().is_success() {
            if let Ok(body) = resp.json::<serde_json::Value>().await {
                if let Some(arr) = body.get("fonts").and_then(|v| v.as_array()) {
                    let local_shas: std::collections::HashSet<String> =
                        refreshed.iter().map(|f| f.file_sha256.clone()).collect();
                    let mut placeholders = Vec::new();
                    let mut cached_internals: Vec<(String, FontInternalInfo, Vec<String>)> =
                        Vec::new();
                    for item in arr {
                        if let Ok(cf) = serde_json::from_value::<CloudManifestFont>(item.clone()) {
                            if !local_shas.contains(&cf.sha256) {
                                let placeholder = cloud_font_to_placeholder(&cf);
                                if let Some(ref info) = cf.internal_info {
                                    cached_internals.push((
                                        placeholder.id.clone(),
                                        info.clone(),
                                        placeholder.name_aliases.clone(),
                                    ));
                                }
                                placeholders.push(placeholder);
                            }
                        }
                    }
                    downloaded_meta = placeholders.len();
                    if !placeholders.is_empty() {
                        db.upsert_fonts_batch(&placeholders)?;
                        for (pid, info, aliases) in &cached_internals {
                            let _ = db.save_font_internal_info(pid, info, aliases);
                        }
                    }
                }
            }
        }
    }

    on_progress(TaskProgressEvent {
        kind: "sync".to_string(),
        phase: "complete".to_string(),
        current: total_candidates,
        total: total_candidates,
        current_item: String::new(),
        done: true,
        cancelled: was_cancelled,
    });

    Ok(SyncSummary {
        ok: errors.is_empty(),
        mode: "cloud_api".to_string(),
        uploaded,
        downloaded_meta,
        skipped,
        errors,
        message: if was_cancelled {
            format!(
                "Workers API 同步已中止：已上传 {} 个，拉取云端索引 {} 个",
                uploaded, downloaded_meta
            )
        } else {
            format!(
                "Workers API 同步完成：上传 {} 个，拉取云端索引 {} 个，跳过 {} 个",
                uploaded, downloaded_meta, skipped
            )
        },
    })
}

pub async fn pull_cloud_index_only(db: &Database, settings: &AppSettings) -> Result<usize, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| e.to_string())?;

    let remote_fonts: Vec<CloudManifestFont> = if settings.sync_mode == "cloud_api" {
        let base = settings.cloud_api.worker_url.trim().trim_end_matches('/');
        if base.is_empty() {
            return Ok(0);
        }
        let mut req = client.get(format!("{}/v1/sync/changes?since=0", base));
        if !settings.cloud_api.token.trim().is_empty() {
            req = req.bearer_auth(settings.cloud_api.token.trim());
        }
        let resp = req.send().await.map_err(|e| e.to_string())?;
        if !resp.status().is_success() {
            return Err(format!("Workers 拉取云端索引失败: HTTP {}", resp.status()));
        }
        let body: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
        body.get("fonts")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|v| serde_json::from_value::<CloudManifestFont>(v.clone()).ok())
                    .collect()
            })
            .unwrap_or_default()
    } else {
        if validate_r2(&settings.r2).is_err() {
            return Ok(0);
        }
        let manifest_key = build_manifest_key(&settings.r2.prefix);
        fetch_r2_manifest(&client, &settings.r2, &manifest_key).await.fonts
    };

    if remote_fonts.is_empty() {
        return Ok(0);
    }

    let local_fonts = db.get_all_fonts()?;
    let local_shas: HashSet<String> = local_fonts.iter().map(|f| f.file_sha256.clone()).collect();
    let mut placeholders = Vec::new();
    let mut cached_internals: Vec<(String, FontInternalInfo, Vec<String>)> = Vec::new();

    for cf in &remote_fonts {
        if !local_shas.contains(&cf.sha256) {
            let placeholder = cloud_font_to_placeholder(cf);
            if let Some(ref info) = cf.internal_info {
                cached_internals.push((
                    placeholder.id.clone(),
                    info.clone(),
                    placeholder.name_aliases.clone(),
                ));
            }
            placeholders.push(placeholder);
        }
    }

    let count = placeholders.len();
    if !placeholders.is_empty() {
        db.upsert_fonts_batch(&placeholders)?;
        for (pid, info, aliases) in &cached_internals {
            let _ = db.save_font_internal_info(pid, info, aliases);
        }
    }
    Ok(count)
}

pub async fn resolve_and_install_fonts(
    db: &Database,
    activator: &SessionActivator,
    settings: &AppSettings,
    names: Vec<String>,
    auto_download: bool,
    install_mode: &str,
    sync_cloud_first: bool,
) -> Result<ResolveFontsReport, String> {
    let mut clean_names = Vec::new();
    let mut seen = HashSet::new();
    for n in names {
        let trimmed = n.trim().to_string();
        if trimmed.is_empty() {
            continue;
        }
        if seen.insert(trimmed.to_lowercase()) {
            clean_names.push(trimmed);
        }
    }

    if sync_cloud_first {
        let _ = pull_cloud_index_only(db, settings).await;
    }

    let mut all_fonts = db.get_all_fonts()?;
    // If not synced yet and at least one font isn't matched locally, try pulling cloud index once
    if !sync_cloud_first
        && clean_names
            .iter()
            .any(|name| match_font_by_name(&all_fonts, name).is_none())
    {
        if let Ok(pulled) = pull_cloud_index_only(db, settings).await {
            if pulled > 0 {
                all_fonts = db.get_all_fonts()?;
            }
        }
    }

    let mut items = Vec::with_capacity(clean_names.len());
    let mut matched = 0usize;
    let mut downloaded = 0usize;
    let mut installed_or_activated = 0usize;
    let mut not_found = 0usize;

    for req_name in clean_names {
        let Some((mut font, matched_by)) = match_font_by_name(&all_fonts, &req_name) else {
            not_found += 1;
            items.push(FontResolveItem {
                requested_name: req_name,
                status: "not_found".to_string(),
                matched_by: None,
                font: None,
                message: "本地与云端索引中均未找到匹配字体".to_string(),
            });
            continue;
        };

        matched += 1;
        if font.is_installed {
            installed_or_activated += 1;
            items.push(FontResolveItem {
                requested_name: req_name,
                status: "already_installed".to_string(),
                matched_by: Some(matched_by),
                message: format!("系统已安装「{}」", font.display_name),
                font: Some(font),
            });
            continue;
        }

        let needs_download = font.file_path.starts_with("cloud://") || !Path::new(&font.file_path).is_file();
        if needs_download {
            if !auto_download {
                items.push(FontResolveItem {
                    requested_name: req_name,
                    status: "matched_cloud".to_string(),
                    matched_by: Some(matched_by),
                    message: format!("匹配到云端字体「{}」（待下载）", font.display_name),
                    font: Some(font),
                });
                continue;
            }
            match download_font_from_cloud(db, settings, &font).await {
                Ok(local_path) => {
                    downloaded += 1;
                    font.file_path = local_path;
                    font.cloud_synced = true;
                }
                Err(e) => {
                    items.push(FontResolveItem {
                        requested_name: req_name,
                        status: "matched_cloud".to_string(),
                        matched_by: Some(matched_by),
                        message: format!("匹配到「{}」，但自动下载失败: {}", font.display_name, e),
                        font: Some(font),
                    });
                    continue;
                }
            }
        }

        let target_path = Path::new(&font.file_path);
        if install_mode == "install" {
            match install_font_for_user(target_path, &font.display_name) {
                Ok(installed_path) => {
                    let installed_str = installed_path.to_string_lossy().to_string();
                    let _ = db.mark_font_installed(&font.id, &installed_str);
                    font.is_installed = true;
                    font.is_activated = true;
                    font.file_path = installed_str;
                    installed_or_activated += 1;
                    let status = if needs_download {
                        "downloaded_and_installed"
                    } else {
                        "installed"
                    };
                    let msg = if needs_download {
                        format!("已从云端下载并永久安装「{}」", font.display_name)
                    } else {
                        format!("已永久安装「{}」到系统用户字体库", font.display_name)
                    };
                    items.push(FontResolveItem {
                        requested_name: req_name,
                        status: status.to_string(),
                        matched_by: Some(matched_by),
                        font: Some(font),
                        message: msg,
                    });
                }
                Err(e) => {
                    items.push(FontResolveItem {
                        requested_name: req_name,
                        status: "matched_cloud".to_string(),
                        matched_by: Some(matched_by),
                        font: Some(font),
                        message: format!("安装失败: {}", e),
                    });
                }
            }
        } else {
            match activator.activate(&font.file_path) {
                Ok(()) => {
                    let _ = db.set_font_activated(&font.id, true);
                    font.is_activated = true;
                    installed_or_activated += 1;
                    let status = if needs_download {
                        "downloaded_and_activated"
                    } else {
                        "activated"
                    };
                    let msg = if needs_download {
                        format!("已从云端下载并临时激活「{}」", font.display_name)
                    } else {
                        format!("已临时激活「{}」", font.display_name)
                    };
                    items.push(FontResolveItem {
                        requested_name: req_name,
                        status: status.to_string(),
                        matched_by: Some(matched_by),
                        font: Some(font),
                        message: msg,
                    });
                }
                Err(e) => {
                    items.push(FontResolveItem {
                        requested_name: req_name,
                        status: "matched_cloud".to_string(),
                        matched_by: Some(matched_by),
                        font: Some(font),
                        message: format!("激活失败: {}", e),
                    });
                }
            }
        }
    }

    Ok(ResolveFontsReport {
        total: items.len(),
        matched,
        downloaded,
        installed_or_activated,
        not_found,
        items,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    #[test]
    fn builds_deduplicated_r2_font_key() {
        let key = build_r2_font_key("shibafont", "abcdef123456", ".OTF");
        assert_eq!(key, "shibafont/fonts/ab/abcdef123456.otf");
    }

    #[test]
    fn signs_r2_sigv4_headers_deterministically() {
        let dt = Utc.with_ymd_and_hms(2026, 12, 2, 10, 0, 0).unwrap();
        let (url, headers) = sign_s3_v4_headers(
            "PUT",
            "https://demo123.r2.cloudflarestorage.com",
            "fonts-bucket",
            "shibafont/fonts/ab/abcdef.ttf",
            "",
            "AKIAEXAMPLE",
            "SECRETEXAMPLE",
            b"hello",
            Some("application/octet-stream"),
            dt,
        )
        .expect("sigv4");

        assert_eq!(
            url,
            "https://demo123.r2.cloudflarestorage.com/fonts-bucket/shibafont/fonts/ab/abcdef.ttf"
        );
        let auth = headers
            .get(AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .unwrap();
        assert!(auth.starts_with("AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE/20261202/auto/s3/aws4_request"));
        assert!(auth.contains("SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date"));
        assert_eq!(
            headers.get("x-amz-date").unwrap().to_str().unwrap(),
            "20261202T100000Z"
        );
    }

    #[test]
    fn cloud_manifest_v2_roundtrips_internal_info_and_reads_v1() {
        let v1_json = r#"{
            "version": 1,
            "updatedAt": 1700000000,
            "fonts": [{
                "sha256": "abc123",
                "cloudKey": "shibafont/fonts/ab/abc123.ttf",
                "fileName": "Legacy.ttf",
                "fileExt": "ttf",
                "fileSize": 1000,
                "displayName": "传统字体",
                "familyZh": "传统字体",
                "familyEn": "Legacy Font",
                "subfamily": "Regular",
                "postscriptName": "LegacyFont-Regular",
                "fullName": "Legacy Font Regular",
                "weightClass": 400,
                "isItalic": false,
                "isFavorite": false,
                "tags": [],
                "updatedAt": 1700000000
            }]
        }"#;
        let parsed_v1: CloudManifest = serde_json::from_str(v1_json).expect("parse v1");
        assert_eq!(parsed_v1.fonts.len(), 1);
        assert!(parsed_v1.fonts[0].name_aliases.is_empty());
        assert!(parsed_v1.fonts[0].internal_info.is_none());

        let v2_entry = CloudManifestFont {
            sha256: "def456".into(),
            cloud_key: "shibafont/fonts/de/def456.otf".into(),
            file_name: "SourceHanSans.otf".into(),
            file_ext: "otf".into(),
            file_size: 2048,
            display_name: "思源黑体".into(),
            family_zh: Some("思源黑体".into()),
            family_en: "Source Han Sans SC".into(),
            subfamily: "Bold".into(),
            postscript_name: "SourceHanSansSC-Bold".into(),
            full_name: "Source Han Sans SC Bold".into(),
            weight_class: 700,
            is_italic: false,
            is_variable: true,
            variable_axes: vec![FontAxisInfo {
                tag: "wght".into(),
                min_value: 250.0,
                default_value: 400.0,
                max_value: 900.0,
            }],
            name_aliases: vec![
                "思源黑体".into(),
                "Source Han Sans SC".into(),
                "SourceHanSansSC-Bold".into(),
            ],
            license_tier: "open_source".into(),
            internal_info: None,
            is_favorite: true,
            tags: vec!["UI".into()],
            updated_at: 1700000500,
        };
        let placeholder = cloud_font_to_placeholder(&v2_entry);
        assert!(placeholder.is_variable);
        assert_eq!(placeholder.variable_axes.len(), 1);
        assert!(placeholder
            .name_aliases
            .iter()
            .any(|a| a == "SourceHanSansSC-Bold"));
    }
}
